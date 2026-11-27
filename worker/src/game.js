export const TURN_MS = 60_000;
export const SETUP_MS = 60_000;
export const PHASE_MIN_MS = 60_000;
export const PHASE_MAX_MS = 300_000;
export const MAX_CAPACITY = 4;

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

function clampPhaseMs(value, fallback) {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(PHASE_MAX_MS, Math.max(PHASE_MIN_MS, Math.round(value)));
}

export function createGame(digits, capacity = 2, setupMs = SETUP_MS, turnMs = TURN_MS) {
  const cap = capacity >= 2 && capacity <= MAX_CAPACITY ? capacity : 2;
  return {
    digits,
    capacity: cap,
    setupMs: clampPhaseMs(setupMs, SETUP_MS),
    turnMs: clampPhaseMs(turnMs, TURN_MS),
    phase: 'waiting',
    secrets: Array(cap).fill(null),
    hist: Array.from({ length: cap }, () => []),
    locks: Array.from({ length: cap }, () => Array(digits).fill(null)),
    alive: Array(cap).fill(true),
    log: [],
    firstSeat: null,
    turn: null,
    target: null,
    turnEndsAt: null,
    lastChance: false,
    winnerSeat: null,
    endReason: null,
    leftSeat: null,
    rematch: Array(cap).fill(false),
  };
}

export function setTimes(game, setupMin, turnMin) {
  if (game.phase !== 'waiting') return { ok: false, error: 'phase' };
  if (
    !Number.isInteger(setupMin) ||
    !Number.isInteger(turnMin) ||
    setupMin < 1 ||
    setupMin > 5 ||
    turnMin < 1 ||
    turnMin > 5
  ) {
    return { ok: false, error: 'invalid' };
  }
  game.setupMs = setupMin * 60_000;
  game.turnMs = turnMin * 60_000;
  return { ok: true };
}

export function startSetup(game) {
  if (game.phase !== 'waiting') return { ok: false, error: 'phase' };
  game.phase = 'setup';
  return { ok: true };
}

export function setSecret(game, seat, num) {
  if (game.phase !== 'setup') return { ok: false, error: 'phase' };
  if (!game.alive[seat]) return { ok: false, error: 'invalid' };
  if (game.secrets[seat] !== null) return { ok: false, error: 'already' };
  if (!isValidNum(num, game.digits)) return { ok: false, error: 'invalid' };
  game.secrets[seat] = num;
  return { ok: true };
}

export function setLocks(game, seat, locks) {
  if (!Number.isInteger(seat) || seat < 0 || seat >= game.capacity) {
    return { ok: false, error: 'invalid' };
  }
  if (!isValidLocks(locks, game.digits)) return { ok: false, error: 'invalid' };
  game.locks[seat] = locks.map((v) => (v === null ? null : v));
  return { ok: true };
}

export function setTarget(game, seat, target) {
  if (game.phase !== 'playing') return { ok: false, error: 'phase' };
  if (game.turn !== seat) return { ok: false, error: 'not_your_turn' };
  if (
    !Number.isInteger(target) ||
    target < 0 ||
    target >= game.capacity ||
    target === seat ||
    !game.alive[target]
  ) {
    return { ok: false, error: 'invalid' };
  }
  game.target = target;
  return { ok: true };
}

function nextAlive(game, from) {
  for (let step = 1; step <= game.capacity; step++) {
    const seat = (from + step) % game.capacity;
    if (game.alive[seat]) return seat;
  }
  return from;
}

function aliveCount(game) {
  return game.alive.filter(Boolean).length;
}

export function autoTarget(game, seat, rand = Math.random) {
  const options = [];
  for (let i = 0; i < game.capacity; i++) {
    if (i !== seat && game.alive[i]) options.push(i);
  }
  if (!options.length) return null;
  return options[Math.min(options.length - 1, Math.floor(rand() * options.length))];
}

