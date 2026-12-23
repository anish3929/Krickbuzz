process.env.DB_PATH = ':memory:';
const db = require('./db');
const push = require('./wicket-push');

const email = 'push-fixture@example.invalid';
const subscription = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/fixture',
  keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) }
};
const wicket = { match_id: 'demo', seq: 7, wickets: 1 };
const score = { battingTeam: 'India', runs: 15, wickets: 1, overs: '1.1' };

beforeEach(() => {
  db.exec('DELETE FROM users');
  db.prepare('INSERT INTO users (email, password, name) VALUES (?, ?, ?)').run(email, 'fixture', 'Push fixture');
});
afterAll(() => db.close());

test('accepts only allowed secure push provider endpoints and valid keys', () => {
  expect(push.validateSubscription(subscription)).toEqual(subscription);
  for (const endpoint of [
    'https://wns2-pn1p.notify.windows.com/w/?token=fixture',
    'https://updates.push.services.mozilla.com/wpush/v2/fixture',
    'https://push.services.mozilla.com/wpush/v2/fixture',
    'https://web.push.apple.com/Qfixture',
    'https://ap1.push.apple.com/Qfixture'
  ]) {
    expect(push.validateSubscription({
      endpoint,
      keys: { p256dh: 'A'.repeat(87) + '=', auth: 'B'.repeat(22) + '==' }
    })).toEqual({ endpoint, keys: { p256dh: 'A'.repeat(87) + '=', auth: 'B'.repeat(22) + '==' } });
  }
  for (const endpoint of [
    'http://fcm.googleapis.com/fcm/send/fixture',
    'https://fcm.googleapis.com.example.invalid/fcm/send/fixture',
    'https://evil-notify.windows.com/w/?token=fixture',
    'https://notify.windows.com/w/?token=fixture',
    'https://fcm.googleapis.com:8443/path',
    'https://127.0.0.1/push'
  ]) expect(push.validateSubscription({ ...subscription, endpoint })).toBeNull();
  expect(push.validateSubscription({ ...subscription, keys: { p256dh: 'A'.repeat(86), auth: 'B'.repeat(22) } })).toBeNull();
  expect(push.validateSubscription({ ...subscription, keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(21) } })).toBeNull();
});

test('a test alert targets only the owner, is throttled and requires a single-use receipt', async () => {
  const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
  push.subscribe('demo', owner, subscription);
  const send = jest.fn().mockResolvedValue(undefined);
  const testAlert = id => push.sendTest('demo', id, subscription.endpoint, send);
  expect(await testAlert(owner + 1)).toBe(404);
  expect(await testAlert(owner)).toBe(202);
  expect(await testAlert(owner)).toBe(429);
  expect(send).toHaveBeenCalledTimes(1);
  const [target, body] = send.mock.calls[0];
  expect(target).toEqual(subscription);
  const { receipt, title } = JSON.parse(body);
  expect(title).toMatch(/^Test wicket alert/);
  expect(push.checkStatus('demo', owner, subscription.endpoint).confirmedAt).toBeNull();
  expect(push.confirmTest('a'.repeat(64))).toBe(false);
  expect(push.confirmTest(receipt)).toBe(true);
  expect(push.confirmTest(receipt)).toBe(false);
  expect(push.checkStatus('demo', owner, subscription.endpoint).confirmedAt).toBeGreaterThan(0);
  expect(push.checkStatus('demo', owner + 1, subscription.endpoint)).toBeNull();
  expect(db.prepare('SELECT count(*) AS total FROM wicket_deliveries').get().total).toBe(0);
});

test('expires unused test receipts and removes a revoked device', async () => {
  const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
  push.subscribe('demo', owner, subscription);
  const send = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce({ statusCode: 410 });
  const testAlert = () => push.sendTest('demo', owner, subscription.endpoint, send);
  expect(await testAlert()).toBe(202);
  db.prepare('UPDATE push_checks SET sent_at = ?').run(Date.now() - 121000);
  expect(push.confirmTest(JSON.parse(send.mock.calls[0][1]).receipt)).toBe(false);
  expect(await testAlert()).toBe(410);
  expect(push.isSubscribed('demo', owner, subscription.endpoint)).toBe(false);
});

test('does not throttle retry when a test alert fails with a transient 503', async () => {
  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
    push.subscribe('demo', owner, subscription);
    const send = jest.fn()
      .mockRejectedValueOnce(new Error('transient upstream failure'))
      .mockResolvedValueOnce(undefined);
    expect(await push.sendTest('demo', owner, subscription.endpoint, send)).toBe(503);
    expect(await push.sendTest('demo', owner, subscription.endpoint, send)).toBe(202);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    errorSpy.mockRestore();
  }
});

test('queues a wicket once per subscribed device and removes expired subscriptions', async () => {
  const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
  expect(push.subscribe('demo', owner, subscription)).toBe(true);
  expect(push.isSubscribed('demo', owner, subscription.endpoint)).toBe(true);
  push.queueWicket({ ...wicket, wickets: 0 }, score);
  push.queueWicket(wicket, score);
  push.queueWicket(wicket, score);
  const send = jest.fn().mockResolvedValue(undefined);
  await push.deliverWickets(send);
  await push.deliverWickets(send);
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ seq: 7, matchId: 'demo', body: 'India at 15/1 after 1.1 overs.' });
  push.queueWicket({ ...wicket, seq: 8 }, score);
  await push.deliverWickets(jest.fn().mockRejectedValue({ statusCode: 410 }));
  expect(push.isSubscribed('demo', owner, subscription.endpoint)).toBe(false);
});
