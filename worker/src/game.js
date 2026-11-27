export const TURN_MS = 60_000;
export const SETUP_MS = 60_000;

export function isValidNum(num, digits) {
  if (typeof num !== 'string' || num.length !== digits) return false;
  const seen = new Set();
  for (const ch of num) {
    if (ch < '0' || ch > '9' || seen.has(ch)) return false;
    seen.add(ch);
  }
  return true;
}

export function judge(secret, guess) {
  let s = 0;
  let b = 0;
  for (let i = 0; i < guess.length; i++) {
    if (guess[i] === secret[i]) s++;
    else if (secret.includes(guess[i])) b++;
  }
  return { s, b };
}

export function isValidLocks(locks, digits) {
  if (!Array.isArray(locks) || locks.length !== digits) return false;
  const seen = new Set();
  for (const v of locks) {
    if (v === null) continue;
    if (typeof v !== 'string' || v.length !== 1 || v < '0' || v > '9') return false;
    if (seen.has(v)) return false;
    seen.add(v);
  }
  return true;
}

export function createGame(digits) {
  return {
    digits,
    phase: 'waiting',
    secrets: [null, null],
    hist: [[], []],
    locks: [Array(digits).fill(null), Array(digits).fill(null)],
    firstSeat: null,
    turn: null,
    turnEndsAt: null,
    lastChance: false,
    winnerSeat: null,
    rematchYou: false,
    rematchOpp: false,
  };
}

export function setSecret(game, seat, num) {
  if (game.phase !== 'setup') return { ok: false, error: 'phase' };
  if (game.secrets[seat] !== null) return { ok: false, error: 'already' };
  if (!isValidNum(num, game.digits)) return { ok: false, error: 'invalid' };
  game.secrets[seat] = num;
  return { ok: true };
}

export function setLocks(game, seat, locks) {
  if (seat !== 0 && seat !== 1) return { ok: false, error: 'invalid' };
  if (!isValidLocks(locks, game.digits)) return { ok: false, error: 'invalid' };
  game.locks[seat] = locks.map((v) => (v === null ? null : v));
  return { ok: true };
}

export function startPlaying(game, rand = Math.random, now = Date.now()) {
  game.firstSeat = rand() < 0.5 ? 0 : 1;
  game.turn = game.firstSeat;
  game.phase = 'playing';
  game.turnEndsAt = now + TURN_MS;
  return game;
}

export function randomSecret(digits, rand = Math.random) {
  const pool = '0123456789'.split('');
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, digits).join('');
}

export function makeAutoGuess(game, seat, rand = Math.random) {
  const digits = game.digits;
  const locks = game.locks[seat] || [];
  const out = Array(digits).fill(null);
  const used = new Set();
  for (let i = 0; i < digits; i++) {
    const v = locks[i];
    if (typeof v === 'string' && v >= '0' && v <= '9' && !used.has(v)) {
      out[i] = v;
      used.add(v);
    }
  }
  const pool = '0123456789'.split('').filter((d) => !used.has(d));
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  let p = 0;
  for (let i = 0; i < digits; i++) {
    if (out[i] === null) out[i] = pool[p++];
  }
  return out.join('');
}

export function applyGuess(game, seat, num, opts = {}) {
  if (game.phase !== 'playing') return { ok: false, error: 'phase' };
  if (game.turn !== seat) return { ok: false, error: 'not_your_turn' };
  if (!isValidNum(num, game.digits)) return { ok: false, error: 'invalid' };

  const now = opts.now ?? Date.now();
  const auto = !!opts.auto;
  const { s, b } = judge(game.secrets[1 - seat], num);
  const entry = { num, s, b };
  if (auto) entry.auto = true;
  game.hist[seat].push(entry);

  if (s === game.digits) {
    if (!game.lastChance) {
      if (seat === game.firstSeat) {
        game.lastChance = true;
        game.turn = 1 - seat;
      } else {
        game.winnerSeat = seat;
        game.phase = 'over';
      }
    } else {
      game.winnerSeat = null;
      game.phase = 'over';
    }
  } else if (game.lastChance) {
    game.winnerSeat = game.firstSeat;
    game.phase = 'over';
  } else {
    game.turn = 1 - seat;
  }

  game.turnEndsAt = game.phase === 'playing' ? now + TURN_MS : null;
  return { ok: true };
}

export function resetForRematch(game) {
  game.phase = 'setup';
  game.secrets = [null, null];
  game.hist = [[], []];
  game.locks = [Array(game.digits).fill(null), Array(game.digits).fill(null)];
  game.firstSeat = null;
  game.turn = null;
  game.turnEndsAt = null;
  game.lastChance = false;
  game.winnerSeat = null;
  game.rematchYou = false;
  game.rematchOpp = false;
  return game;
}

export function viewFor(game, seat, players, now = Date.now()) {
  const over = game.phase === 'over';
  const winner = game.winnerSeat === null ? 'draw' : game.winnerSeat === seat ? 'you' : 'opp';
  return {
    phase: game.phase,
    digits: game.digits,
    names: { you: players[seat].name, opp: players[1 - seat].name },
    oppConnected: players[1 - seat].connected,
    mySecret: game.secrets[seat],
    oppSecretSet: game.secrets[1 - seat] !== null,
    myTurn: game.phase === 'playing' && game.turn === seat,
    iAmFirst: game.firstSeat === seat,
    oppSolvedFirst: game.lastChance && game.firstSeat !== seat,
    mine: game.hist[seat].map((h) => ({ ...h })),
    theirs: game.hist[1 - seat].map((h) => ({ ...h })),
    turnLeftMs: (game.phase === 'playing' || game.phase === 'setup') && game.turnEndsAt
      ? Math.max(0, game.turnEndsAt - now)
      : null,
    rematchYou: seat === 0 ? game.rematchYou : game.rematchOpp,
    rematchOpp: seat === 0 ? game.rematchOpp : game.rematchYou,
    result: over ? { winner, oppSecret: game.secrets[1 - seat] } : null,
  };
}
