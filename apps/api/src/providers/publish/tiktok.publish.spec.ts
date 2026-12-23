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
  planTikTokChunks,
  TIKTOK_CHUNK_BYTES,
  TIKTOK_PUBLISH_ADAPTER,
  tikTokChunkRange,
  TikTokPublishAdapter,
} from './tiktok.publish.js';

const PUBLISH_ID = 'v_inbox_file~v2.7300000000000000001';
const UPLOAD_URL = 'https://open-upload.tiktokapis.com/video/?upload_id=67890&upload_token=segredo-do-envio';
/** Maior que 2^53: `JSON.parse` arredondaria. */
const POST_ID = '7412345678901234567';
const SHARE_URL = 'https://www.tiktok.com/@padaria/video/7412345678901234567';
const CHUNK = 1000;
const SIZE = 2500;

const ROUTE = {
  init: 'POST /v2/post/publish/inbox/video/init/',
  status: 'POST /v2/post/publish/status/fetch/',
  upload: 'PUT /video/',
  query: 'POST /v2/video/query/',
  list: 'POST /v2/video/list/',
};

type Reply = FakeReply | Error;
const ok = (data: Record<string, unknown>): FakeReply => ({
  json: { data, error: { code: 'ok', message: '', log_id: 'L1' } },
});
const apiError = (code: string, status = 400, headers?: Record<string, string>): FakeReply => ({
  status,
  json: { data: {}, error: { code, message: 'Mensagem da rede', log_id: 'L2' } },
  ...(headers ? { headers } : {}),
});

/** Opções antigas (do Direct Post) gravadas em entregas: são ignoradas. */
const OLD_OPTIONS = { privacyLevel: 'PUBLIC_TO_EVERYONE', allowComment: true };

interface Script {
  init?: Reply;
  status?: Reply | (() => Reply);
  upload?: (call: NetCall, nth: number) => Reply;
  query?: Reply;
  list?: Reply;
}

function setup(
  script: Script,
  extra: {
    state?: Record<string, unknown> | null;
    options?: Record<string, unknown>;
    media?: ReturnType<typeof fakeMedia>;
    now?: () => Date;
  } = {},
) {
  let uploads = 0;
  const network = fakeNetwork((call) => {
    switch (call.route) {
      case ROUTE.init:
        return script.init ?? ok({ publish_id: PUBLISH_ID, upload_url: UPLOAD_URL });
      case ROUTE.status:
        return typeof script.status === 'function' ? script.status() : script.status;
      case ROUTE.upload:
        uploads += 1;
        return script.upload?.(call, uploads);
      case ROUTE.query:
        return script.query;
      case ROUTE.list:
        return script.list;
      default:
        return undefined;
    }
  });
  const adapter = new TikTokPublishAdapter({
    http: network.http,
    chunkBytes: CHUNK,
    now: extra.now ?? (() => new Date('2026-12-02T15:00:00.000Z')),
  });
  const session = new PublishSession({
    destination: 'TIKTOK_VIDEO',
    credentials: { profileExternalId: 'open-id-1' },
    media: extra.media ?? fakeMedia({ sizeBytes: SIZE }),
    text: { title: null, body: 'Legenda do vídeo #octopus @mencao' },
    options: extra.options ?? {},
    state: extra.state ?? null,
  });
  return { adapter, session, ...network };
}

const stateAt = (step: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  adapter: TIKTOK_PUBLISH_ADAPTER,
  step,
  publishId: PUBLISH_ID,
  uploadUrl: UPLOAD_URL,
  videoSize: SIZE,
  chunkSize: CHUNK,
  totalChunks: 2,
  startedAt: '2026-12-02T14:55:00.000Z',
  ...extra,
});

/** Responde às partes como o TikTok: 206 enquanto falta, 201 na última. */
const acceptChunks = (call: NetCall): Reply => {
  const end = Number(/-(\d+)\//.exec(call.headers.get('content-range') ?? '')?.[1]);
  return end === SIZE - 1 ? { status: 201, text: '' } : { status: 206, text: '' };
};

describe('divisão em partes do TikTok', () => {
  const MB = 1000 * 1000;

  it('usa partes de 10 MB, dentro da faixa de 5 a 64 MB', () => {
    expect(TIKTOK_CHUNK_BYTES).toBe(10 * MB);
    expect(TIKTOK_CHUNK_BYTES).toBeGreaterThanOrEqual(5 * 1024 * 1024);
    expect(TIKTOK_CHUNK_BYTES).toBeLessThanOrEqual(64 * MB);
  });

  it.each([
    ['menor que 5 MB vai inteiro', 4 * MB, { chunkSize: 4 * MB, totalChunks: 1 }],
    ['exatamente 5 MB vai inteiro', 5 * MB, { chunkSize: 5 * MB, totalChunks: 1 }],
    ['pouco menos de duas partes vai inteiro', 20 * MB - 1, { chunkSize: 20 * MB - 1, totalChunks: 1 }],
    ['duas partes exatas', 20 * MB, { chunkSize: 10 * MB, totalChunks: 2 }],
    ['sobra entra na última parte', 64 * MB + 123, { chunkSize: 10 * MB, totalChunks: 6 }],
    ['4 GB (teto da rede)', 4000 * MB, { chunkSize: 10 * MB, totalChunks: 400 }],
  ])('%s', (_name, size, expected) => {
    const plan = planTikTokChunks(size);
    expect(plan).toEqual(expected);
    // total_chunk_count = floor(video_size / chunk_size), entre 1 e 1000.
    expect(plan.totalChunks).toBe(Math.floor(size / plan.chunkSize));
    expect(plan.totalChunks).toBeLessThanOrEqual(1000);

    // As partes cobrem o arquivo inteiro, em ordem, sem buraco; só a última passa de chunk_size (até 128 MB).
    let next = 0;
    for (let index = 0; index < plan.totalChunks; index += 1) {
      const { start, end } = tikTokChunkRange(plan, size, index);
      expect(start).toBe(next);
      const length = end - start + 1;
      if (index < plan.totalChunks - 1) expect(length).toBe(plan.chunkSize);
      else expect(length).toBeLessThan(plan.totalChunks === 1 ? 64 * MB : 128 * MB);
      if (plan.totalChunks > 1) expect(length).toBeGreaterThanOrEqual(5 * 1024 * 1024);
      next = end + 1;
    }
    expect(next).toBe(size);
  });
});

describe('TikTokPublishAdapter', () => {
  it('caminho feliz: inicia na caixa de entrada sem post_info, envia as partes e termina como rascunho', async () => {
    let post: Record<string, unknown> = { status: 'PROCESSING_UPLOAD', uploaded_bytes: SIZE };
    const markerAtChunk: unknown[] = [];
    const { adapter, session, calls, routes } = setup(
      {
        upload: (call) => {
          markerAtChunk.push(session.current?.['finalChunkSentAt'] ?? null);
          return acceptChunks(call);
        },
        status: () => ok(post),
      },
      { options: OLD_OPTIONS },
    );

    // 1ª chamada: início e envio completo, sem consulta de criador.
    expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 10 });
    expect(routes()).toEqual([ROUTE.init, ROUTE.upload, ROUTE.upload]);

    const init = calls[0]!;
    expect(init.url.toString()).toBe('https://open.tiktokapis.com/v2/post/publish/inbox/video/init/');
    expect(init.headers.get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
    expect(init.headers.get('content-type')).toBe('application/json; charset=UTF-8');
    // Só `source_info`: sem post_info (legenda, privacidade e interações são escolhidas no aplicativo).
    expect(init.json).toEqual({
      // 2500 bytes em partes de 1000: floor(2500 / 1000) = 2 partes, a última com a sobra.
      source_info: { source: 'FILE_UPLOAD', video_size: SIZE, chunk_size: CHUNK, total_chunk_count: 2 },
    });

    const [first, last] = [calls[1]!, calls[2]!];
    expect(first.url.toString()).toBe(UPLOAD_URL);
    expect(first.headers.get('content-range')).toBe(`bytes 0-999/${SIZE}`);
    expect(first.headers.get('content-type')).toBe('video/mp4');
    expect(first.bytes?.equals(fakeBytes(0, 999))).toBe(true);
    expect(last.headers.get('content-range')).toBe(`bytes 1000-2499/${SIZE}`);
    expect(last.bytes?.equals(fakeBytes(1000, 2499))).toBe(true);
    // O token da conta não vai para o endereço de envio.
    expect(first.headers.get('authorization')).toBeNull();
    // Uma parte de cada vez na memória.
    expect(session.media.ranges).toEqual([
      { start: 0, end: 999 },
      { start: 1000, end: 2499 },
    ]);
    // A marca da última parte é gravada ANTES de ela sair (é ela que dispara a entrega do rascunho).
    expect(markerAtChunk[0]).toBeNull();
    expect(markerAtChunk[1]).toEqual(expect.any(String));
    expect(session.steps).toEqual(['uploading', 'uploading', 'processing']);
    expect(JSON.stringify(session.saved)).not.toContain(TEST_TOKEN);
    expect(session.current).not.toHaveProperty('privacyLevel');

    // 2ª: o TikTok ainda processa.
    expect(await session.call(adapter)).toMatchObject({ status: 'pending', checkAfterSeconds: 30 });
    expect(calls[3]!.json).toEqual({ publish_id: PUBLISH_ID });

    // 3ª: notificação enviada à caixa de entrada → rascunho entregue, com o publish_id.
    post = { status: 'SEND_TO_USER_INBOX' };
    const draft = { status: 'draft_sent', externalId: PUBLISH_ID };
    expect(await session.call(adapter)).toEqual(draft);

    // Chamado de novo, devolve o mesmo rascunho sem enviar nada.
    expect(await session.call(adapter)).toEqual(draft);
    expect(routes().filter((route) => route === ROUTE.upload || route === ROUTE.init)).toHaveLength(3);
  });

  it('PUBLISH_COMPLETE na conferência: com id público vira post; sem ele, rascunho', async () => {
    const withId = setup(
      {
        status: {
          text: `{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${POST_ID}]},"error":{"code":"ok"}}`,
        },
        query: ok({ videos: [{ id: POST_ID, share_url: SHARE_URL }] }),
      },
      { state: stateAt('processing') },
    );
    expect(await withId.session.call(withId.adapter)).toEqual({
      status: 'published',
      externalId: POST_ID,
      permalink: SHARE_URL,
    });
    const query = withId.calls.at(-1)!;
    expect(query.route).toBe(ROUTE.query);
    expect(query.url.searchParams.get('fields')).toBe('id,share_url');
    expect(query.json).toEqual({ filters: { video_ids: [POST_ID] } });

    const withoutId = setup({ status: ok({ status: 'PUBLISH_COMPLETE' }) }, { state: stateAt('processing') });
    expect(await withoutId.session.call(withoutId.adapter)).toEqual({
      status: 'draft_sent',
      externalId: PUBLISH_ID,
    });
    expect(withoutId.routes()).toEqual([ROUTE.status]);
  });

  describe('recusas no início do envio', () => {
    it('conta sem video.upload (scope_not_authorized): AUTH scope_missing pedindo reconexão', async () => {
      const { adapter, session, routes } = setup({ init: apiError('scope_not_authorized', 401) });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'AUTH', code: 'scope_missing', httpStatus: 401 });
      expect(error.message).toBe('Reconecte a conta do TikTok para autorizar o envio de rascunhos.');
      expect(routes()).toEqual([ROUTE.init]);
      expect(session.saved).toEqual([]);
    });

    it('5 rascunhos pendentes (spam_risk_too_many_pending_share): RATE_LIMIT de 24 h, em pt-BR', async () => {
      const { adapter, session } = setup({ init: apiError('spam_risk_too_many_pending_share', 403) });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({
        kind: 'RATE_LIMIT',
        code: 'spam_risk_too_many_pending_share',
        retryAfterSeconds: 86_400,
      });
      expect(error.message).toContain('A conta já tem 5 rascunhos pendentes no TikTok');
      expect(session.saved).toEqual([]);
    });
  });

  describe('retomada do envio', () => {
    it('continua da parte que a rede informa (uploaded_bytes)', async () => {
      const { adapter, session, calls, routes } = setup(
        { status: ok({ status: 'PROCESSING_UPLOAD', uploaded_bytes: 1000 }), upload: acceptChunks },
        { state: stateAt('uploading') },
      );
      expect((await session.call(adapter)).status).toBe('pending');
      expect(routes()).toEqual([ROUTE.status, ROUTE.upload]);
      expect(calls[1]!.headers.get('content-range')).toBe(`bytes 1000-2499/${SIZE}`);
      expect(session.current).toMatchObject({ step: 'processing' });
    });

    it('arquivo já completo na rede (resposta da última parte perdida): não envia nada de novo', async () => {
      const { adapter, session, routes } = setup(
        { status: ok({ status: 'PROCESSING_UPLOAD', uploaded_bytes: SIZE }) },
        { state: stateAt('uploading', { finalChunkSentAt: '2026-12-02T14:56:00.000Z' }) },
      );
      expect(await session.call(adapter)).toMatchObject({ status: 'pending' });
      expect(routes()).toEqual([ROUTE.status]);
      expect(session.current).toMatchObject({ step: 'processing' });
    });

    it('rascunho já entregue (resposta perdida): devolve o rascunho sem enviar de novo', async () => {
      const { adapter, session, routes } = setup(
        { status: ok({ status: 'SEND_TO_USER_INBOX' }) },
        { state: stateAt('uploading', { finalChunkSentAt: '2026-12-02T14:56:00.000Z' }) },
      );
      expect(await session.call(adapter)).toEqual({ status: 'draft_sent', externalId: PUBLISH_ID });
      expect(routes()).toEqual([ROUTE.status]);
    });

    it('post já publicado (resposta perdida): devolve o post sem enviar de novo', async () => {
      const { adapter, session, routes } = setup(
        {
          status: {
            text: `{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${POST_ID}]},"error":{"code":"ok"}}`,
          },
          query: apiError('scope_not_authorized', 401),
        },
        { state: stateAt('uploading', { finalChunkSentAt: '2026-12-02T14:56:00.000Z' }) },
      );
      // Sem permissão para consultar o link, o post sai sem ele.
      expect(await session.call(adapter)).toEqual({
        status: 'published',
        externalId: POST_ID,
        permalink: null,
      });
      expect(routes()).toEqual([ROUTE.status, ROUTE.query]);
    });

    it('416: realinha pelo ponto informado no Content-Range da resposta', async () => {
      const { adapter, session, calls } = setup(
        {
          status: ok({ status: 'PROCESSING_UPLOAD' }), // sem uploaded_bytes: começa da primeira parte
          upload: (call, nth) =>
            nth === 1
              ? { status: 416, text: '', headers: { 'content-range': `bytes 0-999/${SIZE}` } }
              : acceptChunks(call),
        },
        { state: stateAt('uploading') },
      );
      expect((await session.call(adapter)).status).toBe('pending');
      expect(calls.map((call) => call.headers.get('content-range'))).toEqual([
        null,
        `bytes 0-999/${SIZE}`,
        `bytes 1000-2499/${SIZE}`,
      ]);
    });

    it('5xx em uma parte: TRANSIENT e o estado fica para retomar', async () => {
      const { adapter, session } = setup({ upload: () => ({ status: 503, text: '' }) });
      expect((await providerRejection(session.call(adapter))).kind).toBe('TRANSIENT');
      expect(session.current).toMatchObject({ step: 'uploading', publishId: PUBLISH_ID });
    });
  });

  describe('envio morto → estado {} e erro', () => {
    it('endereço de envio vencido (403) com o arquivo incompleto: TRANSIENT (recomeça sozinho)', async () => {
      const { adapter, session, routes } = setup(
        {
          status: ok({ status: 'PROCESSING_UPLOAD', uploaded_bytes: 0 }),
          upload: () => ({ status: 403, text: '' }),
        },
        { state: stateAt('uploading') },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'upload_url_expired', httpStatus: 403 });
      expect(routes()).toEqual([ROUTE.status, ROUTE.upload, ROUTE.status]);
      expect(session.current).toEqual({});
    });

    it('endereço de envio sumiu (404) mas o post já está a caminho: NÃO recomeça', async () => {
      // A última parte saiu em uma chamada anterior e a rede não informa quanto recebeu.
      const { adapter, session } = setup(
        { status: ok({ status: 'PROCESSING_UPLOAD' }), upload: () => ({ status: 404, text: '' }) },
        { state: stateAt('uploading', { finalChunkSentAt: '2026-12-02T14:56:00.000Z' }) },
      );
      expect(await session.call(adapter)).toMatchObject({ status: 'pending' });
      expect(session.current).toMatchObject({ step: 'processing', publishId: PUBLISH_ID });
    });

    it.each([
      ['file_format_check_failed', 'CONTENT'],
      ['duration_check_failed', 'CONTENT'],
      ['spam_risk_text', 'CONTENT'],
      ['internal', 'TRANSIENT'],
      ['auth_removed', 'PERMISSION'],
      ['spam_risk_too_many_posts', 'RATE_LIMIT'],
      ['spam_risk_too_many_pending_share', 'RATE_LIMIT'],
      ['motivo_novo', 'UNKNOWN'],
    ])('FAILED com fail_reason=%s: %s', async (failReason, kind) => {
      const { adapter, session } = setup(
        { status: ok({ status: 'FAILED', fail_reason: failReason }) },
        { state: stateAt('processing') },
      );
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject({ kind, code: failReason });
      expect(session.saved).toEqual([{}]);
    });

    it('publish_id que a rede não reconhece mais: recomeça se nada foi publicado; avisa se pode ter sido', async () => {
      const before = setup({ status: apiError('invalid_publish_id') }, { state: stateAt('uploading') });
      expect(await providerRejection(before.session.call(before.adapter))).toMatchObject({
        kind: 'TRANSIENT',
      });
      expect(before.session.saved).toEqual([{}]);

      const after = setup({ status: apiError('invalid_publish_id') }, { state: stateAt('processing') });
      const error = await providerRejection(after.session.call(after.adapter));
      expect(error.kind).toBe('UNKNOWN');
      expect(error.message).toContain('antes de reenviar');
      expect(after.session.saved).toEqual([{}]);
    });
  });

  describe('checkDraft (acompanhamento do rascunho)', () => {
    const check = (script: Script) => {
      const { adapter, session, calls, routes } = setup(script);
      return {
        run: () => adapter.checkDraft({ credentials: session.input.credentials, externalId: PUBLISH_ID }),
        calls,
        routes,
      };
    };

    it('ainda na caixa de entrada (ou concluído sem id público): draft', async () => {
      for (const status of ['SEND_TO_USER_INBOX', 'PROCESSING_UPLOAD', 'PUBLISH_COMPLETE']) {
        const { run, calls } = check({ status: ok({ status }) });
        expect(await run()).toEqual({ status: 'draft' });
        expect(calls[0]!.route).toBe(ROUTE.status);
        expect(calls[0]!.json).toEqual({ publish_id: PUBLISH_ID });
        expect(calls[0]!.headers.get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
      }
    });

    it('virou post público: id exato (lido do texto) e link', async () => {
      const { run, routes } = check({
        status: {
          text: `{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${POST_ID}, 1]},"error":{"code":"ok"}}`,
        },
        query: ok({ videos: [{ id: POST_ID, share_url: SHARE_URL }] }),
      });
      expect(await run()).toEqual({ status: 'published', externalId: POST_ID, permalink: SHARE_URL });
      expect(routes()).toEqual([ROUTE.status, ROUTE.query]);
    });

    it('FAILED: devolve o motivo em pt-BR (sem lançar)', async () => {
      const { run } = check({ status: ok({ status: 'FAILED', fail_reason: 'publish_cancelled' }) });
      expect(await run()).toEqual({
        status: 'failed',
        code: 'publish_cancelled',
        message: expect.stringContaining('cancelada') as string,
      });
    });

    it('erros da consulta seguem a classificação (scope_not_authorized = PERMISSION)', async () => {
      const cases: [Reply, Partial<ProviderError>][] = [
        [apiError('scope_not_authorized', 401), { kind: 'PERMISSION' }],
        [apiError('access_token_invalid', 401), { kind: 'AUTH' }],
        [apiError('rate_limit_exceeded', 429), { kind: 'RATE_LIMIT' }],
      ];
      for (const [status, expected] of cases) {
        const { run } = check({ status });
        expect(await providerRejection(run())).toMatchObject(expected);
      }
    });
  });

  describe('identificação do post do rascunho (inspectDraft, listRecentPosts, fetchPostLink)', () => {
    it('inspectDraft: PUBLISH_COMPLETE sem id = concluído, ainda sem identificação', async () => {
      const done = setup({ status: ok({ status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [] }) });
      expect(
        await done.adapter.inspectDraft({ credentials: done.session.input.credentials, externalId: PUBLISH_ID }),
      ).toEqual({ status: 'draft', completed: true });

      const inbox = setup({ status: ok({ status: 'SEND_TO_USER_INBOX' }) });
      expect(
        await inbox.adapter.inspectDraft({
          credentials: inbox.session.input.credentials,
          externalId: PUBLISH_ID,
        }),
      ).toEqual({ status: 'draft', completed: false });
    });

    it('inspectDraft: com o id público devolve o post e o link', async () => {
      const { adapter, session } = setup({
        status: {
          text: `{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${POST_ID}]},"error":{"code":"ok"}}`,
        },
        query: ok({ videos: [{ id: POST_ID, share_url: SHARE_URL }] }),
      });
      expect(
        await adapter.inspectDraft({ credentials: session.input.credentials, externalId: PUBLISH_ID }),
      ).toEqual({ status: 'published', externalId: POST_ID, permalink: SHARE_URL });
    });

    it('listRecentPosts: lê id, data (segundos), link e duração; ignora itens sem id ou data', async () => {
      const { adapter, session, calls } = setup({
        list: ok({
          videos: [
            { id: POST_ID, create_time: 1796223600, share_url: SHARE_URL, duration: 31 },
            { id: '7400000000000000001', create_time: 1796220000, share_url: 'javascript:alert(1)' },
            { id: '', create_time: 1796220000 },
            { id: '7400000000000000002' },
          ],
          cursor: 0,
          has_more: false,
        }),
      });
      const posts = await adapter.listRecentPosts({
        credentials: session.input.credentials,
        draftExternalId: PUBLISH_ID,
      });
      expect(posts).toEqual([
        { id: POST_ID, createdAt: new Date(1796223600_000), permalink: SHARE_URL, durationSeconds: 31 },
        {
          id: '7400000000000000001',
          createdAt: new Date(1796220000_000),
          // Só https vira link.
          permalink: null,
          durationSeconds: null,
        },
      ]);
      const [call] = calls;
      expect(call!.route).toBe(ROUTE.list);
      expect(call!.url.searchParams.get('fields')).toBe('id,create_time,share_url,duration');
      expect(call!.json).toEqual({ max_count: 20 });
      expect(call!.headers.get('authorization')).toBe(`Bearer ${TEST_TOKEN}`);
    });

    it('listRecentPosts: sem o escopo `video.list` sai como PERMISSION', async () => {
      const { adapter, session } = setup({ list: apiError('scope_not_authorized', 401) });
      const error = await providerRejection(
        adapter.listRecentPosts({ credentials: session.input.credentials, draftExternalId: PUBLISH_ID }),
      );
      expect(error.kind).toBe('PERMISSION');
      expect(secretsIn(error)).toEqual([]);
    });

    it('fetchPostLink: devolve o `share_url`; erro da rede vira null', async () => {
      const found = setup({ query: ok({ videos: [{ id: POST_ID, share_url: SHARE_URL }] }) });
      expect(
        await found.adapter.fetchPostLink({ credentials: found.session.input.credentials, postId: POST_ID }),
      ).toBe(SHARE_URL);
      const failed = setup({ query: apiError('internal_error', 500) });
      expect(
        await failed.adapter.fetchPostLink({ credentials: failed.session.input.credentials, postId: POST_ID }),
      ).toBeNull();
    });
  });

  it('classifica os erros do início do post, sem vazar o token', async () => {
    const cases: [Reply, Partial<ProviderError>][] = [
      [apiError('access_token_invalid', 401), { kind: 'AUTH', code: 'access_token_invalid' }],
      [apiError('scope_not_authorized', 401), { kind: 'AUTH', code: 'scope_missing' }],
      [
        apiError('rate_limit_exceeded', 429, { 'retry-after': '17' }),
        { kind: 'RATE_LIMIT', retryAfterSeconds: 17 },
      ],
      [apiError('spam_risk_too_many_posts', 403), { kind: 'RATE_LIMIT', retryAfterSeconds: 86400 }],
      [apiError('reached_active_user_cap', 403), { kind: 'RATE_LIMIT', retryAfterSeconds: 86400 }],
      [apiError('internal_error', 500), { kind: 'TRANSIENT' }],
      [new ProviderError('TRANSIENT', 'tempo esgotado', { code: 'request_timeout' }), { kind: 'TRANSIENT' }],
      [apiError('unaudited_client_can_only_post_to_private_accounts', 403), { kind: 'CONTENT' }],
      [apiError('spam_risk_user_banned_from_posting', 403), { kind: 'PERMISSION' }],
      [
        {
          status: 400,
          json: { error: { code: 'codigo_novo', message: `Bearer ${TEST_TOKEN}`, log_id: 'L9' } },
        },
        { kind: 'UNKNOWN' },
      ],
    ];
    for (const [init, expected] of cases) {
      const { adapter, session } = setup({ init });
      const error = await providerRejection(session.call(adapter));
      expect(error).toMatchObject(expected);
      expect(secretsIn(error)).toEqual([]);
      expect(session.saved).toEqual([]);
    }
  });

  it('não envia o vídeo para um endereço de envio sem https', async () => {
    const { adapter, session, routes } = setup({
      init: ok({
        publish_id: PUBLISH_ID,
        upload_url: 'http://open-upload.tiktokapis.com/video/?upload_id=1',
      }),
    });
    expect(await providerRejection(session.call(adapter))).toMatchObject({ code: 'unexpected_response' });
    expect(routes()).toEqual([ROUTE.init]);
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
      upload: () => {
        during.session.controller.abort();
        return { status: 206, text: '' };
      },
    });
    const error = await providerRejection(during.session.call(during.adapter));
    expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'request_aborted' });
    // A segunda parte não saiu.
    expect(during.routes().filter((route) => route === ROUTE.upload)).toHaveLength(1);
    expect(during.session.current).toMatchObject({ step: 'uploading' });
  });
});
