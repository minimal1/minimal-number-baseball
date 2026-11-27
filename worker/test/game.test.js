import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidNum,
  isValidLocks,
  judge,
  createGame,
  setSecret,
  setLocks,
  setTarget,
  startPlaying,
  randomSecret,
  applyGuess,
  makeAutoGuess,
  resetForRematch,
  setTimes,
  startSetup,
  viewFor,
  SETUP_MS,
  TURN_MS,
} from '../src/game.js';

const PLAYERS = [
  { name: 'A', connected: true },
  { name: 'B', connected: false },
];

const VIEW_KEYS = [
  'capacity',
  'digits',
  'feed',
  'iAmFirst',
  'isHost',
  'mine',
  'myRematch',
  'mySecret',
  'myTurn',
  'names',
  'oppConnected',
  'oppSecretSet',
  'oppSolvedFirst',
  'phase',
  'players',
  'rematchCount',
  'rematchOpp',
  'rematchYou',
  'result',
  'setupMin',
  'target',
  'theirs',
  'turnLeftMs',
  'turnMin',
  'turnSeat',
  'winnerSeat',
];

function ready(randVal = 0) {
  const game = createGame(4);
  game.phase = 'setup';
  assert.deepEqual(setSecret(game, 0, '1357'), { ok: true });
  assert.deepEqual(setSecret(game, 1, '2468'), { ok: true });
  startPlaying(game, () => randVal);
  return game;
}

function ready4() {
  const game = createGame(4, 4);
  game.phase = 'setup';
  assert.deepEqual(setSecret(game, 0, '1234'), { ok: true });
  assert.deepEqual(setSecret(game, 1, '5678'), { ok: true });
  assert.deepEqual(setSecret(game, 2, '9012'), { ok: true });
  assert.deepEqual(setSecret(game, 3, '3456'), { ok: true });
  startPlaying(game, () => 0);
  return game;
}

function ready3() {
  const game = createGame(4, 3);
  game.phase = 'setup';
  assert.deepEqual(setSecret(game, 0, '1234'), { ok: true });
  assert.deepEqual(setSecret(game, 1, '5678'), { ok: true });
  assert.deepEqual(setSecret(game, 2, '9012'), { ok: true });
  startPlaying(game, () => 0);
  return game;
}

test('judge counts strikes and balls', () => {
  assert.deepEqual(judge('1234', '1356'), { s: 1, b: 1 });
  assert.deepEqual(judge('1234', '1234'), { s: 4, b: 0 });
  assert.deepEqual(judge('1234', '4321'), { s: 0, b: 4 });
  assert.deepEqual(judge('1234', '5678'), { s: 0, b: 0 });
  assert.deepEqual(judge('123', '321'), { s: 1, b: 2 });
  assert.deepEqual(judge('123', '456'), { s: 0, b: 0 });
});

test('isValidNum accepts only unique digit strings of the right length', () => {
  assert.equal(isValidNum('1234', 4), true);
  assert.equal(isValidNum('0123', 4), true);
  assert.equal(isValidNum('123', 3), true);
  assert.equal(isValidNum('123', 4), false);
  assert.equal(isValidNum('12345', 4), false);
  assert.equal(isValidNum('1123', 4), false);
  assert.equal(isValidNum('12a4', 4), false);
  assert.equal(isValidNum('12 4', 4), false);
  assert.equal(isValidNum(1234, 4), false);
  assert.equal(isValidNum(null, 4), false);
});

test('isValidLocks accepts per-slot nulls and rejects duplicates or bad values', () => {
  assert.equal(isValidLocks([null, '3', null, '9'], 4), true);
  assert.equal(isValidLocks([null, null, null, null], 4), true);
  assert.equal(isValidLocks(['1', '2', '3', '4'], 4), true);
  assert.equal(isValidLocks([null, '3', null], 4), false);
  assert.equal(isValidLocks([null, '3', null, '3'], 4), false);
  assert.equal(isValidLocks([null, 3, null, 9], 4), false);
  assert.equal(isValidLocks([null, 'a', null, '9'], 4), false);
  assert.equal(isValidLocks('1234', 4), false);
});

