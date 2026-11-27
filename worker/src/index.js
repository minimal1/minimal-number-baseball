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
const ONLINE_TTL_MS = 120_000;

function allowedOrigins(env) {
  return (env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function handleStats(req, env) {
  const allowed = allowedOrigins(env);
  const origin = req.headers.get('Origin');
  if (origin && allowed.length && !allowed.includes(origin)) {
    return new Response('Forbidden', { status: 403 });
  }
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  };
  if (origin) {
    headers['access-control-allow-origin'] = origin;
    headers['vary'] = 'Origin';
    headers['access-control-allow-methods'] = 'GET, OPTIONS';
  }
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405, headers });

  let online = 0;
  if (env.PRESENCE) {
    try {
      const stub = env.PRESENCE.get(env.PRESENCE.idFromName('global'));
      const res = await stub.fetch('https://presence.internal/count');
      const data = await res.json();
      online = Math.max(0, Number(data.online) || 0);
    } catch {
      online = 0;
    }
  }
  return new Response(JSON.stringify({ online }), { headers });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/stats') return handleStats(req, env);
    if (url.pathname === '/presence') {
      const allowed = allowedOrigins(env);
      if (allowed.length && !allowed.includes(req.headers.get('Origin'))) {
        return new Response('Forbidden', { status: 403 });
      }
      if (!env.PRESENCE) return new Response('Not Found', { status: 404 });
      const presence = env.PRESENCE.get(env.PRESENCE.idFromName('global'));
      return presence.fetch(req);
    }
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
    this.turnTimer = null;
    this.disconnectTimers = new Map();
    this.disconnectDeadlines = new Map();
    this.disconnectGraceMs = DISCONNECT_GRACE_MS;
    this.roomName = state.id?.name ? String(state.id.name).toUpperCase() : null;
    this.hostPid = null;
  }

  async fetch(req) {
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const url = new URL(req.url);
    const digits = url.searchParams.get('d') === '3' ? 3 : 4;
    const rawCap = Number(url.searchParams.get('p'));
    const capacity = rawCap >= 2 && rawCap <= 4 ? rawCap : 2;
    this.roomName = (url.searchParams.get('room') || '').toUpperCase();
    this.schedulePresenceSync();

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    server.addEventListener('message', (ev) => this.onMessage(server, ev.data, digits, capacity));
    server.addEventListener('close', () => this.onClose(server));
    server.addEventListener('error', () => this.onClose(server));

    return new Response(null, { status: 101, webSocket: client });
  }

  onMessage(ws, raw, digits, capacity) {
    if (typeof raw !== 'string' || raw.length > MAX_RAW) {
      this.sendError(ws, 'invalid');
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      this.sendError(ws, 'invalid');
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      this.sendError(ws, 'invalid');
      return;
    }

    switch (msg.t) {
      case 'join':
        this.onJoin(ws, msg, digits, capacity);
        return;
      case 'secret':
        this.onSecret(ws, msg);
        return;
      case 'locks':
        this.onLocks(ws, msg);
        return;
      case 'target':
        this.onTarget(ws, msg);
        return;
      case 'guess':
        this.onGuess(ws, msg);
        return;
      case 'rematch':
        this.onRematch(ws);
        return;
      case 'settings':
        this.onSettings(ws, msg);
        return;
      case 'start':
        this.onStart(ws);
        return;
      case 'leave':
        this.onLeave(ws);
        return;
      case 'ping':
        this.send(ws, { t: 'pong' });
        return;
      default:
        this.sendError(ws, 'invalid');
    }
  }

  onJoin(ws, msg, digits, capacity) {
    const pid = msg.pid;
    if (typeof pid !== 'string' || !PID_RE.test(pid)) {
      this.sendError(ws, 'invalid');
      return;
    }

    const current = this.playerFor(ws);
    if (current && this.byWs.get(ws) !== pid) {
      this.sendError(ws, 'invalid');
      return;
    }

    const name = String(msg.name ?? '').trim().slice(0, 12) || '플레이어';
    const existing = this.players.get(pid);

    if (existing) {
      this.clearDisconnectTimer(pid);
      const prev = existing.ws;
      this.byWs.delete(prev);
      if (prev !== ws) {
        try {
          prev.close(4000, 'replaced');
        } catch {}
      }
      existing.ws = ws;
      existing.name = name;
      existing.connected = true;
      this.byWs.set(ws, pid);
      if (
        (this.game.phase === 'playing' || this.game.phase === 'setup') &&
        this.game.turnEndsAt === null
      ) {
        this.syncTurnTimer({ reset: true });
      }
      this.ensureHost();
      this.broadcast();
      this.syncPresence();
      return;
    }

    if (this.players.size >= this.game.capacity) {
      this.sendError(ws, 'full');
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
    this.players.set(pid, { seat, name, ws, connected: true });
    this.byWs.set(ws, pid);
    if (!this.hostPid) this.hostPid = pid;

    this.broadcast();
    this.syncPresence();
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
    if (!player || player.ws !== ws) return;

    this.clearDisconnectTimer(pid);
    this.byWs.delete(ws);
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
    this.syncPresence();
  }

  onClose(ws) {
    const pid = this.byWs.get(ws);
    if (!pid) return;
    const player = this.players.get(pid);
    if (!player || player.ws !== ws) return;
    this.byWs.delete(ws);
    player.connected = false;
    player.ws = null;
    if (!player.left) this.beginDisconnectGrace(pid);
    if (this.game.phase === 'playing' || this.game.phase === 'setup') this.syncTurnTimer();
    this.broadcast();
    this.syncPresence();
  }

  beginDisconnectGrace(pid) {
    this.clearDisconnectTimer(pid);
    const ms = Math.max(0, this.disconnectGraceMs);
    const deadline = Date.now() + ms;
    this.disconnectDeadlines.set(pid, deadline);
    const id = setTimeout(() => this.onDisconnectTimeout(pid, id), ms);
    this.disconnectTimers.set(pid, id);
  }

  clearDisconnectTimer(pid) {
    const id = this.disconnectTimers.get(pid);
    if (id) clearTimeout(id);
    this.disconnectTimers.delete(pid);
    this.disconnectDeadlines.delete(pid);
  }

  onDisconnectTimeout(pid, id) {
    if (this.disconnectTimers.get(pid) !== id) return;
    this.disconnectTimers.delete(pid);
    this.disconnectDeadlines.delete(pid);
    const player = this.players.get(pid);
    if (!player || player.connected || player.left) return;

    if (this.game.phase === 'playing') {
      player.left = true;
      if (this.game.alive[player.seat]) this.forfeitSeat(player, 'disconnect');
    } else {
      this.removePlayer(pid);
    }
    this.ensureHost();
    this.broadcast();
    this.syncPresence();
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
    if (player.ws) this.byWs.delete(player.ws);
    this.players.delete(pid);
    if (this.players.size === 0) {
      this.clearTurnTimer();
      this.digits = null;
      this.game = createGame(4, 2);
      this.hostPid = null;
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
      this.digits = null;
      this.game = createGame(4, 2);
      this.hostPid = null;
      return;
    }
    const capacity = this.game.capacity;
    this.game = createGame(this.digits, capacity, setupMs, turnMs);
    this.game.phase = 'waiting';
    this.ensureHost();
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
    this.clearTurnTimer();
    if (!this.game) return;
    const phase = this.game.phase;
    if (phase !== 'playing' && phase !== 'setup') {
      this.game.turnEndsAt = null;
      return;
    }
    if (!this.bothConnected()) {
      this.game.turnEndsAt = null;
      return;
    }
    if (reset || !this.game.turnEndsAt) {
      this.game.turnEndsAt = Date.now() + (phase === 'setup' ? this.game.setupMs : this.game.turnMs);
    }
    this.scheduleTurnTimer();
  }

  scheduleTurnTimer() {
    this.clearTurnTimer();
    if (!this.game || !this.game.turnEndsAt) return;
    if (this.game.phase !== 'playing' && this.game.phase !== 'setup') return;
    const expected = this.game.turnEndsAt;
    const delay = Math.max(0, expected - Date.now());
    const id = setTimeout(() => this.onTurnTimeout(expected, id), delay);
    this.turnTimer = id;
  }

  clearTurnTimer() {
    if (this.turnTimer) {
      clearTimeout(this.turnTimer);
      this.turnTimer = null;
    }
  }

  onTurnTimeout(expected, id) {
    if (this.turnTimer !== id) return;
    this.turnTimer = null;
    if (
      !this.game ||
      this.game.turnEndsAt !== expected ||
      !this.bothConnected()
    ) {
      return;
    }
    if (this.game.phase === 'setup') {
      for (let seat = 0; seat < this.game.capacity; seat++) {
        if (this.game.secrets[seat] === null) {
          this.game.secrets[seat] = randomSecret(this.game.digits);
        }
      }
      startPlaying(this.game);
      this.syncTurnTimer({ reset: true });
      this.broadcast();
      return;
    }
    if (this.game.phase !== 'playing') return;
    const seat = this.game.turn;
    let target = this.game.target;
    if (target === null) target = autoTarget(this.game, seat);
    if (target === null) {
      this.syncTurnTimer({ reset: true });
      this.broadcast();
      return;
    }
    const num = makeAutoGuess(this.game, seat);
    const res = applyGuess(this.game, seat, num, { auto: true, target });
    if (!res.ok) {
      this.syncTurnTimer({ reset: true });
      this.broadcast();
      return;
    }
    this.syncTurnTimer();
    this.broadcast();
  }

  presencePromise() {
    if (!this.roomName || !this.env || !this.env.PRESENCE) return Promise.resolve(null);
    const pids = [...this.players.entries()]
      .filter(([, player]) => player.connected && !player.left)
      .map(([pid]) => pid);
    try {
      const stub = this.env.PRESENCE.get(this.env.PRESENCE.idFromName('global'));
      return stub.fetch('https://presence.internal/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ room: this.roomName, pids }),
      }).catch(() => {});
    } catch {
      return Promise.resolve(null);
    }
  }

  syncPresence() {
    const pending = this.presencePromise();
    if (this.state && typeof this.state.waitUntil === 'function') {
      this.state.waitUntil(pending);
    }
    if (this.players.size) this.schedulePresenceSync();
  }

  schedulePresenceSync() {
    if (!this.roomName || !this.state?.storage || typeof this.state.storage.setAlarm !== 'function') return;
    try {
      this.state.storage.setAlarm(Date.now() + 30_000);
    } catch {}
  }

  async alarm() {
    await this.presencePromise();
    if (this.players.size) this.schedulePresenceSync();
  }

  playerFor(ws) {
    const pid = this.byWs.get(ws);
    if (!pid) return null;
    const player = this.players.get(pid);
    if (!player || player.ws !== ws) return null;
    return player;
  }

  seatTaken(seat) {
    for (const player of this.players.values()) {
      if (player.seat === seat) return true;
    }
    return false;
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
      if (!player.connected) continue;
      this.send(player.ws, { t: 'state', ...viewFor(this.game, player.seat, players, now, hostSeat) });
    }
  }

  send(ws, obj) {
    try {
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
  constructor(state) {
    this.state = state;
    this.sessions = null;
    this.subs = new Set();
    this.watchTimer = null;
  }

  async load() {
    if (this.sessions) return;
    const raw = await this.state.storage.get('sessions');
    this.sessions = new Map(
      Array.isArray(raw)
        ? raw.filter((entry) => Array.isArray(entry) && typeof entry[0] === 'string')
        : [],
    );
  }

  prune(now) {
    let changed = false;
    for (const [key, seen] of this.sessions) {
      if (!Number.isFinite(seen) || now - seen > ONLINE_TTL_MS) {
        this.sessions.delete(key);
        changed = true;
      }
    }
    return changed;
  }

  async save() {
    await this.state.storage.put('sessions', [...this.sessions.entries()]);
  }

  sendOnline(ws) {
    const n = this.sessions ? this.sessions.size : 0;
    try {
      ws.send(JSON.stringify({ t: 'online', n }));
    } catch {
      this.subs.delete(ws);
    }
  }

  broadcast() {
    if (!this.sessions) return;
    const payload = JSON.stringify({ t: 'online', n: this.sessions.size });
    for (const ws of [...this.subs]) {
      try {
        ws.send(payload);
      } catch {
        this.subs.delete(ws);
      }
    }
  }

  startWatch() {
    if (this.watchTimer || !this.subs.size) return;
    this.watchTimer = setInterval(() => {
      if (!this.subs.size) {
        this.stopWatch();
        return;
      }
      if (this.prune(Date.now())) {
        this.save().catch(() => {});
        this.broadcast();
      }
    }, 30_000);
  }

  stopWatch() {
    if (this.watchTimer) {
      clearInterval(this.watchTimer);
      this.watchTimer = null;
    }
  }

  async fetch(req) {
    const url = new URL(req.url);
    await this.load();

    if (req.headers.get('Upgrade') === 'websocket') {
      if (url.pathname !== '/presence') return new Response('Not Found', { status: 404 });
      if (typeof WebSocketPair === 'undefined') {
        return new Response('WebSocket Unavailable', { status: 500 });
      }
      if (this.prune(Date.now())) await this.save();
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      this.subs.add(server);
      const drop = () => {
        this.subs.delete(server);
        if (!this.subs.size) this.stopWatch();
      };
      server.addEventListener('close', drop);
      server.addEventListener('error', drop);
      this.sendOnline(server);
      this.startWatch();
      return new Response(null, { status: 101, webSocket: client });
    }

    const now = Date.now();
    let changed = this.prune(now);

    if (url.pathname === '/sync') {
      if (req.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });
      let body;
      try {
        body = await req.json();
      } catch {
        return new Response('Bad Request', { status: 400 });
      }
      const room = String(body?.room || '').toUpperCase();
      if (!ROOM_RE.test(room) || !Array.isArray(body?.pids)) {
        return new Response('Bad Request', { status: 400 });
      }
      const prefix = room + ':';
      for (const key of [...this.sessions.keys()]) {
        if (key.startsWith(prefix)) {
          this.sessions.delete(key);
          changed = true;
        }
      }
      for (const pid of body.pids.slice(0, 8)) {
        if (typeof pid === 'string' && PID_RE.test(pid)) {
          this.sessions.set(prefix + pid, now);
        }
      }
      await this.save();
    } else if (url.pathname === '/count') {
      if (changed) await this.save();
    } else {
      return new Response('Not Found', { status: 404 });
    }

    this.broadcast();
    return new Response(JSON.stringify({ online: this.sessions.size }), {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
}
