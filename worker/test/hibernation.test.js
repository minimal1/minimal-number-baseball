import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/index.js';

function fakeState() {
  const data = new Map();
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
    send(raw) {
      this.sent.push(JSON.parse(raw));
    },
    close() {},
    serializeAttachment(value) {
      this.attachment = structuredClone(value);
    },
    deserializeAttachment() {
      return this.attachment ? structuredClone(this.attachment) : null;
    },
  };
}

async function startedRoom() {
  const state = fakeState();
  const room = new Room(state, {});
  await room.ensureLoaded();
  const ws0 = fakeWs();
  const ws1 = fakeWs();
  state.sockets.push(ws0, ws1);
  room.onJoin(ws0, { pid: 'player0', name: 'A' }, 4, 2);
  room.onJoin(ws1, { pid: 'player1', name: 'B' }, 4, 2);
  room.onStart(ws0);
  room.onSecret(ws0, { num: '1357' });
  room.onSecret(ws1, { num: '2468' });
  room.afterEvent();
  return { state, room, ws0, ws1 };
}

test('Room restores players, secrets and socket attachments after hibernation', async () => {
  const { state, ws0, ws1 } = await startedRoom();
  const revived = new Room(state, {});
  await revived.ensureLoaded();

  assert.equal(revived.digits, 4);
  assert.equal(revived.game.capacity, 2);
  assert.equal(revived.game.phase, 'playing');
  assert.equal(revived.game.secrets[0], '1357');
  assert.equal(revived.game.secrets[1], '2468');
  assert.equal(revived.players.size, 2);
  assert.equal(revived.hostPid, 'player0');
  assert.equal(revived.byWs.get(ws0), 'player0');
  assert.equal(revived.byWs.get(ws1), 'player1');
  assert.equal(revived.playerFor(ws0).seat, 0);
  assert.equal(revived.playerFor(ws1).seat, 1);

  revived.game.firstSeat = 1;
  revived.game.lastChance = false;
  revived.game.turn = 0;
  revived.game.target = null;
  await revived.webSocketMessage(ws0, JSON.stringify({ t: 'guess', num: '2468' }));
  assert.equal(revived.game.phase, 'over');
  assert.equal(revived.game.winnerSeat, 0);
  const stateMsg = ws0.sent.filter((m) => m.t === 'state').at(-1);
  assert.equal(stateMsg.result.winner, 'you');
  assert.equal(stateMsg.result.oppSecret, '2468');
});

test('Room persists an in-progress game and resumes its alarm', async () => {
  const { state, room, ws0 } = await startedRoom();
  const deadline = room.game.turnEndsAt;
  assert.equal(state.alarmAt(), deadline);
  assert.equal(state.data.get('room').game.phase, 'playing');

  room.game.turnEndsAt = Date.now() - 1;
  await room.alarm();

  assert.equal(room.game.hist[room.game.firstSeat].length, 1);
  assert.equal(room.game.hist[room.game.firstSeat][0].auto, true);
  assert.ok(room.game.turnEndsAt > Date.now());
  assert.equal(state.alarmAt(), room.game.turnEndsAt);
  assert.equal(state.data.get('room').game.hist[room.game.firstSeat][0].auto, true);
  assert.ok(ws0.sent.some((m) => m.t === 'state'));
  room.clearTurnTimer();
});

test('Room restores a disconnect deadline and forfeits when the alarm fires', async () => {
  const { state, room, ws0, ws1 } = await startedRoom();
  room.onClose(ws0);
  room.afterEvent();
  assert.equal(room.game.turnEndsAt, null);
  assert.ok(room.disconnectDeadlines.get('player0') > Date.now());

  state.sockets = [ws1];
  const revived = new Room(state, {});
  await revived.ensureLoaded();
  assert.equal(revived.players.get('player0').connected, false);
  assert.equal(revived.players.get('player1').connected, true);
  assert.equal(revived.game.turnEndsAt, null);
  assert.ok(revived.disconnectDeadlines.get('player0') > Date.now());

  revived.disconnectDeadlines.set('player0', Date.now() - 1);
  await revived.alarm();
  assert.equal(revived.game.phase, 'over');
  assert.equal(revived.game.winnerSeat, 1);
  assert.equal(revived.game.endReason, 'disconnect');
  const stateMsg = ws1.sent.filter((m) => m.t === 'state').at(-1);
  assert.equal(stateMsg.result.winner, 'you');
  assert.equal(revived.disconnectDeadlines.size, 0);
});
