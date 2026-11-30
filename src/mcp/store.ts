import fs from 'node:fs';
import path from 'node:path';
import {
  applyAction,
  chooseHeuristicAction,
  createGame,
  GameAction,
  GameConfig,
  GameState,
  getLegalActions,
} from '../engine';

export interface StoredGameSession {
  gameId: string;
  state: GameState;
  history: GameState[];
  version: number;
  updatedAt: string;
}

interface StoreFileSchema {
  sessions: Record<string, StoredGameSession>;
}

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), '.pax-sessions.json');
const MAX_HISTORY = 50;

export class GameStore {
  public readonly filePath: string;

  constructor(filePath?: string) {
    this.filePath = filePath ?? process.env.PAX_STORE_PATH ?? DEFAULT_STORE_PATH;
  }

  private readStore(): StoreFileSchema {
    try {
      if (!fs.existsSync(this.filePath)) {
        return { sessions: {} };
      }
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as StoreFileSchema;
      if (!parsed || typeof parsed !== 'object' || !parsed.sessions) {
        return { sessions: {} };
      }
      return parsed;
    } catch {
      return { sessions: {} };
    }
  }

  private writeStore(data: StoreFileSchema): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  public getOrCreateSession(
    gameId = 'default',
    defaultConfig: GameConfig = { playerCount: 2, seed: 2026 },
  ): StoredGameSession {
    const store = this.readStore();
    if (store.sessions[gameId]) {
      return store.sessions[gameId];
    }
    const session: StoredGameSession = {
      gameId,
      state: createGame(defaultConfig),
      history: [],
      version: 1,
      updatedAt: new Date().toISOString(),
    };
    store.sessions[gameId] = session;
    this.writeStore(store);
    return session;
  }

  public listSessions(): Omit<StoredGameSession, 'history'>[] {
    const store = this.readStore();
    return Object.values(store.sessions).map(({ history: _h, ...rest }) => rest);
  }

  public createNewSession(gameId: string, config: GameConfig): StoredGameSession {
    const store = this.readStore();
    const prevVersion = store.sessions[gameId]?.version ?? 0;
    const session: StoredGameSession = {
      gameId,
      state: createGame(config),
      history: [],
      version: prevVersion + 1,
      updatedAt: new Date().toISOString(),
    };
    store.sessions[gameId] = session;
    this.writeStore(store);
    return session;
  }

  public setSessionState(
    gameId: string,
    state: GameState,
    pushHistory = true,
  ): StoredGameSession {
    const store = this.readStore();
    const existing = store.sessions[gameId];
    const history = existing ? [...existing.history] : [];
    if (pushHistory && existing) {
      history.push(existing.state);
      if (history.length > MAX_HISTORY) history.shift();
    }
    const session: StoredGameSession = {
      gameId,
      state,
      history,
      version: (existing?.version ?? 0) + 1,
      updatedAt: new Date().toISOString(),
    };
    store.sessions[gameId] = session;
    this.writeStore(store);
    return session;
  }

  public applyActionToSession(
    gameId: string,
    actionOrIndex: GameAction | number,
  ): { session: StoredGameSession; appliedAction: GameAction } {
    const current = this.getOrCreateSession(gameId);
    let action: GameAction;
    if (typeof actionOrIndex === 'number') {
      const legal = getLegalActions(current.state);
      if (actionOrIndex < 0 || actionOrIndex >= legal.length) {
        throw new Error(
          `Invalid actionIndex ${actionOrIndex}; valid indices are 0..${Math.max(0, legal.length - 1)}.`,
        );
      }
      action = legal[actionOrIndex];
    } else {
      action = actionOrIndex;
    }

    const nextState = applyAction(current.state, action);
    const updated = this.setSessionState(gameId, nextState, true);
    return { session: updated, appliedAction: action };
  }

  public undoSession(gameId: string): StoredGameSession {
    const store = this.readStore();
    const existing = store.sessions[gameId];
    if (!existing || existing.history.length === 0) {
      throw new Error(`No undo history available for game "${gameId}".`);
    }
    const history = [...existing.history];
    const prevState = history.pop()!;
    const updated: StoredGameSession = {
      gameId,
      state: prevState,
      history,
      version: existing.version + 1,
      updatedAt: new Date().toISOString(),
    };
    store.sessions[gameId] = updated;
    this.writeStore(store);
    return updated;
  }

  public stepAiSession(
    gameId: string,
    steps = 1,
  ): { session: StoredGameSession; executedActions: GameAction[] } {
    let session = this.getOrCreateSession(gameId);
    const executed: GameAction[] = [];
    const clampedSteps = Math.max(1, Math.min(50, steps));
    for (let i = 0; i < clampedSteps; i++) {
      if (session.state.phase === 'game_over') break;
      const move = chooseHeuristicAction(session.state);
      if (!move) break;
      const res = this.applyActionToSession(gameId, move);
      session = res.session;
      executed.push(res.appliedAction);
    }
    return { session, executedActions: executed };
  }
}
