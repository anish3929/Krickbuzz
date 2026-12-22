const db = require('./db');
const { checkModel } = require('./llm');

function readiness(fanout) {
  let cached;
  let checkedAt = 0;
  async function check(operation) {
    try {
      return await operation();
    } catch {
      return 'unavailable';
    }
  }

  return async (req, res) => {
    const database = await check(() => db.prepare('SELECT 1 AS connected').get().connected === 1 ? 'ok' : 'unavailable');
    if (!cached || Date.now() - checkedAt >= 30_000) {
      checkedAt = Date.now();
      cached = Promise.all([check(fanout.check), check(checkModel)]);
    }
    const [redis, llm] = await cached;
    const dependencies = { database, redis, llm };
    const ready = !Object.values(dependencies).includes('unavailable');
    res.set('Cache-Control', 'no-store').status(ready ? 200 : 503)
      .json({ status: ready ? 'ok' : 'degraded', dependencies });
  };
}

module.exports = { readiness };
