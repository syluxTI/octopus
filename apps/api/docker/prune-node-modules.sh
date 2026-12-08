#!/bin/sh
# Enxuga o node_modules de PRODUCAO: remove o que nem a API nem `prisma migrate deploy` usam.
#
# Por que existe: `npm ci --omit=dev` MANTEM o CLI `prisma` (ele e peer opcional de @prisma/client, entao o
# lockfile o marca como devOptional) e, com ele, o Prisma Studio, o `prisma dev` (PGlite), React, TypeScript...
# Cada item abaixo foi removido isoladamente e validado com `prisma migrate status` (Prisma 7.10.1).
# NAO remover: @prisma/studio-core, @prisma/dev, effect, fast-check, remeda, valibot - o CLI os carrega ao iniciar.
set -eu
NM="${1:-node_modules}"

# Compilador TypeScript e tipos: so servem em tempo de build.
rm -rf "$NM/typescript" "$NM/@types"

# Dependencias de interface do Prisma Studio e o Postgres embutido do `prisma dev`.
rm -rf "$NM/@electric-sql" "$NM/@prisma/streams-local" \
       "$NM/react" "$NM/react-dom" "$NM/scheduler" "$NM/elkjs" "$NM/@visx" \
       "$NM/prisma/build/studio.js"

# Query compilers (WASM) de outros bancos: usamos somente PostgreSQL.
find "$NM/@prisma/client/runtime" "$NM/prisma/build" -type f \
  \( -name '*.sqlserver.*' -o -name '*.mysql.*' -o -name '*.sqlite.*' -o -name '*.cockroachdb.*' \) -delete

# Source maps e declaracoes de tipos.
find "$NM" -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete
