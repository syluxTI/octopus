import { CSRF_HEADER } from '@octopus/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { getCsrfToken } from '@/lib/api';
import { getSelectedWorkspaceId, setSelectedWorkspaceId } from '@/lib/workspace';
import { CSRF, sessionFixture, WS_OTHER } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import { describeLoginError } from './login-errors';
import { ApiError } from '@/lib/api';

const setupUser = () => userEvent.setup({ pointerEventsCheck: 0 });
const where = (app: ReturnType<typeof renderApp>) => `${app.router.state.location.pathname}${app.router.state.location.search}`;

const PASSWORD = 'Octopus#Local2026!';
const NEW_PASSWORD = 'Octopus#Local2026!x';

async function fillLogin(user: ReturnType<typeof setupUser>, email = 'marina@exemplo.com.br', password = PASSWORD) {
  await user.type(await screen.findByLabelText('E-mail'), email);
  await user.type(screen.getByLabelText('Senha'), password);
  await user.click(screen.getByRole('button', { name: 'Entrar' }));
}

function loginFails(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  let attempts = 0;
  server.use(
    http.post(`*${API}/auth/login`, () => {
      attempts += 1;
      return apiError(status, code, message, extra);
    }),
  );
  return { attempts: () => attempts };
}

describe('/login', () => {
  it('mostra a marca, o formulário e não promete recuperação de senha que não existe', async () => {
    renderApp({ route: '/login' });
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Octopus' })).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('Senha')).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByLabelText('Senha')).toHaveAttribute('type', 'password');
    expect(screen.getByText(/Peça ao administrador para definir uma nova/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /esqueci/i })).not.toBeInTheDocument();
  });

  it('valida com o schema do contrato antes de chamar a API', async () => {
    const user = setupUser();
    const { attempts } = loginFails(401, 'INVALID_CREDENTIALS', 'x');
    renderApp({ route: '/login' });
    await user.click(await screen.findByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('Informe o e-mail')).toBeInTheDocument();
    expect(screen.getByText('Informe a senha')).toBeInTheDocument();
    expect(screen.getByLabelText('E-mail')).toHaveAttribute('aria-invalid', 'true');

    await user.type(screen.getByLabelText('E-mail'), 'não-é-email');
    await user.type(screen.getByLabelText('Senha'), 'x');
    await user.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('E-mail inválido')).toBeInTheDocument();
    expect(attempts()).toBe(0);
  });

  it('entra, guarda o CSRF e abre o Dashboard', async () => {
    const user = setupUser();
    let body: unknown;
    let credentials: string | null = 'não chamado';
    server.use(
      http.post(`*${API}/auth/login`, async ({ request }) => {
        body = await request.json();
        credentials = request.headers.get(CSRF_HEADER);
        return HttpResponse.json(sessionFixture('CLIENT'));
      }),
    );
    const app = renderApp({ route: '/login' });
    await fillLogin(user, '  Rafael@Exemplo.com.br ');
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    // o e-mail vai normalizado, como o contrato define
    expect(body).toEqual({ email: 'rafael@exemplo.com.br', password: PASSWORD });
    expect(credentials).toBeNull();
    expect(getCsrfToken()).toBe(CSRF);
    expect(where(app)).toBe('/dashboard');
    expect(screen.getByRole('button', { name: 'Perfil de Rafael Monteiro' })).toBeInTheDocument();
  });

  it('depois de entrar volta para a tela que a pessoa tinha pedido', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/auth/login`, () => HttpResponse.json(sessionFixture('CLIENT'))));
    const app = renderApp({ route: '/biblioteca' });
    await screen.findByRole('heading', { name: 'Entrar' });
    expect(where(app)).toBe('/login?next=%2Fbiblioteca');
    await fillLogin(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'Biblioteca' })).toBeInTheDocument();
    expect(where(app)).toBe('/biblioteca');
  });

  it('ignora destino externo em ?next=', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/auth/login`, () => HttpResponse.json(sessionFixture('CLIENT'))));
    const app = renderApp({ route: '/login?next=//site-malicioso.example' });
    await fillLogin(user);
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(where(app)).toBe('/dashboard');
  });

  it('quem já está logado não vê o login', async () => {
    const app = renderApp({ route: '/login', session: 'CLIENT' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(where(app)).toBe('/dashboard');
  });

  it('uma área escolhida por quem usou o navegador antes não vale para o próximo login', async () => {
    const user = setupUser();
    let header: string | null = 'não chamado';
    server.use(
      http.post(`*${API}/auth/login`, ({ request }) => {
        header = request.headers.get('x-octopus-workspace');
        return HttpResponse.json(sessionFixture('ADMIN'));
      }),
      http.get(`*${API}/workspaces`, () => HttpResponse.json({ items: [] })),
    );
    setSelectedWorkspaceId(WS_OTHER.id);
    renderApp({ route: '/login' });
    await fillLogin(user);
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(header).toBeNull();
    expect(getSelectedWorkspaceId()).toBeNull();
  });

  describe('erros do contrato', () => {
    it('INVALID_CREDENTIALS: avisa sem dizer qual dos dois está errado e devolve o foco à senha', async () => {
      const user = setupUser();
      loginFails(401, 'INVALID_CREDENTIALS', 'Credenciais inválidas.');
      const app = renderApp({ route: '/login' });
      await fillLogin(user);
      expect(await screen.findByRole('alert')).toHaveTextContent('E-mail ou senha incorretos.');
      await waitFor(() => expect(screen.getByLabelText('Senha')).toHaveFocus());
      expect(screen.getByRole('button', { name: 'Entrar' })).toBeEnabled();
      expect(where(app)).toBe('/login');
      // o 401 do login não é "sessão expirada": nada de redirecionar
      expect(screen.getByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    });

    it('ACCOUNT_LOCKED: mostra a contagem de retryAfterSeconds e trava o botão', async () => {
      const user = setupUser();
      const { attempts } = loginFails(429, 'ACCOUNT_LOCKED', 'Muitas tentativas.', { retryAfterSeconds: 300 });
      renderApp({ route: '/login' });
      await fillLogin(user);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Muitas tentativas seguidas. Por segurança, o acesso ficou bloqueado por um tempo.');
      expect(alert).toHaveTextContent(/Tente de novo em (5:00|4:59)\./);
      const button = screen.getByRole('button', { name: 'Entrar' });
      expect(button).toBeDisabled();
      // a contagem anda
      await waitFor(() => expect(alert).toHaveTextContent(/Tente de novo em 4:5[789]\./), { timeout: 3500 });
      // Enter no campo também não envia enquanto durar o bloqueio
      await user.type(screen.getByLabelText('Senha'), '{Enter}');
      expect(attempts()).toBe(1);
    });

    it('ACCOUNT_LOCKED: quando o tempo termina, libera nova tentativa', async () => {
      const user = setupUser();
      loginFails(429, 'ACCOUNT_LOCKED', 'Muitas tentativas.', { retryAfterSeconds: 1 });
      renderApp({ route: '/login' });
      await fillLogin(user);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Tente de novo em 0:01.');
      await waitFor(() => expect(alert).toHaveTextContent('O bloqueio terminou. Você já pode tentar de novo.'), { timeout: 3000 });
      expect(screen.getByRole('button', { name: 'Entrar' })).toBeEnabled();
    });

    it('ACCOUNT_BLOCKED: orienta a falar com o administrador', async () => {
      const user = setupUser();
      loginFails(403, 'ACCOUNT_BLOCKED', 'Usuário bloqueado.');
      renderApp({ route: '/login' });
      await fillLogin(user);
      expect(await screen.findByRole('alert')).toHaveTextContent('Seu acesso está bloqueado. Fale com o administrador.');
      expect(screen.getByRole('button', { name: 'Entrar' })).toBeEnabled();
    });

    it('WORKSPACE_INACTIVE: avisa que a área está desativada', async () => {
      const user = setupUser();
      loginFails(403, 'WORKSPACE_INACTIVE', 'Área desativada.');
      renderApp({ route: '/login' });
      await fillLogin(user);
      expect(await screen.findByRole('alert')).toHaveTextContent('Sua área de trabalho está desativada. Fale com o administrador.');
    });

    it('servidor fora do ar: mostra o problema de conexão', async () => {
      const user = setupUser();
      server.use(http.post(`*${API}/auth/login`, () => HttpResponse.error()));
      renderApp({ route: '/login' });
      await fillLogin(user);
      expect(await screen.findByRole('alert')).toHaveTextContent('Não foi possível falar com o servidor. Confira sua conexão.');
    });

    it('um novo envio limpa o aviso anterior', async () => {
      const user = setupUser();
      let calls = 0;
      server.use(
        http.post(`*${API}/auth/login`, () => {
          calls += 1;
          return calls === 1 ? apiError(401, 'INVALID_CREDENTIALS', 'x') : HttpResponse.json(sessionFixture('CLIENT'));
        }),
      );
      renderApp({ route: '/login' });
      await fillLogin(user);
      await screen.findByRole('alert');
      await user.click(screen.getByRole('button', { name: 'Entrar' }));
      expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    });
  });

  it('describeLoginError decide pelo código, não pelo texto', () => {
    const error = (code: ApiError['code'], extra: Partial<ConstructorParameters<typeof ApiError>[0]> = {}) =>
      new ApiError({ status: 400, code, message: 'texto da API', ...extra });
    expect(describeLoginError(error('ACCOUNT_LOCKED'))).toMatchObject({ lockSeconds: 60 });
    expect(describeLoginError(error('RATE_LIMITED', { retryAfterSeconds: 12 }))).toMatchObject({ lockSeconds: 12 });
    expect(describeLoginError(error('INVALID_CREDENTIALS')).lockSeconds).toBeUndefined();
    expect(describeLoginError(error('VALIDATION_ERROR')).message).toBe('Confira o e-mail e a senha informados.');
    expect(describeLoginError(error('INTERNAL_ERROR')).message).toBe('texto da API');
    expect(describeLoginError(new Error('x')).message).toBe('Não foi possível entrar. Tente de novo.');
  });
});

describe('troca de senha obrigatória', () => {
  const pending = () => sessionFixture('CLIENT', { mustChangePassword: true });

  async function fillPasswords(user: ReturnType<typeof setupUser>, current: string, next: string, confirm = next) {
    await user.type(await screen.findByLabelText(/Senha recebida do administrador/), current);
    await user.type(screen.getByLabelText(/^Nova senha/), next);
    await user.type(screen.getByLabelText(/Repita a nova senha/), confirm);
    await user.click(screen.getByRole('button', { name: 'Salvar e continuar' }));
  }

  it('login com mustChangePassword leva direto à troca, sem abrir o sistema', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/auth/login`, () => HttpResponse.json(pending())));
    const app = renderApp({ route: '/login?next=/biblioteca' });
    await fillLogin(user);
    expect(await screen.findByRole('heading', { name: 'Crie a sua senha' })).toBeInTheDocument();
    expect(where(app)).toBe('/trocar-senha');
    expect(screen.queryByRole('navigation', { name: 'Abas do sistema' })).not.toBeInTheDocument();
    expect(screen.getByText(/Pelo menos 10 caracteres/)).toBeInTheDocument();
  });

  it('valida a nova senha com o schema do contrato e a confirmação', async () => {
    const user = setupUser();
    let calls = 0;
    server.use(
      http.post(`*${API}/me/password`, () => {
        calls += 1;
        return HttpResponse.json(sessionFixture('CLIENT'));
      }),
    );
    renderApp({ route: '/trocar-senha', session: pending() });
    await user.click(await screen.findByRole('button', { name: 'Salvar e continuar' }));
    expect(await screen.findByText('Informe a senha')).toBeInTheDocument();
    expect(screen.getByText('A senha precisa ter pelo menos 10 caracteres')).toBeInTheDocument();
    expect(screen.getByText('Repita a nova senha', { selector: 'span' })).toBeInTheDocument();

    await fillPasswords(user, PASSWORD, NEW_PASSWORD, 'outra-coisa-123');
    expect(await screen.findByText('As senhas não conferem')).toBeInTheDocument();
    expect(calls).toBe(0);
  });

  it('não aceita repetir a senha recebida', async () => {
    const user = setupUser();
    renderApp({ route: '/trocar-senha', session: pending() });
    await fillPasswords(user, PASSWORD, PASSWORD);
    expect(await screen.findByText('A nova senha precisa ser diferente da atual')).toBeInTheDocument();
  });

  it('troca a senha (com CSRF), atualiza a sessão e libera o sistema', async () => {
    const user = setupUser();
    let body: unknown;
    let csrf: string | null = null;
    server.use(
      http.post(`*${API}/me/password`, async ({ request }) => {
        body = await request.json();
        csrf = request.headers.get(CSRF_HEADER);
        return HttpResponse.json({ ...sessionFixture('CLIENT'), csrfToken: 'csrf-novo' });
      }),
    );
    const app = renderApp({ route: '/trocar-senha', session: pending() });
    await fillPasswords(user, PASSWORD, NEW_PASSWORD);
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    // só os campos do contrato: a confirmação fica na tela
    expect(body).toEqual({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(csrf).toBe(CSRF);
    expect(getCsrfToken()).toBe('csrf-novo');
    expect(where(app)).toBe('/dashboard');
    expect(await screen.findByText('Senha criada')).toBeInTheDocument();
  });

  it('CURRENT_PASSWORD_INVALID vai para o campo da senha recebida', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/me/password`, () => apiError(400, 'CURRENT_PASSWORD_INVALID', 'A senha atual não confere.')));
    const app = renderApp({ route: '/trocar-senha', session: pending() });
    await fillPasswords(user, 'senha-errada', NEW_PASSWORD);
    const field = screen.getByLabelText(/Senha recebida do administrador/);
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAccessibleDescription('A senha atual não confere.');
    expect(field).toHaveFocus();
    expect(where(app)).toBe('/trocar-senha');
  });

  it('WEAK_PASSWORD vai para o campo da nova senha', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/me/password`, () => apiError(422, 'WEAK_PASSWORD', 'Escolha uma senha menos óbvia.')));
    renderApp({ route: '/trocar-senha', session: pending() });
    await fillPasswords(user, PASSWORD, 'senha1234567');
    const field = screen.getByLabelText(/^Nova senha/);
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent)).toContain(
      'Escolha uma senha menos óbvia.',
    );
  });

  it('erro inesperado aparece como aviso geral', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/me/password`, () => apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível. Tente de novo.')));
    renderApp({ route: '/trocar-senha', session: pending() });
    await fillPasswords(user, PASSWORD, NEW_PASSWORD);
    expect(await screen.findByRole('alert')).toHaveTextContent('Serviço indisponível. Tente de novo.');
  });

  it('dá para sair sem trocar', async () => {
    const user = setupUser();
    server.use(http.post(`*${API}/auth/logout`, () => new HttpResponse(null, { status: 204 })));
    const app = renderApp({ route: '/trocar-senha', session: pending() });
    await user.click(await screen.findByRole('button', { name: 'Sair' }));
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(where(app)).toBe('/login');
    expect(within(document.body).queryByRole('heading', { name: 'Crie a sua senha' })).not.toBeInTheDocument();
  });
});
