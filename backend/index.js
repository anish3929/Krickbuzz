require('dotenv').config({ quiet: true });
const { report } = require('./monitoring');
const express = require('express');
const compression = require('compression');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const { authMiddleware, adminMiddleware, hashPassword, comparePassword } = require('./auth');
const sessions = require('./sessions');
const db = require('./db');
const { scorecard, leaderboard, personalRank, buckets, settleOver } = require('./game');
const simulator = require('./simulator');
const { moderateChat, askMatch, factualCommentary } = require('./llm');
const { createFanout, recordEvent, latestEventId } = require('./fanout');
const { listSummaries, enqueueSummary } = require('./summaries');
const push = require('./wicket-push');
const { readiness } = require('./health');
const { getUsage } = require('./usage');
const { scheduleBackups } = require('./backup');

const app = express();
const server = http.createServer(app);
// Only public match data travels on this read-only socket. Keep a small
// per-connection dictionary for repeated score fields. Never share it across
// users or add private data to this stream.
const wss = new WebSocket.Server({ noServer: true, maxPayload: 1024, perMessageDeflate: {
  serverMaxWindowBits: 12, clientNoContextTakeover: true,
  concurrencyLimit: 8, zlibDeflateOptions: { level: 3, memLevel: 4 }
} });
const production = process.env.NODE_ENV === 'production';
const simulatorEnabled = process.env.SIMULATOR_ENABLED !== 'false';
const wsLimit = Number(process.env.WS_PER_IP_LIMIT || 160);
if (!Number.isInteger(wsLimit) || wsLimit < 1 || wsLimit > 2000) throw new Error('Invalid WS_PER_IP_LIMIT');
let backupTimer;
const fanout = createFanout(broadcast);
const origins = (process.env.FRONTEND_URL || 'http://localhost:5173').split(',').map(origin => origin.trim());
for (const origin of origins) {
  if (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) {
    throw new Error('FRONTEND_URL must contain HTTP(S) origins with no trailing slash');
  }
}
const socketOrigins = origins.map(origin => origin.replace(/^http/, 'ws'));
const monitoringOrigins = process.env.SENTRY_BROWSER_ORIGIN ? [new URL(process.env.SENTRY_BROWSER_ORIGIN).origin] : [];
if (monitoringOrigins.some(origin => !origin.startsWith('https://'))) throw new Error('Expected an HTTPS monitoring origin');
const proxyHops = Number(process.env.TRUST_PROXY_HOPS || '0');
if (!Number.isSafeInteger(proxyHops) || proxyHops < 0 || proxyHops > 5) throw new Error('Invalid TRUST_PROXY_HOPS');
if (proxyHops) app.set('trust proxy', proxyHops);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: {
  directives: { connectSrc: ["'self'", ...origins, ...socketOrigins, ...monitoringOrigins], upgradeInsecureRequests: production ? [] : null }
} }));
app.use(cors({ origin: origins }));
app.use(express.json({ limit: '10kb' }));

const throttle = (name, windowMs, limit, keyGenerator) => rateLimit({
  windowMs, limit, store: fanout.rateStore(name, windowMs), ...(keyGenerator ? { keyGenerator } : {}), standardHeaders: 'draft-8',
  legacyHeaders: false, message: { error: 'Too many requests. Try again shortly.' }
});
app.use('/api', throttle('api', 60_000, production ? 900 : 1500));
app.use(['/api/auth/signup', '/api/auth/login'], throttle('login', 15 * 60_000, production ? 20 : 100));
app.use('/api/auth/refresh', throttle('refresh', 60_000, production ? 300 : 600));
app.use('/api/auth', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (req.headers.origin && !origins.includes(req.headers.origin)) {
    return res.status(403).json({ error: 'Untrusted origin' });
  }
  next();
});
const askLimit = throttle('ask', 60_000, 10, req => String(req.user.id));
const chatLimit = throttle('chat', 10_000, 25, req => String(req.user.id));
const pushLimit = throttle('push', 60_000, 20, req => String(req.user.id));
const testPushLimit = throttle('test-push', 60_000, 3, req => String(req.user.id));

