import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { Injectable } from '@nestjs/common';
import ffprobeStatic from 'ffprobe-static';
import { AppConfig } from '../../config/app-config.js';
import { NOT_A_VIDEO_REASON, parseProbeOutput, type ProbeOutcome } from './media-probe.js';

// O pacote é CommonJS e exporta o caminho direto (`module.exports = "<caminho>"`), mas as tipagens o declaram
// como `export default`: com `require` o valor e o tipo ficam certos sem depender da interoperabilidade.
const ffmpegStatic = createRequire(import.meta.url)('ffmpeg-static') as string | null;

const PROBE_TIMEOUT_MS = 30_000;
const THUMBNAIL_TIMEOUT_MS = 60_000;
const PROBE_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const THUMBNAIL_MAX_BYTES = 8 * 1024 * 1024;
/** Lado maior da miniatura, em pixels (nunca amplia um vídeo menor). */
export const THUMBNAIL_MAX_SIDE = 720;

/**
 * Só o leitor de MP4/MOV e só arquivos locais: um arquivo enviado não consegue fazer o ffmpeg tratar o conteúdo
 * como lista de reprodução, abrir outros arquivos do servidor ou acessar a rede.
 */
const SAFE_INPUT = ['-protocol_whitelist', 'file', '-f', 'mov'] as const;

interface ExecResult {
  /** Código de saída; null quando o processo foi interrompido (tempo limite). */
  exitCode: number | null;
  stdout: Buffer;
  stderr: string;
}

/** O binário não pôde ser executado ou passou do tempo limite: problema do servidor, não do arquivo enviado. */
export class MediaToolError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MediaToolError';
  }
}

/**
 * Executa ffprobe (propriedades do vídeo) e ffmpeg (miniatura). Sempre com `execFile` e argumentos em lista —
 * nunca por shell — e com tempo limite. Os caminhos vêm de FFPROBE_PATH/FFMPEG_PATH ou, se vazios, dos pacotes
 * `ffprobe-static` e `ffmpeg-static`.
 */
@Injectable()
export class MediaProbeService {
  constructor(private readonly config: AppConfig) {}

  /**
   * Lê as propriedades de um arquivo local. `invalid` = o arquivo não é um vídeo aceito. Lança `MediaToolError`
   * quando o ffprobe não roda ou não responde a tempo.
   */
  async probe(filePath: string): Promise<ProbeOutcome> {
    const result = await run(
      this.ffprobePath,
      [
        '-v',
        'error',
        ...SAFE_INPUT,
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        '-i',
        filePath,
      ],
      { timeoutMs: PROBE_TIMEOUT_MS, maxBytes: PROBE_MAX_OUTPUT_BYTES },
    );
    // Saída diferente de zero = o ffprobe não reconheceu o conteúdo (texto, imagem, arquivo corrompido...).
    if (result.exitCode !== 0) return { kind: 'invalid', reason: NOT_A_VIDEO_REASON };
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout.toString('utf8'));
    } catch {
      return { kind: 'invalid', reason: NOT_A_VIDEO_REASON };
    }
    return parseProbeOutput(parsed);
  }

  /**
   * Extrai um quadro perto do início como JPEG (já na orientação de exibição, lado maior limitado a
   * THUMBNAIL_MAX_SIDE). Lança se não conseguir.
   */
  async thumbnail(filePath: string, durationMs: number | null): Promise<Buffer> {
    // 1 segundo adiante costuma fugir da tela preta inicial; em vídeos curtos, o meio.
    const seekSeconds = Math.min(1, Math.max(0, (durationMs ?? 0) / 2000));
    for (const seek of seekSeconds > 0 ? [seekSeconds, 0] : [0]) {
      const result = await run(this.ffmpegPath, thumbnailArgs(filePath, seek), {
        timeoutMs: THUMBNAIL_TIMEOUT_MS,
        maxBytes: THUMBNAIL_MAX_BYTES,
      });
      if (result.exitCode !== 0) {
        throw new Error(`ffmpeg terminou com código ${String(result.exitCode)}: ${lastLine(result.stderr)}`);
      }
      if (isJpeg(result.stdout)) return result.stdout;
      // Sem quadro nesse ponto (vídeo mais curto que o informado): tenta o primeiro quadro.
    }
    throw new Error('O ffmpeg não devolveu nenhum quadro do vídeo');
  }

  private get ffprobePath(): string {
    return this.config.env.FFPROBE_PATH ?? ffprobeStatic.path;
  }

  private get ffmpegPath(): string {
    const path = this.config.env.FFMPEG_PATH ?? ffmpegStatic;
    if (!path) throw new MediaToolError('ffmpeg indisponível: defina FFMPEG_PATH');
    return path;
  }
}

function thumbnailArgs(filePath: string, seekSeconds: number): string[] {
  const side = THUMBNAIL_MAX_SIDE;
  // -2 = calcula o outro lado mantendo a proporção, arredondado para número par.
  const scale = `scale=w='if(gt(iw,ih),min(${side},iw),-2)':h='if(gt(iw,ih),-2,min(${side},ih))'`;
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    ...SAFE_INPUT,
    '-ss',
    seekSeconds.toFixed(3),
    '-i',
    filePath,
    '-frames:v',
    '1',
    '-vf',
    scale,
    '-q:v',
    '4',
    '-f',
    'image2pipe',
    '-c:v',
    'mjpeg',
    'pipe:1',
  ];
}

function isJpeg(buffer: Buffer): boolean {
  return buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1)?.slice(0, 300) ?? '';
}

/**
 * Roda o binário e devolve a saída. Resolve também quando o processo termina com erro (o código vai em
 * `exitCode`); lança `MediaToolError` se ele não pôde ser iniciado, estourou o tempo ou o limite de saída.
 */
function run(
  file: string,
  args: string[],
  limits: { timeoutMs: number; maxBytes: number },
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: limits.timeoutMs, maxBuffer: limits.maxBytes, encoding: 'buffer', windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ exitCode: 0, stdout, stderr: stderr.toString('utf8') });
          return;
        }
        // `code` numérico = o processo rodou e terminou com erro; texto (ENOENT, EACCES, ERR_CHILD_PROCESS_
        // STDIO_MAXBUFFER...) ou ausente (morto pelo tempo limite) = falha de execução.
        if (typeof error.code === 'number' && !error.killed) {
          resolve({ exitCode: error.code, stdout, stderr: stderr.toString('utf8') });
          return;
        }
        const cause = error.killed
          ? 'tempo limite ou saída grande demais'
          : String(error.code ?? error.message);
        reject(new MediaToolError(`Falha ao executar ${file}: ${cause}`, { cause: error }));
      },
    );
  });
}
