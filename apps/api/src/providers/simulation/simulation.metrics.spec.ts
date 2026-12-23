import { DESTINATION_NETWORK, DESTINATIONS, NETWORKS } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { POST_METRIC_KEYS } from '../metrics/metrics-catalog.js';
import type { ProfileCredentials } from '../provider.types.js';
import { providerRejection } from '../testing/fake-fetch.js';
import { simulationAccessToken, simulationFailureMarker, simulationPageToken } from './simulation.codec.js';
import {
  SIMULATION_METRICS_OPERATION,
  SimulationMetricsAdapter,
  simulatedFollowers,
  simulatedPostMetrics,
} from './simulation.metrics.js';

const HOUR = 3600;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-02T15:00:00.000Z');
const POST_IDS = ['sim-instagram-0a1b2c3d4e5f', 'sim-tiktok-ffeeddccbbaa', 'sim-youtube-001122334455', 'x'];
const AGES = [0, 60, HOUR, 6 * HOUR, DAY, 2 * DAY, 7 * DAY, 15 * DAY, 30 * DAY, 60 * DAY];

const credentials = (overrides: Partial<ProfileCredentials> = {}): ProfileCredentials => ({
  accessToken: 'token-que-nao-e-da-simulacao',
  profileExternalId: 'perfil-1',
  accountExternalId: 'conta-1',
  ...overrides,
});