const userByEmail = db.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE ORDER BY id LIMIT 2');
const dummyHash = hashPassword(crypto.randomUUID());
function credentials(body) {
  const { email, password } = body || {};
  if (typeof email !== 'string' || typeof password !== 'string' || email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || Buffer.byteLength(password) > 72) return null;
  return { rawEmail: email.trim(), email: email.trim().toLowerCase(), password };
}

app.get('/api/health', (req, res) => {
  res.set('Cache-Control', 'no-store').set('X-Server-Time', String(Date.now())).json({ status: 'ok' });
});
app.get('/api/health/ready', readiness(fanout));
app.get('/api/admin/llm-usage', authMiddleware, adminMiddleware, (req, res) => {
  res.set('Cache-Control', 'no-store').json(getUsage());
});
app.get('/api/openapi.json', (req, res) => res.json(require('./openapi')));
app.get('/api/push/config', (req, res) => res.json({ publicKey: push.publicKey }));
app.post('/api/push/receipt', (req, res) => {
  if (!push.confirmTest(req.body?.receipt)) return res.status(400).json({ error: 'Invalid or expired receipt' });
  res.json({ confirmed: true });
});

app.post('/api/auth/signup', async (req, res) => {
  const input = credentials(req.body);
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!input || input.password.length < 8 || name.length < 2 || name.length > 50) {
    return res.status(400).json({ error: 'Enter a valid email, a password of at least 8 characters and at most 72 bytes, and a name of 2–50 characters.' });
  }
  if (!sessions.validPassword(input.password)) {
    return res.status(400).json({ error: 'Use uppercase and lowercase letters, a number, and a special character.' });
  }
  const password = await hashPassword(input.password);
  const createUser = db.transaction(() => {
    if (userByEmail.all(input.email).length) return null;
    const result = db.prepare('INSERT INTO users (email, password, name) VALUES (?, ?, ?)').run(input.email, password, name);
    return { id: Number(result.lastInsertRowid), email: input.email, name, role: 'fan' };
  });
  const user = createUser.immediate();
  if (!user) return res.status(409).json({ error: 'Email already exists' });
  sessions.issue(req, res, user);
});

function requireUnlockedAccount(req, res, next) {
  const input = credentials(req.body);
  if (!input) return res.status(400).json({ error: 'Enter a valid email and password.' });
  const matches = userByEmail.all(input.email);
  const account = matches.length === 1 ? matches[0]
    : db.prepare('SELECT * FROM users WHERE email = ?').get(input.rawEmail);
  if (account && sessions.locked(account.id)) return sessions.lockedResponse(res);
  req.login = { input, account };
  next();
}

app.post('/api/auth/login', requireUnlockedAccount, async (req, res) => {
  const { input, account } = req.login;
  const verified = await comparePassword(input.password, account?.password || await dummyHash);
  if (account && sessions.loginAttempt.immediate(account.id, verified)) return sessions.lockedResponse(res);
  if (!account || !verified) return res.status(401).json({ error: 'Invalid credentials' });
  const { id, email, name, role } = account;
  const user = { id, email, name, role };
  sessions.issue(req, res, user);
});

app.post('/api/auth/refresh', sessions.refresh);
app.post('/api/auth/logout', sessions.logout);

const resetLimit = throttle('reset', 15 * 60_000, production ? 10 : 50);
const hashReset = token => crypto.createHash('sha256').update(token).digest('hex');
const storeReset = db.transaction((userId, tokenHash, expiresAt) => {
  db.prepare('DELETE FROM password_resets WHERE expires_at <= ? OR user_id = ?').run(Date.now(), userId);
  db.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(tokenHash, userId, expiresAt);
});
const applyReset = db.transaction((tokenHash, passwordHash) => {
  const row = db.prepare('SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > ?').get(tokenHash, Date.now());
  if (!row) return false;
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(passwordHash, row.user_id);
  db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(row.user_id);
  db.prepare('DELETE FROM refresh_sessions WHERE user_id = ?').run(row.user_id);
  db.prepare('DELETE FROM login_attempts WHERE user_id = ?').run(row.user_id);
  return true;
});

