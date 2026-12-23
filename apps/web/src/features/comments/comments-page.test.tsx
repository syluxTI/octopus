import { COMMENT_REPLY_MAX } from '@octopus/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CSRF, WS_HOME } from '@/test/fixtures';
import { emitRealtime, installFakeRealtime, openRealtime } from '@/test/realtime';
import {
  AURORA_INSTAGRAM,
  CENTRO_FACEBOOK,
  commentFixture,
  commentId,
  everyStatusComments,
  manyComments,
  POST_URL,
} from './fixtures';
import {
  chooseOption,
  commentCard,
  lastListQuery,
  listedAuthors,
  mockCommentsApi,
  openComments,
  pillOf,
  resultCount,
  setupUser,
  where,
} from './test-support';
import { renderApp } from '@/test/render';
import { SEARCH_DELAY_MS } from './use-search-text';

afterEach(() => vi.unstubAllGlobals());

const replyBox = (card: HTMLElement): HTMLTextAreaElement => within(card).getByRole('textbox', { name: 'Resposta' });
const button = (card: HTMLElement, name: string): HTMLElement => within(card).getByRole('button', { name });

describe('aba Comentários: lista e cartões', () => {
  it('abre na caixa Pendentes (NEW, SUGGESTED e FAILED), mais recentes primeiro', async () => {
    const { state } = await openComments();
    expect(screen.getByRole('heading', { level: 1, name: 'Comentários' })).toBeInTheDocument();
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '10', status: 'PENDING' });
    expect(listedAuthors()).toEqual(['Joana Prado', 'Pedro Lima', 'Carla Souza']);
    expect(resultCount()).toContain('3 comentários em pendentes');
    expect(await screen.findByRole('radio', { name: 'Pendentes (3)' })).toBeChecked();
  });

  it('cada cartão mostra rede e perfil, autor, texto, quando, a publicação com link e a situação', async () => {
    await openComments();
    const card = commentCard('Joana Prado');
    expect(card).toHaveTextContent('Clínica Aurora · @clinicaaurora');
    expect(card.querySelector('[data-part="comment-text"]')).toHaveTextContent('Qual o valor da avaliação?');
    expect(card.querySelector('time')).toHaveAttribute('title', '22/12/2026 às 11:10 (horário de Brasília)');
    expect(card).toHaveTextContent('Promoção de dezembro: avaliação gratuita');
    const post = within(card).getByRole('link', { name: 'Ver o post' });
    expect(post).toHaveAttribute('href', POST_URL);
    expect(post).toHaveAttribute('target', '_blank');
    expect(pillOf(card)).toBe('Resposta sugerida');
    // a sugestão da IA vem na caixa editável, com o contador até o limite
    expect(replyBox(card)).toHaveValue('Oi, Joana! A avaliação é gratuita neste mês. Quer agendar?');
    expect(card).toHaveTextContent('de 2.200 caracteres');
  });

  it('comentário novo, sem sugestão, abre com a caixa vazia e o botão "Gerar sugestão"', async () => {
    await openComments();
    const card = commentCard('Pedro Lima');
    expect(pillOf(card)).toBe('Novo');
    expect(replyBox(card)).toHaveValue('');
    expect(button(card, 'Gerar sugestão')).toBeInTheDocument();
  });

  it('FAILED mostra o motivo, abre com o texto que falhou e usa o tom de alerta', async () => {
    await openComments();
    const card = commentCard('Carla Souza');
    expect(card.querySelector('[data-tone]')).toHaveAttribute('data-tone', 'alert');
    expect(within(card).getByRole('alert')).toHaveTextContent('O comentário foi apagado na rede.');
    expect(replyBox(card)).toHaveValue('Obrigada, Carla!');
    expect(button(card, 'Voltar para pendentes')).toBeInTheDocument();
    expect(button(card, 'Aprovar e responder')).toBeInTheDocument();
  });

  it('em Todos: SENDING mostra o andamento; REPLIED, a resposta, quando e quem aprovou; IGNORED só volta', async () => {
    const { state } = await openComments({ route: '/comentarios?caixa=todos' });
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '10' });
    expect(listedAuthors()).toHaveLength(7);

    const sending = commentCard('Rui Alves');
    expect(pillOf(sending)).toBe('Enviando resposta');
    expect(within(sending).getByRole('progressbar', { name: 'Enviando a resposta para Rui Alves' })).toBeInTheDocument();
    expect(sending).toHaveTextContent('Ficamos na Rua das Flores, 100.');
    expect(within(sending).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(sending).queryByRole('button')).not.toBeInTheDocument();

    const replied = commentCard('Bia Nunes');
    expect(pillOf(replied)).toBe('Respondido');
    expect(replied.querySelector('[data-part="reply-text"]')).toHaveTextContent('Tem sim, Bia! Gratuito para clientes.');
    expect(replied).toHaveTextContent('aprovado por Rafael Monteiro');
    expect(replied.querySelectorAll('time')[1]).toHaveAttribute('title', '21/12/2026 às 13:30 (horário de Brasília)');
    expect(within(replied).queryByRole('button')).not.toBeInTheDocument();

    const ignored = commentCard('Leo Dias');
    expect(within(ignored).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(ignored).getAllByRole('button').map((item) => item.textContent)).toEqual(['Voltar para pendentes']);
  });

  it('BLOCKED mostra o termo, não oferece sugestão da IA e deixa escrever e aprovar à mão', async () => {
    const user = setupUser();
    const { state } = await openComments({ route: '/comentarios?caixa=bloqueados' });
    expect(lastListQuery(state)['status']).toBe('BLOCKED');
    const card = commentCard('Conta Estranha');
    expect(card).toHaveTextContent('contém o termo “dinheiro fácil” da lista de bloqueio');
    expect(within(card).queryByRole('button', { name: /sugestão/i })).not.toBeInTheDocument();
    expect(button(card, 'Voltar para pendentes')).toBeInTheDocument();

    await user.type(replyBox(card), 'Não divulgamos esse tipo de conteúdo.');
    await user.click(button(card, 'Aprovar e responder'));
    await waitFor(() => expect(state.actions).toHaveLength(1));
    expect(state.actions[0]).toMatchObject({
      id: commentId(7),
      kind: 'reply',
      body: { text: 'Não divulgamos esse tipo de conteúdo.' },
    });
  });
});

