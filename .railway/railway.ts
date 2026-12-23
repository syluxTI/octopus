// .railway/railway.ts — infraestrutura do Octopus no Railway, como código.
//
// FORMATO: "Infrastructure as Code" do Railway (docs.railway.com/infrastructure-as-code). O antigo
// railway.json/railway.toml está depreciado: serviços novos não podem usá-lo e a leitura termina em 01/01/2027.
// O Railway NÃO lê este arquivo durante a publicação: ele é aplicado pela CLI, com revisão humana do plano:
//
//   npm install --no-save railway     (SDK só para a CLI avaliar este arquivo; conferido com a versão 3.20.3)
//   railway login && railway link     (CLI 5.42.1 ou mais nova; escolha o projeto e o ambiente de produção)
//   railway config plan               (mostra o que mudaria; não altera nada)
//   railway config apply              (aplica depois da confirmação)
//
// Passo a passo, variáveis e o que fazer no painel: docs/DEPLOY.md. Nenhum segredo fica aqui: segredos são
// definidos no painel (variáveis compartilhadas do projeto ou do serviço) e este arquivo só aponta para eles.
//
// ATENÇÃO: o arquivo descreve o projeto inteiro. Recurso que existir no Railway e não estiver aqui aparece no
// plano como remoção. Leia o plano antes de aplicar e nunca use --yes --confirm-destructive sem ler.
//
// Legenda:  [DOC]  conferido na documentação oficial ou nas tipagens do SDK (02/12/2026)
//           [CONF] a conferir no primeiro `railway config plan` (o plano B está em docs/DEPLOY.md)
import { defineRailway, github, image, postgres, preserve, project, redis, service, volume } from 'railway/iac';

// Repositório do GitHub conectado ao Railway ("organização/repositório") e o ramo publicado. ÚNICO ponto a editar.
const REPOSITORIO = 'syluxTI/octopus';
const RAMO = 'main';

// Porta interna da API e do worker (a mesma da imagem). O serviço web e as verificações de saúde usam esta porta.
const PORTA_API = '3433';
// Porta do Caddy no serviço web: é a porta de destino do domínio público.
const PORTA_WEB = '8080';

// Sem rootDirectory: o contexto do build é a RAIZ do monorepo (os Dockerfiles copiam packages/shared).
const fonte = () => github(REPOSITORIO, { branch: RAMO });

// Só reconstrói um serviço quando muda algo que a imagem dele usa.
const COMUM = ['/packages/shared/**', '/package.json', '/package-lock.json', '/tsconfig.base.json', '/.dockerignore'];
const MUDANCAS_API = ['/apps/api/**', '/deploy/docker/**', ...COMUM];
const MUDANCAS_WEB = ['/apps/web/**', ...COMUM];

