# Code review — Wacky Karts

Review of `main` at `52c405a` (M15 + docs). Scope: test integrity, logic/render
separation, dev-hook leakage, container/nginx/Helm for OpenShift restricted-v2,
rendering performance, IP leftovers and GitHub-publishing blockers. CI
(`.github/workflows/ci.yml`) is out of scope; it was reviewed separately (fix in
`1052d62` on `claude/github-actions-container-review-d2160b`, not yet on this branch).

No code was changed for this review.

**Status at v1.0.0:** fixed before release — I-1 (game media moved to
`/media/`), I-6 (`NOTES.txt`), I-7 in part (`image.tag` defaults to
`appVersion`, `package.json` aligned to 1.0.0; versions still don't follow
git tags automatically), I-8 (security headers), M-5 (no source maps), the
service-account token from M-11, M-27 (private tap and local paths), and the CI
fix referenced above. Everything else is open.

## Gates run

| Gate                    | Result                               |
| ----------------------- | ------------------------------------ |
| `npm run lint`          | pass (eslint + `prettier --check .`) |
| `npm run typecheck`     | pass                                 |
| `npm test` (full suite) | pass: 32 files, 435 tests, 531 s     |
| `npm run build`         | pass; one chunk warning (see M-25)   |

Not run: Playwright e2e (`npm run smoke`, `smoke:gp`) — they start the Vite dev
server, which was out of bounds. `helm lint` / `kubeconform` / `hadolint` were not
run either (review only; nothing in `deploy/` changed).

The production bundle (`dist/`) was built and grepped to verify the dev-hook
findings below; it is gitignored and was left in place.

---

## Critical

None. Nothing found blocks deployment under restricted-v2, leaks secrets, or ships
third-party IP. The items below are sorted by impact within each tier.

## Important

### I-1 nginx caches non-hashed asset bundle as `immutable` for a year

- **Where:** `deploy/nginx.conf:54-57`, `src/config.ts:1110` (`assets.basePath: 'assets'`),
  `public/assets/**`
- **Why:** The `location /assets/` block assumes everything under `/assets/` is a
  Vite content-hashed file. But `public/assets/` is copied verbatim into
  `dist/assets/` — `manifest.json`, `models/**/*.glb`, `textures/*.ktx2`,
  `hdri/*.hdr`, `libs/basis/*` all keep stable names. After any asset change
  (`npm run assets:build`), returning visitors keep the old manifest/models for up
  to a year; a new manifest pointing at a removed model 404s silently and the game
  falls back to procedural for that piece.
- **Fix:** Either move the bundle out of the hashed namespace (e.g.
  `public/static/` + `basePath: 'static'`) and give it
  `Cache-Control: no-cache` (ETag revalidation) or a short `max-age`, or keep the
  path and split the nginx location:
  `location ~ ^/assets/[^/]+-[A-Za-z0-9_-]{8}\.(js|css|wasm)$ { … immutable … }`
  and a plain `location /assets/ { add_header Cache-Control "no-cache"; }`.

### I-2 Simulation tick is re-implemented in five test files

- **Where:** `src/core/Game.ts:836-848` (the real `raceTick`) vs. hand-rolled copies in
  `tests/m14-balance.test.ts:31-74`, `tests/m12-difficulty.test.ts`,
  `tests/playtest-m11.test.ts`, `tests/playtest-m14.test.ts`,
  `tests/tracks-m11.test.ts` (all construct `Spline` + `SplineTrackQuery` +
  `HazardSystem(def, spline, gantryObstacles(planGantry(…)), planSolids(…))` and
  call `race.update` / `hazards.update` themselves).
- **Why:** The comment in `m14-balance.test.ts:31` says "same wiring as
  Game.raceTick minus rendering/audio", but nothing enforces it. The copies already
  differ: `m12-difficulty` and `tracks-m11` run `ItemSystem.update`
  (`tests/m12-difficulty.test.ts:135-139`), the other three don't, and the order and
  arguments are duplicated by hand in each. Any change
  to `raceTick` (new system, different order, different collision pass) leaves the
  balance, difficulty and play-test suites green while the shipped game behaves
  differently. These are the ~9 min suites the plan relies on as gates.
