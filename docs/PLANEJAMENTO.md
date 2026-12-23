# Octopus — Planejamento do projeto

Versão 3 · 02/12/2026 (revista depois da conferência das APIs oficiais, em [`docs/integracoes.md`](integracoes.md); a situação ao fim da Onda 5 está na [seção 16](#16-situação-em-02122026)) · baseado no documento de requisitos do Gestor ClickLab, nas notas de arquitetura do arquivo `plan` e no guia de design system em `docs/anexos/design-system.pdf`.

## 1. Resumo

O Octopus é uma plataforma web que recebe um vídeo vertical já editado e um texto-base, adapta o texto para cada rede com IA e publica o vídeo, com um clique, em todos os perfis selecionados de Instagram, TikTok, Facebook, YouTube e YouTube Shorts. Depois acompanha cada publicação e mostra os resultados em um painel.

O desenvolvimento é feito em **ondas**. Em cada onda, vários agentes trabalham em paralelo, cada um dono de um conjunto de pastas, sobre contratos definidos antes pela coordenação. O andamento aparece em `./scripts/acompanhar.sh`.

O código das ondas 0 a 5 (sistema completo rodando localmente e pronto para o Railway) é trabalho de horas. **O que define a data de entrada em produção não é o código, são os aplicativos nas plataformas**, e a situação de cada uma é diferente:

- **Meta (Facebook e Instagram) e YouTube**: dá para operar com as contas da própria empresa sem passar por revisão. A revisão só é necessária para atender contas de terceiros (Meta) ou para sair do modo de teste e aumentar a cota (Google).
- **TikTok é o ponto de atenção**: sem auditoria aprovada, todo post sai privado; e as diretrizes da auditoria listam como não aceitável a ferramenta que só publica nas contas do próprio dono ou do próprio time. Ver o primeiro risco da [seção 13](#13-riscos) e a pergunta P7.

As providências que dependem de você estão na [seção 12](#12-o-que-depende-de-você) e convém começá-las já.

## 2. Decisões e premissas

Estas são as escolhas que fiz onde o material de entrada era ambíguo ou contraditório. Qualquer uma pode ser revista; as três primeiras são as que mais custam para mudar depois.

| # | Tema | Decisão | Motivo |
|---|---|---|---|
| D1 | "Back: Nuxt" | O backend é **NestJS 12**. | Nuxt é um framework Vue e não se combina com um front em React. Seus outros projetos com esta mesma lista (React, Prisma, Postgres, Docker/Railway) usam NestJS, inclusive o projeto de onde veio o `acompanhar.sh`. Tratei como troca de nome. **Confirmada por você em 03/12/2026.** |
| D2 | Perfis "Admin e Cliente" x "um administrador" | Há dois perfis de acesso e os dados são separados por **área de trabalho** (workspace). O Admin gerencia usuários e enxerga todas as áreas; o Cliente só enxerga a própria. | As notas pedem os dois perfis; o documento do gestor descreve um único administrador. Com áreas de trabalho, os dois cenários funcionam: hoje uma área só (a do ClickLab), amanhã uma por cliente. |
| D3 | "Converter para o formato de cada plataforma" x "edição de vídeo fora do escopo" | O Octopus **não edita** o vídeo. Ele valida o arquivo contra as regras técnicas de cada destino (proporção, duração, tamanho, codec) e publica no formato certo (Reels, Shorts, vídeo). A conversão que existe é a do **texto**: legenda, título e hashtags por rede. | Concilia os dois documentos. Transcodificação automática (por exemplo HEVC para H.264) só entra se a conferência das APIs mostrar que alguma rede recusa formatos comuns de celular. |
| D4 | YouTube e YouTube Shorts no mesmo canal | **Substituída pela D16 em 22/12/2026.** Texto original: São dois destinos na tela, como pede o requisito. Quando os dois forem marcados para o mesmo canal e o vídeo for curto o bastante para o YouTube classificá-lo como Short, o Octopus faz **um único envio** e marca o outro destino como "atendido pelo Short". | O YouTube classifica sozinho vídeos verticais curtos como Shorts; não existe opção de API para forçar "vídeo comum". Enviar o mesmo arquivo duas vezes ao mesmo canal criaria dois Shorts idênticos. Ver pergunta P1. |
| D5 | Armazenamento dos vídeos | Armazenamento de objetos compatível com S3 em produção; pasta local em desenvolvimento. O navegador envia o arquivo em partes. | No Railway um volume pertence a um único serviço, e a API e o worker precisam do mesmo arquivo. O envio em partes aguenta vídeos grandes e conexões instáveis. |
| D6 | Agendamento | O banco é a fonte da verdade: um agendador no worker verifica a cada poucos segundos o que venceu e coloca na fila. | O RabbitMQ não tem atraso nativo de mensagens. O mesmo mecanismo resolve "publicar agora", agendar, tentar de novo e esperar a liberação de um limite da plataforma (RNF-04). |
| D7 | API e worker | Um único código NestJS com dois papéis de execução (`api` e `worker`), publicados como dois serviços. Em desenvolvimento, um processo faz os dois. | Evita duplicar o modelo de dados e as regras; permite escalar o worker separadamente. |
| D8 | Texto por IA | Claude (Anthropic) pelo SDK oficial. Uma chamada por vídeo devolve o texto de todas as redes escolhidas. O modelo é configurável por variável de ambiente. | Sem a chave configurada, o sistema continua funcionando: copia o texto-base para cada rede e avisa que a adaptação automática está desligada. |
| D9 | Resposta automática a comentários | Fica na **Onda 6, opcional**, depois do sistema principal. | As notas dizem "podemos incluir"; o documento do gestor não cita. Exige permissões extras nas plataformas. Instagram, Facebook e YouTube permitem ler e responder comentários pela API; o TikTok não. |
| D10 | Testar sem credenciais reais | Existe um **provedor de simulação**, só para desenvolvimento e testes, que imita o login e a publicação das redes. Ele é recusado em produção. | Permite navegar pelo sistema inteiro e rodar testes de ponta a ponta antes de os aplicativos serem aprovados. Os adaptadores reais são escritos contra as APIs oficiais desde o início. |
| D11 | Fuso horário | Datas gravadas em UTC; tudo que o usuário vê e agenda é em horário de Brasília (`America/Sao_Paulo`). | RNF-05. |
| D12 | Login do Instagram | O Instagram é conectado pelo **login unificado da Meta** (Unified Login), em uma conexão separada da do Facebook. *Mudou em 23/12/2026: a Meta não oferece mais o login próprio do Instagram a aplicativos novos.* O vídeo é entregue ao Instagram por um endereço temporário do armazenamento. | É o que casa com o bloco (uma conexão de Instagram independente da conta de Facebook) e não exige Página vinculada. Consequência: publicar de verdade no Instagram exige o armazenamento S3 da decisão D5, porque o Octopus publica no Instagram por URL pública, que a rede busca. Com a pasta local de desenvolvimento só o modo de simulação publica no Instagram. |
| D13 | Opções do TikTok | Privacidade, comentários, dueto, stitch e a declaração de conteúdo comercial são escolhidos **por conta do TikTok**, na hora de publicar, sem nada pré-marcado. | Exigência das regras de auditoria do TikTok: mostrar o apelido de cada conta, oferecer só as privacidades que ela aceita e deixar as interações desmarcadas. Em um lote com várias contas há o atalho "aplicar a todas", mas a escolha é sempre do usuário. |
| D14 | Chaves dos aplicativos das redes e da IA | O **Admin grava as chaves pela tela**, em Configurações → Integrações: aplicativo do Facebook, do Instagram, do TikTok, cliente OAuth do Google (YouTube) e chave da Anthropic (com o modelo). Ficam cifradas no banco, nunca voltam a ser exibidas e passam a valer sem reiniciar o servidor. As variáveis de ambiente continuam aceitas como reserva. | Pedido seu em 03/12/2026. Banco, fila, cache e armazenamento S3 continuam configurados no servidor: são infraestrutura, e trocá-los com o sistema no ar deixaria vídeos e filas para trás. |
| D15 | TikTok só com as contas da equipe | O vídeo vai ao TikTok como **rascunho na caixa de entrada** da conta (escopo `video.upload`). A pessoa abre a notificação no aplicativo do TikTok e conclui o post lá, escolhendo privacidade e interações. O Octopus gera a legenda sugerida, que a tela oferece para copiar, e acompanha o rascunho: quando o post fica público, a entrega passa a "Publicado", com link e métricas. | Sua escolha em 03/12/2026 (P7). Com uso só pela equipe, a auditoria do TikTok para posts públicos tende a ser negada. Limite: 5 rascunhos pendentes por conta em 24 horas. As contas do TikTok já conectadas precisam ser reconectadas para autorizar o envio de rascunhos.

**Decisões de 22/12/2026** (respostas às perguntas da seção 15):

| # | Tema | Decisão |
|---|---|---|
| D16 | YouTube e Shorts no mesmo canal (P1) | **Um envio para cada destino.** Marcados os dois, são dois envios, cada um com o seu texto. O YouTube continua classificando sozinho como Short todo vídeo vertical de até 3 minutos; a tela avisa que, nesse caso, os dois aparecem como Shorts. |
| D17 | Variação e intervalo entre perfis (P2) | As duas opções existem em Publicar, desligadas por padrão: **texto diferente em cada perfil** (a IA reescreve o texto de cada rede para cada perfil) e **intervalo entre perfis da mesma rede** (0 a 120 minutos; redes diferentes continuam em paralelo). |
| D18 | Comentários (P3) | Entram, no modo **sugerir e aprovar**: o Octopus coleta os comentários de Instagram, Facebook e YouTube, a IA sugere a resposta e **nada é publicado sem a aprovação de uma pessoa**. Tom configurável e lista de bloqueio por área. O TikTok não tem API de comentários. |
| D19 | Clientes e contas de terceiros (P4, P9) | O perfil Cliente é usado por clientes externos desde já, e contas de terceiros são conectadas em **todas** as plataformas. Consequência: os aplicativos precisam passar pelas revisões (Meta: revisão do aplicativo e verificação da empresa; Google: verificação do OAuth; TikTok: revisão do aplicativo), e o sistema ganha páginas públicas de Privacidade, Termos e Exclusão de dados. |
| D20 | Armazenamento (P6) | Armazenamento S3 gratuito (10 GB). **Os vídeos ficam guardados até o espaço chegar perto do teto**; aí o worker remove o arquivo dos mais antigos já publicados. Histórico, miniatura e métricas continuam; o vídeo removido não pode ser reutilizado. |
| D21 | Facebook acima de 90 segundos (P8) | Publicado como **vídeo comum da Página**, pelo mesmo destino; até 90 segundos continua saindo como Reel. |
| D22 | Hospedagem | Railway, na conta paga da Sylux. |

D2 continua aguardando a sua confirmação.

## 3. Escopo

**Dentro do escopo**

- As cinco abas do documento de requisitos: Dashboard, Publicar, Conexões, Biblioteca e Configurações (RF-01 a RF-27).
- Perfis Admin e Cliente, com gestão de usuários pelo Admin dentro de Configurações.
- Blocos de conexão: por bloco, 1 conta de Facebook com até 5 fanpages, 1 Instagram, 1 TikTok e 1 canal do YouTube (que atende YouTube e Shorts). Quantos blocos quiser.
- Publicação imediata ou agendada, em fila, em paralelo por perfil, com status por perfil e reenvio só do que falhou.
- Coleta periódica de métricas das publicações e dos perfis para o Dashboard.

**Fora do escopo**

- Edição de vídeo (corte, legenda queimada, redimensionamento criativo).
- Publicação de imagem, carrossel ou stories.
- Automação por navegador ou qualquer integração fora das APIs oficiais (RNF-01).

**Onde cada requisito é entregue**

| Requisitos | Assunto | Onda |
|---|---|---|
| RF-26, RF-27, RNF-07, perfis Admin/Cliente | Login, conta do usuário, usuários | 1 |
| RNF-02 (criptografia), RNF-03 (fila) — infraestrutura | Fila, cache, armazenamento, cofre de tokens | 1 |
| RF-16 a RF-21, RNF-01, RNF-02 (renovação), RN-02 | Conexões e blocos | 2 |
| RF-07 a RF-15, RNF-03, RNF-04, RNF-05, RN-01, RN-03 | Publicar | 3 |
| RF-22 a RF-25 | Biblioteca | 3 (API) e 4 (tela) |
| RF-01 a RF-06 | Dashboard e métricas | 4 |
| RNF-06 | Responsivo no computador e no celular | todas; conferido na 5 |
| Resposta automática a comentários | Opcional | 6 |

## 4. Arquitetura

```mermaid
flowchart LR
  U["Navegador<br/>React + Vite"] -->|HTTPS| W["web<br/>Caddy: páginas + proxy de /api"]
  W --> A["api<br/>NestJS"]
  A --> PG[("PostgreSQL<br/>Prisma")]
  A --> RD[("Redis")]
  A -->|mensagens| MQ[["RabbitMQ"]]
  MQ --> WK["worker<br/>NestJS, sem HTTP"]
  WK --> PG
  WK --> RD
  A --> ST[("Vídeos<br/>S3 compatível")]
  WK --> ST
  WK -->|APIs oficiais| IG["Instagram"]
  WK --> FB["Facebook"]
  WK --> TT["TikTok"]
  WK --> YT["YouTube / Shorts"]
  A -->|texto por rede| AI["Claude"]
```

| Camada | Tecnologia | Papel |
|---|---|---|
| Front | React 19, Vite 8, Tailwind 4, React Router, TanStack Query | As cinco abas, responsivas, só com componentes do design system. |
| Contrato | `packages/shared` com Zod 4 | Fonte única de rotas, formatos de requisição e resposta, enums e regras de cada rede. API e front importam daqui. |
| Back | NestJS 12, papéis `api` e `worker` | Regras de negócio, autenticação, OAuth, filas, adaptadores das redes. |
| ORM e banco | Prisma 7, PostgreSQL 18 | Dados e migrations. |
| Cache | Redis 8 | Cache do Dashboard, travas distribuídas (agendador, renovação de token), contadores de limite de chamadas, estado temporário do OAuth e avisos em tempo real entre worker e API. |
| Mensageria | RabbitMQ 4 | Filas de publicação por rede, processamento de mídia, coleta de métricas e renovação de tokens. |
| Entrega | Docker e Railway | Serviços `web`, `api`, `worker`, PostgreSQL, Redis, RabbitMQ e um bucket de vídeos. |

### Como uma publicação acontece

1. O navegador envia o vídeo em partes. Ao concluir, a API lê as propriedades do arquivo; se não for vertical 9:16, recusa com aviso (RN-01). Uma miniatura é gerada em segundo plano.
2. O usuário escreve o texto-base. A API pede à IA a versão de cada rede escolhida e devolve a prévia, que pode ser editada. Vale o que estiver na tela ao publicar (RN-03).
3. O usuário marca os perfis (um a um, por rede, por bloco ou todos) e escolhe publicar agora ou agendar.
4. A API grava a publicação e uma **entrega** por perfil e destino. Para "agora", as entregas já nascem vencidas; para agendadas, guardam a data.
5. O agendador do worker pega as entregas vencidas e coloca uma mensagem por entrega na fila da rede correspondente. Cada fila tem seus consumidores, então as redes e os perfis andam em paralelo e uma falha não segura as outras (RNF-03).
6. O consumidor confere o limite da plataforma para aquele perfil. Se estourou, a entrega fica "aguardando liberação" com a hora prevista e volta sozinha para a fila (RNF-04). Se não, o adaptador da rede envia o vídeo e o texto.
7. O resultado é gravado: publicado (com o link), erro definitivo (com o motivo) ou erro passageiro (nova tentativa com espera crescente). A cada mudança, o worker avisa a API pelo Redis e a tela atualiza na hora (RF-14).
8. "Reenviar falhas" recoloca na fila só as entregas com erro (RF-15).

### Filas (RabbitMQ)

| Fila | Mensagem | Consumidor |
|---|---|---|
| `publicar.instagram`, `publicar.facebook`, `publicar.tiktok`, `publicar.youtube` | Uma entrega (perfil + destino) a publicar | Adaptador da rede. Concorrência ajustável por fila. |
| `midia.processar` | Um vídeo recém-enviado | Gera miniatura e completa os metadados. |
| `metricas.coletar` | Uma entrega publicada ou um perfil | Busca os números na rede e grava a posição do dia. |
| `tokens.renovar` | Uma conta conectada | Renova o acesso antes de expirar (RNF-02) e marca "expirada" se a rede recusar. |
| `*.morta` | Mensagens que falharam sem tratamento | Guardadas para análise; nunca descartadas em silêncio. |

## 5. Modelo de dados

| Entidade | O que guarda | Regras |
|---|---|---|
| `Workspace` | Área de trabalho (ClickLab ou um cliente). | Todo dado de negócio pertence a uma área. |
| `User` | Nome, e-mail, foto, senha (hash Argon2), perfil `ADMIN` ou `CLIENT`, situação. | E-mail único. |
| `Session` | Sessões de login. | Cookie `HttpOnly`; expira por inatividade e por tempo total. |
| `AuditLog` | Quem fez o quê e quando (login, conexão, publicação, usuários). | Nunca guarda token, senha ou conteúdo sensível. |
| `Block` | Bloco de conexão, com nome próprio (RF-16). | Nome único por área. |
| `SocialAccount` | Conta conectada pelo login oficial: rede, identificador, tokens **cifrados**, validade, situação (ativa, expirada, com erro). | Uma conta por rede em cada bloco (RF-17, RF-18). |
| `Profile` | O "tentáculo": fanpage, conta do Instagram, conta do TikTok ou canal do YouTube. | Uma fanpage pertence a um único bloco (RN-02). Até 5 fanpages por conta de Facebook. |
| `MediaAsset` | Vídeo enviado: arquivo, duração, dimensões, codec, miniatura. | Só entra se for 9:16 (RN-01). |
| `Publication` | Um vídeo + texto-base + modo (agora ou agendado) + situação geral. | É o item da Biblioteca (RF-22). |
| `PublicationText` | Texto final de cada destino (título do YouTube, legenda, hashtags) e se foi editado. | Um por destino da publicação. |
| `PublicationTarget` | A **entrega**: publicação × perfil × destino, com situação, tentativas, motivo do erro, link do post e as opções próprias daquele perfil (D13). | É o que a fila processa (RF-13 a RF-15, RF-23). |
| `TargetMetricDaily` | Números de uma entrega em cada dia: visualizações, curtidas, comentários, compartilhamentos, salvamentos (total acumulado e ganho do dia). | Base dos gráficos (RF-03, RF-05, RF-06). |
| `ProfileMetricDaily` | Seguidores do perfil em cada dia e o ganho do dia. | "Seguidores ganhos" (RF-03). |

Situações de uma entrega: agendada, na fila, publicando, aguardando liberação de limite, publicada, com erro, cancelada. Na tela elas aparecem agrupadas como pede o RF-14: na fila, publicado ou com erro (com o motivo).

O esquema completo fica em `apps/api/prisma/schema.prisma`.

## 6. API

Todas as rotas ficam sob `/api/v1`. Os formatos exatos estão em `packages/shared/src/contracts/`.

| Módulo | Rotas principais | Requisitos |
|---|---|---|
| Autenticação | `POST /auth/login`, `POST /auth/logout`, `GET /auth/session` | RNF-07 |
| Minha conta | `GET/PATCH /me`, `PUT/DELETE /me/photo`, `POST /me/password` | RF-26, RF-27 |
| Usuários e áreas (Admin) | `/users`, `/workspaces` | Perfis |
| Integrações (Admin) | `GET /integrations`, `PUT/DELETE /integrations/networks/:network`, `PUT/DELETE /integrations/ai`, `POST /integrations/ai/test` | D14 |
| Blocos | `GET/POST /blocks`, `PATCH/DELETE /blocks/:id` | RF-16, RF-21 |
| Conexões | `POST /blocks/:id/connections/:network/authorize`, `GET /oauth/:network/callback`, `POST /connections/:id/reconnect`, `DELETE /connections/:id`, `GET/PUT /connections/:id/facebook-pages` | RF-17 a RF-20 |
| Perfis | `GET /profiles` (para a seleção de destinos), `GET /profiles/:id/tiktok-creator-info` (o que cada conta do TikTok aceita) | RF-11 |
| Mídia | `POST /media/uploads`, envio das partes, `POST /media/uploads/:id/complete`, `GET /media/:id`, miniatura e prévia | RF-07, RN-01 |
| Texto por IA | `POST /texts/adapt` | RF-09, RF-10 |
| Publicações | `POST /publications`, `GET /publications` (busca e filtros), `GET /publications/:id`, `POST /publications/:id/retry-failed`, `POST /publications/:id/cancel` | RF-08, RF-11 a RF-15, RF-22 a RF-25 |
| Tempo real | `GET /stream` (eventos enviados pelo servidor) | RF-14 |
| Dashboard | `GET /dashboard/summary`, `/dashboard/timeseries`, `/dashboard/top-videos`, com filtros de período, rede, bloco e perfil | RF-01 a RF-06 |
| Saúde | `GET /health`, `GET /health/ready` | Operação |

## 7. Integrações com as redes

A referência completa, com os links das páginas oficiais, é [`docs/integracoes.md`](integracoes.md) (conferida em 02/12/2026; 21 pontos que a documentação não esclarece estão listados lá, na seção 6). Os números abaixo já estão no código, em `packages/shared/src/platforms.ts`.

| | Instagram (Reels) | Facebook (Reels de Página) | TikTok | YouTube e Shorts |
|---|---|---|---|---|
| API | Instagram Platform, Graph API v27.0 | Graph API v27.0 | Content Posting API v2 (Direct Post) | Data API v3 e Analytics API v2 |
| Duração do vídeo | 3 s a 15 min | 3 s a **90 s** | até 3 min em qualquer conta; 5 ou 10 min em algumas | Short: até 3 min; acima disso, vídeo comum |
| Tamanho | até 300 MB | não documentado | até 4 GB | até 256 GB |
| Texto | legenda de 2.200 caracteres, 30 hashtags, 20 menções | descrição (sem limite documentado; adotado 2.200) | legenda de 2.200 caracteres | título de 100 caracteres, descrição de 5.000 bytes |
| Limite de publicações | 50 a 100 por conta em 24 h (a documentação se contradiz; o sistema lê a cota real) | 30 por Página em 24 h | cerca de 15 por conta por dia | **100 envios por dia somando todos os canais** (cota do projeto no Google) |
| Validade do acesso | 60 dias, renovável | token de Página sem data de expiração | 2 h, renovável por 180 dias; depois a pessoa reconecta | cerca de 1 h, renovável sem prazo (7 dias se o app estiver em modo de teste) |
| Métricas que faltam | nenhuma | salvamentos | salvamentos | salvamentos; compartilhamentos e inscritos chegam com 2 a 3 dias de atraso |
| Precisa de revisão? | só para contas de terceiros | só para contas de terceiros | **sim, para publicar em público** | não, dentro da cota padrão |
| Comentários pela API | sim | sim | não | sim |

O que orienta o desenho:

- Cada rede tem um **adaptador** com a mesma interface: montar o endereço de login, trocar o código por tokens, renovar, listar perfis, publicar, consultar o andamento, buscar métricas. Trocar ou acrescentar uma rede não mexe no restante.
- Os erros de cada rede são classificados em cinco tipos, e é o tipo que decide o que o sistema faz: **passageiro** (tenta de novo), **limite atingido** (espera a liberação), **acesso inválido** (marca a conexão como expirada e pede para reconectar), **conteúdo recusado** (erro definitivo com o motivo da rede) e **permissão ausente**.
- Antes de publicar, a tela já avisa o que cada destino vai recusar: um vídeo de 2 minutos, por exemplo, aparece como incompatível com o Reels do Facebook e segue normalmente para os outros.
- Métrica que a rede não fornece aparece no Dashboard como "não disponível nesta rede", nunca como zero.
- Publicação duplicada é evitada gravando o andamento do envio antes de cada passo que não pode ser repetido; se o processo cair no meio, ele retoma em vez de recomeçar.

## 8. Design system aplicado

O guia em PDF vira código em `apps/web/src/design-system/`. Nenhuma tela usa cor, raio ou tipografia fora dos tokens.

**Tokens**

| Grupo | Valores |
|---|---|
| Superfícies | fundo `#F3F3F1`, cartão `#FFFFFF`, escuro `#0D0D0D` |
| Texto | principal `#111111`, secundário `#767676` |
| Atmosfera | âmbar `#D99B38`, ardósia `#4B748A`, só como luz de fundo ou em um cartão de destaque por grade |
| Semântica | alerta `#E84E1B`, reservado a pendências reais (conexão expirada, publicação com erro) |
| Tipografia | Plus Jakarta Sans. Número principal 56–64px peso 600; título de página 28–32px peso 500; inteiro de indicador 26–32px peso 600; fração e unidade 14–16px em cor secundária; rótulo de cartão 13–14px; texto auxiliar 11–12px |
| Forma | cartões com raio de 24–28px, controles em pílula, botões circulares de 36px, respiro interno de 20–24px, espaço de 12–16px entre cartões |

**Componentes**: cartão de indicador (ícone circular à esquerda, botão de ação à direita, número na base, estado de alerta, variante de destaque em gradiente), cabeçalho com navegação em pílulas, seletores em pílula, medidor em arco, escala de pontos, barras verticais, curva com picos, matriz de pontos, painel escuro com gráfico e carrossel.

**Tela a tela**

| Aba | Aplicação do guia |
|---|---|
| Dashboard | Coluna esquerda: título, pílulas de período e de filtro, número principal de visualizações com medidor em arco, cartões de engajamentos e de seguidores ganhos. À direita, grade 3×2 com um cartão por destino e um de publicações, cada um com seu micrográfico; o destino de melhor resultado recebe o destaque em gradiente. Embaixo, painel escuro com a evolução diária e o carrossel dos vídeos de melhor desempenho. |
| Publicar | Três passos em cartões: vídeo (envio com prévia vertical), texto (base e prévia por rede em pílulas) e perfis (grade por bloco, com atalhos "rede inteira", "bloco" e "todos"). Botão principal em preto sólido. Depois de publicar, a mesma tela vira o acompanhamento por perfil. |
| Conexões | Um cartão por bloco com as redes em linhas; situação em pílula; alerta laranja no ícone quando expira ou falha, com o botão de reconectar. |
| Biblioteca | Grade de cartões com miniatura vertical, data e texto-base; busca e filtros em pílulas; ao abrir, lista de perfis com link e situação, e o botão de reutilizar. |
| Configurações | Cartões de dados da conta, senha e, para o Admin, usuários e áreas de trabalho. |

No celular, a grade 3×2 passa a 2 colunas e depois a 1; a navegação em pílulas vira barra rolável; os números continuam alinhados na base dos cartões.

## 9. Segurança e privacidade

- Senhas com Argon2id; sessão em cookie `HttpOnly` e `SameSite`, com proteção contra CSRF; limite de tentativas de login.
- Toda rota declara quais perfis podem usá-la, e toda consulta é filtrada pela área de trabalho do usuário.
- Tokens das redes cifrados com AES-256-GCM antes de ir para o banco, com chave fora do banco e suporte a troca de chave (RNF-02). Nunca aparecem em respostas da API nem em logs.
- Chaves dos aplicativos das redes e da IA (D14): só o Admin grava; ficam cifradas no banco com o mesmo cofre dos tokens; a API informa apenas se existem, nunca o valor; cada gravação vai para a auditoria com o nome do campo alterado.
- O login nas redes é sempre o oficial (OAuth), com `state` e PKCE; o Octopus nunca vê a senha do usuário na rede (RF-19).
- Toda resposta passa pelo esquema de saída do contrato, para não vazar campos internos.
- Registro de auditoria para login, conexões, publicações e gestão de usuários.
- Em produção, a API recusa subir com segredos de exemplo, cookie inseguro ou o provedor de simulação ligado.

## 10. Plano de ondas

Cada agente recebe: as pastas de que é dono, os contratos que deve cumprir, os testes que deve entregar e a instrução de registrar marcos em `scripts/progresso.sh`. Contrato e esquema do banco pertencem à coordenação; se faltar algo, o agente relata em vez de alterar. Ao fim de cada onda a coordenação roda verificação de tipos e testes de tudo antes de abrir a seguinte.

| Onda | Agentes | Entregas | Pronto quando |
|---|---|---|---|
| **0 — Fundação** | coordenação; `pesquisa-apis` | Monorepo, painel de acompanhamento, este plano, contratos, esquema do banco e migration inicial, esqueleto da API com os dois papéis, ambiente local (PostgreSQL, Redis, RabbitMQ), referência das APIs das redes. | Instala, compila e a migration aplica em um banco limpo. |
| **1 — Base** | `api-base`, `web-base`, `infra-fila` | Login, sessão, perfis Admin/Cliente, usuários, áreas, minha conta (RF-26, RF-27). Design system completo, casca do sistema com as cinco abas, login e Configurações. Conexão com RabbitMQ (publicar, consumir, fila morta), Redis (cache, travas, avisos), armazenamento (local e S3), cofre de tokens, tempo real. | Entrar no sistema, editar a conta e trocar a senha pelo navegador; testes de API, de componentes e da infraestrutura passando. |
| **2 — Conexões** | `api-conexoes`, `oauth-redes`, `web-conexoes` | Blocos e perfis; login oficial de Facebook (com escolha de até 5 fanpages), Instagram, TikTok e YouTube; situação de cada conexão; reconectar; renovação automática; provedor de simulação. Tela Conexões. | Criar um bloco e conectar as quatro redes no modo de simulação; com credenciais reais, concluir o login oficial de cada rede. |
| **3 — Publicar** | `api-midia`, `api-textos`, `api-publicacao`, `worker-publicacao`, `adaptadores`, `web-publicar`, `web-acompanhar` | Envio em partes, validação 9:16, miniatura. Texto por IA com prévia editável. Seleção de destinos, publicar agora ou agendar, fila por rede, limites, status por perfil, reenvio de falhas. Adaptadores de publicação das cinco saídas. Tela Publicar. | Publicar um lote em todos os perfis do modo de simulação, com um erro provocado e reenviado; agendamento disparando no horário de Brasília. |
| **4 — Biblioteca e Dashboard** | `api-metricas`, `web-dashboard`, `web-biblioteca` | Coleta periódica de métricas por rede e de seguidores por perfil; consultas do Dashboard com cache; telas Dashboard e Biblioteca. | Dashboard com filtros de período, rede, bloco e perfil; gráfico diário; lista dos melhores vídeos; Biblioteca com busca, links e reutilização. |
| **5 — Qualidade e entrega** | `revisao-api`, `revisao-web`, `correcoes-api`, `correcoes-web`, `entrega`; testes de ponta a ponta pela coordenação | Revisão de segurança, concorrência e correção, com os defeitos corrigidos. Testes de ponta a ponta no navegador, no computador e em tela de celular. Imagens Docker, `docker-compose` da pilha completa, configuração do Railway e guia de publicação ([`docs/DEPLOY.md`](DEPLOY.md)). | Suíte completa verde; pilha completa sobe com um comando; guia de publicação conferido. |
| **5b — Integrações pelo painel** | `api-integracoes`, `web-integracoes` | Pedido de 03/12/2026 (D14): chaves dos aplicativos das redes e da IA gravadas pelo Admin em Configurações → Integrações, cifradas no banco, valendo na API e no worker sem reiniciar; teste da chave da IA; endereço de retorno de cada rede na tela. | Gravar uma chave pela tela e ver a rede liberada em Conexões na hora; segredo nunca devolvido. |
| **5c — TikTok como rascunho** | `api-tiktok-rascunho`, `web-tiktok-rascunho` | Escolha de 03/12/2026 (D15): o vídeo vai à caixa de entrada da conta do TikTok como rascunho (escopo `video.upload`); a pessoa conclui o post no app. Novo estado "Rascunho no TikTok", acompanhamento até o post ficar público, legenda para copiar, @ da conta pelo `user.info.profile`. | Rascunho enviado em um lote completo, com a instrução e a legenda na tela, virando "Publicado" ao vivo quando o post sai. |
| **6 — Comentários e ajustes de 22/12** | `api-publicacao`, `adaptadores`, `api-comentarios`, `api-armazenamento`, `web-publicar`, `web-comentarios` | Decisões D16 a D21: dois envios no YouTube; variação de texto e intervalo entre perfis; Facebook acima de 90 s como vídeo comum e link do post sempre preenchido; identificação do post do rascunho do TikTok (consulta, webhook e lista de vídeos); comentários com sugestão da IA e aprovação; retenção dos vídeos por espaço; envio direto ao S3 conferido; páginas públicas de Privacidade, Termos e Exclusão de dados. | Suíte verde; um comentário simulado coletado, com sugestão, aprovado e respondido; lote com variação e intervalo publicado na simulação. |
| **7 — Homologação real** | coordenação com você | Publicações reais em contas de teste de cada rede, ajustes de comportamento observado, acompanhamento das revisões dos aplicativos. | Um vídeo real publicado em um bloco completo e visível no Dashboard. |

## 11. Cronograma

**Desenvolvimento** (acompanhe em `./scripts/acompanhar.sh`). Previsto e realizado, em horário de Brasília de 02/12/2026:

| Onda | Janela prevista | Realizado |
|---|---|---|
| 0 — Fundação | 17:15–18:30 | 17:15–17:50 |
| 1 — Base | 18:30–20:00 | 17:32–18:43 |
| 2 — Conexões | 20:00–21:30 | 18:33–21:44 |
| 3 — Publicar | 21:30–23:30 | 18:55–22:07 |
| 4 — Biblioteca e Dashboard | 23:30 – 03/12, 01:00 | 21:50–22:57 |
| 5 — Qualidade e entrega | 03/12, 01:00–02:30 | 21:56–22:57 |
| 5b — Integrações pelo painel | não prevista | 03/12, 18:29–19:07 |
| 5c — TikTok como rascunho | não prevista | 03/12, 19:20–20:05 |

As ondas se sobrepuseram porque cada uma começou assim que as dependências dela ficaram prontas, sem esperar a anterior fechar. Entre 19:36 e 21:38 o desenvolvimento ficou parado, a seu pedido, até a funcionalidade do CRM terminar; as Ondas 2 e 3 atravessaram essa pausa.

**Caminho crítico externo** (não depende do código; prazos das páginas oficiais):

| Etapa | Quem | Prazo |
|---|---|---|
| Criar os aplicativos de desenvolvedor e obter as chaves | Você | 1 a 2 dias |
| Meta, contas da própria empresa | Você | Sem revisão: basta dar papel no aplicativo (administrador, desenvolvedor ou testador) a quem vai conectar as contas |
| Meta, contas de terceiros (clientes) | Você, com material que o projeto fornece | Revisão do aplicativo: decisão em até uma semana. Verificação da empresa: sem prazo oficial; reserve algumas semanas |
| TikTok, revisão do aplicativo | Você | De alguns dias a duas semanas |
| TikTok, auditoria para publicar em público | Você | Sem prazo publicado, e com risco de reprovação (seção 13) |
| Google, verificação do OAuth | Você | Até 10 dias. Sem ela o aplicativo funciona, com tela de "app não verificado" e teto de 100 usuários |
| Google, aumento de cota (mais de 100 envios por dia) | Você | Auditoria sem prazo publicado |
| Homologação com contas reais (Onda 7) | Coordenação e você | 2 a 3 dias após as chaves |

Enquanto as revisões não saem: Facebook, Instagram e YouTube já funcionam com as contas da empresa; o TikTok publica apenas em modo privado ("Somente eu"), para até 5 contas por dia, e as contas precisam estar privadas.

## 12. O que depende de você

1. **Confirmar as decisões D2 e D4** da seção 2 (ou corrigir) e **escolher a saída do TikTok** (P7): envio como rascunho ou TikTok fora do clique único. D1 já foi confirmada e P7 respondida em 03/12/2026.
2. **Comum às quatro redes**: domínio próprio com HTTPS para o Octopus (por exemplo `https://octopus.seudominio.com.br`); site público com Política de Privacidade e Termos de Uso em links visíveis, dizendo quais dados são coletados e como pedir a exclusão; um vídeo de demonstração por plataforma (o roteiro sai do sistema rodando).
3. **Meta for Developers**: um aplicativo com o login do Facebook (Páginas) e o login do Instagram; ícone de 1024×1024, categoria e e-mail de contato. As contas do Instagram precisam ser profissionais (Business ou Creator), e quem conecta o Facebook precisa poder criar conteúdo nas Páginas. Para atender clientes: portfólio empresarial e verificação da empresa. O mesmo aplicativo serve aos dois logins; o do Instagram precisa também do ID da configuração de login (`config_id`).
4. **TikTok for Developers**: aplicativo com Login Kit e Content Posting API (Direct Post ligado); verificação do domínio; até 5 vídeos de demonstração gravados no ambiente de teste; formulário de auditoria.
5. **Google Cloud**: projeto com YouTube Data API v3 e YouTube Analytics API; tela de consentimento preenchida; domínio verificado no Search Console; cliente OAuth do tipo aplicação web; status "em produção" antes de usar com contas reais (em modo de teste o acesso cai a cada 7 dias). Cada conta precisa ter um canal criado.
6. **Armazenamento S3** (bucket do Railway, Cloudflare R2 ou outro): necessário em produção e para publicar de verdade no Instagram (D12).
7. **Chave da API da Anthropic** para a adaptação de texto.

   As chaves dos itens 3, 4, 5 e 7 são gravadas por você mesmo, pela tela, em **Configurações → Integrações** (D14): o identificador e a chave secreta de cada aplicativo e a chave da Anthropic. Não é preciso mexer no servidor.
8. **Railway**: projeto e autorização para publicar. Nada é publicado nem commitado sem o seu pedido.
9. **Endereços de retorno do OAuth** a cadastrar em cada aplicativo: `https://<domínio>/api/v1/oauth/facebook/callback`, `.../instagram/callback`, `.../tiktok/callback` e `.../youtube/callback`. A tela Configurações → Integrações mostra cada um pronto, com botão de copiar.

A lista detalhada, com as fontes, está na seção 5 de [`docs/integracoes.md`](integracoes.md).

## 13. Riscos

| Risco | Efeito | Como o projeto trata |
|---|---|---|
| **TikTok reprova a auditoria** | Sem auditoria aprovada, os posts no TikTok saem apenas privados, para até 5 contas por dia. As diretrizes citam como não aceitável "uma ferramenta utilitária para enviar conteúdo às contas que você ou seu time gerenciam", e também aplicativos que copiam conteúdo de outras plataformas. | A tela Publicar já nasce cumprindo os requisitos de interface da auditoria (D13). O que decide é como o produto é de fato usado: se clientes do ClickLab conectam as próprias contas (perfil Cliente), é o caso que a auditoria aceita. Se for só para contas próprias, as saídas são o envio como rascunho para a caixa de entrada do TikTok (a pessoa conclui o post no aplicativo) ou seguir sem o TikTok no clique único. Ver P7. |
| Revisão na Meta ou no Google demora | Atrasa o atendimento a contas de terceiros e o aumento de cota | Não bloqueia o uso com contas da empresa. Provedor de simulação para não parar o desenvolvimento; material de revisão preparado a partir do sistema. |
| Reels do Facebook aceita no máximo 90 segundos | Vídeos mais longos não entram no Facebook como Reel | A tela avisa antes de publicar e o destino fica de fora daquele vídeo. Alternativa na pergunta P8. |
| Cota do YouTube: 100 envios por dia para o projeto inteiro | Com muitos canais, o teto chega rápido (10 canais × 10 vídeos por dia) | A fila conta os envios do dia e segura o excedente para o dia seguinte, mostrando a hora prevista. Aumento de cota por auditoria do Google. |
| **Conteúdo idêntico em muitos perfis ao mesmo tempo** | As políticas das redes contra spam e comportamento não autêntico podem reduzir o alcance, restringir contas ou reprovar o aplicativo. É o oposto do objetivo do projeto. | Texto diferente por rede já está no escopo. Recomendo acrescentar duas opções, desligadas por padrão: variação do texto por perfil e intervalo de alguns minutos entre perfis da mesma rede. Ver pergunta P2. |
| Limites diários por perfil (30 por Página, cerca de 15 por conta do TikTok, 50 a 100 por conta do Instagram) | Parte das publicações espera até o dia seguinte | Fila com espera automática (RNF-04); a tela mostra a hora prevista. |
| Tokens expiram ou o usuário revoga o acesso | Publicações falham | Renovação automática antes do vencimento; conexão marcada como expirada com alerta e botão de reconectar; a entrega falha com motivo claro e pode ser reenviada. |
| Mudança nas APIs das redes | Um adaptador para de funcionar | Adaptadores isolados por rede, versão da API fixada em configuração, erros desconhecidos registrados com o corpo da resposta (sem tokens). |
| Vídeos grandes | Envio lento ou interrompido | Envio em partes direto para o armazenamento; a parte que falha é reenviada sozinha, sem recomeçar o vídeo. Se a página for recarregada no meio do envio, o vídeo precisa ser enviado de novo. |
| Métrica inexistente em uma rede (salvamentos só existem no Instagram) | Dashboard com lacunas | Indicado como "não disponível", nunca como zero. |
| O TikTok obriga a reconectar a cada 180 dias | Publicações falham se ninguém reconectar | O sistema avisa com antecedência na aba Conexões e marca a conexão como expirada no vencimento. |

## 14. Como acompanhar e rodar

```bash
./scripts/acompanhar.sh            # painel ao vivo: ondas, agentes, prazos e últimos eventos
./scripts/acompanhar.sh agentes    # todos os agentes de todas as ondas
./scripts/acompanhar.sh log        # linha do tempo completa
./scripts/dev.sh                   # sobe PostgreSQL, Redis e RabbitMQ locais, aplica migrations, inicia API+worker e o front
./scripts/stack.sh up              # pilha completa em Docker (imagens de produção, redes simuladas), para demonstração local
./scripts/stack.sh destroy         # derruba a pilha e apaga os dados dela
```

`./scripts/dev.sh` é o ambiente de trabalho (front em `http://127.0.0.1:5273`, API em `3433`); no primeiro acesso, o administrador criado pelo bootstrap troca a senha inicial. A publicação no Railway, com todas as variáveis de ambiente, está em [`docs/DEPLOY.md`](DEPLOY.md).

No painel, cada agente aparece com a onda, a situação (aguardando, trabalhando, em revisão, concluído ou falhou), o prazo, quanto falta ou quanto atrasou, e o último registro que fez.

## 15. Perguntas em aberto

- **P1 — YouTube e Shorts no mesmo canal.** Quando os dois destinos forem marcados e o vídeo for curto, vale a regra de um único envio (D4), ou você quer mesmo dois envios no mesmo canal?
- **P2 — Variação e intervalo entre perfis.** Quer as duas opções de mitigação do risco de spam (texto variado por perfil e intervalo entre perfis)? "Ao mesmo tempo" continua sendo o padrão.
- **P3 — Resposta automática a comentários.** Entra na Onda 6? Se sim, em modo "sugerir e aprovar" ou totalmente automático?
- **P4 — Clientes.** O perfil Cliente vai ser usado por clientes externos do ClickLab já na primeira versão, ou por enquanto só o Admin opera?
- **P5 — Seção 5 do documento de requisitos.** A numeração pula de 4 para 6. Se havia uma seção 5 (por exemplo, telas ou integrações), ela não chegou até mim.
- **P6 — Armazenamento.** Preferência entre o bucket do próprio Railway e outro serviço S3 (por exemplo Cloudflare R2)? E por quanto tempo os vídeos devem ficar guardados depois de publicados?
- **P7 — TikTok.** *Respondida em 03/12/2026: só a equipe, nas contas da empresa, com o vídeo enviado como rascunho para a caixa de entrada (D15).*
- **P8 — Vídeos acima de 90 segundos no Facebook.** Ficam de fora do Facebook (como está), ou devem ser publicados como vídeo comum da Página em vez de Reel?
- **P9 — Contas de terceiros na Meta.** Se só contas da empresa forem conectadas, o aplicativo da Meta dispensa revisão. Confirma que começamos assim?

## 16. Situação em 03/12/2026

As Ondas 0 a 5, a 5b (Integrações pelo painel) e a 5c (TikTok como rascunho) estão concluídas: o sistema completo roda localmente, com as redes em modo de simulação, e está preparado para o Railway. Nada foi commitado nem publicado.

**O que existe**

- **Acesso**: login com sessão, troca obrigatória da senha inicial, perfis Admin e Cliente, áreas de trabalho, gestão de usuários e "minha conta".
- **Conexões**: blocos com uma conta do Facebook (até 5 fanpages), um Instagram, um TikTok e um canal do YouTube (que serve também o Shorts); login oficial das quatro redes, verificação, reconexão, renovação automática de tokens e desconexão.
- **Publicar**: envio do vídeo em partes, conferência do formato 9:16 e das regras de cada destino, miniatura, texto por rede (com IA quando há chave; sem chave, o texto-base é copiado), publicar agora ou agendar, acompanhamento ao vivo por perfil, reenvio das falhas e cancelamento.
- **TikTok** (D15): o vídeo chega como rascunho na caixa de entrada de cada conta; a pessoa abre a notificação no app, escolhe quem vê e publica. A entrega fica como "Rascunho no TikTok", com a instrução e um botão para copiar a legenda, e passa a "Publicado", com link, quando o post fica público.
- **Biblioteca**: histórico com busca e filtros, detalhe com o link de cada post e o motivo de cada erro, alteração da data de agendadas e reutilização do vídeo e do texto.
- **Dashboard**: coleta periódica de métricas por post e de seguidores por perfil; números com comparação ao período anterior, filtros de período, rede, bloco e perfil, gráfico diário e melhores vídeos.
- **Integrações** (só Admin, em Configurações): chaves dos aplicativos das quatro redes e da Anthropic gravadas pela tela, cifradas, valendo sem reiniciar; endereço de retorno de cada rede com botão de copiar; teste da chave da IA.
- **Entrega**: imagens Docker da API (papéis `api` e `worker`) e do front, pilha local completa (`./scripts/stack.sh up`), configuração do Railway como código (`.railway/railway.ts`) e o guia [`docs/DEPLOY.md`](DEPLOY.md).

**Como foi conferido**

| Conferência | Resultado |
|---|---|
| Testes automatizados da API | 1.112 passaram, cada arquivo com banco próprio. Os 7 pulados na suíte comum exigem um servidor S3; rodaram à parte contra um MinIO local (24 testes desses arquivos, todos passaram). |
| Testes automatizados do front | 768 passaram. |
| Tipos, lint e build | Sem erros na API, no front e no contrato. |
| Navegador (Chrome, redes simuladas), no código final | Conexões (19 passos), Publicar (publicar agora em 5 perfis, falha provocada e reenvio, agendamento disparando no horário de Brasília, cancelamento), rascunho do TikTok (rótulo, instrução, sem link, legenda copiada igual à do TikTok e virada para "Publicado" ao vivo), Biblioteca e Dashboard (coleta pela fila, números iguais aos da API, filtros no endereço), todos também em tela de 390 px. Integrações, sem simulação das redes: gravar o aplicativo do Facebook liberou o login oficial na hora, com o identificador gravado; trocar e apagar valeram na hora; o segredo não voltou na API, na página nem na auditoria; teste da chave da IA contra uma Anthropic local (chave errada, certa e modelo inexistente). |
| Pilha em Docker | Imagens refeitas com o código final; `./scripts/stack.sh up` subiu os sete contêineres (banco, cache, fila, preparo, API, worker e front). Pelo endereço do front: saúde da API, primeiro acesso com troca de senha, tempo real, bloco conectado, envio de vídeo e publicação em 5 perfis pelo worker (4 publicadas e 1 rascunho no TikTok), miniatura na Biblioteca; nenhum erro nos logs. A pilha foi derrubada em seguida. |
| Revisão de segurança e concorrência | Nenhum achado crítico ou alto. 7 médios e 11 baixos, todos corrigidos, cada um com teste. |

**O que não foi conferido**

- **Nenhuma chamada real às redes.** Os adaptadores de login, publicação e métricas foram escritos contra a documentação oficial (referências em `docs/integracoes.md`) e testados com respostas simuladas. O comportamento real só aparece na Onda 7, com as chaves dos aplicativos.
- **Adaptação de texto por IA com a API real.** Não havia chave nesta máquina; os testes usam respostas simuladas do SDK.
- **Railway.** A configuração nunca foi aplicada. Os pontos a conferir na primeira publicação estão na seção 13 de `docs/DEPLOY.md`; o repositório em `.railway/railway.ts` ainda é um nome de exemplo.
- **Envio direto ao S3 pelo navegador.** O armazenamento S3 foi testado contra o MinIO local, mas as conferências no navegador usaram a pasta local (as partes passam pela API).

**Limitações conhecidas**

- **TikTok**: as contas conectadas antes da 5c precisam ser reconectadas (o login agora pede `video.upload` e `user.info.profile`). Cada conta aceita no máximo 5 rascunhos pendentes em 24 horas; passando disso, a entrega espera e tenta de novo. Não está confirmado na documentação se o TikTok informa o identificador público do post no fluxo de rascunho, nem se a consulta de situação aceita só o escopo `video.upload`; sem isso a entrega fica em "Rascunho no TikTok" (é um estado final) e não tem métricas. Conferir na Onda 7.
- O link do Reel do Facebook fica vazio até ser conferido com uma Página real: a documentação não garante o formato do endereço.
- Métricas do TikTok só existem depois que a rede informa o identificador público do post; até lá o Dashboard mostra "não disponível".
- "Seguidores ganhos" precisa de duas medições em dias diferentes; no primeiro dia de cada perfil o número é zero.
- Se a página for recarregada no meio do envio de um vídeo, o envio recomeça. O navegador pede confirmação antes de sair com um rascunho em andamento.
- Sair do sistema descarta o rascunho de Publicar sem perguntar.

**Próximos passos**

1. Responder às perguntas que restam na seção 15.
2. As providências da seção 12: aplicativos nas plataformas, domínio e armazenamento S3. As chaves você grava em Configurações → Integrações.
3. Com as chaves: Onda 7, homologação com contas reais.
4. Publicação no Railway, quando você pedir, seguindo `docs/DEPLOY.md`.

## 16b. Situação em 22/12/2026

A Onda 6 está concluída no código: decisões D16 a D21 implementadas na API, no worker e no front. Nada foi commitado nem publicado; a Onda 7 e a publicação no Railway não começaram.

**Como foi conferido**

| Conferência | Resultado |
|---|---|
| Tipos e lint | Sem erros na API, no front e no contrato. |
| Testes da API | 1.257 testes: 1.245 passaram e 11 foram pulados (exigem um servidor S3) na rodada completa; o que falhou nela (agendador de comentários) passou nas duas rodadas isoladas seguintes. |
| Testes do front | 877 passaram com três processos em paralelo. Com o paralelismo padrão, nesta máquina, de 1 a 16 testes diferentes falham por tempo a cada rodada. |
| Envio direto ao S3 | Testes de integração contra MinIO e Versity em Docker, simulando o navegador (origem e pré-verificação). |

**O que não foi conferido**

- Nenhuma chamada real às redes nem à Anthropic: comentários, vídeo comum do Facebook, link do post, webhook e identificação do rascunho do TikTok foram testados com respostas simuladas. Os pontos sem confirmação na documentação estão em `docs/integracoes.md` §8.10 e §8.11.
- O envio direto ao S3 em um navegador de verdade, e os provedores gratuitos reais (Backblaze B2, Cloudflare R2).
- As telas novas (Comentários, opções de Publicar, páginas públicas) em navegador; só testes de componente.
- Os tetos de 240 minutos e 10 GB do vídeo comum do Facebook não têm fonte oficial.

**Limitações conhecidas**

- Contas já conectadas precisam reconectar para usar comentários (permissões novas).
- A variação por perfil não tem teto global: muitos vídeos com muitos perfis geram muitas chamadas à IA em uma só requisição.
- Reutilizar um vídeo não traz as opções de variação e intervalo da publicação de origem.

## 17. Seção 5 do documento de requisitos (P5)

A numeração do documento original pula da seção 4 para a 6. A pedido seu (22/12/2026), a seção que faltava foi escrita seguindo a prática comum desse tipo de documento: entre os requisitos funcionais e os não funcionais ficam os **fluxos de uso e os critérios de aceite**. Ela descreve o que o sistema já faz; não cria requisito novo.

**5. Fluxos de uso e critérios de aceite**

| ID | Fluxo | Aceito quando |
|---|---|---|
| FL-01 | **Primeiro acesso.** O administrador entra com a senha inicial e é obrigado a trocá-la. | Nenhuma tela abre antes da troca; a senha inicial deixa de valer. |
| FL-02 | **Conectar um bloco.** Criar o bloco, fazer o login oficial de cada rede e escolher até 5 fanpages. | Cada conexão aparece como ativa, com o nome da conta; o Octopus nunca pede a senha da rede. |
| FL-03 | **Publicar.** Subir o vídeo vertical, escrever o texto-base, revisar o texto de cada rede, marcar os perfis e publicar agora ou agendar. | Um clique cria uma entrega por perfil; vídeo fora de 9:16 é recusado com aviso; vale o texto que estava na tela. |
| FL-04 | **Acompanhar.** Ver cada perfil passar de "na fila" a "publicado" ou "com erro", com o motivo. | A tela atualiza sozinha; o link do post aparece em cada entrega publicada. |
| FL-05 | **Reenviar falhas.** Corrigir a causa (por exemplo, reconectar) e reenviar só o que falhou. | Só as entregas com erro voltam para a fila; nada é publicado duas vezes. |
| FL-06 | **Agendar.** Escolher data e hora em horário de Brasília e, se quiser, alterar ou cancelar antes de sair. | A publicação sai no minuto marcado; cancelada, não sai. |
| FL-07 | **Consultar a Biblioteca.** Buscar por texto, data e situação, abrir o detalhe e reutilizar o vídeo. | O histórico mostra onde cada vídeo foi publicado; reutilizar abre Publicar já preenchido. |
| FL-08 | **Ler o Dashboard.** Escolher o período e filtrar por rede, bloco e perfil. | Os números batem com os das redes na data da coleta; métrica que a rede não fornece aparece como "não disponível". |
| FL-09 | **Responder comentários.** Ler os comentários coletados, revisar a sugestão da IA e aprovar, editar ou ignorar. | Nenhuma resposta sai sem aprovação; a resposta aprovada aparece na rede. |
| FL-10 | **Gerir usuários e áreas** (Admin). Criar clientes, cada um na sua área de trabalho. | O cliente só enxerga as conexões, os vídeos e os números da própria área. |
| FL-11 | **Renovar o acesso.** O sistema renova os tokens antes de vencerem e avisa quando é preciso reconectar. | Conexão expirada aparece com alerta e botão de reconectar; as publicações dela falham com motivo claro. |
