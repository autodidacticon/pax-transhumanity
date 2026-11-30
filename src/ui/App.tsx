import React, { useEffect, useMemo, useState } from 'react';
import {
  ALL_DISCIPLINES,
  applyAction,
  AtomicImpact,
  CARD_BY_ID,
  canPlayerUseSplayCardForPair,
  chooseHeuristicAction,
  createGame,
  Discipline,
  GameAction,
  GameConfig,
  GameState,
  getActingPlayer,
  getActiveAbilities,
  getLegalActions,
  getPatentValue,
  getPlayer,
  INFRASTRUCTURES,
  PlayerColor,
  PROBLEM_BY_ID,
  PROBLEM_CHITS,
  REGIMES,
  SPHERE_ORDER,
  SphereId,
} from '../engine';
import { AccountModal } from './AccountModal';
import {
  ApiError,
  AuthUser,
  EnabledAuthProviders,
  fetchAuthMe,
  fetchGameRoom,
  GameRoomMeta,
  GameRoomPayload,
  postGameAction,
  postGameStepAi,
  postGameUndo,
  updateGameSeat,
} from './api';
import { AuthScreen } from './AuthScreen';
import { InspectModal } from './InspectModal';
import { LobbyModal } from './LobbyModal';

function formatImpactLabel(imp: AtomicImpact): string {
  switch (imp.type) {
    case 'growth':
      return 'Growth (+1 Agent to Wealth)';
    case 'defusal_growth':
      return 'Defusal Growth (+1 Agent onto Black-Heat)';
    case 'recession':
      return 'Exoglobal Recession (-1 Employee)';
    case 'social_resilience':
      return 'Social Resilience (Divest 1 Heat/Future Shock)';
    case 'disruption':
      return 'Industry Disruption';
    case 'solution': {
      const sample = PROBLEM_CHITS.find((c) => c.type === imp.problem);
      return `Solve Problem: ${sample?.name ?? imp.problem}`;
    }
    case 'wild_problem':
      return 'Wild Problem (?)';
    case 'company':
      return `Startup ${imp.side === 'thinker' ? 'Thinker' : 'Maker'} Company in ${
        INFRASTRUCTURES[imp.sphere].name
      }${imp.brashBarrier ? ` (${imp.brashBarrier.replace(/_/g, ' ')}!)` : ''}`;
    case 'nuclear_exchange':
      return `Nuclear Exchange (${INFRASTRUCTURES[imp.sphere].name})`;
    case 'game_end':
      return 'Game End';
  }
}