describe('aba Comentários: ações', () => {
  it('"Aprovar e responder" envia o texto que está na caixa (editado), com CSRF, e o comentário sai dos pendentes', async () => {
    const user = setupUser();
    const { state } = await openComments();
    const card = commentCard('Joana Prado');
    await user.clear(replyBox(card));
    await user.type(replyBox(card), '  Oi, Joana! É gratuita.  ');
    await user.click(button(card, 'Aprovar e responder'));

    await waitFor(() => expect(state.actions).toHaveLength(1));
    expect(state.actions[0]).toEqual({
      id: commentId(1),
      kind: 'reply',
      body: { text: 'Oi, Joana! É gratuita.' },
      csrf: CSRF,
    });
    expect(await screen.findByText('Resposta aprovada')).toBeInTheDocument();
    await waitFor(() => expect(listedAuthors()).toEqual(['Pedro Lima', 'Carla Souza']));
    expect(await screen.findByText(/2 respostas sendo enviadas/)).toBeInTheDocument();
  });

  it('não envia resposta vazia nem acima do limite', async () => {
    const user = setupUser();
    const { state } = await openComments();
    const card = commentCard('Pedro Lima');
    await user.click(button(card, 'Aprovar e responder'));
    expect(await within(card).findByText('Escreva a resposta')).toBeInTheDocument();

    fireEvent.change(replyBox(card), { target: { value: 'a'.repeat(COMMENT_REPLY_MAX + 1) } });
    await user.click(button(card, 'Aprovar e responder'));
    expect(await within(card).findByText(`A resposta pode ter até ${COMMENT_REPLY_MAX} caracteres`)).toBeInTheDocument();
    expect(replyBox(card)).toHaveAttribute('aria-invalid', 'true');
    expect(state.actions).toHaveLength(0);
  });

  it('"Gerar outra sugestão" troca o texto da caixa pela sugestão nova', async () => {
    const user = setupUser();
    const { state } = await openComments();
    const card = commentCard('Joana Prado');
    await user.type(replyBox(card), ' (rascunho meu)');
    await user.click(button(card, 'Gerar outra sugestão'));
    await waitFor(() => expect(replyBox(commentCard('Joana Prado'))).toHaveValue('Sugestão nova 1'));
    expect(state.actions[0]).toMatchObject({ id: commentId(1), kind: 'suggest', body: undefined });
  });

  it('a sugestão que chega pelo servidor não apaga o que a pessoa já escreveu', async () => {
    installFakeRealtime();
    const user = setupUser();
    const { state } = await openComments();
    openRealtime();
    await user.type(replyBox(commentCard('Pedro Lima')), 'Atendemos sim!');
    state.comments = state.comments.map((comment) =>
      comment.id === commentId(2) ? { ...comment, status: 'SUGGESTED', suggestion: 'Sugestão da IA' } : comment,
    );
    emitRealtime({
      type: 'comment.updated',
      workspaceId: WS_HOME.id,
      at: new Date().toISOString(),
      commentId: commentId(2),
      status: 'SUGGESTED',
    });
    await waitFor(() => expect(pillOf(commentCard('Pedro Lima'))).toBe('Resposta sugerida'));
    expect(replyBox(commentCard('Pedro Lima'))).toHaveValue('Atendemos sim!');
  });

  it('"Ignorar" tira o comentário dos pendentes e "Voltar para pendentes" o traz de volta', async () => {
    const user = setupUser();
    const { state } = await openComments();
    await user.click(button(commentCard('Joana Prado'), 'Ignorar'));
    await waitFor(() => expect(listedAuthors()).toEqual(['Pedro Lima', 'Carla Souza']));
    expect(state.actions[0]).toMatchObject({ id: commentId(1), kind: 'ignore' });

    await user.click(await screen.findByRole('radio', { name: 'Ignorados (2)' }));
    await waitFor(() => expect(listedAuthors()).toEqual(['Joana Prado', 'Leo Dias']));
    await user.click(button(commentCard('Joana Prado'), 'Voltar para pendentes'));
    await waitFor(() => expect(listedAuthors()).toEqual(['Leo Dias']));
    expect(state.actions[1]).toMatchObject({ id: commentId(1), kind: 'restore' });
    expect(await screen.findByRole('radio', { name: 'Pendentes (3)' })).toBeInTheDocument();
  });

  it('409 COMMENT_INVALID_STATE avisa e relê a lista', async () => {
    const user = setupUser();
    const { state } = await openComments();
    state.actionErrors.reply = { status: 409, code: 'COMMENT_INVALID_STATE', message: 'Situação inválida.' };
    const calls = state.listCalls.length;
    await user.click(button(commentCard('Joana Prado'), 'Aprovar e responder'));
    expect(await screen.findByText(/mudou de situação enquanto você olhava/)).toBeInTheDocument();
    await waitFor(() => expect(state.listCalls.length).toBeGreaterThan(calls));
  });

  it('409 COMMENTS_NOT_AUTHORIZED pede para reconectar, com link para Conexões', async () => {
    const user = setupUser();
    const { state } = await openComments();
    state.actionErrors.reply = { status: 409, code: 'COMMENTS_NOT_AUTHORIZED', message: 'Sem permissão.' };
    const card = commentCard('Joana Prado');
    await user.click(button(card, 'Aprovar e responder'));
    const alert = await within(card).findByRole('alert');
    expect(alert).toHaveTextContent('não tem a permissão de comentários');
    expect(within(alert).getByRole('link', { name: 'Abrir Conexões' })).toHaveAttribute('href', '/conexoes');
    // o texto continua na caixa
    expect(replyBox(card)).toHaveValue('Oi, Joana! A avaliação é gratuita neste mês. Quer agendar?');
  });

  it.each([
    [{ status: 409, code: 'PROVIDER_NOT_CONFIGURED', message: 'Sem chave.' }, 'As sugestões automáticas estão desligadas'],
    [{ status: 503, code: 'AI_UNAVAILABLE', message: 'IA fora.' }, 'A IA não respondeu agora'],
    [
      { status: 429, code: 'RATE_LIMITED', message: 'Muitas requisições.', extra: { retryAfterSeconds: 12 } },
      'Muitas ações em pouco tempo. Tente de novo em 12 s.',
    ],
  ])('ao pedir a sugestão, %o vira um aviso claro no cartão', async (failure, text) => {
    const user = setupUser();
    const { state } = await openComments();
    state.actionErrors.suggest = failure;
    const card = commentCard('Joana Prado');
    await user.click(button(card, 'Gerar outra sugestão'));
    expect(await within(card).findByRole('alert')).toHaveTextContent(text);
    expect(replyBox(card)).toHaveValue('Oi, Joana! A avaliação é gratuita neste mês. Quer agendar?');
  });

  it('os botões são alcançados pelo teclado e Enter aprova', async () => {
    const user = setupUser();
    const { state } = await openComments({ comments: [commentFixture()] });
    const card = commentCard('Joana Prado');
    replyBox(card).focus();
    await user.tab();
    expect(button(card, 'Aprovar e responder')).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(state.actions[0]).toMatchObject({ kind: 'reply' }));
  });
});

