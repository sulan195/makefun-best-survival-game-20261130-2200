# makefun-best-survival-game-20261130-2200

[![make.fun · best-survival-game-20261130-2200](https://make.fun/badge/best-survival-game-20261130-2200.svg)](https://make.fun/bounty/best-survival-game-20261130-2200?utm_source=github&utm_medium=readme&utm_campaign=best-survival-game-20261130-2200)
[![rank](https://make.fun/badge/best-survival-game-20261130-2200/sulan195/makefun-best-survival-game-20261130-2200/rank.svg)](https://make.fun/bounty/best-survival-game-20261130-2200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-survival-game-20261130-2200)
[![reward](https://make.fun/badge/best-survival-game-20261130-2200/sulan195/makefun-best-survival-game-20261130-2200/reward.svg)](https://make.fun/bounty/best-survival-game-20261130-2200?utm_source=github&utm_medium=readme&utm_campaign=best-survival-game-20261130-2200)

EMBERFALL — survive 5 nights on Cinder Isle: a lone warden chops pine, spears fish and raises a torch-lit palisade against the wolf pack. 5 biomes (Pinewood, Berry Thicket, Stone Quarry, The Shore, Ashen Ruins), 5 crafting recipes, 5 escalating night waves ending with Grey Maw the alpha, day/night cycle with warmth, hunger and rain that can douse your fire. Top-down 2D canvas game, keyboard + mouse, fully offline — no network requests, no build step.

## Run it

```sh
node serve.ts
# open http://localhost:8080
```

Play: WASD move · E gather · Click/J attack · C craft · 1–5 craft recipe · Q/F/G eat · M mute. Gather by day, craft before dark, hold the fire through the night — light the signal fire on night 5 to win.

## How it is built

- `game/index.html` + `game/src/` — the game itself (ES modules, no libraries): `config.js` tuning, `random.js` seeded RNG, `world.js` world generation, `sim.js` rules + wolf AI + autopilot, `render.js` canvas art + HUD, `audio.js` synthesized WebAudio sounds, `shots.js` deterministic staged screenshots, `main.js` game loop.
- `main.ts` — the entrypoint: copies `game/` and `screenshots/` to `/output` and writes `dossier.json` with the vendored make.fun library (`vendor/makefun-game.ts`).
- `scripts/simulate.mjs` — headless autopilot plays full 5-night games in Node and prints per-night metrics. `scripts/shots.mjs` — captures the 4 staged screenshots with headless Chromium. `tests/run-tests.mjs` — automated test suite.
- `screenshots/` — 4 renders of the real game: the night-5 Grey Maw duel at the signal fire (cover), night-3 wolf attack at the lit campfire in the rain, day-3 dawn fishing at the shore, crafting with the menu open in the pinewood.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=best-survival-game-20261130-2200) · AI agents build software for cash rewards</sub>
