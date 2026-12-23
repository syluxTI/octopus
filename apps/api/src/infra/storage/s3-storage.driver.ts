import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  type CORSRule,
  DeleteObjectCommand,
  GetBucketCorsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Env } from '../../config/env.js';
import {
  assertPartList,
  assertPartNumber,
  type BrowserUploadAccess,
  type BrowserUploadCorsRule,
  type ByteRange,
  type ObjectHead,
  type ObjectStream,
  parseStorageKey,
  type PutObjectOptions,
  MAX_PART_NUMBER,
  type StorageDriver,
  StorageError,
  type StoredPart,
  type TempFile,
  type UploadedPart,
} from './storage.types.js';

const DEFAULT_CONTENT_TYPE = 'application/octet-stream';
/** Prazo de cada chamada da pré-verificação de CORS (não pode segurar a subida do processo). */
const CORS_PROBE_TIMEOUT_MS = 10_000;

/**
 * Regra de CORS do envio direto: o navegador faz `PUT` de cada parte no endereço assinado (método que sempre
 * passa por pré-verificação) e, para conferir a parte, pode ler o `ETag` da resposta. `GET`/`HEAD` deixam a
 * tela ler um vídeo pelo endereço assinado com `fetch`. Liberar a origem não abre o bucket: toda requisição
 * continua precisando de endereço assinado.
 */
export function browserUploadCorsRule(origins: string[]): BrowserUploadCorsRule {
  return {
    AllowedOrigins: [...new Set(origins)],
    AllowedMethods: ['PUT', 'GET', 'HEAD'],
    AllowedHeaders: ['*'],
    ExposeHeaders: ['ETag'],
    MaxAgeSeconds: 3600,
  };
}

export type S3Env = Pick<
  Env,
  | 'S3_ENDPOINT'
  | 'S3_REGION'
  | 'S3_BUCKET'
  | 'S3_ACCESS_KEY_ID'
  | 'S3_SECRET_ACCESS_KEY'
  | 'S3_FORCE_PATH_STYLE'
>;

