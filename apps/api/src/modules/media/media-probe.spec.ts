import { describe, expect, it } from 'vitest';
import { isVertical, notVerticalReason, parseProbeOutput } from './media-probe.js';
import {
  expectedPartSize,
  newStorageKey,
  planParts,
  readUploadState,
  thumbnailKeyFor,
} from './upload-state.js';

const MIB = 1024 * 1024;

function probeOutput(video: Record<string, unknown> = {}, format: Record<string, unknown> = {}) {
  return {
    streams: [
      { codec_type: 'audio', codec_name: 'aac', avg_frame_rate: '0/0' },
      {
        codec_type: 'video',
        codec_name: 'h264',
        width: 1080,
        height: 1920,
        avg_frame_rate: '30000/1001',
        r_frame_rate: '30/1',
        duration: '12.5',
        disposition: { attached_pic: 0 },
        ...video,
      },
    ],
    format: {
      format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
      duration: '12.480000',
      bit_rate: '4500123',
      tags: { major_brand: 'isom' },
      ...format,
    },
  };
}

describe('parseProbeOutput', () => {
  it('lê duração, dimensões, fps, codecs, bitrate e contêiner', () => {
    expect(parseProbeOutput(probeOutput())).toEqual({
      kind: 'video',
      properties: {
        durationMs: 12_480,
        width: 1080,
        height: 1920,
        fps: 29.97,
        videoCodec: 'h264',
        audioCodec: 'aac',
        bitrateKbps: 4500,
        container: 'mp4',
        mimeType: 'video/mp4',
      },
    });
  });

  it('aplica a rotação gravada no arquivo (matriz de exibição ou etiqueta antiga)', () => {
    const sideways = { width: 1920, height: 1080 };
    const dimensions = (video: Record<string, unknown>): unknown => {
      const outcome = parseProbeOutput(probeOutput({ ...sideways, ...video }));
      return outcome.kind === 'video' ? [outcome.properties.width, outcome.properties.height] : outcome;
    };
    expect(dimensions({})).toEqual([1920, 1080]);
    expect(dimensions({ side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }] })).toEqual([
      1080, 1920,
    ]);
    expect(dimensions({ side_data_list: [{ rotation: 90 }] })).toEqual([1080, 1920]);
    expect(dimensions({ tags: { rotate: '270' } })).toEqual([1080, 1920]);
    expect(dimensions({ tags: { rotate: '180' } })).toEqual([1920, 1080]);
    // A matriz de exibição vale mais que a etiqueta.
    expect(dimensions({ tags: { rotate: '0' }, side_data_list: [{ rotation: 90 }] })).toEqual([1080, 1920]);
  });

  it('QuickTime vira video/quicktime; sem áudio, audioCodec é null; fps cai para r_frame_rate', () => {
    const outcome = parseProbeOutput({
      streams: [
        {
          codec_type: 'video',
          codec_name: 'hevc',
          width: 720,
          height: 1280,
          avg_frame_rate: '0/0',
          r_frame_rate: '60/1',
        },
      ],
      format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '3', tags: { major_brand: 'qt  ' } },
    });
    expect(outcome).toMatchObject({
      kind: 'video',
      properties: {
        container: 'mov',
        mimeType: 'video/quicktime',
        audioCodec: null,
        fps: 60,
        bitrateKbps: null,
      },
    });
  });

  it('recusa o que não é vídeo MP4/MOV, sem trilha de vídeo ou sem duração', () => {
    const reason = (output: unknown): string => {
      const outcome = parseProbeOutput(output);
      return outcome.kind === 'invalid' ? outcome.reason : 'aceito';
    };
    expect(reason({})).toContain('não é um vídeo MP4 ou MOV');
    expect(reason(null)).toContain('não é um vídeo MP4 ou MOV');
    expect(reason(probeOutput({}, { format_name: 'matroska,webm' }))).toContain('não é um vídeo MP4 ou MOV');
    expect(reason(probeOutput({ codec_type: 'data' }))).toContain('trilha de vídeo');
    // Capa embutida não conta como vídeo.
    expect(reason(probeOutput({ disposition: { attached_pic: 1 } }))).toContain('trilha de vídeo');
    expect(reason(probeOutput({ width: 0 }))).toContain('trilha de vídeo');
    expect(reason(probeOutput({ duration: undefined }, { duration: 'N/A' }))).toContain('duração');
    expect(reason(probeOutput({}, { duration: '0.000000' }))).toContain('duração');
  });
});

