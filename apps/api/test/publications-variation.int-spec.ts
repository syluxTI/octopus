/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import Anthropic from '@anthropic-ai/sdk';
import {
  type CreatePublicationsResponse,
  createPublicationsResponseSchema,
  type Destination,
  type PublicationDetail,
  publicationDetailSchema,
  validateDestinationText,
} from '@octopus/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MediaAsset } from '../src/generated/prisma/client.js';
import { PublicationStateService } from '../src/modules/publications/publication-state.service.js';
import {
  AiClient,
  type AiCallOptions,
  type AiMessage,
  type AiMessageParams,
  type AiModelInfo,
  DEFAULT_AI_MODEL,
} from '../src/modules/texts/ai-client.js';
import { MAX_VERSIONS_PER_CALL } from '../src/modules/texts/vary-prompt.js';
import {
  type ConnectionFixture,
  createConnection,
  createLoggedUser,
  createPublicationVideo,
  createTestApp,
  type LoggedUser,
  type TestApp,
} from './helpers/index.js';

/**
 * Decisão P2 de ponta a ponta, com a IA simulada: variação de texto por perfil (criar e alterar) e intervalo
 * entre perfis nas ações (alterar horário, cancelar, reenviar).
 */

const TEST_KEY = 'sk-ant-chave-de-teste-nunca-real';
const MINUTE = 60_000;

type Reply = AiMessage | Error | ((params: AiMessageParams) => AiMessage);

/** Cliente de IA falso: devolve mensagens e lança erros no formato da SDK, e guarda os pedidos recebidos. */
class FakeAiClient extends AiClient {
  readonly available = true;
  readonly calls: Array<{ params: AiMessageParams; options: AiCallOptions }> = [];
  defaultReply: Reply | null = null;
  private readonly queue: Reply[] = [];

  enqueue(...replies: Reply[]): void {
    this.queue.push(...replies);
  }

  reset(): void {
    this.calls.length = 0;
    this.queue.length = 0;
    this.defaultReply = null;
  }

  createMessage(params: AiMessageParams, options: AiCallOptions): Promise<AiMessage> {
    this.calls.push({ params, options });
    const next = this.queue.shift() ?? this.defaultReply;
    if (next === null) return Promise.reject(new Error('FakeAiClient: nenhuma resposta enfileirada'));
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(typeof next === 'function' ? next(params) : next);
  }

  retrieveModel(): Promise<AiModelInfo> {
    return Promise.reject(new Error('FakeAiClient: retrieveModel não é usado nestes testes'));
  }
}

function aiMessage(json: unknown, overrides: Partial<AiMessage> = {}): AiMessage {
  return {
    id: 'msg_falso',
    type: 'message',
    role: 'assistant',
    model: DEFAULT_AI_MODEL,
    content: [
      { type: 'text', text: typeof json === 'string' ? json : JSON.stringify(json), citations: null },
    ],
    stop_reason: 'end_turn',
    stop_sequence: null,
    stop_details: null,
    ...overrides,
  } as AiMessage;
}

/** Campos pedidos (v1...vN). */
const requestedKeys = (params: AiMessageParams): string[] =>
  (params.output_config?.format?.schema as { required: string[] }).required;
/** O formato de cada versão pede título? (as versões compartilham uma definição em `$defs`) */
const wantsTitle = (params: AiMessageParams): boolean =>
  JSON.stringify(params.output_config?.format?.schema).includes('"title"');
const systemOf = (params: AiMessageParams): string =>
  Array.isArray(params.system)
    ? params.system.map((block) => block.text).join('\n\n')
    : (params.system ?? '');
const userOf = (params: AiMessageParams): string => {
  const { content } = params.messages[0]!;
  return typeof content === 'string' ? content : JSON.stringify(content);
};
/** Destino do pedido, lido das instruções ("(campo FACEBOOK_REELS)"). */
const destinationOf = (params: AiMessageParams): Destination =>
  /\(campo ([A-Z_]+)\)/.exec(systemOf(params))![1] as Destination;

