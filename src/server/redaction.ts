import { GameState, getActingPlayer, PlayerColor } from '../engine';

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

export class AuthorizationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.name = 'AuthorizationError';
    this.statusCode = statusCode;
  }
}

/**
 * Computes which PlayerColors' secrets (Hidden Sphere & candidate cards)
 * a specific viewer user is allowed to see while the game is in progress.
 */
export function getViewerControlledColors(
  state: GameState,
  seats: SeatMap,
  mode: GameMode,
  ownerUserId: string | null,
  viewerUserId: string | null,
): Set<PlayerColor> {
  const allowed = new Set<PlayerColor>();
  if (!viewerUserId) return allowed;

  if (mode === 'hotseat' && ownerUserId === viewerUserId) {
    for (const color of state.turnOrder) {
      if (!state.players[color]?.isBot) {
        allowed.add(color);
      }
    }
    return allowed;
  }

  for (const color of state.turnOrder) {
    const seat = seats[color];
    if (seat?.type === 'human' && seat.userId === viewerUserId) {
      allowed.add(color);
    }
  }
  return allowed;
}

/**
 * Returns a map indicating whether each player has already chosen their Hidden Sphere
 * without revealing WHICH sphere they chose.
 */
export function getHiddenSphereReadyMap(state: GameState): Partial<Record<PlayerColor, boolean>> {
  const out: Partial<Record<PlayerColor, boolean>> = {};
  for (const color of state.turnOrder) {
    const p = state.players[color];
    if (p) {
      out[color] = p.hiddenSphere !== null;
    }
  }
  return out;
}

/**
 * Redacts opponent Hidden Spheres, candidate cards, and face-down decks from a GameState
 * before sending it over REST, SSE, or authenticated MCP.
 * Also overwrites human player display names with seat occupant names when claimed.
 */
export function redactStateForViewer(
  canonicalState: GameState,
  opts: {
    seats: SeatMap;
    mode: GameMode;
    ownerUserId: string | null;
    viewerUserId: string | null;
  },
): GameState {
  const state = structuredClone(canonicalState);
  const viewerColors = getViewerControlledColors(
    state,
    opts.seats,
    opts.mode,
    opts.ownerUserId,
    opts.viewerUserId,
  );

  for (const color of state.turnOrder) {
    const p = state.players[color];
    if (!p) continue;
    const seat = opts.seats[color];
    if (!p.isBot && seat?.type === 'human') {
      const factionBase = p.name.split(' (')[0];
      p.name = `${factionBase} (${seat.displayName})`;
    } else if (!p.isBot && seat?.type === 'ai') {
      const factionBase = p.name.split(' (')[0];
      p.name = `${factionBase} (AI)`;
    }

    if (state.phase !== 'game_over' && !viewerColors.has(color)) {
      p.hiddenSphere = null;
      p.hiddenSphereCardId = null;
      p.hiddenSphereCandidateCards = [];
    }
  }

  if (state.phase !== 'game_over') {
    state.drawDeck = state.drawDeck.map(() => 0);
    if (state.config.soloDifficulty === 'hard') {
      state.exoglobalDeck = state.exoglobalDeck.map(() => 0);
    }
  }

  return state;
}

/**
 * Checks whether `userId` is allowed to submit a player move for the currently acting seat.
 */
export function assertCanActInGame(
  state: GameState,
  meta: { ownerUserId: string | null; mode: GameMode; seats: SeatMap },
  userId: string,
): PlayerColor {
  if (state.phase === 'game_over') {
    throw new AuthorizationError('Game is already over.', 400);
  }
  const acting = getActingPlayer(state);
  if (!acting) {
    throw new AuthorizationError('No acting player right now.', 400);
  }

  const playerObj = state.players[acting];
  if (playerObj?.isBot) {
    // Exoglobal bot is stepped automatically by the engine; allow owner or seated player if triggered
    if (meta.ownerUserId === userId) return acting;
  }

  if (meta.mode === 'hotseat') {
    if (meta.ownerUserId === userId) return acting;
    const seat = meta.seats[acting];
    if (seat?.type === 'human' && seat.userId === userId) return acting;
    throw new AuthorizationError('Only the table owner can act in hotseat mode.', 403);
  }

  const seat = meta.seats[acting] ?? null;
  if (!seat) {
    throw new AuthorizationError(
      `Seat "${acting}" is unclaimed. Claim the seat or set it to AI before making a move.`,
      403,
    );
  }
  if (seat.type === 'ai') {
    const isParticipant =
      meta.ownerUserId === userId ||
      Object.values(meta.seats).some((s) => s?.type === 'human' && s.userId === userId);
    if (!isParticipant) {
      throw new AuthorizationError('Only game participants can advance AI seats.', 403);
    }
    return acting;
  }
  if (seat.userId !== userId) {
    throw new AuthorizationError(
      `It is ${seat.displayName}'s turn (${acting}). You cannot act for their seat.`,
      403,
    );
  }
  return acting;
}

export function assertCanStepAiInGame(
  state: GameState,
  meta: { ownerUserId: string | null; mode: GameMode; seats: SeatMap },
  userId: string,
): void {
  if (state.phase === 'game_over') {
    throw new AuthorizationError('Game is already over.', 400);
  }
  const acting = getActingPlayer(state);
  if (!acting) {
    throw new AuthorizationError('No acting player.', 400);
  }
  if (meta.mode === 'hotseat' && meta.ownerUserId === userId) {
    return;
  }
  const seat = meta.seats[acting] ?? null;
  if (seat?.type === 'ai') {
    const isParticipant =
      meta.ownerUserId === userId ||
      Object.values(meta.seats).some((s) => s?.type === 'human' && s.userId === userId);
    if (!isParticipant) {
      throw new AuthorizationError('Only game participants can step AI seats.', 403);
    }
    return;
  }
  if (seat?.type === 'human' && seat.userId === userId) {
    // Allow a player to delegate a single AI heuristic move for their own seat if they choose
    return;
  }
  throw new AuthorizationError(
    `Cannot run AI step for ${acting}: seat is ${seat ? `claimed by ${seat.displayName}` : 'unclaimed'}.`,
    403,
  );
}

export function assertCanUndoInGame(
  meta: { ownerUserId: string | null; mode: GameMode; seats: SeatMap },
  userId: string,
): void {
  if (meta.ownerUserId === userId) return;
  const humanUsers = new Set(
    Object.values(meta.seats)
      .filter((s): s is { type: 'human'; userId: string; displayName: string } => s?.type === 'human')
      .map((s) => s.userId),
  );
  if (humanUsers.size === 1 && humanUsers.has(userId)) return;
  throw new AuthorizationError('Only the room host can undo actions in multiplayer games.', 403);
}
