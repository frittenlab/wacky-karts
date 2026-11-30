# PLAN.md — "Wacky Karts": a browser kart racer on Kubernetes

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

1. **No Nintendo IP.** Do not use any Mario names, characters, item names, logos, art, sounds, music or track names. **Track layouts may be inspired by** well-known kart racing tracks and reuse their typical elements (figure-8 with a bridge, canyon with a split route, a long technical sky track with a spiral), but must not be a 1:1 recreation of a specific named course. Visual design, names and theming stay original.
2. **No external asset downloads at runtime.** Up to M14, generate every asset in code (procedural geometry, canvas textures, WebAudio synth sounds). From M15 on, CC0-licensed asset files may be committed to the repo (see M15). The app has to work in an air-gapped cluster either way.
3. **No CDN links.** Everything is bundled by Vite.
4. **Do not access any cluster, kubeconfig or SSH key.** Deployment is validated offline only (`helm lint`, `helm template`, `kubeconform`).
5. Keep dependencies minimal. Allowed runtime dependency: `three` (including its `examples/jsm` add-ons such as `EffectComposer`, `GLTFLoader` and `KTX2Loader`). Anything else needs a written justification in `docs/DECISIONS.md`.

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
wacky-karts/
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
│   └── helm/wacky-karts/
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

Each track is data (`TrackDef`): one or more Catmull-Rom splines with control points (x, y, z), road width and banking per point, checkpoints, start grid (8 slots), item box rows, boost pads, jump ramps, hazards, optional alternative routes, and theme (colors, sky, decoration).

The three tracks must have **clearly different layouts**: different shapes on the minimap, different lengths, different elevation profiles. Layouts may be **inspired by** well-known kart racing tracks and follow the genre's design principles (an easy circuit first, harder and longer tracks later), but must not be a 1:1 recreation of a specific named course (see §1, rule 1).

| #   | Name            | Difficulty | Layout and features                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | --------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Meadow Loop** | Easy       | **Figure-8** that crosses itself once on a bridge (one half of the lap drives under it, the other over it). Long start/finish straight, a gentle S-bend, one wide hairpin for practising drifts, a fast sweeping curve up onto the bridge. Hazard: hay bales at corner edges (slow you down on contact). Shortcut: a short cut across the grass inside the hairpin that only pays off with a Nitro.                           |
| 2   | **Dune Canyon** | Medium     | **Winding canyon** with strong elevation: a climb after the start, then a long descent with 2–3 jumps. A **split route**: a wide, safe path on the canyon floor and a narrow, shorter ledge along the cliff with no outer wall; both rejoin. A tunnel through a rock arch. Hazards: sand pits (off-road × 0.4) and tumbleweeds that roll across the road. Shortcut: a ramp over a gap that cuts a corner if hit with a boost. |
| 3   | **Neon Skyway** | Hard       | **Longest and most technical** layout: tight hairpins, chicanes, sections without walls (falling off = respawn after 1.5 s with a speed penalty). A **banked spiral** climbing upwards, then a fast drop. A **gap jump** with a boost pad and ramp. Hazard: moving barriers or laser gates that open and close in a rhythm. Finale: a long, slightly banked last curve back to the start gantry.                              |

- Every track has 3 laps. Lap times for a good player rise with difficulty: about 50 s on Meadow Loop, 60 s on Dune Canyon and 70 s on Neon Skyway (overall range 45–80 s).
- Minimum corner radius must be drivable at full speed with a drift (validate in tests).
- `TrackBuilder` generates the road mesh (extruded ribbon along the spline, with banking), curbs, walls, bridges, tunnels and decoration.
- **Start/finish gantry** at checkpoint 0, placed and rotated from the track data (perpendicular to the track), never by hand:
  - Two posts at the road edges and a crossbar with a checkered pattern and a "START / FINISH" label
  - A checkered stripe painted across the road below it, visible from the chase camera
  - Themed per track: Meadow Loop = painted wood or metal gantry with flags on the posts; Dune Canyon = weathered cloth banner between two rock pillars, sagging slightly and swaying in the wind; Neon Skyway = glowing frame with an emissive checkered pattern that pulses during the final lap
  - The posts have collision and never block the road
- The minimap is drawn from the same splines, viewed from the top, on a 2D canvas. Bridges are drawn so the crossing is readable (the upper road drawn on top).

### 4.5 Lap counting and positions

- Each kart stores `progress = lap + t`, where `t ∈ [0,1)` is the normalized arc position on the main route.
- **Nearest-point queries must be local and 3D:** search only a window around the kart's last known `t` (e.g. ±10% of the lap), and use 3D distance including height. This stops karts from snapping to the wrong section of road at bridges, spirals, hairpins that run close together, and alternative routes.
- **Alternative routes** have their own splines and checkpoints. Each route checkpoint maps to a `t` on the main route, so taking the short or the long path both count as a valid lap and positions stay correct.
- Checkpoints, about 8 per track, have to be passed in order. A lap counts only when every checkpoint has been passed, which stops people from shortcutting backwards over the line.
- Race position = karts sorted by `progress`, descending; finished karts are ranked by finish time.
- Wrong-way detection: if the kart's heading points against the spline tangent for more than 1.5 s, show "WRONG WAY".

