import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import AccessPage from '../src/AccessPage';
import MatchCentre from '../src/MatchCentre';
import { api, useLiveMatch } from '../src/live';

vi.mock('../src/live', () => ({ api: vi.fn(), useLiveMatch: vi.fn() }));
vi.mock('../src/offline', () => ({ saveScorecard: vi.fn() }));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

const session = { user: { name: 'Fan' }, token: 'fixture' };

test('signup labels the password rules, handles an error and submits the correct fields', async () => {
  const user = userEvent.setup();
  const login = vi.fn();
  api.mockRejectedValueOnce(new Error('Email already exists')).mockResolvedValueOnce(session);
  render(<AccessPage onLogin={login} />);
  await user.click(screen.getByRole('button', { name: 'Sign up' }));
  expect(screen.getByText(/uppercase and lowercase/)).toBeVisible();
  await user.type(screen.getByLabelText('Display name'), 'Match Fan');
  await user.type(screen.getByLabelText('Email address'), 'fan@example.test');
  await user.type(screen.getByLabelText('Password'), 'Cricket9!');
  await user.click(screen.getByRole('button', { name: 'Show password' }));
  expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Email already exists');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(login).toHaveBeenCalledWith(session);
  expect(api).toHaveBeenCalledWith('/auth/signup', { body: {
    name: 'Match Fan', email: 'fan@example.test', password: 'Cricket9!'
  } });
});

function dashboard() {
  const score = {
    seq: 2, contest_id: 1, innings: 1, battingTeam: 'India', bowlingTeam: 'Australia',
    runs: 4, wickets: 1, overs: '0.2', legalBalls: 2, runRate: '12.00', target: null,
    prediction: { contest_id: 1, innings: 1, over: 1, open: true }
  };
  useLiveMatch.mockReturnValue({
    status: 'Connected', score, messages: [], leaderboard: [], summaries: [],
    balls: [
      { seq: 1, contest_id: 1, innings: 1, over: 0, ball: 1, legal: 1, runs: 4, wickets: 0 },
      { seq: 2, contest_id: 1, innings: 1, over: 0, ball: 2, legal: 1, runs: 0, wickets: 1 }
    ]
  });
  api.mockResolvedValue([]);
  render(<MatchCentre session={session} onLogout={vi.fn()} onExpired={vi.fn()} onRefresh={vi.fn()} />);
}

test('dashboard filters balls, selects a prediction and prevents resubmission', async () => {
  const user = userEvent.setup();
  dashboard();
  await user.click(screen.getByRole('button', { name: 'Wickets' }));
  const feed = within(screen.getByRole('list', { name: 'Recent deliveries' }));
  expect(feed.getAllByRole('listitem')).toHaveLength(1);
  expect(feed.getByText('Wicket')).toBeVisible();
  await user.click(screen.getByText('11+'));
  await user.click(screen.getByRole('button', { name: 'Submit prediction' }));
  expect(await screen.findByRole('button', { name: 'Prediction saved' })).toBeDisabled();
  expect(api).toHaveBeenCalledWith('/matches/demo/predictions', expect.objectContaining({
    token: 'fixture', body: { contest_id: 1, innings: 1, over: 1, bucket: '11+' }
  }));
});

test('fan zone preserves a chat draft and uses a suggested question in the Ask panel', async () => {
  const user = userEvent.setup();
  dashboard();
  await user.click(screen.getByRole('tab', { name: 'Chat' }));
  await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Great catch');
  await user.click(screen.getByRole('tab', { name: 'Ask' }));
  await user.click(screen.getByRole('button', { name: 'Top scorer' }));
  expect(screen.getByRole('textbox', { name: 'Question' })).toHaveValue('Who is the top scorer?');
  await user.click(screen.getByRole('tab', { name: 'Chat' }));
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Great catch');
});

test('admin controls start/pause simulation and fetch AI usage', async () => {
  const user = userEvent.setup();
  useLiveMatch.mockReturnValue({
    status: 'Connected',
    score: {
      seq: 2, contest_id: 1, innings: 1, battingTeam: 'India', bowlingTeam: 'Australia',
      runs: 4, wickets: 1, overs: '0.2', legalBalls: 2, runRate: '12.00', target: null,
      prediction: { contest_id: 1, innings: 1, over: 1, open: true }
    },
    messages: [], leaderboard: [], summaries: [], balls: []
  });
  api.mockImplementation(async path => {
    if (path === '/matches') return [];
    if (path === '/matches/demo/simulate') return { success: true, message: 'Simulation started' };
    if (path === '/matches/demo/simulate/stop') return { success: true, message: 'Simulation paused' };
    if (path === '/admin/llm-usage') return { day: '2026-12-27', alerted: false, thresholdUsd: null, models: [] };
    return { predictions: [], personalRank: null };
  });
  render(<MatchCentre session={{ user: { name: 'Admin', role: 'admin' }, token: 'admin-tok' }}
    onLogout={vi.fn()} onExpired={vi.fn()} onRefresh={vi.fn()} />);
  const adminPanel = within(screen.getByText('Admin controls').closest('details'));
  await user.click(screen.getByText('Admin controls'));
  await user.click(adminPanel.getByRole('button', { name: 'Start demo' }));
  expect(await adminPanel.findByText('Simulation started')).toBeVisible();
  await user.click(adminPanel.getByRole('button', { name: 'Pause demo' }));
  expect(await adminPanel.findByText('Simulation paused')).toBeVisible();
  await user.click(adminPanel.getByRole('button', { name: 'View AI usage' }));
  expect(await adminPanel.findByText('No AI calls today.')).toBeVisible();
});

test('password reset request form submits email and shows generic confirmation', async () => {
  const user = userEvent.setup();
  api.mockResolvedValueOnce({ accepted: true, message: 'If that account exists, a password reset link has been sent.' });
  render(<AccessPage onLogin={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Forgot password?' }));
  await user.type(screen.getByLabelText('Email address'), 'fan@example.test');
  await user.click(screen.getByRole('button', { name: 'Send reset link' }));
  expect(await screen.findByText(/If that account exists/)).toBeVisible();
  expect(api).toHaveBeenCalledWith('/auth/password-reset/request', { body: { email: 'fan@example.test' } });
});
