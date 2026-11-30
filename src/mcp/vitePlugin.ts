import type { Plugin } from 'vite';
import { PaxDatabase } from '../server/db';
import { createPaxHttpController } from '../server/httpApp';

/**
 * Vite plugin mounting the full authenticated Pax Transhumanity HTTP controller:
 * - `/api/auth/*` (Email/Password, GitHub/Google OAuth2, Sessions, MCP API Keys)
 * - `/api/games/*` & `/api/events` (Multiplayer rooms, seats, viewer-redacted SSE)
 * - `/mcp` (Authenticated Streamable HTTP MCP endpoint)
 */
export function paxMcpAndApiPlugin(db?: PaxDatabase): Plugin {
  let controller: ReturnType<typeof createPaxHttpController> | null = null;

  const ensureController = () => {
    if (!controller) {
      controller = createPaxHttpController({ db });
    }
    return controller;
  };

  return {
    name: 'pax-mcp-and-api',
    configureServer(server) {
      const ctrl = ensureController();
      server.middlewares.use((req, res, next) => {
        ctrl.middleware(req, res, next);
      });
      server.httpServer?.once('close', () => {
        controller?.close();
        controller = null;
      });
    },
    configurePreviewServer(server) {
      const ctrl = ensureController();
      server.middlewares.use((req, res, next) => {
        ctrl.middleware(req, res, next);
      });
      server.httpServer?.once('close', () => {
        controller?.close();
        controller = null;
      });
    },
  };
}
