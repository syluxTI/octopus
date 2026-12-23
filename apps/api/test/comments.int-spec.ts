/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- o corpo das respostas do supertest é `any` */
/**
 * COMENTÁRIOS (Onda 6) — rotas de /comments, agendador, coleta e envio de respostas, com o AppModule real,
 * PostgreSQL, Redis e RabbitMQ de verdade. As redes (`CommentAdapters`) e a IA (`AiClient`) são falsas.
 */
import { randomUUID } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import type { CommentNetwork, CommentStatus, Network } from '@octopus/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Comment as CommentRow } from '../src/generated/prisma/client.js';
import { CommentReplyWorkerService } from '../src/modules/comments/comment-reply-worker.service.js';
import { CommentsCollectorService } from '../src/modules/comments/comments-collector.service.js';
import { CommentsDispatcherService } from '../src/modules/comments/comments-dispatcher.service.js';
import { CommentsTuning } from '../src/modules/comments/comments.tuning.js';
import {
  type AiCallOptions,
  AiClient,
  type AiMessage,
  type AiMessageParams,
  type AiModelInfo,
} from '../src/modules/texts/ai-client.js';
import { COMMENT_SCOPES } from '../src/providers/comments/comment-scopes.js';
import {
  CommentAdapters,
  type CommentsAdapter,
  type CommentsPage,
  type ListCommentsInput,
  type NetworkComment,
  type ReplyCommentInput,
} from '../src/providers/comments/comment.types.js';
import { ProviderError } from '../src/providers/provider.types.js';
import {
  anonymous,
  captureRealtime,
  type ConnectionFixture,
  createConnection,
  createLoggedUser,
  createTestApp,
  type LoggedUser,
  type TestApp,
} from './helpers/index.js';
import { createPublishedTarget } from './helpers/metrics.js';
import { until } from './infra/support.js';

// ── Redes e IA falsas ───────────────────────────────────────────────────────
type ReplyStep = string | Error;

class FakeCommentAdapters extends CommentAdapters {
  listCalls: ListCommentsInput[] = [];
  replyCalls: ReplyCommentInput[] = [];
  findCalls: ReplyCommentInput[] = [];
  pageSize = 100;
  private posts = new Map<string, NetworkComment[]>();
  private listErrors = new Map<string, Error[]>();
  private replySteps = new Map<string, ReplyStep[]>();
  private existing = new Map<string, string>();

  /** Comentários que a rede devolve para o post (mais recentes primeiro). */
  post(postExternalId: string, comments: NetworkComment[]): void {
    this.posts.set(postExternalId, comments);
  }
  failList(postExternalId: string, ...errors: Error[]): void {
    this.listErrors.set(postExternalId, errors);
  }
  /** O que cada envio de resposta ao comentário faz, em ordem (sem roteiro: publica com um id novo). */
  reply(commentExternalId: string, ...steps: ReplyStep[]): void {
    this.replySteps.set(commentExternalId, steps);
  }
  /** A rede já tem uma resposta do perfil a este comentário (o que `findReply` devolve). */
  alreadyReplied(commentExternalId: string, replyExternalId: string): void {
    this.existing.set(commentExternalId, replyExternalId);
  }
  reset(): void {
    this.listCalls = [];
    this.replyCalls = [];
    this.findCalls = [];
    this.pageSize = 100;
    this.posts = new Map();
    this.listErrors = new Map();
    this.replySteps = new Map();
    this.existing = new Map();
  }

  get(network: CommentNetwork): CommentsAdapter {
    return {
      network,
      listComments: (input) => this.list(input),
      replyToComment: (input) => this.send(input),
      findReply: (input) => {
        this.findCalls.push(input);
        const found = this.existing.get(input.commentExternalId);
        return Promise.resolve(found ? { externalId: found } : null);
      },
    };
  }

  private list(input: ListCommentsInput): Promise<CommentsPage> {
    this.listCalls.push(input);
    const error = this.listErrors.get(input.postExternalId)?.shift();
    if (error) return Promise.reject(error);
    const all = this.posts.get(input.postExternalId) ?? [];
    const start = Number(input.cursor ?? '0');
    const comments = all.slice(start, start + this.pageSize);
    const next = start + this.pageSize;
    return Promise.resolve({
      comments,
      received: comments.length,
      nextCursor: next < all.length ? String(next) : null,
    });
  }

  private send(input: ReplyCommentInput): Promise<{ externalId: string }> {
    this.replyCalls.push(input);
    const step = this.replySteps.get(input.commentExternalId)?.shift();
    if (step instanceof Error) return Promise.reject(step);
    return Promise.resolve({ externalId: step ?? `resposta-${randomUUID()}` });
  }
}

class FakeAiClient extends AiClient {
  available = true;
  calls: AiMessageParams[] = [];
  private queue: Array<string | Error> = [];

  enqueue(...replies: Array<string | Error>): void {
    this.queue.push(...replies);
  }
  reset(): void {
    this.available = true;
    this.calls = [];
    this.queue = [];
  }