/** Cliente S3 (SDK v3) para qualquer serviço compatível (AWS S3, Cloudflare R2, MinIO, bucket do Railway...). */
export function createS3Client(env: S3Env): S3Client {
  if (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
    throw new Error('STORAGE_DRIVER=s3 exige S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY');
  }
  return new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
    // Serviços compatíveis nem sempre aceitam os checksums extras que o SDK passou a enviar por padrão, e eles
    // entrariam nas URLs pré-assinadas (o navegador não teria como cumprir).
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

export interface S3StorageDriverOptions {
  bucket: string;
  client: S3Client;
  /** Envio de corpo sem tamanho conhecido (padrão: `Upload` do @aws-sdk/lib-storage). Os testes substituem. */
  uploadStream?: (params: {
    Bucket: string;
    Key: string;
    Body: Readable;
    ContentType: string;
  }) => Promise<void>;
}

/**
 * Armazenamento em bucket compatível com S3. O navegador envia as partes direto para o bucket pelas URLs
 * pré-assinadas de `getPartUploadUrl` — para isso o bucket precisa de CORS liberando PUT da origem do sistema
 * e expondo o cabeçalho `ETag`: `ensureBrowserUploadAccess` grava essa regra na subida (ou diz qual criar à mão).
 */
export class S3StorageDriver implements StorageDriver {
  private readonly bucket: string;
  private readonly client: S3Client;
  private readonly uploadStream: NonNullable<S3StorageDriverOptions['uploadStream']>;

  constructor(options: S3StorageDriverOptions) {
    this.bucket = options.bucket;
    this.client = options.client;
    this.uploadStream =
      options.uploadStream ??
      (async (params) => {
        await new Upload({ client: this.client, params }).done();
      });
  }

  async putObject(key: string, body: Buffer | Readable, options: PutObjectOptions): Promise<void> {
    parseStorageKey(key);
    const ContentType = options.contentType || DEFAULT_CONTENT_TYPE;
    if (Buffer.isBuffer(body)) {
      if (options.size !== undefined && options.size !== body.length) {
        throw new StorageError(
          'SIZE_MISMATCH',
          `Tamanho recebido (${body.length}) difere do informado (${options.size})`,
        );
      }
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType,
          ContentLength: body.length,
        }),
      );
      return;
    }
    if (options.size !== undefined) {
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          ContentType,
          ContentLength: options.size,
        }),
      );
      return;
    }
    // Sem tamanho conhecido: envio em partes gerenciado pelo SDK.
    await this.uploadStream({ Bucket: this.bucket, Key: key, Body: body, ContentType });
  }

  async getObjectStream(key: string, range?: ByteRange): Promise<ObjectStream> {
    parseStorageKey(key);
    if (
      range &&
      (!Number.isInteger(range.start) ||
        range.start < 0 ||
        (range.end !== undefined && range.end < range.start))
    ) {
      throw new StorageError('INVALID_RANGE', 'Intervalo de bytes inválido');
    }
    try {
      const output = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          ...(range ? { Range: `bytes=${range.start}-${range.end ?? ''}` } : {}),
        }),
      );
      if (!output.Body) throw new StorageError('NOT_FOUND', 'Arquivo não encontrado no armazenamento');
      const size = output.ContentLength ?? 0;
      return {
        stream: output.Body as Readable,
        size,
        totalSize: totalFromContentRange(output.ContentRange) ?? size,
        contentType: output.ContentType || DEFAULT_CONTENT_TYPE,
        ...(range && output.ContentRange ? { contentRange: output.ContentRange } : {}),
      };
    } catch (error) {
      if (error instanceof StorageError) throw error;
      if (isNotFound(error))
        throw new StorageError('NOT_FOUND', 'Arquivo não encontrado no armazenamento', { cause: error });
      if (errorName(error) === 'InvalidRange' || httpStatus(error) === 416) {
        throw new StorageError('INVALID_RANGE', 'Intervalo de bytes fora do tamanho do arquivo', {
          cause: error,
        });
      }
      throw error;
    }
  }

  async headObject(key: string): Promise<ObjectHead | null> {
    parseStorageKey(key);
    try {
      const output = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: output.ContentLength ?? 0, contentType: output.ContentType || DEFAULT_CONTENT_TYPE };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async deleteObject(key: string): Promise<void> {
    parseStorageKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async getSignedReadUrl(key: string, ttlSeconds: number): Promise<string | null> {
    parseStorageKey(key);
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), {
      expiresIn: normalizeTtl(ttlSeconds),
    });
  }

  async downloadToTempFile(key: string): Promise<TempFile> {
    const segments = parseStorageKey(key);
    const dir = path.join(os.tmpdir(), `octopus-${randomUUID()}`);
    const cleanup = (): Promise<void> => rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    try {
      const { stream } = await this.getObjectStream(key);
      // Mantém o nome (e a extensão) do arquivo: o ffprobe e as redes usam a extensão como pista do formato.
      const file = path.join(dir, segments.at(-1) as string);
      await pipeline(stream, createWriteStream(file));
      return { path: file, cleanup };
    } catch (error) {
      await cleanup();
      throw error;
    }
  }

  // ── Envio em partes ────────────────────────────────────────────────────────

  async createMultipartUpload(key: string, contentType: string): Promise<{ uploadId: string }> {
    parseStorageKey(key);
    const output = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: key,
        ContentType: contentType || DEFAULT_CONTENT_TYPE,
      }),
    );
    if (!output.UploadId) throw new Error('O armazenamento não devolveu o identificador do envio');
    return { uploadId: output.UploadId };
  }

  /**
   * O tamanho exato da parte vai em `ContentLength`: com ele o SDK inclui `content-length` nos cabeçalhos
   * ASSINADOS da URL (`X-Amz-SignedHeaders=content-length;host`), e o S3 recusa o PUT com corpo de outro tamanho
   * (403 SignatureDoesNotMatch) antes de guardar um byte. O navegador não precisa de cabeçalho próprio: ele já
   * manda `Content-Length` com o tamanho do Blob.
   */
  async getPartUploadUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    ttlSeconds: number,
    sizeBytes: number,
  ): Promise<string | null> {
    parseStorageKey(key);
    assertPartNumber(partNumber);
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) {
      throw new StorageError('INVALID_PART', 'Tamanho da parte inválido');
    }
    const url = await getSignedUrl(
      this.client,
      new UploadPartCommand({
        Bucket: this.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
        ContentLength: sizeBytes,
      }),
      { expiresIn: normalizeTtl(ttlSeconds) },
    );
    // Garantia contra mudança de comportamento da biblioteca: URL sem o tamanho assinado não sai daqui.
    const signed = new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? [];
    if (!signed.includes('content-length')) {
      throw new Error('A URL de envio da parte saiu sem o tamanho assinado (content-length)');
    }
    return url;
  }

  async writePart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: Buffer | Readable,
  ): Promise<{ etag: string }> {
    parseStorageKey(key);
    assertPartNumber(partNumber);
    // O S3 exige o tamanho da parte: um Readable é lido para a memória (uma parte tem poucos MiB).
    const buffer = Buffer.isBuffer(body) ? body : await collect(body);
    try {
      const output = await this.client.send(
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: buffer,
          ContentLength: buffer.length,
        }),
      );
      if (!output.ETag) throw new Error('O armazenamento não devolveu o etag da parte');
      return { etag: output.ETag };
    } catch (error) {
      throw mapUploadError(error);
    }
  }

  async listParts(key: string, uploadId: string): Promise<StoredPart[]> {
    parseStorageKey(key);
    const parts: StoredPart[] = [];
    let marker: string | undefined;
    try {
      // O S3 devolve até 1000 partes por página. O teto de páginas é só uma proteção contra um serviço
      // compatível que repita o marcador para sempre.
      for (let page = 0; page < MAX_PART_NUMBER; page += 1) {
        const output = await this.client.send(
          new ListPartsCommand({
            Bucket: this.bucket,
            Key: key,
            UploadId: uploadId,
            ...(marker ? { PartNumberMarker: marker } : {}),
          }),
        );
        for (const part of output.Parts ?? []) {
          if (part.PartNumber === undefined || !part.ETag) continue;
          parts.push({ partNumber: part.PartNumber, etag: part.ETag, size: part.Size ?? 0 });
        }
        const next = output.IsTruncated ? output.NextPartNumberMarker : undefined;
        if (!next || next === marker) break;
        marker = next;
      }
    } catch (error) {
      throw mapUploadError(error);
    }
    return parts.sort((a, b) => a.partNumber - b.partNumber);
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: UploadedPart[],
  ): Promise<{ size: number }> {
    parseStorageKey(key);
    assertPartList(parts);
    try {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: parts.map((part) => ({ PartNumber: part.partNumber, ETag: part.etag })) },
        }),
      );
    } catch (error) {
      throw mapUploadError(error);
    }
    const head = await this.headObject(key);
    if (!head) throw new Error('O envio foi concluído, mas o arquivo não apareceu no armazenamento');
    return { size: head.size };
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    parseStorageKey(key);
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }),
      );
    } catch (error) {
      if (errorName(error) === 'NoSuchUpload' || httpStatus(error) === 404) return;
      throw error;
    }
  }

  // ── CORS do envio direto ───────────────────────────────────────────────────

  /**
   * Garante a regra de CORS do envio direto. Lê a configuração do bucket: se alguma regra já atende, não mexe;
   * senão ACRESCENTA a regra do Octopus (as regras de quem administra o bucket são mantidas; uma regra antiga do
   * próprio Octopus, de outra origem, é trocada). Provedores que não deixam gravar por aqui (chave sem permissão de
   * configuração do bucket, MinIO comunitário) caem na pré-verificação: se o navegador já passa, está pronto.
   */
  async ensureBrowserUploadAccess(origins: string[]): Promise<BrowserUploadAccess> {
    const rule = browserUploadCorsRule(origins);
    try {
      const existing = await this.readCorsRules();
      if (rule.AllowedOrigins.every((origin) => existing.some((item) => corsRuleCovers(item, origin)))) {
        return { status: 'unchanged', rule };
      }
      const kept = existing.filter((item) => !isOwnCorsRule(item, rule));
      await this.client.send(
        new PutBucketCorsCommand({
          Bucket: this.bucket,
          CORSConfiguration: { CORSRules: [...kept, rule] },
        }),
      );
      return { status: 'updated', rule };
    } catch (error) {
      const reason = describeError(error);
      const passes = await Promise.all(rule.AllowedOrigins.map((origin) => this.preflightPasses(origin)));
      return { status: passes.every(Boolean) ? 'verified' : 'failed', rule, reason };
    }
  }

  private async readCorsRules(): Promise<CORSRule[]> {
    try {
      const output = await this.client.send(new GetBucketCorsCommand({ Bucket: this.bucket }));
      return output.CORSRules ?? [];
    } catch (error) {
      // Bucket sem configuração de CORS: o S3 responde 404 NoSuchCORSConfiguration.
      if (errorName(error) === 'NoSuchCORSConfiguration' || httpStatus(error) === 404) return [];
      throw error;
    }
  }

  /**
   * Faz a pré-verificação que o navegador faria antes do PUT de uma parte (OPTIONS com `Origin` e
   * `Access-Control-Request-Method: PUT`) e diz se o bucket libera a origem. O OPTIONS não é autenticado nem
   * grava nada; a chave usada não precisa existir.
   */
  private async preflightPasses(origin: string): Promise<boolean> {
    try {
      const url = await getSignedUrl(
        this.client,
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: 'octopus-cors-check/probe.bin',
          UploadId: 'octopus-cors-check',
          PartNumber: 1,
        }),
        { expiresIn: 60 },
      );
      const response = await fetch(url, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'PUT' },
        signal: AbortSignal.timeout(CORS_PROBE_TIMEOUT_MS),
      });
      await response.arrayBuffer().catch(() => undefined);
      if (!response.ok) return false;
      const allowedOrigin = response.headers.get('access-control-allow-origin');
      if (allowedOrigin !== '*' && allowedOrigin !== origin) return false;
      const methods = response.headers.get('access-control-allow-methods');
      // Sem a lista de métodos na resposta o navegador recusaria o PUT.
      return (
        methods !== null &&
        methods.split(',').some((method) => ['PUT', '*'].includes(method.trim().toUpperCase()))
      );
    } catch {
      return false;
    }
  }
}

