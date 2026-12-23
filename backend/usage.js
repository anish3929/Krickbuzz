const db = require('./db');
const { alert } = require('./monitoring');

function price(name) {
  if (!process.env[name]) return null;
  const value = Number(process.env[name]);
  if (!Number.isFinite(value) || value < 0) throw new Error('Invalid LLM usage configuration');
  return value;
}

const inputRate = price('LLM_INPUT_USD_PER_MILLION');
const outputRate = price('LLM_OUTPUT_USD_PER_MILLION');
const threshold = price('LLM_DAILY_ALERT_USD');
const today = () => new Date().toISOString().slice(0, 10);
const add = db.prepare(`
  INSERT INTO llm_usage (day, model, calls, input_tokens, output_tokens, estimated_usd, unpriced_calls)
  VALUES (?, ?, 1, ?, ?, ?, ?)
  ON CONFLICT(day, model) DO UPDATE SET calls = calls + 1,
    input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
    estimated_usd = estimated_usd + excluded.estimated_usd, unpriced_calls = unpriced_calls + excluded.unpriced_calls
`);
const daily = db.prepare('SELECT * FROM llm_usage WHERE day = ? ORDER BY model');
const mark = db.prepare('INSERT OR IGNORE INTO llm_alerts (day) VALUES (?)');

const accumulate = db.transaction((model, usage, rates) => {
  const day = today();
  const input = usage?.prompt_tokens;
  const output = usage?.completion_tokens;
  const valid = [input, output].every(n => Number.isSafeInteger(n) && n >= 0);
  const priced = valid && rates.inputRate !== null && rates.outputRate !== null;
  const cost = priced ? (input * rates.inputRate + output * rates.outputRate) / 1_000_000 : 0;
  add.run(day, model, valid ? input : 0, valid ? output : 0, cost, priced ? 0 : 1);
  if (rates.threshold === null || !priced) return false;
  const total = daily.all(day).reduce((sum, row) => sum + row.estimated_usd, 0);
  return total >= rates.threshold && Boolean(mark.run(day).changes);
});

function recordUsage(model, usage, rates = { inputRate, outputRate, threshold }) {
  if (accumulate.immediate(model, usage, rates)) alert('Daily LLM cost threshold reached');
}

function getUsage() {
  const day = today();
  return { day, models: daily.all(day), thresholdUsd: threshold, alerted: Boolean(db.prepare('SELECT 1 FROM llm_alerts WHERE day = ?').get(day)) };
}

module.exports = { recordUsage, getUsage };
