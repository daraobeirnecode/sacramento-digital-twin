# HANDOFF
Updated: 2026-12-29 · Machine: darao · Agent: Claude Code (Opus 5.6)

## Current Status
Local branch `citywide` covers the whole City of Sacramento with streamed tiles and SceneView-style navigation. Nothing is pushed. `master` and the live Vercel site are unchanged.

## Last Completed
Citywide data clipped to the official limits, tile streaming, new navigation, search and buttons, brighter trees, checks and a navigation recorder. Checked with `npm run data`, `npm run build` (also from a clean checkout without City files), `npm run check` (film, desktop, phone, speed: all passed), `npm run render` and `npm run record`. Details are in `CITYWIDE_REPORT.md`.

## Waiting on Dara
- Watch `output/citywide-threejs-nav.mp4` and `output/sacramento-blue-hour.mp4`, and try it on a real phone. Phone speed has only been measured on the laptop's graphics card.
- Decide whether to merge `citywide` into `master`. That deploys it.
- `AGENTS.md`, `PROMPT-citywide.txt` and `PROMPT-trees.txt` are untracked and were left alone. `AGENTS.md` points at a different folder (`sacramento-blue-hour-Codex`).

## Next Exact Step
On this machine run `npm run dev -- --host`, open the printed network address on a phone, and judge smoothness at street level in Land Park.
