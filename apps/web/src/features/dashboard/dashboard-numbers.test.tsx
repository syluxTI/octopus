import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { summaryFixture } from './fixtures';
import {
  engagementPart,
  freezeNow,
  kpiCard,
  lastCall,
  numberIn,
  openDashboard,
  openLoadedDashboard,
  pill,
  section,
  setupUser,
  trendOf,
  where,
} from './test-support';

beforeEach(() => freezeNow());
afterEach(() => vi.useRealTimers());

const part = (root: Element, name: string) => Array.from(root.querySelectorAll(`[data-part="${name}"]`));
const chartTable = (name: string) => screen.getByRole('table', { name });
const rowOf = (table: HTMLElement, day: string) =>
  within(table).getByRole('rowheader', { name: day }).closest('tr') as HTMLElement;

describe('Dashboard — números principais e comparação (RF-01, RF-03)', () => {
  it('mostra visualizações, engajamentos, seguidores ganhos e publicações com a variação sobre o período anterior', async () => {
    await openLoadedDashboard();

    // visualizações: número principal, valor exato, +12% e o medidor da comparação
    const views = section('Visualizações');
    expect(numberIn(views)).toBe('137,0 mil');
    expect(views.querySelector('.display-score')).toHaveTextContent('137');
    expect(views).toHaveTextContent('137.036 no total');
    expect(trendOf(views)).toBe('up');
    expect(views).toHaveTextContent('12% acima do período anterior');
    expect(within(views).getByRole('img', { name: 'Visualizações em 112% do período anterior' })).toBeInTheDocument();

    // engajamentos: +14,8% → 15%
    const engagements = kpiCard('Engajamentos');
    expect(numberIn(engagements)).toBe('9,4 mil');
    expect(trendOf(engagements)).toBe('up');
    expect(engagements).toHaveTextContent('15% acima do período anterior');

    // seguidores ganhos: caiu, sem laranja de alerta (queda não é pendência)
    const followers = kpiCard('Seguidores ganhos');
    expect(numberIn(followers)).toBe('1.286');
    expect(trendOf(followers)).toBe('down');
    expect(followers).toHaveTextContent('14% abaixo do período anterior');
    expect(followers).not.toHaveAttribute('data-alert');
    expect(followers.querySelector('.text-alert-ink, .text-alert')).toBeNull();

    // publicações: vídeos e entregas do período, com a comparação
    const publications = kpiCard('Publicações');
    expect(numberIn(publications)).toBe('12 vídeos');
    expect(publications).toHaveTextContent('46 entregas publicadas · 1 na fila');
    expect(trendOf(publications)).toBe('up');
    expect(publications).toHaveTextContent('20% acima do período anterior');
    expect(within(publications).getByRole('img', { name: '46 de 48 entregas criadas no período já publicadas' })).toBeInTheDocument();
    expect(within(publications).getByRole('link', { name: 'Ver publicações na Biblioteca' })).toHaveAttribute('href', '/biblioteca');
    // entrega com erro é pendência real: aí sim o alerta
    expect(publications).toHaveAttribute('data-alert', 'true');
    expect(within(publications).getByText('1 entrega com erro')).toHaveClass('text-alert-ink');
  });

  it('diz com que período compara, quando foi a última coleta e que o mês ainda está em andamento', async () => {
    await openLoadedDashboard();
    // O mês está no dia 2: os números (e a comparação) vão só até hoje.
    expect(screen.getByText(/Resultados das publicações feitas pelo Octopus de 1 a 2 de dez\. de 2026\./)).toBeInTheDocument();
    expect(document.querySelector('[data-part="comparison-period"]')).toHaveTextContent(
      'Comparação com 29 a 30 de nov. de 2026 · período em andamento, contado até hoje',
    );
    // 14:42 UTC = 11:42 em Brasília
    expect(document.querySelector('[data-part="updated-at"]')).toHaveTextContent('Atualizado às 11:42');
  });

  it('mês encerrado não leva o aviso de período em andamento; coleta de outro dia mostra a data', async () => {
    await openLoadedDashboard({
      search: '?mes=2026-10',
      summary: summaryFixture({ updatedAt: '2026-11-30T20:05:00.000Z' }),
    });
    const comparison = document.querySelector('[data-part="comparison-period"]');
    expect(comparison).toHaveTextContent('Comparação com 31 de ago. a 30 de set. de 2026');
    expect(comparison).not.toHaveTextContent('em andamento');
    expect(document.querySelector('[data-part="updated-at"]')).toHaveTextContent('Atualizado em 30/11/2026 às 17:05');
  });

  it('detalha os engajamentos: igual, queda, sem base de comparação e alta', async () => {
    await openLoadedDashboard();
    const detail = section('Engajamentos em detalhe');
    expect(within(detail).getAllByRole('term').map((term) => term.textContent)).toEqual([
      'Curtidas',
      'Comentários',
      'Compartilhamentos',
      'Salvamentos',
    ]);

    expect(numberIn(engagementPart('likes'))).toBe('6,1 mil');
    expect(trendOf(engagementPart('likes'))).toBe('same');
    expect(engagementPart('likes')).toHaveTextContent('Igual ao período anterior');

    expect(numberIn(engagementPart('comments'))).toBe('1,2 mil');
    expect(trendOf(engagementPart('comments'))).toBe('down');
    expect(engagementPart('comments')).toHaveTextContent('20% abaixo do período anterior');

    // período anterior zerado: nada de infinito
    expect(numberIn(engagementPart('shares'))).toBe('1,5 mil');
    expect(trendOf(engagementPart('shares'))).toBe('none');
    expect(engagementPart('shares')).toHaveTextContent('Sem base de comparação');
    expect(engagementPart('shares')).not.toHaveTextContent(/Infinity|NaN|∞/);

    expect(numberIn(engagementPart('saves'))).toBe('612');
    expect(trendOf(engagementPart('saves'))).toBe('up');
    expect(engagementPart('saves')).toHaveTextContent('2% acima do período anterior');
  });
});

