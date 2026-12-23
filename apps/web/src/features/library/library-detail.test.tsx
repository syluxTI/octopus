import type { PublicationDetail } from '@octopus/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST_URL, publicationId, T } from '@/features/publications/fixtures';
import {
  capturePost,
  emitTargetUpdated,
  freezeNow,
  installFakeRealtime,
  openRealtime,
  setupUser,
  statOf,
  targetRow,
  where,
  withTargets,
  type TestUser,
} from '@/features/publications/test-support';
import { CSRF } from '@/test/fixtures';
import { renderWithProviders } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import {
  bastidores,
  BASTIDORES,
  CANCELADA,
  depoimento,
  DEPOIMENTO,
  depoimentoPurged,
  libraryPublications,
  oferta,
  OFERTA,
  promo,
  PROMO,
  TIKTOK_POST_URL,
} from './fixtures';
import { libraryItemPath } from './index';
import LibraryPage from './pages/LibraryPage';
import {
  capturePatch,
  detailPanel,
  emitPublicationUpdated,
  lastListQuery,
  libraryItem,
  listedNames,
  mockLibraryApi,
  openLibrary,
  replacePublication,
  waitForList,
} from './test-support';

beforeEach(() => freezeNow());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const ID = { promo: publicationId(1), bastidores: publicationId(2), depoimento: publicationId(3), oferta: publicationId(4) };

const pill = (container: HTMLElement): string => container.querySelector('[data-tone]')?.textContent ?? '';
const part = (container: HTMLElement, name: string): string =>
  container.querySelector(`[data-part="${name}"]`)?.textContent ?? '';
/** Cartão da lista por trás do painel (fica fora da árvore acessível enquanto o detalhe está aberto). */
const cardBehind = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`article[data-publication="${id}"]`);

/** Toca no item da lista e espera o painel dele. */
async function openItem(user: TestUser, name: string): Promise<HTMLElement> {
  await user.click(within(libraryItem(name)).getByRole('link', { name }));
  return detailPanel(name);
}

/** Abre o diálogo de alterar a data a partir do painel. */
async function openReschedule(user: TestUser, panel: HTMLElement): Promise<HTMLElement> {
  await user.click(within(panel).getByRole('button', { name: 'Alterar data e hora' }));
  return screen.findByRole('dialog', { name: 'Alterar data e hora' });
}

function fillSchedule(dialog: HTMLElement, day: string, time: string): void {
  fireEvent.change(within(dialog).getByLabelText(/^Data \(horário de Brasília\)/), { target: { value: day } });
  fireEvent.change(within(dialog).getByLabelText(/^Hora \(horário de Brasília\)/), { target: { value: time } });
}

/** A agendada com nova data (as entregas acompanham). */
const rescheduled = (scheduledAt: string): PublicationDetail => {
  const base = bastidores();
  return { ...base, scheduledAt, targets: base.targets.map((target) => ({ ...target, dueAt: scheduledAt })) };
};