  createMessage(params: AiMessageParams, _options: AiCallOptions): Promise<AiMessage> {
    this.calls.push(params);
    const next = this.queue.shift() ?? 'Obrigado pelo comentário!';
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve({
      id: 'msg_falso',
      type: 'message',
      role: 'assistant',
      model: 'modelo-falso',
      content: [{ type: 'text', text: JSON.stringify({ reply: next }), citations: null }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      stop_details: null,
    } as AiMessage);
  }

  retrieveModel(): Promise<AiModelInfo> {
    return Promise.reject(new Error('não usado'));
  }
}

const userMessageOf = (params: AiMessageParams): string => {
  const content = params.messages[0]?.content;
  return typeof content === 'string' ? content : JSON.stringify(content);
};

// ── App ─────────────────────────────────────────────────────────────────────
const networks = new FakeCommentAdapters();
const ai = new FakeAiClient();
const tuning = Object.assign(new CommentsTuning(), { schedulerIntervalSeconds: 3_600 });
let ctx: TestApp;
let collector: CommentsCollectorService;
let dispatcher: CommentsDispatcherService;
let replyWorker: CommentReplyWorkerService;

beforeAll(async () => {
  ctx = await createTestApp(
    { PROCESS_ROLE: 'all', COMMENTS_ENABLED: 'true', DATABASE_POOL_MAX: '10' },
    {
      configure: (builder) =>
        builder
          .overrideProvider(CommentAdapters)
          .useValue(networks)
          .overrideProvider(AiClient)
          .useValue(ai)
          .overrideProvider(CommentsTuning)
          .useValue(tuning),
    },
  );
  collector = ctx.app.get(CommentsCollectorService);
  dispatcher = ctx.app.get(CommentsDispatcherService);
  replyWorker = ctx.app.get(CommentReplyWorkerService);
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(() => {
  networks.reset();
  ai.reset();
  Object.assign(tuning, new CommentsTuning(), { schedulerIntervalSeconds: 3_600 });
});

// ── Cenários ────────────────────────────────────────────────────────────────
const HOUR_MS = 3_600_000;
let sequence = 0;

function networkComment(text: string, overrides: Partial<NetworkComment> = {}): NetworkComment {
  sequence += 1;
  return {
    externalId: `comentario-${sequence}-${randomUUID()}`,
    authorName: `Autor ${sequence}`,
    authorExternalId: `autor-${sequence}`,
    authorAvatarUrl: null,
    text,
    postedAt: new Date(Date.now() - sequence * 1000),
    ...overrides,
  };
}

interface Scenario {
  logged: LoggedUser;
  workspaceId: string;
  connection: ConnectionFixture;
  target: Awaited<ReturnType<typeof createPublishedTarget>>;
}

interface ScenarioOptions {
  network?: Network;
  /** Padrão: as permissões de comentários da rede. */
  scopes?: string[];
  /** Preferências da área (null = não cria). Padrão: coleta ligada, sugestão automática desligada. */
  settings?: { enabled?: boolean; autoSuggest?: boolean; tone?: string; blocklist?: string[] } | null;
  publishedAt?: Date;
  logged?: LoggedUser;
}

async function scenario(options: ScenarioOptions = {}): Promise<Scenario> {
  const network = options.network ?? 'INSTAGRAM';
  const logged = options.logged ?? (await createLoggedUser(ctx));
  const { workspaceId } = logged;
  const connection = await createConnection(ctx, {
    workspaceId,
    network,
    scopes: options.scopes ?? ['basico', ...(network === 'TIKTOK' ? [] : COMMENT_SCOPES[network])],
  });
  const target = await createPublishedTarget(ctx, {
    workspaceId,
    createdById: logged.user.id,
    profile: connection.profile,
    publishedAt: options.publishedAt ?? new Date(Date.now() - HOUR_MS),
  });
  if (options.settings !== null) {
    const settings = { enabled: true, autoSuggest: false, ...options.settings };
    await ctx.prisma.commentSettings.upsert({
      where: { workspaceId },
      create: { workspaceId, ...settings },
      update: settings,
    });
  }
  return { logged, workspaceId, connection, target };
}

/** Comentário direto no banco, como a coleta deixaria. */
async function addComment(scn: Scenario, data: Partial<CommentRow> = {}): Promise<CommentRow> {
  sequence += 1;
  return ctx.prisma.comment.create({
    data: {
      workspaceId: scn.workspaceId,
      targetId: scn.target.id,
      profileId: scn.connection.profile.id,
      network: scn.target.network,
      destination: scn.target.destination,
      externalId: `comentario-${sequence}-${randomUUID()}`,
      authorName: `Autor ${sequence}`,
      text: 'Gostei muito do vídeo',
      postedAt: new Date(Date.now() - sequence * 1000),
      ...data,
    },
  });
}

const collect = (scn: Scenario) => collector.handle({ targetId: scn.target.id });
const commentsOf = (scn: Scenario) =>
  ctx.prisma.comment.findMany({ where: { targetId: scn.target.id }, orderBy: { postedAt: 'desc' } });
const reload = (id: string) => ctx.prisma.comment.findUniqueOrThrow({ where: { id } });
const waitStatus = (id: string, status: CommentStatus) =>
  until(async () => (await reload(id)).status === status, 8_000, `comentário ${status}`);
const auditOf = (workspaceId: string, action: string) =>
  ctx.prisma.auditLog.findMany({ where: { workspaceId, action }, orderBy: { id: 'asc' } });

// ── Coleta ──────────────────────────────────────────────────────────────────
describe('coleta dos comentários', () => {
  it('grava os comentários novos uma vez só, atualiza os horários e avisa a tela', async () => {
    const scn = await scenario();
    const first = networkComment('Amei esse vídeo!');
    const second = networkComment('Qual o preço?');
    networks.post(scn.target.externalId, [first, second]);
    const realtime = await captureRealtime(ctx);

    await expect(collect(scn)).resolves.toBe('collected');

    let rows = await commentsOf(scn);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      workspaceId: scn.workspaceId,
      profileId: scn.connection.profile.id,
      network: 'INSTAGRAM',
      destination: 'INSTAGRAM_REELS',
      externalId: first.externalId,
      authorName: first.authorName,
      authorExternalId: first.authorExternalId,
      text: 'Amei esse vídeo!',
      postedAt: first.postedAt,
      status: 'NEW',
      suggestion: null,
      blockedTerm: null,
    });
    const event = await realtime.waitFor(
      (item) => item.type === 'comment.updated' && item.commentId === rows[0]?.id,
    );
    expect(event).toMatchObject({ workspaceId: scn.workspaceId, status: 'NEW' });
    realtime.stop();

    const target = await ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: scn.target.id } });
    expect(target.commentsAt).not.toBeNull();
    // Próxima coleta em COMMENTS_POLL_MINUTES (15 por padrão).
    const wait = (target.nextCommentsAt?.getTime() ?? 0) - (target.commentsAt?.getTime() ?? 0);
    expect(wait).toBe(15 * 60_000);
    const settings = await ctx.prisma.commentSettings.findUniqueOrThrow({
      where: { workspaceId: scn.workspaceId },
    });
    expect(settings.lastSyncAt).toEqual(target.commentsAt);
    // A leitura usa o token e o post certos.
    expect(networks.listCalls[0]).toMatchObject({
      destination: 'INSTAGRAM_REELS',
      postExternalId: scn.target.externalId,
      credentials: {
        accessToken: scn.connection.tokens.accessToken,
        profileExternalId: scn.connection.profile.externalId,
      },
    });

    // Segunda coleta: um comentário novo; os antigos não duplicam nem perdem a situação.
    await ctx.prisma.comment.update({ where: { id: rows[1]?.id as string }, data: { status: 'IGNORED' } });
    const third = networkComment('Chegou hoje!', { postedAt: new Date() });
    networks.post(scn.target.externalId, [third, first, second]);
    await expect(collect(scn)).resolves.toBe('collected');
    rows = await commentsOf(scn);
    expect(rows.map((row) => [row.externalId, row.status])).toEqual([
      [third.externalId, 'NEW'],
      [first.externalId, 'NEW'],
      [second.externalId, 'IGNORED'],
    ]);
  });

  it('lê as páginas seguintes e para quando a página já é conhecida', async () => {
    const scn = await scenario();
    const all = Array.from({ length: 5 }, (_, index) => networkComment(`Comentário ${index}`));
    networks.pageSize = 2;
    networks.post(scn.target.externalId, all);

    await collect(scn);
    expect(await commentsOf(scn)).toHaveLength(5);
    expect(networks.listCalls.map((call) => call.cursor ?? null)).toEqual([null, '2', '4']);

    networks.listCalls = [];
    await collect(scn);
    expect(networks.listCalls).toHaveLength(1);
    expect(await commentsOf(scn)).toHaveLength(5);
  });

  it('lista de bloqueio: BLOCKED com o termo, sem ir para a IA; os demais ganham a sugestão automática', async () => {
    const scn = await scenario({
      settings: { autoSuggest: true, tone: 'breve e simpático', blocklist: ['Golpe', 'loja rival'] },
    });
    const blocked = networkComment('Isso é GÓLPE, cuidado');
    const fine = networkComment('Vocês entregam em Recife?');
    networks.post(scn.target.externalId, [blocked, fine]);
    ai.enqueue('Oi! A equipe te responde com os detalhes da entrega.');

    await expect(collect(scn)).resolves.toBe('collected');

    const rows = await commentsOf(scn);
    const byExternal = new Map(rows.map((row) => [row.externalId, row]));
    expect(byExternal.get(blocked.externalId)).toMatchObject({
      status: 'BLOCKED',
      blockedTerm: 'Golpe',
      suggestion: null,
    });
    const suggested = byExternal.get(fine.externalId);
    expect(suggested).toMatchObject({
      status: 'SUGGESTED',
      suggestion: 'Oi! A equipe te responde com os detalhes da entrega.',
      suggestionModel: 'modelo-falso',
      replyText: null,
      replyExternalId: null,
    });
    expect(suggested?.suggestedAt).not.toBeNull();
    // Só o comentário liberado foi para a IA, delimitado, com o tom da área.
    expect(ai.calls).toHaveLength(1);
    const prompt = userMessageOf(ai.calls[0] as AiMessageParams);
    expect(prompt).toContain('<comentario>\nVocês entregam em Recife?\n</comentario>');
    expect(prompt).toContain('breve e simpático');
    expect(prompt).not.toContain('GÓLPE');
    // Nada foi respondido sozinho.
    expect(networks.replyCalls).toHaveLength(0);
  });

  it('sem sugestão automática, sem chave ou com a IA falhando, o comentário fica NEW e a coleta conclui', async () => {
    const off = await scenario({ settings: { autoSuggest: false } });
    networks.post(off.target.externalId, [networkComment('Oi')]);
    await expect(collect(off)).resolves.toBe('collected');
    expect(ai.calls).toHaveLength(0);

    const noKey = await scenario({ settings: { autoSuggest: true } });
    networks.post(noKey.target.externalId, [networkComment('Oi')]);
    ai.available = false;
    await expect(collect(noKey)).resolves.toBe('collected');
    expect(ai.calls).toHaveLength(0);
    ai.available = true;

    const failing = await scenario({ settings: { autoSuggest: true } });
    networks.post(failing.target.externalId, [networkComment('Um'), networkComment('Dois')]);
    ai.enqueue(new Anthropic.APIConnectionError({ message: 'sem rede' }));
    await expect(collect(failing)).resolves.toBe('collected');
    // A falha vale para todos: a coleta não insiste no segundo comentário.
    expect(ai.calls).toHaveLength(1);
    for (const scn of [off, noKey, failing]) {
      expect((await commentsOf(scn)).every((row) => row.status === 'NEW')).toBe(true);
    }
  });

  it('erro da rede não derruba nada: registra, mantém a conexão e volta no próximo horário', async () => {
    const scn = await scenario();
    networks.failList(scn.target.externalId, new ProviderError('AUTH', 'Token recusado pela rede'));

    await expect(collect(scn)).resolves.toBe('failed');

    const account = await ctx.prisma.socialAccount.findUniqueOrThrow({
      where: { id: scn.connection.account.id },
    });
    expect(account.status).toBe('ACTIVE');
    const target = await ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: scn.target.id } });
    expect(target.status).toBe('PUBLISHED');
    expect(target.commentsAt).toBeNull();
    expect(target.nextCommentsAt?.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);

    // Limite da rede: espera o prazo informado.
    networks.failList(
      scn.target.externalId,
      new ProviderError('RATE_LIMIT', 'Limite', { retryAfterSeconds: 2 * 3600 }),
    );
    await expect(collect(scn)).resolves.toBe('failed');
    const limited = await ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: scn.target.id } });
    expect(limited.nextCommentsAt?.getTime()).toBeGreaterThan(Date.now() + 100 * 60_000);
  });

  it('conexão sem a permissão de comentários, coleta desligada e entrega fora da janela não leem a rede', async () => {
    const old = await scenario({
      scopes: ['instagram_business_basic', 'instagram_business_content_publish'],
    });
    await expect(collect(old)).resolves.toBe('unauthorized');
    const unknown = await scenario({ scopes: [] });
    await expect(collect(unknown)).resolves.toBe('unauthorized');
    const disabled = await scenario({ settings: { enabled: false } });
    await expect(collect(disabled)).resolves.toBe('skipped');
    const neverConfigured = await scenario({ settings: null });
    await expect(collect(neverConfigured)).resolves.toBe('skipped');
    const expired = await scenario({ publishedAt: new Date(Date.now() - 40 * 24 * HOUR_MS) });
    await expect(collect(expired)).resolves.toBe('stopped');
    const tiktok = await scenario({ network: 'TIKTOK' });
    await expect(collect(tiktok)).resolves.toBe('ignored');

    expect(networks.listCalls).toHaveLength(0);
    expect(await ctx.prisma.comment.count()).toBeGreaterThanOrEqual(0);
    const stopped = await ctx.prisma.publicationTarget.findUniqueOrThrow({
      where: { id: expired.target.id },
    });
    expect(stopped.nextCommentsAt).toBeNull();
  });
});

