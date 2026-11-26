# PLAN.md — "Turbo Karts": a browser kart racer on Kubernetes

> **For the implementing agent:** Read this whole file before you write any code.
> Do the milestones **in order**. Finish each one with all quality gates passing
> before you start the next. After each milestone, update the checklist at the
> bottom of this file and commit.

---

## 1. Goal

Build a single-player 3D kart racing game in the spirit of Mario Kart. It runs
entirely in the browser and ships as a container image, deployed to Kubernetes
or OpenShift with a Helm chart.

### Must have

- Keyboard controls (no gamepad or touch needed)
- **Grand Prix mode:** 3 tracks raced back to back, points per race, final standings and podium
- **Single Race mode:** pick any 1 of the 3 tracks
- 1 human player + 7 AI opponents
- Items, drifting with a mini-turbo, lap counting, race positions, HUD
- Runs as a non-root static web container that works under OpenShift's `restricted-v2` SCC

### Out of scope (do not build these unless you are told to)

- Multiplayer or networking, accounts, a backend, a database
- Gamepad or touch input
- Mobile layout (desktop browser only; minimum 1280×720)

### Hard rules

1. **No Nintendo IP.** Do not use any Mario names, characters, item names, sounds, music or track names. Everything has to be original.
2. **No external asset downloads at runtime.** Generate every asset in code (procedural geometry, canvas textures, WebAudio synth sounds) or commit it to the repo. The app has to work in an air-gapped cluster.
3. **No CDN links.** Everything is bundled by Vite.
4. **Do not access any cluster, kubeconfig or SSH key.** Deployment is validated offline only (`helm lint`, `helm template`, `kubeconform`).
5. Keep dependencies minimal. Allowed runtime dependency: `three`. Anything else needs a written justification in `docs/DECISIONS.md`.

---

## 2. Tech stack

| Area               | Choice                                                                             |
| ------------------ | ---------------------------------------------------------------------------------- |
| Language           | TypeScript (strict mode)                                                           |
| Build / dev server | Vite                                                                               |
| Rendering          | Three.js (WebGL)                                                                   |
| Physics            | Custom arcade physics (no physics engine)                                          |
| Audio              | WebAudio API, procedurally synthesized                                             |
| UI / menus         | Plain HTML/CSS overlay on top of the canvas (no framework)                         |
| Tests              | Vitest (pure logic only)                                                           |
| Lint / format      | ESLint (typescript-eslint) + Prettier                                              |
| Container          | Multi-stage: `node:22-alpine` build → `nginxinc/nginx-unprivileged:alpine` runtime |
| Deployment         | Helm chart (Deployment, Service, Ingress, optional OpenShift Route)                |

---

## 3. Repository layout