app.post('/api/auth/password-reset/request', resetLimit, async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  const matches = userByEmail.all(email);
  const account = matches.length === 1 ? matches[0] : null;
  if (account) {
    const token = crypto.randomBytes(32).toString('hex');
    storeReset.immediate(account.id, hashReset(token), Date.now() + 30 * 60_000);
    if (process.env.RESEND_API_KEY && process.env.EMAIL_FROM) {
      const origin = origins[0];
      const link = `${origin}/?reset=${token}`;
      void fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: process.env.EMAIL_FROM, to: [account.email],
          subject: 'Reset your Krikbuzz Live password',
          text: `Reset your password (expires in 30 minutes): ${link}`
        })
      }).catch(error => report('Password reset email', error));
    }
  }
  res.json({ accepted: true, message: 'If that account exists, a password reset link has been sent.' });
});

app.post('/api/auth/password-reset/confirm', resetLimit, async (req, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[a-f0-9]{64}$/.test(token)) return res.status(400).json({ error: 'Invalid or expired reset token.' });
  if (!sessions.validPassword(password)) {
    return res.status(400).json({ error: 'Use at least 8 characters with uppercase and lowercase letters, a number, and a special character (max 72 bytes).' });
  }
  const hashed = await hashPassword(password);
  if (!applyReset.immediate(hashReset(token), hashed)) {
    return res.status(400).json({ error: 'Invalid or expired reset token.' });
  }
  res.json({ success: true, message: 'Password updated. Log in with your new password.' });
});

const matchById = db.prepare('SELECT * FROM matches WHERE id = ?');
const lastSeq = db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM balls WHERE match_id = ?');
const batch = db.prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT 128');

function cursor(value) {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return null;
  const seq = Number(value);
  return Number.isSafeInteger(seq) ? seq : null;
}

app.get('/api/matches', (req, res) => res.json(db.prepare('SELECT * FROM matches ORDER BY id').all()));

app.post('/api/matches', authMiddleware, adminMiddleware, (req, res) => {
  const id = typeof req.body?.id === 'string' ? req.body.id.trim().toLowerCase() : '';
  const team1 = typeof req.body?.team1 === 'string' ? req.body.team1.trim() : '';
  const team2 = typeof req.body?.team2 === 'string' ? req.body.team2.trim() : '';
  if (!/^[a-z0-9][a-z0-9-]{2,39}$/.test(id) || team1.length < 2 || team1.length > 40 ||
      team2.length < 2 || team2.length > 40 || team1.toLowerCase() === team2.toLowerCase()) {
    return res.status(400).json({ error: 'Provide a valid match id (3–40 lowercase letters, digits, hyphens) and two distinct team names (2–40 characters).' });
  }
  const inserted = db.prepare("INSERT OR IGNORE INTO matches (id, team1, team2, status) VALUES (?, ?, ?, 'live')")
    .run(id, team1, team2);
  if (!inserted.changes) return res.status(409).json({ error: 'Match ID already exists' });
  res.status(201).json({ id, team1, team2, status: 'live' });
});

app.use('/api/matches/:id', (req, res, next) => {
  if (!matchById.get(req.params.id)) return res.status(404).json({ error: 'Match not found' });
  next();
});

const compressPublic = compression();
app.get('/api/matches/:id/scorecard', compressPublic, (req, res) => {
  const id = req.params.id;
  const score = scorecard(id, true);
  const balls = db.prepare('SELECT * FROM balls WHERE match_id = ? AND contest_id = ? ORDER BY seq DESC LIMIT 80')
    .all(id, score.contest_id).reverse();
  res.json({ ...score, balls, leaderboard: leaderboard(id, score.contest_id), summaries: listSummaries(id) });
});

app.get('/api/matches/:id/innings-summaries', (req, res) => {
  const before = req.query.before === undefined ? Number.MAX_SAFE_INTEGER : cursor(req.query.before);
  if (before === null) return res.status(400).json({ error: 'Invalid summary cursor' });
  res.json({ summaries: listSummaries(req.params.id, before) });
});

app.post('/api/matches/:id/wicket-alerts/status', authMiddleware, pushLimit, (req, res) => {
  const endpoint = push.validateEndpoint(req.body?.endpoint);
  if (!endpoint) return res.status(400).json({ error: 'Invalid push endpoint' });
  res.set('Cache-Control', 'private, no-store').json({
    subscribed: push.isSubscribed(req.params.id, req.user.id, endpoint),
    test: push.checkStatus(req.params.id, req.user.id, endpoint)
  });
});

