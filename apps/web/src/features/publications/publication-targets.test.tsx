import type { PublicationDetail } from '@octopus/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { API, apiError } from '@/test/server';
import {
  everySituationTargets,
  largePublication,
  publicationFixture,
  publicationId,
  T,
  targetId,
} from './fixtures';
import { PublicationSituation, PublicationTargets, TargetCountsSummary } from './index';
import {
  capturePost,
  freezeNow,
  NOW,
  setupUser,
  statOf,
  targetRow,
  visibleTargetIds,
  withTargets,
} from './test-support';

/** As peças que a Biblioteca importa, fora da página do lote: sem casca, sem tempo real, uma publicação só. */

beforeEach(() => freezeNow());
afterEach(() => vi.useRealTimers());

const NAME = 'promo-dezembro.mp4';
const publication = (): PublicationDetail => publicationFixture({ targets: everySituationTargets() });
const show = (detail: PublicationDetail = publication()) =>
  renderWithProviders(<PublicationTargets publication={detail} now={NOW.getTime()} />, { session: 'CLIENT' });
const pill = (row: HTMLElement): string => row.querySelector('[data-tone]')?.textContent ?? '';

describe('<PublicationTargets> — lista das entregas de uma publicação', () => {
  it('sem filtro de fora, mostra o próprio seletor com a contagem dos grupos e filtra as linhas', async () => {
    const user = setupUser();
    show();

    const filter = screen.getByRole('radiogroup', { name: `Filtrar as entregas de ${NAME}` });
    expect(
      within(filter)
        .getAllByRole('radio')
        .map((radio) => radio.textContent),
    ).toEqual(['Todas (9)', 'Na fila (4)', 'Publicado (1)', 'Com erro (2)', 'Não enviado (2)']);
    expect(visibleTargetIds()).toHaveLength(9);

    await user.click(within(filter).getByRole('radio', { name: 'Com erro (2)' }));
    expect(visibleTargetIds()).toEqual([T.failedContent, T.failedAuth]);

    await user.click(within(filter).getByRole('radio', { name: 'Não enviado (2)' }));
    expect(visibleTargetIds()).toEqual([T.skipped, T.canceled]);

    await user.click(within(filter).getByRole('radio', { name: 'Publicado (1)' }));
    expect(visibleTargetIds()).toEqual([T.published]);
    // bloco sem entrega no filtro some
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Clínica Aurora',
    ]);
  });

  it('o grupo "Não enviado" só entra no seletor quando existe; filtro vazio diz que não há entregas', async () => {
    const user = setupUser();
    show(publicationFixture());
    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'Todas (1)',
      'Na fila (1)',
      'Publicado (0)',
      'Com erro (0)',
    ]);
    await user.click(screen.getByRole('radio', { name: 'Publicado (0)' }));
    expect(screen.getByText('Nenhuma entrega publicada ainda.')).toBeInTheDocument();
    expect(visibleTargetIds()).toEqual([]);
  });

  it('traz as ações da publicação: reenviar falhas, reenviar uma entrega e cancelar', async () => {
    const user = setupUser();
    const detail = publication();
    show(detail);
    const calls = capturePost('/publications/:id/retry-failed', () =>
      HttpResponse.json(
        withTargets(detail, {
          [T.failedContent]: { status: 'SCHEDULED', attempts: 0, errorKind: null, errorMessage: null },
          [T.failedAuth]: { status: 'SCHEDULED', attempts: 0, errorKind: null, errorMessage: null },
        }),
      ),
    );

    expect(screen.getByRole('button', { name: `Cancelar o que ainda não saiu de ${NAME}` })).toBeEnabled();
    expect(screen.getAllByRole('button', { name: /^Reenviar para/ })).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: `Reenviar falhas de ${NAME}` }));
    expect(await screen.findByText('2 entregas voltaram para a fila.')).toBeInTheDocument();
    expect(calls.map((call) => call.url)).toEqual([`${API}/publications/${publicationId(1)}/retry-failed`]);
  });

  it('enquanto uma ação está em andamento, as outras ficam indisponíveis', async () => {
    const user = setupUser();
    show();
    let release: () => void = () => undefined;
    capturePost('/publications/:id/targets/:targetId/retry', async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return apiError(409, 'NOTHING_TO_RETRY', 'Esta entrega não está com erro.');
    });

    const one = screen.getByRole('button', { name: 'Reenviar para Clínica Aurora (TikTok · Vídeo)' });
    await user.click(one);
    await waitFor(() => expect(one).toHaveAttribute('aria-busy', 'true'));
    expect(
      screen.getByRole('button', { name: 'Reenviar para Loja Centro (Facebook · Reels)' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: `Reenviar falhas de ${NAME}` })).toBeDisabled();
    expect(screen.getByRole('button', { name: `Cancelar o que ainda não saiu de ${NAME}` })).toBeDisabled();

    release();
    expect(await screen.findByText('Nada para reenviar')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: `Reenviar falhas de ${NAME}` })).toBeEnabled(),
    );
  });

  it('publicação pequena começa aberta; grande, recolhida com as falhas à vista', () => {
    const { unmount } = show();
    expect(visibleTargetIds()).toHaveLength(9);
    expect(pill(targetRow(T.queued))).toBe('Na fila');
    unmount();

    show(largePublication(3, { failed: [4] }));
    expect(visibleTargetIds()).toEqual([targetId(4)]);
    expect(screen.getByRole('button', { name: 'Expandir blocos' })).toBeInTheDocument();
  });
});

