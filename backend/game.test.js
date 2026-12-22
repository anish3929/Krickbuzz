process.env.DB_PATH = ':memory:';

const db = require('./db');
const { formatOvers, matchResult, scorecard, settleOver, leaderboard } = require('./game');

afterAll(() => db.close());

test.each([[0, '0.0'], [5, '0.5'], [6, '1.0'], [17, '2.5'], [120, '20.0']])(
  'converts %s legal balls to %s overs',
  (deliveries, formatted) => expect(formatOvers(deliveries)).toBe(formatted)
);

test('calculates chase results from target, runs and wickets', () => {
  expect(matchResult('India', 'Australia', 41, 9, 40)).toBe('India won by 1 wicket');
  expect(matchResult('India', 'Australia', 37, 10, 40)).toBe('Australia won by 2 runs');
  expect(matchResult('India', 'Australia', 39, 10, 40)).toBe('Match tied');
});

test('settles an over once using team runs including extras', () => {
  const id = db.prepare("INSERT INTO users (email, name, password) VALUES ('unit@example.invalid', 'Unit Fan', '!fixture')").run().lastInsertRowid;
  db.prepare("INSERT INTO predictions (match_id,user_id,contest_id,innings,over,bucket) VALUES ('demo',?,1,1,1,'6-10')").run(id);
  db.prepare(`INSERT INTO balls (match_id,seq,contest_id,innings,over,ball,runs,extras,legal)
    VALUES ('demo',7,1,1,1,1,5,1,0)`).run();
  expect(scorecard('demo')).toEqual(expect.objectContaining({ legalBalls: 6, runs: 20, overs: '1.0' }));
  settleOver('demo', 1, 1, 1);
  settleOver('demo', 1, 1, 1);
  expect(leaderboard('demo')).toEqual([{ name: 'Unit Fan', total_score: 10 }]);
});