describe('Biblioteca — detalhe (RF-23)', () => {
  it('abre ao tocar no item, com o item no endereço, e mostra vídeo, textos e entregas', async () => {
    const user = setupUser();
    const { app, state } = await openLibrary({ route: '/biblioteca?status=publicando' });

    const panel = await openItem(user, PROMO);
    expect(where(app)).toBe(`/biblioteca?status=publicando&publicacao=${ID.promo}`);
    expect(state.detailCalls).toEqual([ID.promo]);
    expect(cardBehind(ID.promo)).toHaveAttribute('data-selected', 'true');

    // Situação geral e prévia do vídeo.
    expect(pill(panel)).toBe('Publicando');
    expect(panel).toHaveAccessibleDescription(expect.stringContaining('Primeiro post hoje às 11:58'));
    const video = panel.querySelector('video');
    expect(video).toHaveAttribute('src', promo().media.contentUrl);
    expect(video).toHaveAccessibleName(`Prévia de ${PROMO}`);
    const facts = part(panel, 'facts');
    expect(facts).toContain('Criada em02/12/2026 às 11:55 · por Rafael Monteiro');
    expect(facts).toContain('Primeiro post02/12/2026 às 11:58');
    expect(facts).toContain('Instagram · Reels, TikTok · Vídeo, Facebook · Reels, YouTube Shorts, YouTube · Vídeo');

    // Texto-base inteiro e o texto de cada rede.
    expect(part(panel, 'base-text')).toBe(promo().baseText);
    const networks = within(panel).getByRole('radiogroup', { name: 'Rede do texto' });
    expect(within(networks).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'Instagram · Reels',
      'YouTube Shorts',
    ]);
    expect(part(panel, 'destination-text')).toContain('Agenda aberta para avaliação gratuita. #clinicaaurora');
    expect(part(panel, 'destination-text')).toContain('Adaptado pela IA.');
    await user.click(within(networks).getByRole('radio', { name: 'YouTube Shorts' }));
    expect(part(panel, 'destination-text')).toContain('Título: Avaliação gratuita em dezembro');
    expect(part(panel, 'destination-text')).toContain('Adaptado pela IA e editado antes de publicar.');

    // Entregas por perfil: resumo, situação e o motivo do erro sempre à vista.
    const summary = within(panel).getByRole('group', { name: `Entregas de ${PROMO}` });
    expect(statOf(summary, 'QUEUE')).toHaveTextContent('4');
    expect(statOf(summary, 'ERROR')).toHaveTextContent('2');
    expect(pill(targetRow(T.published))).toBe('Publicado');
    expect(targetRow(T.failedContent)).toHaveTextContent(
      'O TikTok recusou o vídeo: duração acima do limite desta conta.',
    );
    expect(pill(targetRow(T.waitingLimit))).toBe('Aguardando liberação do limite');

    // Fechar volta para a lista como estava (filtro mantido).
    await user.click(within(panel).getByRole('button', { name: 'Fechar o detalhe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where(app)).toBe('/biblioteca?status=publicando');
    expect(libraryItem(PROMO)).not.toHaveAttribute('data-selected');
  });

  it('o botão voltar do navegador fecha o detalhe e mantém a página da lista', async () => {
    const user = setupUser();
    const { app } = await openLibrary();

    await openItem(user, DEPOIMENTO);
    expect(where(app)).toBe(`/biblioteca?publicacao=${ID.depoimento}`);
    await act(() => app.router.navigate(-1));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where(app)).toBe('/biblioteca');
    expect(libraryItem(DEPOIMENTO)).toBeInTheDocument();
  });

  it('abre pelo endereço (link de outra tela) com o link de cada post; fechar deixa na Biblioteca', async () => {
    const user = setupUser();
    expect(libraryItemPath(ID.depoimento)).toBe(`/biblioteca?publicacao=${ID.depoimento}`);
    const { app } = await openLibrary({ route: libraryItemPath(ID.depoimento) });

    const panel = await detailPanel(DEPOIMENTO);
    expect(pill(panel)).toBe('Publicada');
    const instagram = within(panel).getByRole('link', {
      name: 'Ver post de Clínica Aurora no Instagram (nova aba)',
    });
    expect(instagram).toHaveAttribute('href', POST_URL);
    expect(instagram).toHaveAttribute('target', '_blank');
    expect(instagram).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(
      within(panel).getByRole('link', { name: 'Ver post de Clínica Aurora no TikTok (nova aba)' }),
    ).toHaveAttribute('href', TIKTOK_POST_URL);
    // Publicada não tem data para alterar.
    expect(within(panel).queryByRole('button', { name: 'Alterar data e hora' })).not.toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: 'Fechar o detalhe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where(app)).toBe('/biblioteca');
    expect(libraryItem(DEPOIMENTO)).toBeInTheDocument();
  });

  it('"Reutilizar" no detalhe leva a Publicar com a publicação no endereço (RF-25)', async () => {
    const user = setupUser();
    mockLibraryApi();
    // Só a página da Biblioteca (sem as outras rotas): o destino fica no endereço para conferência.
    const app = renderWithProviders(<LibraryPage />, {
      route: libraryItemPath(ID.depoimento),
      session: 'CLIENT',
    });
    const panel = await detailPanel(DEPOIMENTO);

    const reuse = within(panel).getByRole('link', { name: 'Reutilizar em nova publicação' });
    expect(reuse).toHaveAttribute('href', `/publicar?reutilizar=${ID.depoimento}`);
    await user.click(reuse);
    expect(where(app)).toBe(`/publicar?reutilizar=${ID.depoimento}`);
  });

  it('item que não existe mais (ou de outra área): explica e volta para a Biblioteca', async () => {
    const user = setupUser();
    const missing = publicationId(999);
    const { app, state } = await openLibrary({ route: `/biblioteca?pagina=1&publicacao=${missing}` });

    const panel = await screen.findByRole('dialog', { name: 'Publicação não encontrada' });
    expect(within(panel).getByRole('heading', { name: 'Esta publicação não está mais aqui' })).toBeInTheDocument();
    expect(panel).toHaveTextContent('Ela foi removida ou pertence a outra área de trabalho.');
    expect(state.detailCalls).toEqual([missing]);
    expect(within(panel).queryByRole('link', { name: 'Reutilizar em nova publicação' })).not.toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: 'Voltar para a Biblioteca' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(where(app)).toBe('/biblioteca?pagina=1');
    expect(libraryItem(PROMO)).toBeInTheDocument();
  });

  it('endereço com um item que nem é um id: mesmo aviso, sem perguntar à API', async () => {
    const { state } = await openLibrary({ route: '/biblioteca?publicacao=nao-e-um-id' });
    expect(await screen.findByRole('dialog', { name: 'Publicação não encontrada' })).toBeInTheDocument();
    expect(state.detailCalls).toEqual([]);
  });

  it('falha ao carregar o detalhe: erro com "Tentar de novo"', async () => {
    const user = setupUser();
    mockLibraryApi();
    let fail = true;
    server.use(
      http.get(`*${API}/publications/:id`, () =>
        fail ? apiError(500, 'INTERNAL_ERROR', 'Erro interno. Tente de novo.') : HttpResponse.json(oferta()),
      ),
    );
    renderWithProviders(<LibraryPage />, { route: libraryItemPath(ID.oferta), session: 'CLIENT' });
    await waitForList();

    const loading = await screen.findByRole('dialog', { name: 'Publicação' });
    const alert = await within(loading).findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar a publicação');
    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await detailPanel(OFERTA)).toBeInTheDocument();
  });
});

