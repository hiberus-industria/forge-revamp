# Forge — tareas del monorepo. Requiere Node 22+, pnpm 9 y Go 1.25+.
GOLANGCI_LINT_VERSION := v2.16.0
GOLANGCI_LINT := go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION)

.PHONY: help install dev dev-down gen check-gen test test-ts test-go lint lint-ts lint-go format

help:
	@echo "make install    instala dependencias (pnpm + go)"
	@echo "make gen        genera tipos Zod y Go desde contracts/"
	@echo "make check-gen  falla si lo generado no está al día"
	@echo "make test       tests de server, web y cli"
	@echo "make lint       biome, tsc, redocly, golangci-lint"
	@echo "make format     formatea TS/JSON y Go"
	@echo "make dev        Postgres + Keycloak (docker) y API + worker en local"
	@echo "make dev-down   para el entorno local"

install:
	pnpm install --frozen-lockfile
	cd cli && go mod download

# Postgres + Keycloak con el realm de desarrollo; API (http://localhost:3000) y worker con recarga.
# La SPA se añade en P2.1a.
dev:
	docker compose -f deploy/docker-compose.dev.yml up -d --wait
	pnpm --filter @forge/server dev

dev-down:
	docker compose -f deploy/docker-compose.dev.yml down

gen:
	pnpm -r run gen
	cd cli/internal/event && go generate ./...

check-gen: gen
	@git diff --exit-code -- server/src/shared/contracts cli/internal/event \
		|| (echo "Lo generado no está al día: ejecuta 'make gen' y commitea." >&2; exit 1)
	@test -z "$$(git status --porcelain -- server/src/shared/contracts cli/internal/event)" \
		|| (echo "Hay ficheros generados sin commitear: ejecuta 'make gen' y commitea." >&2; exit 1)

test: test-ts test-go

test-ts:
	pnpm -r run test

test-go:
	cd cli && go test ./...

lint: lint-ts lint-go

lint-ts:
	pnpm exec biome ci .
	pnpm -r run typecheck
	pnpm --filter @forge/server run lint:deps
	pnpm exec redocly lint contracts/openapi.yaml

lint-go:
	cd cli && $(GOLANGCI_LINT) run ./...

format:
	pnpm exec biome format --write .
	cd cli && gofmt -w .
