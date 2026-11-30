# Pax Transhumanity — Game Engine & Browser UI

Deterministic TypeScript rules engine and interactive React browser UI for **Pax Transhumanity** (Matt & Phil Eklund, 1st Edition / Living Rules).

## Features

- **Complete Official Component Dataset (`120` Cards, `4` Infrastructures, `19` Problem Chits, `6` Regimes)**:
  - `TH.001`–`TH.111`: All 111 Idea cards with verified Disciplines, Surges, White/Black Heat, Impacts (`+` and `- OR -` combinators, Brash `!` startups, Solutions, Disruption, Social Resilience, Exoglobal Recession, Defusal Growth, Nuclear Exchange), and all 33 Card Abilities.
  - `TH.112`–`TH.115`: All 4 Tipping Point cards.
  - `TH.116`: Plurality card.
  - `TH.117`–`TH.120`: All 6 Regimes (`Globalization`, `Transbiology`, `Group Dynamics`, `Computing`, `Assembly`, `Paradigm Shift`) and Human Progress Splay / Patent slots.
  - Exact node & expenditure arrow topologies for `First World`, `Developing World`, `The Cloud`, and `Space`, plus all 4 asymmetric player Finance Boards (`Blogger`, `Colonel`, `Citizen`, `Doctor`).
- **Pure, Immutable State Machine (`src/engine/`)**:
  - `createGame(config)`: Supports 2–4 player standard games, **Beginner Variant (C8)**, **Short Game Variant (C9)**, and **1-Player Solo Exoglobal Arena (Section K — Easy & Hard)** with deterministic seeded PRNG (`mulberry32`).
  - `getLegalActions(state)`: Enumerates all legal moves and pending choice resolutions (`Surge`, `Impact OR`, `Wild Problem`, `Company Startup`, `Social Resilience`, `Industry Disruption`, `Defusal Growth`, `Recession`, `Nuclear Exchange`, `Splay Orientation`, `Research Patents / Think Tank`).
  - `applyAction(state, action)`: Validates preconditions, money generation (uppermost Finance shifts + Patent sales with Regime bubbles), work production (including foreign employees in owned companies and utility `NO PATENT` rules), card abilities, regime transitions, and all 4 endgame victory/scoring conditions (`Tipping Point`, `Singularity`, `Plurality`, `Tycoon`, plus Capital/Wealth tiebreakers).
- **Interactive Browser UI (`src/ui/`)**:
  - Live visual tabletop for all 5 Arenas of Play (Finance Boards, 4-Column Market, 4 Interactive Infrastructure Placards, Splay & Patents, Victory Piles), card zoom inspector, Undo history, per-seat AI toggle, and Rosetta Stone / Scoring references.

## Quick Start

```bash
npm install
npm run build    # Bundle MCP stdio, production HTTP server (dist-server/), and web UI (dist/)
npm start        # Run standalone production server on http://0.0.0.0:3000 (SQLite + Auth + SSE + /mcp)
npm run dev      # Start Vite dev server (http://127.0.0.1:5173) with live auth, API, SSE, and /mcp
npm run mcp      # Run standalone local Stdio MCP server
npm test         # Run Vitest engine, authentication, seat security, and MCP suites
```

## Authentication, Multiplayer & MCP API Keys

- **Self-Hosted Accounts (`src/server/`)**:
  - Built on Node 22+ native `node:sqlite` (WAL mode) and `node:crypto` (`scrypt` password hashing, SHA-256 hashed `HttpOnly` session cookies, CSRF origin/header verification, and sliding-window auth rate limiting).
  - Optional **GitHub** and **Google OAuth 2.0 (PKCE `S256`)** auto-enable when `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` or `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` are set (see `.env.example`).
- **Multiplayer Lobbies, Seat Ownership & Secret Redaction**:
  - Players create **Multiplayer** or **Hotseat** rooms (`Public`, `Unlisted` invite link, or `Private` invite code) and claim faction seats (`Blogger`, `Colonel`, `Citizen`, `Doctor`) or assign seats to heuristic AI.
  - All moves execute server-side on the canonical state; REST responses, SSE pushes (`/api/events`), and MCP responses redact opponent Hidden Spheres and face-down decks until `game_over`.
- **Personal MCP API Keys (`pax_sk_...`)**:
  - Generate and revoke personal Bearer keys inside the UI (**Account & MCP Keys** modal).
  - Remote MCP clients authenticate via `Authorization: Bearer pax_sk_...` against `/mcp`, inheriting your user identity, seat permissions, and Hidden Sphere privacy.

## MCP Integration (Stdio & Streamable HTTP)

Both transports share the live `.pax-sessions.json` game store with the browser UI via SSE (`/api/events`), so MCP tool calls immediately update the live board at `http://127.0.0.1:5173/` and vice versa.

Example `mcp_config.json` (also in `mcp_config.example.json`):

```json
{
  "mcpServers": {
    "pax-transhumanity": {
      "command": "node",
      "args": ["/Users/richard/git/pax-transhumanity/dist-mcp/stdio.mjs"]
    },
    "pax-transhumanity-http": {
      "url": "http://127.0.0.1:5173/mcp"
    }
  }
}
```

### Exposed MCP Tools
- `pax_get_state` — Markdown + structured JSON snapshot of the board (supports `viewerPlayer` + `hideSecrets` to redact opponent Hidden Spheres and unrevealed decks)
- `pax_get_legal_actions` — Enumerates all legal moves with `actionIndex` and human-readable descriptions
- `pax_apply_action` — Executes a move by `actionIndex` or full `GameAction` object (syncing live with the browser UI)
- `pax_new_game` — Creates/resets a session (`1P Solo Easy/Hard`, `2–4P Standard`, `Beginner`, `Short`)
- `pax_step_ai` — Runs `1..50` heuristic AI steps
- `pax_undo` — Reverts the previous action from persistent session history
- `pax_list_games` — Lists active/saved sessions
- `pax_lookup_card` — Queries the 116-card database by ID, text, discipline, or ability
- `pax_lookup_reference` — Returns Sphere Infrastructure node/arrow graphs, Regimes, and Problem chits

## Project Structure

- `src/engine/types.ts` — Complete TypeScript state, card, infrastructure, and action definitions
- `src/data/` — Verified datasets for all 120 cards, 4 infrastructures, 19 problem chits, 4 factions, and 6 regimes
- `src/engine/setup.ts` — Deterministic game setup (`C1`–`C9`, `K1`–`K2`)
- `src/engine/helpers.ts` — Money generation, patent valuation, work expenditure, viability, and active ability queries
- `src/engine/actions.ts` — Pure action reducer and multi-step impact pipeline (`E`, `F`, `G`)
- `src/engine/scoring.ts` — Cutting edge, regime transitions, singularity detection, and final scoring (`H`, `I`)
- `src/engine/solo.ts` — Automated Exoglobal Arena bot turn & Rosetta Stone logic (`K3`–`K7`)
- `src/engine/legalActions.ts` — Legal move generator and heuristic AI agent
- `src/ui/` — Interactive React browser UI
- `tests/engine.test.ts` — Unit tests, rulebook worked examples, ability tests, and multi-seed conservation fuzzing
