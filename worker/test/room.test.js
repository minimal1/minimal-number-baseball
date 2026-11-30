import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/index.js';
import {
  createGame,
  isValidNum,
  setSecret,
  setLocks,
  setTarget,
  startPlaying,
  TURN_MS,
} from '../src/game.js';

function fakeState(initial) {
  const data = new Map();
  if (initial) data.set('room', structuredClone(initial));
  let alarmAt = null;
  return {
    data,
    alarmAt: () => alarmAt,
    storage: {
      async get(key) {
        return data.has(key) ? structuredClone(data.get(key)) : undefined;
      },
      async put(key, value) {
        data.set(key, structuredClone(value));
      },
      async setAlarm(at) {
        alarmAt = at;
      },
      async deleteAlarm() {
        alarmAt = null;
      },
      async getAlarm() {
        return alarmAt;
      },
    },
    sockets: [],
    acceptWebSocket(ws) {
      this.sockets.push(ws);
    },
    getWebSockets() {
      return this.sockets.slice();
    },
  };
}

function fakeWs(attachment = null) {
  return {
    sent: [],
    attachment,
    send(raw) { this.sent.push(JSON.parse(raw)); },
    close() {},
    serializeAttachment(value) {
      this.attachment = structuredClone(value);
    },
    deserializeAttachment() {
      return this.attachment ? structuredClone(this.attachment) : null;
    },
  };
}

function playingRoom() {
  const room = new Room({}, {});
  room.digits = 4;
  room.game = createGame(4);
  room.game.phase = 'setup';
  setSecret(room.game, 0, '1357');
  setSecret(room.game, 1, '2468');
  startPlaying(room.game, () => 0, Date.now());

  const ws0 = fakeWs();
  const ws1 = fakeWs();
  room.players.set('player0', { seat: 0, name: 'A', ws: ws0, connected: true });
  room.players.set('player1', { seat: 1, name: 'B', ws: ws1, connected: true });
  room.byWs.set(ws0, 'player0');
  room.byWs.set(ws1, 'player1');
  return { room, ws0, ws1 };
}

function setupRoom() {
  const room = new Room({}, {});
  room.digits = 4;
  room.game = createGame(4);
  room.game.phase = 'setup';

  const ws0 = fakeWs();
  const ws1 = fakeWs();
  room.players.set('player0', { seat: 0, name: 'A', ws: ws0, connected: true });
  room.players.set('player1', { seat: 1, name: 'B', ws: ws1, connected: true });
  room.byWs.set(ws0, 'player0');
  room.byWs.set(ws1, 'player1');
  return { room, ws0, ws1 };
}

function addFourPlayers(room) {
  const sockets = [];
  for (let i = 0; i < 4; i++) {
    const ws = fakeWs();
    sockets.push(ws);
    room.players.set('player' + i, { seat: i, name: 'P' + i, ws, connected: true });
    room.byWs.set(ws, 'player' + i);
  }
  return sockets;
}

