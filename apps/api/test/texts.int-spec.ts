/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import Anthropic from '@anthropic-ai/sdk';
import {
  type AdaptTextResponse,
  adaptTextResponseSchema,
  DESTINATION_RULES,
  DESTINATIONS,
  type Destination,
  fallbackDestinationText,
  validateDestinationText,
} from '@octopus/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AiClient,
  type AiCallOptions,
  type AiMessage,
  type AiMessageParams,
  type AiModelInfo,
  DEFAULT_AI_MODEL,
} from '../src/modules/texts/ai-client.js';
import { IntegrationSettings } from '../src/modules/integrations/integration-settings.js';
import { ADAPT_RATE_LIMIT, ADAPT_RATE_WINDOW_SECONDS } from '../src/modules/texts/texts.service.js';
import {
  anonymous,
  createLoggedUser,
  createTestApp,
  type LoggedUser,
  type TestApp,
} from './helpers/index.js';

const BASE_TEXT =
  'Chegou a coleção de inverno da Aurora! #moda\nCasacos com 20% de desconto até domingo em aurora.exemplo.com.br, com @estilistaana.';
const GUIDANCE = 'tom descontraído, sem emojis';
const TEST_KEY = 'sk-ant-chave-de-teste-nunca-real';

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

  /** O teste da chave (POST /integrations/ai/test) não faz parte destes cenários. */
  retrieveModel(): Promise<AiModelInfo> {
    return Promise.reject(new Error('FakeAiClient: retrieveModel não é usado nos testes de texto'));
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

const requestedBy = (params: AiMessageParams): Destination[] =>
  (params.output_config?.format?.schema as { required: Destination[] }).required;

const systemOf = (params: AiMessageParams): string =>
  Array.isArray(params.system)
    ? params.system.map((block) => block.text).join('\n\n')
    : (params.system ?? '');

/** Responde com um texto curto e válido para cada destino que o pedido exige. */
const echo = (params: AiMessageParams): AiMessage =>
  aiMessage(
    Object.fromEntries(
      requestedBy(params).map((destination) => [
        destination,
        DESTINATION_RULES[destination].titleRequired
          ? { title: `Título ${destination}`, body: `Descrição ${destination} #moda` }
          : { body: `Legenda ${destination} #moda` },
      ]),
    ),
  );

const apiError = (status: number, type: string, message: string): Error =>
  Anthropic.APIError.generate(status, { type: 'error', error: { type, message } }, undefined, new Headers());

/** JSON de linhas do banco (o id da auditoria é BigInt). */
const serialize = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item));

