import { describe, expect, it } from 'vitest';
import { ProviderError } from '../provider.types.js';
import type { FakeReply } from '../testing/fake-fetch.js';
import { providerRejection } from '../testing/fake-fetch.js';
import { INSTAGRAM_PUBLISH_ADAPTER, InstagramPublishAdapter } from './instagram.publish.js';
import {
  fakeMedia,
  fakeNetwork,
  type NetCall,
  PublishSession,
  secretsIn,
  TEST_TOKEN,
} from './testing/publish-harness.js';

const NOW = new Date('2026-12-02T15:00:00.000Z');
const IG_ID = '17841400000000001';
const CONTAINER = '17889600000000002';
const MEDIA_ID = '17920200000000003';
const PERMALINK = 'https://www.instagram.com/reel/Cabc123/';
const VIDEO_URL = 'https://arquivos.octopus.teste/videos/abc.mp4?assinatura=xyz';

const ROUTE = {
  create: `POST /v27.0/${IG_ID}/media`,
  status: `GET /v27.0/${CONTAINER}`,
  publish: `POST /v27.0/${IG_ID}/media_publish`,
  permalink: `GET /v27.0/${MEDIA_ID}`,
  list: `GET /v27.0/${IG_ID}/media`,
};

const graphError = (code: number, subcode?: number, status = 400): FakeReply => ({
  status,
  json: {
    error: {
      message: 'Mensagem da rede',
      type: 'OAuthException',
      code,
      error_subcode: subcode,
      fbtrace_id: 'T1',
    },
  },
});

function setup(
  routes: Record<string, FakeReply | Error | ((call: NetCall) => FakeReply | Error)>,
  options: {
    state?: Record<string, unknown> | null;
    media?: ReturnType<typeof fakeMedia>;
    now?: () => Date;
  } = {},
) {
  const network = fakeNetwork((call) => {
    const reply = routes[call.route];
    return typeof reply === 'function' ? reply(call) : reply;
  });
  const adapter = new InstagramPublishAdapter({
    graphVersion: 'v27.0',
    http: network.http,
    now: options.now ?? (() => NOW),
  });
  const session = new PublishSession({
    destination: 'INSTAGRAM_REELS',
    credentials: { profileExternalId: IG_ID },
    options: { shareToFeed: false },
    text: { title: null, body: '  Legenda do Reel #octopus  ' },
    state: options.state ?? null,
    ...(options.media ? { media: options.media } : {}),
  });
  return { adapter, session, ...network };
}

const stateAt = (step: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  adapter: INSTAGRAM_PUBLISH_ADAPTER,
  step,
  containerId: CONTAINER,
  createdAt: '2026-12-02T14:50:00.000Z',
  ...extra,
});

