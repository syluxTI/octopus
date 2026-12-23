import {
  CSRF_HEADER,
  type AiIntegration,
  type IntegrationsResponse,
  type Network,
  type NetworkIntegration,
} from '@octopus/shared';
import { configure, getConfig, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountFixture, ADMIN_ID, configFixture, CSRF, sessionFixture, workspacesFixture } from '@/test/fixtures';
import { renderApp, type RenderedApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import { checkAiForm, checkNetworkForm } from './integration-form';

type TestUser = ReturnType<typeof userEvent.setup>;
const setupUser = (): TestUser => userEvent.setup({ pointerEventsCheck: 0 });

// ── Dados de exemplo, no formato de contracts/integrations.ts ────────────────
const redirectOf = (network: Network) => `https://octopus.exemplo.com.br/api/v1/oauth/${network.toLowerCase()}/callback`;
const MARINA = { id: ADMIN_ID, name: 'Marina Duarte' };
// 01/12/2026 às 14:30 em Brasília.
const SAVED_AT = '2026-12-01T17:30:00.000Z';
const SECRET = 'segredo-do-aplicativo-novo-9f8e7d';
const AI_KEY = 'chave-da-ia-de-teste-1a2b3c';

function networkFixture(network: Network, overrides: Partial<NetworkIntegration> = {}): NetworkIntegration {
  return {
    network,
    clientId: null,
    secretSet: false,
    configId: null,
    source: 'NONE',
    envFallback: false,
    configured: false,
    redirectUri: redirectOf(network),
    connectedAccounts: 0,
    updatedAt: null,
    updatedBy: null,
    ...overrides,
  };
}

const panelNetwork = (network: Network, overrides: Partial<NetworkIntegration> = {}) =>
  networkFixture(network, {
    clientId: '1029384756',
    secretSet: true,
    source: 'PANEL',
    configured: true,
    updatedAt: SAVED_AT,
    updatedBy: MARINA,
    ...overrides,
  });

const envNetwork = (network: Network, overrides: Partial<NetworkIntegration> = {}) =>
  networkFixture(network, {
    clientId: '5647382910',
    secretSet: true,
    source: 'ENV',
    envFallback: true,
    configured: true,
    ...overrides,
  });

function aiFixture(overrides: Partial<AiIntegration> = {}): AiIntegration {
  return {
    keySet: true,
    source: 'PANEL',
    envFallback: false,
    model: 'modelo-padrao-1',
    modelSource: 'DEFAULT',
    defaultModel: 'modelo-padrao-1',
    updatedAt: SAVED_AT,
    updatedBy: MARINA,
    ...overrides,
  };
}

/** Facebook gravado aqui (3 contas, com chave também no servidor), Instagram do servidor, TikTok sem nada, YouTube aqui. */
function integrationsFixture(overrides: Partial<IntegrationsResponse> = {}): IntegrationsResponse {
  return {
    simulation: false,
    networks: [
      panelNetwork('FACEBOOK', { envFallback: true, connectedAccounts: 3 }),
      envNetwork('INSTAGRAM', { configId: '777000111' }),
      networkFixture('TIKTOK'),
      panelNetwork('YOUTUBE', { clientId: 'cliente-google-1.apps.exemplo', updatedBy: null }),
    ],
    ai: aiFixture(),
    ...overrides,
  };
}

// ── API de mentira ───────────────────────────────────────────────────────────
interface OpenOptions {
  data?: IntegrationsResponse;
  /** Resposta de GET /integrations (padrão: `data`). */
  reply?: () => Response | Promise<Response>;
}

interface IntegrationsState {
  /** Quantas vezes GET /integrations foi chamado. */
  reads: number;
  /** Quantas vezes GET /config foi chamado (Conexões e Publicar dependem dele). */
  configReads: number;
}

function mockIntegrationsApi(options: OpenOptions = {}): IntegrationsState {
  const data = options.data ?? integrationsFixture();
  const state: IntegrationsState = { reads: 0, configReads: 0 };
  server.use(
    http.get(`*${API}/auth/session`, () => HttpResponse.json(sessionFixture('ADMIN'))),
    http.get(`*${API}/workspaces`, () => HttpResponse.json(workspacesFixture)),
    http.get(`*${API}/config`, () => {
      state.configReads += 1;
      return HttpResponse.json(configFixture());
    }),
    http.get(`*${API}/integrations`, () => {
      state.reads += 1;
      return options.reply ? options.reply() : HttpResponse.json(data);
    }),
  );
  return state;
}

async function openIntegrations(options: OpenOptions = {}): Promise<{ app: RenderedApp; state: IntegrationsState }> {
  const state = mockIntegrationsApi(options);
  const app = renderApp({ route: '/configuracoes/integracoes', session: 'ADMIN' });
  // A rota é carregada sob demanda: com a máquina ocupada, o primeiro teste do arquivo pode passar de 1 s.
  await screen.findByRole('heading', { level: 2, name: 'Integrações' }, { timeout: 3000 });
  if (!options.reply) await screen.findByRole('region', { name: 'Inteligência artificial' });
  return { app, state };
}

interface CapturedCall {
  body: unknown;
  csrf: string | null;
  path: string;
}

/** Registra as chamadas a uma rota que altera dados e responde com `reply`. */
function capture(
  method: 'put' | 'post' | 'delete',
  path: string,
  reply: (body: unknown) => Response | Promise<Response>,
): CapturedCall[] {
  const calls: CapturedCall[] = [];
  server.use(
    http[method](`*${API}${path}`, async ({ request }) => {
      const text = await request.text();
      const body: unknown = text ? JSON.parse(text) : undefined;
      calls.push({ body, csrf: request.headers.get(CSRF_HEADER), path: new URL(request.url).pathname });
      return reply(body);
    }),
  );
  return calls;
}

const card = (name: string) => within(screen.getByRole('region', { name }));
const saveButton = (name: string) => card(name).getByRole('button', { name: /^Salvar/ });
const clearButton = (name: string) => card(name).queryByRole('button', { name: /^Apagar o que foi gravado aqui/ });

/** Nenhum campo da tela, nenhuma gravação em memória e nenhum armazenamento do navegador guarda o segredo. */
async function expectSecretGone(app: RenderedApp, secret: string) {
  for (const input of document.querySelectorAll('input')) expect(input.value).not.toContain(secret);
  expect(document.body.innerHTML).not.toContain(secret);
  await waitFor(() =>
    expect(JSON.stringify(app.queryClient.getMutationCache().getAll().map((mutation) => mutation.state.variables))).not.toContain(secret),
  );
  expect(JSON.stringify(app.queryClient.getQueryCache().getAll().map((query) => query.state.data))).not.toContain(secret);
  expect(JSON.stringify({ ...window.localStorage })).not.toContain(secret);
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(secret);
  expect(`${app.router.state.location.pathname}${app.router.state.location.search}`).not.toContain(secret);
}

// Estes testes abrem o app inteiro e esperam respostas com atraso de propósito (botão ocupado, envio duplo):
// com a máquina ocupada por outras suítes, 1 s de espera padrão não basta.
const defaultAsyncTimeout = getConfig().asyncUtilTimeout;
beforeAll(() => configure({ asyncUtilTimeout: 4000 }));
afterAll(() => configure({ asyncUtilTimeout: defaultAsyncTimeout }));
afterEach(() => vi.restoreAllMocks());

describe('Configurações — Integrações: a tela (ADMIN)', () => {
  it('mostra a introdução e um cartão por rede, na ordem da resposta, nas três origens', async () => {
    await openIntegrations();

    const sections = screen.getByRole('navigation', { name: 'Seções das configurações' });
    expect(within(sections).getByRole('link', { name: 'Integrações' })).toHaveAttribute('aria-current', 'page');

    const page = card('Integrações');
    expect(page.getByText(/todas as áreas de trabalho usam as mesmas chaves/)).toBeInTheDocument();
    expect(page.getByText(/ficam guardadas cifradas e não voltam a ser exibidas depois de gravadas/)).toBeInTheDocument();
    expect(page.getByText(/passa a valer em poucos segundos/)).toBeInTheDocument();
    expect(screen.queryByText('Redes em simulação neste servidor')).not.toBeInTheDocument();
    expect(page.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Facebook',
      'Instagram',
      'TikTok',
      'YouTube',
      'Inteligência artificial',
    ]);

    // Gravada no painel: quem e quando (horário de Brasília), identificador em uso e segredo que não volta.
    const facebook = card('Facebook');
    expect(facebook.getByText('Aplicativo da Meta (login do Facebook)')).toBeInTheDocument();
    expect(facebook.getByText('Configurada aqui')).toBeInTheDocument();
    expect(facebook.getByText('Gravada em 01/12/2026 às 14:30 por Marina Duarte.')).toBeInTheDocument();
    expect(facebook.getByLabelText(/^ID do aplicativo \(App ID\)/)).toHaveValue('1029384756');
    const facebookSecret = facebook.getByLabelText(/^Chave secreta do aplicativo \(App Secret\)/);
    expect(facebookSecret).toHaveValue('');
    expect(facebookSecret).toHaveAttribute('type', 'password');
    expect(facebookSecret).toHaveAttribute('autocomplete', 'new-password');
    expect(facebookSecret).not.toBeRequired();
    expect(facebookSecret).toHaveAccessibleDescription(/Já existe uma chave secreta gravada.*Deixe em branco para manter a atual/);
    expect(saveButton('Facebook')).toBeDisabled();
    expect(clearButton('Facebook')).toBeInTheDocument();
    // Quem gravou já saiu do sistema: fica só a data.
    expect(card('YouTube').getByText('Gravada em 01/12/2026 às 14:30.')).toBeInTheDocument();

    // Do servidor: explica de onde vem e que gravar aqui passa a valer no lugar.
    const instagram = card('Instagram');
    expect(instagram.getByText('Configurada no servidor')).toBeInTheDocument();
    expect(instagram.getByText(/A chave do Instagram vem do servidor.*a daqui passa a valer no lugar dela/)).toBeInTheDocument();
    expect(instagram.getByLabelText(/^ID do aplicativo \(App ID\)/)).toHaveValue('5647382910');
    expect(instagram.getByLabelText(/^Chave secreta do aplicativo/)).toHaveAccessibleDescription(
      /Para gravar aqui, cole também a chave secreta/,
    );
    expect(clearButton('Instagram')).not.toBeInTheDocument();

    expect(instagram.getByLabelText(/^ID da configuração de login/)).toHaveValue('777000111');
    expect(facebook.queryByLabelText(/^ID da configuração de login/)).not.toBeInTheDocument();

    // Sem nada: campos vazios e o caminho das chaves já aberto.
    const tiktok = card('TikTok');
    expect(tiktok.getByText('Não configurada')).toBeInTheDocument();
    expect(tiktok.getByText(/ainda não dá para conectar contas do TikTok/)).toBeInTheDocument();
    expect(tiktok.getByLabelText(/^Client Key/)).toHaveValue('');
    expect(tiktok.getByLabelText(/^Client Secret/)).toHaveValue('');
    expect(clearButton('TikTok')).not.toBeInTheDocument();
    expect(tiktok.getByText('Onde encontro estas chaves?').closest('details')).toHaveAttribute('open');
    expect(tiktok.getByText('TikTok for Developers')).toBeInTheDocument();
    const guide = tiktok.getByRole('link', { name: /Guia oficial do TikTok/ });
    expect(guide).toHaveAttribute('href', 'https://developers.tiktok.com/doc/login-kit-web');
    expect(guide).toHaveAttribute('target', '_blank');
    expect(guide).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(card('Facebook').getByText('Onde encontro estas chaves?').closest('details')).not.toHaveAttribute('open');
  });

  it('com a simulação ligada, avisa que as chaves das redes só valem depois e que a da IA vale sempre', async () => {
    await openIntegrations({ data: integrationsFixture({ simulation: true }) });
    const notice = screen.getByText('Redes em simulação neste servidor').closest('[role="status"]') as HTMLElement;
    expect(notice).toHaveTextContent('só passam a valer quando a simulação for desligada no servidor');
    expect(notice).toHaveTextContent('A chave da IA vale sempre.');
  });

  it('enquanto carrega mostra o esqueleto; se falhar, a mensagem da API e "Tentar de novo"', async () => {
    let fail = true;
    const { state } = await openIntegrations({
      reply: async () => {
        await delay(150);
        return fail ? apiError(500, 'INTERNAL_ERROR', 'O servidor não conseguiu ler as integrações.') : HttpResponse.json(integrationsFixture());
      },
    });
    expect(screen.getByText('Carregando as integrações…')).toBeInTheDocument();
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível carregar as integrações');
    expect(alert).toHaveTextContent('O servidor não conseguiu ler as integrações.');
    expect(screen.queryByRole('region', { name: 'Facebook' })).not.toBeInTheDocument();

    fail = false;
    await setupUser().click(within(alert).getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByRole('region', { name: 'Facebook' })).toBeInTheDocument();
    expect(state.reads).toBe(2);
  });

  it('rede com identificador mas sem chave secreta avisa que ainda não dá para conectar', async () => {
    await openIntegrations({
      data: integrationsFixture({
        networks: [envNetwork('FACEBOOK', { secretSet: false, configured: false })],
      }),
    });
    expect(card('Facebook').getByText(/Falta a chave secreta: enquanto ela não for gravada, não dá para conectar contas do Facebook/)).toBeInTheDocument();
  });
});

