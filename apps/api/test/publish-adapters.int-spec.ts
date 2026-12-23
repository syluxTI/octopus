import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ProviderHttpClient } from '../src/providers/http/provider-http.js';
import {
  FACEBOOK_PUBLISH_ADAPTER,
  FacebookPublishAdapter,
} from '../src/providers/publish/facebook.publish.js';
import {
  INSTAGRAM_PUBLISH_ADAPTER,
  InstagramPublishAdapter,
} from '../src/providers/publish/instagram.publish.js';
import {
  fakeBytes,
  fakeMedia,
  PublishSession,
  secretsIn,
  TEST_TOKEN,
} from '../src/providers/publish/testing/publish-harness.js';
import { TikTokPublishAdapter } from '../src/providers/publish/tiktok.publish.js';
import {
  YOUTUBE_CHUNK_UNIT_BYTES,
  YOUTUBE_PUBLISH_ADAPTER,
  YouTubePublishAdapter,
} from '../src/providers/publish/youtube.publish.js';
import { providerRejection, quietProviderLogs } from '../src/providers/testing/fake-fetch.js';

/**
 * Os adaptadores REAIS com o `fetch` DE VERDADE do Node contra um servidor HTTP local (porta alta aleatória, encerrado
 * no fim): confere o que vai pelo fio e que o `fetch` falso dos testes de unidade não enxerga — `Content-Length` sem
 * `Transfer-Encoding: chunked`, `Content-Range`, os bytes de cada parte, o corpo em fluxo, a conexão que cai no meio
 * do envio e o cancelamento. Nada sai para a internet.
 */
interface Received {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingHttpHeaders;
  body: Buffer;
  /** "POST /v27.0/123/media" */
  route: string;
}
interface Reply {
  status?: number;
  json?: unknown;
  /** Corpo bruto (tem prioridade sobre `json`). */
  text?: string;
  headers?: Record<string, string>;
  /** Não responde: a requisição fica pendurada até o cliente desistir. */
  hang?: boolean;
}

const MB = 1024 * 1024;

