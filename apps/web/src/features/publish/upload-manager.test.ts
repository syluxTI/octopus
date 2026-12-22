import { http, HttpResponse } from 'msw';
import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setCsrfToken } from '@/lib/api';
import { CSRF } from '@/test/fixtures';
import { API, apiError, server } from '@/test/server';
import { mediaFixture, mediaId, videoFile } from './fixtures';
import { mockPublishApi, setupPublishTests } from './test-support';
import { isAbortError, slicePart, uploadSettings, uploadVideo } from './upload-manager';

setupPublishTests();
beforeEach(() => setCsrfToken(CSRF));

const signal = () => new AbortController().signal;
/** Os bytes que `videoFile` gera: 0, 1, 2... */
const bytesOf = (size: number) => Array.from({ length: size }, (_, index) => index % 251);
const attemptsOf = (calls: { partNumber: number }[], partNumber: number) => calls.filter((call) => call.partNumber === partNumber).length;

describe('envio em partes (contracts/media.ts)', () => {
  it('corta o arquivo em pedaços de partSize, o último menor', () => {
    const file = videoFile('a.mp4', 10);
    expect([1, 2, 3].map((part) => slicePart(file, 4, part).size)).toEqual([4, 4, 2]);
    expect(slicePart(file, 4, 1).type).toBe('application/octet-stream');
  });

  it('abre o envio, manda cada parte em binário pela API e conclui', async () => {
    const state = mockPublishApi({ partSize: 4 });
    const progress: number[] = [];
    let finishing = false;

    const asset = await uploadVideo(videoFile('lancamento.mp4', 10), 'video/mp4', signal(), {
      onProgress: (uploaded) => progress.push(uploaded),
      onFinishing: () => {
        finishing = true;
      },
    });

    const [upload] = state.uploads;
    expect(upload?.request).toEqual({ fileName: 'lancamento.mp4', sizeBytes: 10, mimeType: 'video/mp4' });
    expect(upload?.partCount).toBe(3);
    // As partes, juntas e na ordem, são o arquivo inteiro.
    const received = [1, 2, 3].flatMap((part) => [...(upload?.parts.get(part) ?? [])]);
    expect(received).toEqual(bytesOf(10));
    expect([1, 2, 3].map((part) => upload?.parts.get(part)?.byteLength)).toEqual([4, 4, 2]);
    expect(state.partCalls).toHaveLength(3);
    for (const call of state.partCalls) {
      expect(call.contentType).toBe('application/octet-stream');
      expect(call.csrf).toBe(CSRF);
    }
    expect(upload?.completeCalls).toBe(1);
    expect(asset).toMatchObject({ id: upload?.id, status: 'READY', originalName: 'lancamento.mp4' });
    expect(progress.at(-1)).toBe(10);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    expect(finishing).toBe(true);
  });

  it('envia partes em paralelo, sem passar do limite', async () => {
    const state = mockPublishApi({ partSize: 1, partDelayMs: 15 });

    await uploadVideo(videoFile('a.mp4', 9), 'video/mp4', signal());

    expect(state.partCalls).toHaveLength(9);
    expect(state.maxParallelParts).toBe(uploadSettings.partConcurrency);
  });

  it('vários vídeos ao mesmo tempo: as partes que sobem pela API respeitam um teto comum a todos', async () => {
    const state = mockPublishApi({ partSize: 1, partDelayMs: 15 });

    // Dois vídeos, cada um com as suas 3 partes em paralelo: sem o teto seriam 6 conexões com a API.
    await Promise.all([
      uploadVideo(videoFile('a.mp4', 6), 'video/mp4', signal()),
      uploadVideo(videoFile('b.mp4', 6), 'video/mp4', signal()),
    ]);

    expect(state.partCalls).toHaveLength(12);
    expect(state.uploads.map((upload) => upload.parts.size)).toEqual([6, 6]);
    expect(uploadSettings.apiPartConcurrency).toBe(3);
    expect(state.maxParallelParts).toBe(3);
  });

  it('cancelar devolve as vagas: o envio seguinte sobe com o paralelismo inteiro', async () => {
    const first = mockPublishApi({ partSize: 1, partDelayMs: 100 });
    const controller = new AbortController();
    const cancelled = Promise.allSettled([
      uploadVideo(videoFile('a.mp4', 8), 'video/mp4', controller.signal),
      uploadVideo(videoFile('b.mp4', 8), 'video/mp4', controller.signal),
    ]);
    // Três partes no servidor e as demais esperando vaga: o cancelamento pega as duas situações.
    await waitFor(() => expect(first.partCalls.length).toBe(3), { interval: 5 });
    controller.abort();
    expect((await cancelled).every((outcome) => outcome.status === 'rejected' && isAbortError(outcome.reason))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(first.partCalls).toHaveLength(3);

    const next = mockPublishApi({ partSize: 1, partDelayMs: 15 });
    const asset = await uploadVideo(videoFile('c.mp4', 9), 'video/mp4', signal());
    expect(asset.status).toBe('READY');
    expect(next.maxParallelParts).toBe(3);
  });

  it('partes que vão direto ao armazenamento (outra origem) não entram no teto da API', async () => {
    let opened = 0;
    let inFlight = 0;
    let maxParallel = 0;
    server.use(
      http.post(`*${API}/media/uploads`, () => {
        opened += 1;
        const id = mediaId(20 + opened);
        return HttpResponse.json(
          {
            id,
            partSize: 1,
            partCount: 3,
            parts: [1, 2, 3].map((partNumber) => ({
              partNumber,
              uploadUrl: `https://armazenamento.exemplo/envio/${id}/${partNumber}?assinatura=abc`,
            })),
            expiresAt: '2026-12-03T15:00:00.000Z',
          },
          { status: 201 },
        );
      }),
      http.put('https://armazenamento.exemplo/envio/:id/:part', async () => {
        inFlight += 1;
        maxParallel = Math.max(maxParallel, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 40));
        inFlight -= 1;
        return new HttpResponse(null, { status: 200 });
      }),
      http.post(`*${API}/media/uploads/:id/complete`, ({ params }) => HttpResponse.json(mediaFixture({ id: String(params.id) }))),
    );

    await Promise.all([
      uploadVideo(videoFile('a.mp4', 3), 'video/mp4', signal()),
      uploadVideo(videoFile('b.mp4', 3), 'video/mp4', signal()),
    ]);

    expect(maxParallel).toBe(6);
  });

  it('tenta de novo só a parte que falhou por motivo passageiro', async () => {
    const state = mockPublishApi({
      onPart: (call) =>
        call.partNumber === 2 && call.attempt === 1 ? apiError(503, 'SERVICE_UNAVAILABLE', 'Armazenamento fora do ar.') : undefined,
    });

    const asset = await uploadVideo(videoFile('a.mp4', 10), 'video/mp4', signal());

    expect(asset.status).toBe('READY');
    expect(attemptsOf(state.partCalls, 1)).toBe(1);
    expect(attemptsOf(state.partCalls, 2)).toBe(2);
    expect(attemptsOf(state.partCalls, 3)).toBe(1);
  });

  it('desiste da parte depois do número de tentativas e não conclui', async () => {
    const state = mockPublishApi({
      onPart: (call) => (call.partNumber === 1 ? apiError(503, 'SERVICE_UNAVAILABLE', 'Armazenamento fora do ar.') : undefined),
    });

    await expect(uploadVideo(videoFile('a.mp4', 10), 'video/mp4', signal())).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });

    expect(attemptsOf(state.partCalls, 1)).toBe(uploadSettings.partAttempts);
    expect(state.uploads[0]?.completeCalls).toBe(0);
  });

  it('não repete a parte quando a recusa é definitiva', async () => {
    const state = mockPublishApi({
      onPart: (call) => (call.partNumber === 2 ? apiError(413, 'PAYLOAD_TOO_LARGE', 'Parte maior que o permitido.') : undefined),
    });

    await expect(uploadVideo(videoFile('a.mp4', 10), 'video/mp4', signal())).rejects.toMatchObject({
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Parte maior que o permitido.',
    });

    expect(attemptsOf(state.partCalls, 2)).toBe(1);
    expect(state.uploads[0]?.completeCalls).toBe(0);
  });

  it('cancelar interrompe as partes em andamento e não conclui', async () => {
    const state = mockPublishApi({ partSize: 1, partDelayMs: 150 });
    const controller = new AbortController();

    const upload = uploadVideo(videoFile('a.mp4', 12), 'video/mp4', controller.signal);
    const outcome = upload.then(
      () => 'concluiu',
      (error: unknown) => (isAbortError(error) ? 'cancelado' : 'falhou'),
    );
    await waitFor(() => expect(state.partCalls.length).toBeGreaterThan(0), { interval: 5 });
    controller.abort();

    expect(await outcome).toBe('cancelado');
    expect(state.uploads[0]?.completeCalls).toBe(0);
    // Só a primeira leva chegou a sair: nenhuma parte nova depois do cancelamento.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(state.partCalls.length).toBeLessThanOrEqual(uploadSettings.partConcurrency);
  });

  it('cancelado durante a abertura, apaga no servidor o envio que a abertura criou', async () => {
    const state = mockPublishApi({ openDelayMs: 60 });
    const controller = new AbortController();

    const outcome = uploadVideo(videoFile('a.mp4', 10), 'video/mp4', controller.signal).then(
      () => 'concluiu',
      (error: unknown) => (isAbortError(error) ? 'cancelado' : 'falhou'),
    );
    // O servidor já criou o envio, mas a resposta (com o id) ainda não chegou.
    await waitFor(() => expect(state.uploads).toHaveLength(1), { interval: 5 });
    controller.abort();

    expect(await outcome).toBe('cancelado');
    await waitFor(() => expect(state.uploads[0]?.cancelled).toBe(true));
    expect(state.partCalls).toHaveLength(0);
    expect(state.uploads[0]?.completeCalls).toBe(0);
  });

  it('devolve a recusa do servidor com o motivo, sem repetir a conclusão', async () => {
    const reason = 'O vídeo precisa ser vertical (9:16). Este tem 1920 × 1080.';
    const state = mockPublishApi({ onComplete: () => apiError(422, 'MEDIA_NOT_VERTICAL', reason) });

    await expect(uploadVideo(videoFile('deitado.mp4', 10), 'video/mp4', signal())).rejects.toMatchObject({
      status: 422,
      code: 'MEDIA_NOT_VERTICAL',
      message: reason,
    });

    expect(state.uploads[0]?.completeCalls).toBe(1);
  });

  it('reenvia só as partes que o servidor disse faltar e conclui de novo', async () => {
    const state = mockPublishApi({
      // A parte 2 "chega" (200), mas o servidor não a guarda: a conclusão vai apontá-la como faltando.
      onPart: (call) =>
        call.partNumber === 2 && call.attempt === 1 ? HttpResponse.json({ partNumber: 2, received: call.bytes.byteLength }) : undefined,
    });

    const asset = await uploadVideo(videoFile('a.mp4', 10), 'video/mp4', signal());

    expect(asset.status).toBe('READY');
    expect(attemptsOf(state.partCalls, 1)).toBe(1);
    expect(attemptsOf(state.partCalls, 2)).toBe(2);
    expect(attemptsOf(state.partCalls, 3)).toBe(1);
    expect(state.uploads[0]?.completeCalls).toBe(2);
  });

  it('se a resposta da conclusão se perde, pergunta ao servidor antes de concluir de novo', async () => {
    const state = mockPublishApi({
      onComplete: (upload) => {
        // O vídeo ficou pronto no servidor, mas quem chamou recebeu erro.
        state.assets.set(upload.id, mediaFixture({ id: upload.id, originalName: upload.request.fileName }));
        return apiError(503, 'SERVICE_UNAVAILABLE', 'Tempo esgotado.');
      },
    });

    const asset = await uploadVideo(videoFile('a.mp4', 10), 'video/mp4', signal());

    expect(asset).toMatchObject({ id: state.uploads[0]?.id, status: 'READY' });
    expect(state.uploads[0]?.completeCalls).toBe(1);
  });

  it('conferência que termina em FAILED (erro técnico do servidor) não é recusa: é falha que dá para tentar de novo', async () => {
    const state = mockPublishApi({
      onComplete: (upload) => {
        // A resposta da conclusão se perdeu e, ao perguntar, o servidor diz que não conseguiu processar o vídeo.
        state.assets.set(upload.id, mediaFixture({ id: upload.id, status: 'FAILED' }));
        return apiError(503, 'SERVICE_UNAVAILABLE', 'Tempo esgotado.');
      },
    });

    await expect(uploadVideo(videoFile('a.mp4', 10), 'video/mp4', signal())).rejects.toMatchObject({
      status: 500,
      code: 'INTERNAL_ERROR',
      message: 'O servidor não conseguiu conferir este vídeo. Tente enviar de novo.',
    });

    // A situação já é definitiva no servidor: não adianta repetir a conclusão.
    expect(state.uploads[0]?.completeCalls).toBe(1);
  });

  it('REJECTED lido depois de a resposta da conclusão se perder continua sendo a recusa, com o motivo do servidor', async () => {
    const reason = 'O arquivo não tem trilha de vídeo.';
    const state = mockPublishApi({
      onComplete: (upload) => {
        state.assets.set(upload.id, mediaFixture({ id: upload.id, status: 'REJECTED', rejectionReason: reason }));
        return apiError(503, 'SERVICE_UNAVAILABLE', 'Tempo esgotado.');
      },
    });

    await expect(uploadVideo(videoFile('a.mp4', 10), 'video/mp4', signal())).rejects.toMatchObject({
      status: 422,
      code: 'MEDIA_INVALID',
      message: reason,
    });
    expect(state.uploads[0]?.completeCalls).toBe(1);
  });

  it('manda a parte direto ao armazenamento quando vem uploadUrl, sem cabeçalhos da API', async () => {
    const id = mediaId(7);
    const direct: { part: string; size: number; csrf: string | null }[] = [];
    server.use(
      http.post(`*${API}/media/uploads`, () =>
        HttpResponse.json(
          {
            id,
            partSize: 6,
            partCount: 2,
            parts: [
              { partNumber: 1, uploadUrl: 'https://armazenamento.exemplo/envio/1?assinatura=abc' },
              { partNumber: 2, uploadUrl: 'https://armazenamento.exemplo/envio/2?assinatura=def' },
            ],
            expiresAt: '2026-12-03T15:00:00.000Z',
          },
          { status: 201 },
        ),
      ),
      http.put('https://armazenamento.exemplo/envio/:part', async ({ request, params }) => {
        const body = await request.arrayBuffer();
        direct.push({ part: String(params.part), size: body.byteLength, csrf: request.headers.get('x-csrf-token') });
        return new HttpResponse(null, { status: 200 });
      }),
      http.post(`*${API}/media/uploads/${id}/complete`, () => HttpResponse.json(mediaFixture({ id }))),
    );

    const asset = await uploadVideo(videoFile('a.mp4', 10), 'video/mp4', signal());

    expect(asset.id).toBe(id);
    expect(direct.sort((a, b) => a.part.localeCompare(b.part))).toEqual([
      { part: '1', size: 6, csrf: null },
      { part: '2', size: 4, csrf: null },
    ]);
  });
});