describe('aba Comentários: filtros no endereço', () => {
  it('a caixa, a rede e o perfil vão para o endereço e para a consulta', async () => {
    const user = setupUser();
    const { app, state } = await openComments();
    await user.click(screen.getByRole('radio', { name: 'Todos' }));
    await waitFor(() => expect(where(app)).toBe('/comentarios?caixa=todos'));

    await chooseOption(user, 'Rede', 'Facebook');
    await waitFor(() => expect(where(app)).toBe('/comentarios?caixa=todos&rede=facebook'));
    await waitFor(() => expect(listedAuthors()).toEqual(['Pedro Lima', 'Conta Estranha']));
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '10', network: 'FACEBOOK' });

    await chooseOption(user, 'Perfil', 'Loja Centro · Facebook');
    await waitFor(() => expect(lastListQuery(state)['profileId']).toBe(CENTRO_FACEBOOK.id));
    expect(where(app)).toContain(`perfil=${CENTRO_FACEBOOK.id}`);

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }));
    await waitFor(() => expect(where(app)).toBe('/comentarios?caixa=todos'));
  }, 15_000);

  it('o endereço com filtros abre a tela já filtrada', async () => {
    const { state } = await openComments({
      route: `/comentarios?caixa=respondidos&rede=instagram&perfil=${AURORA_INSTAGRAM.id}&busca=estaciona`,
    });
    expect(lastListQuery(state)).toEqual({
      page: '1',
      pageSize: '10',
      status: 'REPLIED',
      network: 'INSTAGRAM',
      profileId: AURORA_INSTAGRAM.id,
      search: 'estaciona',
    });
    expect(listedAuthors()).toEqual(['Bia Nunes']);
    expect(await screen.findByRole('radio', { name: 'Respondidos (1)' })).toBeChecked();
    expect(screen.getByRole('searchbox')).toHaveValue('estaciona');
  });

  it('caixa, rede, perfil e página inválidos valem como o padrão', async () => {
    const { state } = await openComments({ route: '/comentarios?caixa=xyz&rede=tiktok&perfil=abc&pagina=-2' });
    expect(lastListQuery(state)).toEqual({ page: '1', pageSize: '10', status: 'PENDING' });
  });

  it('a busca vai para o endereço quando a pessoa para de digitar', async () => {
    const user = setupUser();
    const { app, state } = await openComments({ route: '/comentarios?caixa=todos' });
    await user.type(screen.getByRole('searchbox'), 'estaciona');
    await waitFor(() => expect(where(app)).toBe('/comentarios?caixa=todos&busca=estaciona'), {
      timeout: SEARCH_DELAY_MS + 2000,
    });
    await waitFor(() => expect(listedAuthors()).toEqual(['Bia Nunes']));
    expect(lastListQuery(state)['search']).toBe('estaciona');
  });

  it('sem resultado com filtros: oferece limpar', async () => {
    const user = setupUser();
    const { app } = await openComments({ route: '/comentarios?busca=nadaaver' });
    expect(screen.getByRole('heading', { name: 'Nada encontrado com estes filtros' })).toBeInTheDocument();
    await user.click(within(screen.getByRole('main')).getAllByRole('button', { name: 'Limpar filtros' })[0]!);
    await waitFor(() => expect(where(app)).toBe('/comentarios'));
    await waitFor(() => expect(listedAuthors()).toHaveLength(3));
  });

  it('pagina no padrão da Biblioteca, com a página no endereço', async () => {
    const user = setupUser();
    const { app, state } = await openComments({ comments: manyComments(23) });
    expect(listedAuthors()).toHaveLength(10);
    const pages = screen.getByRole('navigation', { name: 'Páginas de comentários' });
    await user.click(within(pages).getByRole('button', { name: /próxima/i }));
    await waitFor(() => expect(where(app)).toBe('/comentarios?pagina=2'));
    await waitFor(() => expect(listedAuthors()[0]).toBe('Pessoa 11'));
    expect(lastListQuery(state)['page']).toBe('2');
  });

  it('página além do fim volta para a última que existe', async () => {
    const { app } = await openComments({ comments: manyComments(12), route: '/comentarios?pagina=9' });
    await waitFor(() => expect(where(app)).toBe('/comentarios?pagina=2'));
  });
});

