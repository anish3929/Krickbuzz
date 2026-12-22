const db = require('./db');

const latest = db.prepare('SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 1');
const inningsTotals = db.prepare(`
  SELECT COALESCE(SUM(runs + extras), 0) AS runs, COALESCE(SUM(wickets), 0) AS wickets,
    COALESCE(SUM(legal), 0) AS legalBalls
  FROM balls WHERE match_id = ? AND contest_id = ? AND innings = ?
`);
const hasDelivery = db.prepare(`
  SELECT 1 FROM balls WHERE match_id = ? AND contest_id = ? AND innings = ? AND over = ? LIMIT 1
`);

function formatOvers(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function matchResult(battingTeam, bowlingTeam, runs, wickets, target) {
  if (runs >= target) {
    const remaining = 10 - wickets;
    return `${battingTeam} won by ${remaining} wicket${remaining === 1 ? '' : 's'}`;
  }
  const margin = target - 1 - runs;
  return margin ? `${bowlingTeam} won by ${margin} run${margin === 1 ? '' : 's'}` : 'Match tied';
}

const batting = db.prepare(`
  SELECT innings, batsman AS name, SUM(runs) AS runs, SUM(legal) AS balls,
    SUM(runs = 4) AS fours, SUM(runs = 6) AS sixes, SUM(wickets) AS wickets
  FROM balls WHERE match_id = ? AND contest_id = ? AND batsman IS NOT NULL
  GROUP BY innings, batsman ORDER BY MIN(seq)
`);
const bowling = db.prepare(`
  SELECT innings, bowler AS name, SUM(runs + extras) AS runs, SUM(legal) AS balls, SUM(wickets) AS wickets
  FROM balls WHERE match_id = ? AND contest_id = ? AND bowler IS NOT NULL
  GROUP BY innings, bowler ORDER BY MIN(seq)
`);

function playerStats(matchId, contestId, inningsScores) {
  const batters = batting.all(matchId, contestId);
  const bowlers = bowling.all(matchId, contestId);
  return inningsScores.map(({ innings, team }) => ({
    innings, team,
    batting: batters.filter(row => row.innings === innings),
    bowling: bowlers.filter(row => row.innings === innings).map(row => ({
      ...row, overs: formatOvers(row.balls), economy: row.balls ? (row.runs * 6 / row.balls).toFixed(2) : null
    }))
  }));
}

function scorecard(matchId, includePlayers = false) {
  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
  if (!match) return null;
  const last = latest.get(matchId);
  const contest_id = last?.contest_id ?? 1;
  const innings = last?.innings ?? 1;
  const { runs, wickets, legalBalls } = inningsTotals.get(matchId, contest_id, innings);
  const first = innings === 2 ? inningsTotals.get(matchId, contest_id, 1) : null;
  const target = first ? first.runs + 1 : null;
  const over = Math.floor(legalBalls / 6);
  const legacy = last?.rules_version === 0;
  const complete = legacy || over >= 20 || wickets >= 10 || (target !== null && runs >= target);
  const nextInnings = !legacy && complete && innings === 1;
  const nextContest = legacy || (complete && innings === 2);
  const nextDelivery = {
    contest_id: contest_id + Number(nextContest),
    innings: nextInnings ? 2 : nextContest ? 1 : innings,
    over: complete ? 0 : over
  };
  const overStarted = !complete && Boolean(hasDelivery.get(matchId, contest_id, innings, over));
  const prediction = {
    ...nextDelivery,
    over: nextDelivery.over + Number(overStarted && over < 19),
    open: matchId === 'demo' && (!overStarted || over < 19)
  };
  const battingTeam = innings === 1 ? match.team1 : match.team2;
  const bowlingTeam = innings === 1 ? match.team2 : match.team1;
  const inningsScores = [{
    innings, team: battingTeam, runs, wickets, overs: formatOvers(legalBalls), complete
  }];
  if (first) inningsScores.unshift({
    innings: 1, team: bowlingTeam, runs: first.runs, wickets: first.wickets,
    overs: formatOvers(first.legalBalls), complete: true
  });

  return {
    match_id: matchId, seq: last?.seq ?? 0, contest_id, innings, runs, wickets, legalBalls,
    overs: formatOvers(legalBalls), runRate: legalBalls ? (runs * 6 / legalBalls).toFixed(2) : null,
    battingTeam, bowlingTeam, inningsScores,
    ...(includePlayers && { players: playerStats(matchId, contest_id, inningsScores) }),
    battingPair: !complete && last?.next_striker && last.next_non_striker
      ? [last.next_striker, last.next_non_striker] : null,
    result: complete && !legacy && target !== null ? matchResult(battingTeam, bowlingTeam, runs, wickets, target) : null,
    target, complete, prediction, nextDelivery
  };
}

const ranking = `
    SELECT u.id, u.name, SUM(p.score) AS total_score
    FROM predictions p JOIN users u ON p.user_id = u.id
    WHERE p.match_id = ? AND p.contest_id = ? AND p.score IS NOT NULL
    GROUP BY u.id ORDER BY total_score DESC, u.name COLLATE NOCASE, u.id`;
const topRanks = db.prepare(ranking + ' LIMIT 50');
const individualRank = db.prepare(`
  SELECT rank, total_score FROM (
    SELECT id, total_score, ROW_NUMBER() OVER (ORDER BY total_score DESC, name COLLATE NOCASE, id) AS rank
    FROM (${ranking})
  ) WHERE id = ?
`);
function leaderboard(matchId, contestId = scorecard(matchId)?.contest_id) {
  return topRanks.all(matchId, contestId ?? 1).map(({ name, total_score }) => ({ name, total_score }));
}

function personalRank(matchId, userId) {
  const contestId = latest.get(matchId)?.contest_id ?? 1;
  const player = individualRank.get(matchId, contestId, userId);
  return player ? { ...player, contest_id: contestId } : null;
}

const buckets = ['0-5', '6-10', '11+'];
const settle = db.prepare(`
  UPDATE predictions SET score = CASE
    WHEN bucket = ? THEN 10 WHEN bucket IN (?, ?) THEN 3 ELSE 0 END
  WHERE match_id = ? AND contest_id = ? AND innings = ? AND over = ? AND score IS NULL
`);

function settleOver(matchId, contestId, innings, over) {
  const { runs } = db.prepare(`
    SELECT COALESCE(SUM(runs + extras), 0) AS runs FROM balls
    WHERE match_id = ? AND contest_id = ? AND innings = ? AND over = ?
  `).get(matchId, contestId, innings, over);
  const index = runs < 6 ? 0 : runs < 11 ? 1 : 2;
  settle.run(buckets[index], buckets[index - 1] ?? null, buckets[index + 1] ?? null,
    matchId, contestId, innings, over);
}

module.exports = { scorecard, leaderboard, personalRank, buckets, settleOver, formatOvers, matchResult };