describe('Dashboard — métrica que a rede não fornece', () => {
  it('sem filtro de rede, avisa discretamente quais redes não entram no número', async () => {
    await openLoadedDashboard();
    expect(engagementPart('shares')).toHaveTextContent('Não inclui YouTube e YouTube Shorts');
    expect(engagementPart('saves')).toHaveTextContent('Não inclui TikTok, Facebook, YouTube e YouTube Shorts');
    expect(kpiCard('Seguidores ganhos')).toHaveTextContent('Não inclui TikTok');
    expect(engagementPart('likes')).not.toHaveTextContent('Não inclui');
    expect(section('Visualizações')).not.toHaveTextContent('Não inclui');
    expect(screen.queryByText(/Não disponível/)).not.toBeInTheDocument();
  });

  it('com a rede filtrada, mostra "não disponível nesta rede" em vez de zero', async () => {
    await openLoadedDashboard({ search: '?rede=tiktok' });

    const saves = engagementPart('saves');
    expect(saves).toHaveTextContent('Não disponível nesta rede');
    expect(saves.querySelector('.kpi-integer')).toBeNull();
    expect(trendOf(saves)).toBeNull();

    const followers = kpiCard('Seguidores ganhos');
    expect(followers).toHaveTextContent('Não disponível nesta rede');
    expect(followers.querySelector('.kpi-integer')).toBeNull();
    expect(trendOf(followers)).toBeNull();

    // o que a rede fornece continua com número
    expect(numberIn(engagementPart('shares'))).toBe('1,5 mil');
    expect(engagementPart('shares')).not.toHaveTextContent('Não inclui');
    expect(numberIn(kpiCard('Engajamentos'))).toBe('9,4 mil');
  });

  it('visualizações indisponíveis na rede filtrada: número principal, gráfico e vídeos dizem isso', async () => {
    const base = summaryFixture();
    await openDashboard({
      search: '?rede=facebook',
      summary: { ...base, unavailable: { ...base.unavailable, views: ['FACEBOOK_REELS'] } },
    });

    const views = section('Visualizações');
    await waitFor(() => expect(views).toHaveTextContent('Não disponível nesta rede'));
    expect(views.querySelector('.display-score')).toBeNull();
    expect(within(views).queryByRole('img')).not.toBeInTheDocument();

    const facebook = kpiCard('Facebook');
    expect(facebook).toHaveTextContent('Visualizações não disponíveis');
    expect(within(facebook).queryByRole('img')).not.toBeInTheDocument();

    const chart = section('Evolução diária');
    expect(chart).toHaveTextContent('Visualizações: não disponível nesta rede.');
    expect(within(chart).queryByRole('table')).not.toBeInTheDocument();

    const videos = await screen.findByRole('list', { name: 'Vídeos de melhor desempenho' });
    expect(within(videos).getAllByRole('article')[0]).toHaveTextContent('Não disponível nesta rede');

    // as outras métricas do gráfico continuam disponíveis
    const user = setupUser();
    await user.click(pill('Métrica do gráfico', 'Engajamentos'));
    expect(screen.getByRole('table', { name: 'Engajamentos por dia' })).toBeInTheDocument();
  });

  it('com um perfil escolhido, valem só as redes dele', async () => {
    // o canal do YouTube (dois destinos) não tem compartilhamentos nem salvamentos no cenário
    const youtube = 'a0000004-0000-4000-8000-000000000001';
    await openLoadedDashboard({ search: `?perfil=${youtube}` });
    await waitFor(() => expect(engagementPart('shares')).toHaveTextContent('Não disponível nestas redes'));
    expect(engagementPart('saves')).toHaveTextContent('Não disponível nestas redes');
    expect(numberIn(engagementPart('likes'))).toBe('6,1 mil');
    // seguidores: o YouTube fornece, então o aviso do TikTok some
    expect(kpiCard('Seguidores ganhos')).not.toHaveTextContent('Não inclui');
  });
});