describe('aba Comentários: coleta e estados', () => {
  it('mostra a última coleta e "Atualizar agora" pede a coleta', async () => {
    const user = setupUser();
    const { state } = await openComments();
    await waitFor(() =>
      expect(document.querySelector('[data-part="last-sync"]')).toHaveTextContent(/Última coleta: .*às 11:30/),
    );
    await user.click(screen.getByRole('button', { name: 'Atualizar agora' }));
    await waitFor(() => expect(state.syncCalls).toBe(1));
    expect(await screen.findByText('Coleta pedida')).toBeInTheDocument();
    expect(screen.getByText(/4 publicações na fila/)).toBeInTheDocument();
  });

  it('sem coleta ainda, diz que não houve', async () => {
    await openComments({ prepare: (state) => (state.lastSyncAt = null) });
    await waitFor(() =>
      expect(document.querySelector('[data-part="last-sync"]')).toHaveTextContent('Ainda não houve coleta'),
    );
  });

  it('429 ao atualizar vira aviso com o tempo de espera', async () => {
    const user = setupUser();
    const { state } = await openComments();
    state.syncError = { status: 429, code: 'RATE_LIMITED', message: 'Calma.', extra: { retryAfterSeconds: 30 } };
    await user.click(screen.getByRole('button', { name: 'Atualizar agora' }));
    expect(await screen.findByText('Muitas ações em pouco tempo. Tente de novo em 30 s.')).toBeInTheDocument();
  });

  it('coleta desligada: cartão explica e leva às preferências; não dá para pedir coleta', async () => {
    await openComments({
      comments: [],
      prepare: (prepared) => (prepared.settings = { ...prepared.settings, enabled: false }),
    });
    const notice = await screen.findByRole('region', { name: 'Coleta de comentários desligada' });
    expect(notice).toHaveTextContent('A coleta de comentários está desligada');
    expect(within(notice).getByRole('link', { name: 'Ligar a coleta' })).toHaveAttribute(
      'href',
      '/configuracoes#comentarios',
    );
    expect(screen.getByRole('button', { name: 'Atualizar agora' })).toBeDisabled();
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Nenhum comentário esperando por você' })).not.toBeInTheDocument(),
    );
  });

  it('"Ligar a coleta" abre as preferências de comentários em Configurações', async () => {
    const user = setupUser();
    const { app } = await openComments({
      comments: [],
      prepare: (prepared) => (prepared.settings = { ...prepared.settings, enabled: false }),
    });
    await user.click(await screen.findByRole('link', { name: 'Ligar a coleta' }));
    expect(await screen.findByRole('switch', { name: /Coletar comentários/ })).not.toBeChecked();
    expect(where(app)).toBe('/configuracoes#comentarios');
  });

  it('sem IA: avisa que as sugestões estão desligadas e esconde o botão de sugestão', async () => {
    await openComments({ prepare: (state) => (state.aiEnabled = false) });
    expect(await screen.findByText('Sugestões automáticas desligadas')).toBeInTheDocument();
    const card = commentCard('Pedro Lima');
    await waitFor(() => expect(within(card).queryByRole('button', { name: /sugestão/i })).not.toBeInTheDocument());
    expect(button(card, 'Aprovar e responder')).toBeInTheDocument();
  });

  it('perfis sem permissão: aviso com os nomes e link para Conexões', async () => {
    await openComments({ prepare: (state) => (state.profilesWithoutPermission = [CENTRO_FACEBOOK]) });
    const alert = (await screen.findByText('Perfis sem permissão de comentários')).closest('[role="alert"]');
    expect(alert).toHaveTextContent('Loja Centro (Facebook)');
    expect(within(alert as HTMLElement).getByRole('link', { name: 'Abrir Conexões' })).toHaveAttribute('href', '/conexoes');
  });

  it('caixa vazia: diz o que não há', async () => {
    await openComments({ comments: [] });
    expect(screen.getByRole('heading', { name: 'Nenhum comentário esperando por você' })).toBeInTheDocument();
    expect(resultCount()).toContain('0 comentários em pendentes');
  });

  it('erro ao carregar: mostra o motivo e tenta de novo', async () => {
    const user = setupUser();
    const state = mockCommentsApi();
    state.listError = { status: 500, code: 'INTERNAL_ERROR', message: 'O servidor tropeçou.' };
    renderApp({ route: '/comentarios', session: 'CLIENT' });
    const title = await screen.findByText('Não foi possível carregar os comentários');
    expect(title.closest('[role="alert"]')).toHaveTextContent('O servidor tropeçou.');
    state.listError = null;
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    await waitFor(() => expect(listedAuthors()).toHaveLength(3));
  });
});

