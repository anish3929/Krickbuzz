import { useEffect, useRef, useState } from 'react';
import VoiceQuestion from './VoiceQuestion';
import WicketAlerts from './WicketAlerts';
import { api, useLiveMatch } from './live';
import { saveScorecard } from './offline';
import { ballOutcome, filterDeliveries, nextTab, recentInningsBalls } from './match-view';
import './match-centre.css';

const matchTabs = [['feed', 'Commentary'], ['scorecard', 'Scorecard'], ['summaries', 'Highlights']];
const fanTabs = [['predictions', 'Predict'], ['chat', 'Chat'], ['ask', 'Ask'], ['leaderboard', 'Ranks']];
const questions = [['Score', 'What is the score?'], ['Top scorer', 'Who is the top scorer?'], ['Run rate', 'What is the run rate?'],
  ['Most wickets', 'Who took the most wickets?'], ['Sixes', 'How many sixes?'], ['Batting now', 'Who is currently batting?'],
  ['Strike rate', 'Who has the highest strike rate?'], ['Powerplay', 'How many runs came in the powerplay?'],
  ['Partnership', 'What is the current partnership?'], ['Result', 'What was the result?']];

function Notice({ error, message }) {
  if (error) return <p role="alert" className="mc-notice mc-notice-error">{error}</p>;
  if (message) return <p role="status" className="mc-notice">{message}</p>;
  return null;
}

function Tabs({ label, items, selected, onSelect }) {
  const buttons = useRef({});
  function move(event, current) {
    const next = nextTab(items.map(([id]) => id), current, event.key);
    if (!next) return;
    event.preventDefault();
    onSelect(next);
    buttons.current[next]?.focus();
  }
  return (
    <div className="mc-tabs" role="tablist" aria-label={label}>
      {items.map(([id, name]) => (
        <button key={id} ref={node => { buttons.current[id] = node; }} type="button"
          id={`tab-${id}`} role="tab" aria-controls={id} aria-selected={id === selected}
          tabIndex={id === selected ? 0 : -1} onClick={() => onSelect(id)}
          onKeyDown={event => move(event, id)}>{name}</button>
      ))}
    </div>
  );
}

function TabPanel({ id, active, children }) {
  return (
    <section id={id} className={`mc-tab-content${active ? ' mc-enter' : ''}`}
      role="tabpanel" tabIndex={0} aria-labelledby={`tab-${id}`} hidden={!active}>
      {children}
    </section>
  );
}

