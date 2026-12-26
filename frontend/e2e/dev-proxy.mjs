import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createServer } from 'vite';

const require = createRequire(import.meta.url);
const WebSocket = createRequire(new URL('../../backend/package.json', import.meta.url))('ws');
const origin = 'http://127.0.0.1:3043';
Object.assign(process.env, {
  DB_PATH: ':memory:', NODE_ENV: 'test', JWT_SECRET: randomUUID() + randomUUID(),
  REDIS_URL: '', VAPID_PUBLIC_KEY: '', GROQ_API_KEY: '', SIMULATOR_ENABLED: 'false',
  FRONTEND_URL: origin, TRUST_PROXY_HOPS: '1'
});

const { startServer, server, wss } = require('../../backend');
const { tick } = require('../../backend/simulator');
const db = require('../../backend/db');
let vite;
let socket;
let timeout;
try {
  await once(startServer(0), 'listening');
  process.env.API_TARGET = 'http://127.0.0.1:' + server.address().port;
  vite = await createServer({ server: { port: 3043, host: '127.0.0.1', strictPort: true } });
  await vite.listen();
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Krikbuzz Live/);
  const signup = await fetch(origin + '/api/auth/signup', {
    method: 'POST', headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Proxy Fan', email: 'proxy@example.invalid', password: 'ProxyFixture!12' })
  });
  assert.equal(signup.status, 200);
  const cookie = signup.headers.get('set-cookie').split(';')[0];
  const renewed = await fetch(origin + '/api/auth/refresh', { method: 'POST', headers: { origin, cookie } });
  assert.equal(renewed.status, 200);
  socket = new WebSocket('ws://127.0.0.1:3043/ws?matchId=demo&since=6', { origin });
  const received = new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('Timed out waiting for the proxy delivery')), 5000);
    socket.on('error', reject);
    socket.on('message', value => {
      const event = JSON.parse(value);
      if (event.type === 'ball') resolve(event);
    });
  });
  await once(socket, 'open');
  tick({ runs: 4, wickets: 0, extras: 0 });
  const event = await received;
  assert.equal(event.seq, 7);
  assert.equal(event.score.runs, 18);
  console.log('Vite proxy passed HTML, signup, refresh cookie and WebSocket delivery checks.');
} finally {
  clearTimeout(timeout);
  socket?.terminate();
  for (const client of wss.clients) client.terminate();
  await vite?.close();
  await new Promise(resolve => server.close(resolve));
  db.close();
}
