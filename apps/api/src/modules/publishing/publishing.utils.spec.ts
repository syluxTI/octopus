import { describe, expect, it } from 'vitest';
import { ProviderError } from '../../providers/provider.types.js';
import {
  clampSeconds,
  describeError,
  ERROR_MESSAGE_MAX,
  formatAppDateTime,
  formatDuration,
  GENERIC_NETWORK_ERROR,
  isEmptyState,
  readState,
  retryDelaySeconds,
  rollingWindowRelease,
  safeErrorCode,
  safeErrorMessage,
  YOUTUBE_QUOTA_TIMEZONE,
  zonedDayBounds,
} from './publishing.utils.js';

describe('safeErrorMessage', () => {
  it('mantém uma mensagem comum, em uma linha só', () => {
    expect(safeErrorMessage('O TikTok recusou o vídeo:\n  duração acima do permitido.')).toBe(
      'O TikTok recusou o vídeo: duração acima do permitido.',
    );
  });

  it('tira os tokens conhecidos e tudo que tem cara de segredo', () => {
    const token = 'at-instagram-123456';
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N';
    const opaque = 'EAAG'.padEnd(60, 'x9Z');
    const message = safeErrorMessage(
      `Falhou com ${token}, Bearer abc.def-123, access_token=segredo1 e ${jwt} mais ${opaque} no fim`,
      [token],
    );
    for (const secret of [token, 'abc.def-123', 'segredo1', jwt, opaque])
      expect(message).not.toContain(secret);
    expect(message).toContain('[omitido]');
    expect(message).toMatch(/^Falhou com/);
  });

  it('corta a parte assinada das URLs', () => {
    const message = safeErrorMessage(
      'Não deu para baixar https://cdn.rede.test/videos/a.mp4?X-Amz-Signature=abcdef&X-Amz-Expires=900 agora',
    );
    expect(message).toBe('Não deu para baixar https://cdn.rede.test/videos/a.mp4 agora');
  });

  it('não repassa corpo cru da rede (JSON ou HTML)', () => {
    expect(safeErrorMessage('{"error":{"message":"Invalid OAuth","fbtrace_id":"A1"}}')).toBe(
      GENERIC_NETWORK_ERROR,
    );
    expect(safeErrorMessage('<!DOCTYPE html><html><body>502</body></html>')).toBe(GENERIC_NETWORK_ERROR);
    expect(safeErrorMessage('A rede respondeu: {"error":{"code":190}}')).toBe('A rede respondeu');
  });

  it('limita o tamanho e usa o texto padrão quando não sobra nada', () => {
    const long = safeErrorMessage('palavra '.repeat(200));
    expect(long.length).toBeLessThanOrEqual(ERROR_MESSAGE_MAX);
    expect(long.endsWith('…')).toBe(true);
    expect(safeErrorMessage('')).toBe(GENERIC_NETWORK_ERROR);
    expect(safeErrorMessage(undefined)).toBe(GENERIC_NETWORK_ERROR);
    expect(safeErrorMessage('   ', [], 'Padrão')).toBe('Padrão');
  });
});

describe('describeError e safeErrorCode', () => {
  it('descreve o erro da rede com tipo e código, sem o token', () => {
    const error = new ProviderError('AUTH', 'Token tk-secreto-999 inválido', { code: '190' });
    expect(describeError(error, ['tk-secreto-999'])).toBe('AUTH [190]: Token [omitido] inválido');
    expect(describeError(new TypeError('quebrou'))).toBe('TypeError: quebrou');
  });

  it('aceita só códigos curtos e simples', () => {
    expect(safeErrorCode('190/463')).toBe('190/463');
    expect(safeErrorCode('rate limit exceeded!')).toBe('ratelimitexceeded');
    expect(safeErrorCode('x'.repeat(100))).toHaveLength(64);
    expect(safeErrorCode('')).toBeNull();
    expect(safeErrorCode(undefined)).toBeNull();
  });
});