### 4.6 AI

- **Route choice:** at a split, Easy AI always takes the safe route, Normal picks randomly (seeded), Hard takes the risky route more often.
- Each AI follows a **racing line**: the track spline with a per-AI lateral offset that changes smoothly over time. Steering is pure pursuit toward a lookahead point 8–15 units ahead, scaled by speed.
- It drifts on curves where the curvature is above a threshold.
- It uses items with simple rules: Nitro on straights, Oil Slick when a kart is close behind, orbs when a target is in range or ahead.
- **Rubber-banding:** AI max speed is scaled ±8% based on the distance to the player, so races stay close.
- Difficulty (set in the menu): Easy / Normal / Hard. It changes the max speed scale, how much the line wobbles and how smart the item use is.
- AI racers get 7 original names and colors (e.g. "Volt", "Pepper", "Rusty", "Mika", "Bolt", "Juniper", "Zed"). From M14 on, these become full characters with their own look and kart (see M14).

### 4.7 Modes and flow

```text
Title
 └─ Main Menu
     ├─ Grand Prix → Difficulty → Character & kart select → Race 1 → Results → Race 2 → Results → Race 3 → Results → GP Standings → Podium → Main Menu
     ├─ Single Race → Track select (3 cards with a minimap preview) → Difficulty → Character & kart select → Race → Results → [Retry | Track select | Main Menu]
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
- Low-poly look for M1–M14: flat-shaded primitives, one directional light with shadows on the player kart only, fog for depth. M15 replaces this with textured PBR graphics.
- Performance target: a steady 60 fps on an integrated GPU at 1080p. Use instanced meshes for repeated decoration.

### 4.10 Audio

- All sound is synthesized with WebAudio: an engine oscillator whose pitch follows speed, drift noise, boost whoosh, item pickup chime, hit thud, countdown beeps.
- Start the audio context on the first keypress, to satisfy browser autoplay rules.
- Master volume and mute toggle in the menu. From M10 on: chiptune music and separate Master / Music / Sound effects volumes (see M10).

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

### 5.3 Helm chart (`deploy/helm/wacky-karts`)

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
make image       # podman/docker build -f deploy/Dockerfile -t wacky-karts:dev .
make helm-lint   # helm lint deploy/helm/wacky-karts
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

**Unit tests are required for:** lap and checkpoint logic (including the reverse-over-the-line exploit), position sorting, GP points and tie-breaks, GP grid order, drift charge levels, spline nearest-point queries, the item roll table (seeded RNG), and, from M9 on, track containment (see M9).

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

### M9: Track containment fixes and debug view

**Problem seen in play-testing:** karts can leave the track during a race, and karts sometimes look as if they are not on the track any more. Find the root cause before fixing it, and write down what it was in `docs/DECISIONS.md`.

#### Debug view (build this first)

- `F4` toggles a debug overlay drawn on top of the scene: the spline centre line, the road edges, the wall boundaries, the checkpoints, the start/finish line, and a marker at each kart's **simulated** position (from the physics state, not the render transform).
- An on-screen readout for the player kart: `t`, lap, distance from the centre line, height of the road surface vs kart height, airborne flag, current checkpoint.
- The overlay lives in `render/` and only reads simulation state (§4.9).

#### Check and fix all likely causes

1. **Tunnelling at high speed:** with boost or mini-turbo, a kart can move past the boundary within one simulation step. Fix with sub-steps or a swept check, so the boundary is tested along the whole movement of the step.
2. **Nearest point jumps to the wrong part of the track** at tight corners or where road sections run close together. Fix with a local, 3D search around the last known `t` (§4.5).
3. **Wall check skipped while airborne:** karts land outside the walls after jumps. Keep containment active in the air and clamp the landing position inside the walls.
4. **Kart-vs-kart pushes** move a kart through a wall. Resolve wall containment _after_ kart-vs-kart collision in every step.
5. **Height mismatch:** the kart's `y` doesn't follow the road surface (slopes, ramps, banking), so it floats or sinks. Set `y` from the same surface the road mesh is built from, and align the kart's pitch and roll with the surface normal.
6. **Visual vs physics mismatch:** the road mesh must be built from exactly the same spline, width and banking data that physics uses. One source of truth, no separate scaling or offsets.
7. **Render interpolation:** `renderState(alpha)` must interpolate between the previous and current simulation state correctly, and must not interpolate across a respawn (teleport = snap, no blending).

#### Track readability (seen on Neon Skyway)

A play-test screenshot of Neon Skyway shows the kart on an almost black surface next to a single glowing blue-purple strip, with floating cyan posts around it. It's impossible to tell where the road is. Use the debug overlay to find out whether the kart is really off the road or the road surface is just invisible, and fix both:

- The road surface must be clearly visible against the background on every track: a road colour that contrasts with the void or terrain, **glowing edge strips on both sides** on Neon Skyway, plus lane markings or a subtle grid texture on the road.
- Decoration must never look like the road edge, and must be grounded: no floating posts.
- Item boxes, boost pads and hazards sit on the road (within the road width), not beside it. Add a test for this.
- The karts must be lit well enough to read on every track. On Neon Skyway add a light that follows the player, rim lighting or emissive accents on the karts, so they aren't almost black.
- The start/finish line and checkpoints must not be confused with side roads (the light stripe crossing the road in the screenshot).

#### Hovering and missing boundaries (seen on Meadow Loop)

A second play-test screenshot from Meadow Loop shows the player kart on open grass far away from the road (the road with red/white curbs is off to the side), among trees and rocks, with **no visible wall or barrier anywhere**. The kart's **shadow is clearly separated from it**, falling well behind and below the kart, so the kart is hovering above the ground.

- **Ground height:** the kart's height must come from the surface actually under it: the road surface on the road, and the terrain height off-road. The wheels must touch the ground everywhere. Add a check in the debug overlay that shows the gap between the wheels and the ground.
- **The shadow is a check:** after the fix, the shadow must sit directly under the kart whenever it's not airborne.
- **Visible boundaries on tracks with walls:** the containment boundary must have something visible at its exact position: tyre walls, fences or barriers on Meadow Loop, rock walls in Dune Canyon. The player must never be stopped by an invisible wall, or drive far away from the road without one.
- **Limit the off-road area:** the off-road strip between the curb and the boundary is at most about 6 units wide (in `config.ts`), so you can cut a corner across the grass but never wander off into the landscape.
- Decoration such as trees and rocks sits outside the boundary, or has its own collision if it's inside.

#### Falling off and respawning

On sections **without walls** (Neon Skyway's open edges, Dune Canyon's cliff ledge from M11), a kart that leaves the road must fall off and be put back, never keep driving next to the road.

1. **Fall:** once a kart is beyond the road edge (plus a small margin) on a section without walls, it loses grip, falls under gravity and tumbles slightly. Steering and accelerating do nothing while falling. The chase camera stops following downwards and looks down at the falling kart.
2. **Rescue:** after about 1 s of falling (or when the kart drops 15 units below the road), the screen briefly fades, and an original rescue effect (e.g. a small hover drone or a beam of light) lifts the kart back. No Nintendo characters (§1, rule 1).
3. **Respawn point:** the **last valid position on the road**: the last checkpoint segment the kart was on, placed on the centre line, facing along the track, at least 10 units before the edge it fell from, and not inside another kart.
4. **Penalty:** about 1.5 s in total from falling to driving again. The kart restarts from standstill and has 1.5 s of invulnerability (shown by blinking), during which it can't be hit by items or pushed off again.
5. **Race state is kept:** lap, checkpoints passed, held item and race time stay. Progress continues from the respawn point. Falling off can never count as passing a checkpoint or a lap, and can never be used as a shortcut.
6. **AI karts** fall and respawn by the same rules. The AI should rarely fall off on Easy, and only through collisions or items on Hard.
7. **Sound and HUD:** a short falling sound and a rescue jingle (8-bit style from M10 once that exists); the minimap shows the kart at its respawn point.

Sections **with walls** keep the M9 containment rules: the wall pushes the kart back and it never falls off.

#### M9 tests

- A kart driving straight at a wall at maximum boost speed (+ level-3 mini-turbo), from every angle between 10° and 90°, never ends up outside the boundary (tested at 50 points around each track).
- A kart landing from every jump ramp lands inside the walls.
- Two karts pushed together against a wall both stay inside.
- At every sample point along each track, the kart `y` matches the road surface within 0.05 units.
- Nearest-point queries return the correct section of road at every place where two road sections are within 20 units of each other (horizontally or vertically).
- A kart driven off a wall-less edge falls, respawns on the road within 2 s, facing along the track, with lap, checkpoints, item and race time unchanged.
- Falling off at any point never advances lap or checkpoint progress (no shortcut through respawning), tested at 20 points along each wall-less section.
- A respawned kart never spawns inside another kart or outside the road.
- Off-road (on grass or sand, inside the boundary) the kart's wheels are within 0.05 units of the terrain surface, sampled at 50 points per track.
- At every sample point of each track's boundary there is a visible barrier mesh at the same position (within 0.5 units).
- A Playwright check: a full AI-only race on each track where no kart's distance from the centre line ever exceeds the wall boundary, and no kart is ever more than 0.5 units above or below the road surface while not airborne.

**Done when:** all gates pass, all the tests above pass, the debug overlay works on all three tracks, the road is clearly readable on all three tracks (including Neon Skyway at night), falling off and respawning works for the player and the AI, and the root cause is documented in `docs/DECISIONS.md`.

### M10: 8-bit music and sound fix

**Problem seen in play-testing:** one sound is annoying (most likely a constant tone such as the engine hum). First list every continuous or repeating sound in the game in `docs/DECISIONS.md`, then fix it as described below.

#### Chiptune music engine (`src/audio/music.ts`)

- Synthesized with WebAudio in the style of classic 8-bit consoles: **2 pulse channels** (duty cycle 12.5%, 25% or 50%) for melody and harmony, **1 triangle channel** for bass, **1 noise channel** for drums (kick, snare, hi-hat from filtered noise bursts).
- A small **sequencer**: songs are data in `src/audio/songs/*.ts` (tempo, patterns, note lists per channel, loop point). Schedule notes ahead on the `AudioContext` clock with a lookahead loop, not with `setTimeout` timing alone, so the music doesn't drift or stutter.
- Simple envelopes per note (attack/decay) and optional vibrato and arpeggios, the typical chiptune tricks.
- All melodies are **original compositions**. Do not recreate any Nintendo or other existing game music (§1, rule 1).

#### Songs

| Song               | Mood                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------- |
| Title / menu theme | Catchy, mid-tempo, loops seamlessly                                                           |
| Meadow Loop        | Bright, upbeat, major key                                                                     |
| Dune Canyon        | Driving rhythm, desert or western flavour, minor key                                          |
| Neon Skyway        | Fast, energetic, synth-style arpeggios                                                        |
| Final lap          | The current track's song plays about 10% faster, starting when the "FINAL LAP" banner appears |
| Race results       | Short jingle: a happy one for 1st–3rd, a calmer one for 4th–8th                               |
| GP podium          | Short victory fanfare                                                                         |

- Each track song loops for at least 60 s before repeating, so it doesn't get repetitive within a lap.
- Smooth transitions: a short fade-out when switching songs, and the music pauses with the pause menu.

#### Sound effects in the same style

- Rework the SFX as chiptune sounds: countdown beeps, item pickup, item use, hits and spin-outs, boost, drift sparks, lap complete, wrong way.
- **Engine sound:** quiet and filtered, pitch follows speed smoothly, low at idle. Only the player's engine is clearly audible; AI engines are attenuated by distance or left out. No engine sound in menus.
- No sound may play continuously at a constant pitch and volume.

#### Mixing and settings

- Options menu: **Master**, **Music** and **Sound effects** volume sliders plus a mute toggle, stored in `localStorage` (wrapped in try/catch).
- Default mix: music clearly audible but below the sound effects. Music ducks a little during the countdown so the beeps stand out.
- `M` toggles music on and off during a race.

#### M10 tests

- Sequencer timing is pure logic and tested: note start times for a pattern at a given tempo, loop point handling, and the final-lap tempo change.
- Song data validation: every pattern fits its time signature, all notes are in a valid range, every song has a loop point.
- Volume settings are saved and restored correctly.

**Done when:** all gates and tests pass, every screen and track has its music, the annoying sound is gone (and the cause is documented), the volume settings work, and no audio errors appear in the console during a full GP.

### M11: New track layouts and start/finish gantries

Rebuild all three tracks with the layouts from §4.4 so each one is clearly different, and add the themed start/finish gantries.

- Extend `TrackDef` for: banking per control point, bridges (the track crossing itself at a different height), tunnels, alternative routes (split and rejoin), hazards (static and moving), and the start/finish gantry.
- Rebuild Meadow Loop (figure-8 with bridge), Dune Canyon (canyon, split route, tunnel, jumps) and Neon Skyway (spiral, gap jump, moving barriers).
- Hazards: hay bales (static, slow you on contact), tumbleweeds (roll across the road on a path, spin-out like Oil Slick but 0.5 s), moving barriers or laser gates (timed open/close, spin-out on contact). Hazard timing comes from the seeded RNG or fixed patterns, so tests are deterministic.
- AI route choice at splits (§4.6), and AI that avoids hazards (hazards are visible to the AI via the track data, not via rendering).
- Start/finish gantry per track as in §4.4, built in `TrackBuilder.ts` / `render/` from the track data.
- Track select cards and the minimap show the new layouts.
- Everything from M9 must still hold on the new layouts.

#### M11 tests

- The three layouts differ: compare the minimap outlines (e.g. normalized shape descriptors) and require that no two are similar above a set threshold, and that lap lengths differ by at least 15%.
- Minimum corner radius per track is above the drivable limit from `config.ts`.
- Lap counting and positions are correct when racing over the bridge, through the spiral, and through both alternative routes.
- An AI-only race on each track finishes with all 8 karts within the lap-time range from §4.4, with no kart stuck.
- The gantry sits at checkpoint 0, perpendicular to the track (within 2°), and its posts are outside the road width.

**Done when:** all gates and tests pass, a full GP and Single Race work on the new layouts, the gantries appear on all three tracks, and the M9 containment tests still pass on the new layouts.

### M12: A faster game, difficulty levels and aggressive AI

The game is a touch too slow, and the AI is too similar across difficulties and too polite in traffic. Make the game about 10% faster, make the three difficulty levels clearly different, and make the AI defend its position.

#### A faster game (~10%)

- Raise the base max speed from 30 to 33 u/s and scale acceleration to match. The player and the AI share the same base speed.
- Re-check every speed-dependent value: jump-ramp launch thresholds, jump distances (gap jumps must stay clearable), wall and solid collision, the M9 containment rules, and the §4.4 lap-time targets. Retune anything that drifts more than 10%.

#### Difficulty levels

One preset per difficulty, all values in `config.ts`:

|                       | Easy                  | Normal         | Hard                                                            |
| --------------------- | --------------------- | -------------- | --------------------------------------------------------------- |
| AI max speed (× base) | 0.88                  | 0.97           | 1.06                                                            |
| Racing line           | wobbly, wide          | clean          | tight and optimal, takes shortcuts and risky alternative routes |
| Drifting              | rarely, level 1       | often, level 2 | every corner, always aims for level-3 mini-turbos               |
| Item use              | random, often wasted  | sensible       | tactical (below)                                                |
| Aggression            | almost none           | moderate       | high                                                            |
| Rubber-banding        | only slows leading AI | ±6%            | up to +12% when behind, never slows when leading                |

- Tactical item use on Hard: holds defensive items (Shield Bubble), drops Oil Slicks behind when leading, saves orbs for the leader, and uses Nitro on shortcuts.
- The gap must be clearly noticeable: a reference autopilot driving the same clean line on each level — no drifts, no items — finishes 1st–2nd on Easy, 3rd–5th on Normal, and never wins on Hard.

#### Aggressive opponents

- **Blocking:** when a kart less than about 12 units behind moves out to overtake, the AI covers the overtaking side. The shift is smooth and speed-limited, so it can be beaten with a feint, and the AI never leaves the road to block.
- **Squeezing:** side by side, the AI drifts towards the other kart and pushes it towards the edge or the grass.
- **Ramming:** occasional side bumps through the normal kart-vs-kart collision (§4.2), with a cooldown and a per-difficulty probability. On Hard a ram may push a kart towards open edges (Neon Skyway); on Easy and Normal the AI never rams near open edges.
- **Fairness:** no blocking or ramming during the countdown and the first 3 s, never against karts that are falling, respawning, spun out or invulnerable, at most one AI actively ramming the same kart at a time, and the AI must not crash itself into walls or hazards while doing any of this.
- AI karts fight each other too, not only the player.
- **Personality:** each of the 7 AI racers gets an aggression factor (Rusty and Bolt rough, Mika and Juniper clean), multiplied by the difficulty's aggression. M14 builds on this with the full characters.

#### M12 tests

- Difficulty spread: seeded AI-only races plus the reference autopilot on every track and difficulty. The autopilot's finishing positions follow the targets above, and average AI lap times differ by at least 6% between Easy and Normal and between Normal and Hard.
- On Hard, the clean-line autopilot wins 0 of 10 seeded races per track, while an autopilot that drifts with mini-turbos and uses Nitro wins at least 1 of 10.
- Blocking: in a scripted overtake on a straight, Normal and Hard AI covers the overtaking side within 1 s; Easy mostly doesn't.
- Ramming: ram counts fall within the configured range per difficulty, with no ram during the countdown, the first 3 s, or against falling, respawning or invulnerable karts, and Easy and Normal never ram near open edges.
- Containment: all M9 and M11 containment and solid tests still pass at the new speed, and `smoke:gp` reports 0 escapes on all three tracks.

**Done when:** all gates and tests pass, the game is noticeably faster, the three difficulty levels are clearly different, and the AI blocks, squeezes and occasionally rams without being unfair.

### M13: Scenery, sky, trackside banners and rename to "Wacky Karts"

The surroundings look empty. Make every track feel like a real place, add banners advertising the game, and rename the game.

#### Rename the game to "Wacky Karts"

- Rename everywhere: title screen, HTML `<title>`, README, `package.json` name, the Helm chart (`deploy/helm/wacky-karts`), image name (`wacky-karts`), Kubernetes labels, OCI labels, `NOTES.txt` and this plan's paths in §3 and §5.
- Keep the game title in **one place** (`GAME_TITLE` in `config.ts`) and use it everywhere in the UI and on banners.
- Design a simple **logo** in code (canvas or SVG): "WACKY KARTS" in a bold, slightly wobbly font style with a checkered flag. It's used on the title screen, banners and the start gantry.
- All gates, including `helm lint` and `kubeconform`, must still pass after the rename.

#### Sky and lighting

- A sky with a colour gradient per track, a **visible sun** (a glowing disc with a soft halo) placed exactly where the directional light comes from, so shadows match the sun.
- **Clouds:** low-poly cloud clusters at different heights and sizes, drifting slowly across the sky. Meadow Loop: fluffy white clouds; Dune Canyon: a few thin streaks in a hazy warm sky; Neon Skyway: night sky with a **moon and stars** instead of the sun, and dark clouds lit from below by the city.
- **Distant layers** for depth: hills and mountains on Meadow Loop, mesas and rock towers on Dune Canyon, a city skyline with lit windows on Neon Skyway.

#### Scenery per track

| Track       | Scenery                                                                                                                                                                                                          |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Meadow Loop | Several tree types (pines, round leafy trees, birches), bushes, flowers and grass tufts, a small farm with a barn and a windmill, a pond, fences along the road, a grandstand with a cheering crowd at the start |
| Dune Canyon | Cacti, dead trees, tumbleweed piles, rock arches and boulders, an old mine entrance with rails, a water tower, desert birds circling overhead                                                                    |
| Neon Skyway | Floating platforms, skyscrapers with lit windows, searchlights sweeping the sky, flying cars passing in the distance, holographic signs                                                                          |

- Trees sway slightly in the wind, the windmill turns, the crowd waves. Small animations make the world feel alive.
- Use **instancing** for repeated objects (trees, grass, rocks, crowd) and vary their size, rotation and colour so they don't look copy-pasted.
- All scenery stays **outside the boundary** from M9, or has its own collision.
- Keep the 60 fps target from §4.9: limit density in `config.ts`, and thin out far-away scenery.

#### Trackside banners and billboards

Banners advertising the game and fictional, original sponsors, like the sponsor boards in real racing:

- **The game itself:** the "WACKY KARTS" logo, and slogans such as "Drift it like you mean it!" or "Grab the Nitro!"
- **Fictional sponsors**, tied to the game world: "Nitro Can Energy" (the item), "Pepper's Pit Stop", "Rusty's Repairs", "Zed's Galactic Tyres", "Volt Batteries", "Mika's Ice Cream".
- **No real brands or company logos**, and nothing from Nintendo, Warner Bros. or other games (§1, rule 1).
- Placement: along the main straights, on the start/finish gantry, on the sides of the Meadow Loop bridge, on the canyon walls, and as giant billboards on Neon Skyway's skyscrapers.
- Style per track: painted wooden boards and cloth banners on Meadow Loop, faded painted signs on rock walls in Dune Canyon, **animated neon billboards** (scrolling text, blinking lights) on Neon Skyway.
- Banners are canvas textures generated in code until M15, built from a list of banner texts in `config.ts`, so new ones are easy to add.

#### M13 tests

- No scenery object, banner or decoration is inside the boundary without collision (checked at 100 sample points per track).
- The sun's position in the sky matches the directional light's direction (within 2°).
- `GAME_TITLE` is used everywhere: no "Turbo Karts" string remains anywhere in the repo (except the git history and `docs/DECISIONS.md`).

**Done when:** all gates and tests pass (including `helm lint` and `kubeconform` for the renamed chart), every track has its sky, sun or moon, clouds, distant layers, scenery and banners, the game is called "Wacky Karts" everywhere, and the game still runs at the performance target.

### M14: Characters and karts

Every racer gets a **distinct character** and a **choice of kart**, with a select screen and stats that change how the kart drives. Characters and designs must be original (§1, rule 1).

#### Characters (8, one per racer)

| Name               | Character                                       | Weight class | Silhouette ideas                         |
| ------------------ | ----------------------------------------------- | ------------ | ---------------------------------------- |
| **Volt**           | Small robot with an antenna and a glowing visor | Light        | Boxy head, antenna with a blinking light |
| **Pepper**         | Fox in racing goggles                           | Light        | Pointed ears, bushy tail behind the seat |
| **Mika**           | Penguin with a striped scarf                    | Light        | Round body, scarf flapping in the wind   |
| **Juniper**        | Mechanic with a tool belt and a bandana         | Medium       | Bandana, big wrench on the back          |
| **Zed**            | Alien with three eyes                           | Medium       | Tall oval head, three eyes that blink    |
| **Bolt**           | Racing dog with a helmet and flag               | Medium       | Floppy ears out of the helmet            |
| **Rusty**          | Old steam robot                                 | Heavy        | Wide body, chimney that puffs smoke      |
| **Player default** | Customisable racer with a helmet                | Medium       | Helmet in the player's chosen colour     |

- Each character is built from primitives (until M15), with a **clearly different silhouette**: recognisable on the minimap colour, from behind in the chase camera, and in the select screen.
- Each has a main colour (used for its minimap dot and HUD) and a short name label above the kart for nearby AI karts.
- **Animations:** leans into turns, looks back when `Q` is held, bounces on landing, flails when spun out or falling, and celebrates at the finish (cheering when 1st–3rd, disappointed otherwise).

#### Karts (4 body types)

| Kart        | Speed | Acceleration | Handling | Weight | Look                          |
| ----------- | ----- | ------------ | -------- | ------ | ----------------------------- |
| **Classic** | 3     | 3            | 3        | 3      | Standard open kart            |
| **Dart**    | 2     | 5            | 4        | 1      | Small, light, low             |
| **Bruiser** | 5     | 1            | 2        | 5      | Wide and heavy with big tyres |
| **Drifter** | 3     | 3            | 5        | 2      | Long and low with a rear wing |

- The final stats are the kart's stats plus a small modifier from the character's weight class (light = +acceleration, −weight; heavy = +speed, +weight).
- Stats map to physics values in `config.ts`: speed → max speed (±8%), acceleration → acceleration curve, handling → turn rate and drift charge rate, weight → who gets pushed further in kart-vs-kart collisions and how much items slow you.
- **Balance:** no combination may be strictly best. Each kart has a weakness, and the spread between the fastest and slowest combination on a lap must stay within about 5%.
- Karts get the character's colour scheme, and every kart type is visually distinct from behind.

#### Select screen

- After choosing the difficulty: pick a character (8 in a grid), then a kart (4 options).
- A **3D turntable preview** of the selected character in the selected kart, plus stat bars that update live as you change the selection.
- Keyboard only: arrows to move, `Enter` to confirm, `Esc` to go back. The last choice is remembered in `localStorage`.
- In a GP, the choice stays for all three races.

#### AI

- The 7 AI racers are the other characters. Each has a preferred kart that suits it, so the field is mixed every race.
- AI uses the same stats as the player. No hidden bonuses beyond the documented rubber-banding (§4.6).

#### Code structure

- Character and kart **stats and data** live in `src/kart/roster.ts` and `config.ts` (game logic).
- **Models and animations** live in `src/render/characters/` and `src/render/karts/` (§4.9 layering rule). The physics never depends on the model.

#### M14 tests

- Stats are combined correctly for every character + kart combination (32 combinations).
- Balance: in a simulated time trial on each track, the lap-time spread between the best and worst combination stays within the limit.
- Weight affects kart-vs-kart collisions as specified (heavier kart moves less).
- Selection is saved and restored, and a GP keeps the same selection for all races.

**Done when:** all gates and tests pass, the select screen works with keyboard only, all 8 characters and 4 karts are visually distinct in the race and the preview, the stats noticeably change how each kart drives, and a full GP with a mixed field runs without console errors.

### M15: Graphics upgrade

Goal: a rich, textured look in the spirit of Tux Racer and newer kart racers, replacing the flat low-poly graphics. Game logic stays unchanged.

#### Assets (committed to the repo under `public/assets/`, nothing loaded at runtime from the internet)

- Only **CC0** assets are allowed. Sources: Kenney (e.g. the Racing Kit) for karts and track props, ambientCG and Poly Haven for PBR textures and HDRIs.
- **You cannot download files yourself** (`curl` is blocked). Write `docs/ASSETS-TODO.md` listing every file you need: source page, asset name, resolution and the target path in the repo. The human downloads them and puts them in place. Until then, keep the procedural graphics as fallbacks so the game still runs.
- Record every asset in `ASSETS.md`: file, source URL, author, licence (CC0).
- Budget: total assets under 60 MB. Textures at most 2K, compressed to **KTX2** (Basis) with `toktx` or `gltf-transform` if available. Models as **glTF/GLB**, Draco- or meshopt-compressed.

#### Rendering

- `MeshStandardMaterial` (PBR) with albedo, normal and roughness maps for road, curbs, grass, sand, rock and snow
- HDRI environment map (`PMREMGenerator`) for lighting and reflections, plus a matching sky
- Terrain around each track from a generated heightmap, with texture blending (splat map) between road edge, grass, sand and rock
- Sun light with soft shadow maps for all karts and big props (cascaded or a tight shadow frustum that follows the player)
- Exponential fog matching each track's theme
- Particle systems (instanced): dust behind karts off-road, drift sparks in the boost colours, boost exhaust flames, ambient sand or snow in the air
- Post-processing with `EffectComposer`: ACES filmic tone mapping, bloom (needed for Neon Skyway), SSAO, light motion blur or radial blur during a boost, FXAA or SMAA
- Character and kart models from glTF for all 8 characters and 4 karts from M14 (e.g. Kenney character and vehicle kits), keeping each character's silhouette, colours and animations; wheel rotation and steering animation; per-racer colours via material tint
- Upgraded start/finish gantries in the same themes as M11, and the M13 scenery, sky, clouds and banners upgraded to textured models and materials (banner texts stay data in `config.ts`)

#### Per track

| Track       | Look                                                                                                                 |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Meadow Loop | Asphalt with painted curbs, lush grass, trees, hills in the distance, a stone or wooden bridge, a bright midday HDRI |
| Dune Canyon | Sandy road, layered rock walls, a rock tunnel, heat haze (subtle distortion pass), late-afternoon warm HDRI          |
| Neon Skyway | Dark glossy road with emissive edge strips, city skyline, strong bloom, a night HDRI                                 |

#### Performance

- Graphics settings in the menu: **Low / Medium / High**. Low = no post-processing, no SSAO, small shadow maps, half the particles. Store the choice in `localStorage`.
- Targets: 60 fps on **High** with a mid-range dedicated GPU at 1080p, and 60 fps on **Low** with an integrated GPU.
- Use instancing for trees, rocks and particles, and level of detail (`LOD`) for props far from the camera.
- Show an FPS counter with `F3` for testing.

**Done when:** every gate passes, `ASSETS.md` lists every committed asset with a CC0 licence, all three tracks use the new graphics, the Low/Medium/High settings work, no console errors appear during a full GP, the procedural fallback still works when the asset files are missing, and the M9 debug overlay still lines up with the new graphics.

### M16: Play-test fixes and visual polish

Neon Skyway lights are far too bright, and colours look washed out on all tracks. Check the colour pipeline: renderer.outputColorSpace is sRGB; colour and albedo textures (and canvas textures) are SRGBColorSpace, while normal and roughness maps stay linear; tone mapping and the colour-space conversion happen exactly once (with EffectComposer that means an OutputPass at the end, and no double conversion); tone-mapping exposure per track. On Neon, reduce emissive intensity and the bloom strength/threshold, so only the neon edges and signs glow, not whole surfaces. Expose exposure and bloom per track in config.ts. Add a test that every colour texture is tagged sRGB and every data texture linear.
Racer name labels (e.g. "Rusty") stay visible in the menus after leaving a race. Every race-only DOM element (name labels, HUD, overlays) must be removed or hidden when a race ends, is quit, or restarts. Add a Playwright DOM test: after quitting a race to the menu, and after finishing one, no race-only element is visible.
From the review: M-2 (F4 dev-only, or behind ?debug), M-4 (logging only in dev), M-23 (draw the minimap track once to an offscreen canvas), M-24 (snap the shadow camera to texels against shimmer).
**Done when:** all gates pass, the sRGB/linear texture test and the Playwright DOM test pass, the per-track exposure and bloom values are in `config.ts`, and the human confirms in a test drive that Neon Skyway is no longer glaring and colours look saturated on all three tracks.

### M17: Test integrity

I-2: extract a headless RaceSim (track setup plus one step(dt, inputs)) from Game into src/race/; Game and all simulation tests use it; no test re-implements the tick.
I-3: make the containment check route-aware with ±1 neighbour, use one shared wall-tolerance constant, and fix the ground clamp's hysteresis instead of widening the check.
M-15: a second balance pass with drift enabled. M-19: compute the track layout once and pass it to physics and rendering. M-21: remove dead exports and move testOval to tests/fixtures/.
Done when: the same tests pass against the shared RaceSim, and a deliberately injected fork-surface bug is caught by the containment check.

### M18: Performance and load time

I-4: load and process the HDRI per track on track select, dispose the others, and shrink the HDRIs to 1K.
I-5: chunk instanced scenery per track segment so culling works; no shadows for far-away or small props and the drivers.
M-6 (one Basis transcoder), M-22 (no MSAA plus FXAA together), M-25 (dynamic import for loaders and post-processing), M-20 (split config.ts into sim and render).
Done when: first load transfers less than half as much as before, and the frame time on Medium and High improves measurably in a real browser (the human checks this).

---

## 8. Working rules for the agent

- Work through **one milestone at a time**. Don't scaffold later milestones early.
- Keep functions small and logic pure where you can (`race/`, `kart/drift.ts`, `items/items.ts`, `track/spline.ts`), so it can be tested without WebGL.
- Keep all tuning numbers in the config module (`src/config/`: `sim.ts` for simulation, `render.ts` for look-only, `index.ts` composes them), never scattered magic numbers.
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
- [x] M6 Tracks, menus, Grand Prix
- [x] M7 Container and Helm
- [x] M8 Polish
- [x] M9 Track containment fixes and debug view
- [x] M10 8-bit music and sound fix
- [x] M11 New track layouts and start/finish gantries
- [x] M12 Faster game, difficulty levels and aggressive AI
- [x] M13 Scenery, sky, banners and rename to Wacky Karts
- [x] M14 Characters and karts
- [x] M15 Graphics upgrade
- [x] M16 Play-test fixes and visual polish
- [x] M17 Test integrity
- [x] M18 Performance and load time
