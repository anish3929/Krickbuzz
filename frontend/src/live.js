import { useEffect, useState } from 'react';

let pendingRefresh;

export function refreshSession() {
  if (!pendingRefresh) {
    pendingRefresh = api('/auth/refresh', { body: {} }).finally(() => { pendingRefresh = undefined; });
  }
  return pendingRefresh;
}

export async function api(path, { token, body, signal, onRefresh } = {}) {
  const response = await fetch(`/api${path}`, {
    signal,
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(token && { Authorization: `Bearer ${token}` })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const data = await response.json().catch(() => null);
  const resets = response.headers.get('X-Chat-Resets')?.split(',').map(delay => Date.now() + Number(delay));
  if (response.status === 401 && token && onRefresh) {
    const renewed = await refreshSession();
    onRefresh(renewed);
    return api(path, { token: renewed.token, body, signal });
  }
  if (!response.ok || !data) {
    const error = new Error(data?.error || 'The server could not complete the request.');
    error.status = response.status;
    error.resets = resets;
    throw error;
  }
  return resets ? { ...data, resets } : data;
}

function mergeBy(items, incoming, field, limit) {
  const unique = new Map(items.map(item => [item[field], item]));
  for (const item of incoming) unique.set(item[field], { ...unique.get(item[field]), ...item });
  return [...unique.values()].sort((a, b) => a[field] - b[field]).slice(-limit);
}

const initial = { score: null, balls: [], messages: [], leaderboard: [], summaries: [], status: 'Loading', error: '', chatError: '' };

export function useLiveMatch(matchId, attempt) {
  const [live, setLive] = useState(initial);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const root = `/matches/${encodeURIComponent(matchId)}`;
    let cursor = 0;
    let retries = 0;
    let timer;
    let connection;
    let contest;
    let lastProbe = 0;
    let handshake;
    const update = change => {
      if (!signal.aborted) setLive(previous => ({ ...previous, ...change(previous) }));
    };

    async function refreshChat() {
      try {
        const { messages } = await api(`${root}/chat`, { signal });
        update(previous => ({ messages: mergeBy(previous.messages, messages, 'id', 100), chatError: '' }));
      } catch (error) {
        update(() => ({ chatError: error.message }));
      }
    }

    async function poll() {
      if (signal.aborted) return;
      try {
        const score = await api(`${root}/scorecard`, { signal });
        const { balls } = await api(`${root}/balls?since=${cursor}`, { signal });
        let high = cursor;
        for (const ball of balls) {
          if (ball.seq > score.seq) break;
          if (ball.seq !== high + 1) throw new Error('Incomplete HTTP replay');
          high = ball.seq;
        }
        if (high !== score.seq) throw new Error('Incomplete HTTP replay');
        cursor = high;
        contest = score.contest_id;
        update(previous => ({
          score, status: 'Polling', error: '', leaderboard: score.leaderboard, summaries: score.summaries,
          balls: mergeBy(previous.balls, [...balls.filter(ball => ball.seq <= high), ...score.balls], 'seq', 80)
            .filter(ball => ball.contest_id === score.contest_id)
        }));
        await refreshChat();
      } catch (error) {
        update(() => ({ status: 'Reconnecting', error: error.message }));
      }
      if (signal.aborted) return;
      if (Date.now() - lastProbe >= 15000) connect();
      else timer = setTimeout(poll, 3000);
    }

    function reconnect() {
      if (signal.aborted) return;
      clearTimeout(handshake);
      connection = undefined;
      update(() => ({ status: 'Reconnecting' }));
      if (++retries >= 2) {
        void poll();
        return;
      }
      timer = setTimeout(connect, 500 + Math.random() * 250);
    }

    function connect() {
      if (signal.aborted) return;
      lastProbe = Date.now();
      const url = new URL('/ws', window.location.href);
      url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      url.search = new URLSearchParams({ matchId, since: String(cursor) }).toString();
      let socket;
      try {
        socket = new WebSocket(url);
      } catch {
        reconnect();
        return;
      }
      connection = socket;
      handshake = setTimeout(() => socket.close(), 8000);
      socket.onopen = () => {
        update(() => ({ status: 'Catching up' }));
        void refreshChat();
      };
      socket.onmessage = ({ data }) => {
        if (signal.aborted || connection !== socket) return;
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          socket.close();
          return;
        }
        if (event.type === 'sync') {
          if (event.score.seq !== cursor) {
            socket.close();
            return;
          }
          clearTimeout(handshake);
          retries = 0;
          contest = event.score.contest_id;
          const commentary = new Map(event.commentary.map(ball => [ball.seq, ball]));
          update(previous => ({
            score: event.score, leaderboard: event.leaderboard, summaries: event.summaries,
            balls: previous.balls.filter(ball => ball.contest_id === event.score.contest_id).map(ball => (
              commentary.has(ball.seq) ? { ...ball, ...commentary.get(ball.seq) } : ball
            )),
            status: 'Connected', error: ''
          }));
        } else if (event.type === 'ball') {
          if (event.seq <= cursor) return;
          if (event.seq !== cursor + 1) {
            socket.close();
            return;
          }
          cursor = event.seq;
          const changedContest = event.contest_id !== contest;
          contest = event.contest_id;
          update(previous => ({
            balls: mergeBy(changedContest ? [] : previous.balls, [event], 'seq', 80),
            ...(event.score && { score: event.score }),
            ...(changedContest && { leaderboard: [] })
          }));
        } else if (event.type === 'commentary') {
          update(previous => ({
            balls: previous.balls.map(ball => ball.seq === event.seq
              ? { ...ball, commentary: event.commentary, commentary_source: event.commentary_source } : ball)
          }));
        } else if (event.type === 'chat') {
          update(previous => ({ messages: mergeBy(previous.messages, [event.message], 'id', 100) }));
        } else if (event.type === 'leaderboard' && event.contest_id === contest) {
          update(() => ({ leaderboard: event.leaderboard }));
        } else if (event.type === 'innings-summary') {
          update(previous => ({ summaries: mergeBy(previous.summaries, [event.summary], 'closing_seq', 4).reverse() }));
        }
      };
      socket.onclose = () => { if (connection === socket) reconnect(); };
    }

    async function start() {
      try {
        const score = await api(`${root}/scorecard`, { signal });
        if (signal.aborted) return;
        cursor = score.seq;
        contest = score.contest_id;
        update(() => ({ score, balls: score.balls, leaderboard: score.leaderboard, summaries: score.summaries, status: 'Connecting' }));
        connect();
      } catch (error) {
        update(() => ({ status: 'Unavailable', error: error.message }));
      }
    }

    void start();
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(handshake);
      if (connection) {
        connection.onopen = null;
        connection.onmessage = null;
        connection.onclose = null;
        connection.close();
      }
    };
  }, [matchId, attempt]);
  return live;
}
