import React, { useState } from 'react';
import { AuthUser, EnabledAuthProviders, loginAccount, registerAccount } from './api';

interface AuthScreenProps {
  providers: EnabledAuthProviders;
  initialError?: string | null;
  onAuthenticated: (user: AuthUser) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  providers,
  initialError,
  onAuthenticated,
}) => {
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  const buildRedirectTarget = (): string => {
    const url = new URL(window.location.href);
    url.searchParams.delete('authError');
    return `${url.pathname}${url.search}`;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (tab === 'register') {
        const { user } = await registerAccount({ email, password, displayName });
        onAuthenticated(user);
      } else {
        const { user } = await loginAccount({ email, password });
        onAuthenticated(user);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const redirectTo = encodeURIComponent(buildRedirectTarget());

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="brand" style={{ justifyContent: 'center', marginBottom: 8 }}>
          <h1 style={{ fontSize: 21 }}>Pax Transhumanity</h1>
        </div>
        <p className="auth-subtitle">
          Sign in to play online multiplayer, claim faction seats with secret Hidden Spheres, or
          generate personal MCP API keys for AI agents.
        </p>

        <div className="auth-tabs">
          <button
            type="button"
            className={`auth-tab ${tab === 'login' ? 'active' : ''}`}
            onClick={() => {
              setTab('login');
              setError(null);
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            className={`auth-tab ${tab === 'register' ? 'active' : ''}`}
            onClick={() => {
              setTab('register');
              setError(null);
            }}
          >
            Create Account
          </button>
        </div>

        {error && <div className="auth-error">{error}</div>}

        <form onSubmit={handleSubmit} className="auth-form">
          {tab === 'register' && (
            <label className="auth-field">
              <span>Display Name</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={40}
                placeholder="e.g. Ada Lovelace"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                autoComplete="name"
              />
            </label>
          )}

          <label className="auth-field">
            <span>Email</span>
            <input
              type="email"
              required
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </label>

          <label className="auth-field">
            <span>Password</span>
            <input
              type="password"
              required
              minLength={8}
              maxLength={128}
              placeholder={tab === 'register' ? 'At least 8 characters' : '••••••••'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={tab === 'register' ? 'new-password' : 'current-password'}
            />
          </label>

          <button type="submit" className="btn btn-accent auth-submit" disabled={submitting}>
            {submitting
              ? 'Authenticating...'
              : tab === 'register'
                ? 'Create Account & Enter Arena'
                : 'Sign In'}
          </button>
        </form>

        {(providers.github || providers.google) && (
          <>
            <div className="auth-divider">
              <span>or continue with</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {providers.github && (
                <a
                  className="btn auth-oauth-btn"
                  href={`/api/auth/oauth/github/start?redirectTo=${redirectTo}`}
                >
                  Continue with GitHub
                </a>
              )}
              {providers.google && (
                <a
                  className="btn auth-oauth-btn"
                  href={`/api/auth/oauth/google/start?redirectTo=${redirectTo}`}
                >
                  Continue with Google
                </a>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
