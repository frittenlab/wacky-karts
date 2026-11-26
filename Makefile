# Turbo Karts - build and quality gates (PLAN.md §5.4)
#
# node@22 from Homebrew is keg-only; pick it up automatically when present.
NODE_BIN := $(if $(wildcard /opt/homebrew/opt/node@22/bin),/opt/homebrew/opt/node@22/bin:)
export PATH := $(NODE_BIN)$(PATH)

.PHONY: lint typecheck test build image helm-lint validate check

lint:
	npm run lint

typecheck:
	npm run typecheck

test:
	npm test

build:
	npm run build

image:
	nerdctl build -f deploy/Dockerfile -t turbo-karts:dev .

helm-lint:
	@if [ -d deploy/helm/turbo-karts ]; then \
		helm lint deploy/helm/turbo-karts; \
	else echo "helm-lint: skipped (chart lands in M7)"; fi

validate:
	@if [ -d deploy/helm/turbo-karts ]; then \
		helm template turbo-karts deploy/helm/turbo-karts | kubeconform -strict -summary -ignore-missing-schemas; \
	else echo "validate: skipped (chart lands in M7)"; fi

check: lint typecheck test build helm-lint validate
