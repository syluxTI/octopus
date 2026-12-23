import { CSRF_HEADER, type Workspace } from '@octopus/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { accountFixture, CSRF, sessionFixture, workspaceFixture, workspacesFixture, WS_HOME, WS_OTHER } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';

type TestUser = ReturnType<typeof userEvent.setup>;
const setupUser = () => userEvent.setup({ pointerEventsCheck: 0 });

const page = () => screen.getByRole('region', { name: 'Áreas de trabalho' });
const row = (name: string) => screen.getByRole('row', { name: new RegExp(name) });

/** GET /workspaces de teste: a lista pode mudar entre consultas (para conferir que a tela recarrega). */
function listWorkspaces(initial: Workspace[] = workspacesFixture.items) {
  const state = { items: initial, calls: 0 };
  server.use(
    // renomear ou ativar/desativar manda reler a sessão (o nome da área aparece no cabeçalho)
    http.get(`*${API}/auth/session`, () => HttpResponse.json(sessionFixture('ADMIN'))),
    http.get(`*${API}/workspaces`, () => {
      state.calls += 1;
      return HttpResponse.json({ items: state.items });
    }),
    http.get(`*${API}/me`, () => HttpResponse.json(accountFixture())),
  );
  return state;
}

async function openWorkspaces(initial?: Workspace[]) {
  const state = listWorkspaces(initial);
  const app = renderApp({ route: '/configuracoes/areas', session: 'ADMIN' });
  await screen.findByRole('heading', { level: 2, name: 'Áreas de trabalho' });
  await screen.findByRole('table', { name: 'Áreas de trabalho' });
  await within(page()).findByText(/^\d+ áreas?\./);
  return { app, state };
}

function capture(method: 'post' | 'patch', path: string, reply: (body: unknown) => Response) {
  const calls: { body: unknown; csrf: string | null }[] = [];
  server.use(
    http[method](`*${API}${path}`, async ({ request }) => {
      const body: unknown = await request.json();
      calls.push({ body, csrf: request.headers.get(CSRF_HEADER) });
      return reply(body);
    }),
  );
  return calls;
}

async function openRowAction(user: TestUser, name: string, action: string) {
  await user.click(await screen.findByRole('button', { name: `Ações de ${name}` }));
  await user.click(await screen.findByRole('menuitem', { name: action }));
}

describe('Configurações — Áreas de trabalho (ADMIN)', () => {
  it('lista as áreas com situação, contagens e data de criação', async () => {
    await openWorkspaces([workspaceFixture(), workspaceFixture({ ...WS_OTHER, active: false, userCount: 1, blockCount: 0 })]);
    expect(within(page()).getByText('2 áreas. Cada área tem os próprios blocos, conexões e publicações.')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: 'Áreas de trabalho' });
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Área',
      'Situação',
      'Usuários',
      'Blocos',
      'Criada em',
      'Ações',
    ]);
    const home = within(row('ClickLab'));
    expect(home.getByText('(sua área)')).toBeInTheDocument();
    expect(home.getByText('Ativa')).toBeInTheDocument();
    expect(home.getAllByRole('cell').map((cell) => cell.textContent).slice(2, 5)).toEqual(['2', '3', '01/10/2026']);
    const other = within(row('Estúdio Aurora'));
    expect(other.getByText('Inativa')).toBeInTheDocument();
    expect(other.queryByText('(sua área)')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Áreas de trabalho' })).toHaveAttribute('aria-current', 'page');
  });

  it('falha ao carregar: mostra o motivo e deixa tentar de novo', async () => {
    const user = setupUser();
    let calls = 0;
    server.use(
      http.get(`*${API}/workspaces`, () => {
        calls += 1;
        return calls <= 2 ? apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível.') : HttpResponse.json(workspacesFixture);
      }),
    );
    renderApp({ route: '/configuracoes/areas', session: 'ADMIN' });
    const alert = await within(await screen.findByRole('region', { name: 'Áreas de trabalho' })).findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar as áreas');
    expect(alert).toHaveTextContent('Serviço indisponível.');
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(1));
    calls = 2;
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('table', { name: 'Áreas de trabalho' })).toBeInTheDocument();
  });
});

