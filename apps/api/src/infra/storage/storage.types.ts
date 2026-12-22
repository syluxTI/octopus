import type { Readable } from 'node:stream';

export type StorageErrorCode =
  'NOT_FOUND' | 'INVALID_KEY' | 'INVALID_RANGE' | 'INVALID_UPLOAD' | 'INVALID_PART' | 'SIZE_MISMATCH';

/** Erro do armazenamento com código estável (quem chama decide a resposta HTTP). */
export class StorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'StorageError';
  }
}

export interface PutObjectOptions {
  contentType: string;
  /** Tamanho esperado em bytes. Com `Readable`, informe sempre que souber (o S3 envia em uma requisição só). */
  size?: number;
}

/** Intervalo de bytes, as duas pontas inclusive (como no cabeçalho HTTP Range). Sem `end` = até o fim. */
export interface ByteRange {
  start: number;
  end?: number;
}

export interface ObjectHead {
  size: number;
  contentType: string;
}

export interface ObjectStream {
  stream: Readable;
  /** Bytes que o `stream` entrega (o trecho pedido; sem intervalo, o objeto inteiro) = Content-Length. */
  size: number;
  /** Tamanho do objeto inteiro. */
  totalSize: number;
  contentType: string;
  /** Só quando houve intervalo: `bytes <início>-<fim>/<total>` = Content-Range (resposta 206). */
  contentRange?: string;
}

export interface TempFile {
  /** Caminho de um arquivo local com o conteúdo do objeto (para ffmpeg/ffprobe e envio às redes). */
  path: string;
  /** Remove a cópia temporária. Chame sempre (em `finally`); no driver local não faz nada. */
  cleanup(): Promise<void>;
}

export interface UploadedPart {
  /** 1 a 10000, na ordem do arquivo. */
  partNumber: number;
  /** O que `writePart` devolveu ou o cabeçalho ETag da resposta do envio pela URL pré-assinada. */
  etag: string;
}

/** Uma parte que o armazenamento já recebeu (pelo servidor ou direto pela URL pré-assinada). */
export interface StoredPart extends UploadedPart {
  /** Bytes gravados nesta parte. */
  size: number;
}

/** Regra de CORS que o bucket precisa ter para o navegador enviar as partes direto (formato do S3). */
export interface BrowserUploadCorsRule {
  AllowedOrigins: string[];
  AllowedMethods: string[];
  AllowedHeaders: string[];
  ExposeHeaders: string[];
  MaxAgeSeconds: number;
}

/**
 * Resultado de preparar o bucket para o envio direto pelo navegador:
 *  - `unchanged`: o bucket já tinha uma regra que atende;
 *  - `updated`: a regra foi gravada agora (PutBucketCors);
 *  - `verified`: o provedor não deixou ler/gravar a configuração, mas a pré-verificação (OPTIONS) do navegador
 *    passou para todas as origens (regra criada à mão, ou CORS global do servidor, como no MinIO);
 *  - `failed`: não foi possível gravar e a pré-verificação NÃO passa — a regra (`rule`) precisa ser criada à mão.
 */
export interface BrowserUploadAccess {
  status: 'unchanged' | 'updated' | 'verified' | 'failed';
  rule: BrowserUploadCorsRule;
  /** Motivo da recusa do provedor (só em `verified` e `failed`). */
  reason?: string;
}

/** Contrato dos drivers de armazenamento (pasta local e S3). `StorageService` expõe exatamente isto. */
export interface StorageDriver {
  putObject(key: string, body: Buffer | Readable, options: PutObjectOptions): Promise<void>;
  /** Lança `StorageError` NOT_FOUND se o objeto não existe e INVALID_RANGE se o intervalo não cabe nele. */
  getObjectStream(key: string, range?: ByteRange): Promise<ObjectStream>;
  headObject(key: string): Promise<ObjectHead | null>;
  /** Idempotente: apagar o que não existe não é erro. */
  deleteObject(key: string): Promise<void>;
  /** URL temporária de leitura direta, ou `null` quando o driver não tem (local: quem serve é a API). */
  getSignedReadUrl(key: string, ttlSeconds: number): Promise<string | null>;
  downloadToTempFile(key: string): Promise<TempFile>;

