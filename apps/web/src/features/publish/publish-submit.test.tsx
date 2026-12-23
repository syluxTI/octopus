import { createPublicationsRequestSchema } from '@octopus/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { publishBatchPath } from '@/app/paths';
import { freezeNow, setupUser, where } from '@/features/connections/test-support';
import { apiError } from '@/test/server';
import type { PublishDraftStore, TargetRef } from './draft-store';
import {
  BATCH_ID,
  FANPAGE_1,
  INSTAGRAM_AURORA,
  INSTAGRAM_CENTRO,
  mediaFixture,
  mediaId,
  publicationDetailFixture,
  publicationId,
  videoFile,
  YOUTUBE_AURORA,
} from './fixtures';
import {
  draftStore,
  fileInput,
  missingItems,
  openPublish,
  profileBox,
  publishBar,
  publishButton,
  setupPublishTests,
  step,
  videoTile,
} from './test-support';

setupPublishTests();

const INSTAGRAM: TargetRef = { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' };
const when = () => within(step('Quando'));
const summary = () => publishBar().querySelector('[data-part="summary"]')?.textContent;

/** Rascunho pronto para publicar: vídeo(s) aprovado(s), texto de cada destino e os alvos dados. */
function seedReady(targets: TargetRef[] = [INSTAGRAM], videos = [mediaFixture()]): PublishDraftStore {
  const store = draftStore();
  store.addAssets(videos);
  for (const video of store.getState().videos) {
    store.setBaseText(video.key, `Texto-base de ${video.name}`);
    for (const destination of ['INSTAGRAM_REELS', 'TIKTOK_VIDEO', 'FACEBOOK_REELS'] as const) {
      store.editDestinationText(video.key, destination, { body: `Legenda de ${video.name}` });
    }
    for (const destination of ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'] as const) {
      store.editDestinationText(video.key, destination, { title: 'Título', body: 'Descrição' });
    }
  }
  store.setTargets(() => targets);
  return store;
}

describe('Publicar — quando', () => {
  it('agenda em horário de Brasília e recusa horário que já passou', async () => {
    freezeNow(); // 02/12/2026, 12:00 em Brasília
    const user = setupUser();
    seedReady();
    const { app, state } = await openPublish();

    expect(when().getByRole('radio', { name: 'Publicar agora' })).toBeChecked();
    expect(publishButton()).toHaveTextContent('Publicar agora');

    await user.click(when().getByRole('radio', { name: 'Agendar' }));
    expect(publishButton()).toHaveTextContent('Agendar publicação');
    expect(publishButton()).toBeDisabled();
    expect(missingItems()).toEqual(['Informe a data e a hora do agendamento.']);
    expect(when().getByText(/valem sempre no horário de Brasília, mesmo que este aparelho esteja em outro fuso/)).toBeInTheDocument();

    const day = when().getByLabelText(/^Data \(horário de Brasília\)/);
    const time = when().getByLabelText(/^Hora \(horário de Brasília\)/);
    expect(day).toHaveAttribute('min', '2026-12-02');

    // Hoje, meia hora atrás: recusado na tela, sem chamar o servidor.
    fireEvent.change(day, { target: { value: '2026-12-02' } });
    fireEvent.change(time, { target: { value: '11:30' } });
    expect(time).toBeInvalid();
    expect(when().getByText('Esse horário já passou: agora são 12:00 em Brasília.')).toBeInTheDocument();
    expect(missingItems()).toEqual(['O agendamento precisa ser em um horário futuro (horário de Brasília).']);
    expect(publishButton()).toBeDisabled();

    fireEvent.change(day, { target: { value: '2026-12-05' } });
    fireEvent.change(time, { target: { value: '17:30' } });
    expect(when().getByText('Vai ao ar em 5 de dezembro de 2026 às 17:30, horário de Brasília.')).toBeInTheDocument();
    expect(publishBar()).toHaveTextContent('Agendado para 5 de dezembro de 2026 às 17:30, horário de Brasília.');
    expect(missingItems()).toEqual([]);

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    // 17:30 em Brasília = 20:30 UTC, qualquer que seja o fuso de quem agenda.
    expect(state.publishCalls[0]).toMatchObject({ mode: 'SCHEDULED', scheduledAt: '2026-12-05T20:30:00.000Z' });
    expect(await screen.findByText('Publicação agendada')).toBeInTheDocument();
  });

  it('o horário que passou enquanto a tela estava aberta é recusado no clique', async () => {
    freezeNow();
    const user = setupUser();
    seedReady().setSchedule({ mode: 'SCHEDULED', scheduleDay: '2026-12-02', scheduleTime: '12:01' });
    const { app, state } = await openPublish();

    expect(publishButton()).toBeEnabled();
    vi.setSystemTime(new Date('2026-12-02T15:02:00.000Z'));
    await user.click(publishButton());

    await waitFor(() => expect(missingItems()).toEqual(['O agendamento precisa ser em um horário futuro (horário de Brasília).']));
    expect(state.rawPublishCalls).toHaveLength(0);
    expect(where(app)).toBe('/publicar');
    expect(screen.getByRole('heading', { level: 2, name: /Quando$/ })).toHaveFocus();
  });
});

describe('Publicar — um clique', () => {
  it('cria tudo com UMA chamada no formato do contrato, limpa o rascunho e vai para o acompanhamento do lote', async () => {
    const user = setupUser();
    seedReady(
      [INSTAGRAM, { profileId: FANPAGE_1, destination: 'FACEBOOK_REELS' }, { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' }],
      [mediaFixture(), mediaFixture({ id: mediaId(2), originalName: 'bastidores.mp4' })],
    );
    const { app, state } = await openPublish();

    expect(summary()).toBe('2 vídeos × 3 perfis = 6 publicações');
    expect(publishBar()).toHaveTextContent('Vai para a fila de envio na hora.');
    expect(missingItems()).toEqual([]);

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));

    // O manipulador só guarda em `publishCalls` o corpo que passa em createPublicationsRequestSchema.
    expect(state.rawPublishCalls).toHaveLength(1);
    expect(state.publishCalls).toHaveLength(1);
    const [raw] = state.rawPublishCalls;
    expect(createPublicationsRequestSchema.safeParse(raw).success).toBe(true);
    expect(raw).toEqual({
      items: [
        {
          mediaAssetId: mediaId(1),
          baseText: 'Texto-base de lancamento.mp4',
          texts: [
            { destination: 'INSTAGRAM_REELS', title: null, body: 'Legenda de lancamento.mp4', options: { shareToFeed: true }, aiGenerated: false, edited: false },
            { destination: 'FACEBOOK_REELS', title: null, body: 'Legenda de lancamento.mp4', aiGenerated: false, edited: false },
            expect.objectContaining({ destination: 'YOUTUBE_VIDEO', title: 'Título', body: 'Descrição', aiGenerated: false, edited: false }),
          ],
        },
        expect.objectContaining({ mediaAssetId: mediaId(2), baseText: 'Texto-base de bastidores.mp4' }),
      ],
      targets: [
        { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
        { profileId: FANPAGE_1, destination: 'FACEBOOK_REELS' },
        { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' },
      ],
      mode: 'NOW',
      // Opções do envio (P2): desligadas por padrão.
      varyTextPerProfile: false,
      staggerMinutes: 0,
    });
    expect(await screen.findByText('Publicação criada')).toBeInTheDocument();

    // O rascunho publicado não fica para trás.
    await act(() => app.router.navigate('/publicar'));
    await screen.findByRole('heading', { level: 1, name: 'Publicar' });
    expect(within(step('Vídeos')).queryByRole('list', { name: 'Vídeos do lote' })).not.toBeInTheDocument();
    expect(await within(step('Perfis')).findByText('Nenhum perfil marcado')).toBeInTheDocument();
    expect(within(step('Texto')).getByRole('textbox', { name: /^Texto-base/ })).toHaveValue('');
  });

  it('publicação a caminho vale também ao sair da aba e voltar: outro clique não cria o lote de novo', async () => {
    const user = setupUser();
    seedReady();
    let respond: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      respond = resolve;
    });
    const { app, state } = await openPublish({
      onPublish: async () => {
        await held;
        return undefined;
      },
    });

    await user.click(publishButton());
    await waitFor(() => expect(state.rawPublishCalls).toHaveLength(1));
    expect(publishButton()).toHaveAttribute('aria-busy', 'true');
    // Enquanto a publicação está a caminho, os passos não aceitam mudança.
    for (const name of ['Vídeos', 'Texto', 'Perfis', 'Quando'] as const) expect(step(name).closest('[inert]')).not.toBeNull();
    expect(publishButton().closest('[inert]')).toBeNull();

    // Rede lenta: a pessoa vai a outra aba do sistema e volta antes de a resposta chegar.
    await act(() => app.router.navigate('/conexoes'));
    await screen.findByRole('heading', { level: 1, name: 'Conexões' }, { timeout: 4000 });
    await act(() => app.router.navigate('/publicar'));
    await screen.findByRole('heading', { level: 1, name: 'Publicar' });

    // O rascunho continua lá, mas o botão segue "enviando" e não aceita outro clique.
    await waitFor(() => expect(videoTile('lancamento.mp4')).toHaveAttribute('data-status', 'ready'));
    await waitFor(() => expect(missingItems()).toEqual([]));
    expect(publishButton()).toHaveAttribute('aria-busy', 'true');
    await user.click(publishButton());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(state.rawPublishCalls).toHaveLength(1);

    // A resposta chega com a pessoa de volta à aba: o rascunho publicado é zerado, sem segundo lote.
    respond();
    expect(await screen.findByText('Publicação criada')).toBeInTheDocument();
    await waitFor(() => expect(within(step('Vídeos')).queryByRole('list', { name: 'Vídeos do lote' })).not.toBeInTheDocument());
    expect(publishButton()).not.toHaveAttribute('aria-busy');
    expect(step('Vídeos').closest('[inert]')).toBeNull();
    expect(state.rawPublishCalls).toHaveLength(1);
  });

  it('se a publicação falha com a pessoa em outra aba, avisa e o rascunho volta a aceitar o botão', async () => {
    const user = setupUser();
    seedReady();
    let respond: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      respond = resolve;
    });
    let failing = true;
    const { app, state } = await openPublish({
      onPublish: async () => {
        if (!failing) return undefined;
        await held;
        return apiError(500, 'INTERNAL_ERROR', 'Erro interno. Tente de novo.');
      },
    });

    await user.click(publishButton());
    await waitFor(() => expect(state.rawPublishCalls).toHaveLength(1));
    await act(() => app.router.navigate('/conexoes'));
    await screen.findByRole('heading', { level: 1, name: 'Conexões' }, { timeout: 4000 });
    respond();
    expect(await screen.findByText('Não foi possível publicar')).toBeInTheDocument();
    expect(draftStore().getState().publishing).toBe(false);

    failing = false;
    await act(() => app.router.navigate('/publicar'));
    await screen.findByRole('heading', { level: 1, name: 'Publicar' });
    await waitFor(() => expect(videoTile('lancamento.mp4')).toHaveAttribute('data-status', 'ready'));
    await waitFor(() => expect(missingItems()).toEqual([]));
    expect(publishButton()).not.toHaveAttribute('aria-busy');
    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.rawPublishCalls).toHaveLength(2);
  });

  it('leva cada recusa do servidor ao lugar certo e mantém o rascunho', async () => {
    const user = setupUser();
    seedReady([INSTAGRAM, { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' }]);
    const replies = [
      apiError(422, 'TARGET_INVALID', 'Há perfis que não podem receber esta publicação.', {
        meta: {
          targets: [
            {
              profileId: INSTAGRAM_AURORA,
              destination: 'INSTAGRAM_REELS',
              reason: 'CONNECTION_INACTIVE',
              message: 'A conexão do Instagram expirou. Reconecte a conta.',
              profileName: 'Clínica Aurora',
            },
          ],
        },
      }),
      apiError(422, 'TEXT_TOO_LONG', 'O título para YouTube pode ter até 100 caracteres.', {
        meta: { destination: 'YOUTUBE_VIDEO', field: 'title', limit: 100, unit: 'chars' },
      }),
      apiError(422, 'SCHEDULE_IN_PAST', 'O horário escolhido já passou.'),
      apiError(500, 'INTERNAL_ERROR', 'Erro interno. Tente de novo.'),
    ];
    const { app, state } = await openPublish({ onPublish: () => replies.shift() });

    // 1) Perfil recusado: aviso no passo dos perfis, motivo no próprio perfil e caminho para Conexões.
    await user.click(publishButton());
    const profilesStep = within(step('Perfis'));
    const targetAlert = (await profilesStep.findByText('Alguns perfis não podem receber esta publicação')).closest('[role="alert"]') as HTMLElement;
    expect(targetAlert).toHaveTextContent('Clínica Aurora (Instagram): A conexão do Instagram expirou. Reconecte a conta.');
    expect(within(targetAlert).getByRole('link', { name: 'Abrir Conexões' })).toHaveAttribute('href', '/conexoes');
    expect(profileBox('Instagram', 'Clínica Aurora').closest('[data-profile]')).toHaveTextContent('A conexão do Instagram expirou. Reconecte a conta.');
    expect(screen.getByRole('heading', { level: 2, name: /Perfis$/ })).toHaveFocus();
    expect(where(app)).toBe('/publicar');
    await user.click(within(targetAlert).getByRole('button', { name: 'Fechar aviso' }));
    expect(profilesStep.queryByText('Alguns perfis não podem receber esta publicação')).not.toBeInTheDocument();

    // 2) Texto acima do limite: abre o destino e mostra a mensagem no campo.
    await user.click(publishButton());
    const textStep = within(step('Texto'));
    expect(await textStep.findByText('Texto acima do limite da rede')).toBeInTheDocument();
    expect(textStep.getByRole('radio', { name: 'YouTube' })).toBeChecked();
    const title = textStep.getByRole('textbox', { name: /^Título do YouTube/ });
    expect(title).toBeInvalid();
    expect(title).toHaveAccessibleDescription(expect.stringContaining('O título para YouTube pode ter até 100 caracteres.'));
    // Mexer no texto tira o aviso.
    await user.type(title, ' novo');
    expect(textStep.queryByText('Texto acima do limite da rede')).not.toBeInTheDocument();

    // 3) Horário no passado: aviso no passo "Quando".
    await user.click(publishButton());
    expect(await when().findByText('Horário no passado')).toBeInTheDocument();
    expect(when().getByText('O horário escolhido já passou.')).toBeInTheDocument();

    // 4) Falha sem lugar próprio: junto do botão.
    await user.click(publishButton());
    const general = (await within(publishBar()).findByText('Não foi possível publicar')).closest('[role="alert"]') as HTMLElement;
    expect(general).toHaveTextContent('Erro interno. Tente de novo.');
    // O aviso anterior saiu ao tentar de novo.
    expect(when().queryByText('Horário no passado')).not.toBeInTheDocument();

    // Nada se perdeu: quatro tentativas, o rascunho segue na tela e a quinta passa.
    expect(state.publishCalls).toHaveLength(4);
    expect(videoTile('lancamento.mp4')).toHaveAttribute('data-status', 'ready');
    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
  });
});

describe('Publicar — opções do envio (P2)', () => {
  const options = () => within(when().getByRole('region', { name: 'Opções do envio' }));
  const varySwitch = () => options().getByRole('switch', { name: 'Texto diferente em cada perfil' });
  const stagger = (name: string) =>
    within(options().getByRole('radiogroup', { name: 'Intervalo entre perfis da mesma rede' })).getByRole('radio', { name });
  const preview = () => when().getByRole('region', { name: 'Opções do envio' }).querySelector('[data-part="stagger-preview"]');
  const TWO_INSTAGRAM: TargetRef[] = [
    INSTAGRAM,
    { profileId: INSTAGRAM_CENTRO, destination: 'INSTAGRAM_REELS' },
    { profileId: FANPAGE_1, destination: 'FACEBOOK_REELS' },
  ];

  it('nascem desligadas e vão assim no pedido', async () => {
    const user = setupUser();
    seedReady();
    const { app, state } = await openPublish();

    expect(varySwitch()).not.toBeChecked();
    // A configuração do servidor (IA ligada) chega depois da primeira pintura.
    await waitFor(() => expect(varySwitch()).toBeEnabled());
    expect(varySwitch()).toHaveAccessibleDescription('A IA reescreve o texto de cada rede para cada perfil, mantendo a mensagem.');
    expect(stagger('Todos ao mesmo tempo')).toBeChecked();
    expect(preview()).toHaveTextContent('Todos os perfis saem ao mesmo tempo.');
    expect(publishBar().querySelector('[data-part="options"]')).not.toBeInTheDocument();

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.rawPublishCalls[0]).toMatchObject({ varyTextPerProfile: false, staggerMinutes: 0 });
  });

  it('liga a variação e o intervalo, mostra a previsão pela rede com mais perfis, guarda no rascunho e envia', async () => {
    const user = setupUser();
    const store = seedReady(TWO_INSTAGRAM);
    const { app, state } = await openPublish();

    await user.click(varySwitch());
    expect(varySwitch()).toBeChecked();
    await user.click(stagger('5 min'));
    expect(stagger('5 min')).toBeChecked();
    expect(preview()).toHaveTextContent(
      'Perfis da mesma rede saem a cada 5 minutos. O último perfil de Instagram sai cerca de 5 minutos depois do primeiro.',
    );
    expect(publishBar().querySelector('[data-part="options"]')).toHaveTextContent(
      'Texto diferente em cada perfil, pela IA. O último perfil de Instagram sai cerca de 5 minutos depois do primeiro.',
    );
    expect(store.getState()).toMatchObject({ varyTextPerProfile: true, staggerMinutes: 5 });

    // Um perfil só por rede: o intervalo não muda nada, e a tela diz isso.
    await user.click(profileBox('Instagram', 'Loja Centro'));
    expect(preview()).toHaveTextContent('Só faz diferença com mais de um perfil marcado na mesma rede.');
    await user.click(profileBox('Instagram', 'Loja Centro'));

    // Sair da aba e voltar preserva as duas escolhas.
    await act(() => app.router.navigate('/conexoes'));
    await screen.findByRole('heading', { level: 1, name: 'Conexões' }, { timeout: 4000 });
    await act(() => app.router.navigate('/publicar'));
    await screen.findByRole('heading', { level: 1, name: 'Publicar' });
    expect(varySwitch()).toBeChecked();
    expect(stagger('5 min')).toBeChecked();

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(createPublicationsRequestSchema.safeParse(state.rawPublishCalls[0]).success).toBe(true);
    expect(state.publishCalls[0]).toMatchObject({ mode: 'NOW', varyTextPerProfile: true, staggerMinutes: 5 });
    // Publicado: o rascunho novo começa com as opções desligadas.
    expect(draftStore().getState()).toMatchObject({ varyTextPerProfile: false, staggerMinutes: 0 });
  });

  it('sem IA no servidor, a variação fica desabilitada com o motivo e nunca é pedida', async () => {
    const user = setupUser();
    // Rascunho antigo, de quando a IA existia.
    seedReady().setPublishOptions({ varyTextPerProfile: true });
    const { app, state } = await openPublish({ config: { aiEnabled: false } });

    await waitFor(() => expect(varySwitch()).toBeDisabled());
    expect(varySwitch()).not.toBeChecked();
    expect(varySwitch()).toHaveAccessibleDescription(
      'A IA reescreve o texto de cada rede para cada perfil, mantendo a mensagem. Precisa da IA, que não está configurada neste servidor.',
    );
    // O intervalo não depende da IA.
    await user.click(stagger('30 min'));

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.publishCalls[0]).toMatchObject({ varyTextPerProfile: false, staggerMinutes: 30 });
  });

  it.each([
    [409, 'PROVIDER_NOT_CONFIGURED', 'A IA não está configurada'],
    [503, 'AI_UNAVAILABLE', 'A IA não respondeu'],
  ] as const)('recusa %i %s: explica, mantém o rascunho e oferece publicar sem a variação', async (status, code, title) => {
    const user = setupUser();
    seedReady(TWO_INSTAGRAM).setPublishOptions({ varyTextPerProfile: true, staggerMinutes: 2 });
    const replies = [apiError(status, code, 'A IA não pôde escrever os textos.')];
    const { app, state } = await openPublish({ onPublish: () => replies.shift() });

    await user.click(publishButton());
    const alert = (await when().findByText(title)).closest('[role="alert"]') as HTMLElement;
    expect(alert).toHaveTextContent('Nada foi publicado');
    expect(alert).toHaveTextContent('Você também pode publicar sem a variação: todos os perfis de uma rede saem com o mesmo texto.');
    expect(screen.getByRole('heading', { level: 2, name: /Quando$/ })).toHaveFocus();
    expect(where(app)).toBe('/publicar');
    expect(videoTile('lancamento.mp4')).toHaveAttribute('data-status', 'ready');
    expect(state.publishCalls[0]).toMatchObject({ varyTextPerProfile: true, staggerMinutes: 2 });

    await user.click(within(alert).getByRole('button', { name: 'Publicar sem a variação' }));
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.publishCalls).toHaveLength(2);
    // Só a variação sai; o intervalo escolhido continua.
    expect(state.publishCalls[1]).toMatchObject({ varyTextPerProfile: false, staggerMinutes: 2 });
  });
});

