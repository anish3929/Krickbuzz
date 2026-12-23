const db = require('./db');
const { createHash, randomBytes } = require('node:crypto');
const { report } = require('./monitoring');

const exactHosts = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com'
]);
const hostSuffixes = ['.notify.windows.com', '.push.apple.com'];

function allowedHost(hostname) {
  if (exactHosts.has(hostname)) return true;
  return hostSuffixes.some(suffix => hostname.endsWith(suffix) && hostname.length > suffix.length);
}

const publicKey = process.env.VAPID_PUBLIC_KEY || '';
const privateKey = process.env.VAPID_PRIVATE_KEY || '';
const subject = process.env.VAPID_SUBJECT || '';
const enabled = Boolean(publicKey && privateKey && subject);
if (enabled && (!/^[\w-]{87}$/.test(publicKey) || !/^[\w-]{43}$/.test(privateKey) ||
    !/^(mailto:[^\s]+|https:\/\/[^\s]+)$/.test(subject))) throw new Error('Invalid VAPID configuration');

async function sendWebPush(subscription, body, options) {
  const { sendNotification } = await import('web-push');
  return sendNotification(subscription, body, { ...options, vapidDetails: { subject, publicKey, privateKey } });
}

function validateEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return null;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
        !allowedHost(url.hostname) || url.pathname === '/') return null;
    return url.href;
  } catch {
    return null;
  }
}

function decodeBase64Url(value, expectedBytes) {
  if (typeof value !== 'string' || !/^[\w-]+={0,2}$/.test(value)) return false;
  return Buffer.from(value, 'base64url').length === expectedBytes;
}

function validateSubscription(input) {
  const endpoint = validateEndpoint(input?.endpoint);
  const { p256dh, auth } = input?.keys || {};
  if (!endpoint || !decodeBase64Url(p256dh, 65) || !decodeBase64Url(auth, 16)) return null;
  return { endpoint, keys: { p256dh, auth } };
}

const save = db.prepare(`
  INSERT INTO push_subscriptions (match_id, user_id, endpoint, subscription)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(match_id, endpoint) DO UPDATE SET subscription = excluded.subscription
  WHERE push_subscriptions.user_id = excluded.user_id
`);
const owned = db.prepare('SELECT 1 FROM push_subscriptions WHERE match_id = ? AND user_id = ? AND endpoint = ?');
const count = db.prepare('SELECT COUNT(*) AS total FROM push_subscriptions WHERE user_id = ? AND match_id = ?');
const remove = db.prepare('DELETE FROM push_subscriptions WHERE match_id = ? AND user_id = ? AND endpoint = ?');
const checkStatus = db.prepare(`
  SELECT c.sent_at AS sentAt, c.confirmed_at AS confirmedAt FROM push_checks c
  JOIN push_subscriptions s ON s.id = c.subscription_id
  WHERE s.match_id = ? AND s.user_id = ? AND s.endpoint = ?
`);
const device = db.prepare('SELECT id, subscription FROM push_subscriptions WHERE match_id = ? AND user_id = ? AND endpoint = ?');
const startCheck = db.prepare(`
  INSERT INTO push_checks (subscription_id, token_hash, sent_at) VALUES (?, ?, ?)
  ON CONFLICT(subscription_id) DO UPDATE SET token_hash = excluded.token_hash,
    sent_at = excluded.sent_at, confirmed_at = NULL
  WHERE push_checks.sent_at <= excluded.sent_at - 30000
`);
const confirmCheck = db.prepare(`
  UPDATE push_checks SET confirmed_at = ?, token_hash = NULL
  WHERE token_hash = ? AND sent_at > ?
`);
const hash = token => createHash('sha256').update(token).digest('hex');
function confirmTest(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return false;
  const now = Date.now();
  return Boolean(confirmCheck.run(now, hash(token), now - 120000).changes);
}

const clearCheck = db.prepare('DELETE FROM push_checks WHERE subscription_id = ? AND token_hash = ?');

