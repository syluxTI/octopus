#!/usr/bin/env bash
# "npm install" serializado para o monorepo (um único package-lock.json na raiz).
# Dois installs simultâneos corrompem node_modules/lockfile; este wrapper enfileira as chamadas.
#
#   scripts/npm-install.sh                       # instala tudo
#   scripts/npm-install.sh <pacote> -w apps/api  # adiciona dependência a um workspace
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCK_DIR="$ROOT/.progresso/locks"
mkdir -p "$LOCK_DIR"

cd "$ROOT"
exec flock "$LOCK_DIR/npm-install.lock" npm install "$@"
