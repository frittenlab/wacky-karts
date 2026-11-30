# Wacky Karts - build and quality gates (PLAN.md §5.4, §6)
#
# node@22 from Homebrew is keg-only; pick it up automatically when present.
NODE_BIN := $(if $(wildcard /opt/homebrew/opt/node@22/bin),/opt/homebrew/opt/node@22/bin:)
export PATH := $(NODE_BIN)$(PATH)

# Offline schema for the OpenShift Route CRD (PLAN.md hard rule 4: no
# cluster access; the Route schema is not in kubeconform's default catalog).
KUBECONFORM = kubeconform -strict -summary \
	-schema-location 'deploy/schemas/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json' \
	-schema-location 'default'

.PHONY: lint typecheck test build image image-test hadolint helm-lint validate check

lint:
	npm run lint

typecheck:
	npm run typecheck

test:
	npm test

build:
	npm run build

image:
	nerdctl build -f deploy/Dockerfile -t wacky-karts:dev .

# M7 done-when (PLAN.md §7): the image serves the game on 8080 and
# /healthz returns 200 - both in a plain run and under the OpenShift
# restricted-v2 simulation (arbitrary UID, read-only rootfs, /tmp tmpfs).
# Requires the image built via `make image` first.
#
# On macOS, nerdctl publishes ports inside its Lima VM, not on the host,
# so the check falls back to querying the container's own network
# namespace via busybox wget (the runtime image is alpine-based).
CURL = curl -fsS --retry 5 --retry-delay 1 --retry-connrefused
WGET = nerdctl exec wacky-karts-smoke wget -qO-

image-test:
	-nerdctl rm -f wacky-karts-smoke >/dev/null 2>&1 || true
	nerdctl run -d --name wacky-karts-smoke -p 8080:8080 wacky-karts:dev
	$(CURL) http://localhost:8080/healthz || $(WGET) http://127.0.0.1:8080/healthz
	@echo
	$(CURL) http://localhost:8080/ | grep -o '<title>[^<]*</title>' \
		|| $(WGET) http://127.0.0.1:8080/ | grep -o '<title>[^<]*</title>'
	sh deploy/check-headers.sh wacky-karts-smoke
	nerdctl rm -f wacky-karts-smoke
	nerdctl run -d --name wacky-karts-smoke -p 8080:8080 \
		--user 1000680000:0 --read-only --tmpfs /tmp wacky-karts:dev
	$(CURL) http://localhost:8080/healthz || $(WGET) http://127.0.0.1:8080/healthz
	@echo
	$(CURL) -o /dev/null -w 'GET / (restricted-v2 sim) -> %{http_code}\n' http://localhost:8080/ \
		|| $(WGET) http://127.0.0.1:8080/ >/dev/null
	sh deploy/check-headers.sh wacky-karts-smoke
	nerdctl rm -f wacky-karts-smoke

hadolint:
	hadolint deploy/Dockerfile

helm-lint:
	helm lint deploy/helm/wacky-karts
	helm lint deploy/helm/wacky-karts \
		--set ingress.enabled=true --set autoscaling.enabled=true
	helm lint deploy/helm/wacky-karts --set route.enabled=true

validate:
	helm template wacky-karts deploy/helm/wacky-karts | $(KUBECONFORM)
	helm template wacky-karts deploy/helm/wacky-karts \
		--set ingress.enabled=true --set autoscaling.enabled=true | $(KUBECONFORM)
	helm template wacky-karts deploy/helm/wacky-karts \
		--set route.enabled=true | $(KUBECONFORM)

check: lint typecheck test build hadolint helm-lint validate
