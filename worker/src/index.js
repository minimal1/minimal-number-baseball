import {
  createGame,
  setSecret,
  setLocks,
  setTarget,
  autoTarget,
  startPlaying,
  applyGuess,
  makeAutoGuess,
  randomSecret,
  resetForRematch,
  setTimes,
  startSetup,
  viewFor,
} from './game.js';

const ROOM_RE = /^[A-Z0-9]{4,8}$/;
const PID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const MAX_RAW = 300;
const DISCONNECT_GRACE_MS = 15_000;
const STATE_KEY = 'room';
const STATE_VERSION = 1;

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function attachmentOf(ws) {
  try {
    return ws && typeof ws.deserializeAttachment === 'function'
      ? ws.deserializeAttachment()
      : null;
  } catch {
    return null;
  }
}

function writeAttachment(ws, value) {
  try {
    if (ws && typeof ws.serializeAttachment === 'function') {
      ws.serializeAttachment(value);
    }
  } catch {}
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/ws') return new Response('Not Found', { status: 404 });

    const allowed = allowedOrigins(env);
    if (allowed.length && !allowed.includes(req.headers.get('Origin'))) {
      return new Response('Forbidden', { status: 403 });
    }

    const room = (url.searchParams.get('room') || '').toUpperCase();
    if (!ROOM_RE.test(room)) return new Response('Bad Request', { status: 400 });

    const id = env.ROOM.idFromName(room);
    const stub = env.ROOM.get(id);
    return stub.fetch(req);
  },
};

