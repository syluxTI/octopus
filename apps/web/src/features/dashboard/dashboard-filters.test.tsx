import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_AURORA, BLOCK_CENTRO, profileId } from '@/features/connections/fixtures';
import { choose, freezeNow, lastCall, openLoadedDashboard, pill, setupUser, where } from './test-support';

beforeEach(() => freezeNow());
afterEach(() => vi.useRealTimers());

const DECEMBER = { from: '2026-12-01', to: '2026-12-31' };
// Os números (summary) vão só até hoje, 2 de dezembro nos testes: a comparação usa o mesmo número de dias.
const DECEMBER_SO_FAR = { from: '2026-12-01', to: '2026-12-02' };

describe('Dashboard — período (RF-02)', () => {
  it('abre no mês atual de Brasília e manda o mesmo período nas três rotas', async () => {
    const { app, state } = await openLoadedDashboard();

    expect(lastCall(state, 'summary')).toEqual(DECEMBER_SO_FAR);
    expect(lastCall(state, 'timeseries')).toEqual(DECEMBER);
    expect(lastCall(state, 'topVideos')).toEqual({ ...DECEMBER, sort: 'views' });
    expect(state.calls.summary).toHaveLength(1);

    expect(where(app)).toBe('/dashboard');
    expect(pill('Tipo de período', 'Mês')).toBeChecked();
    expect(within(screen.getByRole('group', { name: 'Mês' })).getByText('dezembro de 2026')).toBeInTheDocument();
    // não há mês depois do atual, nem filtro a limpar
    expect(screen.getByRole('button', { name: 'Próximo mês' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).not.toBeInTheDocument();
  });

  it('o mês atual segue o calendário de Brasília, não o UTC', async () => {
    // 01/12 à 01:30 em UTC ainda é 30/11 às 22:30 em Brasília
    freezeNow(new Date('2026-12-01T01:30:00.000Z'));
    const { state } = await openLoadedDashboard();
    expect(lastCall(state, 'summary')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(lastCall(state, 'timeseries')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(lastCall(state, 'topVideos')).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    expect(screen.getByText('novembro de 2026')).toBeInTheDocument();
  });

  it('troca de mês com um toque, na API e no endereço', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard();

    await user.click(screen.getByRole('button', { name: 'Mês anterior' }));
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ from: '2026-11-01', to: '2026-11-30' }));
    await waitFor(() => expect(lastCall(state, 'timeseries')).toEqual({ from: '2026-11-01', to: '2026-11-30' }));
    await waitFor(() => expect(lastCall(state, 'topVideos')).toMatchObject({ from: '2026-11-01', to: '2026-11-30' }));
    expect(where(app)).toBe('/dashboard?mes=2026-11');
    expect(screen.getByText('novembro de 2026')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Limpar filtros' })).toBeInTheDocument();
    // a tabela do gráfico passa a ter os 30 dias de novembro
    await waitFor(() =>
      expect(within(screen.getByRole('table', { name: 'Visualizações por dia' })).getAllByRole('row')).toHaveLength(30),
    );

    await user.click(screen.getByRole('button', { name: 'Mês anterior' }));
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ from: '2026-10-01', to: '2026-10-31' }));
    expect(where(app)).toBe('/dashboard?mes=2026-10');

    await user.click(screen.getByRole('button', { name: 'Próximo mês' }));
    await user.click(screen.getByRole('button', { name: 'Próximo mês' }));
    expect(where(app)).toBe('/dashboard');
    expect(screen.getByRole('button', { name: 'Próximo mês' })).toBeDisabled();
    // dezembro já estava em cache (leitura recente): volta à tela sem nova chamada
    expect(screen.getByText('dezembro de 2026')).toBeInTheDocument();
    await waitFor(() =>
      expect(within(screen.getByRole('table', { name: 'Visualizações por dia' })).getAllByRole('row')).toHaveLength(31),
    );
    expect(state.calls.summary.map((call) => call.get('from'))).toEqual(['2026-12-01', '2026-11-01', '2026-10-01']);
  });

  it('intervalo de datas livre vai para a API e para o endereço', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard();

    // começa pelo período em uso, sem os dias que ainda não chegaram
    await user.click(pill('Tipo de período', 'Intervalo'));
    expect(where(app)).toBe('/dashboard?de=2026-12-01&ate=2026-12-02');
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ from: '2026-12-01', to: '2026-12-02' }));
    expect(screen.getByLabelText('De')).toHaveValue('2026-12-01');
    expect(screen.getByLabelText('Até')).toHaveValue('2026-12-02');
    expect(screen.getByLabelText('Até')).toHaveAttribute('max', '2026-12-02');

    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2026-11-10' } });
    expect(where(app)).toBe('/dashboard?de=2026-11-10&ate=2026-12-02');
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ from: '2026-11-10', to: '2026-12-02' }));
    await waitFor(() => expect(lastCall(state, 'timeseries')).toEqual({ from: '2026-11-10', to: '2026-12-02' }));
    await waitFor(() => expect(lastCall(state, 'topVideos')).toMatchObject({ from: '2026-11-10', to: '2026-12-02' }));
    await waitFor(() =>
      expect(within(screen.getByRole('table', { name: 'Visualizações por dia' })).getAllByRole('row')).toHaveLength(23),
    );

    // voltar para "Mês" fica no mês em que o intervalo termina
    await user.click(pill('Tipo de período', 'Mês'));
    expect(where(app)).toBe('/dashboard');
  });

  it('intervalo inválido ou acima do limite não é aplicado e a tela explica', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard({ search: '?de=2026-11-10&ate=2026-12-02' });
    expect(pill('Tipo de período', 'Intervalo')).toBeChecked();
    expect(screen.getByText('Até 366 dias por consulta.')).toBeInTheDocument();
    const calls = state.calls.summary.length;

    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2025-01-01' } });
    expect(screen.getByRole('alert')).toHaveTextContent('O período máximo é de 366 dias.');
    fireEvent.change(screen.getByLabelText('De'), { target: { value: '2026-12-02' } });
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '2026-12-01' } });
    expect(screen.getByRole('alert')).toHaveTextContent('A data inicial deve ser anterior à final.');
    fireEvent.change(screen.getByLabelText('Até'), { target: { value: '' } });
    expect(screen.getByRole('alert')).toHaveTextContent('Informe as duas datas.');

    // nada disso foi para o endereço... (só a troca válida do início: 02/12 a 02/12)
    expect(where(app)).toBe('/dashboard?de=2026-12-02&ate=2026-12-02');
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ from: '2026-12-02', to: '2026-12-02' }));
    expect(state.calls.summary).toHaveLength(calls + 1);

    // ...e "Limpar filtros" devolve o mês atual
    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(where(app)).toBe('/dashboard');
    expect(pill('Tipo de período', 'Mês')).toBeChecked();
  });
});

