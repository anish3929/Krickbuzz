process.env.DB_PATH = ':memory:';
process.env.GROQ_API_KEY = '';
const db = require('./db');
const { seedMockMatches } = require('./mock-data');
const { scorecard, leaderboard } = require('./game');
const { finishSummary, listSummaries } = require('./summaries');

afterAll(() => db.close());

test('seeds fictional matches without changing demo history and safely reruns', async () => {
  const before = scorecard('demo');
  const result = seedMockMatches.immediate();
  expect(result.matches).toBe(2);
  expect(result.balls).toBeGreaterThan(400);
  expect(scorecard('demo')).toEqual(before);
  expect(seedMockMatches.immediate()).toEqual({ matches: 0, balls: 0 });
  const id = 'mock-coastal-derby';
  const score = scorecard(id);
  expect(score.innings).toBe(2);
  expect(score.complete).toBe(true);
  expect(score.prediction.open).toBe(false);
  expect(leaderboard(id)).toHaveLength(3);
  expect(db.prepare('SELECT COUNT(*) AS total FROM chat WHERE match_id = ?').get(id).total).toBe(3);
  for (let count = 0; count < 4; count++) await finishSummary(() => {});
  expect(listSummaries(id).map(summary => summary.highlights.length)).toEqual([3, 3]);
});
