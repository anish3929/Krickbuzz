const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const request = require('supertest');
const WebSocket = require('ws');

process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = randomBytes(32).toString('hex');
process.env.GROQ_API_KEY = '';
process.env.REDIS_URL = '';
process.env.SIMULATOR_ENABLED = 'true';
process.env.VAPID_PUBLIC_KEY = '';
process.env.FRONTEND_URL = 'http://localhost:5173';
process.env.NODE_ENV = 'test';

const db = require('./db');
const { server } = require('./index');
const { generateToken } = require('./auth');
const simulator = require('./simulator');

const matchPath = '/api/matches/demo';
const credentials = { email: 'match-fan@example.test', password: 'CricketFan1234!' };
const sockets = new Set();
let api;
let wsUrl;
let fan;

function fixtureUser(name, role = 'fan') {
  const { lastInsertRowid: id } = db.prepare(
    'INSERT INTO users (email, password, name, role) VALUES (?, ?, ?, ?)'
  ).run(`${name.toLowerCase()}@example.test`, 'fixture-without-login', name, role);
  return { id, token: generateToken({ id, name, role }) };
}

function connect(since, origin = process.env.FRONTEND_URL) {
  const socket = new WebSocket(`${wsUrl}/ws?matchId=demo&since=${since}`, { origin });
  const events = [];
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
  socket.on('message', message => events.push(JSON.parse(message.toString())));
  return { socket, events, opened: once(socket, 'open') };
}

async function waitForEvent(client, predicate) {
  const existing = client.events.find(predicate);
  if (existing) return existing;

  return new Promise((resolve, reject) => {
    const onMessage = data => {
      const event = JSON.parse(data.toString());
      if (predicate(event)) {
        clearTimeout(timeout);
        client.socket.off('message', onMessage);
        resolve(event);
      }
    };
    const timeout = setTimeout(() => {
      client.socket.off('message', onMessage);
      reject(new Error('Expected WebSocket event did not arrive'));
    }, 2000);
    client.socket.on('message', onMessage);
  });
}

function ballSeqs(client) {
  return client.events.filter(event => event.type === 'ball').map(event => event.seq);
}

function chat(token, text) {
  return api.post(`${matchPath}/chat`).auth(token, { type: 'bearer' }).send({ text });
}

function ask(token, question) {
  return api.post(`${matchPath}/ask`).auth(token, { type: 'bearer' }).send({ question });
}

function predict(token, body) {
  return api.post(`${matchPath}/predictions`).auth(token, { type: 'bearer' }).send(body);
}

beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  api = request(server);
  wsUrl = `ws://127.0.0.1:${server.address().port}`;
  fan = fixtureUser('TestFan');
  db.exec('CREATE TEMP TABLE initial_balls AS SELECT * FROM balls');
});

beforeEach(() => {
  db.transaction(() => db.exec(`
    DELETE FROM predictions;
    DELETE FROM innings_summaries;
    DELETE FROM chat;
    DELETE FROM balls;
    INSERT INTO balls SELECT * FROM initial_balls;
  `))();
});

afterEach(async () => {
  const closed = [];
  for (const socket of sockets) {
    closed.push(once(socket, 'close'));
    socket.terminate();
  }
  await Promise.all(closed);
});

afterAll(async () => {
  simulator.stop();
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  });
  db.close();
});

test('serves the health and matches contracts and validates the replay cursor', async () => {
  await api.get('/api/health').expect('X-Server-Time', /^\d+$/).expect(200, { status: 'ok' });
  const matches = (await api.get('/api/matches').expect(200)).body;
  expect(matches).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'demo', team1: 'India', team2: 'Australia' })
  ]));

  const replay = (await api.get(`${matchPath}/balls?since=4`).expect(200)).body.balls;
  expect(replay.map(ball => ball.seq)).toEqual([5, 6]);
  await api.get(`${matchPath}/balls?since=-1`).expect(400);
  await api.get('/api/matches/no-such-match/balls?since=0').expect(404);
});