describe('simulatedPostMetrics', () => {
  it('é determinística: o mesmo post com a mesma idade tem sempre os mesmos números', () => {
    for (const id of POST_IDS) {
      expect(simulatedPostMetrics(id, 3 * DAY)).toEqual(simulatedPostMetrics(id, 3 * DAY));
    }
    expect(simulatedPostMetrics(POST_IDS[0] as string, 3 * DAY)).not.toEqual(
      simulatedPostMetrics(POST_IDS[1] as string, 3 * DAY),
    );
  });

  it('só cresce com a idade: nenhum número diminui de uma medição para a seguinte', () => {
    for (const id of POST_IDS) {
      let previous = simulatedPostMetrics(id, AGES[0] as number);
      for (const age of AGES.slice(1)) {
        const current = simulatedPostMetrics(id, age);
        for (const key of POST_METRIC_KEYS) {
          expect(current[key], `${id} ${key} aos ${age}s`).toBeGreaterThanOrEqual(previous[key]);
        }
        previous = current;
      }
      expect(simulatedPostMetrics(id, 0).views).toBe(0);
      expect(simulatedPostMetrics(id, 30 * DAY).views).toBeGreaterThanOrEqual(295);
      expect(simulatedPostMetrics(id, DAY).views).toBeGreaterThan(simulatedPostMetrics(id, HOUR).views);
    }
  });

  it('idade inválida ou negativa conta como zero; os números são inteiros não negativos', () => {
    expect(simulatedPostMetrics('x', -50)).toEqual(simulatedPostMetrics('x', 0));
    expect(simulatedPostMetrics('x', Number.NaN)).toEqual(simulatedPostMetrics('x', 0));
    for (const value of Object.values(simulatedPostMetrics('x', 5 * DAY))) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('simulatedFollowers', () => {
  it('é determinística por rede e perfil e só cresce com o tempo', () => {
    const later = new Date(NOW.getTime() + 10 * DAY * 1000);
    for (const network of NETWORKS) {
      const today = simulatedFollowers(network, 'perfil-1', NOW);
      expect(today).toBe(simulatedFollowers(network, 'perfil-1', NOW));
      expect(today).toBeGreaterThanOrEqual(150);
      expect(simulatedFollowers(network, 'perfil-1', later)).toBeGreaterThanOrEqual(today + 10);
    }
    expect(simulatedFollowers('TIKTOK', 'perfil-1', NOW)).not.toBe(
      simulatedFollowers('TIKTOK', 'perfil-2', NOW),
    );
  });
});

describe('SimulationMetricsAdapter', () => {
  it('post: usa a idade contada de `publishedAt` e esconde o que o destino não fornece', async () => {
    for (const destination of DESTINATIONS) {
      const adapter = new SimulationMetricsAdapter(DESTINATION_NETWORK[destination], () => NOW);
      const metrics = await adapter.fetchPostMetrics({
        destination,
        credentials: credentials(),
        externalId: 'sim-post-1',
        publishedAt: new Date(NOW.getTime() - 2 * DAY * 1000),
      });
      const expected = simulatedPostMetrics('sim-post-1', 2 * DAY);

      expect(metrics.views).toBe(expected.views);
      expect(metrics.likes).toBe(expected.likes);
      expect(metrics.comments).toBe(expected.comments);
      expect(metrics.shares).toBe(expected.shares);
      expect(metrics.saves).toBe(destination === 'INSTAGRAM_REELS' ? expected.saves : null);
    }
  });

  it('post sem `publishedAt`: conta a idade da primeira vez que o processo viu o post', async () => {
    let now = NOW;
    const adapter = new SimulationMetricsAdapter('TIKTOK', () => now);
    const input = {
      destination: 'TIKTOK_VIDEO',
      credentials: credentials(),
      externalId: 'sim-post-2',
    } as const;

    expect((await adapter.fetchPostMetrics(input)).views).toBe(0);
    now = new Date(NOW.getTime() + 3 * DAY * 1000);
    expect((await adapter.fetchPostMetrics(input)).views).toBe(
      simulatedPostMetrics('sim-post-2', 3 * DAY).views,
    );
  });

  it('perfil: seguidores da rede e do perfil no instante do relógio', async () => {
    const adapter = new SimulationMetricsAdapter('YOUTUBE', () => NOW);

    await expect(adapter.fetchProfileMetrics({ credentials: credentials() })).resolves.toEqual({
      followers: simulatedFollowers('YOUTUBE', 'perfil-1', NOW),
    });
  });

  it('marcador de falha na conta ou no perfil faz a coleta falhar com o tipo pedido', async () => {
    const adapter = new SimulationMetricsAdapter('INSTAGRAM', () => NOW);
    const limited = credentials({
      accountExternalId: `sim-ig-${simulationFailureMarker(SIMULATION_METRICS_OPERATION, 'RATE_LIMIT')}`,
    });
    const revoked = credentials({
      profileExternalId: `sim-ig-${simulationFailureMarker(SIMULATION_METRICS_OPERATION, 'AUTH')}`,
    });

    const rateLimit = await providerRejection(
      adapter.fetchPostMetrics({ destination: 'INSTAGRAM_REELS', credentials: limited, externalId: 'p' }),
    );
    expect(rateLimit.kind).toBe('RATE_LIMIT');
    expect(rateLimit.retryAfterSeconds).toBe(60);

    const auth = await providerRejection(adapter.fetchProfileMetrics({ credentials: revoked }));
    expect(auth.kind).toBe('AUTH');

    // Marcador de outra operação (ex.: publicação) não atinge as métricas.
    const other = credentials({ accountExternalId: `sim-ig-${simulationFailureMarker('publicar', 'AUTH')}` });
    await expect(adapter.fetchProfileMetrics({ credentials: other })).resolves.toMatchObject({
      followers: expect.any(Number) as number,
    });
  });

  it('token da simulação de outra rede, do tipo errado ou vencido é recusado com AUTH', async () => {
    const adapter = new SimulationMetricsAdapter('TIKTOK', () => NOW);
    const future = new Date(NOW.getTime() + HOUR * 1000);
    const past = new Date(NOW.getTime() - HOUR * 1000);
    const fetch = (accessToken: string) =>
      adapter.fetchPostMetrics({
        destination: 'TIKTOK_VIDEO',
        credentials: credentials({ accessToken }),
        externalId: 'p',
        publishedAt: past,
      });

    await expect(fetch(simulationAccessToken('TIKTOK', 'sim-tt-1', future, 1))).resolves.toBeDefined();
    expect(
      (await providerRejection(fetch(simulationAccessToken('YOUTUBE', 'sim-yt-1', future, 1)))).kind,
    ).toBe('AUTH');
    expect((await providerRejection(fetch(simulationAccessToken('TIKTOK', 'sim-tt-1', past, 1)))).kind).toBe(
      'AUTH',
    );

    const facebook = new SimulationMetricsAdapter('FACEBOOK', () => NOW);
    const page = (accessToken: string) =>
      facebook.fetchProfileMetrics({ credentials: credentials({ accessToken }) });
    await expect(page(simulationPageToken('sim-fb-1', 2))).resolves.toBeDefined();
    expect(
      (await providerRejection(page(simulationAccessToken('FACEBOOK', 'sim-fb-1', future, 1)))).kind,
    ).toBe('AUTH');
  });

  it('recusa destino de outra rede (erro de programação)', async () => {
    const adapter = new SimulationMetricsAdapter('TIKTOK', () => NOW);

    await expect(
      adapter.fetchPostMetrics({ destination: 'YOUTUBE_VIDEO', credentials: credentials(), externalId: 'p' }),
    ).rejects.toThrow('não é da rede');
  });
});
