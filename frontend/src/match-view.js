export function ballOutcome(ball) {
  if (ball.wickets) return { label: 'Wicket', short: 'W', tone: 'wicket' };
  if (!ball.legal) return { label: `${ball.runs + ball.extras} runs · Extra`, short: '+', tone: 'extra' };
  if (ball.runs === 4 || ball.runs === 6) {
    return { label: `${ball.runs} runs`, short: String(ball.runs), tone: 'boundary' };
  }
  return { label: ball.runs === 1 ? '1 run' : `${ball.runs} runs`, short: ball.runs ? String(ball.runs) : '·', tone: 'regular' };
}

export function filterDeliveries(balls, filter) {
  return [...balls].reverse().filter(ball => filter === 'all' || ballOutcome(ball).tone === filter);
}

export function recentInningsBalls(balls, score) {
  if (!score) return [];
  return balls.filter(ball => ball.contest_id === score.contest_id && ball.innings === score.innings).slice(-6);
}

export function nextTab(items, current, key) {
  const index = items.indexOf(current);
  if (key === 'Home') return items[0];
  if (key === 'End') return items.at(-1);
  if (key === 'ArrowLeft') return items[(index + items.length - 1) % items.length];
  if (key === 'ArrowRight') return items[(index + 1) % items.length];
  return null;
}