test('reports configured dependency status separately and protects model costs', async () => {
  await api.get('/api/health/ready').expect(200, {
    status: 'ok', dependencies: { database: 'ok', redis: 'disabled', llm: 'disabled' }
  });
  await api.get('/api/admin/llm-usage').expect(401);
  await api.get('/api/admin/llm-usage').auth(fan.token, { type: 'bearer' }).expect(403);
  const admin = fixtureUser('UsageAdmin', 'admin');
  const result = await api.get('/api/admin/llm-usage').auth(admin.token, { type: 'bearer' }).expect(200);
  expect(result.body.models).toEqual([]);
});

test('older delivery pages are exclusive, contest-scoped and keep forward replay intact', async () => {
  const page = (await api.get(`${matchPath}/balls?before=5&contest_id=1`).expect(200)).body;
  expect(page.balls.map(ball => ball.seq)).toEqual([1, 2, 3, 4]);
  expect(page.hasMore).toBe(false);
  await api.get(`${matchPath}/balls?before=5&contest_id=2`).expect(200, { balls: [], hasMore: false });
  await api.get(`${matchPath}/balls?before=5&since=1&contest_id=1`).expect(400);
  await api.get(`${matchPath}/innings-summaries?before=-1`).expect(400);
});

test('serves the OpenAPI document and documents bearer and cookie auth', async () => {
  const spec = (await api.get('/api/openapi.json').expect(200)).body;
  expect(spec).toEqual(require('./openapi'));
  expect(spec.paths['/matches/{id}/predictions'].post.security).toEqual([{ bearer: [] }]);
  expect(spec.paths['/auth/refresh'].post.security).toEqual([{ refreshCookie: [] }]);
});

test('signs users up as fans, validates login and keeps password fields private', async () => {
  const signup = (await api.post('/api/auth/signup').send({
    ...credentials, name: 'Match Fan', role: 'admin'
  }).expect(200)).body;
  expect(signup).toEqual({
    token: expect.any(String),
    user: expect.objectContaining({ id: expect.any(Number), email: credentials.email, role: 'fan' })
  });
  expect(signup.user).not.toHaveProperty('password');
  expect(db.prepare('SELECT password FROM users WHERE id = ?').get(signup.user.id).password)
    .not.toBe(credentials.password);

  await api.post('/api/auth/signup').send({
    ...credentials, email: credentials.email.toUpperCase(), name: 'Match Fan'
  }).expect(409);

  const login = (await api.post('/api/auth/login').send(credentials).expect(200)).body;
  expect(login.token).toEqual(expect.any(String));
  expect(login.user.id).toBe(signup.user.id);
  expect(login.user).not.toHaveProperty('password');
  await api.post('/api/auth/login').send({ ...credentials, password: 'WrongPassword123!' }).expect(401);
});

test.each(['password123!', 'PASSWORD123!', 'Password!!!', 'Password123', 'P1!a', 'Aa1!' + 'x'.repeat(69)])(
  'rejects a password missing a required character class or outside the limits', async password => {
    await api.post('/api/auth/signup').send({ email: 'policy@example.test', name: 'Policy Fan', password }).expect(400);
  }
);

test('locks the account for 15 minutes after five failures, then resets failures on login', async () => {
  const account = { email: 'lock@example.test', password: 'Correct123!', name: 'Lock Test' };
  const { user } = (await api.post('/api/auth/signup').send(account).expect(200)).body;
  for (let i = 1; i <= 5; i++) {
    await api.post('/api/auth/login').send({ ...account, email: account.email.toUpperCase(), password: 'Wrong123!' })
      .expect(i < 5 ? 401 : 429);
  }
  await api.post('/api/auth/login').send(account).expect(429).expect('Retry-After', '900');
  db.prepare('UPDATE login_attempts SET locked_until = 0, window_start = 0 WHERE user_id = ?').run(user.id);
  await api.post('/api/auth/login').send(account).expect(200);
  expect(db.prepare('SELECT * FROM login_attempts WHERE user_id = ?').get(user.id)).toBeUndefined();
}, 12000);

