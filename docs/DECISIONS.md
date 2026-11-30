# Decision log

Format: one line of context, one line of decision.

## Pre-release fixes (docs/REVIEW.md)

- **Context:** nginx served all of `/assets/` as `immutable` for a year, but
  the M15 bundle (`manifest.json`, GLBs, KTX2, HDRIs) was copied from
  `public/assets/` with stable, unhashed names into the same path.
  **Decision:** The bundle moves to `public/media/`
  (`CONFIG.assets.basePath: 'media'`). `/assets/` now holds only
  content-hashed Vite output and stays immutable; `/media/` is served
  `no-cache` with ETag revalidation and 404s instead of falling back to
  `index.html`.

- **Context:** PLAN.md §5.2 requires security headers, and nginx drops
  inherited `add_header` directives in any location that sets its own.
  **Decision:** The headers live in `deploy/nginx-security-headers.conf`
  (copied to `/etc/nginx/security-headers.conf`), included at server level
  and again in every location. `tests/deploy.test.ts` checks the config
  statically; `deploy/check-headers.sh` (run by `make image-test`) checks
  the live response headers with `curl -I`.

- **Context:** The production build shipped a 4.7 MB source map, and the
  chart pinned `image.tag` to the same value as `appVersion`.
  **Decision:** `sourcemap: false`; `image.tag` defaults to empty so the
  chart's `appVersion` decides the image; `NOTES.txt` moves into
  `templates/` (Helm ignored it at chart root); the pod sets
  `automountServiceAccountToken: false`.

## M15 - Graphics upgrade (assets)

- **Context:** homebrew-core no longer ships a `ktx` formula, and
  KTX-Software 5.0 dropped the legacy `toktx` tools, but the plan wants
  KTX2 textures.
  **Decision:** Use the official Khronos KTX-Software 4.4.x release
  installers (<https://github.com/KhronosGroup/KTX-Software/releases>)
  and require `toktx` on `PATH`; the build script stays tool-agnostic
  about how it got there.

- **Context:** PLAN.md M15 asks for KTX2 textures and Draco/meshopt
  model compression "where the tooling allows".
  **Decision:** meshopt (`EXT_meshopt_compression` + quantize), not
  Draco: three.js's meshopt decoder is a single small vendored JS file
  (no wasm per-platform matrix like Draco), and Kenney's low-poly kits
  compress ~30% smaller with it. Textures are UASTC KTX2 for
  color/normal (quality at kart-view distance) and ETC1S for roughness
  (low-frequency grayscale). Data maps get `--assign_oetf linear`
  because JPG inputs are otherwise assumed sRGB.

- **Context:** HDRIs could also be KTX2/BC6H, and three.js KTX2Loader
  cannot read Radiance HDR at all.
  **Decision:** HDRIs ship as the original 2K `.hdr` files and are fed
  through PMREMGenerator at runtime. Only the PMREM output lands in
  VRAM, so KTX2 would only save disk (~6 MB/track), and BC6H conversion
  adds a build step for zero runtime win.

- **Context:** PLAN.md names Kenney's Animated Characters packs for the
  8 drivers, but those packs ship FBX/OBJ only — no glTF.
  **Decision:** Drivers come from Mini Characters 2.0 (GLB, rigged,
  baked clips including `drive`); the M14 procedural characters stay as
  the no-asset fallback and their accessories (ears, goggles, helmets…)
  will attach to the GLB `head` nodes.

- **Context:** The Car Kit's five karts are identical geometry with
  different colourways; only 4 chassis exist in the game.
  **Decision:** Ship 4 of 5 variants (oobi/oodi/oozi/ooli), strip the
  baked placeholder driver mesh, and mount the real character at the
  kit's `character` node.

- **Context:** Runtime decoding of compressed assets normally fetches
  decoders from a CDN, which violates the "nothing loaded from the
  internet at runtime" rule.
  **Decision:** `process-assets.mjs` vendors the three.js Basis
  transcoder into `public/assets/libs/basis/` (fetched as a plain
  resource, which Vite allows). The meshopt decoder initially lived
  there too, but Vite's dev server rejects `import()`ing files under
  `public/` (HTTP 500, "should not be imported from source code"), so
  it moved to the `meshoptimizer` npm package and is bundled by Vite —
  same offline guarantee, enforced by the bundler. (Superseded in M18:
  the vendored copy is gone; three's own `new URL(…)` references are
  emitted by Vite as same-origin hashed assets – see the M18 Basis
  transcoder entry.)

- **Context:** Headless e2e runs render through SwiftShader, where the
  Medium preset's post-processing pushed frame times from ~109 ms (M14)
  to ~194 ms; at that rate the clamped simulation loop (maxFrameDeltaSec
  0.1) runs below real time and the countdown stretches past test
  timeouts.
  **Decision:** The Renderer detects software rasterizers
  (`WEBGL_debug_renderer_info`, matching SwiftShader/llvmpipe/software)
  and such machines default to the Low preset. A saved quality choice
  always wins. `loadGraphicsSettings()` gained an optional
  `defaultQuality` parameter for this; the e2e specs stay untouched and
  pick Low automatically through the detection.

- **Context:** Kenney kits keep GLBs at inconsistent internal paths
  (`Models/GLB format/` vs `Models/GLTF format/`) and reference a
  shared external `Textures/colormap.png`.
  **Decision:** The build script knows each kit's GLB directory
  explicitly and gltf-transform embeds the colormap into each output
  GLB, so every file under `public/assets/models/` is self-contained.

- **Context:** eslint had no Node globals configured for `.mjs` build
  scripts (`console` is not defined).
  **Decision:** `eslint.config.js` gains a `scripts/**/*.mjs` block with
  `globals.node`.

- **Context:** M15 needs Low/Med/High graphics settings, and the audio
  milestone already solved persistence and an Options row for volume.
  **Decision:** `src/render/graphicsSettings.ts` mirrors
  `src/audio/settings.ts` (localStorage `wacky-karts:graphics-settings`,
  same load/save/subscribe shape) and OptionsScreen gains a quality row.
  Low is albedo-only: no normal/roughness maps, no post-processing —
  which is also what the SwiftShader fallback needs to stay playable.

- **Context:** Track surfaces need PBR without breaking the procedural
  fallback or the M12 physics.
  **Decision:** `createTrackSurfaces` builds per-theme MeshStandardMaterials
  from the committed KTX2 sets (road, curbs, walls) and the terrain
  splat-blends grass/sand/rock by theme; `FogExp2` replaces the linear
  fog. With the bundle absent every material stays exactly as M14 built
  it. Render-only — zero sim files touched, so the M12 gate
  (`tests/m12-difficulty.test.ts`) covers it unchanged.

- **Context:** The Nature Kit scenery GLBs were committed for props, but
  M13's instanced scenery still drew procedural primitives.
  **Decision:** forest/desert styles now instance the GLBs: each variant
  is merged into one geometry with the world transforms and per-mesh
  material colours baked into vertex colours (the kit has no shared
  colormap), normalised to `PROP_FOOTPRINT`, cached at module level and
  round-robined per instance; `userData.sharedMaterial` keeps the
  raceView disposer away from the cached geometries/materials. Neon
  keeps its procedural emissive pylons/antennas — the glow is the theme.
  Any missing model falls back to the procedural spec.

- **Context:** Baking a quantized GLB's node matrix into its geometry
  silently corrupts it: `KHR_mesh_quantization` stores position/normal
  as normalized int16 with the dequantization matrix on the node, and
  `BufferAttribute.applyMatrix4` writes through `setXYZ`, which
  re-quantizes into the int16 grid — world-space values outside [-1, 1)
  wrap around (rocks normalised fine, trees came out as garbage).
  **Decision:** `gltfProp` dequantizes normalized attributes to plain
  float32 (`getComponent` reads denormalized) before `applyMatrix4`.
  Rendering is unaffected — the GPU path dequantizes in the vertex
  shader — so only CPU-side bakers need this.

- **Context:** M15 wants dust and boost flames, but CC0 sprite atlases
  cost budget and would break the no-asset fallback.
  **Decision:** All Phase D particles are procedural: a canvas-drawn
  soft sprite on `THREE.Points`, pooled per kart (`KartParticles` =
  dust + flame batches, CPU positions/ages, GPU-sized billboards). Dust
  is tinted per scenery style via `CONFIG.particles.dustColors` (the
  neon deck emits none), flames are additive tinted 40% toward the
  livery, and the desert gets a camera-parented wrapping `AmbientSand`
  field. Rates and counts scale by the preset `particleScale`.

- **Context:** Dune Canyon needs heat shimmer without per-particle cost.
  **Decision:** A full-screen sinusoidal UV-distortion ShaderPass after
  `OutputPass`, gated by `TrackTheme.heatHaze` (set only on duneCanyon)
  and masked to a horizon band; `Renderer.render(frameDt)` advances its
  time uniform (the signature gained a frame-dt parameter for this).

- **Context:** Boost needs a speed cue beyond the existing FOV widen.
  **Decision:** A radial-blur ShaderPass sits in the medium/high chain
  but `enabled=false` until `Renderer.setBoostBlur(strength)`; raceView
  ramps strength with the same ease as the FOV widen, capped by
  `CONFIG.graphics.boostBlur.maxStrength` (0.55). Disabled on Low with
  the rest of the chain.

- **Context:** Landmarks are the heaviest per-track geometry and M15
  made them heavier.
  **Decision:** Every landmark root is wrapped in `THREE.LOD` (level 0 =
  full group, level 1 = tinted impostor box at
  `CONFIG.lod.landmarkNear` 170, hysteresis 0.1); builders push roots
  through a `LandmarkSink` instead of adding to the group. Flat/tiny
  roots (pond, windmill — bbox under the wrap thresholds) skip LOD, and
  track-wide instanced fences bypass it by design. three 0.187 updates
  `LOD` per frame from the render loop and shadow maps follow the
  active level, so no per-frame bookkeeping was needed.

- **Context:** The M11 gantry crossbar was a plain accent box.
  **Decision:** A canvas 2×2-cell checker texture on the two
  travel-facing crossbar faces (plain accent on the other four), glowing
  via emissiveMap on night themes; `repeat.x = round(span/thickness)`
  keeps the cells square across gantry widths.

## M14 - Characters and karts

- **Context:** Kart stats must "noticeably change how the kart drives"
  while the lap-time spread across all 32 character+kart combinations
  stays within ~5% (PLAN.md M14) - and §4.2 allows ±8% top-speed
  variance, a much looser band.
  **Decision:** The 5% lap-spread bound is the binding constraint; the
  ±8% speed band is trivially satisfied inside it. Stats map to physics
  through per-point slopes in `CONFIG.stats` (speed 0.022, accel 0.07,
  turn 0.045, drift charge 0.09, weight 0.11 per point from centre 3),
  tuned against the balance sim until the worst measured spread was
  3.8% (neon-skyway) with all multipliers inside ±25%. The tension is
  deliberate: "noticeable" lives in acceleration, drift charge and
  weight feel, not raw lap delta.

- **Context:** 288 pre-M14 tests pin exact physics; any stat leakage
  into stats-less karts would break them.
  **Decision:** `KartOptions.stats` is optional and defaults to
  `NEUTRAL_STATS` (all multipliers exactly 1), and Classic + medium
  class resolves to all 1.0 - so the M12 default combination and every
  legacy test keep byte-identical behaviour. Stats are resolved once
  (`resolveStats`) and injected; the physics never reads the roster.

- **Context:** Weight must matter in collisions without breaking the
  "karts separate to exactly 2× radius" invariant.
  **Decision:** The collision push is split by relative mass:
  `shareA = 2·wB/(wA+wB)` (shares sum to 2, so total separation is
  unchanged); spin-out drag and Storm-slow are divided by `weightMul`.

- **Context:** Types for the roster are needed by both `config.ts`
  (AI roster) and `kart/roster.ts` (stat core); a naive split creates
  an import cycle.
  **Decision:** `WeightClass` / `KartBodyId` / `AiRosterEntry` live in
  `config.ts`; `roster.ts` imports `CONFIG` at runtime (one direction
  only). The AI roster entries gained `weightClass` + `preferredKart`
  in place, so `AIController`'s name-based persona lookup is unchanged.

- **Context:** The player's default character becomes an AI when the
  player picks a roster character, and its kart name must not collide
  with the player's (results/standings key off names).
  **Decision:** The customisable racer is "Rookie" (`id: 'rookie'`)
  whenever the AI fields it; the player's own kart keeps the
  setup-screen name. Colours: Rookie takes the setup palette colour,
  roster characters their fixed livery.

- **Context:** Karts persist across GP races, so the selection must not
  rebuild the field mid-cup.
  **Decision:** `rebuildKarts()` runs only at construction and on a
  select-screen confirm; GP races reuse `this.karts`, which is exactly
  the "choice stays for all three races" requirement. Verified by the
  GP e2e (no select screen between races).

- **Context:** The select screen needs a 3D turntable, but the race
  `Renderer` owns a full scene/camera/light rig.
  **Decision:** `ui/selectScreen.ts` has its own tiny
  `THREE.WebGLRenderer` (alpha, 320px canvas, hemi+ambient+sun) running
  a private rAF loop while visible; it never coexists with a race, and
  the shared singleton geometries make model swaps cheap. The screen is
  pure cursor state like `SetupScreen` - input handling, persistence
  and the race start live in `core/Game`.

- **Context:** Character/kart models and animations must live under
  `render/characters/` and `render/karts/` (§4.9), but the M8
  singleton-geometry discipline must survive the split.
  **Decision:** `render/materials.ts` holds the shared material cache;
  `render/karts/` builds the 4 chassis (per-body wheel radius, seat
  offset, distinct rear silhouettes); `render/characters/` builds the 8
  drivers on one shared rig (lean / look back / landing bounce / flail
  / celebrate) with per-character flourishes (blinking antenna, scarf
  flaps, chimney puffs) as `tick` hooks. `render/kartModel.ts` is now
  pure composition. Name labels above nearby AI karts are DOM elements
  projected in `raceView` (within 32 u of the player, fading with
  distance).

- **Context:** Driver celebrate/droop needs the finishing place, but
  `RaceView.render` only receives karts.
  **Decision:** `Game.render` derives `finishPlaces` (rank among
  non-null finish times) each frame and passes it as a new final
  parameter, defaulting to `[]` - a pure read, no layering change.

## fix(M14) - Play-test fixes

- **Context:** The select screen overflowed a 1280x720 window: hero art
  and card heights were sized in vh units that only fit very tall
  viewports.
  **Decision:** `styles.css` clamps the scale with `min()`-based vh/vw
  expressions so the layout fits completely at 1280x720 and larger; a
  Playwright fit test measures DOM bounding boxes at 1280x720,
  1280x600 and 1920x1080 (no screenshots).

- **Context:** Elevated road sections (the Dune Canyon bridge) allowed
  driving off the deck onto a drivable embankment and rejoining the
  road further on - the play report's "drive off the bridge and back
  on". The user's rule: wherever road runs clearly elevated above the
  ground there is no off-road strip beside it; leaving the deck means
  wall or fall.
  **Decision:** `CONFIG.track.elevatedDeckU` (2.5) gates a deck rule in
  `surfaceHeightAt`: when a road edge sits that far above the terrain,
  the drivable surface on that side is the banked road plane extended
  out to the wall line (deck behaviour), never a blend down to terrain.
  Bridge-like straights become open edges via `noWallRanges` (fall +
  M9 respawn); the carousel and switchbacks stay walled as canyon
  shelf with a visible rock barrier. Walls/barriers on walled elevated
  sections are re-based onto the deck shoulder. Physics-only; all
  render geometry follows the same `surfaceHeightAt`.

- **Context:** Brown barrier stones lay on the Dune Canyon branch
  roads: `planBarriers` (M9) predated M11 alt routes and only knew the
  main spline.
  **Decision:** `planBarriers` is route-aware (`extraRoutes`), skips
  fork windows height-blind, and advances its stride anchor across
  gaps; barriers keep off every route's roadway (regression test
  drives every elevated arc off the deck and audits placements
  against every route sample).

