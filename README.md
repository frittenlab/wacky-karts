# Turbo Karts

A single-player 3D kart racing game for the browser, in the spirit of the
classics but 100% original: no licensed names, characters or assets. Everything
(textures, sounds, tracks) is generated procedurally in code, so the game runs
from a tiny static-file container and works in an air-gapped cluster.

Built with TypeScript + Three.js + Vite, deployed with a Helm chart that is
compliant with the Kubernetes `restricted` Pod Security Standard (and OpenShift
`restricted-v2`).

See [PLAN.md](PLAN.md) for the full design and [docs/DECISIONS.md](docs/DECISIONS.md)
for the decision log.

## Requirements

- Node.js 22 and npm. If installed via Homebrew (`node@22` is keg-only):

  ```sh
  export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
  ```

## Development

```sh
npm install
npm run dev        # dev server at http://localhost:5173
```

## Quality gates

```sh
make check         # lint + typecheck + test + build + hadolint + helm gates
make lint          # eslint + prettier --check
make test          # vitest (unit + AI field simulation)
make build         # vite build
npm run smoke      # headless Playwright smoke suite (menus, race, items, GP flow)
npm run smoke:gp   # full-GP soak: 3 complete AI-driven races, no console errors (~4 min)
make image         # build the container image (nerdctl)
make image-test    # run the image and check /healthz + /
```

## Controls

| Action          | Primary key | Alt key   |
| --------------- | ----------- | --------- |
| Accelerate      | `Space`     | `↑` / `W` |
| Brake / reverse | `↓`         | `S`       |
| Steer           | `←` / `→`   | `A` / `D` |
| Hop / drift     | `Shift`     | —         |
| Use item        | `E`         | `X`       |
| Look back       | `Q`         | —         |
| Pause / back    | `Esc`       | `P`       |

Press accelerate as the countdown hits "1" for a start boost; hold `Shift`
while turning to drift and charge mini-turbos (cyan → amber → magenta
sparks). The in-game Controls screen (main menu → Controls) lists all of
this; the pause overlay repeats the essentials.

## Game modes

- **Single Race** — one track, 7 AI opponents, three laps. Best laps are
  saved per track (localStorage).
- **Grand Prix** — the three-track cup (Meadow Loop → Dune Canyon → Neon
  Skyway) with points (15/12/10/8/6/4/2/1), reverse-grid style standings
  screens between races and a podium at the end.

Items come from item boxes: Nitro and Triple Nitro (boost), Oil Slick
(drops behind), Bouncer (straight orb), Seeker (homing orb), Shield
(blocks one hit) and Storm (spins every kart ahead of you). The roll is
position-weighted: trailing karts get the stronger items.

## Screenshots

The game has no image assets (everything is procedural), so the key views
described in text:

- **Title screen** — a fat italic "TURBO KARTS" logo in golden yellow with
  a dark drop shadow over a dusk-blue backdrop; "Press Enter" pulses below.
- **Meadow Loop** — a wide grey asphalt ribbon with red/white curbs and
  timber-coloured walls rolling over green hills under a light blue sky;
  instanced pine trees and rocks scatter the rolling meadow. The HUD shows
  the position ("5th/8"), lap counter and timer top-left, a live minimap
  bottom-right with coloured dots per kart, the item slot top-centre and
  the drift-charge pips bottom-left.
- **Drifting** — the kart slides wide with cyan (then amber, then magenta)
  sparks fountaining from the rear wheels; releasing `Shift` fires a
  mini-turbo with a brief FOV kick.
- **Dune Canyon** — ochre sand, a sun-bleached sky and two launch ramps
  marked with glowing yellow chevrons; cacti and rocks line the runoff.
- **Neon Skyway** — night: a dark elevated ribbon with pink/cyan curbs,
  glowing teal edge-light posts along the wall-less drop-off sections, and
  emissive pylons and antenna towers rising from the darkness below.
- **Podium** — the Grand Prix final screen: top-three table with points,
  confetti-free and clean, "Press Enter" to return to the menu.

## Performance

The render layer targets 60 fps:

- Fixed 60 Hz simulation, rendering on `requestAnimationFrame` with
  interpolation — rendering hiccups never slow the physics.
- All kart models share one set of geometries and cached materials;
  rosters are rebuilt per race without reallocation.
- Edge lights and roadside scenery are `THREE.InstancedMesh` — ~150 props
  per track cost ~2 draw calls.
- Adaptive resolution: a rolling frame-time monitor steps the device pixel
  ratio down (to a floor of 1) after a sustained slow trend and back up
  towards the cap when there is headroom; the current FPS is shown in the
  HUD.

## Deployment

Ships as a multi-stage container image and a Helm chart. The runtime is
`nginxinc/nginx-unprivileged` (pinned: `1.31.7-alpine3.24`, build stage
`node:22.23.5-alpine3.24`): nginx runs as a non-root user on port 8080 and
writes only to `/tmp`, so the container works under the Kubernetes
`restricted` Pod Security Standard and OpenShift `restricted-v2` (arbitrary
UID, read-only root filesystem).

### Build and run the image locally

```sh
make image        # nerdctl build -f deploy/Dockerfile -t turbo-karts:dev .
make image-test   # serves it, checks /healthz and / (also with
                  # --user 1000680000:0 --read-only --tmpfs /tmp)
```

`make image-test` prefers `curl http://localhost:8080` on the host; on macOS
nerdctl publishes ports inside its Lima VM, so it falls back to querying the
container's own network namespace via `nerdctl exec` + busybox `wget`.

Equivalently with podman/docker on Linux:

```sh
podman build -f deploy/Dockerfile -t turbo-karts:dev .
podman run -p 8080:8080 turbo-karts:dev
curl http://localhost:8080/healthz   # -> ok
```

### Helm chart

`deploy/helm/turbo-karts/` deploys a Deployment (probes on `/healthz`,
`/tmp` on an emptyDir), a ClusterIP Service, an optional Ingress
(`ingress.enabled=true`), an optional OpenShift Route
(`route.enabled=true`) and an optional HPA (`autoscaling.enabled=true`).

```sh
helm lint deploy/helm/turbo-karts
helm template turbo-karts deploy/helm/turbo-karts | less
make validate     # helm template + kubeconform -strict (all variants)
```

Example install (no cluster access happens from this repo - validate
offline only):

```sh
helm upgrade --install turbo-karts deploy/helm/turbo-karts \
  --set image.repository=quay.io/<you>/turbo-karts \
  --set route.enabled=true \
  -n turbo-karts --create-namespace
kubectl port-forward svc/turbo-karts 8080:8080 -n turbo-karts
```

The OpenShift Route is validated offline against a small local schema
(`deploy/schemas/route.openshift.io/Route_v1.json`), because the Route CRD
is not in kubeconform's public schema catalog.
