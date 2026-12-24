const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const port = Number(process.env.WEB_PORT || 5173);
const origin = 'http://127.0.0.1:' + port;
const browserOrigin = process.env.FRONTEND_URL?.split(',')[0] || 'http://localhost:' + port;

async function verify() {
  let page;
  for (let attempt = 0; attempt < 30; attempt++) {
    page = await fetch(origin).catch(() => null);
    if (page?.ok) break;
    await delay(1000);
  }
  assert.ok(page?.ok, 'Frontend did not become ready');
  assert.match(await page.text(), /Krikbuzz Live/);
  const readiness = await fetch(origin + '/api/health/ready');
  assert.equal(readiness.status, 200);
  const { dependencies } = await readiness.json();
  assert.equal(dependencies.database, 'ok');
  assert.equal(dependencies.redis, 'ok');
  const signup = await fetch(origin + '/api/auth/signup', {
    method: 'POST', headers: { origin: browserOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Smoke Fan', email: randomUUID() + '@example.invalid', password: 'ComposeTest!43' })
  });
  assert.equal(signup.status, 200);
  assert.match(signup.headers.get('set-cookie'), /HttpOnly/);
  const { seq } = await (await fetch(origin + '/api/matches/demo/scorecard')).json();
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws?matchId=demo&since=' + seq, { origin: browserOrigin });
  const timeout = setTimeout(() => ws.terminate(), 9000);
  try {
    await new Promise((resolve, reject) => {
      ws.on('error', reject);
      ws.on('close', () => reject(new Error('Socket closed before live delivery')));
      ws.on('message', data => {
        const event = JSON.parse(data);
        if (event.type === 'ball' && event.seq > seq) resolve();
      });
    });
  } finally {
    clearTimeout(timeout);
    ws.terminate();
  }
  console.log('Verified frontend, API, Redis, session cookie and WebSocket delivery.');
}

verify().catch(error => { console.error(error.message); process.exitCode = 1; });
