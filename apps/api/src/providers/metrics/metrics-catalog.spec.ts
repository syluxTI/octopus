import { DESTINATIONS } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import {
  maskPostMetrics,
  POST_METRIC_KEYS,
  providesPostMetric,
  unavailableMetrics,
} from './metrics-catalog.js';

const FULL = { views: 10, likes: 9, comments: 8, shares: 7, saves: 6 };

describe('metrics-catalog', () => {
  it('só o Instagram fornece salvamentos; as outras métricas existem em todos os destinos', () => {
    for (const destination of DESTINATIONS) {
      for (const metric of POST_METRIC_KEYS) {
        const expected = metric !== 'saves' || destination === 'INSTAGRAM_REELS';
        expect(providesPostMetric(destination, metric), `${destination}.${metric}`).toBe(expected);
      }
    }
  });

  it('a máscara troca por null o que o destino não fornece e preserva o resto', () => {
    expect(maskPostMetrics('INSTAGRAM_REELS', FULL)).toEqual(FULL);
    expect(maskPostMetrics('TIKTOK_VIDEO', FULL)).toEqual({ ...FULL, saves: null });
    expect(maskPostMetrics('YOUTUBE_SHORTS', { ...FULL, shares: null })).toEqual({
      ...FULL,
      shares: null,
      saves: null,
    });
  });

  it('`unavailable` lista, por métrica, os destinos que não a fornecem, na ordem do produto', () => {
    expect(unavailableMetrics()).toEqual({
      views: [],
      likes: [],
      comments: [],
      shares: [],
      saves: DESTINATIONS.filter((destination) => destination !== 'INSTAGRAM_REELS'),
      followers: [],
    });
  });

  it('com um destino, considera só ele', () => {
    expect(unavailableMetrics('INSTAGRAM_REELS').saves).toEqual([]);
    expect(unavailableMetrics('FACEBOOK_REELS')).toEqual({
      views: [],
      likes: [],
      comments: [],
      shares: [],
      saves: ['FACEBOOK_REELS'],
      followers: [],
    });
  });
});