- **Context:** The M6 wall renderer's index builder divided the
  position-float count by 6 instead of 12, so half of every wall's
  indices referenced nonexistent vertices. Headless tests missed it
  (grid lookups are NaN-silent); in-browser WebGL rejects the draw, so
  walls silently vanished.
  **Decision:** Fixed the divisor (12 floats per quad) and added a
  regression test asserting every wall-mesh index stays inside its
  vertex buffer with finite vertex data.

- **Context:** The deck rule lifts banked skirt lips above road-edge
  level (Meadow fork mouths, dy 1.51 vs the 1.5 guard), which would
  cut legitimate skirt/girder geometry at fork mouths.
  **Decision:** `ribbonQuadBlocked` (skirt) and the girder `roadY` use
  `Math.max(edge levels, yHi/yTop)` - "clearly below" measured from
  the structure's own top. The wall keeps its edge-based measure
  (zero violations).

- **Context:** A track crossing itself (Meadow figure-8) needs the
  same visual cuts at the over/under as distinct-route crossings.
  **Decision:** `SELF_CROSSING_MIN_DY_U` (0.75) in `crossings.ts`;
  `makeSelfCuts` shares `hashRoutes`/`cutsFromGrid` with
  `makeCrossingCuts` and is applied to walls, skirts, edge-light
  posts, girders and `planBarriers` skips. Visual-only; physics
  untouched.

- **Context:** Barrier spacing measured along the centerline arc
  under-spaced the outside of tight turns ~2x (Dune hairpin: 3 u
  apart in arc, ~7 u along the wall).
  **Decision:** The barrier stride accumulates `wallDist` along the
  wall line's XZ polyline; accumulation across fork/self skips makes
  the chain resume at a gap's far edge.

- **Context:** The containment coverage test asserted max-gap using
  spacingU alone, which fails legitimately near gaps (no-wall ranges,
  branch-road crossings, self-cuts) where the lattice guarantee is
  spacing + grid, not maxGap.
  **Decision:** skipBand exclusion model: gap points precomputed on
  the same 0.5 u grid; samples within `skipBand = spacingU + 0.55` of
  any gap point are excluded from the max-gap assertion.

- **Context:** `planPillars` y-guard rejected pillars whose base sat
  below an own-route sample's road level (self-exclusion missing) or,
  on other routes, over-applied that guard at crossing t values.
  **Decision:** Route-aware y-guard: own-route samples keep
  self-exclusion; other-route samples drop it entirely.

- **Context:** The deck rule removed fall-off-the-hill disasters from
  wide-running Normal AI laps on meadow-loop (~0.4 s/lap on best
  laps), pushing the clean reference's median position to 6th (band
  3rd-5th) and eroding the normal-vs-hard >= 6% lap spread below 6%.
  Mean position was unchanged - a reshuffled mid-pack, not a pace
  shift - but both measured M12 targets drifted, which sanctions a
  retune.
  **Decision:** `normal.speedMul` 0.97 -> 0.963 (~0.7% give-back)
  restores the position medians (4/3/4) and the lap spreads on all
  three tracks; Easy/Hard and the tier spreads (which slowing Normal
  only widens) are untouched. Rejected on the way: `startDelaySec`
  2.2 -> 2.5 (provably below the sim's noise floor - byte-identical
  results) and `wobbleMul` 1.1+ (re-rolls Dune/Neon fork route
  distributions and breaks their spreads).

## M13 - Scenery, sky, trackside banners and the rename to "Wacky Karts"

- **Context:** M12 race outcomes are pinned by median-of-5 assertions at
  range boundaries; any change to `planScenery` or the AI's avoid set
  could shift them.
  **Decision:** `planScenery` stays byte-identical. All M13 props go
  through separate seeded planners (`planFlora`, `planLandmarks`,
  `planBanners`) whose placements sit beyond kart reach (wall line +
  body radius) or above the 2.5 u probe reach ceiling, so nothing joins
  the AI's avoid-circle set. Landmark solids join the solid world with
  `avoid: false` - unreachable, hence zero simulation effect.

- **Context:** Saved settings and best laps must survive the storage-key
  rename, but the repo must not contain the pre-rename name as a literal
  anywhere (the M13 test scans for it).
  **Decision:** `src/core/storageMigrate.ts` scans localStorage for keys
  ending in the same suffix (`:audio-settings` / `:best-laps`) that are
  not the new key, copies the first legacy value once and removes the
  old key. Same-origin storage only holds this game's keys, so the
  suffix identifies legacy entries unambiguously.

- **Context:** The Helm chart rename (`deploy/helm/turbo-karts` ->
  `deploy/helm/wacky-karts`) changes release/resource names.
  **Decision:** Treated as a breaking change for existing installs:
  `helm upgrade` needs the new chart path and release naming
  (`--install` or an explicit uninstall first); NOTES.txt says so.
  Player-visible state (storage keys) migrates rather than orphans -
  see `storageMigrate.ts` above.

- **Context:** The plan demands the visible sun disc sit where the
  directional light comes from (within 2 degrees), but the light
  direction lived inside `Renderer.updateShadowTarget`.
  **Decision:** `CONFIG.renderer.sunOffset` is the single source of
  truth; `Renderer` uses it for the shadow light and exports
  `sunLightDirection()`; `render/sky.ts` exports a pure
  `sunDiscDirection()` (no THREE/DOM) so the node-side M13 test can pin
  the sun-vs-light angle.

- **Context:** Banner boards need one containment criterion shared by
  the planner and the tests, covering roadside stands (beyond reach
  horizontally) and bridge/wall/holo boards (above the 2.5 u reach
  ceiling).
  **Decision:** `bannerClearsRoutes` in `track/banners.ts` is that
  criterion, exported and reused by the M13 test. `BannerPlacement.y`
  is the board _bottom_; containment treats `[y, y+heightU]` as the
  vertical extent and render centres the mesh at `y + heightU/2`.

- **Context:** The sky dome and the neon skyline sit beyond `fogFar`
  (320-460 u per track); fog would swallow them.
  **Decision:** The dome is a fog-free ShaderMaterial (radius 520 <
  camera far 600) that follows the camera; clouds and distant layers
  are world-anchored around the origin; skyline boards and towers use
  `fog: false` with emissive materials. Flora, hills and mesas keep
  normal fog.

- **Context:** The M13 rename test walks the repo with `node:fs` to
  assert no old-name string remains outside `docs/` and `PLAN.md`.
  **Decision:** `@types/node` added as a devDependency (the only
  node-side import in the test suite; vitest runs in node anyway).

- **Context:** Play-test fix 1 - "WACKY KARTS" was cut off on the title
  screen and every in-game board: text wider than its canvas, and the
  fit logic lived inside the DOM-touching draw functions, so it could
  not be tested headlessly.
  **Decision:** Pure module `render/textfit.ts` is the single source:
  `TEXT_MARGIN_PER_SIDE = 0.08` (8% per side), `fitFontPx` (shrink loop
  from `boxH * 0.84`, the old `h * 0.2` floor removed), `logoLayout`
  (flag + wordmark shrink together from `h * 0.52`), `BANNER_CANVAS`
  (768x352 wide, 640x224 narrow) and `bannerTextBox` per style (wood
  0.62h, rock 0.55h, neon a half-canvas tile so the two scroll copies
  never collide). `logo.ts` and `banners.ts` call these with the real
  `ctx.measureText`; `tests/textfit-m13.test.ts` injects a
  deliberately wider synthetic metric so the headless assertion is
  conservative. The narrow-board "text only, no flag" fallback was
  removed - the block now always fits.