```text
turbo-karts/
├── PLAN.md
├── README.md
├── docs/DECISIONS.md
├── package.json
├── tsconfig.json
├── vite.config.ts
├── eslint.config.js
├── .prettierrc
├── index.html
├── src/
│   ├── main.ts                 # bootstrap, creates Game
│   ├── core/
│   │   ├── Game.ts             # state machine: Menu → Loading → Countdown → Racing → Results
│   │   ├── loop.ts             # fixed-timestep loop (60 Hz sim, render on rAF)
│   │   ├── input.ts            # keyboard state + action mapping
│   │   └── rng.ts              # seeded RNG (deterministic AI/items for tests)
│   ├── race/
│   │   ├── Race.ts             # one race: karts, laps, positions, finish
│   │   ├── GrandPrix.ts        # 3-race cup, points, standings
│   │   ├── lapTracker.ts       # checkpoint + progress logic
│   │   └── scoring.ts          # points table
│   ├── kart/
│   │   ├── Kart.ts             # state + arcade physics
│   │   ├── drift.ts            # drift + mini-turbo charge levels
│   │   ├── PlayerController.ts
│   │   └── AIController.ts
│   ├── items/
│   │   ├── ItemBox.ts
│   │   ├── items.ts            # item definitions + roll table by position
│   │   └── projectiles.ts
│   ├── track/
│   │   ├── TrackDef.ts         # types for track data
│   │   ├── TrackBuilder.ts     # spline → road mesh, walls, decoration
│   │   ├── spline.ts           # Catmull-Rom helpers, nearest-point queries
│   │   └── tracks/
│   │       ├── meadow.ts
│   │       ├── canyon.ts
│   │       └── neon.ts
│   ├── render/
│   │   ├── Renderer.ts
│   │   ├── ChaseCamera.ts
│   │   ├── kartModel.ts        # low-poly kart from primitives
│   │   └── textures.ts         # canvas-generated textures
│   ├── audio/
│   │   └── sfx.ts              # engine hum, drift, boost, item, countdown beeps
│   └── ui/
│       ├── menus.ts            # title, mode select, track select, pause
│       ├── hud.ts              # position, lap, item slot, timer, minimap
│       ├── results.ts          # race results, GP standings, podium
│       └── styles.css
├── tests/
│   ├── lapTracker.test.ts
│   ├── scoring.test.ts
│   ├── grandPrix.test.ts
│   ├── drift.test.ts
│   └── spline.test.ts
├── deploy/
│   ├── Dockerfile
│   ├── nginx.conf
│   └── helm/turbo-karts/
│       ├── Chart.yaml
│       ├── values.yaml
│       └── templates/
│           ├── _helpers.tpl
│           ├── deployment.yaml
│           ├── service.yaml
│           ├── ingress.yaml
│           ├── route.yaml          # rendered only if .Values.route.enabled
│           ├── hpa.yaml            # rendered only if .Values.autoscaling.enabled
│           └── NOTES.txt
└── Makefile                       # lint, test, build, image, helm-lint, validate
```

---

## 4. Game design

### 4.1 Controls

| Action                            | Primary key      | Alt key   |
| --------------------------------- | ---------------- | --------- |
| Accelerate                        | `Space`          | `↑` / `W` |
| Brake / reverse                   | `↓`              | `S`       |
| Steer left / right                | `←` / `→`        | `A` / `D` |
| Hop / drift (hold while steering) | `Shift`          | —         |
| Use item                          | `E`              | `X`       |
| Look back                         | `Q`              | —         |
| Pause / back                      | `Esc`            | `P`       |
| Menu navigate / confirm           | Arrows / `Enter` | —         |

- Put all input in `input.ts` and map it to **actions**, not keys. Game code only reads actions.
- Call `preventDefault()` on the arrow keys and Space so the page doesn't scroll.
- When the window loses focus (`blur`), clear all held keys and pause the race.

### 4.2 Kart physics (arcade, not realistic)

- State: position (x, z), y from the track height, heading, speed, lateral velocity, airborne flag
- Max speed about 30 u/s; reverse max about 8 u/s; acceleration curve that eases off near max speed
- Off-road (outside the track width but inside the walls): max speed × 0.5
- Walls: track boundary = spline distance > `width/2 + margin`. Push the kart back inside, reflect its lateral velocity and cut speed by 40%.
- Kart vs kart: circle collision (radius 1.2), push both karts apart, small speed loss
- **Drift:** hold Shift while steering at speed > 40% of max. While drifting the turn radius gets tighter and mini-turbo charge builds over time:
  - level 1 (blue sparks) after 0.8 s → 0.6 s boost
  - level 2 (orange) after 1.6 s → 1.0 s boost
  - level 3 (purple) after 2.6 s → 1.5 s boost
  - The boost fires when Shift is released. Boost = +35% max speed.
- Countdown start boost: pressing accelerate during the window between "2" and "GO" gives a 1 s boost. Pressing too early does nothing.

### 4.3 Items (original names)

