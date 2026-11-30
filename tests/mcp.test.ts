import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it } from 'vitest';
import { applyAction, createGame } from '../src/engine';
import { handleMcpHttpRequest } from '../src/mcp/httpHandler';
import { GameStore } from '../src/mcp/store';

const tempFiles: string[] = [];

function makeTempStorePath(): string {
  const p = path.join(
    os.tmpdir(),
    `pax-mcp-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`,
  );
  tempFiles.push(p);
  return p;
}

afterEach(() => {
  for (const f of tempFiles.splice(0)) {
    try {
      fs.unlinkSync(f);
    } catch {
      // ignore
    }
  }
});

describe('Josephson Computers (#055) Bottom-Up Installation', () => {
  it('automatically installs from Debt first (3/0/1 + $3 Hire -> 0/3/0) when #055 is in Think Tank', () => {
    let state = createGame({
      playerCount: 1,
      soloDifficulty: 'easy',
      seed: 999,
      autoPickHiddenSpheres: true,
    });
    state.players.blue!.finance = { capital: 3, wealth: 0, debt: 1 };
    state.players.blue!.poolAgents = 10;
    state.players.blue!.thinkTank.push(55); // #055 Josephson Computers

    state = applyAction(state, {
      type: 'hire',
      player: 'blue',
      sphere: 'developing_world',
      targetNode: 'corruption',
      source: 'finance',
    });

    // $3 shifts 3 Capital -> 3 Wealth (0/3/1), then #055 installs Employee from Debt -> 0/3/0!
    expect(state.players.blue!.finance).toEqual({ capital: 0, wealth: 3, debt: 0 });

    // Also honors explicit installFrom override (e.g. choosing Wealth instead of Debt)
    let customState = createGame({
      playerCount: 1,
      soloDifficulty: 'easy',
      seed: 999,
      autoPickHiddenSpheres: true,
    });
    customState.players.blue!.finance = { capital: 3, wealth: 0, debt: 1 };
    customState.players.blue!.poolAgents = 10;
    customState.players.blue!.thinkTank.push(55);

    customState = applyAction(customState, {
      type: 'hire',
      player: 'blue',
      sphere: 'developing_world',
      targetNode: 'corruption',
      source: 'finance',
      payment: { installFrom: ['wealth'] },
    });
    expect(customState.players.blue!.finance).toEqual({ capital: 0, wealth: 2, debt: 1 });
  });
});

describe('MCP Server Integration (Streamable HTTP & Stdio)', () => {
  it('serves tools and resources over Streamable HTTP (/mcp) and executes gameplay end-to-end', async () => {
    const storePath = makeTempStorePath();
    const store = new GameStore(storePath);

    const httpServer = http.createServer((req, res) => {
      void handleMcpHttpRequest(req, res, store);
    });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const addr = httpServer.address() as { port: number };
    const url = new URL(`http://127.0.0.1:${addr.port}/mcp`);

    const client = new Client({ name: 'test-http-client', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(url);
    await client.connect(transport);

    try {
      // 1. Discover tools & resources
      const { tools } = await client.listTools();
      const toolNames = tools.map((t) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          'pax_get_state',
          'pax_get_legal_actions',
          'pax_apply_action',
          'pax_new_game',
          'pax_step_ai',
          'pax_undo',
          'pax_list_games',
          'pax_lookup_card',
          'pax_lookup_reference',
        ]),
      );

      const { resources } = await client.listResources();
      expect(resources.map((r) => r.uri)).toContain('pax://games/default/state');

      // 2. Start a new 2P game with autoPickHiddenSpheres
      const newGameRes = await client.callTool({
        name: 'pax_new_game',
        arguments: {
          gameId: 'match-1',
          playerCount: 2,
          seed: 777,
          autoPickHiddenSpheres: true,
        },
      });
      expect(newGameRes.isError).toBeFalsy();

      // 3. List legal actions
      const legalRes = await client.callTool({
        name: 'pax_get_legal_actions',
        arguments: { gameId: 'match-1', actionTypeFilter: 'syndicate' },
      });
      const sc = legalRes.structuredContent as {
        actions: { actionIndex: number; type: string }[];
      };
      expect(sc.actions.length).toBeGreaterThan(0);

      // 4. Execute action by actionIndex
      const applyRes = await client.callTool({
        name: 'pax_apply_action',
        arguments: {
          gameId: 'match-1',
          actionIndex: sc.actions[0].actionIndex,
        },
      });
      expect(applyRes.isError).toBeFalsy();

      // 5. Step AI and Undo
      const aiRes = await client.callTool({
        name: 'pax_step_ai',
        arguments: { gameId: 'match-1', steps: 2 },
      });
      expect(aiRes.isError).toBeFalsy();

      const undoRes = await client.callTool({
        name: 'pax_undo',
        arguments: { gameId: 'match-1' },
      });
      expect(undoRes.isError).toBeFalsy();

      // 6. Lookup Josephson Computers (#55)
      const cardRes = await client.callTool({
        name: 'pax_lookup_card',
        arguments: { query: 'Josephson' },
      });
      const cardSc = cardRes.structuredContent as { cards: { id: number }[] };
      expect(cardSc.cards[0].id).toBe(55);

      // 7. Secret redaction check
      const stateRes = await client.callTool({
        name: 'pax_get_state',
        arguments: { gameId: 'match-1', viewerPlayer: 'blue', hideSecrets: true },
      });
      const stateSc = stateRes.structuredContent as {
        state: { players: { blue: { hiddenSphere: string }; red: { hiddenSphere: string | null } } };
      };
      expect(stateSc.state.players.blue.hiddenSphere).toBeTruthy();
      expect(stateSc.state.players.red.hiddenSphere).toBeNull();
    } finally {
      await client.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  it('connects and executes tools over Stdio transport (dist-mcp/stdio.mjs)', async () => {
    const storePath = makeTempStorePath();
    const stdioScript = path.resolve(process.cwd(), 'dist-mcp/stdio.mjs');
    expect(fs.existsSync(stdioScript)).toBe(true);

    const client = new Client({ name: 'test-stdio-client', version: '1.0.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [stdioScript],
      env: { ...process.env, PAX_STORE_PATH: storePath },
    });

    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBe(9);

      const res = await client.callTool({
        name: 'pax_new_game',
        arguments: { playerCount: 1, soloDifficulty: 'easy', seed: 1234 },
      });
      expect(res.isError).toBeFalsy();
    } finally {
      await client.close();
    }
  });
});