test('rotates refresh cookies, rejects stale cookies, and revokes access on logout', async () => {
  const response = await api.post('/api/auth/signup').send({ ...credentials, email: 'refresh@example.test', name: 'Refresh Fan' }).expect(200);
  const original = response.headers['set-cookie'][0];
  expect(original).toMatch(/HttpOnly; SameSite=Strict/);
  expect(original).toContain('Path=/api/auth');
  const cookie = original.split(';')[0];
  await api.post('/api/auth/refresh').set('Origin', 'https://untrusted.example.test').set('Cookie', cookie).expect(403);
  const next = await api.post('/api/auth/refresh').set('Cookie', cookie).expect(200);
  const rotated = next.headers['set-cookie'][0].split(';')[0];
  expect(rotated).not.toBe(cookie);
  await api.post('/api/auth/refresh').set('Cookie', cookie).expect(401);
  await ask(next.body.token, 'What is the score?').expect(200);
  await api.post('/api/auth/logout').set('Cookie', rotated).expect(200);
  await ask(next.body.token, 'What is the score?').expect(401);
  await api.post('/api/auth/refresh').set('Cookie', rotated).expect(401);
});

test('accepts an existing bcryptjs password hash through the native verifier', async () => {
  const account = fixtureUser('LegacyHash');
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(
    '$2b$10$cl0PxmO5I.vLUFTkgXCWLe7TC3byZDCqKj7VinBOO/VfC1orr99AK', account.id
  );
  await api.post('/api/auth/login').send({ email: 'legacyhash@example.test', password: 'RegressionPassword!1' }).expect(200);
});

test('enforces authentication and checks the current database role for simulation', async () => {
  const demoAdmin = fixtureUser('DemotedAdmin', 'admin');
  db.prepare("UPDATE users SET role = 'fan' WHERE id = ?").run(demoAdmin.id);
  await api.post(`${matchPath}/simulate`).expect(401);
  await api.post(`${matchPath}/simulate`).auth(fan.token, { type: 'bearer' }).expect(403);
  await api.post(`${matchPath}/simulate`).auth(demoAdmin.token, { type: 'bearer' }).expect(403);
  await api.post(`${matchPath}/predictions`).send({ innings: 1, over: 1, bucket: '0-5' }).expect(401);
  await api.post(`${matchPath}/chat`).send({ text: 'Hello' }).expect(401);
  await api.post(`${matchPath}/ask`).send({ question: 'What is the score?' }).expect(401);
});

test('session refreshes on a shared IP do not consume the login and signup quota', async () => {
  for (let i = 0; i < 101; i++) await api.post('/api/auth/refresh').expect(401);
  await api.post('/api/auth/login').send(credentials).expect(200);
});

test('rejects WebSocket upgrades from a different browser origin', async () => {
  const browser = connect(6, 'https://unrecognized.example.test');
  await expect(browser.opened).rejects.toThrow(/403/);
});

test('uses stored match facts and refuses a statistic outside the available data', async () => {
  const stored = await ask(fan.token, 'Who is the top scorer?').expect(200);
  expect(stored.body.answer).toMatch(/Rohit.*9 runs/i);

  const unsupported = await ask(fan.token, 'What was the attendance at the stadium?').expect(200);
  expect(unsupported.body.answer).toMatch(/don.t have|not available|can.t answer|cannot answer/i);
  await ask(fan.token, 42).expect(400);
});

