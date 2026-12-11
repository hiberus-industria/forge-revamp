# Imagen única de forge-api y forge-worker (10 § Despliegue). La construye y publica Aspire
# (`aspire do push`, D129) desde la raíz del repo; a mano:
#   docker build -f server/Dockerfile -t registry.devhi.com.es/hiberus/forge/server:dev .
# Node ejecuta el TypeScript directamente (type stripping, sin paso de compilación).
# La SPA (web/) se compila en su propia etapa y forge-api la sirve desde /app/web (P2.1a).

FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --filter @forge/server --prod --ignore-scripts \
 && pnpm --filter @forge/server deploy --prod --ignore-scripts /out

FROM base AS web
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile --filter @forge/web --ignore-scripts
COPY web ./web
RUN pnpm --filter @forge/web run build

FROM node:22-alpine AS runtime
# Versión de la imagen (`server-vX.Y.Z`): resource `service.version` de OpenTelemetry (D130).
ARG FORGE_VERSION=dev
ENV FORGE_VERSION=${FORGE_VERSION} \
    NODE_ENV=production \
    TZ=UTC \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app
COPY --from=deps /out/node_modules ./node_modules
COPY server/package.json ./
COPY server/src ./src
COPY server/drizzle ./drizzle
COPY server/config ./config
# Instaladores del CLI que sirve forge-api (/install.sh, /install.ps1; P1.7b).
COPY server/install ./install
# SPA compilada: la sirve forge-api con FORGE_WEB_DIR=/app/web (lo fija el compose generado).
COPY --from=web /repo/web/dist ./web
USER node
EXPOSE 8080
# forge-api responde en /healthz; forge-worker (sin PORT en su entorno) no sirve HTTP y se da por sano.
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
  CMD [ -z "$PORT" ] || wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
# OpenTelemetry se carga antes que la aplicación (D130). forge-worker usa la misma imagen con
# `src/main/worker.ts` como último argumento (compose generado por Aspire, D129).
CMD ["node", "--import", "./src/main/instrumentation.ts", "src/main/api.ts"]
