process.env.DB_PATH = ':memory:';

const { EventEmitter } = require('node:events');
const db = require('./db');
const { createFanout, recordEvent } = require('./fanout');

function transport() {
  const observers = new Set();
  let drop = false;
  function makeClient() {
    const client = new EventEmitter();
    Object.assign(client, {
      duplicate: makeClient,
      async connect() { this.isOpen = this.isReady = true; this.emit('ready'); },
      async subscribe(channel, notify) { this.notify = notify; observers.add(notify); },
      async publish() { if (!drop) for (const notify of observers) notify(); },
      destroy() { observers.delete(this.notify); this.isOpen = this.isReady = false; }
    });
    return client;
  }
  return { makeClient, pause: () => { drop = true; } };
}

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('Fan-out event did not arrive');
}

test('relay consumers preserve commit order, deduplicate wake-ups and recover dropped signals', async () => {
  const wire = transport();
  const received = [[], []];
  const options = { url: 'redis://localhost', makeClient: wire.makeClient, pollMs: 100 };
  const relays = received.map(events => createFanout((id, event) => events.push([id, event.seq]), options));
  try {
    await Promise.all(relays.map(relay => relay.start()));
    const write = db.transaction((...seqs) => seqs.forEach(seq => recordEvent('demo', { type: 'ball', seq })));
    write(1, 2);
    relays[0].notify();
    relays[0].notify();
    expect(received[1]).toEqual([['demo', 1], ['demo', 2]]);
    wire.pause();
    write(3);
    relays[0].notify();
    await waitFor(() => received[1].length === 3);
    expect(received[0]).toEqual(received[1]);
  } finally {
    relays.forEach(relay => relay.stop());
  }
});

const redisIntegration = process.env.TEST_REDIS_URL ? test : test.skip;
test('Redis rate counters share a namespace across workers and isolate different limits', async () => {
  const wire = transport();
  const counters = new Map();
  const makeClient = () => {
    const client = wire.makeClient();
    client.sendCommand = async ([command, , , key, window]) => {
      if (command === 'SCRIPT') return 'script-id';
      counters.set(key, (counters.get(key) ?? 0) + 1);
      return [counters.get(key), Number(window)];
    };
    return client;
  };
  const options = { url: 'redis://localhost', makeClient, channel: 'shared-test' };
  const workers = [createFanout(() => {}, options), createFanout(() => {}, options)];
  try {
    await Promise.all(workers.map(worker => worker.start()));
    const [first, second] = workers.map(worker => worker.rateStore('ask', 60000));
    expect((await first.increment('fan')).totalHits).toBe(1);
    expect((await second.increment('fan')).totalHits).toBe(2);
    expect((await workers[0].rateStore('chat', 10000).increment('fan')).totalHits).toBe(1);
  } finally {
    workers.forEach(worker => worker.stop());
  }
});

redisIntegration('actual Redis transport wakes a second consumer before journal polling', async () => {
  const received = [];
  const options = { url: process.env.TEST_REDIS_URL, pollMs: 10_000, channel: `krikbuzz:test:${process.pid}` };
  const first = createFanout(() => {}, options);
  const second = createFanout((id, event) => received.push([id, event.seq]), options);
  try {
    await Promise.all([first.start(), second.start()]);
    recordEvent('demo', { type: 'ball', seq: 4 });
    first.notify();
    await waitFor(() => received.length === 1);
    expect(received).toEqual([['demo', 4]]);
  } finally {
    first.stop();
    second.stop();
  }
});