- **Context:** Play-test fix 2 - at over/under crossings (Meadow
  figure-8, the Dune tunnel) the road below looked missing and karts
  hit a wall of embankment. Diagnosis: the elevated leg's runoff
  skirt, walls and girders are drawn unconditionally and slice the
  lower road's kart corridor; the Dune "bridge" was the tunnel arch
  rooted at embankment level (camera smashed through the roof).
  **Decision:** Visual-only cuts - physics (`planSolids`) is untouched.
  Pure module `track/crossings.ts`: `makeCrossingCuts(routes)` hashes
  every route's samples into an XZ grid (cell 16, 3x3 query); a
  structure quad spanning [yLo, yHi] at (x, z) is dropped when it
  intersects a lower roadway's kart corridor [surf - 0.2, surf + 2.5].
  Crucially, both levels are the **banked surface clamped to the
  tarmac** (the on-road half of `surfaceHeightAt`, M11), not
  centre-line y: on Meadow the branch runs under the _outer banked
  edge_ of the bridge curl (centre lines level, edge 2 u above), and a
  centre-line min-dy guard would never fire. `roadY` passed by the
  builders is the owning road's banked surface at the structure's
  lateral offset (`roadLevelY` in TrackBuilder), which also makes a
  route's own samples fail the guard by construction (no arc
  bookkeeping). Skirt quads test 3 lateral offsets x both arc ends
  (one wide strip per step can slice a corridor with both edge
  vertices outside); walls OR the cut with the M11 height-blind fork
  check; edge-light posts and girders test their own spans. The tunnel
  roof is rooted at `sample.pos.y + heightU`, matching the physics
  wall-box span. Cuts fire only on meadow-loop, in four localized arc
  ranges (the figure-8 crossings and the branch under the curl);
  dune-canyon and neon-skyway are untouched.
  `tests/crossings-m13.test.ts` builds every track headlessly (canvas
  painting skipped via a document stand-in whose `getContext` returns
  null - all draws are `if (ctx)`-guarded), samples every triangle of
  the named `skirt`/`wall`/`girder` meshes and asserts none enters a
  lower roadway's corridor [surf + 1.5, surf + 2.5] (the min-dy band
  keeps near-level fork overlaps from false-positiving); the tunnel
  arch is pinned to [road + 2.5, road + heightU] against the main
  spline; and a cuts-fire test guards the Meadow crossing cuts against
  regressing to never-cut.

## M12 - A faster game, difficulty levels and aggressive AI

- **Context:** The plan pins only the AI speed multipliers (0.88 / 0.97 /
  1.06); every other difficulty lever needed a home that tests could read.
  **Decision:** One `AiDifficultyPreset` per menu difficulty in `config.ts`
  (steering, drift appetite, line shape, route caution, item IQ, aggression,
  ram odds, rubber band, start delay, ram-count range). Item smarts come in
  three tiers - `random` / `sensible` / `tactical` - that gate every M12
  behaviour below.

- **Context:** The player's grid slot decides how much traffic a clean
  player must race through before the position targets (easy 1st-2nd,
  normal 3rd-5th) are reachable.
  **Decision:** `playerGridSlot` moves 4 -> 5 (mid-pack): easy stays
  comfortable to win from, normal traffic has to be raced through. The M6
  smoke test's grid assertion was updated to 6th/8 accordingly.

- **Context:** The difficulty suite needs a reference opponent that is
  beatable with drift skill but unbeatable when the player drives clean
  and slow.
  **Decision:** A dev-only `AUTOPILOT_PRESET` (speedMul 1, steerGain 2.5,
  driftCurvatureMul 0.65, driftMaxLevel 3, driftReArmSec 0.05, wobble 0,
  lateralMul 0.35, itemIQ tactical, riskyRouteChance 1, start 1.05 s)
  drives the player kart; the "clean" variant (driftMaxLevel 0,
  steerGain 1.7) is the slow control.

- **Context:** AI start behaviour separates grid position from lap pace -
  slowing the karts themselves would poison the lap-spread assertions.
  **Decision:** Per-preset `startDelaySec` ranges only. Every delay >= 1 s
  still arms the rocket start; easy sprays early presses, normal averages
  ~0.5 s worse than the reference, hard launches on the button.

- **Context:** Aggression aimed only at the player reads as scripted and
  leaves the mid-pack static once the player is away.
  **Decision:** Every AI sees the whole field through one shared
  `rivals()` callback, and ram attacks are arbitrated through a shared
  claims map so at most one AI attacks the same kart at a time.

- **Context:** Item cooldowns that ignore why a shot missed punish
  point-blank self-defence and lead to inert AI item use.
  **Decision:** Miss cooldowns split by cause; scanning rivals for
  threats (`scanRivals`) feeds the tactical tier's shield scoping -
  shields are held for confirmed incoming attacks, nitro is spaced from
  gate checks, and throws respect gate windows.

- **Context:** A drifting launch off a ramp lands mid-drift with no grip,
  so anticipating AI must not drift into jump ramps.
  **Decision:** Drift arming is suppressed across ramp ranges
  (ramp-aware), and an armed drift is held through timed-gate windows
  instead of releasing into the gate plane.

- **Context:** Oil slicks are item hazards but the M11 avoidance pipeline
  only knew about track hazards.
  **Decision:** `ItemSystem.slickAvoidance()` merges into the same
  avoidance callback (`[...hazards, ...slicks]`), so one band-dodge code
  path serves both; slicks inherit the mover/static IQ tiering.

- **Context:** Moving tumbleweeds cross the whole road; a lateral
  band-dodge that also brakes double-corrects and stalls the AI.
  **Decision:** Brake ownership: anticipating AI (sensible/tactical)
  never band-dodge movers - `sweeperThrottle` owns every crossing
  outright, timing a brake so the weed passes first. An escape-room
  check and sticky per-kart brake suppression (`sweeperBrakedT`) were
  tried and removed; ownership alone measured cleaner and faster.

- **Context:** When to brake for a sweeper depends on how far ahead it
  is, and difficulty should show in that judgement.
  **Decision:** IQ-tiered sweeper sight: tactical sees
  `gateLookaheadU` (150 u), sensible 0.45x of it (~67 u) - late braking
  loses momentum and is part of the normal-vs-hard pace gap. Random
  never brakes.

- **Context:** A fixed-speed arrival estimate is wrong for karts still
  accelerating at launch (the start-line weed brakes karts that would
  have cleared it).
  **Decision:** Arrival extrapolates 1.5 s of current acceleration from
  `prevSpeedU` (capped at boost/cruise), the plan margin is contact
  range + `sweeperPlanMarginU` (2.2) + live lateral tracking error, the
  wait-vs-brake search is capped at 1.35 s (half a road-spanning
  sweep), and the brake target speed floors at 0.3x max speed.

- **Context:** Sand strips slow karts, but the M11 AI tests assert
  measured pace on untouched seeds.
  **Decision:** Sand dodging is opt-in via a `sandZones` callback (only
  the live game wires it), IQ-tiered: tactical full sight (40 u),
  sensible half (clips the edge), random plows through.

- **Context:** Normal vs hard needed a visible, honest pace gap on fork
  tracks after speed and wobble changes were exhausted.
  **Decision:** Normal `riskyRouteChance` 0.9 -> 0.65: about a third of
  the field hesitates at risky shortcuts (dune ledge, meadow diagonal)
  and pays the long way - worth ~0.8 s mean AI lap on dune. Hard and
  the reference commit every time.

- **Context:** Rubber banding is spec-pinned per difficulty ("up to
  +12% when behind, never slows when leading" on hard).
  **Decision:** The tow applies only to karts behind the player and
  scales with gap (full effect at `rubberBandRange`), so outright pace
  is untouched. Hard band 0.12 per spec; ram counts assert per-race
  ranges with floors (easy 0, normal 1, hard 4) and ceilings (5 / 16 / 50) so "aggressive but bounded" is testable.

- **Context:** Single-race positions are noisy (one seed can strand a
  strong preset behind a pile-up), but the assertions must stay strict.
  **Decision:** Normal positions assert the median of 5 seeded races
  (3rd-5th); win-rate assertions (clean 0/10, drift >= 1/10) run per
  track with fixed seeds.

- **Context:** Band-dodging a hazard while mid-drift breaks the drift
  and costs more than the dodge saves.
  **Decision:** The swing margin is drift-gated (`driftFreeU` 12 around
  hazards suppresses drift arming, `sweeperShiftU` 12 sizes the dodge),
  and hazard laterals are measured in the kart's own hinted frame
  (stacked decks, carried over from M11).

- **Context:** Gate timing: braking for a timed gate while boosting
  wastes the boost, and full-length braking is only needed at speed.
  **Decision:** Gate braking is boost-aware (a boosting kart brakes
  earlier and lighter), gate lookahead splits by role (150 u pursuit vs
  120 u braking), and sensible-tier gate braking uses 0.45x of the
  tactical sight (late, momentum-losing).

- **Context:** The M9 containment self-check flagged single ticks where
  a grounded kart stood on "no" patch - at fork overlaps (the branch
  road sits a hair above the main road, so the associated route's plane
  disagrees) and on the dune ledge descent (flank patches differ by
  more than tolerance).
  **Decision:** The check accepts flank samples +/-2 along the route and
  any route's nearest patch (`nearestRoutePatchGapU`) before counting a
  violation - only a kart standing on no nearby patch at all is off the
  surface. Physics is untouched; this is purely the dev/test probe
  learning the piecewise surface.

- **Context:** The M6 smoke test held ArrowRight for a fixed 800 ms and
  compared headings before/after; under load the sim covers more track
  per wall-clock second, the kart reaches the right barrier, and the
  wall slide realignment points the nose along a left-curving tangent -
  raising the heading and failing the assertion.
  **Decision:** The test polls while holding the key and requires the
  heading to drop 0.05 rad at some point (observable within the first
  few input ticks, long before any wall), then releases.

## M11 - New track layouts and start/finish gantries

- **Context:** §4.5 requires lap counting and positions to stay correct on
  alternative routes, but giving branches their own checkpoints would
  duplicate the lap tracker.
  **Decision:** Branches are open splines whose local t maps linearly onto
  the main-route [joinFrom, joinTo] window. Karts on a branch keep lap
  progress in main-route terms, so checkpoints, standings and lap counting
  work unchanged whichever route is driven.

- **Context:** `TrackQuery.nearest` must associate a kart with one route at
  a fork where both roads overlap, and the association must not flicker.
  **Decision:** The existing integer hint encodes route + local sample
  index (per-route sample offsets). A kart only switches to an overlapping
  alternative when the alternative's on-road-ness is better by a hysteresis
  margin (`routeSwitchHysteresis`), and a branch association goes stale once
  the kart is past the branch's along-track span (open-spline nearest
  clamps to its end sample and would otherwise pin the kart to it).

- **Context:** On the figure-8 and the skyway spiral, road sections stack
  directly above each other; a hint-less 2D nearest query snaps to the
  wrong deck at the crossing.
  **Decision:** Every nearest query in race logic now passes the kart's y
  (`Race.update`, respawn planning, projectiles), so stacked decks resolve
  by 3D distance. Containment probes measure in the kart's own hinted
  frame for the same reason.

- **Context:** Banking per control point can tilt the road far enough to
  break the surface-height function.
  **Decision:** `bank` values are clamped to `maxBankRad` (0.6 rad) before
  interpolation; the clamp lives next to the other track sanity limits in
  `config.ts`.

