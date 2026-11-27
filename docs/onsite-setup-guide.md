# Onsite Setup Guide

## Pre-visit (Publisher prepares)

1. Push a `v*` tag to trigger a release build:
   ```
   git tag v0.1.0
   git push origin v0.1.0
   ```
2. Download macOS and Windows installers from GitHub Releases

## Onsite (at the client's machine)

1. Install Claude CLI from https://claude.ai/download
2. Run `claude auth login` — authenticate via browser
3. Verify: `claude auth status` shows authenticated
4. Install the app — double-click `.dmg` (macOS) or `.exe` (Windows)
5. Launch the app — confirm no Claude CLI error banner
6. Go to Settings tab:
   - **Xero**: Click "Connect Xero" — completes OAuth flow in browser
   - **HubSpot**: Paste Private App Token, click Save
   - **ServiceM8**: Paste API Key, click Save
7. Verify each service shows "Connected" status
8. Wait for first sync to complete (check sync status)
9. Switch to Dashboard tab — confirm it loads
10. Switch to Chat tab — ask a test question like "How many contacts do we have?"

## Troubleshooting

- **Claude CLI not found** — add to PATH or reinstall from https://claude.ai/download
- **Xero OAuth fails** — check port 3000 isn't in use by another app
- **Sync errors** — check API keys are correct, verify network connectivity
- **"No Xero organizations found"** — user needs at least one Xero org linked to their account
