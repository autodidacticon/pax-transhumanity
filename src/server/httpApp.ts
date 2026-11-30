import type { IncomingMessage, ServerResponse } from 'node:http';
import { GameAction, GameConfig, getActingPlayer, PlayerColor } from '../engine';
import { handleMcpHttpRequest } from '../mcp/httpHandler';
import { AuthUser, OAuthProvider, PaxDatabase, StoredGameRoom, ValidationError } from './db';
import {
  buildOAuthAuthorizationUrl,
  exchangeOAuthCodeForProfile,
  getEnabledProviders,
} from './oauth';
import {
  AuthorizationError,
  GameMode,
  GameVisibility,
  getHiddenSphereReadyMap,
  getViewerControlledColors,
  redactStateForViewer,
} from './redaction';

export const SESSION_COOKIE_NAME = 'pax_session';
const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
const MAX_BODY_BYTES = 256 * 1024;

interface RateBucket {
  timestamps: number[];
}

class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, RateBucket>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  public check(key: string): { allowed: boolean; retryAfterSeconds: number } {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);
    const kept = existing ? existing.timestamps.filter((t) => t > cutoff) : [];

    if (kept.length >= this.maxRequests) {
      const oldest = kept[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.buckets.set(key, { timestamps: kept });
      return { allowed: false, retryAfterSeconds };
    }

    kept.push(now);
    this.buckets.set(key, { timestamps: kept });

    if (this.buckets.size > 5000) {
      for (const [k, b] of this.buckets.entries()) {
        if (b.timestamps.every((t) => t <= cutoff)) {
          this.buckets.delete(k);
        }
      }
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function isHttpsRequest(req: IncomingMessage): boolean {
  const xfProto = req.headers['x-forwarded-proto'];
  if (typeof xfProto === 'string' && xfProto.split(',')[0].trim().toLowerCase() === 'https') {
    return true;
  }
  if (process.env.PUBLIC_BASE_URL?.startsWith('https://')) {
    return true;
  }
  return Boolean((req.socket as { encrypted?: boolean }).encrypted);
}

function getRequestBaseUrl(req: IncomingMessage): string {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  }
  const proto = isHttpsRequest(req) ? 'https' : 'http';
  const xfHost = req.headers['x-forwarded-host'];
  const host =
    (typeof xfHost === 'string' ? xfHost.split(',')[0].trim() : undefined) ||
    req.headers.host ||
    '127.0.0.1:3000';
  return `${proto}://${host}`;
}

function getClientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function formatSessionCookie(token: string, req: IncomingMessage): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isHttpsRequest(req) || process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function formatClearSessionCookie(req: IncomingMessage): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttpsRequest(req) || process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  return parts.join('; ');
}

async function readBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new ValidationError('Request body too large.', 413);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ValidationError('Invalid JSON payload.', 400);
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

function assertCsrfSafe(req: IncomingMessage): void {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;

  // Custom non-simple header requires CORS preflight from foreign origins
  if (req.headers['x-pax-requested-with'] === '1') {
    return;
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const expectedHost =
        (typeof req.headers['x-forwarded-host'] === 'string'
          ? req.headers['x-forwarded-host'].split(',')[0].trim()
          : undefined) || req.headers.host;
      if (expectedHost && originHost === expectedHost) {
        return;
      }
    } catch {
      // fall through to reject
    }
    throw new AuthorizationError('Cross-origin state mutation blocked (CSRF check failed).', 403);
  }

  const secFetchSite = req.headers['sec-fetch-site'];
  if (typeof secFetchSite === 'string' && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw new AuthorizationError('Cross-site request blocked (CSRF check failed).', 403);
  }
}