- **Fix:** Extract a headless `RaceSim` (track setup + one `step(dt, inputs)`) from
  `Game` into `src/race/` and have both `Game` and the tests call it. Options
  (`items: false`) cover the time-trial cases.

### I-3 Runtime containment self-check was widened until it can't fail on branch tracks

- **Where:** `src/race/Race.ts:344-380`, `tests/containment.test.ts:36` (`WALL_TOL = 0.75`)
- **Why:** The dev/test-only surface check accepts the kart's height if it matches
  the nearest patch, **or** either of the two patches on each side, **or** any
  route's nearest patch (`nearestRoutePatchGapU`). The comment documents each
  widening as a fix for a specific M11/M12 failure. The result is that a kart
  standing on the _wrong_ road at a fork overlap, or a patch two samples away,
  counts as on-surface — exactly the class of bug the check exists to catch. The
  wall-escape tolerance is also different between the runtime check (`+0.5`) and the
  test (`0.75`).
- **Fix:** Make the association route-aware (Race knows the kart's route via
  `nearest.route`) and compare against that route's patch only, with ±1 neighbour.
  Use one shared constant for the wall tolerance. If the dither on patch boundaries
  is real, fix the ground clamp's hysteresis rather than the oracle.

### I-4 All three HDRIs (~18 MB) are downloaded and PMREM-processed at startup

- **Where:** `src/render/assets.ts:232-247`, `src/config.ts:1118` (`hdriByTrack`),
  `src/main.ts:29`
- **Why:** `preload()` fetches every track's 5.7–6.5 MB `.hdr` sequentially and
  generates three PMREM cube textures, even though a session might only ever play
  one track. This dominates first-load bandwidth (the rest of the bundle is ~15 MB)
  and keeps three env maps resident in VRAM. On a slow link, the track the player
  picks may still be on the procedural fallback when the race starts.
- **Fix:** Load the environment lazily per track on track select (prefetch only the
  selected track), cache it, and dispose the others. Consider 1K HDRIs (PMREM
  output is 256 px per face anyway) or the `.hdr` → `.exr`/UltraHDR route to cut
  each to well under 2 MB. `RGBELoader` is also the legacy name; three ≥ r169 ships
  `HDRLoader`.

### I-5 Track-wide `InstancedMesh` objects cast shadows and are never culled

- **Where:** `src/render/scenery.ts:246-247`, `src/render/TrackBuilder.ts:1152-1174`,
  `src/render/banners.ts:279-280`, `src/render/landmarks.ts:474-475`,
  `src/render/Renderer.ts:89-98` (`shadowArea: 45`)
- **Why:** Scenery, barriers, banner legs and fences are each one `InstancedMesh`
  spanning the whole track. Their bounding sphere covers the track, so neither the
  camera frustum nor the 90×90 u shadow camera ever culls them: every instance is
  drawn twice per frame (shadow pass + main pass), although the shadow map only
  covers a 90 u box around the player. On the long tracks this is the bulk of the
  vertex load. `assets.ts:126-129` also sets `castShadow`/`receiveShadow` on every
  GLB mesh, including the 8 skinned drivers.