test('setLocks stores a seat copy and rejects invalid shapes', () => {
  const game = createGame(4);
  assert.deepEqual(setLocks(game, 0, [null, '3', null, '9']), { ok: true });
  assert.deepEqual(game.locks[0], [null, '3', null, '9']);
  assert.deepEqual(game.locks[1], [null, null, null, null]);
  assert.deepEqual(setLocks(game, 0, [null, '3', null, '3']), { ok: false, error: 'invalid' });
  assert.deepEqual(setLocks(game, 2, [null, null, null, null]), { ok: false, error: 'invalid' });
});

test('makeAutoGuess keeps locks and fills the rest with unique digits', () => {
  const game = createGame(4);
  setLocks(game, 0, [null, '3', null, '9']);
  const num = makeAutoGuess(game, 0, () => 0);
  assert.equal(num.length, 4);
  assert.equal(num[1], '3');
  assert.equal(num[3], '9');
  assert.equal(isValidNum(num, 4), true);

  setLocks(game, 0, ['1', '2', '3', '4']);
  assert.equal(makeAutoGuess(game, 0, () => 0), '1234');

  const three = createGame(3);
  setLocks(three, 1, [null, '7', null]);
  const auto3 = makeAutoGuess(three, 1, () => 0.25);
  assert.equal(auto3[1], '7');
  assert.equal(isValidNum(auto3, 3), true);
});

test('randomSecret builds a unique digit string for any size', () => {
  for (let i = 0; i < 100; i++) {
    assert.equal(isValidNum(randomSecret(4), 4), true);
    assert.equal(isValidNum(randomSecret(3), 3), true);
  }
  assert.equal(randomSecret(4, () => 0), '1234');
});

test('createGame starts waiting with empty state', () => {
  assert.deepEqual(createGame(4), {
    digits: 4,
    capacity: 2,
    setupMs: SETUP_MS,
    turnMs: TURN_MS,
    phase: 'waiting',
    secrets: [null, null],
    hist: [[], []],
    locks: [[null, null, null, null], [null, null, null, null]],
    alive: [true, true],
    log: [],
    firstSeat: null,
    turn: null,
    target: null,
    turnEndsAt: null,
    lastChance: false,
    winnerSeat: null,
    endReason: null,
    leftSeat: null,
    rematch: [false, false],
  });
});

test('createGame keeps phase times within one to five minutes', () => {
  const custom = createGame(4, 2, 180_000, 300_000);
  assert.equal(custom.setupMs, 180_000);
  assert.equal(custom.turnMs, 300_000);

  const low = createGame(4, 2, 1, 0);
  assert.equal(low.setupMs, 60_000);
  assert.equal(low.turnMs, 60_000);

  const high = createGame(4, 2, 999_999, 301_000);
  assert.equal(high.setupMs, 300_000);
  assert.equal(high.turnMs, 300_000);
});

test('setTimes updates waiting rooms and rejects invalid or started rooms', () => {
  const game = createGame(4);
  assert.deepEqual(setTimes(game, 3, 5), { ok: true });
  assert.equal(game.setupMs, 180_000);
  assert.equal(game.turnMs, 300_000);

  assert.deepEqual(setTimes(game, 0, 4), { ok: false, error: 'invalid' });
  assert.deepEqual(setTimes(game, 2, 6), { ok: false, error: 'invalid' });
  assert.deepEqual(setTimes(game, 2.5, 3), { ok: false, error: 'invalid' });

  game.phase = 'setup';
  assert.deepEqual(setTimes(game, 1, 1), { ok: false, error: 'phase' });
});

