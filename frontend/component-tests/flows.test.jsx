import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import App from '../src/App';

const user = { name: 'Test Fan', id: 1, role: 'fan' };
const score = {
  seq: 6, contest_id: 1, innings: 1, battingTeam: 'India', bowlingTeam: 'Australia',
  runs: 14, wickets: 0, legalBalls: 6, overs: '1.0', target: null, runRate: '14.00',
  prediction: { contest_id: 1, innings: 1, over: 1, open: true }
};
const calls = [];
const sockets = [];
const reply = (data, status = 200) => Response.json(data, { status });

class MatchSocket {
  constructor(url) {
    this.url = url;
    sockets.push(this);
    queueMicrotask(() => {
      this.onopen?.();
      if (this.url.searchParams.get('since') === '6') {
        this.receive({ type: 'sync', score, commentary: [], leaderboard: [], summaries: [] });
      }
    });
  }

  receive(event) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }

  close() {
    this.onclose?.();
  }
}

function fixture(path, request) {
  calls.push({ path, request });
  if (path === '/api/auth/refresh') return reply({ token: 'restored', user });
  if (path === '/api/auth/logout') return reply({ success: true });
  if (path === '/api/matches') return reply([{ id: 'demo', team1: 'India', team2: 'Australia' }]);
  if (path.endsWith('/scorecard')) return reply({ ...score, balls: [], leaderboard: [], summaries: [] });
  if (path.endsWith('/predictions') && request.method === 'GET') return reply({ predictions: [] });
  if (path.endsWith('/chat') && request.method === 'GET') return reply({ messages: [] });
  if (path.endsWith('/chat')) return reply({ error: 'Message blocked by moderation' }, 422);
  if (path.endsWith('/ask')) return request.headers.Authorization === 'Bearer restored'
    ? reply({ answer: 'India are 14/0 after 1.0 overs.' }) : reply({ error: 'Expired' }, 401);
  throw new Error('Unexpected request ' + path);
}

