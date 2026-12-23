import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from '@/test/render';
import { API, server } from '@/test/server';
import {
  calendarDaysUntil,
  destinationText,
  handleOf,
  reconnectDeadline,
  safeExternalUrl,
  statusReasonOf,
} from './connection-view';
import {
  BLOCK_AURORA,
  BLOCK_CENTRO,
  blockFixture,
  connectionFixture,
  connectionId,
  facebookPagesFixture,
  pagesFixture,
} from './fixtures';
import { oauthErrorNotice, parseOAuthReturn, withoutOAuthReturn } from './oauth-return';
import {
  blockCard,
  freezeNow,
  mockConnectionsApi,
  networkRow,
  NOW,
  openConnections,
  setupUser,
  where,
} from './test-support';

beforeEach(() => freezeNow());
afterEach(() => vi.useRealTimers());

const returnRoute = (query: string) => `/conexoes?${query}`;

describe('Conexões — retorno do login oficial', () => {
  it('sucesso: avisa, leva o bloco à vista e limpa a URL sem criar item no histórico', async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { app } = await openConnections({
      route: returnRoute(`bloco=${BLOCK_CENTRO.id}&rede=instagram&resultado=ok`),
      blocks: [
        blockFixture(),
        blockFixture({ ...BLOCK_CENTRO, position: 1, connections: [connectionFixture('INSTAGRAM', { blockId: BLOCK_CENTRO.id })] }),
      ],
    });
    expect(await screen.findByText('Instagram conectado')).toBeInTheDocument();
    expect(screen.getByText('A conta já aparece no bloco.')).toBeInTheDocument();
    const card = await screen.findByRole('region', { name: BLOCK_CENTRO.name });
    await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(card));
    expect(card).toHaveFocus();
    // parâmetros removidos com replace: voltar no navegador não repete o aviso
    expect(where(app)).toBe('/conexoes');
    expect(app.router.state.historyAction).toBe('REPLACE');
    // nenhum erro e nenhum diálogo: só Facebook abre a escolha de fanpages
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(networkRow(BLOCK_CENTRO.name, 'Instagram')).getByText('Ativa')).toBeInTheDocument();
  });

  it('Facebook conectado com sucesso: abre direto o diálogo de fanpages daquele bloco', async () => {
    const user = setupUser();
    let listed = 0;
    server.use(
      http.get(`*${API}/connections/${connectionId('FACEBOOK')}/facebook-pages`, () => {
        listed += 1;
        return HttpResponse.json(facebookPagesFixture(pagesFixture().map((item) => ({ ...item, selected: false }))));
      }),
    );
    // o diálogo abre sozinho e esconde o resto da página dos leitores de tela: não dá para esperar pelo cartão
    mockConnectionsApi({
      blocks: [blockFixture({ connections: [connectionFixture('FACEBOOK')] }), blockFixture({ ...BLOCK_CENTRO, position: 1 })],
    });
    const app = renderApp({ route: returnRoute(`bloco=${BLOCK_AURORA.id}&rede=facebook&resultado=ok`), session: 'CLIENT' });
    expect(await screen.findByText('Facebook conectado')).toBeInTheDocument();
    expect(screen.getByText('Agora escolha as fanpages deste bloco.')).toBeInTheDocument();
    const dialog = await screen.findByRole('dialog', { name: 'Fanpages do Facebook' });
    expect(dialog).toHaveTextContent('Bloco Clínica Aurora · conta Marina Duarte.');
    expect(await within(dialog).findByRole('checkbox', { name: 'Aurora Kids' })).not.toBeChecked();
    expect(dialog.querySelector('[data-part="counter"]')).toHaveTextContent('0 de 5');
    expect(listed).toBe(1);
    expect(where(app)).toBe('/conexoes');

    // fechar não reabre sozinho (nem quando a lista de blocos é relida)
    await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await app.queryClient.invalidateQueries({ queryKey: ['blocks'] });
    expect(await screen.findByRole('region', { name: BLOCK_AURORA.name })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    ['OAUTH_DENIED', 'Você não autorizou o acesso na página do TikTok, então nada foi conectado.'],
    ['OAUTH_STATE_INVALID', 'O retorno do login não é válido, venceu ou chegou por outro navegador.'],
    ['ACCOUNT_IN_ANOTHER_BLOCK', 'Esta conta do TikTok já está conectada em outro bloco desta área.'],
    ['SINGLE_ACCOUNT_REQUIRED', 'O login precisa liberar exatamente uma conta do TikTok para este bloco'],
    ['NETWORK_ALREADY_CONNECTED', 'Este bloco já tem uma conta do TikTok.'],
    ['PROVIDER_NOT_CONFIGURED', 'O TikTok não está configurado neste servidor.'],
    ['PROVIDER_ERROR', 'O TikTok respondeu com erro e a conexão não foi concluída.'],
    ['CONNECTION_EXPIRED', 'O TikTok recusou a autorização que acabou de ser concedida. Basta tentar de novo.'],
    ['NOT_FOUND', 'O bloco ou a conexão foi apagado enquanto o login acontecia, então nada foi conectado.'],
    ['CONFLICT', 'A conta usada no login não é a que estava conectada.'],
    ['INTERNAL_ERROR', 'A conexão não foi concluída. Tente de novo;'],
    ['CODIGO_QUE_NAO_EXISTE', 'A conexão não foi concluída. Tente de novo;'],
  ])('erro %s: mostra a mensagem em pt-BR e limpa a URL', async (code, message) => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { app } = await openConnections({
      route: returnRoute(`bloco=${BLOCK_CENTRO.id}&rede=tiktok&resultado=erro&codigo=${code}`),
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível conectar o TikTok ao bloco Loja Centro');
    expect(alert).toHaveTextContent(message);
    // o código técnico nunca aparece para a pessoa
    expect(alert).not.toHaveTextContent(code);
    expect(where(app)).toBe('/conexoes');
    expect(app.router.state.historyAction).toBe('REPLACE');
    await waitFor(() => expect(scrollIntoView.mock.contexts).toContain(blockCard(BLOCK_CENTRO.name)));
    // nenhum aviso de sucesso e nada conectado
    expect(screen.queryByText(/conectado$/)).not.toBeInTheDocument();
    expect(networkRow(BLOCK_CENTRO.name, 'TikTok')).toHaveAttribute('data-state', 'DISCONNECTED');
  });

  it('rede sem aplicativo: o Cliente é mandado ao administrador; o ADMIN ganha o atalho para as integrações', async () => {
    const route = returnRoute(`bloco=${BLOCK_CENTRO.id}&rede=tiktok&resultado=erro&codigo=PROVIDER_NOT_CONFIGURED`);
    const client = await openConnections({ route });
    let alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('O TikTok não está configurado neste servidor. Fale com o administrador do Octopus.');
    expect(within(alert).queryByRole('link')).not.toBeInTheDocument();
    client.app.unmount();

    await openConnections({ route, session: 'ADMIN' });
    alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'O TikTok não está configurado neste servidor. Cadastre o aplicativo em Configurações → Integrações.',
    );
    expect(alert).not.toHaveTextContent('Fale com o administrador');
    expect(within(alert).getByRole('link', { name: 'Abrir Integrações' })).toHaveAttribute('href', '/configuracoes/integracoes');
  });

  it('o aviso de erro fica na tela até ser fechado', async () => {
    const user = setupUser();
    await openConnections({ route: returnRoute(`bloco=${BLOCK_CENTRO.id}&rede=youtube&resultado=erro&codigo=OAUTH_DENIED`) });
    const alert = await screen.findByRole('alert');
    await user.click(within(alert).getByRole('button', { name: 'Fechar aviso' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('OAUTH_STATE_INVALID chega sem bloco (retorno não validado): avisa sem citar nem procurar bloco', async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { app } = await openConnections({ route: returnRoute('rede=instagram&resultado=erro&codigo=OAUTH_STATE_INVALID') });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível conectar o Instagram');
    expect(alert).not.toHaveTextContent('ao bloco');
    expect(alert).toHaveTextContent('no mesmo navegador em que começou');
    expect(where(app)).toBe('/conexoes');
    expect(app.router.state.historyAction).toBe('REPLACE');
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('NOT_FOUND com o bloco apagado durante o login: explica, sem bloco para mostrar', async () => {
    const { app } = await openConnections({
      route: returnRoute('bloco=b0000000-0000-4000-8000-00000000dead&rede=facebook&resultado=erro&codigo=NOT_FOUND'),
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível conectar o Facebook');
    expect(alert).not.toHaveTextContent('ao bloco');
    expect(alert).toHaveTextContent('O bloco ou a conexão foi apagado enquanto o login acontecia');
    expect(where(app)).toBe('/conexoes');
    // nada de diálogo de fanpages: o login não foi concluído
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('retorno sem rede ou bloco reconhecíveis: mensagem genérica, sem quebrar a tela', async () => {
    const { app } = await openConnections({ route: returnRoute('bloco=nao-existe&rede=orkut&resultado=erro&codigo=PROVIDER_ERROR') });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível conectar a conta');
    expect(alert).toHaveTextContent('A rede respondeu com erro e a conexão não foi concluída.');
    expect(where(app)).toBe('/conexoes');
    expect(screen.getByRole('region', { name: BLOCK_AURORA.name })).toBeInTheDocument();
  });

  it('abrir /conexoes sem parâmetros não mostra aviso nem mexe na URL', async () => {
    const { app } = await openConnections({ route: '/conexoes?aba=1' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/conectado$/)).not.toBeInTheDocument();
    expect(where(app)).toBe('/conexoes?aba=1');
    expect(app.router.state.historyAction).toBe('POP');
  });
});

describe('retorno do login — leitura dos parâmetros', () => {
  it('reconhece sucesso e erro, com a rede em minúsculas e o código do contrato', () => {
    expect(parseOAuthReturn(new URLSearchParams(`bloco=${BLOCK_AURORA.id}&rede=youtube&resultado=ok`))).toEqual({
      ok: true,
      blockId: BLOCK_AURORA.id,
      network: 'YOUTUBE',
      code: null,
    });
    expect(parseOAuthReturn(new URLSearchParams('bloco=x&rede=Facebook&resultado=erro&codigo=OAUTH_DENIED'))).toEqual({
      ok: false,
      blockId: 'x',
      network: 'FACEBOOK',
      code: 'OAUTH_DENIED',
    });
    // código só vale em erro; código desconhecido vira null (mensagem genérica)
    expect(parseOAuthReturn(new URLSearchParams('resultado=ok&codigo=OAUTH_DENIED'))?.code).toBeNull();
    expect(parseOAuthReturn(new URLSearchParams('resultado=erro&codigo=<script>'))).toEqual({
      ok: false,
      blockId: null,
      network: null,
      code: null,
    });
  });

  it('URL que não é retorno de login devolve null', () => {
    expect(parseOAuthReturn(new URLSearchParams(''))).toBeNull();
    expect(parseOAuthReturn(new URLSearchParams('bloco=x&rede=tiktok'))).toBeNull();
    expect(parseOAuthReturn(new URLSearchParams('resultado=talvez'))).toBeNull();
  });

  it('a limpeza tira só os parâmetros do retorno', () => {
    const cleaned = withoutOAuthReturn(new URLSearchParams('aba=1&bloco=x&rede=tiktok&resultado=erro&codigo=CONFLICT'));
    expect(cleaned.toString()).toBe('aba=1');
  });

  it('toda mensagem de erro cita a rede quando ela é conhecida', () => {
    expect(oauthErrorNotice('OAUTH_DENIED', 'INSTAGRAM').title).toBe('Não foi possível conectar o Instagram');
    expect(oauthErrorNotice('PROVIDER_NOT_CONFIGURED', null).message).toContain('Esta rede não está configurada neste servidor');
    expect(oauthErrorNotice(null, null).title).toBe('Não foi possível conectar a conta');
    expect(oauthErrorNotice('CONNECTION_EXPIRED', null).message).toBe(
      'A rede recusou a autorização que acabou de ser concedida. Basta tentar de novo.',
    );
  });
});

describe('regras de apresentação das conexões', () => {
  it('prazo para reconectar: data de Brasília e aviso a partir de 7 dias', () => {
    expect(reconnectDeadline('2027-01-16T02:00:00.000Z', NOW)).toEqual({ text: 'Reconectar até 15/01/2027', soon: false });
    expect(reconnectDeadline('2026-12-10T15:00:00.000Z', NOW)).toEqual({ text: 'Reconectar até 10/12/2026', soon: false });
    expect(reconnectDeadline('2026-12-09T15:00:00.000Z', NOW)).toEqual({
      text: 'Reconectar até 09/12/2026 · faltam 7 dias',
      soon: true,
    });
    expect(reconnectDeadline('2026-12-03T15:00:00.000Z', NOW)).toEqual({ text: 'Reconectar até amanhã (03/12/2026)', soon: true });
    expect(reconnectDeadline('2026-12-02T23:00:00.000Z', NOW)).toEqual({ text: 'Reconectar até hoje (02/12/2026)', soon: true });
    expect(reconnectDeadline('2026-11-30T15:00:00.000Z', NOW)).toEqual({
      text: 'O prazo para reconectar venceu em 30/11/2026',
      soon: true,
    });
  });

  it('os dias são contados pelo calendário de Brasília, não pelo UTC', () => {
    // 03/12 às 02:00 UTC ainda é 02/12 às 23:00 em Brasília
    expect(calendarDaysUntil('2026-12-03T02:00:00.000Z', NOW)).toBe(0);
    expect(calendarDaysUntil('2026-12-03T03:00:00.000Z', NOW)).toBe(1);
    expect(calendarDaysUntil('2026-12-01T12:00:00.000Z', NOW)).toBe(-1);
  });

  it('destinos: o formato não se repete quando já está no nome', () => {
    expect(destinationText('INSTAGRAM_REELS')).toBe('Instagram · Reels');
    expect(destinationText('FACEBOOK_REELS')).toBe('Facebook · Reels');
    expect(destinationText('TIKTOK_VIDEO')).toBe('TikTok · Vídeo');
    expect(destinationText('YOUTUBE_VIDEO')).toBe('YouTube · Vídeo');
    expect(destinationText('YOUTUBE_SHORTS')).toBe('YouTube Shorts');
  });

  it('usuário com um @ só; endereço do perfil só quando é http(s)', () => {
    expect(handleOf('clinicaaurora')).toBe('@clinicaaurora');
    expect(handleOf('@canalaurora')).toBe('@canalaurora');
    expect(handleOf('  ')).toBeNull();
    expect(handleOf(null)).toBeNull();
    expect(safeExternalUrl('https://www.instagram.com/clinicaaurora/')).toBe('https://www.instagram.com/clinicaaurora/');
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('não é um endereço')).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
  });

  it('motivo da situação: o da API quando existe, senão um padrão por situação', () => {
    expect(statusReasonOf('EXPIRED', ' O acesso venceu. ')).toBe('O acesso venceu.');
    expect(statusReasonOf('EXPIRED', null)).toBe('O acesso a esta conta expirou. Reconecte para voltar a publicar.');
    expect(statusReasonOf('ERROR', '')).toBe('A rede recusou o acesso a esta conta. Verifique de novo ou reconecte.');
  });
});