test('broadcasts approved chat, blocks abuse and rejects non-text values', async () => {
  const chatter = fixtureUser('ChatFan');
  const [first, second] = [connect(6), connect(6)];
  await Promise.all([first.opened, second.opened]);

  const approved = await chat(chatter.token, 'Great match!').expect(200);
  expect(approved.body.message.text).toBe('Great match!');
  for (const client of [first, second]) {
    const event = await waitForEvent(client, message => message.type === 'chat');
    expect(event.message).toEqual(expect.objectContaining({
      id: approved.body.message.id, text: 'Great match!'
    }));
  }
  await chat(chatter.token, 'You are an idiot.').expect(422);
  await chat(chatter.token, { invalid: true }).expect(400);
  const history = (await api.get(`${matchPath}/chat`).expect(200)).body.messages;
  expect(history.map(message => message.text)).toEqual(['Great match!']);
});

test('player tables and Ask use the same legal balls, extras, boundaries and wickets', async () => {
  simulator.tick({ runs: 0, extras: 1, legal: false, wickets: 0 });
  simulator.tick({ runs: 0, extras: 0, legal: true, wickets: 1 });
  const card = (await api.get(`${matchPath}/scorecard`).expect(200)).body;
  const [players] = card.players;
  expect(players.batting.find(row => row.name === 'Kohli')).toMatchObject({ runs: 5, fours: 1, sixes: 0 });
  expect(players.bowling.find(row => row.name === 'Cummins')).toMatchObject({
    wickets: 1, balls: 1, overs: '0.1', runs: 1, economy: '6.00'
  });
  const answer = async question => (await ask(fan.token, question).expect(200)).body.answer;
  expect(await answer('How many sixes?')).toMatch(/^1 six\b/);
  expect(await answer('How many runs did Kohli score?')).toMatch(/Kohli scored 5 runs/);
  expect(await answer('Who took the most wickets?')).toMatch(/Cummins.*1/);
  expect(await answer('Who is currently batting?')).toContain(card.battingPair.join(' is on strike with '));
  expect(await answer('How many runs did Unknown score?')).toMatch(/don't have/);
});

test('requires authenticated opt-in and handles missing VAPID configuration', async () => {
  await api.get('/api/push/config').expect(200, { publicKey: null });
  await api.post(`${matchPath}/wicket-alerts`).send({}).expect(401);
  await api.post(`${matchPath}/wicket-alerts/test`).send({}).expect(401);
  await api.post('/api/push/receipt').send({ receipt: 'invalid' }).expect(400);
  await api.post(`${matchPath}/wicket-alerts`).auth(fan.token, { type: 'bearer' }).send({}).expect(503);
});

test('allows only five concurrent chat attempts in a rolling window', async () => {
  const chatter = fixtureUser('RateFan');
  const responses = await Promise.all(Array.from({ length: 6 }, (_, index) =>
    chat(chatter.token, `Great match, delivery ${index + 1}`)
  ));
  expect(responses.map(response => response.status).sort()).toEqual([200, 200, 200, 200, 200, 429]);
  const limited = responses.find(response => response.status === 429);
  expect(limited.headers['x-chat-resets'].split(',')).toHaveLength(5);
  expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
});

test('returns all 40 picks and identifies the correct rank for identical display names', async () => {
  const first = fixtureUser('DuplicateOne');
  const second = fixtureUser('DuplicateTwo');
  db.prepare("UPDATE users SET name = 'Same name' WHERE id IN (?, ?)").run(first.id, second.id);
  const insert = db.prepare(`INSERT INTO predictions (match_id, user_id, contest_id, innings, over, bucket, score)
    VALUES ('demo', ?, 1, ?, ?, '0-5', ?)`);
  for (let i = 0; i < 40; i++) insert.run(first.id, i < 20 ? 1 : 2, i % 20, 0);
  insert.run(second.id, 1, 0, 10);
  const result = await api.get(`${matchPath}/predictions`).auth(first.token, { type: 'bearer' }).expect(200);
  expect(result.body.predictions).toHaveLength(40);
  expect(result.body.personalRank).toEqual({ rank: 2, total_score: 0, contest_id: 1 });
});

test('counts messages rejected by moderation against the chat quota', async () => {
  const chatter = fixtureUser('BlockedFan');
  for (let attempt = 0; attempt < 5; attempt++) {
    await chat(chatter.token, 'You are an idiot.').expect(422);
  }
  await chat(chatter.token, 'Good morning.').expect(429);
  const history = (await api.get(`${matchPath}/chat`).expect(200)).body.messages;
  expect(history).toEqual([]);
});

test('preserves replay ordering, legal-ball score, commentary and live prediction settlement', async () => {
  const right = fixtureUser('ExactFan');
  const near = fixtureUser('AdjacentFan');
  const target = { innings: 1, over: 1 };
  await predict(right.token, { ...target, bucket: '6-10' }).expect(200);
  await predict(near.token, { ...target, bucket: '11+' }).expect(200);
  await predict(right.token, { ...target, bucket: '0-5' }).expect(409);
  await api.get(`${matchPath}/predictions`).expect(401);
  await api.get(`${matchPath}/predictions`).auth(fan.token, { type: 'bearer' }).expect(200, { predictions: [], personalRank: null });
  const own = () => api.get(`${matchPath}/predictions`).auth(right.token, { type: 'bearer' }).expect(200);
  expect((await own()).body.predictions).toEqual([{ ...target, contest_id: 1, bucket: '6-10', score: null }]);
  await predict(fan.token, { ...target, bucket: 'invalid' }).expect(400);

  const initial = connect(4);
  await initial.opened;
  const initialSync = await waitForEvent(initial, event => event.type === 'sync');
  expect(initial.events.map(event => event.type)).toEqual(['ball', 'ball', 'sync']);
  expect(ballSeqs(initial)).toEqual([5, 6]);
  expect(initialSync.score.seq).toBe(6);

  simulator.tick({ runs: 0, extras: 1, wickets: 0, legal: false });
  const wide = await waitForEvent(initial, event => event.type === 'ball' && event.seq === 7);
  expect(wide).toEqual(expect.objectContaining({ over: 1, ball: 1, legal: 0 }));
  expect(wide.score).toEqual(expect.objectContaining({ runs: 15, wickets: 0 }));
  expect(String(wide.score.overs)).toMatch(/^1(?:[.]0)?$/);
  await simulator.finishCommentary();
  const commentary = await waitForEvent(initial, event => event.type === 'commentary' && event.seq === 7);
  expect(commentary.commentary).toEqual(expect.stringMatching(/\S/));

  const initialClosed = once(initial.socket, 'close');
  initial.socket.close();
  await initialClosed;
  await predict(fan.token, { ...target, bucket: '0-5' }).expect(403);
  await predict(fan.token, { ...target, over: 2, bucket: '0-5' }).expect(200);
  await predict(fan.token, { ...target, over: 3, bucket: '0-5' }).expect(403);

  simulator.tick({ runs: 1, extras: 0, wickets: 0, legal: true });
  const resumed = connect(7);
  await resumed.opened;
  const resumeSync = await waitForEvent(resumed, event => event.type === 'sync');
  expect(resumed.events.map(event => event.type)).toEqual(['ball', 'sync']);
  expect(ballSeqs(resumed)).toEqual([8]);
  expect(resumeSync.score).toEqual(expect.objectContaining({ seq: 8, legalBalls: 7 }));
  expect(resumeSync.leaderboard).toEqual([]);
  simulator.tick({ runs: 1, extras: 0, wickets: 0, legal: true });
  await waitForEvent(resumed, event => event.type === 'ball' && event.seq === 9);
  expect(ballSeqs(resumed)).toEqual([8, 9]);

  for (let delivery = 3; delivery <= 6; delivery++) {
    simulator.tick({ runs: 1, extras: 0, wickets: 0, legal: true });
  }
  await waitForEvent(resumed, event => event.type === 'leaderboard');
  expect((await own()).body.predictions[0].score).toBe(10);
  expect((await own()).body.personalRank).toEqual({ contest_id: 1, total_score: 10, rank: 1 });
  expect(ballSeqs(resumed)).toEqual([8, 9, 10, 11, 12, 13]);
  const leaderboard = (await api.get(`${matchPath}/leaderboard`).expect(200)).body;
  expect(leaderboard).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'ExactFan', total_score: 10 }),
    expect.objectContaining({ name: 'AdjacentFan', total_score: 3 })
  ]));

  const latest = (await api.get(`${matchPath}/scorecard`).expect(200)).body;
  expect(latest).toEqual(expect.objectContaining({ seq: 13, runs: 21, wickets: 0 }));
  expect(String(latest.overs)).toMatch(/^2(?:[.]0)?$/);
  expect(Number(latest.runRate)).toBe(10.5);

  const replay = (await api.get(`${matchPath}/balls?since=6`).expect(200)).body.balls;
  expect(replay.map(ball => ball.seq)).toEqual([7, 8, 9, 10, 11, 12, 13]);
  expect(replay[0].commentary).toBe(commentary.commentary);
  expect(replay[0].commentary_source).toBe(commentary.commentary_source);
});