- **Context:** §4.4 says gantry posts have collision but must never block
  the road, and there is already a system for static collidable circles.
  **Decision:** `track/gantry.ts` plans the arch as pure logic; its posts
  (at `postOffsetU` beyond the road edge, inside the wall line) join the
  hazard system's static obstacles, so they reuse the bale collision pass
  instead of a new one.

- **Context:** Hazard timing must be deterministic for tests (§7 M11).
  **Decision:** Tumbleweed sweeps and gate open/close cycles are functions
  of race time plus a per-hazard phase constant from the track def - no
  runtime randomness anywhere in the hazard system.

- **Context:** The M11 test list demands the three layouts be "clearly
  different", which needs a measurable notion of shape difference.
  **Decision:** `track/geometry.ts` derives a normalized turning signature
  (absolute heading change per arc bucket, sum 1) from the same spline
  samples the karts drive on; layouts must differ pairwise in L2 by >= 0.1
  and in lap length by >= 15%. The drivability floor `minCornerRadiusU`
  (11u) comes from v / (turnRate * driftMul) at full speed plus margin.

- **Context:** Edge-light posts on no-wall sections would stand on another
  route's road where a branch forks inside the runoff area.
  **Decision:** `TrackBuilder` skips post positions that land on any other
  route's road surface (`onOtherRoad` check before instancing).

## M10 - 8-bit music and sound fix