describe('Dashboard — por rede', () => {
  it('um cartão por destino com números, tendência e perfis conectados; o de melhor resultado em destaque', async () => {
    await openLoadedDashboard();
    const grid = screen.getByRole('list', { name: 'Resultados por rede' });
    const cards = within(grid).getAllByRole('article');
    expect(cards.map((card) => within(card).getByRole('heading', { level: 3 }).textContent)).toEqual([
      'Instagram',
      'TikTok',
      'Facebook',
      'YouTube',
      'YouTube Shorts',
      'Publicações',
    ]);

    const instagram = kpiCard('Instagram');
    expect(numberIn(instagram)).toBe('52,3 mil');
    expect(instagram).toHaveTextContent('Reels · 5 perfis conectados');
    expect(instagram).toHaveTextContent('4,4 mil engajamentos · 10 entregas');
    expect(
      within(instagram).getByRole('img', { name: 'Instagram: visualizações por dia nos últimos 14 dias do período' }),
    ).toBeInTheDocument();
    // um único destaque: a rede com mais visualizações
    expect(cards.filter((card) => card.hasAttribute('data-featured'))).toEqual([instagram]);
    // a conexão expirada do Instagram (GET /blocks) é pendência real
    expect(instagram).toHaveAttribute('data-alert', 'true');
    expect(instagram).toHaveTextContent('1 conexão pede atenção');
    expect(kpiCard('TikTok')).not.toHaveAttribute('data-alert');

    expect(kpiCard('YouTube Shorts')).toHaveTextContent('Shorts · 1 perfil conectado');
    expect(kpiCard('YouTube Shorts')).toHaveTextContent('500 engajamentos · 7 entregas');
    // tendência toda zerada não vira gráfico
    expect(numberIn(kpiCard('YouTube'))).toBe('9,8 mil');
    expect(within(kpiCard('YouTube')).queryByRole('img')).not.toBeInTheDocument();
  });

  it('a seta do cartão filtra por aquela rede e, filtrada, volta a todas', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard({ search: '?mes=2026-11' });

    await user.click(within(kpiCard('TikTok')).getByRole('link', { name: 'Filtrar por TikTok' }));
    expect(where(app)).toBe('/dashboard?mes=2026-11&rede=tiktok');
    await waitFor(() =>
      expect(lastCall(state, 'summary')).toEqual({ from: '2026-11-01', to: '2026-11-30', destination: 'TIKTOK_VIDEO' }),
    );
    expect(pill('Rede', 'TikTok')).toBeChecked();

    // com filtro de rede, o resumo traz só aquele destino
    await waitFor(() =>
      expect(within(screen.getByRole('list', { name: 'Resultados por rede' })).getAllByRole('article')).toHaveLength(2),
    );
    expect(kpiCard('TikTok')).not.toHaveAttribute('data-featured');

    await user.click(within(kpiCard('TikTok')).getByRole('link', { name: 'Ver todas as redes' }));
    expect(where(app)).toBe('/dashboard?mes=2026-11');
  });
});

