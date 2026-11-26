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
make test          # vitest
make build         # vite build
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
