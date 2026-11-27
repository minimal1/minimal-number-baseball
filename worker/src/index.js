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
  viewFor,
  SETUP_MS,
  TURN_MS,
} from './game.js';

const ROOM_RE = /^[A-Z0-9]{4,8}$/;
const PID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const MAX_RAW = 300;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/ws') return new Response('Not Found', { status: 404 });

    const allowed = (env.ALLOWED_ORIGIN || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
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
  }

  async fetch(req) {
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const url = new URL(req.url);
    const digits = url.searchParams.get('d') === '3' ? 3 : 4;
    const rawCap = Number(url.searchParams.get('p'));
    const capacity = rawCap >= 2 && rawCap <= 4 ? rawCap : 2;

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
      this.broadcast();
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

    if (this.players.size === this.game.capacity && this.game.phase === 'waiting') {
      this.game.phase = 'setup';
      this.syncTurnTimer({ reset: true });
    }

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

    this.game.rematch[player.seat] = true;
    if (this.game.rematch.every(Boolean)) {
      resetForRematch(this.game);
    }
    this.syncTurnTimer();
    this.broadcast();
  }

  onClose(ws) {
    const player = this.playerFor(ws);
    if (!player) return;
    player.connected = false;
    this.byWs.delete(ws);
    if (this.game.phase === 'playing' || this.game.phase === 'setup') this.syncTurnTimer();
    this.broadcast();
  }

  bothConnected() {
    if (this.players.size !== this.game.capacity) return false;
    for (const player of this.players.values()) {
      const needsPlayer = this.game.phase !== 'playing' || this.game.alive[player.seat];
      if (needsPlayer && !player.connected) return false;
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
      this.game.turnEndsAt = Date.now() + (phase === 'setup' ? SETUP_MS : TURN_MS);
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
    }));
    for (const player of this.players.values()) {
      players[player.seat] = { name: player.name, connected: player.connected };
    }
    for (const player of this.players.values()) {
      if (!player.connected) continue;
      this.send(player.ws, { t: 'state', ...viewFor(this.game, player.seat, players) });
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
