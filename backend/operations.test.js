const { mkdtempSync, rmSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const Database = require('better-sqlite3');
process.env.DB_PATH = ':memory:';
process.env.GROQ_API_KEY = '';
const db = require('./db');
const { backup, restore } = require('./backup');
const { sanitize } = require('./monitoring');
const { recordUsage, getUsage } = require('./usage');
const { readiness } = require('./health');

afterAll(() => db.close());

test('backs up a database with uncheckpointed WAL changes, rotates owned backups and restores to a new file', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'krikbuzz-backup-test-'));
  const live = new Database(path.join(directory, 'live.db'));
  const destination = path.join(directory, 'restored.db');
  try {
    live.pragma('journal_mode = WAL');
    live.exec('CREATE TABLE balls(seq INTEGER); CREATE TABLE refresh_sessions(id TEXT); INSERT INTO refresh_sessions VALUES(1)');
    await backup(live, directory, 1);
    live.exec('INSERT INTO balls VALUES (27)');
    const copy = await backup(live, directory, 1);
    expect(readdirSync(directory).filter(file => file.startsWith('krikbuzz-') && file.endsWith('.db'))).toHaveLength(1);
    await restore(copy, destination);
    const restored = new Database(destination, { readonly: true });
    try {
      expect(restored.prepare('SELECT seq FROM balls').get().seq).toBe(27);
      expect(restored.prepare('SELECT COUNT(*) AS n FROM refresh_sessions').get().n).toBe(0);
    } finally {
      restored.close();
    }
    await expect(restore(copy, destination)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(live.prepare('SELECT COUNT(*) AS n FROM refresh_sessions').get().n).toBe(1);
  } finally {
    live.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('accumulates token counts, prices requests and alerts once per UTC day', () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const rates = { inputRate: 2, outputRate: 4, threshold: 1 };
    for (let i = 0; i < 3; i++) recordUsage('model', { prompt_tokens: 250000, completion_tokens: 125000 }, rates);
    recordUsage('model', undefined, rates);
    expect(getUsage().models[0]).toMatchObject({
      calls: 4, input_tokens: 750000, output_tokens: 375000, estimated_usd: 3, unpriced_calls: 1
    });
    expect(getUsage().alerted).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    warn.mockRestore();
  }
});

test('redacts input, credentials and user data from error reports', () => {
  const event = sanitize({
    request: { data: 'private chat' }, user: { email: 'private@example.test' }, extra: { token: 'private' },
    exception: { values: [{ type: 'Error', value: 'private', stacktrace: { frames: [{ filename: '/private/server.js', lineno: 17 }] } }] }
  });
  expect(JSON.stringify(event)).not.toContain('private');
  expect(event.exception.values[0].stacktrace.frames[0]).toMatchObject({ filename: 'server.js', lineno: 17 });
});

test('returns degraded readiness on a failed Redis check without disclosing the failure', async () => {
  const response = { set: jest.fn().mockReturnThis(), status: jest.fn().mockReturnThis(), json: jest.fn() };
  const check = jest.fn().mockRejectedValue(new Error('private connection detail'));
  const handler = readiness({ check });
  await handler({}, response);
  await handler({}, response);
  expect(response.status).toHaveBeenCalledWith(503);
  expect(response.json).toHaveBeenCalledWith({
    status: 'degraded', dependencies: { database: 'ok', redis: 'unavailable', llm: 'disabled' }
  });
  expect(check).toHaveBeenCalledTimes(1);
});
