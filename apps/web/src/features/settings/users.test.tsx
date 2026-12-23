import { CSRF_HEADER, WORKSPACE_HEADER, type User } from '@octopus/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import {
  accountFixture,
  ADMIN_ID,
  BLOCKED_ID,
  CLIENT_ID,
  CSRF,
  sessionFixture,
  userFixture,
  userListFixture,
  usersFixture,
  workspaceFixture,
  workspacesFixture,
  WS_HOME,
  WS_OTHER,
} from '@/test/fixtures';
import { renderApp, renderWithProviders } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import { CreateUserPanel } from './components/UserForms';

type TestUser = ReturnType<typeof userEvent.setup>;
const setupUser = () => userEvent.setup({ pointerEventsCheck: 0 });

const page = () => screen.getByRole('region', { name: 'Usuários' });
const filters = () => within(page()).getByRole('search', { name: 'Filtrar usuários' });
const row = (name: string | RegExp) => screen.getByRole('row', { name: new RegExp(name) });

/** GET /users de teste: guarda cada consulta recebida e responde com `reply`. */
function listUsers(reply: (params: URLSearchParams) => Response = () => HttpResponse.json(userListFixture())) {
  const queries: Record<string, string>[] = [];
  server.use(
    http.get(`*${API}/users`, ({ request }) => {
      const params = new URL(request.url).searchParams;
      queries.push(Object.fromEntries(params));
      return reply(params);
    }),
  );
  return queries;
}

async function openUsers(options: { reply?: Parameters<typeof listUsers>[0] } = {}) {
  server.use(
    // editar um usuário manda reler a sessão (o Admin pode ter editado a si mesmo)
    http.get(`*${API}/auth/session`, () => HttpResponse.json(sessionFixture('ADMIN'))),
    http.get(`*${API}/workspaces`, () => HttpResponse.json(workspacesFixture)),
    http.get(`*${API}/me`, () => HttpResponse.json(accountFixture())),
  );
  const queries = listUsers(options.reply);
  const app = renderApp({ route: '/configuracoes/usuarios', session: 'ADMIN' });
  await screen.findByRole('heading', { level: 2, name: 'Usuários' });
  return { app, queries };
}

async function choose(user: TestUser, combobox: HTMLElement, option: string) {
  await user.click(combobox);
  await user.click(await screen.findByRole('option', { name: option }));
}

