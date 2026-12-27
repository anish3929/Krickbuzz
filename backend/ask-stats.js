const db = require('./db');
const deliveries = db.prepare('SELECT * FROM balls WHERE match_id=? AND contest_id=? AND innings=? AND seq<=? ORDER BY seq');

function leaders(rows, metric, label, lowest = false) {
  const values = rows.map(metric);
  if (!values.length) return null;
  const best = lowest ? Math.min(...values) : Math.max(...values);
  const names = rows.filter(row => metric(row) === best).map(row => row.name);
  return label + ': ' + names.join(' and ') + ' (' + best.toFixed(label === 'Most boundaries' ? 0 : 2) + ').';
}

// undefined delegates to the original intents. null means insufficient data.
function askStats(card, query, requested) {
  const innings = requested ?? card.innings;
  const score = card.inningsScores.find(row => row.innings === innings);
  if (!score) return null;
  const groups = card.players.filter(row => !requested || row.innings === requested);
  const batters = groups.flatMap(row => row.batting);
  const bowlers = groups.flatMap(row => row.bowling);
  if (/^(?:who|which batter) (?:has|had) (?:the )?(?:highest|best) strike rate$/.test(query))
    return leaders(batters.filter(b => b.balls), b => b.runs * 100 / b.balls, 'Highest strike rate');
  if (/^(?:who|which bowler) (?:has|had) (?:the )?(?:lowest|best) economy(?: rate)?$/.test(query))
    return leaders(bowlers.filter(b => b.balls), b => b.runs * 6 / b.balls, 'Best economy', true);
  if (/^who (?:hit|scored|has hit) (?:the )?most boundaries$/.test(query))
    return leaders(batters.filter(b => b.fours + b.sixes), b => b.fours + b.sixes, 'Most boundaries');
  const balls = () => deliveries.all(card.match_id, card.contest_id, innings, card.seq);
  const total = rows => rows.reduce((s, b) => s + b.runs + b.extras, 0);
  const prefix = 'Innings ' + innings + ': ';
  if (requested && /^(?:(?:what is|what was) (?:the )?)?(?:current )?run rate$/.test(query)) {
    const legal = balls().filter(b => b.legal).length;
    return legal ? prefix + 'run rate ' + (score.runs * 6 / legal).toFixed(2) + '.' : null;
  }
  if (requested && /^(?:total wickets|how many wickets (?:have fallen|fell))$/.test(query))
    return prefix + score.wickets + (score.wickets === 1 ? ' wicket.' : ' wickets.');
  if (/^(?:how many runs(?: came| were scored)? in (?:the )?powerplay|powerplay score)$/.test(query)) {
    const rows = balls().filter(b => b.over < 6);
    return prefix + total(rows) + ' runs in the powerplay' + (rows.filter(b => b.legal).length < 36 ? ' so far' : '') + '.';
  }
  if (/^how many runs(?: came| were scored)? in (?:the )?last (?:five|5) overs$/.test(query)) {
    const rows = balls();
    const completed = Math.floor(rows.filter(b => b.legal).length / 6);
    if (completed < 5) return null;
    return prefix + total(rows.filter(b => b.over >= completed - 5 && b.over < completed)) + ' runs in the last five completed overs.';
  }
  if (/^which over (?:was|is) (?:the )?most expensive$/.test(query)) {
    const rows = balls();
    if (!rows.length) return null;
    const overs = Object.groupBy(rows, b => b.over);
    const best = Math.max(...Object.values(overs).map(total));
    const numbers = Object.keys(overs).filter(k => total(overs[k]) === best).map(k => +k + 1);
    return prefix + 'most expensive ' + (numbers.length === 1 ? 'over ' : 'overs ') + numbers.join(' and ') + ' with ' + best + ' runs.';
  }
  if (/^(?:what is (?:the )?)?current partnership$/.test(query)) {
    if (score.complete || !card.battingPair || innings !== card.innings) return null;
    const rows = balls();
    return card.battingPair.join(' and ') + ': ' + total(rows.slice(rows.findLastIndex(b => b.wickets) + 1)) + ' runs together.';
  }
  const dot = /^how many dot balls (?:has|did) (.+?) (?:face|faced)$/.exec(query);
  if (dot) {
    const rows = balls().filter(b => b.batsman?.toLowerCase() === dot[1]);
    const count = rows.filter(b => b.legal && !b.runs && !b.extras).length;
    return rows.length ? prefix + rows[0].batsman + ' faced ' + count + (count === 1 ? ' dot ball.' : ' dot balls.') : null;
  }
}
module.exports = { askStats };
