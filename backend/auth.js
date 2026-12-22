const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');

const secret = process.env.JWT_SECRET;
if (!secret || Buffer.byteLength(secret) < 32 || secret === 'krikbuzz-secret-key-change-in-production') {
  throw new Error('Set JWT_SECRET to a unique, randomly generated secret of at least 32 bytes.');
}

const issuer = 'krikbuzz-live';
const audience = 'krikbuzz-api';
const hashPassword = password => bcrypt.hash(password, 10);
const comparePassword = (password, hash) => bcrypt.compare(password, hash);
const generateToken = (user, sessionId) => jwt.sign(sessionId ? { sid: sessionId } : {}, secret, {
  algorithm: 'HS256', subject: String(user.id), issuer, audience, expiresIn: '1h'
});

function authMiddleware(req, res, next) {
  const token = /^Bearer (\S+)$/i.exec(req.get('authorization') || '');
  if (!token) return res.status(401).json({ error: 'Bearer token required' });
  let claims;
  try {
    claims = jwt.verify(token[1], secret, { algorithms: ['HS256'], issuer, audience });
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  const id = Number(claims.sub);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(401).json({ error: 'Invalid session' });
  const db = require('./db');
  if (claims.sid && !db.prepare('SELECT 1 FROM refresh_sessions WHERE id = ? AND user_id = ? AND expires_at > ?')
    .get(claims.sid, id, Date.now())) return res.status(401).json({ error: 'Session expired' });
  req.user = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?').get(id);
  if (!req.user) return res.status(401).json({ error: 'Invalid session' });
  next();
}

function adminMiddleware(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
  next();
}

module.exports = { hashPassword, comparePassword, generateToken, authMiddleware, adminMiddleware };
