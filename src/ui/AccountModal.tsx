import React, { useEffect, useState } from 'react';
import {
  ApiKeyRecord,
  AuthUser,
  createApiKey,
  CreatedApiKey,
  listApiKeys,
  logoutAccount,
  revokeApiKey,
} from './api';

interface AccountModalProps {
  user: AuthUser;
  onClose: () => void;
  onLoggedOut: () => void;
}

export const AccountModal: React.FC<AccountModalProps> = ({ user, onClose, onLoggedOut }) => {
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [newKeyName, setNewKeyName] = useState('Antigravity / Claude MCP');
  const [createdKey, setCreatedKey] = useState<CreatedApiKey | null>(null);
  const [copiedField, setCopiedField] = useState<'key' | 'config' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refreshKeys = async () => {
    setLoading(true);
    try {
      const list = await listApiKeys();
      setKeys(list);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshKeys();
  }, []);

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const created = await createApiKey(newKeyName);
      setCreatedKey(created);
      setNewKeyName('');
      await refreshKeys();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleRevoke = async (id: string) => {
    setError(null);
    try {
      await revokeApiKey(id);
      if (createdKey?.id === id) setCreatedKey(null);
      await refreshKeys();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleLogout = async () => {
    await logoutAccount().catch(() => {});
    onLoggedOut();
  };

  const mcpUrl = `${window.location.origin}/mcp`;
  const sampleMcpConfig = JSON.stringify(
    {
      mcpServers: {
        'pax-transhumanity': {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${createdKey?.plaintext ?? 'pax_sk_YOUR_API_KEY'}`,
          },
        },
      },
    },
    null,
    2,
  );

  const copyText = (text: string, field: 'key' | 'config') => {
    void navigator.clipboard?.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-content" style={{ maxWidth: 600 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>Account & MCP API Keys</h3>
          <button className="btn btn-sm" onClick={onClose}>
            Close
          </button>
        </div>

        <div
          style={{
            marginTop: 12,
            padding: 12,
            borderRadius: 8,
            background: 'var(--bg-panel-alt)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <div>
            <div style={{ fontWeight: 700, fontSize: 14 }}>{user.displayName}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{user.email}</div>
          </div>
          <button className="btn" onClick={() => void handleLogout()}>
            Sign Out
          </button>
        </div>

        <h4 style={{ margin: '18px 0 6px' }}>Personal MCP API Keys</h4>
        <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--text-muted)' }}>
          Generate a Bearer key so AI agents (Antigravity, Claude Desktop, Cursor) can connect to{' '}
          <code>{mcpUrl}</code> as your player account while respecting seat turns and Hidden Sphere
          privacy.
        </p>

        {error && <div className="auth-error">{error}</div>}

        <form
          onSubmit={(e) => void handleCreateKey(e)}
          style={{ display: 'flex', gap: 8, marginBottom: 12 }}
        >
          <input
            type="text"
            required
            maxLength={60}
            placeholder="Key label (e.g. Antigravity Agent)"
            value={newKeyName}
            onChange={(e) => setNewKeyName(e.target.value)}
            className="text-input"
            style={{ flex: 1 }}
          />
          <button type="submit" className="btn btn-accent">
            Generate Key
          </button>
        </form>

        {createdKey && (
          <div
            style={{
              padding: 12,
              borderRadius: 8,
              background: 'rgba(34, 197, 94, 0.12)',
              border: '1px solid rgba(74, 222, 128, 0.45)',
              marginBottom: 14,
            }}
          >
            <div style={{ fontWeight: 700, color: '#4ade80', marginBottom: 6 }}>
              Copy your new API key now — it will not be shown again:
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
              <code
                style={{
                  flex: 1,
                  padding: '6px 8px',
                  borderRadius: 6,
                  background: '#090d16',
                  overflowX: 'auto',
                  fontSize: 12,
                }}
              >
                {createdKey.plaintext}
              </code>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => copyText(createdKey.plaintext, 'key')}
              >
                {copiedField === 'key' ? 'Copied!' : 'Copy Key'}
              </button>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 4,
              }}
            >
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                MCP Client Configuration (<code>mcp_config.json</code>):
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => copyText(sampleMcpConfig, 'config')}
              >
                {copiedField === 'config' ? 'Copied!' : 'Copy JSON'}
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                padding: 8,
                borderRadius: 6,
                background: '#090d16',
                fontSize: 11,
                overflowX: 'auto',
              }}
            >
              {sampleMcpConfig}
            </pre>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {loading ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>Loading keys...</div>
          ) : keys.length === 0 ? (
            <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
              No active MCP API keys yet.
            </div>
          ) : (
            keys.map((k) => (
              <div
                key={k.id}
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  background: 'var(--bg-panel-alt)',
                  border: '1px solid var(--border-subtle)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: 12 }}>
                    {k.name}{' '}
                    <code style={{ color: 'var(--text-muted)', fontWeight: 400 }}>
                      ({k.keyPrefix}…)
                    </code>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                    Created {new Date(k.createdAt).toLocaleDateString()} ·{' '}
                    {k.lastUsedAt
                      ? `Last used ${new Date(k.lastUsedAt).toLocaleString()}`
                      : 'Never used'}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ borderColor: 'rgba(248, 113, 113, 0.45)', color: '#f87171' }}
                  onClick={() => void handleRevoke(k.id)}
                >
                  Revoke
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