describe('Dashboard — evolução diária (RF-05)', () => {
  it('mostra o período dia a dia, com a dica no dia de hoje e o resumo em texto', async () => {
    await openLoadedDashboard();
    const chart = section('Evolução diária');
    const table = chartTable('Visualizações por dia');
    expect(within(table).getAllByRole('row')).toHaveLength(31);
    expect(rowOf(table, '1 de dez.')).toHaveTextContent('1.000 visualizações');
    expect(rowOf(table, '31 de dez.')).toHaveTextContent('31.000 visualizações');

    expect(chart).toHaveTextContent('Melhor dia: 31 de dez., com 31.000 visualizações.');
    // hoje (2 de dezembro em Brasília) abre em destaque, com data e valor formatados
    const [tooltip] = part(chart, 'tooltip');
    expect(tooltip).toHaveTextContent('2.000 visualizações');
    expect(tooltip).toHaveTextContent('2 de dez.');
    expect(within(chart).getByRole('group', { name: /Visualizações por dia/ })).toHaveAttribute('data-mode', 'bars');
  });

  it('troca de métrica sem nova chamada e guarda a escolha no endereço', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard();
    expect(within(screen.getByRole('radiogroup', { name: 'Métrica do gráfico' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'Visualizações',
      'Engajamentos',
      'Seguidores',
    ]);

    await user.click(pill('Métrica do gráfico', 'Engajamentos'));
    expect(where(app)).toBe('/dashboard?metrica=engajamentos');
    expect(rowOf(chartTable('Engajamentos por dia'), '1 de dez.')).toHaveTextContent('14 engajamentos');
    expect(screen.queryByRole('table', { name: 'Visualizações por dia' })).not.toBeInTheDocument();
    expect(part(section('Evolução diária'), 'tooltip')[0]).toHaveTextContent('25 engajamentos');

    await user.click(pill('Métrica do gráfico', 'Seguidores'));
    expect(where(app)).toBe('/dashboard?metrica=seguidores');
    const followers = chartTable('Seguidores ganhos por dia');
    expect(rowOf(followers, '1 de dez.')).toHaveTextContent('10 seguidores ganhos');
    // saldo negativo no dia aparece como negativo
    expect(rowOf(followers, '2 de dez.')).toHaveTextContent('−3 seguidores ganhos');

    // a métrica do gráfico não é filtro: não refaz as consultas nem acende "Limpar filtros"
    expect(state.calls.timeseries).toHaveLength(1);
    expect(state.calls.summary).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).not.toBeInTheDocument();
  });

  it('dia que a API não trouxe entra como zero, sem buracos', async () => {
    await openLoadedDashboard({
      timeseries: (period) => ({
        period,
        days: [
          { date: '2026-12-01', views: 700, likes: 0, comments: 0, shares: 0, saves: 0, engagements: 0, followersGained: 0, deliveries: 1 },
          { date: '2026-12-03', views: 1, likes: 0, comments: 0, shares: 0, saves: 0, engagements: 0, followersGained: 0, deliveries: 0 },
        ],
      }),
    });
    const table = chartTable('Visualizações por dia');
    expect(within(table).getAllByRole('row')).toHaveLength(31);
    expect(rowOf(table, '1 de dez.')).toHaveTextContent('700 visualizações');
    expect(rowOf(table, '2 de dez.')).toHaveTextContent('0 visualizações');
    expect(rowOf(table, '3 de dez.')).toHaveTextContent('1 visualização');
    expect(rowOf(table, '31 de dez.')).toHaveTextContent('0 visualizações');
    expect(section('Evolução diária')).toHaveTextContent('Melhor dia: 1 de dez., com 700 visualizações.');
  });

  it('período longo vira linha; sem nenhum registro, diz isso', async () => {
    await openLoadedDashboard({
      search: '?de=2025-12-10&ate=2026-12-02',
      timeseries: (period) => ({ period, days: [] }),
    });
    const chart = section('Evolução diária');
    expect(within(chartTable('Visualizações por dia')).getAllByRole('row')).toHaveLength(358);
    expect(within(chart).getByRole('group', { name: /Visualizações por dia/ })).toHaveAttribute('data-mode', 'line');
    expect(chart).toHaveTextContent('Nenhuma visualização registrada neste período.');
  });
});

