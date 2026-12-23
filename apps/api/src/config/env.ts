import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * Variáveis de ambiente da API/worker, validadas por Zod no boot.
 * Defaults seguros para o ambiente LOCAL; com APP_ENV=production valem as regras duras de `superRefine`
 * (segredos fortes e diferentes dos exemplos, cookie seguro, APP_URL https, simulação desligada).
 * Uma imagem de produção (NODE_ENV=production) não assume ambiente nenhum: APP_ENV tem de vir declarado,
 * para que um esquecimento não ponha no ar os segredos de desenvolvimento (ver `loadEnv`).
 *
 * Pertence à coordenação: precisa de uma variável nova? Relate; não altere por conta própria.
 */

/** Variável vazia (`FOO=`) conta como ausente. */
const blankAsUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankAsUndefined, schema.optional());

/** "true"/"false" (e 1/0). Qualquer outro valor é erro. */
const boolean = (fallback: boolean) =>
  z.preprocess((value) => {
    const text = blankAsUndefined(value);
    if (typeof text !== 'string') return text;
    const normalized = text.trim().toLowerCase();
    if (['true', '1', 'yes'].includes(normalized)) return true;
    if (['false', '0', 'no'].includes(normalized)) return false;
    return text;
  }, z.boolean().default(fallback));