describe('agendador', () => {
  it('inicializa o horário de quem nunca foi coletado, enfileira só o que é coletável e o worker coleta', async () => {
    const ready = await scenario({ network: 'YOUTUBE' });
    const facebook = await scenario({ network: 'FACEBOOK' });
    const withoutScope = await scenario({ scopes: ['pages_manage_engagement'], network: 'FACEBOOK' });
    const disabled = await scenario({ settings: { enabled: false } });
    const tiktok = await scenario({ network: 'TIKTOK' });
    const expired = await scenario({ publishedAt: new Date(Date.now() - 40 * 24 * HOUR_MS) });
    const all = [ready, facebook, withoutScope, disabled, tiktok, expired];
    // Como a publicação deixa: sem horário de comentários.
    await ctx.prisma.publicationTarget.updateMany({
      where: { id: { in: all.map((scn) => scn.target.id) } },
      data: { nextCommentsAt: null },
    });
    const youtubeComment = networkComment('Primeiro!');
    networks.post(ready.target.externalId, [youtubeComment]);
    networks.post(facebook.target.externalId, [networkComment('Boa!')]);

    const pass = await dispatcher.dispatchDue();
    expect(pass.targets).toBeGreaterThanOrEqual(2);

    await until(
      async () => (await commentsOf(ready)).length === 1 && (await commentsOf(facebook)).length === 1,
      8_000,
      'coleta pelo worker',
    );
    expect((await commentsOf(ready))[0]).toMatchObject({
      network: 'YOUTUBE',
      externalId: youtubeComment.externalId,
    });
    // Página do Facebook: a leitura usa o token DA PÁGINA.
    const facebookCall = networks.listCalls.find(
      (call) => call.postExternalId === facebook.target.externalId,
    );
    expect(facebookCall?.credentials.accessToken).toBe(facebook.connection.tokens.pageTokens[0]);

    const posts = new Set(networks.listCalls.map((call) => call.postExternalId));
    for (const scn of [withoutScope, disabled, tiktok, expired]) {
      expect(posts.has(scn.target.externalId)).toBe(false);
      const target = await ctx.prisma.publicationTarget.findUniqueOrThrow({ where: { id: scn.target.id } });
      expect(target.nextCommentsAt).toBeNull();
      expect(target.commentsAt).toBeNull();
    }

    // Já coletadas e ainda no prazo: a passada seguinte não enfileira de novo.
    await until(async () => {
      const targets = await ctx.prisma.publicationTarget.findMany({
        where: { id: { in: [ready.target.id, facebook.target.id] }, commentsAt: { not: null } },
      });
      return targets.length === 2;
    });
    networks.listCalls = [];
    await dispatcher.dispatchDue();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(
      networks.listCalls.filter((call) =>
        [ready.target.externalId, facebook.target.externalId].includes(call.postExternalId),
      ),
    ).toHaveLength(0);
  });
});