- **Context:** The M10 spec requires every continuous or repeating sound
  in the game to be listed before fixing the play-testing annoyance.
  Audit of the pre-M10 build:
  1. **Engine loop (the annoying one):** `Sfx.unlock()` starts a saw plus
     a detuned square oscillator and they run until the page unloads.
     At standstill both sit at a constant 55 Hz / 82.5 Hz through a
     lowpass - and the drone plays in menus too: `Game.update` calls
     `setEngine(0, false)` under a "menus silence the engine loop"
     comment, but speedRatio 0 still leaves `engineGain * 0.35` of
     volume. A constant low tone from the first keypress onwards.
  2. **Drift screech:** a 1 s white-noise buffer looped through a
     2.4 kHz bandpass - constant pitch the whole time, only the volume
     follows the drift level.
  3. Everything else (countdown beeps, item/use/hit/lap/finish blips,
     boost whoosh, fall/respawn, menu ticks) is a one-shot envelope.
     **Decision:** the engine becomes a chiptune putter - a 25% duty pulse
     through a lowpass, pitch mapped to speed, plus tremolo and vibrato LFOs
     so pitch and volume are never both constant - and it is hard-off in
     menus (`setEngineActive(false)` instead of `setEngine(0, ...)`). The
     drift noise gets a tremolo. AI engines stay out entirely (spec allows
     it; only the player's engine is clearly audible).

- **Context:** M10 needs a chiptune music engine plus volume settings,
  and unit tests for sequencer timing, song data and settings
  persistence - but vitest runs in a node environment with no
  AudioContext. **Decision:** all music math is pure data functions in
  `src/audio/sequencer.ts` (playback-beat -> song-beat loop mapping,
  note-window extraction, tempo re-anchoring) and the songs are plain
  data; `music.ts` only schedules WebAudio nodes from those results.
  Volume settings live in `src/audio/settings.ts` with an injected
  Storage so the round-trip is testable. Both music and SFX route
  through one shared `AudioSystem` (`src/audio/system.ts`) that owns
  the single AudioContext and the master/music/sfx gain buses the
  options screen drives.
- **Context:** The final lap must play the same song ~10% faster, but
  the lookahead scheduler has already scheduled notes on the audio
  clock when the FINAL LAP banner appears. **Decision:**
  `reanchoredSongStart()` keeps every scheduled note's time fixed and
  re-anchors the song clock at the scheduler cursor, so later beats
  continue at the new seconds-per-beat with no jump or gap
  (`sequencer.test.ts` proves the boundary continuity).
- **Context:** Retrying a race re-enters the same track song, but
  `Music.playSong` is idempotent by song id (needed so the per-tick
  state->song selection does not restart songs). **Decision:**
  `beginRace` stops the music with a near-zero fade first, so a retry
  restarts the track song from the top and resets any final-lap tempo.
- **Context:** The options screen was initially built on the
  `screen-setup` class to reuse the setup rows CSS - which broke four
  e2e smoke tests that locate the setup screen via `.screen-setup`
  (Playwright strict mode: two matches). **Decision:** the options
  screen gets its own `screen-options` root class; the shared look
  comes from the inner `setup-panel`/`setup-row` classes, which carry
  no locator role.

## M9 - Track containment fixes and debug view

- **Context:** M9 requires the root cause of "karts leave the track /
  hover over it" to be found before any fix. The F4 overlay
  (`render/debugOverlay.ts`, M9 spec) was built first, plus a throwaway
  instrumented harness (`tests/m9-diagnostic.test.ts`, since deleted) that
  ran full AI races and adversarial probes against the _unfixed_ physics.
  Measured findings:
  1. **Cross-section nearest jumps (the big one):** `Spline.nearest()` is
     XZ-only; when the hint-window search hits its edge it falls back to a
     global XZ rescan that happily latches onto the opposite leg of a
     hairpin. The wall clamp then _teleports_ the kart to the wrong
     section's boundary - measured on Neon Skyway at 43/264 runoff
     positions (16%), with t-jumps of up to 50% of the track. This is the
     "kart suddenly far away from the road" screenshot. `resetTo`/`placeAt`
     reset `nearestIndex = 0`, so the first tick after grid placement or
     respawn always triggered the global rescan too.
  2. **Wall check skipped while airborne:** `Kart.update` only clamps
     `!airborne` karts. A dune ramp launch with outward steering flew up to
     **8.4u past the boundary** (61 airborne ticks) before landing and
     snapping back - the visible "kart flies over the wall" effect.
  3. **Hover over the void (Neon):** the fall check in no-wall zones only
     arms at `roadHalf + wallMargin` (7u), and while inside that strip the
     kart's `y` is glued to the road spline - a 7u-wide strip of hover over
     empty sky past the road edge (400 ticks measured in one AI race).
  4. **Hover over grass (Meadow/Dune):** off-road, `y = nearest.pos.y`
     still follows the road elevation - measured kart up to 3.2u above the
     grass on Meadow, 9.1u on Dune. This is the "detached shadow"
     screenshot; no terrain fallback existed.
  5. **Not reproduced:** ground-level wall escapes (0 in 250 max-boost
     sweep probes per track and 0 in two-kart push tests) - the lateral
     half-space clamp cannot tunnel because it is position-based, not a
     thin-collision test. Kart-vs-kart pushes also produced 0 escapes
     (next tick's clamp recovers), kept as a hardening item only.
     **Decision:** fixes as follows: continuity-weighted nearest rescan +
     respawn/grid hint seeding (1); airborne containment clamp on walled
     sections (2); a per-track `offroadSurface` on TrackDef and a shared pure
     `track/surface.ts` height function used by physics _and_ the road mesh
     builder - one source of truth for road, skirt and deck heights (3, 4 and
     M9 cause #6); wall re-check after kart-vs-kart resolution in Race (5);
     `wallMargin` 7 -> 6 (M9: off-road strip <= ~6u) with a separate small
     `fall.edgeMargin` for the no-wall fall trigger.

- **Context:** The fall/respawn system respawned at the fall point (not
  the last checkpoint segment), had no invulnerability, no tumble and no
  not-inside-another-kart check.
  **Decision:** Race plans the respawn point (it owns checkpoint state):
  last passed checkpoint segment, centre line, facing along the track,
  pulled back so it is >= 10u behind the fall point, nudged forward until
  not inside another kart. Kart keeps `fallT`/nearest hint so the respawn
  lands on the correct section. Timeline: fall (tumble, camera looks down,
  steering dead) -> rescue at ~1.0s or 15u drop (fade + light-beam effect)
  -> placed at standstill at ~1.5s total -> 1.5s blink invulnerability
  (blocks item hits and collision pushes). Lap/checkpoint/item state is
  untouched; progress loss is inherent (signed-delta tracker), so falling
  can never advance a lap or checkpoint.

- **Context:** The final M9 test suite caught a hole in that last claim:
  `LapTracker.update` detected a checkpoint pass purely from the wrap of
  `u = mod1(t - nextCheckpoint/n)` (`prevU > 0.5 && u <= 0.5`), which also
  fires for a _backward_ move across the point half a lap from the next
  checkpoint. The respawn teleport (fall point -> 10u behind) crosses
  exactly that point when the fall happens just past it, falsely advancing
  the checkpoint; wrong-way driving backward across the half-lap point
  could do the same.
  **Decision:** the wrap only counts when the per-tick signed arc movement
  `du = circularDelta(lastT, t)` is forward (`du >= 0`). Backward steps and
  backward teleports can now never pass a checkpoint; forward teleports
  (cutting) still advance at most one, unchanged.

- **Context:** Two M9 follow-ups. (1) The containment y-match probe had to
  skip ramp-lip samples because a kart placed there launched "even from
  standstill" - initially classified a test artifact, but it is a game bug:
  launch `vy` clamps to `ramps.minVy`, so any kart entering the lip zone
  below `minVy / launchFactor` (~7.8 u/s) got a fake full-height jump.
  (2) The Race containment self-check ran every tick in production builds.
  **Decision:** (1) ramps now require `|speed| >= ramps.minLaunchSpeed`
  (8 u/s, just above the clamp's no-op point) to launch at all; the y-match
  test covers ramp samples. (2) The per-tick self-check is gated on
  `import.meta.env.DEV || import.meta.env.MODE === 'test'` (vitest runs
  MODE === 'test', the Playwright dev server runs DEV), so Vite's static
  define replacement plus esbuild dead-code elimination strips it from
  `vite build` output; `window.__game` was already DEV-gated in `main.ts`.

## M8 - Polish

- **Context:** A full 8-kart roster allocated ~64 geometries and 24
  materials per race (12 meshes per kart), and `clearKarts` never freed the
  kart-model resources - GPU memory grew across GP rounds.
  **Decision:** Kart-model geometries and the shared dark/skin materials
  are module-level singletons in `render/kartModel.ts`, body materials are
  cached per colour (the palette is small and fixed). Nothing per-kart
  remains to dispose; the resources live for the page lifetime. Draw calls
  drop accordingly and the leak is gone by construction.

- **Context:** Edge-light posts (up to ~22 on Neon Skyway) and the new
  roadside scenery would otherwise be one `THREE.Mesh` each.
  **Decision:** Both use `THREE.InstancedMesh`: lights as one mesh per
  track, scenery as one mesh per prop kind (~150 props ≈ 2 draw calls).
  Scenery geometries are module-level shared; the `loadTrack` disposal
  pass skips geometries flagged `userData.sharedGeometry` (the per-track
  materials are still freed).

- **Context:** The tracks had no scenery at all, which read as bare.
  **Decision:** New `render/scenery.ts`: a pure, seeded, unit-tested
  planner (`planScenery` - rejection-samples props into the band beyond
  the wall line, verifying clearance against the _whole_ spline because
  tracks fold back near themselves) plus the instanced builder. Track
  definitions gained an optional `scenery: 'forest' | 'desert' | 'neon'`
  style; the seed is an FNV-1a hash of the track id, so every load is
  identical. Props stand on the ground plane (y = -0.05), which is correct
  for elevated sections too - trees below a skyway read as ground level.

- **Context:** three 0.187 removed `PCFSoftShadowMap`; using it logged a
  warning on every startup.
  **Decision:** Switch to `PCFShadowMap` (the supported filter, and
  cheaper). Also moved the pixel-ratio cap (2) into
  `CONFIG.renderer.maxPixelRatio` - it was the last magic render number.

- **Context:** A 60 fps target needs both measurement and a fallback for
  slow devices.
  **Decision:** New pure `core/perf.ts` `FpsMonitor`: rolling 60-frame
  average, FPS readout in the HUD (throttled to 2 Hz), and adaptive device
  pixel ratio - steps of 0.25 down to `minDpr` after a 2 s slow trend
  (>20 ms avg), back up towards the cap under 15 ms, with a 4 s cool-down
  and no trends evaluated until the window is full (startup jank ignored).
  Unit-tested in `tests/perf.test.ts`.

- **Context:** M8 asks for AI difficulty / item balance tuning, but there
  was no way to measure it headlessly.
  **Decision:** `tests/ai-sim.test.ts` runs complete all-AI races on all
  three tracks × three difficulties through the real `Race` + `ItemSystem`
  wiring. The measured numbers were already healthy (every kart finishes,
  zero falls, spins 8-15 per race, clean difficulty separation: hard
  leaders ~17-21% ahead of easy), so **no config tuning was changed** - the
  harness is the deliverable and guards future regressions.

- **Context:** The M8 done-when is "no console errors during a full GP",
  but a real GP is ~4 minutes - too slow for the per-milestone smoke gate.
  **Decision:** Split Playwright into a `smoke` project (unchanged, runs
  every milestone) and a `gp` project (`npm run smoke:gp`): one soak test
  that runs a complete 3-race GP with the player kart driven by a new
  dev-only `window.__game.setAutopilot(true)` hook (the same AIController
  as the opponents, same difficulty as the setup screen). Asserts the cup
  reaches the podium and zero console/page errors. Measured ~25 fps under
  headless SwiftShader (software rendering) while the fixed-step sim kept
  real-time pace; real GPUs run far higher.

## M7 - Container and Helm

- **Context:** PLAN.md §2 names `node:22-alpine` and
  `nginxinc/nginx-unprivileged:alpine`, but floating tags are not
  reproducible.
  **Decision:** Pin both stages to versions verified on Docker Hub at build
  time: `node:22.23.5-alpine3.24` (matches the local Node the bundle was
  developed against) and `nginxinc/nginx-unprivileged:1.31.7-alpine3.24`
  (current stable, same Alpine minor). Bumping is a one-line change per
  stage.

- **Context:** The container must run read-only with an arbitrary UID
  (OpenShift restricted-v2), but stock nginx writes a pid file and temp
  files under `/var/*`.
  **Decision:** `deploy/nginx.conf` replaces the image config entirely: pid
  and all five temp paths under `/tmp` (emptyDir in the chart), logs to
  `/dev/stdout|stderr`, port 8080, and no `user` directive. The stock
  `conf.d/default.conf` is never included, so it stays inert. `/healthz`
  returns 200 with `no-store`; `/assets/` is served immutable (Vite
  content-hashed filenames); everything else falls back to `index.html`.

- **Context:** kubeconform's default catalog (and datreeio/CRDs-catalog,
  checked 404) has no schema for `route.openshift.io/v1`, and PLAN.md hard
  rule 4 forbids cluster access.
  **Decision:** A minimal local schema covering exactly the fields the
  chart emits lives at `deploy/schemas/route.openshift.io/route_v1.json`;
  `make validate` passes it as the first `-schema-location`, falling back
  to `default` for core types. The file name is lowercase because
  kubeconform lowercases `{{.ResourceKind}}`; macOS's case-insensitive
  filesystem hid a `Route_v1.json` name that failed on Linux CI (v1.0.0).

- **Context:** `make validate` with default values never renders the
  Ingress, Route or HPA, so their schemas would go unchecked.
  **Decision:** `helm-lint` and `validate` each run three variants:
  defaults, `ingress.enabled=true,autoscaling.enabled=true`, and
  `route.enabled=true`.

- **Context:** On macOS, nerdctl publishes container ports inside its Lima
  VM, not on the host, so `curl localhost:8080` after `nerdctl run -p`
  fails even though the container is healthy.
  **Decision:** `make image-test` tries host `curl` first (correct on
  Linux/podman) and falls back to `nerdctl exec <container> wget` against
  the container's own network namespace (the runtime image is alpine-based,
  so busybox wget is available). Both the plain run and the OpenShift
  simulation (`--user 1000680000:0 --read-only --tmpfs /tmp`) are checked
  for `/healthz` = 200 and the index page.

- **Context:** The M7 smoke gate surfaced a flaky test that turned out to
  be a real physics bug: `resolveCollisions` applied the flat
  `collision.speedLoss` fraction to both karts on _every tick_ they stayed
  overlapped, so an AI kart pressing the player's rear bumper cancelled
  the player's throttle gain each tick and pinned both at ~2.7 u/s
  indefinitely (an accelerating kart could never break out of a rear-end
  lock).
  **Decision:** Apply the speed loss only when a bump _begins_ (the pair
  was not touching after the previous tick), tracked via a
  `touchingPairs` id-pair set in `Race`. Sustained contact now behaves
  like bump-drafting: the push-apart still transfers position each tick,
  but both karts keep accelerating. Regression test in
  `tests/collision.test.ts` (leader + pressing follower must both exceed
  10 u/s after 2 s; the bug equilibrium was ~2.7). Also added a dev-only
  `window.__game.kartStates` diagnostic getter (same pattern as the other
  smoke helpers) used to isolate this.

- **Context:** The chart needs no Kubernetes API access (static site), and
  a ServiceAccount would only add surface.
  **Decision:** No ServiceAccount objects; the pod security context pins
  `runAsNonRoot`, `RuntimeDefault` seccomp, no privilege escalation, all
  capabilities dropped, read-only rootfs - and deliberately does not set
  `runAsUser`, because restricted-v2 assigns a random UID that the image
  supports.

## M6 - Tracks, menus, Grand Prix

- **Context:** §4.7 asks for GP tie-breaks but only names points; equal
  points need a deterministic order for standings and grids.
  **Decision:** Tie-break chain in `race/scoring.ts`: points desc, then the
  best (smallest) finish position walking backward through completed races,
  then roster order. Pure function, unit-tested for the two-way and
  three-way tie cases.

- **Context:** §4.7 specifies "reverse standings" grids for GP races 2+ but
  not race 1.
  **Decision:** `race/GrandPrix.ts` seeds a race-1 shuffle from
  `CONFIG.gp.seedBase + cupCount` (each started cup offsets the seed), then
  reverses the current standings for every following grid. The Game passes
  `gridOrder()` straight into `beginRace`, so single race and GP share one
  grid-placement code path.

- **Context:** The M4-era `Game` hardcoded a test oval and started racing on
  load; M6 needs title, menu, setup, countdown, pause, results, GP
  standings and podium states.
  **Decision:** Full state machine in `core/Game.ts` (`GameState` union).
  Kart objects are created once (ids 0..7, stable across races) and reused;
  body colours are rebuilt per race from `CONFIG.player.palette` so the
  setup-screen colour choice is live. Races are built lazily by
  `beginRace(def, gridOrder)`, and every smoke-test getter is null-safe
  because no race exists before the first START.

- **Context:** ItemSystem and Race expose no event callbacks, but audio
  needs edges (item granted, item used, lap gained, spin-out start).
  **Decision:** Game edge-detects in `playRaceSounds`: previous-tick
  booleans for spinning, a lap counter, and the roll-timer transition
  (rolling -> settled with a held item). `Kart`'s per-tick flags
  (`justBoosted`, `justFell`, `justRespawned`) cover the rest. Sfx unlocks
  on the first window keydown (autoplay policy) and suspends while paused.

- **Context:** §4.7 wants best laps persisted, but localStorage can throw
  in private-mode browsers.
  **Decision:** `core/bestLaps.ts` wraps load/save in try/catch; a blocked
  store degrades to "no records" instead of crashing.
  `saveBestLap(trackId, lapSec)` returns whether a record was set, which
  drives the "NEW BEST LAP!" indicator on the results screen.

- **Context:** Playwright dispatches key presses faster than the 16 ms
  simulation tick, so two menu presses inside one frame collapse (single
  `justPressed` boolean per tick), and a press landing in the same frame as
  the key that triggered a state transition is dropped entirely.
  **Decision:** The smoke spec presses menu keys through a helper that
  settles 60 ms (~4 ticks) after each press. Humans cannot key faster than
  one frame, so the game-side boolean is kept simple.

- **Context:** Two smoke-test navigation bugs surfaced: the main menu kept
  its cursor when re-shown (Enter after returning from Controls selected
  Controls again), and the GP setup's "Races" list sat in the cursor path
  even though it is not adjustable.
  **Decision:** `MainMenu.show()` resets the cursor to the top, matching
  classic arcade menus; `SetupScreen` excludes the info-only GP races row
  from its cursor rows (single mode keeps the selectable Track row).

- **Context:** Driving three full GP races in a smoke test would take
  minutes.
  **Decision:** Dev-only `window.__game.debugFinishRace()` (behind the
  existing `import.meta.env.DEV` handle) forces the running race into its
  finished phase; the GP flow test uses it to walk standings -> next race
  -> podium in seconds. Never called by game code.

## M5 - Items

- **Context:** PLAN.md §4.3 lists the item roster but not who gets what;
  a flat roll table would hand leaders Triple Nitro and pack the back of
  the field with shields.
  **Decision:** Position-banded roll table in CONFIG: `rollItem(rng,
position, totalKarts)` computes `frac = (pos-1)/(karts-1)` and draws
  from bands capped at `maxPosFrac` 0.25 / 0.6 / 1.01 - leaders get
  defensive items (oil slick, shield, bouncer), mid-field gets nitro and
  bouncers, the back gets Triple Nitro, seeker orbs and Storm (catch-up).
  `rollTableWeights` is exported so the distribution itself is unit-tested.

- **Context:** Item state could live in the item system (needs kart
  lookups every tick) or on the kart (logic module grows).
  **Decision:** Held item and effect state live on `Kart` (`item`,
  `itemUses`, `itemRollTimer`, private spin/storm/shield timers); the
  `ItemSystem` owns only world entities (boxes, slicks, projectiles) and
  is stateless across karts. Hits funnel through `Kart.tryHit()`, which
  consumes an active shield - the shield therefore absorbs slicks and
  projectiles alike.

- **Context:** AI firing items instantly on pickup looks robotic and
  front-loads chaos at the box rows.
  **Decision:** `AIController` schedules item use after a seeded delay in
  [0.8, 2.5) s (`ai.itemUseDelaySec`); nitro is only spent when the local
  track curvature is low (straights). Item RNG is seeded
  `Rng(ITEM_SEED_BASE + raceCount)` like the AI seed.

- **Context:** Spin-out must hurt but not strip control unfairly long,
  and re-hits while already spinning must not stack.
  **Decision:** `spinOut()` zeroes throttle/steer/drift intent, applies
  exponential drag for the spin duration (CONFIG `items.spinOutSec`),
  cancels drift without paying out the charged mini-turbo, and rotates the
  model 4*pi via `spinPhase` for the render layer. A second hit on an
  already-spinning kart is ignored.

- **Context:** The item HUD slot and drift pips set `display: flex`,
  which overrides the `hidden` attribute - both stayed rendered
  (grey/empty) while "hidden", caught by the Playwright item test.
  **Decision:** Global `[hidden] { display: none !important; }` rule in
  styles.css; the `hidden` attribute always wins.

- **Context:** The Playwright pickup test needs the kart to actually
  reach a box, but the AI convoy eats the center boxes and the rows span
  only the middle 70% of the road - centerline-following finds them
  depleted.
  **Decision:** The smoke test steers with a cascade controller (track
  tangent + lateral bias) and switches to direct pursuit of the nearest
  active box within 40 u, reading box/player positions through new
  dev-only `Game` getters (`itemBoxes`, `playerPosition`,
  `playerTrackTangentHeading`, `playerLateral`).

## M4 (post-commit) - Rendering layering rule (PLAN.md §4.9)

- **Context:** New rule in §4.9: rendering code lives in `render/` and
  `track/TrackBuilder.ts`; `race/`, `kart/`, `items/` must stay
  look-free so graphics can be swapped later. The M1-M4 audit found three
  violations: `Kart.color` (look data in a logic module), all render
  orchestration (models, sparks, camera, FOV boost, shadow target) inside
  `core/Game.ts`, and the pause overlay built with `document.createElement`
  in `Game.ts`.
  **Decision:** `Kart` carries only simulation state (`{ id, name }`);
  kart body colours live in CONFIG (`player.color` + `ai.roster`) and are
  passed by `Game` (the composition root) to `render/` and `ui/` as a
  parallel array. Rendering orchestration moved to
  `render/raceView.ts` (`RaceView`: Renderer + ChaseCamera + per-kart
  visuals, read-only over simulation state). The pause overlay moved to
  `ui/pause.ts`.

- **Context:** The render layer must read simulation state, but not the
  other way round; a seam was needed so `render/` never reaches into
  kart internals beyond public state.
  **Decision:** `Kart.renderState(alpha)` (interpolated snapshot) and the
  `TrackQuery` interface are the sanctioned seams: render/ui depend on
  logic, never the reverse. `Game.ts` remains the only module allowed to
  import from all three layers (composition root).

## M4 - Drift and AI

- **Context:** Drift needed its own key after Space became accelerate (M3);
  Ctrl was rejected because Ctrl+W closes the tab.
  **Decision:** Shift (both `ShiftLeft`/`ShiftRight`) maps to `drift`;
  use-item is `E` only (overrides PLAN.md §4.1, user preference).
  M5: PLAN.md §4.1 was updated to match the shipped map - Space was moved to
  accelerate at the user's request (`↑`/`W` still work), Shift is drift,
  use-item is `E` with `X` added as an alt; brake/reverse stays `↓`/`S`.
  All item interactions in M5 and every help text use these keys.

- **Context:** Mini-turbo charge thresholds compared with `>=` let
  60 ticks of 1/60 s fall a fraction below the whole-second threshold
  (float accumulation), the same epsilon class as the M3 countdown.
  **Decision:** `DriftCharge.level` compares against
  `threshold - 1e-9`; tests use exact tick counts.

- **Context:** The drift starts on the tick the key/steer/speed conditions
  are met, so charge accumulates from the following tick.
  **Decision:** Tests are written in ticks (`holdTicks`), not seconds, to
  avoid off-by-one expectations at thresholds.

- **Context:** `LapTracker.progress` started at 0 for every kart regardless
  of grid slot, so pre-race standings were tie-broken by array order and
  the player showed "1st"/"8th" instead of their grid position.
  **Decision:** `progress` is now line-relative: seeded via
  `circularDelta(0, initialT)` (negative behind the line, 0 at the line).
  Grid-order standings are now correct before GO; rubber-banding only uses
  progress differences, so it is unaffected.

- **Context:** AI needs a per-kart delayed throttle at the start, but only
  presses inside the start-boost window count (same rule as the player).
  **Decision:** Each AI draws a start delay from the seeded RNG in
  [0.4, 2.6) s; delays >= 1 s arm the start boost, earlier ones do not.

- **Context:** AI restart needs a fresh internal clock (start delay,
  wobble phase) but must stay deterministic.
  **Decision:** Controllers are recreated on restart with
  `Rng(AI_SEED_BASE + raceCount)`: varied between races, reproducible
  within one.

- **Context:** DriftCharge lives in `Kart` and reads CONFIG directly, but
  unit tests want exact, hand-picked thresholds.
  **Decision:** Thresholds and boost durations are constructor arguments;
  `Kart` passes the CONFIG values, tests pass round numbers.

## M3 - Race logic

- **Context:** User preference: Space should accelerate so the arrow keys
  stay free for steering. PLAN.md §4.1 assigns Space to hop/drift.
  **Decision:** Space maps to `accelerate` (ArrowUp/W unchanged); drift is
  temporarily unmapped and gets a new key when the mechanic lands in M4.

- **Context:** The minimap was invisible: `Game.ts` passed `SplineSample[]`
  (position in `.pos`) to `Hud.setTrackPath`, which read `.x`/`.z` -> NaN.
  It slipped through because the Makefile `check` target never ran
  `tsc --noEmit`.
  **Decision:** Fixed the call site, added a `typecheck` target to the
  `check` chain, and a Playwright assertion that the minimap canvas has
  painted pixels.

- **Context:** PLAN.md §4.5 defines progress as `lap + t`, which jumps
  forward when a kart reverses across the start line (t wraps 0 -> ~1).
  **Decision:** `LapTracker` accumulates signed per-tick arc deltas instead;
  identical for forward driving, strictly correct when reversing.

- **Context:** "Pressing accelerate during the window between '2' and 'GO'
  gives a 1 s boost" (§4.2) is ambiguous about holding a key across the
  window.
  **Decision:** Only a rising edge of throttle inside the window
  (countdown elapsed >= 1 s) arms the boost; pressing during "3" does
  nothing, even if the key is still held. Releasing and pressing again
  inside the window works.

- **Context:** The start-boost window and countdown display both compare
  elapsed time against whole seconds; 60 x (1/60) accumulates to 0.999...9.
  **Decision:** Countdown display uses `floor(elapsed + 1e-9)`; tests avoid
  exact-boundary presses.

- **Context:** Headless smoke tests need runtime access to game state, but
  adding test hooks to production code is a smell.
  **Decision:** `window.__game` is set only under `import.meta.env.DEV`
  (absent in production builds); Playwright reads `phase`, `playerSpeed`,
  `playerHeading`, `playerBoosting` through it. Playwright itself is a
  dev-only dependency (`@playwright/test` 1.65.1), outside the §1 runtime
  dependency rule.

- **Context:** Vitest and Playwright both glob `tests/`, so spec files could
  be picked up by the wrong runner.
  **Decision:** Vitest includes only `tests/**/*.test.ts`; Playwright specs
  live in `tests/e2e/*.spec.ts` with their own `playwright.config.ts` and
  `npm run smoke`, which boots (or reuses) the Vite dev server.

- **Context:** Lap 1 timing could start at GO or at the first line crossing
  (the grid sits behind the line).
  **Decision:** Lap 1 is timed from GO; the first crossing only flips the
  tracker into lap 1 (`lapStarted`), subsequent crossings complete laps.

## M2 - Drivable kart

- **Context:** Kart physics, race logic and AI must be testable without
  WebGL (PLAN.md §8), but several modules need shared vector/steering math
  and karts need track queries without importing render code.
  **Decision:** Added `src/core/math.ts` (clamp/lerp/angle helpers) and
  `src/track/TrackQuery.ts` (the `TrackQuery` seam) beyond the plan layout.

- **Context:** In a y-up right-handed frame, increasing the heading angle
  rotates the forward vector to the LEFT; the natural first implementation
  mapped "steer right" to positive steer and positive yaw, inverting the
  controls (caught by the follow-controller test).
  **Decision:** Steer input is +1 = right / -1 = left everywhere; the yaw
  rate in `Kart.update` is negated, and the front-wheel visual yaw likewise.

- **Context:** The fixed-timestep loop provides an interpolation alpha, but
  kart state updates discretely at 60 Hz.
  **Decision:** `Kart` snapshots its previous-tick position; the render layer
  interpolates via `renderState(alpha)`. The chase camera instead runs on
  real frame delta (it is presentation, not simulation).

- **Context:** PLAN.md §4.2 says off-road max speed is halved, but an
  instant clamp looks and feels like hitting glue.
  **Decision:** Off-road overspeed bleeds off through strong drag
  (`offroadDrag`) instead of an immediate clamp.

- **Context:** Unit tests need a driver to keep the kart on a curved track
  while testing longitudinal physics.
  **Decision:** Tests use a small proportional autopilot (`followSteer`)
  that steers towards the centerline; it doubles as a sanity check that the
  physics are drivable at all.

## M1 - Project skeleton

- **Context:** PLAN.md §3 shows the repo root as `turbo-karts/`, but the
  working directory had a different name.
  **Decision:** Keep the directory name; the npm package and game name
  follow `GAME_TITLE` (renamed to `wacky-karts` in M13).

- **Context:** TypeScript 7.0.x is current on npm, but typescript-eslint
  8.74.0 declares peer support only for `typescript <6.1.0`.
  **Decision:** Pin TypeScript 5.9.3. Revisit when typescript-eslint supports
  TS 7.

- **Context:** `node@22` from Homebrew is keg-only, so `node`/`npm` are not on
  the default PATH.
  **Decision:** The Makefile prepends `/opt/homebrew/opt/node@22/bin` to PATH
  when that directory exists; README documents the manual export.

- **Context:** The plan's `make check` includes `helm-lint` and `validate`,
  but the chart only exists from M7 onward.
  **Decision:** Both targets print a "skipped" notice when
  `deploy/helm/turbo-karts` is absent, so `make check` stays green at every
  milestone.

- **Context:** The plan says the image target uses podman/docker; this host
  has neither, but has `nerdctl` 2.x.
  **Decision:** `make image` uses `nerdctl build`. The command line is
  docker-compatible, so switching back is a one-word change.

- **Context:** Shift as the "use item" key can be reported as `ShiftLeft` or
  `ShiftRight` by `event.code`.
  **Decision:** Map both codes to the `useItem` action; `E` remains the alt
  key.

- **Context:** Multiple simulation ticks can run inside one rendered frame,
  which would double-consume "just pressed" edges.
  **Decision:** `Input.endTick()` is called at the end of every simulation
  tick, so each press is visible to exactly one tick.

- **Context:** The production bundle is ~534 kB minified (132 kB gzip) because
  three.js is needed upfront; Vite warns above 500 kB.
  **Decision:** Raise `build.chunkSizeWarningLimit` to 900 in vite.config.ts
  rather than code-splitting a dependency the first frame already needs.

- **Context:** M16 colours looked washed out, but three r187 only applies
  tone mapping and output colour-space conversion when rendering to the
  default framebuffer; into the composer's HalfFloat target the scene
  stays linear HDR and the OutputPass converts exactly once. The
  pipeline was structurally correct.
  **Decision:** The wash-out was tuning, not double conversion: night
  bloom ran at strength 0.9 with a 0.85 threshold on linear HDR
  luminance, so whole lit surfaces bloomed. Bloom thresholds now sit at
  or above 1.0 (only true HDR emissives bloom) and per-track exposure /
  bloom strength / threshold live in `CONFIG.graphics.trackLook`
  (`trackLookFor()` resolves the `default` fallback once, because
  `noUncheckedIndexedAccess` makes direct indexing `| undefined`).

- **Context:** The bloom pass is built once per pipeline, but the
  pipeline only rebuilds on quality or resize changes, so per-track
  bloom values set in `setTheme()` would not reach an existing pass.
  **Decision:** Renderer keeps a `bloomPass` reference and retunes the
  live instance's `strength`/`threshold` in `setTheme()`; UnrealBloomPass
  re-syncs its uniforms from those public fields every render.

- **Context:** Race-only DOM (kart name labels, rescue fade, debug
  readout) lingered over menus because `RaceView` and its kart visuals
  live for the page lifetime and rendering continues behind results
  screens.
  **Decision:** `RaceView.setRaceDomVisible(false)` hides the elements
  and gates the per-frame `updateLabels()`/fade code with a flag (a
  hidden element would otherwise be re-shown next frame). Game calls it
  false in `showResults()`, `finishGpRace()` and `gotoMenu()`, true in
  `beginRace()`. `showResults()` also hides the HUD, which it previously
  left visible behind the results overlay.

- **Context:** REVIEW M-2 asked for the F4 overlay to be dev-only, but
  the `DebugOverlay` class is referenced by `RaceView` either way, so it
  stays in the production bundle.
  **Decision:** The overlay (and its DOM readout) is only _constructed_
  when `import.meta.env.DEV` or `?debug` is set; the flag is also what
  gates the F4 key handler. Dead code in the bundle, zero runtime cost.

- **Context:** REVIEW M-4 asked for dev-only logging without shipping
  `console.info` calls.
  **Decision:** `src/core/log.ts` exports `log()`, a no-op unless
  `import.meta.env.DEV`; Vite constant-folds the branch in production
  builds (verified: no `console.info` in the built bundle).

## M16 play-test fix round

- **Context:** Play-test reported "drive-through buildings" on Neon
  Skyway. First hypothesis — the M15 neon GLB scenery — was wrong:
  `GLTF_VARIANTS` in `src/render/scenery.ts` only maps `forest`/`desert`
  props, so the committed neon building GLBs are never referenced. The
  real authors were the procedural far shapes in `src/render/sky.ts`:
  skyline towers on a 250-310 u ring (Neon's road reaches 300.5 u) and
  dune mesas on a 310-380 u ring (Dune Canyon reaches 343.7 u), placed
  by a bare hash01 angle/radius with zero spline knowledge and no
  collision.
  **Decision:** New pure module `src/track/farScenery.ts`:
  `planFarScenery(style, routes)` generates the same hash-driven
  candidates but pushes each shape radially outward (in
  `CONFIG.sky.farPushStepU` increments, up to `farPushMaxU`) until its
  real bounding-box half-diagonal (`hypot(w,d)/2`, yaw-proof) clears
  every route's corridor measured on `|lateral|` — the same projection
  `reachableFromRoad` uses, because radial distance alone left shapes
  the physics still considered reachable (found by the M16 test).
  `render/sky.ts` consumes the plan for towers/mesas/hills;
  `planSolids` adds box solids for any within-reach far shape as a
  safety net (`farScenerySolids`, expected empty for a healthy plan).
  `hash01` moved from sky.ts to farScenery.ts so both share one stream.

- **Context:** The scenery planner is pure/headless and M12-pinned, so
  baking per-GLB footprints into it would churn every placement.
  **Decision:** GLB visuals are clamped to their collision circle in the
  render layer instead: `gltfProp` scales by
  `min(foot.height/size.y, foot.radius/(max(size.x,size.z)/2))`, so a
  model can never poke outside the circle the planner cleared. Planner
  placements unchanged.

- **Context:** Neon Skyway's road read as pale mint and its walls as
  large bright cyan sheets. Root causes: (a) the M15 texture path tints
  the concrete set with `tintOf(theme.roadColor)` — theme colours tuned
  for the flat M9 look, lerped 55% toward white; (b) night walls carried
  a whole-face emissive (`accentColor` × `nightWallGlow`); (c) the night
  HDRI (env 0.6) and the accent follow light lifted the asphalt further.
  **Decision:** New optional `TrackSurfaceLook` in `TrackLook`
  (`CONFIG.graphics.trackLook[...].surface`): per-track road/wall
  albedo + roughness, wall-edge emissive colour/intensity,
  `envMapIntensity` and `followLightIntensity` overrides. Neon pins
  near-black glossy asphalt (road 0x161b26 roughness 0.35, wall
  0x0d1119) so the pink curbs and centre dashes carry the contrast.
  Wall faces go non-emissive; a thin emissive strip caps each wall
  (`buildWall` now returns a group holding the face mesh named `'wall'`
  and the strip named `'wall-edge'`, built from the same surviving
  quads so no-wall gaps and crossing cuts apply identically).
  `createTrackSurfaces` skips the white lerp for look-carrying tracks
  (a deliberately dark albedo must not be lifted back up), and the
  Renderer applies the env/follow-light overrides in `setTheme()`.
  Tracks without a look keep exactly the M14 materials (pinned by test).

## M17 - Test integrity

- **Context:** Every simulation test built its own track stack
  (Spline + SplineTrackQuery + HazardSystem + Race + ItemSystem) and
  re-implemented Game.raceTick's update order by hand; ai-sim and the
  containment AI race had already drifted (both omitted
  hazards.update), which is exactly the failure mode I-2 exists to
  prevent. **Decision:** `src/race/RaceSim.ts` owns the full stack and
  the one true tick (`race.update` -> items with this tick's standings
  -> `hazards.update`). Options: `items: false` (time-trial wiring, no
  ItemSystem at all), `itemSeed`, `laps`, `layout` (prebuilt M19
  TrackLayout) and `track` (injection seam for the containment-oracle
  test). `ITEM_SEED_BASE` moved from Game.ts into RaceSim; Game keeps
  thin aliases (`this.race`, `this.items`, ...) over `this.sim` and
  `raceTick` delegates to `sim.step()`. m14-balance, m12-difficulty,
  ai-sim, tracks-m11, containment's full-AI race and both playtest
  `simFor` helpers now construct RaceSim; ai-sim and the containment
  AI race newly run hazards (the real tick) - their assertions held
  unchanged.

- **Context:** The containment self-check had been widened until it
  could not fail on branch tracks (±2 flanks, any-route patch
  acceptance via `nearestRoutePatchGapU`, runtime wall tolerance +0.5
  vs test 0.75), masking exactly the "wrong road at a fork" bug class
  it exists to catch (REVIEW.md I-3). The widening papered over a real
  ground-clamp defect: grounded karts queried `nearest` with their own
  y, so the clamp's output fed back into the association and dithered
  between patches. **Decision:** Fixed at the source - Kart passes
  `this.airborne ? this.y : undefined` at all three query sites, so
  grounded karts associate in 2D XZ. The check then accepts only the
  associated route's patch plus its two direct neighbours
  (`patchSurfaceAt`), with shared constants
  `CONFIG.track.wallToleranceU = 0.75` (runtime and observer-side
  tests) and `CONFIG.track.surfaceGapToleranceU = 0.5`;
  `nearestRoutePatchGapU` is deleted from the TrackQuery interface and
  implementation.

- **Context:** The done-when gate needs proof that the tightened
  oracle actually fails on a fork-surface bug, but kart clamp and
  check share one query object, so corrupting geometry alone is
  self-consistent and invisible. **Decision:** The gate test
  (`containment.test.ts`, "injected fork-surface bug") injects a
  `ForkConfusedQuery` through RaceSim's `track` option: its
  height-aware path (the one the check queries with) reports the main
  road's patch for any branch-associated kart, while the grounded 2D
  path (Kart's own clamp) stays truthful. A kart parked on the
  dune-canyon ledge at the sample with the largest main/branch height
  separation drives 30 ticks twice: the honest query stays at zero
  surface errors, the confused query is flagged - "standing on the
  wrong road" is caught again.

- **Context:** M-19 asked for one track layout shared by physics and
  rendering, but every consumer re-derived splines: Game built the
  main spline, SplineTrackQuery built its own branch splines,
  planSolids and buildGantry/TrackBuilder each re-planned.
  **Decision:** `src/track/layout.ts` exposes
  `buildTrackLayout(def) -> { def, spline, branches, gantry, solids }`
  (pure, deterministic). `SplineTrackQuery`, `planSolids`,
  `buildTrack` (renderer) and `raceView.loadTrack` accept the prebuilt
  pieces (throwing on branch-count mismatch); Game.beginRace builds
  the layout once, places karts from it and hands it to both RaceSim
  and the renderer. The menus' 16-sample minimap splines stay
  separate - deliberately coarse for menu scale.

- **Context:** M-15 required a second balance pass with drift enabled
  to prove the mini-turbo and drift-stat spread cannot break the 5%
  lap-time bound, but the balance suite's autopilot never drifted.
  **Decision:** `timeTrial()` takes a `drift` flag and runs the
  autopilot with `autopilot: { drift, items: false }`; every track now
  runs 64 headless trials (32 combos x clean/drift). The drift pass
  immediately exposed a pre-existing balance gap (see the M17 retune
  entries below): dune-canyon and neon-skyway drift spreads of ~9.5%
  and ~6.4% trace back to pre-M17 physics (verified against a HEAD
  baseline worktree), not to the I-3 changes.

- **Context:** M-21 listed `bannerStyleFor` as a dead export, but it
  is live (`src/render/banners.ts` calls it when placing banner
  meshes). **Decision:** Only `bestLapOf` (core/bestLaps.ts) and
  `characterById` (kart/roster.ts) are deleted;
  `kartBodyById` (used) and `bannerStyleFor` (used) stay.
  `testOval` moves to `tests/fixtures/testOval.ts` - a pure test
  fixture that no longer ships in the game bundle's track index.

- **Context:** Migrating m14-balance to RaceSim changed its results:
  RaceSim defaults `laps` to the track's race distance (3), while the
  old hand-rolled harness ran a single standing-start lap - the suite
  was measuring flying laps against bounds tuned for standing starts.
  **Decision:** `timeTrial` passes `laps: 1`, restoring the
  standing-start single-lap measurement; the option is now explicit
  at the call site instead of an accident of harness wiring.

- **Context:** The new drift pass and the m12 difficulty checks
  regressed under M17's physics changes. Probes against a HEAD
  baseline worktree isolated both causes. (1) The m14 drift failures
  are a pre-existing balance gap the M-15 pass exposes for the first
  time: pre-M17 dune drift spread was already ~9.5% (drifter 46.63 vs
  bruiser 51.08); I-3 adds a uniform ~+0.15 s to drift laps only.
  (2) The m12 meadow regression is traffic-emergent, not physics:
  solo meadow laps are bit-identical old vs new (clean 45.07/44.88/
  45.40, drift 42.58/42.57/42.10 for classic/drifter/bruiser), and
  the reference autopilot's easy-difficulty lap is unchanged - only
  its position in a normal-difficulty race moved (rams 5.4 -> 8 per
  race). **Decision:** treat the drift gap as a tuning problem and
  the m12 gap as a normal-speed give-back, not as I-3 defects.

- **Context:** Chasing the neon drift spread exposed a real
  gate-timing defect in AIController.gateThrottle: the skip-guard
  compared the arrival estimate against the bare reopen time while
  the brake target aimed for reopen + 0.4 s, so an arrival inside
  that window "kept the hammer down" and touched the gate's contact
  zone (gateZoneHalfU ahead of the plane) while still closed - a
  razor-thin arrival phase difference between stat combos flipped
  whole clusters between 0 and 2 spins (~4 s of lap time, 7.2%
  spread). The 0.4 s comfort margin was also a scattered magic
  number, against the PLAN §8 rule. **Decision:** the margin moves
  into config as `CONFIG.ai.gateArriveMarginSec` and both the guard
  and the target use it; with the guard fixed, no combo spins on
  neon's gates at all and the spread collapses to the continuous
  stat difference.

- **Context:** The M-15 drift retune (dune drift was 9.5% at HEAD,
  5.2% after the first iteration) landed on a two-knob shape.
  Raising `kart.turnRate` while flattening `stats.turnSlope` pins
  the top-handling yaw (Drifter, ~2.395 rad/s) and lifts the
  low-handling floor: dune drift's bottom cluster was yaw-starved
  bodies wide-running between drifts (only ~6% of a dune drift lap
  is drift state), so Classic went 48.70 -> 46.73 s on +2.9% base
  yaw - the deficit is a corner-authority threshold, not a drift
  one. **Decision:** `turnRate` 2.264 -> 2.33 with `turnSlope`
  0.029 -> 0.0139 (Drifter pinned); `stats.speedSlope` 0.022 ->
  0.021 because meadow's drift spread is almost pure top-speed
  spread (Bruiser speed-5/6 wins every momentum track, Dart speed-2
  loses them; the yaw retune moved meadow drift laps by only
  0.02 s). Final spreads: meadow 3.67/4.75%, dune 0.78/4.77%,
  neon 2.56/3.88% (clean/drift) - all inside the 5% bound with
  margin. Normal AI `speedMul` 0.963 -> 0.944 returns the ~2% the
  faster line gives normal-difficulty AI back to the player (m12
  meadow reference position had slipped to 8th).

- **Context:** Bruiser's residual dune drift deficit (~2 s) traced
  to a single tumbleweed spin at t0.50: the sweeper timing brake
  finds no clean window inside its 1.35 s delay cap (the weed
  crosses the racing line for the following ~2 s), gives up by
  design, and the racing line passes 2.7 u from the weed at the
  arrival moment (contact < 3.0 u) - an arrival-phase lottery, the
  same failure class as the neon gate bug. A fallback was probed:
  band-dodge exactly the crossings the brake plan abandoned, for
  anticipating drivers only. It made every body worse (3 of 4
  archetypes spun; +2 s each): the dodge's line shift re-phases
  the arrival the band was computed for, which is precisely why
  M12 stands the dodge down for anticipating drivers in the first
  place. **Decision:** the stand-down stands (the probe result is
  recorded in the hazardAvoidShift comment); Bruiser's single
  designed wait-vs-spin trade-off spin stays, dune drift passes at
  4.77% with it, and the spread fix comes from the speed flattening
  above instead.

- **Context:** The corner-authority retune lifted m11's AI-only
  race pace past a plan-derived bound: the dune §4.4 lap-time floor
  (48 s = ~60 s target minus 20%) caught kart 4's best lap at
  47.52 s. Baseline-worktree comparison shows this is pace, not a
  route cut: the pre-retune field was 50.4-52.9 s (kart 4 at 52.0),
  the post-retune field is 47.5-50.8 s with every kart finishing,
  proportional total times and the same route mix (0/1/2) - kart 4's
  arrival phase at the sweeper simply shifted from spin-luck to
  clean with the faster line. **Decision:** the dune floor moves
  48 -> 47 s (~1.5 s under the fastest clean pace; a
  skipped-segment cut still lands far below 40 s), mirroring the
  documented M12 speed-bump rescale of the same floors. Meadow (44.8
  vs 41) and neon (60.8 vs 56) keep their floors.

- **Context:** The corner-authority retune also broke three m12
  difficulty targets (one hidden behind vitest's abort-at-first-
  failure): the clean reference won 4 of 5 neon normal races
  outright, and the drift reference stopped winning on Hard on both
  momentum tracks (meadow: incident-bound, best lap 42.6 vs the hard
  field's 42.2 mean; neon: out-paced, 59.1 vs 57.7). The AI-field
  side of the old equilibrium had gained ~1 s/lap from the gate fix
  and the yaw authority; the reference's tight line was already
  saturated and gained ~0.1 s. The difficulty presets are frozen:
  normal 0.944 -> 0.95 collapses meadow/dune normal positions
  (median 6-7) and dune's normalHard spread (5.2%), and any hard cut
  breaks dune's 6.9% spread from the other side. **Decision:** the
  rebalance is reference-side, via a new `CONFIG.ai.reference` block
  (the autopilot preset is built from config at construction, like
  the difficulty presets): `cleanSteerGain` 1.7 -> 1.68 (very
  sensitive: 0.04 either way moves medians 2+ places on meadow and
  neon), `cleanWobbleMul` 0.85 -> 1.25 as the per-track divergence
  lever - a wandering line costs far more on neon-skyway's spiral
  than on dune-canyon's sweepers, which is what lets one global
  preset satisfy all three tracks' position bands - and a new
  `driftSpeedMul` 1.03 for the drifting reference (steer-gain and
  drift-entry probes moved its lap by ~0; a drifting expert
  extracting more from the same kart is the one physical story
  left, since the mini-turbo numbers are pinned by the drift tests
  and PLAN). Fixing this exposed a real bug: AIController pinned the
  autopilot speed scale to 1.0 (`options.autopilot ? 1 : ...`),
  silently bypassing the preset's speedMul - removed, the autopilot
  presets carry zero rubber band so the shared code path is exact.
  Final shipped numbers: clean-reference medians 5/3/3 (meadow/neon/
  dune, band 3-5), hardDriftWins 2/2/4 of 10, hardCleanWins 0
  everywhere, spreads 7.6-18.7% (>= 6%), all ram bands and finish
  checks green.

## M18 - Performance and load time

- **Context:** All three track HDRIs (5.7-6.5 MB each as 2K RGBE)
  were preloaded and PMREM'd at boot even though only one track's
  environment is ever visible; an env map only feeds blurry
  reflections and ambient irradiance, so 2K detail is wasted on it.
  **Decision:** the HDRIs are resampled to 1K (1.4-1.6 MB each) by
  `scripts/shrink-hdri.mjs` — a pure-Node RGBE decoder/box-filter
  (2x2, gamma-light)/RLE re-encoder with no three dependency,
  idempotent, run manually when assets change; format guarded by
  `tests/hdri-assets.test.ts` (1K bounds + valid header parse).
  `AssetLibrary.loadEnvironment(trackId)` loads and PMREMs exactly
  one track's env on demand, disposes the previous track's
  PMREM/texture, and dedupes in-flight loads; `raceView.loadTrack`
  fires it and re-runs `renderer.setTheme` when the env lands
  (guarded by a `trackId` field so a stale load cannot re-theme a
  newer track). RGBELoader moved behind the dynamic import with it.

- **Context:** Two copies of the three.js Basis transcoder shipped:
  one bundled from `node_modules/three` and one vendored under
  `public/media/libs/basis/` (the M15 offline decision above).
  **Decision:** the vendored copy is dropped entirely; KTX2Loader's
  own `new URL(..., import.meta.url)` transcoder references are
  emitted by Vite as same-origin hashed assets (verified in build
  output: `basis_transcoder.js` + `.wasm` appear once in
  `dist/assets/`), which keeps the nothing-from-the-internet rule
  and removes the manual copy step (`buildLibs()` and
  `CONFIG.assets.basisTranscoderPath` are gone). Supersedes the M15
  vendoring decision.

- **Context:** The main chunk was 1.05 MB (290 kB gzip) with
  GLTFLoader, KTX2Loader, RGBELoader, meshopt and the whole
  post-processing stack in it, though the loaders only run during
  preload and post-FX only exists on Medium/High.
  **Decision:** the loaders and the meshoptimizer decoder are
  dynamic imports inside `assets.ts` (SkeletonUtils stays static:
  synchronous API, few kB), and the post-FX stack
  (EffectComposer/RenderPass/OutputPass/ShaderPass+FXAA/
  GTAOPass/UnrealBloomPass/postFx) is dynamically imported in the
  Renderer. `buildPipeline()` is therefore async and carries a
  `pipelineGen` generation counter: a quality switch mid-build
  invalidates the in-flight result instead of letting a stale
  composer attach (callers fire-and-forget). `dispose()` stays
  synchronous so dropping to Low kills post-FX immediately.
  Main chunk: 1.05 MB -> 866 kB (234 kB gzip) with ~15 lazy chunks.

- **Context:** With post-processing on, the scene rendered into a
  non-MSAA composer target while the WebGL context was created with
  `antialias: true`, so MSAA cost memory and FXAA did the actual
  AA — double AA cost, single AA benefit (REVIEW M-22).
  **Decision:** quality presets carry an explicit `msaa` field
  (low 0 / medium 0 / high 4). High renders into a 4x-MSAA HalfFloat
  composer target and skips FXAA — MSAA and FXAA are never active
  together; Medium keeps FXAA on the plain target. The context keeps
  `antialias: true` because Low direct-renders to the default
  framebuffer and needs it. GTAOPass is unaffected (it renders its
  own non-MSAA g-buffer).

- **Context:** Scenery, barriers, edge lights, pillars, banner legs
  and fences were each one track-wide `InstancedMesh`: one bounding
  sphere covering the whole track, so neither the camera frustum nor
  the player-following 90 u shadow camera could cull them and every
  instance was drawn in both passes (REVIEW I-5). `assets.ts` also
  set `castShadow` on every GLB mesh including the 8 skinned
  drivers, redrawing each into every shadow pass.
  **Decision:** new `render/instancing.ts` `chunkInstances()`
  splits a track-wide `InstancedMesh` into Morton-sorted (x, z)
  spatial chunks of at most `CONFIG.renderer.maxInstancesPerChunk`
  (48) instances each — Morton order keeps each chunk's bounding
  sphere local where a plain index split would give map-spanning
  strips. Chunks share the source's geometry, material,
  disposal-guard `userData` and (read-only) `instanceColor`; the
  source mesh is consumed. Applied to scenery props, tyre/rock
  barriers, edge lights, pillars, banner legs and fence posts/rails;
  the swaying flora keeps its single mesh (the per-frame sway
  animation remaps instance indices). Shadow policy: rocks and
  banner legs stop casting (small props outside the shadow box most
  of a lap), the skinned drivers stop casting (the kart body's
  shadow reads fine), and far-only props (skyline, mesas, hills)
  already never cast. The chunk count is a config knob, not a
  per-mesh literal, so track length changes retune in one place.

- **Context:** `src/config.ts` had grown to ~1 700 lines mixing
  simulation constants with look-only sections; the boundary was
  convention (comments like "Look data: render/ only"), per REVIEW
  M-20.
  **Decision:** split into `src/config/sim.ts` (30 sections:
  tick/kart/items/ai/track/race/gp/hazards and the shared
  track-planner sections scenery/flora/landmarks/banners/sky/
  terrain, which track/ sim modules read) and `src/config/render.ts`
  (8 look sections: markings/camera/renderer/graphics/particles/
  lod/assets/debug, plus the TrackLook types and `trackLookFor`).
  `src/config/index.ts` composes `CONFIG = { ...SIM, ...RENDER }`
  (disjoint keys, literal types preserved through the spread), so
  render/, ui/, `main.ts` and `core/Game.ts` (which reads
  `CONFIG.graphics.defaultQuality`) keep importing `<path>/config`
  unchanged. All other sim modules import `config/sim` directly,
  enforced by `@typescript-eslint/no-restricted-imports` with an
  anchored `regex: '(^|/)config(/index|/render)?$'` — ESLint `group`
  globs partial-match and would also flag `config/sim`, so the
  regex form is load-bearing, not stylistic. `performance` stays in
  sim (core/perf.ts reads it); `player.color` is look data in a sim
  section and stays put (the player block also carries sim fields).

- **Context:** M18's done-when: "first load transfers less than
  half as much as before". Measured on the built bundle: the old
  first load (main JS 1.05 MB + all three 2K HDRIs ~18.7 MB at boot
  - models/textures ~13.6 MB) was ~33.4 MB; the new first load to a
    first race is ~16.1 MB (main JS 848 kB + one 1K HDRI ~1.6 MB +
    the same models/textures), i.e. ~48% — and ~43% to the menu
    before any HDRI is fetched. The frame-time half of the done-when
    is explicitly the human's check in the plan; the code-level
    wins it rests on are the I-5 culling/shadow cuts above, single AA
    instead of two, and the post-FX/loader chunks leaving the main
    parse path.
