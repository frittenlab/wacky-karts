# Decision log

Format: one line of context, one line of decision.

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

- **Context:** PLAN.md §3 shows the repo root as `turbo-karts/`, but the work
  lives in `~/Git/mario-game`.
  **Decision:** Keep the directory name; the npm package and game name are
  `turbo-karts`.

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
