const db = require('./db');
const { chooseInningsHighlights } = require('./llm');
const { recordEvent } = require('./fanout');
const { report } = require('./monitoring');

const enqueue = db.prepare(`
  INSERT OR IGNORE INTO innings_summaries (match_id, contest_id, innings, closing_seq)
  VALUES (?, ?, ?, ?)
`);

const list = db.prepare(`
  SELECT contest_id, innings, closing_seq, highlights, source
  FROM innings_summaries WHERE match_id = ? AND highlights IS NOT NULL AND closing_seq < ?
  ORDER BY closing_seq DESC LIMIT 4
`);

function listSummaries(matchId, before = Number.MAX_SAFE_INTEGER) {
  return list.all(matchId, before).map(summary => ({ ...summary, highlights: JSON.parse(summary.highlights) }));
}

function inningsFacts(job) {
  const match = db.prepare('SELECT team1, team2 FROM matches WHERE id = ?').get(job.match_id);
  const innings = db.prepare(`
    SELECT runs, extras, wickets, legal, batsman, bowler, over FROM balls
    WHERE match_id = ? AND contest_id = ? AND innings = ? AND seq <= ? ORDER BY seq
  `).all(job.match_id, job.contest_id, job.innings, job.closing_seq);
  let runs = 0;
  let wickets = 0;
  let legal = 0;
  let extras = 0;
  let boundaries = 0;
  const batters = new Map();
  const overs = new Map();
  const bowlers = new Map();
  const falls = [];
  let powerplayRuns = 0;
  let powerplayWickets = 0;
  for (const ball of innings) {
    runs += ball.runs + ball.extras;
    wickets += ball.wickets;
    if (ball.over < 6) {
      powerplayRuns += ball.runs + ball.extras;
      powerplayWickets += ball.wickets;
    }
    if (ball.wickets) falls.push(`${runs}/${wickets}`);
    if (ball.bowler) {
      const figures = bowlers.get(ball.bowler) ?? { runs: 0, wickets: 0 };
      figures.runs += ball.runs + ball.extras;
      figures.wickets += ball.wickets;
      bowlers.set(ball.bowler, figures);
    }
    legal += ball.legal;
    extras += ball.extras;
    boundaries += Number(ball.runs === 4 || ball.runs === 6);
    if (ball.batsman) batters.set(ball.batsman, (batters.get(ball.batsman) || 0) + ball.runs);
    overs.set(ball.over, (overs.get(ball.over) || 0) + ball.runs + ball.extras);
  }
  const scorer = [...batters].sort((a, b) => b[1] - a[1])[0];
  const bestOver = [...overs].sort((a, b) => b[1] - a[1])[0];
  const team = job.innings === 1 ? match.team1 : match.team2;
  const candidates = [
    { id: 'score', text: `${team} finished on ${runs}/${wickets} after ${Math.floor(legal / 6)}.${legal % 6} overs.` },
    { id: 'boundaries', text: `${team} hit ${boundaries} boundar${boundaries === 1 ? 'y' : 'ies'} off the bat.` },
    { id: 'extras', text: `Extras contributed ${extras} run${extras === 1 ? '' : 's'}.` }
  ];
  if (scorer) candidates.push({ id: 'scorer', text: `${scorer[0]} scored ${scorer[1]}, the innings high.` });
  if (bestOver) candidates.push({ id: 'over', text: `The highest-scoring over was over ${bestOver[0] + 1}, with ${bestOver[1]} runs.` });
  const best = [...bowlers].sort((a, b) => b[1].wickets - a[1].wickets || a[1].runs - b[1].runs)[0];
  if (best?.[1].wickets) candidates.push({ id: 'bowling', text: `${best[0]} took ${best[1].wickets} for ${best[1].runs}.` });
  if (legal >= 36) candidates.push({ id: 'powerplay', text: `${team} reached ${powerplayRuns}/${powerplayWickets} in the powerplay.` });
  if (falls.length) candidates.push({ id: 'falls', text: `Fall of wickets: ${falls.join(', ')}.` });
  // Represent each highlight by the deliveries it describes. This allows
  // local extractive ranking to penalize repeated coverage of the same action.
  const covers = {
    scorer: b => b.batsman === scorer?.[0], bowling: b => b.bowler === best?.[0],
    boundaries: b => [4, 6].includes(b.runs), extras: b => b.extras,
    powerplay: b => b.over < 6, falls: b => b.wickets, over: b => b.over === bestOver?.[0]
  };
  for (const fact of candidates) {
    if (!covers[fact.id]) continue;
    fact.vector = innings.map(b => covers[fact.id](b) ? b.runs + b.extras + 6 * b.wickets : 0);
  }
  return candidates;
}

let busy = false;
const persist = db.transaction((job, summary) => {
  const result = db.prepare(`
    UPDATE innings_summaries SET highlights = ?, source = ?
    WHERE match_id = ? AND contest_id = ? AND innings = ? AND highlights IS NULL
  `).run(JSON.stringify(summary.highlights), summary.source, job.match_id, job.contest_id, job.innings);
  if (result.changes) {
    recordEvent(job.match_id, { type: 'innings-summary', summary: {
      contest_id: job.contest_id, innings: job.innings, closing_seq: job.closing_seq, ...summary
    } });
  }
  return Boolean(result.changes);
});

async function finishSummary(notify) {
  if (busy) return;
  busy = true;
  try {
    const job = db.prepare('SELECT * FROM innings_summaries WHERE highlights IS NULL ORDER BY closing_seq LIMIT 1').get();
    if (!job) return;
    const summary = await chooseInningsHighlights(inningsFacts(job));
    if (persist.immediate(job, summary)) notify();
  } catch (error) {
    report('Innings summary worker', error);
  } finally {
    busy = false;
  }
}

module.exports = { enqueueSummary: (matchId, contestId, innings, seq) => enqueue.run(matchId, contestId, innings, seq),
  finishSummary, listSummaries };
