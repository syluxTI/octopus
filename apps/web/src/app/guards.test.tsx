import { WORKSPACE_HEADER } from '@octopus/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '@/lib/api';
import * as env from '@/lib/env';
import { getSelectedWorkspaceId, setSelectedWorkspaceId } from '@/lib/workspace';
import { accountFixture, sessionFixture, workspacesFixture, WS_OTHER } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import { loginPathWithNext, safeNextPath } from './paths';

const where = (app: ReturnType<typeof renderApp>) => `${app.router.state.location.pathname}${app.router.state.location.search}`;

function adminHandlers() {
  server.use(
    http.get(`*${API}/workspaces`, () => HttpResponse.json(workspacesFixture)),
    http.get(`*${API}/me`, () => HttpResponse.json(accountFixture())),
  );
}

afterEach(() => vi.restoreAllMocks());

describe('caminhos', () => {
  it('loginPathWithNext guarda o destino, menos o início e o próprio login', () => {
    expect(loginPathWithNext('/publicar', '?bloco=1')).toBe('/login?next=%2Fpublicar%3Fbloco%3D1');
    expect(loginPathWithNext('/dashboard')).toBe('/login');
    expect(loginPathWithNext('/')).toBe('/login');
    expect(loginPathWithNext('/login', '?next=/x')).toBe('/login');
  });

  it('safeNextPath só aceita caminhos internos', () => {
    expect(safeNextPath('/biblioteca?pagina=2')).toBe('/biblioteca?pagina=2');
    for (const unsafe of [null, undefined, '', 'https://site.com', '//site.com', '/\\site.com', 'biblioteca', '/login', '/login?next=/x']) {
      expect(safeNextPath(unsafe)).toBe('/dashboard');
    }
  });
});

