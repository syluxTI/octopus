import path from 'node:path';
import { Readable } from 'node:stream';
import { Injectable, Logger } from '@nestjs/common';
import {
  type CreateUploadRequest,
  type MediaAsset as MediaAssetDto,
  MEDIA_EXTENSIONS,
  type UploadPartResponse,
  type UploadSession,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { AppConfig } from '../../config/app-config.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AmqpService } from '../../infra/amqp/amqp.service.js';
import { QUEUES } from '../../infra/amqp/topology.js';
import { type DbClient, PrismaService } from '../../infra/prisma/prisma.service.js';
import { RealtimeBus } from '../../infra/realtime/realtime-bus.js';
import { StorageService } from '../../infra/storage/storage.service.js';
import { StorageError, type StoredPart } from '../../infra/storage/storage.types.js';
import { AuditService } from '../audit/audit.service.js';
import { MediaFilesService } from './media-files.service.js';
import { isVertical, notVerticalReason, type ProbeOutcome, type VideoProperties } from './media-probe.js';
import { MediaProbeService } from './media-probe.service.js';
import { findMedia, type MediaRow, mediaSelect, toMediaAssetDto } from './media-view.js';
import {
  expectedPartSize,
  type MediaExtension,
  newStorageKey,
  planParts,
  readUploadState,
  type UploadState,
} from './upload-state.js';

const HOUR_MS = 3_600_000;
const MEBIBYTE = 1024 * 1024;
/** Quantos números de parte cabem no `meta` do erro de conclusão (o front reenvia essas e conclui de novo). */
const MAX_REPORTED_PARTS = 100;

type RejectionCode = 'MEDIA_NOT_VERTICAL' | 'MEDIA_INVALID';

type Verdict =
  | { ok: true; properties: VideoProperties }
  | { ok: false; code: RejectionCode; reason: string; properties: VideoProperties | null };

class PartTooLargeError extends Error {}

/**
 * Envio dos vídeos em partes e validação na conclusão (RF-07, RN-01). Fluxo e regras no cabeçalho de
 * packages/shared/src/contracts/media.ts.
 *
 * Situações: UPLOADING (recebendo partes) → PROCESSING (uma requisição de `complete` está montando e conferindo)
 * → READY ou REJECTED. Erro inesperado na conclusão devolve o vídeo a UPLOADING, com as partes intactas, e o
 * `complete` pode ser repetido.
 */
@Injectable()
export class MediaUploadService {
  private readonly logger = new Logger(MediaUploadService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly config: AppConfig,
    private readonly probe: MediaProbeService,
    private readonly audit: AuditService,
    private readonly amqp: AmqpService,
    private readonly realtime: RealtimeBus,
    private readonly files: MediaFilesService,
  ) {}

  /**
   * Abre o envio: cria o vídeo em UPLOADING na área ativa e devolve o plano das partes. Cada área tem no máximo
   * MEDIA_MAX_OPEN_UPLOADS envios abertos ao mesmo tempo (RATE_LIMITED, 429): sem o teto, abrir envios em laço
   * encheria o armazenamento de partes que só a limpeza (MEDIA_UPLOAD_TTL_HOURS) recolhe.
   */
  async create(auth: AuthContext, input: CreateUploadRequest): Promise<UploadSession> {
    const { env } = this.config;
    if (input.sizeBytes > env.MEDIA_MAX_BYTES) {
      throw new AppException(
        'MEDIA_TOO_LARGE',
        413,
        `O vídeo tem ${megabytes(input.sizeBytes)}; o tamanho máximo é ${megabytes(env.MEDIA_MAX_BYTES)}.`,
        { meta: { maxBytes: env.MEDIA_MAX_BYTES } },
      );
    }
    const originalName = cleanFileName(input.fileName);
    const extension = path.extname(originalName).toLowerCase();
    if (!isMediaExtension(extension)) {
      throw new AppException('FILE_TYPE_NOT_ALLOWED', 415, 'Envie um vídeo MP4 ou MOV.');
    }

    const workspaceId = auth.workspace.id;
    // Conferência barata, antes de tocar no armazenamento; a que vale é a de dentro da transação, sob a trava.
    await this.assertOpenUploadSlot(this.prisma, workspaceId);

    const plan = planParts(input.sizeBytes, env.MEDIA_PART_BYTES);
    const { partSize, partCount } = plan;
    const storageKey = newStorageKey(workspaceId, extension);
    const expiresAt = new Date(Date.now() + env.MEDIA_UPLOAD_TTL_HOURS * HOUR_MS);
    const { uploadId } = await this.storage.createMultipartUpload(storageKey, input.mimeType);
    try {
      const ttlSeconds = env.MEDIA_UPLOAD_TTL_HOURS * 3600;
      const parts = await Promise.all(
        Array.from({ length: partCount }, async (_item, index) => ({
          partNumber: index + 1,
          // A URL de envio direto só aceita a parte com o tamanho exato previsto para ela (a última é menor).
          uploadUrl: await this.storage.getPartUploadUrl(
            storageKey,
            uploadId,
            index + 1,
            ttlSeconds,
            expectedPartSize(plan, input.sizeBytes, index + 1),
          ),
        })),
      );
      const uploadState: UploadState = { uploadId, partSize, partCount, expiresAt: expiresAt.toISOString() };
      const asset = await this.prisma.$transaction(async (tx) => {
        // Uma abertura por vez em cada área: duas requisições simultâneas não passam juntas pela última vaga.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`octopus:media-open-uploads:${workspaceId}`}, 0))`;
        await this.assertOpenUploadSlot(tx, workspaceId);
        return tx.mediaAsset.create({
          data: {
            workspaceId,
            uploadedById: auth.user.id,
            originalName,
            storageKey,
            sizeBytes: BigInt(input.sizeBytes),
            mimeType: input.mimeType,
            status: 'UPLOADING',
            uploadState,
          },
          select: { id: true },
        });
      });
      return { id: asset.id, partSize, partCount, parts, expiresAt: expiresAt.toISOString() };
    } catch (error) {
      await this.storage.abortMultipartUpload(storageKey, uploadId).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Recusa a abertura quando a área já tem MEDIA_MAX_OPEN_UPLOADS envios abertos: os que ainda não foram
   * concluídos (UPLOADING ou em conclusão, PROCESSING) nem descartados (cancelados ou recolhidos pela limpeza).
   */
  private async assertOpenUploadSlot(db: DbClient, workspaceId: string): Promise<void> {
    const max = this.config.env.MEDIA_MAX_OPEN_UPLOADS;
    const open = await db.mediaAsset.count({
      where: { workspaceId, status: { in: ['UPLOADING', 'PROCESSING'] } },
    });
    if (open < max) return;
    throw new AppException(
      'RATE_LIMITED',
      429,
      `Esta área de trabalho já tem ${open} envios de vídeo em andamento (o máximo é ${max}). ` +
        'Conclua ou cancele os envios abertos antes de começar outro.',
      { meta: { maxOpenUploads: max, openUploads: open } },
    );
  }

  /**
   * Grava uma parte recebida pela API (armazenamento sem URL pré-assinada). O corpo vai em fluxo para o
   * armazenamento, cortado no tamanho que a parte pode ter. Reenviar a mesma parte a substitui.
   */
  async writePart(
    auth: AuthContext,
    id: string,
    partNumber: number,
    request: Request,
  ): Promise<UploadPartResponse> {
    const asset = await findMedia(this.prisma, auth.workspace.id, id);
    const upload = this.openUpload(asset);
    if (partNumber > upload.partCount) {
      const message = `Este envio tem ${upload.partCount} parte(s): a parte ${partNumber} não existe.`;
      throw new AppException('VALIDATION_ERROR', 422, message, {
        details: [{ path: 'partNumber', message }],
      });
    }
    const limit = expectedPartSize(upload, Number(asset.sizeBytes), partNumber);
    const tooLarge = (): AppException =>
      new AppException('PAYLOAD_TOO_LARGE', 413, `A parte ${partNumber} pode ter no máximo ${limit} bytes.`, {
        meta: { partNumber, maxBytes: limit },
      });
    // Quando o navegador informa o tamanho, recusa antes de ler (e sem trocar uma parte boa por uma vazia).
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      await discardBody(request, this.config.env.MEDIA_PART_BYTES * 2);
      throw tooLarge();
    }
    if (declared === 0) {
      throw new AppException('VALIDATION_ERROR', 422, `A parte ${partNumber} chegou vazia.`);
    }

    const counter = { received: 0 };
    try {
      await this.storage.writePart(
        asset.storageKey,
        upload.uploadId,
        partNumber,
        Readable.from(limitedBody(request, limit, counter), { objectMode: false }),
      );
    } catch (error) {
      if (error instanceof PartTooLargeError) throw tooLarge();
      if (error instanceof StorageError && error.code === 'INVALID_UPLOAD') throw uploadClosed();
      if (request.destroyed) {
        throw new AppException('VALIDATION_ERROR', 400, 'O envio da parte foi interrompido.');
      }
      throw error;
    }
    return { partNumber, received: counter.received };
  }

  /**
   * Conclui o envio: confere as partes no armazenamento, monta o arquivo, lê as propriedades e valida.
   * Repetir a chamada é seguro: vídeo já aprovado devolve o mesmo vídeo; já recusado devolve a mesma recusa; e
   * duas chamadas ao mesmo tempo não montam duas vezes (só uma passa de UPLOADING para PROCESSING).
   */
  async complete(auth: AuthContext, id: string, request: Request): Promise<MediaAssetDto> {
    const workspaceId = auth.workspace.id;
    const asset = await findMedia(this.prisma, workspaceId, id);
    const settled = this.settledResult(asset);
    if (settled) return settled;
    const upload = this.openUpload(asset);

    const claimed = await this.prisma.mediaAsset.updateMany({
      where: { id, workspaceId, status: 'UPLOADING' },
      data: { status: 'PROCESSING' },
    });
    if (claimed.count === 0) {
      // Outra requisição chegou primeiro (ou o envio foi cancelado: `findMedia` responde 404).
      const latest = await findMedia(this.prisma, workspaceId, id);
      return this.settledResult(latest) ?? raise(completionInProgress());
    }

    let verdict: Verdict;
    let ready: MediaRow | undefined;
    try {
      await this.assemble(asset, upload);
      verdict = this.judge(await this.inspect(asset.storageKey));
      if (verdict.ok) ready = await this.approve(auth, id, verdict.properties, request);
      else await this.reject(auth, id, verdict, request);
    } catch (error) {
      // Nada foi decidido: devolve o envio a UPLOADING para que o `complete` possa ser repetido. Se a decisão já
      // foi gravada (READY/REJECTED), este update não encontra o registro em PROCESSING e não faz nada.
      await this.prisma.mediaAsset
        .updateMany({ where: { id, status: 'PROCESSING' }, data: { status: 'UPLOADING' } })
        .catch(() => undefined);
      throw error;
    }

    if (!verdict.ok) {
      await this.storage
        .deleteObject(asset.storageKey)
        .catch((error: unknown) =>
          this.logger.warn(`Arquivo recusado não apagado (${id}): ${describe(error)}`),
        );
      await this.realtime.publish({
        type: 'media.updated',
        workspaceId,
        at: new Date().toISOString(),
        mediaAssetId: id,
      });
      throw new AppException(verdict.code, 422, verdict.reason);
    }
    try {
      await this.amqp.publish(QUEUES.MEDIA_PROCESS, { mediaAssetId: id });
    } catch (error) {
      // O vídeo está aprovado e pode ser publicado; só fica sem miniatura.
      this.logger.warn(`Miniatura não enfileirada (${id}): ${describe(error)}`);
    }
    return toMediaAssetDto(ready as MediaRow);
  }

  /** Cancela um envio em andamento: apaga o registro e as partes. */
  async cancel(auth: AuthContext, id: string): Promise<void> {
    const asset = await findMedia(this.prisma, auth.workspace.id, id);
    if (asset.status === 'PROCESSING') throw completionInProgress();
    if (asset.status !== 'UPLOADING') throw uploadClosed();
    const removed = await this.prisma.mediaAsset.deleteMany({
      where: { id, workspaceId: auth.workspace.id, status: 'UPLOADING' },
    });
    if (removed.count === 0) throw uploadClosed();
    await this.files.discard(asset);
  }

  // ── Conclusão ──────────────────────────────────────────────────────────────

  /** Resultado de um envio que já foi decidido, ou undefined se ele ainda está aberto. */
  private settledResult(asset: MediaRow): MediaAssetDto | undefined {
    switch (asset.status) {
      case 'UPLOADING':
        return undefined;
      case 'READY':
        return toMediaAssetDto(asset);
      case 'PROCESSING':
        throw completionInProgress();
      case 'REJECTED': {
        // A mesma recusa da primeira chamada. Só a recusa por proporção guarda largura e altura fora da regra.
        const { width, height } = asset;
        const notVertical =
          width !== null &&
          height !== null &&
          !isVertical(width, height, this.config.env.MEDIA_RATIO_TOLERANCE_PERCENT);
        throw new AppException(
          notVertical ? 'MEDIA_NOT_VERTICAL' : 'MEDIA_INVALID',
          422,
          asset.rejectionReason ?? 'O vídeo foi recusado.',
        );
      }
      default:
        throw uploadClosed();
    }
  }

  /** Estado de um envio que ainda aceita partes e conclusão; senão, UPLOAD_INVALID_STATE. */
  private openUpload(asset: MediaRow): UploadState {
    if (asset.status === 'PROCESSING') throw completionInProgress();
    const upload = asset.status === 'UPLOADING' ? readUploadState(asset.uploadState) : null;
    if (!upload) throw uploadClosed();
    if (new Date(upload.expiresAt).getTime() <= Date.now()) {
      throw new AppException(
        'UPLOAD_INVALID_STATE',
        409,
        'O prazo deste envio terminou. Envie o vídeo novamente.',
      );
    }
    return upload;
  }

  /** Confere as partes no armazenamento e monta o arquivo. Parte faltando ou incompleta não destrói o envio. */
  private async assemble(asset: MediaRow, upload: UploadState): Promise<void> {
    const sizeBytes = Number(asset.sizeBytes);
    let stored: StoredPart[];
    try {
      stored = await this.storage.listParts(asset.storageKey, upload.uploadId);
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'INVALID_UPLOAD') throw error;
      // Uma conclusão anterior foi interrompida depois de montar o arquivo: segue para a leitura das propriedades.
      const head = await this.storage.headObject(asset.storageKey);
      if (head?.size === sizeBytes) return;
      throw new AppException(
        'UPLOAD_INVALID_STATE',
        409,
        'As partes deste envio não estão mais no armazenamento. Envie o vídeo novamente.',
      );
    }

    const byNumber = new Map(stored.map((part) => [part.partNumber, part]));
    const parts: StoredPart[] = [];
    const missingParts: number[] = [];
    const invalidParts: number[] = [];
    for (let partNumber = 1; partNumber <= upload.partCount; partNumber += 1) {
      const part = byNumber.get(partNumber);
      if (!part) missingParts.push(partNumber);
      else if (part.size !== expectedPartSize(upload, sizeBytes, partNumber)) invalidParts.push(partNumber);
      else parts.push(part);
    }
    if (missingParts.length > 0 || invalidParts.length > 0) {
      const pending = missingParts.length + invalidParts.length;
      throw new AppException(
        'UPLOAD_INVALID_STATE',
        409,
        pending === 1
          ? 'O envio está incompleto: falta 1 parte do arquivo. Reenvie a parte e conclua de novo.'
          : `O envio está incompleto: faltam ${pending} partes do arquivo. Reenvie as partes e conclua de novo.`,
        {
          meta: {
            missingParts: missingParts.slice(0, MAX_REPORTED_PARTS),
            invalidParts: invalidParts.slice(0, MAX_REPORTED_PARTS),
          },
        },
      );
    }

    try {
      // As partes conferidas somam exatamente `sizeBytes` (cada uma tem o tamanho esperado).
      await this.storage.completeMultipartUpload(asset.storageKey, upload.uploadId, parts);
    } catch (error) {
      if (
        error instanceof StorageError &&
        (error.code === 'INVALID_PART' || error.code === 'INVALID_UPLOAD')
      ) {
        // Uma parte foi reenviada (ou o envio cancelado) enquanto o arquivo era montado.
        throw new AppException(
          'UPLOAD_INVALID_STATE',
          409,
          'As partes mudaram durante a conclusão do envio. Conclua de novo.',
        );
      }
      throw error;
    }
  }

  private async inspect(storageKey: string): Promise<ProbeOutcome> {
    const file = await this.storage.downloadToTempFile(storageKey);
    try {
      return await this.probe.probe(file.path);
    } finally {
      await file.cleanup();
    }
  }

  /** Vale o que o ffprobe encontrou no arquivo, não o tipo que o navegador informou. */
  private judge(outcome: ProbeOutcome): Verdict {
    if (outcome.kind === 'invalid') {
      return { ok: false, code: 'MEDIA_INVALID', reason: outcome.reason, properties: null };
    }
    const { properties } = outcome;
    if (!isVertical(properties.width, properties.height, this.config.env.MEDIA_RATIO_TOLERANCE_PERCENT)) {
      return {
        ok: false,
        code: 'MEDIA_NOT_VERTICAL',
        reason: notVerticalReason(properties.width, properties.height),
        properties,
      };
    }
    return { ok: true, properties };
  }

  private approve(
    auth: AuthContext,
    id: string,
    properties: VideoProperties,
    request: Request,
  ): Promise<MediaRow> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.mediaAsset.updateMany({
        where: { id, status: 'PROCESSING' },
        data: { ...properties, status: 'READY', rejectionReason: null, uploadState: Prisma.DbNull },
      });
      if (updated.count === 0) throw new Error(`O vídeo ${id} saiu de PROCESSING durante a conclusão`);
      await this.audit.record(
        {
          action: 'media.uploaded',
          auth,
          entity: 'media',
          entityId: id,
          meta: {
            durationMs: properties.durationMs,
            width: properties.width,
            height: properties.height,
            container: properties.container,
          },
          request,
        },
        tx,
      );
      return tx.mediaAsset.findUniqueOrThrow({ where: { id }, select: mediaSelect });
    });
  }

  private async reject(
    auth: AuthContext,
    id: string,
    verdict: Extract<Verdict, { ok: false }>,
    request: Request,
  ): Promise<void> {
    const { properties } = verdict;
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.mediaAsset.updateMany({
        where: { id, status: 'PROCESSING' },
        data: {
          ...(properties ?? {}),
          status: 'REJECTED',
          rejectionReason: verdict.reason,
          uploadState: Prisma.DbNull,
        },
      });
      if (updated.count === 0) throw new Error(`O vídeo ${id} saiu de PROCESSING durante a conclusão`);
      await this.audit.record(
        {
          action: 'media.rejected',
          auth,
          entity: 'media',
          entityId: id,
          meta: {
            reason: verdict.code,
            ...(properties ? { width: properties.width, height: properties.height } : {}),
          },
          request,
        },
        tx,
      );
    });
  }
}

