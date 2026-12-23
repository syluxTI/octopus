/**
 * PUBLICAÇÃO NOS TESTES — adaptadores de rede falsos (roteirizáveis) e fábricas de vídeo, publicação e entregas.
 * Nenhuma chamada sai para a internet.
 *
 * 1) APP COM O ENVIO LIGADO (agendador + consumidores das filas `publicar.*`, RabbitMQ e Redis reais) e as redes
 *    falsas — de publicação (`ctx.adapters`) e de login/renovação (`ctx.oauth`):
 *
 *      let ctx: PublishingTestApp;
 *      beforeAll(async () => { ctx = await createPublishingTestApp(); });
 *      afterAll(async () => { await ctx.close(); });
 *      beforeEach(() => { ctx.adapters.reset(); ctx.oauth.reset(); });
 *
 *    Os tempos do envio já vêm curtos (FAST_PUBLISHING_TUNING); ajuste em `ctx.tuning` ou no segundo argumento.
 *    Só precisa das redes falsas em outro app? `createTestApp(env, { configure: (b) =>
 *    b.overrideProvider(PublishAdapters).useValue(new FakePublishAdapters()) })`.
 *
 * 2) ROTEIRO DOS ADAPTADORES — por perfil (identificador do perfil na rede) ou por destino. Sem roteiro, toda
 *    chamada devolve "publicado" com identificador e link gerados:
 *
 *      const key = connection.profile.externalId;                       // ou 'TIKTOK_VIDEO'
 *      ctx.adapters.script(key,
 *        new ProviderError('TRANSIENT', 'Rede fora do ar'),             // 1ª chamada: lança
 *        pendingOutcome({ containerId: 'c-1' }, 0.3),                   // 2ª: a rede ainda processa
 *        async (input) => { await input.saveState({ etapa: 2 }); return publishedOutcome(); },   // 3ª: função
 *      );
 *      ctx.adapters.always(key, new ProviderError('RATE_LIMIT', 'Calma'));   // quando o roteiro acabar
 *      ctx.adapters.callsFor(key)          // chamadas recebidas: token, estado, texto, opções, vídeo, sinal
 *      ctx.adapters.disable('YOUTUBE_VIDEO');                           // destino "não configurado" no servidor
 *
 * 3) DADOS DIRETO NO BANCO (perfis conectados: `createConnection`, em connections.ts):
 *
 *      const media = await createPublishMedia(ctx, { workspaceId, uploadedById });       // vídeo READY, com arquivo
 *      const { publication, targets } = await createPublishingFixture(ctx, {
 *        workspaceId, createdById, mediaAssetId: media.id,
 *        targets: [{ profile: tiktok.profile }, { profile: youtube.profile, destination: 'YOUTUBE_VIDEO' }],
 *      });                                                              // "publicar agora": entregas já vencidas
 *      await waitForTarget(ctx, targets[0]!.id, 'PUBLISHED');
 *      await waitForPublication(ctx, publication.id, 'PUBLISHED');
 */
import { randomUUID } from 'node:crypto';
import {
  type Destination,
  DESTINATION_NETWORK,
  type DestinationOptions,
  type Network,
  type PublicationStatus,
  type TargetStatus,
} from '@octopus/shared';
import type {
  MediaAsset,
  Prisma,
  Profile,
  Publication,
  PublicationTarget,
} from '../../src/generated/prisma/client.js';
import { StorageService } from '../../src/infra/storage/storage.service.js';
import { derivePublicationState } from '../../src/modules/publications/publication-state.js';
import { PublishingTuning } from '../../src/modules/publishing/publishing.tuning.js';
import {
  OAuthProviders,
  ProviderError,
  type PublishAdapter,
  PublishAdapters,
  type PublishInput,
  type PublishOutcome,
} from '../../src/providers/provider.types.js';
import { createTestApp, type EnvOverrides, type TestApp } from './app.js';
import { FakeOAuthProviders } from './connections.js';

// ── Adaptadores falsos ──────────────────────────────────────────────────────