app.post('/api/matches/:id/wicket-alerts/test', authMiddleware, testPushLimit, async (req, res) => {
  const endpoint = push.validateEndpoint(req.body?.endpoint);
  if (!endpoint) return res.status(400).json({ error: 'Invalid push endpoint' });
  if (!push.publicKey) return res.status(503).json({ error: 'Wicket notifications are not configured' });
  const status = await push.sendTest(req.params.id, req.user.id, endpoint);
  if (status === 202) return res.status(202).json({ accepted: true });
  if (status === 429) return res.status(429).json({ error: 'Wait 30 seconds before sending another test.' });
  if (status === 410 || status === 404) return res.status(status).json({ error: 'Enable wicket alerts again on this device.' });
  res.status(503).json({ error: 'The push service could not accept the test. Try again shortly.' });
});

app.post('/api/matches/:id/wicket-alerts', authMiddleware, pushLimit, (req, res) => {
  if (!push.publicKey) return res.status(503).json({ error: 'Wicket notifications are not configured' });
  const subscription = push.validateSubscription(req.body);
  if (!subscription) return res.status(400).json({ error: 'Unsupported or invalid push subscription' });
  if (!push.subscribe(req.params.id, req.user.id, subscription)) {
    return res.status(409).json({ error: 'This subscription cannot be added to the match' });
  }
  res.json({ subscribed: true });
});

app.post('/api/matches/:id/wicket-alerts/unsubscribe', authMiddleware, pushLimit, (req, res) => {
  const endpoint = push.validateEndpoint(req.body?.endpoint);
  if (!endpoint) return res.status(400).json({ error: 'Invalid push endpoint' });
  push.unsubscribe(req.params.id, req.user.id, endpoint);
  res.json({ subscribed: false });
});