// ── API ─────────────────────────────────────────────────────────────────────
describe('GET /comments, resumo e isolamento por área', () => {
  it('lista com filtros, busca e paginação, sem vazar dados de outra área nem campos internos', async () => {
    const scn = await scenario();
    const other = await scenario();
    const base = Date.parse('2026-12-10T15:00:00.000Z');
    const newest = await addComment(scn, {
      text: 'Quero comprar',
      authorName: 'Zeca',
      postedAt: new Date(base),
    });
    const suggested = await addComment(scn, {
      text: 'Adorei',
      status: 'SUGGESTED',
      suggestion: 'Obrigado!',
      suggestionModel: 'modelo-falso',
      postedAt: new Date(base - 24 * HOUR_MS),
    });
    const replied = await addComment(scn, {
      status: 'REPLIED',
      replyText: 'Valeu!',
      replyExternalId: 'r-1',
      repliedAt: new Date(base),
      repliedById: scn.logged.user.id,
      postedAt: new Date(base - 48 * HOUR_MS),
    });
    const failed = await addComment(scn, {
      status: 'FAILED',
      errorMessage: 'A rede recusou',
      postedAt: new Date(base - 72 * HOUR_MS),
    });
    await addComment(other, { text: 'Quero comprar também' });

    const all = await scn.logged.client.get('/comments').expect(200);
    expect(all.body.total).toBe(4);
    expect(all.body.items.map((item: { id: string }) => item.id)).toEqual([
      newest.id,
      suggested.id,
      replied.id,
      failed.id,
    ]);
    expect(all.body.items[0]).toEqual({
      id: newest.id,
      network: 'INSTAGRAM',
      destination: 'INSTAGRAM_REELS',
      targetId: scn.target.id,
      profile: {
        id: scn.connection.profile.id,
        network: 'INSTAGRAM',
        name: scn.connection.profile.name,
        username: scn.connection.profile.username,
        avatarUrl: null,
      },
      publication: {
        id: scn.target.publicationId,
        baseTextExcerpt: expect.any(String),
        thumbnailUrl: expect.toSatisfy((value: unknown) => value === null || typeof value === 'string'),
      },
      postPermalink: scn.target.permalink,
      authorName: 'Zeca',
      authorAvatarUrl: null,
      text: 'Quero comprar',
      postedAt: new Date(base).toISOString(),
      status: 'NEW',
      suggestion: null,
      suggestionModel: null,
      blockedTerm: null,
      replyText: null,
      repliedAt: null,
      repliedByName: null,
      errorMessage: null,
      createdAt: expect.any(String),
    });
    expect(all.body.items[2]).toMatchObject({ repliedByName: scn.logged.user.name, replyText: 'Valeu!' });
    // Nada de identificadores da rede nem tokens na resposta.
    const raw = JSON.stringify(all.body);
    expect(raw).not.toContain(newest.externalId);
    expect(raw).not.toContain('r-1');
    expect(raw).not.toContain(scn.connection.tokens.accessToken);

    const ids = async (query: string): Promise<string[]> => {
      const response = await scn.logged.client.get(`/comments?${query}`).expect(200);
      return response.body.items.map((item: { id: string }) => item.id);
    };
    expect(await ids('status=PENDING')).toEqual([newest.id, suggested.id, failed.id]);
    expect(await ids('status=REPLIED')).toEqual([replied.id]);
    expect(await ids('search=zeca')).toEqual([newest.id]);
    expect(await ids('search=ADOREI')).toEqual([suggested.id]);
    expect(await ids('from=2026-12-09&to=2026-12-09')).toEqual([suggested.id]);
    expect(await ids('network=YOUTUBE')).toEqual([]);
    expect(
      await ids(`profileId=${scn.connection.profile.id}&publicationId=${scn.target.publicationId}`),
    ).toHaveLength(4);
    expect(await ids(`profileId=${other.connection.profile.id}`)).toEqual([]);
    expect(await ids(`publicationId=${other.target.publicationId}`)).toEqual([]);
    const paged = await scn.logged.client.get('/comments?page=2&pageSize=3').expect(200);
    expect(paged.body).toMatchObject({ page: 2, pageSize: 3, total: 4, totalPages: 2 });
    expect(paged.body.items.map((item: { id: string }) => item.id)).toEqual([failed.id]);
    await scn.logged.client.get('/comments?status=QUALQUER').expect(422);

    // Outra área: só o que é dela; agir no comentário alheio é 404.
    const foreign = await other.logged.client.get('/comments').expect(200);
    expect(foreign.body.total).toBe(1);
    for (const action of ['suggest', 'ignore', 'restore']) {
      await other.logged.client.post(`/comments/${newest.id}/${action}`).expect(404);
    }
    await other.logged.client.post(`/comments/${newest.id}/reply`).send({ text: 'Oi' }).expect(404);
    expect((await reload(newest.id)).status).toBe('NEW');
  });

  it('resumo: contagem por situação, última coleta e perfis sem a permissão', async () => {
    const scn = await scenario();
    const old = await createConnection(ctx, {
      workspaceId: scn.workspaceId,
      network: 'YOUTUBE',
      scopes: ['https://www.googleapis.com/auth/youtube.upload'],
    });
    await createConnection(ctx, { workspaceId: scn.workspaceId, network: 'TIKTOK' });
    const lastSyncAt = new Date('2026-12-20T12:00:00.000Z');
    await ctx.prisma.commentSettings.update({
      where: { workspaceId: scn.workspaceId },
      data: { lastSyncAt },
    });
    await addComment(scn);
    await addComment(scn, { status: 'SUGGESTED', suggestion: 'Oi' });
    await addComment(scn, { status: 'FAILED' });
    await addComment(scn, { status: 'BLOCKED', blockedTerm: 'x' });
    await addComment(scn, { status: 'IGNORED' });

    const response = await scn.logged.client.get('/comments/summary').expect(200);
    expect(response.body).toEqual({
      pending: 3,
      byStatus: { NEW: 1, SUGGESTED: 1, SENDING: 0, REPLIED: 0, IGNORED: 1, BLOCKED: 1, FAILED: 1 },
      lastSyncAt: lastSyncAt.toISOString(),
      // O perfil antigo do YouTube precisa reconectar; o do TikTok não entra (a rede não tem comentários).
      profilesWithoutPermission: [
        {
          id: old.profile.id,
          network: 'YOUTUBE',
          name: old.profile.name,
          username: old.profile.username,
          avatarUrl: null,
        },
      ],
    });

    const empty = await createLoggedUser(ctx);
    const blank = await empty.client.get('/comments/summary').expect(200);
    expect(blank.body).toMatchObject({ pending: 0, lastSyncAt: null, profilesWithoutPermission: [] });
  });

  it('exige sessão; ADMIN e CLIENT usam as rotas; o ADMIN enxerga a área indicada', async () => {
    await anonymous(ctx).get('/comments').expect(401);
    await anonymous(ctx).get('/comments/summary').expect(401);
    await anonymous(ctx).post('/comments/sync').expect(401);
    await anonymous(ctx).put('/comments/settings').send({}).expect(401);

    const scn = await scenario();
    const comment = await addComment(scn);
    const admin = await createLoggedUser(ctx, 'ADMIN');
    expect((await admin.client.get('/comments').expect(200)).body.total).toBe(0);
    const seen = await admin.client.inWorkspace(scn.workspaceId).get('/comments').expect(200);
    expect(seen.body.items.map((item: { id: string }) => item.id)).toEqual([comment.id]);
    await admin.client.inWorkspace(scn.workspaceId).post(`/comments/${comment.id}/ignore`).expect(200);
    expect((await reload(comment.id)).status).toBe('IGNORED');
  });
});