| Item                                     | Effect                                                                            |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| **Nitro Can**                            | Instant 1.2 s boost                                                               |
| **Triple Nitro**                         | 3 uses of Nitro Can                                                               |
| **Oil Slick**                            | Dropped behind the kart; a kart that hits it spins out for 1 s                    |
| **Bouncer Orb**                          | Fired forward in a straight line, bounces off walls up to 3 times, hit = spin out |
| **Seeker Orb**                           | Homes in on the kart one position ahead by following the spline, hit = spin out   |
| **Shield Bubble**                        | Blocks one hit for 6 s                                                            |
| **Storm Cloud** (rare, last places only) | Slows every kart ahead of you by 30% for 3 s                                      |

- Item boxes come in rows of 4–6 on each track. A box respawns 3 s after it's taken.
- The roll table depends on the kart's position. Leaders mostly get Oil Slick and Bouncer Orb; the back of the pack gets Triple Nitro, Seeker Orb and Storm Cloud.
- Item roll animation: 1 s spin in the HUD slot, then the item is ready.

### 4.4 Tracks

Each track is data (`TrackDef`): closed Catmull-Rom control points (x, y, z), road width per point, checkpoints, start grid (8 slots), item box rows, boost pads, jump ramps, theme (colors, sky, decoration).

| #   | Name            | Difficulty | Features                                                                                                                        |
| --- | --------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Meadow Loop** | Easy       | Wide road, gentle curves, a few boost pads, trees and hills. Good for learning to drift.                                        |
| 2   | **Dune Canyon** | Medium     | Elevation changes, 2 jump ramps, a narrow canyon section, sand off-road that is extra slow (× 0.4)                              |
| 3   | **Neon Skyway** | Hard       | Night theme, glowing edges, tight hairpins, sections with no walls where falling off = respawn after 1.5 s with a speed penalty |

- Every track has 3 laps and takes about 50–80 s per lap for a good player.
- `TrackBuilder` generates the road mesh (extruded ribbon along the spline), the curbs, the walls and decoration, all from primitives.
- The minimap is drawn from the same spline, viewed from the top, on a 2D canvas.

### 4.5 Lap counting and positions

- Each kart stores `progress = lap + t`, where `t ∈ [0,1)` is the normalized arc position of the nearest spline point.
- Checkpoints, about 8 per track, have to be passed in order. A lap counts only when every checkpoint has been passed, which stops people from shortcutting backwards over the line.
- Race position = karts sorted by `progress`, descending; finished karts are ranked by finish time.
- Wrong-way detection: if the kart's heading points against the spline tangent for more than 1.5 s, show "WRONG WAY".

### 4.6 AI

- Each AI follows a **racing line**: the track spline with a per-AI lateral offset that changes smoothly over time. Steering is pure pursuit toward a lookahead point 8–15 units ahead, scaled by speed.
- It drifts on curves where the curvature is above a threshold.
- It uses items with simple rules: Nitro on straights, Oil Slick when a kart is close behind, orbs when a target is in range or ahead.
- **Rubber-banding:** AI max speed is scaled ±8% based on the distance to the player, so races stay close.
- Difficulty (set in the menu): Easy / Normal / Hard. It changes the max speed scale, how much the line wobbles and how smart the item use is.
- AI racers get 7 original names and colors (e.g. "Volt", "Pepper", "Rusty", "Mika", "Bolt", "Juniper", "Zed").

### 4.7 Modes and flow

```text
Title
 └─ Main Menu
     ├─ Grand Prix → Difficulty → Racer color select → Race 1 → Results → Race 2 → Results → Race 3 → Results → GP Standings → Podium → Main Menu
     ├─ Single Race → Track select (3 cards with a minimap preview) → Difficulty → Race → Results → [Retry | Track select | Main Menu]
     └─ Controls (static help screen)
```

- **GP points:** 1st–8th = 15, 12, 10, 8, 6, 4, 2, 1. Ties in the standings are broken by best finish in the last race.
- **Grid:** race 1 starts in random order. Races 2 and 3 start in reverse order of the current standings, with the leader at the back.
- The pause menu (`Esc`) has Resume, Restart race (Single Race only) and Quit to menu.
- Results screen: position, name, total time, best lap, and points earned plus the running total in GP.
- Store best lap times per track in `localStorage` and show them on track select. Wrap every storage access in try/catch.

