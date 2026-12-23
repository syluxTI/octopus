import type { Connection, Profile } from '@octopus/shared';
import { act, screen, waitFor, within } from '@testing-library/react';
import { HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF } from '@/test/fixtures';
import { apiError } from '@/test/server';
import {
  BLOCK_AURORA,
  BLOCK_CENTRO,
  blockFixture,
  connectionFixture,
  connectionId,
  fanpagesFixture,
  profileFixture,
  profileId,
} from './fixtures';
import { officialLoginSettings } from './official-login';
import {
  blockCard,
  capture,
  chooseMenuItem,
  freezeNow,
  networkRow,
  openConnections,
  setupUser,
  spyOnLocationAssign,
} from './test-support';

const LEAVE_GRACE_MS = officialLoginSettings.leaveGraceMs;
beforeEach(() => freezeNow());
afterEach(() => {
  vi.useRealTimers();
  officialLoginSettings.leaveGraceMs = LEAVE_GRACE_MS;
});

const AUTHORIZE_URL = 'https://www.tiktok.com/v2/auth/authorize/?client_key=abc&state=estado-de-uso-unico';

describe('Conexões — conectar pelo login oficial (RF-19)', () => {
  it('cada bloco mostra sempre as quatro redes, na ordem Facebook, Instagram, TikTok, YouTube', async () => {
    await openConnections();
    for (const name of [BLOCK_AURORA.name, BLOCK_CENTRO.name]) {
      const rows = within(within(blockCard(name)).getByRole('list', { name: `Redes do bloco ${name}` })).getAllByRole('group');
      expect(rows.map((row) => within(row).getByRole('heading', { level: 3 }).textContent)).toEqual([
        'Facebook',
        'Instagram',
        'TikTok',
        'YouTube',
      ]);
    }
  });

  it('rede não conectada: explica que o login é o oficial da rede e oferece "Conectar"', async () => {
    await openConnections();
    const tiktok = networkRow(BLOCK_AURORA.name, 'TikTok');
    expect(tiktok).toHaveAttribute('data-state', 'DISCONNECTED');
    expect(tiktok).toHaveTextContent('Não conectado. O login é feito na página oficial do TikTok.');
    expect(within(tiktok).getByRole('button', { name: 'Conectar TikTok ao bloco Clínica Aurora' })).toBeEnabled();
    expect(networkRow(BLOCK_CENTRO.name, 'Facebook')).toHaveTextContent(
      'O login é feito na página oficial do Facebook; depois você escolhe até 5 fanpages.',
    );
  });

  it('"Conectar" pede o endereço à API e leva o navegador ao login oficial da rede', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    const calls = capture('post', `/blocks/${BLOCK_AURORA.id}/connections/tiktok/authorize`, () =>
      HttpResponse.json({ authorizeUrl: AUTHORIZE_URL }),
    );
    await openConnections();
    const button = within(networkRow(BLOCK_AURORA.name, 'TikTok')).getByRole('button', { name: /^Conectar TikTok/ });
    await user.click(button);
    await waitFor(() => expect(assign).toHaveBeenCalledWith(AUTHORIZE_URL));
    expect(calls).toEqual([
      { body: undefined, csrf: CSRF, url: `/api/v1/blocks/${BLOCK_AURORA.id}/connections/tiktok/authorize` },
    ]);
    // enquanto o navegador sai para a rede, o botão continua em espera: um segundo clique não repete o pedido
    expect(button).toHaveAttribute('aria-busy', 'true');
    await user.click(button);
    expect(calls).toHaveLength(1);
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it('ao voltar do login da rede com a página restaurada pelo navegador (pageshow), o botão sai da espera', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    const calls = capture('post', `/blocks/${BLOCK_AURORA.id}/connections/tiktok/authorize`, () =>
      HttpResponse.json({ authorizeUrl: AUTHORIZE_URL }),
    );
    await openConnections();
    const button = within(networkRow(BLOCK_AURORA.name, 'TikTok')).getByRole('button', { name: /^Conectar TikTok/ });
    await user.click(button);
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(button).toHaveAttribute('aria-busy', 'true');

    // "Voltar" no navegador: a página reaparece como estava, sem recarregar.
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });

    expect(button).not.toHaveAttribute('aria-busy');
    await user.click(button);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(assign).toHaveBeenCalledTimes(2);
  });

  it('se a saída é cancelada (o navegador perguntou "sair do site?") e a página continua visível, o botão volta a aceitar o clique', async () => {
    officialLoginSettings.leaveGraceMs = 60;
    const user = setupUser();
    const assign = spyOnLocationAssign();
    const calls = capture('post', `/blocks/${BLOCK_AURORA.id}/connections/tiktok/authorize`, () =>
      HttpResponse.json({ authorizeUrl: AUTHORIZE_URL }),
    );
    await openConnections();
    const button = within(networkRow(BLOCK_AURORA.name, 'TikTok')).getByRole('button', { name: /^Conectar TikTok/ });
    await user.click(button);
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(button).toHaveAttribute('aria-busy', 'true');

    // O navegador não saiu (o espião não navega, como quando a pessoa cancela a saída): passado o prazo, libera.
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'), { timeout: 2000 });
    await user.click(button);
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('"Reconectar" também sai da espera quando a pessoa continua na página', async () => {
    officialLoginSettings.leaveGraceMs = 60;
    const user = setupUser();
    const assign = spyOnLocationAssign();
    const calls = capture('post', `/connections/${connectionId('INSTAGRAM')}/reconnect`, () =>
      HttpResponse.json({ authorizeUrl: 'https://www.instagram.com/oauth/authorize?state=reconectar' }),
    );
    await openConnections();
    const reconnect = within(networkRow(BLOCK_AURORA.name, 'Instagram')).getByRole('button', {
      name: 'Reconectar Instagram do bloco Clínica Aurora',
    });
    await user.click(reconnect);
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(reconnect).toHaveAttribute('aria-busy', 'true');

    await waitFor(() => expect(reconnect).not.toHaveAttribute('aria-busy'), { timeout: 2000 });
    await user.click(reconnect);
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it('se a API recusar, mostra o motivo e não sai da página', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    capture('post', `/blocks/${BLOCK_CENTRO.id}/connections/instagram/authorize`, () =>
      apiError(409, 'NETWORK_ALREADY_CONNECTED', 'Este bloco já tem uma conta do Instagram.'),
    );
    await openConnections();
    await user.click(within(networkRow(BLOCK_CENTRO.name, 'Instagram')).getByRole('button', { name: /^Conectar Instagram/ }));
    expect(await screen.findByText('Não foi possível abrir o login do Instagram')).toBeInTheDocument();
    expect(screen.getByText('Este bloco já tem uma conta do Instagram.')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('não segue um endereço que não seja http(s)', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    capture('post', `/blocks/${BLOCK_CENTRO.id}/connections/youtube/authorize`, () =>
      HttpResponse.json({ authorizeUrl: 'javascript:alert(1)' }),
    );
    await openConnections();
    await user.click(within(networkRow(BLOCK_CENTRO.name, 'YouTube')).getByRole('button', { name: /^Conectar YouTube/ }));
    expect(await screen.findByText('O servidor devolveu um endereço de login inválido. Tente de novo.')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('rede fora de networksConfigured: linha desabilitada com "não configurada neste servidor"', async () => {
    await openConnections({ config: { networksConfigured: ['INSTAGRAM', 'YOUTUBE'] } });
    const tiktok = networkRow(BLOCK_CENTRO.name, 'TikTok');
    expect(tiktok).toHaveAttribute('data-state', 'NOT_CONFIGURED');
    expect(tiktok).toHaveTextContent('Não configurada neste servidor.');
    // O Cliente não configura redes: o texto manda procurar o administrador, sem link.
    expect(tiktok).toHaveTextContent('Peça ao administrador do Octopus para cadastrar o aplicativo do TikTok.');
    expect(within(tiktok).queryByRole('link')).not.toBeInTheDocument();
    expect(within(tiktok).getByRole('button', { name: /^Conectar TikTok/ })).toBeDisabled();
    expect(within(networkRow(BLOCK_CENTRO.name, 'Facebook')).getByRole('button', { name: /^Conectar Facebook/ })).toBeDisabled();
    // as redes configuradas continuam disponíveis
    const instagram = networkRow(BLOCK_CENTRO.name, 'Instagram');
    expect(instagram).not.toHaveTextContent('Não configurada');
    expect(within(instagram).getByRole('button', { name: /^Conectar Instagram/ })).toBeEnabled();
  });

  it('rede não configurada: o ADMIN recebe o caminho para Configurações → Integrações', async () => {
    await openConnections({ session: 'ADMIN', config: { networksConfigured: ['YOUTUBE'] } });
    const tiktok = networkRow(BLOCK_CENTRO.name, 'TikTok');
    expect(tiktok).toHaveTextContent(
      'Não configurada neste servidor. Cadastre o aplicativo do TikTok em Configurações → Integrações.',
    );
    expect(within(tiktok).getByRole('link', { name: 'Configurações → Integrações' })).toHaveAttribute(
      'href',
      '/configuracoes/integracoes',
    );
    expect(within(tiktok).getByRole('button', { name: /^Conectar TikTok/ })).toBeDisabled();

    // Conexão expirada de uma rede sem aplicativo: o mesmo caminho, junto do "Reconectar" desligado.
    const instagram = networkRow(BLOCK_AURORA.name, 'Instagram');
    const attention = instagram.querySelector<HTMLElement>('[data-part="attention"]') as HTMLElement;
    expect(attention).toHaveTextContent(
      'O Instagram não está configurado neste servidor: não é possível reconectar agora. Cadastre o aplicativo do Instagram em Configurações → Integrações.',
    );
    expect(within(attention).getByRole('link', { name: 'Configurações → Integrações' })).toHaveAttribute(
      'href',
      '/configuracoes/integracoes',
    );
    expect(within(instagram).getByRole('button', { name: /^Reconectar Instagram/ })).toBeDisabled();
  });

  it('conexão expirada de rede não configurada: o Cliente é orientado a procurar o administrador', async () => {
    await openConnections({ config: { networksConfigured: ['YOUTUBE'] } });
    const attention = networkRow(BLOCK_AURORA.name, 'Instagram').querySelector<HTMLElement>('[data-part="attention"]') as HTMLElement;
    expect(attention).toHaveTextContent(
      'O Instagram não está configurado neste servidor: não é possível reconectar agora. Peça ao administrador do Octopus para cadastrar o aplicativo do Instagram.',
    );
    expect(within(attention).queryByRole('link')).not.toBeInTheDocument();
  });
});

describe('Conexões — situação da conexão (RF-20)', () => {
  it('conexão ativa: conta, usuário, pílula "Ativa" e nenhuma cor de alerta', async () => {
    await openConnections({
      blocks: [blockFixture({ connections: [connectionFixture('TIKTOK')] })],
    });
    const tiktok = networkRow(BLOCK_AURORA.name, 'TikTok');
    expect(tiktok).toHaveAttribute('data-state', 'ACTIVE');
    const account = tiktok.querySelector('[data-part="account"]');
    expect(account).toHaveTextContent('Clínica Aurora @clinica.aurora');
    expect(within(tiktok).getByText('Ativa').closest('[data-tone]')).toHaveAttribute('data-tone', 'success');
    expect(tiktok).toHaveTextContent('Conectada em 02/11/2026 · verificada hoje às 10:12');
    expect(within(tiktok).getByRole('img', { name: 'TikTok' })).not.toHaveAttribute('data-alert');
    expect(tiktok.querySelector('[data-part="attention"]')).toBeNull();
    expect(within(tiktok).queryByRole('button', { name: /^Reconectar/ })).not.toBeInTheDocument();
    expect(tiktok.innerHTML).not.toMatch(/alert/);
  });

  it('conexão expirada: motivo legível, alerta laranja no ícone e "Reconectar" em destaque', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    const calls = capture('post', `/connections/${connectionId('INSTAGRAM')}/reconnect`, () =>
      HttpResponse.json({ authorizeUrl: 'https://www.instagram.com/oauth/authorize?state=reconectar' }),
    );
    await openConnections();
    const instagram = networkRow(BLOCK_AURORA.name, 'Instagram');
    expect(instagram).toHaveAttribute('data-state', 'EXPIRED');
    expect(within(instagram).getByText('Expirada').closest('[data-tone]')).toHaveAttribute('data-tone', 'alert');
    const badge = within(instagram).getByRole('img', { name: 'Instagram (requer atenção)' });
    expect(badge.querySelector('[data-part="alert"]')).toHaveClass('text-alert');
    const attention = instagram.querySelector<HTMLElement>('[data-part="attention"]');
    expect(attention).toHaveTextContent('O Instagram encerrou o acesso desta conta. Reconecte para voltar a publicar.');
    expect(attention).toHaveClass('bg-alert-soft');

    const reconnect = within(instagram).getByRole('button', { name: 'Reconectar Instagram do bloco Clínica Aurora' });
    expect(reconnect).toHaveClass('bg-action');
    await user.click(reconnect);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://www.instagram.com/oauth/authorize?state=reconectar'));
    expect(calls).toEqual([{ body: undefined, csrf: CSRF, url: `/api/v1/connections/${connectionId('INSTAGRAM')}/reconnect` }]);
  });

  it('conexão com erro sem motivo informado: mostra um motivo padrão e o mesmo destaque', async () => {
    await openConnections({
      blocks: [blockFixture({ connections: [connectionFixture('YOUTUBE', { status: 'ERROR', statusReason: null })] })],
    });
    const youtube = networkRow(BLOCK_AURORA.name, 'YouTube');
    expect(within(youtube).getByText('Com erro')).toBeInTheDocument();
    expect(youtube.querySelector('[data-part="attention"]')).toHaveTextContent(
      'A rede recusou o acesso a esta conta. Verifique de novo ou reconecte.',
    );
    expect(within(youtube).getByRole('img', { name: 'YouTube (requer atenção)' })).toBeInTheDocument();
    expect(within(youtube).getByRole('button', { name: /^Reconectar YouTube/ })).toBeInTheDocument();
    expect(within(blockCard(BLOCK_AURORA.name)).getByText('1 conexão pede atenção')).toBeInTheDocument();
  });

  it('"Reconectar" também está no menu da conexão ativa', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    capture('post', `/connections/${connectionId('YOUTUBE')}/reconnect`, () =>
      HttpResponse.json({ authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=yt' }),
    );
    await openConnections();
    const youtube = networkRow(BLOCK_AURORA.name, 'YouTube');
    await chooseMenuItem(user, within(youtube).getByRole('button', { name: 'Ações do YouTube no bloco Clínica Aurora' }), 'Reconectar');
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?state=yt'));
  });

  it('prazo para reconectar: data de Brasília; vira aviso (sem laranja) quando falta pouco', async () => {
    await openConnections({
      blocks: [
        blockFixture({
          connections: [
            // 16/01/2027 às 02:00 UTC = 15/01/2027 às 23:00 em Brasília
            connectionFixture('TIKTOK', { reconnectBy: '2027-01-16T02:00:00.000Z' }),
            // daqui a 3 dias
            connectionFixture('YOUTUBE', { reconnectBy: '2026-12-05T18:00:00.000Z' }),
            connectionFixture('INSTAGRAM', { reconnectBy: null }),
          ],
        }),
      ],
    });
    const far = networkRow(BLOCK_AURORA.name, 'TikTok').querySelector('[data-part="deadline"]');
    expect(far).toHaveTextContent('Reconectar até 15/01/2027');
    expect(far).not.toHaveAttribute('data-soon');

    const soon = networkRow(BLOCK_AURORA.name, 'YouTube').querySelector('[data-part="deadline"]');
    expect(soon).toHaveTextContent('Reconectar até 05/12/2026 · faltam 3 dias');
    expect(soon).toHaveAttribute('data-soon', 'true');
    expect(soon).toHaveClass('bg-warm-soft');
    expect(networkRow(BLOCK_AURORA.name, 'YouTube').innerHTML).not.toMatch(/alert/);

    expect(networkRow(BLOCK_AURORA.name, 'Instagram').querySelector('[data-part="deadline"]')).toBeNull();
  });

  it('"Verificar agora" consulta a rede e atualiza a situação na linha', async () => {
    const user = setupUser();
    const { state } = await openConnections();
    const checked: Connection = connectionFixture('YOUTUBE', {
      status: 'EXPIRED',
      statusReason: 'O Google revogou o acesso ao canal.',
      lastCheckedAt: '2026-12-02T15:00:00.000Z',
    });
    const calls = capture('post', `/connections/${connectionId('YOUTUBE')}/check`, () => {
      state.blocks = [
        blockFixture({ connections: state.blocks[0]!.connections.map((item) => (item.id === checked.id ? checked : item)) }),
        state.blocks[1]!,
      ];
      return HttpResponse.json(checked);
    });
    const youtube = networkRow(BLOCK_AURORA.name, 'YouTube');
    expect(within(youtube).getByText('Ativa')).toBeInTheDocument();
    await chooseMenuItem(user, within(youtube).getByRole('button', { name: /^Ações do YouTube/ }), 'Verificar agora');
    expect(await screen.findByText('YouTube: conexão expirada')).toBeInTheDocument();
    expect(calls).toEqual([{ body: undefined, csrf: CSRF, url: `/api/v1/connections/${connectionId('YOUTUBE')}/check` }]);
    const after = networkRow(BLOCK_AURORA.name, 'YouTube');
    expect(await within(after).findByText('Expirada')).toBeInTheDocument();
    expect(after.querySelector('[data-part="attention"]')).toHaveTextContent('O Google revogou o acesso ao canal.');
    // o total do cabeçalho acompanha (a lista é relida)
    await waitFor(() =>
      expect(document.querySelector('[data-stat="attention"] dd')).toHaveTextContent('2'),
    );
  });

  it('"Verificar agora" com a conexão em ordem avisa que está ativa', async () => {
    const user = setupUser();
    const { state } = await openConnections();
    const checked = connectionFixture('YOUTUBE', { lastCheckedAt: '2026-12-02T15:00:00.000Z' });
    capture('post', `/connections/${connectionId('YOUTUBE')}/check`, () => {
      state.blocks = [
        blockFixture({ connections: state.blocks[0]!.connections.map((item) => (item.id === checked.id ? checked : item)) }),
        state.blocks[1]!,
      ];
      return HttpResponse.json(checked);
    });
    await chooseMenuItem(
      user,
      within(networkRow(BLOCK_AURORA.name, 'YouTube')).getByRole('button', { name: /^Ações do YouTube/ }),
      'Verificar agora',
    );
    expect(await screen.findByText('YouTube: conexão ativa')).toBeInTheDocument();
    expect(await within(networkRow(BLOCK_AURORA.name, 'YouTube')).findByText(/verificada hoje às 12:00/)).toBeInTheDocument();
  });

  it('se a verificação falhar, mostra o motivo', async () => {
    const user = setupUser();
    await openConnections();
    capture('post', `/connections/${connectionId('YOUTUBE')}/check`, () =>
      apiError(502, 'PROVIDER_ERROR', 'O YouTube não respondeu.'),
    );
    await chooseMenuItem(
      user,
      within(networkRow(BLOCK_AURORA.name, 'YouTube')).getByRole('button', { name: /^Ações do YouTube/ }),
      'Verificar agora',
    );
    expect(await screen.findByText('Não foi possível verificar o YouTube')).toBeInTheDocument();
    expect(screen.getByText('O YouTube não respondeu.')).toBeInTheDocument();
  });
});

describe('Conexões — Facebook com o acesso da conta vencido (accountAccessExpired)', () => {
  const expiredAccess = (overrides: Partial<Connection> = {}) =>
    blockFixture({
      connections: [connectionFixture('FACEBOOK', { accountAccessExpired: true, profiles: fanpagesFixture(), ...overrides })],
    });
  const RECONNECT_PATH = `/connections/${connectionId('FACEBOOK')}/reconnect`;
  const LOGIN_URL = 'https://www.facebook.com/v25.0/dialog/oauth?state=reconectar-conta';

  it('avisa sem tom de erro (as fanpages continuam publicando) e oferece reconectar', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    const calls = capture('post', RECONNECT_PATH, () => HttpResponse.json({ authorizeUrl: LOGIN_URL }));
    await openConnections({ blocks: [expiredAccess()] });
    const facebook = networkRow(BLOCK_AURORA.name, 'Facebook');

    // a conexão segue ativa: nada do laranja de alerta, nem na linha nem nos totais
    expect(facebook).toHaveAttribute('data-state', 'ACTIVE');
    expect(within(facebook).getByText('Ativa')).toBeInTheDocument();
    expect(within(facebook).getByRole('img', { name: 'Facebook' })).not.toHaveAttribute('data-alert');
    expect(facebook.querySelector('[data-part="attention"]')).not.toBeInTheDocument();
    expect(facebook.querySelector('[class*="alert"]')).not.toBeInTheDocument();
    expect(within(blockCard(BLOCK_AURORA.name)).queryByText(/pede atenção/)).not.toBeInTheDocument();

    const notice = facebook.querySelector<HTMLElement>('[data-part="account-access"]');
    expect(notice).toHaveClass('bg-warm-soft');
    expect(notice).not.toHaveAttribute('role', 'alert');
    expect(notice).toHaveTextContent('O acesso da conta do Facebook venceu.');
    expect(notice).toHaveTextContent('As fanpages escolhidas continuam publicando');
    expect(notice).toHaveTextContent('para listar ou trocar fanpages, reconecte');
    // as fanpages continuam na linha, com o interruptor de sempre
    expect(facebook).toHaveTextContent('Fanpages: 2 de 5');
    expect(within(facebook).getAllByRole('switch')).toHaveLength(2);

    const reconnect = within(notice!).getByRole('button', { name: 'Reconectar Facebook do bloco Clínica Aurora' });
    expect(reconnect).not.toHaveClass('bg-action');
    await user.click(reconnect);
    await waitFor(() => expect(assign).toHaveBeenCalledWith(LOGIN_URL));
    expect(calls).toEqual([{ body: undefined, csrf: CSRF, url: `/api/v1${RECONNECT_PATH}` }]);
  });

  it('"Escolher fanpages" vai direto para o login oficial, sem abrir a lista que a rede recusaria', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    const calls = capture('post', RECONNECT_PATH, () => HttpResponse.json({ authorizeUrl: LOGIN_URL }));
    await openConnections({ blocks: [expiredAccess()] });
    const facebook = networkRow(BLOCK_AURORA.name, 'Facebook');
    await user.click(
      within(facebook).getByRole('button', { name: 'Escolher fanpages do bloco Clínica Aurora (reconectar o Facebook antes)' }),
    );
    await waitFor(() => expect(assign).toHaveBeenCalledWith(LOGIN_URL));
    expect(calls).toHaveLength(1);
    // GET /connections/:id/facebook-pages não é chamado (o servidor de teste recusaria a rota sem resposta)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('se a API recusar a reconexão, mostra o motivo e fica na página', async () => {
    const user = setupUser();
    const assign = spyOnLocationAssign();
    capture('post', RECONNECT_PATH, () => apiError(502, 'PROVIDER_ERROR', 'O Facebook não respondeu. Tente de novo.'));
    await openConnections({ blocks: [expiredAccess()] });
    await user.click(
      within(networkRow(BLOCK_AURORA.name, 'Facebook')).getByRole('button', { name: /^Escolher fanpages/ }),
    );
    expect(await screen.findByText('O Facebook não respondeu. Tente de novo.')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('conexão expirada de fato: vale o alerta da conexão, sem repetir o aviso da conta', async () => {
    await openConnections({
      blocks: [expiredAccess({ status: 'EXPIRED', statusReason: 'O Facebook encerrou o acesso. Reconecte para voltar a publicar.' })],
    });
    const facebook = networkRow(BLOCK_AURORA.name, 'Facebook');
    expect(facebook.querySelector('[data-part="attention"]')).toHaveTextContent('O Facebook encerrou o acesso.');
    expect(facebook.querySelector('[data-part="account-access"]')).not.toBeInTheDocument();
    expect(within(facebook).getAllByRole('button', { name: 'Reconectar Facebook do bloco Clínica Aurora' })).toHaveLength(1);
  });

  it('sem o aviso quando a conta está em ordem, e nunca em outra rede', async () => {
    await openConnections({
      blocks: [
        blockFixture({
          connections: [
            connectionFixture('FACEBOOK', { profiles: fanpagesFixture() }),
            // a marca só vale para o Facebook: em outra rede é ignorada
            connectionFixture('YOUTUBE', { accountAccessExpired: true }),
          ],
        }),
      ],
    });
    expect(blockCard(BLOCK_AURORA.name).querySelector('[data-part="account-access"]')).not.toBeInTheDocument();
    expect(
      within(networkRow(BLOCK_AURORA.name, 'Facebook')).getByRole('button', { name: 'Escolher fanpages do bloco Clínica Aurora' }),
    ).toBeInTheDocument();
  });
});

describe('Conexões — desconectar (RF-21)', () => {
  it('pede confirmação explicando a consequência e desconecta', async () => {
    const user = setupUser();
    const { state } = await openConnections();
    const calls = capture('delete', `/connections/${connectionId('YOUTUBE')}`, () => {
      state.blocks = [
        blockFixture({ connections: state.blocks[0]!.connections.filter((item) => item.network !== 'YOUTUBE') }),
        state.blocks[1]!,
      ];
      return new HttpResponse(null, { status: 204 });
    });
    const trigger = within(networkRow(BLOCK_AURORA.name, 'YouTube')).getByRole('button', { name: /^Ações do YouTube/ });
    await chooseMenuItem(user, trigger, 'Desconectar');
    const dialog = await screen.findByRole('alertdialog', { name: 'Desconectar o YouTube?' });
    expect(dialog).toHaveTextContent('A conta Marina Duarte sai do bloco Clínica Aurora');
    expect(dialog).toHaveTextContent('os perfis dela deixam de aparecer na seleção de destinos');
    expect(dialog).toHaveTextContent('O histórico de publicações e as métricas são preservados');
    expect(calls).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));
    expect(await screen.findByText('YouTube desconectado')).toBeInTheDocument();
    expect(calls).toEqual([{ body: undefined, csrf: CSRF, url: `/api/v1/connections/${connectionId('YOUTUBE')}` }]);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // a rede volta a ficar disponível para conectar
    const youtube = networkRow(BLOCK_AURORA.name, 'YouTube');
    expect(await within(youtube).findByRole('button', { name: /^Conectar YouTube/ })).toBeInTheDocument();
    expect(youtube).toHaveAttribute('data-state', 'DISCONNECTED');
  });

  it('cancelar não desconecta; se a API recusar, o motivo fica na confirmação', async () => {
    const user = setupUser();
    await openConnections();
    const calls = capture('delete', `/connections/${connectionId('YOUTUBE')}`, () =>
      apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível.'),
    );
    const trigger = within(networkRow(BLOCK_AURORA.name, 'YouTube')).getByRole('button', { name: /^Ações do YouTube/ });
    await chooseMenuItem(user, trigger, 'Desconectar');
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(calls).toHaveLength(0);

    await chooseMenuItem(user, trigger, 'Desconectar');
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: 'Desconectar' }));
    expect(await within(dialog).findByText('Serviço indisponível.')).toBeInTheDocument();
    expect(screen.queryByText('YouTube desconectado')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(within(networkRow(BLOCK_AURORA.name, 'YouTube')).getByText('Ativa')).toBeInTheDocument();
  });
});

describe('Conexões — perfis da conexão', () => {
  const profilesOf = (network: string) =>
    within(networkRow(BLOCK_AURORA.name, network)).getByRole('list', { name: `Perfis do ${network} no bloco Clínica Aurora` });
  const profileItem = (network: string, id: string) => {
    const item = profilesOf(network).querySelector<HTMLElement>(`[data-profile="${id}"]`);
    if (!item) throw new Error(`perfil ${id} não está na linha do ${network}`);
    return item;
  };

  it('Instagram e TikTok mostram o perfil único, com usuário, seguidores e destino', async () => {
    await openConnections({
      blocks: [blockFixture({ connections: [connectionFixture('INSTAGRAM'), connectionFixture('TIKTOK')] })],
    });
    const instagram = within(profilesOf('Instagram')).getAllByRole('listitem').filter((item) => item.hasAttribute('data-profile'));
    expect(instagram).toHaveLength(1);
    expect(instagram[0]).toHaveTextContent('Clínica Aurora');
    expect(instagram[0]).toHaveTextContent('@clinicaaurora · 12,4 mil seguidores');
    expect(within(instagram[0]!).getByRole('list', { name: 'Destinos de Clínica Aurora' })).toHaveTextContent('Instagram · Reels');
    expect(within(instagram[0]!).getByRole('link', { name: 'Abrir Clínica Aurora no Instagram (nova aba)' })).toHaveAttribute(
      'href',
      'https://www.instagram.com/clinicaaurora/',
    );
    const tiktok = within(profilesOf('TikTok')).getByRole('list', { name: 'Destinos de Clínica Aurora' });
    expect(within(tiktok).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['TikTok · Vídeo']);
  });

  it('o canal do YouTube mostra os dois destinos que atende: YouTube e Shorts', async () => {
    await openConnections();
    const channel = profileItem('YouTube', profileId('YOUTUBE'));
    expect(channel).toHaveTextContent('Canal Aurora');
    expect(channel).toHaveTextContent('@canalaurora · 1 inscrito');
    const destinations = within(channel).getByRole('list', { name: 'Destinos de Canal Aurora' });
    expect(within(destinations).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'YouTube · Vídeo',
      'YouTube Shorts',
    ]);
    // um canal, um interruptor: vale para os dois destinos
    expect(within(channel).getAllByRole('switch')).toHaveLength(1);
  });

  it('Facebook mostra as fanpages escolhidas e o contador "x de 5"', async () => {
    await openConnections();
    const facebook = networkRow(BLOCK_AURORA.name, 'Facebook');
    expect(facebook).toHaveTextContent('Fanpages: 2 de 5');
    const pages = within(profilesOf('Facebook')).getAllByRole('listitem').filter((item) => item.hasAttribute('data-profile'));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveTextContent('Clínica Aurora');
    expect(pages[1]).toHaveTextContent('Aurora Estética');
    expect(within(facebook).getByRole('button', { name: 'Escolher fanpages do bloco Clínica Aurora' })).toBeInTheDocument();
  });

  it('Facebook sem fanpages: avisa e destaca "Escolher fanpages"', async () => {
    await openConnections({ blocks: [blockFixture({ connections: [connectionFixture('FACEBOOK')] })] });
    const facebook = networkRow(BLOCK_AURORA.name, 'Facebook');
    expect(facebook).toHaveTextContent('Fanpages: 0 de 5');
    expect(facebook).toHaveTextContent('Nenhuma fanpage escolhida. Escolha até 5 para publicar no Facebook por este bloco.');
    expect(within(facebook).getByRole('button', { name: /^Escolher fanpages/ })).toHaveClass('bg-action');
    expect(within(facebook).queryByRole('switch')).not.toBeInTheDocument();
  });

  it('perfis sem conta por trás (connected: false) não aparecem na linha', async () => {
    await openConnections({
      blocks: [
        blockFixture({
          connections: [
            connectionFixture('FACEBOOK', {
              profiles: [...fanpagesFixture(), profileFixture('FACEBOOK', { id: profileId('FACEBOOK', 3), name: 'Página antiga', connected: false, enabled: false })],
            }),
          ],
        }),
      ],
    });
    expect(networkRow(BLOCK_AURORA.name, 'Facebook')).toHaveTextContent('Fanpages: 2 de 5');
    expect(screen.queryByText('Página antiga')).not.toBeInTheDocument();
  });

  it('o interruptor desliga o perfil na seleção de destinos (PATCH /profiles/:id) e explica o efeito', async () => {
    const user = setupUser();
    const { state } = await openConnections();
    const calls = capture('patch', `/profiles/${profileId('YOUTUBE')}`, (body) => {
      const updated: Profile = profileFixture('YOUTUBE', body as Partial<Profile>);
      state.blocks = [
        blockFixture({
          connections: state.blocks[0]!.connections.map((item) =>
            item.network === 'YOUTUBE' ? { ...item, profiles: [updated] } : item,
          ),
        }),
        state.blocks[1]!,
      ];
      return HttpResponse.json(updated);
    });
    const toggle = within(profilesOf('YouTube')).getByRole('switch', { name: 'Usar Canal Aurora como destino' });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription('Aparece na seleção de destinos.');
    await user.click(toggle);
    expect(await screen.findByText('Perfil desligado')).toBeInTheDocument();
    expect(screen.getByText('Canal Aurora saiu da seleção de destinos.')).toBeInTheDocument();
    expect(calls).toEqual([{ body: { enabled: false }, csrf: CSRF, url: `/api/v1/profiles/${profileId('YOUTUBE')}` }]);
    const after = within(profilesOf('YouTube')).getByRole('switch', { name: 'Usar Canal Aurora como destino' });
    await waitFor(() => expect(after).toBeEnabled());
    expect(after).not.toBeChecked();
    expect(after).toHaveAccessibleDescription('Desligado: não aparece na seleção de destinos.');
    // perfis disponíveis: de 3 para 2
    await waitFor(() => expect(document.querySelector('[data-stat="profiles"] dd')).toHaveTextContent('2'));
    expect(within(blockCard(BLOCK_AURORA.name)).getByText(/3 de 4 perfis ligados/)).toBeInTheDocument();
  });

  it('se a API recusar a troca, o interruptor volta e o motivo aparece', async () => {
    const user = setupUser();
    await openConnections();
    capture('patch', `/profiles/${profileId('FACEBOOK', 2)}`, () => apiError(503, 'SERVICE_UNAVAILABLE', 'Serviço indisponível.'));
    const toggle = within(profilesOf('Facebook')).getByRole('switch', { name: 'Usar Aurora Estética como destino' });
    await user.click(toggle);
    expect(await screen.findByText('Não foi possível desligar Aurora Estética')).toBeInTheDocument();
    expect(screen.getByText('Serviço indisponível.')).toBeInTheDocument();
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toBeChecked();
  });

  it('perfil com problema próprio (conexão ativa) mostra a situação e o motivo dele', async () => {
    await openConnections({
      blocks: [
        blockFixture({
          connections: [
            connectionFixture('FACEBOOK', {
              profiles: [
                profileFixture('FACEBOOK'),
                profileFixture('FACEBOOK', {
                  id: profileId('FACEBOOK', 2),
                  name: 'Aurora Estética',
                  status: 'ERROR',
                  statusReason: 'A Página removeu a permissão de publicar.',
                }),
              ],
            }),
          ],
        }),
      ],
    });
    const page = profileItem('Facebook', profileId('FACEBOOK', 2));
    expect(within(page).getByText('Com erro')).toBeInTheDocument();
    expect(page).toHaveTextContent('A Página removeu a permissão de publicar.');
    // a conexão em si continua ativa: sem alerta no ícone da rede
    expect(within(networkRow(BLOCK_AURORA.name, 'Facebook')).getByRole('img', { name: 'Facebook' })).not.toHaveAttribute('data-alert');
  });
});
