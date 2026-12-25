# File: backend/Dockerfile
# Multi-stage build: compile TypeScript, then ship only production dependencies, running as a non-root user.
#   docker build -t iams-api --build-arg APP_VERSION=2.0.0 ./backend
# The same image runs the API (default), migrations (`node node_modules/node-pg-migrate/bin/node-pg-migrate.js … up`,
# see docker-compose.prod.yml), the bootstrap
# (`node dist/database/bootstrap/run-bootstrap.js`) and the integrity check (`node dist/database/run-verify.js`).
# Run with an init process (`docker run --init`, compose `init: true`) so SIGTERM reaches Node and
# Nest's shutdown hooks finish requests and close the pool.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="iams-api" \
      org.opencontainers.image.description="IAMS REST API (NestJS)" \
      org.opencontainers.image.version="${APP_VERSION}"
ENV NODE_ENV=production APP_VERSION=${APP_VERSION}
# The node image lags behind Alpine security fixes: pick them up at build time (the CI Trivy gate fails
# the build on fixable HIGH/CRITICAL issues).
RUN apk upgrade --no-cache
WORKDIR /app
COPY package.json package-lock.json ./
# The package managers are only needed to install: remove them (and their bundled dependencies, which
# image scanners flag) from the runtime image.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /root/.npm
COPY --from=build /app/dist ./dist
COPY migrations ./migrations
# Thai font (Sarabun, SIL OFL) for PDF reports
COPY assets ./assets
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/v1/health > /dev/null || exit 1
CMD ["node", "dist/main.js"]