describe('envio direto ao armazenamento (uploadUrl pré-assinado)', () => {
  const STORAGE = 'https://armazenamento.exemplo/envio';

  /** Abre um envio de `partCount` partes de 1 byte, todas com endereço pré-assinado. */
  function openDirect(id: string, partCount: number): { completeCalls: () => number } {
    let completeCalls = 0;
    server.use(
      http.post(`*${API}/media/uploads`, () =>
        HttpResponse.json(
          {
            id,
            partSize: 1,
            partCount,
            parts: Array.from({ length: partCount }, (_, index) => ({
              partNumber: index + 1,
              uploadUrl: `${STORAGE}/${index + 1}?X-Amz-Signature=abc`,
            })),
            expiresAt: '2026-12-03T15:00:00.000Z',
          },
          { status: 201 },
        ),
      ),
      http.post(`*${API}/media/uploads/${id}/complete`, () => {
        completeCalls += 1;
        return HttpResponse.json(mediaFixture({ id }));
      }),
      http.delete(`*${API}/media/uploads/${id}`, () => new HttpResponse(null, { status: 204 })),
    );
    return { completeCalls: () => completeCalls };
  }

  it('o pedaço que vai direto não leva tipo (sem Content-Type); o da API continua application/octet-stream', () => {
    const file = videoFile('a.mp4', 10);
    expect(slicePart(file, 4, 3, '').type).toBe('');
    expect(slicePart(file, 4, 3, '').size).toBe(2);
    expect(slicePart(file, 4, 3).type).toBe('application/octet-stream');
  });

  it('faz PUT só com o pedaço: sem cabeçalhos, sem credenciais, sem referência de origem e sem ler o ETag', async () => {
    const id = mediaId(31);
    const opened = openDirect(id, 3);
    const seen: { part: string; size: number; headers: string[] }[] = [];
    server.use(
      http.put(`${STORAGE}/:part`, async ({ request, params }) => {
        const body = await request.arrayBuffer();
        seen.push({
          part: String(params.part),
          size: body.byteLength,
          headers: ['content-type', 'x-csrf-token', 'x-workspace-id', 'authorization', 'cookie'].filter((name) =>
            request.headers.has(name),
          ),
        });
        // Sem ETag exposto (CORS do bucket sem ExposeHeaders): o envio não pode depender dele.
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const asset = await uploadVideo(videoFile('a.mp4', 3), 'video/mp4', signal());

    expect(asset.id).toBe(id);
    expect(seen.sort((a, b) => a.part.localeCompare(b.part))).toEqual([
      { part: '1', size: 1, headers: [] },
      { part: '2', size: 1, headers: [] },
      { part: '3', size: 1, headers: [] },
    ]);
    const direct = fetchSpy.mock.calls.filter(([input]) => typeof input === 'string' && input.startsWith(STORAGE));
    expect(direct).toHaveLength(3);
    for (const [, init] of direct) {
      expect(init).toMatchObject({ method: 'PUT', credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer' });
      expect(init?.headers).toBeUndefined();
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect((init?.body as Blob).type).toBe('');
    }
    expect(opened.completeCalls()).toBe(1);
  });

  it('reenvia só a parte que o armazenamento recusou por motivo passageiro (503, rede), com o paralelismo limitado', async () => {
    const id = mediaId(32);
    const opened = openDirect(id, 7);
    const attempts = new Map<string, number>();
    let inFlight = 0;
    let maxParallel = 0;
    server.use(
      http.put(`${STORAGE}/:part`, async ({ params }) => {
        const part = String(params.part);
        const attempt = (attempts.get(part) ?? 0) + 1;
        attempts.set(part, attempt);
        inFlight += 1;
        maxParallel = Math.max(maxParallel, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        if (part === '2' && attempt === 1) return new HttpResponse('<Error><Code>SlowDown</Code></Error>', { status: 503 });
        if (part === '5' && attempt === 1) return HttpResponse.error();
        return new HttpResponse(null, { status: 200 });
      }),
    );

    const asset = await uploadVideo(videoFile('a.mp4', 7), 'video/mp4', signal());

    expect(asset.id).toBe(id);
    expect(Object.fromEntries(attempts)).toEqual({ '1': 1, '2': 2, '3': 1, '4': 1, '5': 2, '6': 1, '7': 1 });
    expect(maxParallel).toBe(uploadSettings.partConcurrency);
    expect(opened.completeCalls()).toBe(1);
  });

  it('endereço expirado ou recusado (403) não é repetido: o envio falha com a explicação e não conclui', async () => {
    const id = mediaId(33);
    const opened = openDirect(id, 2);
    let calls = 0;
    server.use(
      http.put(`${STORAGE}/:part`, ({ params }) => {
        if (params.part !== '1') return new HttpResponse(null, { status: 200 });
        calls += 1;
        return new HttpResponse('<Error><Code>AccessDenied</Code></Error>', { status: 403 });
      }),
    );

    await expect(uploadVideo(videoFile('a.mp4', 2), 'video/mp4', signal())).rejects.toThrow(
      'O endereço de envio deste vídeo expirou ou foi recusado pelo armazenamento. Envie o vídeo de novo.',
    );
    expect(calls).toBe(1);
    expect(opened.completeCalls()).toBe(0);
  });

  it('cancelar interrompe as partes que sobem direto e não conclui', async () => {
    const id = mediaId(34);
    const opened = openDirect(id, 9);
    let started = 0;
    server.use(
      http.put(`${STORAGE}/:part`, async () => {
        started += 1;
        await new Promise((resolve) => setTimeout(resolve, 150));
        return new HttpResponse(null, { status: 200 });
      }),
    );
    const controller = new AbortController();

    const outcome = uploadVideo(videoFile('a.mp4', 9), 'video/mp4', controller.signal).then(
      () => 'concluiu',
      (error: unknown) => (isAbortError(error) ? 'cancelado' : 'falhou'),
    );
    await waitFor(() => expect(started).toBeGreaterThan(0), { interval: 5 });
    controller.abort();

    expect(await outcome).toBe('cancelado');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(started).toBeLessThanOrEqual(uploadSettings.partConcurrency);
    expect(opened.completeCalls()).toBe(0);
  });

  it('partes que a API diz faltar ao concluir são reenviadas direto, e a conclusão é repetida', async () => {
    const id = mediaId(35);
    const puts: string[] = [];
    let completeCalls = 0;
    openDirect(id, 3);
    server.use(
      http.put(`${STORAGE}/:part`, ({ params }) => {
        puts.push(String(params.part));
        return new HttpResponse(null, { status: 200 });
      }),
      http.post(`*${API}/media/uploads/${id}/complete`, () => {
        completeCalls += 1;
        return completeCalls === 1
          ? apiError(409, 'UPLOAD_INVALID_STATE', 'Há partes do vídeo que não chegaram.', {
              meta: { missingParts: [2], invalidParts: [] },
            })
          : HttpResponse.json(mediaFixture({ id }));
      }),
    );

    const asset = await uploadVideo(videoFile('a.mp4', 3), 'video/mp4', signal());

    expect(asset.id).toBe(id);
    expect([...puts].sort()).toEqual(['1', '2', '2', '3']);
    expect(completeCalls).toBe(2);
  });
});