async function auditMeta(ctx: TestApp, userId: string): Promise<Array<Record<string, unknown>>> {
  const rows = await ctx.prisma.auditLog.findMany({
    where: { action: 'text.adapted', userId },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map((row) => row.meta as Record<string, unknown>);
}

describe('POST /texts/adapt sem chave de IA', () => {
  let ctx: TestApp;
  let logged: LoggedUser;

  beforeAll(async () => {
    ctx = await createTestApp();
    logged = await createLoggedUser(ctx);
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('copia o texto-base para cada destino, na ordem pedida, com o título do YouTube tirado da primeira linha', async () => {
    const destinations: Destination[] = [
      'YOUTUBE_SHORTS',
      'INSTAGRAM_REELS',
      'TIKTOK_VIDEO',
      'YOUTUBE_VIDEO',
      'FACEBOOK_REELS',
    ];
    const response = await logged.client
      .post('/texts/adapt')
      .send({ baseText: `  ${BASE_TEXT}  `, destinations, guidance: GUIDANCE })
      .expect(200);
    const body = adaptTextResponseSchema.parse(response.body);
    expect(Object.keys(response.body as object).sort()).toEqual(['aiGenerated', 'model', 'texts']);
    expect(body.aiGenerated).toBe(false);
    expect(body.model).toBeNull();
    expect(body.texts).toEqual(
      destinations.map((destination) => ({
        destination,
        ...fallbackDestinationText(destination, BASE_TEXT),
        aiGenerated: false,
      })),
    );
    for (const text of body.texts) {
      const hasTitle = DESTINATION_RULES[text.destination].titleRequired;
      expect(text.title).toBe(hasTitle ? 'Chegou a coleção de inverno da Aurora!' : null);
      expect(text.body).toBe(BASE_TEXT);
    }
  });

  it('registra o evento na auditoria sem o texto', async () => {
    const meta = await auditMeta(ctx, logged.user.id);
    expect(meta.at(-1)).toEqual({
      destinations: ['YOUTUBE_SHORTS', 'INSTAGRAM_REELS', 'TIKTOK_VIDEO', 'YOUTUBE_VIDEO', 'FACEBOOK_REELS'],
      aiGenerated: false,
      model: null,
    });
    const row = await ctx.prisma.auditLog.findFirstOrThrow({
      where: { action: 'text.adapted', userId: logged.user.id },
    });
    expect(row.workspaceId).toBe(logged.workspaceId);
    const stored = serialize(row);
    expect(stored).not.toContain('Aurora');
    expect(stored).not.toContain('descontraído');
  });

  it('a cópia não gasta o limite de adaptações por usuário', async () => {
    const other = await createLoggedUser(ctx);
    for (let i = 0; i < ADAPT_RATE_LIMIT + 2; i += 1) {
      await other.client
        .post('/texts/adapt')
        .send({ baseText: 'Texto', destinations: ['TIKTOK_VIDEO'] })
        .expect(200);
    }
  });

  it('valida o corpo: texto vazio, destino repetido, destino inexistente, nenhum destino, orientação longa', async () => {
    const invalid: Array<[Record<string, unknown>, string]> = [
      [{ baseText: '   ', destinations: ['TIKTOK_VIDEO'] }, 'baseText'],
      [{ destinations: ['TIKTOK_VIDEO'] }, 'baseText'],
      [{ baseText: 'x'.repeat(5001), destinations: ['TIKTOK_VIDEO'] }, 'baseText'],
      [{ baseText: 'Texto', destinations: ['TIKTOK_VIDEO', 'TIKTOK_VIDEO'] }, 'destinations'],
      [{ baseText: 'Texto', destinations: ['ORKUT_SCRAPS'] }, 'destinations'],
      [{ baseText: 'Texto', destinations: [] }, 'destinations'],
      [{ baseText: 'Texto', destinations: ['TIKTOK_VIDEO'], guidance: 'g'.repeat(501) }, 'guidance'],
    ];
    for (const [payload, field] of invalid) {
      const response = await logged.client.post('/texts/adapt').send(payload).expect(422);
      expect(response.body.code).toBe('VALIDATION_ERROR');
      expect(
        (response.body.details as Array<{ path: string }>).some((detail) => detail.path.startsWith(field)),
        JSON.stringify(payload).slice(0, 80),
      ).toBe(true);
    }
  });

  it('sem sessão responde 401', async () => {
    const response = await anonymous(ctx)
      .post('/texts/adapt')
      .send({ baseText: BASE_TEXT, destinations: ['TIKTOK_VIDEO'] })
      .expect(401);
    expect(response.body.code).toBe('UNAUTHENTICATED');
  });
});

describe('POST /texts/adapt com chave de IA (cliente falso)', () => {
  const fake = new FakeAiClient();
  let ctx: TestApp;
  let logged: LoggedUser;
  let failing: LoggedUser;

  const adapt = (
    user: LoggedUser,
    destinations: Destination[],
    extra: Record<string, unknown> = {},
  ): ReturnType<LoggedUser['client']['post']> =>
    user.client.post('/texts/adapt').send({ baseText: BASE_TEXT, destinations, ...extra });

  beforeAll(async () => {
    ctx = await createTestApp(
      { ANTHROPIC_API_KEY: TEST_KEY, AI_TIMEOUT_SECONDS: '30' },
      { configure: (builder) => builder.overrideProvider(AiClient).useValue(fake) },
    );
    logged = await createLoggedUser(ctx);
    failing = await createLoggedUser(ctx);
  });
  afterAll(async () => {
    await ctx.close();
  });
  beforeEach(() => {
    fake.reset();
  });

  it('devolve os textos da IA, na ordem pedida, com o modelo que respondeu', async () => {
    fake.enqueue(
      aiMessage({
        YOUTUBE_VIDEO: {
          title: 'Coleção de inverno Aurora: casacos com 20% off',
          body: 'Descrição do vídeo.\n\n#moda #inverno',
        },
        INSTAGRAM_REELS: {
          title: 'título que não existe no Instagram',
          body: '  Inverno chegou na Aurora.\n\n#moda #inverno  ',
        },
      }),
    );
    const admin = await createLoggedUser(ctx, 'ADMIN');
    const response = await adapt(admin, ['INSTAGRAM_REELS', 'YOUTUBE_VIDEO'], { guidance: GUIDANCE }).expect(
      200,
    );
    const body: AdaptTextResponse = adaptTextResponseSchema.parse(response.body);
    expect(body).toEqual({
      aiGenerated: true,
      model: DEFAULT_AI_MODEL,
      texts: [
        {
          destination: 'INSTAGRAM_REELS',
          title: null,
          body: 'Inverno chegou na Aurora.\n\n#moda #inverno',
          aiGenerated: true,
        },
        {
          destination: 'YOUTUBE_VIDEO',
          title: 'Coleção de inverno Aurora: casacos com 20% off',
          body: 'Descrição do vídeo.\n\n#moda #inverno',
          aiGenerated: true,
        },
      ],
    });
    expect(fake.calls).toHaveLength(1);
    expect(await auditMeta(ctx, admin.user.id)).toEqual([
      {
        destinations: ['INSTAGRAM_REELS', 'YOUTUBE_VIDEO'],
        aiGenerated: true,
        model: DEFAULT_AI_MODEL,
        corrected: false,
        adjustedDestinations: [],
        copiedDestinations: [],
      },
    ]);
  });

  it('o pedido ao modelo leva o guia e os limites só dos destinos pedidos, e o material do usuário na mensagem', async () => {
    fake.enqueue(echo);
    const requested: Destination[] = ['TIKTOK_VIDEO', 'YOUTUBE_SHORTS'];
    await adapt(logged, requested, { guidance: GUIDANCE }).expect(200);

    const { params, options } = fake.calls[0] as (typeof fake.calls)[number];
    expect(params.model).toBe('claude-opus-5-5');
    expect(params.output_config?.effort).toBe('medium');
    expect(params.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(params.fallbacks).toBe('default');
    for (const key of ['thinking', 'temperature', 'top_p', 'top_k', 'tool_choice']) {
      expect(params).not.toHaveProperty(key);
    }
    expect(requestedBy(params)).toEqual(requested);
    expect(options.timeoutMs).toBeGreaterThan(25_000);
    expect(options.timeoutMs).toBeLessThanOrEqual(30_000);

    const system = systemOf(params);
    for (const destination of DESTINATIONS) {
      const rules = DESTINATION_RULES[destination];
      const included = requested.includes(destination);
      expect(system.includes(rules.writingGuide), destination).toBe(included);
      expect(system.includes(`(campo ${destination})`), destination).toBe(included);
    }
    expect(system).toContain(`Texto: até ${DESTINATION_RULES.TIKTOK_VIDEO.bodyMax} caracteres.`);
    expect(system).toContain(`Texto: até ${DESTINATION_RULES.YOUTUBE_SHORTS.bodyMax} bytes em UTF-8.`);
    expect(system).toContain(
      `Título: obrigatório, até ${DESTINATION_RULES.YOUTUBE_SHORTS.titleMax} caracteres.`,
    );
    expect(system).not.toContain('Aurora');
    expect(system).not.toContain(GUIDANCE);

    expect(params.messages).toEqual([
      {
        role: 'user',
        content: `<texto_base>\n${BASE_TEXT}\n</texto_base>\n\n<orientacao_de_tom>\n${GUIDANCE}\n</orientacao_de_tom>`,
      },
    ]);
    expect(JSON.stringify(params)).not.toContain(TEST_KEY);
  });

  it('usa AI_MODEL e AI_EFFORT do ambiente e devolve o modelo que de fato respondeu', async () => {
    const env = ctx.config.env as { AI_MODEL?: string | undefined; AI_EFFORT: string };
    const previous = { model: env.AI_MODEL, effort: env.AI_EFFORT };
    env.AI_MODEL = 'claude-sonnet-5-5';
    env.AI_EFFORT = 'high';
    // O modelo em uso sai do retrato de `IntegrationSettings` (painel → AI_MODEL → padrão), montado na carga:
    // como o teste troca o ambiente com o app no ar, pede a recarga que em produção acontece na subida.
    const settings = ctx.app.get(IntegrationSettings);
    await settings.reload();
    try {
      // O modelo pedido recusou e o substituto do lado do servidor atendeu: a resposta nomeia quem escreveu.
      fake.enqueue((params) => ({ ...echo(params), model: 'claude-sonnet-5' }));
      const response = await adapt(logged, ['FACEBOOK_REELS']).expect(200);
      expect(fake.calls[0]?.params.model).toBe('claude-sonnet-5-5');
      expect(fake.calls[0]?.params.output_config?.effort).toBe('high');
      expect(response.body.model).toBe('claude-sonnet-5');
    } finally {
      env.AI_MODEL = previous.model;
      env.AI_EFFORT = previous.effort;
      await settings.reload();
    }
  });

  it('destino faltando dispara UMA correção só para ele', async () => {
    fake.enqueue(
      aiMessage({ INSTAGRAM_REELS: { body: 'Legenda do Instagram #moda' } }),
      aiMessage({ YOUTUBE_VIDEO: { title: 'Título corrigido', body: 'Descrição corrigida' } }),
    );
    const response = await adapt(logged, ['INSTAGRAM_REELS', 'YOUTUBE_VIDEO']).expect(200);
    expect(response.body.texts).toEqual([
      { destination: 'INSTAGRAM_REELS', title: null, body: 'Legenda do Instagram #moda', aiGenerated: true },
      {
        destination: 'YOUTUBE_VIDEO',
        title: 'Título corrigido',
        body: 'Descrição corrigida',
        aiGenerated: true,
      },
    ]);
    expect(fake.calls).toHaveLength(2);
    const correction = (fake.calls[1] as (typeof fake.calls)[number]).params;
    expect(requestedBy(correction)).toEqual(['YOUTUBE_VIDEO']);
    const system = systemOf(correction);
    expect(system).toContain('- YouTube (campo YOUTUBE_VIDEO): faltou o texto deste destino');
    expect(system).toContain(DESTINATION_RULES.YOUTUBE_VIDEO.writingGuide);
    expect(system).not.toContain(DESTINATION_RULES.INSTAGRAM_REELS.writingGuide);
    expect(correction.messages).toHaveLength(1);
    expect(correction.messages[0]?.content).toContain(`<texto_base>\n${BASE_TEXT}\n</texto_base>`);
    expect((await auditMeta(ctx, logged.user.id)).at(-1)).toMatchObject({
      corrected: true,
      copiedDestinations: [],
    });
  });

  it('destino que continua faltando depois da correção fica com o texto-base', async () => {
    fake.enqueue(aiMessage({ INSTAGRAM_REELS: { body: 'Legenda do Instagram' } }), aiMessage({}));
    const response = await adapt(logged, ['YOUTUBE_VIDEO', 'INSTAGRAM_REELS']).expect(200);
    expect(response.body.aiGenerated).toBe(true);
    expect(response.body.texts).toEqual([
      {
        destination: 'YOUTUBE_VIDEO',
        ...fallbackDestinationText('YOUTUBE_VIDEO', BASE_TEXT),
        aiGenerated: false,
      },
      { destination: 'INSTAGRAM_REELS', title: null, body: 'Legenda do Instagram', aiGenerated: true },
    ]);
    expect(fake.calls).toHaveLength(2);
    expect((await auditMeta(ctx, logged.user.id)).at(-1)).toMatchObject({
      corrected: true,
      copiedDestinations: ['YOUTUBE_VIDEO'],
      adjustedDestinations: [],
    });
  });

  it('texto acima do limite dispara a correção dizendo exatamente o que estourou', async () => {
    const longBody = 'Frase longa demais para a legenda. '.repeat(80).trim();
    const longTitle = 'Título comprido '.repeat(10).trim();
    expect(longBody.length).toBeGreaterThan(DESTINATION_RULES.INSTAGRAM_REELS.bodyMax);
    fake.enqueue(
      aiMessage({
        INSTAGRAM_REELS: { body: longBody },
        TIKTOK_VIDEO: { body: 'Legenda boa #moda' },
        YOUTUBE_SHORTS: { title: longTitle, body: 'Descrição boa' },
      }),
      aiMessage({
        INSTAGRAM_REELS: { body: 'Legenda enxuta #moda' },
        YOUTUBE_SHORTS: { title: 'Título enxuto', body: 'Descrição boa' },
      }),
    );
    const response = await adapt(logged, ['INSTAGRAM_REELS', 'TIKTOK_VIDEO', 'YOUTUBE_SHORTS']).expect(200);
    expect(response.body.texts).toEqual([
      { destination: 'INSTAGRAM_REELS', title: null, body: 'Legenda enxuta #moda', aiGenerated: true },
      { destination: 'TIKTOK_VIDEO', title: null, body: 'Legenda boa #moda', aiGenerated: true },
      { destination: 'YOUTUBE_SHORTS', title: 'Título enxuto', body: 'Descrição boa', aiGenerated: true },
    ]);

    const correction = (fake.calls[1] as (typeof fake.calls)[number]).params;
    expect(requestedBy(correction)).toEqual(['INSTAGRAM_REELS', 'YOUTUBE_SHORTS']);
    const system = systemOf(correction);
    expect(system).toContain(
      `- Instagram (campo INSTAGRAM_REELS): O texto para Instagram pode ter até 2200 caracteres (tem ${longBody.length})`,
    );
    expect(system).toContain(
      `- YouTube Shorts (campo YOUTUBE_SHORTS): O título para YouTube Shorts pode ter até 100 caracteres (tem ${longTitle.length})`,
    );
    const user = correction.messages[0]?.content as string;
    expect(user).toContain(`<versao_anterior destino="INSTAGRAM_REELS">\n<texto>\n${longBody}\n</texto>`);
    expect(user).toContain(`<versao_anterior destino="YOUTUBE_SHORTS">\n<titulo>${longTitle}</titulo>`);
    expect(user).not.toContain('destino="TIKTOK_VIDEO"');
    expect((await auditMeta(ctx, logged.user.id)).at(-1)).toMatchObject({
      corrected: true,
      adjustedDestinations: [],
    });
  });

  it('se a correção ainda estoura, o ajuste determinístico encaixa o texto no limite', async () => {
    const { hashtagMax, bodyMax } = DESTINATION_RULES.INSTAGRAM_REELS;
    const hashtags = Array.from({ length: (hashtagMax ?? 0) + 4 }, (_, i) => `#tag${i}`).join(' ');
    const tooLong = `${'Uma frase inteira que ocupa espaço. '.repeat(90).trim()}\n\n#moda #inverno`;
    fake.enqueue(
      aiMessage({
        INSTAGRAM_REELS: { body: tooLong },
        YOUTUBE_VIDEO: { title: 'T'.repeat(140), body: `Descrição\n\n${hashtags}` },
      }),
      aiMessage({
        INSTAGRAM_REELS: { body: tooLong },
        YOUTUBE_VIDEO: { title: 'palavra '.repeat(20).trim(), body: 'Descrição' },
      }),
    );
    const response = await adapt(logged, ['INSTAGRAM_REELS', 'YOUTUBE_VIDEO']).expect(200);
    const body = adaptTextResponseSchema.parse(response.body);
    expect(fake.calls).toHaveLength(2);
    for (const text of body.texts) expect(validateDestinationText(text.destination, text)).toEqual([]);

    const [instagram, youtube] = body.texts as [
      AdaptTextResponse['texts'][number],
      AdaptTextResponse['texts'][number],
    ];
    expect(instagram.body.length).toBeLessThanOrEqual(bodyMax);
    expect(instagram.body.length).toBeGreaterThan(bodyMax * 0.9);
    expect(instagram.body.endsWith('ocupa espaço.\n\n#moda #inverno')).toBe(true);
    expect(youtube.title?.length).toBeLessThanOrEqual(DESTINATION_RULES.YOUTUBE_VIDEO.titleMax ?? 0);
    expect(youtube.title?.endsWith('palavra…')).toBe(true);
    expect((await auditMeta(ctx, logged.user.id)).at(-1)).toMatchObject({
      aiGenerated: true,
      corrected: true,
      adjustedDestinations: ['INSTAGRAM_REELS', 'YOUTUBE_VIDEO'],
    });
  });

  it('se a correção falha, a primeira resposta é aproveitada com o ajuste determinístico', async () => {
    const { hashtagMax } = DESTINATION_RULES.INSTAGRAM_REELS;
    const hashtags = Array.from({ length: (hashtagMax ?? 0) + 6 }, (_, i) => `#tag${i}`).join(' ');
    fake.enqueue(
      aiMessage({ INSTAGRAM_REELS: { body: `Legenda\n\n${hashtags}` } }),
      new Anthropic.APIConnectionError({ message: 'Connection error.' }),
    );
    const response = await adapt(logged, ['INSTAGRAM_REELS']).expect(200);
    const [text] = adaptTextResponseSchema.parse(response.body).texts as [AdaptTextResponse['texts'][number]];
    expect(validateDestinationText('INSTAGRAM_REELS', text)).toEqual([]);
    expect(text.body.startsWith('Legenda\n\n#tag0 #tag1')).toBe(true);
    expect(text.body).not.toContain(`#tag${hashtagMax ?? 0}`);
    expect(systemOf((fake.calls[1] as (typeof fake.calls)[number]).params)).toContain(
      `Instagram aceita até ${hashtagMax ?? 0} hashtags (tem ${(hashtagMax ?? 0) + 6})`,
    );
    expect((await auditMeta(ctx, logged.user.id)).at(-1)).toMatchObject({
      corrected: false,
      adjustedDestinations: ['INSTAGRAM_REELS'],
    });
  });

  it('recusa, corte por teto, rede, tempo esgotado, 401, 429, 5xx e resposta fora do formato viram 503 sem detalhes internos', async () => {
    const usable = { TIKTOK_VIDEO: { body: 'Legenda' } };
    const cases: Array<[string, Reply]> = [
      [
        'recusa',
        aiMessage('', {
          stop_reason: 'refusal',
          stop_details: { type: 'refusal', category: 'cyber' } as AiMessage['stop_details'],
          content: [],
        }),
      ],
      ['corte por teto', aiMessage(JSON.stringify(usable).slice(0, 20), { stop_reason: 'max_tokens' })],
      ['corte por teto com JSON completo', aiMessage(usable, { stop_reason: 'max_tokens' })],
      ['erro de rede', new Anthropic.APIConnectionError({ message: 'Connection error.' })],
      ['tempo esgotado', new Anthropic.APIConnectionTimeoutError()],
      ['chave recusada (401)', apiError(401, 'authentication_error', `invalid x-api-key ${TEST_KEY}`)],
      [
        'limite de uso (429)',
        apiError(429, 'rate_limit_error', 'Number of request tokens has exceeded your rate limit'),
      ],
      ['sobrecarga (529)', apiError(529, 'overloaded_error', 'Overloaded')],
      ['modelo inexistente (404)', apiError(404, 'not_found_error', 'model: claude-inexistente')],
      ['texto em vez de JSON', aiMessage('Claro! Aqui estão as legendas: ...')],
    ];
    for (const [name, reply] of cases) {
      fake.reset();
      fake.enqueue(reply);
      const response = await adapt(failing, ['TIKTOK_VIDEO']);
      expect(response.status, name).toBe(503);
      expect(response.body.code, name).toBe('AI_UNAVAILABLE');
      expect(response.body.message, name).toMatch(/texto-base/);
      const raw = JSON.stringify(response.body);
      for (const secret of [
        TEST_KEY,
        'x-api-key',
        'authentication_error',
        'rate limit',
        'refusal',
        'cyber',
        'claude-',
        'Aurora',
      ]) {
        expect(raw, name).not.toContain(secret);
      }
      // Falha logo na primeira chamada: não há correção nem segunda tentativa por conta do serviço.
      expect(fake.calls, name).toHaveLength(1);
    }
    expect(await auditMeta(ctx, failing.user.id)).toEqual([]);
  });

  it('nenhum destino aproveitável nem depois da correção também é 503', async () => {
    fake.enqueue(aiMessage({}), aiMessage({ TIKTOK_VIDEO: { body: '   ' } }));
    const response = await adapt(failing, ['TIKTOK_VIDEO', 'FACEBOOK_REELS']).expect(503);
    expect(response.body.code).toBe('AI_UNAVAILABLE');
    expect(fake.calls).toHaveLength(2);
    expect(requestedBy((fake.calls[1] as (typeof fake.calls)[number]).params)).toEqual([
      'TIKTOK_VIDEO',
      'FACEBOOK_REELS',
    ]);
  });

  it('defeito que não é da IA não é mascarado como "IA indisponível"', async () => {
    // Fila vazia: o cliente falso lança um Error comum, como faria um defeito de programação.
    const response = await adapt(failing, ['TIKTOK_VIDEO']).expect(500);
    expect(response.body.code).toBe('INTERNAL_ERROR');
  });

  it('limita as adaptações por usuário e informa quanto esperar', async () => {
    const limited = await createLoggedUser(ctx);
    fake.defaultReply = echo;
    for (let i = 0; i < ADAPT_RATE_LIMIT; i += 1) {
      await adapt(limited, ['TIKTOK_VIDEO']).expect(200);
    }
    expect(fake.calls).toHaveLength(ADAPT_RATE_LIMIT);

    const blocked = await adapt(limited, ['TIKTOK_VIDEO']).expect(429);
    expect(blocked.body.code).toBe('RATE_LIMITED');
    expect(blocked.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(blocked.body.retryAfterSeconds).toBeLessThanOrEqual(ADAPT_RATE_WINDOW_SECONDS);
    expect(Number(blocked.headers['retry-after'])).toBe(blocked.body.retryAfterSeconds);
    // O pedido recusado não chega à IA, e o limite é de cada usuário.
    expect(fake.calls).toHaveLength(ADAPT_RATE_LIMIT);
    await adapt(logged, ['TIKTOK_VIDEO']).expect(200);
  });

  it('nem o texto-base, nem a orientação, nem o resultado aparecem na auditoria', async () => {
    const rows = await ctx.prisma.auditLog.findMany({ where: { action: 'text.adapted' } });
    expect(rows.length).toBeGreaterThan(5);
    const stored = serialize(rows);
    for (const fragment of [
      'Aurora',
      'aurora.exemplo',
      'estilistaana',
      'descontraído',
      'Legenda',
      'Descrição',
      'Título',
      TEST_KEY,
    ]) {
      expect(stored).not.toContain(fragment);
    }
    for (const row of rows) {
      expect(Object.keys(row.meta as object).sort()).toEqual(
        [
          'adjustedDestinations',
          'aiGenerated',
          'copiedDestinations',
          'corrected',
          'destinations',
          'model',
        ].sort(),
      );
      expect(row.workspaceId).not.toBeNull();
      expect(row.ip).not.toBeNull();
    }
  });
});