describe('InstagramPublishAdapter', () => {
  it('caminho feliz: cria o contêiner, espera o processamento, publica e devolve o link', async () => {
    let containerStatus = 'IN_PROGRESS';
    let stepAtPublish: unknown;
    const { adapter, session, calls, routes } = setup({
      [ROUTE.create]: { json: { id: CONTAINER } },
      [ROUTE.status]: () => ({ json: { status_code: containerStatus, id: CONTAINER } }),
      [ROUTE.publish]: () => {
        stepAtPublish = session.current?.['step'];
        return { json: { id: MEDIA_ID } };
      },
      [ROUTE.permalink]: { json: { permalink: PERMALINK, id: MEDIA_ID } },
    });

    // 1ª chamada: contêiner criado e estado gravado na hora.
    expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 30 });
    const create = calls[0]!;
    expect(create.url.origin).toBe('https://graph.instagram.com');
    expect(create.headers.get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
    expect(create.url.search).toBe('');
    expect(create.json).toEqual({
      media_type: 'REELS',
      video_url: VIDEO_URL,
      caption: 'Legenda do Reel #octopus',
      share_to_feed: false,
    });
    expect(session.media.publicUrlTtls).toEqual([3600]);
    expect(session.saved[0]).toMatchObject({ step: 'processing', containerId: CONTAINER });

    // 2ª: ainda processando.
    expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 60 });
    expect(calls[1]!.url.searchParams.get('fields')).toBe('status_code,status');

    // 3ª: pronto → publica.
    containerStatus = 'FINISHED';
    expect(await session.call(adapter)).toEqual({
      status: 'published',
      externalId: MEDIA_ID,
      permalink: PERMALINK,
    });
    expect(routes()).toEqual([ROUTE.create, ROUTE.status, ROUTE.status, ROUTE.publish, ROUTE.permalink]);
    expect(calls[3]!.json).toEqual({ creation_id: CONTAINER });
    // "publishing" foi gravado ANTES do pedido de publicação.
    expect(stepAtPublish).toBe('publishing');
    expect(session.steps).toEqual(['processing', 'publishing', 'published']);
    expect(session.current).toMatchObject({ step: 'published', mediaId: MEDIA_ID });
    // O endereço assinado do vídeo não fica no estado.
    expect(JSON.stringify(session.saved)).not.toContain('assinatura');
  });

  it('sem endereço público (armazenamento local) recusa com a explicação do S3 e não chama a rede', async () => {
    const { adapter, session, calls } = setup({}, { media: fakeMedia({ publicUrl: null }) });
    const error = await providerRejection(session.call(adapter));
    expect(error.kind).toBe('UNKNOWN');
    expect(error.code).toBe('STORAGE_PUBLIC_URL_REQUIRED');
    expect(error.message).toContain('S3');
    expect(calls).toHaveLength(0);
    expect(session.saved).toEqual([]);
  });

  it('opção padrão: compartilha no feed; legenda vazia não vai no pedido', async () => {
    const network = fakeNetwork(() => ({ json: { id: CONTAINER } }));
    const adapter = new InstagramPublishAdapter({ graphVersion: 'v27.0', http: network.http });
    const session = new PublishSession({
      destination: 'INSTAGRAM_REELS',
      credentials: { profileExternalId: IG_ID },
      text: { title: null, body: '   ' },
    });
    await session.call(adapter);
    expect(network.calls[0]!.json).toEqual({
      media_type: 'REELS',
      video_url: VIDEO_URL,
      share_to_feed: true,
    });
  });

  it('retoma de "published": devolve o mesmo post, só buscando o link', async () => {
    const { adapter, session, routes } = setup(
      { [ROUTE.permalink]: { json: { permalink: PERMALINK } } },
      { state: stateAt('published', { mediaId: MEDIA_ID }) },
    );
    expect(await session.call(adapter)).toEqual({
      status: 'published',
      externalId: MEDIA_ID,
      permalink: PERMALINK,
    });
    expect(routes()).toEqual([ROUTE.permalink]);
  });

  it('falha ao buscar o link não desfaz a publicação (link fica vazio)', async () => {
    const { adapter, session, routes } = setup(
      { [ROUTE.permalink]: { status: 500, json: { error: { code: 2, message: 'x' } } } },
      { state: stateAt('published', { mediaId: MEDIA_ID }) },
    );
    expect(await session.call(adapter)).toEqual({
      status: 'published',
      externalId: MEDIA_ID,
      permalink: null,
    });
    expect(routes()).toEqual([ROUTE.permalink, ROUTE.permalink]);
  });

  describe('pedido de publicação enviado, resultado desconhecido', () => {
    const requestedAt = '2026-12-02T14:55:00.000Z';

    it('contêiner PUBLISHED: localiza o post no perfil e NÃO publica de novo', async () => {
      const { adapter, session, routes, calls } = setup(
        {
          [ROUTE.status]: { json: { status_code: 'PUBLISHED' } },
          [ROUTE.list]: {
            json: {
              data: [
                {
                  id: 'mais-novo',
                  timestamp: '2026-12-02T14:58:00+0000',
                  permalink: 'https://www.instagram.com/reel/novo/',
                },
                { id: MEDIA_ID, timestamp: '2026-12-02T14:55:04+0000', permalink: PERMALINK },
                {
                  id: 'antigo',
                  timestamp: '2026-12-02T10:00:00+0000',
                  permalink: 'https://www.instagram.com/reel/antigo/',
                },
              ],
            },
          },
        },
        { state: stateAt('publishing', { publishRequestedAt: requestedAt }) },
      );
      expect(await session.call(adapter)).toEqual({
        status: 'published',
        externalId: MEDIA_ID,
        permalink: PERMALINK,
      });
      expect(routes()).toEqual([ROUTE.status, ROUTE.list]);
      const list = calls[1]!.url.searchParams;
      expect(list.get('fields')).toBe('id,permalink,timestamp');
      expect(list.get('since')).toBe(String(Date.parse(requestedAt) / 1000 - 120));
      expect(session.current).toMatchObject({ step: 'published', mediaId: MEDIA_ID });
    });

    it('contêiner PUBLISHED mas o post ainda não aparece: TRANSIENT, estado mantido', async () => {
      const state = stateAt('publishing', { publishRequestedAt: requestedAt });
      const { adapter, session } = setup(
        { [ROUTE.status]: { json: { status_code: 'PUBLISHED' } }, [ROUTE.list]: { json: { data: [] } } },
        { state },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'published_media_not_found' });
      expect(session.saved).toEqual([]);
      expect(session.current).toEqual(state);
    });

    it('contêiner FINISHED há pouco: espera em vez de repetir o pedido', async () => {
      const { adapter, session, routes } = setup(
        { [ROUTE.status]: { json: { status_code: 'FINISHED' } } },
        { state: stateAt('publishing', { publishRequestedAt: '2026-12-02T14:59:40.000Z' }) },
      );
      expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 40 });
      expect(routes()).toEqual([ROUTE.status]);
    });

    it('contêiner FINISHED depois da espera: repete o pedido para o MESMO contêiner', async () => {
      const { adapter, session, routes, calls } = setup(
        {
          [ROUTE.status]: { json: { status_code: 'FINISHED' } },
          [ROUTE.publish]: { json: { id: MEDIA_ID } },
          [ROUTE.permalink]: { json: { permalink: PERMALINK } },
        },
        { state: stateAt('publishing', { publishRequestedAt: requestedAt }) },
      );
      expect(await session.call(adapter)).toMatchObject({ status: 'published', externalId: MEDIA_ID });
      expect(routes()).toEqual([ROUTE.status, ROUTE.publish, ROUTE.permalink]);
      expect(calls[1]!.json).toEqual({ creation_id: CONTAINER });
    });

    it('5xx ou tempo esgotado no pedido de publicação: TRANSIENT e o estado continua "publishing"', async () => {
      for (const reply of [
        graphError(2, undefined, 503),
        new ProviderError('TRANSIENT', 'tempo esgotado', { code: 'request_timeout' }),
      ]) {
        const { adapter, session } = setup(
          { [ROUTE.status]: { json: { status_code: 'FINISHED' } }, [ROUTE.publish]: reply },
          { state: stateAt('processing') },
        );
        const error = await providerRejection(session.call(adapter));
        expect(error.kind).toBe('TRANSIENT');
        expect(session.steps).toEqual(['publishing']);
        expect(session.current).toMatchObject({ step: 'publishing', containerId: CONTAINER });
      }
    });

    it('contêiner que a rede não reconhece mais depois do pedido: erro definitivo pedindo para conferir', async () => {
      const { adapter, session } = setup(
        { [ROUTE.status]: graphError(100, 33) },
        { state: stateAt('publishing', { publishRequestedAt: requestedAt }) },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error.kind).toBe('UNKNOWN');
      expect(error.message).toContain('antes de reenviar');
      expect(session.saved).toEqual([{}]);
    });
  });

  describe('contêiner morto → estado {} e erro', () => {
    it('ERROR com subcódigo de formato: CONTENT', async () => {
      const { adapter, session } = setup(
        {
          [ROUTE.status]: {
            json: { status_code: 'ERROR', status: 'Error: Media upload has failed with error code 2207026' },
          },
        },
        { state: stateAt('processing') },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'CONTENT', code: 'container_error/2207026' });
      expect(error.message).toBe('O Instagram não aceitou o formato do vídeo.');
      expect(session.saved).toEqual([{}]);
    });

    it('ERROR sem subcódigo conhecido: CONTENT com a orientação de formato', async () => {
      const { adapter, session } = setup(
        { [ROUTE.status]: { json: { status_code: 'ERROR' } } },
        { state: stateAt('processing') },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'CONTENT', code: 'container_error' });
      expect(session.saved).toEqual([{}]);
    });

    it('ERROR por falha passageira do Instagram (2207003): TRANSIENT, e a próxima tentativa cria outro', async () => {
      const { adapter, session } = setup(
        { [ROUTE.status]: { json: { status_code: 'ERROR', status: '2207003' } } },
        { state: stateAt('processing') },
      );
      expect((await providerRejection(session.call(adapter))).kind).toBe('TRANSIENT');
      expect(session.saved).toEqual([{}]);
    });

    it('EXPIRED: TRANSIENT (recomeça sozinho)', async () => {
      const { adapter, session } = setup(
        { [ROUTE.status]: { json: { status_code: 'EXPIRED' } } },
        { state: stateAt('processing') },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'container_expired' });
      expect(session.saved).toEqual([{}]);
    });

    it('código de "recriar contêiner" ao publicar (2207020): estado {}', async () => {
      const { adapter, session } = setup(
        { [ROUTE.status]: { json: { status_code: 'FINISHED' } }, [ROUTE.publish]: graphError(-2, 2207020) },
        { state: stateAt('processing') },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: '-2/2207020' });
      expect(session.steps).toEqual(['publishing', '{}']);
    });

    it('"contêiner inexistente" (2207008) é tolerado duas vezes; na terceira o estado morre', async () => {
      const { adapter, session } = setup(
        { [ROUTE.status]: graphError(24, 2207008) },
        { state: stateAt('processing') },
      );
      for (const misses of [1, 2]) {
        expect((await providerRejection(session.call(adapter))).kind).toBe('TRANSIENT');
        expect(session.current).toMatchObject({ step: 'processing', notFound: misses });
      }
      expect((await providerRejection(session.call(adapter))).code).toBe('24/2207008');
      expect(session.current).toEqual({});
    });

    it('depois do estado {} a chamada seguinte recomeça do zero', async () => {
      const { adapter, session, routes } = setup(
        { [ROUTE.create]: { json: { id: 'novo-contêiner' } } },
        { state: {} },
      );
      expect((await session.call(adapter)).status).toBe('pending');
      expect(routes()).toEqual([ROUTE.create]);
      expect(session.current).toMatchObject({ containerId: 'novo-contêiner' });
    });
  });

  it('"mídia não está pronta" (2207027) ao publicar: volta a esperar, sem erro', async () => {
    const { adapter, session } = setup(
      { [ROUTE.status]: { json: { status_code: 'FINISHED' } }, [ROUTE.publish]: graphError(9007, 2207027) },
      { state: stateAt('processing') },
    );
    expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 30 });
    expect(session.steps).toEqual(['publishing', 'processing']);
  });

  it('limite diário ao publicar (2207042): RATE_LIMIT de 24 h e o contêiner continua valendo', async () => {
    const { adapter, session } = setup(
      { [ROUTE.status]: { json: { status_code: 'FINISHED' } }, [ROUTE.publish]: graphError(9, 2207042) },
      { state: stateAt('processing') },
    );
    const error = await providerRejection(session.call(adapter));
    expect(error).toMatchObject({ kind: 'RATE_LIMIT', retryAfterSeconds: 86400 });
    expect(session.current).toMatchObject({ step: 'processing', containerId: CONTAINER });
  });

  it('classifica os erros da criação do contêiner, sem vazar o token nem o endereço do vídeo', async () => {
    const cases: [FakeReply | Error, Partial<ProviderError>][] = [
      [graphError(190, 463), { kind: 'AUTH', code: '190/463' }],
      [
        {
          ...graphError(4),
          headers: {
            'x-business-use-case-usage': JSON.stringify({
              [IG_ID]: [{ estimated_time_to_regain_access: 7 }],
            }),
          },
        },
        { kind: 'RATE_LIMIT', retryAfterSeconds: 420 },
      ],
      [graphError(1, undefined, 500), { kind: 'TRANSIENT' }],
      [
        new ProviderError('TRANSIENT', 'tempo esgotado', { code: 'request_timeout' }),
        { kind: 'TRANSIENT', code: 'request_timeout' },
      ],
      [graphError(9004, 2207052), { kind: 'CONTENT', code: '9004/2207052' }],
      [graphError(10), { kind: 'PERMISSION' }],
      [graphError(25, 2207050), { kind: 'PERMISSION' }],
      [
        { status: 400, json: { error: { code: 999999, message: `token ${TEST_TOKEN} url ${VIDEO_URL}` } } },
        { kind: 'UNKNOWN' },
      ],
    ];
    for (const [reply, expected] of cases) {
      const { adapter, session } = setup({ [ROUTE.create]: reply });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject(expected);
      expect(secretsIn(error, [TEST_TOKEN, VIDEO_URL, 'assinatura=xyz'])).toEqual([]);
      expect(session.saved).toEqual([]);
    }
  });

  it('erro de token ao conferir o contêiner mantém o estado para retomar depois de reconectar', async () => {
    const state = stateAt('processing');
    const { adapter, session } = setup({ [ROUTE.status]: graphError(190) }, { state });
    expect((await providerRejection(session.call(adapter))).kind).toBe('AUTH');
    expect(session.current).toEqual(state);
  });

  it('sinal já abortado: não chama a rede', async () => {
    const { adapter, session, calls } = setup({});
    session.controller.abort();
    const error = await providerRejection(session.call(adapter));
    expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'request_aborted' });
    expect(calls).toHaveLength(0);
  });

  it('sinal abortado no meio interrompe e nada mais é chamado', async () => {
    const { adapter, session, routes } = setup(
      {
        [ROUTE.status]: () => {
          session.controller.abort();
          return new Error('aborted');
        },
      },
      { state: stateAt('processing') },
    );
    const error = await providerRejection(session.call(adapter));
    expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'request_aborted' });
    expect(routes()).toEqual([ROUTE.status]);
  });

  it('estado gravado por outro adaptador (simulação) é ignorado: começa do zero', async () => {
    const { adapter, session, routes } = setup(
      { [ROUTE.create]: { json: { id: CONTAINER } } },
      { state: { adapter: 'simulation', step: 'published', postId: 'sim-ig-1' } },
    );
    expect((await session.call(adapter)).status).toBe('pending');
    expect(routes()).toEqual([ROUTE.create]);
  });

  it('legenda acima do limite é recusada antes de chamar a rede', async () => {
    const network = fakeNetwork(() => undefined);
    const adapter = new InstagramPublishAdapter({ graphVersion: 'v27.0', http: network.http });
    const session = new PublishSession({
      destination: 'INSTAGRAM_REELS',
      text: { title: null, body: 'a'.repeat(2201) },
    });
    const error = await providerRejection(session.call(adapter));
    expect(error).toMatchObject({ kind: 'CONTENT', code: 'BODY_TOO_LONG' });
    expect(network.calls).toHaveLength(0);
  });
});
