import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicationId, T } from '@/features/publications/fixtures';
import {
  emitTargetUpdated,
  freezeNow,
  installFakeRealtime,
  openRealtime,
  setupUser,
  statOf,
  where,
  withTargets,
} from '@/features/publications/test-support';
import { renderWithProviders } from '@/test/render';
import {
  BASTIDORES,
  CANCELADA,
  CENTRO_FACEBOOK,
  DEPOIMENTO,
  depoimentoPurged,
  libraryPublications,
  manyPublications,
  OFERTA,
  PROMO,
  promo,
} from './fixtures';
import LibraryPage from './pages/LibraryPage';
import {
  lastListQuery,
  libraryItem,
  listedNames,
  mockLibraryApi,
  openLibrary,
  replacePublication,
  resultCount,
  waitForList,
} from './test-support';
import { SEARCH_DELAY_MS } from './use-search-text';

beforeEach(() => freezeNow());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pill = (card: HTMLElement): string => card.querySelector('[data-tone]')?.textContent ?? '';
const part = (card: HTMLElement, name: string): string =>
  card.querySelector(`[data-part="${name}"]`)?.textContent ?? '';
const searchBox = (): HTMLElement =>
  screen.getByRole('searchbox', { name: 'Buscar no texto ou no nome do arquivo' });

/** Escolhe uma opção de uma lista suspensa (pelo rótulo do campo). */
async function choose(user: ReturnType<typeof setupUser>, field: string, option: string): Promise<void> {
  await user.click(screen.getByRole('combobox', { name: field }));
  await user.click(within(await screen.findByRole('listbox')).getByRole('option', { name: option }));
}