- **Fix:** Chunk instanced meshes per track segment (e.g. 8–16 chunks per mesh,
  each with its own bounding sphere) so frustum culling works, and/or disable
  `castShadow` for far-only props (skyline, hills) and small ones (rocks, banner
  legs). Drivers can skip `castShadow` (the kart body's shadow is enough).

### I-6 Helm `NOTES.txt` is in the wrong directory and is never rendered

- **Where:** `deploy/helm/wacky-karts/NOTES.txt`
- **Why:** Helm only renders `templates/NOTES.txt`. The file sits at chart root, so
  `helm install` prints nothing; the Route/port-forward hints are dead.
- **Fix:** `git mv deploy/helm/wacky-karts/NOTES.txt deploy/helm/wacky-karts/templates/NOTES.txt`.

### I-7 Version is hardcoded in four places and none follows git tags

- **Where:** `deploy/helm/wacky-karts/Chart.yaml:6` (`appVersion: '1.0.0'`),
  `deploy/helm/wacky-karts/values.yaml:10` (`image.tag: '1.0.0'`),
  `deploy/Dockerfile:36` (`org.opencontainers.image.version="1.0.0"`),
  `package.json:4` (`"version": "0.1.0"`)
- **Why:** Known open point from the CI review; adding one detail: `values.yaml`
  sets `image.tag` explicitly, so the `default .Chart.AppVersion` in
  `_helpers.tpl:45` never applies and the comment at `values.yaml:8` ("The tag
  defaults to the chart appVersion") is false. Bumping `appVersion` alone deploys
  the old image. `package.json` disagrees with all of them.
- **Fix:** Set `image.tag: ''` so the helper default works. Drop the static
  `LABEL …version` from the Dockerfile (the CI metadata action already sets OCI
  labels) or pass it as `ARG VERSION`. In the release workflow, set chart
  `version`/`appVersion` from the tag (`helm package --version --app-version`).
  Align `package.json`.

### I-8 nginx serves no security headers; `add_header` inheritance will bite

- **Where:** `deploy/nginx.conf:44-64`
- **Why:** No `X-Content-Type-Options`, `Content-Security-Policy`,
  `Referrer-Policy` or `frame-ancestors`. The game loads nothing cross-origin
  (DECISIONS M15), so a strict CSP is cheap. Because every `location` already has
  its own `add_header`, headers added at `server` level would be silently dropped
  in those locations (nginx only inherits `add_header` when the child defines
  none).
- **Fix:** Put the headers in a snippet and `include` it in each location (or, if
  the nginx version in the image supports it, `add_header_inherit merge;` — check
  the nginx changelog before relying on it). Suggested set:
  `X-Content-Type-Options nosniff`, `Referrer-Policy no-referrer`,
  `Content-Security-Policy "default-src 'self'; img-src 'self' data: blob:; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'"`
  (verify `blob:`/`wasm-unsafe-eval` against the KTX2/Basis worker in a browser
  before enforcing — start as `Content-Security-Policy-Report-Only`).

## Minor

### Dev-only hooks and debug features

- **M-1 Smoke-test API compiled into production.** `src/core/Game.ts:239-418`
  (`debugFinishRace`, `fastForward`, `setAutopilot`, ~15 getters). `window.__game` is
  correctly gated by `import.meta.env.DEV` (`src/main.ts:30`) and verified absent
  from `dist/`, so the methods are unreachable — but they are class members and
  can't be tree-shaken (`fastForward`, `setAutopilot`, `debugFinishRace` are in the
  bundle). No security impact. _Fix:_ move them to a `DevHarness` class that wraps
  `Game` and is only constructed inside the `import.meta.env.DEV` branch.
- **M-2 F4 debug overlay ships enabled in production.** `src/render/raceView.ts:161`,
  `src/core/Game.ts:145-149`. The overlay (spline, wall lines, telemetry) is
  constructed unconditionally and any player can toggle it. Harmless, but it's a
  dev tool and shows internals. _Fix:_ construct and bind F4 only under
  `import.meta.env.DEV` (or behind a `?debug` query flag if wanted in prod).
- **M-3 Containment counters left in the bundle.** `src/race/Race.ts` fields
  `escapeTicks`, `worstOvershootU`, etc. The `import.meta.env.DEV || MODE === 'test'`
  block itself _is_ dead-code-eliminated (verified in `dist/`); only the fields and
  getters remain. Fine as is.
- **M-4 `console.info` on every state change in production.**
  `src/core/Game.ts:148,153,190,783,886,906,1079,1118,1123`,
  `src/render/assets.ts:95-135`. _Fix:_ route through a `log()` helper that is a
  no-op unless `import.meta.env.DEV`.

### Container, nginx, Helm

- **M-5 Source maps are built and served publicly.** `vite.config.ts:6`
  (`sourcemap: true`) → `dist/assets/index-*.js.map` (4.7 MB) ships in the image
  with a `sourceMappingURL` comment. For an MIT repo this isn't a secret leak, but
  it's 4.7 MB of dead weight per image. _Fix:_ `sourcemap: 'hidden'` (or `false`) and
  publish maps as a CI artifact if needed.
- **M-6 Duplicate Basis transcoder.** Vite emits hashed copies of
  `basis_transcoder.{js,wasm}` (585 kB, pulled in by three's `KTX2Loader`
  `new URL(...)`), while `src/render/assets.ts:193` points the loader at the vendored
  copy in `public/assets/libs/basis/`. One of the two is never fetched. _Fix:_ drop
  the vendored copy and let the loader use the bundled URL, or stop Vite from
  emitting it.
- **M-7 gzip misses the big compressible types.** `deploy/nginx.conf:38`. `.wasm`
  (527 kB → 249 kB gzipped) and `.hdr` are not in `gzip_types`; `gzip_vary on` is
  missing. _Fix:_ add `application/wasm` and, if you keep `.hdr`, a `types {}`
  mapping for `image/vnd.radiance` plus that type in `gzip_types`.
- **M-8 Base images pinned by tag, not digest.** `deploy/Dockerfile:9,21`. Tags are
  mutable. _Fix:_ `FROM nginxinc/nginx-unprivileged:1.31.7-alpine3.24@sha256:…`
  (Renovate/Dependabot can keep digests current).
- **M-9 `npm ci` runs install scripts in the build stage.** `deploy/Dockerfile:14`.
  Nothing in the dependency tree needs them for a Vite build. _Fix:_
  `RUN npm ci --ignore-scripts`.
- **M-10 OCI labels incomplete.** `deploy/Dockerfile:34-36`. No `source`,
  `licenses`, `revision`. GHCR uses `org.opencontainers.image.source` to link the
  package to the repo. _Fix:_ add them (or rely on the CI metadata action and drop
  the static label block).
- **M-11 Pod hardening gaps (all restricted-v2-compatible, none required).**
  `deploy/helm/wacky-karts/templates/deployment.yaml`, `values.yaml`:
  - no `automountServiceAccountToken: false` (nginx needs no API token);
  - `emptyDir` for `/tmp` has no `sizeLimit` (use `medium: Memory`,
    `sizeLimit: 16Mi`);
  - `replicaCount: 2` but no `PodDisruptionBudget` and no
    `topologySpreadConstraints`;
  - `ingress` has no `tls` block, unlike `route`.
- **M-12 Entrypoint scripts run against a read-only rootfs.** The
  `nginx-unprivileged` entrypoint runs `/docker-entrypoint.d/*.sh`; with
  `readOnlyRootFilesystem` the IPv6 and envsubst scripts log "not writable, skipping"
  on every start. Harmless noise. _Fix:_ `ENV NGINX_ENTRYPOINT_QUIET_LOGS=1`, or
  `CMD ["nginx", "-g", "daemon off;"]` with `ENTRYPOINT []`.
- **M-13 `.dockerignore` misses some paths.** `.github`, `deploy/helm`,
  `deploy/schemas`, `.claude`, `*.png` in the root, and any local `.env` are sent to
  the build context. Only the build stage sees them, but `COPY . .`
  (`deploy/Dockerfile:17`) invalidates the layer cache on any change to them.

### Tests

- **M-14 Lap-time floor lowered from 50 s to 45 s.** `tests/tracks-m11.test.ts`
  (commit `d50aab2`). The ceiling was tightened in the same commit (80 → 60/70/80 s),
  so net coverage improved; noting it because it's the only numeric tolerance in
  the history that was loosened. The other threshold change in history (`5th/8` →
  `6th/8` in the e2e smoke, M12) is tied to the AI difficulty change and is fine.
  No `.skip`, `.only` or `.todo` anywhere in `tests/`.
- **M-15 Balance test only covers no-drift driving.**
  `tests/m14-balance.test.ts:63` (`autopilot: { drift: false, items: false }`). The
  ≤ 5 % spread claim holds for top speed/acceleration/handling, but character stats
  that affect drift and mini-turbo charge are never exercised. _Fix:_ add a second
  pass with `drift: true`, or narrow the test name to what it measures.
- **M-16 Performance targets are logged, never asserted.**
  `tests/e2e/gp.spec.ts:83-84` prints FPS; `tests/perf.test.ts` only unit-tests the
  DPR stepping logic. A frame-time regression can't fail any gate. Acceptable given
  SwiftShader in CI, but worth saying in `README.md` rather than implying a perf
  gate.
- **M-17 Playwright `retries: 1`.** `playwright.config.ts:14`. Hides flakiness in the
  smoke project; the GP soak in particular. _Fix:_ `retries: process.env.CI ? 1 : 0`
  and report retried tests as warnings.
- **M-18 Structural mesh tests check existence, not placement.**
  `tests/crossings-m13.test.ts:115,155`, `tests/playtest-m14.test.ts:383,496`
  (`length > 0`). Fine as smoke checks; the meaningful geometry assertions live in
  the plan-level tests.

### Logic / rendering separation, duplication, dead code

The split is good overall: `src/track`, `src/kart`, `src/race`, `src/items` don't
import `three`, the DOM or `render/` (checked with grep); render modules consume
pure `plan*()` outputs (`planBarriers`, `planGantry`, `planPillars`,
`planLandmarksForTrack`, `planBannersForTrack`, `planFlora`), so collision and
visuals come from one source of truth per feature.

- **M-19 Plans computed twice, branch splines built four times.**
  `planGantry` runs in `Game.ts:716` and `TrackBuilder.ts:753`; branch `Spline`s
  are built in `TrackQuery.ts:128`, `solids.ts:221`, `TrackBuilder.ts:1059` and
  `ui/menus.ts:165` (16 samples for the minimap preview). Deterministic today, so no
  drift, but every load does the work twice and a future change to one call site's
  arguments would silently split sim and render. _Fix:_ compute a `TrackLayout`
  (main + branch splines, gantry, solids, barriers, landmarks) once in `Game` and
  pass it to both `HazardSystem` and `buildTrack`.
- **M-20 `config.ts` mixes sim and look data (1 501 lines).** `src/config.ts`.
  Comments like "Look data: render/ only" (`:1439`) mark the boundary by convention.
  _Fix:_ split into `config/sim.ts` and `config/render.ts`; an ESLint
  `no-restricted-imports` rule can then keep `render` config out of sim modules.
- **M-21 Dead exports.** `bestLapOf` (`src/core/bestLaps.ts:63`), `characterById`
  (`src/kart/roster.ts:92`), `bannerStyleFor` (`src/track/banners.ts:52`) have no
  callers in `src/` or `tests/`. `testOval` (`src/track/tracks/testOval.ts`) is a
  test fixture living in `src/` (tree-shaken out of the bundle; move it to
  `tests/fixtures/`). Many other exports are used only by tests or are exported
  types — fine.

### Rendering performance (smaller items)

- **M-22 MSAA plus FXAA when post-processing is on.** `src/render/Renderer.ts:59`
  (`antialias: true`) and `:220-224`. With the composer active, the scene renders
  into a non-MSAA render target, so the default-framebuffer MSAA only costs memory;
  FXAA does the actual AA. _Fix:_ create the renderer with `antialias: false` when
  the start-up preset uses post-FX, or give the composer an MSAA target
  (`samples: 4`) and drop FXAA on High.
- **M-23 Minimap redrawn from scratch every frame.** `src/ui/hud.ts:280,298-338`.
  The static track polyline is re-stroked each frame. _Fix:_ draw the track once to
  an offscreen canvas on track load and `drawImage` it, then draw kart dots.
- **M-24 Shadow camera follows the player without texel snapping.**
  `src/render/Renderer.ts:313-317`. Causes shadow-edge shimmer while driving.
  _Fix:_ snap the sun/target position to the shadow-map texel size.
- **M-25 Bundle size.** `index-*.js` is 1.05 MB (290 kB gzip); the warning limit
  was raised to 900 kB in `vite.config.ts:8` and is now exceeded. _Fix:_ split
  `three/addons` post-processing and the loaders (`GLTFLoader`, `KTX2Loader`,
  `RGBELoader`) into a dynamic import behind `AssetLibrary.preload()`.

### IP leftovers and GitHub publishing

No "Turbo Karts" string outside `docs/DECISIONS.md` (allowed by `PLAN.md:588`), and
no Nintendo character, item or track names in `src/`, `tests/`, assets or
`README.md`. All committed assets are CC0 (Kenney, Poly Haven, ambientCG) and
recorded in `ASSETS.md`. `LICENSE` is MIT. Nothing blocks publishing; a few things
are worth cleaning first:

- **M-26 `PLAN.md:12` — "in the spirit of Mario Kart".** Nominative and harmless in
  a design brief, but it's the only trademark mention in a public-facing file at the
  repo root. `PLAN.md:33,406,440,579` name Nintendo in the "don't" rules, which is
  fine. _Fix (optional):_ "in the spirit of classic arcade kart racers".
- **M-27 Personal paths and private tooling in docs.** `docs/DECISIONS.md:1198-1201`
  (`~/Git/mario-game`, "npm package … `turbo-karts`" — stale), `DECISIONS.md:10-11`,
  `ASSETS.md:9,85-88`, `docs/ASSETS-TODO.md:16`, `scripts/process-assets.mjs:10`
  reference a private Homebrew tap (`spearce/ktx`) and local paths. Contributors
  can't reproduce `npm run assets:build`. _Fix:_ document the upstream install
  (Khronos KTX-Software release pkg / `toktx` from GitHub releases) and mark the
  tap as the author's local workaround; update the stale M1 decision.
- **M-28 Mixed dependency pinning.** `package.json` pins most devDependencies exactly
  but uses `^` for `meshoptimizer`, `@gltf-transform/*` and `@types/node`. The
  lockfile covers it; pick one style.
- **M-29 Large binaries in git history.** ~31 MB of `.hdr`/`.ktx2`/`.glb` under
  `public/assets/` are committed directly. Under GitHub's 100 MB per-file limit, so
  not a blocker, but every asset revision grows the clone. Consider Git LFS before
  the next asset pass, or shrink the HDRIs (I-4).

---

## Overall assessment

The code is well above what one would expect from milestone-by-milestone
generation: strict TypeScript with `noUncheckedIndexedAccess`, a clean lint, a
deterministic fixed-step sim behind seeded RNG, and a real separation between pure
planning/simulation modules and three.js builders. Comments explain _why_ and cite
the plan section. Tests are substantial (≈ 30 suites, including long headless AI
races) and nothing is skipped.

The weaknesses are the typical ones for incremental AI work: the tests and the
runtime self-check copy or relax logic rather than share it (I-2, I-3), so the
heavy suites are less of a safety net than their run time suggests; a few things
grew by accretion (`Game.ts` 1 128 lines with test API mixed in, `config.ts`
1 501 lines, plans recomputed in several places); and the M15 graphics pass added
weight (18 MB of eager HDRIs, uncullable track-wide instanced shadows) without a
matching perf gate. The deployment side is solid for restricted-v2 — non-root,
arbitrary UID, read-only rootfs, dropped capabilities, seccomp — and its gaps are
caching correctness and hygiene, not security holes.

## Top 5 to fix first

1. **I-1** — split nginx caching so non-hashed `/assets/` files aren't `immutable`.
   One-file change, prevents stale assets on every future deploy.
2. **I-2** — extract a shared headless `RaceSim` so the balance/difficulty/play-test
   suites exercise the same tick as the game.
3. **I-4** — load HDRIs lazily per track (and shrink them); biggest first-load win.
4. **I-7 + I-6** — `image.tag: ''`, version from git tags, move `NOTES.txt` into
   `templates/`. Small, and makes releases predictable.
5. **I-3** — tighten the containment oracle to the kart's own route so it can catch
   fork/overlap surface bugs again.
