import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom/vitest';
import OfflineScorecard from '../src/OfflineScorecard';
import ErrorBoundary from '../src/ErrorBoundary';
import VoiceQuestion from '../src/VoiceQuestion';
import WicketAlerts from '../src/WicketAlerts';
import { serviceWorker } from '../src/worker';
import { readScorecard } from '../src/offline';
import { api } from '../src/live';

vi.mock('../src/offline', () => ({ readScorecard: vi.fn() }));
vi.mock('../src/worker', () => ({ serviceWorker: vi.fn() }));
vi.mock('../src/live', () => ({ api: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('offline scorecard renders the saved innings, result and timestamp', async () => {
  readScorecard.mockResolvedValue({ battingTeam: 'Australia', bowlingTeam: 'India', runs: 19, wickets: 1,
    overs: '1.2', runRate: '14.25', innings: 2, target: 15, result: 'Australia won by 9 wickets',
    savedAt: '2026-01-01T00:00:00Z', balls: [], inningsScores: [
      { team: 'India', innings: 1, wickets: 10, runs: 14, overs: '1.4' },
      { team: 'Australia', innings: 2, wickets: 1, runs: 19, overs: '1.2' }
    ] });
  render(<OfflineScorecard online />);
  expect(await screen.findByText('Australia won by 9 wickets')).toBeVisible();
  expect(screen.getByRole('list', { name: 'Innings totals' }).children).toHaveLength(2);
  expect(screen.getByText(/Last saved/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Return to live' })).toBeVisible();
});

test('offline scorecard explains how to save the first match', async () => {
  readScorecard.mockResolvedValue(null);
  render(<OfflineScorecard online={false} />);
  expect(await screen.findByText(/Open a match online first/)).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
});

test('voice capture starts only on user action and aborts when its panel unmounts', async () => {
  const start = vi.fn();
  const abort = vi.fn();
  vi.stubGlobal('SpeechRecognition', class {
    start() { start(); }
    abort() { abort(); }
  });
  const view = render(<VoiceQuestion onQuestion={vi.fn()} />);
  expect(start).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Speak question' }));
  expect(start).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'Stop listening' })).toBeVisible();
  view.unmount();
  expect(abort).toHaveBeenCalledTimes(1);
});

test('denied notification permission never creates a subscription', async () => {
  const subscribe = vi.fn();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { serviceWorker: { addEventListener: vi.fn(), removeEventListener: vi.fn() } });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { requestPermission: vi.fn().mockResolvedValue('denied') });
  api.mockResolvedValue({ publicKey: 'test' });
  serviceWorker.mockResolvedValue({ pushManager: { getSubscription: async () => null, subscribe } });
  render(<WicketAlerts matchId="demo" token="fixture" />);
  await userEvent.click(await screen.findByRole('button', { name: 'Enable wicket alerts' }));
  expect(await screen.findByText(/Allow notifications/)).toBeVisible();
  expect(subscribe).not.toHaveBeenCalled();
  expect(api).toHaveBeenCalledTimes(1);
});

test('recovers from an invalid or mismatched browser subscription and 409 account conflict', async () => {
  const oldUnsubscribe = vi.fn().mockResolvedValue(true);
  const reusedUnsubscribe = vi.fn().mockResolvedValue(true);
  const publicKey = 'B'.repeat(87);
  const mismatchSub = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/old',
    options: { applicationServerKey: new Uint8Array(65).fill(9).buffer },
    unsubscribe: oldUnsubscribe,
    toJSON: () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/old', keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) } })
  };
  const conflictSub = {
    endpoint: 'https://wns2-pn1p.notify.windows.com/w/?token=userA',
    unsubscribe: reusedUnsubscribe,
    toJSON: () => ({ endpoint: 'https://wns2-pn1p.notify.windows.com/w/?token=userA', keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) } })
  };
  const freshSub = {
    endpoint: 'https://wns2-pn1p.notify.windows.com/w/?token=userB',
    toJSON: () => ({ endpoint: 'https://wns2-pn1p.notify.windows.com/w/?token=userB', keys: { p256dh: 'A'.repeat(87), auth: 'B'.repeat(22) } })
  };
  let current = mismatchSub;
  const subscribe = vi.fn(async () => {
    current = freshSub;
    return freshSub;
  });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { serviceWorker: { addEventListener: vi.fn(), removeEventListener: vi.fn() } });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { requestPermission: vi.fn().mockResolvedValue('granted') });
  serviceWorker.mockResolvedValue({ pushManager: { getSubscription: async () => current, subscribe } });
  api.mockImplementation(async (path, options) => {
    if (path === '/push/config') return { publicKey };
    if (path.endsWith('/status')) return { subscribed: false, test: null };
    if (path.endsWith('/wicket-alerts') && options.body.endpoint === conflictSub.endpoint) {
      const error = new Error('This subscription cannot be added to the match');
      error.status = 409;
      throw error;
    }
    return { subscribed: true };
  });

  render(<WicketAlerts matchId="demo" token="fixture" />);
  const enable = await screen.findByRole('button', { name: 'Enable wicket alerts' });
  expect(oldUnsubscribe).toHaveBeenCalledTimes(1);
  current = conflictSub;
  await userEvent.click(enable);
  expect(reusedUnsubscribe).toHaveBeenCalledTimes(1);
  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(await screen.findByText('Wicket alerts turned on for this match.')).toBeVisible();
});

test('error boundary catches render failures and lets the user recover', async () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  let fail = true;
  function Flaky() {
    if (fail) throw new Error('boom');
    return <p>Recovered UI</p>;
  }
  try {
    render(<ErrorBoundary><Flaky /></ErrorBoundary>);
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Recovered UI')).toBeVisible();
  } finally {
    spy.mockRestore();
  }
});