function useMatchTab(items) {
  const [selected, setSelected] = useState(() => {
    const hash = window.location.hash.slice(1);
    return items.some(([id]) => id === hash) ? hash : items[0][0];
  });
  useEffect(() => {
    const navigate = () => {
      const hash = window.location.hash.slice(1);
      if (items.some(([id]) => id === hash)) setSelected(hash);
    };
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, [items]);

  function select(id) {
    setSelected(id);
    const url = new URL(window.location.href);
    url.hash = id;
    window.history.replaceState(null, '', url);
  }

  return [selected, select];
}

function ConnectionBanner({ status, error }) {
  if (status === 'Connected' || status === 'Loading' || status === 'Connecting' || status === 'Catching up') return null;
  if (status === 'Polling') {
    return <p role="status" className="mc-banner">
      Live socket unavailable — receiving ball updates over HTTP fallback. Reconnecting automatically…
    </p>;
  }
  if (status === 'Reconnecting') {
    return <p role="status" className="mc-banner mc-banner-warn">
      Connection interrupted — reconnecting and replaying any missed deliveries…
    </p>;
  }
  if (status === 'Unavailable' && error) {
    return <p role="alert" className="mc-banner mc-banner-error">
      Match feed unavailable: {error}
    </p>;
  }
  return null;
}

function Toast({ message, onDismiss }) {
  if (!message) return null;
  return (
    <div className="mc-toast" role="status" aria-live="polite">
      <span>{message}</span>
      <button type="button" onClick={onDismiss} aria-label="Dismiss notification">×</button>
    </div>
  );
}

function Scoreboard({ id, live, onRetry, token, onRefresh, onExpired, onFanZone }) {
  const { score, status } = live;
  const balls = recentInningsBalls(live.balls, score);
  const latest = balls.at(-1);
  const current = status === 'Connected';
  const badge = current ? id === 'demo' ? 'Live' : id.startsWith('mock-') ? 'Sample match' : 'Connected' : status;

  return (
    <section id="score" className="mc-score" aria-label="Scoreboard">
      <div className="mc-score-body">
        <div className="mc-score-main">
          <div className="mc-score-meta">
            <span role="status" className={`mc-status${current && id === 'demo' ? ' mc-status-live' : ''}`}>
              <span aria-hidden="true" />{badge}
            </span>
            {score && <span>Contest {score.contest_id} · Innings {score.innings}</span>}
          </div>
          {score ? <>
            <h2>{score.battingTeam} <span>vs</span> {score.bowlingTeam}</h2>
            <p key={score.seq} className={`mc-score-number mc-score-change${latest?.wickets ? ' mc-score-wicket' : ''}`}>
              {score.runs}<span>/{score.wickets}</span>
            </p>
            <dl className="mc-score-stats">
              <div><dt>Overs</dt><dd>{score.overs}</dd></div>
              <div><dt>Run rate</dt><dd>{score.runRate ?? '—'}</dd></div>
              {score.target !== null && <div><dt>Target</dt><dd>{score.target}</dd></div>}
            </dl>
            {score.result ? <p className="mc-match-note">{score.result}</p> : score.complete
              ? <p className="mc-match-note">Innings complete</p>
              : score.target !== null && <p className="mc-match-note">
                Need {Math.max(0, score.target - score.runs)} runs from {Math.max(0, 120 - score.legalBalls)} balls
              </p>}
          </> : <p className="mc-score-loading">{live.error ? 'Score unavailable' : 'Loading match score…'}</p>}
          <Notice error={live.error} />
          {live.error && <button className="mc-button mc-button-lime" type="button" onClick={onRetry}>Retry match</button>}
        </div>

        <div className="mc-score-side">
          <div className="mc-pitch-mark" aria-hidden="true"><span /></div>
          <div>
            <h3>Recent balls</h3>
            {balls.length ? <ol className="mc-recent" aria-label="Recent ball outcomes">
              {balls.map(ball => {
                const outcome = ballOutcome(ball);
                return <li key={ball.seq}><span title={outcome.label} aria-label={outcome.label}
                  className={`mc-ball mc-ball-${outcome.tone}`}>{outcome.short}</span></li>;
              })}
            </ol> : <p>Waiting for deliveries</p>}
          </div>
          {score && <div className="mc-progress">
            <label htmlFor="innings-progress">Innings progress</label>
            <progress id="innings-progress" value={score.legalBalls} max={120} />
          </div>}
          <div className="mc-score-actions">
            <button type="button" className="mc-button mc-button-lime" onClick={onFanZone}>Open fan zone <span aria-hidden="true">→</span></button>
            {id === 'demo' && <WicketAlerts matchId={id} token={token} onRefresh={onRefresh} onExpired={onExpired} />}
          </div>
        </div>
      </div>
    </section>
  );
}

function Empty({ children }) {
  return <p className="mc-empty">{children}</p>;
}

function useOlder(path, field, key, recent) {
  const [older, setOlder] = useState([]);
  const [more, setMore] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const entries = new Map([...older, ...recent].map(item => [item[key], item]));
  const items = [...entries.values()].sort((a, b) => a[key] - b[key]);
  async function load() {
    setBusy(true);
    setError('');
    try {
      const data = await api(`${path}before=${items[0][key]}`);
      setOlder([...data[field], ...items]);
      setMore(data.hasMore ?? data[field].length === 4);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }
  return { items, load, busy, error, more: more && (older.length > 0 || recent.length >= (field === 'balls' ? 80 : field === 'messages' ? 100 : 4)) };
}

function Commentary({ id, contest, balls }) {
  const [filter, setFilter] = useState('all');
  const [visible, setVisible] = useState(12);
  const history = useOlder(`/matches/${encodeURIComponent(id)}/balls?contest_id=${contest}&`, 'balls', 'seq', balls);
  const list = filterDeliveries(history.items, filter);
  return (
    <>
      <div className="mc-panel-heading">
        <h3>Ball by ball</h3>
        <div className="mc-filters" role="group" aria-label="Filter deliveries">
          {[['all', 'All'], ['boundary', 'Boundaries'], ['wicket', 'Wickets']].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => { setFilter(id); setVisible(12); }}>{label}</button>
          ))}
        </div>
      </div>
      {list.length ? <ol className="mc-deliveries" aria-label="Recent deliveries">
        {list.slice(0, visible).map((ball, index) => {
          const outcome = ballOutcome(ball);
          return (
            <li key={ball.seq} data-seq={ball.seq} className={`mc-delivery${index === 0 ? ' mc-new-delivery' : ''}`}>
              <div className="mc-delivery-time"><strong>{ball.over}.{ball.ball}</strong><small>Innings {ball.innings}</small></div>
              <span className={`mc-ball mc-ball-${outcome.tone}`} aria-hidden="true">{outcome.short}</span>
              <div>
                <p><strong>{outcome.label}</strong>{ball.batsman && ball.bowler && <span> · {ball.bowler} to {ball.batsman}</span>}</p>
                {ball.commentary && <p className="mc-muted">{ball.commentary}
                  <small className="mc-source">{ball.commentary_source === 'groq' ? 'Groq' :
                    ball.commentary_source === 'groq-cache' ? 'Groq style · Cached' :
                    ball.commentary_source === 'local-bigram' ? 'Local · Bigram' : 'Ball data'}</small>
                </p>}
              </div>
            </li>
          );
        })}
      </ol> : <Empty>{filter === 'all' ? 'Waiting for the ball feed.' : 'No matching deliveries in the recent feed.'}</Empty>}
      {list.length > visible && <button className="mc-button mc-button-secondary" type="button"
        onClick={() => setVisible(current => current + 12)}>Show more deliveries</button>}
      {list.length <= visible && history.more && <button className="mc-button mc-button-secondary" type="button"
        disabled={history.busy} onClick={history.load}>Load older deliveries</button>}
      <Notice error={history.error} />
    </>
  );
}