describe('adaptadores de publicação com fetch real (servidor local)', () => {
  let server: Server;
  let base: string;
  let received: Received[];
  let respond: (request: Received, nth: number) => Reply;
  /** Chamado quando a requisição chega (antes do corpo); devolve true se assumiu a conexão. */
  let intercept: (request: IncomingMessage) => boolean;
  let onRequest: (request: Received) => void;

  const http = new ProviderHttpClient();
  const routes = (): string[] => received.map((request) => request.route);
  const trusted = (url: URL): boolean => url.origin === base;

  beforeAll(async () => {
    quietProviderLogs();
    server = createServer((request: IncomingMessage, response: ServerResponse) => {
      if (intercept(request)) return;
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const url = new URL(request.url ?? '/', base);
        const item: Received = {
          method: request.method ?? 'GET',
          path: url.pathname,
          query: url.searchParams,
          headers: request.headers,
          body: Buffer.concat(chunks),
          route: `${request.method} ${url.pathname}`,
        };
        const nth = received.push(item);
        onRequest(item);
        const reply = respond(item, nth);
        if (reply.hang) return;
        const text = reply.text ?? (reply.json === undefined ? '' : JSON.stringify(reply.json));
        response.writeHead(reply.status ?? 200, { 'content-type': 'application/json', ...reply.headers });
        response.end(text);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  beforeEach(() => {
    received = [];
    respond = (request) => ({ status: 500, text: `rota inesperada no teste: ${request.route}` });
    intercept = () => false;
    onRequest = () => undefined;
  });

  describe('Facebook Reels', () => {
    const PAGE_ID = '100200300';
    const VIDEO_ID = '900800700';
    const SIZE = 3 * MB + 123;
    const REELS = `POST /v27.0/${PAGE_ID}/video_reels`;
    const UPLOAD = `POST /video-upload/v27.0/${VIDEO_ID}`;
    const STATUS = `GET /v27.0/${VIDEO_ID}`;

    const adapter = (): FacebookPublishAdapter =>
      new FacebookPublishAdapter({
        graphVersion: 'v27.0',
        http,
        graphBaseUrl: base,
        isTrustedUploadUrl: trusted,
      });
    const session = (state: Record<string, unknown> | null = null): PublishSession =>
      new PublishSession({
        destination: 'FACEBOOK_REELS',
        credentials: { profileExternalId: PAGE_ID },
        media: fakeMedia({ sizeBytes: SIZE }),
        text: { title: null, body: 'Descrição do Reel' },
        state,
      });

    it('envia o arquivo inteiro em fluxo, com Content-Length e sem "chunked"', async () => {
      let published = false;
      respond = (request) => {
        if (request.route === REELS) {
          const body = JSON.parse(request.body.toString('utf8')) as { upload_phase: string };
          if (body.upload_phase === 'start') {
            return { json: { video_id: VIDEO_ID, upload_url: `${base}/video-upload/v27.0/${VIDEO_ID}` } };
          }
          published = true;
          return { json: { success: true } };
        }
        if (request.route === UPLOAD) return { json: { success: true } };
        if (request.route === STATUS) {
          return {
            json: {
              status: {
                video_status: published ? 'ready' : 'processing',
                uploading_phase: { status: 'complete' },
                processing_phase: { status: 'complete' },
                publishing_phase: { status: 'complete', publish_status: 'published' },
              },
            },
          };
        }
        return { status: 500 };
      };

      const delivery = session();
      expect(await delivery.call(adapter())).toMatchObject({ status: 'pending' });
      expect(routes()).toEqual([REELS, UPLOAD, REELS]);

      const upload = received[1]!;
      expect(upload.headers['content-length']).toBe(String(SIZE));
      expect(upload.headers['transfer-encoding']).toBeUndefined();
      expect(upload.headers['authorization']).toBe(`OAuth ${TEST_TOKEN}`);
      expect(upload.headers['offset']).toBe('0');
      expect(upload.headers['file_size']).toBe(String(SIZE));
      expect(upload.headers['content-type']).toBe('application/octet-stream');
      expect(upload.body.equals(fakeBytes(0, SIZE - 1))).toBe(true);
      // Um único pedido de leitura, do começo ao fim (o arquivo passa em fluxo, não em um Buffer).
      expect(delivery.media.ranges).toEqual([{ start: 0, end: SIZE - 1 }]);

      expect(JSON.parse(received[2]!.body.toString('utf8'))).toMatchObject({
        upload_phase: 'finish',
        video_id: VIDEO_ID,
        video_state: 'PUBLISHED',
        description: 'Descrição do Reel',
      });
      // O token vai no corpo ou no cabeçalho, nunca na URL.
      for (const request of received)
        expect(`${request.path}?${request.query.toString()}`).not.toContain(TEST_TOKEN);

      // O servidor local não devolve `permalink_url`: vale o endereço canônico do Reel.
      expect(await delivery.call(adapter())).toEqual({
        status: 'published',
        externalId: VIDEO_ID,
        permalink: `https://www.facebook.com/reel/${VIDEO_ID}`,
      });
    });

    it('vídeo com mais de 90 s: vídeo comum da Página, em partes multipart, com o link da API', async () => {
      const VIDEOS = `POST /v27.0/${PAGE_ID}/videos`;
      const PART = MB;
      let ready = false;
      respond = (request) => {
        if (request.route === VIDEOS) {
          const type = request.headers['content-type'] ?? '';
          if (type.startsWith('multipart/form-data')) {
            const text = request.body.toString('latin1');
            const start = Number(/name="start_offset"\r\n\r\n(\d+)/.exec(text)?.[1]);
            const next = Math.min(SIZE, start + PART);
            return { json: { start_offset: String(next), end_offset: String(Math.min(SIZE, next + PART)) } };
          }
          const form = new URLSearchParams(request.body.toString('utf8'));
          if (form.get('upload_phase') === 'start') {
            return {
              json: { video_id: VIDEO_ID, upload_session_id: 'sessao-1', start_offset: '0', end_offset: String(PART) },
            };
          }
          ready = true;
          return { json: { success: true } };
        }
        if (request.route === STATUS) {
          return request.query.get('fields') === 'permalink_url'
            ? { json: { permalink_url: `/pagina/videos/${VIDEO_ID}/`, id: VIDEO_ID } }
            : { json: { status: { video_status: ready ? 'ready' : 'processing' } } };
        }
        return { status: 500 };
      };

      const delivery = new PublishSession({
        destination: 'FACEBOOK_REELS',
        credentials: { profileExternalId: PAGE_ID },
        media: fakeMedia({ sizeBytes: SIZE, durationMs: 5 * 60_000 }),
        text: { title: null, body: 'Descrição do vídeo longo' },
      });
      expect(await delivery.call(adapter())).toMatchObject({ status: 'pending' });
      // início + 4 partes (3 MB e a sobra) + conclusão
      expect(routes()).toEqual([VIDEOS, VIDEOS, VIDEOS, VIDEOS, VIDEOS, VIDEOS]);

      const parts = received.slice(1, 5);
      let offset = 0;
      for (const part of parts) {
        expect(part.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
        const text = part.body.toString('latin1');
        expect(text).toContain('name="upload_phase"\r\n\r\ntransfer');
        expect(text).toContain('name="upload_session_id"\r\n\r\nsessao-1');
        expect(text).toContain(`name="start_offset"\r\n\r\n${offset}`);
        expect(text).toContain('name="video_file_chunk"; filename="video.mp4"');
        const end = Math.min(SIZE, offset + PART) - 1;
        // Os bytes exatos da parte estão dentro do corpo multipart.
        expect(part.body.includes(fakeBytes(offset, end))).toBe(true);
        offset = end + 1;
      }
      expect(offset).toBe(SIZE);
      const finish = new URLSearchParams(received[5]!.body.toString('utf8'));
      expect(Object.fromEntries(finish)).toMatchObject({
        upload_phase: 'finish',
        upload_session_id: 'sessao-1',
        description: 'Descrição do vídeo longo',
      });
      for (const request of received)
        expect(`${request.path}?${request.query.toString()}`).not.toContain(TEST_TOKEN);

      expect(await delivery.call(adapter())).toEqual({
        status: 'published',
        externalId: VIDEO_ID,
        permalink: `https://www.facebook.com/pagina/videos/${VIDEO_ID}/`,
      });
    });

    it('conexão cai no meio do envio: falha temporária e a retomada continua do ponto que a rede informa', async () => {
      const RECEIVED_BEFORE_DROP = MB;
      let dropped = false;
      intercept = (request) => {
        if (dropped || !request.url?.startsWith('/video-upload/')) return false;
        dropped = true;
        let total = 0;
        request.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total >= RECEIVED_BEFORE_DROP) request.socket.destroy();
        });
        request.on('error', () => undefined);
        return true;
      };
      respond = (request) => {
        if (request.route === REELS) {
          const body = JSON.parse(request.body.toString('utf8')) as { upload_phase: string };
          return body.upload_phase === 'start'
            ? { json: { video_id: VIDEO_ID, upload_url: `${base}/video-upload/v27.0/${VIDEO_ID}` } }
            : { json: { success: true } };
        }
        if (request.route === UPLOAD) return { json: { success: true } };
        if (request.route === STATUS) {
          return {
            json: {
              status: {
                video_status: 'upload_in_progress',
                uploading_phase: { status: 'in_progress', bytes_transfered: RECEIVED_BEFORE_DROP },
                processing_phase: { status: 'not_started' },
                publishing_phase: { status: 'not_started' },
              },
            },
          };
        }
        return { status: 500 };
      };

      const delivery = session();
      const error = await providerRejection(delivery.call(adapter()));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'network_error' });
      expect(secretsIn(error)).toEqual([]);
      expect(delivery.current).toMatchObject({ adapter: FACEBOOK_PUBLISH_ADAPTER, step: 'uploading' });
      expect(routes()).toEqual([REELS]);

      expect(await delivery.call(adapter())).toMatchObject({ status: 'pending' });
      // Não pede outro vídeo: confere o que chegou e envia só o resto.
      expect(routes()).toEqual([REELS, STATUS, UPLOAD, REELS]);
      const resumed = received[2]!;
      expect(resumed.headers['offset']).toBe(String(RECEIVED_BEFORE_DROP));
      expect(resumed.headers['file_size']).toBe(String(SIZE));
      expect(resumed.headers['content-length']).toBe(String(SIZE - RECEIVED_BEFORE_DROP));
      expect(resumed.body.equals(fakeBytes(RECEIVED_BEFORE_DROP, SIZE - 1))).toBe(true);
    });
  });

  describe('TikTok', () => {
    const CHUNK = 1_000_000;
    const SIZE = 2_500_000;
    /** Maior que 2^53: `JSON.parse` arredondaria. */
    const POST_ID = '7412345678901234567';
    const PUBLISH_ID = 'v_inbox_file~v2.7300000000000000001';
    const SHARE_URL = `https://www.tiktok.com/@padaria/video/${POST_ID}`;
    const ok = (data: Record<string, unknown>): Reply => ({
      json: { data, error: { code: 'ok', message: '', log_id: 'L1' } },
    });

    it('envia o rascunho em partes com Content-Range exatos; o acompanhamento lê o id sem arredondar', async () => {
      let status = 'SEND_TO_USER_INBOX';
      respond = (request) => {
        switch (request.route) {
          case 'POST /v2/post/publish/inbox/video/init/':
            return ok({
              publish_id: PUBLISH_ID,
              upload_url: `${base}/video/?upload_id=1&upload_token=segredo`,
            });
          case 'PUT /video/':
            return request.headers['content-range']?.endsWith(`-${SIZE - 1}/${SIZE}`)
              ? { status: 201, text: '' }
              : { status: 206, text: '' };
          case 'POST /v2/post/publish/status/fetch/':
            // Inteiro de 64 bits SEM aspas, como a rede devolve.
            return status === 'SEND_TO_USER_INBOX'
              ? ok({ status })
              : {
                  text: `{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[${POST_ID}]},"error":{"code":"ok","message":"","log_id":"L3"}}`,
                };
          case 'POST /v2/video/query/':
            return ok({ videos: [{ id: POST_ID, share_url: SHARE_URL }] });
          default:
            return { status: 500 };
        }
      };

      const adapter = new TikTokPublishAdapter({
        http,
        apiBaseUrl: base,
        chunkBytes: CHUNK,
        isTrustedUploadUrl: trusted,
      });
      const delivery = new PublishSession({
        destination: 'TIKTOK_VIDEO',
        credentials: { profileExternalId: 'open-id-1' },
        media: fakeMedia({ sizeBytes: SIZE }),
        text: { title: null, body: 'Legenda' },
        options: {},
      });

      expect(await delivery.call(adapter)).toMatchObject({ status: 'pending' });
      const init = JSON.parse(received[0]!.body.toString('utf8')) as Record<string, unknown>;
      expect(received[0]!.route).toBe('POST /v2/post/publish/inbox/video/init/');
      expect(init).not.toHaveProperty('post_info');
      // 2,5 partes: a última leva o resto (2 partes, não 3).
      expect(init['source_info']).toEqual({
        source: 'FILE_UPLOAD',
        video_size: SIZE,
        chunk_size: CHUNK,
        total_chunk_count: 2,
      });

      const uploads = received.filter((request) => request.route === 'PUT /video/');
      expect(uploads.map((request) => request.headers['content-range'])).toEqual([
        `bytes 0-${CHUNK - 1}/${SIZE}`,
        `bytes ${CHUNK}-${SIZE - 1}/${SIZE}`,
      ]);
      expect(uploads.map((request) => request.headers['content-length'])).toEqual([
        String(CHUNK),
        String(SIZE - CHUNK),
      ]);
      expect(uploads[0]!.body.equals(fakeBytes(0, CHUNK - 1))).toBe(true);
      expect(uploads[1]!.body.equals(fakeBytes(CHUNK, SIZE - 1))).toBe(true);
      for (const upload of uploads) {
        expect(upload.headers['content-type']).toBe('video/mp4');
        expect(upload.headers['transfer-encoding']).toBeUndefined();
        // O endereço de envio já carrega a autorização: o token da conta não vai junto.
        expect(upload.headers['authorization']).toBeUndefined();
      }

      expect(await delivery.call(adapter)).toEqual({ status: 'draft_sent', externalId: PUBLISH_ID });

      // Acompanhamento: a pessoa concluiu o post no aplicativo.
      status = 'PUBLISH_COMPLETE';
      expect(
        await adapter.checkDraft({ credentials: delivery.input.credentials, externalId: PUBLISH_ID }),
      ).toEqual({ status: 'published', externalId: POST_ID, permalink: SHARE_URL });
    });
  });

  describe('YouTube', () => {
    const UNIT = YOUTUBE_CHUNK_UNIT_BYTES;
    const SIZE = 2 * UNIT + 1000;
    const VIDEO_ID = 'dQw4w9WgXcQ';
    const OPEN = 'POST /upload/youtube/v3/videos';
    const SESSION = 'PUT /upload/youtube/v3/videos';
    const LIST = 'GET /youtube/v3/videos';

    const adapter = (): YouTubePublishAdapter =>
      new YouTubePublishAdapter({ http, apiBaseUrl: base, chunkBytes: UNIT, isTrustedUploadUrl: trusted });
    const session = (state: Record<string, unknown> | null = null): PublishSession =>
      new PublishSession({
        destination: 'YOUTUBE_SHORTS',
        credentials: { profileExternalId: 'UC-canal-1' },
        media: fakeMedia({ sizeBytes: SIZE }),
        text: { title: 'Título do vídeo', body: 'Descrição' },
        options: { privacyStatus: 'unlisted' },
        state,
      });
    /** Responde como o YouTube: 308 + Range enquanto falta; 201 com o vídeo na última parte. */
    const acceptChunk = (request: Received): Reply => {
      const end = Number(/bytes \d+-(\d+)\//.exec(request.headers['content-range'] ?? '')?.[1]);
      return end === SIZE - 1
        ? { status: 201, json: { id: VIDEO_ID, kind: 'youtube#video' } }
        : { status: 308, text: '', headers: { range: `bytes=0-${end}` } };
    };

    it('abre a sessão retomável, envia as partes (308 entre elas) e acompanha o processamento', async () => {
      respond = (request) => {
        if (request.route === OPEN) {
          return {
            text: '',
            headers: { location: `${base}/upload/youtube/v3/videos?uploadType=resumable&upload_id=sessao-1` },
          };
        }
        if (request.route === SESSION) return acceptChunk(request);
        if (request.route === LIST) {
          return {
            json: {
              items: [{ id: VIDEO_ID, status: { uploadStatus: 'processed', privacyStatus: 'unlisted' } }],
            },
          };
        }
        return { status: 500 };
      };

      const delivery = session();
      expect(await delivery.call(adapter())).toMatchObject({ status: 'pending' });
      expect(routes()).toEqual([OPEN, SESSION, SESSION, SESSION]);

      const open = received[0]!;
      expect(open.query.get('uploadType')).toBe('resumable');
      expect(open.headers['authorization']).toBe(`Bearer ${TEST_TOKEN}`);
      expect(open.headers['x-upload-content-length']).toBe(String(SIZE));
      expect(open.headers['x-upload-content-type']).toBe('video/mp4');
      expect(JSON.parse(open.body.toString('utf8'))).toMatchObject({
        snippet: { title: 'Título do vídeo', description: 'Descrição' },
        status: { privacyStatus: 'unlisted' },
      });

      const chunks = received.slice(1);
      expect(chunks.map((request) => request.headers['content-range'])).toEqual([
        `bytes 0-${UNIT - 1}/${SIZE}`,
        `bytes ${UNIT}-${2 * UNIT - 1}/${SIZE}`,
        `bytes ${2 * UNIT}-${SIZE - 1}/${SIZE}`,
      ]);
      expect(chunks.map((request) => request.headers['content-length'])).toEqual([
        String(UNIT),
        String(UNIT),
        '1000',
      ]);
      expect(Buffer.concat(chunks.map((request) => request.body)).equals(fakeBytes(0, SIZE - 1))).toBe(true);
      for (const chunk of chunks) {
        expect(chunk.query.get('upload_id')).toBe('sessao-1');
        expect(chunk.headers['transfer-encoding']).toBeUndefined();
      }

      expect(await delivery.call(adapter())).toEqual({
        status: 'published',
        externalId: VIDEO_ID,
        permalink: `https://www.youtube.com/watch?v=${VIDEO_ID}`,
      });
      expect(received.at(-1)!.route).toBe(LIST);
    });

    it('retomada: pergunta à sessão quanto chegou (corpo vazio) e envia só o que falta', async () => {
      respond = (request) => {
        if (request.route !== SESSION) return { status: 500 };
        return request.headers['content-range'] === `bytes */${SIZE}`
          ? { status: 308, text: '', headers: { range: `bytes=0-${UNIT - 1}` } }
          : acceptChunk(request);
      };
      const delivery = session({
        adapter: YOUTUBE_PUBLISH_ADAPTER,
        step: 'uploading',
        sessionUri: `${base}/upload/youtube/v3/videos?uploadType=resumable&upload_id=sessao-2`,
        size: SIZE,
        startedAt: new Date().toISOString(),
      });

      expect(await delivery.call(adapter())).toMatchObject({ status: 'pending' });
      expect(
        received.map((request) => [request.headers['content-range'], request.headers['content-length']]),
      ).toEqual([
        [`bytes */${SIZE}`, '0'],
        [`bytes ${UNIT}-${2 * UNIT - 1}/${SIZE}`, String(UNIT)],
        [`bytes ${2 * UNIT}-${SIZE - 1}/${SIZE}`, '1000'],
      ]);
      expect(delivery.media.ranges[0]).toEqual({ start: UNIT, end: 2 * UNIT - 1 });
      expect(delivery.current).toMatchObject({ step: 'processing', videoId: VIDEO_ID });
    });
  });

  describe('Instagram Reels', () => {
    const IG_ID = '17841400000000001';
    const CONTAINER = '17889600000000002';
    const MEDIA_ID = '17920200000000003';
    const PERMALINK = 'https://www.instagram.com/reel/Cabc123/';

    const adapter = (): InstagramPublishAdapter =>
      new InstagramPublishAdapter({ graphVersion: 'v27.0', http, graphBaseUrl: base });
    const session = (state: Record<string, unknown> | null = null): PublishSession =>
      new PublishSession({
        destination: 'INSTAGRAM_REELS',
        credentials: { profileExternalId: IG_ID },
        text: { title: null, body: 'Legenda do Reel' },
        state,
      });

    it('cria o contêiner pelo endereço público do vídeo, publica e devolve o link', async () => {
      respond = (request) => {
        switch (request.route) {
          case `POST /v27.0/${IG_ID}/media`:
            return { json: { id: CONTAINER } };
          case `GET /v27.0/${CONTAINER}`:
            return { json: { status_code: 'FINISHED', id: CONTAINER } };
          case `POST /v27.0/${IG_ID}/media_publish`:
            return { json: { id: MEDIA_ID } };
          case `GET /v27.0/${MEDIA_ID}`:
            return { json: { permalink: PERMALINK, id: MEDIA_ID } };
          default:
            return { status: 500 };
        }
      };

      const delivery = session();
      expect(await delivery.call(adapter())).toMatchObject({ status: 'pending' });
      const create = received[0]!;
      expect(create.headers['authorization']).toBe(`Bearer ${TEST_TOKEN}`);
      expect(create.headers['content-type']).toContain('application/json');
      expect(JSON.parse(create.body.toString('utf8'))).toMatchObject({
        media_type: 'REELS',
        video_url: 'https://arquivos.octopus.teste/videos/abc.mp4?assinatura=xyz',
        caption: 'Legenda do Reel',
      });
      // O vídeo não passa pelo servidor do Octopus: a rede busca pelo endereço.
      expect(delivery.media.ranges).toEqual([]);

      expect(await delivery.call(adapter())).toEqual({
        status: 'published',
        externalId: MEDIA_ID,
        permalink: PERMALINK,
      });
      expect(JSON.parse(received[2]!.body.toString('utf8'))).toEqual({ creation_id: CONTAINER });
      for (const request of received)
        expect(`${request.path}?${request.query.toString()}`).not.toContain(TEST_TOKEN);
    });

    it('cancelamento durante uma chamada pendurada interrompe na hora e preserva o estado', async () => {
      respond = () => ({ hang: true });
      const state = {
        adapter: INSTAGRAM_PUBLISH_ADAPTER,
        step: 'processing',
        containerId: CONTAINER,
        createdAt: new Date().toISOString(),
      };
      const delivery = session(state);
      onRequest = () => delivery.controller.abort();

      const startedAt = Date.now();
      const error = await providerRejection(delivery.call(adapter()));
      expect(error).toMatchObject({ kind: 'TRANSIENT', code: 'request_aborted' });
      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(secretsIn(error)).toEqual([]);
      expect(delivery.saved).toEqual([]);
      expect(delivery.current).toEqual(state);
    });
  });
});