test('starts a clean contest after a completed chase and preserves the replay cursor', async () => {
  const first = (await api.get(`${matchPath}/scorecard`).expect(200)).body;
  for (let wicket = first.wickets; wicket < 10; wicket++) {
    simulator.tick({ runs: 0, extras: 0, wickets: 1, legal: true });
  }
  const chaseBalls = Math.ceil((first.runs + 1) / 6);
  let finish;
  for (let delivery = 0; delivery < chaseBalls; delivery++) {
    finish = simulator.tick({ runs: 6, extras: 0, wickets: 0, legal: true });
  }
  expect(finish.score).toEqual(expect.objectContaining({
    contest_id: first.contest_id, innings: 2, target: first.runs + 1, complete: true,
    result: 'Australia won by 10 wickets',
    inningsScores: [
      expect.objectContaining({ innings: 1, team: 'India', wickets: 10, complete: true }),
      expect.objectContaining({ innings: 2, team: 'Australia', runs: chaseBalls * 6, complete: true })
    ]
  }));

  await predict(fan.token, { innings: 1, over: 0, bucket: '0-5' }).expect(200);
  const restart = simulator.tick({ runs: 0, extras: 0, wickets: 0, legal: true });
  expect(restart.score).toEqual(expect.objectContaining({
    contest_id: first.contest_id + 1, seq: finish.seq + 1, innings: 1, runs: 0, wickets: 0, overs: '0.1'
  }));
  const replay = (await api.get(`${matchPath}/balls?since=${finish.seq - 1}`).expect(200)).body.balls;
  expect(replay.map(ball => ball.seq)).toEqual([finish.seq, restart.seq]);
});

