import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { Presence, Room } from '../src/index.js';

function fakeStorage() {
  const data = new Map();
  return {
    async get(key) {
      return data.get(key);
    },
    async put(key, value) {
      data.set(key, value);
    },
  };
}

function presenceRequest(path, init) {
  return new Request('https://presence.internal' + path, init);
}

test('Presence replaces a room roster and counts unique connected players', async () => {
  const presence = new Presence({ storage: fakeStorage() });

  let res = await presence.fetch(presenceRequest('/sync', {
    method: 'POST',
    body: JSON.stringify({ room: 'ABCD', pids: ['player_a', 'player_b'] }),
  }));
  assert.equal((await res.json()).online, 2);

  res = await presence.fetch(presenceRequest('/sync', {
    method: 'POST',
    body: JSON.stringify({ room: 'EFGH', pids: ['player_c'] }),
  }));
  assert.equal((await res.json()).online, 3);

  res = await presence.fetch(presenceRequest('/sync', {
    method: 'POST',
    body: JSON.stringify({ room: 'ABCD', pids: ['player_a'] }),
  }));
  assert.equal((await res.json()).online, 2);

  res = await presence.fetch(presenceRequest('/sync', {
    method: 'POST',
    body: JSON.stringify({ room: 'ABCD', pids: [] }),
  }));
  assert.equal((await res.json()).online, 1);

  res = await presence.fetch(presenceRequest('/count'));
  assert.equal((await res.json()).online, 1);
});

test('Presence prunes stale sessions from the online count', async () => {
  const presence = new Presence({ storage: fakeStorage() });
  await presence.load();
  presence.sessions.set('ABCD:player_a', Date.now() - 200_000);
  presence.sessions.set('ABCD:player_b', Date.now());

  const res = await presence.fetch(presenceRequest('/count'));
  assert.equal((await res.json()).online, 1);
});

test('Presence pushes online count updates to live subscribers', async () => {
  const presence = new Presence({ storage: fakeStorage() });
  const sent = [];
  const subscriber = { send: (raw) => sent.push(JSON.parse(raw)) };
  presence.subs.add(subscriber);

  await presence.fetch(presenceRequest('/sync', {
    method: 'POST',
    body: JSON.stringify({ room: 'ABCD', pids: ['player_a', 'player_b'] }),
  }));
  assert.deepEqual(sent.at(-1), { t: 'online', n: 2 });

  await presence.fetch(presenceRequest('/sync', {
    method: 'POST',
    body: JSON.stringify({ room: 'ABCD', pids: ['player_a'] }),
  }));
  assert.deepEqual(sent.at(-1), { t: 'online', n: 1 });
});

test('Room syncs only connected, present players to global presence', async () => {
  const calls = [];
  const waits = [];
  const env = {
    PRESENCE: {
      idFromName: () => 'global',
      get: () => ({
        fetch(url, init) {
          calls.push(JSON.parse(init.body));
          return Promise.resolve(new Response(JSON.stringify({ online: 0 })));
        },
      }),
    },
  };
  const room = new Room({ waitUntil: (p) => waits.push(p) }, env);
  room.roomName = 'ABCD';
  room.players.set('player_a', { seat: 0, connected: true, left: false });
  room.players.set('player_b', { seat: 1, connected: false, left: false });
  room.players.set('player_c', { seat: 2, connected: true, left: true });

  room.syncPresence();
  await Promise.all(waits);

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { room: 'ABCD', pids: ['player_a'] });
});

test('Room alarm refreshes presence and schedules the next refresh', async () => {
  const calls = [];
  let alarmAt = 0;
  const env = {
    PRESENCE: {
      idFromName: () => 'global',
      get: () => ({
        fetch(url, init) {
          calls.push(JSON.parse(init.body));
          return Promise.resolve(new Response(JSON.stringify({ online: 0 })));
        },
      }),
    },
  };
  const room = new Room({
    storage: { setAlarm: (at) => { alarmAt = at; } },
  }, env);
  room.roomName = 'ABCD';
  room.players.set('player_a', { seat: 0, connected: true, left: false });

  await room.alarm();

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { room: 'ABCD', pids: ['player_a'] });
  assert.ok(alarmAt > Date.now());
});

test('/stats returns the global online count with CORS for the allowed origin', async () => {
  const env = {
    ALLOWED_ORIGIN: 'https://minimal1.github.io',
    PRESENCE: {
      idFromName: () => 'global',
      get: () => ({
        async fetch() {
          return new Response(JSON.stringify({ online: 7 }));
        },
      }),
    },
  };
  const res = await worker.fetch(new Request('https://worker.dev/stats', {
    headers: { Origin: 'https://minimal1.github.io' },
  }), env);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).online, 7);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://minimal1.github.io');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('/stats rejects a disallowed origin', async () => {
  const env = { ALLOWED_ORIGIN: 'https://minimal1.github.io' };
  const res = await worker.fetch(new Request('https://worker.dev/stats', {
    headers: { Origin: 'https://evil.example' },
  }), env);
  assert.equal(res.status, 403);
});
