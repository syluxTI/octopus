import { COMMENT_BLOCKLIST_TERM_MAX, COMMENT_TONE_MAX } from '@octopus/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { mockCommentsApi, setupUser, type CommentsApiState } from '@/features/comments/test-support';
import { accountFixture, configFixture, workspacesFixture } from '@/test/fixtures';
import { renderApp } from '@/test/render';
import { API, server } from '@/test/server';

async function openSettings(
  role: 'ADMIN' | 'CLIENT' = 'CLIENT',
  prepare: (state: CommentsApiState) => void = () => undefined,
) {
  const state = mockCommentsApi([]);
  prepare(state);
  server.use(
    http.get(`*${API}/me`, () => HttpResponse.json(accountFixture())),
    http.get(`*${API}/workspaces`, () => HttpResponse.json(workspacesFixture)),
  );
  const app = renderApp({ route: '/configuracoes', session: role });
  const card = await screen.findByRole('region', { name: 'Comentários' });
  await within(card).findByRole('switch', { name: /Coletar comentários/ });
  return { app, state, card };
}

const save = (card: HTMLElement) => within(card).getByRole('button', { name: 'Salvar preferências' });

describe('Configurações → preferências de comentários', () => {
  it.each(['ADMIN', 'CLIENT'] as const)('aparece para o perfil %s, com o que o servidor tem', async (role) => {
    const { card } = await openSettings(role, (state) => {
      state.settings = {
        enabled: true,
        autoSuggest: false,
        tone: 'Simpático e breve',
        blocklist: ['golpe', 'concorrente'],
        updatedAt: '2026-12-20T15:00:00.000Z',
      };
    });
    expect(within(card).getByRole('switch', { name: /Coletar comentários/ })).toBeChecked();
    expect(within(card).getByRole('switch', { name: /Sugerir a resposta automaticamente/ })).not.toBeChecked();
    expect(within(card).getByRole('textbox', { name: 'Tom e orientações para a IA' })).toHaveValue('Simpático e breve');
    const terms = within(card).getByRole('list', { name: 'Termos bloqueados' });
    expect(within(terms).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['golpe', 'concorrente']);
    // a regra que vale em qualquer combinação
    expect(card).toHaveTextContent('Nenhuma resposta sai sem aprovação');
    expect(save(card)).toBeDisabled();
  });

  it('salva coleta, sugestão, tom e lista de bloqueio com PUT /comments/settings', async () => {
    const user = setupUser();
    const { card, state } = await openSettings('CLIENT', (prepared) => {
      prepared.settings = { enabled: false, autoSuggest: true, tone: '', blocklist: ['golpe'], updatedAt: null };
    });
    await user.click(within(card).getByRole('switch', { name: /Coletar comentários/ }));
    await user.click(within(card).getByRole('switch', { name: /Sugerir a resposta automaticamente/ }));
    await user.type(within(card).getByRole('textbox', { name: 'Tom e orientações para a IA' }), '  Sem emojis  ');
    const term = within(card).getByRole('textbox', { name: 'Lista de bloqueio' });
    await user.type(term, 'Dinheiro fácil{Enter}');
    expect(term).toHaveValue('');
    await user.type(term, 'spam');
    await user.click(within(card).getByRole('button', { name: 'Adicionar termo' }));
    await user.click(within(card).getByRole('button', { name: 'Remover o termo golpe' }));
    expect(state.settingsPuts).toHaveLength(0);

    await user.click(save(card));
    await waitFor(() => expect(state.settingsPuts).toHaveLength(1));
    expect(state.settingsPuts[0]).toEqual({
      enabled: true,
      autoSuggest: false,
      tone: 'Sem emojis',
      blocklist: ['Dinheiro fácil', 'spam'],
    });
    expect(await screen.findByText('Preferências de comentários salvas')).toBeInTheDocument();
    await waitFor(() => expect(save(card)).toBeDisabled());
  });

  it('não aceita termo vazio, repetido (sem diferenciar maiúsculas e acentos) nem longo demais', async () => {
    const user = setupUser();
    const { card } = await openSettings('CLIENT', (prepared) => {
      prepared.settings = { ...prepared.settings, blocklist: ['Promoção'] };
    });
    const term = within(card).getByRole('textbox', { name: 'Lista de bloqueio' });
    await user.click(within(card).getByRole('button', { name: 'Adicionar termo' }));
    expect(await within(card).findByText('Escreva o termo')).toBeInTheDocument();
    await user.type(term, 'PROMOCAO{Enter}');
    expect(await within(card).findByText('Este termo já está na lista')).toBeInTheDocument();
    expect(term).toHaveAttribute('maxlength', String(COMMENT_BLOCKLIST_TERM_MAX));
    expect(within(card).getByRole('textbox', { name: 'Tom e orientações para a IA' })).toHaveAttribute(
      'maxlength',
      String(COMMENT_TONE_MAX),
    );
    expect(within(within(card).getByRole('list', { name: 'Termos bloqueados' })).getAllByRole('listitem')).toHaveLength(1);
    expect(save(card)).toBeDisabled();
  });

  it('"Descartar alterações" volta ao que está salvo', async () => {
    const user = setupUser();
    const { card } = await openSettings();
    const tone = within(card).getByRole('textbox', { name: 'Tom e orientações para a IA' });
    fireEvent.change(tone, { target: { value: 'Formal' } });
    await user.click(within(card).getByRole('button', { name: 'Descartar alterações' }));
    expect(tone).toHaveValue('');
    expect(save(card)).toBeDisabled();
  });

  it('erro ao salvar aparece no cartão e nada se perde', async () => {
    const user = setupUser();
    const { card, state } = await openSettings();
    state.settingsError = { status: 500, code: 'INTERNAL_ERROR', message: 'Não deu para gravar.' };
    await user.click(within(card).getByRole('switch', { name: /Coletar comentários/ }));
    await user.click(save(card));
    expect(await within(card).findByText('Não deu para gravar.')).toBeInTheDocument();
    expect(within(card).getByRole('switch', { name: /Coletar comentários/ })).not.toBeChecked();
    expect(save(card)).toBeEnabled();
  });

  it('sem chave da IA, explica que as sugestões ficam desligadas', async () => {
    const { card } = await openSettings('CLIENT', (state) => (state.aiEnabled = false));
    expect(await within(card).findByText(/Sem chave da IA configurada/)).toBeInTheDocument();
  });

  it('falha ao carregar: mostra o erro e tenta de novo', async () => {
    const user = setupUser();
    const state = mockCommentsApi([]);
    state.settingsError = { status: 500, code: 'INTERNAL_ERROR', message: 'Fora do ar.' };
    server.use(http.get(`*${API}/me`, () => HttpResponse.json(accountFixture())));
    renderApp({ route: '/configuracoes', session: 'CLIENT' });
    const card = await screen.findByRole('region', { name: 'Comentários' });
    expect(await within(card).findByText('Fora do ar.')).toBeInTheDocument();
    state.settingsError = null;
    await user.click(within(card).getByRole('button', { name: 'Tentar de novo' }));
    expect(await within(card).findByRole('switch', { name: /Coletar comentários/ })).toBeInTheDocument();
  });
});