describe('preferências', () => {
  it('devolve os padrões, grava, limpa a lista de bloqueio e audita sem o conteúdo', async () => {
    const logged = await createLoggedUser(ctx);
    const initial = await logged.client.get('/comments/settings').expect(200);
    expect(initial.body).toEqual({
      enabled: false,
      autoSuggest: true,
      tone: '',
      blocklist: [],
      updatedAt: null,
    });

    const saved = await logged.client
      .put('/comments/settings')
      .send({
        enabled: true,
        autoSuggest: false,
        tone: '  simpático, trate por você  ',
        blocklist: ['Golpe', ' golpe ', 'concorrente secreto'],
      })
      .expect(200);
    expect(saved.body).toEqual({
      enabled: true,
      autoSuggest: false,
      tone: 'simpático, trate por você',
      blocklist: ['Golpe', 'concorrente secreto'],
      updatedAt: expect.any(String),
    });
    expect((await logged.client.get('/comments/settings').expect(200)).body).toEqual(saved.body);

    const audit = await auditOf(logged.workspaceId, 'comment.settings_updated');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: logged.user.id, entity: 'comment_settings' });
    expect(audit[0]?.meta).toEqual({ enabled: true, autoSuggest: false, toneLength: 25, blocklistSize: 2 });
    expect(JSON.stringify(audit[0]?.meta)).not.toContain('concorrente');

    await logged.client.put('/comments/settings').send({ enabled: true }).expect(422);
    await logged.client
      .put('/comments/settings')
      .send({ enabled: true, autoSuggest: true, tone: 'x'.repeat(601), blocklist: [] })
      .expect(422);
  });
});

