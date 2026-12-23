import type { PublicationDetail } from '@octopus/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import {
  batchFixture,
  BLOCK_AURORA,
  BLOCK_CENTRO,
  DISABLED_MESSAGE,
  everySituationTargets,
  largePublication,
  LIMIT_MESSAGE,
  POST_URL,
  profileId,
  publicationFixture,
  publicationId,
  T,
  targetFixture,
  targetId,
} from './fixtures';
import {
  batchRoute,
  capturePost,
  emitTargetUpdated,
  freezeNow,
  installFakeRealtime,
  mockBatchApi,
  openBatch,
  openRealtime,
  publicationCard,
  queryTargetRow,
  setupUser,
  statOf,
  targetRow,
  visibleTargetIds,
  withTargets,
  type BatchApiState,
} from './test-support';
import { SAFETY_REFETCH } from './tracking';

const SAFETY_DEFAULTS = { ...SAFETY_REFETCH };

beforeEach(() => freezeNow());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.assign(SAFETY_REFETCH, SAFETY_DEFAULTS);
});

const PROMO = 'promo-dezembro.mp4';
const BASTIDORES = 'bastidores.mp4';

/** Publicação "publicar agora" com uma entrega em cada situação. */
const promo = (): PublicationDetail =>
  publicationFixture({ targets: everySituationTargets(), firstPublishedAt: '2026-12-02T14:58:00.000Z' });

/** Segundo vídeo do lote, agendado para amanhã às 09:00, com uma falha. */
const bastidores = (): PublicationDetail =>
  publicationFixture({
    id: publicationId(2),
    baseText: 'Bastidores da gravação da campanha de dezembro.',
    mode: 'SCHEDULED',
    status: 'SCHEDULED',
    scheduledAt: '2026-12-03T12:00:00.000Z',
    media: {
      id: 'f0000000-0000-4000-8000-000000000002',
      originalName: BASTIDORES,
      thumbnailUrl: '/api/v1/media/f0000000-0000-4000-8000-000000000002/thumbnail?v=7',
      contentUrl: '/api/v1/media/f0000000-0000-4000-8000-000000000002/content',
      durationMs: 41_000,
    },
    targets: [
      targetFixture({ index: 11, status: 'SCHEDULED', dueAt: '2026-12-03T12:00:00.000Z' }),
      targetFixture({
        index: 12,
        destination: 'TIKTOK_VIDEO',
        status: 'FAILED',
        attempts: 1,
        errorKind: 'UNKNOWN',
        errorMessage: 'O TikTok respondeu com um erro inesperado.',
      }),
    ],
  });

const pill = (row: HTMLElement): string => row.querySelector('[data-tone]')?.textContent ?? '';
const idFromUrl = (url: string): string => url.split('/publications/')[1]?.split('/')[0] ?? '';

/** Responde uma ação devolvendo a publicação alterada e deixando o "servidor" no mesmo estado. */
function replyWith(state: BatchApiState, change: (publication: PublicationDetail) => PublicationDetail) {
  return ({ url }: { url: string }) => {
    const current = state.batch?.publications.find((publication) => publication.id === idFromUrl(url));
    if (!current || !state.batch) return apiError(404, 'NOT_FOUND', 'Publicação não encontrada.');
    const updated = change(current);
    state.batch = {
      ...state.batch,
      publications: state.batch.publications.map((publication) =>
        publication.id === updated.id ? updated : publication,
      ),
    };
    return HttpResponse.json(updated);
  };
}

/** Todas as entregas com erro voltam para a fila (o que a API faz em retry-failed). */
const requeueFailed = (publication: PublicationDetail): PublicationDetail =>
  withTargets(
    publication,
    Object.fromEntries(
      publication.targets
        .filter((target) => target.status === 'FAILED')
        .map((target) => [
          target.id,
          { status: 'SCHEDULED' as const, attempts: 0, errorKind: null, errorMessage: null },
        ]),
    ),
    { status: 'PROCESSING' },
  );