describe('Biblioteca — vídeo com o arquivo removido (P6)', () => {
  const NOTICE = 'O arquivo deste vídeo foi removido para liberar espaço; o histórico e os números continuam.';

  it('no lugar do player fica a miniatura com o aviso; "Reutilizar" desabilitado com o motivo; o resto continua', async () => {
    const purged = depoimentoPurged();
    await openLibrary({
      route: libraryItemPath(ID.depoimento),
      publications: libraryPublications().map((item) => (item.id === purged.id ? purged : item)),
    });
    const panel = await detailPanel(DEPOIMENTO);

    expect(within(panel).queryByLabelText(`Prévia de ${DEPOIMENTO}`)).not.toBeInTheDocument();
    expect(panel.querySelector('video')).not.toBeInTheDocument();
    const gone = panel.querySelector('[data-part="media-purged"]') as HTMLElement;
    expect(gone).toHaveTextContent(NOTICE);
    expect(gone.querySelector('img')).toHaveAttribute('src', purged.media.thumbnailUrl);

    expect(within(panel).queryByRole('link', { name: 'Reutilizar em nova publicação' })).not.toBeInTheDocument();
    const reuse = within(panel).getByRole('button', { name: 'Reutilizar em nova publicação' });
    expect(reuse).toBeDisabled();
    expect(reuse).toHaveAccessibleDescription(
      'Não dá para reutilizar: o arquivo deste vídeo foi removido para liberar espaço.',
    );
    // Histórico e links dos posts continuam.
    expect(pill(panel)).toBe('Publicada');
    expect(
      within(panel).getByRole('link', { name: 'Ver post de Clínica Aurora no Instagram (nova aba)' }),
    ).toHaveAttribute('href', POST_URL);
  });

  it('o player falha e a API responde 410 MEDIA_PURGED: troca o player pelo aviso', async () => {
    const calls: string[] = [];
    server.use(
      http.get(`*${API}/media/:id/content`, ({ request }) => {
        calls.push(request.headers.get('range') ?? '');
        return apiError(410, 'MEDIA_PURGED', 'O arquivo deste vídeo foi removido para liberar espaço.');
      }),
    );
    await openLibrary({ route: libraryItemPath(ID.depoimento) });
    const panel = await detailPanel(DEPOIMENTO);
    const video = within(panel).getByLabelText(`Prévia de ${DEPOIMENTO}`);

    fireEvent.error(video);

    await waitFor(() => expect(panel.querySelector('[data-part="media-purged"]')).toHaveTextContent(NOTICE));
    expect(panel.querySelector('video')).not.toBeInTheDocument();
    // Pergunta uma vez só, pedindo um byte.
    expect(calls).toEqual(['bytes=0-0']);
  });

  it('falha do player por outro motivo (rede, formato) não vira aviso de arquivo removido', async () => {
    server.use(http.get(`*${API}/media/:id/content`, () => new HttpResponse(null, { status: 206 })));
    await openLibrary({ route: libraryItemPath(ID.depoimento) });
    const panel = await detailPanel(DEPOIMENTO);

    fireEvent.error(within(panel).getByLabelText(`Prévia de ${DEPOIMENTO}`));
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(panel.querySelector('[data-part="media-purged"]')).not.toBeInTheDocument();
    expect(within(panel).getByLabelText(`Prévia de ${DEPOIMENTO}`)).toBeInTheDocument();
  });
});