### 4.8 HUD

Big position display ("3rd"), lap counter "Lap 2/3", race timer, item slot, minimap with dots for every kart, a drift spark colour indicator, "FINAL LAP" banner, and a 3-2-1-GO countdown.

### 4.9 Rendering and camera

- **Layering rule:** all rendering code lives in `src/render/` and `src/track/TrackBuilder.ts`. Game logic must not depend on how things look, so a later graphics milestone can swap the graphics without touching `race/`, `kart/` or `items/`.
- Chase camera behind and above the kart with smooth follow (lerp). The field of view widens slightly during a boost. `Q` shows a rear view.
- Low-poly look: flat-shaded primitives, one directional light with shadows on the player kart only, fog for depth.
- Performance target: a steady 60 fps on an integrated GPU at 1080p. Use instanced meshes for repeated decoration.

### 4.10 Audio

- All sound is synthesized with WebAudio: an engine oscillator whose pitch follows speed, drift noise, boost whoosh, item pickup chime, hit thud, countdown beeps.
- Start the audio context on the first keypress, to satisfy browser autoplay rules.
- Master volume and mute toggle in the menu. Background music is optional (a simple procedural loop), and off by default is fine.

---

## 5. Container and Kubernetes

### 5.1 Dockerfile (`deploy/Dockerfile`)

- Stage 1: `node:22-alpine`, run `npm ci`, then `npm run build`, which outputs `dist/`
- Stage 2: `nginxinc/nginx-unprivileged:alpine`, copy `dist/` to `/usr/share/nginx/html` and add the custom `nginx.conf`
- Listen on **8080**, run as non-root, and work with an **arbitrary UID** (OpenShift). Files must be group-readable with group 0.
- Add OCI labels (`org.opencontainers.image.*`)
- Image should be under 50 MB

### 5.2 nginx.conf

- SPA fallback: `try_files $uri /index.html`
- Long cache for hashed assets (`/assets/*`: `Cache-Control: public, max-age=31536000, immutable`) and `no-cache` for `index.html`
- `GET /healthz` returns 200 with the text "ok" and no access log
- gzip on for js, css, json and svg
- Security headers: `X-Content-Type-Options`, `Referrer-Policy`, and a strict `Content-Security-Policy` (`default-src 'self'`; allow `blob:` and `data:` where Three.js and canvas textures need them)
- Temp/pid paths under `/tmp` so `readOnlyRootFilesystem` works

### 5.3 Helm chart (`deploy/helm/turbo-karts`)

- `values.yaml` keys: `image.repository/tag/pullPolicy`, `replicaCount: 2`, `resources` (requests 50m/64Mi, limits 200m/128Mi), `service.port: 8080`, `ingress.enabled/className/hosts/tls`, `route.enabled: false` (OpenShift Route with edge TLS), `autoscaling.enabled: false`, `podDisruptionBudget.enabled: false`, `nodeSelector`, `tolerations`, `affinity`
- Pod security, compliant with the `restricted` Pod Security Standard:
  - `runAsNonRoot: true`, **no hard-coded `runAsUser`** (OpenShift assigns one)
  - `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]`, `seccompProfile: RuntimeDefault`
  - `readOnlyRootFilesystem: true` with an `emptyDir` mounted at `/tmp`
- Liveness and readiness probes on `/healthz`
- Standard labels (`app.kubernetes.io/*`) via `_helpers.tpl`
- `NOTES.txt` prints how to reach the game

### 5.4 Makefile targets

```text
make lint        # eslint + prettier --check + tsc --noEmit
make test        # vitest run
make build       # vite build
make image       # podman/docker build -f deploy/Dockerfile -t turbo-karts:dev .
make helm-lint   # helm lint deploy/helm/turbo-karts
make validate    # helm template … | kubeconform -strict -summary -ignore-missing-schemas
make check       # all of the above except image
```

---

## 6. Quality gates (each one has to pass at the end of every milestone)