describe('Acompanhar lote — cabeçalho e cartões (RF-14)', () => {
  it('mostra o total do lote nos três grupos, o que ainda falta e um cartão por vídeo', async () => {
    await openBatch(batchFixture([promo(), bastidores()]));

    expect(screen.getByRole('heading', { level: 1, name: 'Acompanhar publicação' })).toBeInTheDocument();
    expect(screen.getByText(/^2 vídeos · 11 entregas\./)).toBeInTheDocument();

    const summary = screen.getByRole('region', { name: 'Resumo do lote' });
    expect(
      within(summary)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(['Na fila', 'Publicado', 'Com erro']);
    expect(statOf(summary, 'QUEUE')).toHaveTextContent('5');
    expect(statOf(summary, 'PUBLISHED')).toHaveTextContent('1');
    expect(statOf(summary, 'ERROR')).toHaveTextContent('3');
    expect(summary).toHaveTextContent('Faltam 5 de 11 entregas.');
    expect(summary).toHaveTextContent('2 entregas canceladas ou não enviadas de propósito.');
    // laranja só no grupo com erro
    expect(summary.querySelector('[data-stat="ERROR"]')).toHaveAttribute('data-alert', 'true');
    expect(summary.querySelector('[data-stat="QUEUE"]')).not.toHaveAttribute('data-alert');

    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      PROMO,
      BASTIDORES,
    ]);

    const first = publicationCard(PROMO);
    expect(first).toHaveTextContent('Vídeo 1 de 2');
    expect(first).toHaveTextContent('Dezembro chegou com agenda aberta para avaliação gratuita.');
    // a primeira pílula do cartão é a situação geral da publicação
    expect(pill(first)).toBe('Publicando');
    expect(first).toHaveTextContent('Primeiro post hoje às 11:58');
    const counts = within(first).getByRole('group', { name: `Entregas de ${PROMO}` });
    expect(statOf(counts, 'QUEUE')).toHaveTextContent('4');
    expect(statOf(counts, 'ERROR')).toHaveTextContent('2');
    expect(statOf(counts, 'OTHER')).toHaveTextContent('2');
    // sem miniatura: quadro com o ícone, sem imagem quebrada
    expect(first.querySelector('[data-part="thumb"] img')).toBeNull();

    const second = publicationCard(BASTIDORES);
    expect(second).toHaveTextContent('Vídeo 2 de 2');
    expect(pill(second)).toBe('Agendada');
    expect(second).toHaveTextContent('Agendada para amanhã às 09:00');
    expect(second.querySelector('[data-part="thumb"] img')).toHaveAttribute(
      'src',
      '/api/v1/media/f0000000-0000-4000-8000-000000000002/thumbnail?v=7',
    );
  });

  it('cada entrega mostra perfil, destino, situação em pílula e o complemento do momento', async () => {
    await openBatch(batchFixture([promo(), bastidores()]));
    const card = publicationCard(PROMO);
    // por bloco, em ordem alfabética
    expect(
      within(card)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([BLOCK_AURORA.name, BLOCK_CENTRO.name]);

    const published = targetRow(T.published);
    expect(within(published).getByRole('img', { name: 'Instagram' })).toBeInTheDocument();
    expect(published).toHaveTextContent('Clínica Aurora');
    expect(published).toHaveTextContent('@clinicaaurora · Instagram · Reels');
    expect(pill(published)).toBe('Publicado');
    expect(published).toHaveTextContent('hoje às 11:58');
    expect(published).toHaveAttribute('data-group', 'PUBLISHED');

    const retrying = targetRow(T.retryPending);
    expect(pill(retrying)).toBe('Agendado');
    expect(retrying).toHaveTextContent('nova tentativa às 12:07');
    expect(retrying).toHaveTextContent('Tentativa anterior: O Facebook demorou demais para responder.');
    expect(retrying).toHaveAttribute('data-group', 'QUEUE');

    const waiting = targetRow(T.waitingLimit);
    expect(pill(waiting)).toBe('Aguardando liberação do limite');
    expect(waiting).toHaveTextContent('volta às 13:00');
    expect(waiting).toHaveTextContent('@canalaurora · YouTube Shorts');
    // o motivo da espera aparece como aviso: sem cor de erro, sem alerta no selo e sem "Reenviar"
    expect(waiting.querySelector('[data-part="notice"]')).toHaveTextContent(LIMIT_MESSAGE);
    expect(waiting.querySelector('[data-part="error"]')).not.toBeInTheDocument();
    expect(waiting.innerHTML).not.toMatch(/alert/);
    expect(within(waiting).getByRole('img', { name: 'YouTube' })).toBeInTheDocument();
    expect(within(waiting).queryByRole('button', { name: /Reenviar/ })).not.toBeInTheDocument();

    const skipped = targetRow(T.skipped);
    expect(pill(skipped)).toBe('Não enviado');
    expect(skipped).toHaveTextContent('Entrega dispensada antes do envio.');
    expect(skipped).toHaveTextContent('YouTube · Vídeo');

    expect(pill(targetRow(T.queued))).toBe('Na fila');
    expect(pill(targetRow(T.publishing))).toBe('Publicando');
    expect(pill(targetRow(T.canceled))).toBe('Cancelado');
    expect(targetRow(T.canceled)).toHaveTextContent('Cancelada antes de sair.');

    // agendada: data e hora (Brasília)
    const scheduled = targetRow(targetId(11));
    expect(pill(scheduled)).toBe('Agendado');
    expect(scheduled).toHaveTextContent('amanhã às 09:00');
  });

  it('entrega com erro: motivo sempre visível, alerta no selo e, com conexão expirada, o caminho para Conexões', async () => {
    await openBatch(batchFixture([promo()]));

    const content = targetRow(T.failedContent);
    expect(pill(content)).toBe('Com erro');
    expect(content.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'alert');
    expect(
      within(content).getByText('O TikTok recusou o vídeo: duração acima do limite desta conta.'),
    ).toBeVisible();
    expect(within(content).getByRole('img', { name: 'TikTok (requer atenção)' })).toBeInTheDocument();
    expect(within(content).queryByRole('link', { name: 'Reconectar em Conexões' })).not.toBeInTheDocument();
    expect(
      within(content).getByRole('button', { name: 'Reenviar para Clínica Aurora (TikTok · Vídeo)' }),
    ).toBeEnabled();

    const expired = targetRow(T.failedAuth);
    expect(within(expired).getByText(/O acesso a esta página expirou\./)).toBeVisible();
    // quem não está com erro não ganha alerta nem botão de reenviar
    expect(
      within(targetRow(T.published)).queryByRole('button', { name: /Reenviar/ }),
    ).not.toBeInTheDocument();
    expect(targetRow(T.published).innerHTML).not.toMatch(/alert/);

    expect(within(expired).getByRole('link', { name: 'Reconectar em Conexões' })).toHaveAttribute(
      'href',
      '/conexoes',
    );
  });

  it('perfil desligado antes do envio (erro de permissão): a linha leva a Conexões e continua reenviável', async () => {
    const disabled = targetFixture({
      index: 31,
      destination: 'INSTAGRAM_REELS',
      status: 'FAILED',
      attempts: 0,
      errorKind: 'PERMISSION',
      errorMessage: DISABLED_MESSAGE,
    });
    await openBatch(batchFixture([publicationFixture({ targets: [...everySituationTargets(), disabled] })]));

    const row = targetRow(disabled.id);
    expect(pill(row)).toBe('Com erro');
    expect(row.querySelector('[data-part="error"]')).toHaveTextContent(DISABLED_MESSAGE);
    expect(within(row).getByRole('link', { name: 'Abrir Conexões' })).toHaveAttribute('href', '/conexoes');
    expect(
      within(row).getByRole('button', { name: 'Reenviar para Clínica Aurora (Instagram · Reels)' }),
    ).toBeEnabled();
  });

  it('entrega publicada tem o link "Ver post" em nova aba (RF-23); endereço que não é http(s) não vira link', async () => {
    const targets = everySituationTargets();
    const unsafe = targetFixture({
      index: 30,
      status: 'PUBLISHED',
      publishedAt: '2026-12-02T14:59:00.000Z',
      permalink: 'javascript:alert(1)',
    });
    await openBatch(batchFixture([publicationFixture({ targets: [...targets, unsafe] })]));

    const link = within(targetRow(T.published)).getByRole('link', {
      name: 'Ver post de Clínica Aurora no Instagram (nova aba)',
    });
    expect(link).toHaveTextContent('Ver post');
    expect(link).toHaveAttribute('href', POST_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(targetRow(unsafe.id)).queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Ver post/ })).toHaveLength(1);
  });

  it('enquanto carrega mostra o esqueleto e avisa leitores de tela', async () => {
    server.use(
      http.get(`*${API}/publications/batches/:batchId`, async () => {
        await delay(60);
        return HttpResponse.json(batchFixture([promo()]));
      }),
    );
    renderApp({ route: batchRoute(), session: 'CLIENT' });
    expect(await screen.findByText('Carregando o lote')).toBeInTheDocument();
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(4);
    expect(screen.queryByRole('button', { name: 'Reenviar falhas' })).not.toBeInTheDocument();
    expect(await screen.findByRole('region', { name: PROMO })).toBeInTheDocument();
    expect(screen.queryByText('Carregando o lote')).not.toBeInTheDocument();
  });
});

