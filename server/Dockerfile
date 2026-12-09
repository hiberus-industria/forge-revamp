# Imagen única de forge-api y forge-worker (10 § Despliegue). Se construye desde la raíz del repo:
#   docker build -f server/Dockerfile -t registry.devhi.com.es/forge/server:dev .
# Node ejecuta el TypeScript directamente (type stripping, sin paso de compilación).
# La SPA compilada se añadirá en P2.1a.

FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --filter @forge/server --prod --ignore-scripts \
 && pnpm --filter @forge/server deploy --prod --ignore-scripts /out

FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    TZ=UTC \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app
COPY --from=deps /out/node_modules ./node_modules
COPY server/package.json ./
COPY server/src ./src
COPY server/drizzle ./drizzle
COPY server/config ./config
USER node
EXPOSE 8080
# forge-worker usa la misma imagen con `command: ["node", "src/main/worker.ts"]`.
CMD ["node", "src/main/api.ts"]
