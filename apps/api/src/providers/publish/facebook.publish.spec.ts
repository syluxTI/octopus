import { describe, expect, it } from 'vitest';
import { ProviderError } from '../provider.types.js';
import type { FakeReply } from '../testing/fake-fetch.js';
import { providerRejection } from '../testing/fake-fetch.js';
import { FACEBOOK_PUBLISH_ADAPTER, FacebookPublishAdapter } from './facebook.publish.js';
import {
  fakeBytes,
  fakeMedia,
  fakeNetwork,
  type NetCall,
  PublishSession,
  secretsIn,
  TEST_TOKEN,
} from './testing/publish-harness.js';

const NOW = new Date('2026-12-02T15:00:00.000Z');
const PAGE_ID = '100200300';
const VIDEO_ID = '900800700';
const UPLOAD_URL = `https://rupload.facebook.com/video-upload/v27.0/${VIDEO_ID}`;
const SIZE = 10_000;

const ROUTE = {
  reels: `POST /v27.0/${PAGE_ID}/video_reels`,
  upload: `POST /video-upload/v27.0/${VIDEO_ID}`,
  status: `GET /v27.0/${VIDEO_ID}`,
};

type Reply = FakeReply | Error;
const graphError = (code: number, subcode?: number, status = 400): FakeReply => ({
  status,
  json: { error: { message: 'Mensagem da rede', type: 'OAuthException', code, error_subcode: subcode } },
});
const videoStatus = (status: Record<string, unknown>): FakeReply => ({ json: { status, id: VIDEO_ID } });

interface Script {
  start?: Reply;
  finish?: Reply | (() => Reply);
  upload?: Reply | ((call: NetCall) => Reply);
  status?: Reply | (() => Reply);
}

function setup(script: Script, state: Record<string, unknown> | null = null, now: () => Date = () => NOW) {
  const network = fakeNetwork((call) => {
    if (call.route === ROUTE.reels) {
      const phase = (call.json as { upload_phase?: string } | null)?.upload_phase;
      if (phase === 'start') return script.start;
      return typeof script.finish === 'function' ? script.finish() : script.finish;
    }
    if (call.route === ROUTE.upload) {
      return typeof script.upload === 'function' ? script.upload(call) : script.upload;
    }
    if (call.route === ROUTE.status)
      return typeof script.status === 'function' ? script.status() : script.status;
    return undefined;
  });
  const adapter = new FacebookPublishAdapter({ graphVersion: 'v27.0', http: network.http, now });
  const session = new PublishSession({
    destination: 'FACEBOOK_REELS',
    credentials: { profileExternalId: PAGE_ID },
    media: fakeMedia({ sizeBytes: SIZE }),
    text: { title: null, body: 'Descrição do Reel #polvo' },
    state,
  });
  return { adapter, session, ...network };
}

const stateAt = (step: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  adapter: FACEBOOK_PUBLISH_ADAPTER,
  step,
  videoId: VIDEO_ID,
  uploadUrl: UPLOAD_URL,
  startedAt: '2026-12-02T14:50:00.000Z',
  ...extra,
});

const START_OK: FakeReply = { json: { video_id: VIDEO_ID, upload_url: UPLOAD_URL } };
const OK: FakeReply = { json: { success: true } };

