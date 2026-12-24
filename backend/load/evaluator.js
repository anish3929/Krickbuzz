const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const WebSocket = require('ws');

const connections = new Set();
const extended = process.argv.includes('--extended');
const clients = extended ? 55 : 50;
const timeoutMs = 18_000;
const now = () => performance.timeOrigin + performance.now();

// Each server timestamp was taken between the request and response. Intersect
// these intervals and use the latest possible offset, even on an unsynced PC.
async function calibrate(base) {
  let lower = -Infinity;
  let upper = Infinity;
  for (let i = 0; i < 6; i++) {
    const sent = now();
    const response = await fetch(new URL('/api/health', base), { signal: AbortSignal.timeout(8000) });
    const received = now();
    const stamp = Number(response.headers.get('x-server-time'));
    assert.ok(response.ok && Number.isSafeInteger(stamp) && stamp > 0, 'Missing X-Server-Time');
    lower = Math.max(lower, stamp - received);
    upper = Math.min(upper, stamp + 1 - sent);
    await response.text();
  }
  assert.ok(lower <= upper, 'Inconsistent server clock samples');
  return { lower, upper };
}

async function verify(url) {
  const base = new URL(url);
  assert.ok(base.protocol === 'https:' || (base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname)),
    'Use HTTPS or a local loopback address');
  assert.equal(base.href, base.origin + '/', 'Pass just the site origin without a path or credentials');

  async function get(path) {
    const response = await fetch(new URL(path, base), { redirect: 'error', signal: AbortSignal.timeout(8000) });
    assert.equal(response.status, 200, path + ' failed');
    return path === '/' ? response.text() : response.json();
  }

  assert.match(await get('/'), /Krikbuzz Live/);
  assert.deepEqual(await get('/api/health'), { status: 'ok' });
  const readiness = await get('/api/health/ready');
  assert.equal(readiness.dependencies.database, 'ok');
  assert.ok((await get('/api/matches')).some(match => match.id === 'demo'));
  const score = await get('/api/matches/demo/scorecard');
  assert.ok(Number.isSafeInteger(score.seq));
  const before = await calibrate(base);

  const socketUrl = new URL('/ws', base);
  socketUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  socketUrl.searchParams.set('matchId', 'demo');
  let failure;
  let maxDispatchMs = 0;
  function subscribe(since) {
    socketUrl.searchParams.set('since', String(since));
    const socket = new WebSocket(socketUrl, { origin: base.origin, handshakeTimeout: 8000 });
    const state = { socket, cursor: since, replay: [], live: new Map(), legal: new Set(), stopped: false };
    connections.add(socket);
    socket.on('error', error => { failure = error; });
    socket.on('close', () => {
      connections.delete(socket);
      if (!state.stopped) failure = new Error('Unexpected socket close');
    });
    socket.on('message', data => {
      const arrived = now();
      try {
        const event = JSON.parse(data);
        if (event.type === 'sync') {
          assert.equal(state.sync, undefined, 'Duplicate sync');
          assert.equal(event.score.seq, state.cursor, 'Incomplete replay');
          state.sync = state.cursor;
        }
        if (event.type !== 'ball') return;
        assert.equal(event.seq, state.cursor + 1, 'Missing, repeated or out-of-order delivery');
        state.cursor = event.seq;
        if (state.sync === undefined) state.replay.push(event.seq);
        else {
          assert.ok(Number.isSafeInteger(event.committedAt), 'Missing server delivery timestamp');
          if (Number.isSafeInteger(event.dispatchedAt)) {
            maxDispatchMs = Math.max(maxDispatchMs, event.dispatchedAt - event.committedAt);
          }
          state.live.set(event.seq, arrived - event.committedAt);
          if (event.legal) state.legal.add(event.seq);
        }
      } catch (error) {
        failure = error;
      }
    });
    return state;
  }

  async function waitFor(predicate, label) {
    const deadline = Date.now() + timeoutMs;
    while (!predicate()) {
      if (failure) throw failure;
      if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label);
      await sleep(20);
    }
    if (failure) throw failure;
  }

  const group = Array.from({ length: clients }, () => subscribe(score.seq));
  await waitFor(() => group.every(peer => peer.sync !== undefined), '50 initial snapshots');
  const first = Math.max(...group.map(peer => peer.sync)) + 1;
  await waitFor(() => group.every(peer => peer.live.has(first)), 'the first live ball');
  const disconnected = group.slice(0, 5);
  for (const peer of disconnected) {
    peer.stopped = true;
    peer.socket.terminate();
  }
  const active = group.slice(5);
  await waitFor(() => active.every(peer => peer.live.has(first + 2)), 'two missed balls');
  const resumed = disconnected.map(() => subscribe(first));
  await waitFor(() => resumed.every(peer => peer.sync !== undefined), 'reconnection replay');
  for (const peer of resumed) {
    assert.deepEqual(peer.replay.slice(0, 2), [first + 1, first + 2]);
  }
  let final = Math.max(...resumed.map(peer => peer.sync)) + 1;
  const online = [...active, ...resumed];
  await waitFor(() => online.every(peer => peer.live.has(final)), 'live delivery after replay');
  if (extended) {
    let legal = 0;
    while (legal < 18) {
      final++;
      assert.ok(final - first <= 60, 'Too few legal deliveries');
      await waitFor(() => online.every(peer => peer.live.has(final)), 'extended delivery ' + final);
      if (active[0].legal.has(final)) legal++;
    }
  }
  for (const peer of active) {
    for (let seq = first; seq <= final; seq++) assert.ok(peer.live.has(seq), 'Missing live delivery');
  }
  const after = await calibrate(base);
  assert.ok(before.lower <= after.upper && after.lower <= before.upper, 'Clock drift during test');
  const offset = Math.max(before.upper, after.upper);
  const replay = await get('/api/matches/demo/balls?since=' + first);
  assert.deepEqual(replay.balls.slice(0, 2).map(ball => ball.seq), [first + 1, first + 2]);
  const latencies = [...group, ...resumed].flatMap(peer => [...peer.live.values()]);
  assert.ok(Math.min(...latencies) + offset >= -5, 'Delivery timestamp outside measured clock bounds');
  const perBall = new Map();
  const samples = new Map();
  const resumedPeers = new Set(resumed);
  for (const peer of [...group, ...resumed]) {
    for (const [seq, raw] of peer.live) {
      const row = perBall.get(seq) ?? { seq, clients: 0, maxMs: 0, maxResumedMs: 0, maxOriginalMs: 0 };
      const field = resumedPeers.has(peer) ? 'maxResumedMs' : 'maxOriginalMs';
      row[field] = Math.max(row[field], Math.ceil(raw + offset));
      row.clients++;
      if (!samples.has(seq)) samples.set(seq, []);
      samples.get(seq).push(Math.ceil(raw + offset));
      row.maxMs = Math.max(row.maxMs, Math.ceil(raw + offset));
      perBall.set(seq, row);
    }
  }
  for (const [seq, times] of samples) {
    times.sort((a, b) => a - b);
    Object.assign(perBall.get(seq), {
      minMs: times[0], medianMs: times[Math.floor(times.length / 2)],
      p95Ms: times[Math.ceil(times.length * 0.95) - 1], late: times.filter(t => t >= 1000).length
    });
  }
  for (let seq = first; seq <= final; seq++) {
    const expected = seq === first ? clients : active.length + resumed.filter(peer => peer.sync < seq).length;
    assert.equal(perBall.get(seq)?.clients, expected, 'Incomplete delivery for sequence ' + seq);
  }
  const result = {
    site: base.origin, clients, reconnected: resumed.length, replayed: resumed.map(peer => peer.replay.length),
    firstLiveSeq: first, lastLiveSeq: final, liveDeliveries: latencies.length,
    clockOffsetRangeMs: [Math.floor(Math.min(before.lower, after.lower)), Math.ceil(offset)],
    maxDeliveryMs: Math.ceil(Math.max(...latencies) + offset), maxDispatchMs, dependencies: readiness.dependencies,
    perBall: [...perBall.values()].sort((a, b) => a.seq - b.seq)
  };
  console.log(JSON.stringify(result, null, 2));
  assert.ok(result.maxDeliveryMs < 1000, 'At least one live delivery took one second or more');
}

verify(process.argv[2]).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
}).finally(() => {
  for (const socket of connections) socket.terminate();
});
