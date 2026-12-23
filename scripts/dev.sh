#!/usr/bin/env bash
# Ambiente de desenvolvimento do Octopus: PostgreSQL, Redis e RabbitMQ em Docker, migrations, bootstrap,
# API+worker (um processo, modo watch) e o front (Vite).
# Idempotente: reaproveita os contêineres polvo-dev-* se já existirem.
#
#   ./scripts/dev.sh            sobe tudo (Ctrl+C encerra API e Vite; os contêineres continuam)
#   ./scripts/dev.sh --infra    só os contêineres (banco, cache, fila)
#   ./scripts/dev.sh --setup    contêineres + .env + migrations + bootstrap, sem iniciar servidores
#   ./scripts/dev.sh --parar    para os contêineres polvo-dev-* (os dados ficam nos volumes)
#
# Portas (só em 127.0.0.1): PostgreSQL 5463 · Redis 6399 · RabbitMQ 5682 (painel 15682) · API 3433 · Web 5273.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Nome antigo do sistema, mantido nos contêineres, volumes e credenciais: trocá-lo deixaria os dados locais para trás.
DB=polvo-dev-db
REDIS=polvo-dev-redis
RABBIT=polvo-dev-rabbit
PG_IMAGE=${POSTGRES_IMAGE:-postgres:18.6-alpine}
REDIS_IMAGE=${REDIS_IMAGE:-redis:8-alpine}
RABBIT_IMAGE=${RABBIT_IMAGE:-rabbitmq:4-management-alpine}
say() { printf '\033[1m[dev]\033[0m %s\n' "$*"; }

if [ "${1:-}" = "--parar" ]; then
  for c in "$DB" "$REDIS" "$RABBIT"; do docker stop "$c" >/dev/null 2>&1 && say "$c parado" || true; done
  exit 0
fi

# Garante um contêiner: existe+parado -> start; não existe -> run; rodando -> nada.
ensure_container() {
  local name=$1; shift
  if [ -n "$(docker ps -q -f "name=^${name}$")" ]; then say "$name já está rodando"
  elif [ -n "$(docker ps -aq -f "name=^${name}$")" ]; then say "iniciando $name"; docker start "$name" >/dev/null
  else say "criando $name"; docker run -d --name "$name" --restart unless-stopped "$@" >/dev/null; fi
}

ensure_container "$DB" -p 127.0.0.1:5463:5432 \
  -e POSTGRES_USER=polvo -e POSTGRES_PASSWORD=polvo -e POSTGRES_DB=polvo \
  -v polvo-dev-db-data:/var/lib/postgresql "$PG_IMAGE"

ensure_container "$REDIS" -p 127.0.0.1:6399:6379 \
  -v polvo-dev-redis-data:/data "$REDIS_IMAGE" redis-server --appendonly yes

ensure_container "$RABBIT" -p 127.0.0.1:5682:5672 -p 127.0.0.1:15682:15672 \
  --hostname polvo-dev-rabbit \
  -e RABBITMQ_DEFAULT_USER=polvo -e RABBITMQ_DEFAULT_PASS=polvo \
  -v polvo-dev-rabbit-data:/var/lib/rabbitmq "$RABBIT_IMAGE"

say "aguardando o PostgreSQL"
for _ in $(seq 1 60); do
  docker exec "$DB" pg_isready -h 127.0.0.1 -U polvo -d polvo >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$DB" pg_isready -h 127.0.0.1 -U polvo -d polvo >/dev/null

say "aguardando o Redis"
for _ in $(seq 1 30); do
  [ "$(docker exec "$REDIS" redis-cli ping 2>/dev/null)" = "PONG" ] && break
  sleep 1
done

say "aguardando o RabbitMQ"
for _ in $(seq 1 90); do
  docker exec "$RABBIT" rabbitmq-diagnostics -q check_port_connectivity >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$RABBIT" rabbitmq-diagnostics -q check_port_connectivity >/dev/null

if [ "${1:-}" = "--infra" ]; then
  say "infra no ar: PostgreSQL 127.0.0.1:5463 · Redis 127.0.0.1:6399 · RabbitMQ 127.0.0.1:5682 (painel http://127.0.0.1:15682, polvo/polvo)"
  exit 0
fi

# .env da API: criado a partir do exemplo só se não existir (nunca sobrescreve o seu).
if [ ! -f apps/api/.env ]; then
  cp apps/api/.env.example apps/api/.env
  say "apps/api/.env criado a partir do exemplo"
fi

if [ ! -d node_modules ]; then say "instalando dependências"; ./scripts/npm-install.sh; fi

say "compilando o pacote compartilhado"
npm run build:shared >/dev/null

say "aplicando migrations"
npm run db:migrate:deploy -w @octopus/api
say "bootstrap (área de trabalho e administrador iniciais)"
# O CLI roda a partir de dist/ (só compila se ainda não existir).
[ -f apps/api/dist/cli/bootstrap.js ] || npm run build -w @octopus/api >/dev/null
npm run bootstrap -w @octopus/api

if [ "${1:-}" = "--setup" ]; then say "preparado. Rode ./scripts/dev.sh para iniciar a API e o front."; exit 0; fi

say "API+worker em http://127.0.0.1:3433 e front em http://127.0.0.1:5273"
trap 'kill 0 2>/dev/null || true' INT TERM
npm run dev:api &
npm run dev:web &
wait
