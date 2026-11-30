import fs from 'node:fs';
import http, { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { PaxDatabase } from './db';
import { createPaxHttpController } from './httpApp';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
};

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
};

function serveStaticFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  cacheControl: string,
): void {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  const stat = fs.statSync(filePath);

  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': cacheControl,
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500);
    }
    res.end();
  });
  stream.pipe(res);
}

export function startProductionServer(opts?: {
  port?: number;
  host?: string;
  distDir?: string;
  dbPath?: string;
}): http.Server {
  const port = opts?.port ?? Number(process.env.PORT || 3000);
  const host = opts?.host ?? (process.env.HOST || '0.0.0.0');
  const distDir = path.resolve(opts?.distDir ?? path.resolve(process.cwd(), 'dist'));
  const indexHtmlPath = path.join(distDir, 'index.html');

  const controller = createPaxHttpController(
    opts?.dbPath ? { db: new PaxDatabase(opts.dbPath) } : {},
  );

  const server = http.createServer((req, res) => {
    controller.middleware(req, res, () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { ...SECURITY_HEADERS, 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method not allowed.' }));
        return;
      }

      const urlObj = new URL(req.url ?? '/', 'http://127.0.0.1');
      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(urlObj.pathname);
      } catch {
        res.writeHead(400, SECURITY_HEADERS);
        res.end('Bad Request');
        return;
      }

      const candidate = path.resolve(distDir, '.' + decodedPath);
      if (candidate !== distDir && !candidate.startsWith(distDir + path.sep)) {
        res.writeHead(403, SECURITY_HEADERS);
        res.end('Forbidden');
        return;
      }

      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const isHashedBundle =
          decodedPath.startsWith('/assets/') && /-[a-zA-Z0-9_-]{8,}\.(js|css)$/.test(decodedPath);
        const cache = isHashedBundle
          ? 'public, max-age=31536000, immutable'
          : decodedPath === '/index.html'
            ? 'no-cache'
            : 'public, max-age=3600';
        serveStaticFile(req, res, candidate, cache);
        return;
      }

      if (fs.existsSync(indexHtmlPath)) {
        serveStaticFile(req, res, indexHtmlPath, 'no-cache');
        return;
      }

      res.writeHead(404, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Frontend build not found. Run `npm run build` first.');
    });
  });

  const shutdown = () => {
    server.close(() => {
      controller.close();
      process.exit(0);
    });
    setTimeout(() => {
      controller.close();
      process.exit(0);
    }, 5000).unref();
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  server.listen(port, host, () => {
    process.stdout.write(
      `Pax Transhumanity server listening on http://${host}:${port} (DB: ${controller.db.dbPath})\n`,
    );
  });

  return server;
}

const isEntrypoint =
  process.argv[1] &&
  (process.argv[1].endsWith('/server/index.ts') ||
    process.argv[1].endsWith('/dist-server/index.mjs') ||
    process.argv[1].endsWith('\\dist-server\\index.mjs'));

if (isEntrypoint) {
  startProductionServer();
}