test('startSetup moves a waiting room into setup exactly once', () => {
  const game = createGame(4);
  assert.deepEqual(startSetup(game), { ok: true });
  assert.equal(game.phase, 'setup');
  assert.deepEqual(startSetup(game), { ok: false, error: 'phase' });
});

test('setSecret enforces phase, duplicates and validity', () => {
  const game = createGame(4);
  assert.deepEqual(setSecret(game, 0, '1234'), { ok: false, error: 'phase' });

  game.phase = 'setup';
  assert.deepEqual(setSecret(game, 0, '1123'), { ok: false, error: 'invalid' });
  assert.deepEqual(setSecret(game, 0, '123'), { ok: false, error: 'invalid' });
  assert.deepEqual(setSecret(game, 0, '1234'), { ok: true });
  assert.deepEqual(setSecret(game, 0, '5678'), { ok: false, error: 'already' });
  assert.deepEqual(setSecret(game, 1, '5678'), { ok: true });
  assert.equal(game.secrets[0], '1234');
  assert.equal(game.secrets[1], '5678');
});

test('startPlaying picks the first seat from rand', () => {
  const first = ready(0);
  assert.equal(first.phase, 'playing');
  assert.equal(first.firstSeat, 0);
  assert.equal(first.turn, 0);

  const second = createGame(3);
  second.phase = 'setup';
  startPlaying(second, () => 0.5);
  assert.equal(second.firstSeat, 1);
  assert.equal(second.turn, 1);
});

test('turn deadlines start and reset to 60 seconds, then clear when over', () => {
  const game = ready(0);
  assert.ok(game.turnEndsAt > Date.now());

  game.turnEndsAt = 1000;
  assert.deepEqual(applyGuess(game, 0, '0123', { now: 5000 }), { ok: true });
  assert.equal(game.turnEndsAt, 5000 + TURN_MS);
  assert.deepEqual(applyGuess(game, 1, '9876', { now: 7000 }), { ok: true });
  assert.equal(game.turnEndsAt, 7000 + TURN_MS);

  game.turnEndsAt = 2000;
  assert.deepEqual(applyGuess(game, 0, '2468', { now: 9000 }), { ok: true });
  assert.equal(game.phase, 'playing');
  assert.equal(game.lastChance, true);
  assert.equal(game.turnEndsAt, 9000 + TURN_MS);

  assert.deepEqual(applyGuess(game, 1, '9876', { now: 11000 }), { ok: true });
  assert.equal(game.phase, 'over');
  assert.equal(game.turnEndsAt, null);
});

test('custom attack time is used for every turn deadline', () => {
  const game = createGame(4, 2, 120_000, 180_000);
  game.phase = 'setup';
  setSecret(game, 0, '1357');
  setSecret(game, 1, '2468');
  const started = Date.now();
  startPlaying(game, () => 0, started);
  assert.equal(game.turnEndsAt, started + 180_000);

  assert.deepEqual(applyGuess(game, 0, '0123', { now: 5000 }), { ok: true });
  assert.equal(game.turnEndsAt, 185_000);
});

test('auto guesses are marked on the record without changing normal records', () => {
  const game = ready(0);
  assert.deepEqual(applyGuess(game, 0, '0123', { auto: true, now: 5000 }), { ok: true });
  assert.deepEqual(game.hist[0][0], { num: '0123', s: 0, b: 1, auto: true });

  const normal = ready(0);
  applyGuess(normal, 0, '0123');
  assert.deepEqual(normal.hist[0][0], { num: '0123', s: 0, b: 1 });
});

