# Octopus — publicação e operação

Guia para quem vai colocar o Octopus no ar (o dono do produto, com ajuda técnica). Cobre as imagens Docker, a pilha
completa local, a publicação no Railway, as variáveis, o armazenamento dos vídeos e a operação do dia a dia.

**Como ler:** o que está escrito como fato foi conferido — na pilha local desta entrega (02/12/2026), na
documentação oficial do Railway e do Caddy lida no mesmo dia, ou no código. O que não pôde ser conferido sem uma
conta do Railway está marcado **a conferir**, com o modo de conferir. A lista completa está na [seção 13](#13-pontos-a-conferir).

Nada aqui publica sozinho: todos os comandos do Railway são executados por você.

---

## 1. Visão dos serviços

```
navegador ──HTTPS (HTTP/2)──> borda do Railway ──> web  (Caddy, porta 8080; ÚNICO serviço com domínio público)
                                                    ├─ /         front (arquivos estáticos do build do Vite)
                                                    └─ /api/* ──rede privada──> api (NestJS, porta 3433)
                                                                                 ├─> Postgres   (dados)
                                                                                 ├─> Redis      (cache, travas, tempo real)
                                                                                 ├─> rabbitmq   (filas) ──> worker (mesma imagem da api)
                                                                                 └─> bucket S3  (vídeos)      ├─> Postgres, Redis, bucket
                                                                                                              └─> APIs oficiais das redes
```

| Serviço | O que é | Imagem | Porta | Domínio público |
|---|---|---|---|---|
| `web` | Caddy: serve o front e encaminha `/api/*` para a API (mesma origem: o cookie de sessão vale sem CORS) | `apps/web/Dockerfile` | 8080 | **sim** |
| `api` | API HTTP (`PROCESS_ROLE=api`). Antes de cada publicação roda migrations + bootstrap (pré-publicação) | `apps/api/Dockerfile` | 3433 | não |
| `worker` | Filas e agendador (`PROCESS_ROLE=worker`). Sem HTTP, só uma porta de saúde | `apps/api/Dockerfile` (a mesma) | 3433 (saúde) | não |
| `Postgres` | PostgreSQL 18 | gerenciado | — | não |
| `Redis` | Redis 8 | gerenciado | — | não |
| `rabbitmq` | RabbitMQ 4 | `rabbitmq:4-management-alpine` | 5672 | não |
| `videos` | Bucket S3 privado | gerenciado | — | não (endereços assinados) |

Arquivos desta entrega:

| Arquivo | Para quê |
|---|---|
| `apps/api/Dockerfile` | Imagem da API e do worker (uma imagem, três papéis) |
| `apps/web/Dockerfile`, `apps/web/Caddyfile` | Imagem do front e a configuração do Caddy |
| `deploy/docker/api-entrypoint.sh` | Comando `octopus` dentro da imagem da API (seção 2) |
| `docker-compose.yml`, `deploy/stack.env.example`, `scripts/stack.sh` | Pilha completa local (seção 3) |
| `.railway/railway.ts` | O projeto do Railway como código (seção 4) |

## 2. Imagens

O contexto do build é sempre a **raiz do repositório**:

```bash
./scripts/heavy.sh docker build -f apps/api/Dockerfile -t octopus-api:local .
./scripts/heavy.sh docker build -f apps/web/Dockerfile -t octopus-web:local .
```

- Node 24 (a linha exigida em `engines`), instalação pelo lockfile (`npm ci`), só dependências de produção na imagem
  final, usuário sem privilégios (`node` na API; `10001` no front), `NODE_ENV=production`, verificação de saúde embutida.
- **Nenhum segredo e nenhum ambiente dentro da imagem.** A imagem não assume ambiente: `APP_ENV` tem de vir
  declarada em todo comando (`production` no ar; `local` só na pilha de demonstração). Sem ela o processo se recusa
  a subir com a mensagem `APP_ENV: obrigatória com NODE_ENV=production`.
- A imagem da API traz `ffmpeg` e `ffprobe` do sistema (`FFMPEG_PATH=/usr/bin/ffmpeg`, `FFPROBE_PATH=/usr/bin/ffprobe`).
  O build falha se o Prisma, o Argon2 ou os dois binários não funcionarem como usuário sem privilégios.
- O processo principal é o `tini`, que repassa o `SIGTERM` ao Node: a API e o worker param de receber trabalho,
  terminam o que está em andamento e fecham banco, Redis e RabbitMQ. O código de saída 143 nesse caso é o normal.

Comandos da imagem da API (`octopus` é o ponto de entrada):

| Comando | O que faz |
|---|---|
| `octopus start` (padrão) | Sobe o processo no papel de `PROCESS_ROLE` (`api`, `worker` ou `all`) |
| `octopus api` / `octopus worker` / `octopus all` | Sobe forçando o papel |
| `octopus migrate` | `prisma migrate deploy` e termina |
| `octopus bootstrap` | Cria a área de trabalho e o administrador iniciais (uma vez; nunca sobrescreve) e termina |
| `octopus prepare` | `migrate` + `bootstrap`: a **etapa de pré-publicação**. Roda uma vez por publicação, nunca em cada réplica |

`migrate`, `bootstrap` e `prepare` passam pela mesma validação de variáveis do processo principal: precisam de
`APP_ENV`, `DATABASE_URL` e, em produção, das demais obrigatórias (inclusive `TRUST_PROXY`, a menos que
`PROCESS_ROLE=worker`). No Railway a pré-publicação recebe as variáveis do serviço `api`, que já tem todas.

## 3. Pilha completa local (um comando)

Para demonstrar ou conferir o sistema inteiro em contêineres, sem credenciais das redes:

```bash
./scripts/stack.sh up          # constrói as imagens que faltarem, sobe tudo e espera ficar saudável
```

Abra **http://127.0.0.1:8473** e entre com `admin@octopus.local`. A senha inicial está em `deploy/.env.stack`
(`ADMIN_INITIAL_PASSWORD`); o sistema pede a troca no primeiro acesso.

- Na primeira vez o script cria `deploy/.env.stack` a partir de `deploy/stack.env.example` e preenche os segredos em
  branco com valores aleatórios. O arquivo fica fora do git e fora das imagens. Edite-o para mudar algo.
- Sobe: PostgreSQL, Redis, RabbitMQ, o serviço de **preparo** (migrations + bootstrap, e termina), API, worker e
  front. API e worker só sobem depois do preparo; o front, depois da API.
- Modo local (`APP_ENV=local`), HTTP sem TLS, e o **provedor de simulação ligado** (`PROVIDERS_SIMULATION=true`): dá
  para conectar contas simuladas, publicar e acompanhar; nada vai para rede nenhuma. A tela mostra um aviso fixo.
- Os vídeos ficam em um volume compartilhado entre API e worker (`STORAGE_DRIVER=local`).
- Só a porta do front é publicada, e só em `127.0.0.1`. Para outra porta: `WEB_PORT=8480 ./scripts/stack.sh up`
  (ou edite `WEB_PORT` no arquivo); o endereço do sistema (`APP_URL`) acompanha.
- Tudo tem o prefixo `octopus-stack-` (contêineres, volumes, rede): não se mistura com o ambiente de desenvolvimento
  (`polvo-dev-*`) nem com outros projetos.

```bash
./scripts/stack.sh ps               # situação
./scripts/stack.sh logs -f api      # logs (api, worker, web, prepare, db, redis, rabbit)
./scripts/stack.sh build            # reconstrói as imagens depois de mudar o código
./scripts/stack.sh down             # para e remove os contêineres; os dados ficam nos volumes
./scripts/stack.sh destroy          # remove tudo, inclusive os volumes desta pilha
```

Sem o script, o equivalente é `./scripts/compose.sh --env-file deploy/.env.stack up -d --build`. O arquivo de
variáveis é obrigatório em todo comando do Compose (inclusive `down`).

Limites da pilha local, de propósito: sem HTTPS, o navegador fala HTTP/1.1 com o front (no máximo 6 conexões por
endereço; o tempo real ocupa uma por aba aberta, então muitas abas ou muitos envios ao mesmo tempo ficam em fila —
aceitável para demonstração); publicar de verdade no Instagram não funciona (exige S3, seção 6); o login real das
redes exige endereço público com HTTPS.

Se trocar `POSTGRES_PASSWORD` ou `RABBITMQ_PASSWORD` no arquivo depois da primeira subida, os volumes continuam com
as senhas antigas: use `./scripts/stack.sh destroy` e suba de novo.

## 4. Publicação no Railway

### 4.1 Antes de começar

- Conta no Railway e o repositório no GitHub, com o aplicativo do Railway autorizado a lê-lo.
- Domínio próprio com HTTPS para o sistema (ex.: `octopus.seudominio.com.br`). As redes exigem domínio próprio nos
  endereços de retorno do login (seção 7).
- Na sua máquina: Node 24, a CLI do Railway **5.42.1 ou mais nova** e, para o bucket, a CLI da AWS (`aws`).
- Os aplicativos das redes e a chave da IA podem vir depois: sem eles a rede aparece como "não configurada" e o
  texto-base é copiado sem adaptação.

### 4.2 O projeto como código: `.railway/railway.ts`

O formato atual do Railway é a *Infrastructure as Code*: um arquivo `.railway/railway.ts` por projeto, aplicado pela
CLI. O antigo `railway.json`/`railway.toml` está depreciado (serviços novos não podem usá-lo; deixa de ser lido em
01/01/2027). O Railway **não lê** o arquivo ao publicar: você aplica, lendo o plano antes.

```bash
npm install --no-save railway      # SDK que a CLI usa para avaliar o arquivo (conferido com a versão 3.20.3)
railway login
railway link                       # escolha o projeto e o ambiente de produção
railway config plan                # mostra o que mudaria; não altera nada
railway config apply               # aplica depois da sua confirmação
```

O arquivo descreve: `Postgres`, `Redis`, `rabbitmq` (com volume), o bucket `videos`, e os serviços `api`, `worker` e
`web` — cada um com Dockerfile, verificação de saúde, reinício em falha, tempo de encerramento e variáveis por
referência (banco, Redis, RabbitMQ, bucket, nome interno da API). A API tem o comando de pré-publicação
`octopus prepare`. Nenhum segredo está no arquivo.

Antes do primeiro `plan`, edite **só** `REPOSITORIO` (e `RAMO`, se não for `main`).

Cuidados:

- **O arquivo descreve o projeto inteiro.** Recurso que existe no Railway e não está no arquivo aparece no plano como
  remoção. Em projeto que já tem coisas, rode `railway config pull` antes e compare. Nunca use
  `--yes --confirm-destructive` sem ler o plano.
- O arquivo passou na checagem de tipos do SDK 3.20.3 e foi avaliado localmente (o grafo resultante é coerente),
  mas **nunca foi aplicado em uma conta**. Os pontos marcados `[CONF]` no arquivo são os que o primeiro `plan` precisa
  confirmar; o plano B de cada um está na seção 13.
- Sem comando de início nos serviços, de propósito: vale o da imagem. No Railway, definir um comando de início
  **substitui o ponto de entrada** da imagem (perderia o `tini`).

Sem a CLI, o mesmo resultado sai pelo painel:

| Configuração | `api` | `worker` | `web` |
|---|---|---|---|
| Origem | o repositório, raiz `/` | idem | idem |
| Construtor | Dockerfile | Dockerfile | Dockerfile |
| Caminho do Dockerfile | `apps/api/Dockerfile` | `apps/api/Dockerfile` | `apps/web/Dockerfile` |
| Comando de pré-publicação | `octopus prepare` | — | — |
| Comando de início | (vazio: o da imagem) | (vazio) | (vazio) |
| Caminho da saúde / tempo | `/api/v1/health/ready` / 180 s | `/health/ready` / 180 s | `/healthz` / 60 s |
| Reinício | em falha, 10 tentativas | em falha, 10 | em falha, 10 |
| Tempo de encerramento (*draining*) | 30 s | 60 s | 15 s |
| Domínio público | não | não | sim, porta 8080 |

### 4.3 Segredos: variáveis compartilhadas do projeto

API e worker precisam dos **mesmos** segredos (com chaves de cifra diferentes, o worker não lê os tokens que a API
gravou). Por isso eles ficam em *Shared Variables* do projeto, e o arquivo só aponta para elas. Crie no painel
(Project Settings → Shared Variables), antes de aplicar:

| Variável compartilhada | Valor |
|---|---|
| `APP_URL` | `https://<seu domínio>` — sem barra no fim; exatamente o endereço que as pessoas abrem |
| `APP_SECRET` | `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `TOKEN_ENCRYPTION_KEYS` | `node -e "console.log('k1:' + require('crypto').randomBytes(32).toString('base64'))"` |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE` | As credenciais do armazenamento dos vídeos (seção 6). Desde 22/12/2026 o arquivo não cria mais o bucket do Railway: aponta para estas variáveis, para permitir um armazenamento externo gratuito |
| `LEGAL_COMPANY_NAME` | Quem opera o serviço; aparece nas páginas públicas `/privacidade`, `/termos` e `/exclusao-de-dados` |
| `LEGAL_CONTACT_EMAIL` | E-mail público de contato para privacidade e exclusão de dados |

**As chaves dos aplicativos das redes e da IA não entram aqui.** Depois do primeiro acesso, o Admin as grava pela
tela, em **Configurações → Integrações** (4.7): aplicativo do Facebook, do Instagram, do TikTok, cliente OAuth do
Google (YouTube) e chave da Anthropic. Elas ficam cifradas no banco com `TOKEN_ENCRYPTION_KEYS`, não voltam a ser
exibidas e passam a valer na API e no worker em segundos, sem nova publicação. As variáveis `META_APP_ID`,
`META_APP_SECRET`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_LOGIN_CONFIG_ID`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ANTHROPIC_API_KEY` e `AI_MODEL` continuam aceitas como reserva (o que
for gravado pela tela tem precedência); para usá-las, crie-as como variáveis compartilhadas e aponte-as no
`.railway/railway.ts`, como indica o comentário do arquivo.

- **Guarde `APP_SECRET` e `TOKEN_ENCRYPTION_KEYS` em um cofre de senhas.** Perder a chave de cifra obriga a
  reconectar todas as contas e a gravar de novo as chaves em Configurações → Integrações. Marque os segredos como
  *sealed* depois de salvar.
- Em produção a API recusa: `APP_SECRET` com menos de 32 caracteres ou igual ao de exemplo; `TOKEN_ENCRYPTION_KEYS`
  contendo a chave de desenvolvimento **em qualquer posição da lista**.
- **Troca da chave de cifra:** acrescente a nova **na frente** (`k2:<nova>,k1:<antiga>`). A primeira cifra; todas
  decifram. Só retire a antiga quando nenhuma conta nem chave gravada pela tela depender dela (não há rotina de
  recifragem: o que foi cifrado com a antiga continua precisando dela até ser gravado de novo).

Depois do primeiro `apply`, defina nos serviços (elas estão no arquivo como `preserve()`: o arquivo não as apaga):

| Serviço | Variável | Valor |
|---|---|---|
| `rabbitmq` | `RABBITMQ_DEFAULT_PASS` | senha aleatória só com letras e números: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"` |
| `api` | `ADMIN_EMAIL` | e-mail do primeiro administrador |
| `api` | `ADMIN_INITIAL_PASSWORD` | senha inicial aleatória, de 10 a 128 caracteres (senha comum, parecida com o e-mail ou a dos exemplos é recusada e a pré-publicação falha) |
| `api` | `ADMIN_NAME`, `WORKSPACE_NAME` | opcionais (padrão: `Administrador`, `ClickLab`) |

Mudança de variável no Railway fica pendente até você revisar e publicar (*Deploy*). É esperado que a primeira
publicação de `api` e `worker` falhe enquanto essas variáveis não existirem; publique de novo depois de defini-las.

### 4.4 RabbitMQ

Não há RabbitMQ gerenciado: o arquivo cria um serviço com a imagem oficial e um volume em `/var/lib/rabbitmq`, sem
domínio público. API e worker recebem `AMQP_URL` por referência à variável `AMQP_URL` do próprio serviço `rabbitmq`
(montada com usuário, senha e o nome interno do serviço).

**A conferir** na primeira publicação (nunca rodou no Railway): (1) depois de publicar o `rabbitmq` de novo, as filas
continuam existindo (`RABBITMQ_NODENAME=rabbit@localhost` mantém o nome do nó, e com ele a pasta de dados, entre
publicações); (2) a variável `AMQP_URL` aparece resolvida em `api` e `worker`. Plano B para (2): definir `AMQP_URL`
à mão nos dois serviços, como `amqp://octopus:<senha>@rabbitmq.railway.internal:5672`.

### 4.5 Bucket dos vídeos

Veja a seção 6 (inclui o CORS, que é obrigatório para o envio funcionar no navegador).

### 4.6 Domínio

1. `web` → Settings → Networking → **Custom Domain**, com a **porta de destino 8080**. Crie no seu DNS o registro que
   o painel indicar; o certificado é emitido sozinho. (Sem domínio próprio ainda: *Generate Domain*, porta 8080.)
2. Ponha o endereço final na variável compartilhada `APP_URL` (https, sem barra no fim) e publique `api` e `worker`.
3. **Não** gere domínio para `api`, `worker`, `rabbitmq`, `Postgres` nem `Redis`.

`APP_URL` precisa ser exatamente o endereço aberto no navegador: ela é usada na proteção contra CSRF e monta os
endereços de retorno do login das redes.

### 4.7 Primeira publicação e primeiro acesso

1. Ordem: `Postgres`, `Redis` e `rabbitmq` no ar → `api` → `worker` → `web`.
2. Na `api`, a pré-publicação (`octopus prepare`) aplica as migrations e roda o bootstrap, que cria **uma única vez** a
   área de trabalho (`WORKSPACE_NAME`) e o administrador (`ADMIN_EMAIL` + `ADMIN_INITIAL_PASSWORD`). Se ela falhar, a
   publicação não prossegue e a versão anterior continua no ar. O motivo aparece nos logs da publicação.
3. Abra `https://<domínio>`, entre com o e-mail e a senha inicial. O sistema **obriga a trocar a senha** antes de
   qualquer outra coisa.
4. Depois do primeiro acesso, **apague `ADMIN_INITIAL_PASSWORD`** das variáveis da `api`. O bootstrap nunca altera
   quem já existe: enquanto houver um administrador, ele não faz nada.
5. Em **Configurações → Integrações**, grave as chaves dos aplicativos das redes e da IA. A tela mostra, para cada
   rede, o endereço de retorno a cadastrar no aplicativo (seção 7) e, na IA, o botão "Testar chave". Rede sem
   chave aparece como "não configurada" em Conexões; sem a chave da IA, o texto-base é copiado para cada rede.
6. Crie os demais usuários em Configurações.

Se o bootstrap rodar sem `ADMIN_EMAIL` ou `ADMIN_INITIAL_PASSWORD`, ele só avisa no log e termina com sucesso — a
publicação passa, mas não existe ninguém para entrar. Defina as duas e publique a `api` de novo.

### 4.8 Conferências depois de publicar

**Saúde e cabeçalhos**

```bash
curl -s https://<domínio>/healthz                    # ok
curl -s https://<domínio>/api/v1/health/ready        # {"status":"ok","checks":{"database":"up","redis":"up","rabbitmq":"up"}}
curl -sI https://<domínio>/ | grep -i -E 'strict-transport|content-security|x-content-type|x-frame'
```

**HTTP/2.** O navegador precisa falar HTTP/2 com o endereço público: em HTTP/1.1 ele abre no máximo 6 conexões por
endereço, e o tempo real (uma conexão por aba) disputa espaço com o envio de vários vídeos. A borda do Railway
atende HTTP/1.1 e HTTP/2 com TLS 1.2/1.3 (documentação oficial, *Public Networking → Specs & Limits*), então o
navegador negocia HTTP/2 sozinho. Confira: `curl -sI --http2 https://<domínio>/healthz` deve começar com `HTTP/2 200`
(ou, no navegador, a coluna *Protocol* da aba Rede mostra `h2`). Entre a borda e o Caddy a conexão é interna e não
entra nessa conta. Com S3, as partes do vídeo vão direto ao bucket (outro endereço, com limite próprio); **a
conferir** se o endereço do bucket atende HTTP/2.

**Tempo real.** A conexão `GET /api/v1/stream` fica aberta; a API manda um ping a cada 25 s. A borda do Railway
encerra requisições HTTP aos 15 minutos (5 minutos se nada trafegar): o navegador reconecta sozinho em 5 s e a tela
refaz as consultas. É o comportamento esperado, não um defeito.

**IP do cliente (`TRUST_PROXY` e `TRUSTED_PROXIES`).** O caminho é navegador → borda do Railway → Caddy (`web`) → API.

- **`api`: `TRUST_PROXY=1`** (obrigatória em produção no processo que atende HTTP; o worker dispensa). A API tem
  exatamente um proxy à frente, o Caddy, e o Caddy lhe entrega **um único endereço** em `X-Forwarded-For`: o IP do
  cliente que ele apurou. Não é 2: a borda fica à frente do Caddy, não da API. Com `0`, todos os acessos pareceriam
  vir do Caddy e o limite de tentativas por IP valeria para todo mundo junto.
- **`web`: `TRUSTED_PROXIES`** diz ao Caddy de quem aceitar o IP do cliente (lido de `X-Real-IP`, o cabeçalho que a
  borda do Railway documenta). Conferido no Caddy 2.11.9 da imagem: sem faixas confiáveis, `X-Real-IP` e
  `X-Forwarded-For` mandados pelo cliente são ignorados e vale o endereço da conexão; com a conexão vinda de faixa
  confiável, vale o `X-Real-IP`, e um `X-Forwarded-For` forjado continua ignorado.
- **A conferir no Railway** (a documentação não diz): de quais endereços a borda chega ao contêiner, e se ela
  sobrescreve um `X-Real-IP` mandado pelo cliente. O arquivo usa `TRUSTED_PROXIES="0.0.0.0/0 ::/0"` (qualquer
  conexão conta como a borda), o que só é seguro porque o `web` não é alcançável de fora a não ser pela borda.
  Como conferir, com o serviço no ar:
  1. `curl -s -o /dev/null -H 'X-Real-IP: 9.9.9.9' https://<domínio>/api/v1/health`
  2. Nos logs do `web`, ache essa requisição: o campo `client_ip` tem de ser o **seu** IP público, não `9.9.9.9`;
     `remote_ip` mostra de onde a borda chega.
  3. Se `client_ip` for o seu IP: está certo. Troque então `0.0.0.0/0 ::/0` pela faixa vista em `remote_ip`.
     Se for `9.9.9.9`, a borda não sobrescreve o cabeçalho: avise antes de liberar o acesso, porque o limite de
     tentativas de login por IP poderia ser burlado.
  4. Entre no sistema e confira o IP gravado: `select ip, "createdAt" from sessions order by "createdAt" desc limit 3;`

## 5. Variáveis

Fonte: `apps/api/src/config/env.ts` (é ele que valida; em caso de divergência, vale o código). "Produção" = o que
definir no Railway. Variáveis sem valor usam o padrão.

### 5.1 API e worker

**Ambiente e rede**

| Variável | Para que serve | Em produção | Exemplo / padrão |
|---|---|---|---|
| `APP_ENV` | `local` ou `production`. Liga as regras duras de produção | **obrigatória** (a imagem não assume) | `production` |
| `NODE_ENV` | Já vem `production` na imagem | já definida | `production` |
| `PROCESS_ROLE` | `api`, `worker` ou `all` | **obrigatória** (uma por serviço) | `api` / `worker` |
| `PORT`, `HOST` | Onde o processo escuta (no worker, a porta de saúde) | fixas | `3433`, `::` |
| `APP_URL` | Endereço público do sistema, sem barra no fim. CSRF e retorno do login das redes | **obrigatória**, `https` | `https://octopus.seudominio.com.br` |
| `TRUST_PROXY` | Quantos proxies ficam à frente da API | **obrigatória** na `api` | `1` (seção 4.8) |
| `COOKIE_SECURE` | Cookie de sessão só por HTTPS | **obrigatória**, `true` | `true` |
| `APP_NAME` | Nome mostrado na interface | opcional | `Octopus` |
| `CORS_ORIGINS` | Só desenvolvimento; ignorada em produção | não use | — |
| `JSON_BODY_LIMIT` | Maior corpo JSON aceito | opcional | `2mb` |
| `LOG_LEVEL` | `fatal` a `trace`, ou `silent` | opcional | `info` |
| `SWAGGER_ENABLED` | Documentação interativa da API | deixe `false` | `false` |

**Banco, cache e fila**

| Variável | Para que serve | Em produção | Exemplo / padrão |
|---|---|---|---|
| `DATABASE_URL` | PostgreSQL | **obrigatória** (referência) | `${{Postgres.DATABASE_URL}}` |
| `DATABASE_POOL_MAX` | Conexões por processo | opcional | `10` |
| `REDIS_URL` | Redis | **obrigatória** (referência) | `${{Redis.REDIS_URL}}` |
| `REDIS_PREFIX` | Prefixo das chaves e canais | opcional | `octopus` |
| `AMQP_URL` | RabbitMQ | **obrigatória** (referência) | `${{rabbitmq.AMQP_URL}}` |
| `AMQP_PREFIX` | Prefixo das filas | opcional | `octopus` |

**Segredos, sessão e limites**

| Variável | Para que serve | Em produção | Exemplo / padrão |
|---|---|---|---|
| `APP_SECRET` | Deriva o CSRF e assina o `state` do login das redes | **obrigatória**, 32+ caracteres, diferente do exemplo | aleatório (4.3) |
| `TOKEN_ENCRYPTION_KEYS` | Cifra dos tokens das redes: `<id>:<32 bytes em base64>`, separadas por vírgula; a primeira cifra | **obrigatória**, sem a chave de desenvolvimento em nenhuma posição | `k1:…` (4.3) |
| `SESSION_IDLE_HOURS` | Sessão cai por inatividade | opcional | `12` |
| `SESSION_ABSOLUTE_HOURS` | Duração máxima da sessão | opcional | `168` |
| `THROTTLE_ANON_PER_MINUTE` | Requisições por minuto sem sessão, por IP | opcional | `120` |
| `THROTTLE_USER_PER_MINUTE` | Requisições por minuto por usuário | opcional | `900` |
| `LOGIN_MAX_FAILURES` | Falhas de login antes do bloqueio temporário | opcional | `5` |
| `LOGIN_WINDOW_MINUTES`, `LOGIN_BLOCK_MINUTES` | Janela das falhas e duração do bloqueio | opcional | `15`, `15` |

**Administrador e área iniciais** (lidas só pelo bootstrap)

| Variável | Para que serve | Em produção | Exemplo / padrão |
|---|---|---|---|
| `ADMIN_EMAIL` | E-mail do primeiro administrador | necessária na 1ª publicação | `voce@empresa.com.br` |
| `ADMIN_INITIAL_PASSWORD` | Senha inicial (10+ caracteres; não pode ser a dos exemplos) | necessária na 1ª publicação; **apague depois** | aleatória |
| `ADMIN_NAME` | Nome do administrador | opcional | `Administrador` |
| `WORKSPACE_NAME` | Nome da primeira área de trabalho | opcional | `ClickLab` |

**Armazenamento e mídia**

| Variável | Para que serve | Em produção | Exemplo / padrão |
|---|---|---|---|
| `STORAGE_DRIVER` | `local` (pasta) ou `s3` | **`s3`** (obrigatório com API e worker separados) | `s3` |
| `STORAGE_LOCAL_DIR` | Pasta do modo `local` | não se aplica | `/data/storage` na imagem |
| `S3_ENDPOINT` | Endereço do serviço S3 | obrigatória fora da AWS | `https://t3.storageapi.dev` |
| `S3_REGION` | Região | conforme o provedor | `auto` |
| `S3_BUCKET` | Nome do bucket | **obrigatória** | (referência ao bucket) |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Credenciais | **obrigatórias** | (referência ao bucket) |
| `S3_FORCE_PATH_STYLE` | `true` para MinIO e serviços com o bucket no caminho | conforme o provedor | `false` |
| `MEDIA_MAX_BYTES` | Tamanho máximo de um vídeo | opcional | `1073741824` (1 GiB) |
| `MEDIA_PART_BYTES` | Tamanho de cada parte do envio (5 a 64 MiB) | opcional | `8388608` (8 MiB) |
| `MEDIA_RATIO_TOLERANCE_PERCENT` | Tolerância da proporção 9:16 | opcional | `2` |
| `MEDIA_UPLOAD_TTL_HOURS` | Envio não concluído neste prazo é descartado | opcional | `24` |
| `MEDIA_MAX_OPEN_UPLOADS` | Envios abertos ao mesmo tempo por área de trabalho | opcional | `30` |
| `FFMPEG_PATH`, `FFPROBE_PATH` | Binários de vídeo | já definidas na imagem | `/usr/bin/ffmpeg`, `/usr/bin/ffprobe` |

**IA e redes**

| Variável | Para que serve | Em produção | Exemplo / padrão |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | Adaptação do texto por rede. Sem chave, o texto-base é copiado | reserva: o normal é gravar em Configurações → Integrações | — |
| `AI_MODEL` | Modelo; vazio = o padrão do código | reserva (idem) | — |
| `AI_EFFORT` | `low`, `medium` ou `high` | opcional | `medium` |
| `AI_TIMEOUT_SECONDS` | Espera máxima pela IA (5 a 300) | opcional | `60` |
| `PROVIDERS_SIMULATION` | Imita as redes. **Proibida em produção** (seção 8) | `false` | `false` |
| `META_APP_ID`, `META_APP_SECRET` | Aplicativo da Meta (Facebook) | reserva: o normal é gravar em Configurações → Integrações | — |
| `META_GRAPH_VERSION` | Versão da Graph API | opcional | `v27.0` |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_LOGIN_CONFIG_ID` | Login do Instagram: ID e chave do aplicativo da Meta e ID da configuração de login | reserva (idem) | — |
| `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET` | TikTok | reserva (idem) | — |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | YouTube | reserva (idem) | — |

**Worker**

| Variável | Para que serve | Em produção | Exemplo / padrão |
|---|---|---|---|
| `SCHEDULER_INTERVAL_SECONDS` | De quanto em quanto tempo as entregas vencidas vão para a fila | opcional | `5` |
| `PUBLISH_CONCURRENCY` | Entregas ao mesmo tempo em cada fila de publicação | opcional | `4` |
| `PUBLISH_MAX_ATTEMPTS` | Tentativas por entrega em falhas passageiras | opcional | `5` |
| `YOUTUBE_DAILY_UPLOAD_CAP` | Envios por dia de todo o projeto no YouTube. Só aumente depois que o Google ampliar a cota | opcional | `100` |
| `METRICS_ENABLED` | Liga a coleta de métricas | opcional | `true` |
| `METRICS_COLLECT_DAYS` | Por quantos dias depois de publicada a entrega tem os números coletados | opcional | `30` |
| `METRICS_CONCURRENCY` | Coletas de métricas ao mesmo tempo | opcional | `4` |
| `TOKEN_REFRESH_AHEAD_HOURS` | Renova tokens que vencem dentro desta janela | opcional | `24` |
| `TOKEN_REFRESH_SCAN_SECONDS` | Intervalo da busca por tokens perto de vencer | opcional | `300` |

Com `APP_ENV=production` a API **se recusa a subir** se: faltar `TRUST_PROXY` (na `api`); `APP_SECRET` for curto ou de
exemplo; `TOKEN_ENCRYPTION_KEYS` contiver a chave de desenvolvimento; `COOKIE_SECURE` não for `true`; `APP_URL` não
for `https`; `PROVIDERS_SIMULATION` for `true`; `STORAGE_DRIVER` for `local` com API e worker separados;
`ADMIN_INITIAL_PASSWORD` for a de exemplo. A mensagem `Configuração inválida: …` nos logs diz qual.

### 5.2 Serviço `web` (Caddy)

| Variável | Para que serve | No Railway | Padrão |
|---|---|---|---|
| `PORT` | Porta do Caddy | `8080` | `8080` |
| `API_HOST`, `API_PORT` | Onde está a API na rede interna | `${{api.RAILWAY_PRIVATE_DOMAIN}}`, `3433` | `api`, `3433` |
| `TRUSTED_PROXIES` | De quais endereços o Caddy aceita o IP do cliente informado por cabeçalho | `0.0.0.0/0 ::/0` (a conferir, 4.8) | vazio = nenhum |
| `CLIENT_IP_HEADERS` | Cabeçalho em que o proxy confiável informa o IP | não definir | `X-Real-IP` |
| `API_MAX_BODY` | Maior corpo aceito em `/api/*` em geral | não definir | `3MB` |
| `API_MAX_UPLOAD_PART` | Maior parte de vídeo aceita quando o envio passa pela API | não definir | `65MB` |
| `API_RESPONSE_TIMEOUT` | Espera máxima pelo início da resposta da API | não definir | `330s` |
| `CSP_STORAGE_ORIGINS` | Origens do armazenamento liberadas na política de conteúdo (envio direto e reprodução) | opcional (seção 6) | `https:` |

O Caddy: devolve o `index.html` para as rotas do app; dá cache longo só a `/assets/*` (arquivos com hash) e manda
revalidar o resto; envia os cabeçalhos de segurança; mantém o tempo real sem buffer e sem limite de tempo; e tira do
log o código e o `state` do login das redes, o token CSRF, os cookies e o endereço assinado do vídeo.

## 6. Armazenamento S3

**Por que é obrigatório em produção**

- API e worker são serviços separados e precisam enxergar os mesmos arquivos. A API se recusa a subir com
  `STORAGE_DRIVER=local` nesse arranjo.
- **Instagram:** a rede *busca* o vídeo em um endereço público. O Octopus entrega um endereço assinado e temporário
  (1 hora) do bucket. Com armazenamento local a entrega falha com a explicação. Detalhes em `docs/integracoes.md` §1.2.

**Armazenamento gratuito e retenção (decisão de 22/12/2026).** O `.railway/railway.ts` define
`STORAGE_QUOTA_BYTES=10000000000` (10 GB, o teto dos planos gratuitos do Backblaze B2 e do Cloudflare R2). Os vídeos
ficam guardados até o uso passar de 90% do teto; aí o worker remove o **arquivo** dos mais antigos cujas publicações
já terminaram, até voltar a 75% (`STORAGE_PURGE_*`). Histórico, miniatura e números continuam; o vídeo removido não
pode ser reproduzido nem reutilizado. O uso aparece para o Admin em Configurações → Integrações.

| Provedor | Gratuito | Observações (documentação lida; **nenhum foi usado de verdade ainda**) |
|---|---|---|
| Backblaze B2 | 10 GB; saída gratuita até 3 vezes o armazenado | Cadastro sem cartão, segundo o site. `S3_ENDPOINT=https://s3.<região>.backblazeb2.com`, `S3_REGION=<região>` |
| Cloudflare R2 | 10 GB; saída gratuita | Exige forma de pagamento cadastrada para ativar. `S3_ENDPOINT=https://<conta>.r2.cloudflarestorage.com`, `S3_REGION=auto` |
| Bucket do Railway | não (cobrado por uso) | Crie no painel e copie as credenciais para as variáveis compartilhadas |

**CORS automático.** Ao subir, a API confere o CORS do bucket e acrescenta a regra do Octopus (origem `APP_URL`,
métodos `PUT`, `GET` e `HEAD`). Se o provedor recusar, o log da API traz um aviso com a regra para criar à mão — o
comando abaixo continua valendo como plano B. Olhe o log da API na primeira subida.

**Bucket privado, endereços assinados.** Nada no bucket é público. O navegador envia cada parte do vídeo direto
para o bucket por um endereço assinado (o vídeo não passa pela API), e assiste ao vídeo por outro endereço assinado.

**Bucket do Railway** (criado pelo `.railway/railway.ts` como `videos`, região `iad`; a região não pode ser trocada
depois). Segundo a documentação oficial: é sempre privado; aceita endereços assinados e envio em partes; expõe as
variáveis `ENDPOINT` (`https://t3.storageapi.dev`), `REGION` (`auto`), `BUCKET`, `ACCESS_KEY_ID` e
`SECRET_ACCESS_KEY`; usa o nome do bucket no subdomínio (`S3_FORCE_PATH_STYLE=false`; a aba *Credentials* do bucket
diz qual estilo vale). **Não** oferece cópia de segurança automática, versões de objeto nem regras de ciclo de vida.

**CORS — obrigatório.** Sem ele o navegador bloqueia o envio das partes. Rode uma vez, com as credenciais da aba
*Credentials* do bucket e o endereço do sistema:

```bash
AWS_ACCESS_KEY_ID=<ACCESS_KEY_ID> AWS_SECRET_ACCESS_KEY=<SECRET_ACCESS_KEY> \
  aws s3api put-bucket-cors \
  --bucket <BUCKET> \
  --endpoint-url https://t3.storageapi.dev \
  --cors-configuration '{
    "CORSRules": [
      {
        "AllowedOrigins": ["https://octopus.seudominio.com.br"],
        "AllowedMethods": ["PUT"],
        "AllowedHeaders": ["*"],
        "MaxAgeSeconds": 3000
      }
    ]
  }'
```

`AllowedOrigins` é exatamente a `APP_URL`. Só `PUT`: é o único pedido que o navegador faz direto ao bucket com
verificação de origem (a conferência das partes é feita pela API). Mudou o domínio? Rode de novo.

**Envios incompletos (segunda barreira).** O Octopus já descarta o envio que não é concluído em
`MEDIA_UPLOAD_TTL_HOURS` (24 h; rotina `media.uploads.cleanup` do worker) e limita os envios abertos por área
(`MEDIA_MAX_OPEN_UPLOADS`). Como segunda barreira, configure no bucket uma
regra de ciclo de vida que **aborte envios em partes incompletos** depois de alguns dias — mais que o prazo da API
(3 dias com o padrão; 8 se você subir `MEDIA_UPLOAD_TTL_HOURS` ao máximo de 7 dias). Partes de um envio abandonado
ocupam espaço e são cobradas sem aparecer na listagem de arquivos.

```bash
aws s3api put-bucket-lifecycle-configuration --bucket <BUCKET> --endpoint-url <ENDPOINT> \
  --lifecycle-configuration '{"Rules":[{"ID":"abortar-envios-incompletos","Status":"Enabled","Filter":{"Prefix":""},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":3}}]}'
```

No **bucket do Railway** a documentação diz que regras de ciclo de vida ainda não são aceitas: lá, por enquanto, a
limpeza da API é a única barreira (**a conferir** se o comando acima passa a ser aceito). Se essa segunda barreira
for importante para você, use um provedor que a ofereça (Cloudflare R2, AWS S3): troque as cinco variáveis `S3_*`
de `api` e `worker` e aplique o mesmo CORS lá.

**Política de conteúdo (opcional).** Por padrão o front permite conexões de envio e de vídeo com qualquer endereço
`https`. Para restringir ao bucket, defina `CSP_STORAGE_ORIGINS` no `web` com a origem que aparece no pedido `PUT`
das partes (aba Rede do navegador), por exemplo `https://<bucket>.t3.storageapi.dev`. Valor errado bloqueia o envio.

**Cópia de segurança dos vídeos.** Não há automática no bucket do Railway (um bucket apagado pode ser restaurado
por 52 horas). Os vídeos podem ser enviados de novo, mas as publicações agendadas dependem deles.

## 7. Endereços de retorno do login das redes

Cadastre em cada aplicativo, trocando pelo seu domínio (o mesmo de `APP_URL`). A tela Configurações → Integrações
mostra o endereço pronto de cada rede, com um botão para copiar:

| Rede | Endereço de retorno | Onde cadastrar (detalhes em `docs/integracoes.md`) |
|---|---|---|
| Facebook | `https://<domínio>/api/v1/oauth/facebook/callback` | Aplicativo da Meta, Facebook Login — §2.1 |
| Instagram | `https://<domínio>/api/v1/oauth/instagram/callback` | Aplicativo da Meta, API do Instagram com login unificado — §1.1 |
| TikTok | `https://<domínio>/api/v1/oauth/tiktok/callback` | TikTok for Developers, Login Kit — §3.1 |
| YouTube | `https://<domínio>/api/v1/oauth/youtube/callback` | Google Cloud, cliente OAuth "aplicação web" — §4.1 |

**Aviso do TikTok (webhook).** No aplicativo do TikTok, cadastre também o endereço de avisos
`https://<domínio>/api/v1/webhooks/tiktok`: é por ele que o Octopus fica sabendo, na hora, que o rascunho virou post
público. A assinatura de cada aviso é conferida com o segredo do aplicativo gravado em Configurações → Integrações.

**Páginas públicas para os formulários das plataformas:** `https://<domínio>/privacidade`,
`https://<domínio>/termos` e `https://<domínio>/exclusao-de-dados`.

**Permissões de comentários** a pedir nos aplicativos: `instagram_manage_comments` (Instagram),
`pages_read_user_content` (Facebook) e `https://www.googleapis.com/auth/youtube.force-ssl` (YouTube). Contas
conectadas antes disso precisam reconectar para usar a aba Comentários.

O que cada rede exige além disso (verificação de domínio, política de privacidade, revisão do aplicativo, contas
profissionais) está na seção 5 de `docs/integracoes.md`. O endereço precisa bater caractere por caractere com o que
o sistema monta a partir de `APP_URL`.

## 8. Simulação: proibida em produção

`PROVIDERS_SIMULATION=true` imita o login e a publicação das quatro redes. Serve para demonstração e testes. Com
`APP_ENV=production` a API **não sobe** com ela ligada. Na pilha local ela vem ligada; a tela avisa.

## 9. Atualizar e reverter

- **Atualizar:** envie o código para o ramo publicado. O Railway reconstrói só os serviços cujos arquivos mudaram.
  Na `api`, as migrations rodam na pré-publicação, antes da troca de versão.
- **Migrations compatíveis com a versão anterior.** Enquanto a pré-publicação roda, a versão antiga continua
  atendendo, e o `worker` é publicado em paralelo (pode subir antes ou depois da migration). Faça em etapas:
  primeiro acrescente (coluna/tabela nova), publique o código que usa, e só depois remova o que ficou velho.
- **Reverter:** serviço → Deployments → *Rollback*. Reverter o código **não desfaz migrations**: para voltar o
  banco, restaure uma cópia (seção 10) ou publique uma migration corretiva.
- Nunca rode `prisma migrate dev` nem `migrate reset` contra produção; só `octopus migrate` (`migrate deploy`).
- Mudou `.railway/railway.ts`? `railway config plan`, leia, `railway config apply`.
- Na pilha local: `./scripts/stack.sh build && ./scripts/stack.sh up` (o preparo aplica as migrations novas).

## 10. Cópia de segurança

- **Banco:** no serviço `Postgres`, aba **Backups**, ligue os agendamentos e faça uma cópia manual antes de mudanças
  arriscadas. Segundo a documentação oficial (*Volumes → Backups*): diária (guardada por 6 dias), semanal (27 dias)
  e mensal (89 dias); dá para ligar mais de uma; a cópia manual é limitada a 50% do tamanho do volume. Restaurar
  monta um volume novo no lugar do original (que é mantido, desmontado), fica como mudança pendente até você
  publicar, e só vale dentro do mesmo projeto e ambiente. **A conferir** no painel se o seu plano inclui as cópias.
- **Cópia fora do Railway** (recomendada, porque a cópia acima mora no mesmo projeto):
  `pg_dump "<endereço público do banco>" -Fc -f octopus-AAAA-MM-DD.dump`. **A conferir** no painel do `Postgres` como
  ligar o acesso público e qual é o endereço; desligue depois de usar.
- **Teste a restauração** em outro ambiente pelo menos uma vez. Cópia nunca restaurada não é cópia.
- **A chave de cifra faz parte da cópia.** Os tokens das redes estão cifrados no banco: sem a
  `TOKEN_ENCRYPTION_KEYS` da época, o banco restaurado não publica até as contas serem reconectadas. Ela fica no
  cofre de senhas, não junto do banco.
- **Vídeos:** seção 6.
- **Filas:** não precisam de cópia. O que está agendado mora no banco; a fila é só o transporte.
- Pilha local: `docker exec octopus-stack-db pg_dump -U octopus -Fc octopus > octopus.dump`.

## 11. O que observar

| O quê | Como | Normal |
|---|---|---|
| Front | `GET /healthz` | `ok` |
| API e dependências | `GET /api/v1/health/ready` | `status: ok`; `503` com a dependência `down` se banco, Redis ou RabbitMQ caírem |
| Worker | saúde do serviço no painel; logs com `Worker no ar` e `Consumidores iniciados` | saudável |
| Filas | `rabbitmqctl -q list_queues name messages consumers` dentro do serviço `rabbitmq` | mensagens perto de zero; consumidores ≥ 1 |
| **Filas mortas** | as filas terminadas em `.morta` | **sempre zero** |
| Erros | logs de `api` e `worker` (JSON; nível 50 = erro) | sem repetição |
| Contas | aba Conexões | nenhuma "expirada" |

- **Filas** (com o prefixo `octopus.`): `publicar.instagram`, `publicar.facebook`, `publicar.tiktok`,
  `publicar.youtube`, `midia.processar`, `metricas.coletar`, `tokens.renovar` — cada uma com a sua `.morta`.
- **Fila morta com mensagem** = algo falhou sem tratamento. Nada é descartado em silêncio: a mensagem fica lá para
  análise. Olhe os logs do worker no mesmo horário antes de mexer.
- **Fila crescendo com consumidor zero** = worker fora do ar ou sem conexão com o RabbitMQ.
- **Entrega "aguardando liberação"** não é erro: a rede atingiu o limite do dia para aquele perfil e a entrega volta
  sozinha.
- Na pilha local: `docker exec octopus-stack-rabbit rabbitmqctl -q list_queues name messages consumers`. No Railway,
  pela CLI: `railway ssh -s rabbitmq -- rabbitmqctl -q list_queues name messages consumers` (sintaxe da documentação
  oficial; **a conferir**, não foi executado nesta entrega). O painel do RabbitMQ (porta 15672) não é exposto.
- O Railway confere a saúde só no início de cada publicação, não continuamente. Para ser avisado de queda, use um
  monitor externo em `https://<domínio>/api/v1/health/ready`.
- Os logs não trazem tokens, senhas nem cookies.
- **Escala:** a API aceita mais de uma réplica (a sessão fica no banco e o tempo real passa pelo Redis). O worker
  também (o agendador usa travas no Redis). Comece com uma de cada.

## 12. Problemas comuns

| Sintoma | Causa provável | O que fazer |
|---|---|---|
| `Configuração inválida: APP_ENV: obrigatória…` | Faltou `APP_ENV` em um serviço ou comando | `APP_ENV=production` na `api` e no `worker` |
| `Configuração inválida: TRUST_PROXY: obrigatória…` | Faltou na `api` | `TRUST_PROXY=1` (4.8) |
| `Configuração inválida: … em produção …` | Regra de segurança | Corrija a variável citada (fim da 5.1) |
| Publicação da `api` para na pré-publicação | Migration falhou, ou banco inalcançável | Logs da pré-publicação; confira `DATABASE_URL` |
| Pré-publicação falha com `ADMIN_INITIAL_PASSWORD recusada pela política de senhas` | Senha inicial fraca | Use uma senha aleatória (4.3) e publique de novo |
| Ninguém consegue entrar depois da 1ª publicação | Bootstrap rodou sem `ADMIN_EMAIL`/`ADMIN_INITIAL_PASSWORD` (log: `falta definir …`) | Defina as duas na `api` e publique de novo |
| Tela abre, `/api` responde 502 ou 503 | `api` fora do ar, ou o `web` subiu antes de a rede interna da `api` existir | Veja a saúde da `api`; publique o `web` de novo |
| Entra e logo dá "Requisição recusada por segurança" | `APP_URL` diferente do endereço aberto | Ajuste `APP_URL` (https, sem barra) e publique `api` e `worker` |
| Login "cai" sozinho em produção | `COOKIE_SECURE` ou `APP_URL` errados | `true` e `https://…` |
| Todo mundo bloqueado no login ao mesmo tempo | A API vê o mesmo IP para todos | `TRUST_PROXY=1` na `api` e `TRUSTED_PROXIES` no `web` (4.8) |
| Envio do vídeo falha no navegador com erro de CORS | Bucket sem CORS, ou com outro domínio | Seção 6 |
| Envio falha sem erro de CORS, só em produção | `CSP_STORAGE_ORIGINS` restrito ao endereço errado | Apague a variável ou corrija |
| Instagram: "exige o armazenamento S3" | `STORAGE_DRIVER=local` | Seção 6 |
| Rede aparece como "não configurada" | Faltam as credenciais do aplicativo | Variáveis compartilhadas (4.3) |
| Login da rede volta com erro de endereço | Endereço de retorno não cadastrado ou diferente | Seção 7 |
| Vídeo fica sem miniatura | Worker parado ou sem acesso ao armazenamento | Saúde e logs do `worker`; fila `midia.processar` |
| Publicações não saem da fila | Worker parado, ou RabbitMQ fora | Seção 11 |
| Worker lê tokens com erro de cifra | `TOKEN_ENCRYPTION_KEYS` diferente entre `api` e `worker` | Use a variável compartilhada nos dois |
| Tempo real "pisca" a cada 15 minutos | Limite da borda do Railway | Normal (4.8) |
| Build não acha `packages/shared` | Raiz do serviço diferente de `/` | Raiz `/` e o caminho do Dockerfile da tabela 4.2 |
| Pilha local: `required variable … is missing a value` | Compose sem o arquivo de variáveis | Use `./scripts/stack.sh` |
| Pilha local: porta ocupada | Outra coisa usa a 8473 | `WEB_PORT=<outra> ./scripts/stack.sh up` |

## 13. Pontos a conferir

O que depende de uma conta do Railway e não pôde ser conferido nesta entrega:

1. **O `.railway/railway.ts` nunca foi aplicado.** Passou na checagem de tipos e na avaliação local; o primeiro
   `railway config plan` é a conferência real. Em especial:
   - a variável `AMQP_URL` do `rabbitmq`, escrita como texto com `${{ … }}` — plano B na 4.4;
   - `ref(bucket, 'BUCKET' | 'ENDPOINT' | …)` para as variáveis `S3_*` — plano B: criar as cinco à mão em `api` e
     `worker`, com os valores (ou as referências) da aba *Credentials* do bucket;
   - `preserve()` em variável que ainda não existe.
2. **RabbitMQ no Railway:** persistência das filas entre publicações (4.4).
3. **Verificação de saúde no `worker`** (serviço sem domínio público): se o Railway recusar, tire o caminho de saúde
   do worker; ele continua funcionando.
4. **Como o Railway executa o comando de pré-publicação** (por shell ou direto): `octopus prepare` foi escrito para
   funcionar nos dois casos, mas só a primeira publicação confirma.
5. **IP do cliente:** endereços da borda e se ela sobrescreve `X-Real-IP` (4.8).
6. **HTTP/2 no endereço do bucket** (4.8).
7. **Regra de ciclo de vida no bucket do Railway** (seção 6).
8. **Cópias do banco** (se o plano inclui; como ligar o acesso público para o `pg_dump`) e o acesso ao contêiner do
   RabbitMQ por `railway ssh` (seções 10 e 11).
9. **CORS no bucket do Railway:** o comando é o da documentação oficial, adaptado para `PUT`; confira enviando um
   vídeo de verdade pelo navegador.
10. **Envio direto ao S3 de ponta a ponta:** a pilha conferida usa armazenamento local (as partes passam pela API).
    O caminho com S3 (partes direto no bucket, miniatura, publicação no Instagram por endereço assinado) só é
    conferido de verdade com um bucket real.
11. **Nomes de itens do painel** (Custom Domain e porta de destino, Rollback, Shared Variables): descritos como
    estavam na documentação consultada; o painel pode ter mudado de lugar ou de nome.
