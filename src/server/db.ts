import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';

const requireNode = createRequire(import.meta.url);
const { DatabaseSync } = requireNode('node:sqlite') as typeof import('node:sqlite');
import {
  applyAction,
  chooseHeuristicAction,
  createGame,
  GameAction,
  GameConfig,
  GameState,
  getLegalActions,
  PlayerColor,
} from '../engine';
import type { StoredGameSession } from '../mcp/store';
import {
  generateApiKey,
  generateId,
  generateInviteCode,
  generatePkcePair,
  generateRandomToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from './crypto';
import {
  assertCanActInGame,
  assertCanStepAiInGame,
  assertCanUndoInGame,
  AuthorizationError,
  GameMode,
  GameRoomMeta,
  GameVisibility,
  SeatAssignment,
  SeatMap,
} from './redaction';

export type OAuthProvider = 'github' | 'google';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreatedApiKey extends ApiKeyRecord {
  plaintext: string;
}

export interface StoredGameRoom {
  meta: GameRoomMeta;
  state: GameState;
  history: GameState[];
}

export class ValidationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = statusCode;
  }
}

const MAX_HISTORY = 50;
const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'data', 'pax.sqlite');
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Precomputed dummy scrypt hash used to equalize timing when email does not exist
let dummyHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword('pax-transhumanity-dummy-timing-equalizer');
  }
  return dummyHashPromise;
}