export class Room {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.players = new Map();
    this.byWs = new Map();
    this.digits = null;
    this.game = createGame(4, 2);
    this.disconnectDeadlines = new Map();
    this.disconnectGraceMs = DISCONNECT_GRACE_MS;
    this.roomName = state?.id?.name ? String(state.id.name).toUpperCase() : null;
    this.hostPid = null;
    this.alarmAt = null;
    this.loaded = false;
    this.loading = null;
  }

  async ensureLoaded() {
    if (this.loaded) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      let saved = null;
      try {
        if (this.state?.storage && typeof this.state.storage.get === 'function') {
          saved = await this.state.storage.get(STATE_KEY);
        }
      } catch {}
      if (saved && typeof saved === 'object') this.restore(saved);
      this.rebuildSockets();
      this.loaded = true;
    })();
    try {
      await this.loading;
    } finally {
      this.loading = null;
    }
  }

  restore(saved) {
    if (Number.isInteger(saved.digits) && saved.digits >= 3 && saved.digits <= 4) {
      this.digits = saved.digits;
    }
    if (
      saved.game &&
      typeof saved.game === 'object' &&
      Number.isInteger(saved.game.capacity) &&
      saved.game.capacity >= 2 &&
      saved.game.capacity <= 4
    ) {
      this.game = saved.game;
    }
    this.players = new Map();
    if (Array.isArray(saved.players)) {
      for (const p of saved.players) {
        if (!p || typeof p.pid !== 'string' || !PID_RE.test(p.pid)) continue;
        const seat = Number(p.seat);
        if (!Number.isInteger(seat) || seat < 0 || seat >= this.game.capacity) continue;
        this.players.set(p.pid, {
          seat,
          name: String(p.name ?? '플레이어').slice(0, 12) || '플레이어',
          connected: !!p.connected,
          left: !!p.left,
          ws: null,
        });
      }
    }
    this.hostPid = typeof saved.hostPid === 'string' ? saved.hostPid : null;
    if (typeof saved.roomName === 'string' && ROOM_RE.test(saved.roomName)) {
      this.roomName = saved.roomName;
    }
    this.disconnectDeadlines = new Map();
    if (Array.isArray(saved.disconnectDeadlines)) {
      for (const entry of saved.disconnectDeadlines) {
        if (
          Array.isArray(entry) &&
          typeof entry[0] === 'string' &&
          Number.isFinite(entry[1])
        ) {
          this.disconnectDeadlines.set(entry[0], entry[1]);
        }
      }
    }
  }

  rebuildSockets() {
    this.byWs = new Map();
    if (!this.state || typeof this.state.getWebSockets !== 'function') return;
    let sockets = [];
    try {
      sockets = this.state.getWebSockets();
    } catch {
      return;
    }
    const chosen = new Map();
    for (const ws of sockets) {
      const att = attachmentOf(ws);
      const pid =
        att && typeof att.pid === 'string' && PID_RE.test(att.pid) ? att.pid : null;
      if (!pid) continue;
      const prev = chosen.get(pid);
      if (prev && prev !== ws) {
        this.byWs.delete(prev);
        writeAttachment(prev, { pid: null });
        try {
          prev.close(4000, 'replaced');
        } catch {}
      }
      chosen.set(pid, ws);
      this.byWs.set(ws, pid);
      const player = this.players.get(pid);
      if (player) {
        player.ws = ws;
        player.connected = true;
      }
    }
    for (const [pid, player] of this.players) {
      if (player.connected && !chosen.has(pid)) {
        player.connected = false;
        player.ws = null;
        if (!player.left && !this.disconnectDeadlines.has(pid)) {
          this.disconnectDeadlines.set(pid, Date.now() + this.disconnectGraceMs);
        }
      }
    }
  }

  async fetch(req) {
    await this.ensureLoaded();
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    if (typeof WebSocketPair === 'undefined') {
      return new Response('WebSocket Unavailable', { status: 500 });
    }

    const url = new URL(req.url);
    const digits = url.searchParams.get('d') === '3' ? 3 : 4;
    const rawCap = Number(url.searchParams.get('p'));
    const capacity = rawCap >= 2 && rawCap <= 4 ? rawCap : 2;
    const room = (url.searchParams.get('room') || '').toUpperCase();
    if (room) this.roomName = room;

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    if (typeof this.state.acceptWebSocket === 'function') {
      this.state.acceptWebSocket(server);
      writeAttachment(server, { pid: null, digits, capacity });
    } else {
      server.accept();
      server.addEventListener('message', (ev) => {
        const changed = this.onMessage(server, ev.data, digits, capacity);
        if (changed) this.afterEvent();
      });
      server.addEventListener('close', () => this.handleSocketClose(server));
      server.addEventListener('error', () => this.handleSocketClose(server));
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    await this.ensureLoaded();
    const att = attachmentOf(ws);
    const digits = att?.digits === 3 ? 3 : 4;
    const capacity = Number(att?.capacity);
    const changed = this.onMessage(ws, raw, digits, capacity);
    if (changed) this.afterEvent();
  }

  async webSocketClose(ws) {
    await this.ensureLoaded();
    this.handleSocketClose(ws);
    try {
      ws.close(1000, 'closed');
    } catch {}
  }

  async webSocketError(ws) {
    await this.ensureLoaded();
    this.handleSocketClose(ws);
    try {
      ws.close(1011, 'error');
    } catch {}
  }

  handleSocketClose(ws) {
    this.onClose(ws);
    this.afterEvent();
  }

  afterEvent() {
    this.scheduleAlarm();
    this.saveState();
  }

  onMessage(ws, raw, digits, capacity) {
    if (typeof raw !== 'string' || raw.length > MAX_RAW) {
      this.sendError(ws, 'invalid');
      return false;
    }

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      this.sendError(ws, 'invalid');
      return false;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      this.sendError(ws, 'invalid');
      return false;
    }
    if (msg.t === 'ping') {
      this.send(ws, { t: 'pong' });
      return false;
    }

    switch (msg.t) {
      case 'join':
        this.onJoin(ws, msg, digits, capacity);
        return true;
      case 'secret':
        this.onSecret(ws, msg);
        return true;
      case 'locks':
        this.onLocks(ws, msg);
        return true;
      case 'target':
        this.onTarget(ws, msg);
        return true;
      case 'guess':
        this.onGuess(ws, msg);
        return true;
      case 'rematch':
        this.onRematch(ws);
        return true;
      case 'settings':
        this.onSettings(ws, msg);
        return true;
      case 'start':
        this.onStart(ws);
        return true;
      case 'leave':
        this.onLeave(ws);
        return true;
      default:
        this.sendError(ws, 'invalid');
        return false;
    }
  }

  onJoin(ws, msg, digits, capacity) {
    const pid = msg.pid;
    if (typeof pid !== 'string' || !PID_RE.test(pid)) {
      this.sendError(ws, 'invalid');
      return;
    }

    const current = this.byWs.get(ws);
    if (current && current !== pid) {
      this.sendError(ws, 'invalid');
      return;
    }

    const name = String(msg.name ?? '').trim().slice(0, 12) || '플레이어';
    const existing = this.players.get(pid);

    if (existing) {
      this.clearDisconnectTimer(pid);
      existing.name = name;
      existing.connected = true;
      this.bindPid(ws, pid, digits, capacity);
      if (
        (this.game.phase === 'playing' || this.game.phase === 'setup') &&
        this.game.turnEndsAt === null
      ) {
        this.syncTurnTimer({ reset: true });
      }
      this.ensureHost();
      this.broadcast();
      return;
    }

    if (this.players.size >= this.game.capacity) {
      this.sendError(ws, 'full');
      writeAttachment(ws, { pid: null });
      try {
        ws.close(4001, 'full');
      } catch {}
      return;
    }

    if (this.digits === null) {
      this.digits = digits;
      this.game = createGame(digits, capacity);
    }

    let seat = 0;
    while (this.seatTaken(seat)) seat++;
    this.players.set(pid, { seat, name, connected: true, left: false, ws });
    this.bindPid(ws, pid, digits, capacity);
    if (!this.hostPid) this.hostPid = pid;

    this.broadcast();
  }

  onSecret(ws, msg) {
    const player = this.playerFor(ws);
    if (!player) {
      this.sendError(ws, 'invalid');
      return;
    }

    const res = setSecret(this.game, player.seat, msg.num);
    if (!res.ok) {
      this.sendError(ws, res.error);
      return;
    }

    if (this.game.secrets.every((s) => s !== null)) {
      startPlaying(this.game);
      this.syncTurnTimer({ reset: true });
    }
    this.broadcast();
  }

  onLocks(ws, msg) {
    const player = this.playerFor(ws);
    if (!player) {
      this.sendError(ws, 'invalid');
      return;
    }
    if (this.game.phase !== 'playing') return;
    const res = setLocks(this.game, player.seat, msg.locks);
    if (!res.ok) this.sendError(ws, res.error);
  }

  onTarget(ws, msg) {
    const player = this.playerFor(ws);
    if (!player) {
      this.sendError(ws, 'invalid');
      return;
    }
    const res = setTarget(this.game, player.seat, msg.target);
    if (!res.ok) {
      this.sendError(ws, res.error);
      return;
    }
    this.broadcast();
  }

  onGuess(ws, msg) {
    const player = this.playerFor(ws);
    if (!player) {
      this.sendError(ws, 'invalid');
      return;
    }

    if (msg.locks !== undefined) {
      const lockRes = setLocks(this.game, player.seat, msg.locks);
      if (!lockRes.ok) {
        this.sendError(ws, lockRes.error);
        return;
      }
    }

    let target = this.game.target;
    if (msg.target !== undefined) {
      const targetRes = setTarget(this.game, player.seat, msg.target);
      if (!targetRes.ok) {
        this.sendError(ws, targetRes.error);
        return;
      }
      target = msg.target;
    }
    if (this.game.capacity > 2 && target === null) {
      this.sendError(ws, 'invalid');
      return;
    }

    const res = applyGuess(this.game, player.seat, msg.num, { target });
    if (!res.ok) {
      this.sendError(ws, res.error);
      return;
    }
    this.syncTurnTimer();
    this.broadcast();
  }

  onRematch(ws) {
    const player = this.playerFor(ws);
    if (!player) {
      this.sendError(ws, 'invalid');
      return;
    }
    if (this.game.phase !== 'over') {
      this.sendError(ws, 'phase');
      return;
    }

    if (this.game.rematch[player.seat]) {
      this.sendError(ws, 'already');
      return;
    }

    const hasLeft = Array.from(this.players.values()).some((p) => p.left);
    if (hasLeft || this.players.size < this.game.capacity) {
      this.prepareWaitingRoom();
      this.broadcast();
      return;
    }

    this.game.rematch[player.seat] = true;
    if (this.game.rematch.every(Boolean)) {
      resetForRematch(this.game);
    }
    this.syncTurnTimer();
    this.broadcast();
  }

  onSettings(ws, msg) {
    const player = this.playerFor(ws);
    if (!player) {
      this.sendError(ws, 'invalid');
      return;
    }
    const res = setTimes(this.game, msg.setupMin, msg.turnMin);
    if (!res.ok) {
      this.sendError(ws, res.error);
      return;
    }
    this.broadcast();
  }

  onStart(ws) {
    const player = this.playerFor(ws);
    if (!player) {
      this.sendError(ws, 'invalid');
      return;
    }
    const pid = this.byWs.get(ws);
    if (this.hostPid && pid !== this.hostPid) {
      this.sendError(ws, 'not_host');
      return;
    }
    if (this.game.phase !== 'waiting') {
      this.sendError(ws, 'phase');
      return;
    }
    if (this.players.size !== this.game.capacity) {
      this.sendError(ws, 'invalid');
      return;
    }
    for (const p of this.players.values()) {
      if (!p.connected) {
        this.sendError(ws, 'invalid');
        return;
      }
    }
    const res = startSetup(this.game);
    if (!res.ok) {
      this.sendError(ws, res.error);
      return;
    }
    this.syncTurnTimer({ reset: true });
    this.broadcast();
  }

  onLeave(ws) {
    const pid = this.byWs.get(ws);
    if (!pid) return;
    const player = this.players.get(pid);
    if (!player) return;

    this.clearDisconnectTimer(pid);
    this.byWs.delete(ws);
    writeAttachment(ws, { pid: null });
    player.connected = false;
    player.left = true;
    player.ws = null;
    try {
      ws.close(4002, 'left');
    } catch {}

    if (this.game.phase === 'playing') {
      if (this.game.alive[player.seat]) this.forfeitSeat(player, 'forfeit');
    } else {
      this.players.delete(pid);
      this.prepareWaitingRoom();
    }
    this.ensureHost();
    this.broadcast();
  }

  onClose(ws) {
    const pid = this.byWs.get(ws);
    if (!pid) return;
    const player = this.players.get(pid);
    if (!player) {
      this.byWs.delete(ws);
      return;
    }
    this.byWs.delete(ws);
    player.connected = false;
    player.ws = null;
    if (!player.left) this.beginDisconnectGrace(pid);
    if (this.game.phase === 'playing' || this.game.phase === 'setup') {
      this.syncTurnTimer();
    }
    this.broadcast();
  }

  beginDisconnectGrace(pid) {
    this.disconnectDeadlines.set(pid, Date.now() + Math.max(0, this.disconnectGraceMs));
    this.scheduleAlarm();
  }

  clearDisconnectTimer(pid) {
    if (this.disconnectDeadlines.delete(pid)) this.scheduleAlarm();
  }

  onDisconnectTimeout(pid, now = Date.now()) {
    const deadline = this.disconnectDeadlines.get(pid);
    if (deadline === undefined || deadline > now) return false;
    this.disconnectDeadlines.delete(pid);
    const player = this.players.get(pid);
    if (!player) return false;
    if (player.connected || player.left) return false;

    if (this.game.phase === 'playing') {
      player.left = true;
      if (this.game.alive[player.seat]) this.forfeitSeat(player, 'disconnect');
    } else {
      this.removePlayer(pid);
    }
    this.ensureHost();
    return true;
  }

  forfeitSeat(player, reason) {
    if (this.game.phase !== 'playing' || !this.game.alive[player.seat]) return;
    const seat = player.seat;
    const cap = this.game.capacity;
    this.game.alive[seat] = false;
    this.game.endReason = reason;
    this.game.leftSeat = seat;

    if (cap === 2) {
      this.game.winnerSeat = 1 - seat;
      this.game.phase = 'over';
      this.game.turn = null;
      this.game.target = null;
      this.game.turnEndsAt = null;
      this.syncTurnTimer();
      return;
    }

    const survivors = [];
    for (let i = 0; i < cap; i++) {
      if (this.game.alive[i]) survivors.push(i);
    }
    if (survivors.length <= 1) {
      this.game.winnerSeat = survivors[0] ?? null;
      this.game.phase = 'over';
      this.game.turn = null;
      this.game.target = null;
      this.game.turnEndsAt = null;
      this.syncTurnTimer();
      return;
    }

    if (this.game.turn === seat) {
      this.game.turn = this.nextAliveSeat(seat);
      this.game.target = null;
      this.game.turnEndsAt = Date.now() + this.game.turnMs;
    } else if (this.game.target === seat) {
      this.game.target = null;
      this.game.turnEndsAt = Date.now() + this.game.turnMs;
    }
    this.syncTurnTimer();
  }

  nextAliveSeat(from) {
    for (let step = 1; step <= this.game.capacity; step++) {
      const seat = (from + step) % this.game.capacity;
      if (this.game.alive[seat]) return seat;
    }
    return from;
  }

  removePlayer(pid) {
    this.clearDisconnectTimer(pid);
    const player = this.players.get(pid);
    if (!player) return;
    const socket = this.socketFor(pid);
    if (socket) {
      this.byWs.delete(socket);
      writeAttachment(socket, { pid: null });
    }
    this.players.delete(pid);
    if (this.players.size === 0) {
      this.clearTurnTimer();
      this.disconnectDeadlines.clear();
      this.digits = null;
      this.game = createGame(4, 2);
      this.hostPid = null;
      this.scheduleAlarm();
      return;
    }
    if (this.game.phase !== 'playing') this.prepareWaitingRoom();
  }

  prepareWaitingRoom() {
    this.clearTurnTimer();
    const setupMs = this.game.setupMs;
    const turnMs = this.game.turnMs;
    for (const [pid, player] of [...this.players]) {
      if (player.left) {
        this.clearDisconnectTimer(pid);
        this.players.delete(pid);
      }
    }
    if (this.players.size === 0) {
      this.disconnectDeadlines.clear();
      this.digits = null;
      this.game = createGame(4, 2);
      this.hostPid = null;
      this.scheduleAlarm();
      return;
    }
    const capacity = this.game.capacity;
    this.game = createGame(this.digits, capacity, setupMs, turnMs);
    this.game.phase = 'waiting';
    this.ensureHost();
    this.scheduleAlarm();
  }

  ensureHost() {
    const current = this.hostPid ? this.players.get(this.hostPid) : null;
    if (current && !current.left) return;
    let nextPid = null;
    let nextSeat = Infinity;
    for (const [pid, player] of this.players) {
      if (player.left) continue;
      if (player.seat < nextSeat) {
        nextSeat = player.seat;
        nextPid = pid;
      }
    }
    if (nextPid === null) {
      for (const [pid, player] of this.players) {
        if (player.seat < nextSeat) {
          nextSeat = player.seat;
          nextPid = pid;
        }
      }
    }
    this.hostPid = nextPid;
  }

  bothConnected() {
    if (this.game.phase === 'playing') {
      for (let seat = 0; seat < this.game.capacity; seat++) {
        if (!this.game.alive[seat]) continue;
        const player = Array.from(this.players.values()).find((p) => p.seat === seat);
        if (!player || !player.connected) return false;
      }
      return true;
    }
    if (this.players.size !== this.game.capacity) return false;
    for (const player of this.players.values()) {
      if (!player.connected) return false;
    }
    return true;
  }

  syncTurnTimer({ reset = false } = {}) {
    if (!this.game) return;
    const phase = this.game.phase;
    if (phase !== 'playing' && phase !== 'setup') {
      this.game.turnEndsAt = null;
      this.scheduleAlarm();
      return;
    }
    if (!this.bothConnected()) {
      this.game.turnEndsAt = null;
      this.scheduleAlarm();
      return;
    }
    if (reset || !this.game.turnEndsAt) {
      this.game.turnEndsAt =
        Date.now() + (phase === 'setup' ? this.game.setupMs : this.game.turnMs);
    }
    this.scheduleAlarm();
  }

  clearTurnTimer() {
    if (this.game) this.game.turnEndsAt = null;
    this.scheduleAlarm();
  }

  scheduleAlarm() {
    const storage = this.state?.storage;
    if (!storage || typeof storage.setAlarm !== 'function') {
      this.alarmAt = null;
      return;
    }
    let next = null;
    for (const deadline of this.disconnectDeadlines.values()) {
      if (!Number.isFinite(deadline)) continue;
      if (next === null || deadline < next) next = deadline;
    }
    if (
      this.game &&
      (this.game.phase === 'playing' || this.game.phase === 'setup') &&
      this.game.turnEndsAt !== null
    ) {
      if (next === null || this.game.turnEndsAt < next) next = this.game.turnEndsAt;
    }
    this.alarmAt = next;
    try {
      if (next === null) {
        if (typeof storage.deleteAlarm === 'function') {
          const pending = storage.deleteAlarm();
          if (pending && typeof pending.catch === 'function') pending.catch(() => {});
        }
      } else {
        const pending = storage.setAlarm(next);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      }
    } catch {}
  }

  async alarm() {
    await this.ensureLoaded();
    const now = Date.now();
    let changed = false;

    const expired = [];
    for (const [pid, deadline] of this.disconnectDeadlines) {
      if (deadline <= now) expired.push(pid);
    }
    for (const pid of expired) {
      if (this.onDisconnectTimeout(pid, now)) changed = true;
    }

    if (this.game && this.game.turnEndsAt !== null && this.game.turnEndsAt <= now) {
      if (this.handleTurnDeadline(now)) changed = true;
    }

    this.scheduleAlarm();
    this.saveState();
    if (changed) this.broadcast();
  }

  handleTurnDeadline(now) {
    if (!this.game || this.game.turnEndsAt === null || this.game.turnEndsAt > now) {
      return false;
    }
    if (!this.bothConnected()) {
      this.game.turnEndsAt = null;
      return true;
    }
    if (this.game.phase === 'setup') {
      for (let seat = 0; seat < this.game.capacity; seat++) {
        if (this.game.secrets[seat] === null) {
          this.game.secrets[seat] = randomSecret(this.game.digits);
        }
      }
      startPlaying(this.game);
      this.syncTurnTimer({ reset: true });
      return true;
    }
    if (this.game.phase !== 'playing') {
      this.game.turnEndsAt = null;
      return true;
    }
    const seat = this.game.turn;
    let target = this.game.target;
    if (target === null) target = autoTarget(this.game, seat);
    if (target === null) {
      this.syncTurnTimer({ reset: true });
      return true;
    }
    const num = makeAutoGuess(this.game, seat);
    const res = applyGuess(this.game, seat, num, { auto: true, target });
    if (!res.ok) {
      this.syncTurnTimer({ reset: true });
      return true;
    }
    this.syncTurnTimer();
    return true;
  }

  playerFor(ws) {
    const pid = this.byWs.get(ws);
    if (!pid) return null;
    return this.players.get(pid) || null;
  }

  socketFor(pid) {
    for (const [ws, id] of this.byWs) {
      if (id === pid) return ws;
    }
    return null;
  }

  bindPid(ws, pid, digits, capacity) {
    const prev = this.socketFor(pid);
    if (prev && prev !== ws) {
      this.byWs.delete(prev);
      writeAttachment(prev, { pid: null });
      try {
        prev.close(4000, 'replaced');
      } catch {}
    }
    this.byWs.set(ws, pid);
    const player = this.players.get(pid);
    if (player) player.ws = ws;
    writeAttachment(ws, {
      pid,
      digits: this.digits ?? digits,
      capacity: this.game.capacity ?? capacity,
    });
  }

  seatTaken(seat) {
    for (const player of this.players.values()) {
      if (player.seat === seat) return true;
    }
    return false;
  }

  saveState() {
    const storage = this.state?.storage;
    if (!storage || typeof storage.put !== 'function') return;
    const players = [];
    for (const [pid, player] of this.players) {
      players.push({
        pid,
        seat: player.seat,
        name: player.name,
        connected: !!player.connected,
        left: !!player.left,
      });
    }
    const snapshot = {
      v: STATE_VERSION,
      digits: this.digits,
      game: this.game,
      players,
      hostPid: this.hostPid,
      roomName: this.roomName,
      disconnectDeadlines: [...this.disconnectDeadlines],
    };
    try {
      const pending = storage.put(STATE_KEY, snapshot);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {}
  }

  broadcast() {
    if (!this.game) return;
    const players = Array.from({ length: this.game.capacity }, () => ({
      name: null,
      connected: false,
      left: false,
      graceLeftMs: null,
    }));
    const now = Date.now();
    const host = this.hostPid ? this.players.get(this.hostPid) : null;
    const hostSeat = host && !host.left ? host.seat : null;
    for (const [pid, player] of this.players) {
      const deadline = this.disconnectDeadlines.get(pid);
      players[player.seat] = {
        name: player.name,
        connected: player.connected,
        left: !!player.left,
        graceLeftMs: deadline === undefined ? null : Math.max(0, deadline - now),
      };
    }
    for (const player of this.players.values()) {
      if (!player.connected || !player.ws) continue;
      this.send(player.ws, {
        t: 'state',
        ...viewFor(this.game, player.seat, players, now, hostSeat),
      });
    }
  }

  send(ws, obj) {
    try {
      if (!ws || typeof ws.send !== 'function') return false;
      ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  sendError(ws, code) {
    this.send(ws, { t: 'error', code });
  }
}

export class Presence {
  async fetch() {
    return new Response('Not Found', { status: 404 });
  }
}