let httpReplays = 0;
const previousPage = db.prepare(`
  SELECT * FROM balls WHERE match_id = ? AND contest_id = ? AND seq < ? ORDER BY seq DESC LIMIT 41
`);
app.get('/api/matches/:id/balls', async (req, res) => {
  if (req.query.before !== undefined) {
    const before = cursor(req.query.before);
    const contest = cursor(req.query.contest_id);
    if (!before || !contest || req.query.since !== undefined) return res.status(400).json({ error: 'Invalid history cursor' });
    const rows = previousPage.all(req.params.id, contest, before);
    return res.json({ balls: rows.slice(0, 40).reverse(), hasMore: rows.length > 40 });
  }
  let seq = cursor(req.query.since);
  if (seq === null) return res.status(400).json({ error: 'Invalid sequence cursor' });
  if (httpReplays >= 64) return res.status(503).json({ error: 'Replay busy. Try again shortly.' });
  httpReplays++;
  const abort = new AbortController();
  res.once('close', () => abort.abort());
  const deadline = setTimeout(() => res.destroy(), 30_000);
  try {
    const id = req.params.id;
    const high = lastSeq.get(id).seq;
    res.type('json').set('Cache-Control', 'no-store');
    res.write('{"balls":[');
    let prefix = '';
    while (seq < high && !abort.signal.aborted) {
      const rows = batch.all(id, seq, high);
      if (!rows.length) break;
      if (!res.write(prefix + rows.map(row => JSON.stringify(row)).join(','))) {
        await once(res, 'drain', { signal: abort.signal });
      }
      prefix = ',';
      seq = rows.at(-1).seq;
      await new Promise(resolve => setImmediate(resolve));
    }
    if (!abort.signal.aborted) res.end(']}');
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally {
    clearTimeout(deadline);
    httpReplays--;
  }
});

const addPrediction = db.transaction((id, userId, input) => {
  const { prediction } = scorecard(id);
  if (!prediction.open || prediction.innings !== input.innings || prediction.over !== input.over ||
      (input.contest_id !== undefined && input.contest_id !== prediction.contest_id)) return 403;
  const result = db.prepare(`
    INSERT INTO predictions (match_id, user_id, contest_id, innings, over, bucket)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (match_id, user_id, contest_id, innings, over) DO NOTHING
  `).run(id, userId, prediction.contest_id, input.innings, input.over, input.bucket);
  return result.changes ? 200 : 409;
});

const fanPredictions = db.prepare(`
  SELECT contest_id, innings, over, bucket, score FROM predictions
  WHERE match_id = ? AND user_id = ? ORDER BY contest_id DESC, innings DESC, over DESC LIMIT 40
`);

app.get('/api/matches/:id/predictions', authMiddleware, (req, res) => {
  const id = req.params.id;
  res.set('Cache-Control', 'private, no-store').json({
    predictions: fanPredictions.all(id, req.user.id), personalRank: personalRank(id, req.user.id)
  });
});

app.post('/api/matches/:id/predictions', authMiddleware, (req, res) => {
  const { innings, over, bucket, contest_id } = req.body || {};
  if (![1, 2].includes(innings) || !Number.isInteger(over) || over < 0 || over > 19 ||
      !buckets.includes(bucket) || (contest_id !== undefined && (!Number.isSafeInteger(contest_id) || contest_id < 1))) {
    return res.status(400).json({ error: 'Invalid innings, over or bucket' });
  }
  const status = addPrediction.immediate(req.params.id, req.user.id, { innings, over, bucket, contest_id });
  if (status === 403) return res.status(403).json({ error: 'Predictions are closed for that over' });
  if (status === 409) return res.status(409).json({ error: 'You already predicted this over' });
  res.json({ success: true });
});

app.get('/api/matches/:id/leaderboard', (req, res) => res.json(leaderboard(req.params.id)));

const recordCustomBall = db.transaction((id, input) => {
  const before = scorecard(id);
  const { contest_id, innings, over } = before.nextDelivery;
  if (innings === 1 && before.complete && before.contest_id !== contest_id) return null;
  const changingInnings = contest_id !== before.contest_id || innings !== before.innings;
  const legalBalls = changingInnings ? 0 : before.legalBalls;
  const delivery = {
    match_id: id, seq: before.seq + 1, contest_id, innings, over,
    ball: legalBalls % 6 + 1, runs: input.runs, extras: input.extras,
    wickets: input.wickets, legal: Number(input.legal),
    batsman: input.batsman, bowler: input.bowler
  };
  delivery.commentary = factualCommentary(delivery);
  delivery.commentary_source = 'stored';
  db.prepare(`
    INSERT INTO balls (match_id, seq, contest_id, innings, over, ball, runs, extras, wickets,
      legal, batsman, bowler, commentary, commentary_ready, commentary_source)
    VALUES (@match_id, @seq, @contest_id, @innings, @over, @ball, @runs, @extras, @wickets,
      @legal, @batsman, @bowler, @commentary, 0, 'stored')
  `).run(delivery);
  const score = scorecard(id, true);
  const settled = score.complete || (delivery.legal && score.legalBalls % 6 === 0);
  if (settled) settleOver(id, contest_id, innings, over);
  if (score.complete) {
    enqueueSummary(id, contest_id, innings, delivery.seq);
    if (innings === 2) db.prepare("UPDATE matches SET status = 'completed' WHERE id = ?").run(id);
  }
  const event = { type: 'ball', ...delivery, score, committedAt: Date.now() };
  recordEvent(id, event);
  push.queueWicket(delivery, score);
  if (settled) recordEvent(id, { type: 'leaderboard', contest_id, leaderboard: leaderboard(id, contest_id) });
  return { ball: delivery, score };
});

app.post('/api/matches/:id/balls', authMiddleware, adminMiddleware, (req, res) => {
  const id = req.params.id;
  if (id === 'demo') return res.status(400).json({ error: 'Use the simulator controls for the demo match' });
  const match = matchById.get(id);
  if (match.status === 'completed') return res.status(409).json({ error: 'Match is already completed' });
  const runs = req.body?.runs;
  const extras = req.body?.extras ?? 0;
  const wickets = req.body?.wickets ?? 0;
  const legal = req.body?.legal ?? extras === 0;
  const batsman = typeof req.body?.batsman === 'string' ? req.body.batsman.trim() : '';
  const bowler = typeof req.body?.bowler === 'string' ? req.body.bowler.trim() : '';
  if (!Number.isInteger(runs) || runs < 0 || runs > 6 ||
      !Number.isInteger(extras) || extras < 0 || extras > 5 ||
      !Number.isInteger(wickets) || wickets < 0 || wickets > 1 ||
      typeof legal !== 'boolean' && ![0, 1].includes(legal) ||
      batsman.length < 1 || batsman.length > 40 || bowler.length < 1 || bowler.length > 40) {
    return res.status(400).json({ error: 'Invalid delivery details' });
  }
  const result = recordCustomBall.immediate(id, { runs, extras, wickets, legal: Boolean(legal), batsman, bowler });
  if (!result) return res.status(409).json({ error: 'Match is already completed' });
  fanout.notify();
  res.status(201).json(result);
});

const publicChat = 'c.id, c.text, c.created_at, u.name';
app.get('/api/matches/:id/chat', (req, res) => {
  if (req.query.before !== undefined) {
    const before = cursor(req.query.before);
    if (!before) return res.status(400).json({ error: 'Invalid chat cursor' });
    const rows = db.prepare(`
      SELECT ${publicChat} FROM chat c JOIN users u ON c.user_id = u.id
      WHERE c.match_id = ? AND c.id < ? ORDER BY c.id DESC LIMIT 101
    `).all(req.params.id, before);
    return res.json({ messages: rows.slice(0, 100).reverse(), hasMore: rows.length > 100 });
  }
  const rows = db.prepare(`
    SELECT ${publicChat} FROM chat c JOIN users u ON c.user_id = u.id
    WHERE c.match_id = ? ORDER BY c.id DESC LIMIT 101
  `).all(req.params.id);
  res.json({ messages: rows.slice(0, 100).reverse(), hasMore: rows.length > 100 });
});

const chatWindow = 10_000;
const reserveChat = db.transaction((userId) => {
  const now = Date.now();
  db.prepare('DELETE FROM chat_attempts WHERE attempted_at <= ?').run(now - chatWindow);
  const attempts = db.prepare('SELECT attempted_at FROM chat_attempts WHERE user_id = ? ORDER BY attempted_at').pluck().all(userId);
  const allowed = attempts.length < 5;
  if (allowed) {
    db.prepare('INSERT INTO chat_attempts (user_id, attempted_at) VALUES (?, ?)').run(userId, now);
    attempts.push(now);
  }
  return { allowed, resets: attempts.map(time => time + chatWindow - now) };
});
const saveChat = db.transaction((id, userId, text) => {
  const inserted = db.prepare('INSERT INTO chat (match_id, user_id, text) VALUES (?, ?, ?)').run(id, userId, text);
  const message = db.prepare(`SELECT ${publicChat} FROM chat c JOIN users u ON c.user_id = u.id WHERE c.id = ?`).get(inserted.lastInsertRowid);
  recordEvent(id, { type: 'chat', message });
  return message;
});
let moderationInFlight = 0;
app.post('/api/matches/:id/chat', authMiddleware, chatLimit, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 500) return res.status(400).json({ error: 'Enter a message of 1–500 characters' });
  const { allowed, resets } = reserveChat.immediate(req.user.id);
  res.set('X-Chat-Resets', resets.join(','));
  if (!allowed) {
    return res.set('Retry-After', String(Math.ceil(resets[0] / 1000))).status(429).json({ error: 'Rate limit exceeded. Send up to 5 messages per 10 seconds.' });
  }
  if (moderationInFlight >= 16) return res.status(503).json({ error: 'Moderation is busy. Try again shortly.' });
  moderationInFlight++;
  let moderation;
  try {
    moderation = await moderateChat(text);
  } finally {
    moderationInFlight--;
  }
  if (moderation === 'block') return res.status(422).json({ error: 'Message blocked by moderation' });
  if (moderation !== 'allow') return res.status(503).json({ error: 'Moderation is unavailable. Try again shortly.' });
  const id = req.params.id;
  const message = saveChat.immediate(id, req.user.id, text);
  fanout.notify();
  res.json({ success: true, message });
});

