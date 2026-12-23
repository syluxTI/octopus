#
# Imagem do front do Octopus: build do Vite servido pelo Caddy, que também encaminha /api/* para a API.
# O CONTEXTO do build é a RAIZ do monorepo:
#
#   docker build -f apps/web/Dockerfile -t octopus-web:local .
#
# Sem recursos exclusivos do BuildKit (funciona no construtor clássico e no do Railway). Nenhum segredo e nenhuma
# variável de build: o front fala com a API pela mesma origem (/api), então a mesma imagem serve a qualquer ambiente.
#
# Node 24 LTS: a mesma linha exigida em "engines" do package.json da raiz (>=24.11 <25).
ARG NODE_IMAGE=node:24-alpine
# Versão fixa do Caddy (a etiqueta :2-alpine se move).
ARG CADDY_IMAGE=caddy:2.11.9-alpine

# ---------- build: contrato + front ----------
FROM ${NODE_IMAGE} AS build
WORKDIR /repo
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false
# Manifestos primeiro: a camada de dependências só muda quando o lockfile muda.
# (apps/api entra só como manifesto, para o lockfile único continuar coerente.)
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
RUN npm ci --ignore-scripts --workspace @octopus/shared --workspace @octopus/web --include-workspace-root
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build -w @octopus/shared && npm run build -w @octopus/web \
 && test -f apps/web/dist/index.html

# ---------- runtime: Caddy servindo o dist + proxy de /api ----------
FROM ${CADDY_IMAGE} AS runtime

COPY apps/web/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv

# Falha o BUILD se o Caddyfile estiver inválido (confere com os valores padrão das variáveis).
RUN caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

# Sem privilégios, /data e /config não são graváveis: o estado do Caddy vai para /tmp.
ENV PORT=8080 \
    XDG_DATA_HOME=/tmp/caddy-data \
    XDG_CONFIG_HOME=/tmp/caddy-config
EXPOSE 8080

USER 10001:10001

# Saúde do próprio Caddy (não depende da API). O wget é o do BusyBox, já presente na imagem.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/healthz" || exit 1

# O Caddy trata SIGTERM sozinho: para de aceitar conexões e espera as requisições em andamento (grace_period).
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