describe('RN-01: vertical 9:16', () => {
  it('aceita 9:16 dentro da tolerância e recusa o resto', () => {
    expect(isVertical(1080, 1920, 2)).toBe(true);
    expect(isVertical(720, 1280, 0)).toBe(true);
    expect(isVertical(1080, 1900, 2)).toBe(true); // 0,5684: desvio de 1,05%
    expect(isVertical(1080, 1900, 1)).toBe(false);
    expect(isVertical(1080, 1350, 2)).toBe(false); // 4:5
    expect(isVertical(1920, 1080, 2)).toBe(false);
    expect(isVertical(1080, 1080, 20)).toBe(false);
    expect(isVertical(0, 1920, 2)).toBe(false);
  });

  it('o aviso diz o que foi encontrado', () => {
    expect(notVerticalReason(1920, 1080)).toBe(
      'O vídeo tem 1920×1080 (horizontal). Envie um vídeo vertical 9:16.',
    );
    expect(notVerticalReason(1080, 1080)).toBe(
      'O vídeo tem 1080×1080 (quadrado). Envie um vídeo vertical 9:16.',
    );
    expect(notVerticalReason(1080, 1350)).toBe(
      'O vídeo tem 1080×1350 (vertical, mas fora da proporção 9:16). Envie um vídeo vertical 9:16.',
    );
  });
});

describe('plano das partes e chaves do armazenamento', () => {
  it('corta em partes do tamanho configurado; só a última é menor', () => {
    expect(planParts(1, 8 * MIB)).toEqual({ partSize: 8 * MIB, partCount: 1 });
    expect(planParts(16 * MIB, 8 * MIB)).toEqual({ partSize: 8 * MIB, partCount: 2 });
    const plan = planParts(16 * MIB + 1, 8 * MIB);
    expect(plan).toEqual({ partSize: 8 * MIB, partCount: 3 });
    expect(expectedPartSize(plan, 16 * MIB + 1, 1)).toBe(8 * MIB);
    expect(expectedPartSize(plan, 16 * MIB + 1, 3)).toBe(1);
    expect(expectedPartSize({ partSize: 8 * MIB, partCount: 1 }, 1234, 1)).toBe(1234);
  });

  it('arquivo enorme: as partes crescem para caber no limite de 10 000 partes', () => {
    const size = 100 * 1024 * MIB;
    const plan = planParts(size, 5 * MIB);
    expect(plan.partCount).toBeLessThanOrEqual(10_000);
    expect(plan.partSize * plan.partCount).toBeGreaterThanOrEqual(size);
  });

  it('a chave não usa nada do nome enviado e a miniatura fica na mesma pasta', () => {
    const workspaceId = '0193a1b2-0000-7000-8000-000000000001';
    const key = newStorageKey(workspaceId, '.mov');
    expect(key).toMatch(new RegExp(`^media/${workspaceId}/[0-9a-f-]{36}/video\\.mov$`));
    expect(newStorageKey(workspaceId, '.mov')).not.toBe(key);
    expect(thumbnailKeyFor(key)).toBe(key.replace('video.mov', 'thumb.jpg'));
  });

  it('estado do envio fora do formato é tratado como ausente', () => {
    const state = { uploadId: 'abc', partSize: 5 * MIB, partCount: 2, expiresAt: '2026-12-03T10:00:00.000Z' };
    expect(readUploadState(state)).toEqual(state);
    expect(readUploadState(null)).toBeNull();
    expect(readUploadState({ ...state, partCount: 0 })).toBeNull();
    expect(readUploadState({ ...state, expiresAt: 'amanhã' })).toBeNull();
  });
});