describe('Dashboard — rede, bloco e perfil (RF-04)', () => {
  it('cada filtro vai para as três rotas e para o endereço; "Limpar filtros" desfaz tudo', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard();
    expect(within(screen.getByRole('radiogroup', { name: 'Rede' })).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'Todas',
      'Instagram',
      'TikTok',
      'Facebook',
      'YouTube',
      'YouTube Shorts',
    ]);

    await user.click(pill('Rede', 'Facebook'));
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ ...DECEMBER_SO_FAR, destination: 'FACEBOOK_REELS' }));
    await waitFor(() => expect(lastCall(state, 'timeseries')).toEqual({ ...DECEMBER, destination: 'FACEBOOK_REELS' }));
    await waitFor(() =>
      expect(lastCall(state, 'topVideos')).toEqual({ ...DECEMBER, destination: 'FACEBOOK_REELS', sort: 'views' }),
    );
    expect(where(app)).toBe('/dashboard?rede=facebook');

    await choose(user, 'Bloco', BLOCK_AURORA.name);
    await waitFor(() => expect(lastCall(state, 'summary')).toMatchObject({ blockId: BLOCK_AURORA.id }));
    expect(where(app)).toBe(`/dashboard?rede=facebook&bloco=${BLOCK_AURORA.id}`);

    // só as fanpages do bloco aceitam o destino Facebook
    await user.click(screen.getByRole('combobox', { name: 'Perfil' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual([
      'Todos os perfis',
      'Clínica Aurora · Facebook',
      'Aurora Estética · Facebook',
    ]);
    await user.click(screen.getByRole('option', { name: 'Aurora Estética · Facebook' }));
    const filters = {
      ...DECEMBER,
      destination: 'FACEBOOK_REELS',
      blockId: BLOCK_AURORA.id,
      profileId: profileId('FACEBOOK', 2),
    };
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ ...filters, ...DECEMBER_SO_FAR }));
    await waitFor(() => expect(lastCall(state, 'timeseries')).toEqual(filters));
    await waitFor(() => expect(lastCall(state, 'topVideos')).toEqual({ ...filters, sort: 'views' }));
    expect(where(app)).toBe(
      `/dashboard?rede=facebook&bloco=${BLOCK_AURORA.id}&perfil=${profileId('FACEBOOK', 2)}`,
    );

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    expect(where(app)).toBe('/dashboard');
    expect(pill('Rede', 'Todas')).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Bloco' })).toHaveTextContent('Todos os blocos');
    expect(screen.getByRole('combobox', { name: 'Perfil' })).toHaveTextContent('Todos os perfis');
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).not.toBeInTheDocument();
  });

  it('o perfil depende da rede e do bloco: sai do filtro quando deixa de caber', async () => {
    const user = setupUser();
    const { app, state } = await openLoadedDashboard();

    // sem bloco escolhido, o nome do bloco acompanha o perfil
    await choose(user, 'Perfil', `Canal Aurora · YouTube · ${BLOCK_AURORA.name}`);
    expect(where(app)).toBe(`/dashboard?perfil=${profileId('YOUTUBE')}`);
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ ...DECEMBER_SO_FAR, profileId: profileId('YOUTUBE') }));

    // o canal aceita YouTube Shorts: o perfil continua
    await user.click(pill('Rede', 'YouTube Shorts'));
    expect(where(app)).toBe(`/dashboard?rede=youtube-shorts&perfil=${profileId('YOUTUBE')}`);

    // mas não aceita Instagram: o perfil sai
    await user.click(pill('Rede', 'Instagram'));
    expect(where(app)).toBe('/dashboard?rede=instagram');
    await waitFor(() => expect(lastCall(state, 'summary')).toEqual({ ...DECEMBER_SO_FAR, destination: 'INSTAGRAM_REELS' }));

    // bloco sem contas: nenhum perfil a escolher
    await choose(user, 'Bloco', BLOCK_CENTRO.name);
    await user.click(screen.getByRole('combobox', { name: 'Perfil' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Todos os perfis']);
  });

  it('abre com os filtros que estão no endereço (recarregar ou compartilhar mantém a visão)', async () => {
    const search = `?mes=2026-10&rede=tiktok&bloco=${BLOCK_AURORA.id}&metrica=engajamentos&ordem=engajamentos`;
    const { app, state } = await openLoadedDashboard({ search });
    const filters = { from: '2026-10-01', to: '2026-10-31', destination: 'TIKTOK_VIDEO', blockId: BLOCK_AURORA.id };
    expect(lastCall(state, 'summary')).toEqual(filters);
    expect(lastCall(state, 'timeseries')).toEqual(filters);
    expect(lastCall(state, 'topVideos')).toEqual({ ...filters, sort: 'engagements' });
    expect(state.calls.summary).toHaveLength(1);

    expect(where(app)).toBe(`/dashboard${search}`);
    expect(screen.getByText('outubro de 2026')).toBeInTheDocument();
    expect(pill('Rede', 'TikTok')).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Bloco' })).toHaveTextContent(BLOCK_AURORA.name);
    expect(pill('Métrica do gráfico', 'Engajamentos')).toBeChecked();
    expect(pill('Ordenar os melhores vídeos por', 'Engajamentos')).toBeChecked();
    expect(screen.getByRole('table', { name: 'Engajamentos por dia' })).toBeInTheDocument();
  });

  it('perfil do endereço que saiu das conexões continua filtrando e aparece identificado', async () => {
    const gone = 'a0000009-0000-4000-8000-000000000099';
    const { state } = await openLoadedDashboard({ search: `?perfil=${gone}` });
    expect(lastCall(state, 'summary')).toEqual({ ...DECEMBER_SO_FAR, profileId: gone });
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Perfil' })).toHaveTextContent('Perfil fora das conexões atuais'),
    );
  });
});