describe('Biblioteca — opções da publicação e texto próprio (P2)', () => {
  it('o detalhe indica a variação por perfil e o intervalo, a hora prevista e o texto próprio da entrega', async () => {
    const user = setupUser();
    const base = bastidores();
    const [firstTarget, ...others] = base.targets;
    if (!firstTarget) throw new Error('a agendada do cenário não tem entregas');
    const varied: PublicationDetail = {
      ...base,
      varyTextPerProfile: true,
      staggerMinutes: 15,
      targets: [
        { ...firstTarget, dueAt: '2026-12-03T12:15:00.000Z', text: { title: null, body: 'Bastidores, na versão deste perfil' } },
        ...others,
      ],
    };
    await openLibrary({
      route: libraryItemPath(ID.bastidores),
      publications: libraryPublications().map((item) => (item.id === varied.id ? varied : item)),
    });
    const panel = await detailPanel(BASTIDORES);

    const options = within(panel).getByRole('list', { name: 'Opções desta publicação' });
    expect(within(options).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Texto diferente em cada perfil',
      'Intervalo de 15 minutos entre perfis da mesma rede',
    ]);

    const row = targetRow(firstTarget.id);
    // 12:15 UTC = 09:15 em Brasília, no dia seguinte ao "agora" dos testes.
    expect(row).toHaveTextContent('amanhã às 09:15');
    expect(row).toHaveTextContent('Texto próprio deste perfil');
    await user.click(within(row).getByRole('button', { name: /^Ver o texto próprio de / }));
    expect(within(row).getByText('Bastidores, na versão deste perfil')).toBeVisible();
  });

  it('publicação sem as opções não mostra nada a mais', async () => {
    await openLibrary({ route: libraryItemPath(ID.depoimento) });
    const panel = await detailPanel(DEPOIMENTO);
    expect(within(panel).queryByRole('list', { name: 'Opções desta publicação' })).not.toBeInTheDocument();
    expect(panel.querySelector('[data-part="own-text"]')).not.toBeInTheDocument();
  });
});

