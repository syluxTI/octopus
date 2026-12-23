import { describe, expect, it } from 'vitest';
import { ProviderError } from '../provider.types.js';
import type { FakeReply } from '../testing/fake-fetch.js';
import { providerRejection } from '../testing/fake-fetch.js';
import {
  fakeBytes,
  fakeMedia,
  fakeNetwork,
  type NetCall,
  PublishSession,
  secretsIn,
  TEST_TOKEN,
} from './testing/publish-harness.js';
import {
  isYouTubeShortFormat,
  YOUTUBE_CHUNK_BYTES,
  YOUTUBE_CHUNK_UNIT_BYTES,
  YOUTUBE_PUBLISH_ADAPTER,
  YouTubePublishAdapter,
} from './youtube.publish.js';

const NOW = new Date('2026-12-02T15:00:00.000Z');
const SESSION_URI =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=sessao-secreta-xyz';
const VIDEO_ID = 'dQw4w9WgXcQ';
const WATCH_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`;
const UNIT = YOUTUBE_CHUNK_UNIT_BYTES;
/** Duas partes cheias de 256 KB e uma última menor. */
const SIZE = 2 * UNIT + 1000;

const ROUTE = {
  open: 'POST /upload/youtube/v3/videos',
  session: 'PUT /upload/youtube/v3/videos',
  list: 'GET /youtube/v3/videos',
};

type Reply = FakeReply | Error;
const apiError = (status: number, reason: string, headers?: Record<string, string>): FakeReply => ({
  status,
  json: {
    error: { code: status, message: 'Mensagem da rede', errors: [{ reason, domain: 'youtube.video' }] },
  },
  ...(headers ? { headers } : {}),
});
const OPEN_OK: FakeReply = { status: 200, text: '', headers: { location: SESSION_URI } };
const videoList = (status: Record<string, unknown> | null): FakeReply => ({
  json: { items: status === null ? [] : [{ id: VIDEO_ID, status }] },
});

/** Responde à sessão como o YouTube: 308 + Range enquanto falta; 201 com o vídeo na última parte. */
const acceptChunks = (call: NetCall): Reply => {
  const end = Number(/bytes \d+-(\d+)\//.exec(call.headers.get('content-range') ?? '')?.[1]);
  return end === SIZE - 1
    ? { status: 201, json: { id: VIDEO_ID, kind: 'youtube#video' } }
    : { status: 308, text: '', headers: { range: `bytes=0-${end}` } };
};

interface Script {
  open?: Reply;
  session?: (call: NetCall, nth: number) => Reply | undefined;
  list?: Reply | (() => Reply);
}

function setup(
  script: Script,
  extra: {
    destination?: 'YOUTUBE_VIDEO' | 'YOUTUBE_SHORTS';
    state?: Record<string, unknown> | null;
    media?: ReturnType<typeof fakeMedia>;
    text?: { title: string | null; body: string };
    options?: Record<string, unknown>;
    now?: () => Date;
  } = {},
) {
  let sessionCalls = 0;
  const network = fakeNetwork((call) => {
    if (call.route === ROUTE.open) return script.open ?? OPEN_OK;
    if (call.route === ROUTE.session) {
      sessionCalls += 1;
      return script.session?.(call, sessionCalls);
    }
    if (call.route === ROUTE.list) return typeof script.list === 'function' ? script.list() : script.list;
    return undefined;
  });
  const adapter = new YouTubePublishAdapter({
    http: network.http,
    chunkBytes: UNIT,
    now: extra.now ?? (() => NOW),
  });
  const session = new PublishSession({
    destination: extra.destination ?? 'YOUTUBE_SHORTS',
    credentials: { profileExternalId: 'UC-canal-1' },
    media: extra.media ?? fakeMedia({ sizeBytes: SIZE }),
    text: extra.text ?? { title: '  Título do vídeo  ', body: 'Descrição do vídeo\n#octopus' },
    options: extra.options ?? {},
    state: extra.state ?? null,
  });
  return { adapter, session, ...network };
}

const uploading = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  adapter: YOUTUBE_PUBLISH_ADAPTER,
  step: 'uploading',
  sessionUri: SESSION_URI,
  size: SIZE,
  startedAt: '2026-12-02T14:55:00.000Z',
  ...extra,
});
const processing = (uploadedAt = '2026-12-02T14:59:00.000Z'): Record<string, unknown> => ({
  adapter: YOUTUBE_PUBLISH_ADAPTER,
  step: 'processing',
  videoId: VIDEO_ID,
  uploadedAt,
});

describe('YouTubePublishAdapter', () => {
  it('partes do envio: múltiplas de 256 KB', () => {
    expect(YOUTUBE_CHUNK_UNIT_BYTES).toBe(262_144);
    expect(YOUTUBE_CHUNK_BYTES % YOUTUBE_CHUNK_UNIT_BYTES).toBe(0);
    const { http } = fakeNetwork(() => undefined);
    expect(() => new YouTubePublishAdapter({ http, chunkBytes: 300_000 })).toThrow(/256 KB/);
  });

  it('caminho feliz: abre a sessão, envia as partes, acompanha o processamento e devolve o link', async () => {
    let uploadStatus = 'uploaded';
    const markerAtChunk: unknown[] = [];
    const { adapter, session, calls, routes } = setup(
      {
        session: (call) => {
          markerAtChunk.push(session.current?.['finalChunkSentAt'] ?? null);
          return acceptChunks(call);
        },
        list: () => videoList({ uploadStatus, privacyStatus: 'unlisted' }),
      },
      {
        destination: 'YOUTUBE_VIDEO',
        options: {
          privacyStatus: 'unlisted',
          madeForKids: true,
          categoryId: '10',
          notifySubscribers: false,
          containsSyntheticMedia: true,
          paidProductPlacement: true,
        },
      },
    );

    // 1ª chamada: sessão aberta e arquivo enviado.
    expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 15 });
    expect(routes()).toEqual([ROUTE.open, ROUTE.session, ROUTE.session, ROUTE.session]);

    const open = calls[0]!;
    expect(open.url.origin).toBe('https://www.googleapis.com');
    expect(Object.fromEntries(open.url.searchParams)).toEqual({
      uploadType: 'resumable',
      part: 'snippet,status,paidProductPlacementDetails',
      notifySubscribers: 'false',
    });
    expect(open.headers.get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
    expect(open.headers.get('x-upload-content-length')).toBe(String(SIZE));
    expect(open.headers.get('x-upload-content-type')).toBe('video/mp4');
    expect(open.json).toEqual({
      snippet: { title: 'Título do vídeo', description: 'Descrição do vídeo\n#octopus', categoryId: '10' },
      status: { privacyStatus: 'unlisted', selfDeclaredMadeForKids: true, containsSyntheticMedia: true },
      paidProductPlacementDetails: { hasPaidProductPlacement: true },
    });

    const parts = calls.slice(1, 4);
    expect(parts.map((call) => call.url.toString())).toEqual([SESSION_URI, SESSION_URI, SESSION_URI]);
    expect(parts.map((call) => call.headers.get('content-range'))).toEqual([
      `bytes 0-${UNIT - 1}/${SIZE}`,
      `bytes ${UNIT}-${2 * UNIT - 1}/${SIZE}`,
      `bytes ${2 * UNIT}-${SIZE - 1}/${SIZE}`,
    ]);
    // Todas as partes, menos a última, são múltiplas de 256 KB.
    expect(parts.map((call) => call.bytes?.length)).toEqual([UNIT, UNIT, 1000]);
    expect(parts[1]!.bytes?.equals(fakeBytes(UNIT, 2 * UNIT - 1))).toBe(true);
    expect(parts[2]!.bytes?.equals(fakeBytes(2 * UNIT, SIZE - 1))).toBe(true);
    expect(parts[0]!.headers.get('content-type')).toBe('video/mp4');
    // Uma parte de cada vez na memória.
    expect(session.media.ranges).toHaveLength(3);
    // A marca da última parte é gravada ANTES de ela sair (é ela que cria o vídeo).
    expect(markerAtChunk).toEqual([null, null, expect.any(String)]);
    expect(session.steps).toEqual(['uploading', 'uploading', 'processing']);
    // Com o vídeo criado, a URI da sessão sai do estado; o token nunca entra.
    expect(session.current).toEqual({
      adapter: YOUTUBE_PUBLISH_ADAPTER,
      step: 'processing',
      videoId: VIDEO_ID,
      uploadedAt: NOW.toISOString(),
    });
    expect(JSON.stringify(session.saved)).not.toContain(TEST_TOKEN);

    // 2ª: o YouTube ainda processa.
    expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 30 });
    const list = calls[4]!;
    expect(Object.fromEntries(list.url.searchParams)).toEqual({
      part: 'status,processingDetails',
      id: VIDEO_ID,
    });

    // 3ª: processado.
    uploadStatus = 'processed';
    const published = { status: 'published', externalId: VIDEO_ID, permalink: WATCH_URL };
    expect(await session.call(adapter)).toEqual(published);
    // Chamado de novo, devolve o mesmo vídeo sem enviar nada.
    expect(await session.call(adapter)).toEqual(published);
    expect(routes().filter((route) => route !== ROUTE.list)).toHaveLength(4);
  });

  it('opções padrão: público, não infantil, categoria 22, avisa inscritos, sem publicidade (explícito)', async () => {
    const { adapter, session, calls } = setup({ session: acceptChunks });
    await session.call(adapter);
    expect(calls[0]!.url.searchParams.get('notifySubscribers')).toBe('true');
    expect(calls[0]!.json).toMatchObject({
      snippet: { categoryId: '22' },
      status: { privacyStatus: 'public', selfDeclaredMadeForKids: false, containsSyntheticMedia: false },
      paidProductPlacementDetails: { hasPaidProductPlacement: false },
    });
  });

  describe('vídeo × Shorts (quem classifica é o YouTube, por proporção e duração)', () => {
    it('reconhece o formato de Short', () => {
      expect(isYouTubeShortFormat({ width: 1080, height: 1920, durationMs: 180_000 })).toBe(true);
      expect(isYouTubeShortFormat({ width: 1080, height: 1080, durationMs: 60_000 })).toBe(true);
      expect(isYouTubeShortFormat({ width: 1080, height: 1920, durationMs: 180_001 })).toBe(false);
      expect(isYouTubeShortFormat({ width: 1920, height: 1080, durationMs: 30_000 })).toBe(false);
    });

    it('YOUTUBE_SHORTS recusa vídeo horizontal, sem chamar a rede', async () => {
      const { adapter, session, calls } = setup(
        {},
        { media: fakeMedia({ sizeBytes: SIZE, width: 1920, height: 1080 }) },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'CONTENT', code: 'not_a_short' });
      expect(error.message).toContain('horizontal (1920x1080)');
      expect(calls).toHaveLength(0);
    });

    it('YOUTUBE_SHORTS recusa vídeo com mais de 3 minutos', async () => {
      const { adapter, session, calls } = setup(
        {},
        { media: fakeMedia({ sizeBytes: SIZE, durationMs: 181_000 }) },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'CONTENT', code: 'not_a_short' });
      expect(error.message).toContain('3 min 1 s');
      expect(calls).toHaveLength(0);
    });

    it('YOUTUBE_VIDEO aceita horizontal, longo e também arquivo com formato de Short; o pedido é o mesmo', async () => {
      const bodies: unknown[] = [];
      for (const media of [
        fakeMedia({ sizeBytes: SIZE, width: 1920, height: 1080, durationMs: 600_000 }),
        fakeMedia({ sizeBytes: SIZE, width: 1080, height: 1920, durationMs: 30_000 }),
      ]) {
        const { adapter, session, calls } = setup(
          { session: acceptChunks },
          { destination: 'YOUTUBE_VIDEO', media },
        );
        expect((await session.call(adapter)).status).toBe('pending');
        bodies.push(calls[0]!.json);
        expect(calls[0]!.url.search).not.toContain('short');
      }
      // Não existe parâmetro de API para "Short", nem #Shorts acrescentado ao texto.
      expect(bodies[0]).toEqual(bodies[1]);
      expect(JSON.stringify(bodies[0]).toLowerCase()).not.toContain('shorts');
    });

    it('os dois destinos devolvem o link de exibição do vídeo', async () => {
      for (const destination of ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'] as const) {
        const { adapter, session } = setup(
          { list: videoList({ uploadStatus: 'processed' }) },
          { destination, state: processing() },
        );
        expect(await session.call(adapter)).toEqual({
          status: 'published',
          externalId: VIDEO_ID,
          permalink: WATCH_URL,
        });
      }
    });
  });

  describe('texto', () => {
    it.each([
      ['título ausente', { title: null, body: 'x' }, 'TITLE_REQUIRED'],
      ['título com mais de 100 caracteres', { title: 'a'.repeat(101), body: 'x' }, 'TITLE_TOO_LONG'],
      ['título com < ou >', { title: 'Antes <e> depois', body: 'x' }, 'INVALID_CHARACTERS'],
      ['descrição com < ou >', { title: 'Título', body: 'a > b' }, 'INVALID_CHARACTERS'],
      // 2501 caracteres de 2 bytes = 5002 bytes: cabe em caracteres, não em bytes.
      ['descrição acima de 5000 BYTES', { title: 'Título', body: 'ã'.repeat(2501) }, 'BODY_TOO_LONG'],
    ])('%s: CONTENT antes de chamar a rede', async (_name, text, code) => {
      const { adapter, session, calls } = setup({}, { text });
      expect(await providerRejection(session.call(adapter))).toMatchObject({ kind: 'CONTENT', code });
      expect(calls).toHaveLength(0);
    });

    it('descrição de 5000 bytes exatos passa', async () => {
      const { adapter, session } = setup(
        { session: acceptChunks },
        { text: { title: 'Título', body: 'ã'.repeat(2500) } },
      );
      expect((await session.call(adapter)).status).toBe('pending');
    });

    it('recusa do texto pela rede (invalidTitle, invalidDescription): CONTENT, sem nova tentativa', async () => {
      for (const reason of ['invalidTitle', 'invalidDescription', 'invalidVideoMetadata']) {
        const { adapter, session } = setup({ open: apiError(400, reason) });
        expect(await providerRejection(session.call(adapter))).toMatchObject({
          kind: 'CONTENT',
          code: reason,
        });
        expect(session.saved).toEqual([]);
      }
    });
  });

  describe('retomada do envio', () => {
    it('pergunta à sessão e continua do byte seguinte ao que ela informa', async () => {
      const { adapter, session, calls, routes } = setup(
        {
          session: (call, nth) =>
            nth === 1
              ? { status: 308, text: '', headers: { range: `bytes=0-${UNIT - 1}` } }
              : acceptChunks(call),
        },
        { state: uploading() },
      );
      expect((await session.call(adapter)).status).toBe('pending');
      expect(routes()).toEqual([ROUTE.session, ROUTE.session, ROUTE.session]);
      const ask = calls[0]!;
      expect(ask.headers.get('content-range')).toBe(`bytes */${SIZE}`);
      expect(ask.headers.get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
      expect(ask.bytes).toBeNull();
      expect(calls[1]!.headers.get('content-range')).toBe(`bytes ${UNIT}-${2 * UNIT - 1}/${SIZE}`);
      expect(session.current).toMatchObject({ step: 'processing', videoId: VIDEO_ID });
    });

    it('sessão sem nada recebido (308 sem Range): envia desde o início', async () => {
      const { adapter, session, calls } = setup(
        { session: (call, nth) => (nth === 1 ? { status: 308, text: '' } : acceptChunks(call)) },
        { state: uploading() },
      );
      await session.call(adapter);
      expect(calls[1]!.headers.get('content-range')).toBe(`bytes 0-${UNIT - 1}/${SIZE}`);
    });

    it('envio que já tinha terminado (resposta perdida): a sessão devolve o vídeo e NADA é enviado de novo', async () => {
      const { adapter, session, routes } = setup(
        { session: () => ({ status: 201, json: { id: VIDEO_ID } }) },
        { state: uploading({ finalChunkSentAt: '2026-12-02T14:56:00.000Z' }) },
      );
      expect(await session.call(adapter)).toMatchObject({ status: 'pending' });
      expect(routes()).toEqual([ROUTE.session]);
      expect(session.media.ranges).toEqual([]);
      expect(session.current).toMatchObject({ step: 'processing', videoId: VIDEO_ID });
    });

    it('segue o ponto que a REDE informa, mesmo quando ela recebeu menos do que foi enviado', async () => {
      const half = UNIT / 2;
      const { adapter, session, calls } = setup({
        session: (call, nth) =>
          nth === 1
            ? { status: 308, text: '', headers: { range: `bytes=0-${half - 1}` } }
            : acceptChunks(call),
      });
      await session.call(adapter);
      expect(calls[2]!.headers.get('content-range')).toBe(`bytes ${half}-${half + UNIT - 1}/${SIZE}`);
    });

    it('5xx em uma parte: TRANSIENT e o estado fica para retomar', async () => {
      const { adapter, session } = setup({ session: () => apiError(503, 'backendError') });
      expect((await providerRejection(session.call(adapter))).kind).toBe('TRANSIENT');
      expect(session.current).toMatchObject({ step: 'uploading', sessionUri: SESSION_URI });
    });

    it('token recusado no meio do envio: AUTH e o estado fica (retoma depois de renovar)', async () => {
      const { adapter, session } = setup({
        session: (call, nth) => (nth === 2 ? apiError(401, 'authorizationRequired') : acceptChunks(call)),
      });
      expect((await providerRejection(session.call(adapter))).kind).toBe('AUTH');
      expect(session.current).toMatchObject({ step: 'uploading' });
    });

    it('sessão que não avança: TRANSIENT em vez de laço infinito', async () => {
      const { adapter, session, routes } = setup({ session: () => ({ status: 308, text: '' }) });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'upload_unconfirmed' });
      expect(routes().filter((route) => route === ROUTE.session)).toHaveLength(3);
    });
  });

  describe('sessão morta → estado {} e erro', () => {
    it('404 na sessão com o arquivo incompleto: TRANSIENT (abre outra na próxima tentativa)', async () => {
      const { adapter, session } = setup(
        { session: () => ({ status: 404, text: 'Not Found' }) },
        { state: uploading() },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'upload_session_expired', httpStatus: 404 });
      expect(session.saved).toEqual([{}]);
    });

    it('404 depois de a última parte ter saído em chamada anterior: erro definitivo pedindo para conferir o canal', async () => {
      const { adapter, session } = setup(
        { session: () => ({ status: 404, text: 'Not Found' }) },
        { state: uploading({ finalChunkSentAt: '2026-12-02T14:56:00.000Z' }) },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'UNKNOWN', code: 'upload_result_unknown' });
      expect(error.message).toContain('antes de reenviar');
      expect(session.saved).toEqual([{}]);
    });

    it('404 em resposta à última parte enviada AGORA: o vídeo não foi criado, recomeça sozinho', async () => {
      const { adapter, session } = setup({
        session: (call, nth) => (nth === 3 ? { status: 404, text: '' } : acceptChunks(call)),
      });
      expect(await providerRejection(session.call(adapter))).toMatchObject({
        kind: 'TRANSIENT',
        code: 'upload_session_expired',
      });
      expect(session.current).toEqual({});
    });

    it('outros 4xx na sessão são definitivos', async () => {
      const { adapter, session } = setup(
        { session: () => apiError(400, 'invalidVideoMetadata') },
        { state: uploading() },
      );
      expect((await providerRejection(session.call(adapter))).kind).toBe('CONTENT');
      expect(session.saved).toEqual([{}]);
    });

    it.each([
      [{ uploadStatus: 'failed', failureReason: 'invalidFile' }, 'CONTENT', 'failed/invalidFile'],
      [{ uploadStatus: 'failed', failureReason: 'uploadAborted' }, 'TRANSIENT', 'failed/uploadAborted'],
      [{ uploadStatus: 'rejected', rejectionReason: 'duplicate' }, 'CONTENT', 'rejected/duplicate'],
      [{ uploadStatus: 'rejected', rejectionReason: 'length' }, 'CONTENT', 'rejected/length'],
      [
        { uploadStatus: 'rejected', rejectionReason: 'uploaderAccountSuspended' },
        'PERMISSION',
        'rejected/uploaderAccountSuspended',
      ],
      [{ uploadStatus: 'deleted' }, 'CONTENT', 'deleted'],
    ])('vídeo recusado depois do envio %j: %s', async (status, kind, code) => {
      const { adapter, session } = setup({ list: videoList(status) }, { state: processing() });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind, code });
      expect(session.saved).toEqual([{}]);
    });

    it('rejeição por duplicidade explica o motivo', async () => {
      const { adapter, session } = setup(
        { list: videoList({ uploadStatus: 'rejected', rejectionReason: 'duplicate' }) },
        { state: processing() },
      );
      expect((await providerRejection(session.call(adapter))).message).toBe(
        'O YouTube rejeitou o vídeo: ele é igual a outro já enviado neste canal.',
      );
    });
  });

  describe('processamento', () => {
    it('vídeo ainda não aparece na consulta logo depois do envio: espera; depois disso, foi removido', async () => {
      const soon = setup({ list: videoList(null) }, { state: processing('2026-12-02T14:59:30.000Z') });
      expect(await soon.session.call(soon.adapter)).toMatchObject({ status: 'pending' });

      const late = setup({ list: videoList(null) }, { state: processing('2026-12-02T14:50:00.000Z') });
      expect(await providerRejection(late.session.call(late.adapter))).toMatchObject({
        kind: 'CONTENT',
        code: 'deleted',
      });
      expect(late.session.saved).toEqual([{}]);
    });

    it('processamento que não termina em 30 minutos: o vídeo (que já está no canal) sai como publicado', async () => {
      const { adapter, session } = setup(
        { list: videoList({ uploadStatus: 'uploaded' }) },
        { state: processing('2026-12-02T14:29:00.000Z') },
      );
      expect(await session.call(adapter)).toMatchObject({ status: 'published', externalId: VIDEO_ID });
    });

    it('erro passageiro, de cota ou de token na consulta mantém o estado', async () => {
      const cases: [Reply, string][] = [
        [apiError(503, 'backendError'), 'TRANSIENT'],
        [apiError(403, 'quotaExceeded'), 'RATE_LIMIT'],
        [apiError(401, 'authorizationRequired'), 'AUTH'],
      ];
      for (const [list, kind] of cases) {
        const { adapter, session } = setup({ list }, { state: processing() });
        expect((await providerRejection(session.call(adapter))).kind).toBe(kind);
        expect(session.saved).toEqual([]);
      }
    });
  });

  it('classifica os erros da abertura da sessão, sem vazar o token', async () => {
    const cases: [Reply, Partial<ProviderError>][] = [
      [apiError(401, 'authorizationRequired'), { kind: 'AUTH' }],
      [apiError(403, 'quotaExceeded'), { kind: 'RATE_LIMIT' }],
      [apiError(400, 'uploadLimitExceeded'), { kind: 'RATE_LIMIT', retryAfterSeconds: 86400 }],
      [apiError(403, 'rateLimitExceeded'), { kind: 'TRANSIENT' }],
      [apiError(500, 'backendError'), { kind: 'TRANSIENT' }],
      [new ProviderError('TRANSIENT', 'tempo esgotado', { code: 'request_timeout' }), { kind: 'TRANSIENT' }],
      [apiError(403, 'insufficientPermissions'), { kind: 'PERMISSION' }],
      [apiError(403, 'forbiddenPrivacySetting'), { kind: 'PERMISSION' }],
      [apiError(401, 'youtubeSignupRequired'), { kind: 'PERMISSION' }],
      [apiError(400, 'invalidCategoryId'), { kind: 'CONTENT' }],
      [
        {
          status: 400,
          json: { error: { code: 400, message: `Bearer ${TEST_TOKEN}`, errors: [{ reason: 'motivoNovo' }] } },
        },
        { kind: 'UNKNOWN' },
      ],
    ];
    for (const [open, expected] of cases) {
      const { adapter, session } = setup({ open });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject(expected);
      if (error.code === 'quotaExceeded') expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(60);
      expect(secretsIn(error)).toEqual([]);
      expect(session.saved).toEqual([]);
    }
  });

  it('não envia o token para uma URI de sessão fora de googleapis.com', async () => {
    const { adapter, session, routes } = setup({
      open: {
        status: 200,
        text: '',
        headers: { location: 'https://googleapis.com.exemplo.net/upload?upload_id=1' },
      },
    });
    expect(await providerRejection(session.call(adapter))).toMatchObject({ code: 'unexpected_response' });
    expect(routes()).toEqual([ROUTE.open]);
    expect(session.saved).toEqual([]);
  });

  it('sinal abortado: antes, não chama a rede; no meio do envio, interrompe', async () => {
    const before = setup({});
    before.session.controller.abort();
    expect(await providerRejection(before.session.call(before.adapter))).toMatchObject({
      code: 'request_aborted',
    });
    expect(before.calls).toHaveLength(0);

    const during = setup({
      session: (call) => {
        during.session.controller.abort();
        return acceptChunks(call);
      },
    });
    const error = await providerRejection(during.session.call(during.adapter));
    expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'request_aborted' });
    expect(during.routes().filter((route) => route === ROUTE.session)).toHaveLength(1);
    expect(during.session.current).toMatchObject({ step: 'uploading' });
  });
});
