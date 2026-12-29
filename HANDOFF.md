# HANDOFF
Updated: 2026-12-29 · Machine: darao · Agent: Claude Code (Opus 5.6)

## Current Status
Local branch `citywide` is v1 of the City of Sacramento 3D Digital Twin: the whole city with streamed tiles, now with 42,244 City streetlights, 311 hotspots (30 days, 90 days, 12 months), a Layers panel and a sources list. Nothing is pushed. `master` and the live Vercel site are unchanged.

## Last Completed
Streetlight and 311 pipelines and layers, Layers panel, cards, film update, extended checks and a new recorder. Checked with `npm run data` (cached), `npm run build` (also from a copy without City files), every part of `npm run check`, `npm run render` and `npm run record:twin`. Numbers, limits and visual notes are in `TWIN_REPORT.md`.

## Waiting on Dara
- Watch `output/twin-v1-nav.mp4` and `output/sacramento-blue-hour.mp4`, and try the app on a real phone. Phone speed has only been measured on the laptop's graphics card.
- Decide whether the 311 layer is right to publish, homeless camp calls in particular. The data is public and only counts per 250 m hexagon are shown, but a hexagon can hold a single call.
- Decide whether to merge `citywide` into `master`. That deploys it, and the deployment would download the City layers during its build.
- `AGENTS.md`, `PROMPT-*.txt` and `TWIN_CATALOG.md` are untracked and were left alone. `AGENTS.md` points at a different folder (`sacramento-blue-hour-Codex`).

## Next Exact Step
On this machine run `npm run dev -- --host`, open the printed network address on a phone, switch on 311, and judge smoothness citywide and at street level in Midtown.