test('first player solves, opponent misses, first player wins', () => {
  const game = ready(0);

  assert.deepEqual(applyGuess(game, 0, '2468'), { ok: true });
  assert.deepEqual(game.hist[0], [{ num: '2468', s: 4, b: 0 }]);
  assert.equal(game.lastChance, true);
  assert.equal(game.turn, 1);
  assert.equal(game.phase, 'playing');
  assert.equal(game.winnerSeat, null);

  assert.equal(viewFor(game, 0, PLAYERS).myTurn, false);
  assert.equal(viewFor(game, 0, PLAYERS).oppSolvedFirst, false);
  assert.equal(viewFor(game, 1, PLAYERS).myTurn, true);
  assert.equal(viewFor(game, 1, PLAYERS).oppSolvedFirst, true);

  assert.deepEqual(applyGuess(game, 1, '9876'), { ok: true });
  assert.equal(game.phase, 'over');
  assert.equal(game.winnerSeat, 0);
  assert.equal(viewFor(game, 0, PLAYERS).result.winner, 'you');
  assert.equal(viewFor(game, 1, PLAYERS).result.winner, 'opp');
});

test('both players solve in the same round: draw', () => {
  const game = ready(0);
  assert.deepEqual(applyGuess(game, 0, '2468'), { ok: true });
  assert.equal(game.turn, 1);
  assert.deepEqual(applyGuess(game, 1, '1357'), { ok: true });
  assert.equal(game.phase, 'over');
  assert.equal(game.winnerSeat, null);
  assert.equal(viewFor(game, 0, PLAYERS).result.winner, 'draw');
  assert.equal(viewFor(game, 1, PLAYERS).result.winner, 'draw');
});

test('second player wins by solving before the first player', () => {
  const game = ready(0);
  assert.deepEqual(applyGuess(game, 0, '0123'), { ok: true });
  assert.equal(game.turn, 1);
  assert.equal(game.lastChance, false);

  assert.deepEqual(applyGuess(game, 1, '1357'), { ok: true });
  assert.equal(game.phase, 'over');
  assert.equal(game.winnerSeat, 1);
  assert.equal(game.lastChance, false);
  assert.equal(viewFor(game, 1, PLAYERS).result.winner, 'you');
});

test('applyGuess rejects wrong phase, wrong turn and invalid numbers', () => {
  const waiting = createGame(4);
  assert.deepEqual(applyGuess(waiting, 0, '1234'), { ok: false, error: 'phase' });

  const game = ready(0);
  assert.deepEqual(applyGuess(game, 1, '1234'), { ok: false, error: 'not_your_turn' });
  assert.deepEqual(applyGuess(game, 0, '1123'), { ok: false, error: 'invalid' });
  assert.deepEqual(applyGuess(game, 0, '1234'), { ok: true });
  assert.deepEqual(applyGuess(game, 0, '5678'), { ok: false, error: 'not_your_turn' });
});

test('guesses are rejected once the game is over', () => {
  const game = ready(0);
  applyGuess(game, 0, '2468');
  applyGuess(game, 1, '9876');
  assert.deepEqual(applyGuess(game, 1, '1357'), { ok: false, error: 'phase' });
  assert.deepEqual(applyGuess(game, 0, '1357'), { ok: false, error: 'phase' });
});

test('three digit game reaches the same outcomes', () => {
  const game = createGame(3);
  game.phase = 'setup';
  setSecret(game, 0, '123');
  setSecret(game, 1, '456');
  startPlaying(game, () => 0.9);
  assert.equal(game.firstSeat, 1);
  assert.deepEqual(applyGuess(game, 1, '123'), { ok: true });
  assert.equal(game.lastChance, true);
  assert.equal(game.turn, 0);
  assert.deepEqual(applyGuess(game, 0, '654'), { ok: true });
  assert.equal(game.phase, 'over');
  assert.equal(game.winnerSeat, 1);
});