let asksInFlight = 0;
app.post('/api/matches/:id/ask', authMiddleware, askLimit, async (req, res) => {
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!question || question.length > 300) return res.status(400).json({ error: 'Enter a question of 1–300 characters' });
  if (asksInFlight >= 16) return res.status(503).json({ error: 'Ask is busy. Try again shortly.' });
  asksInFlight++;
  try {
    res.json({ answer: await askMatch(req.params.id, question) });
  } finally {
    asksInFlight--;
  }
});

app.post('/api/matches/:id/simulate', authMiddleware, adminMiddleware, (req, res) => {
  if (req.params.id !== 'demo') return res.status(400).json({ error: 'Only demo can be simulated' });
  if (!simulatorEnabled) return res.json({ success: true, message: 'Simulation is managed by the primary instance' });
  res.json({ success: true, message: simulator.start() ? 'Simulation started' : 'Simulation already running' });
});

app.post('/api/matches/:id/simulate/stop', authMiddleware, adminMiddleware, (req, res) => {
  if (req.params.id !== 'demo') return res.status(400).json({ error: 'Only demo can be simulated' });
  if (!simulatorEnabled) return res.json({ success: true, message: 'Simulation is managed by the primary instance' });
  res.json({ success: true, message: simulator.stop() ? 'Simulation paused' : 'Simulation already paused' });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint not found' }));
const dist = path.join(__dirname, '..', 'frontend', 'dist');
if (fs.existsSync(dist)) {
  app.use('/assets', compressPublic, express.static(path.join(dist, 'assets'), {
    maxAge: '1y', immutable: true
  }));
  app.use(express.static(dist));
}
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) report('HTTP request', error);
  res.status(status).json({ error: status === 413 ? 'Request too large' : status === 500 ? 'Internal server error' : 'Invalid request' });
});

