# Integrações de publicação de vídeo vertical: Instagram, Facebook, TikTok e YouTube

> **Conferido na documentação oficial em 02/12/2026.**
> Versões de referência: Meta Graph API **v27.0** (lançada em 04/11/2026), TikTok API **v2**, YouTube Data API **v3**, YouTube Analytics API **v2**.
> Fontes aceitas: developers.facebook.com, developers.tiktok.com, developers.google.com e support.google.com. Nenhum blog de terceiros foi usado como fonte.

## Como ler este documento

- Afirmação sem marcação: conferida no **texto bruto** da página oficial linkada.
- **(leitura indireta)**: a página oficial só abriu por meio de uma ferramenta de leitura que resume o conteúdo. Os valores foram conferidos, mas sem citação literal. Reconfira no navegador antes de depender do detalhe. Vale para as páginas `developers.facebook.com/docs/graph-api/...`.
- **NÃO VERIFICADO**: não foi possível confirmar em fonte oficial. Vem acompanhado do valor em que acredito e do motivo.
- **INCONSISTÊNCIA NA DOC**: a própria documentação oficial se contradiz. O adaptador deve se proteger lendo o valor em tempo de execução.
- Vários limites e métricas mudaram entre 2025 e 2026. As datas das mudanças estão indicadas para que seja possível reconferir.

## Tabela-resumo

| Item | Instagram (Reels) | Facebook (Reels de Página) | TikTok (Direct Post) | YouTube (Shorts) |
| --- | --- | --- | --- | --- |
| Limite de posts/dia | 100 por conta em 24 h móveis segundo o guia; 50 segundo a referência (INCONSISTÊNCIA NA DOC). Ler em `content_publishing_limit` | 30 por Página em 24 h móveis | Sem auditoria: até 5 usuários por 24 h, só em contas privadas. Com auditoria: cerca de 15 posts/dia por conta, somando todos os apps | 100 uploads/dia por projeto Google Cloud (padrão) e um limite por canal sem número publicado |
| Duração máx. | 15 min (mín. 3 s) | 90 s (mín. 3 s) | 3 min para todos; 5 ou 10 min para alguns criadores (ler `max_video_post_duration_sec`) | Até 3 min para ser classificado como Short |
| Tamanho máx. | 300 MB | NÃO VERIFICADO (a página de Reels não informa) | 4 GB | 256 GB |
| Validade do token | Curto: 1 h. Longo: 60 dias, renovável | Usuário longo: cerca de 60 dias. Token de Página longo: sem data de expiração | Access token: 2 h. Refresh token: 180 dias, rotativo | Access token: cerca de 1 h. Refresh token: sem prazo fixo (7 dias se o app estiver em "Testing") |
| Exige revisão do app? | Só para atender contas de terceiros (Advanced Access). Contas com papel no app: não | Igual ao Instagram | Sim. Sem auditoria não há post público | Não para publicar dentro da cota padrão (desde 02/11/2026). Verificação OAuth para sair de "Testing" com escopos sensíveis |
| Prazo típico de revisão | Decisão "within a week" | Decisão "within a week" | "several days to two weeks" (app review). Auditoria do Content Posting: sem prazo publicado | Verificação de escopo sensível: "up to 10 days". Auditoria de cota: sem prazo publicado |
| API de comentários? | Sim: ler e responder | Sim: ler e responder | Não | Sim: ler e responder |

Fontes da tabela: cada célula é detalhada, com link, na seção da plataforma.

---

## 1. Instagram (Reels)

### 1.1 Autorização

**Requisitos de conta**

