import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { paxMcpAndApiPlugin } from './src/mcp/vitePlugin';

export default defineConfig({
  plugins: [react(), paxMcpAndApiPlugin()],
  server: {
    port: 5173,
    host: '127.0.0.1',
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