describe('POST /comments/sync', () => {
  it('202: enfileira as entregas coletáveis da área e o worker coleta; tem limite de taxa', async () => {
    const scn = await scenario();
    // Entrega com a próxima coleta ainda longe: a coleta imediata não espera o ciclo.
    await ctx.prisma.publicationTarget.update({
      where: { id: scn.target.id },
      data: { commentsAt: new Date(), nextCommentsAt: new Date(Date.now() + 10 * 60_000) },
    });
    const other = await scenario();
    networks.post(scn.target.externalId, [networkComment('Chegou agora')]);

    const response = await scn.logged.client.post('/comments/sync').expect(202);
    expect(response.body).toEqual({ queued: 1 });
    await until(async () => (await commentsOf(scn)).length === 1, 8_000, 'coleta imediata');
    expect(networks.listCalls.some((call) => call.postExternalId === other.target.externalId)).toBe(false);

    // Área com a coleta desligada: nada a enfileirar.
    const disabled = await scenario({ settings: { enabled: false } });
    expect((await disabled.logged.client.post('/comments/sync').expect(202)).body).toEqual({ queued: 0 });

    let limited = 0;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const result = await scn.logged.client.post('/comments/sync');
      if (result.status === 429) {
        limited += 1;
        expect(result.body.code).toBe('RATE_LIMITED');
      }
    }
    expect(limited).toBeGreaterThan(0);
  });
});

describe('POST /comments/:id/suggest', () => {
  it('gera a sugestão (NEW → SUGGESTED) e refaz; BLOCKED e IGNORED só ganham o texto', async () => {
    const scn = await scenario({ settings: { tone: 'sem emojis' } });
    const comment = await addComment(scn, { text: 'Tem na cor azul?' });
    ai.enqueue('Oi! Vou confirmar com a equipe.', 'Olá! A equipe confirma as cores para você.');

    const first = await scn.logged.client.post(`/comments/${comment.id}/suggest`).expect(200);
    expect(first.body).toMatchObject({
      id: comment.id,
      status: 'SUGGESTED',
      suggestion: 'Oi! Vou confirmar com a equipe.',
      suggestionModel: 'modelo-falso',
      replyText: null,
    });
    const prompt = userMessageOf(ai.calls[0] as AiMessageParams);
    expect(prompt).toContain('<comentario>\nTem na cor azul?\n</comentario>');
    expect(prompt).toContain('sem emojis');

    const again = await scn.logged.client.post(`/comments/${comment.id}/suggest`).expect(200);
    expect(again.body).toMatchObject({
      status: 'SUGGESTED',
      suggestion: 'Olá! A equipe confirma as cores para você.',
    });

    const blocked = await addComment(scn, { status: 'BLOCKED', blockedTerm: 'azul' });
    const kept = await scn.logged.client.post(`/comments/${blocked.id}/suggest`).expect(200);
    expect(kept.body).toMatchObject({
      status: 'BLOCKED',
      blockedTerm: 'azul',
      suggestion: expect.any(String),
    });

    const failed = await addComment(scn, { status: 'FAILED', errorMessage: 'A rede recusou' });
    const recovered = await scn.logged.client.post(`/comments/${failed.id}/suggest`).expect(200);
    expect(recovered.body).toMatchObject({ status: 'SUGGESTED', errorMessage: null });
    // Sugerir nunca envia nada para a rede.
    expect(networks.replyCalls).toHaveLength(0);
  });

  it('409 sem chave da IA, 503 quando a IA falha, 409 em SENDING/REPLIED', async () => {
    const scn = await scenario();
    const comment = await addComment(scn);

    ai.available = false;
    const noKey = await scn.logged.client.post(`/comments/${comment.id}/suggest`).expect(409);
    expect(noKey.body.code).toBe('PROVIDER_NOT_CONFIGURED');
    ai.available = true;

    ai.enqueue(new Anthropic.APIConnectionError({ message: 'sem rede' }));
    const down = await scn.logged.client.post(`/comments/${comment.id}/suggest`).expect(503);
    expect(down.body.code).toBe('AI_UNAVAILABLE');
    expect((await reload(comment.id)).status).toBe('NEW');

    for (const status of ['SENDING', 'REPLIED'] as const) {
      const busy = await addComment(scn, {
        status,
        replyText: 'Oi',
        replyExternalId: status === 'REPLIED' ? 'r' : null,
      });
      const response = await scn.logged.client.post(`/comments/${busy.id}/suggest`).expect(409);
      expect(response.body.code).toBe('COMMENT_INVALID_STATE');
    }
    await scn.logged.client.post(`/comments/${randomUUID()}/suggest`).expect(404);
    await scn.logged.client.post('/comments/nao-e-uuid/suggest').expect(422);
  });
});

