import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  CARD_BY_ID,
  CARDS,
  describeAction,
  formatGameStateMarkdown,
  GameAction,
  GameConfig,
  GameState,
  getActingPlayer,
  getLegalActions,
  INFRASTRUCTURES,
  PlayerColor,
  PROBLEM_CHITS,
  REGIMES,
  SPHERE_ORDER,
  SphereId,
} from '../engine';
import type { AuthUser, PaxDatabase } from '../server/db';
import { redactStateForViewer } from '../server/redaction';
import { GameStore, StoredGameSession } from './store';

const playerColorEnum = z.enum(['blue', 'black', 'pink', 'red']);
const sphereEnum = z.enum(['first_world', 'developing_world', 'cloud', 'space']);
const disciplineEnum = z.enum(['transbiology', 'group_dynamics', 'computing', 'assembly']);

export interface PaxMcpStore {
  getOrCreateSession(
    gameId?: string,
    defaultConfig?: GameConfig,
    actor?: AuthUser | null,
  ): StoredGameSession;
  listSessions(actor?: AuthUser | null): Omit<StoredGameSession, 'history'>[];
  createNewSession(gameId: string, config: GameConfig, actor?: AuthUser | null): StoredGameSession;
  applyActionToSession(
    gameId: string,
    actionOrIndex: GameAction | number,
    actor?: AuthUser | null,
  ): { session: StoredGameSession; appliedAction: GameAction };
  undoSession(gameId: string, actor?: AuthUser | null): StoredGameSession;
  stepAiSession(
    gameId: string,
    steps?: number,
    actor?: AuthUser | null,
  ): { session: StoredGameSession; executedActions: GameAction[] };
}

export interface McpAuthContext {
  user?: AuthUser | null;
  db?: PaxDatabase;
  enforceSeatAuth?: boolean;
}

/**
 * Builds an MCP Server exposing the complete Pax Transhumanity rules engine,
 * component reference database, and live shared game session store.
 * When `authContext.enforceSeatAuth` is enabled (deployed HTTP `/mcp`), enforces
 * per-user room visibility, seat turn ownership, and opponent secret redaction.
 */
