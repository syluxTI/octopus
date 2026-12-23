import { Injectable } from '@nestjs/common';
import {
  buildPaginated,
  type MediaAsset as MediaAssetDto,
  type MediaListQuery,
  type MediaListResponse,
} from '@octopus/shared';
import type { Request } from 'express';
import { AppException } from '../../common/app-exception.js';
import type { AuthContext } from '../../common/auth/auth.types.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../infra/prisma/prisma.service.js';
import { StorageService } from '../../infra/storage/storage.service.js';
import { type ByteRange, type ObjectStream, StorageError } from '../../infra/storage/storage.types.js';
import { AuditService } from '../audit/audit.service.js';
import { MediaFilesService } from './media-files.service.js';
import {
  findMedia,
  findMediaForFile,
  MEDIA_NOT_FOUND_MESSAGE,
  mediaSelect,
  toMediaAssetDto,
} from './media-view.js';

/** Validade do endereço assinado da prévia (armazenamento S3). */
export const CONTENT_URL_TTL_SECONDS = 600;

/** O arquivo saiu para liberar espaço (decisão P6): o histórico, a miniatura e as métricas continuam. */
export const MEDIA_PURGED_MESSAGE =
  'O arquivo deste vídeo foi removido para liberar espaço. O histórico e os resultados continuam disponíveis.';

const IN_USE_MESSAGE = 'Este vídeo já foi usado em uma publicação e não pode ser apagado.';

/** De onde sai o conteúdo do vídeo: endereço assinado do armazenamento ou leitura pela própria API. */
export type MediaContent =
  | { kind: 'redirect'; url: string }
  | {
      kind: 'stream';
      size: number;
      mimeType: string;
      /** Abre o arquivo (inteiro ou um intervalo). Lança `StorageError` INVALID_RANGE se o intervalo não cabe. */
      open(range?: ByteRange): Promise<ObjectStream>;
    };

/** Lista, detalhe, prévia e exclusão dos vídeos da área de trabalho ativa. */
@Injectable()
export class MediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly files: MediaFilesService,
  ) {}

  async list(auth: AuthContext, query: MediaListQuery): Promise<MediaListResponse> {
    const where: Prisma.MediaAssetWhereInput = {
      workspaceId: auth.workspace.id,
      ...(query.status ? { status: query.status } : {}),
      ...(query.search ? { originalName: { contains: query.search, mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.mediaAsset.findMany({
        where,
        select: mediaSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.mediaAsset.count({ where }),
    ]);
    return buildPaginated(rows.map(toMediaAssetDto), total, query.page, query.pageSize);
  }

  async get(auth: AuthContext, id: string): Promise<MediaAssetDto> {
    return toMediaAssetDto(await findMedia(this.prisma, auth.workspace.id, id));
  }

  /** Miniatura (JPEG). 404 enquanto ela não existe. */
  async openThumbnail(auth: AuthContext, id: string): Promise<ObjectStream> {
    const asset = await findMediaForFile(this.prisma, auth, id);
    const notFound = (): AppException =>
      new AppException('NOT_FOUND', 404, 'Miniatura ainda não disponível.');
    if (!asset.thumbnailKey) throw notFound();
    try {
      return await this.storage.getObjectStream(asset.thumbnailKey);
    } catch (error) {
      if (error instanceof StorageError && error.code === 'NOT_FOUND') throw notFound();
      throw error;
    }
  }

  /** Conteúdo do vídeo para a prévia. Só vídeos READY têm arquivo. */
  async openContent(auth: AuthContext, id: string): Promise<MediaContent> {
    const asset = await findMediaForFile(this.prisma, auth, id);
    if (asset.status !== 'READY') {
      throw new AppException('MEDIA_NOT_READY', 409, 'Este vídeo não está disponível para reprodução.');
    }
    if (asset.purgedAt) throw new AppException('MEDIA_PURGED', 410, MEDIA_PURGED_MESSAGE);
    const { storageKey } = asset;
    const url = await this.storage.getSignedReadUrl(storageKey, CONTENT_URL_TTL_SECONDS);
    if (url) return { kind: 'redirect', url };
    return {
      kind: 'stream',
      size: Number(asset.sizeBytes),
      mimeType: asset.mimeType,
      open: async (range) => {
        try {
          return await this.storage.getObjectStream(storageKey, range);
        } catch (error) {
          if (error instanceof StorageError && error.code === 'NOT_FOUND') {
            throw new AppException('NOT_FOUND', 404, MEDIA_NOT_FOUND_MESSAGE);
          }
          throw error;
        }
      },
    };
  }

  /**
   * Apaga o vídeo (registro, arquivo e miniatura; se ainda estava em envio, aborta as partes). Vídeo usado em
   * publicação não pode ser apagado: a Biblioteca e as entregas dependem dele.
   */
  async remove(auth: AuthContext, id: string, request: Request): Promise<void> {
    const workspaceId = auth.workspace.id;
    const asset = await findMedia(this.prisma, workspaceId, id);
    if (asset.status === 'PROCESSING') {
      throw new AppException(
        'UPLOAD_INVALID_STATE',
        409,
        'O envio deste vídeo está sendo concluído. Tente apagar de novo em instantes.',
      );
    }
    if (asset._count.publications > 0) throw new AppException('MEDIA_IN_USE', 409, IN_USE_MESSAGE);
    try {
      await this.prisma.$transaction(async (tx) => {
        const removed = await tx.mediaAsset.deleteMany({
          where: { id, workspaceId, status: { not: 'PROCESSING' } },
        });
        // Outra requisição apagou primeiro, ou uma conclusão começou neste instante.
        if (removed.count === 0) throw new AppException('NOT_FOUND', 404, MEDIA_NOT_FOUND_MESSAGE);
        await this.audit.record(
          {
            action: 'media.deleted',
            auth,
            entity: 'media',
            entityId: id,
            meta: { status: asset.status, sizeBytes: Number(asset.sizeBytes) },
            request,
          },
          tx,
        );
      });
    } catch (error) {
      // Uma publicação com este vídeo foi criada entre a conferência e a exclusão (chave estrangeira).
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new AppException('MEDIA_IN_USE', 409, IN_USE_MESSAGE);
      }
      throw error;
    }
    await this.files.discard(asset);
  }
}