function PlayerTables({ players }) {
  return <details className="mc-players">
    <summary>{players.team} · Innings {players.innings} player stats</summary>
    <table className="mc-score-table">
      <caption>Batting</caption>
      <thead><tr><th scope="col">Batter</th><th scope="col">Runs</th><th scope="col">Balls</th>
        <th scope="col">4s</th><th scope="col">6s</th></tr></thead>
      <tbody>{players.batting.map(row => <tr key={row.name}>
        <th scope="row">{row.name}{row.wickets > 0 && <small>Out</small>}</th>
        <td>{row.runs}</td><td>{row.balls}</td><td>{row.fours}</td><td>{row.sixes}</td>
      </tr>)}</tbody>
    </table>
    <table className="mc-score-table">
      <caption>Bowling</caption>
      <thead><tr><th scope="col">Bowler</th><th scope="col">Overs</th><th scope="col">Runs</th>
        <th scope="col">Wkts</th><th scope="col">Econ</th></tr></thead>
      <tbody>{players.bowling.map(row => <tr key={row.name}>
        <th scope="row">{row.name}</th><td>{row.overs}</td><td>{row.runs}</td>
        <td>{row.wickets}</td><td>{row.economy ?? '—'}</td>
      </tr>)}</tbody>
    </table>
  </details>;
}

