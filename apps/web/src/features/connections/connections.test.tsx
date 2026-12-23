import type { Block } from '@octopus/shared';
import { screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configFixture, CSRF } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import {
  BLOCK_AURORA,
  BLOCK_CENTRO,
  blockFixture,
  blockListFixture,
  blocksFixture,
  connectionFixture,
} from './fixtures';
import { blockCard, capture, chooseMenuItem, freezeNow, mockConnectionsApi, openConnections, setupUser } from './test-support';

beforeEach(() => freezeNow());
afterEach(() => vi.useRealTimers());

const NEW_BLOCK_ID = 'b0000000-0000-4000-8000-000000000003';
const stat = (id: string) => {
  const cell = document.querySelector<HTMLElement>(`[data-stat="${id}"]`);
  if (!cell) throw new Error(`total "${id}" não está na tela`);
  return cell;
};

describe('Conexões — cabeçalho e lista de blocos (RF-16)', () => {
  it('mostra os totais de GET /blocks e um cartão por bloco, na ordem de position', async () => {
    // a API pode devolver fora de ordem: a tela ordena por position
    const [aurora, centro] = blocksFixture();
    await openConnections({ blocks: [centro!, aurora!] });

    const summary = screen.getByRole('region', { name: 'Resumo das conexões' });
    expect(within(summary).getAllByRole('term').map((term) => term.textContent)).toEqual([
      'Blocos',
      'Perfis disponíveis para publicar',
      'Conexões que pedem atenção',
    ]);
    expect(within(summary).getAllByRole('definition').map((value) => value.textContent)).toEqual(['2', '3', '1']);

    const titles = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
    expect(titles).toEqual([BLOCK_AURORA.name, BLOCK_CENTRO.name]);
    expect(blockCard(BLOCK_AURORA.name)).toHaveTextContent('3 de 4 redes conectadas · 4 de 4 perfis ligados');
    expect(within(blockCard(BLOCK_AURORA.name)).getByText('1 conexão pede atenção')).toBeInTheDocument();
    expect(blockCard(BLOCK_CENTRO.name)).toHaveTextContent('0 de 4 redes conectadas');
    expect(screen.getByRole('button', { name: 'Novo bloco' })).toHaveClass('bg-action');
    expect(screen.getByText(/conecte cada rede pelo login oficial dela/)).toBeInTheDocument();
  });

  it('o total de conexões que pedem atenção só ganha o destaque de alerta quando é maior que zero', async () => {
    const { state, app } = await openConnections();
    expect(stat('attention')).toHaveAttribute('data-alert', 'true');
    expect(within(stat('attention')).getByRole('definition')).toHaveClass('text-alert-ink');
    expect(stat('blocks')).not.toHaveAttribute('data-alert');
    expect(stat('profiles')).not.toHaveAttribute('data-alert');

    state.blocks = [blockFixture({ connections: [connectionFixture('YOUTUBE')] })];
    await app.queryClient.invalidateQueries({ queryKey: ['blocks'] });
    await waitFor(() => expect(within(stat('attention')).getByRole('definition')).toHaveTextContent('0'));
    expect(stat('attention')).not.toHaveAttribute('data-alert');
    expect(screen.getByRole('region', { name: 'Resumo das conexões' }).innerHTML).not.toMatch(/alert/);
  });

  it('enquanto carrega mostra o esqueleto e avisa leitores de tela', async () => {
    server.use(
      http.get(`*${API}/config`, () => HttpResponse.json(configFixture())),
      http.get(`*${API}/blocks`, async () => {
        await delay(60);
        return HttpResponse.json(blockListFixture(blocksFixture()));
      }),
    );
    renderApp({ route: '/conexoes', session: 'CLIENT' });
    expect(await screen.findByText('Carregando as conexões')).toBeInTheDocument();
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(4);
    expect(screen.queryByRole('region', { name: 'Resumo das conexões' })).not.toBeInTheDocument();
    expect(await screen.findByRole('region', { name: BLOCK_AURORA.name })).toBeInTheDocument();
    expect(screen.queryByText('Carregando as conexões')).not.toBeInTheDocument();
  });

  it('sem blocos: estado vazio com a chamada para criar o primeiro, sem totais zerados', async () => {
    const user = setupUser();
    await openConnections({ blocks: [] });
    expect(screen.getByRole('heading', { level: 2, name: 'Nenhum bloco de conexão ainda' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Resumo das conexões' })).not.toBeInTheDocument();
    // uma ação principal só: a do estado vazio
    expect(screen.queryByRole('button', { name: 'Novo bloco' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Criar o primeiro bloco' }));
    expect(await screen.findByRole('dialog', { name: 'Novo bloco de conexão' })).toBeInTheDocument();
  });

  it('falha ao carregar: mostra o motivo e deixa tentar de novo', async () => {
    const user = setupUser();
    let fail = true;
    server.use(
      http.get(`*${API}/config`, () => HttpResponse.json(configFixture())),
      http.get(`*${API}/blocks`, () =>
        fail ? apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível.') : HttpResponse.json(blockListFixture(blocksFixture())),
      ),
    );
    renderApp({ route: '/conexoes', session: 'CLIENT' });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar as conexões');
    expect(alert).toHaveTextContent('Serviço indisponível.');
    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('region', { name: BLOCK_AURORA.name })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('em modo de simulação avisa que o login das redes é imitado', async () => {
    await openConnections({ config: { simulation: true } });
    expect(screen.getByText('O login das redes é imitado pelo servidor', { exact: false })).toBeInTheDocument();
  });

  it('sem simulação o aviso não aparece', async () => {
    await openConnections();
    expect(screen.queryByText(/login das redes é imitado/)).not.toBeInTheDocument();
  });

  it('se GET /config falhar, a lista aparece mesmo assim e a API decide ao conectar', async () => {
    mockConnectionsApi();
    server.use(http.get(`*${API}/config`, () => apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível.')));
    renderApp({ route: '/conexoes', session: 'CLIENT' });
    const card = await screen.findByRole('region', { name: BLOCK_CENTRO.name });
    expect(within(card).getByRole('button', { name: /^Conectar Instagram/ })).toBeEnabled();
    expect(card).not.toHaveTextContent('Não configurada');
  });
});

describe('Conexões — criar e renomear bloco', () => {
  it('valida o nome com o schema do contrato antes de chamar a API', async () => {
    const user = setupUser();
    const calls = capture('post', '/blocks', () => HttpResponse.json(blockFixture(), { status: 201 }));
    await openConnections();
    await user.click(screen.getByRole('button', { name: 'Novo bloco' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Novo bloco de conexão' }));
    await waitFor(() => expect(dialog.getByLabelText(/^Nome do bloco/)).toHaveFocus());
    await user.click(dialog.getByRole('button', { name: 'Criar bloco' }));
    expect(await dialog.findByText('Informe o nome do bloco')).toBeInTheDocument();
    await user.type(dialog.getByLabelText(/^Nome do bloco/), '   ');
    await user.click(dialog.getByRole('button', { name: 'Criar bloco' }));
    expect(dialog.getByText('Informe o nome do bloco')).toBeInTheDocument();
    expect(calls).toHaveLength(0);
  });

  it('cria o bloco e recarrega a lista e os totais', async () => {
    const user = setupUser();
    const { state } = await openConnections();
    const created: Block = blockFixture({ id: NEW_BLOCK_ID, name: 'Filial Sul', position: 2 });
    const calls = capture('post', '/blocks', () => {
      state.blocks = [...state.blocks, created];
      return HttpResponse.json(created, { status: 201 });
    });
    await user.click(screen.getByRole('button', { name: 'Novo bloco' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Novo bloco de conexão' }));
    await user.type(dialog.getByLabelText(/^Nome do bloco/), '  Filial Sul  ');
    await user.click(dialog.getByRole('button', { name: 'Criar bloco' }));
    expect(await screen.findByText('Bloco criado')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { name: 'Filial Sul' }, csrf: CSRF, url: '/api/v1/blocks' }]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const card = await screen.findByRole('region', { name: 'Filial Sul' });
    // bloco novo: as quatro redes prontas para conectar
    expect(within(card).getAllByRole('button', { name: /^Conectar / })).toHaveLength(4);
    expect(within(stat('blocks')).getByRole('definition')).toHaveTextContent('3');
  });

  it('nome repetido (BLOCK_NAME_IN_USE) aparece no campo', async () => {
    const user = setupUser();
    capture('post', '/blocks', () => apiError(409, 'BLOCK_NAME_IN_USE', 'Já existe um bloco com este nome.'));
    await openConnections();
    await user.click(screen.getByRole('button', { name: 'Novo bloco' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Novo bloco de conexão' }));
    await user.type(dialog.getByLabelText(/^Nome do bloco/), 'clínica aurora');
    await user.click(dialog.getByRole('button', { name: 'Criar bloco' }));
    expect(await dialog.findByText('Já existe um bloco com este nome.')).toBeInTheDocument();
    expect(dialog.getByLabelText(/^Nome do bloco/)).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Bloco criado')).not.toBeInTheDocument();
  });

  it('renomeia o bloco pelo menu de ações', async () => {
    const user = setupUser();
    const { state } = await openConnections();
    const calls = capture('patch', `/blocks/${BLOCK_CENTRO.id}`, (body) => {
      const renamed: Block = { ...state.blocks[1]!, ...(body as Partial<Block>) };
      state.blocks = [state.blocks[0]!, renamed];
      return HttpResponse.json(renamed);
    });
    await chooseMenuItem(user, screen.getByRole('button', { name: 'Ações do bloco Loja Centro' }), 'Renomear');
    const dialog = within(await screen.findByRole('dialog', { name: 'Renomear bloco' }));
    const name = dialog.getByLabelText(/^Nome do bloco/);
    expect(name).toHaveValue('Loja Centro');
    await user.clear(name);
    await user.type(name, 'Loja Centro e Norte');
    await user.click(dialog.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Bloco renomeado')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { name: 'Loja Centro e Norte' }, csrf: CSRF, url: `/api/v1/blocks/${BLOCK_CENTRO.id}` }]);
    expect(await screen.findByRole('region', { name: 'Loja Centro e Norte' })).toBeInTheDocument();
  });

  it('renomear para um nome que já existe mostra o erro no campo; salvar sem mudar só fecha', async () => {
    const user = setupUser();
    const calls = capture('patch', `/blocks/${BLOCK_CENTRO.id}`, () =>
      apiError(409, 'BLOCK_NAME_IN_USE', 'Já existe um bloco com este nome.'),
    );
    await openConnections();
    const trigger = screen.getByRole('button', { name: 'Ações do bloco Loja Centro' });
    await chooseMenuItem(user, trigger, 'Renomear');
    let dialog = await screen.findByRole('dialog', { name: 'Renomear bloco' });
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);

    await chooseMenuItem(user, trigger, 'Renomear');
    dialog = await screen.findByRole('dialog', { name: 'Renomear bloco' });
    const name = within(dialog).getByLabelText(/^Nome do bloco/);
    await user.clear(name);
    await user.type(name, 'Clínica Aurora');
    await user.click(within(dialog).getByRole('button', { name: 'Salvar' }));
    expect(await within(dialog).findByText('Já existe um bloco com este nome.')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
  });
});

describe('Conexões — apagar bloco', () => {
  it('confirma explicando a consequência e apaga', async () => {
    const user = setupUser();
    const { state } = await openConnections();
    const calls = capture('delete', `/blocks/${BLOCK_AURORA.id}`, () => {
      state.blocks = state.blocks.filter((block) => block.id !== BLOCK_AURORA.id);
      return new HttpResponse(null, { status: 204 });
    });
    await chooseMenuItem(user, screen.getByRole('button', { name: 'Ações do bloco Clínica Aurora' }), 'Apagar bloco');
    const dialog = await screen.findByRole('alertdialog', { name: 'Apagar o bloco Clínica Aurora?' });
    expect(dialog).toHaveTextContent(
      'As contas conectadas neste bloco são desconectadas e os perfis dele saem da seleção de destinos.',
    );
    expect(dialog).toHaveTextContent('O histórico de publicações e as métricas são preservados.');
    expect(dialog).toHaveTextContent('Este bloco tem 3 contas conectadas.');
    // o foco começa em "Cancelar": Enter por engano não apaga
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toHaveFocus());
    expect(calls).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Apagar bloco' }));
    expect(await screen.findByText('Bloco apagado')).toBeInTheDocument();
    expect(calls).toEqual([{ body: undefined, csrf: CSRF, url: `/api/v1/blocks/${BLOCK_AURORA.id}` }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole('region', { name: BLOCK_AURORA.name })).not.toBeInTheDocument());
    expect(screen.getByRole('region', { name: BLOCK_CENTRO.name })).toBeInTheDocument();
    await waitFor(() => expect(within(stat('blocks')).getByRole('definition')).toHaveTextContent('1'));
  });

  it('cancelar mantém o bloco; se a API recusar, o motivo fica na confirmação', async () => {
    const user = setupUser();
    await openConnections();
    const calls = capture('delete', `/blocks/${BLOCK_CENTRO.id}`, () => apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível.'));
    const trigger = screen.getByRole('button', { name: 'Ações do bloco Loja Centro' });
    await chooseMenuItem(user, trigger, 'Apagar bloco');
    let dialog = await screen.findByRole('alertdialog', { name: 'Apagar o bloco Loja Centro?' });
    expect(dialog).not.toHaveTextContent('Este bloco tem');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);

    await chooseMenuItem(user, trigger, 'Apagar bloco');
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Apagar bloco' }));
    expect(await within(dialog).findByText('Serviço indisponível.')).toBeInTheDocument();
    expect(screen.queryByText('Bloco apagado')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(await screen.findByRole('region', { name: BLOCK_CENTRO.name })).toBeInTheDocument();
  });

  it('apagar o último bloco leva ao estado vazio', async () => {
    const user = setupUser();
    const { state } = await openConnections({ blocks: [blockFixture({ ...BLOCK_CENTRO })] });
    capture('delete', `/blocks/${BLOCK_CENTRO.id}`, () => {
      state.blocks = [];
      return new HttpResponse(null, { status: 204 });
    });
    await chooseMenuItem(user, screen.getByRole('button', { name: 'Ações do bloco Loja Centro' }), 'Apagar bloco');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Apagar bloco' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Nenhum bloco de conexão ainda' })).toBeInTheDocument();
  });
});
