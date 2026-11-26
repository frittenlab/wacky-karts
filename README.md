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
make check         # lint + typecheck + test + build (+ helm gates from M7 on)
make lint          # eslint + prettier --check
make test          # vitest
make build         # vite build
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

## Deployment

Ships as a multi-stage container image (`node:22-alpine` build →
`nginxinc/nginx-unprivileged:alpine` runtime) and a Helm chart. See
`deploy/` — the chart lands in milestone M7.