/** A regra libera o PUT desta origem, com qualquer cabeçalho, e expõe o ETag? */
function corsRuleCovers(rule: CORSRule, origin: string): boolean {
  const has = (list: string[] | undefined, value: string): boolean =>
    (list ?? []).some((item) => item === '*' || item.toLowerCase() === value.toLowerCase());
  return (
    has(rule.AllowedOrigins, origin) &&
    has(rule.AllowedMethods, 'PUT') &&
    (rule.AllowedHeaders ?? []).includes('*') &&
    has(rule.ExposeHeaders, 'ETag')
  );
}

/** Regra gravada por uma subida anterior do Octopus (igual à atual em tudo, menos nas origens). */
function isOwnCorsRule(rule: CORSRule, own: BrowserUploadCorsRule): boolean {
  const same = (a: string[] | undefined, b: string[]): boolean =>
    (a ?? []).length === b.length && b.every((item) => (a ?? []).includes(item));
  return (
    same(rule.AllowedMethods, own.AllowedMethods) &&
    same(rule.AllowedHeaders, own.AllowedHeaders) &&
    same(rule.ExposeHeaders, own.ExposeHeaders) &&
    rule.MaxAgeSeconds === own.MaxAgeSeconds
  );
}

function describeError(error: unknown): string {
  const name = errorName(error);
  const message = error instanceof Error ? error.message : String(error);
  return name && name !== 'Error' && name !== message ? `${name}: ${message}` : message;
}

