const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const WebSocket = require('ws');

const redisIntegration = process.env.TEST_REDIS_URL ? test : test.skip;

redisIntegration('two API processes share Redis live balls and SQLite replay', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'krikbuzz-cluster-'));
  const channel = `krikbuzz:cluster-test:${randomUUID()}`;
  const secret = randomUUID() + randomUUID();
  const children = [];
  const sockets = [];

  async function start() {
    const child = spawn(process.execPath, ['-e', `
      const { startServer } = require('./index');
      const simulator = require('./simulator');
      startServer(0).once('listening', function () { process.send({ port: this.address().port }); });
      process.on('message', message => { if (message === 'tick') simulator.tick({ runs: 4, extras: 0, wickets: 0 }); });
    `], {
      cwd: __dirname,
      env: {
        ...process.env, HOST: '127.0.0.1', DB_PATH: join(directory, 'cluster.db'),
        JWT_SECRET: secret, REDIS_URL: process.env.TEST_REDIS_URL, REDIS_CHANNEL: channel,
        SIMULATOR_ENABLED: 'false', GROQ_API_KEY: '', VAPID_PUBLIC_KEY: ''
      },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    children.push(child);
    const [{ port }] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(([code]) => { throw new Error(`Instance exited: ${code}`); })
    ]);
    return { child, port };
  }

  async function joinMatch(port, since) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${since}`);
    sockets.push(ws);
    const seen = [];
    ws.on('message', data => seen.push(JSON.parse(data)));
    await once(ws, 'open');
    return seen;
  }

  async function waitFor(check) {
    for (let i = 0; i < 100; i++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Cluster live events did not arrive');
  }

  try {
    const primary = await start();
    const secondary = await start();
    const url = port => `http://127.0.0.1:${port}/api`;
    for (const worker of [primary, secondary]) {
      let ready = false;
      for (let attempt = 0; attempt < 50 && !ready; attempt++) {
        ready = (await fetch(url(worker.port) + '/health/ready')).ok;
        if (!ready) await new Promise(resolve => setTimeout(resolve, 50));
      }
      expect(ready).toBe(true);
    }
    const signup = await fetch(url(primary.port) + '/auth/signup', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'cluster@example.invalid', name: 'Cluster fan', password: 'Cluster123!' })
    });
    const { token } = await signup.json();
    const ask = port => fetch(url(port) + '/matches/demo/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ question: 'What is the score?' })
    });
    for (let i = 0; i < 10; i++) expect((await ask(i % 2 ? secondary.port : primary.port)).status).toBe(200);
    expect((await ask(secondary.port)).status).toBe(429);
    const left = await joinMatch(primary.port, 6);
    const right = await joinMatch(secondary.port, 6);
    await waitFor(() => left.some(event => event.type === 'sync') && right.some(event => event.type === 'sync'));
    primary.child.send('tick');
    await waitFor(() => left.some(event => event.type === 'ball') && right.some(event => event.type === 'ball'));
    expect(left.filter(event => event.type === 'ball').map(event => event.seq)).toEqual([7]);
    expect(right.filter(event => event.type === 'ball').map(event => event.seq)).toEqual([7]);
    const replay = await fetch(`http://127.0.0.1:${secondary.port}/api/matches/demo/balls?since=6`);
    expect((await replay.json()).balls.map(ball => ball.seq)).toEqual([7]);
    const stopped = once(secondary.child, 'exit');
    secondary.child.kill();
    await stopped;
    primary.child.send('tick');
    await waitFor(() => left.some(event => event.seq === 8));
    const replacement = await start();
    const resumed = await joinMatch(replacement.port, 7);
    await waitFor(() => resumed.some(event => event.type === 'sync'));
    expect(resumed.filter(event => ['ball', 'sync'].includes(event.type))
      .map(event => event.type === 'sync' ? 'sync' : event.seq)).toEqual([8, 'sync']);
    primary.child.send('tick');
    await waitFor(() => resumed.some(event => event.seq === 9) && left.some(event => event.seq === 9));
    expect(resumed.filter(event => event.type === 'ball').map(event => event.seq)).toEqual([8, 9]);
  } finally {
    for (const ws of sockets) ws.terminate();
    await Promise.all(children.map(child => {
      if (child.exitCode !== null || child.signalCode !== null) return undefined;
      const exited = once(child, 'exit');
      child.kill();
      return exited;
    }));
    rmSync(directory, { recursive: true, force: true });
  }
}, 25000);
