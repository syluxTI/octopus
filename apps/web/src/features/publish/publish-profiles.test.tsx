import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { publishBatchPath } from '@/app/paths';
import { blockListFixture } from '@/features/connections/fixtures';
import { setupUser, where } from '@/features/connections/test-support';
import { renderApp } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import type { PublishDraftStore } from './draft-store';
import { BATCH_ID, INSTAGRAM_AURORA, mediaFixture, mediaId, TIKTOK_AURORA, YOUTUBE_AURORA } from './fixtures';
import { TIKTOK_DRAFT_NOTICE, TIKTOK_DRAFT_TITLE, YOUTUBE_BOTH_SHORT_NOTICE } from './publish-model';
import {
  draftStore,
  missingItems,
  mockPublishApi,
  openPublish,
  profileBox,
  publishBar,
  publishButton,
  setupPublishTests,
  shortcut,
  step,
} from './test-support';

setupPublishTests();

const profiles = () => within(step('Perfis'));
const summary = () => publishBar().querySelector('[data-part="summary"]')?.textContent;
const block = (name: string) => profiles().getByRole('region', { name: `Bloco ${name}` });
const checkedBoxes = () =>
  profiles()
    .getAllByRole('checkbox')
    .filter((box) => box.closest('[data-profile]') !== null && box.getAttribute('aria-checked') === 'true')
    .length;

/** Rascunho com um vídeo pronto e o texto de todos os destinos escrito (para chegar ao botão de publicar). */
function seedReady(overrides: Parameters<typeof mediaFixture>[0] = {}): PublishDraftStore {
  const store = draftStore();
  store.addAssets([mediaFixture(overrides)]);
  const key = store.getState().videos[0]?.key ?? '';
  store.setBaseText(key, 'Texto-base');
  for (const destination of ['INSTAGRAM_REELS', 'TIKTOK_VIDEO', 'FACEBOOK_REELS'] as const) {
    store.editDestinationText(key, destination, { body: 'Legenda' });
  }
  for (const destination of ['YOUTUBE_VIDEO', 'YOUTUBE_SHORTS'] as const) {
    store.editDestinationText(key, destination, { title: 'Título', body: 'Descrição' });
  }
  return store;
}

