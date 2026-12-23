#!/usr/bin/env bash
# Pilha completa local do Octopus em Docker (docker-compose.yml): PostgreSQL, Redis, RabbitMQ, preparo
# (migrations + bootstrap), API, worker e front. Independente do ambiente de desenvolvimento (polvo-dev-*).
#
#   ./scripts/stack.sh up         constrói as imagens que faltarem e sobe tudo (espera ficar saudável)
#   ./scripts/stack.sh build      reconstrói as duas imagens (octopus-api:local e octopus-web:local)
#   ./scripts/stack.sh ps         situação dos serviços
#   ./scripts/stack.sh logs -f api
#   ./scripts/stack.sh down       para e remove os contêineres (os dados ficam nos volumes)
#   ./scripts/stack.sh destroy    para tudo e APAGA os volumes desta pilha (banco, fila, cache e vídeos)
#   ./scripts/stack.sh <args>     qualquer outro comando vai direto para o docker compose
#
# Na primeira vez cria deploy/.env.stack a partir de deploy/stack.env.example e preenche os segredos em branco
# com valores aleatórios (o arquivo fica fora do git). Só mexe em recursos octopus-stack-* e nas imagens octopus-*:local.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ENV_FILE="$ROOT/deploy/.env.stack"
ENV_EXAMPLE="$ROOT/deploy/stack.env.example"
say() { printf '\033[1m[stack]\033[0m %s\n' "$*"; }

random() { # random <bytes> <codificação do Node>
  node -e "process.stdout.write(require('crypto').randomBytes($1).toString('$2'))"
}

# Preenche NOME= (em branco) com o valor dado; não toca em quem já tem valor.
fill_blank() {
  local name=$1 value=$2
  if grep -qE "^${name}=[[:space:]]*$" "$ENV_FILE"; then
    # O valor vai por variável de ambiente: nada de segredo na linha de comando nem problemas com "/" e "&".
    NAME="$name" VALUE="$value" node -e '
      const fs = require("fs");
      const [file] = process.argv.slice(1);
      const { NAME, VALUE } = process.env;
      const lines = fs.readFileSync(file, "utf8").split("\n");
      fs.writeFileSync(file, lines.map((line) => (line.trim() === `${NAME}=` ? `${NAME}=${VALUE}` : line)).join("\n"));
    ' "$ENV_FILE"
  fi
}

ensure_env_file() {
  if [ ! -f "$ENV_FILE" ]; then
    command -v node >/dev/null 2>&1 || { echo "Node não encontrado: crie $ENV_FILE à mão a partir de $ENV_EXAMPLE." >&2; exit 1; }
    (umask 077 && cp "$ENV_EXAMPLE" "$ENV_FILE")
    say "deploy/.env.stack criado a partir do modelo"
    fill_blank POSTGRES_PASSWORD "$(random 24 hex)"
    fill_blank RABBITMQ_PASSWORD "$(random 24 hex)"
    fill_blank APP_SECRET "$(random 48 base64url)"
    fill_blank TOKEN_ENCRYPTION_KEYS "k1:$(random 32 base64)"
    fill_blank ADMIN_INITIAL_PASSWORD "$(random 15 base64url)"
    say "segredos aleatórios gravados em deploy/.env.stack (inclusive a senha inicial do administrador)"
  fi
}

compose() {
  "$ROOT/scripts/compose.sh" --env-file "$ENV_FILE" "$@"
}

build_image() { # build_image <etiqueta> <Dockerfile>
  say "construindo $1"
  "$ROOT/scripts/heavy.sh" docker build -f "$2" -t "$1" "$ROOT"
}

build_images() {
  build_image octopus-api:local apps/api/Dockerfile
  build_image octopus-web:local apps/web/Dockerfile
}

env_value() { # lê NOME do arquivo de variáveis (sem aspas)
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

case "${1:-}" in
  up)
    shift
    ensure_env_file
    docker image inspect octopus-api:local >/dev/null 2>&1 || build_image octopus-api:local apps/api/Dockerfile
    docker image inspect octopus-web:local >/dev/null 2>&1 || build_image octopus-web:local apps/web/Dockerfile
    compose up -d --wait "$@"
    port="${WEB_PORT:-$(env_value WEB_PORT)}"
    say "no ar: http://127.0.0.1:${port:-8473}"
    say "administrador: $(env_value ADMIN_EMAIL) — a senha inicial está em deploy/.env.stack (ADMIN_INITIAL_PASSWORD)"
    ;;
  build)
    build_images
    ;;
  destroy)
    shift
    ensure_env_file
    compose down --volumes --remove-orphans "$@"
    say "pilha removida, com os volumes octopus-stack-*"
    ;;
  '' | -h | --help | help)
    sed -n '2,15p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    ;;
  *)
    ensure_env_file
    compose "$@"
    ;;
esac
