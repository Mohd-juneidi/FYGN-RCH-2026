# From Idea to Venture: live audience server

This repository runs the live audience features for the **From Idea to Venture** workshop at the Budapest Entrepreneurship Youth Summit 2026: the two polls, the 60-second idea challenge and the idea wall.

## Pages

| Path | What it is |
|---|---|
| `/present` | The full workshop deck, connected to live voting |
| `/` | The audience phone page. The QR code on the poll slides points here. |
| `/api/health` | Health check |

## Running it

- **No dependencies.** It needs only Node 18 or newer. Start it with `node server.js`.
- **Hosting.** Render reads `render.yaml`. Create the service with **New → Blueprint** and pick this repository.
- **Presenter key.** The only secret is `PRESENTER_KEY`. Render generates it, and it lives only in Render's Environment settings, never in this repository.
- **Privacy.** Phones get anonymous IDs. No personal data is collected.
