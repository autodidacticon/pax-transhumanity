import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { PaxDatabase } from '../src/server/db';
import { createPaxHttpController } from '../src/server/httpApp';

interface TestServerHandle {
  baseUrl: string;
  db: PaxDatabase;
  close: () => Promise<void>;
}

const activeHandles: TestServerHandle[] = [];

async function startTestServer(opts?: { authRateLimitMax?: number }): Promise<TestServerHandle> {
  const db = new PaxDatabase(':memory:');
  const controller = createPaxHttpController({
    db,
    authRateLimitMax: opts?.authRateLimitMax ?? 25,
    authRateLimitWindowMs: 60_000,
  });
  const server = http.createServer((req, res) => {
    controller.middleware(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const handle: TestServerHandle = {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    db,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      controller.close();
    },
  };
  activeHandles.push(handle);
  return handle;
}

afterEach(async () => {
  while (activeHandles.length > 0) {
    const h = activeHandles.pop()!;
    await h.close();
  }
});

function extractCookiePair(res: Response): string {
  const raw = res.headers.get('set-cookie');
  expect(raw).toBeTruthy();
  expect(raw).toContain('HttpOnly');
  expect(raw).toContain('SameSite=Lax');
  return raw!.split(';')[0];
}

describe('Self-Hosted Authentication, CSRF, Rate Limiting & OAuth PKCE', () => {
  it('registers, authenticates, blocks CSRF & brute force, and revokes sessions on logout', async () => {
    const srv = await startTestServer({ authRateLimitMax: 4 });

    // 1. Unauthenticated /api/games returns 401
    const unauthGames = await fetch(`${srv.baseUrl}/api/games`);
    expect(unauthGames.status).toBe(401);

    // 2. Password validation check
    const shortPw = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pax-Requested-With': '1' },
      body: JSON.stringify({
        email: 'ada@example.com',
        password: 'short',
        displayName: 'Ada',
      }),
    });
    expect(shortPw.status).toBe(400);

    // 3. Register valid account -> sets HttpOnly session cookie
    const regRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pax-Requested-With': '1' },
      body: JSON.stringify({
        email: 'Ada@Example.com',
        password: 'correct-horse-battery-staple',
        displayName: 'Ada Lovelace',
      }),
    });
    expect(regRes.status).toBe(201);
    const cookie = extractCookiePair(regRes);

    // 4. Duplicate email rejected with 409
    const dupRes = await fetch(`${srv.baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pax-Requested-With': '1' },
      body: JSON.stringify({
        email: 'ada@example.com',
        password: 'another-valid-password',
        displayName: 'Ada Clone',
      }),
    });
    expect(dupRes.status).toBe(409);

    // 5. /api/auth/me returns normalized user
    const meRes = await fetch(`${srv.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookie },
    });
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as { user: { email: string; displayName: string } };
    expect(meJson.user.email).toBe('ada@example.com');
    expect(meJson.user.displayName).toBe('Ada Lovelace');

    // 6. Cross-origin CSRF attempt without X-Pax-Requested-With is blocked (403)
    const csrfRes = await fetch(`${srv.baseUrl}/api/games`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Origin: 'https://evil-attacker.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ config: { playerCount: 2 } }),
    });
    expect(csrfRes.status).toBe(403);

    // 7. Logout revokes session token on server
    const logoutRes = await fetch(`${srv.baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie, 'X-Pax-Requested-With': '1' },
    });
    expect(logoutRes.status).toBe(200);

    const afterLogout = await fetch(`${srv.baseUrl}/api/games`, {
      headers: { Cookie: cookie },
    });
    expect(afterLogout.status).toBe(401);

    // 8. Rate limiting kicks in on repeated login attempts
    for (let i = 0; i < 4; i++) {
      const badLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Pax-Requested-With': '1' },
        body: JSON.stringify({ email: 'ada@example.com', password: 'wrong-password-123' }),
      });
      expect(badLogin.status).toBe(401);
    }
    const limitedLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Pax-Requested-With': '1' },
      body: JSON.stringify({ email: 'ada@example.com', password: 'correct-horse-battery-staple' }),
    });
    expect(limitedLogin.status).toBe(429);
    expect(limitedLogin.headers.get('retry-after')).toBeTruthy();
  });

  it('manages single-use OAuth PKCE states and links OAuth profiles cleanly', () => {
    const db = new PaxDatabase(':memory:');
    try {
      const { state, codeChallenge } = db.createOAuthState({
        provider: 'github',
        redirectTo: '/?game=room_42',
      });
      expect(state.length).toBeGreaterThan(16);
      expect(codeChallenge.length).toBeGreaterThan(20);

      // Wrong provider cannot consume state
      expect(db.consumeOAuthState(state, 'google')).toBeNull();

      // Re-create and consume once
      const second = db.createOAuthState({ provider: 'github', redirectTo: '/?game=room_42' });
      const consumed = db.consumeOAuthState(second.state, 'github');
      expect(consumed?.redirectTo).toBe('/?game=room_42');
      expect(consumed?.codeVerifier.length).toBeGreaterThan(20);

      // Replay fails (single-use)
      expect(db.consumeOAuthState(second.state, 'github')).toBeNull();

      // Upserting OAuth user creates and reuses account
      const u1 = db.upsertOAuthUser({
        provider: 'github',
        providerUserId: 'gh_999',
        email: 'grace@hopper.dev',
        displayName: 'Grace Hopper',
      });
      const u2 = db.upsertOAuthUser({
        provider: 'github',
        providerUserId: 'gh_999',
        email: 'grace@hopper.dev',
        displayName: 'Grace Hopper',
      });
      expect(u1.id).toBe(u2.id);
    } finally {
      db.close();
    }
  });
});

describe('Multiplayer Seat Ownership, Secret Redaction (REST + SSE) & MCP API Keys', () => {
  it('redacts opponent Hidden Spheres across REST, SSE, and MCP while enforcing seat turns', async () => {
    const srv = await startTestServer();

    const registerPlayer = async (email: string, displayName: string) => {
      const res = await fetch(`${srv.baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Pax-Requested-With': '1' },
        body: JSON.stringify({ email, password: 'super-secret-password', displayName }),
      });
      expect(res.status).toBe(201);
      return extractCookiePair(res);
    };

    const adaCookie = await registerPlayer('ada@pax.io', 'Ada');
    const charlesCookie = await registerPlayer('charles@pax.io', 'Charles');

    // 1. Ada creates a 2P Multiplayer game with autoPickHiddenSpheres: true
    // Turn order in 2P is ['blue', 'red']; Ada auto-claims 'blue'.
    const createRes = await fetch(`${srv.baseUrl}/api/games`, {
      method: 'POST',
      headers: {
        Cookie: adaCookie,
        'Content-Type': 'application/json',
        'X-Pax-Requested-With': '1',
      },
      body: JSON.stringify({
        title: 'London Analytical Club',
        mode: 'multiplayer',
        visibility: 'unlisted',
        config: { playerCount: 2, seed: 2026, autoPickHiddenSpheres: true },
      }),
    });
    expect(createRes.status).toBe(201);
    const createdRoom = (await createRes.json()) as {
      gameId: string;
      myColors: string[];
      state: {
        drawDeck: number[];
        players: {
          blue: { hiddenSphere: string | null };
          red: { hiddenSphere: string | null };
        };
      };
    };
    const gameId = createdRoom.gameId;
    expect(createdRoom.myColors).toEqual(['blue']);
    expect(createdRoom.state.players.blue.hiddenSphere).toBeTruthy();
    expect(createdRoom.state.players.red.hiddenSphere).toBeNull();
    // Face-down drawDeck IDs are masked on the wire while preserving deck length
    expect(createdRoom.state.drawDeck.length).toBeGreaterThan(20);
    expect(createdRoom.state.drawDeck.every((id) => id === 0)).toBe(true);

    // 2. Charles cannot steal Ada's claimed 'blue' seat (409), so he claims 'red'
    const stealRes = await fetch(`${srv.baseUrl}/api/games/${gameId}/seats`, {
      method: 'POST',
      headers: {
        Cookie: charlesCookie,
        'Content-Type': 'application/json',
        'X-Pax-Requested-With': '1',
      },
      body: JSON.stringify({ color: 'blue', action: 'claim' }),
    });
    expect(stealRes.status).toBe(409);

    const claimRedRes = await fetch(`${srv.baseUrl}/api/games/${gameId}/seats`, {
      method: 'POST',
      headers: {
        Cookie: charlesCookie,
        'Content-Type': 'application/json',
        'X-Pax-Requested-With': '1',
      },
      body: JSON.stringify({ color: 'red', action: 'claim' }),
    });
    expect(claimRedRes.status).toBe(200);
    const charlesView = (await claimRedRes.json()) as {
      myColors: string[];
      hiddenSphereReady: { blue?: boolean; red?: boolean };
      state: {
        players: {
          blue: { hiddenSphere: string | null };
          red: { hiddenSphere: string | null };
        };
      };
    };
    expect(charlesView.myColors).toEqual(['red']);
    expect(charlesView.state.players.red.hiddenSphere).toBeTruthy();
    expect(charlesView.state.players.blue.hiddenSphere).toBeNull();
    expect(charlesView.hiddenSphereReady.blue).toBe(true);

    // 3. Open SSE stream as Charles and verify live updates stay redacted for Charles!
    const ssePayloads: Array<{
      version: number;
      blueHidden: string | null;
      redHidden: string | null;
    }> = [];
    const sseAbort = new AbortController();
    const ssePromise = (async () => {
      const sseRes = await fetch(`${srv.baseUrl}/api/events?gameId=${gameId}`, {
        headers: { Cookie: charlesCookie },
        signal: sseAbort.signal,
      });
      expect(sseRes.status).toBe(200);
      const reader = sseRes.body!.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let sepIdx: number;
        while ((sepIdx = buf.indexOf('\n\n')) !== -1) {
          const frame = buf.slice(0, sepIdx);
          buf = buf.slice(sepIdx + 2);
          if (frame.startsWith('data: ')) {
            const parsed = JSON.parse(frame.slice(6)) as {
              meta: { version: number };
              state: {
                players: {
                  blue: { hiddenSphere: string | null };
                  red: { hiddenSphere: string | null };
                };
              };
            };
            ssePayloads.push({
              version: parsed.meta.version,
              blueHidden: parsed.state.players.blue.hiddenSphere,
              redHidden: parsed.state.players.red.hiddenSphere,
            });
          }
        }
      }
    })().catch(() => {});

    // Wait briefly for initial SSE snapshot
    await new Promise((r) => setTimeout(r, 60));
    expect(ssePayloads.length).toBeGreaterThanOrEqual(1);
    expect(ssePayloads[0].blueHidden).toBeNull();
    expect(ssePayloads[0].redHidden).toBeTruthy();

    // 4. Charles tries to submit an action during Ada's ('blue') turn -> rejected with 403!
    const illegalTurnRes = await fetch(`${srv.baseUrl}/api/games/${gameId}/action`, {
      method: 'POST',
      headers: {
        Cookie: charlesCookie,
        'Content-Type': 'application/json',
        'X-Pax-Requested-With': '1',
      },
      body: JSON.stringify({ action: { type: 'fundraise', player: 'blue' } }),
    });
    expect(illegalTurnRes.status).toBe(403);

    // 5. Unauthenticated /mcp request is rejected with 401
    const unauthMcp = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }),
    });
    expect(unauthMcp.status).toBe(401);

    // 6. Both players generate personal MCP API keys (`pax_sk_...`)
    const createKey = async (cookie: string, name: string) => {
      const r = await fetch(`${srv.baseUrl}/api/auth/api-keys`, {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
          'X-Pax-Requested-With': '1',
        },
        body: JSON.stringify({ name }),
      });
      expect(r.status).toBe(201);
      const j = (await r.json()) as { key: { id: string; plaintext: string } };
      expect(j.key.plaintext.startsWith('pax_sk_')).toBe(true);
      return j.key;
    };

    const adaKey = await createKey(adaCookie, 'Ada Agent');
    const charlesKey = await createKey(charlesCookie, 'Charles Agent');

    const adaMcp = new Client({ name: 'ada-mcp', version: '1.0.0' });
    await adaMcp.connect(
      new StreamableHTTPClientTransport(new URL(`${srv.baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${adaKey.plaintext}` } },
      }),
    );

    const charlesMcp = new Client({ name: 'charles-mcp', version: '1.0.0' });
    await charlesMcp.connect(
      new StreamableHTTPClientTransport(new URL(`${srv.baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${charlesKey.plaintext}` } },
      }),
    );

    try {
      // Charles's MCP client tries to bypass redaction with hideSecrets: false -> server still redacts Ada!
      const charlesMcpState = await charlesMcp.callTool({
        name: 'pax_get_state',
        arguments: { gameId, hideSecrets: false },
      });
      const charlesSc = charlesMcpState.structuredContent as {
        state: {
          players: {
            blue: { hiddenSphere: string | null };
            red: { hiddenSphere: string | null };
          };
        };
      };
      expect(charlesSc.state.players.blue.hiddenSphere).toBeNull();
      expect(charlesSc.state.players.red.hiddenSphere).toBeTruthy();

      // Charles's MCP client tries to act on Ada's turn -> blocked!
      const charlesIllegalMcpMove = await charlesMcp.callTool({
        name: 'pax_apply_action',
        arguments: { gameId, actionIndex: 0 },
      });
      expect(charlesIllegalMcpMove.isError).toBe(true);

      // Ada's MCP client executes Fundraise on Ada's turn -> succeeds and pushes redacted SSE to Charles!
      const adaMcpMove = await adaMcp.callTool({
        name: 'pax_apply_action',
        arguments: { gameId, action: { type: 'fundraise', player: 'blue' } },
      });
      expect(adaMcpMove.isError).toBeFalsy();

      await new Promise((r) => setTimeout(r, 60));
      expect(ssePayloads.length).toBeGreaterThanOrEqual(2);
      const latestSse = ssePayloads[ssePayloads.length - 1];
      expect(latestSse.blueHidden).toBeNull();
      expect(latestSse.redHidden).toBeTruthy();
    } finally {
      await adaMcp.close();
      await charlesMcp.close();
      sseAbort.abort();
      await ssePromise;
    }

    // 7. Revoking Ada's API key immediately blocks /mcp access with that key
    const revokeRes = await fetch(`${srv.baseUrl}/api/auth/api-keys/${adaKey.id}`, {
      method: 'DELETE',
      headers: { Cookie: adaCookie, 'X-Pax-Requested-With': '1' },
    });
    expect(revokeRes.status).toBe(200);

    const revokedMcpCheck = await fetch(`${srv.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${adaKey.plaintext}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 2 }),
    });
    expect(revokedMcpCheck.status).toBe(401);
  });
});
