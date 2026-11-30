import { OAuthProvider, ValidationError } from './db';

export interface EnabledAuthProviders {
  emailPassword: true;
  github: boolean;
  google: boolean;
}

export interface OAuthProfile {
  provider: OAuthProvider;
  providerUserId: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
}

export function getEnabledProviders(): EnabledAuthProviders {
  return {
    emailPassword: true,
    github: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET),
    google: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  };
}

export function buildOAuthCallbackUrl(baseUrl: string, provider: OAuthProvider): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/auth/oauth/${provider}/callback`;
}

export function buildOAuthAuthorizationUrl(
  provider: OAuthProvider,
  opts: { baseUrl: string; state: string; codeChallenge: string },
): string {
  const redirectUri = buildOAuthCallbackUrl(opts.baseUrl, provider);

  if (provider === 'github') {
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) throw new ValidationError('GitHub OAuth is not configured on this server.', 501);
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', 'read:user user:email');
    url.searchParams.set('state', opts.state);
    url.searchParams.set('code_challenge', opts.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  if (provider === 'google') {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new ValidationError('Google OAuth is not configured on this server.', 501);
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'openid email profile');
    url.searchParams.set('state', opts.state);
    url.searchParams.set('code_challenge', opts.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  throw new ValidationError(`Unsupported OAuth provider "${String(provider)}".`);
}

export async function exchangeOAuthCodeForProfile(
  provider: OAuthProvider,
  opts: { baseUrl: string; code: string; codeVerifier: string },
): Promise<OAuthProfile> {
  const redirectUri = buildOAuthCallbackUrl(opts.baseUrl, provider);

  if (provider === 'github') {
    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new ValidationError('GitHub OAuth is not configured on this server.', 501);
    }

    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code: opts.code,
        redirect_uri: redirectUri,
        code_verifier: opts.codeVerifier,
      }),
    });

    const tokenJson = (await tokenRes.json()) as { access_token?: string; error_description?: string };
    if (!tokenRes.ok || !tokenJson.access_token) {
      throw new ValidationError(
        tokenJson.error_description || 'Failed to exchange GitHub authorization code.',
        401,
      );
    }

    const ghHeaders = {
      Authorization: `Bearer ${tokenJson.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'pax-transhumanity-server',
    };

    const [userRes, emailsRes] = await Promise.all([
      fetch('https://api.github.com/user', { headers: ghHeaders }),
      fetch('https://api.github.com/user/emails', { headers: ghHeaders }),
    ]);

    if (!userRes.ok) {
      throw new ValidationError('Failed to fetch GitHub user profile.', 401);
    }
    const ghUser = (await userRes.json()) as {
      id: number;
      login: string;
      name?: string | null;
      avatar_url?: string | null;
      email?: string | null;
    };

    let verifiedEmail: string | null = null;
    if (emailsRes.ok) {
      const emails = (await emailsRes.json()) as Array<{
        email: string;
        primary: boolean;
        verified: boolean;
      }>;
      const primary = emails.find((e) => e.verified && e.primary) ?? emails.find((e) => e.verified);
      if (primary) verifiedEmail = primary.email;
    }

    if (!verifiedEmail) {
      throw new ValidationError('No verified email address found on GitHub account.', 401);
    }

    return {
      provider: 'github',
      providerUserId: String(ghUser.id),
      email: verifiedEmail,
      displayName: ghUser.name || ghUser.login,
      avatarUrl: ghUser.avatar_url ?? null,
    };
  }

  if (provider === 'google') {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      throw new ValidationError('Google OAuth is not configured on this server.', 501);
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        code: opts.code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: opts.codeVerifier,
      }),
    });

    const tokenJson = (await tokenRes.json()) as { access_token?: string; error_description?: string };
    if (!tokenRes.ok || !tokenJson.access_token) {
      throw new ValidationError(
        tokenJson.error_description || 'Failed to exchange Google authorization code.',
        401,
      );
    }

    const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    if (!infoRes.ok) {
      throw new ValidationError('Failed to fetch Google user profile.', 401);
    }
    const profile = (await infoRes.json()) as {
      sub: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
    };

    if (!profile.email || !profile.email_verified) {
      throw new ValidationError('Google account does not have a verified email address.', 401);
    }

    return {
      provider: 'google',
      providerUserId: profile.sub,
      email: profile.email,
      displayName: profile.name || profile.email.split('@')[0],
      avatarUrl: profile.picture ?? null,
    };
  }

  throw new ValidationError(`Unsupported OAuth provider "${String(provider)}".`);
}