function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export class PaxDatabase {
  public readonly dbPath: string;
  private readonly db: DatabaseSyncType;
  private readonly listeners = new Set<(gameId: string) => void>();

  constructor(dbPath?: string) {
    this.dbPath = dbPath ?? process.env.PAX_DB_PATH ?? DEFAULT_DB_PATH;
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT,
        avatar_url TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS oauth_accounts (
        provider TEXT NOT NULL,
        provider_user_id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (provider, provider_user_id)
      );

      CREATE TABLE IF NOT EXISTS oauth_states (
        state TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        code_verifier TEXT NOT NULL,
        redirect_to TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        user_agent TEXT,
        ip_address TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS api_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        last_used_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_api_keys_user_id ON api_keys(user_id);

      CREATE TABLE IF NOT EXISTS games (
        game_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        mode TEXT NOT NULL DEFAULT 'multiplayer',
        visibility TEXT NOT NULL DEFAULT 'unlisted',
        invite_code TEXT NOT NULL,
        seats_json TEXT NOT NULL,
        state_json TEXT NOT NULL,
        history_json TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_games_updated_at ON games(updated_at DESC);
    `);
  }

  public close(): void {
    this.db.close();
  }

  public subscribeGameChanges(fn: (gameId: string) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emitGameChanged(gameId: string): void {
    for (const fn of this.listeners) {
      try {
        fn(gameId);
      } catch {
        // ignore listener failure
      }
    }
  }

  // ---------------------------------------------------------------------------
  // USERS & AUTHENTICATION
  // ---------------------------------------------------------------------------

  private rowToUser(row: Record<string, unknown>): AuthUser {
    return {
      id: String(row.id),
      email: String(row.email),
      displayName: String(row.display_name),
      avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
      createdAt: String(row.created_at),
    };
  }

  public getUserById(userId: string): AuthUser | null {
    const row = this.db
      .prepare('SELECT id, email, display_name, avatar_url, created_at FROM users WHERE id = ?')
      .get(userId) as Record<string, unknown> | undefined;
    return row ? this.rowToUser(row) : null;
  }

  public async registerUser(input: {
    email: string;
    password: string;
    displayName: string;
  }): Promise<AuthUser> {
    const email = normalizeEmail(input.email ?? '');
    const displayName = (input.displayName ?? '').trim();
    const password = input.password ?? '';

    if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
      throw new ValidationError('Please enter a valid email address.');
    }
    if (displayName.length < 2 || displayName.length > 40) {
      throw new ValidationError('Display name must be between 2 and 40 characters.');
    }
    if (password.length < 8) {
      throw new ValidationError('Password must be at least 8 characters long.');
    }
    if (password.length > 128) {
      throw new ValidationError('Password must not exceed 128 characters.');
    }

    const existing = this.db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      throw new ValidationError('An account with this email already exists.', 409);
    }

    const passwordHash = await hashPassword(password);
    const now = new Date().toISOString();
    const id = generateId('usr');

    try {
      this.db
        .prepare(
          `INSERT INTO users (id, email, display_name, password_hash, avatar_url, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(id, email, displayName, passwordHash, now, now);
    } catch (err) {
      if ((err as Error).message.includes('UNIQUE')) {
        throw new ValidationError('An account with this email already exists.', 409);
      }
      throw err;
    }

    return {
      id,
      email,
      displayName,
      avatarUrl: null,
      createdAt: now,
    };
  }

  public async authenticatePassword(emailRaw: string, password: string): Promise<AuthUser | null> {
    const email = normalizeEmail(emailRaw ?? '');
    if (!email || !password || password.length > 128) {
      const dummy = await getDummyPasswordHash();
      await verifyPassword(password || 'invalid', dummy);
      return null;
    }

    const row = this.db
      .prepare(
        'SELECT id, email, display_name, password_hash, avatar_url, created_at FROM users WHERE email = ?',
      )
      .get(email) as Record<string, unknown> | undefined;

    if (!row || !row.password_hash) {
      const dummy = await getDummyPasswordHash();
      await verifyPassword(password, dummy);
      return null;
    }

    const valid = await verifyPassword(password, String(row.password_hash));
    if (!valid) return null;

    return this.rowToUser(row);
  }

  public upsertOAuthUser(input: {
    provider: OAuthProvider;
    providerUserId: string;
    email: string;
    displayName: string;
    avatarUrl?: string | null;
  }): AuthUser {
    const email = normalizeEmail(input.email);
    const cleanName = (input.displayName || email.split('@')[0] || 'Player').trim().slice(0, 40);
    const now = new Date().toISOString();

    const linked = this.db
      .prepare(
        `SELECT u.id, u.email, u.display_name, u.avatar_url, u.created_at
         FROM oauth_accounts oa
         JOIN users u ON u.id = oa.user_id
         WHERE oa.provider = ? AND oa.provider_user_id = ?`,
      )
      .get(input.provider, input.providerUserId) as Record<string, unknown> | undefined;

    if (linked) {
      if (input.avatarUrl && !linked.avatar_url) {
        this.db
          .prepare('UPDATE users SET avatar_url = ?, updated_at = ? WHERE id = ?')
          .run(input.avatarUrl, now, String(linked.id));
        linked.avatar_url = input.avatarUrl;
      }
      return this.rowToUser(linked);
    }

    let userRow = this.db
      .prepare('SELECT id, email, display_name, avatar_url, created_at FROM users WHERE email = ?')
      .get(email) as Record<string, unknown> | undefined;

    if (!userRow) {
      const userId = generateId('usr');
      this.db
        .prepare(
          `INSERT INTO users (id, email, display_name, password_hash, avatar_url, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?)`,
        )
        .run(userId, email, cleanName, input.avatarUrl ?? null, now, now);
      userRow = {
        id: userId,
        email,
        display_name: cleanName,
        avatar_url: input.avatarUrl ?? null,
        created_at: now,
      };
    }

    this.db
      .prepare(
        `INSERT OR IGNORE INTO oauth_accounts (provider, provider_user_id, user_id, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(input.provider, input.providerUserId, String(userRow.id), now);

    return this.rowToUser(userRow);
  }

  public createOAuthState(input: {
    provider: OAuthProvider;
    redirectTo?: string;
  }): { state: string; codeChallenge: string } {
    const now = Date.now();
    // Prune expired OAuth states opportunistically
    this.db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(new Date(now).toISOString());

    const state = generateRandomToken(24);
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const redirectTo = input.redirectTo && input.redirectTo.startsWith('/') ? input.redirectTo : '/';
    const expiresAt = new Date(now + 10 * 60 * 1000).toISOString();

    this.db
      .prepare(
        `INSERT INTO oauth_states (state, provider, code_verifier, redirect_to, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(state, input.provider, codeVerifier, redirectTo, expiresAt, new Date(now).toISOString());

    return { state, codeChallenge };
  }

  public consumeOAuthState(
    state: string,
    provider: OAuthProvider,
  ): { codeVerifier: string; redirectTo: string } | null {
    const row = this.db
      .prepare(
        'SELECT code_verifier, redirect_to, expires_at FROM oauth_states WHERE state = ? AND provider = ?',
      )
      .get(state, provider) as Record<string, unknown> | undefined;

    this.db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);

    if (!row) return null;
    if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
      return null;
    }
    return {
      codeVerifier: String(row.code_verifier),
      redirectTo: String(row.redirect_to),
    };
  }

  // ---------------------------------------------------------------------------
  // SESSIONS
  // ---------------------------------------------------------------------------

  public createSession(
    userId: string,
    meta?: { userAgent?: string; ipAddress?: string; ttlDays?: number },
  ): { sessionId: string; token: string; expiresAt: string } {
    const token = generateRandomToken(32);
    const tokenHash = sha256Hex(token);
    const sessionId = generateId('ses');
    const now = Date.now();
    const ttlDays = meta?.ttlDays ?? 30;
    const expiresAt = new Date(now + ttlDays * 24 * 60 * 60 * 1000).toISOString();
    const nowIso = new Date(now).toISOString();

    this.db
      .prepare(
        `INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at, last_seen_at, user_agent, ip_address)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        tokenHash,
        userId,
        expiresAt,
        nowIso,
        nowIso,
        meta?.userAgent?.slice(0, 255) ?? null,
        meta?.ipAddress?.slice(0, 64) ?? null,
      );

    return { sessionId, token, expiresAt };
  }

  public authenticateSession(rawToken: string | undefined | null): AuthUser | null {
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) return null;
    const tokenHash = sha256Hex(rawToken);
    const row = this.db
      .prepare(
        `SELECT s.id AS session_id, s.expires_at, u.id, u.email, u.display_name, u.avatar_url, u.created_at
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash) as Record<string, unknown> | undefined;

    if (!row) return null;
    if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(String(row.session_id));
      return null;
    }

    this.db
      .prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?')
      .run(new Date().toISOString(), String(row.session_id));

    return this.rowToUser(row);
  }

  public revokeSession(rawToken: string | undefined | null): void {
    if (!rawToken) return;
    const tokenHash = sha256Hex(rawToken);
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  // ---------------------------------------------------------------------------
  // MCP API KEYS
  // ---------------------------------------------------------------------------

  public createApiKey(userId: string, nameRaw: string): CreatedApiKey {
    const name = (nameRaw || 'MCP Client').trim().slice(0, 60);
    if (!name) {
      throw new ValidationError('API key name is required.');
    }
    const { plaintext, keyPrefix, keyHash } = generateApiKey();
    const id = generateId('key');
    const createdAt = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO api_keys (id, user_id, name, key_prefix, key_hash, last_used_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
      )
      .run(id, userId, name, keyPrefix, keyHash, createdAt);

    return {
      id,
      name,
      keyPrefix,
      plaintext,
      lastUsedAt: null,
      revokedAt: null,
      createdAt,
    };
  }

  public listApiKeys(userId: string): ApiKeyRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, key_prefix, last_used_at, revoked_at, created_at
         FROM api_keys
         WHERE user_id = ? AND revoked_at IS NULL
         ORDER BY created_at DESC`,
      )
      .all(userId) as Record<string, unknown>[];

    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      keyPrefix: String(r.key_prefix),
      lastUsedAt: r.last_used_at ? String(r.last_used_at) : null,
      revokedAt: r.revoked_at ? String(r.revoked_at) : null,
      createdAt: String(r.created_at),
    }));
  }

  public revokeApiKey(userId: string, keyId: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE api_keys
         SET revoked_at = ?
         WHERE id = ? AND user_id = ? AND revoked_at IS NULL`,
      )
      .run(new Date().toISOString(), keyId, userId);
    return Number(res.changes) > 0;
  }

  public authenticateApiKey(rawKey: string | undefined | null): AuthUser | null {
    if (!rawKey || !rawKey.startsWith('pax_sk_') || rawKey.length > 200) return null;
    const keyHash = sha256Hex(rawKey);
    const row = this.db
      .prepare(
        `SELECT k.id AS key_id, u.id, u.email, u.display_name, u.avatar_url, u.created_at
         FROM api_keys k
         JOIN users u ON u.id = k.user_id
         WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
      )
      .get(keyHash) as Record<string, unknown> | undefined;

    if (!row) return null;
    this.db
      .prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?')
      .run(new Date().toISOString(), String(row.key_id));

    return this.rowToUser(row);
  }

  // ---------------------------------------------------------------------------
  // GAME ROOMS & SEATS
  // ---------------------------------------------------------------------------

  private buildInitialSeats(
    state: GameState,
    ownerUser: AuthUser | null,
    mode: GameMode,
    claimSeatColor?: PlayerColor | null,
  ): SeatMap {
    const seats: SeatMap = {};
    let claimed = false;
    for (const color of state.turnOrder) {
      const p = state.players[color];
      if (!p || p.isBot) continue;

      if (
        ownerUser &&
        !claimed &&
        (claimSeatColor ? color === claimSeatColor : mode === 'multiplayer' || state.config.soloMode)
      ) {
        seats[color] = {
          type: 'human',
          userId: ownerUser.id,
          displayName: ownerUser.displayName,
        };
        claimed = true;
      } else {
        seats[color] = null;
      }
    }
    return seats;
  }

  private rowToGameRoom(row: Record<string, unknown>): StoredGameRoom {
    const history = JSON.parse(String(row.history_json)) as GameState[];
    const state = JSON.parse(String(row.state_json)) as GameState;
    const seats = JSON.parse(String(row.seats_json)) as SeatMap;
    return {
      meta: {
        gameId: String(row.game_id),
        title: String(row.title),
        ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
        ownerDisplayName: row.owner_display_name ? String(row.owner_display_name) : null,
        mode: (String(row.mode) as GameMode) || 'multiplayer',
        visibility: (String(row.visibility) as GameVisibility) || 'unlisted',
        inviteCode: String(row.invite_code),
        seats,
        version: Number(row.version),
        canUndo: history.length > 0,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
      },
      state,
      history,
    };
  }

  public getGameRoom(gameId: string): StoredGameRoom | null {
    const row = this.db
      .prepare(
        `SELECT g.*, u.display_name AS owner_display_name
         FROM games g
         LEFT JOIN users u ON u.id = g.owner_user_id
         WHERE g.game_id = ?`,
      )
      .get(gameId) as Record<string, unknown> | undefined;
    return row ? this.rowToGameRoom(row) : null;
  }

  public createGameRoom(input: {
    gameId?: string;
    title?: string;
    ownerUser: AuthUser | null;
    config: GameConfig;
    mode?: GameMode;
    visibility?: GameVisibility;
    claimSeatColor?: PlayerColor | null;
  }): StoredGameRoom {
    const gameId = (input.gameId?.trim() || generateId('game')).slice(0, 64);
    const existing = this.getGameRoom(gameId);
    if (existing && existing.meta.ownerUserId && existing.meta.ownerUserId !== input.ownerUser?.id) {
      throw new AuthorizationError('Only the room owner can reset this game.', 403);
    }

    const state = createGame(input.config);
    const defaultMode: GameMode = input.config.playerCount === 1 ? 'hotseat' : 'multiplayer';
    const mode: GameMode = input.mode ?? existing?.meta.mode ?? defaultMode;
    const visibility: GameVisibility = input.visibility ?? existing?.meta.visibility ?? 'unlisted';
    const title =
      (input.title?.trim() || existing?.meta.title || `${input.ownerUser?.displayName ?? 'Pax'}'s Table`).slice(
        0,
        80,
      );
    const inviteCode = existing?.meta.inviteCode ?? generateInviteCode();
    const seats = this.buildInitialSeats(state, input.ownerUser, mode, input.claimSeatColor);
    const now = new Date().toISOString();
    const version = (existing?.meta.version ?? 0) + 1;

    this.db
      .prepare(
        `INSERT INTO games (
           game_id, title, owner_user_id, mode, visibility, invite_code,
           seats_json, state_json, history_json, version, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)
         ON CONFLICT(game_id) DO UPDATE SET
           title = excluded.title,
           mode = excluded.mode,
           visibility = excluded.visibility,
           seats_json = excluded.seats_json,
           state_json = excluded.state_json,
           history_json = '[]',
           version = excluded.version,
           updated_at = excluded.updated_at`,
      )
      .run(
        gameId,
        title,
        existing?.meta.ownerUserId ?? input.ownerUser?.id ?? null,
        mode,
        visibility,
        inviteCode,
        JSON.stringify(seats),
        JSON.stringify(state),
        version,
        existing?.meta.createdAt ?? now,
        now,
      );

    this.emitGameChanged(gameId);
    return this.getGameRoom(gameId)!;
  }

  public ensureUserDefaultGame(user: AuthUser): StoredGameRoom {
    const userRooms = this.listVisibleGames(user.id).filter(
      (g) =>
        g.meta.ownerUserId === user.id ||
        Object.values(g.meta.seats).some((s) => s?.type === 'human' && s.userId === user.id),
    );
    if (userRooms.length > 0) {
      return this.getGameRoom(userRooms[0].meta.gameId)!;
    }
    return this.createGameRoom({
      title: `${user.displayName}'s Arena`,
      ownerUser: user,
      config: { playerCount: 2, seed: Math.floor(Math.random() * 1_000_000) },
      mode: 'multiplayer',
      visibility: 'unlisted',
    });
  }

  public listVisibleGames(userId: string | null): Array<{ meta: GameRoomMeta; state: GameState }> {
    const rows = this.db
      .prepare(
        `SELECT g.*, u.display_name AS owner_display_name
         FROM games g
         LEFT JOIN users u ON u.id = g.owner_user_id
         ORDER BY g.updated_at DESC
         LIMIT 100`,
      )
      .all() as Record<string, unknown>[];

    const out: Array<{ meta: GameRoomMeta; state: GameState }> = [];
    for (const r of rows) {
      const room = this.rowToGameRoom(r);
      const isOwner = Boolean(userId && room.meta.ownerUserId === userId);
      const isSeated = Boolean(
        userId &&
          Object.values(room.meta.seats).some((s) => s?.type === 'human' && s.userId === userId),
      );
      if (isOwner || isSeated || room.meta.visibility === 'public') {
        out.push({ meta: room.meta, state: room.state });
      }
    }
    return out;
  }

  public assertCanViewRoom(room: StoredGameRoom, userId: string | null, inviteCode?: string | null): void {
    if (room.meta.visibility === 'public' || room.meta.visibility === 'unlisted') {
      return;
    }
    if (userId && room.meta.ownerUserId === userId) return;
    if (
      userId &&
      Object.values(room.meta.seats).some((s) => s?.type === 'human' && s.userId === userId)
    ) {
      return;
    }
    if (inviteCode && inviteCode === room.meta.inviteCode) {
      return;
    }
    throw new AuthorizationError('Valid invite code required to join this private room.', 403);
  }

  public updateSeat(
    gameId: string,
    actor: AuthUser,
    input: {
      color: PlayerColor;
      action: 'claim' | 'leave' | 'set_ai' | 'clear';
      inviteCode?: string | null;
    },
  ): StoredGameRoom {
    const room = this.getGameRoom(gameId);
    if (!room) {
      throw new ValidationError(`Game "${gameId}" not found.`, 404);
    }
    this.assertCanViewRoom(room, actor.id, input.inviteCode);

    const p = room.state.players[input.color];
    if (!p || p.isBot) {
      throw new ValidationError(`Seat "${input.color}" is not a human seat in this game.`);
    }

    const currentSeat: SeatAssignment = room.meta.seats[input.color] ?? null;
    const isOwner = room.meta.ownerUserId === actor.id;
    const nextSeats: SeatMap = { ...room.meta.seats };

    switch (input.action) {
      case 'claim': {
        if (currentSeat?.type === 'human' && currentSeat.userId !== actor.id) {
          throw new AuthorizationError(
            `Seat "${input.color}" is already claimed by ${currentSeat.displayName}.`,
            409,
          );
        }
        nextSeats[input.color] = {
          type: 'human',
          userId: actor.id,
          displayName: actor.displayName,
        };
        break;
      }
      case 'leave': {
        if (currentSeat?.type === 'human' && currentSeat.userId === actor.id) {
          nextSeats[input.color] = null;
        } else if (isOwner) {
          nextSeats[input.color] = null;
        } else {
          throw new AuthorizationError('You can only leave your own seat.', 403);
        }
        break;
      }
      case 'set_ai': {
        if (!isOwner) {
          throw new AuthorizationError('Only the room host can assign AI seats.', 403);
        }
        nextSeats[input.color] = { type: 'ai' };
        break;
      }
      case 'clear': {
        if (!isOwner) {
          throw new AuthorizationError('Only the room host can clear seats.', 403);
        }
        nextSeats[input.color] = null;
        break;
      }
    }

    const now = new Date().toISOString();
    const nextVersion = room.meta.version + 1;
    this.db
      .prepare('UPDATE games SET seats_json = ?, version = ?, updated_at = ? WHERE game_id = ?')
      .run(JSON.stringify(nextSeats), nextVersion, now, gameId);

    this.emitGameChanged(gameId);
    return this.getGameRoom(gameId)!;
  }

  public applyActionToRoom(
    gameId: string,
    actionOrIndex: GameAction | number,
    actor?: AuthUser | null,
  ): { room: StoredGameRoom; appliedAction: GameAction } {
    const room = this.getGameRoom(gameId);
    if (!room) {
      throw new ValidationError(`Game "${gameId}" not found.`, 404);
    }

    if (actor) {
      assertCanActInGame(room.state, room.meta, actor.id);
    }

    let action: GameAction;
    if (typeof actionOrIndex === 'number') {
      const legal = getLegalActions(room.state);
      if (actionOrIndex < 0 || actionOrIndex >= legal.length) {
        throw new ValidationError(
          `Invalid actionIndex ${actionOrIndex}; valid indices are 0..${Math.max(0, legal.length - 1)}.`,
        );
      }
      action = legal[actionOrIndex];
    } else {
      action = actionOrIndex;
    }

    const nextState = applyAction(room.state, action);
    const nextHistory = [...room.history, room.state].slice(-MAX_HISTORY);
    const now = new Date().toISOString();
    const nextVersion = room.meta.version + 1;

    this.db
      .prepare(
        'UPDATE games SET state_json = ?, history_json = ?, version = ?, updated_at = ? WHERE game_id = ?',
      )
      .run(JSON.stringify(nextState), JSON.stringify(nextHistory), nextVersion, now, gameId);

    this.emitGameChanged(gameId);
    return { room: this.getGameRoom(gameId)!, appliedAction: action };
  }

  public stepAiRoom(
    gameId: string,
    steps = 1,
    actor?: AuthUser | null,
  ): { room: StoredGameRoom; executedActions: GameAction[] } {
    let room = this.getGameRoom(gameId);
    if (!room) {
      throw new ValidationError(`Game "${gameId}" not found.`, 404);
    }

    const executed: GameAction[] = [];
    const clamped = Math.max(1, Math.min(50, steps));
    for (let i = 0; i < clamped; i++) {
      if (room.state.phase === 'game_over') break;
      if (actor) {
        try {
          assertCanStepAiInGame(room.state, room.meta, actor.id);
        } catch (err) {
          if (i === 0) throw err;
          break;
        }
      }
      const move = chooseHeuristicAction(room.state);
      if (!move) break;
      const nextState = applyAction(room.state, move);
      const nextHistory = [...room.history, room.state].slice(-MAX_HISTORY);
      const now = new Date().toISOString();
      const nextVersion = room.meta.version + 1;
      this.db
        .prepare(
          'UPDATE games SET state_json = ?, history_json = ?, version = ?, updated_at = ? WHERE game_id = ?',
        )
        .run(JSON.stringify(nextState), JSON.stringify(nextHistory), nextVersion, now, gameId);
      room = this.getGameRoom(gameId)!;
      executed.push(move);
    }

    if (executed.length > 0) {
      this.emitGameChanged(gameId);
    }
    return { room, executedActions: executed };
  }

  public undoRoom(gameId: string, actor?: AuthUser | null): StoredGameRoom {
    const room = this.getGameRoom(gameId);
    if (!room) {
      throw new ValidationError(`Game "${gameId}" not found.`, 404);
    }
    if (actor) {
      assertCanUndoInGame(room.meta, actor.id);
    }
    if (room.history.length === 0) {
      throw new ValidationError(`No undo history available for game "${gameId}".`);
    }

    const nextHistory = [...room.history];
    const prevState = nextHistory.pop()!;
    const now = new Date().toISOString();
    const nextVersion = room.meta.version + 1;

    this.db
      .prepare(
        'UPDATE games SET state_json = ?, history_json = ?, version = ?, updated_at = ? WHERE game_id = ?',
      )
      .run(JSON.stringify(prevState), JSON.stringify(nextHistory), nextVersion, now, gameId);

    this.emitGameChanged(gameId);
    return this.getGameRoom(gameId)!;
  }

  // ---------------------------------------------------------------------------
  // MCP GameStore ADAPTER METHODS
  // ---------------------------------------------------------------------------

  private toStoredSession(room: StoredGameRoom): StoredGameSession {
    return {
      gameId: room.meta.gameId,
      state: room.state,
      history: room.history,
      version: room.meta.version,
      updatedAt: room.meta.updatedAt,
    };
  }

  public getOrCreateSession(
    gameId = 'default',
    defaultConfig: GameConfig = { playerCount: 2, seed: 2026 },
    actor?: AuthUser | null,
  ): StoredGameSession {
    const existing = this.getGameRoom(gameId);
    if (existing) {
      return this.toStoredSession(existing);
    }
    const created = this.createGameRoom({
      gameId,
      ownerUser: actor ?? null,
      config: defaultConfig,
      mode: actor ? 'multiplayer' : 'hotseat',
      visibility: 'unlisted',
    });
    return this.toStoredSession(created);
  }

  public listSessions(actor?: AuthUser | null): Omit<StoredGameSession, 'history'>[] {
    if (actor) {
      return this.listVisibleGames(actor.id).map((g) => ({
        gameId: g.meta.gameId,
        state: g.state,
        version: g.meta.version,
        updatedAt: g.meta.updatedAt,
      }));
    }
    const rows = this.db
      .prepare('SELECT game_id, state_json, version, updated_at FROM games ORDER BY updated_at DESC LIMIT 100')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      gameId: String(r.game_id),
      state: JSON.parse(String(r.state_json)) as GameState,
      version: Number(r.version),
      updatedAt: String(r.updated_at),
    }));
  }

  public createNewSession(
    gameId: string,
    config: GameConfig,
    actor?: AuthUser | null,
  ): StoredGameSession {
    const room = this.createGameRoom({
      gameId,
      ownerUser: actor ?? null,
      config,
    });
    return this.toStoredSession(room);
  }

  public applyActionToSession(
    gameId: string,
    actionOrIndex: GameAction | number,
    actor?: AuthUser | null,
  ): { session: StoredGameSession; appliedAction: GameAction } {
    this.getOrCreateSession(gameId, undefined, actor);
    const { room, appliedAction } = this.applyActionToRoom(gameId, actionOrIndex, actor);
    return { session: this.toStoredSession(room), appliedAction };
  }

  public undoSession(gameId: string, actor?: AuthUser | null): StoredGameSession {
    const room = this.undoRoom(gameId, actor);
    return this.toStoredSession(room);
  }

  public stepAiSession(
    gameId: string,
    steps = 1,
    actor?: AuthUser | null,
  ): { session: StoredGameSession; executedActions: GameAction[] } {
    this.getOrCreateSession(gameId, undefined, actor);
    const { room, executedActions } = this.stepAiRoom(gameId, steps, actor);
    return { session: this.toStoredSession(room), executedActions };
  }
}
