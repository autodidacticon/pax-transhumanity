import { GameAction, GameConfig, GameState, PlayerColor } from '../engine';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  createdAt: string;
}

export interface EnabledAuthProviders {
  emailPassword: boolean;
  github: boolean;
  google: boolean;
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

export type GameMode = 'multiplayer' | 'hotseat';
export type GameVisibility = 'public' | 'unlisted' | 'private';

export type SeatAssignment =
  | { type: 'human'; userId: string; displayName: string }
  | { type: 'ai' }
  | null;

export type SeatMap = Partial<Record<PlayerColor, SeatAssignment>>;

export interface GameRoomMeta {
  gameId: string;
  title: string;
  ownerUserId: string | null;
  ownerDisplayName: string | null;
  mode: GameMode;
  visibility: GameVisibility;
  inviteCode: string;
  seats: SeatMap;
  version: number;
  canUndo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GameRoomPayload {
  gameId: string;
  meta: GameRoomMeta;
  state: GameState;
  canUndo: boolean;
  myColors: PlayerColor[];
  hiddenSphereReady: Partial<Record<PlayerColor, boolean>>;
}

export interface GameRoomSummary {
  gameId: string;
  title: string;
  ownerUserId: string | null;
  ownerDisplayName: string | null;
  mode: GameMode;
  visibility: GameVisibility;
  seats: SeatMap;
  version: number;
  phase: GameState['phase'];
  round: number;
  playerCount: number;
  soloMode?: boolean;
  actingPlayer: PlayerColor | null;
  updatedAt: string;
}

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Pax-Requested-With': '1',
      ...(init?.headers ?? {}),
    },
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`,
      res.status,
    );
  }
  return data as T;
}

export async function fetchAuthMe(): Promise<{
  user: AuthUser | null;
  providers: EnabledAuthProviders;
}> {
  return apiRequest('/api/auth/me', { method: 'GET' });
}

export async function registerAccount(input: {
  email: string;
  password: string;
  displayName: string;
}): Promise<{ user: AuthUser }> {
  return apiRequest('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function loginAccount(input: {
  email: string;
  password: string;
}): Promise<{ user: AuthUser }> {
  return apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function logoutAccount(): Promise<void> {
  await apiRequest('/api/auth/logout', { method: 'POST' });
}

export async function listApiKeys(): Promise<ApiKeyRecord[]> {
  const res = await apiRequest<{ keys: ApiKeyRecord[] }>('/api/auth/api-keys', { method: 'GET' });
  return res.keys;
}

export async function createApiKey(name: string): Promise<CreatedApiKey> {
  const res = await apiRequest<{ key: CreatedApiKey }>('/api/auth/api-keys', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  return res.key;
}

export async function revokeApiKey(id: string): Promise<void> {
  await apiRequest(`/api/auth/api-keys/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function listGames(): Promise<GameRoomSummary[]> {
  const res = await apiRequest<{ games: GameRoomSummary[] }>('/api/games', { method: 'GET' });
  return res.games;
}

export async function createGameRoomApi(input: {
  title?: string;
  config: GameConfig;
  mode: GameMode;
  visibility: GameVisibility;
}): Promise<GameRoomPayload> {
  return apiRequest('/api/games', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchGameRoom(
  gameId: string,
  inviteCode?: string | null,
): Promise<GameRoomPayload> {
  const qs = inviteCode ? `?invite=${encodeURIComponent(inviteCode)}` : '';
  return apiRequest(`/api/games/${encodeURIComponent(gameId)}${qs}`, { method: 'GET' });
}

export async function updateGameSeat(
  gameId: string,
  input: {
    color: PlayerColor;
    action: 'claim' | 'leave' | 'set_ai' | 'clear';
    inviteCode?: string | null;
  },
): Promise<GameRoomPayload> {
  return apiRequest(`/api/games/${encodeURIComponent(gameId)}/seats`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function postGameAction(
  gameId: string,
  action: GameAction,
): Promise<GameRoomPayload> {
  return apiRequest(`/api/games/${encodeURIComponent(gameId)}/action`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  });
}

export async function postGameStepAi(
  gameId: string,
  steps = 1,
): Promise<GameRoomPayload> {
  return apiRequest(`/api/games/${encodeURIComponent(gameId)}/step-ai`, {
    method: 'POST',
    body: JSON.stringify({ steps }),
  });
}

export async function postGameUndo(gameId: string): Promise<GameRoomPayload> {
  return apiRequest(`/api/games/${encodeURIComponent(gameId)}/undo`, {
    method: 'POST',
  });
}
