import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { isPublicPath } from '@/app/paths';
import { legalFixture } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';

/** As páginas públicas abrem sem sessão: o servidor de teste responde 401 em GET /auth/session por padrão. */
const open = (route: string) => renderApp({ route });
const where = (app: ReturnType<typeof renderApp>) => app.router.state.location.pathname;

describe('páginas públicas exigidas pelas plataformas', () => {
  it.each([
    ['/privacidade', 'Política de Privacidade'],
    ['/termos', 'Termos de Uso'],
    ['/exclusao-de-dados', 'Exclusão de dados'],
  ])('%s abre direto pelo endereço, sem sessão e sem ir para o login', async (route, title) => {
    let sessionAsked = false;
    server.use(
      http.get(`*${API}/auth/session`, () => {
        sessionAsked = true;
        return apiError(401, 'UNAUTHENTICATED', 'Sessão expirada.');
      }),
    );
    const app = open(route);
    expect(await screen.findByRole('heading', { level: 1, name: title })).toBeInTheDocument();
    expect(screen.getByText('Última atualização: 22/12/2026')).toBeInTheDocument();
    // dados de GET /public/legal
    await waitFor(() => expect(document.querySelector('[data-part="company"]')).toHaveTextContent('Estúdio Exemplo'));
    expect(screen.getAllByRole('link', { name: 'privacidade@exemplo.com.br' })[0]).toHaveAttribute(
      'href',
      'mailto:privacidade@exemplo.com.br',
    );
    expect(screen.getByRole('link', { name: 'https://octopus.exemplo.com.br' })).toBeInTheDocument();
    expect(where(app)).toBe(route);
    expect(sessionAsked).toBe(false);
    expect(document.title).toBe(`${title} · Octopus`);
    // os três links no rodapé
    const footer = screen.getByRole('navigation', { name: 'Privacidade e termos' });
    expect(within(footer).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
      '/privacidade',
      '/termos',
      '/exclusao-de-dados',
    ]);
  });

  it('um 401 de qualquer chamada não tira a pessoa da página pública', async () => {
    server.use(http.get(`*${API}/public/legal`, () => apiError(401, 'UNAUTHENTICATED', 'Sessão expirada.')));
    const app = open('/privacidade');
    expect(await screen.findByText('Não foi possível carregar os dados de contato')).toBeInTheDocument();
    window.dispatchEvent(new Event('octopus:unauthorized'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(where(app)).toBe('/privacidade');
    // o texto continua legível, com o nome do sistema
    expect(screen.getByRole('heading', { name: '1. Dados que tratamos' })).toBeInTheDocument();
  });

  it('a Política de Privacidade traz as declarações exigidas por Google, Meta e TikTok', async () => {
    open('/privacidade');
    await screen.findByRole('heading', { level: 1, name: 'Política de Privacidade' });
    const main = screen.getByRole('main');
    expect(within(main).getByRole('link', { name: 'Termos de Serviço do YouTube' })).toHaveAttribute(
      'href',
      'https://www.youtube.com/t/terms',
    );
    expect(within(main).getByRole('link', { name: 'Política de Privacidade do Google' })).toHaveAttribute(
      'href',
      'https://policies.google.com/privacy',
    );
    expect(within(main).getByRole('link', { name: 'myaccount.google.com/permissions' })).toHaveAttribute(
      'href',
      'https://myaccount.google.com/permissions',
    );
    expect(
      within(main).getByRole('link', { name: 'Política de Dados do Usuário dos Serviços de API do Google' }),
    ).toHaveAttribute('href', 'https://developers.google.com/terms/api-services-user-data-policy');
    expect(main).toHaveTextContent('Uso Limitado (“Limited Use”)');
    expect(main).toHaveTextContent('usa os Serviços de API do YouTube');
    expect(main).toHaveTextContent('Os dados recebidos da Meta e do TikTok são usados exclusivamente para as funções acima');
    expect(main).toHaveTextContent('Anthropic');
    expect(main).toHaveTextContent('Lei Geral de Proteção de Dados');
    expect(main).toHaveTextContent('AES-256-GCM');
  });

  it('a Exclusão de dados explica como pedir e como revogar em cada rede', async () => {
    open('/exclusao-de-dados');
    await screen.findByRole('heading', { level: 1, name: 'Exclusão de dados' });
    const main = screen.getByRole('main');
    for (const network of ['Google / YouTube:', 'Facebook:', 'Instagram:', 'TikTok:']) {
      expect(main).toHaveTextContent(network);
    }
    expect(within(main).getByRole('link', { name: 'myaccount.google.com/permissions' })).toBeInTheDocument();
    await waitFor(() => expect(main).toHaveTextContent('Para pedir a exclusão, escreva para privacidade@exemplo.com.br.'));
  });

  it('sem e-mail de contato configurado, não inventa um: indica o administrador da conta', async () => {
    server.use(http.get(`*${API}/public/legal`, () => HttpResponse.json(legalFixture({ contactEmail: null }))));
    open('/exclusao-de-dados');
    await waitFor(() => expect(document.querySelector('[data-part="company"]')).toBeInTheDocument());
    expect(document.querySelector('[data-part="contact-missing"]')).toHaveTextContent(
      'fale com a pessoa que administra a sua conta no Octopus',
    );
    expect(screen.queryByRole('link', { name: /@/ })).not.toBeInTheDocument();
  });

  it('os Termos de Uso citam os Termos do YouTube e a regra de aprovação das respostas', async () => {
    open('/termos');
    await screen.findByRole('heading', { level: 1, name: 'Termos de Uso' });
    const main = screen.getByRole('main');
    expect(within(main).getByRole('link', { name: 'Termos de Serviço do YouTube' })).toBeInTheDocument();
    expect(main).toHaveTextContent('Nenhuma resposta a comentário é enviada automaticamente');
  });

  it('navega entre as páginas e volta para a entrada', async () => {
    const user = userEvent.setup();
    const app = open('/termos');
    await screen.findByRole('heading', { level: 1, name: 'Termos de Uso' });
    await user.click(within(screen.getByRole('navigation', { name: 'Privacidade e termos' })).getByRole('link', { name: 'Exclusão de dados' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Exclusão de dados' })).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Entrar' })).toBeInTheDocument();
    expect(where(app)).toBe('/login');
  });

  it('a tela de login tem o rodapé com os três links', async () => {
    const user = userEvent.setup();
    const app = open('/login');
    await screen.findByRole('heading', { name: 'Entrar' });
    const footer = screen.getByRole('navigation', { name: 'Privacidade e termos' });
    expect(within(footer).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Política de Privacidade',
      'Termos de Uso',
      'Exclusão de dados',
    ]);
    await user.click(within(footer).getByRole('link', { name: 'Política de Privacidade' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Política de Privacidade' })).toBeInTheDocument();
    expect(where(app)).toBe('/privacidade');
  });

  it('com sessão as páginas também abrem (fora da casca)', async () => {
    open('/privacidade');
    renderApp({ route: '/termos', session: 'CLIENT' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Termos de Uso' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Abas do sistema' })).not.toBeInTheDocument();
  });

  it('isPublicPath reconhece só as três páginas', () => {
    expect(isPublicPath('/privacidade')).toBe(true);
    expect(isPublicPath('/termos/')).toBe(true);
    expect(isPublicPath('/exclusao-de-dados')).toBe(true);
    expect(isPublicPath('/login')).toBe(false);
    expect(isPublicPath('/comentarios')).toBe(false);
  });
});
