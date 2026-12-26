import { useEffect, useState } from 'react';
import { api } from './live';
import { serviceWorker } from './worker';

function decodeKey(key) {
  const encoded = key.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')), char => char.charCodeAt(0));
}

function matchesKey(subscription, publicKey) {
  const current = subscription?.options?.applicationServerKey;
  if (!current) return true;
  try {
    const actual = new Uint8Array(current);
    const expected = decodeKey(publicKey);
    return actual.length === expected.length && actual.every((byte, index) => byte === expected[index]);
  } catch {
    return false;
  }
}

async function subscribeDevice(registration, key) {
  let timer;
  try {
    return await Promise.race([
      registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(key) }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Push registration timed out. Check your connection and try again.')), 15000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export default function WicketAlerts({ matchId, token, onRefresh, onExpired }) {
  const [state, setState] = useState({ loading: true, key: null, subscription: null, subscribed: false });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const supported = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const path = `/matches/${encodeURIComponent(matchId)}/wicket-alerts`;

  useEffect(() => {
    if (!supported || !state.subscribed) return;
    function refresh(event) {
      if (event.data?.type === 'wicket-test-confirmed') setRevision(value => value + 1);
    }
    navigator.serviceWorker?.addEventListener('message', refresh);
    return () => navigator.serviceWorker?.removeEventListener('message', refresh);
  }, [supported, state.subscribed]);

  useEffect(() => {
    if (!supported) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      let publicKey = null;
      let registration = null;
      try {
        ({ publicKey } = await api('/push/config', { signal }));
        registration = publicKey ? await serviceWorker() : null;
      } catch {
        if (!signal.aborted) setState({ loading: false, key: null, subscription: null, subscribed: false });
        return;
      }
      if (!publicKey || !registration) {
        if (!signal.aborted) setState({ loading: false, key: null, subscription: null, subscribed: false });
        return;
      }
      let subscription = await registration.pushManager.getSubscription().catch(() => null);
      if (subscription && !matchesKey(subscription, publicKey)) {
        await subscription.unsubscribe().catch(() => {});
        subscription = null;
      }
      let status = { subscribed: false, test: null };
      if (subscription) {
        try {
          status = await api(`${path}/status`, { body: { endpoint: subscription.endpoint }, token, signal, onRefresh });
        } catch (error) {
          if (signal.aborted || error.name === 'AbortError') return;
          if (error.status === 401) {
            onExpired?.();
            return;
          }
          if ([400, 404, 410].includes(error.status)) {
            await subscription.unsubscribe().catch(() => {});
            subscription = null;
          }
        }
      }
      if (!signal.aborted) setState({
        loading: false, key: publicKey, subscription, registration, subscribed: status.subscribed, test: status.test
      });
    }
    void load();
    return () => controller.abort();
  }, [path, token, supported, revision, onRefresh, onExpired]);

  async function sendTest() {
    setBusy(true);
    setMessage('');
    setState(previous => ({ ...previous, test: null }));
    try {
      await api(`${path}/test`, { body: { endpoint: state.subscription.endpoint }, token, onRefresh });
      setMessage('Test sent. Check your notifications.');
      setRevision(value => value + 1);
    } catch (error) {
      if (error.status === 401) {
        onExpired?.();
        return;
      }
      if ([404, 410].includes(error.status)) {
        await state.subscription.unsubscribe().catch(() => {});
        setState(previous => ({ ...previous, subscribed: false, subscription: null }));
      }
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggle() {
    setBusy(true);
    setMessage('');
    try {
      if (state.subscribed) {
        await api(`${path}/unsubscribe`, { body: { endpoint: state.subscription.endpoint }, token, onRefresh });
        setState(previous => ({ ...previous, subscribed: false, test: null }));
        setMessage('Wicket alerts turned off.');
      } else {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          setMessage('Allow notifications in your browser to receive wicket alerts.');
          return;
        }
        let subscription = state.subscription ?? await state.registration.pushManager.getSubscription();
        if (subscription && !matchesKey(subscription, state.key)) {
          await subscription.unsubscribe().catch(() => {});
          subscription = null;
        }
        const reused = Boolean(subscription);
        if (!subscription) {
          try {
            subscription = await subscribeDevice(state.registration, state.key);
          } catch (error) {
            if (error.name !== 'InvalidStateError') throw error;
            const stale = await state.registration.pushManager.getSubscription().catch(() => null);
            await stale?.unsubscribe().catch(() => {});
            subscription = await subscribeDevice(state.registration, state.key);
          }
        }
        try {
          await api(path, { body: subscription.toJSON(), token, onRefresh });
        } catch (error) {
          if (!reused || ![400, 404, 409, 410].includes(error.status)) throw error;
          await subscription.unsubscribe().catch(() => {});
          subscription = await subscribeDevice(state.registration, state.key);
          await api(path, { body: subscription.toJSON(), token, onRefresh });
        }
        setState(previous => ({ ...previous, subscription, subscribed: true }));
        setMessage('Wicket alerts turned on for this match.');
      }
    } catch (error) {
      if (error.status === 401) {
        onExpired?.();
        return;
      }
      setMessage(error.name === 'NotAllowedError' || error.message?.includes('permission denied')
        ? 'Allow notifications in browser and device settings. Use a regular tab outside private browsing.'
        : error.message || 'Wicket alerts could not be changed.');
    } finally {
      setBusy(false);
    }
  }

  if (!supported) return <p className="text-sm text-white/80">For alerts, use a browser with push support. On iPhone, open Krikbuzz from your Home Screen.</p>;
  if (state.loading) return <p className="text-sm text-white/80">Checking wicket alerts…</p>;
  if (!state.key) return <p className="text-sm text-white/80">Wicket alerts are unavailable.</p>;
  return (
    <div className="space-y-1">
      <button type="button" className="rounded-xl border border-white/25 px-4 py-2" disabled={busy} onClick={toggle}>
        {state.subscribed ? 'Turn off wicket alerts' : busy ? 'Enabling alerts…' : 'Enable wicket alerts'}
      </button>
      {state.subscribed && <button type="button" className="rounded-xl border border-white/25 px-4 py-2"
        disabled={busy} onClick={sendTest}>Send test alert</button>}
      {state.test?.confirmedAt ? <p role="status" className="text-sm">
        Test alert confirmed on this device at {new Date(state.test.confirmedAt).toLocaleTimeString()}.
      </p> : message && <p role="status" className="text-sm">{message}</p>}
    </div>
  );
}
