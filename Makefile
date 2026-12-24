# Forge — tareas del monorepo. Requiere Node 22+, pnpm 9, Go 1.26+, la CLI de Aspire y Docker.
GOLANGCI_LINT_VERSION := v2.16.0
GOLANGCI_LINT := go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION)

.PHONY: help install dev demo audit dev-login dev-status cli-windows gen check-gen publish check-publish check-release-params test test-ts test-go lint lint-ts lint-go lint-docs format

help:
	@echo "make install    instala dependencias (pnpm + go)"
	@echo "make gen        genera tipos Zod y Go desde contracts/"
	@echo "make check-gen  falla si lo generado no está al día"
	@echo "make test       tests de server, web y cli"
	@echo "make lint       biome, tsc, redocly, golangci-lint y documentación"
	@echo "make lint-docs  la documentación describe el diseño vigente y no cita nada que no exista"
	@echo "make format     formatea TS/JSON y Go"
	@echo "make dev        entorno local con Aspire (aspire run): Postgres, Keycloak, API, worker, SPA, daemon, receptor de telemetría y dashboard"
	@echo "make demo       borra la BD local y siembra un equipo de prueba (con make dev en marcha)"
	@echo "make audit      captura y mide cada pantalla de la SPA (con make dev y make demo)"
	@echo "make dev-login  forge login del daemon de desarrollo contra la API local (con make dev en marcha)"
	@echo "make dev-status forge status del daemon de desarrollo"
	@echo "make cli-windows  compila forge.exe y forge-daemon.exe en cli/dist/windows (pruebas manuales; las releases, P1.7)"
	@echo "make publish    genera deploy/compose/ (docker-compose.yaml + .env) con aspire publish"
	@echo "make check-publish  falla si deploy/compose/ no está al día"
	@echo "make check-release-params  falla si falta un parámetro del AppHost en server-release.yml"

# `aspire restore` genera el SDK del AppHost (apphost/.aspire/modules, no se versiona).
install:
	pnpm install --frozen-lockfile
	aspire restore --non-interactive
	cd cli && go mod download

# Aspire orquesta el entorno local (D129): Postgres y Keycloak (realm forge-dev) en contenedores,
# API (http://localhost:3000) y worker con recarga, y el dashboard con trazas, métricas y logs
# (D130) y la SPA con Vite en http://localhost:5173 (reenvía /v1 a la API). Ctrl+C lo para todo.
dev:
	aspire run

# Datos de demostración y auditoría visual de la SPA (web/e2e/README.md). `demo` BORRA la BD local. Con
# historia de varios meses: FORGE_LAUNCH_DATE=2026-09-01 make dev.
demo:
	FORGE_E2E_DATABASE_URL="$$(web/e2e/database-url.sh)" node --no-warnings web/e2e/demo.ts

audit:
	node --no-warnings web/e2e/audit.ts

# Artefactos de despliegue del servidor Hetzner, generados desde apphost/apphost.mts (D129).
# El daemon y el receptor que lanza Aspire usan el centro .forge-dev/ (no ~/forge) y la API local (P1.3b2).
DEV_FORGE := cd cli && FORGE_HOME=../.forge-dev FORGE_SERVER_URL=http://localhost:3000 go run ./cmd/forge

dev-login:
	$(DEV_FORGE) login

dev-status:
	$(DEV_FORGE) status

# Solo compila: desde WSL no se ejecuta ningún .exe (el antivirus de los equipos lo bloquea).
# El supervisor va sin consola (-H=windowsgui) y junto a forge.exe (08 § Servicio sin administrador).
cli-windows:
	cd cli && GOOS=windows GOARCH=amd64 go build -o dist/windows/forge.exe ./cmd/forge
	cd cli && GOOS=windows GOARCH=amd64 go build -ldflags "-H=windowsgui" -o dist/windows/forge-daemon.exe ./cmd/forge-daemon

publish:
	aspire publish --output-path deploy/compose --non-interactive

check-publish: publish
	@git diff --exit-code -- deploy/compose \
		|| (echo "deploy/compose no está al día: ejecuta 'make publish' y commitea." >&2; exit 1)
	@test -z "$$(git status --porcelain -- deploy/compose)" \
		|| (echo "Hay ficheros de deploy/compose sin commitear: ejecuta 'make publish' y commitea." >&2; exit 1)

check-release-params:
	tools/ci/check-release-params.sh

gen:
	pnpm -r run gen
	cd cli/internal/event && go generate ./...

check-gen: gen
	@git diff --exit-code -- server/src/shared/contracts web/src/api cli/internal/event \
		|| (echo "Lo generado no está al día: ejecuta 'make gen' y commitea." >&2; exit 1)
	@test -z "$$(git status --porcelain -- server/src/shared/contracts web/src/api cli/internal/event)" \
		|| (echo "Hay ficheros generados sin commitear: ejecuta 'make gen' y commitea." >&2; exit 1)

test: test-ts test-go

test-ts:
	pnpm -r run test

test-go:
	cd cli && go test ./...

lint: lint-ts lint-go lint-docs

lint-ts:
	pnpm exec biome ci .
	pnpm -r run typecheck
	pnpm --filter @forge/server run lint:deps
	pnpm exec redocly lint contracts/openapi.yaml

lint-go:
	cd cli && $(GOLANGCI_LINT) run ./...

lint-docs:
	python3 tools/doc-audit/check.py

format:
	pnpm exec biome format --write .
	cd cli && gofmt -w .
