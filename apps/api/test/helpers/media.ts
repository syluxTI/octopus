/**
 * VÍDEOS DE TESTE — arquivos pequenos de verdade, gerados com o ffmpeg do pacote `ffmpeg-static` (nada binário é
 * versionado). Ficam em cache numa pasta temporária da máquina: só a primeira execução gera.
 *
 *   const video = await sampleVideo('vertical');                 // Buffer de um MP4 360×640 de 1 s (com áudio)
 *   const response = await uploadVideo(client, video);           // envio completo pela API (abre, partes, conclui)
 *   const media = await createReadyMedia(ctx, { workspaceId, uploadedById: user.id });   // direto no banco
 *
 * `createReadyMedia` grava um vídeo vertical válido no armazenamento do app de teste e cria o registro READY com
 * as propriedades reais do arquivo — é o atalho para quem precisa de um vídeo pronto (publicações, biblioteca).
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { UploadSession } from '@octopus/shared';
import type { Response } from 'supertest';
import type { MediaAsset } from '../../src/generated/prisma/client.js';
import { StorageService } from '../../src/infra/storage/storage.service.js';
import { newStorageKey, thumbnailKeyFor } from '../../src/modules/media/upload-state.js';
import type { TestApp } from './app.js';
import type { HttpVerbs } from './client.js';

const run = promisify(execFile);
const ffmpegPath = createRequire(import.meta.url)('ffmpeg-static') as string;

/** Mude o sufixo ao alterar as receitas, para não reaproveitar arquivos antigos. */
const CACHE_DIR = path.join(tmpdir(), 'octopus-test-videos-v1');

const testPattern = (size: string): string[] => [
  '-f',
  'lavfi',
  '-i',
  `testsrc=size=${size}:rate=25:duration=1`,
];
const TONE = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1'];
const H264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
const AAC = ['-c:a', 'aac', '-shortest'];

/** Receita de cada arquivo: argumentos do ffmpeg entre a entrada e o arquivo de saída. */
const RECIPES = {
  /** MP4 360×640 (9:16), 1 s, 25 fps, H.264 + AAC. */
  vertical: { file: 'vertical.mp4', args: [...testPattern('360x640'), ...TONE, ...H264, ...AAC] },
  /** O mesmo conteúdo em contêiner QuickTime. */
  mov: { file: 'vertical.mov', args: [...testPattern('360x640'), ...TONE, ...H264, ...AAC, '-f', 'mov'] },
  /** MP4 640×360 (deitado), sem áudio. */
  horizontal: { file: 'horizontal.mp4', args: [...testPattern('640x360'), ...H264] },
  /** MP4 480×480. */
  square: { file: 'square.mp4', args: [...testPattern('480x480'), ...H264] },
  /** MP4 360×480 (3:4): em pé, mas fora de 9:16. */
  tall: { file: 'tall.mp4', args: [...testPattern('360x480'), ...H264] },
  /** MP4 só com áudio (sem trilha de vídeo). */
  audio: { file: 'audio.mp4', args: [...TONE, '-c:a', 'aac'] },
  /** JPEG 360×640 (um quadro do padrão de teste). */
  thumbnail: { file: 'thumb.jpg', args: [...testPattern('360x640'), '-frames:v', '1', '-f', 'image2'] },
} as const;

export type SampleVideoKind = keyof typeof RECIPES | 'rotated';

/** Propriedades reais de `sampleVideo('vertical')` (o que o ffprobe lê dele). */
export const VERTICAL_SAMPLE = {
  width: 360,
  height: 640,
  durationMs: 1000,
  fps: 25,
  videoCodec: 'h264',
  audioCodec: 'aac',
  container: 'mp4',
  mimeType: 'video/mp4',
} as const;

const pending = new Map<string, Promise<string>>();

async function ffmpeg(args: string[]): Promise<void> {
  await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], {
    timeout: 60_000,
  });
}

/** Gera em um nome provisório e renomeia: processos de teste em paralelo nunca leem um arquivo pela metade. */
async function cached(file: string, generate: (output: string) => Promise<void>): Promise<string> {
  const target = path.join(CACHE_DIR, file);
  if (existsSync(target)) return target;
  let job = pending.get(file);
  if (!job) {
    job = (async () => {
      await mkdir(CACHE_DIR, { recursive: true });
      const temp = path.join(CACHE_DIR, `${process.pid}-${Date.now()}-${file}`);
      try {
        await generate(temp);
        await rename(temp, target);
      } finally {
        await rm(temp, { force: true });
      }
      return target;
    })();
    pending.set(file, job);
  }
  return job;
}

/** Caminho do arquivo de teste (gerado na primeira vez). */
export async function sampleVideoPath(kind: SampleVideoKind = 'vertical'): Promise<string> {
  if (kind === 'rotated') {
    // O vídeo deitado (640×360) marcado com rotação de 90°, como os celulares gravam: é exibido em pé (360×640).
    const source = await sampleVideoPath('horizontal');
    return cached('rotated.mp4', (output) =>
      ffmpeg(['-display_rotation', '90', '-i', source, '-c', 'copy', '-f', 'mp4', output]),
    );
  }
  const recipe = RECIPES[kind];
  return cached(recipe.file, (output) => ffmpeg([...recipe.args, output]));
}

/** Conteúdo do arquivo de teste. */
export async function sampleVideo(kind: SampleVideoKind = 'vertical'): Promise<Buffer> {
  return readFile(await sampleVideoPath(kind));
}

