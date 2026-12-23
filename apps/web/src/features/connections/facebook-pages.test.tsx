import type { Connection, FacebookPageOption } from '@octopus/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF } from '@/test/fixtures';
import { API, apiError, server } from '@/test/server';
import { describeConflicts, limitFromError, parseConflictingPages } from './facebook-pages';
import {
  BLOCK_AURORA,
  BLOCK_CENTRO,
  blockFixture,
  connectionFixture,
  connectionId,
  facebookPageFixture,
  facebookPagesFixture,
  fanpagesFixture,
  pagesFixture,
  profileFixture,
  profileId,
} from './fixtures';
import {
  capture,
  freezeNow,
  networkRow,
  openConnections,
  setupUser,
  spyOnLocationAssign,
  type ConnectionsApiState,
  type TestUser,
} from './test-support';

beforeEach(() => freezeNow());
afterEach(() => vi.useRealTimers());

const PAGES_PATH = `/connections/${connectionId('FACEBOOK')}/facebook-pages`;

/** GET /connections/:id/facebook-pages de teste; a lista pode mudar entre as chamadas. */
function listPages(initial: FacebookPageOption[] = pagesFixture()) {
  const state = { items: initial, calls: 0 };
  server.use(
    http.get(`*${API}${PAGES_PATH}`, () => {
      state.calls += 1;
      return HttpResponse.json(facebookPagesFixture(state.items));
    }),
  );
  return state;
}

async function openPagesDialog(user: TestUser) {
  await user.click(
    within(networkRow(BLOCK_AURORA.name, 'Facebook')).getByRole('button', { name: 'Escolher fanpages do bloco Clínica Aurora' }),
  );
  return screen.findByRole('dialog', { name: 'Fanpages do Facebook' });
}

const page = (dialog: HTMLElement, name: string) => within(dialog).getByRole('checkbox', { name });
const counter = (dialog: HTMLElement) => dialog.querySelector('[data-part="counter"]');

/** Sete fanpages livres (nenhuma escolhida), para exercitar o limite. */
const manyPages = (): FacebookPageOption[] =>
  Array.from({ length: 7 }, (_, index) =>
    facebookPageFixture({ externalId: `20000${index + 1}`, name: `Página ${index + 1}`, category: null }),
  );

/** Resposta do PUT: a conexão com as fanpages escolhidas; a lista de blocos de mentira acompanha. */
function savedConnection(state: ConnectionsApiState, names: string[]): Connection {
  const connection = connectionFixture('FACEBOOK', {
    profiles: names.map((name, index) => profileFixture('FACEBOOK', { id: profileId('FACEBOOK', index + 1), name })),
  });
  state.blocks = [
    blockFixture({ connections: state.blocks[0]!.connections.map((item) => (item.id === connection.id ? connection : item)) }),
    ...state.blocks.slice(1),
  ];
  return connection;
}