describe('retryDelaySeconds', () => {
  const tuning = { retryBaseSeconds: 30, retryFactor: 3, retryMaxSeconds: 900, retryJitterRatio: 0 };

  it('cresce a cada tentativa e respeita o teto', () => {
    expect([1, 2, 3, 4, 5, 9].map((attempt) => retryDelaySeconds(attempt, tuning))).toEqual([
      30, 90, 270, 810, 900, 900,
    ]);
  });

  it('soma a folga aleatória por cima', () => {
    const jittered = { ...tuning, retryJitterRatio: 0.2 };
    expect(retryDelaySeconds(1, jittered, () => 0)).toBe(30);
    expect(retryDelaySeconds(1, jittered, () => 1)).toBeCloseTo(36);
  });
});

describe('clampSeconds e estado', () => {
  it('limita o valor e usa o padrão quando ele não serve', () => {
    expect(clampSeconds(10, 30, 900, 60)).toBe(30);
    expect(clampSeconds(5_000, 30, 900, 60)).toBe(900);
    expect(clampSeconds(undefined, 30, 900, 60)).toBe(60);
    expect(clampSeconds(Number.NaN, 30, 900, 60)).toBe(60);
    expect(clampSeconds(-1, 0, 900, 60)).toBe(60);
  });

  it('lê o estado do adaptador só quando é um objeto', () => {
    expect(readState({ a: 1 })).toEqual({ a: 1 });
    expect(readState(null)).toBeNull();
    expect(readState([1])).toBeNull();
    expect(readState('x')).toBeNull();
    expect(isEmptyState(null)).toBe(true);
    expect(isEmptyState({})).toBe(true);
    expect(isEmptyState({ uploadId: 'u' })).toBe(false);
  });
});

describe('horários', () => {
  it('acha o dia do Pacífico no horário padrão (UTC-8)', () => {
    const { start, end } = zonedDayBounds(new Date('2026-12-02T20:00:00Z'), YOUTUBE_QUOTA_TIMEZONE);
    expect(start.toISOString()).toBe('2026-12-02T08:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-03T08:00:00.000Z');
  });

  it('acha o dia do Pacífico no horário de verão (UTC-7), inclusive antes da meia-noite local', () => {
    const { start, end } = zonedDayBounds(new Date('2026-07-01T03:00:00Z'), YOUTUBE_QUOTA_TIMEZONE);
    expect(start.toISOString()).toBe('2026-06-30T07:00:00.000Z');
    expect(end.toISOString()).toBe('2026-07-01T07:00:00.000Z');
  });

  it('acerta o dia em que o horário de verão começa (dia de 23 horas)', () => {
    const { start, end } = zonedDayBounds(new Date('2026-03-08T18:00:00Z'), YOUTUBE_QUOTA_TIMEZONE);
    expect(start.toISOString()).toBe('2026-03-08T08:00:00.000Z');
    expect(end.toISOString()).toBe('2026-03-09T07:00:00.000Z');
  });

  it('mostra a hora em Brasília', () => {
    expect(formatAppDateTime(new Date('2026-12-03T17:30:00Z'))).toBe('03/12 às 14:30 (horário de Brasília)');
    expect(formatAppDateTime(new Date('2026-12-03T01:05:00Z'))).toBe('02/12 às 22:05 (horário de Brasília)');
  });

  it('escreve durações por extenso', () => {
    expect(formatDuration(48 * 3600)).toBe('48 horas');
    expect(formatDuration(3600)).toBe('1 hora');
    expect(formatDuration(120)).toBe('2 minutos');
    expect(formatDuration(1)).toBe('1 segundo');
  });
});

describe('rollingWindowRelease', () => {
  const DAY = 24 * 3600 * 1000;
  const at = (iso: string): Date => new Date(iso);

  it('devolve null enquanto a janela tem vaga', () => {
    expect(rollingWindowRelease([at('2026-12-02T10:00:00Z')], 2, DAY)).toBeNull();
    expect(rollingWindowRelease([], 1, DAY)).toBeNull();
  });

  it('libera quando a publicação mais antiga que ocupa a última vaga sai da janela', () => {
    const published = [at('2026-12-02T10:00:00Z'), at('2026-12-02T12:00:00Z'), at('2026-12-02T15:00:00Z')];
    // Limite 3: a das 10h precisa sair. Limite 2 (já estourado): a das 12h precisa sair.
    expect(rollingWindowRelease(published, 3, DAY)?.toISOString()).toBe('2026-12-03T10:00:00.000Z');
    expect(rollingWindowRelease(published, 2, DAY)?.toISOString()).toBe('2026-12-03T12:00:00.000Z');
  });
});