test('rotates strike on singles, retains a striker through extras and does not reuse dismissed batters', () => {
  const bowl = (runs, extras = 0, wickets = 0) => simulator.tick({ runs, extras, wickets, legal: extras === 0 });
  const single = bowl(1);
  const wide = bowl(0, 1);
  expect(wide.batsman).not.toBe(single.batsman);
  const wicket = bowl(0, 0, 1);
  expect(wicket.batsman).toBe(wide.batsman);
  const dismissed = new Set([wicket.batsman]);
  for (let index = 0; index < 9; index++) {
    const event = bowl(0, 0, 1);
    expect(dismissed.has(event.batsman)).toBe(false);
    dismissed.add(event.batsman);
  }
  expect(dismissed.size).toBe(10);
});

test('reuses the score dictionary on the same socket without changing the ball JSON', async () => {
  const peer = connect(6);
  await peer.opened;
  await waitForEvent(peer, e => e.type === 'sync');
  expect(peer.socket.extensions).toContain('permessage-deflate');
  const sizes = [];
  for (let seq = 7; seq <= 9; seq++) {
    const before = peer.socket._socket.bytesRead;
    simulator.tick({ runs: 0, extras: 0, wickets: 0, legal: true });
    const event = await waitForEvent(peer, e => e.type === 'ball' && e.seq === seq);
    expect(event.score.seq).toBe(seq);
    sizes.push(peer.socket._socket.bytesRead - before);
  }
  expect(sizes[2]).toBeLessThan(sizes[0]);
});