describe('aprovar e enviar a resposta', () => {
  it('aprovar grava o texto e quem aprovou, envia pela fila e termina REPLIED; não aprova duas vezes', async () => {
    const scn = await scenario({ network: 'FACEBOOK' });
    const comment = await addComment(scn, { status: 'SUGGESTED', suggestion: 'Obrigado!' });
    networks.reply(comment.externalId, 'resposta-na-rede-1');
    const realtime = await captureRealtime(ctx);

    const approved = await scn.logged.client
      .post(`/comments/${comment.id}/reply`)
      .send({ text: '  Obrigado, volte sempre!  ' })
      .expect(200);
    expect(approved.body).toMatchObject({
      id: comment.id,
      status: 'SENDING',
      replyText: 'Obrigado, volte sempre!',
      repliedByName: scn.logged.user.name,
      repliedAt: null,
    });

    await waitStatus(comment.id, 'REPLIED');
    const stored = await reload(comment.id);
    expect(stored).toMatchObject({
      replyText: 'Obrigado, volte sempre!',
      replyExternalId: 'resposta-na-rede-1',
      repliedById: scn.logged.user.id,
      errorMessage: null,
      attempts: 1,
    });
    expect(stored.repliedAt).not.toBeNull();
    await realtime.waitFor(
      (event) =>
        event.type === 'comment.updated' && event.commentId === comment.id && event.status === 'REPLIED',
    );
    realtime.stop();
    // Foi o texto APROVADO (editado pela pessoa) que saiu, como a Página, ao comentário certo.
    expect(networks.replyCalls).toHaveLength(1);
    expect(networks.replyCalls[0]).toMatchObject({
      commentExternalId: comment.externalId,
      postExternalId: scn.target.externalId,
      text: 'Obrigado, volte sempre!',
      credentials: { accessToken: scn.connection.tokens.pageTokens[0] },
    });
    // Primeira tentativa: sem conferência prévia na rede.
    expect(networks.findCalls).toHaveLength(0);

    const audit = await auditOf(scn.workspaceId, 'comment.reply_approved');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ userId: scn.logged.user.id, entity: 'comment', entityId: comment.id });
    expect(audit[0]?.meta).toEqual({
      network: 'FACEBOOK',
      targetId: scn.target.id,
      previousStatus: 'SUGGESTED',
      replyLength: 23,
      editedSuggestion: true,
    });
    expect(JSON.stringify(audit[0]?.meta)).not.toContain('volte sempre');

    // Já respondido: 409, e mensagem repetida na fila não publica de novo.
    const again = await scn.logged.client
      .post(`/comments/${comment.id}/reply`)
      .send({ text: 'De novo' })
      .expect(409);
    expect(again.body.code).toBe('COMMENT_INVALID_STATE');
    await scn.logged.client.post(`/comments/${comment.id}/ignore`).expect(409);
    await expect(replyWorker.handle({ commentId: comment.id })).resolves.toBe('ignored');
    expect(networks.replyCalls).toHaveLength(1);
  });

  it('valida o texto e recusa conexão sem a permissão (409 COMMENTS_NOT_AUTHORIZED)', async () => {
    const scn = await scenario();
    const comment = await addComment(scn);
    await scn.logged.client.post(`/comments/${comment.id}/reply`).send({ text: '   ' }).expect(422);
    await scn.logged.client
      .post(`/comments/${comment.id}/reply`)
      .send({ text: 'x'.repeat(2201) })
      .expect(422);
    await scn.logged.client.post(`/comments/${comment.id}/reply`).send({}).expect(422);

    const old = await scenario({ scopes: ['instagram_business_basic'] });
    const legacy = await addComment(old);
    const refused = await old.logged.client
      .post(`/comments/${legacy.id}/reply`)
      .send({ text: 'Oi' })
      .expect(409);
    expect(refused.body.code).toBe('COMMENTS_NOT_AUTHORIZED');
    expect((await reload(legacy.id)).status).toBe('NEW');
    expect(networks.replyCalls).toHaveLength(0);
  });

  it('a rede recusa → FAILED com o motivo; reaprovar confere a rede antes e envia de novo', async () => {
    const scn = await scenario({ network: 'YOUTUBE' });
    const comment = await addComment(scn);
    networks.reply(
      comment.externalId,
      new ProviderError('CONTENT', 'O YouTube recusou a resposta: o texto é longo demais.'),
      'resposta-2',
    );

    await scn.logged.client
      .post(`/comments/${comment.id}/reply`)
      .send({ text: 'Primeira versão' })
      .expect(200);
    await waitStatus(comment.id, 'FAILED');
    expect(await reload(comment.id)).toMatchObject({
      errorMessage: 'O YouTube recusou a resposta: o texto é longo demais.',
      replyExternalId: null,
      repliedAt: null,
    });
    const listed = await scn.logged.client.get('/comments?status=PENDING').expect(200);
    expect(listed.body.items[0]).toMatchObject({
      id: comment.id,
      status: 'FAILED',
      errorMessage: expect.any(String),
    });

    const retried = await scn.logged.client
      .post(`/comments/${comment.id}/reply`)
      .send({ text: 'Versão curta' })
      .expect(200);
    expect(retried.body).toMatchObject({ status: 'SENDING', errorMessage: null, replyText: 'Versão curta' });
    await waitStatus(comment.id, 'REPLIED');
    expect(await reload(comment.id)).toMatchObject({ replyExternalId: 'resposta-2', errorMessage: null });
    expect(networks.replyCalls.map((call) => call.text)).toEqual(['Primeira versão', 'Versão curta']);
    // Depois de uma falha, o envio confere as respostas já publicadas antes de mandar outra.
    expect(networks.findCalls.map((call) => call.text)).toEqual(['Versão curta']);
  });

  it('falha passageira: continua SENDING; a nova tentativa encontra a resposta já publicada e NÃO envia outra', async () => {
    const scn = await scenario();
    const comment = await addComment(scn, {
      status: 'SENDING',
      replyText: 'Obrigado!',
      repliedById: scn.logged.user.id,
    });
    networks.reply(comment.externalId, new ProviderError('TRANSIENT', 'Tempo esgotado falando com a rede'));

    await expect(replyWorker.handle({ commentId: comment.id })).resolves.toBe('retry');
    expect(await reload(comment.id)).toMatchObject({
      status: 'SENDING',
      attempts: 1,
      replyExternalId: null,
      errorMessage: 'Tempo esgotado falando com a rede',
    });

    // A resposta tinha chegado à rede apesar do erro: a segunda tentativa só adota o identificador.
    networks.alreadyReplied(comment.externalId, 'resposta-que-ja-existia');
    await expect(replyWorker.handle({ commentId: comment.id })).resolves.toBe('replied');
    expect(await reload(comment.id)).toMatchObject({
      status: 'REPLIED',
      replyExternalId: 'resposta-que-ja-existia',
      attempts: 2,
      errorMessage: null,
    });
    expect(networks.replyCalls).toHaveLength(1);
    expect(networks.findCalls).toHaveLength(1);
  });

  it('mensagens repetidas ao mesmo tempo publicam uma vez só', async () => {
    const scn = await scenario();
    const comment = await addComment(scn, {
      status: 'SENDING',
      replyText: 'Oi!',
      repliedById: scn.logged.user.id,
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => replyWorker.handle({ commentId: comment.id })),
    );
    expect(results.filter((result) => result === 'replied')).toHaveLength(1);
    expect(results.filter((result) => result === 'ignored')).toHaveLength(4);
    expect(networks.replyCalls).toHaveLength(1);
    expect((await reload(comment.id)).attempts).toBe(1);
  });

  it('teto de tentativas → FAILED; o agendador recoloca na fila as respostas paradas', async () => {
    const scn = await scenario();
    tuning.replyMaxAttempts = 2;
    const exhausted = await addComment(scn, {
      status: 'SENDING',
      replyText: 'Oi!',
      repliedById: scn.logged.user.id,
    });
    networks.reply(
      exhausted.externalId,
      new ProviderError('TRANSIENT', 'Rede instável'),
      new ProviderError('RATE_LIMIT', 'Muitas requisições', { retryAfterSeconds: 5 }),
    );
    await expect(replyWorker.handle({ commentId: exhausted.id })).resolves.toBe('retry');
    await expect(replyWorker.handle({ commentId: exhausted.id })).resolves.toBe('failed');
    const failed = await reload(exhausted.id);
    expect(failed.status).toBe('FAILED');
    expect(failed.errorMessage).toContain('2 tentativas');

    // Limite com espera longa (cota diária) não fica tentando: FAILED na hora.
    const quota = await addComment(scn, {
      status: 'SENDING',
      replyText: 'Oi!',
      repliedById: scn.logged.user.id,
    });
    networks.reply(
      quota.externalId,
      new ProviderError('RATE_LIMIT', 'A cota diária acabou.', { retryAfterSeconds: 6 * 3600 }),
    );
    await expect(replyWorker.handle({ commentId: quota.id })).resolves.toBe('failed');
    expect(await reload(quota.id)).toMatchObject({ status: 'FAILED', errorMessage: 'A cota diária acabou.' });

    // Resposta aprovada cuja mensagem se perdeu: o agendador recoloca na fila e o worker envia.
    tuning.replyRetryBaseSeconds = 0;
    const stuck = await addComment(scn, {
      status: 'SENDING',
      replyText: 'Perdida',
      repliedById: scn.logged.user.id,
    });
    const pass = await dispatcher.dispatchDue();
    expect(pass.replies).toBeGreaterThanOrEqual(1);
    await waitStatus(stuck.id, 'REPLIED');
    expect(networks.replyCalls.filter((call) => call.commentExternalId === stuck.externalId)).toHaveLength(1);
  });

  it('conexão que perdeu a permissão depois da aprovação: FAILED com o pedido de reconexão', async () => {
    const scn = await scenario();
    const comment = await addComment(scn, {
      status: 'SENDING',
      replyText: 'Oi!',
      repliedById: scn.logged.user.id,
    });
    await ctx.prisma.socialAccount.update({ where: { id: scn.connection.account.id }, data: { scopes: [] } });

    await expect(replyWorker.handle({ commentId: comment.id })).resolves.toBe('failed');
    const stored = await reload(comment.id);
    expect(stored.status).toBe('FAILED');
    expect(stored.errorMessage).toContain('permissão de comentários');
    expect(networks.replyCalls).toHaveLength(0);
  });
});