/** Responde cada versão pedida com um texto curto, válido e reconhecível. */
const versions =
  (tag = 'Versão') =>
  (params: AiMessageParams): AiMessage =>
    aiMessage(
      Object.fromEntries(
        requestedKeys(params).map((key) => [
          key,
          wantsTitle(params)
            ? {
                title: `${tag} ${key} título ${destinationOf(params)}`,
                body: `${tag} ${key} de ${destinationOf(params)} #octopus`,
              }
            : { body: `${tag} ${key} de ${destinationOf(params)} #octopus` },
        ]),
      ),
    );

const apiError = (status: number, type: string, message: string): Error =>
  Anthropic.APIError.generate(status, { type: 'error', error: { type, message } }, undefined, new Headers());

const text = (destination: Destination, extra: Record<string, unknown> = {}) => ({
  destination,
  title: destination.startsWith('YOUTUBE') ? `Título ${destination}` : null,
  body: `Legenda para ${destination} #octopus`,
  ...extra,
});

describe('decisão P2: variação por perfil e intervalo entre perfis', () => {
  const fake = new FakeAiClient();
  let ctx: TestApp;
  let user: LoggedUser;
  let video: MediaAsset;
  let instagram: ConnectionFixture;
  let facebook: ConnectionFixture;
  let youtubeA: ConnectionFixture;
  let youtubeB: ConnectionFixture;

  beforeAll(async () => {
    ctx = await createTestApp(
      { ANTHROPIC_API_KEY: TEST_KEY, AI_TIMEOUT_SECONDS: '30' },
      { configure: (builder) => builder.overrideProvider(AiClient).useValue(fake) },
    );
    user = await createLoggedUser(ctx, 'CLIENT');
    const { workspaceId } = user;
    video = await createPublicationVideo(ctx, { workspaceId, uploadedById: user.user.id });
    instagram = await createConnection(ctx, { workspaceId, network: 'INSTAGRAM' });
    facebook = await createConnection(ctx, { workspaceId, network: 'FACEBOOK', pages: 3 });
    youtubeA = await createConnection(ctx, { workspaceId, network: 'YOUTUBE' });
    youtubeB = await createConnection(ctx, { workspaceId, network: 'YOUTUBE' });
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(() => {
    fake.reset();
  });

  const countAll = async () => ({
    publications: await ctx.prisma.publication.count(),
    texts: await ctx.prisma.publicationText.count(),
    targets: await ctx.prisma.publicationTarget.count(),
  });
  const pages = (count = 3) =>
    facebook.profiles
      .slice(0, count)
      .map((profile) => ({ profileId: profile.id, destination: 'FACEBOOK_REELS' as const }));
  /** Instagram (1 perfil), 3 Páginas e 2 canais do YouTube (Shorts). */
  const fullBody = (extra: Record<string, unknown> = {}) => ({
    items: [
      {
        mediaAssetId: video.id,
        baseText: 'Texto-base do lançamento',
        texts: [text('INSTAGRAM_REELS'), text('FACEBOOK_REELS'), text('YOUTUBE_SHORTS')],
      },
    ],
    targets: [
      { profileId: instagram.profile.id, destination: 'INSTAGRAM_REELS' },
      ...pages(),
      { profileId: youtubeA.profile.id, destination: 'YOUTUBE_SHORTS' },
      { profileId: youtubeB.profile.id, destination: 'YOUTUBE_SHORTS' },
    ],
    mode: 'NOW',
    varyTextPerProfile: true,
    ...extra,
  });
  const facebookBody = (extra: Record<string, unknown> = {}) => ({
    items: [{ mediaAssetId: video.id, baseText: 'Texto-base', texts: [text('FACEBOOK_REELS')] }],
    targets: pages(),
    mode: 'NOW',
    varyTextPerProfile: true,
    ...extra,
  });
  const targetOf = (publication: PublicationDetail, profileId: string) =>
    publication.targets.find((target) => target.profile.id === profileId)!;
  const inHours = (hours: number): Date => {
    const date = new Date(Date.now() + hours * 3600_000);
    date.setMilliseconds(0);
    return date;
  };

  describe('criar com variação por perfil', () => {
    it('uma chamada à IA por destino com 2+ perfis; o 1º perfil fica com o texto do destino e os demais ganham a sua versão', async () => {
      fake.defaultReply = versions();
      const response = await user.client.post('/publications').send(fullBody()).expect(201);
      const publication = createPublicationsResponseSchema.parse(response.body).publications[0]!;
      expect(publication.varyTextPerProfile).toBe(true);

      // Instagram tem um só perfil: nenhuma chamada para ele.
      expect(fake.calls.map((call) => destinationOf(call.params)).sort()).toEqual([
        'FACEBOOK_REELS',
        'YOUTUBE_SHORTS',
      ]);
      const facebookCall = fake.calls.find((call) => destinationOf(call.params) === 'FACEBOOK_REELS')!;
      expect(requestedKeys(facebookCall.params)).toEqual(['v1', 'v2']);
      expect(wantsTitle(facebookCall.params)).toBe(false);
      // O modelo recebe o texto FINAL do destino (não o texto-base) e o teto de tempo configurado.
      expect(userOf(facebookCall.params)).toContain('Legenda para FACEBOOK_REELS #octopus');
      expect(userOf(facebookCall.params)).not.toContain('Texto-base do lançamento');
      expect(facebookCall.options.timeoutMs).toBe(30_000);
      const youtubeCall = fake.calls.find((call) => destinationOf(call.params) === 'YOUTUBE_SHORTS')!;
      expect(requestedKeys(youtubeCall.params)).toEqual(['v1']);
      expect(wantsTitle(youtubeCall.params)).toBe(true);
      expect(userOf(youtubeCall.params)).toContain('<titulo>Título YOUTUBE_SHORTS</titulo>');

      expect(targetOf(publication, instagram.profile.id).text).toBeNull();
      expect(targetOf(publication, facebook.profiles[0]!.id).text).toBeNull();
      expect(targetOf(publication, facebook.profiles[1]!.id).text).toEqual({
        title: null,
        body: 'Versão v1 de FACEBOOK_REELS #octopus',
      });
      expect(targetOf(publication, facebook.profiles[2]!.id).text).toEqual({
        title: null,
        body: 'Versão v2 de FACEBOOK_REELS #octopus',
      });
      expect(targetOf(publication, youtubeA.profile.id).text).toBeNull();
      expect(targetOf(publication, youtubeB.profile.id).text).toEqual({
        title: 'Versão v1 título YOUTUBE_SHORTS',
        body: 'Versão v1 de YOUTUBE_SHORTS #octopus',
      });
      // O texto do destino continua sendo o que a pessoa aprovou.
      expect(publication.texts.find((entry) => entry.destination === 'FACEBOOK_REELS')!.body).toBe(
        'Legenda para FACEBOOK_REELS #octopus',
      );

      const rows = await ctx.prisma.publicationTarget.findMany({ where: { publicationId: publication.id } });
      const row = (profileId: string) => rows.find((entry) => entry.profileId === profileId)!;
      expect(row(facebook.profiles[0]!.id)).toMatchObject({ textTitle: null, textBody: null });
      expect(row(facebook.profiles[2]!.id)).toMatchObject({
        textTitle: null,
        textBody: 'Versão v2 de FACEBOOK_REELS #octopus',
      });
      expect(row(youtubeB.profile.id)).toMatchObject({
        textTitle: 'Versão v1 título YOUTUBE_SHORTS',
        textBody: 'Versão v1 de YOUTUBE_SHORTS #octopus',
      });
      const stored = await ctx.prisma.publication.findUniqueOrThrow({ where: { id: publication.id } });
      expect(stored.varyTextPerProfile).toBe(true);

      const audit = await ctx.prisma.auditLog.findFirstOrThrow({
        where: { action: 'publication.created', entityId: publication.id },
      });
      expect(audit.meta).toMatchObject({ varyTextPerProfile: true, variedTargets: 3 });
      // O texto de cada perfil nunca vai para a auditoria.
      expect(JSON.stringify(audit.meta)).not.toMatch(/Versão|Legenda/);
    });

    it('lote de vídeos: cada vídeo tem as suas versões (uma chamada por vídeo e destino)', async () => {
      fake.defaultReply = versions();
      const second = await createPublicationVideo(ctx, {
        workspaceId: user.workspaceId,
        uploadedById: user.user.id,
      });
      const response = await user.client
        .post('/publications')
        .send({
          ...facebookBody(),
          items: [
            { mediaAssetId: video.id, baseText: 'Um', texts: [text('FACEBOOK_REELS', { body: 'Primeiro' })] },
            {
              mediaAssetId: second.id,
              baseText: 'Dois',
              texts: [text('FACEBOOK_REELS', { body: 'Segundo' })],
            },
          ],
        })
        .expect(201);
      const body = response.body as CreatePublicationsResponse;
      expect(body.publications).toHaveLength(2);
      expect(fake.calls).toHaveLength(2);
      expect(fake.calls.map((call) => userOf(call.params)).sort()).toEqual([
        expect.stringContaining('Primeiro'),
        expect.stringContaining('Segundo'),
      ]);
      for (const publication of body.publications) {
        expect(publication.targets.filter((target) => target.text !== null)).toHaveLength(2);
      }
    });

    it('versão fora das regras é encaixada; versão vazia ou igual ao original cai no texto do destino', async () => {
      const tooLong = `${'Frase bem comprida para estourar o limite. '.repeat(80)}#octopus`;
      expect(validateDestinationText('FACEBOOK_REELS', { title: null, body: tooLong })).not.toEqual([]);
      fake.enqueue(aiMessage({ v1: { body: tooLong }, v2: { body: '   ' } }));
      const response = await user.client.post('/publications').send(facebookBody()).expect(201);
      const publication = (response.body as CreatePublicationsResponse).publications[0]!;

      const fitted = targetOf(publication, facebook.profiles[1]!.id).text!;
      expect(fitted).not.toBeNull();
      expect(fitted.body.length).toBeLessThan(tooLong.length);
      expect(fitted.body.startsWith('Frase bem comprida')).toBe(true);
      expect(validateDestinationText('FACEBOOK_REELS', fitted)).toEqual([]);
      expect(targetOf(publication, facebook.profiles[2]!.id).text).toBeNull();
      expect(targetOf(publication, facebook.profiles[0]!.id).text).toBeNull();

      // YouTube: sem título, o ajuste tira um da primeira linha; versão idêntica ao texto do destino não é gravada.
      fake.enqueue(aiMessage({ v1: { title: '', body: 'Abertura diferente\nResto da descrição #octopus' } }));
      fake.enqueue(
        aiMessage({ v1: { title: 'Título YOUTUBE_VIDEO', body: 'Legenda para YOUTUBE_VIDEO #octopus' } }),
      );
      const youtubeBody = (destination: Destination) => ({
        items: [{ mediaAssetId: video.id, baseText: 'Texto-base', texts: [text(destination)] }],
        targets: [youtubeA, youtubeB].map((channel) => ({ profileId: channel.profile.id, destination })),
        mode: 'NOW',
        varyTextPerProfile: true,
      });
      const shorts = await user.client.post('/publications').send(youtubeBody('YOUTUBE_SHORTS')).expect(201);
      expect(
        targetOf((shorts.body as CreatePublicationsResponse).publications[0]!, youtubeB.profile.id).text,
      ).toEqual({ title: 'Abertura diferente', body: 'Abertura diferente\nResto da descrição #octopus' });
      const common = await user.client.post('/publications').send(youtubeBody('YOUTUBE_VIDEO')).expect(201);
      expect(
        targetOf((common.body as CreatePublicationsResponse).publications[0]!, youtubeB.profile.id).text,
      ).toBeNull();
    });

    it('muitos perfis no mesmo destino: o pedido é dividido em lotes de até 20 versões', async () => {
      const many = await createConnection(ctx, {
        workspaceId: user.workspaceId,
        network: 'FACEBOOK',
        pages: MAX_VERSIONS_PER_CALL + 4,
      });
      fake.defaultReply = versions();
      const response = await user.client
        .post('/publications')
        .send(
          facebookBody({
            targets: many.profiles.map((profile) => ({
              profileId: profile.id,
              destination: 'FACEBOOK_REELS',
            })),
          }),
        )
        .expect(201);
      const publication = (response.body as CreatePublicationsResponse).publications[0]!;
      // 24 perfis = 23 versões: um lote de 20 e outro de 3.
      expect(fake.calls.map((call) => requestedKeys(call.params).length).sort((a, b) => a - b)).toEqual([
        3,
        MAX_VERSIONS_PER_CALL,
      ]);
      expect(publication.targets.filter((target) => target.text === null)).toHaveLength(1);
      expect(targetOf(publication, many.profiles[0]!.id).text).toBeNull();
    });

    it('IA fora do ar, recusando ou respondendo fora do formato: 503 AI_UNAVAILABLE e nada é criado', async () => {
      const failures: Reply[] = [
        apiError(529, 'overloaded_error', 'Overloaded'),
        apiError(401, 'authentication_error', 'invalid x-api-key'),
        aiMessage({}, { stop_reason: 'refusal', content: [] }),
        aiMessage('isto não é JSON'),
      ];
      for (const failure of failures) {
        fake.reset();
        fake.enqueue(failure);
        const before = await countAll();
        const response = await user.client.post('/publications').send(facebookBody());
        expect(response.status, JSON.stringify(response.body)).toBe(503);
        expect(response.body.code).toBe('AI_UNAVAILABLE');
        // A resposta não expõe o motivo técnico nem a chave.
        expect(JSON.stringify(response.body)).not.toMatch(/x-api-key|Overloaded|sk-ant/);
        expect(await countAll()).toEqual(before);
      }
    });

    it('as validações da criação vêm antes da IA: corpo recusado não gasta chamada', async () => {
      const response = await user.client
        .post('/publications')
        .send({ ...facebookBody(), items: [{ mediaAssetId: video.id, baseText: 'Texto', texts: [] }] });
      expect(response.status).toBe(422);
      const missing = await user.client.post('/publications').send({
        ...facebookBody(),
        items: [{ mediaAssetId: video.id, baseText: 'Texto', texts: [text('INSTAGRAM_REELS')] }],
      });
      expect(missing.body.code).toBe('TEXT_MISSING');
      expect(fake.calls).toHaveLength(0);
    });

    it('com a opção desligada a IA não é chamada e nenhuma entrega tem texto próprio', async () => {
      const response = await user.client
        .post('/publications')
        .send(fullBody({ varyTextPerProfile: false }))
        .expect(201);
      const publication = (response.body as CreatePublicationsResponse).publications[0]!;
      expect(fake.calls).toHaveLength(0);
      expect(publication.varyTextPerProfile).toBe(false);
      expect(publication.targets.every((target) => target.text === null)).toBe(true);
    });
  });

  describe('alterar agendada (PATCH)', () => {
    const createScheduled = async (extra: Record<string, unknown> = {}): Promise<PublicationDetail> => {
      fake.defaultReply = versions();
      const response = await user.client
        .post('/publications')
        .send(fullBody({ mode: 'SCHEDULED', scheduledAt: inHours(4).toISOString(), ...extra }))
        .expect(201);
      fake.reset();
      return (response.body as CreatePublicationsResponse).publications[0]!;
    };

    it('trocar o texto de um destino refaz as versões daquele destino, e só dele', async () => {
      const created = await createScheduled();
      fake.defaultReply = versions('Nova');
      const response = await user.client
        .patch(`/publications/${created.id}`)
        .send({ texts: [text('FACEBOOK_REELS', { body: 'Legenda nova do Facebook #octopus' })] })
        .expect(200);
      const body = publicationDetailSchema.parse(response.body);

      expect(fake.calls).toHaveLength(1);
      expect(destinationOf(fake.calls[0]!.params)).toBe('FACEBOOK_REELS');
      expect(userOf(fake.calls[0]!.params)).toContain('Legenda nova do Facebook #octopus');
      expect(targetOf(body, facebook.profiles[0]!.id).text).toBeNull();
      expect(targetOf(body, facebook.profiles[1]!.id).text).toEqual({
        title: null,
        body: 'Nova v1 de FACEBOOK_REELS #octopus',
      });
      expect(targetOf(body, facebook.profiles[2]!.id).text!.body).toBe('Nova v2 de FACEBOOK_REELS #octopus');
      // O YouTube não foi tocado: continua com a versão da criação.
      expect(targetOf(body, youtubeB.profile.id).text!.body).toBe('Versão v1 de YOUTUBE_SHORTS #octopus');
      const [audit] = await ctx.prisma.auditLog.findMany({
        where: { action: 'publication.updated', entityId: created.id },
      });
      expect(audit!.meta).toMatchObject({ textsChanged: ['FACEBOOK_REELS'], variedTargets: 2 });
      expect(JSON.stringify(audit!.meta)).not.toMatch(/Nova v1|Legenda nova/);
    });

    it('IA fora do ar ao refazer as versões: 503 e nada muda (nem o texto do destino)', async () => {
      const created = await createScheduled();
      fake.enqueue(apiError(500, 'api_error', 'Internal server error'));
      const response = await user.client
        .patch(`/publications/${created.id}`)
        .send({ texts: [text('FACEBOOK_REELS', { body: 'Não deve ser gravado' })] });
      expect(response.status).toBe(503);
      expect(response.body.code).toBe('AI_UNAVAILABLE');

      const after = publicationDetailSchema.parse(
        (await user.client.get(`/publications/${created.id}`).expect(200)).body,
      );
      expect(after.texts).toEqual(created.texts);
      expect(after.targets.map((target) => target.text)).toEqual(
        created.targets.map((target) => target.text),
      );
    });

    it('sem variação ligada, trocar o texto não chama a IA', async () => {
      const created = await createScheduled({ varyTextPerProfile: false });
      const response = await user.client
        .patch(`/publications/${created.id}`)
        .send({ texts: [text('FACEBOOK_REELS', { body: 'Outro texto' })] })
        .expect(200);
      expect(fake.calls).toHaveLength(0);
      expect((response.body as PublicationDetail).targets.every((target) => target.text === null)).toBe(true);
    });

    it('mudar só o horário mantém o intervalo entre perfis e as versões, sem chamar a IA', async () => {
      const created = await createScheduled({ staggerMinutes: 10 });
      const newTime = inHours(26);
      const response = await user.client
        .patch(`/publications/${created.id}`)
        .send({ scheduledAt: newTime.toISOString() })
        .expect(200);
      const body = publicationDetailSchema.parse(response.body);
      expect(fake.calls).toHaveLength(0);
      expect(body).toMatchObject({
        status: 'SCHEDULED',
        scheduledAt: newTime.toISOString(),
        staggerMinutes: 10,
      });
      const due = (profileId: string) => new Date(targetOf(body, profileId).dueAt).getTime();
      const base = newTime.getTime();
      // Cada rede anda em paralelo: o 1º perfil de cada uma sai no horário; os seguintes, de 10 em 10 minutos.
      expect(due(instagram.profile.id)).toBe(base);
      expect(due(facebook.profiles[0]!.id)).toBe(base);
      expect(due(facebook.profiles[1]!.id)).toBe(base + 10 * MINUTE);
      expect(due(facebook.profiles[2]!.id)).toBe(base + 20 * MINUTE);
      expect(due(youtubeA.profile.id)).toBe(base);
      expect(due(youtubeB.profile.id)).toBe(base + 10 * MINUTE);
      expect(body.targets.map((target) => target.text)).toEqual(created.targets.map((target) => target.text));
    });
  });

  describe('intervalo entre perfis em "publicar agora": situação, cancelamento e reenvio', () => {
    const createStaggered = async (): Promise<PublicationDetail> => {
      const response = await user.client
        .post('/publications')
        .send(facebookBody({ varyTextPerProfile: false, staggerMinutes: 30 }))
        .expect(201);
      return (response.body as CreatePublicationsResponse).publications[0]!;
    };
    const publishFirst = async (publication: PublicationDetail): Promise<void> => {
      const at = new Date();
      await ctx.prisma.publicationTarget.update({
        where: { id: targetOf(publication, facebook.profiles[0]!.id).id },
        data: {
          status: 'PUBLISHED',
          queuedAt: at,
          startedAt: at,
          publishedAt: at,
          finishedAt: at,
          externalId: 'post-1',
        },
      });
      await ctx.app.get(PublicationStateService).recompute(publication.id);
    };

    it('com o 1º perfil publicado e os demais com hora futura, a publicação segue PROCESSING', async () => {
      const created = await createStaggered();
      expect(created.status).toBe('PROCESSING');
      await publishFirst(created);
      const body = publicationDetailSchema.parse(
        (await user.client.get(`/publications/${created.id}`).expect(200)).body,
      );
      expect(body).toMatchObject({
        status: 'PROCESSING',
        finishedAt: null,
        counts: { total: 3, queue: 2, published: 1 },
      });
      expect(new Date(targetOf(body, facebook.profiles[2]!.id).dueAt).getTime()).toBeGreaterThan(
        Date.now() + 50 * MINUTE,
      );
    });

    it('cancelar: as entregas que ainda esperam a vez são canceladas e a publicação fecha com o que saiu', async () => {
      const created = await createStaggered();
      await publishFirst(created);
      const response = await user.client.post(`/publications/${created.id}/cancel`).expect(200);
      const body = publicationDetailSchema.parse(response.body);
      expect(targetOf(body, facebook.profiles[0]!.id).status).toBe('PUBLISHED');
      expect(targetOf(body, facebook.profiles[1]!.id).status).toBe('CANCELED');
      expect(targetOf(body, facebook.profiles[2]!.id).status).toBe('CANCELED');
      expect(body).toMatchObject({ status: 'PUBLISHED', counts: { published: 1, other: 2, queue: 0 } });
      expect(body.finishedAt).not.toBeNull();

      // Nada saiu ainda: cancelar tudo deixa a publicação CANCELED.
      const untouched = await createStaggered();
      const canceled = await user.client.post(`/publications/${untouched.id}/cancel`).expect(200);
      expect(canceled.body).toMatchObject({ status: 'CANCELED', counts: { other: 3, queue: 0 } });
    });

    it('reenviar uma falha não reaplica o intervalo: a entrega volta vencida', async () => {
      const created = await createStaggered();
      const last = targetOf(created, facebook.profiles[2]!.id);
      const at = new Date();
      await ctx.prisma.publicationTarget.update({
        where: { id: last.id },
        data: {
          status: 'FAILED',
          queuedAt: at,
          startedAt: at,
          finishedAt: at,
          attempts: 1,
          errorKind: 'CONTENT',
          errorMessage: 'A rede recusou o vídeo.',
        },
      });
      await ctx.app.get(PublicationStateService).recompute(created.id);
      const response = await user.client
        .post(`/publications/${created.id}/targets/${last.id}/retry`)
        .expect(200);
      const body = publicationDetailSchema.parse(response.body);
      const retried = targetOf(body, facebook.profiles[2]!.id);
      expect(retried.status).toBe('SCHEDULED');
      expect(new Date(retried.dueAt).getTime()).toBeLessThanOrEqual(Date.now());
      // A entrega do meio continua esperando a sua vez.
      expect(new Date(targetOf(body, facebook.profiles[1]!.id).dueAt).getTime()).toBeGreaterThan(
        Date.now() + 20 * MINUTE,
      );
      expect(body.status).toBe('PROCESSING');
    });
  });
});
