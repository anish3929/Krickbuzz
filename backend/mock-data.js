require('dotenv').config({ quiet: true });
const db = require('./db');
const { factualCommentary } = require('./llm');
const { enqueueSummary } = require('./summaries');

const fixtures = [
  { id: 'mock-coastal-derby', teams: ['Mumbai Mariners', 'Chennai Comets'], seed: 45,
    batters: [['Arjun', 'Dev', 'Rishi', 'Vihaan'], ['Kavin', 'Saran', 'Ilan', 'Pranav']],
    bowlers: [['Nikhil', 'Yash', 'Varun'], ['Surya', 'Bala', 'Kiran']] },
  { id: 'mock-city-cup', teams: ['Delhi Falcons', 'Bengaluru Sparks'], seed: 91,
    batters: [['Ayaan', 'Kabir', 'Neel', 'Manav'], ['Rohan', 'Tejas', 'Ishan', 'Aditya']],
    bowlers: [['Aman', 'Om', 'Veer'], ['Karthik', 'Naveen', 'Ravi']] }
];

const insertMatch = db.prepare("INSERT OR IGNORE INTO matches (id, team1, team2, status) VALUES (?, ?, ?, 'completed')");
const insertBall = db.prepare(`
  INSERT INTO balls (match_id, seq, contest_id, innings, over, ball, runs, extras, wickets,
    batsman, bowler, legal, commentary, commentary_ready)
  VALUES (@match_id, @seq, 1, @innings, @over, @ball, @runs, @extras, @wickets,
    @batsman, @bowler, @legal, @commentary, 1)
`);
const insertUser = db.prepare('INSERT OR IGNORE INTO users (email, name, password) VALUES (?, ?, ?)');
const insertChat = db.prepare('INSERT INTO chat (match_id, user_id, text) VALUES (?, ?, ?)');
const insertPick = db.prepare(`
  INSERT INTO predictions (match_id, user_id, contest_id, innings, over, bucket, score)
  VALUES (?, ?, 1, 1, 0, ?, ?)
`);

function mockInnings(fixture, innings, openingSeq, target) {
  let seq = openingSeq;
  let legalBalls = 0;
  let total = 0;
  let wickets = 0;
  let openingRuns = 0;
  let state = fixture.seed + 17 * innings;
  const runPattern = [0, 0, 1, 1, 1, 2, 2, 3, 4, 4, 6];
  while (legalBalls < 120 && wickets < 10 && total < target) {
    state = (1664525 * state + 1013904223) >>> 0;
    const legal = Number(state % 23 !== 0);
    const runs = legal ? runPattern[(state >>> 8) % runPattern.length] : 0;
    const dismissal = Number(Boolean(legal) && runs === 0 && (state >>> 16) % 3 === 0);
    const over = Math.floor(legalBalls / 6);
    const batting = fixture.batters[innings - 1];
    const bowlers = fixture.bowlers[2 - innings];
    const delivery = {
      match_id: fixture.id, seq: ++seq, innings, over, ball: legalBalls % 6 + 1,
      runs, extras: 1 - legal, wickets: dismissal, legal,
      batsman: batting[(wickets + legalBalls % 2) % batting.length],
      bowler: bowlers[over % bowlers.length]
    };
    insertBall.run({ ...delivery, commentary: factualCommentary(delivery) });
    total += runs + delivery.extras;
    if (over === 0) openingRuns += runs + delivery.extras;
    legalBalls += legal;
    wickets += dismissal;
  }
  enqueueSummary(fixture.id, 1, innings, seq);
  return { seq, total, openingRuns };
}

const seedMockMatches = db.transaction(() => {
  let matches = 0;
  let balls = 0;
  for (const fixture of fixtures) {
    if (!insertMatch.run(fixture.id, ...fixture.teams).changes) continue;
    const first = mockInnings(fixture, 1, 0, Infinity);
    const second = mockInnings(fixture, 2, first.seq, first.total + 1);
    const actual = first.openingRuns < 6 ? 0 : first.openingRuns < 11 ? 1 : 2;
    const buckets = ['0-5', '6-10', '11+'];
    ['Mira', 'Sam', 'Leena'].forEach((name, index) => {
      const email = `${fixture.id}.${index}@fixtures.invalid`;
      const account = insertUser.run(email, `${name} (sample)`, '!fixture-account-disabled');
      if (!account.changes) return;
      const id = account.lastInsertRowid;
      const distance = Math.abs(index - actual);
      insertPick.run(fixture.id, id, buckets[index], distance === 0 ? 10 : distance === 1 ? 3 : 0);
      insertChat.run(fixture.id, id, [
        'That opening over set the pace.',
        'Watching the chase from here.',
        'The innings highlights are worth a look.'
      ][index]);
    });
    matches++;
    balls += second.seq;
  }
  return { matches, balls };
});

if (require.main === module) {
  const result = seedMockMatches.immediate();
  console.log(`Added ${result.matches} sample matches and ${result.balls} deliveries.`);
  db.close();
}

module.exports = { seedMockMatches };