describe('Biblioteca — TikTok como rascunho (D15)', () => {
  const CAPTION = 'Três meses de tratamento e a Carla conta tudo. #depoimento';
  /** Depoimento com a entrega do TikTok ainda como rascunho na caixa de entrada da conta. */
  const withDraft = (): PublicationDetail => {
    const base = depoimento();
    const targets = base.targets.map((target) =>
      target.destination === 'TIKTOK_VIDEO'
        ? { ...target, status: 'DRAFT_SENT' as const, publishedAt: null, permalink: null, finishedAt: '2026-11-20T18:04:00.000Z' }
        : target,
    );
    const texts = [
      ...base.texts,
      { destination: 'TIKTOK_VIDEO' as const, title: null, body: CAPTION, options: {}, aiGenerated: true, edited: false },
    ];
    return withTargets({ ...base, targets }, {}, { texts });
  };

  it('o filtro "Publicada" traz a publicação, e o detalhe mostra o rascunho com a instrução e "Copiar legenda"', async () => {
    const user = setupUser();
    const draft = withDraft();
    const publications = libraryPublications().map((publication) => (publication.id === draft.id ? draft : publication));
    const { state } = await openLibrary({ publications });

    await user.click(within(screen.getByRole('radiogroup', { name: 'Situação' })).getByRole('radio', { name: 'Publicada' }));
    await waitFor(() => expect(lastListQuery(state)).toMatchObject({ status: 'PUBLISHED' }));
    await waitFor(() => expect(listedNames()).toContain(DEPOIMENTO));

    const panel = await openItem(user, DEPOIMENTO);
    const summary = within(panel).getByRole('group', { name: `Entregas de ${DEPOIMENTO}` });
    // O rascunho conta no grupo "publicado".
    expect(statOf(summary, 'PUBLISHED')).toHaveTextContent('2');

    const tiktok = draft.targets.find((target) => target.destination === 'TIKTOK_VIDEO')!;
    const row = targetRow(tiktok.id);
    expect(pill(row)).toBe('Rascunho no TikTok');
    expect(row).toHaveTextContent('Abra a notificação no app do TikTok para concluir o post.');
    expect(within(row).queryByRole('link', { name: /Ver post/ })).not.toBeInTheDocument();

    await user.click(within(row).getByRole('button', { name: /Copiar legenda sugerida/ }));
    expect(await navigator.clipboard.readText()).toBe(CAPTION);
    expect(within(row).getByRole('status')).toHaveTextContent('Legenda copiada.');
  });
});

