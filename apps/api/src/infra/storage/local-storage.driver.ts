import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  assertPartList,
  assertPartNumber,
  type ByteRange,
  type ObjectHead,
  type ObjectStream,
  parseStorageKey,
  type PutObjectOptions,
  resolveRange,
  type StorageDriver,
  StorageError,
  type StoredPart,
  type TempFile,
  type UploadedPart,
} from './storage.types.js';

const PART_FILE_PATTERN = /^part-(\d{5})$/;
const UPLOAD_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEFAULT_CONTENT_TYPE = 'application/octet-stream';

interface UploadManifest {
  key: string;
  contentType: string;
}

/**
 * Armazenamento em pasta local (desenvolvimento, testes e instalações de um processo só).
 *
 *   <raiz>/objects/<chave>            o objeto
 *   <raiz>/meta/<chave>.json          { contentType }
 *   <raiz>/multipart/<uploadId>/      manifest.json + part-00001, part-00002...
 *   <raiz>/tmp/                       gravações em andamento (o objeto só aparece completo: rename atômico)
 *
 * A chave é validada por `parseStorageKey` (sem "..", sem barra inicial): nada sai de dentro da raiz.
 */
export class LocalStorageDriver implements StorageDriver {
  private readonly objectsDir: string;
  private readonly metaDir: string;
  private readonly multipartDir: string;
  private readonly tmpDir: string;

  constructor(readonly rootDir: string) {
    if (!path.isAbsolute(rootDir)) throw new Error('LocalStorageDriver exige um caminho absoluto');
    this.objectsDir = path.join(rootDir, 'objects');
    this.metaDir = path.join(rootDir, 'meta');
    this.multipartDir = path.join(rootDir, 'multipart');
    this.tmpDir = path.join(rootDir, 'tmp');
  }