function resolveRequestAuth(
  req: IncomingMessage,
  db: PaxDatabase,
): { user: AuthUser | null; source: 'bearer' | 'cookie' | null; sessionToken?: string } {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    const user = db.authenticateApiKey(token);
    return { user, source: 'bearer' };
  }

  const cookies = parseCookies(req.headers.cookie);
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  if (sessionToken) {
    const user = db.authenticateSession(sessionToken);
    return { user, source: user ? 'cookie' : null, sessionToken };
  }

  return { user: null, source: null };
}

function formatRoomForViewer(room: StoredGameRoom, viewerUser: AuthUser) {
  const redactedState = redactStateForViewer(room.state, {
    seats: room.meta.seats,
    mode: room.meta.mode,
    ownerUserId: room.meta.ownerUserId,
    viewerUserId: viewerUser.id,
  });
  const myColors = Array.from(
    getViewerControlledColors(
      room.state,
      room.meta.seats,
      room.meta.mode,
      room.meta.ownerUserId,
      viewerUser.id,
    ),
  );
  const isOwner = room.meta.ownerUserId === viewerUser.id;
  return {
    gameId: room.meta.gameId,
    meta: {
      ...room.meta,
      // Only expose private room invite codes to owner or seated players
      inviteCode:
        isOwner ||
        room.meta.visibility !== 'private' ||
        myColors.length > 0
          ? room.meta.inviteCode
          : '',
    },
    state: redactedState,
    canUndo: room.meta.canUndo,
    myColors,
    hiddenSphereReady: getHiddenSphereReadyMap(room.state),
  };
}

export interface CreatePaxHttpOptions {
  db?: PaxDatabase;
  trustProxy?: boolean;
  authRateLimitMax?: number;
  authRateLimitWindowMs?: number;
}

export interface PaxHttpController {
  db: PaxDatabase;
  middleware: (req: IncomingMessage, res: ServerResponse, next?: () => void) => void;
  close: () => void;
}