export default defineRailway((ctx) => {
  // ── Dados ────────────────────────────────────────────────────────────────────────────────────────────────
  // [DOC] Bancos gerenciados, com volume próprio e endereço na rede privada (DATABASE_URL / REDIS_URL).
  const db = postgres('Postgres');
  const cache = redis('Redis');

  // RabbitMQ: não há recurso gerenciado; é um serviço a partir da imagem oficial, com volume para as filas.
  const filaDados = volume('rabbitmq-volume', { sizeMB: 5000, region: 'sfo' });
  const fila = service('rabbitmq', {
    source: image('rabbitmq:4-management-alpine'), // [DOC] a mesma imagem do ambiente de desenvolvimento
    volumeMounts: { '/var/lib/rabbitmq': filaDados }, // [DOC]
    deploy: { restartPolicyType: 'ALWAYS' },
    env: {
      // Nome antigo do sistema, mantido: o usuário só é criado na primeira subida, com o volume vazio.
      RABBITMQ_DEFAULT_USER: 'polvo',
      RABBITMQ_DEFAULT_PASS: preserve(), // segredo: defina no painel antes da primeira publicação (só letras e números)
      // ATENÇÃO: o RabbitMQ só cria o usuário na PRIMEIRA subida com o volume vazio. Se subir antes de a senha
      // existir, a senha definida depois é ignorada: é preciso recriar o volume (foi o que aconteceu em 22/12/2026).
      // O RabbitMQ guarda os dados por nome do nó; o nome da máquina muda a cada publicação. Fixo, para o
      // volume continuar valendo.
      RABBITMQ_NODENAME: 'rabbit@localhost', // [CONF]
      // Endereço completo para API e worker, montado com as referências do próprio Railway (${{ ... }}).
      // [CONF] texto literal com ${{ }}: a documentação de variáveis garante a sintaxe; falta ver no plano.
      AMQP_URL: 'amqp://${{RABBITMQ_DEFAULT_USER}}:${{RABBITMQ_DEFAULT_PASS}}@${{RAILWAY_PRIVATE_DOMAIN}}:5672',
    },
    // Sem domínio público e sem proxy TCP: só a rede privada alcança a fila.
  });

  // Vídeos (decisão P6 de 22/12/2026): armazenamento S3 EXTERNO e gratuito (Backblaze B2 ou Cloudflare R2, 10 GB),
  // em vez do bucket do Railway, que é cobrado por uso. As credenciais ficam em variáveis compartilhadas do projeto
  // (S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_FORCE_PATH_STYLE); o passo a passo
  // está em docs/DEPLOY.md, seção 6. Para usar um bucket do Railway, crie-o no painel e aponte as mesmas variáveis.

  // ── Ambiente comum a API e worker (validado por apps/api/src/config/env.ts) ────────────────────────────────
  // ctx.shared.NOME aponta para uma VARIÁVEL COMPARTILHADA do projeto (não a cria): definida uma vez no painel,
  // vale igual para API e worker. Isso importa: com TOKEN_ENCRYPTION_KEYS diferentes entre os dois, o worker
  // não conseguiria ler os tokens que a API gravou. [DOC] compila para ${{shared.NOME}}.
  const ambiente = {
    APP_ENV: 'production',
    NODE_ENV: 'production',
    HOST: '::', // IPv4 + IPv6 (rede privada do Railway)
    PORT: PORTA_API,
    COOKIE_SECURE: 'true',
    APP_URL: ctx.shared.APP_URL, // https://<domínio público do web>, sem barra no fim
    APP_SECRET: ctx.shared.APP_SECRET,
    TOKEN_ENCRYPTION_KEYS: ctx.shared.TOKEN_ENCRYPTION_KEYS,

    // [DOC] referências tipadas a outros recursos
    DATABASE_URL: db.env.DATABASE_URL,
    REDIS_URL: cache.env.REDIS_URL,
    AMQP_URL: fila.env.AMQP_URL,

    // Armazenamento S3 (obrigatório com API e worker em serviços separados; a API se recusa a subir sem ele).
    STORAGE_DRIVER: 's3',
    S3_ENDPOINT: ctx.shared.S3_ENDPOINT,
    S3_REGION: ctx.shared.S3_REGION,
    S3_BUCKET: ctx.shared.S3_BUCKET,
    S3_ACCESS_KEY_ID: ctx.shared.S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY: ctx.shared.S3_SECRET_ACCESS_KEY,
    S3_FORCE_PATH_STYLE: ctx.shared.S3_FORCE_PATH_STYLE,
    // Decisão P6: os vídeos ficam guardados até o espaço chegar perto do teto do plano gratuito (10 GB); aí o
    // worker remove o arquivo dos mais antigos já publicados (histórico, miniatura e métricas continuam).
    STORAGE_QUOTA_BYTES: '10000000000',

    // Páginas públicas de Privacidade, Termos e Exclusão de dados (exigidas pelas plataformas).
    LEGAL_COMPANY_NAME: ctx.shared.LEGAL_COMPANY_NAME,
    LEGAL_CONTACT_EMAIL: ctx.shared.LEGAL_CONTACT_EMAIL,

    // Simulação das redes: proibida em produção (a API se recusa a subir com true).
    PROVIDERS_SIMULATION: 'false',

    // As chaves dos aplicativos das redes e da IA NÃO ficam aqui: o Admin as grava pela tela, em
    // Configurações → Integrações (cifradas no banco com TOKEN_ENCRYPTION_KEYS; valem na API e no worker sem
    // nova publicação). Quem preferir variáveis pode criar META_APP_ID/META_APP_SECRET, INSTAGRAM_APP_ID/
    // INSTAGRAM_APP_SECRET/INSTAGRAM_LOGIN_CONFIG_ID, TIKTOK_CLIENT_KEY/TIKTOK_CLIENT_SECRET, GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET e
    // ANTHROPIC_API_KEY como variáveis compartilhadas e apontá-las aqui (ctx.shared.NOME): elas servem de reserva,
    // e o que for gravado pela tela tem precedência.
  };

  // ── API ──────────────────────────────────────────────────────────────────────────────────────────────────
  const api = service('api', {
    source: fonte(),
    build: { builder: 'DOCKERFILE', dockerfilePath: 'apps/api/Dockerfile', watchPatterns: MUDANCAS_API }, // [DOC]
    // [DOC] Pré-publicação: roda entre o build e a troca de versão, em contêiner separado, na rede privada e com
    // as variáveis do serviço. Se falhar, a publicação não prossegue e a versão anterior continua no ar.
    // `octopus prepare` = prisma migrate deploy + bootstrap (idempotente). Só a API roda; o worker não.
    preDeploy: 'octopus prepare',
    // SEM comando de início: vale o da imagem (tini + octopus start). [DOC] Definir um comando de início aqui
    // substituiria o ENTRYPOINT da imagem.
    healthcheck: '/api/v1/health/ready', // [DOC] 200 só com banco, Redis e RabbitMQ respondendo
    healthcheckTimeout: 180,
    deploy: {
      preDeployTimeoutSeconds: 600,
      restartPolicyType: 'ON_FAILURE',
      restartPolicyMaxRetries: 10,
      drainingSeconds: 30, // tempo entre o SIGTERM e o encerramento forçado
      overlapSeconds: 5,
    },
    env: {
      ...ambiente,
      PROCESS_ROLE: 'api',
      // Obrigatória em produção no processo que atende HTTP. Caminho: navegador -> borda do Railway -> Caddy
      // (serviço web) -> API. O Caddy entrega à API UM único endereço em X-Forwarded-For (o IP do cliente que ele
      // apurou), então a API confia em exatamente 1 salto. Como conferir: docs/DEPLOY.md.
      TRUST_PROXY: '1',
      // Administrador e área iniciais: lidos só pelo bootstrap da pré-publicação. preserve() = o valor é
      // definido no painel e este arquivo não o apaga. Remova ADMIN_INITIAL_PASSWORD depois do primeiro acesso.
      ADMIN_EMAIL: preserve(),
      ADMIN_NAME: preserve(),
      ADMIN_INITIAL_PASSWORD: preserve(),
      WORKSPACE_NAME: preserve(),
    },
    // Sem domínio público: a API só é alcançada pelo serviço web (mesma origem, cookie sem CORS).
  });

  // ── Worker (mesma imagem, papel worker: filas e agendador) ───────────────────────────────────────────────
  const worker = service('worker', {
    source: fonte(),
    build: { builder: 'DOCKERFILE', dockerfilePath: 'apps/api/Dockerfile', watchPatterns: MUDANCAS_API },
    // O worker não atende HTTP, mas abre um servidor de saúde em PORT com os mesmos caminhos.
    healthcheck: '/health/ready', // [CONF] verificação de saúde em serviço sem domínio público
    healthcheckTimeout: 180,
    deploy: {
      restartPolicyType: 'ON_FAILURE',
      restartPolicyMaxRetries: 10,
      // No SIGTERM o worker para de consumir e termina o que está em andamento (envio de vídeo a uma rede).
      drainingSeconds: 60,
    },
    env: {
      ...ambiente,
      PROCESS_ROLE: 'worker',
    },
  });

  // ── Web (Caddy: front estático + /api para a API) ────────────────────────────────────────────────────────
  const web = service('web', {
    source: fonte(),
    build: { builder: 'DOCKERFILE', dockerfilePath: 'apps/web/Dockerfile', watchPatterns: MUDANCAS_WEB },
    healthcheck: '/healthz', // responde o próprio Caddy, sem depender da API
    healthcheckTimeout: 60,
    deploy: {
      restartPolicyType: 'ON_FAILURE',
      restartPolicyMaxRetries: 10,
      drainingSeconds: 15, // maior que o grace_period (10 s) do Caddyfile
      overlapSeconds: 5,
    },
    env: {
      PORT: PORTA_WEB,
      // [DOC] API pela rede privada: referência tipada ao nome interno do serviço + a porta fixa da imagem.
      API_HOST: api.env.RAILWAY_PRIVATE_DOMAIN,
      API_PORT: PORTA_API,
      // [DOC] A borda do Railway informa o IP do cliente em X-Real-IP (é o cabeçalho padrão do Caddyfile).
      // [CONF] De quais endereços a borda chega ao contêiner não está documentado: por isso qualquer origem
      // conta como proxy confiável aqui. Só é seguro porque o serviço não é alcançável de fora a não ser pela
      // borda. Confira no primeiro acesso (docs/DEPLOY.md, "IP do cliente") e, se puder, restrinja à faixa vista.
      TRUSTED_PROXIES: '0.0.0.0/0 ::/0',
    },
    // Domínio próprio (opcional aqui; também pode ser criado no painel). O domínio gerado *.up.railway.app não
    // entra neste arquivo: é criado no painel, apontando para a porta 8080.
    // domains: [{ domain: 'octopus.seudominio.com.br', port: 8080 }],
  });

  // O nome é só um rótulo: quem escolhe o projeto é o `railway link`.
  return project('octopus', { resources: [db, cache, fila, filaDados, api, worker, web] });
});
