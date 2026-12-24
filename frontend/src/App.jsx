import { useEffect, useState } from 'react';
import AccessPage from './AccessPage';
import MatchCentre from './MatchCentre';
import OfflineScorecard from './OfflineScorecard';
import { serviceWorker } from './worker';
import { api, refreshSession } from './live';

export default function App() {
  const [session, setSession] = useState(null);
  const [expired, setExpired] = useState(false);
  const [checking, setChecking] = useState(true);
  const [logoutError, setLogoutError] = useState('');
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    try {
      window.localStorage.removeItem('token');
      window.localStorage.removeItem('user');
    } catch {
      // Sessions are held in memory even when browser storage is blocked.
    }

    const sync = () => {
      const url = new URL(window.location.href);
      if (navigator.onLine && url.searchParams.has('offline')) {
        url.searchParams.delete('offline');
        window.history.replaceState(null, '', url);
      }
      setOnline(navigator.onLine);
    };
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    void serviceWorker().catch(() => {});
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  useEffect(() => {
    if (!checking || !online) return;
    let active = true;
    refreshSession().then(data => { if (active) setSession(data); })
      .catch(() => {}).finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [checking, online]);

  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => {
      refreshSession().then(setSession).catch(error => {
        if (error.status === 401) {
          setSession(null);
          setExpired(true);
        }
      });
    }, 50 * 60_000);
    return () => clearTimeout(timer);
  }, [session]);

  async function logout() {
    try {
      await api('/auth/logout', { body: {} });
      setSession(null);
      setLogoutError('');
    } catch {
      setLogoutError('Logout could not be confirmed. Please retry.');
    }
  }

  if (!online || new URLSearchParams(window.location.search).get('offline') === '1') return <OfflineScorecard online={online} />;
  if (checking) return <p role="status" className="access-page">Checking session…</p>;
  if (!session) {
    return <AccessPage expired={expired} onLogin={data => { setSession(data); setExpired(false); }} />;
  }
  return <MatchCentre session={session} onLogout={logout} logoutError={logoutError} onRefresh={setSession}
    onExpired={() => { setSession(null); setExpired(true); }} />;
}
