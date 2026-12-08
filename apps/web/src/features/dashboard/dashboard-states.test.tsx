import { screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blockFixture } from '@/features/connections/fixtures';
import { API, server } from '@/test/server';
import {
  emptySummaryFixture,
  previousTotalsFixture,
  summaryFixture,
  topVideoFixture,
  totalsFixture,
  ZERO_TOTALS,
} from './fixtures';
import {
  emitMetricsUpdated,
  freezeNow,
  installFakeRealtime,
  kpiCard,
  lastCall,
  mockDashboardApi,
  numberIn,
  openDashboard,
  openLoadedDashboard,
  section,
  setupUser,
  where,
} from './test-support';

beforeEach(() => freezeNow());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Dashboard — carregando', () => {
  it('mostra os cartões em esqueleto, no formato final, até os números chegarem', async () => {
    const state = mockDashboardApi();
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // As três rotas só respondem quando o teste liberar.
    const held = async () => {
      await gate;
      return undefined;
    };
    server.use(
      http.get(`*${API}/dashboard/summary`, held),
      http.get(`*${API}/dashboard/timeseries`, held),
      http.get(`*${API}/dashboard/top-videos`, held),
    );
    await openDashboard({ state });

    expect(await screen.findByText('Carregando os resultados')).toBeInTheDocument();
    expect(screen.getByText('Carregando a evolução diária')).toBeInTheDocument();
    expect(screen.getByText('Carregando os melhores vídeos')).toBeInTheDocument();
    // os cartões já estão no lugar, com o rótulo e o número em esqueleto
    const cards = within(screen.getByRole('list', { name: 'Resultados por rede' })).getAllByRole('article');
    expect(cards).toHaveLength(6);
    for (const card of [...cards, kpiCard('Engajamentos'), kpiCard('Seguidores ganhos')]) {
      expect(card).toHaveAttribute('aria-busy', 'true');
      expect(within(card).getAllByTestId('skeleton').length).toBeGreaterThan(0);
      expect(numberIn(card)).toBeNull();
    }
    expect(within(section('Visualizações')).getAllByTestId('skeleton')).toHaveLength(1);
    expect(within(section('Engajamentos em detalhe')).getAllByTestId('skeleton')).toHaveLength(4);
    // nada de número, comparação ou "atualizado" antes da resposta
    expect(document.querySelector('[data-part="delta"]')).toBeNull();
    expect(document.querySelector('[data-part="updated-at"]')).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: /Nenhuma publicação|Conecte suas redes/ })).not.toBeInTheDocument();

    release();
    await waitFor(() => expect(numberIn(section('Visualizações'))).toBe('137,0 mil'));
    expect(await screen.findByRole('table', { name: 'Visualizações por dia' })).toBeInTheDocument();
    expect(await screen.findByRole('list', { name: 'Vídeos de melhor desempenho' })).toBeInTheDocument();
    expect(screen.queryByTestId('skeleton')).not.toBeInTheDocument();
    expect(screen.queryByText('Carregando os resultados')).not.toBeInTheDocument();
    expect(kpiCard('Engajamentos')).not.toHaveAttribute('aria-busy');
  });
});

