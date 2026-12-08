#!/usr/bin/env bash
# Semáforo para processos pesados (tsc, vitest, vite build, docker build, playwright).
# Vários agentes/terminais podem chamar ao mesmo tempo: no máximo HEAVY_SLOTS rodam juntos,
# os demais aguardam. Evita esgotar a memória da máquina de desenvolvimento.
#
#   scripts/heavy.sh npm run typecheck -w apps/api
#   HEAVY_SLOTS=2 scripts/heavy.sh npm test
#
# Não use para processos que ficam no ar (servidores): o slot só é liberado quando o comando termina.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCK_DIR="$ROOT/.progresso/locks"
SLOTS="${HEAVY_SLOTS:-3}"
mkdir -p "$LOCK_DIR"

if [ "$#" -eq 0 ]; then
  echo "uso: scripts/heavy.sh <comando...>" >&2
  exit 2
fi

while true; do
  for i in $(seq 1 "$SLOTS"); do
    exec {fd}>"$LOCK_DIR/heavy-$i.lock"
    if flock -n "$fd"; then
      # O descritor fica aberto no processo substituto: o slot é liberado quando ele terminar.
      exec "$@"
    fi
    exec {fd}>&-
  done
  sleep 1
done