describe('Configurações — Integrações: gravar o aplicativo de uma rede', () => {
  it('a primeira gravação exige a chave secreta; depois de salvar, o cartão muda e o segredo some da tela', async () => {
    const user = setupUser();
    const { app, state } = await openIntegrations();
    const calls = capture('put', '/integrations/networks/TIKTOK', async (body) => {
      await delay(150);
      return HttpResponse.json(panelNetwork('TIKTOK', { clientId: (body as { clientId: string }).clientId }));
    });
    const tiktok = card('TikTok');
    const key = tiktok.getByLabelText(/^Client Key/);
    const secret = tiktok.getByLabelText(/^Client Secret/);
    expect(secret).toBeRequired();

    // Só o identificador: "Salvar" continua desligado e a ajuda do campo diz que a chave é obrigatória.
    await user.type(key, 'aw1234chave');
    expect(saveButton('TikTok')).toBeDisabled();
    expect(secret).toHaveAccessibleDescription(/Obrigatória\. Depois de gravada, ela não volta a ser exibida\./);
    expect(secret).not.toHaveAttribute('aria-invalid');
    // Passar pelo campo sem preencher mostra o erro; Enter não envia nada.
    await user.click(secret);
    await user.tab();
    expect(await tiktok.findByText('Informe a chave secreta do aplicativo')).toBeInTheDocument();
    expect(secret).toHaveAttribute('aria-invalid', 'true');
    await user.click(key);
    await user.keyboard('{Enter}');
    expect(calls).toHaveLength(0);

    // Colada com espaço e quebra nas pontas: vai limpa.
    await user.click(secret);
    await user.paste(`  ${SECRET} `);
    expect(tiktok.queryByText('Informe a chave secreta do aplicativo')).not.toBeInTheDocument();
    expect(saveButton('TikTok')).toBeEnabled();
    await user.click(saveButton('TikTok'));
    // Segundo clique durante o envio não envia de novo.
    await waitFor(() => expect(saveButton('TikTok')).toHaveAttribute('aria-busy', 'true'));
    await user.click(saveButton('TikTok'));

    expect(await screen.findByText('Chaves do TikTok gravadas')).toBeInTheDocument();
    expect(calls).toEqual([
      { body: { clientId: 'aw1234chave', clientSecret: SECRET }, csrf: CSRF, path: `${API}/integrations/networks/TIKTOK` },
    ]);

    // O cartão mostra a resposta sem reler a tela inteira; Conexões e Publicar releem GET /config.
    expect(tiktok.getByText('Configurada aqui')).toBeInTheDocument();
    expect(tiktok.getByText('Gravada em 01/12/2026 às 14:30 por Marina Duarte.')).toBeInTheDocument();
    expect(tiktok.getByLabelText(/^Client Key/)).toHaveValue('aw1234chave');
    expect(tiktok.getByLabelText(/^Client Secret/)).toHaveValue('');
    expect(tiktok.getByLabelText(/^Client Secret/)).not.toBeRequired();
    expect(saveButton('TikTok')).toBeDisabled();
    expect(clearButton('TikTok')).toBeInTheDocument();
    expect(state.reads).toBe(1);
    await waitFor(() => expect(state.configReads).toBe(2));
    await expectSecretGone(app, SECRET);
  });

  it('com o identificador igual, a chave em branco mantém a gravada: nada a salvar e nenhum segredo no corpo', async () => {
    const user = setupUser();
    await openIntegrations();
    const calls = capture('put', '/integrations/networks/FACEBOOK', () => HttpResponse.json(panelNetwork('FACEBOOK')));
    const facebook = card('Facebook');
    const id = facebook.getByLabelText(/^ID do aplicativo/);

    // Reescrever o mesmo identificador (até com espaços nas pontas) não é mudança: não pede a chave nem envia nada.
    await user.clear(id);
    await user.type(id, ' 1029384756 ');
    expect(facebook.getByLabelText(/^Chave secreta do aplicativo/)).not.toBeRequired();
    expect(facebook.queryByText(/informe a chave secreta/i)).not.toBeInTheDocument();
    expect(saveButton('Facebook')).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(calls).toHaveLength(0);

    // A regra que monta o corpo: sem chave digitada, `clientSecret` nem existe (nunca vai vazio).
    const facebookNow = panelNetwork('FACEBOOK');
    const same = checkNetworkForm(facebookNow, ' 1029384756 ', '');
    expect(same).toMatchObject({ idChanged: false, secretRequired: false, errors: {} });
    expect(same.body).toEqual({ clientId: '1029384756' });
    expect(same.body).not.toHaveProperty('clientSecret');
    // Só a chave nova, com o mesmo identificador: os dois vão.
    expect(checkNetworkForm(facebookNow, '1029384756', SECRET).body).toEqual({ clientId: '1029384756', clientSecret: SECRET });
  });

  it('trocar só a chave secreta envia o identificador de antes e a chave nova, sem pedir confirmação', async () => {
    const user = setupUser();
    const { app } = await openIntegrations();
    const calls = capture('put', '/integrations/networks/FACEBOOK', () =>
      HttpResponse.json(panelNetwork('FACEBOOK', { envFallback: true, connectedAccounts: 3 })),
    );
    const facebook = card('Facebook');
    await user.type(facebook.getByLabelText(/^Chave secreta do aplicativo/), SECRET);
    await user.click(saveButton('Facebook'));
    expect(await screen.findByText('Chaves do Facebook gravadas')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(calls.map((call) => call.body)).toEqual([{ clientId: '1029384756', clientSecret: SECRET }]);
    expect(facebook.getByLabelText(/^Chave secreta do aplicativo/)).toHaveValue('');
    await expectSecretGone(app, SECRET);
  });

  it('Instagram: o ID da configuração de login é obrigatório e pode ser trocado sozinho', async () => {
    const now = panelNetwork('INSTAGRAM', { configId: '777000111' });
    expect(checkNetworkForm(now, '1029384756', '', '').errors.configId).toBe('Informe o ID da configuração de login');
    expect(checkNetworkForm(now, '1029384756', '', '777000111')).toMatchObject({ configChanged: false, errors: {} });

    const user = setupUser();
    const data = integrationsFixture();
    await openIntegrations({ data: { ...data, networks: data.networks.map((item) => (item.network === 'INSTAGRAM' ? now : item)) } });
    const calls = capture('put', '/integrations/networks/INSTAGRAM', () => HttpResponse.json(now));
    const field = card('Instagram').getByLabelText(/^ID da configuração de login/);
    await user.clear(field);
    expect(await card('Instagram').findByText('Informe o ID da configuração de login')).toBeInTheDocument();
    expect(saveButton('Instagram')).toBeDisabled();
    await user.type(field, '888');
    await user.click(saveButton('Instagram'));
    expect(await screen.findByText('Chaves do Instagram gravadas')).toBeInTheDocument();
    expect(calls.map((call) => call.body)).toEqual([{ clientId: '1029384756', configId: '888' }]);
  });

  it('trocar o identificador exige a chave secreta do novo aplicativo', async () => {
    const user = setupUser();
    await openIntegrations();
    const calls = capture('put', '/integrations/networks/YOUTUBE', (body) =>
      HttpResponse.json(panelNetwork('YOUTUBE', { clientId: (body as { clientId: string }).clientId })),
    );
    const youtube = card('YouTube');
    const id = youtube.getByLabelText(/^ID do cliente/);
    const secret = youtube.getByLabelText(/^Chave secreta do cliente/);
    expect(secret).not.toBeRequired();

    await user.clear(id);
    await user.type(id, 'cliente-google-2.apps.exemplo');
    // O motivo aparece na hora, no campo da chave, e "Salvar" fica desligado.
    expect(youtube.getByText('Você trocou o identificador: informe a chave secreta do novo aplicativo')).toBeInTheDocument();
    expect(secret).toBeRequired();
    expect(secret).toHaveAttribute('aria-invalid', 'true');
    expect(saveButton('YouTube')).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(calls).toHaveLength(0);

    await user.type(secret, SECRET);
    expect(youtube.queryByText(/Você trocou o identificador/)).not.toBeInTheDocument();
    await user.click(saveButton('YouTube'));
    expect(await screen.findByText('Chaves do YouTube gravadas')).toBeInTheDocument();
    // Sem contas conectadas, não há o que confirmar.
    expect(calls.map((call) => call.body)).toEqual([{ clientId: 'cliente-google-2.apps.exemplo', clientSecret: SECRET }]);
  });

  it('valor com espaço no meio é recusado na tela, com a mensagem do contrato', async () => {
    const user = setupUser();
    await openIntegrations();
    const tiktok = card('TikTok');
    await user.type(tiktok.getByLabelText(/^Client Key/), 'aw12 34');
    expect(tiktok.getByText('O valor não pode ter espaços nem quebras de linha')).toBeInTheDocument();
    expect(tiktok.getByLabelText(/^Client Key/)).toHaveAttribute('aria-invalid', 'true');
    await user.type(tiktok.getByLabelText(/^Client Secret/), SECRET);
    expect(saveButton('TikTok')).toBeDisabled();

    // "Desfazer" esvazia tudo, inclusive a chave.
    await user.click(tiktok.getByRole('button', { name: /^Desfazer/ }));
    expect(tiktok.getByLabelText(/^Client Key/)).toHaveValue('');
    expect(tiktok.getByLabelText(/^Client Secret/)).toHaveValue('');
    expect(tiktok.queryByText('O valor não pode ter espaços nem quebras de linha')).not.toBeInTheDocument();
  });

  it('o 422 do servidor aparece no campo certo; outros erros viram aviso com a mensagem da API', async () => {
    const user = setupUser();
    await openIntegrations();
    let reply: () => Response = () =>
      apiError(422, 'VALIDATION_ERROR', 'Confira os campos.', {
        details: [{ path: 'clientSecret', message: 'Informe a chave secreta do aplicativo' }],
      });
    const calls = capture('put', '/integrations/networks/INSTAGRAM', () => reply());
    const instagram = card('Instagram');
    const id = instagram.getByLabelText(/^ID do aplicativo \(App ID\)/);
    const secret = instagram.getByLabelText(/^Chave secreta do aplicativo/);

    await user.type(secret, SECRET);
    await user.click(saveButton('Instagram'));
    expect(await instagram.findByText('Informe a chave secreta do aplicativo')).toBeInTheDocument();
    expect(secret).toHaveAttribute('aria-invalid', 'true');
    expect(secret).toHaveFocus();
    expect(id).not.toHaveAttribute('aria-invalid');
    expect(instagram.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Chaves do Instagram gravadas')).not.toBeInTheDocument();
    // Enquanto o campo não muda, o erro fica e "Salvar" continua desligado.
    expect(saveButton('Instagram')).toBeDisabled();

    reply = () =>
      apiError(422, 'VALIDATION_ERROR', 'Confira os campos.', {
        details: [{ path: 'clientId', message: 'Este identificador não é de um app do Instagram' }],
      });
    await user.type(secret, 'x');
    expect(instagram.queryByText('Informe a chave secreta do aplicativo')).not.toBeInTheDocument();
    await user.click(saveButton('Instagram'));
    expect(await instagram.findByText('Este identificador não é de um app do Instagram')).toBeInTheDocument();
    expect(id).toHaveAttribute('aria-invalid', 'true');
    expect(id).toHaveFocus();

    reply = () => apiError(500, 'INTERNAL_ERROR', 'Não foi possível gravar agora. Tente de novo.');
    await user.type(id, '9');
    await user.click(saveButton('Instagram'));
    expect(await instagram.findByRole('alert')).toHaveTextContent('Não foi possível gravar agora. Tente de novo.');
    // O que foi digitado continua lá para tentar de novo.
    expect(secret).toHaveValue(`${SECRET}x`);
    expect(saveButton('Instagram')).toBeEnabled();
    expect(calls).toHaveLength(3);
  });

  it('trocar o identificador de uma rede com contas conectadas pede confirmação e avisa do "Reconectar"', async () => {
    const user = setupUser();
    await openIntegrations();
    const calls = capture('put', '/integrations/networks/FACEBOOK', (body) =>
      HttpResponse.json(panelNetwork('FACEBOOK', { clientId: (body as { clientId: string }).clientId, connectedAccounts: 3 })),
    );
    const facebook = card('Facebook');
    const id = facebook.getByLabelText(/^ID do aplicativo/);
    await user.clear(id);
    await user.type(id, '7777000011');
    await user.type(facebook.getByLabelText(/^Chave secreta do aplicativo/), SECRET);
    await user.click(saveButton('Facebook'));

    const dialog = await screen.findByRole('alertdialog', { name: 'Trocar o aplicativo do Facebook?' });
    expect(dialog).toHaveTextContent('As 3 contas do Facebook conectadas hoje vão pedir "Reconectar": elas pertencem ao aplicativo antigo.');
    expect(calls).toHaveLength(0);

    // Cancelar não envia nada e mantém o que foi digitado.
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);
    expect(id).toHaveValue('7777000011');

    await user.click(saveButton('Facebook'));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Trocar e salvar' }));
    expect(await screen.findByText('Chaves do Facebook gravadas')).toBeInTheDocument();
    expect(calls.map((call) => call.body)).toEqual([{ clientId: '7777000011', clientSecret: SECRET }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(facebook.getByLabelText(/^ID do aplicativo/)).toHaveValue('7777000011');
  });

  it('com a simulação ligada, o aviso de gravação diz que a chave só vale depois', async () => {
    const user = setupUser();
    await openIntegrations({ data: integrationsFixture({ simulation: true }) });
    capture('put', '/integrations/networks/TIKTOK', () => HttpResponse.json(panelNetwork('TIKTOK', { clientId: 'aw99' })));
    await user.type(card('TikTok').getByLabelText(/^Client Key/), 'aw99');
    await user.type(card('TikTok').getByLabelText(/^Client Secret/), SECRET);
    await user.click(saveButton('TikTok'));
    expect(await screen.findByText('Elas passam a valer quando a simulação for desligada no servidor.')).toBeInTheDocument();
  });
});

describe('Configurações — Integrações: apagar o que foi gravado e copiar o endereço de retorno', () => {
  it('apagar com chave também no servidor: a confirmação diz que ela volta a valer e avisa das contas conectadas', async () => {
    const user = setupUser();
    const { state } = await openIntegrations();
    const calls = capture('delete', '/integrations/networks/FACEBOOK', () =>
      HttpResponse.json(envNetwork('FACEBOOK', { connectedAccounts: 3 })),
    );
    await user.click(clearButton('Facebook') as HTMLElement);
    const dialog = await screen.findByRole('alertdialog', { name: 'Apagar as chaves do Facebook gravadas aqui?' });
    expect(dialog).toHaveTextContent('A chave do Facebook configurada no servidor volta a valer.');
    expect(dialog).toHaveTextContent('As 3 contas do Facebook conectadas hoje vão pedir "Reconectar": elas pertencem ao aplicativo antigo.');
    expect(dialog).not.toHaveTextContent('fica sem configuração');
    expect(calls).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: 'Apagar' }));
    expect(await screen.findByText('Chaves do Facebook apagadas')).toBeInTheDocument();
    expect(screen.getByText('A chave configurada no servidor voltou a valer.')).toBeInTheDocument();
    expect(calls).toEqual([{ body: undefined, csrf: CSRF, path: `${API}/integrations/networks/FACEBOOK` }]);

    const facebook = card('Facebook');
    expect(facebook.getByText('Configurada no servidor')).toBeInTheDocument();
    expect(facebook.getByLabelText(/^ID do aplicativo/)).toHaveValue('5647382910');
    expect(clearButton('Facebook')).not.toBeInTheDocument();
    expect(state.reads).toBe(1);
    await waitFor(() => expect(state.configReads).toBe(2));
  });

  it('apagar sem chave no servidor: a confirmação diz que a rede fica sem configuração; cancelar não apaga', async () => {
    const user = setupUser();
    await openIntegrations();
    let fail = true;
    const calls = capture('delete', '/integrations/networks/YOUTUBE', () =>
      fail ? apiError(500, 'INTERNAL_ERROR', 'Não foi possível apagar agora.') : HttpResponse.json(networkFixture('YOUTUBE')),
    );
    await user.click(clearButton('YouTube') as HTMLElement);
    let dialog = await screen.findByRole('alertdialog', { name: 'Apagar as chaves do YouTube gravadas aqui?' });
    expect(dialog).toHaveTextContent('O YouTube fica sem configuração e não dá para conectar contas novas.');
    expect(dialog).not.toHaveTextContent('volta a valer');
    // Nenhuma conta conectada: sem aviso de "Reconectar".
    expect(dialog).not.toHaveTextContent('Reconectar');
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);

    // Falha ao apagar: a mensagem da API fica dentro da confirmação.
    await user.click(clearButton('YouTube') as HTMLElement);
    dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Apagar' }));
    expect(await within(dialog).findByText('Não foi possível apagar agora.')).toBeInTheDocument();
    expect(card('YouTube').getByText('Configurada aqui')).toBeInTheDocument();

    fail = false;
    await user.click(within(dialog).getByRole('button', { name: 'Apagar' }));
    expect(await screen.findByText('Chaves do YouTube apagadas')).toBeInTheDocument();
    expect(screen.getByText('O YouTube ficou sem configuração.')).toBeInTheDocument();
    const youtube = card('YouTube');
    expect(youtube.getByText('Não configurada')).toBeInTheDocument();
    expect(youtube.getByLabelText(/^ID do cliente/)).toHaveValue('');
    expect(clearButton('YouTube')).not.toBeInTheDocument();
  });

  it('o endereço de retorno é só leitura e "Copiar" confirma em texto que copiou', async () => {
    const user = setupUser();
    await openIntegrations();
    const group = within(card('Facebook').getByRole('group', { name: 'Endereço de retorno' }));
    expect(group.getByText(redirectOf('FACEBOOK'))).toBeInTheDocument();
    expect(card('Facebook').getByRole('group', { name: 'Endereço de retorno' })).toHaveAccessibleDescription(
      /precisa estar cadastrado no aplicativo, senão o login do Facebook é recusado/,
    );
    expect(group.getByRole('status')).toBeEmptyDOMElement();

    await user.click(group.getByRole('button', { name: 'Copiar o endereço de retorno do Facebook' }));
    await waitFor(() => expect(group.getByRole('status')).toHaveTextContent('Copiado.'));
    expect(await navigator.clipboard.readText()).toBe(redirectOf('FACEBOOK'));

    // Cada cartão copia o próprio endereço.
    const tiktok = within(card('TikTok').getByRole('group', { name: 'Endereço de retorno' }));
    await user.click(tiktok.getByRole('button', { name: 'Copiar o endereço de retorno do TikTok' }));
    await waitFor(() => expect(tiktok.getByRole('status')).toHaveTextContent('Copiado.'));
    expect(await navigator.clipboard.readText()).toBe(redirectOf('TIKTOK'));
  });

  it('se o navegador não deixar copiar, a tela diz e deixa o endereço selecionado', async () => {
    const user = setupUser();
    await openIntegrations();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('sem permissão'));
    const group = within(card('Instagram').getByRole('group', { name: 'Endereço de retorno' }));
    await user.click(group.getByRole('button', { name: 'Copiar o endereço de retorno do Instagram' }));
    await waitFor(() => expect(group.getByRole('status')).toHaveTextContent('Não deu para copiar sozinho'));
    expect(window.getSelection()?.toString()).toBe(redirectOf('INSTAGRAM'));
  });
});