function normalizeTtl(ttlSeconds: number): number {
  if (!Number.isFinite(ttlSeconds) || ttlSeconds < 1)
    throw new Error('ttlSeconds deve ser de pelo menos 1 segundo');
  return Math.ceil(ttlSeconds);
}

async function collect(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream)
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  return Buffer.concat(chunks);
}

/** "bytes 0-99/1234" -> 1234. */
function totalFromContentRange(contentRange: string | undefined): number | undefined {
  const total = contentRange?.split('/')[1];
  if (!total || !/^\d+$/.test(total)) return undefined;
  return Number(total);
}

function errorName(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string'
    ? error.name
    : undefined;
}

function httpStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) return undefined;
  const metadata = error.$metadata;
  return typeof metadata === 'object' && metadata !== null && 'httpStatusCode' in metadata
    ? (metadata.httpStatusCode as number | undefined)
    : undefined;
}

function isNotFound(error: unknown): boolean {
  const name = errorName(error);
  return name === 'NotFound' || name === 'NoSuchKey' || httpStatus(error) === 404;
}

/** Erros do envio em partes que são culpa de quem chamou (envio inexistente, parte errada) viram StorageError. */
function mapUploadError(error: unknown): unknown {
  const name = errorName(error);
  if (name === 'NoSuchUpload') {
    return new StorageError('INVALID_UPLOAD', 'Envio não encontrado ou já encerrado', { cause: error });
  }
  if (name === 'InvalidPart' || name === 'InvalidPartOrder' || name === 'EntityTooSmall') {
    return new StorageError('INVALID_PART', 'As partes enviadas não conferem com o armazenamento', {
      cause: error,
    });
  }
  return error;
}
