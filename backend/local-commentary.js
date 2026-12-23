// A tiny domain-specific bigram language model. Keep separate transition
// counts by outcome so a dot can never borrow a wicket or a scoring verb.
const corpus = {
  runs: [
    'BAT scores RUN off BOWL', 'BAT collects RUN against BOWL',
    'BAT adds RUN off BOWL', 'BAT takes RUN from BOWL',
    'BOWL concedes RUN to BAT', 'BOWL gives up RUN to BAT'
  ],
  dot: [
    'BOWL concedes no run to BAT', 'BOWL allows no run to BAT',
    'BAT gets no run off BOWL', 'BAT takes no run against BOWL',
    'BAT cannot score off BOWL', 'BOWL concedes no run to BAT'
  ],
  wicket: [
    'BAT is out against BOWL', 'BAT falls to BOWL',
    'BOWL takes the wicket of BAT', 'BOWL claims the wicket of BAT'
  ],
  extra: [
    'BOWL against BAT — FACT', 'BAT faces BOWL — FACT',
    'BOWL delivers against BAT — FACT'
  ]
};
function train(lines) {
  const counts = new Map();
  for (const line of lines) {
    let previous = '^';
    for (const token of [...line.split(' '), '$']) {
      const word = previous === '^' ? '@' + token : token;
      if (!counts.has(previous)) counts.set(previous, []);
      counts.get(previous).push(word);
      previous = word;
    }
  }
  return counts;
}
const models = Object.fromEntries(Object.entries(corpus).map(([key, lines]) => [key, train(lines)]));

function localLine(ball, factual) {
  if (!ball.batsman || !ball.bowler) return { commentary: factual, commentary_source: 'stored' };
  const kind = ball.extras || (ball.wickets && ball.runs) ? 'extra'
    : ball.wickets ? 'wicket' : ball.runs ? 'runs' : 'dot';
  const words = [];
  let word = '^';
  // Reject cycles, omitted participants and repeated facts before filling slots.
  for (let attempt = 0; attempt < 12; attempt++) {
    words.length = 0;
    word = '^';
    while (words.length < 12) {
      const next = models[kind].get(word).filter(token =>
        !words.includes(token) && !(token === 'to' && words[0] === 'BAT' && kind !== 'wicket') &&
        !(['against', 'off', 'from'].includes(token) && words[0] === 'BOWL' && ['dot', 'runs'].includes(kind)));
      if (!next.length) break;
      word = next[Math.floor(Math.random() * next.length)];
      if (word === '$') break;
      words.push(word.replace(/^@/, ''));
    }
    const required = ['BAT', 'BOWL', ...(kind === 'runs' ? ['RUN'] : kind === 'extra' ? ['FACT'] : [])];
    if (word !== '$' || required.some(slot => words.filter(w => w === slot).length !== 1)) continue;
    const slots = { BAT: ball.batsman, BOWL: ball.bowler, FACT: factual.slice(0, -1),
      RUN: ball.runs === 1 ? 'a single' : ball.runs + ' runs' };
    const line = words.map(w => slots[w] ?? w).join(' ');
    return { commentary: line + (kind === 'wicket' || (kind === 'runs' && [4, 6].includes(ball.runs)) ? '!' : '.'),
      commentary_source: 'local-bigram' };
  }
  return { commentary: factual, commentary_source: 'stored' };
}
module.exports = { localLine };