describe('Conexões — fanpages do Facebook (RF-17, RN-02)', () => {
  it('lista as fanpages da conta, com as do bloco já marcadas e o contador "x de 5"', async () => {
    const user = setupUser();
    listPages();
    await openConnections();
    const dialog = await openPagesDialog(user);
    expect(dialog).toHaveTextContent('Bloco Clínica Aurora · conta Marina Duarte.');
    expect(await within(dialog).findByRole('list', { name: 'Fanpages da conta' })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('checkbox').map((box) => box.getAttribute('aria-checked'))).toEqual([
      'true',
      'true',
      'false',
      'false',
      'false',
    ]);
    expect(counter(dialog)).toHaveTextContent('2 de 5');
    expect(page(dialog, 'Clínica Aurora')).toHaveAccessibleDescription('Clínica médica');
    expect(page(dialog, 'Aurora Kids')).toBeEnabled();
    expect(dialog).toHaveTextContent('Escolha até 5 fanpages. Uma fanpage pertence a um único bloco.');
  });

  it('fanpage de outro bloco fica desabilitada com o nome do bloco; sem permissão de publicar, com a explicação', async () => {
    const user = setupUser();
    listPages();
    await openConnections();
    const dialog = await openPagesDialog(user);
    const other = await within(dialog).findByRole('checkbox', { name: 'Loja Centro' });
    expect(other).toBeDisabled();
    expect(other).toHaveAccessibleDescription('Loja · Já está no bloco Loja Centro: uma fanpage pertence a um único bloco.');
    const noPermission = page(dialog, 'Aurora Parceiros');
    expect(noPermission).toBeDisabled();
    expect(noPermission).toHaveAccessibleDescription(
      'Comunidade · Sem permissão para publicar: a conta precisa poder criar conteúdo nesta Página (peça a um administrador dela).',
    );
    // clicar numa desabilitada não muda a escolha
    await user.click(other);
    expect(counter(dialog)).toHaveTextContent('2 de 5');
  });

  it('ao atingir 5, as demais ficam desabilitadas; desmarcar libera de novo', async () => {
    const user = setupUser();
    listPages(manyPages());
    await openConnections();
    const dialog = await openPagesDialog(user);
    await within(dialog).findByRole('checkbox', { name: 'Página 1' });
    expect(counter(dialog)).toHaveTextContent('0 de 5');
    for (const index of [1, 2, 3, 4]) await user.click(page(dialog, `Página ${index}`));
    expect(counter(dialog)).toHaveTextContent('4 de 5');
    expect(page(dialog, 'Página 6')).toBeEnabled();

    await user.click(page(dialog, 'Página 5'));
    expect(counter(dialog)).toHaveTextContent('5 de 5');
    expect(dialog).toHaveTextContent('Limite atingido: desmarque uma fanpage para escolher outra.');
    for (const name of ['Página 6', 'Página 7']) {
      expect(page(dialog, name)).toBeDisabled();
      expect(page(dialog, name)).toHaveAccessibleDescription('Limite de 5 fanpages atingido.');
    }
    // as marcadas continuam podendo ser desmarcadas
    expect(page(dialog, 'Página 2')).toBeEnabled();
    await user.click(page(dialog, 'Página 2'));
    expect(counter(dialog)).toHaveTextContent('4 de 5');
    expect(page(dialog, 'Página 7')).toBeEnabled();
  });

  it('salva a lista COMPLETA com PUT e atualiza o bloco', async () => {
    const user = setupUser();
    listPages();
    const { state } = await openConnections();
    const calls = capture('put', PAGES_PATH, () =>
      HttpResponse.json(savedConnection(state, ['Clínica Aurora', 'Aurora Kids'])),
    );
    const dialog = await openPagesDialog(user);
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' }));
    await user.click(page(dialog, 'Aurora Estética'));
    expect(counter(dialog)).toHaveTextContent('2 de 5');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar fanpages' }));
    expect(await screen.findByText('Fanpages salvas')).toBeInTheDocument();
    expect(screen.getByText('2 fanpages no bloco Clínica Aurora.')).toBeInTheDocument();
    // a lista completa, na ordem em que o Facebook lista as Páginas
    expect(calls).toEqual([{ body: { pageIds: ['100200300', '100200302'] }, csrf: CSRF, url: `/api/v1${PAGES_PATH}` }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const facebook = networkRow(BLOCK_AURORA.name, 'Facebook');
    expect(await within(facebook).findByRole('switch', { name: 'Usar Aurora Kids como destino' })).toBeChecked();
    expect(within(facebook).queryByRole('switch', { name: 'Usar Aurora Estética como destino' })).not.toBeInTheDocument();
    expect(facebook).toHaveTextContent('Fanpages: 2 de 5');
  });

  it('salvar sem mudar nada só fecha; cancelar descarta a escolha', async () => {
    const user = setupUser();
    listPages();
    const calls = capture('put', PAGES_PATH, () => HttpResponse.json(connectionFixture('FACEBOOK', { profiles: fanpagesFixture() })));
    await openConnections();
    let dialog = await openPagesDialog(user);
    await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' });
    await user.click(within(dialog).getByRole('button', { name: 'Salvar fanpages' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    dialog = await openPagesDialog(user);
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);

    // reabrir relê a lista do Facebook: a escolha descartada não fica guardada
    dialog = await openPagesDialog(user);
    expect(await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' })).not.toBeChecked();
    expect(counter(dialog)).toHaveTextContent('2 de 5');
  });

  it('TOO_MANY_PAGES: avisa o limite e mantém o diálogo aberto', async () => {
    const user = setupUser();
    listPages();
    capture('put', PAGES_PATH, () => apiError(422, 'TOO_MANY_PAGES', 'Limite de fanpages excedido.', { meta: { max: 5 } }));
    await openConnections();
    const dialog = await openPagesDialog(user);
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' }));
    await user.click(within(dialog).getByRole('button', { name: 'Salvar fanpages' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Escolha no máximo 5 fanpages: desmarque alguma e salve de novo.',
    );
    expect(screen.queryByText('Fanpages salvas')).not.toBeInTheDocument();
    expect(page(dialog, 'Aurora Kids')).toBeChecked();
  });

  it('PAGE_IN_ANOTHER_BLOCK: mostra quais fanpages são de outro bloco, desmarca-as e relê a lista', async () => {
    const user = setupUser();
    const pages = listPages();
    capture('put', PAGES_PATH, () => {
      // outra pessoa levou a "Aurora Kids" para o bloco Loja Centro enquanto o diálogo estava aberto
      pages.items = pages.items.map((item) =>
        item.externalId === '100200302' ? { ...item, inOtherBlock: { ...BLOCK_CENTRO } } : item,
      );
      return apiError(409, 'PAGE_IN_ANOTHER_BLOCK', 'Uma fanpage já pertence a outro bloco.', {
        meta: { pages: [{ externalId: '100200302', name: 'Aurora Kids', block: { ...BLOCK_CENTRO } }] },
      });
    });
    await openConnections();
    const dialog = await openPagesDialog(user);
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' }));
    expect(counter(dialog)).toHaveTextContent('3 de 5');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar fanpages' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Fanpage em outro bloco');
    expect(alert).toHaveTextContent('Nada foi salvo: Aurora Kids (bloco Loja Centro) já pertence a outro bloco.');
    // a fanpage em conflito sai da escolha e passa a aparecer como de outro bloco
    await waitFor(() => expect(page(dialog, 'Aurora Kids')).toBeDisabled());
    expect(page(dialog, 'Aurora Kids')).not.toBeChecked();
    expect(counter(dialog)).toHaveTextContent('2 de 5');
    expect(page(dialog, 'Clínica Aurora')).toBeChecked();
  });

  it('CONNECTION_EXPIRED ao listar: pede para reconectar o Facebook e leva ao login oficial', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    server.use(
      http.get(`*${API}${PAGES_PATH}`, () =>
        apiError(409, 'CONNECTION_EXPIRED', 'O acesso da conta do Facebook venceu.'),
      ),
    );
    const reconnects = capture('post', `/connections/${connectionId('FACEBOOK')}/reconnect`, () =>
      HttpResponse.json({ authorizeUrl: 'https://www.facebook.com/v27.0/dialog/oauth?state=fb' }),
    );
    await openConnections();
    const dialog = await openPagesDialog(user);
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Reconecte o Facebook para alterar as fanpages');
    expect(alert).toHaveTextContent('As fanpages já escolhidas continuam publicando.');
    expect(within(dialog).queryByRole('button', { name: 'Salvar fanpages' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
    const reconnect = within(alert).getByRole('button', { name: 'Reconectar o Facebook' });
    await user.click(reconnect);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://www.facebook.com/v27.0/dialog/oauth?state=fb'));
    expect(reconnects).toHaveLength(1);
    // Enquanto o navegador sai, o botão espera; se a página reaparece (voltar do login), ele volta a funcionar.
    expect(reconnect).toHaveAttribute('aria-busy', 'true');
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(reconnect).not.toHaveAttribute('aria-busy');
  });

  it('CONNECTION_EXPIRED ao salvar: mesma orientação, sem perder a escolha', async () => {
    const user = setupUser();
    listPages();
    capture('put', PAGES_PATH, () => apiError(409, 'CONNECTION_EXPIRED', 'O acesso da conta do Facebook venceu.'));
    await openConnections();
    const dialog = await openPagesDialog(user);
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' }));
    await user.click(within(dialog).getByRole('button', { name: 'Salvar fanpages' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Reconecte o Facebook para alterar as fanpages');
    expect(within(alert).getByRole('button', { name: 'Reconectar o Facebook' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Salvar fanpages' })).not.toBeInTheDocument();
    expect(page(dialog, 'Aurora Kids')).toBeChecked();
  });

  it('conta sem nenhuma fanpage: explica o que fazer', async () => {
    const user = setupUser();
    listPages([]);
    await openConnections();
    const dialog = await openPagesDialog(user);
    expect(await within(dialog).findByRole('heading', { level: 3, name: 'Nenhuma fanpage encontrada' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('A conta Marina Duarte não administra nenhuma Página do Facebook');
    expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('falha ao listar: mostra o motivo e deixa tentar de novo', async () => {
    const user = setupUser();
    let fail = true;
    server.use(
      http.get(`*${API}${PAGES_PATH}`, () =>
        fail ? apiError(502, 'PROVIDER_ERROR', 'O Facebook não respondeu.') : HttpResponse.json(facebookPagesFixture(pagesFixture())),
      ),
    );
    await openConnections();
    const dialog = await openPagesDialog(user);
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar as fanpages');
    expect(alert).toHaveTextContent('O Facebook não respondeu.');
    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' })).toBeInTheDocument();
  });

  it('Esc fecha o diálogo e o foco volta para "Escolher fanpages"', async () => {
    const user = setupUser();
    listPages();
    await openConnections();
    const dialog = await openPagesDialog(user);
    await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Escolher fanpages do bloco Clínica Aurora' })).toHaveFocus(),
    );
  });
});

describe('PAGE_IN_ANOTHER_BLOCK — leitura de meta.pages pelo pageConflictSchema do contrato', () => {
  it('lê os itens do contrato: fanpage, nome e bloco dono (ou null quando o bloco não é informado)', () => {
    const conflicts = parseConflictingPages({
      pages: [
        { externalId: '100200302', name: 'Aurora Kids', block: { ...BLOCK_CENTRO } },
        { externalId: '100200309', name: 'Aurora Pet', block: null },
      ],
    });
    expect(conflicts).toEqual([
      { externalId: '100200302', name: 'Aurora Kids', block: { ...BLOCK_CENTRO } },
      { externalId: '100200309', name: 'Aurora Pet', block: null },
    ]);
    expect(describeConflicts(conflicts)).toEqual(['Aurora Kids (bloco Loja Centro)', 'Aurora Pet']);
  });

  it('não aceita formatos fora do contrato: a lista inteira é descartada', () => {
    expect(parseConflictingPages(undefined)).toEqual([]);
    expect(parseConflictingPages({})).toEqual([]);
    expect(parseConflictingPages({ pages: 'x' })).toEqual([]);
    expect(parseConflictingPages({ pages: ['100200302'] })).toEqual([]);
    expect(parseConflictingPages({ pages: [{ externalId: '1', name: 'A', blockName: 'Bloco 1' }] })).toEqual([]);
    expect(parseConflictingPages({ pages: [{ id: '2', name: 'B', block: null }] })).toEqual([]);
    expect(parseConflictingPages({ pages: [{ externalId: '3', name: 'C', block: { name: 'Sem id' } }] })).toEqual([]);
  });
});

describe('TOO_MANY_PAGES — limite em meta.max', () => {
  it('usa o limite que a API informou; sem ele, o da lista aberta', () => {
    expect(limitFromError({ max: 3 }, 5)).toBe(3);
    expect(limitFromError(undefined, 5)).toBe(5);
    expect(limitFromError({ max: '3' }, 5)).toBe(5);
    expect(limitFromError({ max: 0 }, 5)).toBe(5);
  });
});
