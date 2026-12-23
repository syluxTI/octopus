/* eslint-disable @typescript-eslint/no-unsafe-member-access -- o corpo das respostas do supertest é `any` */
import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { DESTINATIONS, type MediaAsset, type UploadSession } from '@octopus/shared';
import type { Request } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../src/common/auth/auth.types.js';
import { StorageService } from '../src/infra/storage/storage.service.js';
import { StorageError } from '../src/infra/storage/storage.types.js';
import { MediaProbeService, MediaToolError } from '../src/modules/media/media-probe.service.js';
import { MediaUploadService } from '../src/modules/media/media-upload.service.js';
import { readUploadState } from '../src/modules/media/upload-state.js';
import {
  binaryParser,
  createLoggedUser,
  createTestApp,
  type LoggedUser,
  openUpload,
  padVideo,
  putPart,
  sampleVideo,
  sendParts,
  type TestApp,
  uploadVideo,
} from './helpers/index.js';

const MIB = 1024 * 1024;
const PART_BYTES = 5 * MIB;
const MAX_BYTES = 20 * MIB;
const UNKNOWN_ID = '0193a1b2-0000-7000-8000-00000000dead';

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

describe('mídia: envio em partes e validação (RF-07, RN-01)', () => {
  let ctx: TestApp;
  let storage: StorageService;
  let owner: LoggedUser;
  let stranger: LoggedUser;
  let admin: LoggedUser;
  let vertical: Buffer;
  /** O vídeo vertical aumentado para caber em 2 partes (5 MiB + 200 000 bytes). */
  let twoParts: Buffer;

  const row = (id: string) => ctx.prisma.mediaAsset.findUniqueOrThrow({ where: { id } });
  const audits = (action: string, entityId: string) =>
    ctx.prisma.auditLog.findMany({ where: { action, entityId } });
  const open = async (video: Buffer, user: LoggedUser = owner): Promise<UploadSession> => {
    const response = await openUpload(user.client, video).expect(201);
    return response.body as UploadSession;
  };
  const complete = (id: string, user: LoggedUser = owner) =>
    user.client.post(`/media/uploads/${id}/complete`);

  beforeAll(async () => {
    ctx = await createTestApp({ MEDIA_PART_BYTES: String(PART_BYTES), MEDIA_MAX_BYTES: String(MAX_BYTES) });
    storage = ctx.app.get(StorageService);
    owner = await createLoggedUser(ctx, 'CLIENT');
    stranger = await createLoggedUser(ctx, 'CLIENT');
    admin = await createLoggedUser(ctx, 'ADMIN');
    vertical = await sampleVideo('vertical');
    twoParts = padVideo(vertical, PART_BYTES + 200_000);
  });
  afterAll(async () => {
    await ctx.close();
  });

  describe('abrir o envio', () => {
    it('cria o vídeo em UPLOADING na área ativa e devolve o plano das partes', async () => {
      const before = Date.now();
      const response = await openUpload(owner.client, twoParts, { fileName: '  Meu Vídeo.MP4 ' }).expect(201);
      const session = response.body as UploadSession;
      expect(session.partSize).toBe(PART_BYTES);
      expect(session.partCount).toBe(2);
      // Armazenamento local: sem endereço direto, as partes vão para a API.
      expect(session.parts).toEqual([
        { partNumber: 1, uploadUrl: null },
        { partNumber: 2, uploadUrl: null },
      ]);
      const expiresAt = new Date(session.expiresAt).getTime();
      expect(expiresAt).toBeGreaterThanOrEqual(before + 24 * 3_600_000 - 1_000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 24 * 3_600_000 + 1_000);

      const asset = await row(session.id);
      expect(asset).toMatchObject({
        workspaceId: owner.workspaceId,
        uploadedById: owner.user.id,
        originalName: 'Meu Vídeo.MP4',
        status: 'UPLOADING',
        sizeBytes: BigInt(twoParts.length),
      });
      expect(readUploadState(asset.uploadState)).toMatchObject({ partSize: PART_BYTES, partCount: 2 });
      await owner.client.delete(`/media/uploads/${session.id}`).expect(204);
    });

    it('a chave do armazenamento nunca vem do nome enviado', async () => {
      const response = await openUpload(owner.client, vertical, { fileName: '../../etc/senha secreta.mp4' });
      expect(response.status).toBe(201);
      const asset = await row(response.body.id as string);
      expect(asset.originalName).toBe('senha secreta.mp4');
      expect(asset.storageKey).toMatch(new RegExp(`^media/${owner.workspaceId}/[0-9a-f-]{36}/video\\.mp4$`));
      await owner.client.delete(`/media/uploads/${asset.id}`).expect(204);
    });

    it('recusa tamanho acima do máximo, tipo e extensão fora da lista e corpo inválido', async () => {
      const tooLarge = await owner.client
        .post('/media/uploads')
        .send({ fileName: 'grande.mp4', sizeBytes: MAX_BYTES + 1, mimeType: 'video/mp4' });
      expect(tooLarge.status).toBe(413);
      expect(tooLarge.body).toMatchObject({ code: 'MEDIA_TOO_LARGE', meta: { maxBytes: MAX_BYTES } });
      expect(tooLarge.body.message).toContain('20 MB');

      const exact = await owner.client
        .post('/media/uploads')
        .send({ fileName: 'limite.mp4', sizeBytes: MAX_BYTES, mimeType: 'video/mp4' });
      expect(exact.status).toBe(201);
      expect(exact.body.partCount).toBe(4);
      await owner.client.delete(`/media/uploads/${exact.body.id as string}`).expect(204);

      const wrongType = await owner.client
        .post('/media/uploads')
        .send({ fileName: 'filme.mp4', sizeBytes: 1000, mimeType: 'video/x-matroska' });
      expect(wrongType.status).toBe(422);
      expect(wrongType.body.code).toBe('VALIDATION_ERROR');

      for (const fileName of ['filme.avi', 'filme', 'filme.mp4.exe']) {
        const wrongExtension = await owner.client
          .post('/media/uploads')
          .send({ fileName, sizeBytes: 1000, mimeType: 'video/mp4' });
        expect(wrongExtension.status, fileName).toBe(415);
        expect(wrongExtension.body.code).toBe('FILE_TYPE_NOT_ALLOWED');
      }

      const empty = await owner.client
        .post('/media/uploads')
        .send({ fileName: 'vazio.mp4', sizeBytes: 0, mimeType: 'video/mp4' });
      expect(empty.status).toBe(422);
      expect(
        await ctx.prisma.mediaAsset.count({ where: { originalName: { in: ['grande.mp4', 'filme.avi'] } } }),
      ).toBe(0);
    });
  });

  describe('fluxo completo', () => {
    it('vídeo 9:16 em duas partes: monta, lê as propriedades e fica READY', async () => {
      const session = await open(twoParts);
      const first = await putPart(owner.client, session.id, 1, twoParts.subarray(0, PART_BYTES)).expect(200);
      expect(first.body).toEqual({ partNumber: 1, received: PART_BYTES });
      const second = await putPart(owner.client, session.id, 2, twoParts.subarray(PART_BYTES)).expect(200);
      expect(second.body).toEqual({ partNumber: 2, received: 200_000 });

      const response = await complete(session.id).expect(200);
      const media = response.body as MediaAsset;
      expect(media).toMatchObject({
        id: session.id,
        originalName: 'video.mp4',
        sizeBytes: twoParts.length,
        mimeType: 'video/mp4',
        status: 'READY',
        rejectionReason: null,
        durationMs: 1000,
        width: 360,
        height: 640,
        fps: 25,
        videoCodec: 'h264',
        audioCodec: 'aac',
        thumbnailUrl: null,
        contentUrl: `/api/v1/media/${session.id}/content`,
        publicationCount: 0,
      });
      // Os 5 destinos, com o motivo quando a rede não aceita (o vídeo de teste tem 1 s; o Instagram exige 3 s).
      expect(media.compatibility.map((item) => item.destination)).toEqual([...DESTINATIONS]);
      const reel = media.compatibility.find((item) => item.destination === 'INSTAGRAM_REELS');
      expect(reel?.ok).toBe(false);
      expect(reel?.reasons[0]).toContain('pelo menos');
      expect(media.compatibility.find((item) => item.destination === 'YOUTUBE_SHORTS')).toMatchObject({
        ok: true,
      });

      const asset = await row(session.id);
      expect(asset.uploadState).toBeNull();
      expect(asset).toMatchObject({ container: 'mp4', status: 'READY' });
      expect(asset.bitrateKbps).toBeGreaterThan(0);
      expect(await storage.headObject(asset.storageKey)).toEqual({
        size: twoParts.length,
        contentType: 'video/mp4',
      });

      // O arquivo montado é exatamente o enviado.
      const content = await owner.client
        .get(`/media/${session.id}/content`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200);
      expect(sha256(content.body as Buffer)).toBe(sha256(twoParts));

      const [audit] = await audits('media.uploaded', session.id);
      expect(audit).toMatchObject({ userId: owner.user.id, workspaceId: owner.workspaceId, entity: 'media' });
      expect(audit?.meta).toMatchObject({ width: 360, height: 640, durationMs: 1000 });
    });

    it('vídeo deitado marcado com rotação (como os celulares gravam) é aceito como vertical', async () => {
      const response = await uploadVideo(owner.client, await sampleVideo('rotated'));
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({ status: 'READY', width: 360, height: 640, audioCodec: null });
    });

    it('vale o que está no arquivo, não o tipo informado pelo navegador', async () => {
      const mov = await uploadVideo(owner.client, await sampleVideo('mov'), {
        fileName: 'clipe.mov',
        mimeType: 'video/mp4',
      });
      expect(mov.status).toBe(200);
      expect(mov.body).toMatchObject({
        status: 'READY',
        mimeType: 'video/quicktime',
        width: 360,
        height: 640,
      });
      expect(await row(mov.body.id as string)).toMatchObject({ container: 'mov' });

      const mp4 = await uploadVideo(owner.client, vertical, {
        fileName: 'clipe.mp4',
        mimeType: 'video/quicktime',
      });
      expect(mp4.status).toBe(200);
      expect(mp4.body.mimeType).toBe('video/mp4');
    });
  });

  describe('recusa com aviso (RN-01)', () => {
    it('vídeo horizontal: 422 MEDIA_NOT_VERTICAL, registro REJECTED com o motivo e arquivo apagado', async () => {
      const session = await open(await sampleVideo('horizontal'));
      await sendParts(owner.client, session, await sampleVideo('horizontal'));
      const { storageKey } = await row(session.id);

      const response = await complete(session.id);
      const reason = 'O vídeo tem 640×360 (horizontal). Envie um vídeo vertical 9:16.';
      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({ code: 'MEDIA_NOT_VERTICAL', message: reason });

      const asset = await row(session.id);
      expect(asset).toMatchObject({ status: 'REJECTED', rejectionReason: reason, uploadState: null });
      expect(await storage.headObject(storageKey)).toBeNull();
      const [audit] = await audits('media.rejected', session.id);
      expect(audit?.meta).toMatchObject({ reason: 'MEDIA_NOT_VERTICAL', width: 640, height: 360 });

      const detail = await owner.client.get(`/media/${session.id}`).expect(200);
      expect(detail.body).toMatchObject({ status: 'REJECTED', rejectionReason: reason, compatibility: [] });
      const content = await owner.client.get(`/media/${session.id}/content`);
      expect(content.status).toBe(409);
      expect(content.body.code).toBe('MEDIA_NOT_READY');

      // Repetir o `complete` devolve a mesma recusa; o envio não aceita mais partes.
      const again = await complete(session.id);
      expect(again.status).toBe(422);
      expect(again.body).toMatchObject({ code: 'MEDIA_NOT_VERTICAL', message: reason });
      expect(await audits('media.rejected', session.id)).toHaveLength(1);
      const part = await putPart(owner.client, session.id, 1, Buffer.from('x'));
      expect(part.status).toBe(409);
      expect(part.body.code).toBe('UPLOAD_INVALID_STATE');
    });

    it('quadrado e vertical fora de 9:16 também são recusados, dizendo o que foi encontrado', async () => {
      const square = await uploadVideo(owner.client, await sampleVideo('square'));
      expect(square.status).toBe(422);
      expect(square.body).toMatchObject({
        code: 'MEDIA_NOT_VERTICAL',
        message: 'O vídeo tem 480×480 (quadrado). Envie um vídeo vertical 9:16.',
      });
      const tall = await uploadVideo(owner.client, await sampleVideo('tall'));
      expect(tall.status).toBe(422);
      expect(tall.body.code).toBe('MEDIA_NOT_VERTICAL');
      expect(tall.body.message).toContain('360×480 (vertical, mas fora da proporção 9:16)');
    });

    it('arquivo que não é vídeo (ou sem trilha de vídeo): 422 MEDIA_INVALID', async () => {
      const garbage = await uploadVideo(owner.client, randomBytes(50_000), { fileName: 'planilha.mp4' });
      expect(garbage.status).toBe(422);
      expect(garbage.body).toMatchObject({
        code: 'MEDIA_INVALID',
        message: 'O arquivo enviado não é um vídeo MP4 ou MOV válido.',
      });
      const rejected = await ctx.prisma.mediaAsset.findFirstOrThrow({
        where: { originalName: 'planilha.mp4' },
      });
      expect(rejected).toMatchObject({ status: 'REJECTED', width: null, height: null });
      expect(await storage.headObject(rejected.storageKey)).toBeNull();
      const again = await complete(rejected.id);
      expect(again.status).toBe(422);
      expect(again.body.code).toBe('MEDIA_INVALID');

      // Lista de reprodução disfarçada de vídeo: o ffprobe só lê MP4/MOV e não segue referências a outros arquivos.
      const playlist = Buffer.from(
        '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1.0,\n/etc/passwd\n#EXT-X-ENDLIST\n',
      );
      const disguised = await uploadVideo(owner.client, playlist, { fileName: 'lista.mp4' });
      expect(disguised.status).toBe(422);
      expect(disguised.body.code).toBe('MEDIA_INVALID');

      const audio = await uploadVideo(owner.client, await sampleVideo('audio'), { fileName: 'musica.mp4' });
      expect(audio.status).toBe(422);
      expect(audio.body.code).toBe('MEDIA_INVALID');
      expect(audio.body.message).toContain('trilha de vídeo');
    });
  });

  describe('partes', () => {
    it('parte faltando ou incompleta: 409 sem destruir o envio; reenviada a parte, conclui', async () => {
      const session = await open(twoParts);
      await sendParts(owner.client, session, twoParts, [2]);

      const missing = await complete(session.id);
      expect(missing.status).toBe(409);
      expect(missing.body).toMatchObject({
        code: 'UPLOAD_INVALID_STATE',
        meta: { missingParts: [2], invalidParts: [] },
      });
      expect(missing.body.message).toContain('falta 1 parte');
      expect((await row(session.id)).status).toBe('UPLOADING');

      // Parte 2 pela metade: existe, mas o tamanho não bate com o do arquivo informado.
      await putPart(owner.client, session.id, 2, twoParts.subarray(PART_BYTES, PART_BYTES + 1_000)).expect(
        200,
      );
      const short = await complete(session.id);
      expect(short.status).toBe(409);
      expect(short.body.meta).toEqual({ missingParts: [], invalidParts: [2] });
      expect((await row(session.id)).status).toBe('UPLOADING');

      await putPart(owner.client, session.id, 2, twoParts.subarray(PART_BYTES)).expect(200);
      const done = await complete(session.id).expect(200);
      expect(done.body.status).toBe('READY');
    });

    it('reenvio da mesma parte substitui a anterior', async () => {
      const session = await open(twoParts);
      await putPart(owner.client, session.id, 2, randomBytes(200_000)).expect(200);
      await putPart(owner.client, session.id, 1, twoParts.subarray(0, PART_BYTES)).expect(200);
      await putPart(owner.client, session.id, 2, twoParts.subarray(PART_BYTES)).expect(200);
      await complete(session.id).expect(200);
      const content = await owner.client
        .get(`/media/${session.id}/content`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200);
      expect(sha256(content.body as Buffer)).toBe(sha256(twoParts));
    });

    it('recusa parte grande demais, fora do intervalo, vazia ou com tipo de corpo errado', async () => {
      const session = await open(twoParts);
      const url = `/media/uploads/${session.id}/parts`;

      const tooLarge = await putPart(owner.client, session.id, 1, Buffer.alloc(PART_BYTES + 1));
      expect(tooLarge.status).toBe(413);
      expect(tooLarge.body).toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        meta: { partNumber: 1, maxBytes: PART_BYTES },
      });
      // A última parte só pode ter o que falta do arquivo.
      const lastTooLarge = await putPart(owner.client, session.id, 2, Buffer.alloc(200_001));
      expect(lastTooLarge.status).toBe(413);
      expect(lastTooLarge.body.meta).toEqual({ partNumber: 2, maxBytes: 200_000 });

      const outOfRange = await putPart(owner.client, session.id, 3, Buffer.from('x'));
      expect(outOfRange.status).toBe(422);
      expect(outOfRange.body.code).toBe('VALIDATION_ERROR');
      for (const partNumber of ['0', '10001', 'abc', '1.5']) {
        const invalid = await owner.client
          .put(`${url}/${partNumber}`)
          .set('Content-Type', 'application/octet-stream')
          .send(Buffer.from('x'));
        expect(invalid.status, partNumber).toBe(422);
      }

      const empty = await owner.client.put(`${url}/1`).set('Content-Type', 'application/octet-stream').send();
      expect(empty.status).toBe(422);
      const json = await owner.client.put(`${url}/1`).send({ dados: 'x' });
      expect(json.status).toBe(415);
      expect(json.body.code).toBe('FILE_TYPE_NOT_ALLOWED');

      // Nada disso gravou parte alguma.
      const state = readUploadState((await row(session.id)).uploadState);
      expect(await storage.listParts((await row(session.id)).storageKey, state?.uploadId as string)).toEqual(
        [],
      );
      await owner.client.delete(`/media/uploads/${session.id}`).expect(204);
    });

    it('corpo sem tamanho declarado é cortado no limite da parte, em fluxo', async () => {
      const session = await open(vertical);
      const service = ctx.app.get(MediaUploadService);
      const auth: AuthContext = {
        user: {
          id: owner.user.id,
          role: 'CLIENT',
          name: owner.user.name,
          email: owner.user.email,
          workspaceId: owner.workspaceId,
          mustChangePassword: false,
        },
        session: { id: UNKNOWN_ID, expiresAt: new Date(Date.now() + 60_000) },
        workspace: { id: owner.workspaceId, name: 'Área' },
      };
      /** Requisição sem Content-Length (envio em pedaços), como um Readable com cabeçalhos. */
      const chunked = (...chunks: Buffer[]): Request =>
        Object.assign(Readable.from(chunks), { headers: {} }) as unknown as Request;

      const half = Math.ceil(vertical.length / 2);
      await expect(
        service.writePart(
          auth,
          session.id,
          1,
          chunked(vertical.subarray(0, half), vertical.subarray(half), Buffer.from('x')),
        ),
      ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
      const { storageKey, uploadState } = await row(session.id);
      const uploadId = readUploadState(uploadState)?.uploadId as string;
      expect(await storage.listParts(storageKey, uploadId)).toEqual([]);

      expect(
        await service.writePart(
          auth,
          session.id,
          1,
          chunked(vertical.subarray(0, half), vertical.subarray(half)),
        ),
      ).toEqual({ partNumber: 1, received: vertical.length });
      expect(await storage.listParts(storageKey, uploadId)).toMatchObject([
        { partNumber: 1, size: vertical.length },
      ]);
      await complete(session.id).expect(200);
    });
  });

  describe('conclusão repetida, concorrente e interrompida', () => {
    it('duas conclusões ao mesmo tempo montam uma vez só; repetir depois devolve o mesmo vídeo', async () => {
      const session = await open(twoParts);
      await sendParts(owner.client, session, twoParts);
      const assemble = vi.spyOn(storage, 'completeMultipartUpload');

      const responses = await Promise.all([complete(session.id), complete(session.id), complete(session.id)]);
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses[0]).toBe(200);
      for (const response of responses) {
        // Quem chegou durante a conclusão recebe 409; quem chegou depois, o vídeo pronto.
        if (response.status === 200) expect(response.body).toMatchObject({ id: session.id, status: 'READY' });
        else expect(response.body).toMatchObject({ statusCode: 409, code: 'UPLOAD_INVALID_STATE' });
      }
      expect(assemble).toHaveBeenCalledTimes(1);
      assemble.mockRestore();

      const again = await complete(session.id).expect(200);
      expect(again.body).toMatchObject({ id: session.id, status: 'READY', width: 360, height: 640 });
      expect(await audits('media.uploaded', session.id)).toHaveLength(1);
      expect(await row(session.id)).toMatchObject({ status: 'READY', uploadState: null });

      // Envio concluído não aceita partes nem cancelamento.
      const part = await putPart(owner.client, session.id, 1, Buffer.from('x'));
      expect(part.status).toBe(409);
      expect(part.body.code).toBe('UPLOAD_INVALID_STATE');
      const cancel = await owner.client.delete(`/media/uploads/${session.id}`);
      expect(cancel.status).toBe(409);
      expect((await row(session.id)).status).toBe('READY');
    });

    it('falha do servidor na conclusão devolve o envio a UPLOADING e o `complete` pode ser repetido', async () => {
      const session = await open(twoParts);
      await sendParts(owner.client, session, twoParts);
      const probe = vi
        .spyOn(ctx.app.get(MediaProbeService), 'probe')
        .mockRejectedValueOnce(new MediaToolError('ffprobe indisponível'));

      const failed = await complete(session.id);
      expect(failed.status).toBe(500);
      expect(JSON.stringify(failed.body)).not.toContain('ffprobe');
      const asset = await row(session.id);
      expect(asset.status).toBe('UPLOADING');
      expect(asset.uploadState).not.toBeNull();

      // O arquivo já estava montado: a nova tentativa só relê as propriedades.
      const done = await complete(session.id).expect(200);
      expect(done.body).toMatchObject({ status: 'READY', sizeBytes: twoParts.length });
      expect(probe).toHaveBeenCalledTimes(2);
      probe.mockRestore();
    });
  });

  describe('cancelar e prazo', () => {
    it('cancelar apaga o registro e as partes', async () => {
      const session = await open(twoParts);
      await sendParts(owner.client, session, twoParts, [2]);
      const asset = await row(session.id);
      const uploadId = readUploadState(asset.uploadState)?.uploadId as string;
      expect(await storage.listParts(asset.storageKey, uploadId)).toHaveLength(1);

      await owner.client.delete(`/media/uploads/${session.id}`).expect(204);
      expect(await ctx.prisma.mediaAsset.findUnique({ where: { id: session.id } })).toBeNull();
      await expect(storage.listParts(asset.storageKey, uploadId)).rejects.toBeInstanceOf(StorageError);
      expect((await complete(session.id)).status).toBe(404);
      expect((await owner.client.delete(`/media/uploads/${session.id}`)).status).toBe(404);
    });

    it('envio vencido não aceita partes nem conclusão', async () => {
      const session = await open(vertical);
      const asset = await row(session.id);
      const state = readUploadState(asset.uploadState);
      await ctx.prisma.mediaAsset.update({
        where: { id: session.id },
        data: { uploadState: { ...state, expiresAt: new Date(Date.now() - 1_000).toISOString() } },
      });
      const part = await putPart(owner.client, session.id, 1, vertical);
      expect(part.status).toBe(409);
      expect(part.body).toMatchObject({ code: 'UPLOAD_INVALID_STATE' });
      expect(part.body.message).toContain('prazo');
      const done = await complete(session.id);
      expect(done.status).toBe(409);
      expect(done.body.code).toBe('UPLOAD_INVALID_STATE');
    });
  });

  describe('isolamento entre áreas e perfis', () => {
    it('envio de outra área responde 404 em todas as rotas', async () => {
      const session = await open(vertical);
      expect((await putPart(stranger.client, session.id, 1, vertical)).status).toBe(404);
      expect((await complete(session.id, stranger)).status).toBe(404);
      expect((await stranger.client.delete(`/media/uploads/${session.id}`)).status).toBe(404);
      // ADMIN sem escolher a área do cliente também não alcança; na área do cliente, sim.
      expect((await putPart(admin.client, session.id, 1, vertical)).status).toBe(404);
      expect((await row(session.id)).status).toBe('UPLOADING');

      await admin.client
        .inWorkspace(owner.workspaceId)
        .put(`/media/uploads/${session.id}/parts/1`)
        .set('Content-Type', 'application/octet-stream')
        .send(vertical)
        .expect(200);
      const done = await admin.client
        .inWorkspace(owner.workspaceId)
        .post(`/media/uploads/${session.id}/complete`);
      expect(done.status).toBe(200);
      const [audit] = await audits('media.uploaded', session.id);
      expect(audit).toMatchObject({ userId: admin.user.id, workspaceId: owner.workspaceId });
    });

    it('envio inexistente: 404; identificador inválido: 422', async () => {
      expect((await putPart(owner.client, UNKNOWN_ID, 1, vertical)).status).toBe(404);
      expect((await complete(UNKNOWN_ID)).status).toBe(404);
      expect((await complete('nao-e-uuid')).status).toBe(422);
    });
  });
});