describe('Configurações — Integrações: inteligência artificial', () => {
  const ai = () => card('Inteligência artificial');
  const aiSave = () => saveButton('Inteligência artificial');
  const testButton = () => ai().getByRole('button', { name: 'Testar chave' });

  it('mostra a situação da chave, o modelo em uso e que sem chave o Octopus continua funcionando', async () => {
    await openIntegrations({
      data: integrationsFixture({
        ai: aiFixture({ keySet: false, source: 'NONE', updatedAt: null, updatedBy: null, model: 'modelo-do-servidor', modelSource: 'ENV' }),
      }),
    });
    expect(ai().getByText('Não configurada')).toBeInTheDocument();
    expect(ai().getByText(/Nenhuma chave da IA configurada/)).toBeInTheDocument();
    expect(ai().getByText(/Sem chave, o Octopus continua funcionando: ele copia o texto-base para cada rede/)).toBeInTheDocument();
    const key = ai().getByLabelText(/^Chave da IA/);
    expect(key).toHaveValue('');
    expect(key).toHaveAttribute('type', 'password');
    expect(key).toHaveAttribute('autocomplete', 'new-password');
    const model = ai().getByLabelText(/^Modelo/);
    expect(model).toHaveValue('modelo-do-servidor');
    expect(model).toHaveAccessibleDescription(/Em uso: modelo-do-servidor \(definido no servidor\)\. O padrão do sistema é modelo-padrao-1\./);
    // Nada gravado aqui: não há o que apagar nem modelo para devolver ao padrão.
    expect(clearButton('Inteligência artificial')).not.toBeInTheDocument();
    expect(ai().queryByRole('button', { name: 'Voltar ao modelo padrão' })).not.toBeInTheDocument();
    // Sem chave não há o que testar.
    expect(testButton()).toBeDisabled();
    expect(ai().getByText('Grave uma chave para poder testar.')).toBeInTheDocument();
  });

  it('salvar a chave envia só `apiKey` e esvazia o campo', async () => {
    const user = setupUser();
    const { app, state } = await openIntegrations({
      data: integrationsFixture({ ai: aiFixture({ keySet: true, source: 'ENV', envFallback: true, updatedAt: null, updatedBy: null }) }),
    });
    const calls = capture('put', '/integrations/ai', async () => {
      await delay(150);
      return HttpResponse.json(aiFixture({ envFallback: true }));
    });
    expect(ai().getByText('Configurada no servidor')).toBeInTheDocument();
    expect(aiSave()).toBeDisabled();

    const key = ai().getByLabelText(/^Chave da IA/);
    await user.type(key, AI_KEY);
    // Mostrar e ocultar a chave digitada, pelo botão que diz de qual chave se trata.
    await user.click(ai().getByRole('button', { name: 'Mostrar a chave da IA' }));
    expect(key).toHaveAttribute('type', 'text');
    await user.click(ai().getByRole('button', { name: 'Ocultar a chave da IA' }));
    expect(key).toHaveAttribute('type', 'password');

    await user.click(aiSave());
    await waitFor(() => expect(aiSave()).toHaveAttribute('aria-busy', 'true'));
    await user.click(aiSave());
    expect(await screen.findByText('Chave da IA gravada')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { apiKey: AI_KEY }, csrf: CSRF, path: `${API}/integrations/ai` }]);

    expect(ai().getByText('Configurada aqui')).toBeInTheDocument();
    expect(ai().getByText('Gravada em 01/12/2026 às 14:30 por Marina Duarte.')).toBeInTheDocument();
    expect(ai().getByLabelText(/^Chave da IA/)).toHaveValue('');
    expect(aiSave()).toBeDisabled();
    expect(state.reads).toBe(1);
    await waitFor(() => expect(state.configReads).toBe(2));
    await expectSecretGone(app, AI_KEY);
  });

  it('salvar só o modelo envia só `model`; a chave gravada é mantida', async () => {
    const user = setupUser();
    await openIntegrations();
    const calls = capture('put', '/integrations/ai', () =>
      HttpResponse.json(aiFixture({ model: 'modelo-escolhido-2', modelSource: 'PANEL' })),
    );
    const model = ai().getByLabelText(/^Modelo/);
    expect(model).toHaveValue('modelo-padrao-1');
    await user.clear(model);
    expect(ai().getByText('Informe o modelo')).toBeInTheDocument();
    expect(aiSave()).toBeDisabled();
    await user.type(model, 'modelo-escolhido-2');
    await user.click(aiSave());

    expect(await screen.findByText('Modelo da IA gravado')).toBeInTheDocument();
    expect(calls.map((call) => call.body)).toEqual([{ model: 'modelo-escolhido-2' }]);
    expect(ai().getByLabelText(/^Modelo/)).toHaveValue('modelo-escolhido-2');
    expect(ai().getByLabelText(/^Modelo/)).toHaveAccessibleDescription(/Em uso: modelo-escolhido-2 \(escolhido aqui\)/);
    expect(ai().getByRole('button', { name: 'Voltar ao modelo padrão' })).toBeInTheDocument();
  });

  it('"Voltar ao modelo padrão" envia `model: null`', async () => {
    const user = setupUser();
    await openIntegrations({
      data: integrationsFixture({ ai: aiFixture({ model: 'modelo-escolhido-2', modelSource: 'PANEL' }) }),
    });
    const calls = capture('put', '/integrations/ai', () => HttpResponse.json(aiFixture()));
    await user.click(ai().getByRole('button', { name: 'Voltar ao modelo padrão' }));

    expect(await screen.findByText('Modelo padrão de volta')).toBeInTheDocument();
    expect(screen.getByText('Modelo em uso: modelo-padrao-1.')).toBeInTheDocument();
    expect(calls.map((call) => call.body)).toEqual([{ model: null }]);
    expect(ai().getByLabelText(/^Modelo/)).toHaveValue('modelo-padrao-1');
    expect(ai().getByLabelText(/^Modelo/)).toHaveAccessibleDescription(/\(padrão do sistema\)/);
    expect(ai().queryByRole('button', { name: 'Voltar ao modelo padrão' })).not.toBeInTheDocument();
  });

  it('o 422 do servidor vai para o campo da chave ou do modelo', async () => {
    const user = setupUser();
    await openIntegrations();
    capture('put', '/integrations/ai', () =>
      apiError(422, 'VALIDATION_ERROR', 'Confira os campos.', {
        details: [
          { path: 'apiKey', message: 'Esta não parece uma chave da Anthropic' },
          { path: 'model', message: 'Modelo desconhecido' },
        ],
      }),
    );
    await user.type(ai().getByLabelText(/^Chave da IA/), AI_KEY);
    await user.type(ai().getByLabelText(/^Modelo/), '-x');
    await user.click(aiSave());
    expect(await ai().findByText('Esta não parece uma chave da Anthropic')).toBeInTheDocument();
    expect(ai().getByText('Modelo desconhecido')).toBeInTheDocument();
    expect(ai().getByLabelText(/^Chave da IA/)).toHaveAttribute('aria-invalid', 'true');
    expect(ai().getByLabelText(/^Chave da IA/)).toHaveFocus();
    expect(ai().getByLabelText(/^Modelo/)).toHaveAttribute('aria-invalid', 'true');
    expect(aiSave()).toBeDisabled();
  });

  it('apagar o que foi gravado: sem chave no servidor, avisa que a adaptação fica desligada', async () => {
    const user = setupUser();
    await openIntegrations({
      data: integrationsFixture({ ai: aiFixture({ model: 'modelo-escolhido-2', modelSource: 'PANEL' }) }),
    });
    const calls = capture('delete', '/integrations/ai', () =>
      HttpResponse.json(aiFixture({ keySet: false, source: 'NONE', updatedAt: null, updatedBy: null })),
    );
    await user.click(clearButton('Inteligência artificial') as HTMLElement);
    const dialog = await screen.findByRole('alertdialog', { name: 'Apagar o que foi gravado aqui para a IA?' });
    expect(dialog).toHaveTextContent('O Octopus fica sem chave da IA: a adaptação automática é desligada e o texto-base passa a ser copiado para cada rede.');
    expect(dialog).toHaveTextContent('O modelo escolhido aqui também é apagado');
    await user.click(within(dialog).getByRole('button', { name: 'Apagar' }));

    expect(await screen.findByText('Chave e modelo da IA apagados daqui')).toBeInTheDocument();
    expect(calls).toHaveLength(1);
    expect(ai().getByText('Não configurada')).toBeInTheDocument();
    expect(ai().getByLabelText(/^Modelo/)).toHaveValue('modelo-padrao-1');
    expect(clearButton('Inteligência artificial')).not.toBeInTheDocument();
  });

  it('apagar com chave também no servidor diz que ela volta a valer', async () => {
    const user = setupUser();
    await openIntegrations({ data: integrationsFixture({ ai: aiFixture({ envFallback: true }) }) });
    await user.click(clearButton('Inteligência artificial') as HTMLElement);
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('A chave da IA configurada no servidor volta a valer.');
    expect(dialog).not.toHaveTextContent('fica sem chave');
  });

  it('"Testar chave" fica ocupado enquanto espera e mostra a frase da API como sucesso ou como erro', async () => {
    const user = setupUser();
    await openIntegrations();
    let ok = true;
    const calls = capture('post', '/integrations/ai/test', async () => {
      await delay(150);
      return HttpResponse.json(
        ok
          ? { ok: true, model: 'modelo-padrao-1', message: 'A Anthropic aceitou a chave e o modelo modelo-padrao-1 respondeu.' }
          : { ok: false, model: 'modelo-padrao-1', message: 'A Anthropic recusou a chave: ela foi revogada ou está errada.' },
      );
    });
    expect(ai().getByText('Confere com a Anthropic se a chave em uso é aceita e se o modelo existe.')).toBeInTheDocument();

    await user.click(testButton());
    await waitFor(() => expect(testButton()).toHaveAttribute('aria-busy', 'true'));
    await user.click(testButton());
    const passed = await ai().findByRole('status');
    expect(passed).toHaveTextContent('Teste aprovado');
    expect(passed).toHaveTextContent('A Anthropic aceitou a chave e o modelo modelo-padrao-1 respondeu.');
    expect(calls).toEqual([{ body: undefined, csrf: CSRF, path: `${API}/integrations/ai/test` }]);

    ok = false;
    await user.click(testButton());
    const failed = await ai().findByRole('alert');
    expect(failed).toHaveTextContent('O teste não passou');
    expect(failed).toHaveTextContent('A Anthropic recusou a chave: ela foi revogada ou está errada.');
    expect(ai().queryByText('Teste aprovado')).not.toBeInTheDocument();
  });

  it('teste sem chave (409) e com muitas tentativas (429) explicam o que houve e quanto esperar', async () => {
    const user = setupUser();
    const { state } = await openIntegrations();
    let reply: () => Response = () => apiError(429, 'RATE_LIMITED', 'Muitas tentativas.', { retryAfterSeconds: 45 });
    capture('post', '/integrations/ai/test', () => reply());

    await user.click(testButton());
    let alert = await ai().findByRole('alert');
    expect(alert).toHaveTextContent('Muitos testes seguidos');
    expect(alert).toHaveTextContent('Espere 45 segundos para testar de novo.');

    reply = () => apiError(409, 'PROVIDER_NOT_CONFIGURED', 'Não há chave da IA configurada para testar.');
    await user.click(testButton());
    await waitFor(() => expect(ai().getByRole('alert')).toHaveTextContent('Não há chave para testar'));
    alert = ai().getByRole('alert');
    expect(alert).toHaveTextContent('Não há chave da IA configurada para testar.');
    // A tela estava desatualizada (a chave sumiu): relê as integrações.
    await waitFor(() => expect(state.reads).toBe(2));
  });

  it('com mudança por salvar, o teste fica desligado: ele confere o que já está gravado', async () => {
    const user = setupUser();
    await openIntegrations();
    await user.type(ai().getByLabelText(/^Chave da IA/), AI_KEY);
    expect(testButton()).toBeDisabled();
    expect(ai().getByText(/Salve as mudanças antes de testar/)).toBeInTheDocument();
    await user.click(ai().getByRole('button', { name: /^Desfazer/ }));
    expect(ai().getByLabelText(/^Chave da IA/)).toHaveValue('');
    expect(testButton()).toBeEnabled();
  });

  it('a regra do formulário da IA envia só o que mudou', () => {
    const current = aiFixture();
    expect(checkAiForm(current, '', 'modelo-padrao-1').body).toBeNull();
    expect(checkAiForm(current, ` ${AI_KEY}\n`, 'modelo-padrao-1').body).toEqual({ apiKey: AI_KEY });
    expect(checkAiForm(current, '', 'outro-modelo').body).toEqual({ model: 'outro-modelo' });
    expect(checkAiForm(current, AI_KEY, 'outro-modelo').body).toEqual({ apiKey: AI_KEY, model: 'outro-modelo' });
    expect(checkAiForm(current, 'chave com espaço', 'modelo-padrao-1')).toMatchObject({
      body: null,
      errors: { apiKey: 'O valor não pode ter espaços nem quebras de linha' },
    });
  });
});

describe('Configurações — Integrações: só ADMIN', () => {
  it('o Cliente não vê a entrada "Integrações" e, pelo endereço, volta para as próprias configurações', async () => {
    let reads = 0;
    server.use(
      http.get(`*${API}/me`, () => HttpResponse.json(accountFixture({ role: 'CLIENT' }))),
      http.get(`*${API}/integrations`, () => {
        reads += 1;
        return apiError(403, 'FORBIDDEN', 'Acesso negado.');
      }),
    );
    const app = renderApp({ route: '/configuracoes/integracoes', session: 'CLIENT' });
    expect(await screen.findByRole('heading', { level: 2, name: 'Minha conta' }, { timeout: 3000 })).toBeInTheDocument();
    expect(app.router.state.location.pathname).toBe('/configuracoes');
    expect(screen.queryByRole('link', { name: 'Integrações' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Integrações' })).not.toBeInTheDocument();
    expect(reads).toBe(0);
  });
});