/** Repassa o corpo da requisição contando os bytes; interrompe (sem derrubar a conexão) se passar do limite. */
async function* limitedBody(
  request: Request,
  limit: number,
  counter: { received: number },
): AsyncGenerator<Buffer> {
  // `destroyOnReturn: false`: ao parar no meio a requisição continua viva para a resposta de erro sair.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = chunk as Buffer;
    counter.received += buffer.length;
    if (counter.received > limit) throw new PartTooLargeError();
    yield buffer;
  }
}

/**
 * Lê e descarta o corpo de uma requisição que será recusada, até `maxBytes` ou 10 s. Responder com o cliente
 * ainda enviando faz a conexão ser derrubada antes de ele ler a resposta (no Windows, sempre; atrás de alguns
 * proxies, às vezes) — e o navegador mostraria "falha de rede" no lugar do motivo da recusa. Corpo maior que o
 * teto não é lido até o fim: aí a conexão cai mesmo.
 */
async function discardBody(request: Request, maxBytes: number): Promise<void> {
  if (request.readableEnded || request.destroyed) return;
  await new Promise<void>((resolve) => {
    let received = 0;
    const finish = (): void => {
      clearTimeout(timer);
      request.off('data', onData);
      request.off('end', finish);
      request.off('error', finish);
      request.off('close', finish);
      resolve();
    };
    const onData = (chunk: Buffer): void => {
      received += chunk.length;
      if (received > maxBytes) {
        request.pause();
        finish();
      }
    };
    const timer = setTimeout(finish, 10_000);
    request.on('data', onData);
    request.once('end', finish);
    request.once('error', finish);
    request.once('close', finish);
  });
}

function isMediaExtension(extension: string): extension is MediaExtension {
  return (MEDIA_EXTENSIONS as readonly string[]).includes(extension);
}

/** Só o nome (sem pasta) e sem caracteres de controle. É exibido na tela; nunca vira caminho nem chave. */
function cleanFileName(fileName: string): string {
  const base = fileName.split(/[/\\]/).at(-1) ?? '';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

function megabytes(bytes: number): string {
  const value = bytes / MEBIBYTE;
  const formatted = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: value < 10 ? 1 : 0 }).format(
    value,
  );
  return `${formatted} MB`;
}

function uploadClosed(): AppException {
  return new AppException('UPLOAD_INVALID_STATE', 409, 'Este envio já foi concluído ou cancelado.');
}

function completionInProgress(): AppException {
  return new AppException(
    'UPLOAD_INVALID_STATE',
    409,
    'Este envio já está sendo concluído. Aguarde alguns instantes.',
  );
}

function raise(error: Error): never {
  throw error;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