describe('Biblioteca — histórico (RF-22)', () => {
  it('lista as publicações da mais recente para a mais antiga, com o que identifica cada uma', async () => {
    const { state } = await openLibrary();

    expect(listedNames()).toEqual([PROMO, BASTIDORES, DEPOIMENTO, OFERTA, CANCELADA]);
    expect(resultCount()).toBe('5 publicações');
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12' });
    // Nada filtrado: não há o que limpar.
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).not.toBeInTheDocument();

    // Saindo agora: situação, primeiro post, criação, redes e o resumo das entregas (laranja só no erro).
    const sending = libraryItem(PROMO);
    expect(part(sending, 'excerpt')).toContain('Dezembro chegou com agenda aberta');
    expect(pill(sending)).toBe('Publicando');
    expect(sending).toHaveTextContent('Primeiro post hoje às 11:58');
    expect(part(sending, 'created')).toBe('Criada em 02/12/2026 às 11:55');
    expect(part(sending, 'destinations')).toContain('Instagram · TikTok · Facebook · YouTube Shorts · YouTube');
    const summary = within(sending).getByRole('group', { name: `Entregas de ${PROMO}` });
    expect(statOf(summary, 'QUEUE')).toHaveTextContent('4');
    expect(statOf(summary, 'PUBLISHED')).toHaveTextContent('1');
    expect(statOf(summary, 'ERROR')).toHaveTextContent('2');
    expect(summary.querySelector('[data-stat="ERROR"]')).toHaveAttribute('data-alert', 'true');

    // Agendada: a data agendada (Brasília) e a miniatura do vídeo.
    const scheduled = libraryItem(BASTIDORES);
    expect(pill(scheduled)).toBe('Agendada');
    expect(scheduled).toHaveTextContent('Agendada para amanhã às 09:00');
    expect(part(scheduled, 'created')).toBe('Criada em 02/12/2026 às 10:00');
    expect(scheduled.querySelector('[data-part="thumb"] img')).toHaveAttribute(
      'src',
      expect.stringContaining('/thumbnail'),
    );
    expect(scheduled.querySelector('[data-alert]')).toBeNull();

    // Sem agendamento nem post: a situação já traz a data de envio (não repete "Criada em").
    const failed = libraryItem(OFERTA);
    expect(pill(failed)).toBe('Com erro');
    expect(failed).toHaveTextContent('Enviada 10/11/2026 às 09:00');
    expect(failed.querySelector('[data-part="created"]')).toBeNull();

    expect(libraryItem(CANCELADA)).toHaveTextContent('Estava agendada para 06/10/2026 às 09:00');
  });

  it('pagina pelo contrato e guarda a página no endereço', async () => {
    const user = setupUser();
    const { app, state } = await openLibrary({ publications: manyPublications(30) });

    expect(listedNames()).toHaveLength(12);
    expect(listedNames()[0]).toBe('video-01.mp4');
    expect(resultCount()).toBe('30 publicações');
    const pages = screen.getByRole('navigation', { name: 'Páginas da Biblioteca' });
    expect(pages).toHaveTextContent('1–12 de 30');
    expect(pages).toHaveTextContent('Página 1 de 3');
    expect(within(pages).getByRole('button', { name: 'Página anterior' })).toBeDisabled();

    await user.click(within(pages).getByRole('button', { name: 'Próxima página' }));
    await waitFor(() => expect(listedNames()[0]).toBe('video-13.mp4'));
    expect(where(app)).toBe('/biblioteca?pagina=2');
    expect(lastListQuery(state)).toEqual({ page: '2', pageSize: '12' });
    expect(screen.getByRole('navigation', { name: 'Páginas da Biblioteca' })).toHaveTextContent('13–24 de 30');

    await user.click(screen.getByRole('button', { name: 'Página anterior' }));
    await waitFor(() => expect(listedNames()[0]).toBe('video-01.mp4'));
    expect(where(app)).toBe('/biblioteca');
  });

  it('abre direto na página do endereço; página além do fim vira a última', async () => {
    const { app, state } = await openLibrary({
      route: '/biblioteca?pagina=9',
      publications: manyPublications(30),
    });
    await waitFor(() => expect(where(app)).toBe('/biblioteca?pagina=3'));
    await waitFor(() => expect(listedNames()).toHaveLength(6));
    expect(listedNames()[0]).toBe('video-25.mp4');
    expect(lastListQuery(state)).toEqual({ page: '3', pageSize: '12' });
    expect(screen.getByRole('button', { name: 'Próxima página' })).toBeDisabled();
  });

  it('mostra esqueletos enquanto carrega e, se a leitura falhar, o erro com "Tentar de novo"', async () => {
    const user = setupUser();
    const state = mockLibraryApi();
    state.listError = { status: 500, code: 'INTERNAL_ERROR', message: 'Erro interno. Tente de novo.' };
    renderWithProviders(<LibraryPage />, { route: '/biblioteca', session: 'CLIENT' });

    expect(screen.getByText('Carregando a Biblioteca')).toBeInTheDocument();
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar a Biblioteca');
    expect(alert).toHaveTextContent('Erro interno. Tente de novo.');
    expect(screen.queryByRole('list', { name: 'Publicações' })).not.toBeInTheDocument();

    state.listError = null;
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    await waitForList();
    expect(listedNames()).toHaveLength(5);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('"Reutilizar" no item leva a Publicar com a publicação no endereço (RF-25)', async () => {
    const user = setupUser();
    mockLibraryApi();
    // Só a página da Biblioteca (sem as outras rotas): o destino fica no endereço para conferência.
    const app = renderWithProviders(<LibraryPage />, { route: '/biblioteca', session: 'CLIENT' });
    await waitForList();

    const reuse = within(libraryItem(DEPOIMENTO)).getByRole('link', {
      name: `Reutilizar ${DEPOIMENTO} em nova publicação`,
    });
    expect(reuse).toHaveAttribute('href', `/publicar?reutilizar=${publicationId(3)}`);
    await user.click(reuse);
    expect(where(app)).toBe(`/publicar?reutilizar=${publicationId(3)}`);
  });
});

describe('Biblioteca — vídeo com o arquivo removido (P6)', () => {
  it('o item continua no histórico com a miniatura; "Reutilizar" fica desabilitado com o motivo', async () => {
    const purged = depoimentoPurged();
    mockLibraryApi(libraryPublications().map((item) => (item.id === purged.id ? purged : item)));
    renderWithProviders(<LibraryPage />, { route: '/biblioteca', session: 'CLIENT' });
    await waitForList();

    const item = libraryItem(DEPOIMENTO);
    expect(item.querySelector('[data-part="thumb"] img')).toHaveAttribute('src', purged.media.thumbnailUrl);
    expect(within(item).queryByRole('link', { name: /Reutilizar/ })).not.toBeInTheDocument();
    const reuse = within(item).getByRole('button', { name: `Reutilizar ${DEPOIMENTO} em nova publicação` });
    expect(reuse).toBeDisabled();
    expect(reuse).toHaveAccessibleDescription(
      'Não dá para reutilizar: o arquivo deste vídeo foi removido para liberar espaço.',
    );
    // O detalhe continua abrindo, e os demais itens seguem reutilizáveis.
    expect(within(item).getByRole('link', { name: DEPOIMENTO })).toBeInTheDocument();
    expect(
      within(libraryItem(PROMO)).getByRole('link', { name: `Reutilizar ${PROMO} em nova publicação` }),
    ).toBeInTheDocument();
  });
});

describe('Biblioteca — busca e filtros no endereço (RF-24)', () => {
  it('busca só depois que a pessoa para de digitar, uma vez, e guarda o texto no endereço', async () => {
    // Sem pausa entre as teclas: a digitação inteira cabe com folga dentro da espera.
    const user = userEvent.setup({ pointerEventsCheck: 0, delay: null });
    const { app, state } = await openLibrary();
    const before = state.listCalls.length;

    await user.type(searchBox(), 'depoimento');
    // Ainda dentro da espera: nada foi pedido e o endereço não mudou.
    expect(state.listCalls).toHaveLength(before);
    expect(where(app)).toBe('/biblioteca');

    await waitFor(() => expect(where(app)).toBe('/biblioteca?busca=depoimento'), {
      timeout: SEARCH_DELAY_MS + 1500,
    });
    await waitFor(() => expect(listedNames()).toEqual([DEPOIMENTO]));
    // Um pedido só, com o texto completo (nenhum por tecla).
    expect(state.listCalls).toHaveLength(before + 1);
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12', search: 'depoimento' });
    expect(resultCount()).toBe('1 publicação encontrada');
  });

  it('a busca do endereço já vem no campo; apagar o texto tira a busca', async () => {
    const user = setupUser();
    const { app, state } = await openLibrary({ route: '/biblioteca?busca=oferta' });
    expect(searchBox()).toHaveValue('oferta');
    expect(listedNames()).toEqual([OFERTA]);
    expect(lastListQuery(state)).toMatchObject({ search: 'oferta' });

    await user.clear(searchBox());
    await waitFor(() => expect(where(app)).toBe('/biblioteca'), { timeout: SEARCH_DELAY_MS + 1500 });
    await waitFor(() => expect(listedNames()).toHaveLength(5));
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12' });
  });

  it('filtra por situação', async () => {
    const user = setupUser();
    const { app, state } = await openLibrary();

    await user.click(within(screen.getByRole('radiogroup', { name: 'Situação' })).getByRole('radio', { name: 'Com erro' }));
    await waitFor(() => expect(listedNames()).toEqual([OFERTA]));
    expect(where(app)).toBe('/biblioteca?status=com-erro');
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12', status: 'FAILED' });
    expect(resultCount()).toBe('1 publicação encontrada');

    await user.click(screen.getByRole('radio', { name: 'Todas' }));
    await waitFor(() => expect(listedNames()).toHaveLength(5));
    expect(where(app)).toBe('/biblioteca');
  });

  it('filtra por intervalo de datas de criação (dias de Brasília)', async () => {
    const { app, state } = await openLibrary();

    fireEvent.change(screen.getByLabelText('Criada de'), { target: { value: '2026-11-15' } });
    await waitFor(() => expect(where(app)).toBe('/biblioteca?de=2026-11-15'));
    fireEvent.change(screen.getByLabelText('Criada até'), { target: { value: '2026-11-30' } });
    await waitFor(() => expect(listedNames()).toEqual([DEPOIMENTO]));
    expect(where(app)).toBe('/biblioteca?de=2026-11-15&ate=2026-11-30');
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12', from: '2026-11-15', to: '2026-11-30' });

    // "Até" antes de "De" não devolveria nada: o início acompanha.
    fireEvent.change(screen.getByLabelText('Criada até'), { target: { value: '2026-11-10' } });
    await waitFor(() => expect(listedNames()).toEqual([OFERTA]));
    expect(where(app)).toBe('/biblioteca?de=2026-11-10&ate=2026-11-10');
    // Não há publicação criada depois de hoje.
    expect(screen.getByLabelText('Criada até')).toHaveAttribute('max', '2026-12-02');
  });

  it('filtra por rede e por perfil', async () => {
    const user = setupUser();
    const { app, state } = await openLibrary();

    await choose(user, 'Rede', 'YouTube Shorts');
    await waitFor(() => expect(listedNames()).toEqual([PROMO]));
    expect(where(app)).toBe('/biblioteca?rede=youtube-shorts');
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12', destination: 'YOUTUBE_SHORTS' });

    await choose(user, 'Rede', 'Todas as redes');
    await waitFor(() => expect(listedNames()).toHaveLength(5));

    await choose(user, 'Perfil', 'Loja Centro · Facebook (bloco Loja Centro)');
    await waitFor(() => expect(listedNames()).toEqual([PROMO, OFERTA]));
    expect(where(app)).toBe(`/biblioteca?perfil=${CENTRO_FACEBOOK.id}`);
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12', profileId: CENTRO_FACEBOOK.id });
  });

  it('recarregar com filtros no endereço mantém a visão; mudar um filtro volta à primeira página', async () => {
    const user = setupUser();
    const { app, state } = await openLibrary({
      route: '/biblioteca?status=publicada&rede=instagram&pagina=2',
      publications: manyPublications(30),
    });

    expect(lastListQuery(state)).toEqual({
      page: '2',
      pageSize: '12',
      status: 'PUBLISHED',
      destination: 'INSTAGRAM_REELS',
    });
    expect(screen.getByRole('radio', { name: 'Publicada' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Rede' })).toHaveTextContent('Instagram · Reels');
    expect(listedNames()[0]).toBe('video-13.mp4');
    expect(resultCount()).toBe('30 publicações encontradas');

    await choose(user, 'Rede', 'Todas as redes');
    await waitFor(() => expect(where(app)).toBe('/biblioteca?status=publicada'));
    await waitFor(() => expect(listedNames()[0]).toBe('video-01.mp4'));
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12', status: 'PUBLISHED' });
  });

  it('"Limpar filtros" tira a busca e todos os filtros de uma vez', async () => {
    const user = setupUser();
    const { app, state } = await openLibrary({
      route: '/biblioteca?busca=promo&status=publicando&de=2026-12-01&rede=tiktok',
    });
    expect(listedNames()).toEqual([PROMO]);

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    await waitFor(() => expect(listedNames()).toHaveLength(5));
    expect(where(app)).toBe('/biblioteca');
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '12' });
    expect(searchBox()).toHaveValue('');
    expect(screen.getByRole('radio', { name: 'Todas' })).toBeChecked();
    expect(screen.getByLabelText('Criada de')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).not.toBeInTheDocument();
  });

  it('no celular os filtros ficam recolhidos atrás de um botão que conta os ligados', async () => {
    const user = setupUser();
    await openLibrary({ route: '/biblioteca?status=com-erro&de=2026-11-01&ate=2026-11-30' });

    const toggle = screen.getByRole('button', { name: 'Filtros (2)' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(panel).toHaveAttribute('data-expanded', 'false');
    expect(panel).toContainElement(screen.getByRole('radiogroup', { name: 'Situação' }));

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(panel).toHaveAttribute('data-expanded', 'true');
  });
});

describe('Biblioteca — estados vazios', () => {
  it('sem nenhuma publicação: convida a publicar', async () => {
    await openLibrary({ publications: [] });

    expect(screen.getByRole('heading', { name: 'Ainda não há publicações' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Publicar o primeiro vídeo' })).toHaveAttribute('href', '/publicar');
    expect(resultCount()).toBe('0 publicações');
    expect(screen.queryByRole('list', { name: 'Publicações' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).not.toBeInTheDocument();
  });

  it('com filtros e sem resultado: diz que nada foi encontrado e oferece limpar', async () => {
    const user = setupUser();
    const { app } = await openLibrary({ route: '/biblioteca?busca=inexistente&status=cancelada' });

    const empty = screen.getByRole('heading', { name: 'Nada encontrado com estes filtros' });
    expect(empty).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Ainda não há publicações' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Publicar o primeiro vídeo' })).not.toBeInTheDocument();
    expect(resultCount()).toBe('0 publicações encontradas');

    const [clear] = screen.getAllByRole('button', { name: 'Limpar filtros' });
    if (!clear) throw new Error('sem botão de limpar');
    await user.click(clear);
    await waitFor(() => expect(listedNames()).toHaveLength(5));
    expect(where(app)).toBe('/biblioteca');
  });
});

describe('Biblioteca — tempo real', () => {
  it('a lista se atualiza quando chega o evento de uma entrega', async () => {
    installFakeRealtime();
    const { state } = await openLibrary();
    openRealtime();
    const summary = () => within(libraryItem(PROMO)).getByRole('group', { name: `Entregas de ${PROMO}` });
    expect(statOf(summary(), 'PUBLISHED')).toHaveTextContent('1');

    // A entrega que estava na fila foi publicada.
    const updated = withTargets(promo(), {
      [T.queued]: { status: 'PUBLISHED', publishedAt: '2026-12-02T15:00:00.000Z' },
    });
    replacePublication(state, updated);
    const target = updated.targets.find((item) => item.id === T.queued);
    if (!target) throw new Error('entrega não encontrada');
    emitTargetUpdated(updated, target);

    await waitFor(() => expect(statOf(summary(), 'PUBLISHED')).toHaveTextContent('2'));
    expect(statOf(summary(), 'QUEUE')).toHaveTextContent('3');
  });
});
