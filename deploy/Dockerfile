# syntax=docker/dockerfile:1

# Turbo Karts container image (PLAN.md §2, §7 M7).
# Multi-stage: Vite build in node, then unprivileged nginx on port 8080.
# Base tags are pinned (docs/DECISIONS.md); nginx runs as a non-root user
# and writes only to /tmp, so the image works under OpenShift restricted-v2.

# --- Build stage: compile the production bundle --------------------------------
FROM node:22.23.5-alpine3.24 AS build
WORKDIR /app

# Dependencies first for layer caching.
COPY package.json package-lock.json ./
RUN npm ci

# Build the static bundle.
COPY . .
RUN npm run build

# --- Runtime stage: unprivileged nginx ------------------------------------------
FROM nginxinc/nginx-unprivileged:1.31.7-alpine3.24

# Static assets; nginx serves /usr/share/nginx/html by default.
COPY --from=build /app/dist/ /usr/share/nginx/html/

# Full replacement config: port 8080, /healthz, /tmp temp paths, SPA fallback.
# The stock conf.d/default.conf is not included, so it stays inert.
COPY deploy/nginx.conf /etc/nginx/nginx.conf

EXPOSE 8080
# The base image's default USER is 101 (non-root); OpenShift overrides the
# UID at run time, which this config supports (see nginx.conf comments).
