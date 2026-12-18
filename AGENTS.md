# AGENTS.md

## Cursor Cloud specific instructions

### Project Overview

LocalMiniDrama (本地短剧助手) — an AI-powered local short drama creation tool. Single product, three sub-projects sharing one repo (no monorepo tooling).

### Services

| Service | Directory | Port | Start Command |
|---------|-----------|------|---------------|
| Backend (Express + SQLite) | `backend-node/` | 5679 | `npm run dev` |
| Frontend (Vite + Vue 3) | `frontweb/` | 3013 | `npm run dev` |

Frontend proxies `/api` and `/static` to backend via Vite config. REST API routes are under `/api/v1/` (e.g. `GET /api/v1/dramas`); health check is `GET /health` on the backend (port 5679).

### Starting Both Services

Run the two dev servers in separate terminals, or use the helper script to open one window per service:

```powershell
# One-shot on Windows
.\run_dev.ps1

# Or manually, one terminal each
cd backend-node && npm run dev   # http://localhost:5679
cd frontweb && npm run dev       # http://localhost:3013
```

Verify: `GET http://localhost:5679/health` returns `{"status":"ok",...}` and `http://localhost:3013/` serves the Vite app. Start the backend first so the frontend proxy has something to talk to.

> If Vite fails at startup with `Error: spawn EPERM` from esbuild, the agent/terminal sandbox is blocking child processes — restart the dev server outside the sandbox.

### Running Tests

```bash
# Backend tests (Node.js built-in test runner)
cd backend-node && node --test test/*.test.js

# Frontend tests (ESM, Node.js built-in test runner)
cd frontweb && node --test test/*.test.js
```

No ESLint or other lint tool is configured in this codebase.

### Building

```bash
cd frontweb && npm run build
```

### Key Development Notes

- Pure JavaScript (no TypeScript) throughout.
- Backend hot reload is available via `npm run dev:watch` (`node --watch-path=./src`); `npm run dev` runs without watching.
- Database is SQLite (embedded via `better-sqlite3`), auto-created in `backend-node/data/`.
- Migrations run automatically on backend startup (`ensureColumns()`); explicit `npm run migrate` only needed for first-time setup or after adding new migration SQL files.
- Config file at `backend-node/configs/config.yaml` already exists in the repo — no need to copy from example.
- AI content generation requires external API keys (configured via the app's "AI 配置" page), but the app fully functions without them for development/testing purposes.
- The backend also serves the built frontend from `frontweb/dist/` at port 5679 when the dist folder exists; during development, use the Vite dev server at port 3013 instead.
- Video merge / tail-frame features require `ffmpeg` on PATH (or in `backend-node/tools/ffmpeg/`); UI and CRUD work without it.