describe('FacebookPublishAdapter', () => {
  it('caminho feliz: inicia, envia o arquivo em fluxo, publica e acompanha até o Reel sair', async () => {
    let phase: Record<string, unknown> = {
      video_status: 'processing',
      uploading_phase: { status: 'complete' },
      processing_phase: { status: 'in_progress' },
      publishing_phase: { status: 'not_started', publish_status: 'published' },
    };
    let stepAtFinish: unknown;
    const { adapter, session, calls, routes } = setup({
      start: START_OK,
      upload: OK,
      finish: () => {
        stepAtFinish = session.current?.['step'];
        return OK;
      },
      status: () => videoStatus(phase),
    });

    const first = await session.call(adapter);
    expect(first).toMatchObject({ status: 'pending', checkAfterSeconds: 15 });
    expect(routes()).toEqual([ROUTE.reels, ROUTE.upload, ROUTE.reels]);

    const [start, upload, finish] = calls as [NetCall, NetCall, NetCall];
    expect(start.url.origin).toBe('https://graph.facebook.com');
    expect(start.json).toEqual({ upload_phase: 'start', access_token: TEST_TOKEN });
    // O token nunca vai na URL.
    for (const call of calls) expect(call.url.toString()).not.toContain(TEST_TOKEN);

    expect(upload.url.toString()).toBe(UPLOAD_URL);
    expect(upload.headers.get('authorization')).toBe(`OAuth ${TEST_TOKEN}`);
    expect(upload.headers.get('offset')).toBe('0');
    expect(upload.headers.get('file_size')).toBe(String(SIZE));
    expect(upload.headers.get('content-length')).toBe(String(SIZE));
    expect(upload.headers.get('content-type')).toBe('application/octet-stream');
    expect(upload.bytes?.equals(fakeBytes(0, SIZE - 1))).toBe(true);

    expect(finish.json).toEqual({
      access_token: TEST_TOKEN,
      video_id: VIDEO_ID,
      upload_phase: 'finish',
      video_state: 'PUBLISHED',
      description: 'Descrição do Reel #polvo',
    });
    // "uploading" gravado antes do envio; "finishing" antes do pedido de publicação.
    expect(session.steps).toEqual(['uploading', 'finishing', 'processing']);
    expect(stepAtFinish).toBe('finishing');
    // O token não fica no estado.
    expect(JSON.stringify(session.saved)).not.toContain(TEST_TOKEN);

    // Ainda processando.
    expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 30 });

    // Publicado: o id do Reel é o video_id.
    phase = {
      video_status: 'ready',
      uploading_phase: { status: 'complete' },
      processing_phase: { status: 'complete' },
      publishing_phase: { status: 'complete', publish_status: 'published', publish_time: 1796223600 },
    };
    const published = { status: 'published', externalId: VIDEO_ID, permalink: null };
    expect(await session.call(adapter)).toEqual(published);
    // Chamado de novo, devolve o mesmo resultado sem publicar outra vez.
    expect(await session.call(adapter)).toEqual(published);
    expect(routes().slice(3)).toEqual([ROUTE.status, ROUTE.status, ROUTE.status]);
    expect(calls[3]!.url.searchParams.get('fields')).toBe('status');
  });

  it('retoma o envio do ponto que a rede informa (bytes_transfered)', async () => {
    const { adapter, session, calls, routes } = setup(
      {
        status: videoStatus({
          video_status: 'processing',
          uploading_phase: { status: 'in_progress', bytes_transfered: 4000 },
          processing_phase: { status: 'not_started' },
          publishing_phase: { status: 'not_started' },
        }),
        upload: OK,
        finish: OK,
      },
      stateAt('uploading'),
    );
    expect((await session.call(adapter)).status).toBe('pending');
    expect(routes()).toEqual([ROUTE.status, ROUTE.upload, ROUTE.reels]);
    const upload = calls[1]!;
    expect(upload.headers.get('offset')).toBe('4000');
    expect(upload.headers.get('file_size')).toBe(String(SIZE));
    expect(upload.headers.get('content-length')).toBe(String(SIZE - 4000));
    expect(upload.bytes?.equals(fakeBytes(4000, SIZE - 1))).toBe(true);
    expect(session.media.ranges).toEqual([{ start: 4000, end: SIZE - 1 }]);
  });

  it('retoma com o arquivo já completo na rede: só pede a publicação', async () => {
    const { adapter, session, routes } = setup(
      {
        status: videoStatus({
          video_status: 'upload_complete',
          uploading_phase: { status: 'complete', bytes_transfered: SIZE },
          publishing_phase: { status: 'not_started' },
        }),
        finish: OK,
      },
      stateAt('uploading'),
    );
    expect((await session.call(adapter)).status).toBe('pending');
    expect(routes()).toEqual([ROUTE.status, ROUTE.reels]);
    expect(session.steps).toEqual(['finishing', 'processing']);
  });

  describe('pedido de publicação enviado, resultado desconhecido ("finishing")', () => {
    const notStarted = videoStatus({
      video_status: 'upload_complete',
      uploading_phase: { status: 'complete' },
      processing_phase: { status: 'not_started' },
      publishing_phase: { status: 'not_started' },
    });

    it('a rede já mostra a publicação em andamento: só acompanha', async () => {
      const { adapter, session, routes } = setup(
        {
          status: videoStatus({
            video_status: 'processing',
            uploading_phase: { status: 'complete' },
            publishing_phase: { status: 'not_started', publish_status: 'published' },
          }),
        },
        stateAt('finishing', { finishRequestedAt: '2026-12-02T14:59:50.000Z' }),
      );
      expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 30 });
      expect(routes()).toEqual([ROUTE.status]);
      expect(session.current).toMatchObject({ step: 'processing' });
    });

    it('a rede já publicou: devolve o Reel sem pedir de novo', async () => {
      const { adapter, session, routes } = setup(
        {
          status: videoStatus({
            video_status: 'ready',
            publishing_phase: { status: 'complete', publish_status: 'published' },
          }),
        },
        stateAt('finishing', { finishRequestedAt: '2026-12-02T14:00:00.000Z' }),
      );
      expect(await session.call(adapter)).toEqual({
        status: 'published',
        externalId: VIDEO_ID,
        permalink: null,
      });
      expect(routes()).toEqual([ROUTE.status]);
    });

    it('sem sinal de publicação e pedido recente: espera', async () => {
      const { adapter, session, routes } = setup(
        { status: notStarted },
        stateAt('finishing', { finishRequestedAt: '2026-12-02T14:59:45.000Z' }),
      );
      expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 45 });
      expect(routes()).toEqual([ROUTE.status]);
    });

    it('sem sinal de publicação depois da espera: repete o pedido para o MESMO vídeo', async () => {
      const { adapter, session, routes, calls } = setup(
        { status: notStarted, finish: OK },
        stateAt('finishing', { finishRequestedAt: '2026-12-02T14:50:00.000Z' }),
      );
      expect((await session.call(adapter)).status).toBe('pending');
      expect(routes()).toEqual([ROUTE.status, ROUTE.reels]);
      expect(calls[1]!.json).toMatchObject({ upload_phase: 'finish', video_id: VIDEO_ID });
    });

    it('5xx no pedido de publicação: TRANSIENT e o estado continua "finishing"', async () => {
      const { adapter, session } = setup({
        start: START_OK,
        upload: OK,
        finish: graphError(2, undefined, 502),
      });
      expect((await providerRejection(session.call(adapter))).kind).toBe('TRANSIENT');
      expect(session.steps).toEqual(['uploading', 'finishing']);
      expect(session.current).toMatchObject({ step: 'finishing', videoId: VIDEO_ID });
    });
  });

  describe('vídeo morto → estado {} e erro', () => {
    it('video_status=expired: TRANSIENT (recomeça sozinho)', async () => {
      const { adapter, session } = setup(
        { status: videoStatus({ video_status: 'expired' }) },
        stateAt('uploading'),
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'video_expired' });
      expect(session.saved).toEqual([{}]);
    });

    it('erro de processamento: CONTENT com as exigências do formato, sem o texto cru da rede', async () => {
      const { adapter, session } = setup(
        {
          status: videoStatus({
            video_status: 'processing',
            uploading_phase: { status: 'complete' },
            processing_phase: {
              status: 'not_started',
              error: { message: 'Resolution too low. Video must have a minimum resolution of 540p.' },
            },
            publishing_phase: { status: 'not_started' },
          }),
        },
        stateAt('processing'),
      );
      const error = await providerRejection(session.call(adapter));
      expect(error.kind).toBe('CONTENT');
      expect(error.message).toContain('540x960');
      expect(error.message).not.toContain('Resolution');
      expect(session.saved).toEqual([{}]);
    });

    it('erro de processamento com código conhecido (1363128): mensagem da duração', async () => {
      const { adapter, session } = setup(
        {
          status: videoStatus({
            video_status: 'error',
            processing_phase: { status: 'error', error: { code: 1363128, message: 'Unsupported duration' } },
          }),
        },
        stateAt('finishing'),
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'CONTENT', code: '1363128' });
      expect(error.message).toContain('entre 3 e 90 segundos');
      expect(session.saved).toEqual([{}]);
    });

    it('upload_failed: TRANSIENT (recomeça sozinho)', async () => {
      const { adapter, session } = setup(
        { status: videoStatus({ video_status: 'upload_failed' }) },
        stateAt('uploading'),
      );
      expect(await providerRejection(session.call(adapter))).toMatchObject({
        kind: 'TRANSIENT',
        code: 'upload_failed',
      });
      expect(session.saved).toEqual([{}]);
    });

    it('conteúdo recusado no pedido de publicação (1363040): CONTENT e estado {}', async () => {
      const { adapter, session } = setup({ start: START_OK, upload: OK, finish: graphError(100, 1363040) });
      const error = await providerRejection(session.call(adapter));
      expect(error.kind).toBe('CONTENT');
      expect(error.message).toContain('proporção');
      expect(session.steps).toEqual(['uploading', 'finishing', '{}']);
    });
  });

  it('envio interrompido (OffsetInvalidError ou queda): TRANSIENT com o estado para retomar', async () => {
    for (const upload of [
      {
        status: 400,
        json: { debug_info: { retriable: false, type: 'OffsetInvalidError', message: 'offset' } },
      },
      new ProviderError('TRANSIENT', 'rede', { code: 'network_error' }),
      { status: 503, text: 'Service Unavailable' },
    ] satisfies Reply[]) {
      const { adapter, session } = setup({ start: START_OK, upload });
      expect((await providerRejection(session.call(adapter))).kind).toBe('TRANSIENT');
      expect(session.steps).toEqual(['uploading']);
    }
  });

  it('classifica os erros do início, sem vazar o token', async () => {
    const cases: [Reply, Partial<ProviderError>][] = [
      [graphError(190, 460), { kind: 'AUTH', code: '190/460' }],
      [graphError(190, 2069032), { kind: 'AUTH' }],
      [
        { ...graphError(80001), headers: { 'retry-after': '90' } },
        { kind: 'RATE_LIMIT', retryAfterSeconds: 90 },
      ],
      [graphError(2, undefined, 500), { kind: 'TRANSIENT' }],
      [new ProviderError('TRANSIENT', 'tempo esgotado', { code: 'request_timeout' }), { kind: 'TRANSIENT' }],
      [graphError(200), { kind: 'PERMISSION' }],
      [graphError(1, 2853006), { kind: 'PERMISSION' }],
      [graphError(368), { kind: 'PERMISSION' }],
      [graphError(506), { kind: 'CONTENT' }],
      [
        { status: 400, json: { error: { code: 424242, message: `access_token=${TEST_TOKEN}` } } },
        { kind: 'UNKNOWN' },
      ],
    ];
    for (const [start, expected] of cases) {
      const { adapter, session } = setup({ start });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject(expected);
      expect(secretsIn(error)).toEqual([]);
      expect(session.saved).toEqual([]);
    }
  });

  it('erro de token ao conferir o vídeo mantém o estado; vídeo que a rede não reconhece mais mata o estado', async () => {
    const kept = setup({ status: graphError(190) }, stateAt('processing'));
    expect((await providerRejection(kept.session.call(kept.adapter))).kind).toBe('AUTH');
    expect(kept.session.saved).toEqual([]);

    const beforePublish = setup({ status: graphError(100, 33) }, stateAt('uploading'));
    expect(await providerRejection(beforePublish.session.call(beforePublish.adapter))).toMatchObject({
      kind: 'TRANSIENT',
      code: 'video_unavailable',
    });
    expect(beforePublish.session.saved).toEqual([{}]);

    const afterPublish = setup({ status: graphError(100, 33) }, stateAt('finishing'));
    const error = await providerRejection(afterPublish.session.call(afterPublish.adapter));
    expect(error.kind).toBe('UNKNOWN');
    expect(error.message).toContain('antes de reenviar');
    expect(afterPublish.session.saved).toEqual([{}]);
  });

  it('não envia o token para um endereço de envio fora de facebook.com', async () => {
    const { adapter, session, routes } = setup({
      start: {
        json: { video_id: VIDEO_ID, upload_url: 'https://rupload.facebook.com.exemplo.net/video-upload/1' },
      },
    });
    const error = await providerRejection(session.call(adapter));
    expect(error).toMatchObject({ kind: 'UNKNOWN', code: 'unexpected_response' });
    expect(routes()).toEqual([ROUTE.reels]);
    // Nada fica gravado: a próxima tentativa começa de novo.
    expect(session.saved).toEqual([]);
  });

  it('sinal abortado: antes, não chama a rede; no meio do envio, interrompe', async () => {
    const before = setup({});
    before.session.controller.abort();
    expect(await providerRejection(before.session.call(before.adapter))).toMatchObject({
      code: 'request_aborted',
    });
    expect(before.calls).toHaveLength(0);

    const network = setup({
      start: START_OK,
      upload: () => {
        network.session.controller.abort();
        return new Error('aborted');
      },
    });
    const error = await providerRejection(network.session.call(network.adapter));
    expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'request_aborted' });
    expect(network.routes()).toEqual([ROUTE.reels, ROUTE.upload]);
    expect(network.session.steps).toEqual(['uploading']);
  });
});