function InningsScorecard({ score }) {
  if (!score) return <Empty>Waiting for the scorecard.</Empty>;
  const rows = score.inningsScores ?? [{
    innings: score.innings, team: score.battingTeam, runs: score.runs, wickets: score.wickets,
    overs: score.overs, complete: score.complete
  }];
  return (
    <>
      <div className="mc-panel-heading"><h3>Innings scorecard</h3></div>
      <table className="mc-score-table">
        <thead><tr><th scope="col">Batting team</th><th scope="col">Score</th><th scope="col">Overs</th></tr></thead>
        <tbody>{rows.map(innings => (
          <tr key={innings.innings}>
            <th scope="row">{innings.team}<small>Innings {innings.innings} · {innings.complete ? 'Complete' : 'Batting'}</small></th>
            <td>{innings.runs}/{innings.wickets}</td><td>{innings.overs}</td>
          </tr>
        ))}</tbody>
      </table>
      {score.result && <p className="mc-notice">{score.result}</p>}
      {score.battingPair && <p className="mc-muted">{score.battingPair[0]} on strike · {score.battingPair[1]} at the other end</p>}
      {score.players?.map(players => <PlayerTables key={players.innings} players={players} />)}
    </>
  );
}

function Highlights({ id, summaries }) {
  const history = useOlder(`/matches/${encodeURIComponent(id)}/innings-summaries?`, 'summaries', 'closing_seq', summaries);
  return (
    <>
      <div className="mc-panel-heading"><h3>Innings highlights</h3></div>
      {history.items.length ? history.items.reverse().map(summary => (
        <article key={summary.closing_seq} className="mc-summary">
          <h4>Contest {summary.contest_id} · Innings {summary.innings}
            <small className="mc-source">{summary.source === 'groq' ? 'Groq' :
              summary.source === 'local-mmr' ? 'Local · Highlight ranking' : 'Match data'}</small>
          </h4>
          <ul>{summary.highlights.map(highlight => <li key={highlight}>{highlight}</li>)}</ul>
        </article>
      )) : <Empty>Highlights will appear when an innings ends.</Empty>}
      {history.more && <button className="mc-button mc-button-secondary" type="button"
        disabled={history.busy} onClick={history.load}>Load older highlights</button>}
      <Notice error={history.error} />
    </>
  );
}

const predictionKey = target => target && `${target.contest_id}-${target.innings}-${target.over}`;