const int = (fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.preprocess(blankAsUndefined, z.coerce.number().int().min(min).max(max).default(fallback));

const text = (fallback: string) => z.preprocess(blankAsUndefined, z.string().trim().min(1).default(fallback));

/** Valores de exemplo/desenvolvimento: NUNCA aceitos em produção. */
export const DEV_APP_SECRET = 'dev-only-app-secret-nao-usar-em-producao-0123456789';
/** Chave de cifra dos tokens das redes só para desenvolvimento: "<id>:<32 bytes em base64>". */
export const DEV_TOKEN_ENCRYPTION_KEYS = 'dev:ZGV2LW9ubHktcG9sdm8tdG9rZW4ta2V5LTMyYnl0ZXM=';
export const EXAMPLE_SECRETS: readonly string[] = [
  DEV_APP_SECRET,
  'troque-por-um-segredo-aleatorio-com-pelo-menos-32-caracteres',
  'changeme',
];
export const DEV_ADMIN_PASSWORD_EXAMPLES: readonly string[] = [
  'Octopus#Local2026!',
  'Polvo#Local2026!',
  'troque-esta-senha-agora',
];

const MIN_SECRET_LENGTH = 32;

/** Papel do processo: `api` (HTTP), `worker` (filas e agendador) ou `all` (os dois; padrão em desenvolvimento). */
export const PROCESS_ROLES = ['api', 'worker', 'all'] as const;
export type ProcessRole = (typeof PROCESS_ROLES)[number];

export const envSchema = z
  .object({
    APP_ENV: z.enum(['local', 'production']).default('local'),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PROCESS_ROLE: z.preprocess(blankAsUndefined, z.enum(PROCESS_ROLES).default('all')),
    PORT: int(3433, 1, 65535),
    /** '::' = todas as interfaces (IPv6 e, em Linux dual-stack, IPv4). */
    HOST: text('::'),
    APP_NAME: text('Octopus'),
    /**
     * Origem pública do sistema (o front; em produção o Caddy repassa /api para a API na mesma origem).
     * Usada na checagem de Origin (CSRF) e para montar o endereço de retorno do OAuth:
     * `${APP_URL}/api/v1/oauth/<rede>/callback`. Sem barra final.
     */
    APP_URL: z
      .url({ protocol: /^https?$/, error: 'APP_URL inválida' })
      .default('http://127.0.0.1:5273')
      .transform((value) => value.replace(/\/+$/, '')),
    /** Número de proxies confiáveis à frente da API (Railway/Caddy = 1). 0 = nenhum. */
    TRUST_PROXY: int(0, 0, 10),
    COOKIE_SECURE: boolean(false),
    /** Só desenvolvimento: origens extras com credenciais (separadas por vírgula). Ignorado em produção. */
    CORS_ORIGINS: optional(z.string()),
    // Um lote no máximo do contrato (20 vídeos com 5 textos + 500 alvos com opções) passa de 500 kB.
    JSON_BODY_LIMIT: text('2mb'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    SWAGGER_ENABLED: boolean(false),

    // ── Banco, cache e fila ────────────────────────────────────────────────
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/, error: 'DATABASE_URL inválida' }),
    DATABASE_POOL_MAX: int(10, 1, 100),
    REDIS_URL: z
      .url({ protocol: /^rediss?$/, error: 'REDIS_URL inválida' })
      .default('redis://127.0.0.1:6399'),
    /** Prefixo de todas as chaves e canais no Redis (isola ambientes e testes). */
    REDIS_PREFIX: text('octopus'),
    AMQP_URL: z
      .url({ protocol: /^amqps?$/, error: 'AMQP_URL inválida' })
      .default('amqp://polvo:polvo@127.0.0.1:5682'),
    /** Prefixo de exchanges e filas no RabbitMQ (isola ambientes e testes). */
    AMQP_PREFIX: text('octopus'),

    // ── Segredos ───────────────────────────────────────────────────────────
    /** Deriva o CSRF e assina o `state` do OAuth. >= 32 caracteres em produção. */
    APP_SECRET: text(DEV_APP_SECRET),
    /**
     * Chaves de cifra dos tokens das redes (AES-256-GCM): "<id>:<base64 de 32 bytes>", separadas por vírgula.
     * A PRIMEIRA cifra; todas decifram (troca de chave sem perder conexões). Gere com:
     * node -e "console.log('k1:' + require('crypto').randomBytes(32).toString('base64'))"
     */
    TOKEN_ENCRYPTION_KEYS: text(DEV_TOKEN_ENCRYPTION_KEYS),

    // ── Sessão e limites ───────────────────────────────────────────────────
    SESSION_IDLE_HOURS: int(12, 1, 24 * 30),
    SESSION_ABSOLUTE_HOURS: int(24 * 7, 1, 24 * 90),
    THROTTLE_ANON_PER_MINUTE: int(120, 1),
    THROTTLE_USER_PER_MINUTE: int(900, 1),
    LOGIN_MAX_FAILURES: int(5, 1),
    LOGIN_WINDOW_MINUTES: int(15, 1),
    LOGIN_BLOCK_MINUTES: int(15, 1),

    // ── Administrador e área de trabalho iniciais (comando `bootstrap`, idempotente) ──
    ADMIN_EMAIL: optional(z.string().trim().toLowerCase().pipe(z.email())),
    ADMIN_NAME: text('Administrador'),
    ADMIN_INITIAL_PASSWORD: optional(z.string().min(10)),
    WORKSPACE_NAME: text('ClickLab'),

    // ── Armazenamento dos vídeos ───────────────────────────────────────────
    /** `local` (pasta; só quando API e worker enxergam o mesmo disco) ou `s3` (qualquer serviço compatível). */
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    /** Pasta do driver local. Relativa = a partir da raiz do repositório. */
    STORAGE_LOCAL_DIR: text('.storage'),
    S3_ENDPOINT: optional(z.url()),
    S3_REGION: text('auto'),
    S3_BUCKET: optional(z.string().trim().min(1)),
    S3_ACCESS_KEY_ID: optional(z.string().trim().min(1)),
    S3_SECRET_ACCESS_KEY: optional(z.string().trim().min(1)),
    /** true para MinIO e outros serviços que usam o bucket no caminho. */
    S3_FORCE_PATH_STYLE: boolean(false),

    // ── Mídia ──────────────────────────────────────────────────────────────
    /** Tamanho máximo de um vídeo (padrão 1 GiB). */
    MEDIA_MAX_BYTES: int(1024 * 1024 * 1024, 1024 * 1024),
    /** Tamanho de cada parte do envio (padrão 8 MiB; o S3 exige no mínimo 5 MiB, exceto a última). */
    MEDIA_PART_BYTES: int(8 * 1024 * 1024, 5 * 1024 * 1024, 64 * 1024 * 1024),
    /** RN-01: tolerância da proporção 9:16, em pontos percentuais (2 = aceita de 0,551 a 0,574). */
    MEDIA_RATIO_TOLERANCE_PERCENT: int(2, 0, 20),
    /** Um envio em partes que não é concluído neste prazo é descartado. */
    MEDIA_UPLOAD_TTL_HOURS: int(24, 1, 24 * 7),
    /** Envios em partes abertos (ainda não concluídos) ao mesmo tempo em uma área de trabalho. */
    MEDIA_MAX_OPEN_UPLOADS: int(30, 1, 1000),
    /** Caminhos dos binários; vazios = usa os pacotes ffmpeg-static/ffprobe-static (desenvolvimento). */
    FFMPEG_PATH: optional(z.string().trim().min(1)),
    FFPROBE_PATH: optional(z.string().trim().min(1)),

    // ── IA (adaptação de texto) — sem chave, o texto-base é copiado para cada rede ──
    // Reserva: a chave e o modelo gravados pelo Admin em Configurações → Integrações têm precedência.
    ANTHROPIC_API_KEY: optional(z.string().trim().min(1)),
    /** Modelo do Claude. Vazio = o padrão do código (módulo de textos). */
    AI_MODEL: optional(z.string().trim().min(1)),
    /** Esforço de raciocínio do modelo: mais alto = texto mais cuidado, resposta mais lenta e mais cara. */
    AI_EFFORT: z.preprocess(blankAsUndefined, z.enum(['low', 'medium', 'high']).default('medium')),
    /** Tempo máximo de espera pela IA em uma adaptação de texto. */
    AI_TIMEOUT_SECONDS: int(60, 5, 300),

    // ── Redes: credenciais dos aplicativos (sem elas a rede aparece como "não configurada") ──
    // Reserva: o aplicativo gravado pelo Admin em Configurações → Integrações tem precedência sobre estas.
    /** Provedor de simulação: imita login e publicação das redes. Só desenvolvimento e testes. */
    PROVIDERS_SIMULATION: boolean(false),
    META_APP_ID: optional(z.string().trim().min(1)),
    META_APP_SECRET: optional(z.string().trim().min(1)),
    /** Versão da Graph API (Facebook e Instagram). Padrão: a conferida em docs/integracoes.md (02/12/2026). */
    META_GRAPH_VERSION: z.preprocess(
      blankAsUndefined,
      z
        .string()
        .trim()
        .regex(/^v\d+\.\d+$/)
        .default('v27.0'),
    ),
    /** Login do Instagram (Unified Login): ID e chave do app da Meta mais a configuração de login (`config_id`). */
    INSTAGRAM_APP_ID: optional(z.string().trim().min(1)),
    INSTAGRAM_APP_SECRET: optional(z.string().trim().min(1)),
    INSTAGRAM_LOGIN_CONFIG_ID: optional(z.string().trim().min(1)),
    TIKTOK_CLIENT_KEY: optional(z.string().trim().min(1)),
    TIKTOK_CLIENT_SECRET: optional(z.string().trim().min(1)),
    GOOGLE_CLIENT_ID: optional(z.string().trim().min(1)),
    GOOGLE_CLIENT_SECRET: optional(z.string().trim().min(1)),

    // ── Worker ─────────────────────────────────────────────────────────────
    /** Intervalo do agendador que coloca na fila as entregas vencidas. */
    SCHEDULER_INTERVAL_SECONDS: int(5, 1, 300),
    /** Entregas processadas ao mesmo tempo em cada fila de publicação. */
    PUBLISH_CONCURRENCY: int(4, 1, 50),
    /** Tentativas por entrega em falhas passageiras, com espera crescente. */
    PUBLISH_MAX_ATTEMPTS: int(5, 1, 20),
    /**
     * Envios por dia (do Pacífico) de TODO o projeto no YouTube, somando os canais. O padrão do Google é 100
     * (docs/integracoes.md); aumente só depois que o Google aprovar a ampliação da cota do projeto.
     */
    YOUTUBE_DAILY_UPLOAD_CAP: int(100, 1, 100_000),
    /** Liga a coleta periódica de métricas. */
    METRICS_ENABLED: boolean(true),
    /** Por quantos dias depois de publicada uma entrega continua tendo os números coletados. */
    METRICS_COLLECT_DAYS: int(30, 1, 365),
    /** Coletas de métricas processadas ao mesmo tempo (fila `metricas.coletar`). */
    METRICS_CONCURRENCY: int(4, 1, 50),
    /** Renova tokens que vencem dentro desta janela (RNF-02). */
    TOKEN_REFRESH_AHEAD_HOURS: int(24, 1, 24 * 30),
    /** De quanto em quanto tempo o worker procura contas com o acesso perto de vencer. */
    TOKEN_REFRESH_SCAN_SECONDS: int(300, 30, 3600),

    // ── Espaço dos vídeos (decisão P6: guardar até o limite) ──
    /**
     * Teto do armazenamento de vídeos, em bytes (ex.: 10737418240 = 10 GB de um plano gratuito). 0 = sem teto: nada
     * é removido sozinho. Ao passar de STORAGE_PURGE_AT_PERCENT do teto, o worker remove o ARQUIVO dos vídeos mais
     * antigos cujas publicações já terminaram, até voltar a STORAGE_PURGE_TO_PERCENT. Histórico e miniatura ficam.
     */
    STORAGE_QUOTA_BYTES: int(0, 0),
    STORAGE_PURGE_AT_PERCENT: int(90, 10, 100),
    STORAGE_PURGE_TO_PERCENT: int(75, 5, 99),
    /** Nunca remove arquivo de vídeo usado em publicação terminada há menos que isto (dias). */
    STORAGE_PURGE_MIN_AGE_DAYS: int(7, 0, 3650),
    STORAGE_PURGE_SCAN_MINUTES: int(30, 1, 24 * 60),

    // ── Comentários (Onda 6) ──
    /** Liga a coleta e a resposta de comentários no worker (cada área ainda precisa ligar em Configurações). */
    COMMENTS_ENABLED: boolean(true),
    /** Intervalo entre coletas dos comentários de uma mesma entrega, em minutos. */
    COMMENTS_POLL_MINUTES: int(15, 1, 24 * 60),
    /** Por quantos dias depois de publicada uma entrega tem os comentários coletados. */
    COMMENTS_COLLECT_DAYS: int(30, 1, 365),
    COMMENTS_CONCURRENCY: int(2, 1, 50),

    // ── Páginas públicas (Privacidade, Termos, Exclusão de dados) e retornos das redes ──
    /** Quem opera o serviço; aparece nas páginas públicas exigidas pelas plataformas. */
    LEGAL_COMPANY_NAME: text('Sylux'),
    /** E-mail público de contato para privacidade e exclusão de dados. */
    LEGAL_CONTACT_EMAIL: optional(z.string().trim().toLowerCase().pipe(z.email())),
    /** Aceita os avisos (webhooks) do TikTok em POST /api/v1/webhooks/tiktok; a assinatura usa o segredo do aplicativo. */
    TIKTOK_WEBHOOK_ENABLED: boolean(true),
  })
  .superRefine((env, ctx) => {
    const fail = (name: string, message: string): void => {
      ctx.addIssue({ code: 'custom', path: [name], message });
    };
    if (env.STORAGE_PURGE_TO_PERCENT >= env.STORAGE_PURGE_AT_PERCENT) {
      fail('STORAGE_PURGE_TO_PERCENT', 'deve ser menor que STORAGE_PURGE_AT_PERCENT');
    }
    if (env.SESSION_ABSOLUTE_HOURS < env.SESSION_IDLE_HOURS) {
      fail('SESSION_ABSOLUTE_HOURS', 'deve ser maior ou igual à inatividade');
    }
    if (env.STORAGE_DRIVER === 's3') {
      for (const name of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
        if (!env[name]) fail(name, 'obrigatória com STORAGE_DRIVER=s3');
      }
    }
    for (const entry of env.TOKEN_ENCRYPTION_KEYS.split(',')) {
      const [id, key] = entry.trim().split(':');
      if (!id || !key || Buffer.from(key, 'base64').length !== 32) {
        fail('TOKEN_ENCRYPTION_KEYS', 'cada chave deve ter o formato "<id>:<32 bytes em base64>"');
        break;
      }
    }

    if (env.APP_ENV !== 'production') return;

    if (env.APP_SECRET.length < MIN_SECRET_LENGTH) {
      fail('APP_SECRET', `em produção precisa ter ao menos ${MIN_SECRET_LENGTH} caracteres`);
    } else if (EXAMPLE_SECRETS.includes(env.APP_SECRET)) {
      fail('APP_SECRET', 'em produção não pode ser o valor de exemplo/desenvolvimento');
    }
    // Em qualquer posição da lista: a chave de desenvolvimento é pública (está no repositório).
    const devKey = DEV_TOKEN_ENCRYPTION_KEYS.split(':')[1] ?? '';
    const usesDevKey = env.TOKEN_ENCRYPTION_KEYS.split(',').some((entry) => {
      const key = entry.trim().split(':')[1] ?? '';
      return Buffer.from(key, 'base64').equals(Buffer.from(devKey, 'base64'));
    });
    if (usesDevKey) {
      fail('TOKEN_ENCRYPTION_KEYS', 'em produção não pode conter a chave de desenvolvimento');
    }
    if (!env.COOKIE_SECURE) fail('COOKIE_SECURE', 'em produção deve ser true (HTTPS)');
    if (!env.APP_URL.startsWith('https://')) fail('APP_URL', 'em produção deve usar https');
    if (env.PROVIDERS_SIMULATION)
      fail('PROVIDERS_SIMULATION', 'o provedor de simulação é proibido em produção');
    if (env.STORAGE_DRIVER === 'local' && env.PROCESS_ROLE !== 'all') {
      fail('STORAGE_DRIVER', 'com API e worker em serviços separados use STORAGE_DRIVER=s3');
    }
    if (env.ADMIN_INITIAL_PASSWORD && DEV_ADMIN_PASSWORD_EXAMPLES.includes(env.ADMIN_INITIAL_PASSWORD)) {
      fail('ADMIN_INITIAL_PASSWORD', 'em produção não pode ser o valor de exemplo');
    }
  });

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Configuração inválida:\n - ${issues.join('\n - ')}`);
    this.name = 'EnvValidationError';
  }
}

/**
 * O que precisa vir DECLARADO (o padrão do schema esconderia o esquecimento):
 *  - APP_ENV, quando NODE_ENV=production (é o caso das imagens Docker): sem ele a API subiria como "local", com os
 *    segredos de desenvolvimento, cookie sem `Secure` e a simulação das redes permitida;
 *  - TRUST_PROXY, em produção, no processo que atende HTTP: com o valor errado todos os acessos parecem vir do
 *    proxy (o limite de requisições por IP passa a valer para todo mundo junto) ou o IP pode ser forjado.
 */
function undeclaredIssues(source: Record<string, string | undefined>): string[] {
  const declared = (name: string): string => (source[name] ?? '').trim();
  const issues: string[] = [];
  if (declared('NODE_ENV') === 'production' && declared('APP_ENV') === '') {
    issues.push(
      'APP_ENV: obrigatória com NODE_ENV=production ("production" no ar; "local" só para a pilha de demonstração)',
    );
  }
  if (
    declared('APP_ENV') === 'production' &&
    declared('PROCESS_ROLE') !== 'worker' &&
    declared('TRUST_PROXY') === ''
  ) {
    issues.push(
      'TRUST_PROXY: obrigatória em produção (quantos proxies ficam à frente da API; 0 se ela recebe as conexões direto)',
    );
  }
  return issues;
}

/** Valida um objeto de ambiente (process.env ou um recorte nos testes). */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);
  const issues = [
    ...undeclaredIssues(source),
    ...(result.success
      ? []
      : result.error.issues.map((issue) => `${issue.path.join('.') || '(raiz)'}: ${issue.message}`)),
  ];
  if (!result.success || issues.length > 0) throw new EnvValidationError(issues);
  return result.data;
}

/**
 * Carrega apps/api/.env no ambiente do processo (sem sobrescrever o que já existe).
 * Só em desenvolvimento: produção e testes recebem tudo pelo ambiente.
 */
export function loadEnvFile(directory: string = process.cwd()): void {
  if (process.env['NODE_ENV'] === 'production' || process.env['NODE_ENV'] === 'test') return;
  const file = path.join(directory, '.env');
  if (existsSync(file)) process.loadEnvFile(file);
}