test('resetForRematch clears the board but keeps digits', () => {
  const game = ready(0);
  applyGuess(game, 0, '2468');
  applyGuess(game, 1, '9876');
  game.rematch = [true, true];

  resetForRematch(game);
  assert.equal(game.digits, 4);
  assert.equal(game.phase, 'setup');
  assert.deepEqual(game.secrets, [null, null]);
  assert.deepEqual(game.hist, [[], []]);
  assert.deepEqual(game.locks, [[null, null, null, null], [null, null, null, null]]);
  assert.equal(game.firstSeat, null);
  assert.equal(game.turn, null);
  assert.equal(game.turnEndsAt, null);
  assert.equal(game.lastChance, false);
  assert.equal(game.winnerSeat, null);
  assert.deepEqual(game.rematch, [false, false]);
  assert.deepEqual(game.alive, [true, true]);
  assert.deepEqual(game.log, []);
  assert.equal(game.target, null);
  assert.equal(viewFor(game, 0, PLAYERS).result, null);
  assert.deepEqual(setSecret(game, 0, '4321'), { ok: true });
});

test('viewFor exposes the turn clock but never locks or the opponent secret', () => {
  const game = ready(0);
  game.turnEndsAt = 100000;
  setLocks(game, 0, ['9', '3', null, null]);
  setLocks(game, 1, ['2', '4', '6', '8']);

  const you = viewFor(game, 0, PLAYERS, 40000);
  assert.equal(you.turnLeftMs, 60000);
  assert.equal(JSON.stringify(you).includes('"locks"'), false);
  assert.equal(JSON.stringify(you).includes('2468'), false);

  game.turnEndsAt = null;
  assert.equal(viewFor(game, 0, PLAYERS, 40000).turnLeftMs, null);

  game.phase = 'over';
  game.winnerSeat = 0;
  game.turnEndsAt = 50000;
  assert.equal(viewFor(game, 0, PLAYERS, 40000).turnLeftMs, null);
});

test('viewFor exposes the setup clock before play starts', () => {
  const game = createGame(4);
  game.phase = 'setup';
  game.turnEndsAt = 100000;
  assert.equal(viewFor(game, 0, PLAYERS, 40000).turnLeftMs, 60000);
  assert.equal(viewFor(game, 1, PLAYERS, 100000).turnLeftMs, 0);
});

test('viewFor returns exactly the expected fields per seat', () => {
  const game = createGame(4);
  game.phase = 'setup';
  setSecret(game, 0, '1357');

  const you = viewFor(game, 0, PLAYERS);
  assert.deepEqual(Object.keys(you).sort(), VIEW_KEYS);
  assert.equal(you.phase, 'setup');
  assert.equal(you.digits, 4);
  assert.deepEqual(you.names, { you: 'A', opp: 'B' });
  assert.equal(you.oppConnected, false);
  assert.equal(you.mySecret, '1357');
  assert.equal(you.oppSecretSet, false);
  assert.equal(you.myTurn, false);
  assert.equal(you.iAmFirst, false);
  assert.equal(you.oppSolvedFirst, false);
  assert.equal(you.isHost, false);
  assert.deepEqual(you.mine, []);
  assert.deepEqual(you.theirs, []);
  assert.equal(you.turnLeftMs, null);
  assert.equal(you.rematchYou, false);
  assert.equal(you.rematchOpp, false);
  assert.equal(you.result, null);

  const opp = viewFor(game, 1, PLAYERS);
  assert.deepEqual(opp.names, { you: 'B', opp: 'A' });
  assert.equal(opp.oppConnected, true);
  assert.equal(opp.mySecret, null);
  assert.equal(opp.oppSecretSet, true);
});

test('opponent secret never leaks before the game is over', () => {
  const game = ready(0);
  assert.equal(JSON.stringify(viewFor(game, 0, PLAYERS)).includes('2468'), false);
  assert.equal(JSON.stringify(viewFor(game, 1, PLAYERS)).includes('1357'), false);

  applyGuess(game, 0, '0123');
  assert.equal(JSON.stringify(viewFor(game, 1, PLAYERS)).includes('1357'), false);

  applyGuess(game, 1, '9876');
  assert.equal(JSON.stringify(viewFor(game, 0, PLAYERS)).includes('2468'), false);
  assert.equal(JSON.stringify(viewFor(game, 1, PLAYERS)).includes('1357'), false);
});