describe('Biblioteca — ações do detalhe', () => {
  it('reenvia as falhas (RF-15) e a lista por trás acompanha', async () => {
    const user = setupUser();
    const { state } = await openLibrary();
    const panel = await openItem(user, OFERTA);
    const failed = oferta().targets[0];
    if (!failed) throw new Error('entrega não encontrada');
    expect(targetRow(failed.id)).toHaveTextContent('O Facebook respondeu com um erro inesperado.');

    const requeued = withTargets(
      oferta(),
      { [failed.id]: { status: 'QUEUED', errorKind: null, errorMessage: null } },
      { status: 'PROCESSING', finishedAt: null },
    );
    const calls = capturePost('/publications/:id/retry-failed', () => {
      replacePublication(state, requeued);
      return HttpResponse.json(requeued);
    });

    await user.click(within(panel).getByRole('button', { name: `Reenviar falhas de ${OFERTA}` }));
    expect(await screen.findByText('Falhas reenviadas')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${API}/publications/${ID.oferta}/retry-failed`);
    expect(calls[0]?.csrf).toBe(CSRF);
    await waitFor(() => expect(pill(targetRow(failed.id))).toBe('Na fila'));
    expect(pill(panel)).toBe('Publicando');
    expect(within(panel).getByRole('button', { name: `Reenviar falhas de ${OFERTA}` })).toBeDisabled();

    // A lista foi relida: o cartão não está mais "Com erro".
    await waitFor(() => {
      const card = cardBehind(ID.oferta);
      expect(card && pill(card)).toBe('Publicando');
    });
  });

  it('cancela o que ainda não saiu, com confirmação', async () => {
    const user = setupUser();
    const { state } = await openLibrary();
    const panel = await openItem(user, BASTIDORES);
    const canceled = withTargets(
      bastidores(),
      Object.fromEntries(bastidores().targets.map((target) => [target.id, { status: 'CANCELED' as const }])),
      { status: 'CANCELED', finishedAt: '2026-12-02T15:00:00.000Z' },
    );
    const calls = capturePost('/publications/:id/cancel', () => {
      replacePublication(state, canceled);
      return HttpResponse.json(canceled);
    });

    await user.click(
      within(panel).getByRole('button', { name: `Cancelar o que ainda não saiu de ${BASTIDORES}` }),
    );
    const confirm = await screen.findByRole('alertdialog', { name: 'Cancelar o que ainda não saiu?' });
    expect(confirm).toHaveTextContent('2 entregas que ainda não saíram serão canceladas.');
    expect(calls).toHaveLength(0);
    await user.click(within(confirm).getByRole('button', { name: 'Cancelar 2 entregas' }));

    expect(await screen.findByText('Entregas canceladas')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`${API}/publications/${ID.bastidores}/cancel`);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(pill(panel)).toBe('Cancelada'));
    expect(panel).toHaveAccessibleDescription(expect.stringContaining('Estava agendada para amanhã às 09:00'));
    // Cancelada não pode mais mudar de data.
    expect(within(panel).queryByRole('button', { name: 'Alterar data e hora' })).not.toBeInTheDocument();
  });

  it('só a publicação agendada oferece "Alterar data e hora"', async () => {
    const user = setupUser();
    await openLibrary();
    let panel = await openItem(user, PROMO);
    expect(within(panel).queryByRole('button', { name: 'Alterar data e hora' })).not.toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Fechar o detalhe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    panel = await openItem(user, CANCELADA);
    expect(within(panel).queryByRole('button', { name: 'Alterar data e hora' })).not.toBeInTheDocument();
    await user.click(within(panel).getByRole('button', { name: 'Fechar o detalhe' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    panel = await openItem(user, BASTIDORES);
    expect(within(panel).getByRole('button', { name: 'Alterar data e hora' })).toBeEnabled();
  });
});

describe('Biblioteca — alterar a data de uma agendada', () => {
  it('grava a nova data (Brasília → instante com fuso) e atualiza o painel e a lista', async () => {
    const user = setupUser();
    const { state } = await openLibrary();
    const panel = await openItem(user, BASTIDORES);
    const next = rescheduled('2026-12-05T21:30:00.000Z');
    const calls = capturePatch(() => {
      replacePublication(state, next);
      return HttpResponse.json(next);
    });

    const dialog = await openReschedule(user, panel);
    expect(dialog).toHaveAccessibleDescription('Hoje esta publicação está agendada para 03/12/2026 às 09:00.');
    // Começa da data agendada atual, no horário de Brasília.
    expect(within(dialog).getByLabelText(/^Data \(horário de Brasília\)/)).toHaveValue('2026-12-03');
    expect(within(dialog).getByLabelText(/^Hora \(horário de Brasília\)/)).toHaveValue('09:00');
    expect(within(dialog).getByLabelText(/^Data \(horário de Brasília\)/)).toHaveAttribute('min', '2026-12-02');

    fillSchedule(dialog, '2026-12-05', '18:30');
    expect(part(dialog, 'schedule-preview')).toBe(
      'Vai ao ar em 5 de dezembro de 2026 às 18:30, horário de Brasília.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Salvar nova data' }));

    expect(await screen.findByText('Data alterada')).toBeInTheDocument();
    expect(calls).toEqual([
      { id: ID.bastidores, body: { scheduledAt: '2026-12-05T21:30:00.000Z' }, csrf: CSRF },
    ]);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Alterar data e hora' })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(part(panel, 'facts')).toContain('Agendada para05/12/2026 às 18:30'));
    expect(panel).toHaveAccessibleDescription(expect.stringContaining('Agendada para 05/12/2026 às 18:30'));
    await waitFor(() =>
      expect(cardBehind(ID.bastidores)).toHaveTextContent('Agendada para 05/12/2026 às 18:30'),
    );
  });

  it('uma leitura que saiu antes da gravação não traz a data antiga de volta, nem por um instante', async () => {
    const user = setupUser();
    const { app, state } = await openLibrary();
    const panel = await openItem(user, BASTIDORES);
    const next = rescheduled('2026-12-05T21:30:00.000Z');
    const calls = capturePatch(() => {
      replacePublication(state, next);
      return HttpResponse.json(next);
    });
    const dialog = await openReschedule(user, panel);
    fillSchedule(dialog, '2026-12-05', '18:30');

    // Daqui em diante cada leitura do detalhe fica presa até ser solta; ela responde com o que o servidor tinha
    // quando SAIU (como uma leitura lenta de verdade).
    const held: (() => void)[] = [];
    server.use(
      http.get(`*${API}/publications/:id`, async ({ params }) => {
        const snapshot = state.publications.find((publication) => publication.id === params['id']);
        await new Promise<void>((resolve) => held.push(resolve));
        return HttpResponse.json(snapshot);
      }),
    );
    // Uma leitura sai (um evento do tempo real, a releitura de segurança) e ainda não voltou...
    void app.queryClient.invalidateQueries({ queryKey: ['publications', 'detail', ID.bastidores] });
    await waitFor(() => expect(held).toHaveLength(1));

    // ...quando a pessoa grava a nova data.
    await user.click(within(dialog).getByRole('button', { name: 'Salvar nova data' }));
    expect(await screen.findByText('Data alterada')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    await waitFor(() => expect(part(panel, 'facts')).toContain('Agendada para05/12/2026 às 18:30'));

    // A leitura antiga chega agora, com a data de antes; a releitura pedida pela gravação ainda está a caminho.
    held.shift()?.();
    await waitFor(() => expect(held).toHaveLength(1), { timeout: 2000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(part(panel, 'facts')).toContain('Agendada para05/12/2026 às 18:30');
    expect(part(panel, 'facts')).not.toContain('03/12/2026 às 09:00');

    held.shift()?.();
    await waitFor(() => expect(app.queryClient.isFetching({ queryKey: ['publications', 'detail', ID.bastidores] })).toBe(0));
    expect(part(panel, 'facts')).toContain('Agendada para05/12/2026 às 18:30');
  });

  it('data ou hora inválida: aponta o campo e não chama a API', async () => {
    const user = setupUser();
    await openLibrary();
    const panel = await openItem(user, BASTIDORES);
    const calls = capturePatch(() => HttpResponse.json(bastidores()));
    const dialog = await openReschedule(user, panel);
    const save = within(dialog).getByRole('button', { name: 'Salvar nova data' });

    // Hoje, mas num horário que já passou (agora são 12:00 em Brasília).
    fillSchedule(dialog, '2026-12-02', '11:00');
    expect(part(dialog, 'schedule-preview')).toBe('');
    await user.click(save);
    expect(within(dialog).getByLabelText(/^Hora \(horário de Brasília\)/)).toHaveAccessibleDescription(
      'Esse horário já passou: agora são 12:00 em Brasília.',
    );
    expect(within(dialog).getByLabelText(/^Hora \(horário de Brasília\)/)).toBeInvalid();

    // Dia que já passou.
    fillSchedule(dialog, '2026-12-01', '18:00');
    await user.click(save);
    expect(within(dialog).getByLabelText(/^Data \(horário de Brasília\)/)).toHaveAccessibleDescription(
      'Escolha hoje ou uma data futura.',
    );

    // Campos vazios.
    fillSchedule(dialog, '', '');
    await user.click(save);
    expect(within(dialog).getByLabelText(/^Data \(horário de Brasília\)/)).toHaveAccessibleDescription(
      'Informe a data.',
    );
    expect(within(dialog).getByLabelText(/^Hora \(horário de Brasília\)/)).toHaveAccessibleDescription(
      'Informe a hora.',
    );

    expect(calls).toHaveLength(0);
    expect(screen.getByRole('dialog', { name: 'Alterar data e hora' })).toBeInTheDocument();
  });

  it('o servidor recusa o horário (SCHEDULE_IN_PAST): a mensagem aparece no campo e o diálogo continua', async () => {
    const user = setupUser();
    await openLibrary();
    const panel = await openItem(user, BASTIDORES);
    const calls = capturePatch(() =>
      apiError(422, 'SCHEDULE_IN_PAST', 'Escolha uma data e hora no futuro para o agendamento.'),
    );
    const dialog = await openReschedule(user, panel);

    fillSchedule(dialog, '2026-12-02', '12:01');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar nova data' }));
    await waitFor(() =>
      expect(within(dialog).getByLabelText(/^Hora \(horário de Brasília\)/)).toHaveAccessibleDescription(
        'Escolha uma data e hora no futuro para o agendamento.',
      ),
    );
    expect(calls).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Alterar data e hora' })).toBeInTheDocument();
    expect(screen.queryByText('Data alterada')).not.toBeInTheDocument();
  });

  it('a publicação já começou a sair (PUBLICATION_INVALID_STATE): explica e mostra a situação atual', async () => {
    const user = setupUser();
    const { state } = await openLibrary();
    const panel = await openItem(user, BASTIDORES);
    const message = 'Só é possível alterar uma publicação agendada que ainda não começou a ser enviada.';
    const started = withTargets(
      bastidores(),
      Object.fromEntries(bastidores().targets.map((target) => [target.id, { status: 'PUBLISHING' as const }])),
      { status: 'PROCESSING' },
    );
    const calls = capturePatch(() => {
      // Enquanto o diálogo estava aberto, o horário chegou e a publicação começou a sair.
      replacePublication(state, started);
      return apiError(409, 'PUBLICATION_INVALID_STATE', message);
    });
    const dialog = await openReschedule(user, panel);

    fillSchedule(dialog, '2026-12-06', '10:00');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar nova data' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Alterar data e hora' })).not.toBeInTheDocument(),
    );
    expect(calls).toHaveLength(1);
    const notice = await within(panel).findByText('A data não foi alterada');
    expect(notice.closest('[data-tone="info"]')).toHaveTextContent(message);
    // O painel releu a publicação: agora está saindo e não oferece mais a alteração.
    await waitFor(() => expect(pill(panel)).toBe('Publicando'));
    expect(within(panel).queryByRole('button', { name: 'Alterar data e hora' })).not.toBeInTheDocument();
    expect(screen.queryByText('Data alterada')).not.toBeInTheDocument();

    await user.click(within(panel).getByRole('button', { name: 'Fechar aviso' }));
    expect(within(panel).queryByText('A data não foi alterada')).not.toBeInTheDocument();
  });
});

describe('Biblioteca — detalhe em tempo real', () => {
  it('a entrega muda de situação e ganha o link do post quando chega o evento', async () => {
    installFakeRealtime();
    const { state } = await openLibrary({ route: libraryItemPath(ID.promo) });
    openRealtime();
    const panel = await detailPanel(PROMO);
    expect(pill(targetRow(T.queued))).toBe('Na fila');

    const postUrl = 'https://www.instagram.com/reel/C9lojacentro/';
    const updated = withTargets(promo(), {
      [T.queued]: { status: 'PUBLISHED', publishedAt: '2026-12-02T15:00:00.000Z', permalink: postUrl },
    });
    replacePublication(state, updated);
    const target = updated.targets.find((item) => item.id === T.queued);
    if (!target) throw new Error('entrega não encontrada');
    emitTargetUpdated(updated, target);

    await waitFor(() => expect(pill(targetRow(T.queued))).toBe('Publicado'));
    expect(
      within(targetRow(T.queued)).getByRole('link', { name: 'Ver post de Loja Centro no Instagram (nova aba)' }),
    ).toHaveAttribute('href', postUrl);
    const summary = within(panel).getByRole('group', { name: `Entregas de ${PROMO}` });
    expect(statOf(summary, 'PUBLISHED')).toHaveTextContent('2');
  });

  it('a situação geral muda quando chega o evento da publicação', async () => {
    installFakeRealtime();
    const { state } = await openLibrary({ route: libraryItemPath(ID.depoimento) });
    openRealtime();
    const panel = await detailPanel(DEPOIMENTO);
    expect(pill(panel)).toBe('Publicada');

    const partial: PublicationDetail = { ...depoimento(), status: 'PARTIAL' };
    replacePublication(state, partial);
    emitPublicationUpdated(partial);
    await waitFor(() => expect(pill(panel)).toBe('Publicada com falhas'));
  });
});