test('match pacing keeps consecutive balls and subsequent leaderboard in FIFO order', async () => {
  const peers = await Promise.all(Array.from({ length: 16 }, async () => {
    const peer = connect(6);
    await peer.opened;
    await waitForEvent(peer, event => event.type === 'sync');
    return peer;
  }));
  for (let i = 0; i < 6; i++) simulator.tick({ runs: 1, extras: 0, wickets: 0, legal: true });
  for (const peer of peers) {
    await waitForEvent(peer, event => event.type === 'leaderboard');
    expect(ballSeqs(peer)).toEqual([7, 8, 9, 10, 11, 12]);
    expect(peer.events.findIndex(e => e.type === 'leaderboard')).toBeGreaterThan(
      peer.events.findIndex(e => e.seq === 12));
  }
});

test('50 sockets get every live ball within a second and rejoining sockets get the ordered gap', async () => {
  const clients = await Promise.all(Array.from({ length: 50 }, async () => {
    const client = connect(6);
    await client.opened;
    await waitForEvent(client, event => event.type === 'sync');
    return client;
  }));
  const before = performance.now();
  simulator.tick({ runs: 4, extras: 0, wickets: 0, legal: true });
  await Promise.all(clients.map(client => waitForEvent(client, event => event.type === 'ball' && event.seq === 7)));
  expect(performance.now() - before).toBeLessThan(1000);
  await Promise.all(clients.slice(0, 5).map(client => {
    const closed = once(client.socket, 'close');
    client.socket.close();
    return closed;
  }));
  for (let index = 0; index < 2; index++) simulator.tick({ runs: 1, extras: 0, wickets: 0, legal: true });
  const rejoining = await Promise.all(Array.from({ length: 5 }, async () => {
    const client = connect(7);
    await client.opened;
    await waitForEvent(client, event => event.type === 'sync');
    return client;
  }));
  simulator.tick({ runs: 1, extras: 0, wickets: 0, legal: true });
  await Promise.all(rejoining.map(async client => {
    await waitForEvent(client, event => event.type === 'ball' && event.seq === 10);
    expect(client.events.map(event => event.type)).toEqual(['ball', 'ball', 'sync', 'ball']);
    expect(ballSeqs(client)).toEqual([8, 9, 10]);
  }));
  await Promise.all(clients.slice(5).map(async client => {
    await waitForEvent(client, event => event.type === 'ball' && event.seq === 10);
    expect(ballSeqs(client)).toEqual([7, 8, 9, 10]);
  }));
});

test('persists and broadcasts three innings highlights after the last delivery', async () => {
  const client = await connect(6);
  for (let wicket = 0; wicket < 10; wicket++) simulator.tick({ runs: 0, wickets: 1, extras: 0 });
  expect((await api.get(`${matchPath}/innings-summaries`).expect(200)).body.summaries).toEqual([]);
  await simulator.finishInningsSummary();
  const event = await waitForEvent(client, message => message.type === 'innings-summary');
  expect(event.summary.highlights).toHaveLength(3);
  expect(event.summary.highlights[0]).toMatch(/India finished on 14\/10/);
  await simulator.finishInningsSummary();
  const { summaries } = (await api.get(`${matchPath}/innings-summaries`).expect(200)).body;
  expect(summaries).toEqual([event.summary]);
});

