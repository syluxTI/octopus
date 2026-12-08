#!/bin/sh
# Entrada da imagem da API/worker do POLVO (instalada na imagem como /usr/local/bin/polvo).
#
#   polvo start       sobe o processo no papel de PROCESS_ROLE (api | worker | all) — é o padrão da imagem
#   polvo api         força o papel api      (HTTP; não consome filas)
#   polvo worker      força o papel worker   (filas e agendador; só a porta de saúde)
#   polvo all         força o papel all      (os dois no mesmo processo)
#   polvo migrate     aplica as migrations pendentes (prisma migrate deploy) e termina
#   polvo bootstrap   cria a área de trabalho e o administrador iniciais (idempotente) e termina
#   polvo prepare     migrate + bootstrap: a etapa de pré-publicação (uma vez por publicação, nunca em cada réplica)
#   polvo <comando>   qualquer outro comando é executado como veio (ex.: polvo node -v)
#
# Sempre com `exec`: o Node vira o processo principal e recebe o SIGTERM direto (encerramento limpo do worker).
set -eu

cd /app/apps/api

PRISMA_CLI=/app/node_modules/prisma/build/index.js

command="${1:-start}"
case "$command" in
  start)
    exec node dist/main.js
    ;;
  api | worker | all)
    export PROCESS_ROLE="$command"
    exec node dist/main.js
    ;;
  migrate)
    exec node "$PRISMA_CLI" migrate deploy
    ;;
  bootstrap)
    exec node dist/cli/bootstrap.js
    ;;
  prepare)
    node "$PRISMA_CLI" migrate deploy
    exec node dist/cli/bootstrap.js
    ;;
  *)
    exec "$@"
    ;;
esac