describe('Configurações → Integrações → espaço dos vídeos (só ADMIN)', () => {
  const GB = 1024 ** 3;
  function openIntegrations(storage: { usedBytes: number; quotaBytes: number | null } | undefined) {
    server.use(
      http.get(`*${API}/config`, () => HttpResponse.json(configFixture(storage ? { storage } : {}))),
      http.get(`*${API}/workspaces`, () => HttpResponse.json(workspacesFixture)),
    );
    renderApp({ route: '/configuracoes/integracoes', session: 'ADMIN' });
    return screen.findByRole('region', { name: 'Espaço dos vídeos' });
  }

  it('mostra o usado e o teto em barra, com a regra de retenção', async () => {
    const card = await openIntegrations({ usedBytes: 30 * GB, quotaBytes: 40 * GB });
    await waitFor(() => expect(card.querySelector('[data-part="storage-usage"]')).toHaveTextContent(/30 GB\s*de 40 GB usados/));
    const bar = within(card).getByRole('progressbar', { name: 'Espaço dos vídeos usado' });
    expect(bar).toHaveAttribute('aria-valuenow', '75');
    expect(bar).toHaveAttribute('data-tone', 'default');
    expect(card).toHaveTextContent(
      'Os vídeos ficam guardados até o espaço chegar perto do limite; aí os arquivos mais antigos já publicados são removidos — histórico, miniaturas e números continuam.',
    );
  });

  it('perto do limite a barra fica em alerta', async () => {
    const card = await openIntegrations({ usedBytes: 38 * GB, quotaBytes: 40 * GB });
    expect(await within(card).findByRole('progressbar')).toHaveAttribute('data-tone', 'alert');
  });

  it('sem teto configurado: diz isso e não mostra barra', async () => {
    const card = await openIntegrations({ usedBytes: 2 * GB, quotaBytes: null });
    await waitFor(() => expect(card).toHaveTextContent('sem teto configurado'));
    expect(within(card).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(card).toHaveTextContent('nada é removido sozinho');
  });

  it('o Cliente não chega à tela', async () => {
    server.use(http.get(`*${API}/me`, () => HttpResponse.json(accountFixture())));
    const app = renderApp({ route: '/configuracoes/integracoes', session: 'CLIENT' });
    await screen.findByRole('region', { name: 'Minha conta' });
    expect(app.router.state.location.pathname).toBe('/configuracoes');
    expect(screen.queryByRole('region', { name: 'Espaço dos vídeos' })).not.toBeInTheDocument();
  });
});