export const App: React.FC = () => {
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [offlineMode, setOfflineMode] = useState<boolean>(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authProviders, setAuthProviders] = useState<EnabledAuthProviders>({
    emailPassword: true,
    github: false,
    google: false,
  });
  const [initialAuthError] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('authError');
  });

  const [activeGameId, setActiveGameId] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('game') || 'default';
  });
  const [inviteCode, setInviteCode] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('invite');
  });
  const [roomMeta, setRoomMeta] = useState<GameRoomMeta | null>(null);
  const [myColors, setMyColors] = useState<PlayerColor[]>([]);
  const [hiddenSphereReady, setHiddenSphereReady] = useState<Partial<Record<PlayerColor, boolean>>>({});
  const [inviteCopied, setInviteCopied] = useState<boolean>(false);

  const [gameConfig, setGameConfig] = useState<GameConfig>({
    playerCount: 2,
    beginnerVariant: false,
    shortGameVariant: false,
    soloDifficulty: 'hard',
    seed: 2026,
  });

  const [state, setState] = useState<GameState>(() => {
    try {
      const cached = localStorage.getItem('pax-transhumanity-state');
      if (cached) return JSON.parse(cached) as GameState;
    } catch {
      // ignore storage error
    }
    return createGame(gameConfig);
  });
  const [history, setHistory] = useState<GameState[]>([]);
  const [serverCanUndo, setServerCanUndo] = useState<boolean>(false);
  const [mcpConnected, setMcpConnected] = useState<boolean>(false);
  const [aiSeats, setAiSeats] = useState<Record<PlayerColor, boolean>>({
    blue: false,
    black: false,
    pink: false,
    red: false,
  });
  const [autoPlayAi, setAutoPlayAi] = useState<boolean>(true);

  // Modals & interactive selection states
  const [inspectCardId, setInspectCardId] = useState<number | null>(null);
  const [inspectImage, setInspectImage] = useState<{ src: string; title: string } | null>(null);
  const [showLobbyModal, setShowLobbyModal] = useState<boolean>(false);
  const [showAccountModal, setShowAccountModal] = useState<boolean>(false);
  const [revealedHidden, setRevealedHidden] = useState<Record<string, boolean>>({});
  const [importSource, setImportSource] = useState<{ sphere: SphereId; row: number } | null>(null);
  const [commercializeChoiceSlot, setCommercializeChoiceSlot] = useState<{
    sphere: SphereId;
    row: number;
  } | null>(null);
  const [researchChoiceSphere, setResearchChoiceSphere] = useState<SphereId | null>(null);
  const [fundraiseModalOpen, setFundraiseModalOpen] = useState<boolean>(false);
  const [divestMarketSel, setDivestMarketSel] = useState<string[]>([]);
  const [divestEmpSel, setDivestEmpSel] = useState<string[]>([]);
  const [divestPatSel, setDivestPatSel] = useState<Discipline[]>([]);
  const [stagedPatentsToSell, setStagedPatentsToSell] = useState<Discipline[]>([]);
  const [installLevelPref, setInstallLevelPref] = useState<'auto_debt' | 'debt' | 'wealth' | 'capital'>('auto_debt');

  const actingPlayer = useMemo(() => getActingPlayer(state), [state]);
  const canActNow = useMemo(() => {
    if (!actingPlayer || state.phase === 'game_over') return false;
    if (offlineMode) return true;
    return myColors.includes(actingPlayer);
  }, [actingPlayer, state.phase, offlineMode, myColors]);

  const legalActions = useMemo(
    () => (canActNow ? getLegalActions(state) : []),
    [state, canActNow],
  );

  const withStagedPatents = (action: GameAction): GameAction => {
    const canChooseInstallLevel =
      actingPlayer !== null &&
      getActiveAbilities(state, actingPlayer).has('install_from_any_finance_level');
    const customInstallFrom =
      canChooseInstallLevel && installLevelPref !== 'auto_debt'
        ? [installLevelPref, installLevelPref, installLevelPref, installLevelPref]
        : undefined;

    if (stagedPatentsToSell.length === 0 && !customInstallFrom) return action;
    if (
      action.type === 'syndicate' ||
      action.type === 'commercialize' ||
      action.type === 'hire' ||
      action.type === 'research'
    ) {
      return {
        ...action,
        payment: {
          ...action.payment,
          ...(stagedPatentsToSell.length > 0 ? { sellPatents: [...stagedPatentsToSell] } : {}),
          ...(customInstallFrom ? { installFrom: customInstallFrom } : {}),
        },
      };
    }
    if (action.type === 'resolve_surge' && action.choice.kind === 'syndicate' && customInstallFrom) {
      return {
        ...action,
        choice: {
          ...action.choice,
          installFrom: customInstallFrom,
        },
      };
    }
    if (action.type === 'resolve_research' && action.choice.kind === 'patents' && customInstallFrom) {
      return {
        ...action,
        choice: {
          ...action.choice,
          installFrom: customInstallFrom,
        },
      };
    }
    if (action.type === 'import' && action.destination.kind === 'think_tank') {
      return {
        ...action,
        destination: {
          ...action.destination,
          payment: {
            ...action.destination.payment,
            ...(stagedPatentsToSell.length > 0 ? { sellPatents: [...stagedPatentsToSell] } : {}),
            ...(customInstallFrom ? { installFrom: customInstallFrom } : {}),
          },
        },
      };
    }
    return action;
  };

  const applyRoomPayload = (payload: GameRoomPayload) => {
    setActiveGameId(payload.gameId);
    setRoomMeta(payload.meta);
    setState(payload.state);
    setGameConfig(payload.state.config);
    setServerCanUndo(Boolean(payload.canUndo));
    setMyColors(payload.myColors ?? []);
    setHiddenSphereReady(payload.hiddenSphereReady ?? {});

    const url = new URL(window.location.href);
    url.searchParams.set('game', payload.gameId);
    url.searchParams.delete('authError');
    window.history.replaceState(null, '', `${url.pathname}${url.search}`);
  };

  // 1. Bootstrap authentication status on mount
  useEffect(() => {
    let cancelled = false;
    fetchAuthMe()
      .then((res) => {
        if (cancelled) return;
        setAuthUser(res.user);
        setAuthProviders(res.providers);
        setOfflineMode(false);
        setAuthChecking(false);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError) {
          setAuthUser(null);
          setOfflineMode(false);
        } else {
          // Running static build without backend server
          setOfflineMode(true);
        }
        setAuthChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist to localStorage only in offline standalone mode
  useEffect(() => {
    if (!offlineMode) return;
    try {
      localStorage.setItem('pax-transhumanity-state', JSON.stringify(state));
    } catch {
      // ignore
    }
  }, [state, offlineMode]);

  // 2. Synchronize authenticated room via REST + viewer-redacted SSE
  useEffect(() => {
    if (!authUser || offlineMode) return;
    let cancelled = false;

    fetchGameRoom(activeGameId, inviteCode)
      .then((payload) => {
        if (!cancelled) applyRoomPayload(payload);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          setAuthUser(null);
        } else if (activeGameId !== 'default') {
          // Fallback to user's default room if requested room wasn't found
          setActiveGameId('default');
        }
      });

    const qs = new URLSearchParams({ gameId: activeGameId });
    if (inviteCode) qs.set('invite', inviteCode);
    const es = new EventSource(`/api/events?${qs.toString()}`);
    es.onopen = () => {
      if (!cancelled) setMcpConnected(true);
    };
    es.onmessage = (ev) => {
      if (cancelled) return;
      try {
        const payload = JSON.parse(ev.data) as GameRoomPayload;
        if (payload.state && payload.meta) {
          applyRoomPayload(payload);
        }
      } catch {
        // ignore
      }
    };
    es.onerror = () => {
      if (!cancelled) setMcpConnected(false);
    };
    return () => {
      cancelled = true;
      es.close();
    };
  }, [authUser, offlineMode, activeGameId, inviteCode]);

  const dispatch = (rawAction: GameAction) => {
    const action = withStagedPatents(rawAction);
    if (offlineMode) {
      try {
        const next = applyAction(state, action);
        setHistory((prev) => [...prev.slice(-40), state]);
        setState(next);
        setImportSource(null);
        setCommercializeChoiceSlot(null);
        setResearchChoiceSphere(null);
        setStagedPatentsToSell([]);
      } catch (err) {
        alert((err as Error).message);
      }
      return;
    }

    const targetGameId = roomMeta?.gameId ?? activeGameId;
    postGameAction(targetGameId, action)
      .then((payload) => {
        applyRoomPayload(payload);
        setImportSource(null);
        setCommercializeChoiceSlot(null);
        setResearchChoiceSphere(null);
        setStagedPatentsToSell([]);
      })
      .catch((err) => {
        alert((err as Error).message);
      });
  };

  const handleUndo = () => {
    if (offlineMode) {
      if (history.length > 0) {
        const prev = history[history.length - 1];
        setHistory((h) => h.slice(0, -1));
        setState(prev);
      }
    } else if (serverCanUndo && roomMeta) {
      postGameUndo(roomMeta.gameId)
        .then((payload) => applyRoomPayload(payload))
        .catch((err) => alert((err as Error).message));
    }
    setImportSource(null);
    setCommercializeChoiceSlot(null);
    setResearchChoiceSphere(null);
  };

  const handleStepAi = () => {
    if (offlineMode) {
      const mv = chooseHeuristicAction(state);
      if (mv) dispatch(mv);
      return;
    }
    const targetGameId = roomMeta?.gameId ?? activeGameId;
    postGameStepAi(targetGameId, 1)
      .then((payload) => applyRoomPayload(payload))
      .catch((err) => alert((err as Error).message));
  };

  const handleSeatAction = (
    color: PlayerColor,
    action: 'claim' | 'leave' | 'set_ai' | 'clear',
  ) => {
    if (offlineMode || !roomMeta) return;
    updateGameSeat(roomMeta.gameId, { color, action, inviteCode })
      .then((payload) => applyRoomPayload(payload))
      .catch((err) => alert((err as Error).message));
  };

  const copyInviteLink = () => {
    if (!roomMeta) return;
    const url = new URL(window.location.origin);
    url.searchParams.set('game', roomMeta.gameId);
    if (roomMeta.visibility === 'private' && roomMeta.inviteCode) {
      url.searchParams.set('invite', roomMeta.inviteCode);
    }
    void navigator.clipboard?.writeText(url.toString());
    setInviteCopied(true);
    setTimeout(() => setInviteCopied(false), 2000);
  };

  // Optional AI opponent auto-stepping (only triggered by room owner when online)
  useEffect(() => {
    if (!autoPlayAi || state.phase === 'game_over' || !actingPlayer) return;
    const isAiTurn = offlineMode
      ? aiSeats[actingPlayer]
      : roomMeta?.seats[actingPlayer]?.type === 'ai' && roomMeta?.ownerUserId === authUser?.id;
    if (!isAiTurn) return;

    const timer = setTimeout(() => {
      if (offlineMode) {
        const move = chooseHeuristicAction(state);
        if (move) {
          setState((prev) => applyAction(prev, move));
        }
      } else if (roomMeta) {
        void postGameStepAi(roomMeta.gameId, 1)
          .then((payload) => applyRoomPayload(payload))
          .catch(() => {});
      }
    }, 360);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlayAi, state, actingPlayer, aiSeats, offlineMode, roomMeta, authUser]);

  // Pre-index legal actions for instant UI highlights
  const syndicateBySlot = useMemo(() => {
    const map = new Map<string, Extract<GameAction, { type: 'syndicate' }>[]>();
    for (const a of legalActions) {
      if (a.type === 'syndicate') {
        const k = `${a.sphere}:${a.row}`;
        const list = map.get(k) ?? [];
        list.push(a);
        map.set(k, list);
      }
    }
    return map;
  }, [legalActions]);

  const commercializeBySlot = useMemo(() => {
    const map = new Map<string, Extract<GameAction, { type: 'commercialize' }>[]>();
    for (const a of legalActions) {
      if (a.type === 'commercialize') {
        const k = `${a.sphere}:${a.row}`;
        const list = map.get(k) ?? [];
        list.push(a);
        map.set(k, list);
      }
    }
    return map;
  }, [legalActions]);

  const hireByNode = useMemo(() => {
    const map = new Map<string, Extract<GameAction, { type: 'hire' }>[]>();
    for (const a of legalActions) {
      if (a.type === 'hire') {
        const k = `${a.sphere}:${a.targetNode}`;
        const list = map.get(k) ?? [];
        list.push(a);
        map.set(k, list);
      }
    }
    return map;
  }, [legalActions]);

  const researchBySphere = useMemo(() => {
    const map = new Map<SphereId, Extract<GameAction, { type: 'research' }>[]>();
    for (const a of legalActions) {
      if (a.type === 'research') {
        const list = map.get(a.sphere) ?? [];
        list.push(a);
        map.set(a.sphere, list);
      }
    }
    return map;
  }, [legalActions]);

  const placateBySlot = useMemo(() => {
    const map = new Map<string, Extract<GameAction, { type: 'placate_heat' }>[]>();
    for (const a of legalActions) {
      if (a.type === 'placate_heat') {
        const k = `${a.sphere}:${a.row}`;
        const list = map.get(k) ?? [];
        list.push(a);
        map.set(k, list);
      }
    }
    return map;
  }, [legalActions]);

  const importFromSlot = useMemo(() => {
    const map = new Map<string, Extract<GameAction, { type: 'import' }>[]>();
    for (const a of legalActions) {
      if (a.type === 'import') {
        const k = `${a.fromSphere}:${a.fromRow}`;
        const list = map.get(k) ?? [];
        list.push(a);
        map.set(k, list);
      }
    }
    return map;
  }, [legalActions]);

  const regimeDef = REGIMES[state.regime];
  const pending = state.pending[0] ?? null;

  if (authChecking) {
    return (
      <div className="auth-shell">
        <div style={{ color: 'var(--text-muted)', fontSize: 14 }}>Loading Pax Transhumanity…</div>
      </div>
    );
  }

  if (!offlineMode && !authUser) {
    return (
      <AuthScreen
        providers={authProviders}
        initialError={initialAuthError}
        onAuthenticated={(u) => {
          setAuthUser(u);
          const url = new URL(window.location.href);
          url.searchParams.delete('authError');
          window.history.replaceState(null, '', `${url.pathname}${url.search}`);
        }}
      />
    );
  }

  const canStepAiNow =
    state.phase !== 'game_over' &&
    Boolean(actingPlayer) &&
    (offlineMode ||
      canActNow ||
      (actingPlayer !== null && roomMeta?.seats[actingPlayer]?.type === 'ai'));

  return (
    <div className="app-shell">
      {/* TOP BAR */}
      <header className="topbar">
        <div className="brand">
          <h1>Pax Transhumanity</h1>
          {roomMeta && (
            <span className="badge" title={`Room ID: ${roomMeta.gameId}`}>
              {roomMeta.title}
            </span>
          )}
          <span className="badge">
            {state.config.soloMode
              ? `Solo Exoglobal (${state.config.soloDifficulty})`
              : `${state.config.playerCount} Players`}
            {state.config.beginnerVariant ? ' · Beginner' : ''}
            {state.config.shortGameVariant ? ' · Short' : ''}
          </span>
          <span className="badge">Round {state.round}</span>
          {mcpConnected && (
            <span
              className="badge"
              style={{ borderColor: 'rgba(74, 222, 128, 0.5)', color: '#4ade80' }}
              title="Live synced with authenticated server & MCP"
            >
              Live Sync
            </span>
          )}
        </div>

        <div className="turn-banner">
          {state.phase === 'game_over' ? (
            <strong style={{ color: '#fde047' }}>
              GAME OVER — Winner:{' '}
              {state.outcome?.winners.map((w) => getPlayer(state, w).name).join(' & ')}
            </strong>
          ) : actingPlayer ? (
            <>
              <span className={`player-dot ${actingPlayer}`} />
              <strong>{getPlayer(state, actingPlayer).name}</strong>
              {state.phase === 'choose_hidden_sphere' ? (
                <span className="badge">Select Hidden Sphere</span>
              ) : pending ? (
                <span className="badge" style={{ borderColor: '#fde047', color: '#fde047' }}>
                  Resolve: {pending.type.replace(/_/g, ' ')}
                </span>
              ) : (
                <span className="badge">Actions Left: {state.actionsRemaining} / 2</span>
              )}
              {!canActNow && (
                <span className="badge" style={{ color: 'var(--text-muted)' }}>
                  Waiting
                </span>
              )}
            </>
          ) : null}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {canActNow &&
            state.phase === 'playing' &&
            !pending &&
            actingPlayer &&
            state.actionsRemaining > 0 && (
              <button
                className="btn btn-accent"
                onClick={() => {
                  setDivestMarketSel([]);
                  setDivestEmpSel([]);
                  setDivestPatSel([]);
                  setFundraiseModalOpen(true);
                }}
              >
                Fundraise
              </button>
            )}

          {canActNow && state.phase === 'playing' && !pending && actingPlayer && (
            <button
              className="btn btn-primary"
              onClick={() => dispatch({ type: 'end_turn', player: actingPlayer })}
            >
              End Turn
            </button>
          )}

          <button
            className="btn"
            disabled={!canStepAiNow}
            onClick={handleStepAi}
            title="Execute one heuristic AI step for the current player"
          >
            Step AI
          </button>

          <button
            className="btn"
            disabled={offlineMode ? history.length === 0 : !serverCanUndo}
            onClick={handleUndo}
          >
            Undo
          </button>

          <button
            className="btn"
            onClick={() =>
              setInspectImage({ src: '/assets/rosetta stone.jpg', title: 'Rosetta Stone Icons' })
            }
          >
            Icons
          </button>
          <button
            className="btn"
            onClick={() =>
              setInspectImage({ src: '/assets/game end_fixed2.jpg', title: 'Scoring Reference' })
            }
          >
            Scoring
          </button>

          {!offlineMode && roomMeta && (
            <button
              className="btn"
              onClick={copyInviteLink}
              title="Copy shareable room link for other players"
            >
              {inviteCopied ? 'Copied Link!' : 'Invite'}
            </button>
          )}

          <button className="btn" onClick={() => setShowLobbyModal(true)}>
            {offlineMode ? 'New Game' : 'Lobby / New'}
          </button>

          {!offlineMode && authUser && (
            <button
              className="btn"
              style={{ borderColor: 'rgba(56, 189, 248, 0.45)', color: '#38bdf8' }}
              onClick={() => setShowAccountModal(true)}
              title="Account & MCP API Keys"
            >
              {authUser.displayName} · Keys
            </button>
          )}
        </div>
      </header>

      {/* MAIN 3-COLUMN ARENA */}
      <main className="arena-grid">
        {/* LEFT COLUMN: REGIME, DECK & PROBLEMS, PATENTS & SPLAY */}
        <section className="left-col">
          <div className="panel">
            <div className="panel-title">
              <span>Current Regime</span>
              <span style={{ color: '#facc15' }}>
                {regimeDef.dominantSphere
                  ? `Dom: ${INFRASTRUCTURES[regimeDef.dominantSphere].name}`
                  : 'No Dom Sphere'}
              </span>
            </div>
            <img
              src={regimeDef.image}
              alt={regimeDef.name}
              className="regime-card-img"
              onClick={() =>
                setInspectImage({ src: regimeDef.image, title: `Regime: ${regimeDef.name}` })
              }
            />
            <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-muted)' }}>
              {regimeDef.description}
            </div>
          </div>

          <div className="panel">
            <div className="panel-title">
              <span>Deck & Unclaimed Problems ({state.unclaimedProblems.length})</span>
              <span>Deck: {state.drawDeck.length}</span>
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
              {state.drawDeck.length > 17
                ? `Top safe buffer: ${state.drawDeck.length - 17} cards before Tipping Points`
                : state.drawDeck.length > 1
                  ? 'Tipping Point zone active! Plurality at bottom.'
                  : state.drawDeck.length === 1
                    ? 'Next card is PLURALITY!'
                    : 'Draw deck empty.'}
            </div>
            <div className="problem-grid">
              {state.unclaimedProblems.map((pid) => {
                const pDef = PROBLEM_BY_ID[pid];
                return (
                  <span key={pid} className={`problem-chit-mini ${pDef.sphere}`}>
                    {pDef.name}
                  </span>
                );
              })}
            </div>
          </div>

          {state.config.soloMode && (
            <div className="panel">
              <div className="panel-title">
                <span>Exoglobal Deck ({state.exoglobalDeck.length})</span>
                <button
                  className="btn btn-sm"
                  onClick={() =>
                    setInspectImage({
                      src: '/assets/rosetta stone (exoglobal).jpg',
                      title: 'Exoglobal Rosetta Stone (K6)',
                    })
                  }
                >
                  K6 Aid
                </button>
              </div>
              {state.config.soloDifficulty === 'easy' && state.exoglobalDeck.length > 0 && (
                <div
                  style={{ fontSize: 11, marginBottom: 6, cursor: 'pointer', color: '#38bdf8' }}
                  onClick={() => setInspectCardId(state.exoglobalDeck[0])}
                >
                  <strong>Next Faceup Card:</strong> {CARD_BY_ID[state.exoglobalDeck[0]].name}
                </div>
              )}
              {state.lastExoglobalCardId && (
                <div
                  style={{ fontSize: 11, cursor: 'pointer', color: 'var(--text-muted)' }}
                  onClick={() => setInspectCardId(state.lastExoglobalCardId!)}
                >
                  <strong>Last Drawn:</strong> {CARD_BY_ID[state.lastExoglobalCardId].name}
                </div>
              )}
            </div>
          )}

          <div className="panel">
            <div className="panel-title">
              <span>Patents & Human Progress Splay ({state.splay.length})</span>
            </div>
            {stagedPatentsToSell.length > 0 && (
              <div
                style={{
                  fontSize: 11,
                  marginBottom: 6,
                  padding: '4px 6px',
                  borderRadius: 5,
                  background: 'rgba(250, 204, 21, 0.16)',
                  border: '1px solid rgba(250, 204, 21, 0.45)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <span>
                  Selling on next costly action:{' '}
                  <strong>{stagedPatentsToSell.map((d) => d.replace('_', ' ')).join(', ')}</strong>
                </span>
                <button className="btn btn-sm" onClick={() => setStagedPatentsToSell([])}>
                  Clear
                </button>
              </div>
            )}
            <div className="patents-grid" style={{ marginBottom: 10 }}>
              {ALL_DISCIPLINES.map((disc) => {
                const val = getPatentValue(state, disc);
                const holders = state.patents[disc];
                const stagedCount = stagedPatentsToSell.filter((d) => d === disc).length;
                let seenOwn = 0;
                return (
                  <div key={disc} className={`patent-col ${disc}`}>
                    <div style={{ fontSize: 9, fontWeight: 800, textTransform: 'uppercase' }}>
                      {disc === 'group_dynamics'
                        ? 'Group'
                        : disc === 'transbiology'
                          ? 'Transbio'
                          : disc === 'computing'
                            ? 'Comp'
                            : 'Assem'}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 800, margin: '2px 0' }}>${val}</div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'center',
                        flexWrap: 'wrap',
                        gap: 3,
                        minHeight: 14,
                      }}
                    >
                      {holders.map((c, idx) => {
                        const isOwn = c === actingPlayer && !pending && state.phase === 'playing';
                        const ownOrdinal = isOwn ? seenOwn++ : -1;
                        const isStaged = isOwn && ownOrdinal < stagedCount;
                        return (
                          <span
                            key={idx}
                            className={`player-dot ${c}`}
                            style={{
                              cursor: isOwn ? 'pointer' : 'default',
                              outline: isStaged ? '2px solid #fde047' : undefined,
                              outlineOffset: isStaged ? 1 : undefined,
                            }}
                            title={
                              isOwn
                                ? `${c} Patent ($${val}) — Click to ${isStaged ? 'unstage' : 'sell on next costly action'}`
                                : `${c} Patent`
                            }
                            onClick={() => {
                              if (!isOwn) return;
                              if (isStaged) {
                                setStagedPatentsToSell((prev) => {
                                  const i = prev.indexOf(disc);
                                  return i === -1
                                    ? prev
                                    : [...prev.slice(0, i), ...prev.slice(i + 1)];
                                });
                              } else {
                                setStagedPatentsToSell((prev) => [...prev, disc]);
                              }
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="splay-list">
              {state.splay.map((sc, idx) => {
                const cDef = CARD_BY_ID[sc.cardId];
                const isCuttingEdge = idx >= Math.max(0, state.splay.length - 3);
                const nextSc = state.splay[idx + 1];
                const pairUsable =
                  actingPlayer &&
                  nextSc &&
                  canPlayerUseSplayCardForPair(sc, actingPlayer) &&
                  canPlayerUseSplayCardForPair(nextSc, actingPlayer);

                return (
                  <React.Fragment key={`${sc.cardId}-${idx}`}>
                    <div
                      className={`splay-item ${sc.visibleDiscipline} ${isCuttingEdge ? 'cutting-edge' : ''}`}
                      onClick={() => setInspectCardId(sc.cardId)}
                    >
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 11 }}>
                          #{idx + 1} {cDef.name}
                        </div>
                        <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                          {sc.visibleDiscipline.replace('_', ' ')}
                          {isCuttingEdge ? ' · Cutting Edge' : ''}
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 3, alignItems: 'center' }}>
                        {Array.from({ length: cDef.whiteHeat }).map((_, wi) => {
                          const owner = sc.whiteFutureShock[wi];
                          return (
                            <span key={`w-${wi}`} className="heat-box white" title="White Heat / FS">
                              {owner && <span className={`player-dot ${owner}`} />}
                            </span>
                          );
                        })}
                        {Array.from({ length: cDef.blackHeat }).map((_, bi) => {
                          const owner = sc.blackFutureShock[bi];
                          return (
                            <span key={`b-${bi}`} className="heat-box black" title="Black Heat / FS">
                              {owner && <span className={`player-dot ${owner}`} />}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                    {nextSc && (
                      <div className="pair-connector">
                        <span className={`disc-pip ${sc.visibleDiscipline}`} />
                        <span>+</span>
                        <span className={`disc-pip ${nextSc.visibleDiscipline}`} />
                        <span>{pairUsable ? 'Viable Pair' : 'Blocked by FS'}</span>
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </div>
        </section>

        {/* CENTER COLUMN: THE 4 SPHERES (INFRASTRUCTURE + 6-ROW MARKET) */}
        <section className="spheres-grid">
          {SPHERE_ORDER.map((sphere) => {
            const infraDef = INFRASTRUCTURES[sphere];
            const infraState = state.infrastructure[sphere];
            const uncoveredBarriers = infraDef.nodes.filter(
              (n) =>
                n.kind === 'barrier' &&
                infraState.nodes[n.id].company === null &&
                infraState.nodes[n.id].employees.length === 0,
            ).length;
            const researchMoves = researchBySphere.get(sphere) ?? [];

            return (
              <div key={sphere} className="sphere-col">
                <div className={`sphere-header ${sphere}`}>
                  <span>{infraDef.name}</span>
                  <span className="badge" title="Uncovered Barriers (Subsidized / Unsubsidized Cost)">
                    Barriers: {uncoveredBarriers}
                  </span>
                </div>

                {/* INFRASTRUCTURE PLACARD */}
                <div className="infra-board">
                  <img src={infraDef.image} alt={infraDef.name} className="placard-bg" />
                  {infraDef.nodes.map((node) => {
                    const ns = infraState.nodes[node.id];
                    const nodeHires = hireByNode.get(`${sphere}:${node.id}`) ?? [];
                    const canHireHere = !pending && nodeHires.length > 0;

                    return (
                      <button
                        key={node.id}
                        type="button"
                        className={`infra-node-hotspot ${node.kind} ${canHireHere ? 'hireable' : ''}`}
                        style={{ left: `${node.x}%`, top: `${node.y}%` }}
                        title={`${node.name} (${node.kind})${
                          ns.company ? ` — Company: ${ns.company}` : ''
                        }${ns.employees.length ? ` — Employees: ${ns.employees.join(', ')}` : ''}${
                          canHireHere
                            ? ` — Click to Hire${nodeHires[0].isCompanyHire ? ' (Free Action!)' : ''}`
                            : ''
                        }`}
                        onClick={() => {
                          if (canHireHere) {
                            // Prefer hiring from unemployment first to recycle agents!
                            const fromUnemp = nodeHires.find((h) => h.source === 'unemployment');
                            dispatch(fromUnemp ?? nodeHires[0]);
                          }
                        }}
                      >
                        {ns.company && <span className={`player-disk ${ns.company}`} />}
                        {ns.employees.map((emp, ei) => (
                          <span key={ei} className={`player-dot ${emp}`} />
                        ))}
                      </button>
                    );
                  })}
                </div>

                {/* UNEMPLOYMENT + RESEARCH BAR */}
                <div className="unemployment-strip">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <span>Unemp:</span>
                    {infraState.unemployment.length === 0 ? (
                      <span style={{ color: 'var(--text-muted)' }}>—</span>
                    ) : (
                      infraState.unemployment.map((c, idx) => (
                        <span key={idx} className={`player-dot ${c}`} />
                      ))
                    )}
                  </div>
                  <button
                    className="btn btn-sm btn-primary"
                    disabled={Boolean(pending) || researchMoves.length === 0}
                    onClick={() => {
                      if (researchMoves.length === 1) {
                        dispatch(researchMoves[0]);
                      } else {
                        setResearchChoiceSphere(sphere);
                      }
                    }}
                  >
                    Research
                  </button>
                </div>

                {/* MARKET COLUMN (TOP ROW maxMarketRow DOWN TO ROW 0) */}
                <div className="market-slots">
                  {Array.from(
                    { length: state.maxMarketRow + 1 },
                    (_, i) => state.maxMarketRow - i,
                  ).map((row) => {
                    const slot = state.market[sphere][row];
                    const slotKey = `${sphere}:${row}`;

                    if (!slot) {
                      const canDropImport =
                        importSource !== null &&
                        (importFromSlot.get(`${importSource.sphere}:${importSource.row}`) ?? []).some(
                          (a) =>
                            a.destination.kind === 'gap' &&
                            a.destination.toSphere === sphere &&
                            a.destination.toRow === row,
                        );

                      return (
                        <div
                          key={row}
                          className={`market-slot gap ${canDropImport ? 'import-target' : ''}`}
                          onClick={() => {
                            if (canDropImport && importSource && actingPlayer) {
                              dispatch({
                                type: 'import',
                                player: actingPlayer,
                                fromSphere: importSource.sphere,
                                fromRow: importSource.row,
                                destination: { kind: 'gap', toSphere: sphere, toRow: row },
                              });
                            }
                          }}
                        >
                          <span className="cost-pill">${row}</span>
                          <span>{canDropImport ? 'Click to Import Here' : 'Market Gap'}</span>
                        </div>
                      );
                    }

                    const cDef = CARD_BY_ID[slot.cardId];
                    const synMoves = syndicateBySlot.get(slotKey) ?? [];
                    const commMoves = commercializeBySlot.get(slotKey) ?? [];
                    const placateMoves = placateBySlot.get(slotKey) ?? [];
                    const importMoves = importFromSlot.get(slotKey) ?? [];

                    return (
                      <div
                        key={row}
                        className={`market-slot ${commMoves.length > 0 ? 'viable' : ''}`}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            marginBottom: 4,
                            gap: 4,
                            minWidth: 0,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                              minWidth: 0,
                              flex: '1 1 0',
                            }}
                          >
                            <span className="cost-pill" style={{ flexShrink: 0 }}>${row}</span>
                            {cDef.leftDiscipline && (
                              <span
                                className={`disc-pip ${cDef.leftDiscipline}`}
                                style={{ flexShrink: 0 }}
                              />
                            )}
                            {cDef.rightDiscipline && (
                              <span
                                className={`disc-pip ${cDef.rightDiscipline}`}
                                style={{ flexShrink: 0 }}
                              />
                            )}
                            <strong
                              style={{
                                fontSize: 11,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                minWidth: 0,
                              }}
                              title={cDef.name}
                            >
                              {cDef.name}
                            </strong>
                          </div>

                          {/* Syndications + Heat cubes */}
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 2,
                              flexShrink: 0,
                            }}
                          >
                            {slot.syndications.map((sc, si) => (
                              <span
                                key={`s-${si}`}
                                className={`player-dot ${sc}`}
                                title={`Syndicated by ${sc}`}
                              />
                            ))}
                            {Array.from({ length: cDef.whiteHeat }).map((_, wi) => (
                              <span key={`w-${wi}`} className="heat-box white" title="White-Heat">
                                {slot.whiteHeat[wi] && (
                                  <span className={`player-dot ${slot.whiteHeat[wi]}`} />
                                )}
                              </span>
                            ))}
                            {Array.from({ length: cDef.blackHeat }).map((_, bi) => (
                              <span key={`b-${bi}`} className="heat-box black" title="Black-Heat">
                                {slot.blackHeat[bi] && (
                                  <span className={`player-dot ${slot.blackHeat[bi]}`} />
                                )}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div
                          className="card-thumb-wrap"
                          onClick={() => setInspectCardId(slot.cardId)}
                        >
                          <img src={cDef.image} alt={cDef.name} loading="lazy" />
                        </div>

                        {!pending && (
                          <div className="card-actions-bar">
                            {synMoves.length > 0 && (
                              <button
                                className="btn btn-sm"
                                onClick={() => dispatch(synMoves[0])}
                              >
                                Syndicate
                              </button>
                            )}
                            {synMoves.length > 1 && (
                              <button
                                className="btn btn-sm"
                                title="Syndicate and cover optional Black-Heat"
                                onClick={() => dispatch(synMoves[synMoves.length - 1])}
                              >
                                +Black Heat
                              </button>
                            )}
                            {commMoves.length > 0 && (
                              <button
                                className="btn btn-sm btn-accent"
                                onClick={() => {
                                  if (commMoves.length === 1) {
                                    dispatch(commMoves[0]);
                                  } else {
                                    setCommercializeChoiceSlot({ sphere, row });
                                  }
                                }}
                              >
                                Commercialize
                              </button>
                            )}
                            {placateMoves.length > 0 && (
                              <button
                                className="btn btn-sm"
                                onClick={() => dispatch(placateMoves[0])}
                              >
                                Placate
                              </button>
                            )}
                            {importMoves.length > 0 && (
                              <button
                                className="btn btn-sm"
                                style={
                                  importSource?.sphere === sphere && importSource?.row === row
                                    ? { borderColor: '#38bdf8', color: '#38bdf8' }
                                    : undefined
                                }
                                onClick={() => {
                                  const ttMove = importMoves.find(
                                    (m) => m.destination.kind === 'think_tank',
                                  );
                                  if (
                                    importSource?.sphere === sphere &&
                                    importSource?.row === row
                                  ) {
                                    setImportSource(null);
                                  } else if (importMoves.some((m) => m.destination.kind === 'gap')) {
                                    setImportSource({ sphere, row });
                                  } else if (ttMove) {
                                    dispatch(ttMove);
                                  }
                                }}
                              >
                                {importSource?.sphere === sphere && importSource?.row === row
                                  ? 'Cancel Import'
                                  : 'Import'}
                              </button>
                            )}
                            {importMoves.some((m) => m.destination.kind === 'think_tank') && (
                              <button
                                className="btn btn-sm"
                                onClick={() => {
                                  const tt = importMoves.find(
                                    (m) => m.destination.kind === 'think_tank',
                                  );
                                  if (tt) dispatch(tt);
                                }}
                              >
                                → Think Tank (${row})
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </section>

        {/* RIGHT COLUMN: ACTIVE PROMPTS, ABILITY ACTIONS, PLAYERS, GAME LOG */}
        <aside className="right-col">
          {/* MULTIPLAYER SEAT / WAITING BANNER */}
          {!offlineMode && state.phase !== 'game_over' && actingPlayer && !canActNow && (
            <div className="prompt-box">
              <div className="panel-title" style={{ color: '#38bdf8' }}>
                <span>
                  {roomMeta?.mode === 'multiplayer' && !roomMeta.seats[actingPlayer]
                    ? `${getPlayer(state, actingPlayer).name}: Seat Unclaimed`
                    : `Waiting for ${getPlayer(state, actingPlayer).name}`}
                </span>
              </div>
              {roomMeta?.mode === 'multiplayer' && !roomMeta.seats[actingPlayer] ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    Claim this faction seat or set it to AI to continue.
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => handleSeatAction(actingPlayer, 'claim')}
                    >
                      Claim Seat
                    </button>
                    {roomMeta.ownerUserId === authUser?.id && (
                      <button
                        className="btn btn-sm"
                        onClick={() => handleSeatAction(actingPlayer, 'set_ai')}
                      >
                        Set AI
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  {roomMeta?.seats[actingPlayer]?.type === 'ai'
                    ? 'Heuristic AI seat is acting…'
                    : 'Opponent is choosing their move. The board updates live automatically.'}
                </div>
              )}
            </div>
          )}

          {/* HIDDEN SPHERE SETUP PROMPT */}
          {canActNow && state.phase === 'choose_hidden_sphere' && actingPlayer && (
            <div className="prompt-box">
              <div className="panel-title" style={{ color: '#fde047' }}>
                <span>{getPlayer(state, actingPlayer).name}: Choose Secret Hidden Sphere</span>
              </div>
              <p style={{ margin: '0 0 8px', fontSize: 12 }}>
                Select one of your 2 dealt cards and orient either its left or right Discipline
                color as your Hidden Sphere:
              </p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {getPlayer(state, actingPlayer).hiddenSphereCandidateCards.map((cid) => {
                  const cd = CARD_BY_ID[cid];
                  return (
                    <div
                      key={cid}
                      style={{
                        padding: 8,
                        borderRadius: 6,
                        background: 'var(--bg-panel)',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <div style={{ fontWeight: 700, marginBottom: 6 }}>{cd.name}</div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() =>
                            dispatch({
                              type: 'choose_hidden_sphere',
                              player: actingPlayer,
                              cardId: cid,
                              side: 'left',
                            })
                          }
                        >
                          Left: {cd.leftDiscipline?.replace('_', ' ')}
                        </button>
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() =>
                            dispatch({
                              type: 'choose_hidden_sphere',
                              player: actingPlayer,
                              cardId: cid,
                              side: 'right',
                            })
                          }
                        >
                          Right: {cd.rightDiscipline?.replace('_', ' ')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* PENDING RESOLUTION PROMPT */}
          {canActNow && pending && actingPlayer && (
            <div className="prompt-box">
              <div className="panel-title" style={{ color: '#fde047' }}>
                <span>
                  {getPlayer(state, actingPlayer).name}: {pending.type.replace(/_/g, ' ')}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {legalActions.map((act, idx) => {
                  let label: string = act.type;
                  if (act.type === 'resolve_surge') {
                    if (act.choice.kind === 'skip') label = 'Skip Surge';
                    else {
                      const slot = state.market[pending.type === 'surge_syndicate' ? pending.sphere : 'first_world'][act.choice.row];
                      const nm = slot ? CARD_BY_ID[slot.cardId].name : `Row ${act.choice.row}`;
                      label = `Surge Syndicate: ${nm}${act.choice.blackHeatToPlace ? ` (+${act.choice.blackHeatToPlace} Black Heat)` : ''}`;
                    }
                  } else if (act.type === 'resolve_impact_or' && pending.type === 'impact_or') {
                    label = formatImpactLabel(pending.options[act.optionIndex]);
                  } else if (act.type === 'resolve_wild_problem') {
                    const pDef = PROBLEM_BY_ID[act.chitId];
                    label = `Claim ${pDef.name} (${INFRASTRUCTURES[pDef.sphere].name})`;
                  } else if (act.type === 'resolve_steal_problem') {
                    label = `Steal ${PROBLEM_BY_ID[act.chitId].name}`;
                  } else if (act.type === 'resolve_company_startup') {
                    label = `Place Company on ${act.barrier.replace(/_/g, ' ')}${
                      act.relocateFrom ? ` (relocate from ${act.relocateFrom.barrier})` : ''
                    }`;
                  } else if (act.type === 'resolve_social_resilience') {
                    if (!act.target) label = 'Decline Social Resilience';
                    else if (act.target.zone === 'market') {
                      const sl = state.market[act.target.sphere][act.target.row]!;
                      label = `Divest ${act.target.heatKind} Heat on ${CARD_BY_ID[sl.cardId].name}`;
                    } else {
                      const sc = state.splay[act.target.splayIndex];
                      label = `Divest ${act.target.heatKind} Future Shock on ${CARD_BY_ID[sc.cardId].name}`;
                    }
                  } else if (act.type === 'resolve_disruption_discipline') {
                    label = `Disrupt ${act.discipline.replace('_', ' ')} (kill Patents + 1 Splay card)`;
                  } else if (act.type === 'resolve_disruption_splay_kill') {
                    const sc = state.splay[act.splayIndex];
                    label = `Discard #${act.splayIndex + 1} ${CARD_BY_ID[sc.cardId].name} from Splay`;
                  } else if (act.type === 'resolve_defusal_growth') {
                    if (act.target.zone === 'market') {
                      const sl = state.market[act.target.sphere][act.target.row]!;
                      label = `Cover Black-Heat on ${CARD_BY_ID[sl.cardId].name} (Market)`;
                    } else {
                      const sc = state.splay[act.target.splayIndex];
                      label = `Cover Black-Heat on ${CARD_BY_ID[sc.cardId].name} (Splay)`;
                    }
                  } else if (act.type === 'resolve_recession_discard') {
                    label = `Discard Employee at ${act.location.replace(/_/g, ' ')} (${INFRASTRUCTURES[act.sphere].name})`;
                  } else if (act.type === 'resolve_nuclear_exchange_discard') {
                    label =
                      act.discard.kind === 'company'
                        ? `Discard Company on ${act.discard.barrier.replace(/_/g, ' ')}`
                        : `Discard Problem: ${PROBLEM_BY_ID[act.discard.chitId].name}`;
                  } else if (act.type === 'resolve_splay_orientation' && pending.type === 'splay_orientation') {
                    const cDef = CARD_BY_ID[pending.cardId];
                    const d = act.side === 'left' ? cDef.leftDiscipline : cDef.rightDiscipline;
                    label = `Orient ${act.side.toUpperCase()} (${d?.replace('_', ' ')}) at Splay pos #${(act.insertIndex ?? state.splay.length) + 1}`;
                  } else if (act.type === 'resolve_research') {
                    if (act.choice.kind === 'think_tank') {
                      label = 'Claim Card to Think Tank';
                    } else if (act.choice.disciplines.length === 0) {
                      label = 'Discard Card (0 Patents)';
                    } else {
                      label = `Gain Patent(s): ${act.choice.disciplines.map((d) => d.replace('_', ' ')).join(' + ')}`;
                    }
                  }

                  return (
                    <button
                      key={idx}
                      className="btn btn-sm btn-primary"
                      style={{ textAlign: 'left' }}
                      onClick={() => dispatch(act)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* CARD ABILITY ACTIONS (IF AVAILABLE) */}
          {!pending &&
            state.phase === 'playing' &&
            legalActions.some((a) => a.type.startsWith('ability_')) && (
              <div className="panel">
                <div className="panel-title">
                  <span>Special Card Ability Actions</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {legalActions
                    .filter((a) => a.type.startsWith('ability_'))
                    .map((act, idx) => {
                      let desc: string = act.type;
                      if (act.type === 'ability_discard_think_tank') {
                        desc = `Machine Ethics: Discard ${getPlayer(state, act.targetPlayer).name}'s Think Tank`;
                      } else if (act.type === 'ability_rearrange_cutting_edge') {
                        desc = `Truth Machine: Cutting Edge order [${act.newOrderIndices
                          .map((i) => `#${i + 1}`)
                          .join(', ')}]`;
                      } else if (act.type === 'ability_splay_shift') {
                        const sc = state.splay[act.splayIndex];
                        desc = `Epic Shift: Move #${act.splayIndex + 1} ${CARD_BY_ID[sc.cardId].name} to Bottom`;
                      }
                      return (
                        <button
                          key={idx}
                          className="btn btn-sm"
                          style={{ textAlign: 'left' }}
                          onClick={() => dispatch(act)}
                        >
                          {desc}
                        </button>
                      );
                    })}
                </div>
              </div>
            )}

          {/* GAME OVER BREAKDOWN */}
          {state.phase === 'game_over' && state.outcome && (
            <div className="prompt-box">
              <div className="panel-title" style={{ color: '#fde047' }}>
                <span>
                  Final Scoring — {state.outcome.reason.replace('_', ' ').toUpperCase()}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {state.outcome.scores.map((sc) => {
                  const pl = getPlayer(state, sc.player);
                  const isWin = state.outcome!.winners.includes(sc.player);
                  return (
                    <div
                      key={sc.player}
                      style={{
                        padding: 7,
                        borderRadius: 6,
                        background: isWin ? 'rgba(34, 197, 94, 0.2)' : 'var(--bg-panel)',
                        border: `1px solid ${isWin ? '#4ade80' : 'var(--border-subtle)'}`,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <strong>
                          {isWin ? '★ ' : ''}
                          {pl.name} ({pl.hiddenSphere ? INFRASTRUCTURES[pl.hiddenSphere].name : '—'})
                        </strong>
                        <strong>{sc.isTycoonWinner ? 'TYCOON WIN' : `${sc.totalVp} VP`}</strong>
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                        Dom: {sc.dominantSphereCompaniesVp + sc.dominantSphereProblemsVp} · Hidden:{' '}
                        {sc.hiddenSphereCompaniesVp + sc.hiddenSphereProblemsVp} · Plurality:{' '}
                        {sc.pluralityBaseProblemsVp} · FS: {sc.futureShockVp} · Cap/W:{' '}
                        {sc.tiebreakerCapital}/{sc.tiebreakerWealth}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* PLAYER FINANCE BOARDS */}
          {state.turnOrder.map((color) => {
            const p = getPlayer(state, color);
            const isAct = actingPlayer === color;
            const abilities = Array.from(getActiveAbilities(state, color));
            const topTT = p.thinkTank.length > 0 ? CARD_BY_ID[p.thinkTank[p.thinkTank.length - 1]] : null;
            const seatInfo = roomMeta?.seats[color] ?? null;
            const isRoomOwner = Boolean(authUser && roomMeta?.ownerUserId === authUser.id);
            const isMySeat = offlineMode || myColors.includes(color);

            return (
              <div key={color} className={`player-card ${isAct ? 'active' : ''}`}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 6,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span className={`player-dot ${color}`} />
                    <strong style={{ fontSize: 13 }}>{p.name}</strong>
                    {offlineMode && !p.isBot && (
                      <label style={{ fontSize: 10, color: 'var(--text-muted)', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={aiSeats[color]}
                          onChange={(e) =>
                            setAiSeats((prev) => ({ ...prev, [color]: e.target.checked }))
                          }
                          style={{ verticalAlign: 'middle', marginRight: 3 }}
                        />
                        AI
                      </label>
                    )}
                    {!offlineMode && !p.isBot && roomMeta?.mode === 'multiplayer' && (
                      <>
                        {!seatInfo && (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm btn-primary"
                              style={{ padding: '1px 6px', fontSize: 10 }}
                              onClick={() => handleSeatAction(color, 'claim')}
                            >
                              Claim Seat
                            </button>
                            {isRoomOwner && (
                              <button
                                type="button"
                                className="btn btn-sm"
                                style={{ padding: '1px 6px', fontSize: 10 }}
                                onClick={() => handleSeatAction(color, 'set_ai')}
                              >
                                Set AI
                              </button>
                            )}
                          </>
                        )}
                        {seatInfo?.type === 'human' && seatInfo.userId === authUser?.id && (
                          <>
                            <span
                              className="badge"
                              style={{ borderColor: 'rgba(56, 189, 248, 0.5)', color: '#38bdf8' }}
                            >
                              You
                            </span>
                            <button
                              type="button"
                              className="btn btn-sm"
                              style={{ padding: '1px 6px', fontSize: 10 }}
                              onClick={() => handleSeatAction(color, 'leave')}
                            >
                              Leave
                            </button>
                          </>
                        )}
                        {seatInfo?.type === 'ai' && isRoomOwner && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            style={{ padding: '1px 6px', fontSize: 10 }}
                            onClick={() => handleSeatAction(color, 'clear')}
                          >
                            Clear AI
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span className="badge" title="Agents & Companies remaining in Pool">
                      Pool: {p.poolAgents}■ / {p.poolCompanies}●
                    </span>
                    {p.hiddenSphere ? (
                      <button
                        className="btn btn-sm"
                        onClick={() =>
                          setRevealedHidden((prev) => ({ ...prev, [color]: !prev[color] }))
                        }
                      >
                        {revealedHidden[color] || state.phase === 'game_over'
                          ? `Hidden: ${INFRASTRUCTURES[p.hiddenSphere].name}`
                          : 'Hidden Sphere (Peek)'}
                      </button>
                    ) : (
                      !p.isBot &&
                      !isMySeat &&
                      hiddenSphereReady[color] && (
                        <span className="badge" title="Opponent's secret Hidden Sphere is locked until Game Over">
                          Secret Sphere
                        </span>
                      )
                    )}
                  </div>
                </div>

                {!p.isBot && (
                  <>
                    <div className="finance-boxes">
                      <div className="fin-box">
                        <div className="fin-label">Capital</div>
                        <div className="fin-val" style={{ color: '#4ade80' }}>
                          {p.finance.capital}
                        </div>
                      </div>
                      <div className="fin-box">
                        <div className="fin-label">Wealth</div>
                        <div className="fin-val" style={{ color: '#facc15' }}>
                          {p.finance.wealth}
                        </div>
                      </div>
                      <div className="fin-box">
                        <div className="fin-label">Debt</div>
                        <div className="fin-val" style={{ color: '#f87171' }}>
                          {p.finance.debt}
                        </div>
                      </div>
                    </div>
                    {isAct && abilities.includes('install_from_any_finance_level') && (
                      <div
                        style={{
                          marginTop: 6,
                          padding: '4px 6px',
                          borderRadius: 5,
                          background: 'rgba(56, 189, 248, 0.12)',
                          border: '1px solid rgba(56, 189, 248, 0.35)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 4,
                          fontSize: 10,
                        }}
                      >
                        <span>
                          <strong>Install Level (TH.055):</strong>
                        </span>
                        <div style={{ display: 'flex', gap: 3 }}>
                          {(
                            [
                              ['auto_debt', 'Auto (Debt→Cap)'],
                              ['debt', 'Debt'],
                              ['wealth', 'Wealth'],
                              ['capital', 'Capital'],
                            ] as const
                          ).map(([val, lbl]) => (
                            <button
                              key={val}
                              type="button"
                              className={`btn btn-sm ${installLevelPref === val ? 'btn-primary' : ''}`}
                              style={{ padding: '1px 5px', fontSize: 10 }}
                              onClick={() => setInstallLevelPref(val)}
                            >
                              {lbl}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}

                {topTT && (
                  <div
                    style={{
                      marginTop: 6,
                      padding: '4px 7px',
                      borderRadius: 5,
                      background: 'var(--bg-panel-alt)',
                      cursor: 'pointer',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      fontSize: 11,
                    }}
                    onClick={() => setInspectCardId(topTT.id)}
                  >
                    <span>
                      <strong>Think Tank:</strong> {topTT.name}
                    </span>
                    <span>
                      <span className={`disc-pip ${topTT.leftDiscipline}`} />{' '}
                      <span className={`disc-pip ${topTT.rightDiscipline}`} />
                    </span>
                  </div>
                )}

                {abilities.length > 0 && (
                  <div style={{ marginTop: 5, fontSize: 10, color: '#38bdf8' }}>
                    <strong>Abilities:</strong> {abilities.map((a) => a.replace(/_/g, ' ')).join(', ')}
                  </div>
                )}

                {p.victoryPile.length > 0 && (
                  <div className="problem-grid" style={{ marginTop: 6 }}>
                    {p.victoryPile.map((pid) => {
                      const pr = PROBLEM_BY_ID[pid];
                      return (
                        <span key={pid} className={`problem-chit-mini ${pr.sphere}`}>
                          {pr.name}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {/* GAME LOG */}
          <div className="panel">
            <div className="panel-title">
              <span>Action Log</span>
              <label style={{ textTransform: 'none', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={autoPlayAi}
                  onChange={(e) => setAutoPlayAi(e.target.checked)}
                  style={{ verticalAlign: 'middle', marginRight: 4 }}
                />
                Auto-run AI seats
              </label>
            </div>
            <div className="log-box">
              {[...state.log].reverse().map((entry, idx) => (
                <div key={idx}>• {entry}</div>
              ))}
            </div>
          </div>
        </aside>
      </main>

      {/* COMMERCIALIZE WORK / VIABILITY PICKER MODAL */}
      {commercializeChoiceSlot && (
        <div className="modal-backdrop" onClick={() => setCommercializeChoiceSlot(null)}>
          <div className="modal-content" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Choose Commercialization Work & Viability</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {(
                commercializeBySlot.get(
                  `${commercializeChoiceSlot.sphere}:${commercializeChoiceSlot.row}`,
                ) ?? []
              ).map((mv, idx) => (
                <button
                  key={idx}
                  className="btn btn-primary"
                  style={{ textAlign: 'left' }}
                  onClick={() => dispatch(mv)}
                >
                  Work: {mv.workFrom.replace(/_/g, ' ')} → {mv.workTo.replace(/_/g, ' ')} | Viability:{' '}
                  {mv.viability.type === 'patents'
                    ? `Patents (${mv.viability.patents.join(' + ')})`
                    : mv.viability.type}
                  {mv.payment?.sellPatents?.length
                    ? ` | Sell Patent(s): ${mv.payment.sellPatents.join(', ')}`
                    : ''}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* RESEARCH WORK PICKER MODAL */}
      {researchChoiceSphere && (
        <div className="modal-backdrop" onClick={() => setResearchChoiceSphere(null)}>
          <div className="modal-content" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>
              Choose Thinker Work in {INFRASTRUCTURES[researchChoiceSphere].name}
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {(researchBySphere.get(researchChoiceSphere) ?? []).map((mv, idx) => (
                <button
                  key={idx}
                  className="btn btn-primary"
                  style={{ textAlign: 'left' }}
                  onClick={() => dispatch(mv)}
                >
                  {mv.workFrom.replace(/_/g, ' ')} → {mv.workTo.replace(/_/g, ' ')}
                  {mv.payment?.sellPatents?.length
                    ? ` (Sell Patent: ${mv.payment.sellPatents.join(', ')})`
                    : ''}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* FUNDRAISE + OPTIONAL DIVESTMENTS MODAL */}
      {fundraiseModalOpen && actingPlayer && (
        <div className="modal-backdrop" onClick={() => setFundraiseModalOpen(false)}>
          <div className="modal-content" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Fundraiser — Optional Divestments (F1a)</h3>
            <p style={{ color: 'var(--text-muted)', fontSize: 12 }}>
              Select any of your Syndications, Employees, or Patents to return to Wealth before
              Collateral and Capital Accumulation:
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 14 }}>
              {SPHERE_ORDER.flatMap((s) =>
                state.market[s].map((slot, r) => {
                  if (!slot || !slot.syndications.includes(actingPlayer)) return null;
                  const key = `${s}:${r}`;
                  return (
                    <label key={key} style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={divestMarketSel.includes(key)}
                        onChange={(e) =>
                          setDivestMarketSel((prev) =>
                            e.target.checked ? [...prev, key] : prev.filter((x) => x !== key),
                          )
                        }
                      />{' '}
                      Syndication: {CARD_BY_ID[slot.cardId].name} ({INFRASTRUCTURES[s].name})
                    </label>
                  );
                }),
              )}

              {SPHERE_ORDER.flatMap((s) => {
                const inf = state.infrastructure[s];
                const items: React.ReactNode[] = [];
                inf.unemployment.forEach((c, uIdx) => {
                  if (c !== actingPlayer) return;
                  const key = `${s}:unemployment:${uIdx}`;
                  items.push(
                    <label key={key} style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={divestEmpSel.includes(key)}
                        onChange={(e) =>
                          setDivestEmpSel((prev) =>
                            e.target.checked ? [...prev, key] : prev.filter((x) => x !== key),
                          )
                        }
                      />{' '}
                      Employee: Unemployed ({INFRASTRUCTURES[s].name})
                    </label>,
                  );
                });
                for (const n of INFRASTRUCTURES[s].nodes) {
                  if (inf.nodes[n.id].employees.includes(actingPlayer)) {
                    const key = `${s}:${n.id}:0`;
                    items.push(
                      <label key={key} style={{ cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={divestEmpSel.includes(key)}
                          onChange={(e) =>
                            setDivestEmpSel((prev) =>
                              e.target.checked ? [...prev, key] : prev.filter((x) => x !== key),
                            )
                          }
                        />{' '}
                        Employee: {n.name} ({INFRASTRUCTURES[s].name})
                      </label>,
                    );
                  }
                }
                return items;
              })}

              {ALL_DISCIPLINES.flatMap((d) =>
                state.patents[d]
                  .filter((c) => c === actingPlayer)
                  .map((_, idx) => (
                    <label key={`pat-${d}-${idx}`} style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={divestPatSel.filter((x) => x === d).length > idx}
                        onChange={(e) => {
                          if (e.target.checked) setDivestPatSel((prev) => [...prev, d]);
                          else {
                            setDivestPatSel((prev) => {
                              const i = prev.indexOf(d);
                              return i === -1 ? prev : [...prev.slice(0, i), ...prev.slice(i + 1)];
                            });
                          }
                        }}
                      />{' '}
                      Patent: {d.replace('_', ' ')}
                    </label>
                  )),
              )}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" onClick={() => setFundraiseModalOpen(false)}>
                Cancel
              </button>
              <button
                className="btn btn-accent"
                onClick={() => {
                  dispatch({
                    type: 'fundraise',
                    player: actingPlayer,
                    divestMarket: divestMarketSel.map((k) => {
                      const [sp, rw] = k.split(':');
                      return { sphere: sp as SphereId, row: Number(rw) };
                    }),
                    divestEmployees: divestEmpSel.map((k) => {
                      const [sp, loc] = k.split(':');
                      return { sphere: sp as SphereId, location: loc as never };
                    }),
                    divestPatents: divestPatSel,
                  });
                  setFundraiseModalOpen(false);
                }}
              >
                Confirm Fundraiser
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LOBBY / NEW GAME MODAL */}
      {showLobbyModal &&
        (offlineMode || !authUser ? (
          <div className="modal-backdrop" onClick={() => setShowLobbyModal(false)}>
            <div className="modal-content" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
              <h3 style={{ marginTop: 0 }}>New Game Configuration</h3>
              <NewGameForm
                initial={gameConfig}
                onStart={(cfg) => {
                  setGameConfig(cfg);
                  setState(createGame(cfg));
                  setHistory([]);
                  setRevealedHidden({});
                  setShowLobbyModal(false);
                }}
                onCancel={() => setShowLobbyModal(false)}
              />
            </div>
          </div>
        ) : (
          <LobbyModal
            user={authUser}
            currentGameId={roomMeta?.gameId ?? activeGameId}
            initialConfig={gameConfig}
            onSelectGame={(gid, inv) => {
              setInviteCode(inv ?? null);
              setActiveGameId(gid);
              setRevealedHidden({});
              setShowLobbyModal(false);
            }}
            onCreatedGame={(room) => {
              applyRoomPayload(room);
              setRevealedHidden({});
              setShowLobbyModal(false);
            }}
            onClose={() => setShowLobbyModal(false)}
          />
        ))}

      {/* ACCOUNT & MCP API KEYS MODAL */}
      {showAccountModal && authUser && (
        <AccountModal
          user={authUser}
          onClose={() => setShowAccountModal(false)}
          onLoggedOut={() => {
            setShowAccountModal(false);
            setAuthUser(null);
            setRoomMeta(null);
            setMyColors([]);
          }}
        />
      )}

      {/* CARD / IMAGE INSPECTOR */}
      <InspectModal
        cardId={inspectCardId}
        imageSrc={inspectImage?.src}
        title={inspectImage?.title}
        onClose={() => {
          setInspectCardId(null);
          setInspectImage(null);
        }}
      />
    </div>
  );
};

const NewGameForm: React.FC<{
  initial: GameConfig;
  onStart: (cfg: GameConfig) => void;
  onCancel: () => void;
}> = ({ initial, onStart, onCancel }) => {
  const [playerCount, setPlayerCount] = useState<1 | 2 | 3 | 4>(initial.playerCount);
  const [soloDifficulty, setSoloDifficulty] = useState<'easy' | 'hard'>(
    initial.soloDifficulty ?? 'hard',
  );
  const [beginnerVariant, setBeginnerVariant] = useState<boolean>(
    initial.beginnerVariant ?? false,
  );
  const [shortGameVariant, setShortGameVariant] = useState<boolean>(
    initial.shortGameVariant ?? false,
  );
  const [seed, setSeed] = useState<number>(() => Math.floor(Math.random() * 100000));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div>
        <label style={{ display: 'block', marginBottom: 4, fontWeight: 700 }}>Player Count</label>
        <div style={{ display: 'flex', gap: 6 }}>
          {([1, 2, 3, 4] as const).map((n) => (
            <button
              key={n}
              type="button"
              className={`btn ${playerCount === n ? 'btn-primary' : ''}`}
              onClick={() => setPlayerCount(n)}
            >
              {n === 1 ? '1P Solo (Exoglobal)' : `${n} Players`}
            </button>
          ))}
        </div>
      </div>

      {playerCount === 1 && (
        <div>
          <label style={{ display: 'block', marginBottom: 4, fontWeight: 700 }}>
            Exoglobal Difficulty (K2)
          </label>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className={`btn ${soloDifficulty === 'easy' ? 'btn-primary' : ''}`}
              onClick={() => setSoloDifficulty('easy')}
            >
              Easy (3 Bots)
            </button>
            <button
              type="button"
              className={`btn ${soloDifficulty === 'hard' ? 'btn-primary' : ''}`}
              onClick={() => setSoloDifficulty('hard')}
            >
              Hard (2 Bots)
            </button>
          </div>
        </div>
      )}

      {playerCount > 1 && (
        <>
          <label style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={beginnerVariant}
              onChange={(e) => setBeginnerVariant(e.target.checked)}
            />{' '}
            Beginner’s Game Variant (C8: no Syndication required, Abilities inactive)
          </label>
          {playerCount < 4 && (
            <label style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={shortGameVariant}
                onChange={(e) => setShortGameVariant(e.target.checked)}
              />{' '}
              Short Game Variant (C9: compact Market & Deck for 2–3 players)
            </label>
          )}
        </>
      )}

      <div>
        <label style={{ display: 'block', marginBottom: 4, fontWeight: 700 }}>RNG Seed</label>
        <input
          type="number"
          value={seed}
          onChange={(e) => setSeed(Number(e.target.value) || 1)}
          style={{
            padding: '6px 10px',
            borderRadius: 6,
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-panel-alt)',
            color: '#fff',
            width: '100%',
          }}
        />
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 6 }}>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-accent"
          onClick={() =>
            onStart({
              playerCount,
              soloDifficulty,
              beginnerVariant: playerCount > 1 ? beginnerVariant : false,
              shortGameVariant: playerCount > 1 ? shortGameVariant : false,
              seed,
            })
          }
        >
          Start Game
        </button>
      </div>
    </div>
  );
};