describe('aba Comentários: tempo real e selo do menu', () => {
  it('o selo do menu mostra os pendentes e o evento comment.updated atualiza selo e lista', async () => {
    installFakeRealtime();
    const { state } = await openComments();
    openRealtime();
    const nav = screen.getByRole('navigation', { name: 'Abas do sistema' });
    const tab = within(nav).getByRole('link', { name: 'Comentários' });
    await waitFor(() => expect(tab.querySelector('[data-part="nav-count"]')).toHaveTextContent('3'));
    expect(tab).toHaveAttribute('aria-current', 'page');
    expect(document.querySelector('[data-part="pending-comments"]')).toHaveTextContent('3 comentários pendentes');

    state.comments = [
      commentFixture({ id: commentId(50), authorName: 'Nova Pessoa', text: 'Chegou agora', status: 'NEW', suggestion: null }),
      ...state.comments,
    ];
    emitRealtime({
      type: 'comment.updated',
      workspaceId: WS_HOME.id,
      at: new Date().toISOString(),
      commentId: commentId(50),
      status: 'NEW',
    });
    await waitFor(() => expect(tab.querySelector('[data-part="nav-count"]')).toHaveTextContent('4'));
    await waitFor(() => expect(listedAuthors()[0]).toBe('Nova Pessoa'));
  });

  it('sem pendentes não há selo', async () => {
    await openComments({ comments: everyStatusComments().filter((comment) => comment.status === 'REPLIED') });
    expect(document.querySelector('[data-part="nav-count"]')).not.toBeInTheDocument();
    expect(document.querySelector('[data-part="pending-comments"]')).toBeEmptyDOMElement();
  });
});
