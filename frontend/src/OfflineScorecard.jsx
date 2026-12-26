import { useEffect, useState } from 'react';
import { readScorecard } from './offline';

export default function OfflineScorecard({ online }) {
  const [state, setState] = useState({ loading: true, score: null });
  useEffect(() => {
    let active = true;
    readScorecard(new URLSearchParams(window.location.search).get('match') || 'demo').then(score => {
      if (active) setState({ loading: false, score });
    }).catch(() => {
      if (active) setState({ loading: false, score: null });
    });
    return () => { active = false; };
  }, []);

  const { score, loading } = state;
  return (
    <main className="mc mx-auto grid max-w-3xl content-start gap-4 p-4 sm:p-6">
      <h1 className="text-2xl font-bold">Krikbuzz Live</h1>
      <p role="status" className="mc-muted">Offline · Saved scorecard</p>
      {loading ? <p>Loading saved score…</p> : !score ? <p>Open a match online first to save its scorecard.</p> : (
        <>
          <section className="mc-score space-y-2 p-5" aria-label="Saved scorecard">
            <h2 className="text-xl font-semibold">{score.battingTeam} vs {score.bowlingTeam}</h2>
            <p className="text-4xl font-bold">{score.runs}/{score.wickets}</p>
            <p>Innings {score.innings} · {score.overs} overs · Run rate {score.runRate ?? '—'}</p>
            {score.target !== null && <p>Target {score.target}</p>}
            {score.inningsScores?.length > 1 && <ul aria-label="Innings totals">
              {score.inningsScores.map(innings => <li key={innings.innings}>
                {innings.team} · {innings.runs}/{innings.wickets} ({innings.overs} overs)
              </li>)}
            </ul>}
            {score.result && <p>{score.result}</p>}
            <p>Last saved <time dateTime={score.savedAt}>{new Date(score.savedAt).toLocaleString()}</time></p>
          </section>
          {score.balls.length > 0 && <section className="mc-panel space-y-2 p-5">
            <h2 className="text-xl font-semibold">Recent deliveries</h2>
            <ol className="space-y-2">
              {[...score.balls].reverse().map(ball => (
                <li key={ball.seq}>Innings {ball.innings} · {ball.over}.{ball.ball} · {ball.commentary || `${ball.runs + ball.extras} runs`}</li>
              ))}
            </ol>
          </section>}
        </>
      )}
      <p>Reconnect to see new balls and use match interactions.</p>
      {online && <a className="mc-button mc-button-primary" href={window.location.pathname +
        (score?.match_id && score.match_id !== 'demo' ? '?match=' + encodeURIComponent(score.match_id) : '')}>Return to live</a>}
    </main>
  );
}
