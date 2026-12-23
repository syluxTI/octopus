import { fallbackDestinationText, type Destination } from '@octopus/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { setupUser, where, type TestUser } from '@/features/connections/test-support';
import { publishBatchPath } from '@/app/paths';
import { apiError } from '@/test/server';
import type { PublishDraftStore, TargetRef } from './draft-store';
import { BATCH_ID, INSTAGRAM_AURORA, mediaFixture, mediaId, TIKTOK_AURORA, YOUTUBE_AURORA } from './fixtures';
import { TIKTOK_CAPTION_HINT } from './publish-model';
import { draftStore, missingItems, openPublish, publishBar, publishButton, setupPublishTests, step } from './test-support';

setupPublishTests();

const TARGETS: TargetRef[] = [
  { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
  { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' },
];

/** Rascunho já com um vídeo pronto e Instagram + YouTube marcados. */
function seed(recipe: (store: PublishDraftStore) => void = () => undefined): PublishDraftStore {
  const store = draftStore();
  store.addAssets([mediaFixture()]);
  store.setTargets(() => TARGETS);
  recipe(store);
  return store;
}

const text = () => within(step('Texto'));
const baseField = () => text().getByRole('textbox', { name: /^Texto-base/ });
const preview = (destination: string) => text().getByRole('radio', { name: destination });
const caption = (label: string) => text().getByRole('textbox', { name: new RegExp(`^${label}`) });

async function writeBase(user: TestUser, value: string): Promise<void> {
  await user.click(baseField());
  await user.paste(value);
}

describe('Publicar — passo 2: texto', () => {
  it('TikTok: o texto é a legenda sugerida, que a pessoa cola no app do TikTok', async () => {
    const user = setupUser();
    seed((store) => store.setTargets(() => [{ profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO' }]));
    await openPublish();

    await writeBase(user, 'Novidade da semana');
    await user.click(text().getByRole('button', { name: 'Adaptar para as redes' }));
    const field = await waitFor(() => caption('Legenda sugerida \\(você cola no app do TikTok\\)'));
    expect(field).toHaveValue('IA TIKTOK_VIDEO: Novidade da semana');
    expect(field).toHaveAccessibleDescription(expect.stringContaining(TIKTOK_CAPTION_HINT));
    expect(text().queryByRole('textbox', { name: /^Legenda do TikTok/ })).not.toBeInTheDocument();
  });

  it('adapta para os destinos marcados, deixa editar e envia os indicadores aiGenerated/edited certos', async () => {
    const user = setupUser();
    seed();
    const { app, state } = await openPublish();

    expect(text().getByText('Escreva o texto-base para gerar a versão de cada rede.')).toBeInTheDocument();
    await writeBase(user, 'Novidade da semana');
    await user.click(text().getByRole('textbox', { name: /^Orientação de tom/ }));
    await user.paste('sem emojis');
    await user.click(text().getByRole('button', { name: 'Adaptar para as redes' }));

    await waitFor(() => expect(caption('Legenda do Instagram')).toHaveValue('IA INSTAGRAM_REELS: Novidade da semana'));
    expect(state.adaptCalls).toEqual([
      { baseText: 'Novidade da semana', destinations: ['INSTAGRAM_REELS', 'YOUTUBE_VIDEO'], guidance: 'sem emojis' },
    ]);
    expect(preview('Instagram')).toBeChecked();
    expect(text().getByText('Gerado pela IA')).toBeInTheDocument();

    // Editar marca o texto como editado; desfazer volta ao que a IA entregou.
    await user.type(caption('Legenda do Instagram'), ' Venha!');
    expect(text().getByText('Gerado pela IA · editado')).toBeInTheDocument();
    await user.click(text().getByRole('button', { name: 'Desfazer edições' }));
    expect(caption('Legenda do Instagram')).toHaveValue('IA INSTAGRAM_REELS: Novidade da semana');
    expect(text().getByText('Gerado pela IA')).toBeInTheDocument();
    await user.type(caption('Legenda do Instagram'), ' Venha!');

    // O YouTube tem título; fica como a IA entregou.
    await user.click(preview('YouTube'));
    expect(caption('Título do YouTube')).toHaveValue('Título da IA');
    expect(caption('Descrição do YouTube')).toHaveValue('IA YOUTUBE_VIDEO: Novidade da semana');

    expect(missingItems()).toEqual([]);
    await user.click(publishButton());

    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.publishCalls).toHaveLength(1);
    expect(state.publishCalls[0]?.items[0]?.texts).toEqual([
      expect.objectContaining({
        destination: 'INSTAGRAM_REELS',
        title: null,
        body: 'IA INSTAGRAM_REELS: Novidade da semana Venha!',
        aiGenerated: true,
        edited: true,
      }),
      expect.objectContaining({
        destination: 'YOUTUBE_VIDEO',
        title: 'Título da IA',
        body: 'IA YOUTUBE_VIDEO: Novidade da semana',
        aiGenerated: true,
        edited: false,
      }),
    ]);
  });

  it('sem IA no servidor, o ADMIN recebe o caminho para gravar a chave em Configurações → Integrações', async () => {
    await openPublish({ session: 'ADMIN', config: { aiEnabled: false } });
    const notice = (await text().findByText('Adaptação por IA desligada')).closest('[role="status"]') as HTMLElement;
    expect(notice).toHaveTextContent('Para ligar a adaptação, grave a chave em Configurações → Integrações.');
    expect(notice).not.toHaveTextContent('fale com o administrador');
    expect(within(notice).getByRole('link', { name: 'Configurações → Integrações' })).toHaveAttribute(
      'href',
      '/configuracoes/integracoes',
    );
  });

  it('sem IA no servidor: avisa que o texto será copiado e envia aiGenerated = false', async () => {
    const user = setupUser();
    seed();
    const { app, state } = await openPublish({
      config: { aiEnabled: false },
      // Sem chave de IA a API responde 200 com a cópia do texto-base.
      onAdapt: (request) =>
        HttpResponse.json({
          texts: request.destinations.map((destination) => ({
            destination,
            ...fallbackDestinationText(destination, request.baseText),
            aiGenerated: false,
          })),
          aiGenerated: false,
          model: null,
        }),
    });

    expect(await text().findByText('Adaptação por IA desligada')).toBeInTheDocument();
    expect(text().getByText(/o texto-base será copiado para cada rede, sem adaptação/)).toBeInTheDocument();
    // O Cliente não grava a chave: o aviso manda procurar o administrador, sem link.
    expect(text().getByText(/Para ligar a adaptação, fale com o administrador do Octopus\./)).toBeInTheDocument();
    expect(text().queryByRole('link', { name: 'Configurações → Integrações' })).not.toBeInTheDocument();
    expect(text().queryByRole('textbox', { name: /^Orientação de tom/ })).not.toBeInTheDocument();

    await writeBase(user, 'Promoção de dezembro');
    await user.click(text().getByRole('button', { name: 'Copiar para as redes' }));

    await waitFor(() => expect(caption('Legenda do Instagram')).toHaveValue('Promoção de dezembro'));
    expect(text().getByText('Cópia do texto-base')).toBeInTheDocument();
    expect(state.adaptCalls).toEqual([{ baseText: 'Promoção de dezembro', destinations: ['INSTAGRAM_REELS', 'YOUTUBE_VIDEO'] }]);

    await user.click(publishButton());
    await waitFor(() => expect(where(app)).toBe(publishBatchPath(BATCH_ID)));
    expect(state.publishCalls[0]?.items[0]?.texts.map((item) => [item.destination, item.aiGenerated, item.edited])).toEqual([
      ['INSTAGRAM_REELS', false, false],
      ['YOUTUBE_VIDEO', false, false],
    ]);
  });

  it('IA fora do ar (503): oferece copiar o texto-base, já dentro das regras de cada rede', async () => {
    const user = setupUser();
    seed();
    let down = true;
    const { state } = await openPublish({
      onAdapt: () => (down ? apiError(503, 'AI_UNAVAILABLE', 'A IA não respondeu. Tente de novo em instantes.') : undefined),
    });

    await writeBase(user, 'Promo <especial> da semana\nSó até sábado.');
    await user.click(text().getByRole('button', { name: 'Adaptar para as redes' }));

    const alert = (await text().findByText('A adaptação por IA está fora do ar')).closest('[role="alert"]') as HTMLElement;
    expect(alert).toHaveTextContent('A IA não respondeu. Tente de novo em instantes.');
    expect(missingItems()).toContain('Falta o texto de Instagram.');

    await user.click(within(alert).getByRole('button', { name: 'Copiar o texto-base para as redes' }));

    expect(text().queryByText('A adaptação por IA está fora do ar')).not.toBeInTheDocument();
    expect(caption('Legenda do Instagram')).toHaveValue('Promo <especial> da semana\nSó até sábado.');
    expect(text().getByText('Cópia do texto-base')).toBeInTheDocument();
    // O YouTube recusa "<" e ">": a cópia já sai sem eles, com a primeira linha como título.
    await user.click(preview('YouTube'));
    const copy = fallbackDestinationText('YOUTUBE_VIDEO', 'Promo <especial> da semana\nSó até sábado.');
    expect(caption('Título do YouTube')).toHaveValue(copy.title);
    expect(caption('Título do YouTube')).toHaveValue('Promo especial da semana');
    expect(caption('Descrição do YouTube')).toHaveValue(copy.body);
    expect(missingItems()).toEqual([]);

    // A IA voltou: adaptar de novo substitui as cópias (sem pedir confirmação, pois nada foi editado).
    down = false;
    await user.click(text().getByRole('button', { name: 'Adaptar de novo' }));
    await waitFor(() => expect(caption('Título do YouTube')).toHaveValue('Título da IA'));
    expect(state.adaptCalls).toHaveLength(2);
  });

  it('avisa quando a IA não entregou um destino e ele ficou com a cópia do texto-base', async () => {
    const user = setupUser();
    seed();
    await openPublish({
      onAdapt: (request) =>
        HttpResponse.json({
          texts: request.destinations.map((destination: Destination) =>
            destination === 'YOUTUBE_VIDEO'
              ? { destination, ...fallbackDestinationText(destination, request.baseText), aiGenerated: false }
              : { destination, title: null, body: 'Versão da IA', aiGenerated: true },
          ),
          aiGenerated: true,
          model: 'modelo-de-teste',
        }),
    });

    await writeBase(user, 'Novidade da semana');
    await user.click(text().getByRole('button', { name: 'Adaptar para as redes' }));

    expect(
      await text().findByText('O texto de YouTube é a cópia do seu texto-base: a IA não entregou a versão dessa rede.'),
    ).toBeInTheDocument();
    expect(text().getByText('Gerado pela IA')).toBeInTheDocument();
    await user.click(preview('YouTube'));
    expect(text().getByText('Cópia do texto-base')).toBeInTheDocument();
  });

  it('adaptar de novo pede confirmação quando há texto editado', async () => {
    const user = setupUser();
    seed();
    const { state } = await openPublish();

    await writeBase(user, 'Novidade da semana');
    await user.click(text().getByRole('button', { name: 'Adaptar para as redes' }));
    await waitFor(() => expect(caption('Legenda do Instagram')).toHaveValue('IA INSTAGRAM_REELS: Novidade da semana'));
    await user.type(caption('Legenda do Instagram'), ' Meu ajuste');

    await user.click(text().getByRole('button', { name: 'Adaptar de novo' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Adaptar de novo?' });
    expect(state.adaptCalls).toHaveLength(1);
    await user.click(within(dialog).getByRole('button', { name: 'Adaptar de novo' }));

    await waitFor(() => expect(state.adaptCalls).toHaveLength(2));
    await waitFor(() => expect(caption('Legenda do Instagram')).toHaveValue('IA INSTAGRAM_REELS: Novidade da semana'));
  });

  it('conta caracteres, hashtags e menções ao vivo e bloqueia a publicação acima do limite, dizendo onde', async () => {
    const user = setupUser();
    seed((store) => {
      const key = store.getState().videos[0]?.key ?? '';
      store.setBaseText(key, 'Texto-base');
      store.editDestinationText(key, 'INSTAGRAM_REELS', { body: 'Oi #um #dois @alguem' });
      store.editDestinationText(key, 'YOUTUBE_VIDEO', { title: 'Título', body: 'Descrição' });
    });
    await openPublish();

    expect(missingItems()).toEqual([]);
    expect(publishButton()).toBeEnabled();
    expect(text().getByText('20/2.200 caracteres')).toBeInTheDocument();
    expect(text().getByText('2/30 hashtags')).toBeInTheDocument();
    expect(text().getByText('1/20 menções')).toBeInTheDocument();

    fireEvent.change(caption('Legenda do Instagram'), { target: { value: 'a'.repeat(2201) } });

    const counter = text().getByText(/2\.201\/2\.200 caracteres/);
    expect(counter).toHaveAttribute('data-over', 'true');
    expect(caption('Legenda do Instagram')).toBeInvalid();
    expect(text().getByText('O texto para Instagram pode ter até 2200 caracteres (tem 2201)')).toBeInTheDocument();
    expect(missingItems()).toEqual(['O texto para Instagram pode ter até 2200 caracteres (tem 2201).']);
    expect(publishButton()).toBeDisabled();

    // Destino sem texto também bloqueia, e a tela diz qual.
    fireEvent.change(caption('Legenda do Instagram'), { target: { value: '' } });
    expect(missingItems()).toEqual(['Falta o texto de Instagram.']);
    fireEvent.change(caption('Legenda do Instagram'), { target: { value: 'Legenda' } });
    expect(missingItems()).toEqual([]);

    // YouTube: título com contador próprio; "<" e ">" são recusados.
    await user.click(preview('YouTube'));
    expect(text().getByText('6/100 caracteres')).toBeInTheDocument();
    // "Descrição" tem 9 letras e 11 bytes: o YouTube conta em bytes.
    expect(text().getByText('11/5.000 bytes')).toBeInTheDocument();
    fireEvent.change(caption('Título do YouTube'), { target: { value: 'Antes <e> depois' } });
    expect(missingItems()).toHaveLength(1);
    expect(missingItems()[0]).toMatch(/^O título para YouTube não pode ter/);
    expect(publishButton()).toBeDisabled();

    // O item da lista leva ao destino com problema.
    await user.click(preview('Instagram'));
    await user.click(within(publishBar()).getByRole('button', { name: /^O título para YouTube não pode ter/ }));
    expect(preview('YouTube')).toBeChecked();
    expect(screen.getByRole('heading', { level: 2, name: /Texto$/ })).toHaveFocus();
  });

  it('lote: cada vídeo tem o seu texto, e "Usar este texto em todos" copia o texto-base e as versões', async () => {
    const user = setupUser();
    const store = draftStore();
    store.addAssets([mediaFixture(), mediaFixture({ id: mediaId(2), originalName: 'bastidores.mp4' })]);
    store.setTargets(() => TARGETS.slice(0, 1));
    await openPublish();

    expect(missingItems()).toEqual([
      'Escreva o texto-base de “lancamento.mp4”.',
      'Falta o texto de Instagram de “lancamento.mp4”.',
      'Escreva o texto-base de “bastidores.mp4”.',
      'Falta o texto de Instagram de “bastidores.mp4”.',
    ]);
    expect(text().getByRole('combobox', { name: 'Vídeo deste texto' })).toHaveTextContent('1. lancamento.mp4');

    await writeBase(user, 'Novidade da semana');
    await user.click(text().getByRole('button', { name: 'Adaptar para as redes' }));
    await waitFor(() => expect(caption('Legenda do Instagram')).toHaveValue('IA INSTAGRAM_REELS: Novidade da semana'));
    expect(missingItems()).toEqual(['Escreva o texto-base de “bastidores.mp4”.', 'Falta o texto de Instagram de “bastidores.mp4”.']);

    // O item da lista abre o texto do vídeo que falta.
    await user.click(within(publishBar()).getByRole('button', { name: 'Escreva o texto-base de “bastidores.mp4”.' }));
    expect(text().getByRole('combobox', { name: 'Vídeo deste texto' })).toHaveTextContent('2. bastidores.mp4');
    expect(baseField()).toHaveValue('');

    await user.click(within(publishBar()).getByRole('button', { name: 'Falta o texto de Instagram de “bastidores.mp4”.' }));
    store.setActiveVideo(store.getState().videos[0]?.key ?? '');
    await waitFor(() => expect(baseField()).toHaveValue('Novidade da semana'));
    await user.click(text().getByRole('button', { name: 'Usar este texto em todos' }));

    expect(missingItems()).toEqual([]);
    expect(store.getState().videos.map((video) => video.text.byDestination.INSTAGRAM_REELS?.body)).toEqual([
      'IA INSTAGRAM_REELS: Novidade da semana',
      'IA INSTAGRAM_REELS: Novidade da semana',
    ]);
  });
});
