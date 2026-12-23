import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from '@nestjs/common';
import { PHOTO_MAX_BYTES, PHOTO_MIME_TYPES } from '@octopus/shared';
import { catchError, type Observable, throwError } from 'rxjs';
import { AppException } from '../../common/app-exception.js';

export type PhotoMime = (typeof PHOTO_MIME_TYPES)[number];

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Tipo da imagem pelo CONTEÚDO (assinatura dos primeiros bytes). O nome do arquivo e o Content-Type informados
 * pelo navegador não são confiáveis e são ignorados. Devolve null para qualquer coisa que não seja JPEG, PNG ou WebP.
 */
export function sniffPhotoMime(buffer: Buffer): PhotoMime | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)
    return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  if (
    buffer.length >= 12 &&
    buffer.toString('latin1', 0, 4) === 'RIFF' &&
    buffer.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

const MEBIBYTE = 1024 * 1024;
export const PHOTO_TOO_LARGE_MESSAGE = `A foto pode ter no máximo ${PHOTO_MAX_BYTES / MEBIBYTE} MB.`;
export const PHOTO_TYPE_MESSAGE = 'Envie uma imagem JPEG, PNG ou WebP.';

/** Opções do multer (em memória): um arquivo de até PHOTO_MAX_BYTES. */
export const PHOTO_UPLOAD_LIMITS = { fileSize: PHOTO_MAX_BYTES, files: 1, fields: 5, parts: 8 } as const;

/** Converte os erros do multer nos códigos do contrato (arquivo grande demais, envio malformado). */
@Injectable()
export class PhotoUploadErrorInterceptor implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (error instanceof AppException) return throwError(() => error);
        const status =
          (error as { getStatus?: () => number }).getStatus?.() ?? (error as { status?: number }).status;
        if (status === 413) {
          return throwError(() => new AppException('FILE_TOO_LARGE', 413, PHOTO_TOO_LARGE_MESSAGE));
        }
        if (status === 400) {
          return throwError(
            () =>
              new AppException(
                'VALIDATION_ERROR',
                422,
                'Envio inválido: anexe um único arquivo no campo "file".',
              ),
          );
        }
        return throwError(() => error);
      }),
    );
  }
}
