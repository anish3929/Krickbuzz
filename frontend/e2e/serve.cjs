const { randomUUID } = require('node:crypto');

Object.assign(process.env, {
  DB_PATH: ':memory:',
  NODE_ENV: 'test',
  JWT_SECRET: randomUUID() + randomUUID(),
  FRONTEND_URL: `http://127.0.0.1:${process.env.TEST_PORT}`,
  SIMULATOR_ENABLED: 'true',
  REDIS_URL: '',
  GROQ_API_KEY: '',
  VAPID_PUBLIC_KEY: ''
});

const { seedMockMatches } = require('../../backend/mock-data');
const { startServer, server, wss } = require('../../backend');
seedMockMatches.immediate();
startServer(Number(process.env.TEST_PORT), '127.0.0.1');

function shutdown() {
  for (const socket of wss.clients) socket.terminate();
  server.close();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