test('Room alarm auto-pitches with locks preserved', async () => {
  const { room, ws0 } = playingRoom();
  try {
    setLocks(room.game, 0, [null, '3', null, '9']);
    room.game.turnEndsAt = Date.now() - 1;
    await room.alarm();

    assert.equal(room.game.hist[0].length, 1);
    const g = room.game.hist[0][0];
    assert.equal(g.auto, true);
    assert.equal(g.num[1], '3');
    assert.equal(g.num[3], '9');
    assert.equal(isValidNum(g.num, 4), true);
    assert.equal(room.game.turn, 1);

    const state = ws0.sent.filter((m) => m.t === 'state').at(-1);
    assert.ok(state);
    assert.ok(state.turnLeftMs > TURN_MS - 2000);
    assert.equal(state.mine[0].auto, true);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room pauses the clock on disconnect and restarts it on reconnect', () => {
  const { room, ws1 } = playingRoom();
  try {
    room.syncTurnTimer({ reset: true });
    assert.ok(room.game.turnEndsAt > Date.now());

    room.onClose(ws1);
    assert.equal(room.game.turnEndsAt, null);
    assert.equal(room.disconnectDeadlines.size, 1);

    room.onJoin(ws1, { pid: 'player1', name: 'B' }, 4);
    assert.ok(room.game.turnEndsAt > Date.now());
    assert.equal(room.disconnectDeadlines.size, 0);
    const state = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.ok(state.turnLeftMs > TURN_MS - 2000);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room setup alarm fills missing secrets and starts play', async () => {
  const { room, ws1 } = setupRoom();
  try {
    setSecret(room.game, 0, '1357');
    room.game.turnEndsAt = Date.now() - 1;
    await room.alarm();

    assert.equal(room.game.phase, 'playing');
    assert.equal(room.game.secrets[0], '1357');
    assert.equal(isValidNum(room.game.secrets[1], 4), true);
    assert.ok(room.game.turnEndsAt > Date.now() + TURN_MS - 2000);

    const state = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.ok(state);
    assert.equal(state.phase, 'playing');
    assert.equal(state.mySecret, room.game.secrets[1]);
    assert.equal(state.oppSecretSet, true);
    assert.equal(state.result, null);
    const { mySecret, ...rest } = state;
    assert.equal(JSON.stringify(rest).includes('1357'), false);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room waits for start, then pauses the setup clock on disconnect', () => {
  const state = fakeState();
  const room = new Room(state, {});
  try {
    room.digits = 4;
    room.game = createGame(4);
    const ws0 = fakeWs();
    const ws1 = fakeWs();
    room.players.set('player0', { seat: 0, name: 'A', ws: ws0, connected: true });
    room.byWs.set(ws0, 'player0');

    room.onJoin(ws1, { pid: 'player1', name: 'B' }, 4);
    assert.equal(room.game.phase, 'waiting');
    assert.equal(room.game.turnEndsAt, null);
    assert.equal(room.alarmAt, null);

    room.onStart(ws1);
    assert.equal(room.game.phase, 'setup');
    assert.ok(room.game.turnEndsAt > Date.now());
    assert.equal(room.alarmAt, room.game.turnEndsAt);

    room.onClose(ws1);
    assert.equal(room.game.turnEndsAt, null);
    assert.equal(room.alarmAt, room.disconnectDeadlines.get('player1'));

    room.onJoin(ws1, { pid: 'player1', name: 'B' }, 4);
    assert.ok(room.game.turnEndsAt > Date.now());
    assert.equal(room.alarmAt, room.game.turnEndsAt);
    const state = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.ok(state.turnLeftMs > 58000);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room rejects start until every seat is connected', () => {
  const room = new Room({}, {});
  try {
    const ws0 = fakeWs();
    const ws1 = fakeWs();
    room.onJoin(ws0, { pid: 'player0', name: 'A' }, 4, 2);
    room.onStart(ws0);
    assert.equal(room.game.phase, 'waiting');
    assert.ok(ws0.sent.some((m) => m.t === 'error' && m.code === 'invalid'));

    room.onJoin(ws1, { pid: 'player1', name: 'B' }, 4, 2);
    room.onClose(ws1);
    room.onStart(ws0);
    assert.equal(room.game.phase, 'waiting');
    assert.ok(ws0.sent.filter((m) => m.t === 'error' && m.code === 'invalid').length >= 2);
  } finally {
    room.clearDisconnectTimer('player1');
    room.clearTurnTimer();
  }
});

test('Room only lets the host start the game', () => {
  const room = new Room({}, {});
  try {
    const ws0 = fakeWs();
    const ws1 = fakeWs();
    room.onJoin(ws0, { pid: 'player0', name: 'A' }, 4, 2);
    room.onJoin(ws1, { pid: 'player1', name: 'B' }, 4, 2);
    assert.equal(room.hostPid, 'player0');

    const hostState = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.equal(hostState.isHost, false);
    assert.equal(hostState.players.find((p) => p.seat === 0).isHost, true);
    assert.equal(hostState.players.find((p) => p.seat === 1).isHost, false);

    room.onStart(ws1);
    assert.equal(room.game.phase, 'waiting');
    assert.ok(ws1.sent.some((m) => m.t === 'error' && m.code === 'not_host'));

    room.onStart(ws0);
    assert.equal(room.game.phase, 'setup');
  } finally {
    room.clearTurnTimer();
  }
});

test('Room hands the host role to the next player when the host leaves', () => {
  const room = new Room({}, {});
  try {
    const ws0 = fakeWs();
    const ws1 = fakeWs();
    room.onJoin(ws0, { pid: 'player0', name: 'A' }, 4, 2);
    room.onJoin(ws1, { pid: 'player1', name: 'B' }, 4, 2);
    room.onLeave(ws0);

    assert.equal(room.hostPid, 'player1');
    const state = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.equal(state.isHost, true);
    assert.equal(state.players.find((p) => p.seat === 1).isHost, true);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room waiting settings apply custom phase times and lock after start', () => {
  const room = new Room({}, {});
  try {
    const ws0 = fakeWs();
    room.onJoin(ws0, { pid: 'player0', name: 'A' }, 4, 2);
    assert.equal(room.game.phase, 'waiting');

    room.onSettings(ws0, { setupMin: 3, turnMin: 5 });
    assert.equal(room.game.setupMs, 180_000);
    assert.equal(room.game.turnMs, 300_000);
    let state = ws0.sent.filter((m) => m.t === 'state').at(-1);
    assert.equal(state.setupMin, 3);
    assert.equal(state.turnMin, 5);

    room.onSettings(ws0, { setupMin: 0, turnMin: 6 });
    assert.ok(ws0.sent.some((m) => m.t === 'error' && m.code === 'invalid'));

    const ws1 = fakeWs();
    room.onJoin(ws1, { pid: 'player1', name: 'B' }, 4, 2);
    assert.equal(room.game.phase, 'waiting');
    assert.equal(room.game.setupMs, 180_000);
    assert.equal(room.game.turnMs, 300_000);

    room.onStart(ws0);
    assert.equal(room.game.phase, 'setup');
    assert.equal(room.game.setupMs, 180_000);
    assert.equal(room.game.turnMs, 300_000);

    room.onSettings(ws1, { setupMin: 1, turnMin: 1 });
    assert.ok(ws1.sent.some((m) => m.t === 'error' && m.code === 'phase'));
    assert.equal(room.game.setupMs, 180_000);
    assert.equal(room.game.turnMs, 300_000);
    state = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.ok(state.turnLeftMs > 180_000 - 2000);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room starts a fresh setup clock after both players rematch', () => {
  const { room, ws0, ws1 } = playingRoom();
  try {
    room.game.phase = 'over';
    room.game.turnEndsAt = null;
    room.onRematch(ws0);
    assert.equal(room.game.phase, 'over');
    room.onRematch(ws1);

    assert.equal(room.game.phase, 'setup');
    assert.deepEqual(room.game.secrets, [null, null]);
    assert.ok(room.game.turnEndsAt > Date.now());
    assert.ok(room.game.turnEndsAt);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room accepts four players and rejects a fifth', () => {
  const room = new Room({}, {});
  try {
    const sockets = [];
    for (let i = 0; i < 4; i++) {
      const ws = fakeWs();
      sockets.push(ws);
      room.onJoin(ws, { pid: 'player' + i, name: 'P' + i }, 4, 4);
    }
    assert.equal(room.players.size, 4);
    assert.equal(room.game.capacity, 4);
    assert.equal(room.game.phase, 'waiting');
    assert.equal(room.game.turnEndsAt, null);

    const state = sockets[0].sent.filter((m) => m.t === 'state').at(-1);
    assert.equal(state.capacity, 4);
    assert.equal(state.players.length, 4);

    room.onStart(sockets[0]);
    assert.equal(room.game.phase, 'setup');
    assert.ok(room.game.turnEndsAt);

    const fifth = fakeWs();
    room.onJoin(fifth, { pid: 'player4', name: 'E' }, 4, 4);
    assert.equal(room.players.size, 4);
    assert.ok(fifth.sent.some((m) => m.t === 'error' && m.code === 'full'));
  } finally {
    room.clearTurnTimer();
  }
});

test('Room accepts three players and starts a three player game', () => {
  const room = new Room({}, {});
  try {
    const sockets = [];
    for (let i = 0; i < 3; i++) {
      const ws = fakeWs();
      sockets.push(ws);
      room.onJoin(ws, { pid: 'player' + i, name: 'P' + i }, 4, 3);
    }
    assert.equal(room.players.size, 3);
    assert.equal(room.game.capacity, 3);
    assert.equal(room.game.phase, 'waiting');

    const state = sockets[2].sent.filter((m) => m.t === 'state').at(-1);
    assert.equal(state.capacity, 3);
    assert.equal(state.players.length, 3);

    room.onStart(sockets[0]);
    assert.equal(room.game.phase, 'setup');

    const fourth = fakeWs();
    room.onJoin(fourth, { pid: 'player3', name: 'E' }, 4, 3);
    assert.equal(room.players.size, 3);
    assert.ok(fourth.sent.some((m) => m.t === 'error' && m.code === 'full'));
  } finally {
    room.clearTurnTimer();
  }
});

test('Room four player setup alarm fills every missing secret', async () => {
  const room = new Room({}, {});
  try {
    room.digits = 4;
    room.game = createGame(4, 4);
    room.game.phase = 'setup';
    addFourPlayers(room);
    setSecret(room.game, 0, '1234');
    room.game.turnEndsAt = Date.now() - 1;
    await room.alarm();

    assert.equal(room.game.phase, 'playing');
    assert.equal(room.game.secrets[0], '1234');
    for (let seat = 1; seat < 4; seat++) {
      assert.equal(isValidNum(room.game.secrets[seat], 4), true);
    }
    assert.ok(room.game.turnEndsAt > Date.now() + TURN_MS - 2000);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room four player alarm aims at the selected target with locks intact', async () => {
  const room = new Room({}, {});
  try {
    room.digits = 4;
    room.game = createGame(4, 4);
    room.game.phase = 'setup';
    addFourPlayers(room);
    setSecret(room.game, 0, '1234');
    setSecret(room.game, 1, '5678');
    setSecret(room.game, 2, '9012');
    setSecret(room.game, 3, '3456');
    startPlaying(room.game, () => 0, Date.now());
    setLocks(room.game, 0, [null, '3', null, '9']);
    setTarget(room.game, 0, 3);
    room.game.turnEndsAt = Date.now() - 1;
    await room.alarm();

    const g = room.game.log.at(-1);
    assert.ok(g);
    assert.equal(g.by, 0);
    assert.equal(g.target, 3);
    assert.equal(g.auto, true);
    assert.equal(g.num[1], '3');
    assert.equal(g.num[3], '9');
    assert.equal(isValidNum(g.num, 4), true);
  } finally {
    room.clearTurnTimer();
  }
});

test('Room four player rematch waits for all four players', () => {
  const room = new Room({}, {});
  try {
    room.digits = 4;
    room.game = createGame(4, 4);
    room.game.phase = 'over';
    const sockets = addFourPlayers(room);
    room.onRematch(sockets[0]);
    room.onRematch(sockets[1]);
    room.onRematch(sockets[2]);
    assert.equal(room.game.phase, 'over');
    room.onRematch(sockets[3]);
    assert.equal(room.game.phase, 'setup');
    assert.deepEqual(room.game.secrets, [null, null, null, null]);
    assert.ok(room.game.turnEndsAt > Date.now());
  } finally {
    room.clearTurnTimer();
  }
});

test('Room leave during play forfeits and awards the win to the opponent', () => {
  const { room, ws0, ws1 } = playingRoom();
  try {
    room.onLeave(ws0);

    assert.equal(room.game.phase, 'over');
    assert.equal(room.game.winnerSeat, 1);
    assert.equal(room.game.endReason, 'forfeit');
    assert.equal(room.game.leftSeat, 0);
    assert.equal(room.players.get('player0').left, true);

    const state = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.equal(state.result.winner, 'you');
    assert.equal(state.result.reason, 'forfeit');
    assert.equal(state.result.leftName, 'A');
    assert.equal(state.phase, 'over');
  } finally {
    room.clearTurnTimer();
    room.clearDisconnectTimer('player0');
    room.clearDisconnectTimer('player1');
  }
});

test('Room disconnect grace forfeits after the deadline', async () => {
  const { room, ws0, ws1 } = playingRoom();
  try {
    room.disconnectGraceMs = 5000;
    room.onClose(ws0);
    assert.equal(room.game.phase, 'playing');
    assert.equal(room.game.turnEndsAt, null);

    const during = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.ok(during.players[0].graceLeftMs > 0);

    room.disconnectDeadlines.set('player0', Date.now() - 1);
    await room.alarm();
    assert.equal(room.game.phase, 'over');
    assert.equal(room.game.winnerSeat, 1);
    assert.equal(room.game.endReason, 'disconnect');

    const state = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.equal(state.result.reason, 'disconnect');
    assert.equal(state.result.winner, 'you');
  } finally {
    room.clearTurnTimer();
    room.clearDisconnectTimer('player0');
    room.clearDisconnectTimer('player1');
  }
});

test('Room reconnect within the grace period cancels the forfeit', async () => {
  const { room, ws0 } = playingRoom();
  try {
    room.disconnectGraceMs = 5000;
    room.onClose(ws0);
    const again = fakeWs();
    room.onJoin(again, { pid: 'player0', name: 'A' }, 4);

    assert.equal(room.disconnectDeadlines.size, 0);
    assert.equal(room.game.phase, 'playing');
    await room.alarm();
    assert.equal(room.game.phase, 'playing');
    assert.equal(room.players.get('player0').connected, true);
  } finally {
    room.clearTurnTimer();
    room.clearDisconnectTimer('player0');
    room.clearDisconnectTimer('player1');
  }
});

test('Room leave during setup returns the remaining player to the lobby', () => {
  const { room, ws0, ws1 } = setupRoom();
  try {
    room.onLeave(ws0);

    assert.equal(room.players.has('player0'), false);
    assert.equal(room.players.size, 1);
    assert.equal(room.game.phase, 'waiting');

    const state = ws1.sent.filter((m) => m.t === 'state').at(-1);
    assert.equal(state.phase, 'waiting');
    assert.equal(state.names.you, 'B');
  } finally {
    room.clearTurnTimer();
    room.clearDisconnectTimer('player0');
    room.clearDisconnectTimer('player1');
  }
});

test('Room four player leave eliminates the seat and advances the turn', () => {
  const room = new Room({}, {});
  try {
    room.digits = 4;
    room.game = createGame(4, 4);
    room.game.phase = 'setup';
    const sockets = addFourPlayers(room);
    setSecret(room.game, 0, '1234');
    setSecret(room.game, 1, '5678');
    setSecret(room.game, 2, '9012');
    setSecret(room.game, 3, '3456');
    startPlaying(room.game, () => 0, Date.now());

    room.onLeave(sockets[0]);
    assert.equal(room.game.phase, 'playing');
    assert.deepEqual(room.game.alive, [false, true, true, true]);
    assert.equal(room.game.turn, 1);
    assert.equal(room.game.target, null);
  } finally {
    room.clearTurnTimer();
    for (let i = 0; i < 4; i++) room.clearDisconnectTimer('player' + i);
  }
});