1. `npm run lint`: ESLint with zero errors, Prettier clean
2. `npm run typecheck`: `tsc --noEmit` in strict mode, no `any` unless there's a justification comment
3. `npm test`: every Vitest test passes
4. `npm run build`: succeeds with no warnings about missing modules
5. From milestone 7 on, also: `hadolint deploy/Dockerfile`, `helm lint`, and `kubeconform` on the rendered manifests
6. Manual smoke test in `npm run dev`: describe what you checked in the milestone commit message

**Unit tests are required for:** lap and checkpoint logic (including the reverse-over-the-line exploit), position sorting, GP points and tie-breaks, GP grid order, drift charge levels, spline nearest-point queries, and the item roll table (seeded RNG).

---

## 7. Milestones

### M1: Project skeleton

Vite + TS + Three.js setup, lint/format/test tooling, Makefile, fixed-timestep loop, input mapping, a blank scene with a rotating cube.
**Done when:** `make check` passes and the dev server shows the scene. Pressing keys logs actions to the console.

### M2: Drivable kart on a flat test track

Kart model, arcade physics, chase camera, an oval test track built from a spline, walls, off-road slowdown.
**Done when:** you can drive laps with the keyboard, walls push back, off-road slows you down. Spline tests pass.

### M3: Race logic

Checkpoints, lap tracker, positions, countdown with start boost, finish detection, HUD (position, lap, timer, minimap), results screen.
**Done when:** a 3-lap solo race on the test track runs from countdown to the results screen. Lap and position tests pass.

### M4: Drift and AI

Drift with 3 mini-turbo levels and sparks, AI controllers with racing line, drifting, rubber-banding and difficulty levels, kart-vs-kart collision.
**Done when:** a race with 7 AI karts finishes, the AI completes laps without getting stuck, and drift tests pass.

### M5: Items

Item boxes, roll table, all 7 items, spin-out and shield, HUD item slot.
**Done when:** every item works against the player and the AI, and the roll-table tests pass.

### M6: The three tracks, menus, Grand Prix

Meadow Loop, Dune Canyon (jumps, elevation) and Neon Skyway (fall-off and respawn) with full theming. Title screen, main menu, track select with minimap previews, pause menu, Grand Prix flow with standings and podium, best laps in localStorage, audio.
**Done when:** a full 3-race GP can be played start to finish, Single Race works on all 3 tracks, and GP tests pass.

### M7: Container and Helm

Dockerfile, nginx.conf, Helm chart, Makefile targets, README section on building and deploying.
**Done when:** all quality gates in §6, including item 5, pass. The image builds, `podman run -p 8080:8080` serves the game, and `/healthz` returns 200. The container also runs with `--user 1000680000:0 --read-only --tmpfs /tmp` (simulating OpenShift).

### M8: Polish

Performance pass (60 fps target, instancing), tuning (AI difficulty, item balance), a controls help screen, focus-loss handling, final README with screenshots described in text.
**Done when:** every gate passes and no console errors appear during a full GP.

---

## 8. Working rules for the agent

- Work through **one milestone at a time**. Don't scaffold later milestones early.
- Keep functions small and logic pure where you can (`race/`, `kart/drift.ts`, `items/items.ts`, `track/spline.ts`), so it can be tested without WebGL.
- Keep all tuning numbers in one `src/config.ts`, never scattered magic numbers.
- Record every non-obvious decision in `docs/DECISIONS.md` (one line of context, one line of decision).
- If something in this plan is unclear or contradicts itself, write the question in `docs/DECISIONS.md`, pick the simplest reasonable option and keep going.
- Never touch real clusters, kubeconfigs, registries or SSH keys.
- Commit at the end of each milestone: `feat(M<n>): <summary>` plus the smoke-test notes.

---

## 9. Progress checklist

- [x] M1 Project skeleton
- [x] M2 Drivable kart
- [x] M3 Race logic
- [x] M4 Drift and AI
- [x] M5 Items
- [ ] M6 Tracks, menus, Grand Prix
- [ ] M7 Container and Helm
- [ ] M8 Polish