test('result reveals the opponent secret only after the game is over', () => {
  const game = ready(0);
  applyGuess(game, 0, '2468');
  applyGuess(game, 1, '9876');

  const you = viewFor(game, 0, PLAYERS);
  assert.deepEqual(you.result, {
    winner: 'you',
    oppSecret: '2468',
    reason: null,
    leftSeat: null,
    leftName: null,
  });
  const opp = viewFor(game, 1, PLAYERS);
  assert.deepEqual(opp.result, {
    winner: 'opp',
    oppSecret: '1357',
    reason: null,
    leftSeat: null,
    leftName: null,
  });
  assert.equal(JSON.stringify(opp).includes('1357'), true);
});

test('history is reported from each seat perspective', () => {
  const game = ready(0);
  applyGuess(game, 0, '0123');
  applyGuess(game, 1, '9876');

  const you = viewFor(game, 0, PLAYERS);
  assert.deepEqual(you.mine, [{ num: '0123', s: 0, b: 1 }]);
  assert.deepEqual(you.theirs, [{ num: '9876', s: 0, b: 1 }]);

  const opp = viewFor(game, 1, PLAYERS);
  assert.deepEqual(opp.mine, [{ num: '9876', s: 0, b: 1 }]);
  assert.deepEqual(opp.theirs, [{ num: '0123', s: 0, b: 1 }]);
});

test('rematch flags map to the viewing seat', () => {
  const game = ready(0);
  game.rematch = [true, false];
  assert.equal(viewFor(game, 0, PLAYERS).rematchYou, true);
  assert.equal(viewFor(game, 0, PLAYERS).rematchOpp, false);
  assert.equal(viewFor(game, 1, PLAYERS).rematchYou, false);
  assert.equal(viewFor(game, 1, PLAYERS).rematchOpp, true);
  assert.equal(viewFor(game, 0, PLAYERS).myRematch, true);
  assert.equal(viewFor(game, 0, PLAYERS).rematchCount, 1);
  assert.equal(viewFor(game, 0, PLAYERS).iAmFirst, true);
  assert.equal(viewFor(game, 1, PLAYERS).iAmFirst, false);
});

test('four player games build four seats and start from a random seat', () => {
  const game = createGame(4, 4);
  assert.equal(game.capacity, 4);
  assert.equal(game.secrets.length, 4);
  assert.equal(game.hist.length, 4);
  assert.equal(game.locks.length, 4);
  assert.deepEqual(game.alive, [true, true, true, true]);

  const started = ready4();
  assert.equal(started.firstSeat, 0);
  assert.equal(started.turn, 0);
});

test('four player targeting rejects self, dead seats and wrong turns', () => {
  const game = ready4();
  assert.deepEqual(setTarget(game, 1, 2), { ok: false, error: 'not_your_turn' });
  assert.deepEqual(setTarget(game, 0, 0), { ok: false, error: 'invalid' });
  assert.deepEqual(setTarget(game, 0, 5), { ok: false, error: 'invalid' });
  assert.deepEqual(setTarget(game, 0, 2), { ok: true });
  assert.equal(game.target, 2);
});

test('four player hits eliminate the target and skip dead seats', () => {
  const game = ready4();

  assert.deepEqual(applyGuess(game, 0, '9012', { target: 2, now: 5000 }), { ok: true });
  assert.deepEqual(game.alive, [true, true, false, true]);
  assert.equal(game.winnerSeat, null);
  assert.equal(game.phase, 'playing');
  assert.equal(game.turn, 1);
  assert.equal(game.target, null);
  assert.equal(game.turnEndsAt, 5000 + TURN_MS);
  assert.deepEqual(game.hist[0][0], { num: '9012', s: 4, b: 0, target: 2, ko: true });
  assert.deepEqual(setTarget(game, 1, 2), { ok: false, error: 'invalid' });
  assert.deepEqual(setTarget(game, 1, 3), { ok: true });

  assert.deepEqual(applyGuess(game, 1, '3456', { target: 3, now: 6000 }), { ok: true });
  assert.deepEqual(game.alive, [true, true, false, false]);
  assert.equal(game.turn, 0);

  assert.deepEqual(applyGuess(game, 0, '5678', { target: 1, now: 7000 }), { ok: true });
  assert.equal(game.phase, 'over');
  assert.equal(game.winnerSeat, 0);
  assert.deepEqual(game.alive, [true, false, false, false]);
  assert.deepEqual(applyGuess(game, 0, '5678', { target: 1, now: 8000 }), { ok: false, error: 'phase' });
});

