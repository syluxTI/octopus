import { DESTINATIONS } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { ALL_AVAILABLE, emptySummaryFixture, summaryFixture, totalsFixture, ZERO_TOTALS } from './fixtures';
import {
  compare,
  consideredDestinations,
  dashboardState,
  formatChange,
  metricAvailability,
  missingNote,
  unavailableText,
} from './metrics';

describe('comparação com o período anterior', () => {
  it('subiu, caiu e ficou igual', () => {
    expect(compare(112, 100)).toEqual({ kind: 'up', percent: 12 });
    expect(compare(80, 100)).toEqual({ kind: 'down', percent: 20 });
    expect(compare(100, 100)).toEqual({ kind: 'same' });
    expect(compare(0, 0)).toEqual({ kind: 'same' });
  });

  it('sem base no período anterior não inventa percentual', () => {
    expect(compare(500, 0)).toEqual({ kind: 'none' });
    expect(compare(-3, 0)).toEqual({ kind: 'none' });
  });

  it('saldo negativo de seguidores não inverte o sentido', () => {
    expect(compare(10, -20)).toEqual({ kind: 'up', percent: 150 });
    expect(compare(-30, -20)).toEqual({ kind: 'down', percent: 50 });
  });

  it('escreve a variação em pt-BR', () => {
    expect(formatChange(12)).toBe('12%');
    expect(formatChange(3.44)).toBe('3,4%');
    expect(formatChange(3.02)).toBe('3%');
    expect(formatChange(14.78)).toBe('15%');
    expect(formatChange(4200)).toBe('mais de 999%');
  });
});

describe('disponibilidade das métricas por rede', () => {
  const { unavailable } = summaryFixture();

  it('todas as redes fornecem: disponível, sem aviso', () => {
    const availability = metricAvailability('views', unavailable, DESTINATIONS);
    expect(availability).toEqual({ state: 'available', missing: [], considered: 5 });
    expect(missingNote(availability)).toBeNull();
  });

  it('parte das redes não fornece: o número vale, com o aviso de quem ficou de fora', () => {
    const shares = metricAvailability('shares', unavailable, DESTINATIONS);
    expect(shares.state).toBe('partial');
    expect(missingNote(shares)).toBe('Não inclui YouTube e YouTube Shorts');
    expect(missingNote(metricAvailability('saves', unavailable, DESTINATIONS))).toBe(
      'Não inclui TikTok, Facebook, YouTube e YouTube Shorts',
    );
  });

  it('a rede filtrada não fornece: não disponível (nunca zero)', () => {
    const saves = metricAvailability('saves', unavailable, ['TIKTOK_VIDEO']);
    expect(saves.state).toBe('unavailable');
    expect(unavailableText(saves)).toBe('Não disponível nesta rede');
    expect(metricAvailability('saves', unavailable, ['INSTAGRAM_REELS']).state).toBe('available');
    // perfil do YouTube: os dois destinos dele ficam sem compartilhamentos
    const shares = metricAvailability('shares', unavailable, ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS']);
    expect(shares.state).toBe('unavailable');
    expect(unavailableText(shares)).toBe('Não disponível nestas redes');
  });

  it('seguidores valem por rede: YouTube e YouTube Shorts contam como uma', () => {
    expect(metricAvailability('followersGained', unavailable, DESTINATIONS)).toEqual({
      state: 'partial',
      missing: ['TikTok'],
      considered: 4,
    });
    expect(metricAvailability('followersGained', unavailable, ['TIKTOK_VIDEO']).state).toBe('unavailable');
    expect(
      metricAvailability('followersGained', { ...ALL_AVAILABLE, followers: ['YOUTUBE'] }, ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS']),
    ).toEqual({ state: 'unavailable', missing: ['YouTube'], considered: 1 });
  });

  it('engajamentos só ficam indisponíveis quando a rede não fornece nenhuma das quatro partes', () => {
    // sem compartilhamentos e salvamentos, o YouTube ainda tem curtidas e comentários
    expect(metricAvailability('engagements', unavailable, ['YOUTUBE_VIDEO']).state).toBe('available');
    const all = [...DESTINATIONS];
    const none = { ...ALL_AVAILABLE, likes: all, comments: all, shares: all, saves: all };
    expect(metricAvailability('engagements', none, ['TIKTOK_VIDEO']).state).toBe('unavailable');
    expect(metricAvailability('engagements', { ...none, likes: [] }, ['TIKTOK_VIDEO']).state).toBe('available');
  });

  it('o perfil escolhido restringe as redes consideradas', () => {
    const summary = summaryFixture();
    expect(consideredDestinations(summary, null)).toEqual([...DESTINATIONS]);
    expect(consideredDestinations(summary, ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'])).toEqual(['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS']);
    // com filtro de rede o resumo já traz um destino só
    const filtered = { byDestination: summary.byDestination.filter((item) => item.destination === 'YOUTUBE_SHORTS') };
    expect(consideredDestinations(filtered, ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'])).toEqual(['YOUTUBE_SHORTS']);
  });
});

describe('estado da tela', () => {
  it('com números coletados mostra os dados', () => {
    expect(dashboardState(summaryFixture(), 4)).toBe('data');
    expect(dashboardState(summaryFixture(), 0)).toBe('data');
  });

  it('publicou e a coleta ainda não trouxe números', () => {
    const summary = emptySummaryFixture({
      totals: totalsFixture({ ...ZERO_TOTALS, deliveries: 3, videos: 1 }),
      deliveryStatus: { total: 3, published: 3, failed: 0, queue: 0, other: 0 },
    });
    expect(dashboardState(summary, 4)).toBe('awaiting-metrics');
  });

  it('entregas criadas que ainda não saíram: mostra a situação delas', () => {
    const summary = emptySummaryFixture({ deliveryStatus: { total: 2, published: 0, failed: 1, queue: 1, other: 0 } });
    expect(dashboardState(summary, 4)).toBe('data');
  });

  it('nada publicado: convida a publicar; sem nenhuma conexão: convida a conectar', () => {
    expect(dashboardState(emptySummaryFixture(), 4)).toBe('no-publications');
    expect(dashboardState(emptySummaryFixture(), 0)).toBe('no-connections');
    // sem saber das conexões (lista de blocos ainda não chegou), não afirma que faltam
    expect(dashboardState(emptySummaryFixture(), null)).toBe('no-publications');
  });
});
