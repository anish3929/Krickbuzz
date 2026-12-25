import { useState } from 'react';
import { api } from './live';
import './access.css';

export default function AccessPage({ onLogin, expired }) {
  const initialToken = new URLSearchParams(window.location.search).get('reset') || '';
  const [mode, setMode] = useState(initialToken ? 'reset-confirm' : 'login');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const signup = mode === 'signup';
  const resetRequest = mode === 'reset-request';
  const resetConfirm = mode === 'reset-confirm';

  function changeMode(next) {
    if (next === mode) return;
    setMode(next);
    setError('');
    setMessage('');
    setShowPassword(false);
  }

  async function submit(event) {
    event.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
      if (resetRequest) {
        const result = await api('/auth/password-reset/request', { body });
        setMessage(result.message);
      } else if (resetConfirm) {
        const result = await api('/auth/password-reset/confirm', { body });
        setMessage(result.message);
        const url = new URL(window.location.href);
        url.searchParams.delete('reset');
        window.history.replaceState(null, '', url);
        setMode('login');
      } else {
        onLogin(await api(`/auth/${mode}`, { body }));
      }
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const heading = signup ? 'Create your account'
    : resetRequest ? 'Reset your password'
    : resetConfirm ? 'Choose a new password'
    : 'Log in to Krikbuzz';
  const description = signup ? 'Create a fan account to enter the match centre.'
    : resetRequest ? 'Enter your email address to request a password reset link.'
    : resetConfirm ? 'Enter your reset token and a new strong password.'
    : 'Sign in to open the live match centre.';

  return (
    <main className="access-page">
      <div className="access-shell">
        <div className="access-intro">
          <div className="access-brand">
            <span className="access-brand-mark" aria-hidden="true"><i /><i /><i /></span>
            <span>Krikbuzz<span className="access-brand-live"> Live</span></span>
          </div>
          <div className="access-pitch" aria-hidden="true">
            <div className="access-boundary">
              <div className="access-field">
                <div className="access-strip">
                  <span className="access-crease" />
                  <span className="access-crease" />
                  <span className="access-ball" />
                </div>
              </div>
            </div>
          </div>
          <div className="access-intro-copy">
            <p className="access-tagline"><span>Every ball.</span>{' '}<span>One match centre.</span></p>
            <p>Follow the live score, predict the next over, and join the fan chat.</p>
          </div>
        </div>

        <section className="access-panel" aria-labelledby="access-title">
          <div className="access-form-wrap">
            <div className="access-switch" role="group" aria-label="Account action">
              <button type="button" aria-pressed={!signup && !resetRequest && !resetConfirm} disabled={busy} onClick={() => changeMode('login')}>Log in</button>
              <button type="button" aria-pressed={signup} disabled={busy} onClick={() => changeMode('signup')}>Sign up</button>
            </div>
            <h1 id="access-title">{heading}</h1>
            <p className="access-description">{description}</p>
            {expired && <p className="access-message" role="status">Your session expired. Log in to continue.</p>}
            {message && <p className="access-message" role="status">{message}</p>}
            <form className="access-form" onSubmit={submit} aria-busy={busy}>
              {signup && <label>
                Display name
                <input name="name" autoComplete="name" required minLength={2} maxLength={50} placeholder="Your name" />
              </label>}
              {resetConfirm && <label>
                Reset token
                <input name="token" required defaultValue={initialToken} pattern="[a-f0-9]{64}" placeholder="64-character token" />
              </label>}
              {!resetConfirm && <label>
                Email address
                <input name="email" type="email" autoComplete="username" required maxLength={254} placeholder="you@example.com" />
              </label>}
              {!resetRequest && <div className="access-password">
                <label htmlFor="access-password">{resetConfirm ? 'New password' : 'Password'}</label>
                <div className="access-password-input">
                  <input key={mode} id="access-password" name="password" type={showPassword ? 'text' : 'password'}
                    autoComplete={signup || resetConfirm ? 'new-password' : 'current-password'} required
                    minLength={signup || resetConfirm ? 8 : undefined} maxLength={72}
                    aria-describedby={signup || resetConfirm ? 'access-password-hint' : undefined} />
                  <button type="button" onClick={() => setShowPassword(previous => !previous)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}>
                    {showPassword ? 'Hide' : 'Show'}
                  </button>
                </div>
                {(signup || resetConfirm) && <small id="access-password-hint">Use at least 8 characters, including uppercase and lowercase letters, a number, and a special character.</small>}
              </div>}
              {error && <p className="access-error" role="alert">{error}</p>}
              <button className="access-submit" disabled={busy}>
                {busy ? (signup ? 'Creating account…' : resetRequest ? 'Sending request…' : resetConfirm ? 'Updating password…' : 'Logging in…')
                  : signup ? 'Create account' : resetRequest ? 'Send reset link' : resetConfirm ? 'Update password' : 'Log in'}
                {!busy && <span aria-hidden="true">→</span>}
              </button>
            </form>
            {mode === 'login' && <p className="mt-3 text-sm">
              <button type="button" className="underline" onClick={() => changeMode('reset-request')}>Forgot password?</button>
            </p>}
            {resetRequest && <p className="mt-3 text-sm">
              <button type="button" className="underline" onClick={() => changeMode('reset-confirm')}>Have a reset token?</button>
            </p>}
          </div>
        </section>
      </div>
    </main>
  );
}