async function openRowAction(user: TestUser, name: string, action: string) {
  await user.click(await screen.findByRole('button', { name: `Ações de ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: action }));
}

/** Captura corpo e CSRF de uma gravação. */
function capture(method: 'post' | 'patch', path: string, reply: (body: unknown) => Response) {
  const calls: { body: unknown; csrf: string | null }[] = [];
  server.use(
    http[method](`*${API}${path}`, async ({ request }) => {
      const text = await request.text();
      const body: unknown = text ? JSON.parse(text) : undefined;
      calls.push({ body, csrf: request.headers.get(CSRF_HEADER) });
      return reply(body);
    }),
  );
  return calls;
}

describe('Configurações — Usuários (ADMIN)', () => {
  it('ADMIN vê as seções de administração e a lista de todas as áreas', async () => {
    const { queries } = await openUsers();
    const sections = screen.getByRole('navigation', { name: 'Seções das configurações' });
    expect(within(sections).getAllByRole('link').map((link) => link.textContent)).toEqual(['Minha conta', 'Usuários', 'Áreas de trabalho', 'Integrações']);
    expect(within(sections).getByRole('link', { name: 'Usuários' })).toHaveAttribute('aria-current', 'page');

    const table = await screen.findByRole('table', { name: 'Usuários do sistema' });
    await within(table).findByText('Rafael Monteiro');
    expect(within(table).getAllByRole('row')).toHaveLength(1 + usersFixture.length);
    expect(within(page()).getByText('3 usuários no sistema.')).toBeInTheDocument();
    expect(queries[0]).toEqual({ page: '1', pageSize: '20' });

    const me = within(row('Marina Duarte'));
    expect(me.getByText('(você)')).toBeInTheDocument();
    expect(me.getByText('marina@exemplo.com.br')).toBeInTheDocument();
    expect(me.getByText('Administrador')).toBeInTheDocument();
    expect(me.getByText('ClickLab')).toBeInTheDocument();
    expect(me.getByText('Ativo')).toBeInTheDocument();

    const client = within(row('Rafael Monteiro'));
    expect(client.getByText('Cliente')).toBeInTheDocument();
    expect(client.getByText('Estúdio Aurora')).toBeInTheDocument();
    expect(client.getByText('Troca de senha pendente')).toBeInTheDocument();
    expect(client.getByText('Nunca entrou')).toBeInTheDocument();

    expect(within(row('Beatriz Nogueira')).getByText('Bloqueado')).toBeInTheDocument();
    expect(within(row('Beatriz Nogueira')).getByText('11/11/2026 às 19:05')).toBeInTheDocument();
  });

  it('busca por nome ou e-mail (com espera) e volta à primeira página', async () => {
    const user = setupUser();
    const { queries } = await openUsers({
      reply: (params) => {
        const search = params.get('search');
        const items = search ? usersFixture.filter((item) => item.name.toLowerCase().includes(search)) : usersFixture;
        return HttpResponse.json(userListFixture(items));
      },
    });
    await screen.findByText('Beatriz Nogueira');
    await user.type(within(filters()).getByRole('searchbox', { name: 'Buscar por nome ou e-mail' }), 'rafa');
    await waitFor(() => expect(queries.at(-1)).toEqual({ page: '1', pageSize: '20', search: 'rafa' }));
    // uma consulta para a busca inteira, não uma por tecla
    expect(queries.filter((query) => query['search'])).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('Beatriz Nogueira')).not.toBeInTheDocument());
    expect(screen.getByText('Rafael Monteiro')).toBeInTheDocument();
    expect(within(page()).getByText('1 usuário com estes filtros.')).toBeInTheDocument();
  });

  it('filtra por área, perfil e situação', async () => {
    const user = setupUser();
    const { queries } = await openUsers();
    await screen.findByText('Beatriz Nogueira');
    const bar = within(filters());
    await choose(user, bar.getByRole('combobox', { name: 'Perfil' }), 'Cliente');
    await waitFor(() => expect(queries.at(-1)).toEqual({ page: '1', pageSize: '20', role: 'CLIENT' }));
    await choose(user, bar.getByRole('combobox', { name: 'Situação' }), 'Bloqueado');
    await waitFor(() => expect(queries.at(-1)).toEqual({ page: '1', pageSize: '20', role: 'CLIENT', status: 'BLOCKED' }));
    await choose(user, bar.getByRole('combobox', { name: 'Área de trabalho' }), 'Estúdio Aurora');
    await waitFor(() =>
      expect(queries.at(-1)).toEqual({ page: '1', pageSize: '20', role: 'CLIENT', status: 'BLOCKED', workspaceId: WS_OTHER.id }),
    );
    // desfazer um filtro tira o parâmetro
    await choose(user, bar.getByRole('combobox', { name: 'Perfil' }), 'Todos os perfis');
    await waitFor(() => expect(queries.at(-1)).toEqual({ page: '1', pageSize: '20', status: 'BLOCKED', workspaceId: WS_OTHER.id }));
  });

  it('sem resultado com filtro mostra um vazio que explica o que fazer', async () => {
    const user = setupUser();
    await openUsers({ reply: (params) => HttpResponse.json(userListFixture(params.get('status') ? [] : usersFixture)) });
    await screen.findByText('Beatriz Nogueira');
    await choose(user, within(filters()).getByRole('combobox', { name: 'Situação' }), 'Bloqueado');
    expect(await screen.findByRole('heading', { level: 3, name: 'Nenhum usuário encontrado' })).toBeInTheDocument();
    expect(screen.getByText('Mude a busca ou os filtros.')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Páginas de usuários' })).not.toBeInTheDocument();
  });

  it('pagina a lista e volta à primeira página ao filtrar', async () => {
    const user = setupUser();
    const { queries } = await openUsers({
      reply: (params) => HttpResponse.json(userListFixture(usersFixture, Number(params.get('page') ?? 1), 45)),
    });
    const pagination = await screen.findByRole('navigation', { name: 'Páginas de usuários' });
    expect(within(pagination).getByText('Página 1 de 3')).toBeInTheDocument();
    expect(within(pagination).getByText('1–20 de 45')).toBeInTheDocument();
    expect(within(pagination).getByRole('button', { name: 'Página anterior' })).toBeDisabled();
    await user.click(within(pagination).getByRole('button', { name: 'Próxima página' }));
    await waitFor(() => expect(queries.at(-1)).toEqual({ page: '2', pageSize: '20' }));
    expect(await within(pagination).findByText('Página 2 de 3')).toBeInTheDocument();
    expect(within(pagination).getByText('21–40 de 45')).toBeInTheDocument();
    await choose(user, within(filters()).getByRole('combobox', { name: 'Perfil' }), 'Cliente');
    await waitFor(() => expect(queries.at(-1)).toEqual({ page: '1', pageSize: '20', role: 'CLIENT' }));
  });

  it('falha ao carregar: mostra o motivo e deixa tentar de novo', async () => {
    const user = setupUser();
    let calls = 0;
    await openUsers({
      reply: () => {
        calls += 1;
        return calls === 1 ? apiError(403, 'FORBIDDEN', 'Você não tem permissão para ver os usuários.') : HttpResponse.json(userListFixture());
      },
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar os usuários');
    expect(alert).toHaveTextContent('Você não tem permissão para ver os usuários.');
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByText('Rafael Monteiro')).toBeInTheDocument();
  });
});

describe('Configurações — criar usuário', () => {
  async function openCreate(user: TestUser) {
    await user.click(await within(page()).findByRole('button', { name: 'Novo usuário' }));
    return screen.findByRole('dialog', { name: 'Novo usuário' });
  }

  it('valida com o schema do contrato antes de enviar', async () => {
    const user = setupUser();
    const calls = capture('post', '/users', () => HttpResponse.json(userFixture(), { status: 201 }));
    await openUsers();
    const dialog = within(await openCreate(user));
    // a área em que o Admin está operando já vem escolhida; perfil começa em Cliente
    await waitFor(() => expect(dialog.getByRole('combobox', { name: /Área de trabalho/ })).toHaveTextContent('ClickLab'));
    expect(dialog.getByRole('combobox', { name: /Perfil/ })).toHaveTextContent('Cliente');

    await user.click(dialog.getByRole('button', { name: 'Criar usuário' }));
    expect(await dialog.findByText('Informe o nome')).toBeInTheDocument();
    expect(dialog.getByText('Informe o e-mail')).toBeInTheDocument();
    expect(dialog.getByText('A senha precisa ter pelo menos 10 caracteres')).toBeInTheDocument();

    await user.type(dialog.getByLabelText(/^Nome/), 'Carla');
    await user.type(dialog.getByLabelText(/^E-mail/), 'carla@');
    await user.type(dialog.getByLabelText(/^Senha inicial/), 'curta');
    await user.click(dialog.getByRole('button', { name: 'Criar usuário' }));
    expect(await dialog.findByText('E-mail inválido')).toBeInTheDocument();
    expect(dialog.queryByText('Informe o nome')).not.toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('cria com senha inicial, avisa da troca no primeiro acesso e atualiza a lista', async () => {
    const user = setupUser();
    const created = userFixture({
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      role: 'ADMIN',
      name: 'Carla Prado',
      email: 'carla@exemplo.com.br',
      workspace: WS_OTHER,
      mustChangePassword: true,
      lastLoginAt: null,
    });
    const calls = capture('post', '/users', () => HttpResponse.json(created, { status: 201 }));
    const { queries } = await openUsers();
    await screen.findByText('Rafael Monteiro');
    const before = queries.length;
    const panel = await openCreate(user);
    const dialog = within(panel);
    await user.type(dialog.getByLabelText(/^Nome/), '  Carla Prado ');
    await user.type(dialog.getByLabelText(/^E-mail/), 'Carla@Exemplo.com.br');
    await choose(user, dialog.getByRole('combobox', { name: /Perfil/ }), 'Administrador');
    await choose(user, dialog.getByRole('combobox', { name: /Área de trabalho/ }), 'Estúdio Aurora');
    await user.type(dialog.getByLabelText(/^Senha inicial/), 'Inicial#2026!ab');
    await user.click(dialog.getByRole('button', { name: 'Criar usuário' }));

    expect(await screen.findByText('Usuário criado')).toBeInTheDocument();
    expect(screen.getByText('Carla Prado troca a senha no primeiro acesso.')).toBeInTheDocument();
    expect(calls).toEqual([
      {
        body: { name: 'Carla Prado', email: 'carla@exemplo.com.br', role: 'ADMIN', workspaceId: WS_OTHER.id, initialPassword: 'Inicial#2026!ab' },
        csrf: CSRF,
      },
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Novo usuário' })).not.toBeInTheDocument());
    await waitFor(() => expect(queries.length).toBeGreaterThan(before));
  });

  it.each([
    ['EMAIL_IN_USE', 409, 'Já existe um usuário com este e-mail.', /^E-mail/],
    ['WEAK_PASSWORD', 422, 'Senha muito comum. Escolha outra.', /^Senha inicial/],
  ])('%s aparece no campo certo e o painel continua aberto', async (code, status, message, label) => {
    const user = setupUser();
    capture('post', '/users', () => apiError(status, code, message));
    await openUsers();
    const dialog = within(await openCreate(user));
    await user.type(dialog.getByLabelText(/^Nome/), 'Carla Prado');
    await user.type(dialog.getByLabelText(/^E-mail/), 'marina@exemplo.com.br');
    await user.type(dialog.getByLabelText(/^Senha inicial/), 'senha123456');
    await user.click(dialog.getByRole('button', { name: 'Criar usuário' }));
    expect(await dialog.findByText(message)).toBeInTheDocument();
    expect(dialog.getByLabelText(label)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Usuário criado')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Novo usuário' })).toBeInTheDocument();
  });

  it('não oferece áreas inativas para um usuário novo; cancelar limpa o formulário', async () => {
    const user = setupUser();
    server.use(
      http.get(`*${API}/workspaces`, () =>
        HttpResponse.json({ items: [workspaceFixture(), workspaceFixture({ ...WS_OTHER, active: false })] }),
      ),
      http.get(`*${API}/me`, () => HttpResponse.json(accountFixture())),
    );
    listUsers();
    renderApp({ route: '/configuracoes/usuarios', session: 'ADMIN' });
    await screen.findByRole('heading', { level: 2, name: 'Usuários' });
    const dialog = within(await openCreate(user));
    await waitFor(() => expect(dialog.getByRole('combobox', { name: /Área de trabalho/ })).toHaveTextContent('ClickLab'));
    await user.click(dialog.getByRole('combobox', { name: /Área de trabalho/ }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['ClickLab']);
    await user.keyboard('{Escape}');

    await user.type(dialog.getByLabelText(/^Nome/), 'Rascunho');
    await user.click(dialog.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Novo usuário' })).not.toBeInTheDocument());
    const reopened = within(await openCreate(user));
    expect(reopened.getByLabelText(/^Nome/)).toHaveValue('');
  });
});

describe('Configurações — criar usuário depois de trocar de área', () => {
  /** O painel fica sempre montado na página; a área ativa muda por fora dele. */
  function PanelHarness() {
    const [workspaceId, setWorkspaceId] = useState<string>(WS_HOME.id);
    const [open, setOpen] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setWorkspaceId(WS_OTHER.id)}>
          Operar na outra área
        </button>
        <button type="button" onClick={() => setOpen(true)}>
          Novo usuário
        </button>
        <CreateUserPanel open={open} onOpenChange={setOpen} workspaces={workspacesFixture.items} defaultWorkspaceId={workspaceId} />
      </>
    );
  }

  it('o formulário parte da área ativa no momento em que o painel abre, e não da que valia quando a página abriu', async () => {
    const user = setupUser();
    renderWithProviders(<PanelHarness />, { session: 'ADMIN' });

    // Abrir e cancelar na primeira área não prende o formulário a ela.
    await user.click(screen.getByRole('button', { name: 'Novo usuário' }));
    const first = within(await screen.findByRole('dialog', { name: 'Novo usuário' }));
    expect(first.getByRole('combobox', { name: /Área de trabalho/ })).toHaveTextContent('ClickLab');
    await user.click(first.getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Novo usuário' })).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Operar na outra área' }));
    await user.click(screen.getByRole('button', { name: 'Novo usuário' }));

    const dialog = within(await screen.findByRole('dialog', { name: 'Novo usuário' }));
    expect(dialog.getByRole('combobox', { name: /Área de trabalho/ })).toHaveTextContent('Estúdio Aurora');
  });

  it('na página: o Admin troca de área pelo cabeçalho e "Novo usuário" já vem com a área nova', async () => {
    const user = setupUser();
    await openUsers();
    server.use(
      http.get(`*${API}/auth/session`, ({ request }) =>
        HttpResponse.json(
          sessionFixture('ADMIN', request.headers.get(WORKSPACE_HEADER) === WS_OTHER.id ? { activeWorkspace: WS_OTHER } : {}),
        ),
      ),
    );
    const selector = within(screen.getByRole('banner')).getByRole('combobox', { name: 'Área de trabalho' });
    await waitFor(() => expect(selector).toHaveTextContent('ClickLab'));
    await choose(user, selector, 'Estúdio Aurora');
    await waitFor(() => expect(selector).toHaveTextContent('Estúdio Aurora'));

    await user.click(await within(page()).findByRole('button', { name: 'Novo usuário' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Novo usuário' }));
    await waitFor(() => expect(dialog.getByRole('combobox', { name: /Área de trabalho/ })).toHaveTextContent('Estúdio Aurora'));
  });
});

describe('Configurações — editar usuário', () => {
  async function openEdit(user: TestUser, name = 'Rafael Monteiro') {
    await openRowAction(user, name, 'Editar');
    return screen.findByRole('dialog', { name: 'Editar usuário' });
  }

  it('abre preenchido e envia só o que mudou', async () => {
    const user = setupUser();
    const calls = capture('patch', `/users/${CLIENT_ID}`, (body) =>
      HttpResponse.json({ ...usersFixture[1], ...(body as Partial<User>), workspace: WS_HOME }),
    );
    await openUsers();
    const dialog = within(await openEdit(user));
    expect(dialog.getByLabelText(/^Nome/)).toHaveValue('Rafael Monteiro');
    expect(dialog.getByLabelText(/^E-mail/)).toHaveValue('rafael@exemplo.com.br');
    expect(dialog.getByRole('combobox', { name: /Perfil/ })).toHaveTextContent('Cliente');
    expect(dialog.getByRole('combobox', { name: /Área de trabalho/ })).toHaveTextContent('Estúdio Aurora');

    // nada mudou: não chama a API
    await user.click(dialog.getByRole('button', { name: 'Salvar' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Nada foi alterado.');
    expect(calls).toHaveLength(0);

    await choose(user, dialog.getByRole('combobox', { name: /Perfil/ }), 'Administrador');
    await choose(user, dialog.getByRole('combobox', { name: /Área de trabalho/ }), 'ClickLab');
    await user.click(dialog.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Usuário atualizado')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { role: 'ADMIN', workspaceId: WS_HOME.id }, csrf: CSRF }]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Editar usuário' })).not.toBeInTheDocument());
  });

  it('valida nome e e-mail com os schemas do contrato', async () => {
    const user = setupUser();
    const calls = capture('patch', `/users/${CLIENT_ID}`, () => HttpResponse.json(usersFixture[1]));
    await openUsers();
    const dialog = within(await openEdit(user));
    await user.clear(dialog.getByLabelText(/^Nome/));
    await user.clear(dialog.getByLabelText(/^E-mail/));
    await user.type(dialog.getByLabelText(/^E-mail/), 'sem-arroba');
    await user.click(dialog.getByRole('button', { name: 'Salvar' }));
    expect(await dialog.findByText('Informe o nome')).toBeInTheDocument();
    expect(dialog.getByText('E-mail inválido')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['LAST_ADMIN', 'Não é possível rebaixar o último administrador ativo.'],
    ['SELF_ACTION_FORBIDDEN', 'Você não pode tirar o seu próprio perfil de administrador.'],
  ])('%s aparece no campo Perfil', async (code, message) => {
    const user = setupUser();
    capture('patch', `/users/${ADMIN_ID}`, () => apiError(409, code, message));
    await openUsers();
    const dialog = within(await openEdit(user, 'Marina Duarte'));
    await choose(user, dialog.getByRole('combobox', { name: /Perfil/ }), 'Cliente');
    await user.click(dialog.getByRole('button', { name: 'Salvar' }));
    expect(await dialog.findByText(message)).toBeInTheDocument();
    expect(dialog.getByRole('combobox', { name: /Perfil/ })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Usuário atualizado')).not.toBeInTheDocument();
  });

  it('EMAIL_IN_USE aparece no campo de e-mail', async () => {
    const user = setupUser();
    capture('patch', `/users/${CLIENT_ID}`, () => apiError(409, 'EMAIL_IN_USE', 'Já existe um usuário com este e-mail.'));
    await openUsers();
    const dialog = within(await openEdit(user));
    await user.clear(dialog.getByLabelText(/^E-mail/));
    await user.type(dialog.getByLabelText(/^E-mail/), 'marina@exemplo.com.br');
    await user.click(dialog.getByRole('button', { name: 'Salvar' }));
    expect(await dialog.findByText('Já existe um usuário com este e-mail.')).toBeInTheDocument();
    expect(dialog.getByLabelText(/^E-mail/)).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('Configurações — bloquear e desbloquear', () => {
  it('bloqueia depois de confirmar', async () => {
    const user = setupUser();
    const calls = capture('post', `/users/${CLIENT_ID}/block`, () => HttpResponse.json({ ...usersFixture[1], status: 'BLOCKED' }));
    await openUsers();
    await openRowAction(user, 'Rafael Monteiro', 'Bloquear');
    const dialog = await screen.findByRole('alertdialog', { name: 'Bloquear usuário?' });
    expect(dialog).toHaveTextContent('Rafael Monteiro sai do sistema na hora e não consegue mais entrar até ser desbloqueado.');
    expect(calls).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Bloquear' }));
    expect(await screen.findByText('Usuário bloqueado')).toBeInTheDocument();
    expect(calls).toEqual([{ body: undefined, csrf: CSRF }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('cancelar não bloqueia', async () => {
    const user = setupUser();
    const calls = capture('post', `/users/${CLIENT_ID}/block`, () => HttpResponse.json(usersFixture[1]));
    await openUsers();
    await openRowAction(user, 'Rafael Monteiro', 'Bloquear');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);
  });

  it('LAST_ADMIN: o motivo aparece dentro da confirmação, que continua aberta', async () => {
    const user = setupUser();
    const other = userFixture({ id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', name: 'Paulo Reis', email: 'paulo@exemplo.com.br' });
    capture('post', `/users/${other.id}/block`, () => apiError(409, 'LAST_ADMIN', 'Não é possível bloquear o último administrador ativo.'));
    await openUsers({ reply: () => HttpResponse.json(userListFixture([...usersFixture, other])) });
    await openRowAction(user, 'Paulo Reis', 'Bloquear');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Bloquear' }));
    expect(await within(dialog).findByText('Não é possível bloquear o último administrador ativo.')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.queryByText('Usuário bloqueado')).not.toBeInTheDocument();
  });

  it('ninguém bloqueia a si mesmo: a ação fica desativada na própria linha', async () => {
    const user = setupUser();
    await openUsers();
    await user.click(await screen.findByRole('button', { name: 'Ações de Marina Duarte' }));
    expect(await screen.findByRole('menuitem', { name: 'Bloquear' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Editar' })).not.toHaveAttribute('aria-disabled');
  });

  it('desbloqueia um usuário bloqueado', async () => {
    const user = setupUser();
    const calls = capture('post', `/users/${BLOCKED_ID}/unblock`, () => HttpResponse.json({ ...usersFixture[2], status: 'ACTIVE' }));
    await openUsers();
    await user.click(await screen.findByRole('button', { name: 'Ações de Beatriz Nogueira' }));
    expect(screen.queryByRole('menuitem', { name: 'Bloquear' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('menuitem', { name: 'Desbloquear' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Desbloquear usuário?' });
    expect(dialog).toHaveTextContent('Beatriz Nogueira volta a poder entrar no Octopus.');
    await user.click(within(dialog).getByRole('button', { name: 'Desbloquear' }));
    expect(await screen.findByText('Usuário desbloqueado')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
  });
});

describe('Configurações — redefinir senha', () => {
  async function openReset(user: TestUser, name = 'Rafael Monteiro') {
    await openRowAction(user, name, 'Redefinir senha');
    return screen.findByRole('dialog', { name: 'Redefinir senha' });
  }

  it('define uma nova senha inicial', async () => {
    const user = setupUser();
    const calls = capture('post', `/users/${CLIENT_ID}/password`, () => HttpResponse.json({ ...usersFixture[1], mustChangePassword: true }));
    await openUsers();
    const panel = await openReset(user);
    expect(panel).toHaveTextContent('Defina uma nova senha inicial para Rafael Monteiro.');
    const dialog = within(panel);

    await user.type(dialog.getByLabelText(/^Nova senha inicial/), 'curta');
    await user.click(dialog.getByRole('button', { name: 'Redefinir senha' }));
    expect(await dialog.findByText('A senha precisa ter pelo menos 10 caracteres')).toBeInTheDocument();
    expect(calls).toHaveLength(0);

    await user.clear(dialog.getByLabelText(/^Nova senha inicial/));
    await user.type(dialog.getByLabelText(/^Nova senha inicial/), 'Reinicio#2026!ab');
    await user.click(dialog.getByRole('button', { name: 'Redefinir senha' }));
    expect(await screen.findByText('Senha redefinida')).toBeInTheDocument();
    expect(screen.getByText('Rafael Monteiro troca a senha no próximo acesso.')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { initialPassword: 'Reinicio#2026!ab' }, csrf: CSRF }]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Redefinir senha' })).not.toBeInTheDocument());
  });

  it('WEAK_PASSWORD vai para o campo; SELF_ACTION_FORBIDDEN vira aviso', async () => {
    const user = setupUser();
    let attempts = 0;
    capture('post', `/users/${ADMIN_ID}/password`, () => {
      attempts += 1;
      return attempts === 1
        ? apiError(422, 'WEAK_PASSWORD', 'Senha muito comum. Escolha outra.')
        : apiError(409, 'SELF_ACTION_FORBIDDEN', 'Troque a sua própria senha em Minha conta.');
    });
    await openUsers();
    const dialog = within(await openReset(user, 'Marina Duarte'));
    await user.type(dialog.getByLabelText(/^Nova senha inicial/), 'senha123456');
    await user.click(dialog.getByRole('button', { name: 'Redefinir senha' }));
    expect(await dialog.findByText('Senha muito comum. Escolha outra.')).toBeInTheDocument();
    expect(dialog.getByLabelText(/^Nova senha inicial/)).toHaveAttribute('aria-invalid', 'true');
    await user.click(dialog.getByRole('button', { name: 'Redefinir senha' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Troque a sua própria senha em Minha conta.');
    expect(screen.queryByText('Senha redefinida')).not.toBeInTheDocument();
  });
});
