#!/usr/bin/env bash
# Executa "docker compose" mesmo em máquinas sem o plugin Compose instalado:
# se o plugin existir, usa-o; senão roda o Compose de dentro da imagem oficial docker:cli.
#
#   scripts/compose.sh up --build
#   scripts/compose.sh ps
#   scripts/compose.sh down -v
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if docker compose version >/dev/null 2>&1; then
  exec docker compose "$@"
fi

# Repassa ao contêiner as variáveis que o docker-compose.yml interpola.
env_args=()
while IFS= read -r name; do
  env_args+=(-e "$name")
done < <(compgen -e | grep -E '^(COMPOSE_|DOCKER_BUILDKIT$|BUILDKIT_|WEB_PORT$|API_PORT$|DB_PORT$|APP_|SEED_|POSTGRES_)' || true)

tty_args=(-i)
if [ -t 0 ] && [ -t 1 ]; then tty_args+=(-t); fi

exec docker run --rm "${tty_args[@]}" \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$ROOT":"$ROOT" \
  -w "$PWD" \
  "${env_args[@]}" \
  docker:cli compose "$@"
