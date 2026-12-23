import { CSRF_HEADER, WORKSPACE_HEADER } from '@octopus/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_AURORA, BLOCK_CENTRO, blockFixture, blockListFixture } from '@/features/connections/fixtures';
import { getDraftStore, resetDraftStores, SPARE_TEXT } from '@/features/publish/draft-store';
import { hasPendingDraft } from '@/features/publish/draft-guard';
import { getSelectedWorkspaceId, setSelectedWorkspaceId } from '@/lib/workspace';
import { FakeEventSource } from '@/test/fake-event-source';
import { accountFixture, commentSummaryFixture, configFixture, CSRF, sessionFixture, workspacesFixture, WS_HOME, WS_OTHER } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';

const setupUser = () => userEvent.setup({ pointerEventsCheck: 0 });
const where = (app: ReturnType<typeof renderApp>) => `${app.router.state.location.pathname}${app.router.state.location.search}`;

function adminHandlers() {
  server.use(
    http.get(`*${API}/workspaces`, () => HttpResponse.json(workspacesFixture)),
    http.get(`*${API}/me`, () => HttpResponse.json(accountFixture())),
  );
}

/**
 * GET /blocks por área de trabalho: a da própria pessoa (ClickLab) tem o bloco Clínica Aurora; a outra (Estúdio
 * Aurora), o bloco Loja Centro. A resposta da outra área pode demorar, para a tela ter tempo de mostrar o que não deve.
 */