export function createPaxMcpServer(
  store: PaxMcpStore = new GameStore(),
  authContext?: McpAuthContext,
): McpServer {
  const server = new McpServer({
    name: 'pax-transhumanity',
    version: '1.0.0',
  });

  const actor = authContext?.enforceSeatAuth ? (authContext.user ?? null) : undefined;
  const db = authContext?.db;

  const resolveDefaultGameId = (requested?: string): string => {
    if (requested && requested !== 'default') return requested;
    if (authContext?.enforceSeatAuth && authContext.user && db) {
      if (!requested) {
        return db.ensureUserDefaultGame(authContext.user).meta.gameId;
      }
      const existingDefault = db.getGameRoom('default');
      if (!existingDefault) {
        return db.ensureUserDefaultGame(authContext.user).meta.gameId;
      }
    }
    return requested ?? 'default';
  };

  const getViewerSafeState = (
    gameId: string,
    rawState: GameState,
    opts?: { viewerPlayer?: PlayerColor; hideSecrets?: boolean },
  ): GameState => {
    if (authContext?.enforceSeatAuth && db) {
      const room = db.getGameRoom(gameId);
      if (room) {
        db.assertCanViewRoom(room, authContext.user?.id ?? null);
        return redactStateForViewer(room.state, {
          seats: room.meta.seats,
          mode: room.meta.mode,
          ownerUserId: room.meta.ownerUserId,
          viewerUserId: authContext.user?.id ?? null,
        });
      }
    }

    const sanitizedState = structuredClone(rawState);
    if (opts?.hideSecrets) {
      for (const c of sanitizedState.turnOrder) {
        if (c !== opts.viewerPlayer && sanitizedState.phase !== 'game_over') {
          const p = sanitizedState.players[c];
          if (p) {
            p.hiddenSphere = null;
            p.hiddenSphereCardId = null;
            p.hiddenSphereCandidateCards = [];
          }
        }
      }
      sanitizedState.drawDeck = sanitizedState.drawDeck.map(() => -1);
      if (sanitizedState.config.soloDifficulty === 'hard') {
        sanitizedState.exoglobalDeck = sanitizedState.exoglobalDeck.map(() => -1);
      }
    }
    return sanitizedState;
  };

  // ---------------------------------------------------------------------------
  // RESOURCES
  // ---------------------------------------------------------------------------
  server.resource(
    'default-game-state',
    'pax://games/default/state',
    { description: 'Live JSON state of the default Pax Transhumanity game session' },
    async (uri) => {
      const gid = resolveDefaultGameId();
      const session = store.getOrCreateSession(gid, undefined, actor);
      const safeState = getViewerSafeState(gid, session.state);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(safeState, null, 2),
          },
        ],
      };
    },
  );

  server.resource(
    'cards-manifest',
    'pax://reference/cards',
    { description: 'Complete 116-card manifest (111 Ideas, 4 Tipping Points, 1 Plurality)' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(CARDS, null, 2),
        },
      ],
    }),
  );

  server.resource(
    'infrastructures-manifest',
    'pax://reference/infrastructures',
    { description: 'All 4 Sphere Infrastructure placards (Barriers, Utilities, and Work arrows)' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(INFRASTRUCTURES, null, 2),
        },
      ],
    }),
  );

  server.resource(
    'regimes-and-problems',
    'pax://reference/regimes-and-problems',
    { description: 'All 6 Regimes and 19 Problem Chits' },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify({ regimes: REGIMES, problems: PROBLEM_CHITS }, null, 2),
        },
      ],
    }),
  );

  // ---------------------------------------------------------------------------
  // TOOLS
  // ---------------------------------------------------------------------------

  // 1. Get State
  server.tool(
    'pax_get_state',
    'Read the current Pax Transhumanity game board state, player finances, patents, splay, market columns, infrastructure, and recent action log.',
    {
      gameId: z.string().optional().describe('Session ID (defaults to your active game or "default")'),
      viewerPlayer: playerColorEnum
        .optional()
        .describe('Optional player perspective when hiding opponent Hidden Spheres'),
      hideSecrets: z
        .boolean()
        .optional()
        .describe('If true, redact unrevealed Hidden Spheres of other players'),
      includeRawState: z
        .boolean()
        .optional()
        .describe('Include full raw GameState JSON in structuredContent (default true)'),
    },
    async ({ gameId, viewerPlayer, hideSecrets = false, includeRawState = true }) => {
      const resolvedId = resolveDefaultGameId(gameId);
      const session = store.getOrCreateSession(resolvedId, undefined, actor);
      const safeState = getViewerSafeState(resolvedId, session.state, {
        viewerPlayer: viewerPlayer as PlayerColor | undefined,
        hideSecrets,
      });

      const md = formatGameStateMarkdown(safeState, {
        viewerPlayer: viewerPlayer as PlayerColor | undefined,
        hideSecrets: authContext?.enforceSeatAuth ? false : hideSecrets,
      });

      return {
        content: [{ type: 'text', text: md }],
        structuredContent: {
          gameId: session.gameId,
          version: session.version,
          actingPlayer: getActingPlayer(safeState),
          phase: safeState.phase,
          round: safeState.round,
          actionsRemaining: safeState.actionsRemaining,
          ...(includeRawState ? { state: safeState } : {}),
        },
      };
    },
  );

  // 2. Get Legal Actions
  server.tool(
    'pax_get_legal_actions',
    'Enumerate all legal actions currently available to the acting player, each with an actionIndex you can pass directly to pax_apply_action.',
    {
      gameId: z.string().optional().describe('Session ID (defaults to your active game or "default")'),
      actionTypeFilter: z
        .string()
        .optional()
        .describe('Optional filter by action.type (e.g. "syndicate", "commercialize", "hire", "research")'),
    },
    async ({ gameId, actionTypeFilter }) => {
      const resolvedId = resolveDefaultGameId(gameId);
      const session = store.getOrCreateSession(resolvedId, undefined, actor);
      const safeState = getViewerSafeState(resolvedId, session.state);
      const allLegal = getLegalActions(safeState);
      const indexed = allLegal
        .map((action, index) => ({
          actionIndex: index,
          type: action.type,
          description: describeAction(safeState, action),
          action,
        }))
        .filter((item) => !actionTypeFilter || item.type === actionTypeFilter);

      const acting = getActingPlayer(safeState);
      const header = `Acting Player: ${acting ?? 'None'} | Phase: ${safeState.phase} | Showing ${indexed.length} of ${allLegal.length} legal action(s):`;
      const lines = indexed.map((i) => `[${i.actionIndex}] (${i.type}) ${i.description}`);

      return {
        content: [{ type: 'text', text: [header, ...lines].join('\n') }],
        structuredContent: {
          gameId: resolvedId,
          version: session.version,
          actingPlayer: acting,
          totalLegalActions: allLegal.length,
          actions: indexed,
        },
      };
    },
  );

  // 3. Apply Action
  server.tool(
    'pax_apply_action',
    'Execute a legal move in Pax Transhumanity either by actionIndex (from pax_get_legal_actions) or by passing a full GameAction object (e.g. for custom fundraise divestments, patent sales, or finance install levels). Automatically syncs with the live browser UI.',
    {
      gameId: z.string().optional().describe('Session ID (defaults to your active game or "default")'),
      actionIndex: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe('Index from pax_get_legal_actions'),
      action: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Full GameAction JSON object (used if actionIndex is omitted)'),
    },
    async ({ gameId, actionIndex, action }) => {
      if (actionIndex === undefined && !action) {
        return {
          isError: true,
          content: [
            { type: 'text', text: 'Provide either actionIndex (number) or action (GameAction object).' },
          ],
        };
      }

      try {
        const resolvedId = resolveDefaultGameId(gameId);
        const beforeSession = store.getOrCreateSession(resolvedId, undefined, actor);
        const beforeSafe = getViewerSafeState(resolvedId, beforeSession.state);
        const moveDescBefore =
          actionIndex !== undefined
            ? (() => {
                const legal = getLegalActions(beforeSafe);
                return legal[actionIndex]
                  ? describeAction(beforeSafe, legal[actionIndex])
                  : `Index ${actionIndex}`;
              })()
            : JSON.stringify(action);

        const { session, appliedAction } = store.applyActionToSession(
          resolvedId,
          actionIndex !== undefined ? actionIndex : (action as unknown as GameAction),
          actor,
        );

        const nextSafe = getViewerSafeState(resolvedId, session.state);
        const nextLegal = getLegalActions(nextSafe).map((a, idx) => ({
          actionIndex: idx,
          type: a.type,
          description: describeAction(nextSafe, a),
        }));

        const summary = [
          `Executed: ${moveDescBefore}`,
          '',
          formatGameStateMarkdown(nextSafe),
          '',
          `## Next Legal Actions (${nextLegal.length})`,
          ...nextLegal.slice(0, 35).map((a) => `[${a.actionIndex}] ${a.description}`),
          ...(nextLegal.length > 35 ? [`...and ${nextLegal.length - 35} more.`] : []),
        ].join('\n');

        return {
          content: [{ type: 'text', text: summary }],
          structuredContent: {
            gameId: session.gameId,
            version: session.version,
            appliedAction,
            actingPlayer: getActingPlayer(nextSafe),
            phase: nextSafe.phase,
            round: nextSafe.round,
            actionsRemaining: nextSafe.actionsRemaining,
            nextLegalActionsCount: nextLegal.length,
            nextLegalActionsPreview: nextLegal.slice(0, 35),
            outcome: nextSafe.outcome,
          },
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Action failed: ${(err as Error).message}` }],
        };
      }
    },
  );

  // 4. New Game
  server.tool(
    'pax_new_game',
    'Start a new Pax Transhumanity game (1P Solo Exoglobal Easy/Hard, or 2-4P Standard / Beginner / Short variants).',
    {
      gameId: z.string().optional().describe('Session ID (optional; creates or resets the named game)'),
      playerCount: z.number().int().min(1).max(4).describe('1 for Solo Exoglobal, or 2, 3, 4 players'),
      humanColor: playerColorEnum.optional().describe('Human faction color in 1P Solo mode'),
      soloDifficulty: z.enum(['easy', 'hard']).optional().describe('Solo difficulty (easy=3 bots faceup, hard=2 bots facedown)'),
      beginnerVariant: z.boolean().optional().describe('Beginner variant (C8)'),
      shortGameVariant: z.boolean().optional().describe('Short Game variant (C9)'),
      seed: z.number().int().optional().describe('Deterministic RNG seed'),
      autoPickHiddenSpheres: z
        .boolean()
        .optional()
        .describe('Automatically assign Hidden Spheres so Round 1 starts immediately'),
    },
    async ({
      gameId,
      playerCount,
      humanColor,
      soloDifficulty,
      beginnerVariant,
      shortGameVariant,
      seed,
      autoPickHiddenSpheres,
    }) => {
      try {
        const resolvedId = resolveDefaultGameId(gameId);
        const session = store.createNewSession(
          resolvedId,
          {
            playerCount: playerCount as 1 | 2 | 3 | 4,
            humanColor: humanColor as PlayerColor | undefined,
            soloDifficulty,
            beginnerVariant,
            shortGameVariant,
            seed: seed ?? Math.floor(Math.random() * 1_000_000),
            autoPickHiddenSpheres,
          },
          actor,
        );
        const safeState = getViewerSafeState(session.gameId, session.state);

        return {
          content: [{ type: 'text', text: formatGameStateMarkdown(safeState) }],
          structuredContent: {
            gameId: session.gameId,
            version: session.version,
            actingPlayer: getActingPlayer(safeState),
            phase: safeState.phase,
            state: safeState,
          },
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: (err as Error).message }],
        };
      }
    },
  );

  // 5. Step AI
  server.tool(
    'pax_step_ai',
    'Advance the game by executing 1 or more heuristic AI moves for the currently acting player(s).',
    {
      gameId: z.string().optional().describe('Session ID (defaults to your active game or "default")'),
      steps: z.number().int().min(1).max(50).optional().describe('Number of AI steps to execute (default 1)'),
    },
    async ({ gameId, steps = 1 }) => {
      try {
        const resolvedId = resolveDefaultGameId(gameId);
        const { session, executedActions } = store.stepAiSession(resolvedId, steps, actor);
        const safeState = getViewerSafeState(resolvedId, session.state);
        return {
          content: [
            {
              type: 'text',
              text: `Executed ${executedActions.length} AI step(s).\n\n${formatGameStateMarkdown(safeState)}`,
            },
          ],
          structuredContent: {
            gameId: session.gameId,
            version: session.version,
            executedCount: executedActions.length,
            executedActions,
            actingPlayer: getActingPlayer(safeState),
            phase: safeState.phase,
            outcome: safeState.outcome,
          },
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: (err as Error).message }],
        };
      }
    },
  );

  // 6. Undo
  server.tool(
    'pax_undo',
    'Undo the most recent action in the specified game session.',
    {
      gameId: z.string().optional().describe('Session ID (defaults to your active game or "default")'),
    },
    async ({ gameId }) => {
      try {
        const resolvedId = resolveDefaultGameId(gameId);
        const session = store.undoSession(resolvedId, actor);
        const safeState = getViewerSafeState(resolvedId, session.state);
        return {
          content: [
            { type: 'text', text: `Reverted last action.\n\n${formatGameStateMarkdown(safeState)}` },
          ],
          structuredContent: {
            gameId: session.gameId,
            version: session.version,
            actingPlayer: getActingPlayer(safeState),
            phase: safeState.phase,
          },
        };
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: (err as Error).message }],
        };
      }
    },
  );

  // 7. List Games
  server.tool(
    'pax_list_games',
    'List all active or saved Pax Transhumanity game sessions visible to you.',
    {},
    async () => {
      const sessions = store.listSessions(actor).map((s) => {
        const room = db?.getGameRoom(s.gameId);
        const mySeats =
          room && authContext?.user
            ? Object.entries(room.meta.seats)
                .filter(([, seat]) => seat?.type === 'human' && seat.userId === authContext.user!.id)
                .map(([color]) => color)
            : undefined;
        return {
          gameId: s.gameId,
          ...(room ? { title: room.meta.title, mode: room.meta.mode } : {}),
          ...(mySeats ? { mySeats } : {}),
          version: s.version,
          updatedAt: s.updatedAt,
          phase: s.state.phase,
          round: s.state.round,
          actingPlayer: getActingPlayer(s.state),
          playerCount: s.state.config.playerCount,
          soloMode: s.state.config.soloMode,
        };
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(sessions, null, 2) }],
        structuredContent: { sessions },
      };
    },
  );

  // 8. Lookup Card
  server.tool(
    'pax_lookup_card',
    'Look up card rules, disciplines, heat, surge, impacts, and abilities across all 116 cards.',
    {
      cardId: z.number().int().min(1).max(116).optional().describe('Exact card number (1..116)'),
      query: z.string().optional().describe('Case-insensitive search in card name or ability text'),
      discipline: disciplineEnum.optional().describe('Filter cards containing this Discipline'),
      onlyWithAbilities: z.boolean().optional().describe('Only return cards that grant an Ability'),
    },
    async ({ cardId, query, discipline, onlyWithAbilities }) => {
      let matches = CARDS;
      if (cardId !== undefined) {
        const c = CARD_BY_ID[cardId];
        matches = c ? [c] : [];
      } else {
        if (query) {
          const q = query.toLowerCase();
          matches = matches.filter(
            (c) =>
              c.name.toLowerCase().includes(q) ||
              c.code.toLowerCase().includes(q) ||
              c.ability?.title.toLowerCase().includes(q) ||
              c.ability?.text.toLowerCase().includes(q),
          );
        }
        if (discipline) {
          matches = matches.filter(
            (c) => c.leftDiscipline === discipline || c.rightDiscipline === discipline,
          );
        }
        if (onlyWithAbilities) {
          matches = matches.filter((c) => Boolean(c.ability));
        }
      }

      const limited = matches.slice(0, 30);
      return {
        content: [{ type: 'text', text: JSON.stringify(limited, null, 2) }],
        structuredContent: {
          totalMatches: matches.length,
          cards: limited,
        },
      };
    },
  );

  // 9. Lookup Rules Reference (Infrastructure, Regimes, Problems)
  server.tool(
    'pax_lookup_reference',
    'Inspect Sphere Infrastructure node/arrow topologies, Regimes, or Problem chits.',
    {
      sphere: sphereEnum.optional().describe('Inspect a specific Sphere Infrastructure placard'),
    },
    async ({ sphere }) => {
      const infra = sphere
        ? { [sphere]: INFRASTRUCTURES[sphere as SphereId] }
        : Object.fromEntries(SPHERE_ORDER.map((s) => [s, INFRASTRUCTURES[s]]));
      const data = {
        infrastructures: infra,
        regimes: REGIMES,
        problems: PROBLEM_CHITS,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
        structuredContent: data,
      };
    },
  );

  return server;
}
