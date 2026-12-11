# File: frontend/Dockerfile
# Static build served by unprivileged nginx (uid 101, port 8080); /api is proxied to the API container
# (same origin, no CORS needed). Runtime settings (nginx/templates): API_UPSTREAM, SUPABASE_URL, SUPABASE_ANON_KEY
# (served to the SPA as /config.js and used in the CSP) — the same image runs in staging and production.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
# Optional build-time defaults (runtime /config.js wins). Anon key only — never the service-role key.
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_API_URL=
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY VITE_API_URL=$VITE_API_URL
# Type checking runs in CI; the image only bundles.
RUN npx vite build

# Track the supported stable line (the CI Trivy gate fails the build on fixable HIGH/CRITICAL issues).
FROM nginxinc/nginx-unprivileged:stable-alpine AS runtime
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="iams-web" \
      org.opencontainers.image.description="IAMS web app (React) on nginx" \
      org.opencontainers.image.version="${APP_VERSION}"
ENV API_UPSTREAM=http://api:3000 SUPABASE_URL="" SUPABASE_ANON_KEY=""
# default.conf.template replaces the image's default.conf when the container starts
COPY nginx/templates /etc/nginx/templates
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s CMD wget -qO- http://127.0.0.1:8080/healthz > /dev/null || exit 1
