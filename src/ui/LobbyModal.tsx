import React, { useEffect, useState } from 'react';
import { GameConfig } from '../engine';
import {
  AuthUser,
  createGameRoomApi,
  GameMode,
  GameRoomPayload,
  GameRoomSummary,
  GameVisibility,
  listGames,
} from './api';

interface LobbyModalProps {
  user: AuthUser;
  currentGameId: string | null;
  initialConfig: GameConfig;
  onSelectGame: (gameId: string, inviteCode?: string | null) => void;
  onCreatedGame: (room: GameRoomPayload) => void;
  onClose: () => void;
}

export const LobbyModal: React.FC<LobbyModalProps> = ({
  user,
  currentGameId,
  initialConfig,
  onSelectGame,
  onCreatedGame,
  onClose,
}) => {
  const [tab, setTab] = useState<'browse' | 'create'>('browse');
  const [games, setGames] = useState<GameRoomSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [joinInput, setJoinInput] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Create Game Form State
  const [title, setTitle] = useState(`${user.displayName}'s Table`);
  const [mode, setMode] = useState<GameMode>('multiplayer');
  const [visibility, setVisibility] = useState<GameVisibility>('unlisted');
  const [playerCount, setPlayerCount] = useState<1 | 2 | 3 | 4>(initialConfig.playerCount);
  const [soloDifficulty, setSoloDifficulty] = useState<'easy' | 'hard'>(
    initialConfig.soloDifficulty ?? 'hard',
  );
  const [beginnerVariant, setBeginnerVariant] = useState<boolean>(
    initialConfig.beginnerVariant ?? false,
  );
  const [shortGameVariant, setShortGameVariant] = useState<boolean>(
    initialConfig.shortGameVariant ?? false,
  );
  const [seed, setSeed] = useState<number>(() => Math.floor(Math.random() * 100000));
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    setLoading(true);
    listGames()
      .then((g) => setGames(g))
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, []);

  const handleJoinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = joinInput.trim();
    if (!raw) return;
    try {
      if (raw.includes('://') || raw.startsWith('?')) {
        const u = new URL(raw, window.location.origin);
        const gid = u.searchParams.get('game');
        const inv = u.searchParams.get('invite');
        if (gid) {
          onSelectGame(gid, inv);
          return;
        }
      }
    } catch {
      // treat as plain gameId
    }
    onSelectGame(raw, null);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const effectiveMode: GameMode = playerCount === 1 ? 'hotseat' : mode;
      const created = await createGameRoomApi({
        title,
        mode: effectiveMode,
        visibility,
        config: {
          playerCount,
          soloDifficulty,
          beginnerVariant: playerCount > 1 ? beginnerVariant : false,
          shortGameVariant: playerCount > 1 && playerCount < 4 ? shortGameVariant : false,
          seed,
        },
      });
      onCreatedGame(created);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-content" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>Games & Multiplayer Lobby</h3>
          <button className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="auth-tabs" style={{ marginTop: 12 }}>
          <button
            type="button"
            className={`auth-tab ${tab === 'browse' ? 'active' : ''}`}
            onClick={() => setTab('browse')}
          >
            Active Rooms ({games.length})
          </button>
          <button
            type="button"
            className={`auth-tab ${tab === 'create' ? 'active' : ''}`}
            onClick={() => setTab('create')}
          >
            + Create New Game
          </button>
        </div>

        {error && <div className="auth-error">{error}</div>}

        {tab === 'browse' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <form onSubmit={handleJoinSubmit} style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                placeholder="Paste invite link or Room ID (e.g. game_...)"
                value={joinInput}
                onChange={(e) => setJoinInput(e.target.value)}
                className="text-input"
                style={{ flex: 1 }}
              />
              <button type="submit" className="btn btn-primary">
                Join Room
              </button>
            </form>

            {loading ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Loading rooms...</div>
            ) : games.length === 0 ? (
              <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
                No games yet. Click &ldquo;+ Create New Game&rdquo; to start one!
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {games.map((g) => {
                  const isCurrent = g.gameId === currentGameId;
                  const seatSummary = Object.entries(g.seats)
                    .map(([color, s]) =>
                      s?.type === 'human'
                        ? `${color}: ${s.displayName}`
                        : s?.type === 'ai'
                          ? `${color}: AI`
                          : `${color}: Open`,
                    )
                    .join(' · ');

                  return (
                    <div
                      key={g.gameId}
                      style={{
                        padding: 10,
                        borderRadius: 8,
                        background: isCurrent ? 'rgba(56, 189, 248, 0.12)' : 'var(--bg-panel-alt)',
                        border: `1px solid ${isCurrent ? '#38bdf8' : 'var(--border-subtle)'}`,
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 10,
                      }}
                    >
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <strong>{g.title}</strong>
                          <span className="badge">
                            {g.soloMode ? '1P Solo' : `${g.playerCount}P`} ·{' '}
                            {g.mode === 'multiplayer' ? 'Multiplayer' : 'Hotseat'}
                          </span>
                          <span className="badge">
                            {g.phase === 'game_over' ? 'Finished' : `Round ${g.round}`}
                          </span>
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                          {seatSummary || `Host: ${g.ownerDisplayName ?? 'System'}`}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`btn btn-sm ${isCurrent ? '' : 'btn-primary'}`}
                        onClick={() => onSelectGame(g.gameId)}
                      >
                        {isCurrent ? 'Active' : 'Open'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleCreate(e)}
            style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
          >
            <div>
              <label style={{ display: 'block', marginBottom: 4, fontWeight: 700 }}>
                Room Title
              </label>
              <input
                type="text"
                required
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="text-input"
                style={{ width: '100%' }}
              />
            </div>

            <div>
              <label style={{ display: 'block', marginBottom: 4, fontWeight: 700 }}>
                Player Count
              </label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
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

            {playerCount > 1 && (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', marginBottom: 4, fontWeight: 700 }}>
                    Seat Control Mode
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${mode === 'multiplayer' ? 'btn-primary' : ''}`}
                      onClick={() => setMode('multiplayer')}
                    >
                      Online Multiplayer
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${mode === 'hotseat' ? 'btn-primary' : ''}`}
                      onClick={() => setMode('hotseat')}
                    >
                      Hotseat (1 Screen)
                    </button>
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', marginBottom: 4, fontWeight: 700 }}>
                    Room Visibility
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${visibility === 'unlisted' ? 'btn-primary' : ''}`}
                      onClick={() => setVisibility('unlisted')}
                    >
                      Invite Link
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${visibility === 'public' ? 'btn-primary' : ''}`}
                      onClick={() => setVisibility('public')}
                    >
                      Public Lobby
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${visibility === 'private' ? 'btn-primary' : ''}`}
                      onClick={() => setVisibility('private')}
                    >
                      Private
                    </button>
                  </div>
                </div>
              </div>
            )}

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
                className="text-input"
                style={{ width: '100%' }}
              />
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-accent" disabled={creating}>
                {creating ? 'Creating...' : 'Start Game'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