export function createPaxHttpController(options: CreatePaxHttpOptions = {}): PaxHttpController {
  const db = options.db ?? new PaxDatabase();
  const trustProxy = options.trustProxy ?? process.env.TRUST_PROXY !== 'false';
  const authLimiter = new SlidingWindowRateLimiter(
    options.authRateLimitMax ?? 25,
    options.authRateLimitWindowMs ?? 5 * 60 * 1000,
  );

  interface SseClient {
    gameId: string;
    user: AuthUser;
    inviteCode: string | null;
    res: ServerResponse;
  }

  const sseClients = new Set<SseClient>();

  const pushSseSnapshot = (client: SseClient) => {
    try {
      const room = db.getGameRoom(client.gameId);
      if (!room) return;
      db.assertCanViewRoom(room, client.user.id, client.inviteCode);
      const payload = formatRoomForViewer(room, client.user);
      client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      // ignore closed or unauthorized stream
    }
  };

  const unsubscribeDb = db.subscribeGameChanges((changedGameId) => {
    for (const client of sseClients) {
      if (client.gameId === changedGameId) {
        pushSseSnapshot(client);
      }
    }
  });

  const heartbeatTimer = setInterval(() => {
    for (const client of sseClients) {
      try {
        client.res.write(': ping\n\n');
      } catch {
        sseClients.delete(client);
      }
    }
  }, 25_000);
  heartbeatTimer.unref?.();

  const handleAsync = async (
    req: IncomingMessage,
    res: ServerResponse,
    next?: () => void,
  ): Promise<void> => {
    const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = urlObj.pathname;
    const method = (req.method ?? 'GET').toUpperCase();

    // 1. Healthcheck (unauthenticated for Railway / Fly.io / load balancers)
    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, {
        status: 'ok',
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // 2. MCP Streamable HTTP endpoint (requires Bearer API key or authenticated session)
    if (pathname === '/mcp') {
      const auth = resolveRequestAuth(req, db);
      if (auth.source === 'cookie') {
        assertCsrfSafe(req);
      }
      await handleMcpHttpRequest(req, res, db, {
        user: auth.user,
        db,
        requireAuth: true,
      });
      return;
    }

    if (!pathname.startsWith('/api/')) {
      if (next) next();
      else sendJson(res, 404, { error: 'Not found.' });
      return;
    }

    // -------------------------------------------------------------------------
    // AUTH ROUTES
    // -------------------------------------------------------------------------

    if (pathname === '/api/auth/me' && method === 'GET') {
      const auth = resolveRequestAuth(req, db);
      sendJson(res, 200, {
        user: auth.user,
        providers: getEnabledProviders(),
      });
      return;
    }

    if (pathname === '/api/auth/register' && method === 'POST') {
      assertCsrfSafe(req);
      const ip = getClientIp(req, trustProxy);
      const limit = authLimiter.check(`register:${ip}`);
      if (!limit.allowed) {
        sendJson(
          res,
          429,
          { error: 'Too many registration attempts. Please wait before trying again.' },
          { 'Retry-After': String(limit.retryAfterSeconds) },
        );
        return;
      }

      const body = await readBody<{ email?: string; password?: string; displayName?: string }>(req);
      const user = await db.registerUser({
        email: body.email ?? '',
        password: body.password ?? '',
        displayName: body.displayName ?? '',
      });
      const session = db.createSession(user.id, {
        userAgent: req.headers['user-agent'],
        ipAddress: ip,
      });
      sendJson(
        res,
        201,
        { user },
        { 'Set-Cookie': formatSessionCookie(session.token, req) },
      );
      return;
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      assertCsrfSafe(req);
      const ip = getClientIp(req, trustProxy);
      const limit = authLimiter.check(`login:${ip}`);
      if (!limit.allowed) {
        sendJson(
          res,
          429,
          { error: 'Too many sign-in attempts. Please wait before trying again.' },
          { 'Retry-After': String(limit.retryAfterSeconds) },
        );
        return;
      }

      const body = await readBody<{ email?: string; password?: string }>(req);
      const user = await db.authenticatePassword(body.email ?? '', body.password ?? '');
      if (!user) {
        sendJson(res, 401, { error: 'Invalid email or password.' });
        return;
      }

      const session = db.createSession(user.id, {
        userAgent: req.headers['user-agent'],
        ipAddress: ip,
      });
      sendJson(
        res,
        200,
        { user },
        { 'Set-Cookie': formatSessionCookie(session.token, req) },
      );
      return;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      assertCsrfSafe(req);
      const cookies = parseCookies(req.headers.cookie);
      db.revokeSession(cookies[SESSION_COOKIE_NAME]);
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': formatClearSessionCookie(req) },
      );
      return;
    }

    const oauthStartMatch = pathname.match(/^\/api\/auth\/oauth\/(github|google)\/start$/);
    if (oauthStartMatch && method === 'GET') {
      const provider = oauthStartMatch[1] as OAuthProvider;
      const redirectTo = urlObj.searchParams.get('redirectTo') ?? '/';
      const baseUrl = getRequestBaseUrl(req);
      const { state, codeChallenge } = db.createOAuthState({ provider, redirectTo });
      const authUrl = buildOAuthAuthorizationUrl(provider, { baseUrl, state, codeChallenge });
      res.writeHead(302, { Location: authUrl, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    const oauthCallbackMatch = pathname.match(/^\/api\/auth\/oauth\/(github|google)\/callback$/);
    if (oauthCallbackMatch && method === 'GET') {
      const provider = oauthCallbackMatch[1] as OAuthProvider;
      const code = urlObj.searchParams.get('code');
      const state = urlObj.searchParams.get('state');
      const oauthErr = urlObj.searchParams.get('error');

      if (oauthErr || !code || !state) {
        res.writeHead(302, {
          Location: `/?authError=${encodeURIComponent(oauthErr || 'oauth_cancelled')}`,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      const stateData = db.consumeOAuthState(state, provider);
      if (!stateData) {
        res.writeHead(302, {
          Location: '/?authError=invalid_or_expired_oauth_state',
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }

      try {
        const baseUrl = getRequestBaseUrl(req);
        const profile = await exchangeOAuthCodeForProfile(provider, {
          baseUrl,
          code,
          codeVerifier: stateData.codeVerifier,
        });
        const user = db.upsertOAuthUser(profile);
        const session = db.createSession(user.id, {
          userAgent: req.headers['user-agent'],
          ipAddress: getClientIp(req, trustProxy),
        });
        res.writeHead(302, {
          Location: stateData.redirectTo || '/',
          'Set-Cookie': formatSessionCookie(session.token, req),
          'Cache-Control': 'no-store',
        });
        res.end();
      } catch (err) {
        res.writeHead(302, {
          Location: `/?authError=${encodeURIComponent((err as Error).message)}`,
          'Cache-Control': 'no-store',
        });
        res.end();
      }
      return;
    }

    // -------------------------------------------------------------------------
    // ALL SUBSEQUENT /api/* ROUTES REQUIRE AUTHENTICATION
    // -------------------------------------------------------------------------
    const auth = resolveRequestAuth(req, db);
    if (!auth.user) {
      sendJson(res, 401, { error: 'Authentication required. Please sign in.' });
      return;
    }
    if (auth.source === 'cookie') {
      assertCsrfSafe(req);
    }
    const user = auth.user;

    // API Keys Management
    if (pathname === '/api/auth/api-keys' && method === 'GET') {
      sendJson(res, 200, { keys: db.listApiKeys(user.id) });
      return;
    }

    if (pathname === '/api/auth/api-keys' && method === 'POST') {
      const body = await readBody<{ name?: string }>(req);
      const created = db.createApiKey(user.id, body.name ?? 'MCP Client');
      sendJson(res, 201, { key: created });
      return;
    }

    const apiKeyDeleteMatch = pathname.match(/^\/api\/auth\/api-keys\/([a-zA-Z0-9_-]+)$/);
    if (apiKeyDeleteMatch && method === 'DELETE') {
      const revoked = db.revokeApiKey(user.id, apiKeyDeleteMatch[1]);
      if (!revoked) {
        sendJson(res, 404, { error: 'API key not found or already revoked.' });
        return;
      }
      sendJson(res, 200, { revoked: true });
      return;
    }

    // SSE Live Updates (viewer-redacted per SSE connection)
    if (pathname === '/api/events' && method === 'GET') {
      const requestedId = urlObj.searchParams.get('gameId');
      const inviteCode = urlObj.searchParams.get('invite');
      const targetRoom =
        !requestedId || requestedId === 'default'
          ? db.ensureUserDefaultGame(user)
          : db.getGameRoom(requestedId);

      if (!targetRoom) {
        sendJson(res, 404, { error: 'Game room not found.' });
        return;
      }
      db.assertCanViewRoom(targetRoom, user.id, inviteCode);

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const client: SseClient = {
        gameId: targetRoom.meta.gameId,
        user,
        inviteCode,
        res,
      };
      sseClients.add(client);
      req.on('close', () => {
        sseClients.delete(client);
      });
      pushSseSnapshot(client);
      return;
    }

    // Game Lobby & Room Endpoints
    if (pathname === '/api/games' && method === 'GET') {
      const visible = db.listVisibleGames(user.id).map(({ meta, state }) => ({
        gameId: meta.gameId,
        title: meta.title,
        ownerUserId: meta.ownerUserId,
        ownerDisplayName: meta.ownerDisplayName,
        mode: meta.mode,
        visibility: meta.visibility,
        seats: meta.seats,
        version: meta.version,
        phase: state.phase,
        round: state.round,
        playerCount: state.config.playerCount,
        soloMode: state.config.soloMode,
        actingPlayer: getActingPlayer(state),
        updatedAt: meta.updatedAt,
      }));
      sendJson(res, 200, { games: visible });
      return;
    }

    if (pathname === '/api/games' && method === 'POST') {
      const body = await readBody<{
        gameId?: string;
        title?: string;
        config: GameConfig;
        mode?: GameMode;
        visibility?: GameVisibility;
        claimSeatColor?: PlayerColor | null;
      }>(req);

      if (!body.config || ![1, 2, 3, 4].includes(body.config.playerCount)) {
        throw new ValidationError('Valid game config with playerCount 1..4 is required.');
      }

      const room = db.createGameRoom({
        gameId: body.gameId,
        title: body.title,
        ownerUser: user,
        config: body.config,
        mode: body.mode,
        visibility: body.visibility,
        claimSeatColor: body.claimSeatColor,
      });
      sendJson(res, 201, formatRoomForViewer(room, user));
      return;
    }

    const gameGetMatch = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]+)$/);
    if (gameGetMatch && method === 'GET') {
      const rawId = gameGetMatch[1];
      const inviteCode = urlObj.searchParams.get('invite');
      const room =
        rawId === 'default' ? db.ensureUserDefaultGame(user) : db.getGameRoom(rawId);
      if (!room) {
        sendJson(res, 404, { error: `Game "${rawId}" not found.` });
        return;
      }
      db.assertCanViewRoom(room, user.id, inviteCode);
      sendJson(res, 200, formatRoomForViewer(room, user));
      return;
    }

    const gameSeatMatch = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]+)\/seats$/);
    if (gameSeatMatch && method === 'POST') {
      const gameId = gameSeatMatch[1];
      const body = await readBody<{
        color: PlayerColor;
        action: 'claim' | 'leave' | 'set_ai' | 'clear';
        inviteCode?: string | null;
      }>(req);
      const room = db.updateSeat(gameId, user, body);
      sendJson(res, 200, formatRoomForViewer(room, user));
      return;
    }

    const gameActionMatch = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]+)\/action$/);
    if (gameActionMatch && method === 'POST') {
      const gameId = gameActionMatch[1];
      const body = await readBody<{ action?: GameAction; actionIndex?: number }>(req);
      if (body.actionIndex === undefined && !body.action) {
        throw new ValidationError('Provide either action or actionIndex.');
      }
      const target = body.actionIndex !== undefined ? body.actionIndex : body.action!;
      const { room, appliedAction } = db.applyActionToRoom(gameId, target, user);
      sendJson(res, 200, {
        ...formatRoomForViewer(room, user),
        appliedAction,
      });
      return;
    }

    const gameStepAiMatch = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]+)\/step-ai$/);
    if (gameStepAiMatch && method === 'POST') {
      const gameId = gameStepAiMatch[1];
      const body = await readBody<{ steps?: number }>(req);
      const { room, executedActions } = db.stepAiRoom(gameId, body.steps ?? 1, user);
      sendJson(res, 200, {
        ...formatRoomForViewer(room, user),
        executedActions,
      });
      return;
    }

    const gameUndoMatch = pathname.match(/^\/api\/games\/([a-zA-Z0-9_-]+)\/undo$/);
    if (gameUndoMatch && method === 'POST') {
      const gameId = gameUndoMatch[1];
      const room = db.undoRoom(gameId, user);
      sendJson(res, 200, formatRoomForViewer(room, user));
      return;
    }

    sendJson(res, 404, { error: `Unknown API endpoint: ${method} ${pathname}` });
  };

  const middleware = (req: IncomingMessage, res: ServerResponse, next?: () => void) => {
    void handleAsync(req, res, next).catch((err: unknown) => {
      if (res.headersSent) return;
      if (err instanceof ValidationError || err instanceof AuthorizationError) {
        sendJson(res, err.statusCode, { error: err.message });
        return;
      }
      sendJson(res, 400, { error: (err as Error).message || 'Request failed.' });
    });
  };

  return {
    db,
    middleware,
    close: () => {
      clearInterval(heartbeatTimer);
      unsubscribeDb();
      for (const c of sseClients) {
        try {
          c.res.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      db.close();
    },
  };
}
