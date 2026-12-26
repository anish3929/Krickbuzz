import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { readScorecard, saveScorecard } from '../src/offline.js';

const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');

test('service worker opens the app shell and its build assets offline while skipping API requests', async () => {
  const entries = new Map();
  const handlers = new Map();
  const origin = 'https://app.example.test';
  const asset = '/assets/index.123.js';
  const key = request => typeof request === 'string' ? request : new URL(request.url).pathname;
  let online = true;
  function fetch(request) {
    if (!online) return Promise.reject(new Error('Offline'));
    const path = key(request);
    return Promise.resolve(new Response(path === '/' ? `<script src="${asset}"></script>` : 'console.log("build")'));
  }
  const cache = {
    match: async request => entries.get(key(request))?.clone(),
    add: async request => entries.set(key(request), await fetch(request)),
    put: async (request, response) => entries.set(key(request), response.clone())
  };
  const caches = { open: async () => cache, match: cache.match };
  const self = {
    location: { origin }, skipWaiting: async () => {},
    addEventListener: (name, callback) => handlers.set(name, callback)
  };
  vm.runInNewContext(source, { self, caches, fetch, URL, Response });
  let operation;
  handlers.get('install')({ waitUntil: value => { operation = value; } });
  await operation;
  online = false;

  function request(path, mode = 'cors', headers = {}) {
    let answer;
    handlers.get('fetch')({
      request: { url: origin + path, mode, method: 'GET', headers: new Headers(headers) },
      respondWith: response => { answer = response; }
    });
    return answer;
  }

  const fallback = await request('/', 'navigate');
  assert.equal(fallback.headers.get('location'), origin + '/?offline=1');
  assert.match(await (await request('/?offline=1', 'navigate')).text(), /index\.123\.js/);
  assert.match(await (await request(asset)).text(), /console.log/);
  assert.equal(request('/api/matches/demo/chat'), undefined);
  assert.equal(request('/api/matches/demo/scorecard'), undefined);
  assert.equal(request(asset, 'cors', { Authorization: 'Bearer sample' }), undefined);
});

test('wicket push displays a match-specific alert and opens that scorecard when tapped', async () => {
  const handlers = new Map();
  const notices = [];
  let destination;
  const self = {
    location: { origin: 'https://app.example.test' },
    addEventListener: (name, callback) => handlers.set(name, callback),
    registration: { showNotification: async (title, options) => notices.push({ title, ...options }) },
    clients: { matchAll: async () => [], openWindow: async url => { destination = url; } }
  };
  vm.runInNewContext(source, { self, URL });
  const notify = data => handlers.get('push')({ data: { json: () => data }, waitUntil: promise => promise });
  notify({ title: 'Invalid' });
  assert.equal(notices.length, 0);
  notify({ title: 'Wicket', body: 'India at 15/1', matchId: 'demo', seq: 7 });
  assert.equal(notices[0].tag, 'krikbuzz-wicket-demo-7');
  assert.equal(notices[0].body, 'India at 15/1');
  let opened;
  handlers.get('notificationclick')({
    notification: { ...notices[0], close() {} }, waitUntil: promise => { opened = promise; }
  });
  await opened;
  assert.equal(destination, 'https://app.example.test/?match=demo#score');
  let focused = false;
  self.clients.matchAll = async () => [{ url: 'https://app.example.test/', focus: async () => { focused = true; } }];
  handlers.get('notificationclick')({
    notification: { ...notices[0], close() {} }, waitUntil: promise => { opened = promise; }
  });
  await opened;
  assert.equal(focused, true);
});

test('test alert confirms only after the browser accepts the notification and keeps the receipt out of the display', async () => {
  let push;
  let pending;
  const events = [];
  const receipt = 'b'.repeat(64);
  const self = {
    addEventListener: (name, handler) => { if (name === 'push') push = handler; },
    registration: { showNotification: async (_title, options) => {
      assert.equal(options.data.receipt, undefined);
      assert.equal(options.tag, 'krikbuzz-test-demo-7');
      events.push('shown');
    } },
    clients: { matchAll: async () => [{ postMessage: event => events.push(event.type) }] }
  };
  vm.runInNewContext(source, { self, fetch: async (path, options) => {
    assert.equal(path, '/api/push/receipt');
    assert.equal(options.credentials, 'omit');
    assert.deepEqual(JSON.parse(options.body), { receipt });
    events.push('receipt');
    return { ok: true };
  } });
  const send = () => push({
    data: { json: () => ({ title: 'Test', body: 'Wicket', matchId: 'demo', seq: 7, receipt }) },
    waitUntil: promise => { pending = promise; }
  });
  send();
  await pending;
  assert.deepEqual(events, ['shown', 'receipt', 'wicket-test-confirmed']);
  self.registration.showNotification = async () => { throw new Error('Permission denied'); };
  send();
  await assert.rejects(pending, /Permission denied/);
  assert.equal(events.length, 3);
});

test('offline scorecards are isolated by match', async () => {
  const entries = new Map();
  globalThis.window = { caches: true };
  globalThis.caches = { open: async () => ({
    put: async (key, response) => entries.set(key, response),
    match: async key => entries.get(key)?.clone()
  }) };
  try {
    await saveScorecard({ match_id: 'demo', runs: 17 }, [], []);
    await saveScorecard({ match_id: 'sample', runs: 123 }, [], []);
    assert.equal((await readScorecard('demo')).runs, 17);
    assert.equal((await readScorecard('sample')).runs, 123);
    assert.equal(await readScorecard('unknown'), null);
  } finally {
    delete globalThis.window;
    delete globalThis.caches;
  }
});

test('offline saved scorecards contain public scoring details and exclude account and chat data', async () => {
  let saved;
  const cache = {
    put: async (_key, response) => { saved = response.clone(); },
    match: async () => saved?.clone()
  };
  globalThis.window = { caches: true };
  globalThis.caches = { open: async () => cache };
  try {
    await saveScorecard({
      match_id: 'demo', seq: 8, runs: 14, wickets: 1, overs: '1.2',
      user: { email: 'test@example.invalid' }, chat: ['private draft'], token: 'sample'
    }, [{ seq: 8, commentary: 'A wicket falls.', private: 'ignore' }], []);
    const score = await readScorecard();
    assert.equal(score.runs, 14);
    assert.equal(score.balls[0].commentary, 'A wicket falls.');
    assert.equal(score.balls[0].private, undefined);
    for (const field of ['token', 'user', 'chat']) assert.equal(score[field], undefined);
  } finally {
    delete globalThis.window;
    delete globalThis.caches;
  }
});