/** Uma chamada recebida por um adaptador falso. */
export interface PublishCall {
  /** Ordem de chegada entre todas as chamadas (começa em 1). */
  index: number;
  destination: Destination;
  /** Identificador do perfil na rede (`credentials.profileExternalId`). */
  profileExternalId: string;
  accessToken: string;
  /** Cópia do estado recebido (null na primeira chamada da entrega). */
  state: Record<string, unknown> | null;
  text: { title: string | null; body: string };
  options: DestinationOptions;
  media: Pick<
    PublishInput['media'],
    'fileName' | 'mimeType' | 'sizeBytes' | 'durationMs' | 'width' | 'height'
  >;
  at: Date;
  /** A entrada original: `signal`, `saveState`, `media.openStream`... */
  input: PublishInput;
}

/** O que uma chamada faz: devolve um resultado, lança um erro ou roda uma função (que pode ser assíncrona). */
export type PublishStep =
  | PublishOutcome
  | Error
  | ((input: PublishInput, call: PublishCall) => PublishOutcome | Promise<PublishOutcome>);

/** Chave de roteiro: um destino ou o identificador de um perfil na rede. */
export type PublishScriptKey = Destination | (string & {});

let sequence = 0;
const next = (): number => (sequence += 1);

/** Resultado "publicado" com identificador e link únicos. */
export function publishedOutcome(
  overrides: Partial<Extract<PublishOutcome, { status: 'published' }>> = {},
): Extract<PublishOutcome, { status: 'published' }> {
  const n = next();
  return {
    status: 'published',
    externalId: `post-${n}`,
    permalink: `https://rede.test/post/${n}`,
    ...overrides,
  };
}

/** Resultado "a rede ainda processa": o worker grava `state` e chama de novo depois de `checkAfterSeconds`. */
export function pendingOutcome(
  state: Record<string, unknown>,
  checkAfterSeconds = 0.2,
): Extract<PublishOutcome, { status: 'pending' }> {
  return { status: 'pending', state, checkAfterSeconds };
}

/** Para passos que "ficam enviando": resolve nunca e rejeita quando o worker interrompe o envio pelo `signal`. */
export function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const fail = (): void =>
      reject(signal.reason instanceof Error ? signal.reason : new Error('Envio interrompido'));
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}