const subscribers = new Map();
const MAX_BUFFER = 512 * 1024;
let activeReplays = 0;
const connectionsByIP = new Map();
function reject(socket, status) {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

server.on('upgrade', (req, socket, head) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return reject(socket, '400 Bad Request');
  }
  if (url.pathname !== '/ws') return reject(socket, '404 Not Found');
  // Non-browser clients may omit Origin. This subscription only exposes public data.
  if (req.headers.origin && !origins.includes(req.headers.origin)) return reject(socket, '403 Forbidden');
  const id = url.searchParams.get('matchId');
  const from = cursor(url.searchParams.get('since'));
  if (!id || from === null) return reject(socket, '400 Bad Request');
  if (!matchById.get(id)) return reject(socket, '404 Not Found');
  const forwarded = (req.headers['x-forwarded-for'] || '').split(',').map(value => value.trim());
  const ip = (proxyHops ? forwarded.at(-proxyHops) : null) || socket.remoteAddress;
  const high = lastSeq.get(id).seq;
  if (from > high) return reject(socket, '400 Bad Request');
  if (wss.clients.size >= 2000 || (connectionsByIP.get(ip) || 0) >= wsLimit || activeReplays >= 160) {
    return reject(socket, '503 Service Unavailable');
  }
  wss.handleUpgrade(req, socket, head, ws => {
    connectionsByIP.set(ip, (connectionsByIP.get(ip) || 0) + 1);
    attach(ws, id, ip, from);
  });
});

let lastSlowWrite = 0;
function send(ws, serialized) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  if (ws.bufferedAmount + Buffer.byteLength(serialized) > MAX_BUFFER) {
    ws.terminate();
    return false;
  }
  const started = performance.now();
  ws.send(serialized, { binary: false, compress: Buffer.byteLength(serialized) >= 900 }, error => {
    if (error) ws.terminate();
    const elapsed = performance.now() - started;
    if (elapsed > 150 && Date.now() - lastSlowWrite > 10000) {
      lastSlowWrite = Date.now();
      console.warn('Slow WebSocket write', { elapsedMs: Math.ceil(elapsed), bytes: Buffer.byteLength(serialized) });
    }
  });
  return true;
}

const snapshots = new Map();
const replaySnapshot = db.transaction(id => {
  const watermark = latestEventId();
  const cached = snapshots.get(id);
  if (cached?.watermark === watermark) return cached;
  const score = scorecard(id, true);
  const commentary = db.prepare(`
    SELECT seq, commentary, commentary_source FROM balls WHERE match_id = ? AND contest_id = ?
    ORDER BY seq DESC LIMIT 80
  `).all(id, score.contest_id);
  const sync = JSON.stringify({
    type: 'sync', score, commentary, leaderboard: leaderboard(id, score.contest_id), summaries: listSummaries(id)
  });
  const snapshot = { watermark, sync, high: score.seq };
  snapshots.set(id, snapshot);
  return snapshot;
});