  // ── Envio em partes ──────────────────────────────────────────────────────
  createMultipartUpload(key: string, contentType: string): Promise<{ uploadId: string }>;
  /**
   * URL pré-assinada para o navegador enviar a parte direto (PUT), ou `null` (local: use `writePart`).
   * `sizeBytes` é o tamanho EXATO da parte e entra na assinatura: o armazenamento recusa corpo de outro tamanho
   * (sem isso a URL aceitaria qualquer coisa até o limite de uma parte do S3, 5 GiB).
   */
  getPartUploadUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    ttlSeconds: number,
    sizeBytes: number,
  ): Promise<string | null>;
  /** Grava uma parte pelo servidor (quando não há URL pré-assinada). Reenviar a mesma parte a substitui. */
  writePart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: Buffer | Readable,
  ): Promise<{ etag: string }>;
  /**
   * Partes já recebidas de um envio em andamento, em ordem crescente de `partNumber` — inclusive as que o
   * navegador enviou direto pela URL pré-assinada (a API não vê o ETag delas). Reenvio conta uma vez só (vale o
   * último conteúdo). Lança `StorageError` INVALID_UPLOAD se o envio não existe ou já foi encerrado.
   */
  listParts(key: string, uploadId: string): Promise<StoredPart[]>;
  /** Junta as partes (em ordem crescente de `partNumber`) no objeto final e devolve o tamanho. */
  completeMultipartUpload(key: string, uploadId: string, parts: UploadedPart[]): Promise<{ size: number }>;
  /** Descarta as partes já enviadas. Idempotente. */
  abortMultipartUpload(key: string, uploadId: string): Promise<void>;
  /**
   * Só nos drivers com envio direto (S3): garante que o bucket aceita o PUT do navegador vindo de `origins`
   * (CORS com PUT e `ETag` exposto). Nunca lança: o resultado diz o que aconteceu.
   */
  ensureBrowserUploadAccess?(origins: string[]): Promise<BrowserUploadAccess>;
}

const KEY_SEGMENT = /^[A-Za-z0-9._-]+$/;
const MAX_KEY_LENGTH = 512;
export const MAX_PART_NUMBER = 10_000;

/**
 * Valida a chave de um objeto e devolve os segmentos. Aceita só `segmento/segmento/...` com letras, números,
 * ".", "_" e "-": sem barra inicial/final, sem "..", sem barra invertida, sem caracteres de controle.
 * As chaves são geradas pela aplicação (nunca o nome de arquivo do usuário), então a regra pode ser estreita —
 * e é ela que impede sair da pasta do armazenamento (path traversal).
 */
export function parseStorageKey(key: string): string[] {
  const invalid = (): StorageError => new StorageError('INVALID_KEY', 'Chave de armazenamento inválida');
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY_LENGTH) throw invalid();
  const segments = key.split('/');
  for (const segment of segments) {
    if (!KEY_SEGMENT.test(segment) || segment === '.' || segment === '..') throw invalid();
  }
  return segments;
}

export function assertPartNumber(partNumber: number): void {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > MAX_PART_NUMBER) {
    throw new StorageError('INVALID_PART', `Número de parte inválido (use de 1 a ${MAX_PART_NUMBER})`);
  }
}

/** Confere a lista de partes de `completeMultipartUpload`: não vazia, números válidos e em ordem crescente. */
export function assertPartList(parts: UploadedPart[]): void {
  if (!Array.isArray(parts) || parts.length === 0) {
    throw new StorageError('INVALID_PART', 'Informe ao menos uma parte para concluir o envio');
  }
  let previous = 0;
  for (const part of parts) {
    assertPartNumber(part.partNumber);
    if (part.partNumber <= previous) {
      throw new StorageError('INVALID_PART', 'As partes devem vir em ordem crescente, sem repetição');
    }
    if (typeof part.etag !== 'string' || part.etag.length === 0) {
      throw new StorageError('INVALID_PART', `Parte ${part.partNumber} sem etag`);
    }
    previous = part.partNumber;
  }
}

/** Ajusta o intervalo pedido ao tamanho do objeto. Lança INVALID_RANGE se não houver byte algum a entregar. */
export function resolveRange(range: ByteRange, totalSize: number): { start: number; end: number } {
  const { start } = range;
  const end = Math.min(range.end ?? totalSize - 1, totalSize - 1);
  const valid =
    Number.isInteger(start) && start >= 0 && start < totalSize && Number.isInteger(end) && end >= start;
  if (!valid) throw new StorageError('INVALID_RANGE', 'Intervalo de bytes fora do tamanho do arquivo');
  return { start, end };
}