describe('mídia: teto de envios abertos por área (MEDIA_MAX_OPEN_UPLOADS)', () => {
  const MAX_OPEN = 3;
  let ctx: TestApp;
  let storage: StorageService;
  let vertical: Buffer;
  const dummy = Buffer.alloc(1_000, 1);

  const openCount = (workspaceId: string): Promise<number> =>
    ctx.prisma.mediaAsset.count({ where: { workspaceId, status: { in: ['UPLOADING', 'PROCESSING'] } } });

  beforeAll(async () => {
    ctx = await createTestApp({
      MEDIA_PART_BYTES: String(PART_BYTES),
      MEDIA_MAX_BYTES: String(MAX_BYTES),
      MEDIA_MAX_OPEN_UPLOADS: String(MAX_OPEN),
    });
    storage = ctx.app.get(StorageService);
    vertical = await sampleVideo('vertical');
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('ao estourar recusa com 429 e mensagem clara; concluir ou cancelar um envio libera a vaga', async () => {
    const owner = await createLoggedUser(ctx, 'CLIENT');
    const neighbor = await createLoggedUser(ctx, 'CLIENT');
    const first = (await openUpload(owner.client, vertical).expect(201)).body as UploadSession;
    const second = (await openUpload(owner.client, dummy).expect(201)).body as UploadSession;
    await openUpload(owner.client, dummy).expect(201);
    const created = vi.spyOn(storage, 'createMultipartUpload');

    const refused = await openUpload(owner.client, dummy).expect(429);
    expect(refused.body).toMatchObject({
      code: 'RATE_LIMITED',
      meta: { maxOpenUploads: MAX_OPEN, openUploads: MAX_OPEN },
    });
    expect(refused.body.message).toMatch(/envios de vídeo em andamento/);
    // Recusado antes de tocar no armazenamento, e nada foi gravado.
    expect(created).not.toHaveBeenCalled();
    created.mockRestore();
    expect(await openCount(owner.workspaceId)).toBe(MAX_OPEN);
    expect(await ctx.prisma.mediaAsset.count({ where: { workspaceId: owner.workspaceId } })).toBe(MAX_OPEN);

    // O teto é por área: o vizinho abre normalmente.
    await openUpload(neighbor.client, dummy).expect(201);

    // Concluir (vídeo aprovado) libera uma vaga...
    await sendParts(owner.client, first, vertical);
    const done = await owner.client.post(`/media/uploads/${first.id}/complete`).expect(200);
    expect(done.body.status).toBe('READY');
    await openUpload(owner.client, dummy).expect(201);
    await openUpload(owner.client, dummy).expect(429);
    // ...e cancelar também.
    await owner.client.delete(`/media/uploads/${second.id}`).expect(204);
    await openUpload(owner.client, dummy).expect(201);
    await openUpload(owner.client, dummy).expect(429);
    expect(await openCount(owner.workspaceId)).toBe(MAX_OPEN);
  });

  it('aberturas simultâneas não passam do teto, e as recusadas não deixam nada no armazenamento', async () => {
    const owner = await createLoggedUser(ctx, 'CLIENT');
    const created = vi.spyOn(storage, 'createMultipartUpload');
    const aborted = vi.spyOn(storage, 'abortMultipartUpload');
    try {
      const burst = await Promise.all(Array.from({ length: 12 }, () => openUpload(owner.client, dummy)));
      const statuses = burst.map((response) => response.status);
      expect(statuses.filter((status) => status === 201)).toHaveLength(MAX_OPEN);
      expect(statuses.filter((status) => status === 429)).toHaveLength(12 - MAX_OPEN);
      expect(await openCount(owner.workspaceId)).toBe(MAX_OPEN);
      // Todo envio em partes criado no armazenamento por uma abertura recusada foi abortado.
      expect(created.mock.calls.length - aborted.mock.calls.length).toBe(MAX_OPEN);
    } finally {
      created.mockRestore();
      aborted.mockRestore();
    }
  });
});