describe('Publicar — reutilizar (?reutilizar=<id>)', () => {
  it('abre com o vídeo e o texto-base da publicação escolhida', async () => {
    const publication = publicationDetailFixture();
    const { app } = await openPublish({
      route: `/publicar?reutilizar=${publication.id}`,
      publications: [publication],
      library: [mediaFixture()],
    });

    const tile = await waitFor(() => videoTile('lancamento.mp4'));
    expect(tile).toHaveAttribute('data-status', 'ready');
    expect(within(step('Texto')).getByRole('textbox', { name: /^Texto-base/ })).toHaveValue(publication.baseText);
    // O parâmetro sai do endereço: recarregar a aba não repete a ação.
    await waitFor(() => expect(where(app)).toBe('/publicar'));
    expect(draftStore().getState().videos.map((video) => video.mediaId)).toEqual([mediaId()]);
  });

  it('se o vídeo não existe mais, traz só o texto-base e avisa', async () => {
    const publication = publicationDetailFixture();
    const { app } = await openPublish({ route: `/publicar?reutilizar=${publication.id}`, publications: [publication] });

    expect(await screen.findByText('O vídeo desta publicação não está mais disponível')).toBeInTheDocument();
    expect(within(step('Texto')).getByRole('textbox', { name: /^Texto-base/ })).toHaveValue(publication.baseText);
    expect(within(step('Vídeos')).queryByRole('list', { name: 'Vídeos do lote' })).not.toBeInTheDocument();
    await waitFor(() => expect(where(app)).toBe('/publicar'));
  });

  it('vídeo com o arquivo removido para liberar espaço (P6): não entra no lote; traz o texto-base e diz o motivo', async () => {
    const base = publicationDetailFixture();
    const publication = publicationDetailFixture({ media: { ...base.media, purgedAt: '2026-12-01T03:00:00.000Z' } });
    const { app } = await openPublish({
      route: `/publicar?reutilizar=${publication.id}`,
      publications: [publication],
      library: [mediaFixture({ purgedAt: '2026-12-01T03:00:00.000Z' })],
    });

    expect(await screen.findByText('O arquivo do vídeo desta publicação foi removido para liberar espaço')).toBeInTheDocument();
    expect(within(step('Texto')).getByRole('textbox', { name: /^Texto-base/ })).toHaveValue(publication.baseText);
    expect(draftStore().getState().videos).toHaveLength(0);
    await waitFor(() => expect(where(app)).toBe('/publicar'));
  });

  it('a publicação não diz, mas o vídeo já teve o arquivo removido (leitura do vídeo): mesmo aviso', async () => {
    const publication = publicationDetailFixture();
    await openPublish({
      route: `/publicar?reutilizar=${publication.id}`,
      publications: [publication],
      library: [mediaFixture({ purgedAt: '2026-12-01T03:00:00.000Z' })],
    });

    expect(await screen.findByText('O arquivo do vídeo desta publicação foi removido para liberar espaço')).toBeInTheDocument();
    expect(draftStore().getState().videos).toHaveLength(0);
  });

  it('publicação inexistente ou endereço inválido: explica e deixa seguir sem reutilizar', async () => {
    const user = setupUser();
    const { app } = await openPublish({ route: `/publicar?reutilizar=${publicationId(9)}` });

    const alert = (await screen.findByText('Não foi possível carregar a publicação a reutilizar')).closest('[role="alert"]') as HTMLElement;
    expect(alert).toHaveTextContent('Publicação não encontrada.');
    await user.click(within(alert).getByRole('button', { name: 'Seguir sem reutilizar' }));
    await waitFor(() => expect(where(app)).toBe('/publicar'));
    expect(screen.queryByText('Não foi possível carregar a publicação a reutilizar')).not.toBeInTheDocument();

    await act(() => app.router.navigate('/publicar?reutilizar=nao-e-um-id'));
    expect(await screen.findByText('Não foi possível reutilizar')).toBeInTheDocument();
    await waitFor(() => expect(where(app)).toBe('/publicar'));
  });
});