/**
 * Aumenta um MP4/MOV até `totalBytes` com uma caixa `free` no fim (o vídeo continua válido e igual). Serve para
 * testar o envio em VÁRIAS partes sem gerar um vídeo grande de verdade.
 */
export function padVideo(video: Buffer, totalBytes: number): Buffer {
  const padding = totalBytes - video.length;
  if (padding < 8)
    throw new Error('padVideo: o tamanho final precisa ser ao menos 8 bytes maior que o vídeo');
  const box = Buffer.alloc(padding);
  box.writeUInt32BE(padding, 0);
  box.write('free', 4, 'latin1');
  return Buffer.concat([video, box]);
}

export interface UploadVideoOptions {
  fileName?: string;
  mimeType?: string;
  /** Números de parte que NÃO serão enviados (para testar envio incompleto). */
  skipParts?: number[];
}

/** POST /media/uploads. Devolve a resposta crua (201 com `UploadSession` no corpo, ou o erro). */
export function openUpload(client: HttpVerbs, video: Buffer, options: UploadVideoOptions = {}) {
  return client.post('/media/uploads').send({
    fileName: options.fileName ?? 'video.mp4',
    sizeBytes: video.length,
    mimeType: options.mimeType ?? 'video/mp4',
  });
}

/** PUT /media/uploads/:id/parts/:n com o corpo binário. */
export function putPart(client: HttpVerbs, uploadId: string, partNumber: number, body: Buffer) {
  return client
    .put(`/media/uploads/${uploadId}/parts/${partNumber}`)
    .set('Content-Type', 'application/octet-stream')
    .send(body);
}

/** Envia pela API as partes de um envio aberto (armazenamento local: todas vêm com `uploadUrl` null). */
export async function sendParts(
  client: HttpVerbs,
  session: UploadSession,
  video: Buffer,
  skipParts: number[] = [],
): Promise<void> {
  for (const { partNumber } of session.parts) {
    if (skipParts.includes(partNumber)) continue;
    const start = (partNumber - 1) * session.partSize;
    const response = await putPart(
      client,
      session.id,
      partNumber,
      video.subarray(start, start + session.partSize),
    );
    if (response.status !== 200) {
      throw new Error(
        `sendParts: parte ${partNumber} respondeu HTTP ${response.status} ${JSON.stringify(response.body)}`,
      );
    }
  }
}

/**
 * Envio completo pela API: abre, manda as partes e conclui. Devolve a resposta do `complete` (200 com o vídeo,
 * 422 se recusado...). Lança se a abertura do envio falhar.
 */
export async function uploadVideo(
  client: HttpVerbs,
  video: Buffer,
  options: UploadVideoOptions = {},
): Promise<Response> {
  const opened = await openUpload(client, video, options);
  if (opened.status !== 201) {
    throw new Error(`uploadVideo: abertura respondeu HTTP ${opened.status} ${JSON.stringify(opened.body)}`);
  }
  const session = opened.body as UploadSession;
  await sendParts(client, session, video, options.skipParts);
  return client.post(`/media/uploads/${session.id}/complete`);
}

/**
 * Para ler um corpo binário com o supertest (ele não junta vídeo sozinho):
 *   const res = await client.get(url).buffer(true).parse(binaryParser);   // res.body é um Buffer
 */
export function binaryParser(
  response: Response,
  callback: (error: Error | null, body: Buffer) => void,
): void {
  const stream = response as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  stream.on('end', () => callback(null, Buffer.concat(chunks)));
  stream.on('error', (error: Error) => callback(error, Buffer.concat(chunks)));
}

export interface CreateReadyMediaOptions {
  workspaceId: string;
  uploadedById: string;
  originalName?: string;
  /**
   * Duração gravada no REGISTRO (o arquivo continua com 1 s). Para simular um vídeo longo demais para um destino
   * (`compatibility`) sem gerar o arquivo.
   */
  durationMs?: number;
  /** Tamanho gravado no REGISTRO (o arquivo continua pequeno). Mesma finalidade de `durationMs`. */
  sizeBytes?: number;
  /** Grava também a miniatura (padrão: sem miniatura, como logo após o envio). */
  withThumbnail?: boolean;
}

/**
 * Grava um vídeo vertical válido (o de `sampleVideo('vertical')`) no armazenamento do app de teste e cria o
 * registro READY na área informada, sem passar pela API.
 */
export async function createReadyMedia(ctx: TestApp, options: CreateReadyMediaOptions): Promise<MediaAsset> {
  const storage = ctx.app.get(StorageService);
  const video = await sampleVideo('vertical');
  const storageKey = newStorageKey(options.workspaceId, '.mp4');
  await storage.putObject(storageKey, video, { contentType: VERTICAL_SAMPLE.mimeType, size: video.length });
  let thumbnailKey: string | null = null;
  if (options.withThumbnail) {
    thumbnailKey = thumbnailKeyFor(storageKey);
    await storage.putObject(thumbnailKey, await sampleVideo('thumbnail'), { contentType: 'image/jpeg' });
  }
  return ctx.prisma.mediaAsset.create({
    data: {
      ...VERTICAL_SAMPLE,
      workspaceId: options.workspaceId,
      uploadedById: options.uploadedById,
      originalName: options.originalName ?? 'video-de-teste.mp4',
      storageKey,
      sizeBytes: BigInt(options.sizeBytes ?? video.length),
      durationMs: options.durationMs ?? VERTICAL_SAMPLE.durationMs,
      bitrateKbps: Math.round((video.length * 8) / 1000),
      status: 'READY',
      thumbnailKey,
    },
  });
}
