# Mock API Server

Local mock for Xero and ServiceM8. Used to integration-test the harness when
trial credentials are unavailable or rate-limited.

## Run

```bash
npm run mock:server   # listens on http://localhost:4747
npm run mock:smoke    # drives the prod sync against the running mock server
```

### From inside the app (recommended)

Open Settings → toggle **Mock mode → Enable**. The app writes fake credentials,
persists the flag to `<userData>/mock-mode.json`, and restarts. On boot it sets
the three env vars below before any module reads them.

### Manually (without the toggle)

```bash
export XERO_API_BASE=http://localhost:4747/xero
export XERO_IDENTITY_BASE=http://localhost:4747/xero
export SERVICEM8_API_BASE=http://localhost:4747/servicem8
npm run dev
```

`GET /health` returns `{ ok: true, seedLoaded: <bool> }`. `seedLoaded` is true
when at least one JSON file exists under `seed/data/`.

## Regenerate seed data

```bash
npm run mock:seed
```

Inputs come from `tests/fixtures/hubspot-seed/companies.json` (25 companies)
and `tests/fixtures/servicem8-seed/clients.json` (15 clients, first 10 overlap
by name with the HubSpot/Xero set). Output is deterministic — re-running
produces byte-identical files so diffs stay reviewable.

## Layout

- `server.ts` — Express app, mounts routers, exposes `/health`.
- `routes/xero.ts` — `Router()` for `/api.xro/2.0/*`, `/connections`,
  `/connect/token`. Empty in PR2.
- `routes/servicem8.ts` — `Router()` for `/api_1.0/*`. Empty in PR2.
- `seed/generate.ts` — deterministic generator.
- `seed/data/xero/` — `contacts.json`, `invoices.json` (Xero read shapes:
  `{ Contacts: [...] }`, `{ Invoices: [...] }`).
- `seed/data/servicem8/` — `clients.json`, `jobs.json`, `jobmaterial.json`,
  `jobactivity.json`, `staff.json`, `queue.json`, `category.json`,
  `invoice.json`, `jobpayment.json` (bare arrays, ServiceM8 read shape).

The `seed/data/` directory is committed (small JSON, easier to inspect).
