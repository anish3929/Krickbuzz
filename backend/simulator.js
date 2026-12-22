const db = require('./db');
const { scorecard, leaderboard, settleOver } = require('./game');
const { factualCommentary, generateCommentary } = require('./llm');
const { recordEvent } = require('./fanout');
const { enqueueSummary, finishSummary } = require('./summaries');
const { queueWicket, deliverWickets } = require('./wicket-push');
const { report } = require('./monitoring');

const teams = [
  ['Kohli', 'Rohit', 'Gill', 'Pandya', 'Rahul', 'Shreyas', 'Jadeja', 'Ashwin', 'Bumrah', 'Siraj', 'Kuldeep'],
  ['Warner', 'Head', 'Marsh', 'Smith', 'Labuschagne', 'Maxwell', 'Carey', 'Cummins', 'Starc', 'Zampa', 'Hazlewood']
];
const bowling = [['Bumrah', 'Siraj', 'Kuldeep', 'Jadeja'], ['Starc', 'Cummins', 'Hazlewood', 'Zampa']];
const matchId = 'demo';
let interval;
let commentaryWorker;
let commentaryBusy = false;
let publish = () => {};

const append = db.prepare(`
  INSERT INTO balls (match_id, seq, contest_id, innings, over, ball, runs, extras, wickets,
    legal, batsman, bowler, commentary, commentary_ready, next_striker, next_non_striker)
  VALUES (@match_id, @seq, @contest_id, @innings, @over, @ball, @runs, @extras, @wickets,
    @legal, @batsman, @bowler, @commentary, 0, @next_striker, @next_non_striker)
`);
const previousEnds = db.prepare('SELECT batsman, next_striker, next_non_striker FROM balls WHERE match_id = ? AND seq = ?');
const dismissedBatters = db.prepare(`
  SELECT DISTINCT batsman FROM balls WHERE match_id = ? AND contest_id = ? AND innings = ?
  AND wickets > 0 AND batsman IS NOT NULL
`).pluck();

const commit = db.transaction(overrides => {
  const before = scorecard(matchId);
  const { contest_id, innings, over } = before.nextDelivery;
  const changingInnings = contest_id !== before.contest_id || innings !== before.innings;
  const legalBalls = changingInnings ? 0 : before.legalBalls;
  const runs = overrides.runs ?? (Math.random() < 0.18 ? 4 + 2 * Number(Math.random() < 0.25) : Math.floor(Math.random() * 4));
  const extras = overrides.extras ?? Number(Math.random() < 0.05);
  const legal = Number(overrides.legal ?? extras === 0);
  const wickets = overrides.wickets ?? Number(legal && runs === 0 && Math.random() < 0.1);
  const batting = teams[innings - 1];
  const bowlers = bowling[2 - innings];
  const previous = changingInnings || !before.seq ? null : previousEnds.get(matchId, before.seq);
  const dismissed = wickets || (previous && !previous.next_striker)
    ? new Set(dismissedBatters.all(matchId, contest_id, innings)) : null;
  const available = dismissed ? batting.filter(name => !dismissed.has(name)) : batting;
  const striker = previous?.next_striker ?? (available.includes(previous?.batsman) ? previous.batsman : available[0]);
  const nonStriker = previous?.next_non_striker ?? available.find(name => name !== striker);
  let nextStriker = wickets ? available.find(name => name !== striker && name !== nonStriker) : striker;
  let nextNonStriker = nonStriker;
  if (runs % 2 === 1) [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
  if (legal && (legalBalls + 1) % 6 === 0) [nextStriker, nextNonStriker] = [nextNonStriker, nextStriker];
  const delivery = {
    match_id: matchId, seq: before.seq + 1, contest_id, innings, over,
    ball: legalBalls % 6 + 1, runs, extras, wickets, legal,
    batsman: striker,
    bowler: bowlers[over % bowlers.length]
  };
  delivery.commentary = factualCommentary(delivery);
  delivery.commentary_source = 'stored';
  append.run({ ...delivery, next_striker: nextStriker ?? null, next_non_striker: nextNonStriker ?? null });
  const score = scorecard(matchId, true);
  const settled = score.complete || (legal && score.legalBalls % 6 === 0);
  if (settled) settleOver(matchId, contest_id, innings, over);
  if (score.complete) enqueueSummary(matchId, contest_id, innings, delivery.seq);
  const event = { type: 'ball', ...delivery, score, committedAt: Date.now() };
  recordEvent(matchId, event);
  queueWicket(delivery, score);
  if (settled || contest_id !== before.contest_id) {
    recordEvent(matchId, { type: 'leaderboard', contest_id, leaderboard: leaderboard(matchId, contest_id) });
  }
  return event;
});

const saveCommentary = db.transaction((ball, line) => {
  db.prepare('UPDATE balls SET commentary = ?, commentary_source = ?, commentary_ready = 1 WHERE id = ?')
    .run(line.commentary, line.commentary_source, ball.id);
  recordEvent(ball.match_id, { type: 'commentary', seq: ball.seq, ...line });
});

async function finishCommentary() {
  if (commentaryBusy) return;
  commentaryBusy = true;
  try {
    const ball = db.prepare('SELECT * FROM balls WHERE commentary_ready = 0 ORDER BY id LIMIT 1').get();
    if (!ball) return;
    const commentary = await generateCommentary(ball);
    saveCommentary.immediate(ball, commentary);
    publish();
  } catch (error) {
    report('Commentary worker', error);
  } finally {
    commentaryBusy = false;
  }
}

function tick(overrides = {}) {
  const event = commit.immediate(overrides);
  publish();
  return event;
}

function setPublisher(next) {
  publish = next;
}

function finishInningsSummary() {
  return finishSummary(publish);
}

function start() {
  if (interval) return false;
  interval = setInterval(() => {
    try {
      tick();
    } catch (error) {
      report('Simulator delivery', error);
    }
  }, 3000);
  commentaryWorker = setInterval(() => {
    void finishCommentary();
    void finishInningsSummary();
    void deliverWickets().catch(error => report('Wicket alert worker', error));
  }, 250);
  return true;
}

function stop() {
  const running = Boolean(interval);
  clearInterval(interval);
  clearInterval(commentaryWorker);
  interval = undefined;
  commentaryWorker = undefined;
  return running;
}

module.exports = { start, stop, tick, finishCommentary, finishInningsSummary, setPublisher };
