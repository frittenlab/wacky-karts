# syntax=docker/dockerfile:1

# Wacky Karts container image (PLAN.md §2, §7 M7).
# Multi-stage: Vite build in node, then unprivileged nginx on port 8080.
# Base tags are pinned (docs/DECISIONS.md); nginx runs as a non-root user
# and writes only to /tmp, so the image works under OpenShift restricted-v2.

# --- Build stage: compile the production bundle --------------------------------
# The bundle is platform-independent static files, so this stage always runs
# on the native build platform: multi-arch builds then compile once instead
# of running npm/Node under QEMU (which crashed with SIGILL on arm64).
FROM --platform=$BUILDPLATFORM node:22.23.5-alpine3.24 AS build
WORKDIR /app

# Dependencies first for layer caching.
COPY package.json package-lock.json ./
RUN npm ci

# Build the static bundle.
COPY . .
RUN npm run build

# --- Runtime stage: unprivileged nginx ------------------------------------------
FROM nginxinc/nginx-unprivileged:1.31.7-alpine3.24

# Pull Alpine security fixes published after the base tag was last rebuilt
# (CVE-2026-111497 in brotli-libs at release time; the CI Trivy gate fails on
# fixed CRITICALs). Then drop back to the base image's UID 101.
USER 0
RUN apk upgrade --no-cache
USER 101

# Static assets; nginx serves /usr/share/nginx/html by default.
COPY --from=build /app/dist/ /usr/share/nginx/html/

# Full replacement config: port 8080, /healthz, /tmp temp paths, SPA fallback.
# The stock conf.d/default.conf is not included, so it stays inert.
COPY deploy/nginx.conf /etc/nginx/nginx.conf
# Security headers, included by every location that sets add_header.
COPY deploy/nginx-security-headers.conf /etc/nginx/security-headers.conf

EXPOSE 8080

# OCI image labels (PLAN.md §5.1); the version matches the Helm chart's
# appVersion so image and chart stay in lockstep.
LABEL org.opencontainers.image.title="Wacky Karts" \
      org.opencontainers.image.description="A single-player 3D browser kart racer served as static files" \
      org.opencontainers.image.version="1.0.0"
# The base image's default USER is 101 (non-root); OpenShift overrides the
# UID at run time, which this config supports (see nginx.conf comments).