function attach(ws, id, ip, from) {
  const { watermark, sync, high } = replaySnapshot(id);
  if (!subscribers.has(id)) subscribers.set(id, new Set());
  const group = subscribers.get(id);
  const connection = { ws, pending: [], alive: true, watermark, timer: null };
  group.add(connection);
  ws.on('pong', () => { connection.alive = true; });
  ws.on('message', () => ws.close(1008, 'Read-only subscription'));
  ws.on('error', () => ws.terminate());
  ws.once('close', () => {
    clearTimeout(connection.timer);
    const count = connectionsByIP.get(ip);
    if (count <= 1) connectionsByIP.delete(ip);
    else connectionsByIP.set(ip, count - 1);
    group.delete(connection);
    if (!group.size) subscribers.delete(id);
  });

  activeReplays++;
  const deadline = setTimeout(() => ws.terminate(), 30_000);
  void (async () => {
    try {
      let seq = from;
      while (seq < high && ws.readyState === WebSocket.OPEN) {
        if (ws.bufferedAmount > MAX_BUFFER / 2) {
          await delay(10);
          continue;
        }
        const rows = batch.all(id, seq, high);
        if (!rows.length) break;
        for (const ball of rows) {
          if (!send(ws, JSON.stringify({ type: 'ball', ...ball }))) return;
        }
        seq = rows.at(-1).seq;
        await new Promise(resolve => setImmediate(resolve));
      }
      if (!send(ws, sync)) return;
      drainPending(connection);
    } catch {
      ws.terminate();
    } finally {
      clearTimeout(deadline);
      activeReplays--;
    }
  })();
}

function drainPending(connection) {
  connection.timer = null;
  const pending = connection.pending;
  connection.pending = null;
  for (const frame of pending) if (!send(connection.ws, frame)) break;
}

function broadcast(id, event, journalId) {
  const group = subscribers.get(id);
  if (!group) return;
  const serialized = Buffer.from(JSON.stringify(event.type === 'ball'
    ? { ...event, dispatchedAt: Date.now() } : event));
  // A shared access link can sit behind several proxy addresses. Pace the
  // whole match across 50 slots, with at most 98 ms scheduled delay.
  let position = 0;
  // At sustained high input rates a timer would accumulate many balls and
  // turn each flush into another burst. Drain immediately instead.
  const isBall = event.type === 'ball';
  const now = performance.now();
  const pace = isBall && group.size > 8 && (group.lastBallAt === undefined || now - group.lastBallAt >= 250);
  if (isBall) group.lastBallAt = now;
  for (const connection of group) {
    if (journalId <= connection.watermark) continue;
    if (isBall && !pace && connection.timer) {
      clearTimeout(connection.timer);
      drainPending(connection);
    }
    if (connection.pending) {
      if (connection.pending.length >= 128) connection.ws.terminate();
      else connection.pending.push(serialized);
      continue;
    }
    const wait = pace ? 2 * (position++ % 50) : 0;
    if (!wait) send(connection.ws, serialized);
    else {
      connection.pending = [serialized];
      connection.timer = setTimeout(drainPending, wait, connection);
    }
  }
}
simulator.setPublisher(fanout.notify);

const heartbeat = setInterval(() => {
  for (const group of subscribers.values()) {
    for (const connection of group) {
      if (!connection.alive) connection.ws.terminate();
      else {
        connection.alive = false;
        if (connection.ws.readyState === WebSocket.OPEN) connection.ws.ping();
      }
    }
  }
}, 30_000);
heartbeat.unref();
server.on('close', () => {
  snapshots.clear();
  clearInterval(backupTimer);
  simulator.stop();
  fanout.stop();
});

function startServer(port = Number(process.env.PORT || 3000), host = process.env.HOST || '127.0.0.1') {
  return server.listen(port, host, () => {
    fanout.start();
    if (simulatorEnabled) {
      if (process.env.SEED_MOCK_MATCHES === 'true' || (process.env.SEED_MOCK_MATCHES === undefined &&
          !production && process.env.NODE_ENV !== 'test')) {
        require('./mock-data').seedMockMatches.immediate();
      }
      simulator.start();
      backupTimer = scheduleBackups(db, report);
    }
    if (require.main === module) console.log(`Krikbuzz Live listening on ${host}:${server.address().port}`);
  });
}

if (require.main === module) {
  startServer();
  const shutdown = () => {
    simulator.stop();
    for (const ws of wss.clients) ws.terminate();
    server.close();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

module.exports = { app, server, wss, startServer };