function blocksByWorkspace(otherDelayMs = 0) {
  server.use(
    http.get(`*${API}/blocks`, async ({ request }) => {
      const other = request.headers.get(WORKSPACE_HEADER) === WS_OTHER.id;
      if (other && otherDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, otherDelayMs));
      return HttpResponse.json(blockListFixture([blockFixture(other ? BLOCK_CENTRO : BLOCK_AURORA)]));
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetDraftStores();
});

describe('casca autenticada', () => {
  it('mostra as abas na ordem do sistema (Comentários depois da Biblioteca), com a atual marcada', async () => {
    renderApp({ route: '/conexoes', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Conexões' });
    const nav = screen.getByRole('navigation', { name: 'Abas do sistema' });
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Dashboard',
      'Publicar',
      'Conexões',
      'Biblioteca',
      'Comentários',
      'Configurações',
    ]);
    expect(within(nav).getByRole('link', { name: 'Conexões' })).toHaveAttribute('aria-current', 'page');
    // no celular a mesma navegação vira barra rolável
    expect(nav).toHaveClass('scroll-pills');
    // cabeçalho de três zonas
    const header = screen.getByRole('banner');
    expect(header.querySelector('[data-zone="brand"]')).toContainElement(screen.getByRole('link', { name: 'Octopus: ir para o início' }));
    expect(header.querySelector('[data-zone="nav"]')).toContainElement(nav);
    expect(header.querySelector('[data-zone="utilities"]')).toContainElement(screen.getByRole('button', { name: 'Perfil de Rafael Monteiro' }));
  });

  // O conteúdo de cada aba é testado na pasta da funcionalidade; aqui, só que a rota abre a tela certa.
  it.each([
    ['/dashboard', 'Dashboard'],
    ['/biblioteca', 'Biblioteca'],
  ])('%s abre a tela da aba, com o título dela', async (route, title) => {
    renderApp({ route, session: 'CLIENT' });
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByRole('main')).toContainElement(screen.getByRole('heading', { level: 1, name: title }));
  });

  it('navega entre as abas pelo clique', async () => {
    const user = setupUser();
    const app = renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    await user.click(within(screen.getByRole('navigation', { name: 'Abas do sistema' })).getByRole('link', { name: 'Biblioteca' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Biblioteca' })).toBeInTheDocument();
    expect(where(app)).toBe('/biblioteca');
  });

  it('tem atalho para pular ao conteúdo', async () => {
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(screen.getByRole('link', { name: 'Pular para o conteúdo' })).toHaveAttribute('href', '#conteudo');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'conteudo');
  });

  it('o botão de menu abre a lista das abas e fecha ao escolher', async () => {
    const user = setupUser();
    const app = renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    await user.click(screen.getByRole('button', { name: 'Abrir menu' }));
    const drawer = await screen.findByRole('dialog', { name: 'Menu' });
    const menu = within(drawer).getByRole('navigation', { name: 'Menu principal' });
    expect(within(menu).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Dashboard',
      'Publicar',
      'Conexões',
      'Biblioteca',
      'Comentários',
      'Configurações',
      'Design system',
    ]);
    await user.click(within(menu).getByRole('link', { name: 'Publicar' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Publicar' })).toBeInTheDocument();
    expect(where(app)).toBe('/publicar');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('selo de comentários pendentes', () => {
  const pendingSummary = (count: number) =>
    server.use(
      http.get(`*${API}/comments/summary`, () =>
        HttpResponse.json(commentSummaryFixture({ byStatus: { NEW: count, SUGGESTED: 0, SENDING: 0, REPLIED: 0, IGNORED: 0, BLOCKED: 0, FAILED: 0 } })),
      ),
    );

  it('aparece na aba Comentários em qualquer tela, com o texto para leitores de tela', async () => {
    pendingSummary(5);
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    const tab = within(screen.getByRole('navigation', { name: 'Abas do sistema' })).getByRole('link', { name: 'Comentários' });
    await waitFor(() => expect(tab.querySelector('[data-part="nav-count"]')).toHaveTextContent('5'));
    expect(document.querySelector('[data-part="pending-comments"]')).toHaveTextContent('5 comentários pendentes');
    expect(tab).toHaveAttribute('href', '/comentarios');
  });

  it('acima de 99 mostra "99+" e também aparece no menu lateral', async () => {
    const user = setupUser();
    pendingSummary(140);
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    await waitFor(() => expect(document.querySelector('[data-part="nav-count"]')).toHaveTextContent('99+'));
    await user.click(screen.getByRole('button', { name: 'Abrir menu' }));
    const drawer = await screen.findByRole('dialog', { name: 'Menu' });
    expect(within(drawer).getByRole('link', { name: 'Comentários: 140 comentários pendentes' })).toBeInTheDocument();
  });

  it('sem pendentes (ou se a contagem falhar) não há selo', async () => {
    server.use(http.get(`*${API}/comments/summary`, () => apiError(500, 'INTERNAL_ERROR', 'Fora do ar.')));
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(document.querySelector('[data-part="nav-count"]')).not.toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Abas do sistema' })).getByRole('link', { name: 'Comentários' })).toBeInTheDocument();
  });
});

describe('aviso de simulação', () => {
  it('fica fixo e discreto quando GET /config devolve simulation: true', async () => {
    server.use(http.get(`*${API}/config`, () => HttpResponse.json(configFixture({ simulation: true }))));
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    const notice = await screen.findByText('Modo de simulação.');
    expect(notice.closest('[role="status"]')).toHaveTextContent('Modo de simulação. Nada é publicado nas redes de verdade.');
    expect(notice.closest('.fixed')).toBeInTheDocument();
  });

  it('não aparece com a simulação desligada', async () => {
    let asked = false;
    server.use(
      http.get(`*${API}/config`, () => {
        asked = true;
        return HttpResponse.json(configFixture({ simulation: false }));
      }),
    );
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    await waitFor(() => expect(asked).toBe(true));
    expect(screen.queryByText('Modo de simulação.')).not.toBeInTheDocument();
  });
});

describe('seletor de área de trabalho', () => {
  it('CLIENT não vê o seletor nem consulta as áreas', async () => {
    let asked = false;
    server.use(
      http.get(`*${API}/workspaces`, () => {
        asked = true;
        return apiError(403, 'FORBIDDEN', 'Sem permissão.');
      }),
    );
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(screen.queryByRole('combobox', { name: 'Área de trabalho' })).not.toBeInTheDocument();
    expect(asked).toBe(false);
  });

  it('ADMIN troca de área: a escolha fica na sessão do navegador e segue no cabeçalho das requisições', async () => {
    const user = setupUser();
    adminHandlers();
    const sessionHeaders: (string | null)[] = [];
    const laterHeaders: (string | null)[] = [];
    server.use(
      http.get(`*${API}/auth/session`, ({ request }) => {
        const header = request.headers.get(WORKSPACE_HEADER);
        sessionHeaders.push(header);
        return HttpResponse.json(sessionFixture('ADMIN', header === WS_OTHER.id ? { activeWorkspace: WS_OTHER } : {}));
      }),
      http.get(`*${API}/me`, ({ request }) => {
        laterHeaders.push(request.headers.get(WORKSPACE_HEADER));
        return HttpResponse.json(accountFixture());
      }),
    );
    const app = renderApp({ route: '/dashboard', session: 'ADMIN' });
    const selector = await screen.findByRole('combobox', { name: 'Área de trabalho' });
    await waitFor(() => expect(selector).toHaveTextContent('ClickLab'));

    await user.click(selector);
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['ClickLab', 'Estúdio Aurora']);
    await user.click(screen.getByRole('option', { name: 'Estúdio Aurora' }));

    await waitFor(() => expect(selector).toHaveTextContent('Estúdio Aurora'));
    expect(sessionHeaders).toEqual([WS_OTHER.id]);
    expect(getSelectedWorkspaceId()).toBe(WS_OTHER.id);
    expect(window.sessionStorage.getItem('octopus:workspace')).toBe(WS_OTHER.id);
    expect(await screen.findByText('Área de trabalho: Estúdio Aurora')).toBeInTheDocument();

    // as próximas requisições operam na área escolhida
    await user.click(within(screen.getByRole('navigation', { name: 'Abas do sistema' })).getByRole('link', { name: 'Configurações' }));
    await screen.findByRole('heading', { level: 2, name: 'Minha conta' });
    await waitFor(() => expect(laterHeaders.at(-1)).toBe(WS_OTHER.id));

    // voltar para a própria área dispensa o cabeçalho
    await user.click(screen.getByRole('combobox', { name: 'Área de trabalho' }));
    await user.click(await screen.findByRole('option', { name: 'ClickLab' }));
    await waitFor(() => expect(getSelectedWorkspaceId()).toBeNull());
    expect(sessionHeaders).toEqual([WS_OTHER.id, null]);
    expect(app.queryClient.getQueryData<{ activeWorkspace: { id: string } }>(['session'])?.activeWorkspace.id).toBe(WS_HOME.id);
  });

  it('ao trocar de área, os dados da área anterior saem da tela (os de conta e usuários ficam)', async () => {
    const user = setupUser();
    adminHandlers();
    server.use(
      http.get(`*${API}/auth/session`, () => HttpResponse.json(sessionFixture('ADMIN', { activeWorkspace: WS_OTHER }))),
    );
    const app = renderApp({ route: '/dashboard', session: 'ADMIN' });
    app.queryClient.setQueryData(['publications', 'list', {}], { items: ['da área antiga'] });
    app.queryClient.setQueryData(['dashboard', 'summary', {}], { views: 1 });
    app.queryClient.setQueryData(['users', 'list', {}], { items: [] });
    await user.click(await screen.findByRole('combobox', { name: 'Área de trabalho' }));
    await user.click(await screen.findByRole('option', { name: 'Estúdio Aurora' }));
    await waitFor(() => expect(getSelectedWorkspaceId()).toBe(WS_OTHER.id));
    await waitFor(() => expect(app.queryClient.getQueryData(['publications', 'list', {}])).toBeUndefined());
    expect(app.queryClient.getQueryData(['dashboard', 'summary', {}])).toBeUndefined();
    expect(app.queryClient.getQueryData(['users', 'list', {}])).toEqual({ items: [] });
  });

  it('com uma tela aberta, trocar de área remonta a tela: nada da área anterior aparece sob o nome da nova', async () => {
    const user = setupUser();
    adminHandlers();
    blocksByWorkspace(80);
    server.use(
      http.get(`*${API}/auth/session`, ({ request }) =>
        HttpResponse.json(
          sessionFixture('ADMIN', request.headers.get(WORKSPACE_HEADER) === WS_OTHER.id ? { activeWorkspace: WS_OTHER } : {}),
        ),
      ),
    );
    renderApp({ route: '/conexoes', session: 'ADMIN' });
    await screen.findByRole('region', { name: BLOCK_AURORA.name }, { timeout: 3000 });
    const selector = screen.getByRole('combobox', { name: 'Área de trabalho' });
    const main = screen.getByRole('main');

    // Vigia cada mudança da página: em nenhum momento o nome da área nova convive com um bloco da anterior.
    let leaked = false;
    const watcher = new MutationObserver(() => {
      if (selector.textContent.includes(WS_OTHER.name) && main.textContent.includes(BLOCK_AURORA.name)) leaked = true;
    });
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });

    await user.click(selector);
    await user.click(await screen.findByRole('option', { name: WS_OTHER.name }));
    await waitFor(() => expect(selector).toHaveTextContent(WS_OTHER.name));
    // A resposta da área nova ainda nem chegou: a tela já não mostra a anterior.
    expect(screen.queryByRole('region', { name: BLOCK_AURORA.name })).not.toBeInTheDocument();
    expect(await screen.findByRole('region', { name: BLOCK_CENTRO.name })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: BLOCK_AURORA.name })).not.toBeInTheDocument();
    watcher.disconnect();
    expect(leaked).toBe(false);
  });

  it('a área escolhida deixou de valer: a sessão volta para a própria área e a tela aberta não fica com os dados da outra', async () => {
    adminHandlers();
    blocksByWorkspace();
    setSelectedWorkspaceId(WS_OTHER.id);
    const sessionHeaders: (string | null)[] = [];
    server.use(
      http.get(`*${API}/auth/session`, ({ request }) => {
        const header = request.headers.get(WORKSPACE_HEADER);
        sessionHeaders.push(header);
        return header ? apiError(404, 'NOT_FOUND', 'Área de trabalho não encontrada.') : HttpResponse.json(sessionFixture('ADMIN'));
      }),
    );
    const app = renderApp({ route: '/conexoes', session: sessionFixture('ADMIN', { activeWorkspace: WS_OTHER }) });
    await screen.findByRole('region', { name: BLOCK_CENTRO.name }, { timeout: 3000 });

    // A sessão é relida (como ao voltar o foco para a janela) e a área escolhida não existe mais.
    await act(() => app.queryClient.invalidateQueries({ queryKey: ['session'] }));

    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Área de trabalho' })).toHaveTextContent(WS_HOME.name));
    expect(sessionHeaders).toEqual([WS_OTHER.id, null]);
    expect(getSelectedWorkspaceId()).toBeNull();
    expect(screen.queryByRole('region', { name: BLOCK_CENTRO.name })).not.toBeInTheDocument();
    expect(await screen.findByRole('region', { name: BLOCK_AURORA.name })).toBeInTheDocument();
  });

  it('uma releitura da sessão que saiu antes da troca não traz a área anterior de volta', async () => {
    const user = setupUser();
    adminHandlers();
    const held: (() => void)[] = [];
    server.use(
      http.get(`*${API}/auth/session`, async ({ request }) => {
        const other = request.headers.get(WORKSPACE_HEADER) === WS_OTHER.id;
        // A releitura (ainda sem a área nova) demora; a leitura da troca responde na hora.
        if (!other) await new Promise<void>((resolve) => held.push(resolve));
        return HttpResponse.json(sessionFixture('ADMIN', other ? { activeWorkspace: WS_OTHER } : {}));
      }),
    );
    const app = renderApp({ route: '/configuracoes', session: 'ADMIN' });
    const selector = await screen.findByRole('combobox', { name: 'Área de trabalho' });
    void app.queryClient.invalidateQueries({ queryKey: ['session'] });
    await waitFor(() => expect(held).toHaveLength(1));

    await user.click(selector);
    await user.click(await screen.findByRole('option', { name: WS_OTHER.name }));
    await waitFor(() => expect(selector).toHaveTextContent(WS_OTHER.name));

    held.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(selector).toHaveTextContent(WS_OTHER.name);
    expect(getSelectedWorkspaceId()).toBe(WS_OTHER.id);
    expect(app.queryClient.getQueryData<{ activeWorkspace: { id: string } }>(['session'])?.activeWorkspace.id).toBe(WS_OTHER.id);
  });

  it('se a API recusar a área, a escolha anterior volta e o motivo aparece', async () => {
    const user = setupUser();
    adminHandlers();
    server.use(http.get(`*${API}/auth/session`, () => apiError(404, 'NOT_FOUND', 'Área de trabalho não encontrada.')));
    renderApp({ route: '/dashboard', session: 'ADMIN' });
    const selector = await screen.findByRole('combobox', { name: 'Área de trabalho' });
    await user.click(selector);
    await user.click(await screen.findByRole('option', { name: 'Estúdio Aurora' }));
    expect(await screen.findByText('Não foi possível trocar de área')).toBeInTheDocument();
    expect(screen.getByText('Área de trabalho não encontrada.')).toBeInTheDocument();
    expect(getSelectedWorkspaceId()).toBeNull();
    expect(selector).toHaveTextContent('ClickLab');
  });

  it('marca as áreas inativas na lista', async () => {
    const user = setupUser();
    server.use(
      http.get(`*${API}/workspaces`, () =>
        HttpResponse.json({ items: [workspacesFixture.items[0], { ...workspacesFixture.items[1], active: false }] }),
      ),
    );
    renderApp({ route: '/dashboard', session: 'ADMIN' });
    await user.click(await screen.findByRole('combobox', { name: 'Área de trabalho' }));
    expect(await screen.findByRole('option', { name: 'Estúdio Aurora (inativa)' })).toBeInTheDocument();
  });
});

describe('menu do perfil', () => {
  it('mostra quem está logado e leva a Minha conta', async () => {
    const user = setupUser();
    server.use(http.get(`*${API}/me`, () => HttpResponse.json(accountFixture({ role: 'CLIENT', name: 'Rafael Monteiro' }))));
    const app = renderApp({ route: '/dashboard', session: 'CLIENT' });
    await user.click(await screen.findByRole('button', { name: 'Perfil de Rafael Monteiro' }));
    const menu = await screen.findByRole('menu');
    expect(menu).toHaveTextContent('Rafael Monteiro');
    expect(menu).toHaveTextContent('rafael@exemplo.com.br');
    expect(menu).toHaveTextContent('Cliente');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Minha conta', 'Design system', 'Sair']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Minha conta' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Configurações' })).toBeInTheDocument();
    expect(where(app)).toBe('/configuracoes');
  });

  it('Sair encerra a sessão no servidor (com CSRF), limpa os dados locais e leva ao login sem destino', async () => {
    const user = setupUser();
    let csrf: string | null = null;
    server.use(
      http.post(`*${API}/auth/logout`, ({ request }) => {
        csrf = request.headers.get(CSRF_HEADER);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const app = renderApp({ route: '/biblioteca', session: 'CLIENT' });
    app.queryClient.setQueryData(['publications', 'list', {}], { items: ['privado'] });
    await user.click(await screen.findByRole('button', { name: 'Perfil de Rafael Monteiro' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sair' }));
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(csrf).toBe(CSRF);
    expect(where(app)).toBe('/login');
    expect(app.queryClient.getQueryData(['session'])).toBeNull();
    expect(app.queryClient.getQueryData(['publications', 'list', {}])).toBeUndefined();
  });

  it('Sair descarta o rascunho de Publicar e interrompe os envios (nada fica na memória para quem entrar depois)', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/auth/logout`, () => new HttpResponse(null, { status: 204 })));
    const app = renderApp({ route: '/dashboard', session: 'CLIENT' });
    const scope = `${sessionFixture('CLIENT').user.id}:${WS_HOME.id}`;
    const draft = getDraftStore(scope);
    draft.setBaseText(SPARE_TEXT, 'Texto de quem estava usando o navegador');
    const dispose = vi.spyOn(draft, 'dispose');
    expect(hasPendingDraft()).toBe(true);

    await user.click(await screen.findByRole('button', { name: 'Perfil de Rafael Monteiro' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sair' }));
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();

    expect(dispose).toHaveBeenCalled();
    expect(hasPendingDraft()).toBe(false);
    // A mesma pessoa (ou outra) entrando de novo começa de um rascunho vazio.
    expect(getDraftStore(scope)).not.toBe(draft);
    expect(getDraftStore(scope).getState().spareText.baseText).toBe('');
    expect(app.queryClient.getQueryData(['session'])).toBeNull();
  });

  it('sessão que expira (401 em qualquer rota) também descarta o rascunho', async () => {
    server.use(http.get(`*${API}/me`, () => apiError(401, 'UNAUTHENTICATED', 'Sessão expirada.')));
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    getDraftStore(`${sessionFixture('CLIENT').user.id}:${WS_HOME.id}`).setBaseText(SPARE_TEXT, 'Rascunho em andamento');
    expect(hasPendingDraft()).toBe(true);

    await userEvent.setup({ pointerEventsCheck: 0 }).click(
      within(screen.getByRole('navigation', { name: 'Abas do sistema' })).getByRole('link', { name: 'Configurações' }),
    );

    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(hasPendingDraft()).toBe(false);
  });

  it('Sair funciona mesmo com o servidor fora do ar', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/auth/logout`, () => HttpResponse.error()));
    renderApp({ route: '/dashboard', session: 'CLIENT' });
    await user.click(await screen.findByRole('button', { name: 'Perfil de Rafael Monteiro' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sair' }));
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
  });
});

describe('tempo real na casca', () => {
  it('abre uma conexão com GET /stream enquanto há sessão e fecha ao sair da casca', async () => {
    FakeEventSource.reset();
    vi.stubGlobal('EventSource', FakeEventSource);
    const app = renderApp({ route: '/dashboard', session: 'CLIENT' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.last().url).toBe('/api/v1/stream');
    app.unmount();
    expect(FakeEventSource.last().closed).toBe(true);
  });

  it('na tela de login não há conexão', async () => {
    FakeEventSource.reset();
    vi.stubGlobal('EventSource', FakeEventSource);
    renderApp({ route: '/login' });
    await screen.findByRole('heading', { name: 'Entrar' });
    expect(FakeEventSource.instances).toHaveLength(0);
  });
});