describe('Configurações — criar e renomear área', () => {
  it('valida o nome com o schema do contrato', async () => {
    const user = setupUser();
    const calls = capture('post', '/workspaces', () => HttpResponse.json(workspaceFixture(), { status: 201 }));
    await openWorkspaces();
    await user.click(within(page()).getByRole('button', { name: 'Nova área' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Nova área de trabalho' }));
    await waitFor(() => expect(dialog.getByLabelText(/^Nome da área/)).toHaveFocus());
    await user.click(dialog.getByRole('button', { name: 'Criar área' }));
    expect(await dialog.findByText('Informe o nome da área')).toBeInTheDocument();
    await user.type(dialog.getByLabelText(/^Nome da área/), 'X');
    await user.click(dialog.getByRole('button', { name: 'Criar área' }));
    expect(dialog.getByText('Informe o nome da área')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('cria a área e recarrega a lista', async () => {
    const user = setupUser();
    const created = workspaceFixture({ id: '33333333-3333-4333-8333-333333333333', name: 'Agência Norte', userCount: 0, blockCount: 0 });
    const { state } = await openWorkspaces();
    const calls = capture('post', '/workspaces', () => {
      state.items = [...state.items, created];
      return HttpResponse.json(created, { status: 201 });
    });
    await user.click(within(page()).getByRole('button', { name: 'Nova área' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Nova área de trabalho' }));
    await user.type(dialog.getByLabelText(/^Nome da área/), '  Agência Norte  ');
    await user.click(dialog.getByRole('button', { name: 'Criar área' }));
    expect(await screen.findByText('Área criada')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { name: 'Agência Norte' }, csrf: CSRF }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('row', { name: /Agência Norte/ })).toBeInTheDocument();
    expect(within(page()).getByText(/^3 áreas\./)).toBeInTheDocument();
  });

  it('nome repetido (CONFLICT) aparece no campo', async () => {
    const user = setupUser();
    capture('post', '/workspaces', () => apiError(409, 'CONFLICT', 'Já existe uma área com este nome.'));
    await openWorkspaces();
    await user.click(within(page()).getByRole('button', { name: 'Nova área' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Nova área de trabalho' }));
    await user.type(dialog.getByLabelText(/^Nome da área/), 'clicklab');
    await user.click(dialog.getByRole('button', { name: 'Criar área' }));
    expect(await dialog.findByText('Já existe uma área com este nome.')).toBeInTheDocument();
    expect(dialog.getByLabelText(/^Nome da área/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Área criada')).not.toBeInTheDocument();
  });

  it('renomeia a área', async () => {
    const user = setupUser();
    const { state } = await openWorkspaces();
    const calls = capture('patch', `/workspaces/${WS_OTHER.id}`, (body) => {
      const renamed = { ...state.items[1]!, ...(body as Partial<Workspace>) };
      state.items = [state.items[0]!, renamed];
      return HttpResponse.json(renamed);
    });
    await openRowAction(user, 'Estúdio Aurora', 'Renomear');
    const dialog = within(await screen.findByRole('dialog', { name: 'Renomear área' }));
    const name = dialog.getByLabelText(/^Nome da área/);
    expect(name).toHaveValue('Estúdio Aurora');
    await user.clear(name);
    await user.type(name, 'Estúdio Aurora Filmes');
    await user.click(dialog.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Área renomeada')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { name: 'Estúdio Aurora Filmes' }, csrf: CSRF }]);
    expect(await screen.findByRole('row', { name: /Estúdio Aurora Filmes/ })).toBeInTheDocument();
  });

  it('salvar sem mudar o nome só fecha', async () => {
    const user = setupUser();
    const calls = capture('patch', `/workspaces/${WS_OTHER.id}`, () => HttpResponse.json(workspacesFixture.items[1]));
    await openWorkspaces();
    await openRowAction(user, 'Estúdio Aurora', 'Renomear');
    const dialog = await screen.findByRole('dialog', { name: 'Renomear área' });
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);
  });
});

describe('Configurações — ativar e desativar área', () => {
  it('desativa depois de confirmar, explicando a consequência', async () => {
    const user = setupUser();
    const { state } = await openWorkspaces();
    const calls = capture('patch', `/workspaces/${WS_OTHER.id}`, (body) => {
      const updated = { ...state.items[1]!, ...(body as Partial<Workspace>) };
      state.items = [state.items[0]!, updated];
      return HttpResponse.json(updated);
    });
    await openRowAction(user, 'Estúdio Aurora', 'Desativar');
    const dialog = await screen.findByRole('alertdialog', { name: 'Desativar área?' });
    expect(dialog).toHaveTextContent(
      'Os usuários de Estúdio Aurora não conseguem mais entrar e as publicações agendadas dela ficam pausadas.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Desativar' }));
    expect(await screen.findByText('Área desativada')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { active: false }, csrf: CSRF }]);
    expect(await within(row('Estúdio Aurora')).findByText('Inativa')).toBeInTheDocument();
  });

  it('a própria área não pode ser desativada', async () => {
    const user = setupUser();
    await openWorkspaces();
    await user.click(await screen.findByRole('button', { name: `Ações de ${WS_HOME.name}` }));
    expect(await screen.findByRole('menuitem', { name: 'Desativar' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('menuitem', { name: 'Renomear' })).not.toHaveAttribute('aria-disabled');
  });

  it('ativa uma área inativa', async () => {
    const user = setupUser();
    const calls = capture('patch', `/workspaces/${WS_OTHER.id}`, () => HttpResponse.json(workspaceFixture({ ...WS_OTHER, active: true })));
    await openWorkspaces([workspaceFixture(), workspaceFixture({ ...WS_OTHER, active: false })]);
    await openRowAction(user, 'Estúdio Aurora', 'Ativar');
    const dialog = await screen.findByRole('alertdialog', { name: 'Ativar área?' });
    await user.click(within(dialog).getByRole('button', { name: 'Ativar' }));
    expect(await screen.findByText('Área ativada')).toBeInTheDocument();
    expect(calls[0]?.body).toEqual({ active: true });
  });

  it('se a API recusar, o motivo aparece na confirmação', async () => {
    const user = setupUser();
    capture('patch', `/workspaces/${WS_OTHER.id}`, () => apiError(409, 'SELF_ACTION_FORBIDDEN', 'Você não pode desativar a sua própria área.'));
    await openWorkspaces();
    await openRowAction(user, 'Estúdio Aurora', 'Desativar');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Desativar' }));
    expect(await within(dialog).findByText('Você não pode desativar a sua própria área.')).toBeInTheDocument();
    expect(screen.queryByText('Área desativada')).not.toBeInTheDocument();
  });
});
