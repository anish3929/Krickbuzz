const { createClient } = require('redis');
const { RedisStore } = require('rate-limit-redis');
const db = require('./db');
const { report } = require('./monitoring');

const newest = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM live_events');
const events = db.prepare('SELECT id, match_id, payload FROM live_events WHERE id > ? ORDER BY id LIMIT 128');
const insert = db.prepare('INSERT INTO live_events (match_id, payload) VALUES (?, ?)');
const trim = db.prepare('DELETE FROM live_events WHERE id <= ?');

function recordEvent(matchId, event) {
  const id = Number(insert.run(matchId, JSON.stringify(event)).lastInsertRowid);
  if (id % 256 === 0) trim.run(id - 10_000);
}

function createFanout(deliver, { url = process.env.REDIS_URL, makeClient = createClient,
  channel = process.env.REDIS_CHANNEL || 'krikbuzz:live:v1', pollMs = 500 } = {}) {
  let cursor = newest.get().id;
  let timer;
  let publisher;
  let subscriber;
  let closed = false;
  let starting;

  function drain() {
    let page;
    do {
      page = events.all(cursor);
      for (const event of page) {
        cursor = event.id;
        deliver(event.match_id, JSON.parse(event.payload), event.id);
      }
    } while (page.length === 128);
  }

  function poll() {
    try {
      drain();
    } catch (error) {
      report('Live event replay', error);
    }
  }

  function start() {
    if (!url || timer) return starting;
    closed = false;
    publisher = makeClient({ url, disableOfflineQueue: true, socket: { connectTimeout: 2000 } });
    subscriber = publisher.duplicate();
    // Redis is a wake-up signal. Polling the committed journal covers disconnected subscribers.
    for (const client of [publisher, subscriber]) client.on('error', () => {});
    subscriber.on('ready', poll);
    const reader = subscriber;
    const publishReady = publisher.connect().catch(() => {});
    const subscribeReady = reader.connect().then(() => {
      if (!closed && subscriber === reader) return reader.subscribe(channel, poll);
    }).catch(() => {});
    starting = Promise.all([publishReady, subscribeReady]);
    timer = setInterval(poll, pollMs);
    timer.unref();
    return starting;
  }

  function notify() {
    poll();
    if (publisher?.isReady) void publisher.publish(channel, 'update').catch(() => {});
  }

  function stop() {
    closed = true;
    clearInterval(timer);
    timer = undefined;
    starting = undefined;
    for (const client of [publisher, subscriber]) if (client?.isOpen) client.destroy();
    publisher = undefined;
    subscriber = undefined;
  }

  async function check() {
    if (!url) return 'disabled';
    if (!publisher?.isReady || !subscriber?.isReady) return 'unavailable';
    let timeout;
    try {
      const result = await Promise.race([
        publisher.ping(),
        new Promise(resolve => { timeout = setTimeout(() => resolve(null), 1500); })
      ]);
      return result === 'PONG' ? 'ok' : 'unavailable';
    } finally {
      clearTimeout(timeout);
    }
  }

  function rateStore(name, windowMs) {
    if (!url) return undefined;
    const store = new RedisStore({
      prefix: `${channel}:limit:${name}:`,
      sendCommand: (...command) => publisher.sendCommand(command)
    });
    let initialized;
    return {
      prefix: store.prefix,
      async increment(key) {
        if (!publisher?.isReady) throw new Error('Redis rate limiter unavailable');
        initialized ??= store.init({ windowMs }).catch(error => {
          initialized = undefined;
          throw error;
        });
        await initialized;
        return store.increment(key);
      },
      decrement: key => store.decrement(key),
      resetKey: key => store.resetKey(key)
    };
  }

  return { start, stop, notify, check, rateStore };
}

module.exports = { createFanout, recordEvent, latestEventId: () => newest.get().id };