describe('guarda de sessão', () => {
  it('sem sessão: leva ao login guardando a tela pedida', async () => {
    const app = renderApp({ route: '/biblioteca?pagina=2' });
    expect(screen.getByRole('status', { name: 'Carregando o Octopus' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(where(app)).toBe('/login?next=%2Fbiblioteca%3Fpagina%3D2');
  });

  it('sem sessão na raiz: login sem destino', async () => {
    const app = renderApp({ route: '/' });
    await screen.findByRole('heading', { name: 'Entrar' });
    expect(where(app)).toBe('/login');
  });

  it('com sessão: a raiz abre o Dashboard dentro da casca', async () => {
    adminHandlers();
    server.use(http.get(`*${API}/auth/session`, () => HttpResponse.json(sessionFixture('ADMIN'))));
    const app = renderApp({ route: '/' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(where(app)).toBe('/dashboard');
    expect(screen.getByRole('navigation', { name: 'Abas do sistema' })).toBeInTheDocument();
  });

  it('senha definida pelo administrador: nenhuma tela abre antes da troca', async () => {
    const app = renderApp({ route: '/publicar', session: sessionFixture('CLIENT', { mustChangePassword: true }) });
    expect(await screen.findByRole('heading', { name: 'Crie a sua senha' })).toBeInTheDocument();
    expect(where(app)).toBe('/trocar-senha');
    expect(screen.queryByRole('navigation', { name: 'Abas do sistema' })).not.toBeInTheDocument();
  });

  it('senha já trocada: /trocar-senha não abre mais', async () => {
    const app = renderApp({ route: '/trocar-senha', session: 'CLIENT' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(where(app)).toBe('/dashboard');
  });

  it('falha ao consultar a sessão: avisa e deixa tentar de novo', async () => {
    let calls = 0;
    server.use(
      http.get(`*${API}/auth/session`, () => {
        calls += 1;
        return calls === 1 ? apiError(503, 'SERVICE_UNAVAILABLE', 'Fora do ar.') : HttpResponse.json(sessionFixture('CLIENT'));
      }),
    );
    renderApp({ route: '/dashboard' });
    expect(await screen.findByRole('heading', { name: 'Não foi possível verificar sua sessão' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
  });

  it('401 em qualquer chamada: limpa os dados locais e leva ao login guardando a tela', async () => {
    server.use(http.get(`*${API}/me`, () => apiError(401, 'UNAUTHENTICATED', 'Sessão expirada.')));
    const app = renderApp({ route: '/configuracoes', session: 'CLIENT' });
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(where(app)).toBe('/login?next=%2Fconfiguracoes');
    expect(app.queryClient.getQueryData(['session'])).toBeNull();
    expect(app.queryClient.getQueryData(['me', 'account'])).toBeUndefined();
  });

  it('PASSWORD_CHANGE_REQUIRED em qualquer chamada: relê a sessão e leva à troca de senha', async () => {
    server.use(
      http.get(`*${API}/auth/session`, () => HttpResponse.json(sessionFixture('CLIENT', { mustChangePassword: true }))),
      http.get(`*${API}/me`, () => apiError(403, 'PASSWORD_CHANGE_REQUIRED', 'Troque a senha para continuar.')),
    );
    const app = renderApp({ route: '/configuracoes', session: 'CLIENT' });
    expect(await screen.findByRole('heading', { name: 'Crie a sua senha' })).toBeInTheDocument();
    expect(where(app)).toBe('/trocar-senha');
  });

  it('endereço que não existe mostra a página de não encontrado', async () => {
    renderApp({ route: '/nao-existe', session: 'CLIENT' });
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ir para o início' })).toHaveAttribute('href', '/dashboard');
  });
});

describe('guarda de ADMIN', () => {
  it('CLIENT não entra em Usuários nem em Áreas: volta para as próprias Configurações', async () => {
    const requested: string[] = [];
    server.use(
      http.get(`*${API}/me`, () => HttpResponse.json(accountFixture({ role: 'CLIENT' }))),
      http.get(`*${API}/users`, () => {
        requested.push('users');
        return apiError(403, 'FORBIDDEN', 'Sem permissão.');
      }),
      http.get(`*${API}/workspaces`, () => {
        requested.push('workspaces');
        return apiError(403, 'FORBIDDEN', 'Sem permissão.');
      }),
    );
    for (const route of ['/configuracoes/usuarios', '/configuracoes/areas']) {
      const app = renderApp({ route, session: 'CLIENT' });
      expect(await screen.findByRole('heading', { level: 2, name: 'Minha conta' })).toBeInTheDocument();
      expect(where(app)).toBe('/configuracoes');
      app.unmount();
    }
    expect(requested).toEqual([]);
  });

  it('ADMIN entra em Usuários', async () => {
    adminHandlers();
    server.use(http.get(`*${API}/users`, () => HttpResponse.json({ items: [], page: 1, pageSize: 20, total: 0, totalPages: 1 })));
    const app = renderApp({ route: '/configuracoes/usuarios', session: 'ADMIN' });
    expect(await screen.findByRole('heading', { level: 2, name: 'Usuários' })).toBeInTheDocument();
    expect(where(app)).toBe('/configuracoes/usuarios');
  });
});

describe('vitrine /design-system', () => {
  it('em desenvolvimento abre sem login', async () => {
    renderApp({ route: '/design-system' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Design system' }, { timeout: 5000 })).toBeInTheDocument();
  });

  describe('no pacote de produção', () => {
    it('sem sessão pede login e guarda o destino', async () => {
      vi.spyOn(env, 'isDevelopment').mockReturnValue(false);
      const app = renderApp({ route: '/design-system' });
      await screen.findByRole('heading', { name: 'Entrar' });
      expect(where(app)).toBe('/login?next=%2Fdesign-system');
    });

    it('CLIENT é levado ao início', async () => {
      vi.spyOn(env, 'isDevelopment').mockReturnValue(false);
      const app = renderApp({ route: '/design-system', session: 'CLIENT' });
      expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
      expect(where(app)).toBe('/dashboard');
    });

    it('ADMIN abre a vitrine', async () => {
      vi.spyOn(env, 'isDevelopment').mockReturnValue(false);
      renderApp({ route: '/design-system', session: 'ADMIN' });
      expect(await screen.findByRole('heading', { level: 1, name: 'Design system' }, { timeout: 5000 })).toBeInTheDocument();
    });

    it('com troca de senha pendente vai para a troca', async () => {
      vi.spyOn(env, 'isDevelopment').mockReturnValue(false);
      const app = renderApp({ route: '/design-system', session: sessionFixture('ADMIN', { mustChangePassword: true }) });
      await screen.findByRole('heading', { name: 'Crie a sua senha' });
      expect(where(app)).toBe('/trocar-senha');
    });
  });
});

describe('sessão e área de trabalho escolhida', () => {
  it('guarda o CSRF da sessão para as próximas gravações', async () => {
    let csrf: string | null = null;
    server.use(
      http.get(`*${API}/auth/session`, () => HttpResponse.json(sessionFixture('CLIENT'))),
      http.post(`*${API}/qualquer`, ({ request }) => {
        csrf = request.headers.get('x-csrf-token');
        return HttpResponse.json({});
      }),
    );
    renderApp({ route: '/dashboard' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    await apiFetch('/qualquer', { method: 'POST' });
    expect(csrf).toBe(sessionFixture().csrfToken);
  });

  it('se a área escolhida deixou de existir, volta para a própria área em vez de travar', async () => {
    adminHandlers();
    const seen: (string | null)[] = [];
    server.use(
      http.get(`*${API}/auth/session`, ({ request }) => {
        const header = request.headers.get(WORKSPACE_HEADER);
        seen.push(header);
        return header ? apiError(404, 'NOT_FOUND', 'Área não encontrada.') : HttpResponse.json(sessionFixture('ADMIN'));
      }),
    );
    setSelectedWorkspaceId(WS_OTHER.id);
    renderApp({ route: '/dashboard' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(seen).toEqual([WS_OTHER.id, null]);
    expect(getSelectedWorkspaceId()).toBeNull();
  });

  it('CLIENT nunca fica com uma área escolhida por outra pessoa neste navegador', async () => {
    server.use(http.get(`*${API}/auth/session`, () => HttpResponse.json(sessionFixture('CLIENT'))));
    setSelectedWorkspaceId(WS_OTHER.id);
    renderApp({ route: '/dashboard' });
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    await waitFor(() => expect(getSelectedWorkspaceId()).toBeNull());
    expect(window.sessionStorage.getItem('octopus:workspace')).toBeNull();
  });
});
