const cacheName = 'krikbuzz-public-scorecard-v1';
const cacheKey = '/_offline/scorecard';
const matchKey = id => `${cacheKey}/${encodeURIComponent(id)}`;
let writing = Promise.resolve();

export function saveScorecard(score, deliveries, summaries) {
  if (!('caches' in window)) return;
  const snapshot = {
    savedAt: new Date().toISOString(),
    ...Object.fromEntries(['match_id', 'contest_id', 'innings', 'battingTeam', 'bowlingTeam', 'runs',
      'wickets', 'overs', 'runRate', 'target', 'seq', 'result'].map(field => [field, score[field]])),
    inningsScores: (score.inningsScores ?? []).map(({ innings, team, runs, wickets, overs }) => (
      { innings, team, runs, wickets, overs }
    )),
    balls: deliveries.slice(-12).map(({ seq, innings, over, ball, runs, extras, wickets, commentary }) => (
      { seq, innings, over, ball, runs, extras, wickets, commentary }
    )),
    summaries
  };
  writing = writing.then(async () => {
    const cache = await caches.open(cacheName);
    const response = new Response(JSON.stringify(snapshot), {
      headers: { 'Content-Type': 'application/json' }
    });
    if (score.match_id) await cache.put(matchKey(score.match_id), response.clone());
    await cache.put(cacheKey, response);
  }).catch(() => {});
  return writing;
}

export async function readScorecard(id) {
  if (!('caches' in window)) return null;
  const cache = await caches.open(cacheName);
  const response = await cache.match(id ? matchKey(id) : cacheKey);
  if (response) return response.json();
  const legacy = await cache.match(cacheKey);
  const saved = await legacy?.json();
  return saved?.match_id === id ? saved : null;
}
