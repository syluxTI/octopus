import path from 'node:path';
import type { Readable } from 'node:stream';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { AppConfig } from '../../config/app-config.js';
import type { Env } from '../../config/env.js';
import { LocalStorageDriver } from './local-storage.driver.js';
import { createS3Client, S3StorageDriver } from './s3-storage.driver.js';
import type {
  BrowserUploadAccess,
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

/** Origens de onde o navegador envia os vídeos: o endereço do sistema e, fora de produção, as de CORS_ORIGINS. */
export function browserOrigins(config: AppConfig): string[] {
  const extra =
    !config.isProduction && config.env.CORS_ORIGINS
      ? config.env.CORS_ORIGINS.split(',').map((origin) => origin.trim())
      : [];
  return [...new Set([config.appOrigin, ...extra.filter((origin) => origin.length > 0)])];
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
export class StorageService implements StorageDriver, OnModuleInit {
  /** Driver em uso. */
  readonly driverName: Env['STORAGE_DRIVER'];
  private readonly driver: StorageDriver;
  private readonly logger = new Logger(StorageService.name);
  private browserUploadSetup: Promise<BrowserUploadAccess | null> = Promise.resolve(null);

  constructor(private readonly config: AppConfig) {
    this.driverName = config.env.STORAGE_DRIVER;
    this.driver = createStorageDriver(config.env);
  }

  /**
   * Com S3, o navegador envia as partes do vídeo direto para o bucket: na subida da API a regra de CORS é
   * conferida/gravada em segundo plano (não atrasa nem impede a subida). Se o provedor recusar e o navegador não
   * passar na pré-verificação, fica um aviso no log com a regra a criar à mão.
   */
  onModuleInit(): void {
    if (!this.config.runsHttp || !this.driver.ensureBrowserUploadAccess) return;
    this.browserUploadSetup = this.prepareBrowserUpload(browserOrigins(this.config));
  }

  /** Resultado da preparação do envio direto feita na subida (null: driver local ou processo sem HTTP). */
  get browserUploadAccess(): Promise<BrowserUploadAccess | null> {
    return this.browserUploadSetup;
  }

  /** Confere/grava o CORS do bucket para estas origens e registra o resultado no log. Nunca lança. */
  async prepareBrowserUpload(origins: string[]): Promise<BrowserUploadAccess | null> {
    if (!this.driver.ensureBrowserUploadAccess) return null;
    const result = await this.driver.ensureBrowserUploadAccess(origins);
    const list = origins.join(', ');
    switch (result.status) {
      case 'updated':
        this.logger.log(`CORS do bucket gravado para o envio direto dos vídeos (origens: ${list})`);
        break;
      case 'verified':
        this.logger.log(
          `CORS do bucket não pôde ser gravado pela API (${result.reason ?? 'sem detalhe'}), mas o envio direto ` +
            `já é aceito para ${list}`,
        );
        break;
      case 'failed':
        this.logger.warn(
          `O bucket NÃO aceita o envio direto dos vídeos pelo navegador e a API não conseguiu gravar o CORS ` +
            `(${result.reason ?? 'sem detalhe'}). Crie esta regra de CORS no bucket, no painel do provedor: ` +
            JSON.stringify([result.rule]),
        );
        break;
      default:
        break;
    }
    return result;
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