- Conta profissional do Instagram (Business ou Creator). Conta pessoal não funciona; o erro típico é `(#10) Access is denied because the instagram account type is not business or creator.` ([overview](https://developers.facebook.com/documentation/instagram-platform/overview), [eligibility](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/eligibility-and-troubleshooting))
- Página do Facebook vinculada: exigida **apenas** na configuração "Facebook Login". ([overview](https://developers.facebook.com/documentation/instagram-platform/overview))
- Se a Página vinculada exigir Page Publishing Authorization (PPA), não é possível publicar até a PPA ser concluída. ([content-publishing](https://developers.facebook.com/documentation/instagram-platform/content-publishing))

**Existem três configurações de login** ([overview](https://developers.facebook.com/documentation/instagram-platform/overview)). Um app usa Facebook Login ou Instagram Login, não os dois.

| | Unified Login | Instagram Login | Facebook Login |
| --- | --- | --- | --- |
| Situação | Recomendada pela Meta para integrações novas; recursos novos saem só aqui | Suportada | Suportada |
| Quem autentica | Login com Instagram ou Facebook, via Facebook Login for Business | Business Login for Instagram | Facebook Login for Business |
| Host da API | `graph.facebook.com` | `graph.instagram.com` | `graph.facebook.com` |
| Página do Facebook | Não precisa | Não precisa | Precisa |
| Portfólio empresarial | Obrigatório | Não | Não |
| Permissões | `instagram_basic`, `instagram_content_publish`, `instagram_manage_comments`, `instagram_manage_insights` | `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_comments`, `instagram_business_manage_insights` | As mesmas `instagram_*` do Unified, mais `pages_show_list` e `pages_read_engagement` |
| Upload retomável (`rupload.facebook.com`) | Sim | Não documentado | Sim |

Os nomes antigos de escopo do Instagram Login (`business_basic`, `business_content_publish` etc.) foram descontinuados em 27/01/2025. ([business-login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login))

**Fluxo A: Instagram Login** ([business-login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login), [access_token](https://developers.facebook.com/documentation/instagram-platform/reference/access_token), [refresh_access_token](https://developers.facebook.com/documentation/instagram-platform/reference/refresh_access_token))

1. Redirecionar o usuário:

   ```
   GET https://www.instagram.com/oauth/authorize
     ?client_id=<INSTAGRAM_APP_ID>
     &redirect_uri=<REDIRECT_URI>
     &response_type=code
     &scope=instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments,instagram_business_manage_insights
     &state=<CSRF>
   ```

   Parâmetros opcionais: `force_reauth`, `enable_fb_login`. O `code` vale 1 hora e só pode ser usado uma vez. Remover o sufixo `#_` que vem no redirect.

2. Trocar o `code` por token curto (válido por 1 hora):

   ```
   POST https://api.instagram.com/oauth/access_token
   Content-Type: application/x-www-form-urlencoded

   client_id=<INSTAGRAM_APP_ID>&client_secret=<INSTAGRAM_APP_SECRET>&grant_type=authorization_code&redirect_uri=<REDIRECT_URI>&code=<CODE>
   ```

   Resposta: `{"data":[{"access_token":"...","user_id":"...","permissions":"..."}]}`.

3. Trocar por token longo (60 dias; `expires_in` de exemplo: 5183944):

   ```
   GET https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=<INSTAGRAM_APP_SECRET>&access_token=<TOKEN_CURTO>
   ```

4. Renovar:

   ```
   GET https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=<TOKEN_LONGO>
   ```

   Regras: o token precisa ter pelo menos 24 h de vida, não pode estar expirado e precisa ter `instagram_business_basic`. "Tokens that have not been refreshed in 60 days will expire and can no longer be refreshed." Token expirado exige novo login do usuário.

> **Em uso no Octopus: fluxo B (Unified Login)**, desde 23/12/2026. O painel da Meta não oferece mais o fluxo A a aplicativos novos.

**Fluxo B: Unified Login** ([get-started](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started), [authentication](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication), [permissions](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions))

1. O app precisa pertencer a um portfólio empresarial e ter o caso de uso "Manage messaging & content on Instagram". Criar uma configuração de login no painel; ela gera um `config_id`.
2. Redirecionar: `https://www.facebook.com/dialog/oauth?client_id=<META_APP_ID>&config_id=<CONFIG_ID>&redirect_uri=<REDIRECT_URI>&response_type=code`. Opcionais: `display=popup` e `prompt=login` (mostra sempre as opções de login com Facebook e com Instagram).
3. Trocar o código: `GET https://graph.facebook.com/v27.0/oauth/access_token?client_id=<META_APP_ID>&client_secret=<META_APP_SECRET>&code=<CODE>`.
4. Descobrir as contas: `GET /me?fields=client_business_id` e `GET /me/assigned_instagram_accounts?fields=id,username`.
5. Validade do token: "depends on your configuration". O token de usuário de sistema de integração empresarial "Defaults to never expire"; existe a opção de expirar em 60 dias. ([facebook-login-for-business](https://developers.facebook.com/documentation/facebook-login/facebook-login-for-business))

**Fluxo C: Facebook Login** ([get-started](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/get-started), [manual-flow](https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow))

1. Diálogo: `https://www.facebook.com/v27.0/dialog/oauth?client_id={app-id}&redirect_uri={redirect-uri}&state={state}&response_type=code&scope=...` (no Facebook Login for Business, `config_id` substitui `scope`).
2. Trocar o código: `GET https://graph.facebook.com/v27.0/oauth/access_token?client_id={app-id}&redirect_uri={redirect-uri}&client_secret={app-secret}&code={code}`.
3. Token longo de usuário: ver seção 2.1.
4. Achar a conta do Instagram: `GET /me/accounts` e depois `GET /{page-id}?fields=instagram_business_account`.

### 1.2 Publicação

Fontes: [content-publishing](https://developers.facebook.com/documentation/instagram-platform/content-publishing), [ig-user/media](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media), [ig-container](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-container), [ig-user/media_publish](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media_publish).

`<HOST>` é `graph.instagram.com` (Instagram Login) ou `graph.facebook.com` (Unified e Facebook Login).

**Passo 1: criar o contêiner**

```
POST https://<HOST>/v27.0/<IG_ID>/media
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{
  "media_type": "REELS",
  "video_url": "https://cdn.exemplo.com/videos/abc.mp4",
  "caption": "Legenda do vídeo #hashtag",
  "share_to_feed": true,
  "thumb_offset": 1000
}
```

Resposta: `{"id":"<IG_CONTAINER_ID>"}`.

Parâmetros úteis para Reels:

| Parâmetro | Observação |
| --- | --- |
| `media_type` | `REELS` |
| `video_url` | URL pública. A Meta baixa o arquivo; a URL precisa estar acessível sem login |
| `caption` | Máximo de 2200 caracteres, 30 hashtags e 20 menções `@` |
| `share_to_feed` | Mostra o Reel também no feed |
| `cover_url` | Imagem de capa; tem precedência sobre `thumb_offset` |
| `thumb_offset` | Quadro da capa, em milissegundos |
| `audio_name`, `collaborators` (até 3), `user_tags`, `location_id`, `trial_params`, `is_ai_generated` | Opcionais |
| `upload_type=resumable` | Abre sessão de upload retomável (ver abaixo) |

**Passo 2: esperar o processamento**

```
GET https://<HOST>/v27.0/<IG_CONTAINER_ID>?fields=status_code
```

Valores de `status_code`: `IN_PROGRESS`, `FINISHED`, `PUBLISHED`, `ERROR`, `EXPIRED`. Recomendação oficial: consultar uma vez por minuto, por no máximo 5 minutos.

**Passo 3: publicar**

```
POST https://<HOST>/v27.0/<IG_ID>/media_publish
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json

{ "creation_id": "<IG_CONTAINER_ID>" }
```

Resposta: `{"id":"<IG_MEDIA_ID>"}`. A resposta pode trazer sucesso parcial em `config_issue` (`CAPTION_NOT_ATTACHED`, `USER_TAGGING_FAILURE`). Um Reel publicado volta com `media_type=VIDEO`; o campo que distingue é `media_product_type`.

**Alternativa: upload retomável** ([resumable-uploads](https://developers.facebook.com/documentation/instagram-platform/content-publishing/resumable-uploads))

1. `POST /<IG_ID>/media` com `media_type=REELS` e `upload_type=resumable`. Resposta: `{"id":"...","uri":"https://rupload.facebook.com/ig-api-upload/v27.0/<IG_CONTAINER_ID>"}`.
2. Enviar o arquivo:

   ```
   POST https://rupload.facebook.com/ig-api-upload/v27.0/<IG_CONTAINER_ID>
   Authorization: OAuth <ACCESS_TOKEN>
   offset: 0
   file_size: <BYTES>

   <binário>
   ```

   Ou, sem corpo, com o cabeçalho `file_url: https://...`. Sucesso: `{"success":true,"message":"Upload successful."}`. Falha: objeto `debug_info` com `retriable`, `type` e `message`.
3. Seguir com os passos 2 e 3 acima.

A doc declara o upload retomável "Only for apps that have implemented Facebook Login for Business", e a tabela de hosts lista `rupload.facebook.com` só para Unified e Facebook Login. **NÃO VERIFICADO** se funciona com token do Instagram Login. Acredito que não, porque a doc não lista esse host para essa configuração. Com Instagram Login, planejar o uso de `video_url` público.

### 1.3 Especificações do vídeo

Fonte: [ig-user/media](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media).

| Item | Valor |
| --- | --- |
| Contêiner | MOV ou MP4 (sem edit lists, átomo `moov` no início) |
| Vídeo | HEVC ou H.264, progressivo, GOP fechado, 4:2:0 |
| Áudio | AAC, até 48 kHz, 1 ou 2 canais, 128 kbps |
| Quadros | 23 a 60 FPS |
| Resolução | Máximo de 1920 pixels na horizontal |
| Proporção | De 0.01:1 a 10:1; 9:16 recomendado |
| Bitrate | VBR, até 25 Mbps |
| Duração | 3 segundos a 15 minutos |
| Tamanho | Até 300 MB |
| Capa | JPEG, até 8 MB, 9:16 recomendado |

### 1.4 Limites

- **Publicação: INCONSISTÊNCIA NA DOC.** O guia diz "Instagram accounts are limited to 100 API-published posts within a 24-hour moving period". A seção de carrossel da mesma página diz 50, a referência de `content_publishing_limit` diz "currently `50`" e a de `media_publish` diz 50. ([content-publishing](https://developers.facebook.com/documentation/instagram-platform/content-publishing), [content_publishing_limit](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit), [media_publish](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/media_publish))
- O adaptador deve ler o limite em tempo de execução: `GET /<IG_ID>/content_publishing_limit?fields=quota_usage,config`. A resposta traz `quota_usage`, `config.quota_total` e `config.quota_duration` (86400).
- Contêineres: expiram em 24 h; máximo de 400 contêineres por conta em 24 h móveis.
- Limite geral de chamadas: "Calls within 24 hours = 4800 * Number of Impressions", em que as impressões são as da conta profissional do usuário nas últimas 24 h. Estouro retorna o código 80002. ([overview](https://developers.facebook.com/documentation/instagram-platform/overview))

### 1.5 Erros comuns e classificação

Todos os erros da tabela oficial vêm com **HTTP 400**. Classificar por `code` e `error_subcode`, nunca pelo status HTTP. Fonte: [error-codes](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/error-codes). Os códigos genéricos da Graph API (190, 4, 17 etc.) vêm de [error-handling](https://developers.facebook.com/docs/graph-api/guides/error-handling) (leitura indireta).

| Classe | `code` / `error_subcode` | Ação |
| --- | --- | --- |
| Transitório | -2 / 2207003 (demora no download), -1 / 2207001 (erro do servidor), -1 / 2207032 (falha ao criar contêiner), 1 e 2 (genéricos) | Tentar de novo com backoff |
| Transitório | 24 / 2207008 (contêiner inexistente ou expirado) | Tentar 1 ou 2 vezes entre 30 s e 2 min; depois criar novo contêiner |
| Transitório | 9007 / 2207027 (mídia não está pronta) | Continuar consultando `status_code` até `FINISHED` |
| Recriar contêiner | -2 / 2207020 (mídia expirada), -1 / 2207053 (erro de upload desconhecido), 24 / 2207006 (mídia não encontrada; pode ser permissão ou token) | Criar novo contêiner |
| Definitivo (conteúdo) | 352 / 2207026 (formato), 36004 / 2207010 (legenda longa), 100 / 2207040 (mais de 20 menções), 100 / 2207023 (tipo de mídia), 1 / 2207057 (`thumb_offset` fora do vídeo), 9004 / 2207052 (URL inacessível) | Corrigir o conteúdo ou a URL; não repetir igual |
| Limite atingido | 9 / 2207042 (limite diário de publicação) | Reagendar para depois da janela de 24 h |
| Limite atingido | 4, 17, 32, 613, 80002 (rate limit) | Esperar; ler o cabeçalho `X-Business-Use-Case-Usage` (`estimated_time_to_regain_access`) |
| Token inválido | 190 (subcódigos 460 senha alterada, 463 expirado, 467 inválido), 102 | Renovar; se falhar, pedir novo login |
| Permissão | 10, 200 a 299 | Usuário precisa reautorizar, ou falta App Review |
| Bloqueio de conta | 4 / 2207051 (suspeita de spam), 25 / 2207050 (conta restrita), 368 | Definitivo até o dono resolver no app do Instagram; alertar |

### 1.6 Métricas

Fontes: [instagram-media/insights](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights), [instagram-user/insights](https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights), [changelog](https://developers.facebook.com/documentation/instagram-platform/changelog).

Por vídeo:

```
GET https://<HOST>/v27.0/<IG_MEDIA_ID>/insights?metric=views,reach,likes,comments,shares,saved,total_interactions
```

Permissões: `instagram_business_basic` e `instagram_business_manage_insights` (Instagram Login), ou `instagram_basic` e `instagram_manage_insights` (mais `pages_read_engagement` no Facebook Login).

| Métrica pedida | Campo no Instagram | Observação |
| --- | --- | --- |
| Visualizações | `views` | Substitui `plays`, `impressions` e `video_views`, todos descontinuados |
| Curtidas | `likes` | |
| Comentários | `comments` | |
| Compartilhamentos | `shares` | Existe também `reposts` |
| Salvamentos | `saved` | |
| Seguidores ganhos por vídeo | **Não fornece para Reels** | `follows` só existe para FEED e STORY |
| Seguidores ganhos da conta | `follows_and_unfollows` | Métrica de conta, ver abaixo |

Outras métricas de Reels: `reach`, `total_interactions`, `ig_reels_avg_watch_time`, `ig_reels_video_view_total_time`, `reels_skip_rate`, `crossposted_views`, `facebook_views`.

Métricas descontinuadas: `video_views` (v21.0 em diante; todas as versões desde 08/01/2025); `plays`, `clips_replays_count`, `ig_reels_aggregated_all_plays_count` e `impressions` (v22.0 em diante; todas as versões desde 21/04/2025).

Seguidores ganhos, por conta:

```
GET https://<HOST>/v27.0/<IG_ID>/insights?metric=follows_and_unfollows&period=day&metric_type=total_value&breakdown=follow_type&since=<UNIX>&until=<UNIX>
```

Não retorna dados para contas com menos de 100 seguidores. A métrica `follower_count` aparece só no texto de limitações da página, não na tabela de métricas. **NÃO VERIFICADO** se ainda é aceita; acredito que seja legado, porque não consta na tabela atual.

Latência e retenção: dados podem atrasar até 48 h; métricas de mídia ficam guardadas por até 2 anos e métricas de conta por até 90 dias.

### 1.7 Comentários

Fontes: [comment-moderation](https://developers.facebook.com/documentation/instagram-platform/comment-moderation), [ig-media/comments](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-media/comments), [ig-comment/replies](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-comment/replies).

| Ação | Chamada |
| --- | --- |
| Ler comentários | `GET /<IG_MEDIA_ID>/comments` (só de primeiro nível; até 50 por consulta; sem filtro por data) |
| Ler respostas | `GET /<IG_COMMENT_ID>/replies` |
| Responder | `POST /<IG_COMMENT_ID>/replies?message=<TEXTO>` (só a comentário de primeiro nível; não funciona em comentário oculto) |
| Comentar no vídeo | `POST /<IG_MEDIA_ID>/comments?message=<TEXTO>` |
| Ocultar | `POST /<IG_COMMENT_ID>?hide=true` |
| Apagar | `DELETE /<IG_COMMENT_ID>` |

Permissões: `instagram_business_basic` e `instagram_business_manage_comments` (Instagram Login), ou `instagram_basic` e `instagram_manage_comments` (mais `pages_read_engagement` no Facebook Login). Há webhook `comments` para receber comentários novos sem polling.

### 1.8 Revisão do app

Fontes: [app-review do Instagram](https://developers.facebook.com/documentation/instagram-platform/app-review), [app-review](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/app-review), [submission-guide](https://developers.facebook.com/documentation/resp-plat-initiatives/individual-processes/app-review/submission-guide), [business-verification](https://developers.facebook.com/documentation/development/release/business-verification), [app-modes](https://developers.facebook.com/documentation/development/build-and-test/app-modes).

- **Standard Access**: "My app is only for a business I own or manage" não exige App Review. Só funciona para pessoas com papel no app (administrador, desenvolvedor, testador).
- **Advanced Access**: necessário para atender contas de terceiros. Exige App Review e Business Verification.
- **Sem revisão**: em modo Development, só usuários com papel no app conseguem conceder permissões. Em modo Live, só permissões aprovadas podem ser pedidas a usuários comuns.
- O que apresentar: ícone 1024x1024, URL da política de privacidade, categoria do app, e-mail de contato, instruções de teste, descrição de uso e screencast para cada permissão, e pelo menos 1 chamada bem-sucedida por permissão nos 30 dias anteriores ao envio (o registro da chamada leva até 2 dias para aparecer).
- Prazo: "you should receive a decision within a week".
- Limites de envio: 3 pedidos em andamento ao mesmo tempo; em 30 dias móveis, 15 por conta de desenvolvedor e 30 por portfólio empresarial.
- Business Verification: **sem prazo oficial** nas páginas de desenvolvedor.
- Access Verification (Tech Provider): a página oficial avisa "Access Verification is no longer required". ([access-verification](https://developers.facebook.com/documentation/development/release/access-verification))
- A página de App Review do Instagram grafa as permissões como `instagram_business_content_publishing` e `instagram_content_publishing`, diferente do restante da doc (`..._content_publish`). Tratar como erro de digitação da página; usar `..._content_publish` no OAuth.

---

## 2. Facebook (Reels em Páginas)

### 2.1 Autorização

**Requisitos de conta**

- Só Páginas. A API de Reels não publica em perfis nem em grupos. ([reels-publishing](https://developers.facebook.com/documentation/video-api/guides/reels-publishing))
- O usuário que autoriza precisa ter a tarefa `CREATE_CONTENT` na Página.

**Permissões** ([reels-publishing](https://developers.facebook.com/documentation/video-api/guides/reels-publishing), [permissions](https://developers.facebook.com/documentation/development/permissions))

| Finalidade | Permissões |
| --- | --- |
| Publicar Reels | `pages_show_list`, `pages_read_engagement`, `pages_manage_posts` |
| Ler métricas | `pages_read_engagement`, `read_insights` |
| Ler comentários de usuários | `pages_read_user_content` |
| Responder comentários | `pages_manage_engagement` |
| Usuário de sistema empresarial | `business_management` |

`publish_video` **não** é usada para Reels. A permissão ainda existe, mas serve para vídeo ao vivo ("publish live videos to an app user's timeline, group, event or Page").

**Fluxo** ([manual-flow](https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow), [get-long-lived](https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived), [getting-started](https://developers.facebook.com/documentation/pages-api/getting-started))

1. Diálogo: `https://www.facebook.com/v27.0/dialog/oauth?client_id={app-id}&redirect_uri={redirect-uri}&state={state}&response_type=code&scope=pages_show_list,pages_read_engagement,pages_manage_posts,pages_manage_engagement,pages_read_user_content,read_insights`.
2. Trocar o código: `GET https://graph.facebook.com/v27.0/oauth/access_token?client_id={app-id}&redirect_uri={redirect-uri}&client_secret={app-secret}&code={code}`. Resulta em token de usuário curto (horas).
3. Token de usuário longo (cerca de 60 dias; `expires_in` de exemplo: 5183944):

   ```
   GET https://graph.facebook.com/v27.0/oauth/access_token?grant_type=fb_exchange_token&client_id={app-id}&client_secret={app-secret}&fb_exchange_token={token-curto}
   ```

4. Token de Página: `GET https://graph.facebook.com/v27.0/{user-id}/accounts?access_token={token-longo-de-usuario}`. Cada item traz `id`, `name`, `access_token` e `tasks` (`ANALYZE`, `ADVERTISE`, `MODERATE`, `CREATE_CONTENT`, `MANAGE`).

**Validade**: token de Página obtido a partir de um token de usuário longo: "Long-lived Page access token do not have an expiration date and only expire or are invalidated under certain conditions". Na prática o token cai se o usuário trocar a senha, remover o app ou perder a tarefa na Página, então o adaptador precisa tratar o erro 190 mesmo assim.

Validação de token: `GET https://graph.facebook.com/debug_token?input_token={token}&access_token={app-token}`.

### 2.2 Publicação

Fonte: [reels-publishing](https://developers.facebook.com/documentation/video-api/guides/reels-publishing). Todas as chamadas usam o token de Página.

**Passo 1: iniciar**

```
POST https://graph.facebook.com/v27.0/{page-id}/video_reels
Content-Type: application/json

{ "upload_phase": "start", "access_token": "<PAGE_TOKEN>" }
```

Resposta: `{"video_id":"...","upload_url":"https://rupload.facebook.com/video-upload/{video-id}"}`. O exemplo oficial do passo 2 inclui a versão no caminho (`/video-upload/v27.0/{video-id}`).

**Passo 2: enviar o arquivo**

```
POST https://rupload.facebook.com/video-upload/v27.0/{video-id}
Authorization: OAuth <PAGE_TOKEN>
offset: 0
file_size: <BYTES>
Content-Type: application/octet-stream

<binário>
```

Ou arquivo hospedado, sem corpo: cabeçalho `file_url: https://...`. O servidor de origem precisa liberar o agente `facebookexternalhit/1.1` no `robots.txt`. URLs do CDN da Meta (`fbcdn`) são rejeitadas. Resposta: `{"success":true}`.

Para retomar um envio interrompido, consultar o status e reenviar usando `bytes_transfered` como `offset`.

**Status**

```
GET https://graph.facebook.com/v27.0/{video-id}?fields=status
```

- `status.video_status`: `uploading`, `upload_complete`, `upload_failed`, `processing`, `ready`, `error`, `expired`.
- `status.uploading_phase` (`status`, `bytes_transfered`), `status.processing_phase` (`status`, `error`), `status.publishing_phase` (`status`, `publish_status`, `publish_time`).

**Passo 3: publicar**

```
POST https://graph.facebook.com/v27.0/{page-id}/video_reels
  ?access_token=<PAGE_TOKEN>
  &video_id={video-id}
  &upload_phase=finish
  &video_state=PUBLISHED
  &description=Legenda%20do%20vídeo%20%23hashtag
```

- `video_state`: `PUBLISHED`, `SCHEDULED` ou `DRAFT`.
- Agendamento: `video_state=SCHEDULED` com `scheduled_publish_time` (Unix), entre 10 minutos e 29 dias no futuro.
- Opcionais: `title`, `place`, `is_ai_generated`.
- Resposta: `{"success":true}`. O ID do Reel é o `video_id` do passo 1.
- Listar Reels da Página: `GET /{page-id}/video_reels`.

### 2.3 Especificações do vídeo

Fonte: [reels-publishing](https://developers.facebook.com/documentation/video-api/guides/reels-publishing).

| Item | Valor |
| --- | --- |
| Contêiner | `.mp4` recomendado |
| Proporção | 9:16 |
| Resolução | 1080x1920 recomendado; mínimo 540x960 |
| Quadros | 24 a 60 FPS, taxa fixa |
| Duração | 3 a 90 segundos (até 60 s para aparecer como story da Página) |
| Vídeo | H.264 ou H.265 (VP9 e AV1 aceitos), 4:2:0, GOP fechado de 2 a 5 s, progressivo |
| Áudio | AAC LC, 128 kbps ou mais, estéreo, 48 kHz |
| Tamanho | **NÃO VERIFICADO.** A página de Reels não informa. Acredito que o teto prático seja folgado para 90 s; validar com um arquivo real |

### 2.4 Limites

- "Reels API is limited to 30 API-published posts within a 24-hour moving period", aplicado em `POST /{page-id}/video_reels`. A Meta recomenda que o app também controle esse limite, principalmente com agendamento. ([reels-publishing](https://developers.facebook.com/documentation/video-api/guides/reels-publishing))
- Rate limit de Páginas (leitura indireta): "Calls within 24 hours = 4800 * Number of Engaged Users". Estouro retorna 80001 (token de Página) ou 32 (token de usuário). Limite de plataforma: 200 chamadas por hora por usuário do app; códigos 4 e 17. ([rate-limiting](https://developers.facebook.com/docs/graph-api/overview/rate-limiting))
- Cabeçalhos para acompanhar o consumo: `X-App-Usage` e `X-Business-Use-Case-Usage`.

### 2.5 Erros comuns e classificação

Fontes: [reels-publishing](https://developers.facebook.com/documentation/video-api/guides/reels-publishing), [error-codes de Páginas](https://developers.facebook.com/documentation/pages-api/error-codes), [error-handling](https://developers.facebook.com/docs/graph-api/guides/error-handling) (leitura indireta).

| Classe | Código | Ação |
| --- | --- | --- |
| Transitório | 1 (desconhecido), 2 (serviço), `ProcessingFailedError` no upload | Tentar de novo com backoff |
| Transitório | `OffsetInvalidError`, `PartialRequestError` | Consultar o status e reenviar a partir de `bytes_transfered` |
| Definitivo (conteúdo) | 1363040 (proporção), 1363127 (resolução), 1363128 (duração fora de 3 a 90 s), 1363129 (FPS fora de 24 a 60), 100 (parâmetro ausente) | Corrigir o vídeo; não repetir igual |
| Definitivo | `video_status=expired` | Reenviar do zero |
| Definitivo | 506 (post duplicado) | Não repetir |
| Limite atingido | 4, 17, 32, 613, 80001, 341 | Esperar; ler `estimated_time_to_regain_access` |
| Token inválido | 190 (subcódigos 460, 463, 467; 2069032 = exige token de Página), 102 | Renovar; se falhar, pedir novo login |
| Permissão | 10, 200 a 299, 1 com subcódigo 2853006 (sem tarefa na Página) | Usuário precisa reautorizar ou receber a tarefa |
| Bloqueio | 368 (bloqueio temporário por violação de política) | Parar e alertar o dono |

O limite de 30 Reels/dia não tem código de erro próprio documentado. **NÃO VERIFICADO** qual código volta; acredito que venha como 4 ou 368. Por isso o adaptador deve contar as publicações localmente.

### 2.6 Métricas

Fontes: [video insights (guia)](https://developers.facebook.com/documentation/video-api/guides/insights), [video_insights (referência)](https://developers.facebook.com/docs/graph-api/reference/video/video_insights) (leitura indireta), [insights (referência)](https://developers.facebook.com/docs/graph-api/reference/insights) (leitura indireta), [deprecated-metrics](https://developers.facebook.com/documentation/pages-api/platforminsights/page/deprecated-metrics), [changelog v25.0](https://developers.facebook.com/documentation/development/graph-api/changelog/version25.0).

Por Reel, com token de Página de alguém com a tarefa `ANALYZE`:

```
GET https://graph.facebook.com/v27.0/{video-id}/video_insights?metric=fb_reels_total_plays,blue_reels_play_count,post_video_likes_by_reaction_type,post_video_social_actions,post_video_followers
```

Permissão: **INCONSISTÊNCIA NA DOC.** O guia pede `pages_read_engagement`; a referência pede `pages_manage_engagement` e `read_insights`. Pedir as três.

| Métrica pedida | Campo no Facebook | Observação |
| --- | --- | --- |
| Visualizações | `fb_reels_total_plays` (com replays) ou `blue_reels_play_count` (sem replays) | Período `lifetime` |
| Curtidas | `post_video_likes_by_reaction_type` | Quebra por tipo de reação |
| Comentários | `post_video_social_actions` | Mesmo campo traz comentários e compartilhamentos |
| Compartilhamentos | `post_video_social_actions` | |
| Salvamentos | **Não fornece** | Nenhuma métrica de salvamento na referência |
| Seguidores ganhos por vídeo | `post_video_followers` | |
| Seguidores ganhos da Página | `page_daily_follows_unique` (dia) e `page_follows` (total) | `GET /{page-id}/insights` |

Outras métricas de Reels: `fb_reels_replay_count`, `post_video_avg_time_watched`, `post_video_view_time`, `post_video_retention_graph`.

Mudanças recentes que quebram código antigo:

- 15/11/2025: `page_fans`, `page_fan_adds`, `page_fan_removes`, `page_impressions*` e `post_impressions*` descontinuadas. Substitutas: `page_follows`, `page_media_view`, `post_media_view`.
- Com a v26.0 (29/07/2026): métricas de alcance descontinuadas em todas as versões, incluindo `post_impressions_unique`, `total_video_views_unique` e `page_impressions_unique`. Substitutas: `post_total_media_view_unique`, `page_total_media_view_unique`.
- Novembro de 2026 (v27.0): `total_video_consumption_rate` removida. ([changelog v27.0](https://developers.facebook.com/documentation/development/graph-api/changelog/version27.0))
- `post_impressions_unique` ainda aparece na lista de métricas de Reels da referência, mas está na lista de descontinuadas do changelog. **NÃO VERIFICADO** se ainda responde para Reels; acredito que não, e que o alcance de Reels deva sair de `post_total_media_view_unique`.

Restrições: insights de Página exigem pelo menos 100 seguidores (erro 2874008); só posts públicos (erro 2932001); intervalo `since`/`until` de no máximo 90 dias.

### 2.7 Comentários

Fontes: [comments-mentions](https://developers.facebook.com/documentation/pages-api/comments-mentions), [object/comments](https://developers.facebook.com/docs/graph-api/reference/object/comments) (leitura indireta).

| Ação | Chamada |
| --- | --- |
| Ler | `GET /{video-id}/comments?fields=from,message,created_time&filter=stream&summary=true` |
| Comentar como Página | `POST /{video-id}/comments` com `{"message":"..."}` |
| Responder a um comentário | `POST /{comment-id}/comments` com `{"message":"..."}` |
| Responder mencionando o autor | `POST /{comment-id}` com `{"message":"texto @[PSID]"}` (exemplo do guia) |

- Usar token de Página. Com token de usuário o endpoint retorna dados vazios em Post e Video.
- É preciso a tarefa `MODERATE` para ver os IDs dos comentários e para publicar.
- Permissões: `pages_manage_engagement`, `pages_read_engagement`, `pages_read_user_content`. O guia escreve `pages_read_user_engagement`, que não existe na referência de permissões; tratar como erro de digitação.
- Comentar como usuário, e não como Página, retorna o erro 1705.
- A referência descreve respostas como a borda `/comments` do comentário, mas não mostra um exemplo literal de `POST /{comment-id}/comments`. **NÃO VERIFICADO** por exemplo oficial; acredito que funcione porque a borda está documentada como "respostas a comentários".

### 2.8 Revisão do app

Igual à seção 1.8: mesmo painel, mesmo processo, mesmo prazo ("within a week") e mesma exigência de Business Verification para Advanced Access. Cada permissão `pages_*` e `read_insights` precisa de descrição e screencast próprios.

---

## 3. TikTok (Content Posting API, Direct Post)

### 3.1 Autorização

Fontes: [login-kit-web](https://developers.tiktok.com/doc/login-kit-web), [oauth-user-access-token-management](https://developers.tiktok.com/doc/oauth-user-access-token-management), [scopes](https://developers.tiktok.com/doc/tiktok-api-scopes).

**Autorizar**

```
GET https://www.tiktok.com/v2/auth/authorize/
  ?client_key=<CLIENT_KEY>
  &response_type=code
  &scope=user.info.basic,user.info.stats,video.publish,video.list
  &redirect_uri=<REDIRECT_URI>
  &state=<CSRF>
```

- Escopos separados por vírgula.
- Redirect URIs: até 10, `https`, estáticas, menos de 512 caracteres, sem fragmento.
- PKCE (`code_challenge`, `code_challenge_method=S256`, `code_verifier`) é exigido só em apps mobile e desktop. O fluxo web não usa. ([login-kit-desktop](https://developers.tiktok.com/doc/login-kit-desktop), [oauth-get-a-user-access-token](https://developers.tiktok.com/doc/oauth-get-a-user-access-token))

**Trocar o código e renovar**

```
POST https://open.tiktokapis.com/v2/oauth/token/
Content-Type: application/x-www-form-urlencoded

client_key=<CLIENT_KEY>&client_secret=<CLIENT_SECRET>&code=<CODE>&grant_type=authorization_code&redirect_uri=<REDIRECT_URI>
```

Renovação: mesmo endpoint, com `grant_type=refresh_token&refresh_token=<REFRESH_TOKEN>`. Revogação: `POST https://open.tiktokapis.com/v2/oauth/revoke/`.

Resposta: `access_token`, `expires_in`, `refresh_token`, `refresh_expires_in`, `open_id`, `scope`, `token_type`.

**Validade**

| Token | Validade | Campo |
| --- | --- | --- |
| Access token | 2 horas | `expires_in` |
| Refresh token | 180 dias | `refresh_expires_in` |

- O refresh token é **rotativo**: cada renovação devolve um refresh token novo e invalida o anterior. Gravar sempre o mais recente. Usar um já substituído faz a renovação falhar e obriga o usuário a autorizar de novo.
- **INCONSISTÊNCIA NA DOC.** Os exemplos de JSON nas mesmas páginas ainda mostram `expires_in: 86400` e `refresh_expires_in: 31536000`, e o FAQ diz que os tokens "can be extended to a maximum of one year". Por isso, agendar a renovação a partir de `expires_in` e `refresh_expires_in` devolvidos, sem valores fixos no código. A própria doc recomenda isso.
- A referência diz "The refresh token is valid for 180 days after the initial issuance". **NÃO VERIFICADO** se a rotação reinicia a janela de 180 dias. Acredito que não reinicia, pela expressão "initial issuance". Planejar um fluxo de reautorização a cada 180 dias.

**Escopos**

| Escopo | Uso |
| --- | --- |
| `user.info.basic` | Identificação básica |
| `user.info.stats` | `follower_count`, `likes_count`, `video_count` |
| `video.publish` | Direct Post e consulta de status |
| `video.upload` | Envio como rascunho para a caixa de entrada do usuário |
| `video.list` | Listar e consultar vídeos públicos e suas métricas |
| `video.manage`, `video.collab` | Novos: editar ou apagar posts e gerenciar colaborações |

Não existe escopo de comentários.

### 3.2 Publicação

Fontes: [direct-post](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post), [query-creator-info](https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info), [media-transfer-guide](https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide), [get-video-status](https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status).

Cabeçalhos comuns: `Authorization: Bearer <ACCESS_TOKEN>` e `Content-Type: application/json; charset=UTF-8`.

**Passo 1: consultar o criador** (obrigatório pelas diretrizes antes de cada post)

```
POST https://open.tiktokapis.com/v2/post/publish/creator_info/query/
```

Resposta em `data`: `creator_username`, `creator_nickname`, `creator_avatar_url`, `privacy_level_options`, `comment_disabled`, `duet_disabled`, `stitch_disabled`, `max_video_post_duration_sec`.

**Passo 2: iniciar o post**

```
POST https://open.tiktokapis.com/v2/post/publish/video/init/

{
  "post_info": {
    "title": "Legenda do vídeo #hashtag @mencao",
    "privacy_level": "PUBLIC_TO_EVERYONE",
    "disable_duet": false,
    "disable_comment": false,
    "disable_stitch": false,
    "video_cover_timestamp_ms": 1000
  },
  "source_info": {
    "source": "FILE_UPLOAD",
    "video_size": 50000123,
    "chunk_size": 10000000,
    "total_chunk_count": 5
  }
}
```

- `privacy_level` é obrigatório e precisa estar em `privacy_level_options`: `PUBLIC_TO_EVERYONE`, `MUTUAL_FOLLOW_FRIENDS`, `FOLLOWER_OF_CREATOR`, `SELF_ONLY`.
- `title`: até 2200 caracteres (unidades UTF-16).
- Outros campos de `post_info`: `brand_content_toggle`, `brand_organic_toggle`, `is_aigc`.
- Alternativa de origem: `"source_info": {"source": "PULL_FROM_URL", "video_url": "https://..."}`. Exige domínio ou prefixo de URL verificado no portal, `https`, sem redirecionamento, e a URL precisa ficar acessível durante todo o download (tempo limite de 1 hora).
- Resposta: `data.publish_id` e, em `FILE_UPLOAD`, `data.upload_url` (válida por 1 hora).

**Passo 3: enviar o arquivo** (só em `FILE_UPLOAD`)

```
PUT {upload_url}
Content-Type: video/mp4
Content-Length: 10000000
Content-Range: bytes 0-9999999/50000123

<binário>
```

- Cada parte tem de 5 MB a 64 MB; a última pode chegar a 128 MB. Arquivo menor que 5 MB vai inteiro. Arquivo maior que 64 MB precisa ser dividido.
- De 1 a 1000 partes, enviadas em ordem. `total_chunk_count = floor(video_size / chunk_size)`; a sobra entra na última parte.
- Respostas: `206` (falta parte), `201` (completo), `416` (faixa inválida), `403` (URL expirada), `5xx` (repetir a parte).

**Passo 4: acompanhar**

```
POST https://open.tiktokapis.com/v2/post/publish/status/fetch/

{ "publish_id": "<PUBLISH_ID>" }
```

`data.status`: `PROCESSING_UPLOAD`, `PROCESSING_DOWNLOAD`, `SEND_TO_USER_INBOX`, `PUBLISH_COMPLETE`, `FAILED`. O campo `publicaly_available_post_id` (grafia da API) só aparece depois da moderação, e apenas para posts públicos. É esse ID que serve para consultar métricas.

Alternativa ao polling: webhooks `post.publish.complete`, `post.publish.failed`, `post.publish.publicly_available`, `post.publish.no_longer_publicaly_available` e `authorization.removed`. O callback precisa ser HTTPS e responder 200; a entrega é "pelo menos uma vez", com novas tentativas por até 72 h. ([webhooks-events](https://developers.tiktok.com/doc/webhooks-events))

Cancelar: `POST https://open.tiktokapis.com/v2/post/publish/cancel/`.

Envio como rascunho (o usuário finaliza no app do TikTok): `POST https://open.tiktokapis.com/v2/post/publish/inbox/video/init/`, escopo `video.upload`.

### 3.3 Especificações do vídeo

Fonte: [media-transfer-guide](https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide).

| Item | Valor |
| --- | --- |
| Contêiner | MP4 (recomendado), WebM, MOV |
| Codec | H.264 (recomendado), H.265, VP8, VP9 |
| Quadros | 23 a 60 FPS |
| Resolução | De 360 a 4096 pixels em cada lado |
| Tamanho | Até 4 GB |
| Duração | 3 min para todos os criadores; 5 ou 10 min para alguns. Teto da API: 10 min. Ler `max_video_post_duration_sec` |

### 3.4 Limites

Fontes: [content-sharing-guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines), [rate-limit](https://developers.tiktok.com/doc/tiktok-api-v2-rate-limit).

| Limite | Valor |
| --- | --- |
| App sem auditoria | "up to 5 users to post in a 24 hour window"; todas as contas precisam estar privadas no momento do post; só `SELF_ONLY` |
| Posts por conta | "typically around 15 posts per day/ creator account", compartilhado entre todos os apps que usam Direct Post |
| Criadores ativos por app | Teto em 24 h, definido pelas estimativas do formulário de auditoria |
| `/v2/post/publish/video/init/` | 6 requisições por minuto por token de usuário |
| `/v2/post/publish/creator_info/query/` | 20 por minuto por token |
| `/v2/post/publish/status/fetch/` | 30 por minuto por token |
| `/v2/user/info/`, `/v2/video/query/`, `/v2/video/list/` | 600 por minuto cada, janela deslizante de 1 minuto |

### 3.5 Erros comuns e classificação

Fontes: [direct-post](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post), [get-video-status](https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status), [error-handling](https://developers.tiktok.com/doc/tiktok-api-v2-error-handling), [oauth-error-handling](https://developers.tiktok.com/doc/oauth-error-handling).

O erro vem em `error.code` (texto), com `error.message` e `error.log_id`. Em sucesso, `error.code` é `ok`. A consulta de criador pode devolver erro de negócio com HTTP 200, então é preciso sempre ler `error.code`.

| Classe | Código | Ação |
| --- | --- | --- |
| Transitório | HTTP 5xx, `internal_error`, `fail_reason=internal`, `fail_reason=video_pull_failed` | Tentar de novo com backoff |
| Definitivo (conteúdo) | `invalid_param` / `invalid_params`, `privacy_level_option_mismatch`, `fail_reason` `file_format_check_failed`, `duration_check_failed`, `frame_rate_check_failed`, `picture_size_check_failed` | Corrigir e reenviar |
| Definitivo (configuração) | `url_ownership_unverified`, `unaudited_client_can_only_post_to_private_accounts` | Verificar domínio, ou passar na auditoria |
| Definitivo | `fail_reason=publish_cancelled`, `spam_risk_text`, `spam_risk` | Não repetir |
| Limite atingido | `rate_limit_exceeded` (HTTP 429) | Esperar a janela de 1 minuto |
| Limite atingido | `spam_risk_too_many_posts` | Limite diário da conta; reagendar para o dia seguinte |
| Limite atingido | `reached_active_user_cap` | Teto de criadores do app em 24 h; reagendar |
| Token inválido | `access_token_invalid` (HTTP 401), `invalid_grant` no refresh | Renovar; se falhar, pedir nova autorização |
| Permissão | `scope_not_authorized` (HTTP 401), `fail_reason=auth_removed` | Usuário precisa autorizar de novo |
| Bloqueio | `spam_risk_user_banned_from_posting` | Conta banida de postar; alertar o dono |

### 3.6 Métricas

Fontes: [video-query](https://developers.tiktok.com/doc/tiktok-api-v2-video-query), [video-list](https://developers.tiktok.com/doc/tiktok-api-v2-video-list), [video-object](https://developers.tiktok.com/doc/tiktok-api-v2-video-object), [get-user-info](https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info).

Por vídeo (escopo `video.list`, até 20 IDs por chamada):

```
POST https://open.tiktokapis.com/v2/video/query/?fields=id,title,like_count,comment_count,share_count,view_count

{ "filters": { "video_ids": ["<VIDEO_ID>"] } }
```

Listagem paginada: `POST https://open.tiktokapis.com/v2/video/list/?fields=...` com `{"max_count":20,"cursor":<CURSOR>}`. Só vídeos públicos.

Conta (escopo `user.info.stats`): `GET https://open.tiktokapis.com/v2/user/info/?fields=open_id,follower_count,likes_count,video_count`.

| Métrica pedida | Campo no TikTok | Observação |
| --- | --- | --- |
| Visualizações | `view_count` | |
| Curtidas | `like_count` | |
| Comentários | `comment_count` | |
| Compartilhamentos | `share_count` | |
| Salvamentos | **Não fornece** | O objeto de vídeo não tem campo de favoritos. `favorites_count` só existe na Research API |
| Seguidores ganhos | **Não fornece diretamente** | Só o total `follower_count`. Calcular o ganho guardando fotos diárias do total |

A listagem cobre só vídeos públicos. Como um post de app sem auditoria fica em `SELF_ONLY`, ele não deve aparecer em `/v2/video/list/` (inferência a partir da doc; não testado).

### 3.7 Comentários

**A plataforma developers.tiktok.com não oferece API de comentários para apps comuns.** Não há escopo nem endpoint de leitura ou resposta. O único endpoint de comentários ("Query Video Comments") pertence à Research API, restrita a pesquisa. ([scopes](https://developers.tiktok.com/doc/tiktok-api-scopes))

**NÃO VERIFICADO**: a TikTok API for Business (business-api.tiktok.com) pode ter endpoints de comentários para contas Business. Não foi conferida porque fica fora das fontes permitidas. Acredito que exista leitura e resposta de comentários lá, restrita a contas Business e com aprovação separada.

### 3.8 Revisão e auditoria do app

Fontes: [app-review-guidelines](https://developers.tiktok.com/doc/app-review-guidelines), [getting-started-faq](https://developers.tiktok.com/doc/getting-started-faq), [content-sharing-guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines), [add-a-sandbox](https://developers.tiktok.com/doc/add-a-sandbox).

São duas etapas distintas.

**App review** (para o app sair do sandbox)

- Prazo: "App review may take several days to two weeks after submission".
- Site oficial completo, que não seja só landing page ou tela de login, com links de Privacy Policy e Terms of Service visíveis sem abrir menu.
- Nome e ícone do app conforme as regras; o nome não pode descrever a função.
- Explicação de como cada produto e escopo é usado.
- Vídeo de demonstração do fluxo completo: até 5 vídeos, 50 MB cada, gravados no sandbox, com o domínio mostrado igual ao site informado.
- "Apps must not be for private or personal use."
- Sandbox: até 5 sandboxes e 10 contas de teste. "Sandbox mode does not offer access to Content Posting API for public videos".

**Auditoria do Content Posting API** (para postar em público)

- Sem auditoria: todo conteúdo fica privado (`SELF_ONLY`), até 5 usuários por 24 h, e as contas precisam estar privadas.
- Formulário: https://developers.tiktok.com/application/content-posting-api
- Prazo: **não publicado**.
- **Risco de reprovação.** As diretrizes listam como não aceitável: "A utility tool to help upload contents to the account(s) you or your team manages", e também apps que copiam conteúdo de outras plataformas. Um produto que só publica nas contas do próprio dono cai nessa descrição.
- Requisitos de interface conferidos na auditoria:
  - Mostrar o apelido do criador que vai receber o post.
  - Seletor de privacidade sem valor pré-selecionado, com as opções de `privacy_level_options`.
  - Opções de comentário, dueto e stitch desmarcadas por padrão, e desabilitadas quando o criador as bloqueou.
  - Chave de divulgação de conteúdo comercial ("Your brand" e "Branded content"). Conteúdo de marca não pode ser privado.
  - Texto de consentimento: "By posting, you agree to TikTok's Music Usage Confirmation" (e "Branded Content Policy" quando for conteúdo de marca).
  - Pré-visualização do vídeo, legenda editável, nenhuma marca-d'água adicionada pelo app.
  - Consentimento explícito do usuário antes de enviar, e aviso de que o processamento leva alguns minutos.
  - Respeitar `max_video_post_duration_sec`.

---

## 4. YouTube (Data API v3 e Analytics API)

### 4.1 Autorização

Fontes: [OAuth 2.0](https://developers.google.com/identity/protocols/oauth2), [web-server](https://developers.google.com/identity/protocols/oauth2/web-server), [videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert).

**Requisitos de conta**: a conta Google precisa ter um canal do YouTube. Sem canal, a API devolve `401 youtubeSignupRequired`. Contas de serviço não funcionam com a API do YouTube. ([errors](https://developers.google.com/youtube/v3/docs/errors))

**Autorizar**

```
GET https://accounts.google.com/o/oauth2/v2/auth
  ?client_id=<CLIENT_ID>
  &redirect_uri=<REDIRECT_URI>
  &response_type=code
  &scope=https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/yt-analytics.readonly
  &access_type=offline
  &prompt=consent
  &state=<CSRF>
```

- `access_type=offline` é o que faz o Google devolver o refresh token. Ele só vem na primeira troca; `prompt=consent` força a emissão de um novo.

**Trocar o código e renovar**

```
POST https://oauth2.googleapis.com/token
Content-Type: application/x-www-form-urlencoded

code=<CODE>&client_id=<CLIENT_ID>&client_secret=<CLIENT_SECRET>&redirect_uri=<REDIRECT_URI>&grant_type=authorization_code
```

Renovação: mesmo endpoint, com `grant_type=refresh_token&refresh_token=<REFRESH_TOKEN>&client_id=...&client_secret=...`.

**Escopos**

| Escopo | Uso |
| --- | --- |
| `https://www.googleapis.com/auth/youtube.upload` | `videos.insert` |
| `https://www.googleapis.com/auth/youtube.readonly` | Leitura; também exigido pela Analytics API |
| `https://www.googleapis.com/auth/youtube.force-ssl` | Responder comentários (`comments.insert`) |
| `https://www.googleapis.com/auth/yt-analytics.readonly` | Relatórios da Analytics API |

**Validade**

- Access token: cerca de 1 hora (o exemplo oficial mostra `expires_in: 3920`). Usar o `expires_in` devolvido.
- Refresh token: sem prazo fixo. Deixa de valer se o usuário revogar, se ficar 6 meses sem uso, ou se a conta passar de 100 refresh tokens para o mesmo cliente OAuth (o mais antigo é invalidado).
- **App com status "Testing" recebe refresh token que expira em 7 dias**, e fica limitado a 100 usuários de teste. ([OAuth 2.0](https://developers.google.com/identity/protocols/oauth2), [suporte Cloud](https://support.google.com/cloud/answer/15549945))

### 4.2 Publicação

Fontes: [videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert), [upload retomável](https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol), [recurso video](https://developers.google.com/youtube/v3/docs/videos).

**Passo 1: abrir a sessão**

```
POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json; charset=UTF-8
X-Upload-Content-Length: 50000123
X-Upload-Content-Type: video/*

{
  "snippet": {
    "title": "Título do vídeo",
    "description": "Descrição do vídeo",
    "tags": ["tag1", "tag2"],
    "categoryId": "22"
  },
  "status": {
    "privacyStatus": "public",
    "selfDeclaredMadeForKids": false,
    "containsSyntheticMedia": false
  }
}
```

Resposta: `200` com o cabeçalho `Location`, que é a URI da sessão.

**Passo 2: enviar o arquivo**

```
PUT <URI_DA_SESSAO>
Authorization: Bearer <ACCESS_TOKEN>
Content-Length: 50000123
Content-Type: video/*

<binário>
```

Resposta: `201` com o recurso `video`, incluindo o `id`.

**Retomar um envio interrompido**

- Em `500`, `502`, `503` ou `504`: consultar com `PUT <URI_DA_SESSAO>`, `Content-Length: 0` e `Content-Range: bytes */<TOTAL>`. A resposta `308` traz `Range: bytes=0-<N>`.
- Continuar com `Content-Range: bytes <N+1>-<TOTAL-1>/<TOTAL>`.
- Envio em partes: cada parte deve ser múltipla de 256 KB, exceto a última.
- `404` na URI da sessão significa sessão expirada: recomeçar do passo 1. Outros `4xx` são definitivos.

**Campos e regras**

| Campo | Regra |
| --- | --- |
| `snippet.title` | Até 100 caracteres; sem `<` e `>` |
| `snippet.description` | Até 5000 bytes |
| `snippet.tags[]` | Até 500 caracteres no total |
| `status.privacyStatus` | `public`, `unlisted` ou `private`. Padrão atual: `public` |
| `status.publishAt` | Agendamento. Só vale com `privacyStatus=private` e em vídeo nunca publicado |
| `status.selfDeclaredMadeForKids` | Declaração de conteúdo infantil |
| `status.containsSyntheticMedia` | Declaração de conteúdo gerado por IA |
| `paidProductPlacementDetails.hasPaidProductPlacement` | Desde 16/11/2026 não assume `false`. Para declarar que não há publicidade paga, enviar `false` explicitamente |
| Parâmetro `notifySubscribers` | Padrão `true` |

**Não existe parâmetro de API para marcar um vídeo como Short.** A classificação é automática (seção 4.3).

Depois do envio, acompanhar com `GET https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=<VIDEO_ID>`:

- `status.uploadStatus`: `uploaded`, `processed`, `failed`, `rejected`, `deleted`.
- `status.failureReason`: `codec`, `conversion`, `emptyFile`, `invalidFile`, `tooSmall`, `uploadAborted`.
- `status.rejectionReason`: `duplicate`, `copyright`, `claim`, `inappropriate`, `legal`, `length`, `termsOfUse`, `trademark`, `uploaderAccountClosed`, `uploaderAccountSuspended`.

Capa personalizada: `thumbnails.set` aceita Shorts desde 03/11/2026 e arquivos de até 50 MB desde 14/09/2026. ([revision history](https://developers.google.com/youtube/v3/revision_history))

### 4.3 Especificações do vídeo e regra de Shorts

Fontes: [Shorts de 3 minutos](https://support.google.com/youtube/answer/15424877), [visão geral de Shorts](https://support.google.com/youtube/answer/10059070), [limites de upload](https://support.google.com/youtube/answer/71673), [videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert).

| Item | Valor |
| --- | --- |
| Regra de Short | Vídeo enviado a partir de 15/10/2024 "with a square or vertical aspect ratio up to three minutes in length will be categorized as Shorts" |
| Para **não** virar Short | Usar proporção mais larga, como 16:9 |
| Resolução de Shorts | Até 1080p |
| Tamanho máximo | 256 GB (API) |
| Duração máxima geral | 15 min em conta não verificada; "256 GB or 12 hours, whichever is less" em conta verificada |
| MIME aceito | `video/*`, `application/octet-stream` |
| Restrição | Short com mais de 1 minuto e reivindicação ativa de Content ID é bloqueado globalmente |

- `#Shorts` no título ou na descrição: **NÃO VERIFICADO.** A documentação oficial atual não menciona a hashtag como critério. Acredito que não tenha efeito na classificação, que depende só de proporção e duração.
- Mesmo arquivo vertical de até 3 min enviado duas vezes pelo mesmo canal: pela regra documentada, os dois seriam classificados como Shorts, porque a regra só olha proporção e duração. A doc também registra `rejectionReason: duplicate`, então o segundo envio pode ser rejeitado. **NÃO VERIFICADO** em que condições a rejeição acontece; acredito que a detecção seja por conteúdo idêntico no mesmo canal. O adaptador deve tratar `rejected` com `duplicate` como erro definitivo.

### 4.4 Limites

Fontes: [custo de cota](https://developers.google.com/youtube/v3/determine_quota_cost), [cota e auditorias](https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits), [revision history](https://developers.google.com/youtube/v3/revision_history).

**Cota padrão do projeto**: "100 search.list calls, 100 videos.insert calls, and 10,000 units per day combined for all other endpoints". A cota zera à meia-noite do horário do Pacífico.

| Método | Custo |
| --- | --- |
| `videos.insert` | 1 unidade no bucket próprio "Video Uploads"; padrão de **100 chamadas por dia** |
| `videos.list` | 1 |
| `videos.batchGetStats` | 1, em bucket próprio |
| `videos.update` | 50 |
| `thumbnails.set` | 50 |
| `commentThreads.list`, `comments.list` | 1 |
| `comments.insert` | 50 |
| `channels.list` | 1 |

Histórico: o custo do upload caiu de cerca de 1600 para cerca de 100 unidades em 04/12/2025, e passou para bucket próprio em 01/06/2026.

**Limite por canal**: "we limit how many videos a channel can upload in a 24-hour period across desktop, mobile, and YouTube API. Limits may vary by country/region or channel history". O número não é publicado, nem para canal verificado nem para não verificado. Canais com recursos avançados liberados têm "higher daily upload limits". Estouro retorna `400 uploadLimitExceeded`, independente da cota do projeto. ([erros de upload](https://support.google.com/youtube/answer/10383400), [recursos avançados](https://support.google.com/youtube/answer/9891124))

Mais cota: pedir pelo "YouTube API Services - Audit and Quota Extension Form", que passa por auditoria de conformidade.

### 4.5 Erros comuns e classificação

Fontes: [errors](https://developers.google.com/youtube/v3/docs/errors), [videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert).

O erro vem em `error.errors[].reason`.

| Classe | HTTP / `reason` | Ação |
| --- | --- | --- |
| Transitório | 500, 502, 503, 504 | Retomar o envio com backoff exponencial |
| Transitório | 403 `rateLimitExceeded`, 429 `uploadRateLimitExceeded` | Backoff curto |
| Definitivo (conteúdo) | 400 `invalidTitle`, `invalidDescription`, `invalidTags`, `invalidCategoryId`, `invalidPublishAt`, `invalidVideoMetadata`, `mediaBodyRequired`, `invalidFilename` | Corrigir os metadados |
| Definitivo (pós-envio) | `uploadStatus=failed` ou `rejected` | Ler `failureReason` / `rejectionReason` |
| Sessão expirada | 404 na URI de sessão | Abrir nova sessão |
| Limite atingido | 403 `quotaExceeded` | Cota do projeto; esperar a meia-noite do Pacífico |
| Limite atingido | 400 `uploadLimitExceeded` | Limite diário do canal; reagendar em 24 h |
| Token inválido | 401 `authorizationRequired`; `invalid_grant` no refresh | Renovar; se falhar, pedir novo login |
| Permissão | 403 `insufficientPermissions`, `forbidden`, `forbiddenPrivacySetting` | Faltou escopo; reautorizar |
| Conta | 401 `youtubeSignupRequired`, 403 `authenticatedUserAccountSuspended`, `authenticatedUserAccountClosed` | Definitivo; alertar o dono |

### 4.6 Métricas

Fontes: [recurso video](https://developers.google.com/youtube/v3/docs/videos), [videos.batchGetStats](https://developers.google.com/youtube/v3/docs/videos/batchGetStats), [reports.query](https://developers.google.com/youtube/analytics/reference/reports/query), [métricas](https://developers.google.com/youtube/analytics/metrics), [channel reports](https://developers.google.com/youtube/analytics/channel_reports), [revision history da Analytics](https://developers.google.com/youtube/analytics/revision_history).

**Tempo real (Data API)**

```
GET https://www.googleapis.com/youtube/v3/videos?part=statistics&id=<ID1>,<ID2>
GET https://www.googleapis.com/youtube/v3/videos:batchGetStats?part=statistics&id=<ID1>,<ID2>
```

Campos: `statistics.viewCount`, `statistics.likeCount`, `statistics.commentCount`.

**Histórico e métricas privadas (Analytics API)**

```
GET https://youtubeanalytics.googleapis.com/v2/reports
  ?ids=channel==MINE
  &startDate=2026-11-01
  &endDate=2026-11-30
  &metrics=views,engagedViews,likes,comments,shares,subscribersGained,subscribersLost,videosAddedToPlaylists
  &dimensions=video
  &filters=video==<ID1>,<ID2>
  &sort=-views
  &maxResults=200
```

- Exige `yt-analytics.readonly` **e** `youtube.readonly`: "API requests to this method now require access to the https://www.googleapis.com/auth/youtube.readonly scope".
- O filtro `video==` aceita até 500 IDs. O relatório por vídeo (`dimensions=video`) exige `sort` e `maxResults` de até 200.
- Para separar Shorts: dimensão `creatorContentType` (`SHORTS`, `VIDEO_ON_DEMAND`, `LIVE_STREAM`, `STORY`).
- Os dados têm atraso de 48 a 72 horas. Para números em tempo real, a doc recomenda `videos.list`.

| Métrica pedida | Data API | Analytics API | Observação |
| --- | --- | --- | --- |
| Visualizações | `statistics.viewCount` | `views`, `engagedViews` | Ver mudanças de contagem abaixo |
| Curtidas | `statistics.likeCount` | `likes` | |
| Comentários | `statistics.commentCount` | `comments` | |
| Compartilhamentos | **Não fornece** | `shares` | Só na Analytics |
| Salvamentos | **Não fornece** | **Não há métrica de salvamento** | O mais próximo é `videosAddedToPlaylists`, que inclui "Assistir mais tarde" |
| Seguidores ganhos | **Não fornece** | `subscribersGained`, `subscribersLost` | Com filtro por vídeo, conta só inscrições feitas na página do vídeo |

Mudanças de contagem que afetam comparações históricas:

- 31/03/2025: `viewCount` de Shorts passou a contar cada início e repetição. `engagedViews` mantém a metodologia antiga.
- 27/08/2026: visualizações públicas contadas "the moment a video begins to play" em todos os formatos.
- 16/11/2026: co-visualizações (várias pessoas na mesma TV) entram em `viewCount`. `engagedViews` não inclui.

Custo de cota da Analytics API por chamada: **NÃO VERIFICADO.** A doc não publica. Acredito que tenha cota própria, separada da Data API, por ser um serviço distinto no Google Cloud.

### 4.7 Comentários

Fontes: [commentThreads.list](https://developers.google.com/youtube/v3/docs/commentThreads/list), [comments.insert](https://developers.google.com/youtube/v3/docs/comments/insert).

Ler (1 unidade):

```
GET https://www.googleapis.com/youtube/v3/commentThreads?part=snippet,replies&videoId=<VIDEO_ID>&maxResults=100&order=time
```

`maxResults` de 1 a 100 (padrão 20). Erro `403 commentsDisabled` quando o vídeo tem comentários desligados.

Responder (50 unidades, escopo `youtube.force-ssl`):

```
POST https://www.googleapis.com/youtube/v3/comments?part=snippet

{ "snippet": { "parentId": "<ID_DO_COMENTARIO_DE_PRIMEIRO_NIVEL>", "textOriginal": "Texto da resposta" } }
```

Erros: `commentTextRequired`, `commentTextTooLong`, `parentIdMissing`, `parentCommentNotFound`, `parentCommentIsPrivate`, `operationNotSupported`, `processingFailure`, `ineligibleAccount`, `forbidden`.

Atenção à cota: cada resposta custa 50 unidades, então 10.000 unidades diárias dão no máximo 200 respostas por dia, sem contar as outras chamadas.

### 4.8 Revisão e auditoria do app

Fontes: [cota e auditorias](https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits), [revision history](https://developers.google.com/youtube/v3/revision_history), [verificação de escopo sensível](https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification), [suporte Cloud](https://support.google.com/cloud/answer/15549945).

- **A trava de "privado" para projetos não verificados acabou em 02/11/2026.** "Videos uploaded through the videos.insert method from unverified API projects are no longer restricted to private viewing mode." Não é preciso auditoria para publicar vídeo público ou não listado dentro da cota padrão. Alguns envios ainda podem ficar privados por configuração da conta do criador.
- **Auditoria de conformidade**: só para pedir cota acima do padrão. Sem prazo publicado.
- **Verificação OAuth do Google** (processo separado, do Google Cloud):
  - App em "Testing": até 100 usuários de teste e refresh token de 7 dias.
  - App em "In production" sem verificação: tela de "app não verificado" e teto de 100 usuários novos no total.
  - O que apresentar: domínios autorizados com propriedade verificada no Google Search Console; página inicial; política de privacidade no mesmo domínio; justificativa para cada escopo; vídeo de demonstração do fluxo completo, incluindo a tela de consentimento.
  - Prazo: "sensitive scope verification process can take up to 10 days".
  - **NÃO VERIFICADO** se os quatro escopos do YouTube usados aqui são classificados como "sensíveis": a classificação aparece só no Google Cloud Console, não na doc. Acredito que sim, porque dão acesso a dados e ações na conta do usuário.

---

## 5. O que o dono do produto precisa providenciar

**Comum às quatro plataformas**

- Domínio próprio com HTTPS, usado no site, nas URLs de redirecionamento OAuth e na hospedagem dos vídeos.
- Site institucional público e completo, com links visíveis para Política de Privacidade e Termos de Uso.
- Política de privacidade em URL pública, sem bloqueio geográfico, que diga quais dados são coletados, para quê, e como pedir a exclusão.
- Um vídeo de demonstração por plataforma, mostrando o fluxo completo: login, tela de consentimento, publicação e resultado.

**Meta (Instagram e Facebook)**

- Conta de desenvolvedor Meta e um app no App Dashboard.
- Portfólio empresarial (Business portfolio). Obrigatório no Unified Login e na Business Verification.
- Business Verification concluída, se o app for atender contas de terceiros. Exige documentos da empresa. ([business-verification](https://developers.facebook.com/documentation/development/release/business-verification))
- Ícone 1024x1024, categoria do app e e-mail de contato.
- URL de política de privacidade "publicly available, easily accessible (including by our crawlers), and non-geoblocked". ([privacy-policy](https://developers.facebook.com/documentation/development/terms-and-policies/privacy-policy))
- Instruções de exclusão de dados na política de privacidade; opcionalmente, o callback de exclusão em HTTPS. ([data-deletion-callback](https://developers.facebook.com/documentation/development/create-an-app/app-dashboard/data-deletion-callback))
- Um screencast e uma descrição de uso para cada permissão pedida.
- Conta do Instagram convertida para profissional. Página do Facebook com a tarefa `CREATE_CONTENT` para quem autoriza.
- Hospedagem pública dos vídeos, com `robots.txt` liberando `facebookexternalhit/1.1`.
- Decisão de produto: se o app só publica em contas do próprio dono, basta dar papel no app a essas pessoas e ficar em Standard Access, sem App Review nem Business Verification. ([app-review do Instagram](https://developers.facebook.com/documentation/instagram-platform/app-review), [business-verification](https://developers.facebook.com/documentation/development/release/business-verification))

**TikTok**

- Conta e organização no portal developers.tiktok.com; app com Login Kit e Content Posting API (Direct Post ligado).
- Verificação de propriedade do domínio ou do prefixo de URL, para as URLs de Termos e Privacidade e para `PULL_FROM_URL`.
- Até 5 vídeos de demonstração, de até 50 MB cada, gravados no sandbox.
- Formulário de auditoria do Content Posting API, com estimativa de criadores por dia e telas que cumpram os requisitos de interface da seção 3.8.
- Posicionamento do produto: apresentar como ferramenta para criadores terceiros, não como utilitário para as contas do próprio time. Esse segundo caso é listado como não aceitável.
- Verificação de empresa no portal: a doc diz que é obrigatória para mini games, mini dramas e monetização. **NÃO VERIFICADO** se é exigida para o Content Posting API; acredito que não seja pré-requisito formal, mas que ajude na auditoria. Prazo da verificação: 1 a 3 dias úteis. ([verify-your-business](https://developers.tiktok.com/doc/verify-your-business))

**Google (YouTube)**

- Projeto no Google Cloud com "YouTube Data API v3" e "YouTube Analytics API" ativadas.
- Tela de consentimento OAuth preenchida: nome do app, e-mail de suporte, logotipo, página inicial, política de privacidade, domínios autorizados.
- Propriedade dos domínios verificada no Google Search Console.
- Cliente OAuth do tipo "Web application" com as URLs de redirecionamento.
- Mudar o status de publicação para "In production" antes de usar com contas reais, para não cair no refresh token de 7 dias.
- Canal do YouTube criado em cada conta que vai publicar.
- Formulário de auditoria e extensão de cota somente se precisar de mais de 100 uploads por dia no projeto.

---

## 6. Pontos não verificados

| # | Plataforma | Ponto | Em que acredito |
| --- | --- | --- | --- |
| 1 | Instagram | Limite de publicação: 100 ou 50 por 24 h (doc inconsistente) | 100 é o valor do guia mais recente; ler `content_publishing_limit` em tempo de execução |
| 2 | Instagram | Upload retomável com token do Instagram Login | Não funciona; usar `video_url` |
| 3 | Instagram | Métrica de conta `follower_count` | Legado; usar `follows_and_unfollows` |
| 4 | Meta | Prazo da Business Verification | Sem prazo oficial; reservar algumas semanas |
| 5 | Facebook | Tamanho máximo do arquivo de Reel | Não documentado; testar com arquivo real |
| 6 | Facebook | Código de erro ao estourar 30 Reels/dia | 4 ou 368; contar localmente |
| 7 | Facebook | Permissões exatas de `video_insights` (guia e referência divergem) | Pedir `pages_read_engagement`, `read_insights` e `pages_manage_engagement` |
| 8 | Facebook | `post_impressions_unique` ainda responde para Reels | Não; usar `post_total_media_view_unique` |
| 9 | Facebook | Exemplo oficial de `POST /{comment-id}/comments` | Funciona; a borda é documentada como "respostas a comentários" |
| 10 | Facebook | Métrica de salvamentos de Reels | Não existe |
| 11 | TikTok | Validade real dos tokens (texto diz 2 h e 180 dias; exemplos mostram 24 h e 365 dias) | Vale o texto; usar sempre `expires_in` e `refresh_expires_in` |
| 12 | TikTok | A rotação reinicia a janela de 180 dias do refresh token | Não reinicia; prever reautorização |
| 13 | TikTok | API de comentários na TikTok API for Business | Existe para contas Business, com aprovação separada; fora das fontes permitidas |
| 14 | TikTok | Prazo da auditoria do Content Posting API | Não publicado; semelhante ao app review |
| 15 | TikTok | Verificação de empresa exigida para Content Posting | Não é pré-requisito formal |
| 16 | YouTube | Efeito de `#Shorts` no título | Nenhum; a regra é proporção e duração |
| 17 | YouTube | Critério de rejeição por upload duplicado | Conteúdo idêntico no mesmo canal |
| 18 | YouTube | Número do limite diário de upload por canal | Não publicado; varia por país e histórico |
| 19 | YouTube | Escopos do YouTube classificados como "sensíveis" | Sim |
| 20 | YouTube | Custo de cota da Analytics API | Cota própria, separada da Data API |
| 21 | YouTube | Prazo da auditoria de cota | Não publicado |

## 7. Páginas que não abriram em texto bruto

Estas páginas oficiais da Meta não puderam ser baixadas como texto e foram lidas só por ferramenta com resumo automático (marcadas como "leitura indireta"). Convém reconferir no navegador:

- https://developers.facebook.com/docs/graph-api/guides/error-handling
- https://developers.facebook.com/docs/graph-api/overview/rate-limiting
- https://developers.facebook.com/docs/graph-api/reference/video/video_insights
- https://developers.facebook.com/docs/graph-api/reference/insights
- https://developers.facebook.com/docs/graph-api/reference/object/comments

Não abriram de forma alguma (substituídas por páginas irmãs):

- `developers.facebook.com/documentation/facebook-login/guides/access-tokens/expiration-and-extension` (usada a página "get-long-lived").
- `developers.facebook.com/documentation/development/release/tech-provider` (usada a página "access-verification").
- `developers.tiktok.com/doc/content-posting-api-faq` (página vazia; usados o FAQ geral e as diretrizes de compartilhamento).

Fora das fontes permitidas, e por isso não consultada: `business-api.tiktok.com` (TikTok API for Business).

## 8. Complementos conferidos na implementação (02/12/2026)

Achados nas páginas oficiais durante a implementação do login das redes (Onda 2). **TB** = lido no texto bruto da página; **LI** = leitura indireta (ferramenta com resumo); **NV** = não verificado. Onde este trecho diverge das seções 1 a 4, vale este.

### 8.1 Instagram

- **Conta** (TB, [get-started](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/get-started)): `GET https://graph.instagram.com/v27.0/me?fields=user_id,username`, com resposta `{"data":[{"user_id":"<IG_ID>","username":"..."}]}`. O código aceita também o objeto direto, e o mesmo vale para a resposta da troca do código (§1.1). Campos disponíveis (LI): `user_id` (id da conta profissional), `id` (id do usuário no app), `username`, `name`, `account_type` (`Business` ou `Media_Creator`), `profile_picture_url`, `followers_count`, `follows_count`, `media_count`.
- **Login** (LI, [business-login](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login/business-login)): `scope` aceita lista separada por vírgula; `force_reauth=true` força o login com as credenciais; cancelamento volta com `error=access_denied&error_reason=user_denied`; erro da troca: `{"error_type":"OAuthException","code":400,"error_message":"..."}`; `permissions` é texto separado por vírgula.
- **Renovação** (LI, [refresh_access_token](https://developers.facebook.com/documentation/instagram-platform/reference/refresh_access_token)): resposta `{access_token, token_type:"bearer", expires_in}`; não informa permissões. NV: o erro devolvido para token com menos de 24 h — por isso o sistema nem chama a rede nesse caso (usa a validade guardada).
- NV: formato do endereço público do perfil (o perfil fica sem link).
- **Escopos pedidos:** `instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights` (os de comentários ficam para a Onda 6).

**Unified Login (23/12/2026), o fluxo em uso.** Os itens acima, do Instagram Login, ficam como referência.

- **Configuração:** no caso de uso do Instagram do painel, "API com login unificado", criar a configuração de login e acrescentar `instagram_manage_insights` às permissões. O `config_id` é público e vai em Configurações → Integrações, com o ID e a chave do aplicativo da Meta. `scope` não acompanha `config_id`.
- **Conta:** o token é de usuário do sistema; `/me` não é a conta do Instagram. As contas liberadas vêm de `GET /me/assigned_instagram_accounts?fields=id,username`, e o perfil e os seguidores de `GET /<IG_ID>?fields=id,username,name,profile_picture_url,followers_count`.
- **Várias contas no mesmo login:** o bloco tem uma só. Reconexão e conferência usam a conta já conectada; conexão nova descarta as que já estão em outros blocos da área e, se sobrar mais de uma, recusa com `SINGLE_ACCOUNT_REQUIRED`.
- **Renovação:** não há. O token não vence por padrão; se a configuração limitar a 60 dias, a conexão pede reconexão ao vencer.
- **Escopos:** `instagram_basic`, `instagram_content_publish`, `instagram_manage_insights`, `instagram_manage_comments`. As concedidas são lidas de `debug_token` (§2.1); sem resposta, valem as esperadas.
- NV, a conferir no primeiro login real: `state` e `redirect_uri` (não citados nas páginas do Unified Login; usados como no fluxo C), a resposta de `debug_token` para esse token, `expires_in` na troca do código, e se as contas liberadas em logins sucessivos do mesmo portfólio se acumulam na lista.

### 8.2 Facebook

- **`/me`** (TB, [overview](https://developers.facebook.com/docs/graph-api/overview)): "endpoint especial que se traduz no ID do objeto da pessoa ou Página cujo token está sendo usado". O sistema usa `/me/accounts` (em vez de `/{user-id}/accounts`) e confere o token de uma Página com `/me?fields=id` (em vez de `debug_token`, que exigiria token do app).
- **Páginas** (TB, [getting-started](https://developers.facebook.com/documentation/pages-api/getting-started)): itens com `access_token`, `category`, `category_list`, `name`, `id`, `tasks`. Campos da Página (TB, [referência](https://developers.facebook.com/docs/graph-api/reference/page/)): `followers_count`, `fan_count`, `link`; (LI) `username`, `category`; `access_token` só vem se o usuário tem papel na Página; `picture` é uma borda.
- **Foto da Página:** pedida como `picture` dentro de `fields` — composição de três trechos oficiais (a borda `picture` da Página; o [guia de expansão](https://developers.facebook.com/docs/graph-api/guides/field-expansion), TB: `fields` aceita "fields or edges"; o formato `picture.data.url` do exemplo de usuário). Se a rede recusar o campo (erro 100), a listagem repete a chamada mínima do guia. As URLs de foto expiram (LI): atualizar o avatar de tempos em tempos.
- **Paginação** (TB, [results](https://developers.facebook.com/docs/graph-api/results)): cursores em `paging.cursors.after` e `paging.next`; sem `next`, é a última página.
- **Permissões** (TB, [referência](https://developers.facebook.com/docs/graph-api/reference/user/permissions/)): `GET /{user-id}/permissions` devolve `permission` e `status` (`granted`, `declined`, `expired`); `DELETE /{user-id}/permissions/{permission-name}` revoga UMA permissão. NV: desautorização total do app — por isso desconectar no Octopus apaga os tokens guardados, sem revogar na rede (revogar derrubaria outras conexões da mesma pessoa).
- **Token longo** (LI, [get-long-lived](https://developers.facebook.com/documentation/facebook-login/guides/access-tokens/get-long-lived)): resposta `{access_token, token_type, expires_in}`; token vencido não se troca ("You can not use an expired token to request a long-lived token"). NV: se trocar um token longo por outro estende a validade — a renovação do Facebook não é garantida; recusa definitiva vira "reconectar".
- **Limites** (TB, [rate-limiting](https://developers.facebook.com/docs/graph-api/overview/rate-limiting)): `estimated_time_to_regain_access` do cabeçalho `X-Business-Use-Case-Usage` vem em **minutos**. Não há menção a `Retry-After`.
- **Erros** (LI, [error-handling](https://developers.facebook.com/docs/graph-api/guides/error-handling)): além da tabela da §2.5, existem o código 3 (recurso ou permissão; classificado como PERMISSION) e o subcódigo 492.
- **Escopos pedidos:** `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `read_insights`, `pages_manage_engagement` (este por causa de `video_insights`, ponto 7 da §6; tirá-lo depois obrigaria todos a reconectar).

### 8.3 TikTok

- As páginas `developers.tiktok.com/doc/...` têm irmãs em `developers.tiktok.com/docs/en/...`.
- **Revogar** (TB, `/docs/en/oauth-revoke-a-user-access-token`): `POST https://open.tiktokapis.com/v2/oauth/revoke/`, formulário com `client_key`, `client_secret`, `token`; sucesso devolve corpo vazio.
- **Troca e renovação** (TB/LI): `scope` da resposta é lista separada por vírgula; `code_verifier` só para mobile e desktop (o fluxo web não usa PKCE); renovação com `client_key`, `client_secret`, `grant_type=refresh_token`, `refresh_token`.
- **Erros do OAuth** (LI, `/doc/oauth-error-handling`): `{error, error_description, log_id}`; `invalid_client` e semelhantes são tratados como erro desconhecido, para um segredo errado no servidor não marcar todas as conexões como expiradas.
- **Dados da conta** (TB/LI, `/doc/tiktok-api-v2-get-user-info`): `GET /v2/user/info/?fields=...`; o escopo depende do campo — `user.info.basic`: `open_id`, `union_id`, `avatar_url`, `display_name`; `user.info.profile`: `username`, `profile_deep_link`, `is_verified`, `bio_description`; `user.info.stats`: `follower_count`, `following_count`, `likes_count`, `video_count`. Desde a D15 (rascunho) o sistema pede também `user.info.profile` e lê o @ e o link do perfil daqui, porque `creator_info/query` exige `video.publish`, que não é mais pedido. Escopos pedidos: `user.info.basic,user.info.profile,user.info.stats,video.upload,video.list`.
- **Escopos pedidos:** `user.info.basic`, `user.info.stats`, `video.publish`, `video.list`.

### 8.4 YouTube / Google

- **Canal** (TB, [channels.list](https://developers.google.com/youtube/v3/docs/channels/list) e [recurso](https://developers.google.com/youtube/v3/docs/channels)): `GET /youtube/v3/channels?mine=true`; `snippet.title`, `snippet.customUrl`, `snippet.thumbnails.(default|medium|high).url`, `statistics.subscriberCount` (arredondado para 3 algarismos significativos), `statistics.hiddenSubscriberCount`. Conta Google sem canal: erro `youtubeSignupRequired` (TB, [errors](https://developers.google.com/youtube/v3/docs/errors)).
- **OAuth** (TB, [web-server](https://developers.google.com/identity/protocols/oauth2/web-server)): `login_hint` só aceita e-mail ou `sub` (não o id do canal); revogação em `https://oauth2.googleapis.com/revoke` com `token` — revogar o token de acesso revoga também o refresh token; `refresh_token_expires_in` só vem em acesso por tempo; a página não menciona `code_challenge` (sem PKCE). A resposta da renovação não traz `refresh_token` (LI): o guardado continua valendo.
- **Endereço do canal** (LI, [ajuda](https://support.google.com/youtube/answer/6180214)): `youtube.com/channel/<ID>` ou `youtube.com/@handle`.
- **Texto do vídeo** (TB, [videos](https://developers.google.com/youtube/v3/docs/videos)): `snippet.title` tem até 100 caracteres e `snippet.description` até 5000 bytes, e **ambos** recusam `<` e `>` (a tabela da §4.2 só citava o título). `snippet.tags[]`: até 500 caracteres no total, contando as vírgulas entre itens; tag com espaço conta como se estivesse entre aspas.
- **Escopos pedidos:** `youtube.upload`, `youtube.readonly`, `yt-analytics.readonly`.

### 8.5 Desconectar

Ao desconectar, o Octopus apaga os tokens guardados. No TikTok e no Google ele também revoga o acesso na rede, em melhor esforço, **somente quando a mesma conta não continua conectada em outro bloco ou área de trabalho** (revogar derrubaria a outra conexão). No Instagram e no Facebook não há revogação: a pessoa remove o aplicativo nas configurações da própria rede, se quiser. A conferir na homologação: dois canais do YouTube da mesma conta Google (contas de marca) — revogar um não deve afetar o outro.

### 8.6 TikTok: o que a tela de publicar precisa mostrar (conferido em 02/12/2026)

Fonte: [Content Sharing Guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines), seção "Required UX Implementation in Your App" (página atualizada em 30/11/2026). A auditoria do aplicativo confere estes pontos na tela; o Octopus os implementa na aba Publicar, no painel de cada conta do TikTok.

| Exigência | Como o TikTok descreve | No Octopus |
| --- | --- | --- |
| Conta de destino | Mostrar o apelido (nickname) do criador | Painel por conta, com o apelido vindo de `creator_info` |
| Conta impedida de postar agora | Interromper e pedir para tentar mais tarde | A conta sai do envio com o motivo |
| Duração | Conferir contra `max_video_post_duration_sec` de `creator_info` | Conferido na tela e de novo no adaptador |
| Privacidade | Escolha manual, sem valor padrão, só entre `privacy_level_options` | Seletor sem pré-seleção; publicar fica bloqueado até escolher |
| Comentário, dueto e stitch | Desmarcados por padrão; desabilitados quando a conta os bloqueou | Idem |
| Conteúdo comercial | Chave desligada por padrão; ligada, exige "Your brand" e/ou "Branded content"; sem opção marcada, publicar fica desabilitado, com o aviso "You need to indicate if your content promotes yourself, a third party, or both" | Idem, com o aviso traduzido |
| Rótulo | "Your brand": "Your photo/video will be labeled as 'Promotional content'"; "Branded content" (sozinho ou junto): "...labeled as 'Paid partnership'" | Aviso logo abaixo das opções |
| Conteúdo de marca × privado | "Branded content visibility cannot be set to private": com "Branded content" marcado, "only me" fica desabilitado | Idem, nos dois sentidos |
| Declaração antes do botão | Padrão e "Your brand": "By posting, you agree to TikTok's Music Usage Confirmation"; com "Branded content": "By posting, you agree to TikTok's Branded Content Policy and Music Usage Confirmation." | Texto em português com os nomes oficiais e os links abaixo, no painel e junto do botão Publicar |
| Depois de publicar | Avisar que o conteúdo pode levar alguns minutos para processar e aparecer no perfil | Aviso no painel e na página de acompanhamento |

Links obrigatórios (constantes `TIKTOK_MUSIC_USAGE_URL` e `TIKTOK_BRANDED_CONTENT_POLICY_URL` em `packages/shared/src/platforms.ts`):

- Music Usage Confirmation: `https://www.tiktok.com/legal/page/global/music-usage-confirmation/en`
- Branded Content Policy: `https://www.tiktok.com/legal/page/global/bc-policy/en`

Aplicativo ainda não auditado só publica com visibilidade `SELF_ONLY` (seção "Private Viewership" da mesma página). A página não exige mostrar o avatar e não traz o texto exato do aviso de processamento. A declaração está em português; se a revisão do TikTok pedir o texto em inglês, basta trocar as frases em `apps/web/src/features/publish/components/TiktokConsent.tsx`.

### 8.7 Complementos conferidos na implementação da publicação (02/12/2026)

Conferidos nas páginas oficiais pelos adaptadores de publicação (`apps/api/src/providers/publish/`). Nada aqui foi testado contra as redes reais: isso é a Onda 7 (homologação).

**TikTok**

- Situação do post ([get video status](https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status)): `data` traz `uploaded_bytes` e `downloaded_bytes`; `publicaly_available_post_id` é uma lista de inteiros de 64 bits (lida do texto bruto, para não arredondar); erros `invalid_publish_id` e `token_not_authorized_for_specified_publish_id` (400).
- Post privado não recebe id público, e post público só depois da moderação. Nesses casos o Octopus guarda o `publish_id` (começa com `v_`) como identificador da entrega, e as métricas daquele post ficam indisponíveis.
- Transferência do arquivo ([media transfer guide](https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide)): partes em sequência; 403 = `upload_url` vencida, 404 = tarefa de envio inexistente, 416 = intervalo errado; a resposta traz `Content-Range: bytes 0-{UPLOADED_BYTES}/{TOTAL}`. A página não diz se MB é 10^6 ou 2^20 (usado 10.000.000) nem os `Content-Type` aceitos.
- Direct Post ([referência](https://developers.tiktok.com/doc/content-posting-api-reference-direct-post)): `brand_content_toggle` é obrigatório; `upload_url` vale 1 h.
- Dados da conta ([creator info](https://developers.tiktok.com/doc/content-posting-api-reference-query-creator-info)): conta pública oferece `PUBLIC_TO_EVERYONE`, `MUTUAL_FOLLOW_FRIENDS` e `SELF_ONLY`; conta privada, `FOLLOWER_OF_CREATOR`, `MUTUAL_FOLLOW_FRIENDS` e `SELF_ONLY`; erros de negócio vêm com HTTP 200.
- Link do post: `share_url` do [objeto de vídeo](https://developers.tiktok.com/doc/tiktok-api-v2-video-object).

**YouTube**

- Envio retomável ([guia](https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol)): 308 sem `Range` = nada recebido; consultar uma sessão já concluída devolve a resposta final original; a validade da URI de sessão não é informada.
- `videos.insert` ([referência](https://developers.google.com/youtube/v3/docs/videos/insert)): `paidProductPlacementDetails` é `part` aceito, mas `hasPaidProductPlacement` não aparece na lista de propriedades graváveis dessa página; o [histórico de revisões](https://developers.google.com/youtube/v3/revision_history) diz que vale para `videos.insert`. O Octopus envia o campo; **a conferir com conta real**.
- Recusa por `invalidTitle`/`invalidDescription` é erro de conteúdo, sem nova tentativa.
- Link: `https://www.youtube.com/watch?v=<id>` nos dois destinos (não há formato oficial próprio para Shorts na API); `#Shorts` não é acrescentado ao texto.

**Facebook (Reels)**

- Fases do envio ([reels publishing](https://developers.facebook.com/docs/video-api/guides/reels-publishing/)): `not_started | in_progress | complete | error`; `publish_status` com `draft | error | published | scheduled`; o erro vem em `processing_phase.error.message`.
- Os parâmetros do passo de conclusão vão no corpo da requisição (o exemplo oficial usa a consulta), para o token não ficar na URL. **A conferir com conta real.**
- **Link do Reel: a documentação oficial não descreve como obtê-lo.** A resposta de conclusão é só `{"success": true}`, a consulta de situação não traz link, e a referência do nó Video hoje não lista `permalink_url` (a página avisa que descreve um recurso removido depois da v3.2). Por isso a entrega do Facebook fica publicada **sem link** ("Ver post" não aparece). Na homologação: consultar `GET /{video-id}?fields=permalink_url` com uma página real e, se responder, ligar no adaptador (`facebook.publish.ts`).

**Instagram (Reels)**

- Contêiner ([referência](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-container)): em `ERROR`, `status` carrega o subcódigo; não há campo com o id da mídia publicada. Se a resposta do `media_publish` se perde, o adaptador localiza a mídia pela mais antiga da conta com data a partir de 120 s antes do pedido (um post manual no mesmo intervalo pode ser confundido).
- `media_publish`: a referência cita 50 posts por 24 h. `GET /<IG_ID>/media` aceita `since`/`until`, sem ordem declarada.
- [IG Media](https://developers.facebook.com/docs/instagram-platform/reference/instagram-media): `permalink` e `timestamp` disponíveis; `caption` e `media_product_type` só com Facebook Login.
- Sem endereço público do vídeo (armazenamento local), a entrega falha com `STORAGE_PUBLIC_URL_REQUIRED`: em produção o Instagram exige o armazenamento S3 (decisão D12).

**Recurso que venceu no meio do envio** (contêiner expirado, sessão de envio inexistente, URL de envio vencida): o adaptador descarta o estado e devolve falha passageira, para o worker recomeçar sozinho. Só quando a rede recusou o vídeo é que a entrega falha como erro de conteúdo.


### 8.8 Complementos conferidos na implementação das métricas (02/12/2026)

O que cada rede fornece está em uma tabela só no código (`apps/api/src/providers/metrics/metrics-catalog.ts`); dela saem o "não disponível" do Dashboard e a máscara da simulação. **Salvamentos só existem no Instagram.** As quatro redes informam seguidores.

**Instagram**

- Resposta de insights: `{data:[{name, period:'lifetime', values:[{value}]}]}`; `total_value` só aparece com `breakdown`.
- Sem dados, a API devolve lista vazia em vez de 0; os números podem atrasar até 48 h.
- `views` está marcada como "em desenvolvimento" na referência.
- Seguidores: `GET /me?fields=user_id,followers_count`.

**Facebook (Reels)**

- `GET /<video-id>/video_insights` com `fb_reels_total_plays` (visualizações; `blue_reels_play_count` como reserva), `post_video_likes_by_reaction_type` e `post_video_social_actions`. Não há métrica de salvamento.
- As permissões divergem entre a referência (`pages_manage_engagement` + `read_insights`) e o guia (`pages_read_engagement`). **A conferir com conta real.**
- Erros documentados: 100, 104, 190, 200, 283, 80001.
- Página: `followers_count`, com `fan_count` como reserva.
- **Não verificado na documentação:** o código de erro para vídeo apagado (o adaptador sonda `GET /<id>?fields=id` quando os insights são recusados) e o formato exato de `post_video_likes_by_reaction_type` e `post_video_social_actions` (a leitura aceita objeto ou número).

**TikTok**

- `POST /v2/video/query/` aceita até 20 ids, com o escopo `video.list`; não há campo de favoritos (salvamentos).
- `follower_count` exige o escopo `user.info.stats`; a página avisa de um plano de migração desse campo.
- O `publish_id` (`v_…`) devolvido pelo Direct Post não serve nesse endpoint: o id público do vídeo só existe para post público e já moderado. Enquanto a entrega só tiver o `publish_id` (caso dos posts privados de aplicativo sem auditoria), as métricas ficam "não disponíveis", sem erro.
- **Não verificado na documentação:** a resposta para id inexistente (lista vazia é tratada como post apagado).

**YouTube (vídeo e Shorts)**

- `videos.list?part=statistics` custa 1 unidade de cota; as contagens vêm como texto; vídeo apagado responde `videoNotFound` (404).
- Compartilhamentos vêm da Analytics API (`reports?ids=channel==MINE&metrics=shares&filters=video==<id>`), em melhor esforço: sem dados, `rows` é omitido; falha que não seja de autenticação vira "não disponível".
- `subscriberCount` é arredondado para 3 algarismos significativos (e pode estar oculto, `hiddenSubscriberCount`): o ganho diário de canais grandes aparece em degraus.
- **Cota:** com a cadência atual (de hora em hora no primeiro dia, a cada 6 h até o 7º dia e diária até `METRICS_COLLECT_DAYS`), cada vídeo custa cerca de 71 unidades de `videos.list` em 30 dias. Com 100 envios por dia, a coleta sozinha chega perto de 7.100 das 10.000 unidades diárias do projeto. Se a cota apertar, reduza `METRICS_COLLECT_DAYS` ou peça aumento ao Google.

**Como o Octopus calcula**

- A primeira coleta acontece 10 minutos depois de publicado; depois, nos múltiplos do intervalo contados da publicação (atraso não acumula).
- Ganho do dia = acumulado de agora − soma dos ganhos dos dias anteriores. Um dia sem coleta aparece no dia da coleta seguinte; a soma sempre bate com o acumulado. Se a rede reduzir o acumulado (remoção de visualizações inválidas, por exemplo), o ganho do dia fica negativo.
- Erros da coleta nunca mudam a situação da entrega: post apagado para de ser medido; autenticação passa pela renovação do token; limite da rede espera o prazo informado (ou 15 min); falha passageira tenta de novo com espera crescente.

### 8.9 TikTok: envio como rascunho para a caixa de entrada (conferido em 03/12/2026)

Fontes: [upload-video](https://developers.tiktok.com/doc/content-posting-api-reference-upload-video), [get-started-upload-content](https://developers.tiktok.com/doc/content-posting-api-get-started-upload-content), [get-video-status](https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status), [content-sharing-guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines). Ainda **não implementado**: depende da resposta à pergunta P7 do planejamento.

- **Pedido**: `POST https://open.tiktokapis.com/v2/post/publish/inbox/video/init/`, escopo `video.upload`. O corpo tem só `source_info` (`source`: `FILE_UPLOAD` com `video_size`, `chunk_size`, `total_chunk_count`, ou `PULL_FROM_URL` com `video_url` em domínio verificado). **Não há `post_info`**: legenda, privacidade, comentários, dueto e stitch não são enviados; a pessoa define tudo no aplicativo do TikTok.
- **Resposta**: `data.publish_id` (exemplo `v_inbox_file~v2.123456789`) e `data.upload_url`, válida por uma hora.
- **Depois do envio**: a conta recebe uma notificação na caixa de entrada e conclui o post pelo fluxo de edição do TikTok. A doc não dá prazo para isso ("a time limit is not guaranteed for the content posting process").
- **Situação** (`/v2/post/publish/status/fetch/`): `PROCESSING_UPLOAD` ou `PROCESSING_DOWNLOAD` → `SEND_TO_USER_INBOX` (notificação enviada) → `PUBLISH_COMPLETE` (a pessoa abriu a notificação e publicou) ou `FAILED`. **NÃO VERIFICADO** se `publicaly_available_post_id` vem preenchido nesse fluxo; a doc avisa que um mesmo rascunho pode virar mais de um post.
- **Limites**: 6 pedidos de início por minuto por token; 30 consultas de situação por minuto; no máximo **5 rascunhos pendentes por conta em 24 horas** (`spam_risk_too_many_pending_share`, 403).
- **Restrições de aplicativo sem auditoria** (posts só privados, 5 usuários por 24 h, contas privadas): a doc as descreve na seção do Direct Post. As páginas do envio como rascunho não as mencionam. **NÃO VERIFICADO** na prática.
- **Aprovação**: o aplicativo precisa ter o escopo `video.upload` aprovado ("Your app must be approved for the `video.upload` scope") e cada conta precisa autorizá-lo, o que obriga a reconectar as contas ligadas só com `video.publish`. A doc não diz se a revisão do aplicativo basta nem como o sandbox trata esse fluxo. A regra geral da revisão ("Apps must not be for private or personal use", seção 3.8) continua valendo.


### 8.10 Facebook: vídeo comum de Página e link do post (conferido em 22/12/2026)

Fontes: [page/videos](https://developers.facebook.com/docs/graph-api/reference/page/videos/), [video-api/guides/publishing](https://developers.facebook.com/docs/video-api/guides/publishing), [video-api/overview](https://developers.facebook.com/docs/video-api/overview), [video/video_insights](https://developers.facebook.com/docs/graph-api/reference/video/video_insights/), [page-post](https://developers.facebook.com/docs/graph-api/reference/page-post/).

- **Quando**: vídeo com mais de 90 s (`FACEBOOK_REEL_MAX_SECONDS`) não cabe em Reel; o adaptador publica como vídeo comum da Página (decisão P8). O formato fica em `platformState.format` (`video`; ausente = `reel`).
- **Protocolo implementado** (referência `page/videos`): `POST https://graph.facebook.com/{versão}/{page-id}/videos` com o token da Página, em três fases de `upload_phase`. `start` (com `file_size`) devolve `video_id`, `upload_session_id`, `start_offset` e `end_offset`. `transfer` (multipart: `upload_session_id`, `start_offset`, `video_file_chunk`) devolve os próximos `start_offset`/`end_offset`; repete-se até `start_offset == end_offset`. `finish` (`upload_session_id`, `description`) devolve `success`. Há também `cancel`, que o adaptador não usa. O tamanho de cada parte é o que a rede pede (`end_offset - start_offset`), com teto local de 64 MiB.
- **Retomada**: os deslocamentos são gravados depois de cada parte; ao retomar, o envio continua de `start_offset`. Parte que falha é reenviada (a doc manda repetir a parte). Três respostas seguidas sem avanço viram falha passageira (`upload_stalled`).
- **Depois do `finish`**: `GET /{video-id}?fields=status` até `video_status = ready` (mesma consulta dos Reels).
- **Erros** (lista da referência): 6001 "tente de novo" (passageiro), 6000 "tente outro arquivo" e 382 "arquivo pequeno demais" (conteúdo), 389 (URL do vídeo), 368 (bloqueio), 190 (token), 200/210 (permissão), 100 (parâmetro).
- **Permissões**: tarefa `CREATE_CONTENT` na Página e `pages_manage_posts`, `pages_read_engagement`, `pages_show_list`. Nenhuma além das que o login já pede.
- **Divergência entre as páginas oficiais**: o guia de publicação descreve hoje outro fluxo, a Resumable Upload API (`POST /{app-id}/uploads`, `POST /upload:{id}` com token de USUÁRIO e cabeçalho `file_offset`, depois `POST /{page-id}/videos` com `fbuploader_video_file_chunk`). Esse fluxo exige o id do aplicativo e o token do usuário, que o adaptador não recebe. O protocolo em fases continua na referência `page/videos`. **NÃO VERIFICADO** em conta real se a Meta ainda aceita o protocolo em fases com token de Página em `graph.facebook.com`.
- **Host**: o guia usa `graph-video.facebook.com` no último passo; a visão geral da Video API diz que esse host foi descontinuado e que tudo vai para `graph.facebook.com`. O adaptador usa `graph.facebook.com`.
- **Tetos de tamanho e duração do vídeo comum**: **NÃO VERIFICADO**. Nenhuma das páginas acima informa. Os valores de `packages/shared` (240 min e 10 GB) não foram encontrados em fonte oficial; o comentário de lá cita uma seção "2.9" que não existe neste documento.
- **Link do post**: `GET /{video-id}?fields=permalink_url` devolve um caminho relativo (exemplo oficial: `/pagina/videos/773275220658768/`), que o adaptador completa com `https://www.facebook.com`. A referência do nó Video não lista o campo; ele aparece em exemplos oficiais. Se a rede não devolver, vale o endereço canônico `https://www.facebook.com/reel/{id}` (Reel) ou `https://www.facebook.com/{page-id}/videos/{id}/` (vídeo). **NÃO VERIFICADO** que esses dois endereços canônicos abram sempre. Entrega publicada sem link ganha o link na coleta de métricas seguinte.
- **Métricas do vídeo comum** (`/{video-id}/video_insights`): `total_video_views`, `total_video_reactions_by_type_total` e `total_video_stories_by_action_type`; as métricas de Reel (seção 8.8) não valem para ele. Permissões `read_insights` e `pages_read_engagement`. **NÃO VERIFICADO** o formato exato dos valores (a referência não traz exemplo de resposta).

### 8.11 TikTok: identificação do post do rascunho, webhook e lista de vídeos (conferido em 22/12/2026)

Fontes: [webhooks-overview](https://developers.tiktok.com/doc/webhooks-overview), [webhooks-verification](https://developers.tiktok.com/doc/webhooks-verification), [webhooks-events](https://developers.tiktok.com/doc/webhooks-events), [track-post-status](https://developers.tiktok.com/docs/en/content-posting-api-track-post-status), [video-list](https://developers.tiktok.com/doc/tiktok-api-v2-video-list), [video-object](https://developers.tiktok.com/doc/tiktok-api-v2-video-object).

O rascunho enviado (seção 8.9) só vira post quando a pessoa publica no aplicativo. O Octopus descobre o post por três caminhos; o primeiro que chegar vale e os outros não repetem nada (a troca `DRAFT_SENT → PUBLISHED` é condicional).

- **(a) Consulta de situação**: `/v2/post/publish/status/fetch/`; se vier `publicaly_available_post_id`, a entrega vira publicada. Continua **NÃO VERIFICADO** se esse campo vem no fluxo de rascunho.
- **(b) Webhook**: endereço `{APP_URL}/api/v1/webhooks/tiktok`, cadastrado no Developer Portal do aplicativo (precisa ser HTTPS). O aplicativo recebe todos os eventos; não há assinatura por evento. O TikTok espera resposta 200 imediata, reenvia por até 72 horas com espera crescente e entrega "pelo menos uma vez".
  - Corpo: `client_key`, `event`, `create_time`, `user_openid` e `content` (um TEXTO JSON).
  - Assinatura: cabeçalho `TikTok-Signature: t=<tempo>,s=<assinatura>`; a assinatura é o HMAC-SHA256 de `<tempo>.<corpo bruto>` com o `client_secret`. O exemplo oficial está em hexadecimal; a doc não fixa a codificação nem uma tolerância de tempo. **Decisão local**: aceitar até 73 h no passado (cobre os reenvios) e 5 min no futuro. **NÃO VERIFICADO** se o reenvio é assinado de novo.
  - Eventos usados: `post.publish.publicly_available` (`publish_id`, `post_id`: vira publicada), `post.publish.complete` (`publish_id`: adianta o acompanhamento; "um `publish_id` pode gerar mais de um post"), `post.publish.failed` (`publish_id`, `reason`), `post.publish.no_longer_publicaly_available` (`publish_id`, `post_id`: registra e adianta a coleta) e `authorization.removed` (`reason` de 0 a 5: a conexão passa a pedir reconexão). `post.publish.inbox_delivered` é ignorado. Em envios como rascunho, `publish_type` é `INBOX_SHARE`.
  - A doc não diz o tipo de `post_id` nem traz exemplo de corpo. O Octopus lê o valor direto do texto, sem passar por número (ids acima de 2^53 perderiam dígitos).
  - O aviso é ignorado se `client_key` não for o do aplicativo configurado. Avisos repetidos são reconhecidos pelo hash do corpo (guardado por 73 h).
- **(c) Lista de vídeos** (reserva): `POST /v2/video/list/?fields=id,create_time,share_url,duration`, escopo `video.list` (o login já pede), `max_count` até 20, do mais novo para o mais antigo, só vídeos públicos. Usada só depois que a situação diz `PUBLISH_COMPLETE` sem id. O casamento é conservador: vídeo criado depois do envio, que não pertence a outra entrega, único candidato, nenhum outro rascunho pendente da mesma conta e duração igual (±2 s) à do arquivo. Em caso de dúvida não casa e segue acompanhando.
- **Link do post**: `share_url` do objeto Video (aceito só em `https`). Sem ele, `https://www.tiktok.com/@{usuário}/video/{id}`; **NÃO VERIFICADO** em fonte oficial que esse formato seja estável.
- **Páginas que recusaram leitura automática** (403): parte dos endereços `/doc/...`; os equivalentes em `/docs/en/...` abriram.