beforeEach(() => {
  sockets.length = 0;
  calls.length = 0;
  vi.stubGlobal('WebSocket', MatchSocket);
  vi.stubGlobal('fetch', vi.fn(fixture));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

test('restores a session once, submits Ask, and logs out without retaining a socket', async () => {
  const actions = userEvent.setup();
  render(<App />);
  await screen.findByText('Live', { selector: '.mc-status' });
  await actions.click(screen.getByRole('tab', { name: 'Ask' }));
  await actions.click(screen.getByRole('button', { name: 'Score' }));
  await actions.click(screen.getByRole('button', { name: 'Ask the match' }));
  expect(await screen.findByText('India are 14/0 after 1.0 overs.')).toBeVisible();
  await actions.click(screen.getByRole('button', { name: 'Log out' }));
  expect(await screen.findByRole('heading', { name: 'Log in to Krikbuzz' })).toBeVisible();
  expect(sockets[0].onmessage).toBeNull();
  expect(calls.filter(call => call.path === '/api/auth/refresh')).toHaveLength(1);
  expect(calls.at(-1).path).toBe('/api/auth/logout');
});

test('retries an expired request once with the rotated token and preserves a rejected chat draft', async () => {
  const actions = userEvent.setup();
  fetch.mockReturnValueOnce(reply({ token: 'expired', user }));
  render(<App />);
  await screen.findByText('Live', { selector: '.mc-status' });
  await actions.click(screen.getByRole('tab', { name: 'Ask' }));
  await actions.click(screen.getByRole('button', { name: 'Score' }));
  await actions.click(screen.getByRole('button', { name: 'Ask the match' }));
  expect(await screen.findByText('India are 14/0 after 1.0 overs.')).toBeVisible();
  expect(calls.filter(call => call.path.endsWith('/ask')).map(call => call.request.headers.Authorization))
    .toEqual(['Bearer expired', 'Bearer restored']);
  await actions.click(screen.getByRole('tab', { name: 'Chat' }));
  await actions.type(screen.getByRole('textbox', { name: 'Message' }), 'Rejected draft');
  await actions.click(screen.getByRole('button', { name: 'Send message' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Message blocked by moderation');
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Rejected draft');
});

test('deduplicates a delivery and reconnects from the last contiguous sequence after a gap', async () => {
  render(<App />);
  await screen.findByText('Live', { selector: '.mc-status' });
  const ball = { type: 'ball', seq: 7, contest_id: 1, innings: 1, over: 1, ball: 1, legal: 1, runs: 4, wickets: 0 };
  act(() => {
    sockets[0].receive(ball);
    sockets[0].receive(ball);
    sockets[0].receive({ ...ball, seq: 9 });
  });
  expect(screen.getByText('Reconnecting')).toBeVisible();
  expect(screen.getByRole('list', { name: 'Recent deliveries' }).children).toHaveLength(1);
  await waitFor(() => expect(sockets).toHaveLength(2), { timeout: 2000 });
  expect(sockets[1].url.searchParams.get('since')).toBe('7');
  act(() => {
    sockets[1].receive({ ...ball, seq: 8, ball: 2 });
    sockets[1].receive({ ...ball, seq: 9, ball: 3 });
    sockets[1].receive({ type: 'sync', score: { ...score, seq: 9, runs: 26, overs: '1.3', legalBalls: 9 },
      commentary: [], leaderboard: [], summaries: [] });
    sockets[1].receive({ ...ball, seq: 10, ball: 4 });
  });
  expect(screen.getByText('Live', { selector: '.mc-status' })).toBeVisible();
  const deliveries = screen.getByRole('list', { name: 'Recent deliveries' });
  expect(Array.from(deliveries.children, child => child.dataset.seq)).toEqual(['10', '9', '8', '7']);
});

test('shows the sign-in page when refresh is unavailable', async () => {
  fetch.mockReturnValueOnce(reply({ error: 'Session expired' }, 401));
  render(<App />);
  expect(await screen.findByRole('heading', { name: 'Log in to Krikbuzz' })).toBeVisible();
  expect(sockets).toHaveLength(0);
});

test('admin controls request protected usage and simulation actions only for admins', async () => {
  const actions = userEvent.setup();
  fetch.mockReturnValueOnce(reply({ token: 'admin', user: { ...user, role: 'admin' } }));
  render(<App />);
  await actions.click(await screen.findByText('Admin controls'));
  fetch.mockReturnValueOnce(reply({ day: '2026-12-26', models: [] }));
  await actions.click(screen.getByRole('button', { name: 'View AI usage' }));
  expect(await screen.findByText('No AI calls today.')).toBeVisible();
  fetch.mockReturnValueOnce(reply({ message: 'Simulation already running' }));
  await actions.click(screen.getByRole('button', { name: 'Start demo' }));
  expect((await screen.findAllByText('Simulation already running'))[0]).toBeVisible();
  expect(fetch).toHaveBeenCalledWith('/api/matches/demo/simulate', expect.objectContaining({
    method: 'POST', headers: expect.objectContaining({ Authorization: 'Bearer admin' })
  }));
});

test('chat displays the server cooldown, preserves the draft and enables sending when a slot opens', async () => {
  const actions = userEvent.setup();
  render(<App />);
  await screen.findByText('Live', { selector: '.mc-status' });
  await actions.click(screen.getByRole('tab', { name: 'Chat' }));
  await actions.type(screen.getByRole('textbox', { name: 'Message' }), 'My draft');
  const send = screen.getByRole('button', { name: 'Send message' });
  fetch.mockResolvedValueOnce(Response.json({ error: 'Rate limited' }, {
    status: 429, headers: { 'X-Chat-Resets': '400,8000,9000,9500,10000' }
  }));
  await actions.click(send);
  expect(await screen.findByText(/Send again in/)).toBeVisible();
  expect(send).toBeDisabled();
  await waitFor(() => expect(send).toBeEnabled(), { timeout: 1500 });
  expect(screen.getByText('1 of 5 messages available')).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('My draft');
});

test('blocked sockets recover every missed ball over HTTP and resume from the new cursor', async () => {
  const ball = { seq: 7, contest_id: 1, innings: 1, over: 1, ball: 1, legal: 1, runs: 4, wickets: 0 };
  const balls = [ball, { ...ball, seq: 8, ball: 2 }];
  const updated = { ...score, seq: 8, runs: 22, overs: '1.2', legalBalls: 8 };
  let blocked = true;
  vi.stubGlobal('WebSocket', class {
    constructor(url) {
      this.url = url;
      sockets.push(this);
      queueMicrotask(() => {
        if (blocked) this.onclose?.();
        else this.onmessage?.({ data: JSON.stringify({ type: 'sync', score: updated, commentary: [], leaderboard: [], summaries: [] }) });
      });
    }
    close() { this.onclose?.(); }
  });
  fetch.mockImplementation((path, request) => {
    if (path.endsWith('/scorecard') && sockets.length) return reply({ ...updated, balls, leaderboard: [], summaries: [] });
    if (path.endsWith('/balls?since=6')) return reply({ balls });
    return fixture(path, request);
  });
  render(<App />);
  await screen.findByText('Polling', {}, { timeout: 2500 });
  expect(screen.getByRole('list', { name: 'Recent deliveries' }).children).toHaveLength(2);
  blocked = false;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16000);
  try {
    await screen.findByText('Live', { selector: '.mc-status' }, { timeout: 4500 });
    expect(sockets.at(-1).url.searchParams.get('since')).toBe('8');
    expect(screen.getByRole('list', { name: 'Recent deliveries' }).children).toHaveLength(2);
  } finally {
    clock.mockRestore();
  }
}, 10000);

test('keeps the receipt when a new over starts during submission and restores the pick on reconnect', async () => {
  const actions = userEvent.setup();
  render(<App />);
  await screen.findByText('Live', { selector: '.mc-status' });
  const submit = screen.getByRole('button', { name: 'Submit prediction' });
  expect(submit).toBeDisabled();
  await actions.click(screen.getByRole('radio', { name: '0-5 runs' }));
  expect(submit).toBeEnabled();
  let finish;
  fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await actions.click(submit);
  const next = { ...score, seq: 7, prediction: { ...score.prediction, over: 2 } };
  act(() => sockets[0].receive({ type: 'ball', seq: 7, contest_id: 1, innings: 1, over: 1, ball: 1,
    legal: 1, runs: 4, wickets: 0, score: next }));
  await act(async () => finish(reply({ success: true })));
  expect(screen.getByText('Prediction submitted for innings 1, over 2.')).toBeVisible();
  expect(screen.getByRole('radio', { name: '0-5 runs' })).not.toBeChecked();
  await actions.click(screen.getByText('6-10'));
  expect(submit).toBeEnabled();
  // A fresh session reads the saved pick from the private history endpoint.
  cleanup();
  fetch.mockImplementation((path, request) => path.endsWith('/predictions')
    ? reply({ predictions: [{ ...score.prediction, bucket: '11+', score: null }] }) : fixture(path, request));
  render(<App />);
  expect(await screen.findByRole('button', { name: 'Prediction saved' })).toBeDisabled();
  expect(screen.getByRole('radio', { name: '11+ runs' })).toBeChecked();
});
