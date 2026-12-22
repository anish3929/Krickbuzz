const { createHash, randomBytes, randomUUID } = require('node:crypto');
const db = require('./db');
const { generateToken } = require('./auth');

const lockTime = 15 * 60_000;
const lifetime = 7 * 24 * 60 * 60_000;
const cookieName = 'krikbuzz_refresh';
const cookieOptions = {
  httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/api/auth'
};
const lookup = db.prepare('SELECT * FROM login_attempts WHERE user_id = ?');
const reset = db.prepare('DELETE FROM login_attempts WHERE user_id = ?');
const update = db.prepare(`
  INSERT INTO login_attempts (user_id, failures, window_start, locked_until) VALUES (?, ?, ?, ?)
  ON CONFLICT(user_id) DO UPDATE SET failures = excluded.failures,
    window_start = excluded.window_start, locked_until = excluded.locked_until
`);

function validPassword(password) {
  return password.length >= 8 && Buffer.byteLength(password) <= 72 &&
    /\p{Lu}/u.test(password) && /\p{Ll}/u.test(password) && /\p{Nd}/u.test(password) && /[\p{P}\p{S}]/u.test(password);
}

const locked = id => (lookup.get(id)?.locked_until || 0) > Date.now();
const loginAttempt = db.transaction((id, verified) => {
  const now = Date.now();
  const attempt = lookup.get(id);
  if (attempt?.locked_until > now) return true;
  if (verified) {
    reset.run(id);
    return false;
  }
  const fresh = !attempt || now - attempt.window_start >= lockTime;
  const failures = fresh ? 1 : attempt.failures + 1;
  const until = failures >= 5 ? now + lockTime : 0;
  update.run(id, failures, fresh ? now : attempt.window_start, until);
  return Boolean(until);
});

function lockedResponse(res) {
  return res.status(429).set('Retry-After', '900').json({ error: 'Too many failed logins. Try again in 15 minutes.' });
}

function cookieHash(req) {
  const cookie = (req.headers.cookie || '').split(';').find(value => value.trim().startsWith(cookieName + '='));
  const token = cookie?.trim().slice(cookieName.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? hash(token) : null;
}

function hash(token) {
  return createHash('sha256').update(token).digest('hex');
}

const revoke = db.prepare('DELETE FROM refresh_sessions WHERE token_hash = ?');
const insert = db.prepare('INSERT INTO refresh_sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)');
const find = db.prepare(`
  SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.name, u.role
  FROM refresh_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?
`);

function respond(res, user, id, token, expiresAt) {
  res.cookie(cookieName, token, { ...cookieOptions, maxAge: expiresAt - Date.now() });
  return res.json({ token: generateToken(user, id), user });
}

const create = db.transaction((oldHash, id, user, token, expiry) => {
  db.prepare('DELETE FROM refresh_sessions WHERE expires_at <= ?').run(Date.now());
  if (oldHash) revoke.run(oldHash);
  insert.run(id, user.id, hash(token), expiry);
});

function issue(req, res, user) {
  const id = randomUUID();
  const token = randomBytes(32).toString('hex');
  const expiry = Date.now() + lifetime;
  create.immediate(cookieHash(req), id, user, token, expiry);
  return respond(res, user, id, token, expiry);
}

const rotate = db.transaction((oldHash, newHash) => {
  const row = find.get(oldHash, Date.now());
  if (!row) return null;
  db.prepare('UPDATE refresh_sessions SET token_hash = ? WHERE id = ?').run(newHash, row.session_id);
  return row;
});

function refresh(req, res) {
  const oldHash = cookieHash(req);
  const token = randomBytes(32).toString('hex');
  const row = oldHash && rotate.immediate(oldHash, hash(token));
  if (!row) return res.status(401).json({ error: 'Session expired' });
  const { session_id, expires_at, ...user } = row;
  return respond(res, user, session_id, token, expires_at);
}

function logout(req, res) {
  const oldHash = cookieHash(req);
  if (oldHash) revoke.run(oldHash);
  res.clearCookie(cookieName, cookieOptions);
  return res.json({ success: true });
}

module.exports = { validPassword, locked, loginAttempt, lockedResponse, issue, refresh, logout };