function Predictions({ next, post, history, refresh, onNotify }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState(null);
  if (!next) return <Empty>Waiting for the match.</Empty>;
  const key = predictionKey(next);
  const saved = history.find(entry => predictionKey(entry) === key) ??
    (predictionKey(receipt) === key ? receipt : null);
  const pick = saved?.bucket || (draft?.key === key ? draft.bucket : '');
  const disabled = !next.open || busy || Boolean(saved);
  const changed = draft && draft.key !== key && !saved && !busy;
  const settled = receipt && history.some(entry => predictionKey(entry) === predictionKey(receipt) && entry.score !== null);
  const confirmation = saved || (settled ? null : receipt);

  async function submit(event) {
    event.preventDefault();
    if (disabled || !pick) return;
    setBusy(true);
    setError('');
    try {
      await post('/predictions', { innings: next.innings, over: next.over, contest_id: next.contest_id, bucket: pick });
      setReceipt({ ...next, bucket: pick });
      setDraft(null);
      onNotify?.(`Prediction saved: ${pick} runs for innings ${next.innings}, over ${next.over + 1}.`);
      refresh();
    } catch (failure) {
      setError(failure.message);
      if (failure.status === 409) refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="mc-panel-heading">
        <h3>Predict the next over</h3><span className="mc-pill">{saved ? 'Saved' : next.open ? 'Open' : 'Locked'}</span>
      </div>
      <p className="mc-muted">Innings {next.innings} · Over {next.over + 1}</p>
      {!next.open && next.over === 19 && <p className="mc-muted">
        Predictions reopen for the first over of the next {next.innings === 1 ? 'innings' : 'contest'}.
      </p>}
      <form onSubmit={submit} className="mc-form">
        <fieldset disabled={disabled} className="mc-picks">
          <legend>Runs in the over</legend>
          {['0-5', '6-10', '11+'].map(bucket => (
            <label key={bucket} className={pick === bucket ? 'mc-pick-selected' : ''}>
              <input type="radio" name="bucket" aria-label={`${bucket} runs`} value={bucket} checked={pick === bucket}
                onChange={() => { setDraft({ key, bucket }); setError(''); }} />
              <strong>{bucket}</strong><span>runs</span>
            </label>
          ))}
        </fieldset>
        <button type="submit" className="mc-button mc-button-primary" disabled={!pick || disabled}>
          {busy ? 'Submitting…' : saved ? 'Prediction saved' : 'Submit prediction'}
        </button>
        <Notice error={error} message={confirmation
          ? `Prediction submitted for innings ${confirmation.innings}, over ${confirmation.over + 1}.`
          : changed && next.open ? 'The over changed. Choose a bucket for the new over.' : ''} />
      </form>
      {history.length > 0 && <ul aria-label="Your predictions" className="mc-prediction-history" aria-live="polite">
        {history.map(entry => <li key={predictionKey(entry)}>
          <span>Contest {entry.contest_id} · Innings {entry.innings} · Over {entry.over + 1} · {entry.bucket} runs</span>
          <strong>{entry.score === null ? 'Pending' : `${entry.score} pts`}</strong>
        </li>)}
      </ul>}
    </>
  );
}

function Chat({ id, messages, error, post, active }) {
  const history = useRef(null);
  const pinned = useRef(true);
  const [jump, setJump] = useState(false);
  const older = useOlder(`/matches/${encodeURIComponent(id)}/chat?`, 'messages', 'id', messages);
  const list = older.items;

  useEffect(() => {
    if (active && pinned.current && history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [messages, active]);

  function scroll() {
    const node = history.current;
    pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 32;
    setJump(!pinned.current);
  }

  function jumpToLatest() {
    const node = history.current;
    node.scrollTop = node.scrollHeight;
    pinned.current = true;
    setJump(false);
  }

  return (
    <>
      <div className="mc-panel-heading"><h3>Fan chat</h3></div>
      <Notice error={error || older.error} />
      {older.more && <button type="button" className="mc-button mc-button-secondary" disabled={older.busy} onClick={older.load}>
        Load older messages
      </button>}
      {list.length ? <ol ref={history} onScroll={scroll} className="mc-chat-list" tabIndex={0} aria-label="Recent chat">
        {list.map(message => <li key={message.id}><span aria-hidden="true">{message.name.slice(0, 1).toUpperCase()}</span>
          <div><strong>{message.name}</strong><p>{message.text}</p></div>
        </li>)}
      </ol> : <Empty>No messages yet.</Empty>}
      {jump && <button type="button" className="mc-button mc-button-secondary" onClick={jumpToLatest}>Jump to latest</button>}
      <MessageForm kind="chat" post={post} />
    </>
  );
}

function MessageForm({ kind, post, showVoice = false }) {
  const chat = kind === 'chat';
  const [value, setValue] = useState('');
  const [answer, setAnswer] = useState('');
  const [resets, setResets] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const spoken = useRef(null);
  const input = useRef(null);
  const canRead = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
  const cooldown = resets?.length >= 5 ? Math.max(1, Math.ceil((resets[0] - now) / 1000)) : 0;

  useEffect(() => {
    if (!resets?.length) return;
    const timer = setTimeout(() => {
      const time = Date.now();
      setNow(time);
      setResets(resets.filter(reset => reset > time));
    }, 500);
    return () => clearTimeout(timer);
  }, [resets]);

  useEffect(() => () => {
    if (spoken.current) window.speechSynthesis.cancel();
  }, []);

  function readAnswer() {
    if (spoken.current) window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(answer);
    utterance.lang = 'en-IN';
    utterance.onend = utterance.onerror = () => {
      if (spoken.current === utterance) spoken.current = null;
    };
    spoken.current = utterance;
    window.speechSynthesis.speak(utterance);
  }

  function applyQuestion(question) {
    setValue(question);
    input.current?.focus();
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const data = await post(chat ? '/chat' : '/ask', chat ? { text: value } : { question: value });
      if (chat) {
        setValue('');
        setNow(Date.now());
        setResets(data.resets ?? []);
      } else setAnswer(data.answer);
    } catch (failure) {
      if (chat && failure.resets) {
        setNow(Date.now());
        setResets(failure.resets);
      }
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mc-form">
      {!chat && <div className="mc-filters" role="group" aria-label="Suggested questions">
        {questions.map(([label, question]) => <button key={label} type="button" onClick={() => applyQuestion(question)}>{label}</button>)}
      </div>}
      <label>{chat ? 'Message' : 'Question'}
        <input ref={input} value={value} maxLength={chat ? 500 : 300} required
          onChange={event => setValue(event.target.value)}
          placeholder={chat ? 'Send a message' : 'Who is the top scorer?'} />
      </label>
      {chat && <p className="mc-muted">{cooldown ? `Send again in ${cooldown}s` :
        resets ? `${5 - resets.length} of 5 messages available` : 'Up to 5 messages per 10 seconds'}</p>}
      <button className="mc-button mc-button-primary" disabled={busy || !value.trim() || cooldown > 0}>
        {busy ? (chat ? 'Sending…' : 'Checking the scorecard…') : chat ? 'Send message' : 'Ask the match'}
      </button>
      {showVoice && <VoiceQuestion onQuestion={applyQuestion} disabled={busy} />}
      <Notice error={error} message={answer} />
      {!chat && answer && canRead && <button type="button" className="mc-button mc-button-secondary" onClick={readAnswer}>Read answer aloud</button>}
    </form>
  );
}

function Leaderboard({ entries, personalRank }) {
  return <>
    <div className="mc-panel-heading"><h3>Prediction leaderboard</h3></div>
    {entries.length ? <ol className="mc-ranks">
      {entries.map((entry, index) => (
        <li key={index} className={personalRank?.rank === index + 1 ? 'mc-own-rank' : ''}>
          <span aria-label={`Rank ${index + 1}`}>{index + 1}</span>
          <strong>{entry.name}{personalRank?.rank === index + 1 && ' (You)'}</strong>
          <span>{entry.total_score} pts</span></li>
      ))}
    </ol> : <Empty>No scored predictions yet.</Empty>}
    {personalRank?.rank > entries.length && <p className="mc-notice">Your rank {personalRank.rank} · {personalRank.total_score} pts</p>}
  </>;
}

function MatchLive({ id, session, onExpired, onRetry, onRefresh, onNotify }) {
  const live = useLiveMatch(id, 0);
  const { score } = live;
  const [matchTab, setMatchTab] = useMatchTab(matchTabs);
  const [fanTab, setFanTab] = useMatchTab(fanTabs);
  const fanZone = useRef(null);
  const [history, setHistory] = useState([]);
  const [rank, setRank] = useState(null);
  const [revision, setRevision] = useState(0);
  const next = score?.prediction;
  const target = predictionKey(next);
  const delivery = predictionKey(score?.nextDelivery);

  useEffect(() => {
    if (!['Connected', 'Polling'].includes(live.status) || !target) return;
    const controller = new AbortController();
    api(`/matches/${encodeURIComponent(id)}/predictions`, {
      token: session.token, signal: controller.signal, onRefresh
    }).then(data => {
      if (!controller.signal.aborted && Array.isArray(data.predictions)) {
        setHistory(data.predictions);
        setRank(data.personalRank);
      }
    }).catch(error => {
      if (!controller.signal.aborted && error.status === 401) onExpired();
    });
    return () => controller.abort();
  }, [id, session.token, target, delivery, score?.complete, live.status, revision, onRefresh, onExpired]);

  useEffect(() => {
    if (['Connected', 'Polling'].includes(live.status) && score?.seq) saveScorecard(score, live.balls, live.summaries);
  }, [score, live.balls, live.summaries, live.status]);

  async function post(path, body) {
    try {
      return await api(`/matches/${encodeURIComponent(id)}${path}`, { token: session.token, body, onRefresh });
    } catch (error) {
      if (error.status === 401) onExpired();
      throw error;
    }
  }

  return (
    <>
      <ConnectionBanner status={live.status} error={live.error} />
      <Scoreboard id={id} live={live} onRetry={onRetry} token={session.token} onRefresh={onRefresh} onExpired={onExpired} onFanZone={() => {
        setFanTab('predictions');
        fanZone.current?.focus();
      }} />
      <div className="mc-workspace">
        <div className="mc-panel">
          <div className="mc-panel-title"><h2>Match centre</h2></div>
          <Tabs label="Match centre" items={matchTabs} selected={matchTab} onSelect={setMatchTab} />
          <TabPanel id="feed" active={matchTab === 'feed'}>
            <Commentary key={score?.contest_id} id={id} contest={score?.contest_id} balls={live.balls} />
          </TabPanel>
          <TabPanel id="scorecard" active={matchTab === 'scorecard'}><InningsScorecard score={score} /></TabPanel>
          <TabPanel id="summaries" active={matchTab === 'summaries'}><Highlights id={id} summaries={live.summaries ?? []} /></TabPanel>
        </div>
        <aside className="mc-panel" aria-label="Fan zone" ref={fanZone} tabIndex={-1}>
          <div className="mc-panel-title"><h2>Fan zone</h2></div>
          <Tabs label="Fan zone" items={fanTabs} selected={fanTab} onSelect={setFanTab} />
          <TabPanel id="predictions" active={fanTab === 'predictions'}>
            <Predictions next={next} post={post} history={history} refresh={() => setRevision(value => value + 1)} onNotify={onNotify} />
          </TabPanel>
          <TabPanel id="chat" active={fanTab === 'chat'}><Chat id={id} messages={live.messages} error={live.chatError}
            post={post} active={fanTab === 'chat'} /></TabPanel>
          <TabPanel id="ask" active={fanTab === 'ask'}>
            <div className="mc-panel-heading"><h3>Ask the match</h3></div>
            <MessageForm kind="ask" post={post} showVoice={fanTab === 'ask'} />
          </TabPanel>
          <TabPanel id="leaderboard" active={fanTab === 'leaderboard'}>
            <Leaderboard entries={live.leaderboard} personalRank={rank?.contest_id === score?.contest_id ? rank : null} />
          </TabPanel>
        </aside>
      </div>
    </>
  );
}

function AdminPanel({ session, onRefresh, onExpired, onMatchCreated, onNotify }) {
  const [usage, setUsage] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action) {
    setBusy(true);
    setError('');
    try {
      const options = { token: session.token, onRefresh };
      if (action === 'start' || action === 'stop') {
        const path = action === 'start' ? '/matches/demo/simulate' : '/matches/demo/simulate/stop';
        const result = await api(path, { ...options, body: {} });
        setMessage(result.message);
        onNotify?.(result.message);
      } else {
        setUsage(await api('/admin/llm-usage', options));
      }
    } catch (failure) {
      if (failure.status === 401) onExpired();
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function createMatch(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = event.currentTarget;
    const body = Object.fromEntries(new FormData(form));
    try {
      const created = await api('/matches', { token: session.token, onRefresh, body });
      const text = `Created match ${created.team1} vs ${created.team2} (${created.id}).`;
      setMessage(text);
      onNotify?.(text);
      form.reset();
      onMatchCreated?.(created);
    } catch (failure) {
      if (failure.status === 401) onExpired();
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <details className="mc-panel p-4">
    <summary className="cursor-pointer font-semibold">Admin controls</summary>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className="mc-button mc-button-primary" disabled={busy} onClick={() => run('start')}>Start demo</button>
      <button type="button" className="mc-button mc-button-secondary" disabled={busy} onClick={() => run('stop')}>Pause demo</button>
      <button type="button" className="mc-button mc-button-secondary" disabled={busy} onClick={() => run('usage')}>View AI usage</button>
    </div>
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={createMatch}>
      <label className="grid gap-1 text-sm">Match ID
        <input name="id" required pattern="[a-z0-9][a-z0-9-]{2,39}" placeholder="summer-cup" />
      </label>
      <label className="grid gap-1 text-sm">Team 1
        <input name="team1" required minLength={2} maxLength={40} placeholder="Mumbai" />
      </label>
      <label className="grid gap-1 text-sm">Team 2
        <input name="team2" required minLength={2} maxLength={40} placeholder="Kolkata" />
      </label>
      <button type="submit" className="mc-button mc-button-primary" disabled={busy}>Create match</button>
    </form>
    <Notice message={message} error={error} />
    {usage && <div className="mt-3 text-sm">
      <h3 className="font-semibold">AI usage · {usage.day} UTC</h3>
      {usage.models.length ? usage.models.map(model => <p key={model.model}>
        {model.model} · {model.calls} calls · {model.input_tokens} input tokens · {model.output_tokens} output tokens
        {model.unpriced_calls ? ` · ${model.unpriced_calls} unpriced calls` : ` · $${model.estimated_usd.toFixed(4)}`}
      </p>) : <p>No AI calls today.</p>}
    </div>}
  </details>;
}

function Match({ id, session, onExpired, onRefresh, onNotify }) {
  const [attempt, setAttempt] = useState(0);
  return <MatchLive key={attempt} id={id} session={session} onExpired={onExpired} onRefresh={onRefresh} onNotify={onNotify}
    onRetry={() => setAttempt(previous => previous + 1)} />;
}

export default function MatchCentre({ session, onLogout, onExpired, onRefresh, logoutError }) {
  const [matches, setMatches] = useState([]);
  const [toast, setToast] = useState('');
  const [matchId, setMatchId] = useState(() => {
    const requested = new URLSearchParams(window.location.search).get('match');
    return requested && /^[a-z0-9-]{1,40}$/.test(requested) ? requested : 'demo';
  });
  const title = useRef(null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 4000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    title.current?.focus();
    const controller = new AbortController();
    api('/matches', { signal: controller.signal }).then(setMatches).catch(() => {});
    return () => controller.abort();
  }, []);

  function changeMatch(event) {
    const id = event.target.value;
    const url = new URL(window.location.href);
    if (id === 'demo') url.searchParams.delete('match');
    else url.searchParams.set('match', id);
    window.history.replaceState(null, '', url);
    setMatchId(id);
  }

  return (
    <div className="mc">
      <a href="#score" className="sr-only focus:not-sr-only">Skip to score</a>
      <header className="mc-top">
        <div className="mc-wrap mc-top-inner">
          <h1 ref={title} tabIndex={-1}><span className="mc-brand-mark" aria-hidden="true"><i /><i /><i /></span>
            Krikbuzz <span>Live</span></h1>
          <div className="mc-account"><span className="mc-avatar" aria-hidden="true">{session.user.name.slice(0, 1).toUpperCase()}</span>
            <span className="mc-account-name">{session.user.name}</span>
            <button className="mc-button mc-button-secondary" onClick={onLogout}>Log out</button>
          </div>
        </div>
      </header>
      <main className="mc-wrap mc-main">
        <Notice error={logoutError} />
        {session.user.role === 'admin' && <AdminPanel session={session} onRefresh={onRefresh} onExpired={onExpired} onNotify={setToast}
          onMatchCreated={created => setMatches(current => [...current, created].sort((a, b) => a.id.localeCompare(b.id)))} />}
        {matches.length > 0 && <label className="mc-match-picker">
          <span>Match</span><select value={matchId} onChange={changeMatch}>
            {!matches.some(match => match.id === matchId) && <option value={matchId}>Selected match</option>}
            {matches.map(match => <option key={match.id} value={match.id}>{match.team1} vs {match.team2}</option>)}
          </select>
        </label>}
        <Match key={matchId} id={matchId} session={session} onExpired={onExpired} onRefresh={onRefresh} onNotify={setToast} />
      </main>
      <Toast message={toast} onDismiss={() => setToast('')} />
    </div>
  );
}