describe('Dashboard — melhores vídeos (RF-06)', () => {
  it('lista os vídeos com miniatura, texto, data, números e perfis; cada um abre o próprio detalhe na Biblioteca', async () => {
    await openLoadedDashboard();
    const list = screen.getByRole('list', { name: 'Vídeos de melhor desempenho' });
    const items = within(list).getAllByRole('article');
    expect(items.map((item) => within(item).getByRole('heading', { level: 3 }).textContent)).toEqual([
      'Três erros ao gravar na vertical (abrir na Biblioteca)',
      'Bastidores do estúdio em 30 segundos (abrir na Biblioteca)',
      'Vídeo sem texto (abrir na Biblioteca)',
    ]);
    expect(screen.getByRole('heading', { level: 2, name: /Melhores vídeos/ })).toHaveTextContent('3 vídeos');

    const [first, second, third] = items as [HTMLElement, HTMLElement, HTMLElement];
    expect(first).toHaveTextContent('Posição 1º');
    expect(first).toHaveTextContent('Duração 0:32');
    expect(first).toHaveTextContent('Publicado em 24 de nov. · 18 perfis');
    expect(numberIn(first)).toBe('41,3 mil');
    expect(first).toHaveTextContent('1,0 mil engajamentos');
    expect(first).toHaveTextContent('Melhor em Instagram');
    expect(within(first).getByRole('link')).toHaveAttribute('href', '/biblioteca?publicacao=d0000000-0000-4000-8000-000000000001');
    // sem miniatura: quadro substituto, sem imagem quebrada
    expect(first.querySelector('img')).toBeNull();

    expect(second.querySelector('img')).toHaveAttribute('src', '/api/v1/media/thumbs/bastidores.jpg');
    expect(second).toHaveTextContent('Publicado em 1 de dez. · 1 perfil');
    expect(second).toHaveTextContent('Melhor em TikTok');

    expect(third).toHaveTextContent('Ainda não publicado · 2 perfis');
    expect(third).toHaveTextContent('1 engajamento');
    expect(third).not.toHaveTextContent('Melhor em');
    expect(third).not.toHaveTextContent('Duração');
  });

  it('ordena pelos critérios do contrato (visualizações ou engajamentos)', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard();
    expect(within(screen.getByRole('radiogroup', { name: 'Ordenar os melhores vídeos por' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'Visualizações',
      'Engajamentos',
    ]);

    await user.click(pill('Ordenar os melhores vídeos por', 'Engajamentos'));
    await waitFor(() => expect(lastCall(state, 'topVideos')).toEqual({ from: '2026-12-01', to: '2026-12-31', sort: 'engagements' }));
    expect(where(app)).toBe('/dashboard?ordem=engajamentos');

    const list = screen.getByRole('list', { name: 'Vídeos de melhor desempenho' });
    await waitFor(() =>
      expect(within(list).getAllByRole('article')[0]).toHaveTextContent('Bastidores do estúdio em 30 segundos'),
    );
    const first = within(list).getAllByRole('article')[0]!;
    // o número grande passa a ser o do critério escolhido
    expect(numberIn(first)).toBe('3,9 mil');
    expect(first).toHaveTextContent('28,7 mil visualizações');
    // só a lista de vídeos foi relida
    expect(state.calls.summary).toHaveLength(1);
    expect(state.calls.timeseries).toHaveLength(1);
  });

  it('sem vídeos no período, diz isso', async () => {
    await openLoadedDashboard({ topVideos: [] });
    expect(await screen.findByText('Nenhum vídeo com resultados neste período.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Vídeos de melhor desempenho' })).not.toBeInTheDocument();
  });
});