async function sendTest(matchId, userId, endpoint, send = sendWebPush) {
  const row = device.get(matchId, userId, endpoint);
  if (!row) return 404;
  const subscription = validateSubscription(JSON.parse(row.subscription));
  if (!subscription) return 404;
  const receipt = randomBytes(32).toString('hex');
  const receiptHash = hash(receipt);
  const now = Date.now();
  if (!startCheck.run(row.id, receiptHash, now).changes) return 429;
  try {
    await send(subscription, JSON.stringify({
      title: 'Test wicket alert · Krikbuzz Live', body: 'Wicket alerts are enabled. Tap to open the match.',
      matchId, seq: now, receipt
    }), { TTL: 120, timeout: 4500 });
    return 202;
  } catch (error) {
    if ([404, 410].includes(error.statusCode)) {
      remove.run(matchId, userId, endpoint);
      return 410;
    }
    clearCheck.run(row.id, receiptHash);
    report('Wicket push test', error);
    return 503;
  }
}
const queue = db.prepare(`
  INSERT OR IGNORE INTO wicket_deliveries (subscription_id, seq, message, queued_at, next_attempt)
  SELECT id, @seq, @message, @now, @now FROM push_subscriptions WHERE match_id = @match_id
`);

function queueWicket(ball, score) {
  if (!ball.wickets) return;
  queue.run({
    seq: ball.seq,
    match_id: ball.match_id,
    now: Date.now(),
    message: JSON.stringify({
      title: 'Wicket · Krikbuzz Live',
      body: `${score.battingTeam} at ${score.runs}/${score.wickets} after ${score.overs} overs.`,
      matchId: ball.match_id,
      seq: ball.seq
    })
  });
}

let busy = false;
const removeJob = db.prepare('DELETE FROM wicket_deliveries WHERE subscription_id = ? AND seq = ?');

async function deliverWickets(send = enabled ? sendWebPush : null) {
  if (!send || busy) return;
  busy = true;
  try {
    const now = Date.now();
    db.prepare('DELETE FROM wicket_deliveries WHERE queued_at < ?').run(now - 120_000);
    const jobs = db.prepare(`
      SELECT d.*, s.subscription FROM wicket_deliveries d
      JOIN push_subscriptions s ON s.id = d.subscription_id
      WHERE d.next_attempt <= ? ORDER BY d.next_attempt LIMIT 8
    `).all(now);
    await Promise.all(jobs.map(async job => {
      const subscription = validateSubscription(JSON.parse(job.subscription));
      if (!subscription) {
        db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(job.subscription_id);
        return;
      }
      try {
        await send(subscription, job.message, { TTL: 120, timeout: 4500 });
        removeJob.run(job.subscription_id, job.seq);
      } catch (error) {
        if ([404, 410].includes(error.statusCode)) {
          db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(job.subscription_id);
        } else {
          report('Wicket push delivery', error);
          if (job.attempts >= 2) {
            removeJob.run(job.subscription_id, job.seq);
          } else {
            db.prepare(`
              UPDATE wicket_deliveries SET attempts = attempts + 1, next_attempt = ?
              WHERE subscription_id = ? AND seq = ?
            `).run(Date.now() + 1000 * 2 ** job.attempts, job.subscription_id, job.seq);
          }
        }
      }
    }));
  } finally {
    busy = false;
  }
}

const add = db.transaction((matchId, userId, data) => {
  if (!owned.get(matchId, userId, data.endpoint) && count.get(userId, matchId).total >= 5) return false;
  return Boolean(save.run(matchId, userId, data.endpoint, JSON.stringify(data)).changes);
});

module.exports = {
  sendTest, confirmTest, checkStatus: (matchId, userId, endpoint) => checkStatus.get(matchId, userId, endpoint) || null,
  publicKey: enabled ? publicKey : null, validateEndpoint, validateSubscription, queueWicket, deliverWickets,
  subscribe: (matchId, userId, data) => add.immediate(matchId, userId, data),
  isSubscribed: (matchId, userId, endpoint) => Boolean(owned.get(matchId, userId, endpoint)),
  unsubscribe: (matchId, userId, endpoint) => remove.run(matchId, userId, endpoint)
};
