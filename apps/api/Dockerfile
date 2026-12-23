#
# Imagem da API e do worker do Octopus (NestJS 12 + Prisma 7). Uma imagem, três papéis: PROCESS_ROLE=api|worker|all.
# O CONTEXTO do build é a RAIZ do monorepo:
#
#   docker build -f apps/api/Dockerfile -t octopus-api:local .
#
# Sem recursos exclusivos do BuildKit (funciona no construtor clássico e no do Railway).
# Nenhum segredo entra na imagem: tudo vem do ambiente na hora de rodar (veja docs/DEPLOY.md).
#
# Etapas: deps (tudo, camada reaproveitada enquanto o lockfile não muda) -> build (shared + prisma generate + nest build)
#         prod-deps (só produção, enxugado) -> runtime (usuário sem privilégios, tini, ffmpeg, HEALTHCHECK).
#
# Node 24 LTS: a mesma linha exigida em "engines" do package.json da raiz (>=24.11 <25).
ARG NODE_IMAGE=node:24-alpine

FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false

# ---------- deps: dependências (dev + prod) da API e do pacote compartilhado ----------
# Só os manifestos entram nesta camada. apps/web entra só como manifesto, para o lockfile único continuar coerente.
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --ignore-scripts --workspace @octopus/api --workspace @octopus/shared --include-workspace-root

# ---------- build: contrato, cliente Prisma e API ----------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
# O `prebuild` da API roda `prisma generate` (não precisa de banco nem de DATABASE_URL).
RUN npm run build -w @octopus/shared && npm run build -w @octopus/api

# ---------- prod-deps: somente dependências de produção ----------
FROM base AS prod-deps
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# --ignore-scripts: nada de telemetria de instalação nem do download do ffmpeg-static (a imagem usa o ffmpeg do
# sistema). O único script necessário é o do @prisma/engines, que baixa o schema engine desta plataforma (musl),
# usado por `prisma migrate deploy`. O CLI `prisma` continua presente com --omit=dev (o lockfile o marca como
# devOptional, por ser par opcional de @prisma/client).
RUN npm ci --omit=dev --ignore-scripts --workspace @octopus/api --workspace @octopus/shared \
 && npm rebuild @prisma/engines
COPY apps/api/docker/prune-node-modules.sh /usr/local/bin/prune-node-modules.sh
# Além do enxugamento padrão: os binários do ffprobe-static para todas as plataformas (mais de 300 MB) não são
# usados — FFMPEG_PATH/FFPROBE_PATH apontam para os do sistema. Os módulos continuam importáveis.
RUN sh /usr/local/bin/prune-node-modules.sh /app/node_modules \
 && rm -rf /app/node_modules/ffprobe-static/bin /app/node_modules/ffmpeg-static/ffmpeg \
 && ls /app/node_modules/@prisma/engines/ | grep -q '^schema-engine-' \
 && du -sh /app/node_modules

# ---------- runtime ----------
FROM ${NODE_IMAGE} AS runtime
# ffmpeg (traz também o ffprobe): leitura das propriedades do vídeo e miniatura. tini: PID 1 que repassa sinais.
RUN apk add --no-cache ffmpeg tini
ENV NODE_ENV=production \
    HOST=:: \
    PORT=3433 \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    FFPROBE_PATH=/usr/bin/ffprobe \
    STORAGE_LOCAL_DIR=/data/storage \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/package.json ./package.json
# Pacote compartilhado: node_modules/@octopus/shared é um link para ../../packages/shared (só manifesto + dist).
COPY --from=prod-deps /app/packages/shared ./packages/shared
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=prod-deps /app/apps/api ./apps/api
COPY --from=build /app/apps/api/dist ./apps/api/dist
# Necessários para `prisma migrate deploy` dentro da imagem final.
COPY apps/api/prisma.config.ts ./apps/api/prisma.config.ts
COPY apps/api/prisma ./apps/api/prisma
COPY deploy/docker/api-entrypoint.sh /usr/local/bin/octopus

# Pasta do armazenamento local (STORAGE_DRIVER=local): gravável pelo usuário sem privilégios; na pilha local é um
# volume compartilhado entre API e worker. Em produção com serviços separados o armazenamento é S3.
# O nome antigo do comando (polvo) continua valendo: a pré-publicação gravada no Railway ainda pode chamar
# `polvo prepare` até o .railway/railway.ts ser aplicado de novo.
RUN chmod 0755 /usr/local/bin/octopus \
 && ln -s octopus /usr/local/bin/polvo \
 && mkdir -p /data/storage \
 && chown node:node /data/storage

USER node
WORKDIR /app/apps/api

# Falha o BUILD se, com o node_modules enxugado e já como usuário sem privilégios, o CLI do Prisma, os módulos
# nativos/gerados ou os binários de vídeo não funcionarem.
RUN node /app/node_modules/prisma/build/index.js validate \
 && node --input-type=module -e "await import('./dist/generated/prisma/client.js'); await import('@octopus/shared'); await import('@node-rs/argon2'); await import('ffprobe-static'); console.log('módulos ok')" \
 && "$FFMPEG_PATH" -hide_banner -version > /tmp/ffmpeg.txt && head -n 1 /tmp/ffmpeg.txt \
 && "$FFPROBE_PATH" -hide_banner -version > /tmp/ffprobe.txt && head -n 1 /tmp/ffprobe.txt \
 && rm -f /tmp/ffmpeg.txt /tmp/ffprobe.txt

EXPOSE 3433

# Sem curl/wget: usa o próprio Node. Vale para os três papéis: no papel `worker` quem responde é o servidor de
# saúde do worker, que atende os mesmos caminhos (com e sem o prefixo /api/v1).
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3433) + '/api/v1/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# tini como PID 1: repassa SIGTERM/SIGINT ao Node (que encerra consumidores, banco, Redis e RabbitMQ) e recolhe
# processos órfãos (ffmpeg/ffprobe interrompidos por tempo limite).
ENTRYPOINT ["/sbin/tini", "--", "octopus"]
# Papel definido por PROCESS_ROLE (padrão do código: all). Outros comandos: migrate, bootstrap, prepare.
CMD ["start"]
