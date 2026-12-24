# Build from the japan-trip folder: docker build -f docker/Dockerfile --target api .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json vercel.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/financial-engine/package.json packages/financial-engine/
COPY packages/validation/package.json packages/validation/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# The optional secret "ca" is for builds behind a company proxy with its own certificate.
RUN --mount=type=secret,id=ca,required=false sh -c 'if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca; fi; npm ci --no-audit --no-fund'
COPY packages packages
COPY apps apps
COPY database database
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-alpine AS api
# Security fixes published since the base image was built.
RUN apk upgrade --no-cache
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/packages packages
COPY --from=build /app/apps/api/package.json apps/api/
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/api/assets apps/api/assets
COPY --from=build /app/database database
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
CMD ["node", "apps/api/dist/main.js"]

FROM nginx:1.28-alpine AS web
# Security fixes published since the base image was built.
RUN apk upgrade --no-cache
COPY docker/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY docker/security-headers.conf /etc/nginx/security-headers.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
ENV API_ORIGIN=http://api:3000
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s CMD wget -qO- http://127.0.0.1/ > /dev/null || exit 1