export function startPlaying(game, rand = Math.random, now = Date.now()) {
  const seat = Math.min(game.capacity - 1, Math.floor(rand() * game.capacity));
  game.firstSeat = game.alive[seat] ? seat : nextAlive(game, seat);
  game.turn = game.firstSeat;
  game.target = null;
  game.phase = 'playing';
  game.turnEndsAt = now + game.turnMs;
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
  let target = opts.target ?? game.target;
  if ((target === undefined || target === null) && game.capacity === 2) target = 1 - seat;
  if (
    !Number.isInteger(target) ||
    target < 0 ||
    target >= game.capacity ||
    target === seat ||
    !game.alive[target]
  ) {
    return { ok: false, error: 'invalid' };
  }

  const { s, b } = judge(game.secrets[target], num);
  const entry = { num, s, b };
  const feedEntry = { by: seat, target, num, s, b };
  if (game.capacity > 2) entry.target = target;
  if (auto) {
    entry.auto = true;
    feedEntry.auto = true;
  }

  if (game.capacity > 2) {
    if (s === game.digits) {
      game.alive[target] = false;
      entry.ko = true;
      feedEntry.ko = true;
      const survivors = aliveCount(game);
      if (survivors <= 1) {
        game.winnerSeat = seat;
        game.turn = null;
        game.target = null;
        game.phase = 'over';
        game.turnEndsAt = null;
      } else {
        game.turn = nextAlive(game, seat);
        game.target = null;
        game.turnEndsAt = now + game.turnMs;
      }
    } else {
      game.turn = nextAlive(game, seat);
      game.target = null;
      game.turnEndsAt = now + game.turnMs;
    }
    game.hist[seat].push(entry);
    game.log.push(feedEntry);
    return { ok: true };
  }

  game.hist[seat].push(entry);
  game.log.push(feedEntry);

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

  game.turnEndsAt = game.phase === 'playing' ? now + game.turnMs : null;
  return { ok: true };
}

export function resetForRematch(game) {
  game.phase = 'setup';
  game.secrets = Array(game.capacity).fill(null);
  game.hist = Array.from({ length: game.capacity }, () => []);
  game.locks = Array.from({ length: game.capacity }, () => Array(game.digits).fill(null));
  game.alive = Array(game.capacity).fill(true);
  game.log = [];
  game.firstSeat = null;
  game.turn = null;
  game.target = null;
  game.turnEndsAt = null;
  game.lastChance = false;
  game.winnerSeat = null;
  game.endReason = null;
  game.leftSeat = null;
  game.rematch = Array(game.capacity).fill(false);
  return game;
}

export function viewFor(game, seat, players, now = Date.now(), hostSeat = null) {
  const cap = game.capacity;
  const over = game.phase === 'over';
  const base = players[seat] || { name: null, connected: false };
  const opp = players[1 - seat] || { name: null, connected: false };
  const winner = game.winnerSeat === null ? 'draw' : game.winnerSeat === seat ? 'you' : 'opp';
  return {
    phase: game.phase,
    digits: game.digits,
    capacity: cap,
    isHost: hostSeat === seat,
    setupMin: Math.round(game.setupMs / 60_000),
    turnMin: Math.round(game.turnMs / 60_000),
    names: { you: base.name, opp: cap === 2 ? opp.name : null },
    oppConnected: cap === 2 ? !!opp.connected : false,
    mySecret: game.secrets[seat],
    oppSecretSet: cap === 2 ? game.secrets[1 - seat] !== null : false,
    myTurn: game.phase === 'playing' && game.turn === seat,
    iAmFirst: game.firstSeat === seat,
    oppSolvedFirst: cap === 2 && game.lastChance && game.firstSeat !== seat,
    mine: game.hist[seat].map((h) => ({ ...h })),
    theirs: cap === 2
      ? game.hist[1 - seat].map((h) => ({ ...h }))
      : game.log.filter((h) => h.target === seat).map((h) => ({ ...h })),
    feed: game.log.map((h) => ({ ...h })),
    target: game.target,
    turnSeat: game.turn,
    winnerSeat: game.winnerSeat,
    players: Array.from({ length: cap }, (_, i) => {
      const p = players[i] || { name: null, connected: false };
      return {
        seat: i,
        name: p.name,
        connected: !!p.connected,
        alive: !!game.alive[i],
        secretSet: game.secrets[i] !== null,
        isMe: i === seat,
        isHost: i === hostSeat,
        isTurn: game.phase === 'playing' && game.turn === i,
        rematch: !!game.rematch[i],
        left: !!p.left,
        graceLeftMs: Number.isFinite(p.graceLeftMs) ? Math.max(0, p.graceLeftMs) : null,
      };
    }),
    turnLeftMs: (game.phase === 'playing' || game.phase === 'setup') && game.turnEndsAt
      ? Math.max(0, game.turnEndsAt - now)
      : null,
    rematchYou: !!game.rematch[seat],
    rematchOpp: cap === 2 ? !!game.rematch[1 - seat] : false,
    myRematch: !!game.rematch[seat],
    rematchCount: game.rematch.filter(Boolean).length,
    result: over
      ? {
          winner: cap === 2
            ? winner
            : game.winnerSeat === null
              ? 'draw'
              : game.winnerSeat === seat
                ? 'you'
                : 'opp',
          oppSecret: cap === 2 ? game.secrets[1 - seat] : null,
          reason: game.endReason,
          leftSeat: game.leftSeat,
          leftName: game.leftSeat === null ? null : (players[game.leftSeat]?.name || null),
        }
      : null,
  };
}