describe('Publicar — rascunho', () => {
  it('sair da aba e voltar preserva vídeos, textos e seleção; o envio em andamento continua', async () => {
    const user = setupUser();
    const { app, state } = await openPublish({ partSize: 2, partDelayMs: 150 });

    await waitFor(() => expect(fileInput()).toBeEnabled());
    await user.upload(fileInput(), videoFile('lancamento.mp4', 10));
    await user.click(within(step('Texto')).getByRole('textbox', { name: /^Texto-base/ }));
    await user.paste('Rascunho que não pode se perder');
    await user.click(profileBox('Instagram', 'Clínica Aurora'));
    await user.click(when().getByRole('radio', { name: 'Agendar' }));
    await waitFor(() => expect(state.uploads).toHaveLength(1));
    expect(state.uploads[0]?.completeCalls).toBe(0);

    // Vai para outra aba com o envio no meio.
    await act(() => app.router.navigate('/conexoes'));
    await screen.findByRole('heading', { level: 1, name: 'Conexões' }, { timeout: 4000 });
    expect(screen.queryByRole('heading', { level: 1, name: 'Publicar' })).not.toBeInTheDocument();
    // O envio termina mesmo com a tela fechada.
    await waitFor(() => expect(state.uploads[0]?.completeCalls).toBe(1), { timeout: 4000 });
    expect(state.uploads[0]?.cancelled).toBe(false);

    await act(() => app.router.navigate('/publicar'));
    await screen.findByRole('heading', { level: 1, name: 'Publicar' });

    await waitFor(() => expect(videoTile('lancamento.mp4')).toHaveAttribute('data-status', 'ready'));
    expect(within(step('Texto')).getByRole('textbox', { name: /^Texto-base/ })).toHaveValue('Rascunho que não pode se perder');
    expect(await waitFor(() => profileBox('Instagram', 'Clínica Aurora'))).toBeChecked();
    expect(when().getByRole('radio', { name: 'Agendar' })).toBeChecked();
    expect(state.uploads).toHaveLength(1);
  });
});