/** Portão manual para segurar um passo até o teste liberar: `await gate.wait` no passo, `gate.open()` no teste. */
export function createGate(): { wait: Promise<void>; open(): void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/**
 * Registro falso dos adaptadores de publicação (os cinco destinos). O teste define o que cada chamada devolve ou
 * lança e inspeciona as chamadas recebidas. `reset()` apaga roteiros, chamadas e destinos desligados.
 */
export class FakePublishAdapters extends PublishAdapters {
  calls: PublishCall[] = [];
  private scripts = new Map<string, PublishStep[]>();
  private fallbacks = new Map<string, PublishStep>();
  private disabled = new Set<Destination>();

  /** Enfileira respostas para as próximas chamadas daquele perfil (ou destino), uma por chamada. */
  script(key: PublishScriptKey, ...steps: PublishStep[]): this {
    this.scripts.set(key, [...(this.scripts.get(key) ?? []), ...steps]);
    return this;
  }

  /** Resposta de toda chamada daquele perfil (ou destino) quando não há mais nada enfileirado. */
  always(key: PublishScriptKey, step: PublishStep): this {
    this.fallbacks.set(key, step);
    return this;
  }

  reset(): void {
    this.calls = [];
    this.scripts = new Map();
    this.fallbacks = new Map();
    this.disabled = new Set();
  }

  /** O destino passa a se comportar como "sem adaptador neste servidor" (`get` lança UNKNOWN/NOT_CONFIGURED). */
  disable(destination: Destination): void {
    this.disabled.add(destination);
  }

  enable(destination: Destination): void {
    this.disabled.delete(destination);
  }

  /** Chamadas recebidas por um perfil (identificador na rede) ou por um destino, em ordem. */
  callsFor(key: PublishScriptKey): PublishCall[] {
    return this.calls.filter((call) => call.profileExternalId === key || call.destination === key);
  }

  get(destination: Destination): PublishAdapter {
    if (this.disabled.has(destination)) {
      throw new ProviderError('UNKNOWN', 'A publicação neste destino não está configurada neste servidor.', {
        code: 'NOT_CONFIGURED',
      });
    }
    return {
      network: DESTINATION_NETWORK[destination],
      destinations: [destination],
      publish: (input) => this.publish(destination, input),
    };
  }

  private async publish(destination: Destination, input: PublishInput): Promise<PublishOutcome> {
    const { media } = input;
    const call: PublishCall = {
      index: this.calls.length + 1,
      destination,
      profileExternalId: input.credentials.profileExternalId,
      accessToken: input.credentials.accessToken,
      state: input.state === null ? null : structuredClone(input.state),
      text: { ...input.text },
      options: { ...input.options },
      media: {
        fileName: media.fileName,
        mimeType: media.mimeType,
        sizeBytes: media.sizeBytes,
        durationMs: media.durationMs,
        width: media.width,
        height: media.height,
      },
      at: new Date(),
      input,
    };
    this.calls.push(call);

    const step =
      this.nextStep(call.profileExternalId) ??
      this.nextStep(destination) ??
      this.fallbacks.get(call.profileExternalId) ??
      this.fallbacks.get(destination) ??
      publishedOutcome();
    if (step instanceof Error) throw step;
    if (typeof step === 'function') return step(input, call);
    return step;
  }

  private nextStep(key: string): PublishStep | undefined {
    return this.scripts.get(key)?.shift();
  }
}

// ── App de teste ────────────────────────────────────────────────────────────

/** Tempos do envio encurtados para os testes (o resto fica nos padrões de PublishingTuning). */
export const FAST_PUBLISHING_TUNING: Partial<PublishingTuning> = {
  schedulerIntervalSeconds: 0.2,
  heartbeatSeconds: 1,
  busyRetrySeconds: 0.3,
  retryBaseSeconds: 0.3,
  retryFactor: 1,
  retryJitterRatio: 0,
  pendingCheckMinSeconds: 0,
  rateLimitMinSeconds: 0,
  limitRecheckSeconds: 0.5,
  limitReleaseMarginSeconds: 0,
  shutdownWaitMs: 3_000,
};

export interface PublishingTestApp extends TestApp {
  /** Redes falsas de publicação. */
  adapters: FakePublishAdapters;
  /** Redes falsas de login e renovação de tokens (as mesmas de connections.ts). */
  oauth: FakeOAuthProviders;
  /** Tempos e tetos do envio em vigor neste app (pode alterar durante o teste). */
  tuning: PublishingTuning;
}

/**
 * `createTestApp` com PROCESS_ROLE=all (agendador e consumidores ligados), `PublishAdapters` e `OAuthProviders`
 * falsos e os tempos do envio curtos. `tuning` sobrescreve FAST_PUBLISHING_TUNING.
 */
export async function createPublishingTestApp(
  env: EnvOverrides = {},
  tuning: Partial<PublishingTuning> = {},
): Promise<PublishingTestApp> {
  const adapters = new FakePublishAdapters();
  const oauth = new FakeOAuthProviders();
  const settings = Object.assign(new PublishingTuning(), FAST_PUBLISHING_TUNING, tuning);
  const ctx = await createTestApp(
    { PROCESS_ROLE: 'all', DATABASE_POOL_MAX: '10', ...env },
    {
      configure: (builder) =>
        builder
          .overrideProvider(PublishAdapters)
          .useValue(adapters)
          .overrideProvider(OAuthProviders)
          .useValue(oauth)
          .overrideProvider(PublishingTuning)
          .useValue(settings),
    },
  );
  return { ...ctx, adapters, oauth, tuning: settings };
}

// ── Fábricas ────────────────────────────────────────────────────────────────

/** Destino usado quando a entrega não diz qual (YouTube: Shorts). */
export const DEFAULT_DESTINATION: Record<Network, Destination> = {
  INSTAGRAM: 'INSTAGRAM_REELS',
  FACEBOOK: 'FACEBOOK_REELS',
  TIKTOK: 'TIKTOK_VIDEO',
  YOUTUBE: 'YOUTUBE_SHORTS',
};

export interface PublishMediaOptions {
  workspaceId: string;
  uploadedById: string;
  status?: MediaAsset['status'];
  /** Conteúdo do arquivo gravado no armazenamento. Padrão: alguns bytes. `null` = não grava arquivo. */
  content?: Buffer | null;
  durationMs?: number | null;
  originalName?: string;
}

/** Vídeo (padrão READY, vertical, 30 s) com um arquivo pequeno gravado pelo StorageService do app. */
export async function createPublishMedia(ctx: TestApp, options: PublishMediaOptions): Promise<MediaAsset> {
  const content = options.content === undefined ? Buffer.from('video-de-teste-do-octopus') : options.content;
  const storageKey = `midia/${options.workspaceId}/${randomUUID()}.mp4`;
  if (content) {
    await ctx.app.get(StorageService).putObject(storageKey, content, {
      contentType: 'video/mp4',
      size: content.length,
    });
  }
  return ctx.prisma.mediaAsset.create({
    data: {
      workspaceId: options.workspaceId,
      uploadedById: options.uploadedById,
      originalName: options.originalName ?? `video-${next()}.mp4`,
      storageKey,
      sizeBytes: BigInt(content?.length ?? 0),
      mimeType: 'video/mp4',
      status: options.status ?? 'READY',
      durationMs: options.durationMs === undefined ? 30_000 : options.durationMs,
      width: 1080,
      height: 1920,
    },
  });
}

export interface PublishingTargetSpec {
  profile: Pick<Profile, 'id' | 'network'>;
  /** Padrão: DEFAULT_DESTINATION da rede do perfil. */
  destination?: Destination;
  /** Padrão: SCHEDULED. */
  status?: TargetStatus;
  /** Padrão: agora ("publicar agora") ou o horário agendado da publicação. */
  dueAt?: Date;
  /** Opções só deste perfil (entram por cima das do texto do destino). */
  options?: Record<string, unknown>;
  platformState?: Record<string, unknown>;
  attempts?: number;
  queuedAt?: Date;
  startedAt?: Date;
  publishedAt?: Date;
  /** Padrão: `publishedAt`. */
  finishedAt?: Date;
  externalId?: string;
}

export interface PublishingFixtureOptions {
  workspaceId: string;
  createdById: string;
  /** Padrão: cria um vídeo READY. */
  mediaAssetId?: string;
  mode?: Publication['mode'];
  /** Obrigatório para o modo SCHEDULED. */
  scheduledAt?: Date;
  baseText?: string;
  targets: PublishingTargetSpec[];
  /** Destinos que ficam SEM texto (para testar a conferência do worker). */
  withoutTextFor?: Destination[];
  /** Opções gravadas junto do texto de cada destino. Padrão: TikTok com privacidade SELF_ONLY; demais sem opções. */
  textOptions?: Partial<Record<Destination, Record<string, unknown> | null>>;
}

export interface PublishingFixture {
  publication: Publication;
  /** Na mesma ordem de `targets`. */
  targets: PublicationTarget[];
}

/**
 * Publicação com os textos de cada destino e uma entrega por alvo, como a API deixaria: a situação geral e os
 * contadores já saem coerentes com as entregas.
 */
export async function createPublishingFixture(
  ctx: TestApp,
  options: PublishingFixtureOptions,
): Promise<PublishingFixture> {
  const mode = options.mode ?? 'NOW';
  const now = new Date();
  const scheduledAt = mode === 'SCHEDULED' ? (options.scheduledAt ?? new Date(now.getTime() + 60_000)) : null;
  const mediaAssetId =
    options.mediaAssetId ??
    (await createPublishMedia(ctx, { workspaceId: options.workspaceId, uploadedById: options.createdById }))
      .id;

  const specs = options.targets.map((spec) => ({
    ...spec,
    destination: spec.destination ?? DEFAULT_DESTINATION[spec.profile.network],
    status: spec.status ?? 'SCHEDULED',
  }));
  const derived = derivePublicationState(
    mode,
    specs.map((spec) => ({
      status: spec.status,
      queuedAt: spec.queuedAt ?? null,
      publishedAt: spec.publishedAt ?? null,
    })),
  );

  const publication = await ctx.prisma.publication.create({
    data: {
      workspaceId: options.workspaceId,
      createdById: options.createdById,
      mediaAssetId,
      baseText: options.baseText ?? 'Texto-base de teste',
      mode,
      scheduledAt,
      status: derived.status,
      targetsTotal: derived.targetsTotal,
      targetsPublished: derived.targetsPublished,
      targetsFailed: derived.targetsFailed,
      firstPublishedAt: derived.firstPublishedAt,
      finishedAt: derived.finished ? now : null,
    },
  });

  const skipText = new Set(options.withoutTextFor ?? []);
  for (const destination of new Set(specs.map((spec) => spec.destination))) {
    if (skipText.has(destination)) continue;
    const custom = options.textOptions?.[destination];
    const textOptions = custom !== undefined ? custom : null;
    await ctx.prisma.publicationText.create({
      data: {
        publicationId: publication.id,
        destination,
        title: DESTINATION_NETWORK[destination] === 'YOUTUBE' ? 'Título de teste' : null,
        body: `Legenda de teste para ${destination} #octopus`,
        ...(textOptions ? { options: textOptions as Prisma.InputJsonObject } : {}),
      },
    });
  }

  const targets: PublicationTarget[] = [];
  for (const spec of specs) {
    targets.push(
      await ctx.prisma.publicationTarget.create({
        data: {
          workspaceId: options.workspaceId,
          publicationId: publication.id,
          profileId: spec.profile.id,
          destination: spec.destination,
          network: DESTINATION_NETWORK[spec.destination],
          status: spec.status,
          dueAt: spec.dueAt ?? scheduledAt ?? now,
          attempts: spec.attempts ?? 0,
          queuedAt: spec.queuedAt ?? null,
          startedAt: spec.startedAt ?? null,
          publishedAt: spec.publishedAt ?? null,
          finishedAt: spec.finishedAt ?? spec.publishedAt ?? null,
          externalId: spec.externalId ?? null,
          ...(spec.options ? { options: spec.options as Prisma.InputJsonObject } : {}),
          ...(spec.platformState ? { platformState: spec.platformState as Prisma.InputJsonObject } : {}),
        },
      }),
    );
  }
  return { publication, targets };
}

// ── Esperas ─────────────────────────────────────────────────────────────────

async function poll<T>(
  read: () => Promise<T>,
  done: (value: T) => boolean,
  timeoutMs: number,
  what: (value: T) => string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Tempo esgotado esperando ${what(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Espera a entrega chegar à situação (ou satisfazer a condição) e devolve o registro. */
export function waitForTarget(
  ctx: TestApp,
  targetId: string,
  expected: TargetStatus | ((target: PublicationTarget) => boolean),
  timeoutMs = 10_000,
): Promise<PublicationTarget> {
  const done =
    typeof expected === 'function' ? expected : (target: PublicationTarget) => target.status === expected;
  return poll(
    () => ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: targetId } }),
    done,
    timeoutMs,
    (target) =>
      `a entrega ${targetId} ${typeof expected === 'string' ? `ficar ${expected}` : 'satisfazer a condição'} ` +
      `(está ${target.status}, tentativas ${target.attempts}, erro: ${target.errorMessage ?? 'nenhum'})`,
  );
}

/** Espera a publicação chegar à situação geral e devolve o registro. */
export function waitForPublication(
  ctx: TestApp,
  publicationId: string,
  expected: PublicationStatus,
  timeoutMs = 10_000,
): Promise<Publication> {
  return poll(
    () => ctx.prisma.publication.findUniqueOrThrow({ where: { id: publicationId } }),
    (publication) => publication.status === expected,
    timeoutMs,
    (publication) => `a publicação ${publicationId} ficar ${expected} (está ${publication.status})`,
  );
}
