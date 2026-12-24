const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { mkdtempSync, rmSync, existsSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { once } = require('node:events');

const directory = mkdtempSync(join(tmpdir(), 'krikbuzz-load-'));
const rateOnly = process.argv.includes('--rate');
const httpOnly = process.argv.includes('--http');
const clients = rateOnly ? 40 : 1020;
Object.assign(process.env, {
  KRIKBUZZ_RATE_ONLY: rateOnly ? '1' : '0',
  DB_PATH: join(directory, 'load.db'), NODE_ENV: 'test', JWT_SECRET: randomUUID() + randomUUID(),
  SIMULATOR_ENABLED: 'false', WS_PER_IP_LIMIT: String(clients), REDIS_URL: '', GROQ_API_KEY: '',
  VAPID_PUBLIC_KEY: '', FRONTEND_URL: 'http://127.0.0.1'
});

const { startServer, server, wss } = require('../index');
const { tick } = require('../simulator');
const { scorecard } = require('../game');
const db = require('../db');

function timings(values) {
  values.sort((a, b) => a - b);
  return { p95: Number(values[Math.floor(values.length * 0.95)].toFixed(2)), max: Number(values.at(-1).toFixed(2)) };
}

async function run() {
  const writes = [];
  const reads = [];
  let started;
  let timer;
  try {
    await once(startServer(0, '127.0.0.1'), 'listening');
    const localK6 = join(__dirname, '..', '.tools', process.platform === 'win32' ? 'k6.exe' : 'k6');
    const binary = process.env.K6_BIN || (existsSync(localK6) ? localK6 : 'k6');
    const script = httpOnly ? 'http.js' : 'clients.js';
    const k6 = spawn(binary, ['run', '--quiet', join(__dirname, script)], {
      stdio: 'inherit',
      env: { ...process.env, KRIKBUZZ_LOAD_PORT: String(server.address().port) }
    });
    if (!httpOnly) timer = setInterval(() => {
      if (!started && wss.clients.size < clients) return;
      started ??= performance.now();
      const due = Math.min(100, Math.floor((performance.now() - started) / 10) + 1);
      while (writes.length < due) {
        const before = performance.now();
        tick({ runs: 1, extras: 0, wickets: 0 });
        const written = performance.now();
        scorecard('demo');
        writes.push(written - before);
        reads.push(performance.now() - written);
      }
      if (writes.length === 100) {
        clearInterval(timer);
        const elapsed = performance.now() - started;
        console.log(JSON.stringify({
          clients, deliveries: writes.length, seconds: Number((elapsed / 1000).toFixed(3)),
          targetBallsPerSecond: 100,
          ballsPerSecond: Number((writes.length * 1000 / elapsed).toFixed(1)),
          tickIncludingFanoutMs: timings(writes), scorecardReadMs: timings(reads)
        }));
      }
    }, 1);
    const [code] = await once(k6, 'exit');
    if (code !== 0 || (!httpOnly && writes.length !== 100)) process.exitCode = 1;
  } finally {
    clearInterval(timer);
    for (const socket of wss.clients) socket.terminate();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error.message); process.exitCode = 1; });