describe('<PublicationSituation> e <TargetCountsSummary>', () => {
  it('situação geral em pílula, com quando foi ou será publicada', () => {
    const scheduled = publicationFixture({
      mode: 'SCHEDULED',
      status: 'SCHEDULED',
      scheduledAt: '2026-12-05T12:00:00.000Z',
    });
    const { container } = renderWithProviders(
      <PublicationSituation publication={scheduled} now={NOW.getTime()} />,
    );
    expect(container).toHaveTextContent('Agendada');
    expect(container).toHaveTextContent('Agendada para 05/12/2026 às 09:00');
    expect(container.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'neutral');
  });

  it('resumo em linha: os três grupos sempre, "não enviado" só quando existe, laranja só com erro', () => {
    const { rerender } = renderWithProviders(
      <TargetCountsSummary
        label="Entregas"
        counts={{ total: 5, queue: 2, published: 3, failed: 0, other: 0 }}
      />,
    );
    let summary = screen.getByRole('group', { name: 'Entregas' });
    expect(
      within(summary)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(['Na fila', 'Publicado', 'Com erro']);
    expect(statOf(summary, 'ERROR')).toHaveTextContent('0');
    expect(summary.innerHTML).not.toMatch(/alert/);

    rerender(
      <TargetCountsSummary
        label="Entregas"
        counts={{ total: 7, queue: 0, published: 3, failed: 2, other: 2 }}
      />,
    );
    summary = screen.getByRole('group', { name: 'Entregas' });
    expect(
      within(summary)
        .getAllByRole('term')
        .map((term) => term.textContent),
    ).toEqual(['Na fila', 'Publicado', 'Com erro', 'Não enviado']);
    expect(summary.querySelector('[data-stat="ERROR"]')).toHaveAttribute('data-alert', 'true');
    expect(statOf(summary, 'ERROR')).toHaveClass('text-alert-ink');
  });

  it('resumo em números grandes: barra de andamento proporcional e o que ainda falta', () => {
    renderWithProviders(
      <TargetCountsSummary
        variant="stats"
        label="Entregas do lote"
        counts={{ total: 10, queue: 4, published: 5, failed: 1, other: 0 }}
      />,
    );
    const summary = screen.getByRole('group', { name: 'Entregas do lote' });
    expect(summary).toHaveTextContent('Faltam 4 de 10 entregas.');
    const segments = [...summary.querySelectorAll<HTMLElement>('[data-part="progress"] > span')].map(
      (span) => span.style.width,
    );
    expect(segments).toEqual(['50%', '10%', '0%']);
  });
});