test('four player winner is the last survivor after a knockout', () => {
  const game = ready4();
  game.alive = [true, true, false, false];
  game.turn = 0;
  game.target = 1;
  assert.deepEqual(applyGuess(game, 0, '5678', { target: 1, now: 9000 }), { ok: true });
  assert.equal(game.phase, 'over');
  assert.equal(game.winnerSeat, 0);
  assert.deepEqual(game.alive, [true, false, false, false]);
  assert.equal(game.turn, null);
  assert.equal(game.turnEndsAt, null);
  assert.equal(viewFor(game, 0, PLAYERS).result.winner, 'you');
  assert.equal(viewFor(game, 1, PLAYERS).result.winner, 'opp');
});

test('four player feed is chronological and other secrets stay hidden', () => {
  const game = ready4();
  const before = JSON.stringify(viewFor(game, 0, PLAYERS));
  assert.equal(before.includes('5678'), false);
  assert.equal(before.includes('9012'), false);
  assert.equal(before.includes('3456'), false);

  applyGuess(game, 0, '0123', { target: 3, now: 5000 });
  applyGuess(game, 1, '9876', { target: 2, now: 6000 });
  const view = viewFor(game, 0, PLAYERS);
  assert.equal(view.feed.length, 2);
  assert.deepEqual(view.feed.map((e) => [e.by, e.target]), [[0, 3], [1, 2]]);
  assert.equal(JSON.stringify(view.players).includes('1234'), false);
});

test('three player games build three seats and support two knockouts', () => {
  const game = createGame(4, 3);
  assert.equal(game.capacity, 3);
  assert.equal(game.secrets.length, 3);
  assert.equal(game.hist.length, 3);
  assert.equal(game.locks.length, 3);
  assert.deepEqual(game.alive, [true, true, true]);

  const started = ready3();
  assert.equal(started.firstSeat, 0);
  assert.deepEqual(applyGuess(started, 0, '5678', { target: 1, now: 5000 }), { ok: true });
  assert.deepEqual(started.alive, [true, false, true]);
  assert.equal(started.phase, 'playing');
  assert.equal(started.turn, 2);

  assert.deepEqual(applyGuess(started, 2, '0123', { target: 0, now: 6000 }), { ok: true });
  assert.equal(started.turn, 0);
  assert.deepEqual(applyGuess(started, 0, '9012', { target: 2, now: 7000 }), { ok: true });
  assert.equal(started.phase, 'over');
  assert.equal(started.winnerSeat, 0);
  assert.deepEqual(started.alive, [true, false, false]);
});

test('three player views keep other secrets hidden and expose the host seat', () => {
  const game = ready3();
  const view = viewFor(game, 1, [
    { name: 'A', connected: true },
    { name: 'B', connected: true },
    { name: 'C', connected: true },
  ], Date.now(), 1);
  assert.equal(view.names.opp, null);
  assert.equal(view.oppConnected, false);
  assert.equal(view.isHost, true);
  assert.equal(view.players.find((p) => p.seat === 1).isHost, true);
  assert.equal(view.players.filter((p) => p.isHost).length, 1);
  assert.equal(JSON.stringify(view).includes('1234'), false);
  assert.equal(JSON.stringify(view).includes('9012'), false);
});
