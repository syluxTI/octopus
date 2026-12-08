import path from 'node:path';
import type { Readable } from 'node:stream';
import { Injectable } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import type { Env } from '../../config/env.js';
import { LocalStorageDriver } from './local-storage.driver.js';
import { createS3Client, S3StorageDriver } from './s3-storage.driver.js';
import type {
  ByteRange,
  ObjectHead,
  ObjectStream,
  PutObjectOptions,
  StorageDriver,
  StoredPart,
  TempFile,
  UploadedPart,
} from './storage.types.js';

/** Raiz do repositório: este arquivo fica em apps/api/{src,dist,.dev-dist}/infra/storage. */
const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');

/** Pasta do driver local: STORAGE_LOCAL_DIR absoluta ou relativa à raiz do repositório. */
export function resolveLocalStorageDir(dir: string): string {
  return path.isAbsolute(dir) ? path.normalize(dir) : path.resolve(REPO_ROOT, dir);
}

export function createStorageDriver(env: Env): StorageDriver {
  if (env.STORAGE_DRIVER === 's3') {
    if (!env.S3_BUCKET) throw new Error('STORAGE_DRIVER=s3 exige S3_BUCKET');
    return new S3StorageDriver({ bucket: env.S3_BUCKET, client: createS3Client(env) });
  }
  return new LocalStorageDriver(resolveLocalStorageDir(env.STORAGE_LOCAL_DIR));
}

/**
 * Armazenamento dos vídeos e miniaturas. Escolhe o driver por STORAGE_DRIVER (`local` ou `s3`) e expõe a mesma
 * interface nos dois (ver `StorageDriver` em storage.types.ts para o detalhe de cada método).
 *
 * As chaves são geradas pela aplicação no formato `segmento/segmento/arquivo.ext` (letras, números, ".", "_" e
 * "-"); nunca use o nome de arquivo enviado pelo usuário como chave.
 */
@Injectable()
export class StorageService implements StorageDriver {
  /** Driver em uso. */
  readonly driverName: Env['STORAGE_DRIVER'];
  private readonly driver: StorageDriver;

  constructor(config: AppConfig) {
    this.driverName = config.env.STORAGE_DRIVER;
    this.driver = createStorageDriver(config.env);
  }

  putObject(key: string, body: Buffer | Readable, options: PutObjectOptions): Promise<void> {
    return this.driver.putObject(key, body, options);
  }

  getObjectStream(key: string, range?: ByteRange): Promise<ObjectStream> {
    return this.driver.getObjectStream(key, range);
  }

  headObject(key: string): Promise<ObjectHead | null> {
    return this.driver.headObject(key);
  }

  deleteObject(key: string): Promise<void> {
    return this.driver.deleteObject(key);
  }

  getSignedReadUrl(key: string, ttlSeconds: number): Promise<string | null> {
    return this.driver.getSignedReadUrl(key, ttlSeconds);
  }

  downloadToTempFile(key: string): Promise<TempFile> {
    return this.driver.downloadToTempFile(key);
  }

  createMultipartUpload(key: string, contentType: string): Promise<{ uploadId: string }> {
    return this.driver.createMultipartUpload(key, contentType);
  }

  getPartUploadUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    ttlSeconds: number,
    sizeBytes: number,
  ): Promise<string | null> {
    return this.driver.getPartUploadUrl(key, uploadId, partNumber, ttlSeconds, sizeBytes);
  }

  writePart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: Buffer | Readable,
  ): Promise<{ etag: string }> {
    return this.driver.writePart(key, uploadId, partNumber, body);
  }

  listParts(key: string, uploadId: string): Promise<StoredPart[]> {
    return this.driver.listParts(key, uploadId);
  }

  completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]): Promise<{ size: number }> {
    return this.driver.completeMultipartUpload(key, uploadId, parts);
  }

  abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    return this.driver.abortMultipartUpload(key, uploadId);
  }
}
