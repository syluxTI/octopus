import { MEDIA_MIME_TYPES, VERTICAL_RATIO } from '@octopus/shared';

/**
 * Leitura das propriedades do vídeo a partir da saída do ffprobe e a regra RN-01 (vertical 9:16).
 * Funções puras: quem executa os binários é `MediaProbeService`.
 */

export type MediaMimeType = (typeof MEDIA_MIME_TYPES)[number];

export interface VideoProperties {
  durationMs: number;
  /** Largura e altura COMO O VÍDEO É EXIBIDO (já com a rotação gravada no arquivo aplicada). */
  width: number;
  height: number;
  fps: number | null;
  videoCodec: string;
  audioCodec: string | null;
  bitrateKbps: number | null;
  container: 'mp4' | 'mov';
  /** Tipo conforme o conteúdo do arquivo (o informado pelo navegador não é confiável). */
  mimeType: MediaMimeType;
}

export type ProbeOutcome =
  | { kind: 'video'; properties: VideoProperties }
  /** O arquivo não serve; `reason` é pt-BR, pronto para exibição. */
  | { kind: 'invalid'; reason: string };

export const NOT_A_VIDEO_REASON = 'O arquivo enviado não é um vídeo MP4 ou MOV válido.';
const NO_VIDEO_TRACK_REASON = 'O arquivo não tem imagem (trilha de vídeo). Envie um vídeo MP4 ou MOV.';
const NO_DURATION_REASON =
  'Não foi possível ler a duração do vídeo. Exporte o arquivo novamente e envie de novo.';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null;
const objects = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isObject) : []);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? value.trim() : null;

function number(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/** "30000/1001" -> 29.97; "0/0" -> null. */
function frameRate(value: unknown): number | null {
  const [numerator, denominator] = (text(value) ?? '').split('/').map(Number);
  if (numerator === undefined || !Number.isFinite(numerator) || numerator <= 0) return null;
  const divisor = denominator === undefined ? 1 : denominator;
  if (!Number.isFinite(divisor) || divisor <= 0) return null;
  return Math.round((numerator / divisor) * 1000) / 1000;
}

/**
 * Rotação gravada no arquivo, em graus (0, 90, 180 ou 270). Celulares gravam o vídeo "deitado" e marcam a rotação:
 * versões novas do ffprobe a informam na matriz de exibição (`side_data_list[].rotation`); as antigas, em
 * `tags.rotate`.
 */
function rotationOf(stream: Json): number {
  const fromMatrix = objects(stream['side_data_list'])
    .map((item) => number(item['rotation']))
    .find((value) => value !== null);
  const fromTag = isObject(stream['tags']) ? number(stream['tags']['rotate']) : null;
  const degrees = Math.round(fromMatrix ?? fromTag ?? 0);
  return ((degrees % 360) + 360) % 360;
}

/** Capas embutidas (arte do arquivo) aparecem como trilha de vídeo, mas não são o vídeo. */
function isAttachedPicture(stream: Json): boolean {
  return isObject(stream['disposition']) && number(stream['disposition']['attached_pic']) === 1;
}

/** Interpreta o JSON de `ffprobe -show_format -show_streams`. */
export function parseProbeOutput(output: unknown): ProbeOutcome {
  if (!isObject(output) || !isObject(output['format']))
    return { kind: 'invalid', reason: NOT_A_VIDEO_REASON };
  const format = output['format'];
  const streams = objects(output['streams']);

  // A família MP4/MOV aparece como "mov,mp4,m4a,3gp,3g2,mj2".
  const formatNames = (text(format['format_name']) ?? '').split(',');
  if (!formatNames.includes('mp4') && !formatNames.includes('mov')) {
    return { kind: 'invalid', reason: NOT_A_VIDEO_REASON };
  }

  const video = streams.find((stream) => stream['codec_type'] === 'video' && !isAttachedPicture(stream));
  const codedWidth = video ? number(video['width']) : null;
  const codedHeight = video ? number(video['height']) : null;
  const videoCodec = video ? text(video['codec_name']) : null;
  if (!video || !videoCodec || !codedWidth || !codedHeight || codedWidth <= 0 || codedHeight <= 0) {
    return { kind: 'invalid', reason: NO_VIDEO_TRACK_REASON };
  }

  const seconds = number(format['duration']) ?? number(video['duration']);
  if (seconds === null || seconds <= 0) return { kind: 'invalid', reason: NO_DURATION_REASON };

  const sideways = rotationOf(video) % 180 === 90;
  const audio = streams.find((stream) => stream['codec_type'] === 'audio');
  const bitrate = number(format['bit_rate']);
  const brand = isObject(format['tags']) ? (text(format['tags']['major_brand']) ?? '') : '';
  const container = brand.toLowerCase() === 'qt' ? 'mov' : 'mp4';

  return {
    kind: 'video',
    properties: {
      durationMs: Math.round(seconds * 1000),
      width: Math.round(sideways ? codedHeight : codedWidth),
      height: Math.round(sideways ? codedWidth : codedHeight),
      fps: frameRate(video['avg_frame_rate']) ?? frameRate(video['r_frame_rate']),
      videoCodec,
      audioCodec: audio ? text(audio['codec_name']) : null,
      bitrateKbps: bitrate !== null && bitrate > 0 ? Math.round(bitrate / 1000) : null,
      container,
      mimeType: container === 'mov' ? 'video/quicktime' : 'video/mp4',
    },
  };
}

/** RN-01: largura/altura = 9/16, com a tolerância (em %) de MEDIA_RATIO_TOLERANCE_PERCENT. */
export function isVertical(width: number, height: number, tolerancePercent: number): boolean {
  if (width <= 0 || height <= 0) return false;
  const deviationPercent = (Math.abs(width / height - VERTICAL_RATIO) / VERTICAL_RATIO) * 100;
  return deviationPercent <= tolerancePercent + 1e-9;
}

/** Aviso da recusa por proporção (RN-01), dizendo o que foi encontrado. */
export function notVerticalReason(width: number, height: number): string {
  const shape =
    width > height ? 'horizontal' : width === height ? 'quadrado' : 'vertical, mas fora da proporção 9:16';
  return `O vídeo tem ${width}×${height} (${shape}). Envie um vídeo vertical 9:16.`;
}