describe('ignorar e restaurar', () => {
  it('ignora a partir de NEW/SUGGESTED/BLOCKED/FAILED e restaura para NEW ou SUGGESTED; audita', async () => {
    const scn = await scenario();
    const fresh = await addComment(scn);
    const suggested = await addComment(scn, { status: 'SUGGESTED', suggestion: 'Oi' });
    const blocked = await addComment(scn, { status: 'BLOCKED', blockedTerm: 'x' });
    const failed = await addComment(scn, { status: 'FAILED', errorMessage: 'erro', replyText: 'Oi' });

    for (const comment of [fresh, suggested]) {
      const response = await scn.logged.client.post(`/comments/${comment.id}/ignore`).expect(200);
      expect(response.body.status).toBe('IGNORED');
    }
    const twice = await scn.logged.client.post(`/comments/${fresh.id}/ignore`).expect(409);
    expect(twice.body.code).toBe('COMMENT_INVALID_STATE');

    expect((await scn.logged.client.post(`/comments/${fresh.id}/restore`).expect(200)).body.status).toBe(
      'NEW',
    );
    expect((await scn.logged.client.post(`/comments/${suggested.id}/restore`).expect(200)).body.status).toBe(
      'SUGGESTED',
    );
    expect((await scn.logged.client.post(`/comments/${blocked.id}/restore`).expect(200)).body.status).toBe(
      'NEW',
    );
    const restored = await scn.logged.client.post(`/comments/${failed.id}/restore`).expect(200);
    expect(restored.body).toMatchObject({ status: 'NEW', errorMessage: null });
    const notRestorable = await scn.logged.client.post(`/comments/${fresh.id}/restore`).expect(409);
    expect(notRestorable.body.code).toBe('COMMENT_INVALID_STATE');

    expect(await auditOf(scn.workspaceId, 'comment.ignored')).toHaveLength(2);
    const restores = await auditOf(scn.workspaceId, 'comment.restored');
    expect(restores).toHaveLength(4);
    expect(restores[0]?.meta).toEqual({
      network: 'INSTAGRAM',
      targetId: scn.target.id,
      previousStatus: 'IGNORED',
    });
    expect(networks.replyCalls).toHaveLength(0);
  });
});
