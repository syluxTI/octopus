# Octopus — guia de trabalho

Plataforma web que publica o mesmo vídeo vertical em vários perfis de Instagram, TikTok, Facebook, YouTube e
YouTube Shorts com um clique, e acompanha os resultados. Monorepo npm workspaces (ESM, TypeScript 6):

| Pacote | O que é |
|---|---|
| `packages/shared` (`@octopus/shared`) | **Contrato**: schemas Zod 4, tipos, enums, rótulos pt-BR, regras das redes, tempo em Brasília. Fonte única para API, worker e web. |
| `apps/api` (`@octopus/api`) | NestJS 12 + Prisma 7 + PostgreSQL 18 + Redis + RabbitMQ. Um código, dois papéis (`PROCESS_ROLE=api\|worker\|all`). Rotas em `/api/v1`. |
| `apps/web` (`@octopus/web`) | React 19 + Vite 8 + Tailwind 4. Cinco abas: Dashboard, Publicar, Conexões, Biblioteca, Configurações. |

## Leia antes de alterar

- `docs/PLANEJAMENTO.md` — escopo, decisões (§2), arquitetura (§4), modelo de dados (§5), design system (§8), ondas (§10).
- `docs/integracoes.md` — APIs oficiais de cada rede (fluxos, limites, tokens, métricas), com as fontes.
- `docs/anexos/design-system.pdf` — guia visual de origem (use a ferramenta Read; são 6 páginas).
- `packages/shared/src/contracts/*.ts` — rotas (no comentário de cabeçalho), requisições e respostas.
- `apps/api/prisma/schema.prisma` — banco.
- Referência de padrões (NestJS 12, Prisma 7, sessão/CSRF, testes com banco por arquivo, design system em Tailwind 4):
  o projeto irmão em `/sistemas/credencador` (`apps/api/src`, `apps/api/test/helpers`, `apps/web/src`). Consulte
  para ver **como** fazer com estas versões; não copie regras de negócio nem identidade visual de lá.

## Regras

1. **Contrato primeiro.** Rotas, corpos e respostas são exatamente os de `packages/shared`. O contrato, o
   `schema.prisma`, as migrations e `apps/api/src/config/env.ts` pertencem à coordenação: se faltar campo, rota ou
   variável, implemente o possível e relate em "PENDÊNCIAS DE CONTRATO" no relatório final — não altere esses arquivos.
2. **Dono de arquivo.** Altere apenas os diretórios que lhe foram atribuídos. Precisa de algo em código de outro
   dono? Relate; não edite.
3. **Idioma.** Identificadores em inglês; textos de interface, mensagens de erro e comentários em pt-BR.
4. **Segurança não é opcional:** toda rota autenticada declara `@Roles(...)`; toda consulta filtra pela área de
   trabalho ativa (`workspaceId`); toda resposta passa pelo schema de saída; tokens das redes só cifrados no banco
   e nunca em resposta, log ou auditoria; eventos relevantes vão para a auditoria.
5. **Nada fingido.** Sem dados fictícios fixos no lugar do backend, sem botão sem ação. O provedor de simulação
   (`PROVIDERS_SIMULATION`) é o único lugar onde se imita uma rede, e ele é recusado em produção.
6. **APIs das redes: só as oficiais**, conforme `docs/integracoes.md`. Não confie na memória para endpoints,
   limites e nomes de campos — confira lá; se faltar, relate.
7. **Bibliotecas: confira a API instalada.** Várias dependências estão em versões novas (amqplib 2, ioredis 6,
   NestJS 12, Prisma 7, React Router 8, Zod 4, Vite 8, Tailwind 4). Antes de usar, leia as tipagens em
   `node_modules/<pacote>` em vez de supor a assinatura.
8. **Testes junto com o código.** Cada módulo/tela entrega seus testes e eles passam antes de você encerrar.
9. **Sem commits, sem `git` além de leitura, sem documentos novos.** Não crie arquivos `.md` (exceto se pedido).
10. **Economia de tokens:** leia só o necessário (grep/trechos), não repita execuções completas de testes sem
    necessidade, relatório final curto (o que entregou, o que ficou pendente, pendências de contrato).
11. **Registre marcos** curtos em pt-BR para o painel: `./scripts/progresso.sh log "<seu-nome>" "<mensagem>"`
    ao começar cada parte relevante e ao terminar (3 a 8 registros no total; o usuário acompanha ao vivo).

## Comandos

```bash
./scripts/npm-install.sh [<pacote> -w <workspace>]   # NUNCA rode "npm install" direto (lockfile único, vários agentes)
./scripts/heavy.sh <comando>                         # prefixe tsc, vitest, vite build, nest build, docker build
npm run build:shared                                 # após mudar packages/shared (a API consome dist/)
./scripts/heavy.sh npm run typecheck -w @octopus/api
./scripts/heavy.sh npm test -w @octopus/api -- <caminho-do-teste>
./scripts/heavy.sh npm run typecheck -w @octopus/web
./scripts/heavy.sh npm test -w @octopus/web -- <caminho-do-teste>
./scripts/dev.sh --infra                             # PostgreSQL, Redis e RabbitMQ locais (contêineres polvo-dev-*)
./scripts/compose.sh <args>                          # docker compose (a máquina não tem o plugin)
./scripts/progresso.sh log "<rótulo>" "<mensagem>"   # marcos para o painel
```

## Ambiente de desenvolvimento

- Infra local (já no ar): PostgreSQL `127.0.0.1:5463` (usuário/senha/banco `polvo`), Redis `127.0.0.1:6399`,
  RabbitMQ `127.0.0.1:5682` (painel `http://127.0.0.1:15682`, `polvo`/`polvo`).
- `./scripts/dev.sh` aplica migrations, roda o bootstrap e inicia API+worker (porta 3433, um processo) e o front (5273).
- Testes da API: cada ARQUIVO de teste cria o próprio banco a partir de um banco-modelo (`test/global-setup.ts`,
  `test/helpers/db.ts`). Testes que usam Redis ou RabbitMQ usam um prefixo único por arquivo (`REDIS_PREFIX`,
  `AMQP_PREFIX`) e apagam o que criaram.
- Para subir servidores em testes use portas altas aleatórias e encerre o que iniciar. As portas 3433 e 5273 são do
  ambiente de desenvolvimento do usuário: não suba nada nelas.
- Particularidades da máquina ficam em `CLAUDE.local.md`, fora do git.