describe('Dashboard — erro', () => {
  it('falha no resumo: explica e "Tentar de novo" recarrega', async () => {
    const user = setupUser();
    const state = mockDashboardApi();
    state.failing.add('summary');
    await openDashboard({ state });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar o Dashboard');
    expect(alert).toHaveTextContent('Erro interno. Tente de novo em instantes.');
    // sem números inventados nem estado vazio no lugar do erro
    expect(screen.queryByRole('list', { name: 'Resultados por rede' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: /Nenhuma publicação/ })).not.toBeInTheDocument();
    // os filtros continuam à mão
    expect(screen.getByRole('button', { name: 'Mês anterior' })).toBeInTheDocument();

    state.failing.clear();
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(numberIn(section('Visualizações'))).toBe('137,0 mil'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(state.calls.summary).toHaveLength(2);
  });

  it('falha só no gráfico ou só nos vídeos: o resto da tela continua e cada parte tem o seu "Tentar de novo"', async () => {
    const user = setupUser();
    const state = mockDashboardApi();
    state.failing.add('timeseries');
    state.failing.add('topVideos');
    await openDashboard({ state });

    await waitFor(() => expect(numberIn(section('Visualizações'))).toBe('137,0 mil'));
    const chart = section('Evolução diária');
    const chartAlert = await within(chart).findByRole('alert');
    expect(chartAlert).toHaveTextContent('Não foi possível carregar a evolução diária');
    const videos = section('Melhores vídeos');
    const videosAlert = await within(videos).findByRole('alert');
    expect(videosAlert).toHaveTextContent('Não foi possível carregar os melhores vídeos');

    state.failing.clear();
    await user.click(within(chartAlert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('table', { name: 'Visualizações por dia' })).toBeInTheDocument();
    // os vídeos continuam com o erro até a própria tentativa
    expect(within(section('Melhores vídeos')).getByRole('alert')).toBeInTheDocument();
    await user.click(within(section('Melhores vídeos')).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('list', { name: 'Vídeos de melhor desempenho' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('falha ao atualizar com dados na tela: mantém os números e avisa', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard();
    state.failing.add('summary');
    await app.queryClient.invalidateQueries({ queryKey: ['dashboard', 'summary'] });

    const notice = await screen.findByText('Não foi possível atualizar agora');
    expect(notice.closest('[role="status"]')).toHaveTextContent('Os números abaixo são os da última leitura.');
    expect(numberIn(section('Visualizações'))).toBe('137,0 mil');

    state.failing.clear();
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(screen.queryByText('Não foi possível atualizar agora')).not.toBeInTheDocument());
  });
});

describe('Dashboard — vazios, com o próximo passo', () => {
  it('sem nenhuma conexão: convida a conectar as redes', async () => {
    await openDashboard({ summary: emptySummaryFixture(), blocks: [] });
    expect(await screen.findByRole('heading', { level: 2, name: 'Conecte suas redes para começar' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir para Conexões' })).toHaveAttribute('href', '/conexoes');
    expect(screen.queryByRole('link', { name: 'Publicar um vídeo' })).not.toBeInTheDocument();
    // nenhum número de enfeite
    expect(screen.queryByRole('list', { name: 'Resultados por rede' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Evolução diária' })).not.toBeInTheDocument();
  });

  it('bloco criado mas nenhuma conta conectada também é "sem conexões"', async () => {
    await openDashboard({ summary: emptySummaryFixture(), blocks: [blockFixture()] });
    expect(await screen.findByRole('heading', { level: 2, name: 'Conecte suas redes para começar' })).toBeInTheDocument();
  });

  it('com conexões e nada publicado no período: convida a publicar', async () => {
    await openDashboard({ summary: emptySummaryFixture() });
    expect(await screen.findByRole('heading', { level: 2, name: 'Nenhuma publicação neste período' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Publicar um vídeo' })).toHaveAttribute('href', '/publicar');
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).not.toBeInTheDocument();
    expect(document.querySelector('[data-part="updated-at"]')).toHaveTextContent('Ainda sem coleta de métricas');
    expect(screen.queryByRole('list', { name: 'Resultados por rede' })).not.toBeInTheDocument();
  });

  it('nada para os filtros escolhidos: oferece limpar os filtros', async () => {
    const user = setupUser();
    const state = mockDashboardApi({ summary: emptySummaryFixture() });
    const { app } = await openDashboard({ state, search: '?mes=2026-10&rede=tiktok' });
    const title = await screen.findByRole('heading', { level: 2, name: 'Nenhuma publicação com estes filtros' });
    const empty = title.closest('[data-surface="card"]') as HTMLElement;
    expect(within(empty).getByRole('link', { name: 'Publicar um vídeo' })).toBeInTheDocument();

    // com números de volta ao limpar, a tela sai do vazio
    state.summary = summaryFixture();
    await user.click(within(empty).getByRole('button', { name: 'Limpar filtros' }));
    expect(where(app)).toBe('/dashboard');
    await waitFor(() => expect(numberIn(section('Visualizações'))).toBe('137,0 mil'));
    expect(lastCall(state, 'summary')).toEqual({ from: '2026-12-01', to: '2026-12-02' });
  });

  it('publicou e a coleta ainda não chegou: avisa que os números aparecem minutos depois', async () => {
    await openDashboard({
      summary: emptySummaryFixture({
        totals: totalsFixture({ ...ZERO_TOTALS, deliveries: 3, videos: 1 }),
        deliveryStatus: { total: 4, published: 3, failed: 0, queue: 1, other: 0 },
      }),
      topVideos: [],
    });
    const notice = (await screen.findByText('Ainda sem números neste período')).closest('[role="status"]');
    expect(notice).toHaveTextContent('Os números aparecem alguns minutos depois da publicação.');
    expect(notice).toHaveAttribute('data-tone', 'info');
    expect(document.querySelector('[data-part="updated-at"]')).toHaveTextContent('Ainda sem coleta de métricas');

    // o que já se sabe aparece: o vídeo publicado e as entregas
    expect(numberIn(kpiCard('Publicações'))).toBe('1 vídeo');
    expect(kpiCard('Publicações')).toHaveTextContent('3 entregas publicadas · 1 na fila');
    expect(numberIn(section('Visualizações'))).toBe('0');
    expect(screen.queryByRole('heading', { level: 2, name: /Nenhuma publicação/ })).not.toBeInTheDocument();
  });
});

describe('Dashboard — tempo real', () => {
  it('"metrics.updated" refaz as três consultas e a tela mostra os números novos', async () => {
    installFakeRealtime();
    const { state } = await openLoadedDashboard();
    expect(numberIn(section('Visualizações'))).toBe('137,0 mil');
    expect(state.calls.summary).toHaveLength(1);

    state.summary = summaryFixture({
      totals: totalsFixture({ views: 140500, followersGained: 1700 }),
      previous: previousTotalsFixture(),
      updatedAt: '2026-12-02T14:58:00.000Z',
    });
    state.topVideos = [topVideoFixture({ baseText: 'Vídeo que acabou de subir', views: 90000 })];
    emitMetricsUpdated();

    await waitFor(() => expect(numberIn(section('Visualizações'))).toBe('140,5 mil'));
    expect(numberIn(kpiCard('Seguidores ganhos'))).toBe('1.700');
    expect(document.querySelector('[data-part="updated-at"]')).toHaveTextContent('Atualizado às 11:58');
    expect(await screen.findByText(/Vídeo que acabou de subir/)).toBeInTheDocument();
    expect(state.calls.summary).toHaveLength(2);
    expect(state.calls.timeseries).toHaveLength(2);
    expect(state.calls.topVideos).toHaveLength(2);
    // a releitura mantém os filtros em uso
    expect(lastCall(state, 'summary')).toEqual({ from: '2026-12-01', to: '2026-12-02' });
  });
});
