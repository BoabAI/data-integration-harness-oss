# Business Insights (data integration harness)

An Electron desktop app that syncs small-business data from Xero, HubSpot and ServiceM8 into a local SQLite database, links records across sources, and lets you ask questions about it in a chat interface backed by the Claude CLI.

Includes a local mock API server and synthetic seed data so you can run everything without real accounts.

## Setup

Requires Node.js 20+ and the Claude CLI (`claude auth login`) for the chat features.

```bash
npm install
npm run dev
```

Other scripts: `npm test`, `npm run build`, `npm run mock:server` (see `mocks/README.md`), `npm run package:mac` / `package:win`.

Copy `.env.example` to `.env` for the seed scripts (`HUBSPOT_TOKEN`, `SERVICEMATE_API_KEY`). Xero uses OAuth from the Settings tab. `build.config.json` toggles which integrations are enabled.

All seed data and fixtures are synthetic; any resemblance to real businesses is coincidental. Docs: `docs/`.

## Licence

MIT, see `LICENSE`. Copyright (c) 2026 BoabAI.