describe('Acompanhar lote — não encontrado e falha ao carregar', () => {
  it('lote inexistente ou de outra área: estado de "não encontrado" com caminho de volta', async () => {
    mockBatchApi(null);
    renderApp({ route: batchRoute(), session: 'CLIENT' });

    expect(await screen.findByRole('heading', { level: 2, name: 'Lote não encontrado' })).toBeInTheDocument();
    expect(screen.getByText(/não existe ou pertence a outra área de trabalho/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reenviar falhas' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Resumo do lote' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir para a Biblioteca' })).toHaveAttribute('href', '/biblioteca');
    expect(screen.getByRole('link', { name: 'Nova publicação' })).toHaveAttribute('href', '/publicar');
  });

  it('endereço que nem é um id válido (422) também cai em "não encontrado"', async () => {
    server.use(
      http.get(`*${API}/publications/batches/:batchId`, () =>
        apiError(422, 'VALIDATION_ERROR', 'Identificador inválido', {
          details: [{ path: 'batchId', message: 'Identificador inválido' }],
        }),
      ),
    );
    renderApp({ route: batchRoute('nao-e-um-id'), session: 'CLIENT' });
    expect(await screen.findByRole('heading', { level: 2, name: 'Lote não encontrado' })).toBeInTheDocument();
  });

  it('falha ao carregar: mostra o erro e "Tentar de novo" relê o lote', async () => {
    const user = setupUser();
    let failing = true;
    server.use(
      http.get(`*${API}/publications/batches/:batchId`, () =>
        failing
          ? apiError(503, 'SERVICE_UNAVAILABLE', 'Banco de dados fora do ar.')
          : HttpResponse.json(batchFixture([promo()])),
      ),
    );
    renderApp({ route: batchRoute(), session: 'CLIENT' });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar o lote');
    expect(alert).toHaveTextContent('Banco de dados fora do ar.');

    failing = false;
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('region', { name: PROMO })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Acompanhar lote — falha ao reler', () => {
  it('mantém a última leitura na tela, avisa sem alarme e oferece atualizar', async () => {
    const user = setupUser();
    let failing = false;
    server.use(
      http.get(`*${API}/publications/batches/:batchId`, () =>
        failing
          ? apiError(503, 'SERVICE_UNAVAILABLE', 'Banco de dados fora do ar.')
          : HttpResponse.json(batchFixture([promo()])),
      ),
    );
    const app = renderApp({ route: batchRoute(), session: 'CLIENT' });
    await screen.findByRole('region', { name: PROMO });

    failing = true;
    await act(() => app.queryClient.invalidateQueries({ queryKey: ['publications'] }));
    const title = await screen.findByText('Não foi possível atualizar agora');
    const notice = title.closest<HTMLElement>('[data-tone]')!;
    expect(notice).toHaveAttribute('data-tone', 'info');
    expect(notice).toHaveTextContent('Banco de dados fora do ar. A página mostra a última leitura.');
    expect(pill(targetRow(T.published))).toBe('Publicado');

    failing = false;
    await user.click(within(notice).getByRole('button', { name: 'Atualizar agora' }));
    await waitFor(() =>
      expect(screen.queryByText('Não foi possível atualizar agora')).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('region', { name: PROMO })).toBeInTheDocument();
  });

  it('se o lote deixa de existir para esta área, a página passa a "não encontrado"', async () => {
    const { app, state } = await openBatch(batchFixture([promo()]));
    state.batch = null;
    await act(() => app.queryClient.invalidateQueries({ queryKey: ['publications'] }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Lote não encontrado' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: PROMO })).not.toBeInTheDocument();
  });
});

describe('Acompanhar lote — reenviar (RF-15) e cancelar', () => {
  it('"Reenviar falhas" do lote chama retry-failed só nas publicações com falha e mostra a resposta na hora', async () => {
    const user = setupUser();
    const done = publicationFixture({
      id: publicationId(3),
      status: 'PUBLISHED',
      media: { ...publicationFixture().media, originalName: 'pronto.mp4' },
      targets: [targetFixture({ index: 21, status: 'PUBLISHED', publishedAt: '2026-12-02T14:50:00.000Z' })],
    });
    const { state } = await openBatch(batchFixture([promo(), bastidores(), done]));
    const calls = capturePost('/publications/:id/retry-failed', replyWith(state, requeueFailed));

    const retry = screen.getByRole('button', { name: 'Reenviar falhas' });
    // com falha no lote, reenviar é a ação principal da página
    expect(retry).toHaveClass('bg-action');
    expect(screen.getByRole('link', { name: 'Nova publicação' })).not.toHaveClass('bg-action');
    await user.click(retry);

    expect(await screen.findByText('Falhas reenviadas')).toBeInTheDocument();
    expect(screen.getByText('3 entregas voltaram para a fila.')).toBeInTheDocument();
    expect(calls.map((call) => call.url).sort()).toEqual([
      `${API}/publications/${publicationId(1)}/retry-failed`,
      `${API}/publications/${publicationId(2)}/retry-failed`,
    ]);
    expect(calls.every((call) => call.csrf === CSRF && call.body === undefined)).toBe(true);

    await waitFor(() => expect(pill(targetRow(T.failedContent))).toBe('Na fila'));
    expect(pill(targetRow(T.failedAuth))).toBe('Na fila');
    expect(pill(targetRow(targetId(12)))).toBe('Agendado');
    const summary = screen.getByRole('region', { name: 'Resumo do lote' });
    await waitFor(() => expect(statOf(summary, 'ERROR')).toHaveTextContent('0'));
    expect(summary.querySelector('[data-stat="ERROR"]')).not.toHaveAttribute('data-alert');
    // sem falhas, não há o que reenviar e "Nova publicação" volta a ser a ação principal
    expect(screen.getByRole('button', { name: 'Reenviar falhas' })).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Nova publicação' })).toHaveClass('bg-action');
  });

  it('"Reenviar falhas" de uma publicação reenvia só as dela', async () => {
    const user = setupUser();
    const { state } = await openBatch(batchFixture([promo(), bastidores()]));
    const calls = capturePost('/publications/:id/retry-failed', replyWith(state, requeueFailed));

    await user.click(screen.getByRole('button', { name: `Reenviar falhas de ${BASTIDORES}` }));
    expect(await screen.findByText('Falhas reenviadas')).toBeInTheDocument();
    expect(screen.getByText('1 entrega voltou para a fila.')).toBeInTheDocument();
    expect(calls.map((call) => call.url)).toEqual([`${API}/publications/${publicationId(2)}/retry-failed`]);
    await waitFor(() => expect(pill(targetRow(targetId(12)))).toBe('Agendado'));
    // as falhas do outro vídeo continuam lá
    expect(pill(targetRow(T.failedContent))).toBe('Com erro');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: `Reenviar falhas de ${BASTIDORES}` })).toBeDisabled(),
    );
    expect(screen.getByRole('button', { name: `Reenviar falhas de ${PROMO}` })).toBeEnabled();
  });

  it('lote de um vídeo só: a ação de reenviar falhas fica uma vez, no cabeçalho', async () => {
    await openBatch(batchFixture([promo()]));
    expect(screen.getAllByRole('button', { name: /Reenviar falhas/ })).toHaveLength(1);
    expect(publicationCard(PROMO)).not.toHaveTextContent('Vídeo 1 de 1');
  });

  it('"Reenviar" em uma entrega chama a rota daquela entrega', async () => {
    const user = setupUser();
    const { state } = await openBatch(batchFixture([promo()]));
    const calls = capturePost(
      '/publications/:id/targets/:targetId/retry',
      replyWith(state, (publication) =>
        withTargets(publication, {
          [T.failedContent]: { status: 'SCHEDULED', attempts: 0, errorKind: null, errorMessage: null },
        }),
      ),
    );

    await user.click(screen.getByRole('button', { name: 'Reenviar para Clínica Aurora (TikTok · Vídeo)' }));
    expect(await screen.findByText('Entrega reenviada')).toBeInTheDocument();
    expect(screen.getByText('Clínica Aurora voltou para a fila.')).toBeInTheDocument();
    expect(calls).toEqual([
      {
        url: `${API}/publications/${publicationId(1)}/targets/${T.failedContent}/retry`,
        csrf: CSRF,
        body: undefined,
      },
    ]);
    await waitFor(() => expect(pill(targetRow(T.failedContent))).toBe('Na fila'));
    expect(within(targetRow(T.failedContent)).queryByRole('button')).not.toBeInTheDocument();
    // a outra falha não foi tocada
    expect(pill(targetRow(T.failedAuth))).toBe('Com erro');
  });

  it('cancelar pede confirmação dizendo quantas entregas serão canceladas', async () => {
    const user = setupUser();
    const { state } = await openBatch(batchFixture([promo()]));
    const calls = capturePost(
      '/publications/:id/cancel',
      replyWith(state, (publication) =>
        withTargets(publication, {
          [T.retryPending]: { status: 'CANCELED' },
          [T.waitingLimit]: { status: 'CANCELED' },
          [T.queued]: { status: 'CANCELED' },
        }),
      ),
    );
    const open = () =>
      user.click(screen.getByRole('button', { name: `Cancelar o que ainda não saiu de ${PROMO}` }));

    await open();
    let dialog = await screen.findByRole('alertdialog', { name: 'Cancelar o que ainda não saiu?' });
    expect(dialog).toHaveTextContent('3 entregas que ainda não saíram serão canceladas.');
    expect(dialog).toHaveTextContent('O que já foi publicado continua no ar.');
    expect(dialog).toHaveTextContent('1 entrega já está sendo publicada e não pode mais ser cancelada.');

    // "Voltar" não cancela nada
    await user.click(within(dialog).getByRole('button', { name: 'Voltar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);

    await open();
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar 3 entregas' }));
    expect(await screen.findByText('Entregas canceladas')).toBeInTheDocument();
    expect(screen.getByText('3 entregas não serão mais enviadas.')).toBeInTheDocument();
    expect(calls).toEqual([
      { url: `${API}/publications/${publicationId(1)}/cancel`, csrf: CSRF, body: undefined },
    ]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    await waitFor(() => expect(pill(targetRow(T.queued))).toBe('Cancelado'));
    expect(pill(targetRow(T.waitingLimit))).toBe('Cancelado');
    // o que já estava saindo ou publicado não muda
    expect(pill(targetRow(T.publishing))).toBe('Publicando');
    expect(pill(targetRow(T.published))).toBe('Publicado');
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: `Cancelar o que ainda não saiu de ${PROMO}` }),
      ).toBeDisabled(),
    );
  });

  it('botões ficam desabilitados quando a ação não se aplica', async () => {
    const targets = [
      targetFixture({ index: 1, status: 'PUBLISHED', publishedAt: '2026-12-02T14:58:00.000Z' }),
      targetFixture({ index: 2, destination: 'TIKTOK_VIDEO', status: 'PUBLISHING' }),
    ];
    const other = publicationFixture({
      id: publicationId(2),
      media: { ...publicationFixture().media, originalName: BASTIDORES },
      targets,
    });
    await openBatch(batchFixture([publicationFixture({ targets }), other]));

    expect(screen.getByRole('button', { name: 'Reenviar falhas' })).toBeDisabled();
    expect(screen.getByRole('button', { name: `Reenviar falhas de ${PROMO}` })).toBeDisabled();
    // publicando já está saindo: não há o que cancelar
    expect(screen.getByRole('button', { name: `Cancelar o que ainda não saiu de ${PROMO}` })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /^Reenviar para/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Nova publicação' })).toHaveAttribute('href', '/publicar');
  });
});

describe('Acompanhar lote — recusas da API', () => {
  it('NOTHING_TO_RETRY: avisa que não há mais o que reenviar e recarrega o lote', async () => {
    const user = setupUser();
    const { state } = await openBatch(batchFixture([promo()]));
    capturePost('/publications/:id/targets/:targetId/retry', () => {
      // outra pessoa (ou o próprio worker) já resolveu a entrega
      state.batch = batchFixture([
        withTargets(promo(), {
          [T.failedContent]: {
            status: 'PUBLISHED',
            publishedAt: '2026-12-02T14:59:30.000Z',
            errorKind: null,
            errorMessage: null,
          },
        }),
      ]);
      return apiError(409, 'NOTHING_TO_RETRY', 'Esta entrega não está com erro.');
    });
    const callsBefore = state.calls;

    await user.click(screen.getByRole('button', { name: 'Reenviar para Clínica Aurora (TikTok · Vídeo)' }));
    const notice = await within(publicationCard(PROMO)).findByRole('status');
    expect(notice).toHaveTextContent('Nada para reenviar');
    expect(notice).toHaveTextContent(
      'Esta entrega não está mais com erro. A lista já mostra a situação atual.',
    );
    // aviso neutro: laranja é só para pendência real
    expect(notice).toHaveAttribute('data-tone', 'info');

    await waitFor(() => expect(pill(targetRow(T.failedContent))).toBe('Publicado'));
    expect(state.calls).toBeGreaterThan(callsBefore);

    await user.click(within(notice).getByRole('button', { name: 'Fechar aviso' }));
    expect(within(publicationCard(PROMO)).queryByRole('status')).not.toBeInTheDocument();
  });

  it('PUBLICATION_INVALID_STATE ao cancelar: fecha a confirmação e explica na lista', async () => {
    const user = setupUser();
    const { state } = await openBatch(batchFixture([promo()]));
    capturePost('/publications/:id/cancel', () => {
      state.batch = batchFixture([
        withTargets(promo(), {
          [T.retryPending]: { status: 'PUBLISHING' },
          [T.waitingLimit]: { status: 'PUBLISHING' },
          [T.queued]: { status: 'PUBLISHING' },
        }),
      ]);
      return apiError(409, 'PUBLICATION_INVALID_STATE', 'Todas as entregas desta publicação já saíram.');
    });

    await user.click(screen.getByRole('button', { name: `Cancelar o que ainda não saiu de ${PROMO}` }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar 3 entregas' }));

    const notice = await within(publicationCard(PROMO)).findByRole('status');
    expect(notice).toHaveTextContent('Não há mais o que cancelar');
    expect(notice).toHaveTextContent(
      'Todas as entregas desta publicação já saíram. A lista já mostra a situação atual.',
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(pill(targetRow(T.queued))).toBe('Publicando'));
    expect(screen.getByRole('button', { name: `Cancelar o que ainda não saiu de ${PROMO}` })).toBeDisabled();
  });

  it('CONNECTION_EXPIRED: lista os perfis de meta.profiles e leva a Conexões', async () => {
    const user = setupUser();
    await openBatch(batchFixture([promo(), bastidores()]));
    capturePost('/publications/:id/retry-failed', ({ url }) =>
      idFromUrl(url) === publicationId(1)
        ? apiError(409, 'CONNECTION_EXPIRED', 'Reconecte os perfis abaixo antes de reenviar.', {
            meta: {
              profiles: [
                {
                  id: profileId(8),
                  name: 'Loja Centro',
                  network: 'FACEBOOK',
                  reason: 'O acesso a esta página expirou.',
                },
              ],
            },
          })
        : HttpResponse.json(requeueFailed(bastidores())),
    );

    await user.click(screen.getByRole('button', { name: 'Reenviar falhas' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Reconecte antes de reenviar');
    expect(alert).toHaveTextContent('Reconecte os perfis abaixo antes de reenviar.');
    expect(
      within(within(alert).getByRole('list', { name: 'Perfis para reconectar' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Loja Centro (Facebook · bloco Loja Centro): O acesso a esta página expirou.']);
    // o que pôde ser reenviado foi
    expect(await screen.findByText('1 entrega voltou para a fila.')).toBeInTheDocument();
    expect(within(alert).getByRole('link', { name: 'Abrir Conexões' })).toHaveAttribute('href', '/conexoes');
  });

  it('CONNECTION_EXPIRED com meta fora do contrato: só a mensagem do erro, ainda com o atalho', async () => {
    const user = setupUser();
    await openBatch(batchFixture([promo(), bastidores()]));
    capturePost('/publications/:id/retry-failed', () =>
      apiError(409, 'CONNECTION_EXPIRED', 'A conexão do Facebook expirou. Reconecte e reenvie.', {
        meta: { profiles: [profileId(8)] },
      }),
    );

    await user.click(screen.getByRole('button', { name: `Reenviar falhas de ${PROMO}` }));
    const alert = await within(publicationCard(PROMO)).findByRole('alert');
    expect(alert).toHaveTextContent('A conexão do Facebook expirou. Reconecte e reenvie.');
    expect(within(alert).queryByRole('list')).not.toBeInTheDocument();
    expect(within(alert).getByRole('link', { name: 'Abrir Conexões' })).toHaveAttribute('href', '/conexoes');
  });

  it('outra falha ao cancelar fica dentro da confirmação, para tentar de novo', async () => {
    const user = setupUser();
    await openBatch(batchFixture([promo()]));
    capturePost('/publications/:id/cancel', () => apiError(503, 'SERVICE_UNAVAILABLE', 'Fila fora do ar.'));

    await user.click(screen.getByRole('button', { name: `Cancelar o que ainda não saiu de ${PROMO}` }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar 3 entregas' }));
    expect(await within(dialog).findByText('Fila fora do ar.')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });
});

describe('Acompanhar lote — atualização ao vivo', () => {
  it('um evento do tempo real relê o lote e a entrega muda no lugar, sem trocar a ordem das linhas', async () => {
    installFakeRealtime();
    const { state } = await openBatch(batchFixture([promo()]));
    const summary = screen.getByRole('region', { name: 'Resumo do lote' });
    expect(summary).toHaveTextContent('Esta página se atualiza sozinha a cada poucos segundos.');
    openRealtime();
    expect(await within(summary).findByText('Esta página se atualiza sozinha, ao vivo.')).toBeInTheDocument();

    const order = visibleTargetIds();
    const callsBefore = state.calls;
    const updated = withTargets(promo(), {
      [T.publishing]: {
        status: 'PUBLISHED',
        publishedAt: '2026-12-02T15:00:00.000Z',
        permalink: 'https://www.tiktok.com/@lojacentro/video/1',
      },
    });
    state.batch = batchFixture([updated]);
    emitTargetUpdated(
      updated,
      updated.targets.find((target) => target.id === T.publishing)!,
    );

    await waitFor(() => expect(pill(targetRow(T.publishing))).toBe('Publicado'));
    expect(within(targetRow(T.publishing)).getByRole('link', { name: /Ver post/ })).toHaveAttribute(
      'href',
      'https://www.tiktok.com/@lojacentro/video/1',
    );
    expect(statOf(summary, 'PUBLISHED')).toHaveTextContent('2');
    expect(statOf(summary, 'QUEUE')).toHaveTextContent('3');
    expect(summary).toHaveTextContent('Faltam 3 de 9 entregas.');
    expect(state.calls).toBe(callsBefore + 1);
    expect(visibleTargetIds()).toEqual(order);
  });

  it('uma rajada de eventos vira poucas leituras, e a tela termina na situação final', async () => {
    installFakeRealtime();
    const big = largePublication(8);
    const { state } = await openBatch(batchFixture([big]));
    openRealtime();
    const callsBefore = state.calls;

    let current = big;
    for (const target of big.targets) {
      current = withTargets(current, {
        [target.id]: { status: 'PUBLISHED', publishedAt: '2026-12-02T15:00:00.000Z' },
      });
      state.batch = batchFixture([current]);
      emitTargetUpdated(
        current,
        current.targets.find((item) => item.id === target.id)!,
      );
    }

    const summary = screen.getByRole('region', { name: 'Resumo do lote' });
    await waitFor(() => expect(statOf(summary, 'PUBLISHED')).toHaveTextContent('40'));
    expect(summary).toHaveTextContent('Tudo publicado.');
    // 40 eventos: a requisição em andamento e mais uma, não uma por evento
    expect(state.calls - callsBefore).toBeLessThanOrEqual(3);
  });

  it('numa rajada longa com o servidor lento, a tela vai andando em vez de esperar o fim', async () => {
    installFakeRealtime();
    const big = largePublication(8);
    const state: BatchApiState = { batch: batchFixture([big]), calls: 0 };
    server.use(
      http.get(`*${API}/publications/batches/:batchId`, async () => {
        state.calls += 1;
        const snapshot = state.batch;
        await delay(100);
        return HttpResponse.json(snapshot);
      }),
    );
    renderApp({ route: batchRoute(), session: 'CLIENT' });
    const summary = await screen.findByRole('region', { name: 'Resumo do lote' });
    openRealtime();
    const callsBefore = state.calls;

    // 30 eventos, um a cada 40 ms: cada um cancela a leitura que o anterior pediu
    const seenDuringBurst = new Set<string>();
    let current = big;
    for (const target of big.targets.slice(0, 30)) {
      current = withTargets(current, {
        [target.id]: { status: 'PUBLISHED', publishedAt: '2026-12-02T15:00:00.000Z' },
      });
      state.batch = batchFixture([current]);
      emitTargetUpdated(
        current,
        current.targets.find((item) => item.id === target.id)!,
      );
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
      seenDuringBurst.add(statOf(summary, 'PUBLISHED').textContent ?? '');
    }

    // a contagem subiu aos poucos, com a rajada ainda em andamento
    expect(seenDuringBurst.size).toBeGreaterThanOrEqual(3);
    await waitFor(() => expect(statOf(summary, 'PUBLISHED')).toHaveTextContent('30'), { timeout: 3000 });
    expect(statOf(summary, 'QUEUE')).toHaveTextContent('10');
    // e o servidor recebeu bem menos do que uma leitura por evento
    expect(state.calls - callsBefore).toBeLessThanOrEqual(10);
  });

  it('enquanto há entrega em aberto relê o lote sozinha e para quando tudo termina', async () => {
    Object.assign(SAFETY_REFETCH, { liveMs: 40, offlineMs: 40 });
    const open = publicationFixture({ targets: [targetFixture({ status: 'QUEUED' })] });
    const { state } = await openBatch(batchFixture([open]));

    // sem nenhum evento, a tela continua conferindo (no máximo uma leitura a cada MIN_REFETCH_GAP_MS)
    await waitFor(() => expect(state.calls).toBeGreaterThanOrEqual(3), { timeout: 4000 });
    expect(pill(targetRow(targetId(1)))).toBe('Na fila');

    state.batch = batchFixture([
      withTargets(
        open,
        { [targetId(1)]: { status: 'PUBLISHED', publishedAt: '2026-12-02T15:00:00.000Z' } },
        { status: 'PUBLISHED' },
      ),
    ]);
    await waitFor(() => expect(pill(targetRow(targetId(1)))).toBe('Publicado'), { timeout: 4000 });
    const summary = screen.getByRole('region', { name: 'Resumo do lote' });
    expect(summary).toHaveTextContent('Tudo publicado.');
    expect(summary).not.toHaveTextContent('se atualiza sozinha');

    // tudo terminou: nenhuma leitura a mais
    const settled = state.calls;
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(state.calls).toBe(settled);
  });

  it('lote já terminado não fica relendo', async () => {
    Object.assign(SAFETY_REFETCH, { liveMs: 40, offlineMs: 40 });
    const done = publicationFixture({
      status: 'PARTIAL',
      targets: [
        targetFixture({ index: 1, status: 'PUBLISHED', publishedAt: '2026-12-02T14:58:00.000Z' }),
        targetFixture({
          index: 2,
          destination: 'TIKTOK_VIDEO',
          status: 'FAILED',
          errorKind: 'UNKNOWN',
          errorMessage: 'Falhou.',
        }),
      ],
    });
    const { state } = await openBatch(batchFixture([done]));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(state.calls).toBe(1);
    expect(screen.getByRole('region', { name: 'Resumo do lote' })).toHaveTextContent(
      'Terminou com 1 entrega com erro: veja o motivo e reenvie.',
    );
  });
});

describe('Acompanhar lote — lote grande', () => {
  const blockHeading = (name: string) => screen.getByRole('heading', { level: 3, name });

  it('agrupa por bloco e começa recolhido, deixando à vista só as entregas com erro', async () => {
    const user = setupUser();
    // 12 blocos × 5 destinos = 60 entregas; falham a 7ª (Unidade 02) e a 33ª (Unidade 07)
    await openBatch(batchFixture([largePublication(12, { failed: [7, 33] })]));

    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(12);
    expect(visibleTargetIds()).toEqual([targetId(7), targetId(33)]);
    expect(targetRow(targetId(7))).toHaveTextContent('Falha na entrega 7.');
    const unit2 = blockHeading('Unidade 02').closest('section')!;
    expect(unit2).toHaveTextContent('5 entregas · 4 na fila · 1 com erro');
    expect(blockHeading('Unidade 01').closest('section')).toHaveTextContent('5 entregas · 5 na fila');

    // abrir um bloco mostra as entregas dele
    const toggle = within(blockHeading('Unidade 01')).getByRole('button', { name: 'Unidade 01' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(visibleTargetIds()).toHaveLength(7);
    expect(queryTargetRow(targetId(1))).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Expandir blocos' }));
    expect(visibleTargetIds()).toHaveLength(60);
    await user.click(screen.getByRole('button', { name: 'Recolher blocos' }));
    expect(visibleTargetIds()).toEqual([targetId(7), targetId(33)]);
  });

  it('o filtro pelos três grupos vale para o lote inteiro e mostra a contagem de cada um', async () => {
    const user = setupUser();
    const small = publicationFixture({
      id: publicationId(2),
      media: { ...publicationFixture().media, originalName: BASTIDORES },
      targets: [targetFixture({ index: 90, status: 'PUBLISHED', publishedAt: '2026-12-02T14:58:00.000Z' })],
    });
    await openBatch(batchFixture([largePublication(12, { failed: [7, 33] }), small]));

    const filter = screen.getByRole('radiogroup', { name: 'Filtrar entregas do lote' });
    expect(
      within(filter)
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['Todas (61)', 'Na fila (58)', 'Publicado (1)', 'Com erro (2)']);
    expect(within(filter).getByRole('radio', { name: 'Todas (61)' })).toBeChecked();

    await user.click(within(filter).getByRole('radio', { name: 'Com erro (2)' }));
    // só os blocos (e os vídeos) que têm entrega com erro
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Unidade 02',
      'Unidade 07',
    ]);
    expect(visibleTargetIds()).toEqual([targetId(7), targetId(33)]);
    expect(screen.queryByRole('region', { name: BASTIDORES })).not.toBeInTheDocument();

    await user.click(within(filter).getByRole('radio', { name: 'Publicado (1)' }));
    expect(visibleTargetIds()).toEqual([targetId(90)]);
    expect(screen.queryByRole('region', { name: PROMO })).not.toBeInTheDocument();

    await user.click(within(filter).getByRole('radio', { name: 'Na fila (58)' }));
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(12);
    // blocos continuam recolhidos: nenhuma linha até abrir
    expect(visibleTargetIds()).toEqual([]);
    expect(blockHeading('Unidade 02').closest('section')).toHaveTextContent('4 entregas · 4 na fila');
  });

  it('filtro sem nenhuma entrega diz isso em vez de mostrar cartões vazios', async () => {
    const user = setupUser();
    await openBatch(batchFixture([publicationFixture({ targets: [targetFixture({ status: 'QUEUED' })] })]));
    await user.click(screen.getByRole('radio', { name: 'Com erro (0)' }));
    expect(screen.getByText('Nenhuma entrega com erro neste lote.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: PROMO })).not.toBeInTheDocument();
  });
});

describe('Acompanhar lote — TikTok como rascunho (D15)', () => {
  const CAPTION = 'Dezembro com avaliação gratuita! #clinica #saude';
  const draftPublication = (): PublicationDetail =>
    publicationFixture({
      texts: [
        { destination: 'TIKTOK_VIDEO', title: null, body: CAPTION, options: {}, aiGenerated: true, edited: false },
      ],
      targets: [
        targetFixture({
          index: 41,
          destination: 'TIKTOK_VIDEO',
          status: 'DRAFT_SENT',
          finishedAt: '2026-12-02T14:58:00.000Z',
          profile: { username: 'clinica.aurora' },
        }),
      ],
    });
  const DRAFT = targetId(41);

  it('mostra "Rascunho no TikTok" com a instrução e copia a legenda sugerida, avisando que copiou', async () => {
    const user = setupUser();
    await openBatch(batchFixture([draftPublication()]));

    const row = targetRow(DRAFT);
    expect(pill(row)).toBe('Rascunho no TikTok');
    expect(row.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'handoff');
    expect(row).toHaveTextContent('Abra a notificação no app do TikTok para concluir o post.');
    expect(within(row).queryByRole('link', { name: /Ver post/ })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /Reenviar/ })).not.toBeInTheDocument();
    // Conta no grupo "publicado".
    expect(statOf(screen.getByRole('region', { name: 'Resumo do lote' }), 'PUBLISHED')).toHaveTextContent('1');

    await user.click(within(row).getByRole('button', { name: 'Copiar legenda sugerida para Clínica Aurora no TikTok' }));
    expect(await navigator.clipboard.readText()).toBe(CAPTION);
    expect(within(row).getByRole('status')).toHaveTextContent('Legenda copiada.');
  });

  it('sem permissão para copiar, a legenda aparece selecionada para copiar à mão', async () => {
    const user = setupUser();
    await openBatch(batchFixture([draftPublication()]));
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('negado'));

    const row = targetRow(DRAFT);
    await user.click(within(row).getByRole('button', { name: /Copiar legenda sugerida/ }));
    expect(await within(row).findByText(/Não foi possível copiar sozinho/)).toBeInTheDocument();
    expect(row.querySelector('[data-part="caption"]')).toHaveTextContent(CAPTION);
  });

  it('quando o post fica público, o tempo real troca o rascunho por "Publicado" com o link', async () => {
    installFakeRealtime();
    const { state } = await openBatch(batchFixture([draftPublication()]));
    openRealtime();
    expect(pill(targetRow(DRAFT))).toBe('Rascunho no TikTok');

    const updated = withTargets(draftPublication(), {
      [DRAFT]: {
        status: 'PUBLISHED',
        publishedAt: '2026-12-02T15:00:00.000Z',
        permalink: 'https://www.tiktok.com/@clinica.aurora/video/1',
      },
    });
    state.batch = batchFixture([updated]);
    emitTargetUpdated(updated, updated.targets[0]!);

    await waitFor(() => expect(pill(targetRow(DRAFT))).toBe('Publicado'));
    const row = targetRow(DRAFT);
    expect(within(row).getByRole('link', { name: /Ver post/ })).toHaveAttribute(
      'href',
      'https://www.tiktok.com/@clinica.aurora/video/1',
    );
    expect(row).not.toHaveTextContent('Abra a notificação no app do TikTok');
    expect(within(row).queryByRole('button', { name: /Copiar legenda/ })).not.toBeInTheDocument();
  });
});

describe('Acompanhar lote — texto próprio por perfil e intervalo entre perfis (P2)', () => {
  const NETWORK_CAPTION = 'Legenda da rede, igual para todos';
  const OWN = { first: targetId(51), plain: targetId(52), tiktok: targetId(53), youtube: targetId(54) };
  const variedPublication = (overrides: Partial<PublicationDetail> = {}): PublicationDetail =>
    publicationFixture({
      varyTextPerProfile: true,
      staggerMinutes: 5,
      texts: [
        { destination: 'TIKTOK_VIDEO', title: null, body: NETWORK_CAPTION, options: {}, aiGenerated: true, edited: false },
      ],
      targets: [
        targetFixture({
          index: 51,
          status: 'SCHEDULED',
          dueAt: '2026-12-02T15:05:00.000Z',
          text: { title: null, body: 'Versão só da Clínica Aurora' },
        }),
        targetFixture({ index: 52, status: 'QUEUED', text: null, profile: { name: 'Loja Centro' } }),
        targetFixture({
          index: 53,
          destination: 'TIKTOK_VIDEO',
          status: 'DRAFT_SENT',
          finishedAt: '2026-12-02T14:58:00.000Z',
          text: { title: null, body: 'Legenda própria do TikTok' },
        }),
        targetFixture({
          index: 54,
          destination: 'YOUTUBE_SHORTS',
          status: 'PUBLISHED',
          publishedAt: '2026-12-02T14:58:00.000Z',
          text: { title: 'Título próprio', body: 'Descrição própria' },
          profile: { name: 'Canal Aurora' },
        }),
      ],
      ...overrides,
    });

  it('o cartão indica as duas opções ligadas; sem elas, nada aparece', async () => {
    await openBatch(batchFixture([variedPublication(), publicationFixture({ id: publicationId(2) })]));

    const [varied, plain] = screen.getAllByRole('region', { name: PROMO });
    const options = within(varied as HTMLElement).getByRole('list', { name: 'Opções desta publicação' });
    expect(within(options).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Texto diferente em cada perfil',
      'Intervalo de 5 minutos entre perfis da mesma rede',
    ]);
    expect(within(plain as HTMLElement).queryByRole('list', { name: 'Opções desta publicação' })).not.toBeInTheDocument();
  });

  it('entrega que ainda não saiu mostra a hora prevista (Brasília); a que tem texto próprio diz isso, mostra e copia', async () => {
    const user = setupUser();
    await openBatch(batchFixture([variedPublication()]));

    const first = targetRow(OWN.first);
    expect(pill(first)).toBe('Na fila');
    expect(first).toHaveTextContent('previsto às 12:05');
    expect(first).toHaveTextContent('Texto próprio deste perfil');
    const toggle = within(first).getByRole('button', { name: 'Ver o texto próprio de Clínica Aurora' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(first).getByText('Versão só da Clínica Aurora')).not.toBeVisible();
    await user.click(toggle);
    expect(within(first).getByText('Versão só da Clínica Aurora')).toBeVisible();
    expect(within(first).getByRole('button', { name: 'Ocultar o texto próprio de Clínica Aurora' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await user.click(within(first).getByRole('button', { name: 'Copiar o texto próprio de Clínica Aurora' }));
    expect(await navigator.clipboard.readText()).toBe('Versão só da Clínica Aurora');
    expect(first).toHaveTextContent('Texto copiado.');

    // Perfil sem texto próprio (vale o texto da rede): nada a mais na linha.
    const plain = targetRow(OWN.plain);
    expect(plain.querySelector('[data-part="own-text"]')).not.toBeInTheDocument();
    expect(plain).not.toHaveTextContent('previsto');

    // YouTube: o texto próprio tem título e descrição, e os dois vão na cópia.
    const youtube = targetRow(OWN.youtube);
    await user.click(within(youtube).getByRole('button', { name: 'Copiar o texto próprio de Canal Aurora' }));
    expect(await navigator.clipboard.readText()).toBe('Título próprio\n\nDescrição própria');
  });

  it('rascunho do TikTok com texto próprio: "Copiar legenda" copia o texto do perfil, não o da rede', async () => {
    const user = setupUser();
    await openBatch(batchFixture([variedPublication()]));

    const row = targetRow(OWN.tiktok);
    expect(row).toHaveTextContent('Texto próprio deste perfil');
    // Um botão de copiar só.
    expect(within(row).queryByRole('button', { name: /Copiar o texto próprio/ })).not.toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Copiar legenda sugerida para Clínica Aurora no TikTok' }));
    expect(await navigator.clipboard.readText()).toBe('Legenda própria do TikTok');
  });

  it('sem intervalo, a entrega de "publicar agora" segue só como "Na fila"', async () => {
    await openBatch(batchFixture([variedPublication({ staggerMinutes: 0 })]));
    expect(targetRow(OWN.first)).not.toHaveTextContent('previsto');
  });

  it('vídeo com o arquivo removido (P6): o cartão avisa que o histórico e os números continuam', async () => {
    const base = publicationFixture();
    await openBatch(
      batchFixture([publicationFixture({ media: { ...base.media, purgedAt: '2026-12-01T03:00:00.000Z' } })]),
    );
    expect(publicationCard(PROMO).querySelector('[data-part="media-purged"]')).toHaveTextContent(
      'O arquivo deste vídeo foi removido para liberar espaço; o histórico e os números continuam.',
    );
  });
});