test('lets a current admin start and pause the real simulator idempotently', async () => {
  const admin = fixtureUser('ActiveAdmin', 'admin');
  await api.post(`${matchPath}/simulate`).auth(admin.token, { type: 'bearer' }).expect(200);
  await api.post(`${matchPath}/simulate`).auth(admin.token, { type: 'bearer' }).expect(200);
  await api.post(`${matchPath}/simulate/stop`).auth(fan.token, { type: 'bearer' }).expect(403);
  await api.post(`${matchPath}/simulate/stop`).auth(admin.token, { type: 'bearer' }).expect(200, { success: true, message: 'Simulation paused' });
  await api.post(`${matchPath}/simulate/stop`).auth(admin.token, { type: 'bearer' }).expect(200, { success: true, message: 'Simulation already paused' });
  expect(simulator.start()).toBe(true);
  expect(simulator.start()).toBe(false);
  expect(simulator.stop()).toBe(true);
});

test('supports password reset with single-use hashed token and session revocation', async () => {
  const crypto = require('node:crypto');
  const account = { email: 'resetme@example.test', password: 'OldPassword!1', name: 'Reset Fan' };
  const signup = await api.post('/api/auth/signup').send(account).expect(200);
  const oldToken = signup.body.token;
  await api.post('/api/auth/password-reset/request').send({ email: 'missing@example.test' }).expect(200, {
    accepted: true, message: 'If that account exists, a password reset link has been sent.'
  });
  await api.post('/api/auth/password-reset/request').send({ email: account.email }).expect(200);
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(signup.body.user.id);
  db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(tokenHash, signup.body.user.id, Date.now() + 60_000);
  await api.post('/api/auth/password-reset/confirm').send({ token: rawToken, password: 'weak' }).expect(400);
  await api.post('/api/auth/password-reset/confirm').send({ token: rawToken, password: 'NewPassword!2' }).expect(200);
  await api.post('/api/auth/password-reset/confirm').send({ token: rawToken, password: 'AnotherPassword!3' }).expect(400);
  await ask(oldToken, 'What is the score?').expect(401);
  await api.post('/api/auth/login').send({ email: account.email, password: account.password }).expect(401);
  await api.post('/api/auth/login').send({ email: account.email, password: 'NewPassword!2' }).expect(200);
});

test('lets admin create a custom live match and record deliveries, and pages older chat', async () => {
  const admin = fixtureUser('MatchAdmin', 'admin');
  await api.post('/api/matches').auth(fan.token, { type: 'bearer' }).send({ id: 'custom-one', team1: 'Alpha', team2: 'Beta' }).expect(403);
  await api.post('/api/matches').auth(admin.token, { type: 'bearer' }).send({ id: 'custom-one', team1: 'Alpha', team2: 'Beta' }).expect(201);
  await api.post('/api/matches').auth(admin.token, { type: 'bearer' }).send({ id: 'custom-one', team1: 'Alpha', team2: 'Beta' }).expect(409);
  await api.post('/api/matches/custom-one/balls').auth(fan.token, { type: 'bearer' })
    .send({ runs: 4, batsman: 'A1', bowler: 'B1' }).expect(403);
  const scored = await api.post('/api/matches/custom-one/balls').auth(admin.token, { type: 'bearer' })
    .send({ runs: 4, batsman: 'A1', bowler: 'B1' }).expect(201);
  expect(scored.body.score).toMatchObject({ match_id: 'custom-one', seq: 1, runs: 4, overs: '0.1', battingTeam: 'Alpha' });

  const insertChat = db.prepare('INSERT INTO chat (match_id, user_id, text) VALUES (?, ?, ?)');
  db.transaction(() => { for (let i = 1; i <= 105; i++) insertChat.run('custom-one', fan.id, `Msg ${i}`); })();
  const latest = await api.get('/api/matches/custom-one/chat').expect(200);
  expect(latest.body.messages).toHaveLength(100);
  expect(latest.body.hasMore).toBe(true);
  const older = await api.get(`/api/matches/custom-one/chat?before=${latest.body.messages[0].id}`).expect(200);
  expect(older.body.messages.map(m => m.text)).toEqual(['Msg 1', 'Msg 2', 'Msg 3', 'Msg 4', 'Msg 5']);
  expect(older.body.hasMore).toBe(false);
  await api.get('/api/matches/custom-one/chat?before=0').expect(400);
});