  async putObject(key: string, body: Buffer | Readable, options: PutObjectOptions): Promise<void> {
    const target = this.objectPath(key);
    const temp = await this.tempPath();
    try {
      if (Buffer.isBuffer(body)) await writeFile(temp, body);
      else await pipeline(body, createWriteStream(temp));
      if (options.size !== undefined) {
        const written = (await stat(temp)).size;
        if (written !== options.size) {
          throw new StorageError(
            'SIZE_MISMATCH',
            `Tamanho recebido (${written}) difere do informado (${options.size})`,
          );
        }
      }
      await this.commit(key, temp, target, options.contentType);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  async getObjectStream(key: string, range?: ByteRange): Promise<ObjectStream> {
    const file = this.objectPath(key);
    const head = await this.headObject(key);
    if (!head) throw new StorageError('NOT_FOUND', 'Arquivo não encontrado no armazenamento');
    if (!range) {
      return {
        stream: createReadStream(file),
        size: head.size,
        totalSize: head.size,
        contentType: head.contentType,
      };
    }
    const { start, end } = resolveRange(range, head.size);
    return {
      stream: createReadStream(file, { start, end }),
      size: end - start + 1,
      totalSize: head.size,
      contentType: head.contentType,
      contentRange: `bytes ${start}-${end}/${head.size}`,
    };
  }

  async headObject(key: string): Promise<ObjectHead | null> {
    const file = this.objectPath(key);
    try {
      const info = await stat(file);
      if (!info.isFile()) return null;
      return { size: info.size, contentType: await this.readContentType(key) };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await rm(this.objectPath(key), { force: true });
    await rm(this.metaPath(key), { force: true });
  }

  getSignedReadUrl(key: string, _ttlSeconds: number): Promise<string | null> {
    return withoutUrl(() => parseStorageKey(key));
  }

  async downloadToTempFile(key: string): Promise<TempFile> {
    const file = this.objectPath(key);
    if (!(await this.headObject(key)))
      throw new StorageError('NOT_FOUND', 'Arquivo não encontrado no armazenamento');
    // O objeto já está em disco: devolve o próprio caminho (somente leitura!) e não há o que limpar.
    return { path: file, cleanup: () => Promise.resolve() };
  }

  // ── Envio em partes ────────────────────────────────────────────────────────

  async createMultipartUpload(key: string, contentType: string): Promise<{ uploadId: string }> {
    parseStorageKey(key);
    const uploadId = randomUUID();
    const dir = this.uploadDir(uploadId);
    await mkdir(dir, { recursive: true });
    const manifest: UploadManifest = { key, contentType: contentType || DEFAULT_CONTENT_TYPE };
    await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
    return { uploadId };
  }

  getPartUploadUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    _ttlSeconds: number,
    _sizeBytes: number,
  ): Promise<string | null> {
    return withoutUrl(() => {
      parseStorageKey(key);
      this.uploadDir(uploadId);
      assertPartNumber(partNumber);
    });
  }

  async writePart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: Buffer | Readable,
  ): Promise<{ etag: string }> {
    assertPartNumber(partNumber);
    await this.readManifest(key, uploadId);
    const temp = await this.tempPath();
    const hash = createHash('md5');
    try {
      const source = Buffer.isBuffer(body) ? Readable.from([body]) : body;
      await pipeline(source, hashing(hash), createWriteStream(temp));
      await rename(temp, this.partPath(uploadId, partNumber));
    } catch (error) {
      await rm(temp, { force: true });
      // A pasta do envio sumiu no meio (abortado/concluído por outra requisição).
      if (isNotFound(error)) throw new StorageError('INVALID_UPLOAD', 'Envio não encontrado ou já encerrado');
      throw error;
    }
    return { etag: hash.digest('hex') };
  }

  async listParts(key: string, uploadId: string): Promise<StoredPart[]> {
    await this.readManifest(key, uploadId);
    const dir = this.uploadDir(uploadId);
    const parts: StoredPart[] = [];
    try {
      // O nome tem o número com 5 dígitos: a ordem alfabética é a ordem das partes.
      for (const name of (await readdir(dir)).sort()) {
        const match = PART_FILE_PATTERN.exec(name);
        if (!match) continue;
        // O etag é o MD5 do conteúdo (o mesmo que `writePart` devolveu), calculado em fluxo.
        const hash = createHash('md5');
        let size = 0;
        for await (const chunk of createReadStream(path.join(dir, name))) {
          hash.update(chunk as Buffer);
          size += (chunk as Buffer).length;
        }
        parts.push({ partNumber: Number(match[1]), etag: hash.digest('hex'), size });
      }
    } catch (error) {
      // A pasta do envio sumiu no meio (abortado/concluído por outra requisição).
      if (isNotFound(error)) throw new StorageError('INVALID_UPLOAD', 'Envio não encontrado ou já encerrado');
      throw error;
    }
    return parts;
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: UploadedPart[],
  ): Promise<{ size: number }> {
    assertPartList(parts);
    const manifest = await this.readManifest(key, uploadId);
    const target = this.objectPath(key);
    const temp = await this.tempPath();
    try {
      const output = createWriteStream(temp);
      let failure: Error | undefined;
      output.on('error', (error) => {
        failure = error;
      });
      try {
        for (const part of parts) {
          const hash = createHash('md5');
          try {
            for await (const chunk of createReadStream(this.partPath(uploadId, part.partNumber))) {
              hash.update(chunk as Buffer);
              if (!output.write(chunk)) await once(output, 'drain');
            }
          } catch (error) {
            if (isNotFound(error))
              throw new StorageError('INVALID_PART', `Parte ${part.partNumber} não foi enviada`);
            throw error;
          }
          if (hash.digest('hex') !== normalizeEtag(part.etag)) {
            throw new StorageError(
              'INVALID_PART',
              `Parte ${part.partNumber} não confere com o etag informado`,
            );
          }
        }
      } finally {
        await closeStream(output);
      }
      if (failure) throw failure;
      const { size } = await stat(temp);
      await this.commit(key, temp, target, manifest.contentType);
      await rm(this.uploadDir(uploadId), { recursive: true, force: true });
      return { size };
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    parseStorageKey(key);
    await rm(this.uploadDir(uploadId), { recursive: true, force: true });
  }

  // ── Caminhos ───────────────────────────────────────────────────────────────

  private objectPath(key: string): string {
    return this.inside(this.objectsDir, parseStorageKey(key));
  }

  private metaPath(key: string): string {
    const segments = parseStorageKey(key);
    const last = segments.pop() as string;
    return this.inside(this.metaDir, [...segments, `${last}.json`]);
  }

  private uploadDir(uploadId: string): string {
    if (typeof uploadId !== 'string' || !UPLOAD_ID_PATTERN.test(uploadId)) {
      throw new StorageError('INVALID_UPLOAD', 'Identificador de envio inválido');
    }
    return this.inside(this.multipartDir, [uploadId]);
  }

  private partPath(uploadId: string, partNumber: number): string {
    return path.join(this.uploadDir(uploadId), `part-${String(partNumber).padStart(5, '0')}`);
  }

  /** Segunda barreira contra path traversal: o caminho final precisa estar dentro da pasta-base. */
  private inside(base: string, segments: string[]): string {
    const resolved = path.resolve(base, ...segments);
    if (!resolved.startsWith(base + path.sep))
      throw new StorageError('INVALID_KEY', 'Chave de armazenamento inválida');
    return resolved;
  }

  private async tempPath(): Promise<string> {
    await mkdir(this.tmpDir, { recursive: true });
    return path.join(this.tmpDir, randomUUID());
  }

  /** Publica o arquivo temporário como objeto: primeiro os metadados, depois o rename atômico do conteúdo. */
  private async commit(key: string, temp: string, target: string, contentType: string): Promise<void> {
    const meta = this.metaPath(key);
    await mkdir(path.dirname(meta), { recursive: true });
    const metaTemp = await this.tempPath();
    await writeFile(metaTemp, JSON.stringify({ contentType: contentType || DEFAULT_CONTENT_TYPE }));
    await rename(metaTemp, meta);
    await mkdir(path.dirname(target), { recursive: true });
    await rename(temp, target);
  }

  private async readContentType(key: string): Promise<string> {
    try {
      const meta = JSON.parse(await readFile(this.metaPath(key), 'utf8')) as { contentType?: unknown };
      return typeof meta.contentType === 'string' && meta.contentType
        ? meta.contentType
        : DEFAULT_CONTENT_TYPE;
    } catch {
      return DEFAULT_CONTENT_TYPE;
    }
  }

  private async readManifest(key: string, uploadId: string): Promise<UploadManifest> {
    parseStorageKey(key);
    const dir = this.uploadDir(uploadId);
    let manifest: UploadManifest;
    try {
      manifest = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8')) as UploadManifest;
    } catch (error) {
      if (isNotFound(error)) throw new StorageError('INVALID_UPLOAD', 'Envio não encontrado ou já encerrado');
      throw error;
    }
    if (manifest.key !== key) throw new StorageError('INVALID_UPLOAD', 'O envio não pertence a esta chave');
    return manifest;
  }
}

/** O driver local não tem URL assinada: valida os argumentos e devolve `null` (rejeita se forem inválidos). */
function withoutUrl(validate: () => void): Promise<null> {
  try {
    validate();
    return Promise.resolve(null);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

/** Repassa os dados adiante enquanto alimenta o hash. */
function hashing(hash: ReturnType<typeof createHash>): Transform {
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      hash.update(chunk);
      callback(null, chunk);
    },
  });
}

/** O S3 devolve o ETag entre aspas; aceita os dois formatos. */
function normalizeEtag(etag: string): string {
  return etag.replace(/^"|"$/g, '').toLowerCase();
}

function closeStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolve) => {
    if (stream.destroyed || stream.closed) {
      resolve();
      return;
    }
    stream.once('close', () => resolve());
    stream.once('error', () => resolve());
    stream.end();
  });
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