describe('Publicar — passo 3: perfis', () => {
  it('mostra a grade por bloco; só perfil conectado, ligado e ativo pode ser marcado, os demais dizem o motivo', async () => {
    await openPublish();

    const aurora = within(block('Clínica Aurora'));
    expect(aurora.getAllByRole('checkbox').map((box) => box.getAttribute('aria-checked'))).toEqual(
      Array(6).fill('false'),
    );
    expect(profileBox('Instagram', 'Clínica Aurora')).toBeEnabled();
    expect(profileBox('Facebook', 'Aurora Estética')).toBeEnabled();
    expect(profileBox('YouTube', 'Canal Aurora', 'Vídeo')).toBeEnabled();
    expect(profileBox('YouTube', 'Canal Aurora', 'Shorts')).toBeEnabled();

    const expired = profileBox('TikTok', 'Loja Centro');
    expect(expired).toBeDisabled();
    const tile = expired.closest('[data-profile]') as HTMLElement;
    expect(tile).toHaveTextContent('Expirada');
    expect(tile).toHaveTextContent(
      'O TikTok encerrou o acesso desta conta. Reconecte para voltar a publicar.',
    );
    expect(within(tile).getByRole('link', { name: 'Resolver em Conexões' })).toHaveAttribute(
      'href',
      '/conexoes',
    );

    expect(profiles().getByText('Nenhum perfil marcado')).toBeInTheDocument();
    expect(missingItems()).toContain('Marque ao menos um perfil.');
    expect(publishButton()).toBeDisabled();
  });

  it('sem nenhum perfil conectado, explica e leva à aba Conexões', async () => {
    await openPublish({ blocks: [] });

    expect(profiles().getByRole('heading', { name: 'Nenhum perfil conectado' })).toBeInTheDocument();
    expect(profiles().getByRole('link', { name: 'Abrir Conexões' })).toHaveAttribute('href', '/conexoes');
  });

  it('erro ao carregar os perfis oferece tentar de novo', async () => {
    const user = setupUser();
    const state = mockPublishApi();
    let fail = true;
    server.use(
      http.get(`*${API}/blocks`, () =>
        fail
          ? apiError(500, 'INTERNAL_ERROR', 'Erro interno.')
          : HttpResponse.json(blockListFixture(state.blocks)),
      ),
    );
    renderApp({ route: '/publicar', session: 'CLIENT' });

    expect(
      await screen.findByText('Não foi possível carregar os perfis', undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(profiles().getByText(/Erro interno\./)).toBeInTheDocument();

    fail = false;
    await user.click(profiles().getByRole('button', { name: 'Tentar de novo' }));
    expect(await profiles().findByRole('region', { name: 'Bloco Clínica Aurora' })).toBeInTheDocument();
  });

  it('atalhos: rede inteira, bloco inteiro, todos e limpar', async () => {
    const user = setupUser();
    await openPublish();

    await user.click(shortcut('Instagram'));
    expect(profileBox('Instagram', 'Clínica Aurora')).toBeChecked();
    expect(profileBox('Instagram', 'Loja Centro')).toBeChecked();
    expect(checkedBoxes()).toBe(2);
    expect(shortcut('Instagram')).toHaveAttribute('aria-pressed', 'true');
    expect(profiles().getByText('2 perfis marcados')).toBeInTheDocument();

    await user.click(shortcut('Instagram'));
    expect(checkedBoxes()).toBe(0);

    await user.click(shortcut('Todos'));
    // Tudo o que pode receber: 2 Instagram, TikTok, 2 fanpages e UM destino do canal do YouTube.
    expect(checkedBoxes()).toBe(6);
    expect(profileBox('TikTok', 'Loja Centro')).not.toBeChecked();
    expect(profileBox('YouTube', 'Canal Aurora', 'Vídeo')).toBeChecked();
    expect(profileBox('YouTube', 'Canal Aurora', 'Shorts')).not.toBeChecked();
    expect(summary()).toBe('0 vídeos × 6 perfis = 0 publicações');
    expect(profiles().getByRole('button', { name: 'Bloco inteiro: Clínica Aurora' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(profiles().getByRole('button', { name: 'Bloco inteiro: Clínica Aurora' }));
    expect(checkedBoxes()).toBe(1);
    expect(profileBox('Instagram', 'Loja Centro')).toBeChecked();

    await user.click(shortcut('Limpar'));
    expect(checkedBoxes()).toBe(0);
    expect(profiles().getByText('Nenhum perfil marcado')).toBeInTheDocument();

    await user.click(profiles().getByRole('button', { name: 'Bloco inteiro: Clínica Aurora' }));
    expect(checkedBoxes()).toBe(5);
    expect(
      within(block('Loja Centro'))
        .getAllByRole('checkbox')
        .every((box) => box.getAttribute('aria-checked') === 'false'),
    ).toBe(true);
  });

  it('canal do YouTube: sugere Shorts para vídeo curto; com os dois marcados avisa que são dois envios exibidos como Shorts, e envia os dois destinos', async () => {
    const user = setupUser();
    seedReady({ durationMs: 42_000 });
    const { app, state } = await openPublish();

    const shorts = profileBox('YouTube', 'Canal Aurora', 'Shorts');
    expect(shorts.closest('[data-profile]')).toHaveTextContent('Shorts · sugerido');
    expect(profiles().getByText(/Os vídeos do lote têm duração de Short/)).toBeInTheDocument();

    // O atalho marca só o destino sugerido.
    await user.click(profiles().getByRole('button', { name: 'Bloco inteiro: Clínica Aurora' }));
    expect(shorts).toBeChecked();
    expect(profileBox('YouTube', 'Canal Aurora', 'Vídeo')).not.toBeChecked();
    await user.click(shortcut('Limpar'));

    await user.click(profileBox('YouTube', 'Canal Aurora', 'Shorts'));
    await user.click(profileBox('YouTube', 'Canal Aurora', 'Vídeo'));
    // P1: um envio para cada destino. O aviso é só informativo (nada de "enviado uma vez só" ou "Não enviado").
    expect(YOUTUBE_BOTH_SHORT_NOTICE).toBe(
      'Vídeo e Shorts marcados: serão dois envios neste canal. Como o vídeo tem até 3 minutos, o YouTube exibe os dois como Shorts.',
    );
    expect(profileBox('YouTube', 'Canal Aurora', 'Vídeo').closest('[data-profile]')).toHaveTextContent(YOUTUBE_BOTH_SHORT_NOTICE);
    expect(profiles().getAllByText(YOUTUBE_BOTH_SHORT_NOTICE)).toHaveLength(1);
    expect(step('Perfis')).not.toHaveTextContent(/uma vez só|Não enviado|atendid/);
    expect(missingItems()).toEqual([]);
    expect(profiles().getByText('1 perfil marcado · 2 destinos')).toBeInTheDocument();
    expect(summary()).toBe('1 vídeo × 2 destinos = 2 publicações');

    // Opções do YouTube com os padrões do contrato; valem para os dois destinos.
    const options = within(profiles().getByRole('region', { name: 'Opções do YouTube' }));
    expect(options.getByRole('combobox', { name: 'Visibilidade no YouTube' })).toHaveTextContent('Público');
    expect(options.getByRole('checkbox', { name: 'Feito para crianças' })).not.toBeChecked();
    expect(options.getByRole('checkbox', { name: 'Notificar os inscritos' })).toBeChecked();
    expect(
      options.getByRole('checkbox', { name: 'Contém conteúdo alterado ou sintético' }),
    ).not.toBeChecked();
    expect(options.getByRole('checkbox', { name: 'Inclui promoção paga' })).not.toBeChecked();
    await user.click(options.getByRole('checkbox', { name: 'Inclui promoção paga' }));
    await user.click(options.getByRole('checkbox', { name: 'Notificar os inscritos' }));

    expect(missingItems()).toEqual([]);
    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));

    const [request] = state.publishCalls;
    expect(request?.targets).toEqual([
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' },
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_SHORTS' },
    ]);
    expect(request?.items[0]?.texts.map((text) => [text.destination, text.options])).toEqual([
      [
        'YOUTUBE_VIDEO',
        expect.objectContaining({
          privacyStatus: 'public',
          madeForKids: false,
          notifySubscribers: false,
          paidProductPlacement: true,
        }),
      ],
      [
        'YOUTUBE_SHORTS',
        expect.objectContaining({
          privacyStatus: 'public',
          madeForKids: false,
          notifySubscribers: false,
          paidProductPlacement: true,
        }),
      ],
    ]);
  });

  it('vídeo longo: a sugestão do canal é Vídeo', async () => {
    seedReady({ durationMs: 600_000 });
    await openPublish();

    expect(profileBox('YouTube', 'Canal Aurora', 'Vídeo').closest('[data-profile]')).toHaveTextContent(
      'Vídeo · sugerido',
    );
    expect(profiles().queryByText(/Os vídeos do lote têm duração de Short/)).not.toBeInTheDocument();
  });

  it('vídeo longo com Vídeo e Shorts marcados: dois envios, sem aviso de Short', async () => {
    const user = setupUser();
    seedReady({ durationMs: 150_000 + 60_000 });
    const { app, state } = await openPublish();

    await user.click(profileBox('YouTube', 'Canal Aurora', 'Vídeo'));
    await user.click(profileBox('YouTube', 'Canal Aurora', 'Shorts'));
    expect(profiles().queryByText(YOUTUBE_BOTH_SHORT_NOTICE)).not.toBeInTheDocument();
    expect(summary()).toBe('1 vídeo × 2 destinos = 2 publicações');

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.publishCalls[0]?.targets).toEqual([
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' },
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_SHORTS' },
    ]);
  });

  it('Facebook acima de 90 segundos: não bloqueia, avisa que sai como vídeo comum da Página (P8)', async () => {
    const user = setupUser();
    seedReady({ durationMs: 120_000 });
    const { app, state } = await openPublish();

    await user.click(profileBox('Facebook', 'Aurora Estética'));

    expect(profiles().queryByText('Há vídeo que um destino marcado não aceita')).not.toBeInTheDocument();
    expect(profiles().getByText('Antes de publicar')).toBeInTheDocument();
    expect(step('Perfis')).toHaveTextContent(
      /“lancamento\.mp4” em Facebook( Reels)?: Vídeos acima de 90 segundos saem como vídeo comum da Página, não como Reel\./,
    );
    expect(missingItems()).toEqual([]);
    expect(publishButton()).toBeEnabled();

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.publishCalls[0]?.targets).toEqual([expect.objectContaining({ destination: 'FACEBOOK_REELS' })]);
  });

  it('Instagram: a opção de mostrar no feed nasce ligada e vai em texts[].options', async () => {
    const user = setupUser();
    seedReady();
    const { app, state } = await openPublish();

    await user.click(profileBox('Instagram', 'Clínica Aurora'));
    const feed = within(profiles().getByRole('region', { name: 'Opções do Instagram' })).getByRole('switch', {
      name: 'Mostrar também no feed do perfil',
    });
    expect(feed).toBeChecked();
    await user.click(feed);

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.publishCalls[0]?.items[0]?.texts).toEqual([
      expect.objectContaining({ destination: 'INSTAGRAM_REELS', options: { shareToFeed: false } }),
    ]);
    expect(state.publishCalls[0]?.targets).toEqual([
      { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
    ]);
  });

  it('TikTok: vai como rascunho — sem opções da conta, com o aviso junto ao TikTok e no resumo, e o alvo sem options', async () => {
    const user = setupUser();
    seedReady();
    const { app, state } = await openPublish();

    expect(profiles().queryByText(TIKTOK_DRAFT_TITLE)).not.toBeInTheDocument();
    expect(publishBar().querySelector('[data-part="tiktok-draft"]')).toBeNull();

    await user.click(profileBox('TikTok', 'Clínica Aurora'));

    // Nada de privacidade, interações ou conteúdo comercial: isso é escolhido no app do TikTok.
    expect(profiles().queryByRole('region', { name: /^TikTok:/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: /Quem pode ver/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Music Usage Confirmation|Branded Content Policy/)).not.toBeInTheDocument();
    expect(profiles().queryByRole('heading', { name: 'Opções de publicação' })).not.toBeInTheDocument();

    const notice = profiles().getByText(TIKTOK_DRAFT_TITLE).closest('[data-tone="info"]') as HTMLElement;
    expect(notice).toHaveTextContent(TIKTOK_DRAFT_NOTICE);
    expect(notice).toHaveTextContent('Cada conta do TikTok aceita até 5 rascunhos pendentes em 24 horas.');
    expect(notice).not.toHaveTextContent(/ficam aguardando a liberação do limite/);
    const bar = publishBar().querySelector('[data-part="tiktok-draft"]');
    expect(bar).toHaveTextContent(TIKTOK_DRAFT_NOTICE);
    expect(bar).toHaveTextContent('5 rascunhos pendentes em 24 horas');

    expect(missingItems()).toEqual([]);
    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.rawPublishCalls[0]).toMatchObject({ targets: [{ profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO' }] });
    expect((state.rawPublishCalls[0] as { targets: object[] }).targets[0]).not.toHaveProperty('options');
    expect(state.publishCalls[0]?.items[0]?.texts.map((text) => text.options)).toEqual([undefined]);
  });

  it('TikTok: lote com mais vídeos do que o limite de rascunhos avisa que o excesso aguarda a liberação', async () => {
    const user = setupUser();
    const store = draftStore();
    store.addAssets(Array.from({ length: 6 }, (_, index) => mediaFixture({ id: mediaId(index + 1), originalName: `video-${index + 1}.mp4` })));
    for (const video of store.getState().videos) {
      store.setBaseText(video.key, 'Texto-base');
      store.editDestinationText(video.key, 'TIKTOK_VIDEO', { body: 'Legenda' });
    }
    await openPublish();

    await user.click(profileBox('TikTok', 'Clínica Aurora'));
    const note =
      'Este lote manda 6 rascunhos para cada conta do TikTok marcada: os que passarem de 5 ficam aguardando a liberação do limite.';
    expect(profiles().getByText(TIKTOK_DRAFT_TITLE).closest('[data-tone="info"]')).toHaveTextContent(note);
    expect(publishBar().querySelector('[data-part="tiktok-draft"]')).toHaveTextContent(note);
    // É só um aviso: não impede publicar.
    expect(missingItems()).toEqual([]);
  });

  it('avisa ANTES de publicar quando um destino marcado não aceita o vídeo, e bloqueia até resolver', async () => {
    const user = setupUser();
    const reason = 'O YouTube Shorts aceita vídeos de até 3 minutos';
    seedReady({
      durationMs: 240_000,
      compatibility: mediaFixture().compatibility.map((item) =>
        item.destination === 'YOUTUBE_SHORTS' ? { ...item, ok: false, reasons: [reason] } : item,
      ),
    });
    await openPublish();

    await user.click(profileBox('YouTube', 'Canal Aurora', 'Shorts'));

    const alert = profiles()
      .getByText('Há vídeo que um destino marcado não aceita')
      .closest('[role="alert"]') as HTMLElement;
    expect(alert).toHaveTextContent(`“lancamento.mp4” não pode ir para YouTube Shorts: ${reason}.`);
    expect(missingItems()).toEqual([`“lancamento.mp4” não pode ir para YouTube Shorts: ${reason}.`]);
    expect(publishButton()).toBeDisabled();

    await user.click(within(alert).getByRole('button', { name: 'Desmarcar YouTube Shorts' }));
    expect(profileBox('YouTube', 'Canal Aurora', 'Shorts')).not.toBeChecked();
    expect(profiles().queryByText('Há vídeo que um destino marcado não aceita')).not.toBeInTheDocument();
  });
});
