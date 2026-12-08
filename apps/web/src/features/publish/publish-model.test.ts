import { createPublicationsRequestSchema, type Profile } from '@polvo/shared';
import { describe, expect, it } from 'vitest';
import { BLOCK_AURORA, BLOCK_CENTRO, blockFixture, connectionFixture, profileFixture } from '@/features/connections/fixtures';
import { ApiError } from '@/lib/api';
import { PublishDraftStore, type PublishDraft, type TargetRef } from './draft-store';
import {
  FANPAGE_1,
  FANPAGE_2,
  INSTAGRAM_AURORA,
  INSTAGRAM_CENTRO,
  mediaFixture,
  mediaId,
  publishBlocksFixture,
  TIKTOK_AURORA,
  TIKTOK_CENTRO,
  YOUTUBE_AURORA,
} from './fixtures';
import {
  buildRequest,
  collectIssues,
  compatibilityProblems,
  effectiveTargets,
  isBlockFull,
  isDestinationFull,
  mapPublishError,
  originLabel,
  profileGroups,
  publishSummary,
  scheduledInstant,
  selectAll,
  suggestedYoutubeDestination,
  toggleBlock,
  toggleDestination,
  type ShortcutContext,
} from './publish-model';

const groups = profileGroups(publishBlocksFixture());
const context = (overrides: Partial<ShortcutContext> = {}): ShortcutContext => ({
  groups,
  youtube: 'YOUTUBE_VIDEO',
  ...overrides,
});
const profiles = new Map<string, Profile>(groups.flatMap((group) => group.entries.map((entry) => [entry.profile.id, entry.profile] as const)));
const keys = (targets: readonly TargetRef[]) => targets.map((target) => `${target.profileId}:${target.destination}`).sort();
const draftOf = (recipe: (store: PublishDraftStore) => void): PublishDraft => {
  const store = new PublishDraftStore();
  recipe(store);
  return store.getState();
};
const NOW = Date.parse('2026-12-02T15:00:00.000Z');

describe('grade de perfis', () => {
  it('agrupa por bloco, na ordem das redes, e diz por que um perfil não pode ser marcado', () => {
    expect(groups.map((group) => group.blockName)).toEqual([BLOCK_AURORA.name, BLOCK_CENTRO.name]);
    expect(groups[0]?.entries.map((entry) => entry.profile.id)).toEqual([INSTAGRAM_AURORA, TIKTOK_AURORA, FANPAGE_1, FANPAGE_2, YOUTUBE_AURORA]);
    expect(groups[0]?.entries.every((entry) => entry.unavailable === null)).toBe(true);
    const expired = groups[1]?.entries.find((entry) => entry.profile.id === TIKTOK_CENTRO);
    expect(expired).toMatchObject({ status: 'EXPIRED', unavailable: 'O TikTok encerrou o acesso desta conta. Reconecte para voltar a publicar.' });
  });

  it('perfil desligado aparece com o motivo; perfil sem conta por trás não aparece', () => {
    const [group] = profileGroups([
      blockFixture({
        connections: [
          connectionFixture('INSTAGRAM', { profiles: [profileFixture('INSTAGRAM', { enabled: false })] }),
          connectionFixture('TIKTOK', { profiles: [profileFixture('TIKTOK', { connected: false })] }),
        ],
      }),
    ]);
    expect(group?.entries).toHaveLength(1);
    expect(group?.entries[0]).toMatchObject({ status: 'ACTIVE', unavailable: 'Desligado na aba Conexões.' });
  });

  it('bloco sem perfil conectado fica de fora', () => {
    expect(profileGroups([blockFixture({ ...BLOCK_CENTRO })])).toEqual([]);
  });
});

describe('atalhos de seleção', () => {
  it('rede inteira marca e desmarca todos os perfis que atendem o destino', () => {
    const marked = toggleDestination([], context(), 'INSTAGRAM_REELS', true);
    expect(keys(marked)).toEqual(keys([
      { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
      { profileId: INSTAGRAM_CENTRO, destination: 'INSTAGRAM_REELS' },
    ]));
    expect(isDestinationFull(marked, context(), 'INSTAGRAM_REELS')).toBe(true);
    expect(isDestinationFull(marked, context(), 'FACEBOOK_REELS')).toBe(false);
    expect(toggleDestination(marked, context(), 'INSTAGRAM_REELS', false)).toEqual([]);
  });

  it('rede inteira nunca marca perfil expirado', () => {
    const marked = toggleDestination([], context(), 'TIKTOK_VIDEO', true);
    expect(keys(marked)).toEqual([`${TIKTOK_AURORA}:TIKTOK_VIDEO`]);
  });

  it('bloco inteiro marca um destino por perfil (no canal do YouTube, o sugerido)', () => {
    const marked = toggleBlock([], context({ youtube: 'YOUTUBE_SHORTS' }), BLOCK_AURORA.id, true);
    expect(keys(marked)).toEqual(keys([
      { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
      { profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO' },
      { profileId: FANPAGE_1, destination: 'FACEBOOK_REELS' },
      { profileId: FANPAGE_2, destination: 'FACEBOOK_REELS' },
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_SHORTS' },
    ]));
    expect(isBlockFull(marked, context(), BLOCK_AURORA.id)).toBe(true);
    expect(isBlockFull(marked, context(), BLOCK_CENTRO.id)).toBe(false);
    expect(toggleBlock(marked, context(), BLOCK_AURORA.id, false)).toEqual([]);
  });

  it('todos marca tudo o que pode receber, sem repetir e sem mexer no canal já escolhido', () => {
    const chosen: TargetRef[] = [{ profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_SHORTS' }];
    const marked = selectAll(chosen, context());
    expect(marked).toHaveLength(6);
    expect(new Set(keys(marked)).size).toBe(6);
    expect(keys(marked)).toContain(`${YOUTUBE_AURORA}:YOUTUBE_SHORTS`);
    expect(keys(marked)).not.toContain(`${YOUTUBE_AURORA}:YOUTUBE_VIDEO`);
    expect(marked.some((target) => target.profileId === TIKTOK_CENTRO)).toBe(false);
  });


  it('perfil que deixou de poder receber publicação sai do envio', () => {
    const marked: TargetRef[] = [
      { profileId: TIKTOK_CENTRO, destination: 'TIKTOK_VIDEO' },
      { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
    ];
    expect(effectiveTargets(marked, context())).toEqual([{ profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' }]);
  });
});

describe('vídeo × destino', () => {
  const videos = (durations: number[]) =>
    draftOf((store) => store.addAssets(durations.map((durationMs, index) => mediaFixture({ id: mediaId(index + 1), durationMs })))).videos;

  it('sugere Shorts só quando todos os vídeos têm duração de Short', () => {
    expect(suggestedYoutubeDestination(videos([42_000]))).toBe('YOUTUBE_SHORTS');
    expect(suggestedYoutubeDestination(videos([42_000, 600_000]))).toBe('YOUTUBE_VIDEO');
    expect(suggestedYoutubeDestination([])).toBe('YOUTUBE_VIDEO');
  });

  it('usa a compatibilidade informada pelo servidor para apontar o destino que não aceita o vídeo', () => {
    const reason = 'O YouTube Shorts aceita vídeos de até 3 minutos';
    const draft = draftOf((store) =>
      store.addAssets([
        mediaFixture({
          durationMs: 240_000,
          compatibility: mediaFixture().compatibility.map((item) =>
            item.destination === 'YOUTUBE_SHORTS' ? { ...item, ok: false, reasons: [reason] } : item,
          ),
        }),
      ]),
    );
    expect(compatibilityProblems(draft.videos, ['INSTAGRAM_REELS', 'YOUTUBE_SHORTS'])).toEqual([
      { videoKey: draft.videos[0]?.key, videoName: 'lancamento.mp4', destination: 'YOUTUBE_SHORTS', messages: [reason] },
    ]);
  });
});

describe('o que falta para publicar', () => {
  const targets: TargetRef[] = [
    { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
    { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' },
  ];
  const ready = (recipe: (store: PublishDraftStore, key: string) => void = () => undefined) =>
    draftOf((store) => {
      store.addAssets([mediaFixture()]);
      const key = store.getState().videos[0]?.key ?? '';
      store.setBaseText(key, 'Texto-base');
      store.editDestinationText(key, 'INSTAGRAM_REELS', { body: 'Legenda' });
      store.editDestinationText(key, 'YOUTUBE_VIDEO', { title: 'Título', body: 'Descrição' });
      recipe(store, key);
    });
  const issuesOf = (draft: PublishDraft, marked = targets) =>
    collectIssues({ draft, targets: marked, now: NOW }).map((issue) => issue.message);

  it('nada falta quando há vídeo pronto, texto de cada destino e perfil marcado', () => {
    expect(issuesOf(ready())).toEqual([]);
  });

  it('lista vídeo, texto e perfil que faltam em um rascunho vazio', () => {
    expect(issuesOf(new PublishDraftStore().getState(), [])).toEqual([
      'Envie ou escolha ao menos um vídeo.',
      'Escreva o texto-base.',
      'Marque ao menos um perfil.',
    ]);
  });

  it('diz qual destino está sem texto', () => {
    const draft = ready((store, key) => store.editDestinationText(key, 'INSTAGRAM_REELS', { body: '   ' }));
    expect(issuesOf(draft)).toEqual(['Falta o texto de Instagram.']);
  });

  it('bloqueia texto acima do limite da rede e caractere que o YouTube recusa', () => {
    const draft = ready((store, key) => {
      store.editDestinationText(key, 'INSTAGRAM_REELS', { body: 'a'.repeat(2201) });
      store.editDestinationText(key, 'YOUTUBE_VIDEO', { title: 'Antes <e> depois' });
    });
    const messages = issuesOf(draft);
    expect(messages).toContain('O texto para Instagram pode ter até 2200 caracteres (tem 2201).');
    expect(messages.some((message) => message.startsWith('O título para YouTube não pode ter'))).toBe(true);
  });

  it('agendamento precisa de data e hora no futuro, em horário de Brasília', () => {
    // 02/12/2026 12:00 em Brasília é "agora".
    const at = (scheduleDay: string, scheduleTime: string) =>
      issuesOf(ready((store) => store.setSchedule({ mode: 'SCHEDULED', scheduleDay, scheduleTime })));
    expect(at('', '')).toEqual(['Informe a data e a hora do agendamento.']);
    expect(at('2026-12-02', '11:59')).toEqual(['O agendamento precisa ser em um horário futuro (horário de Brasília).']);
    expect(at('2026-12-02', '12:01')).toEqual([]);
  });

  it('TikTok: não pede nada além do texto (as escolhas da conta são feitas no app do TikTok)', () => {
    const marked: TargetRef[] = [{ profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO' }];
    const draft = draftOf((store) => {
      store.addAssets([mediaFixture()]);
      const key = store.getState().videos[0]?.key ?? '';
      store.setBaseText(key, 'Texto-base');
      store.editDestinationText(key, 'TIKTOK_VIDEO', { body: 'Legenda sugerida' });
    });
    expect(issuesOf(draft, marked)).toEqual([]);
  });
});

describe('corpo de POST /publications', () => {
  it('segue o contrato, com o texto final de cada destino e os indicadores de origem', () => {
    const targets: TargetRef[] = [
      { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
      { profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO' },
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_SHORTS' },
    ];
    const draft = draftOf((store) => {
      store.addAssets([mediaFixture()]);
      const key = store.getState().videos[0]?.key ?? '';
      store.setBaseText(key, '  Texto-base  ');
      store.applyGeneratedTexts(
        key,
        'Texto-base',
        [
          { destination: 'INSTAGRAM_REELS', title: null, body: 'Legenda da IA' },
          { destination: 'YOUTUBE_SHORTS', title: 'Título da IA', body: 'Descrição copiada', aiGenerated: false },
        ],
        true,
      );
      store.editDestinationText(key, 'INSTAGRAM_REELS', { body: 'Legenda da IA, com ajuste' });
      store.editDestinationText(key, 'TIKTOK_VIDEO', { body: 'Escrita à mão' });
      store.setSchedule({ mode: 'SCHEDULED', scheduleDay: '2026-12-05', scheduleTime: '17:30' });
    });
    const request = buildRequest(draft, targets);

    expect(createPublicationsRequestSchema.safeParse(request).success).toBe(true);
    expect(request.mode).toBe('SCHEDULED');
    // 17:30 em Brasília = 20:30 UTC.
    expect(request.scheduledAt).toBe('2026-12-05T20:30:00.000Z');
    expect(request.items).toHaveLength(1);
    expect(request.items[0]).toMatchObject({ mediaAssetId: mediaId(), baseText: 'Texto-base' });
    expect(request.items[0]?.texts).toEqual([
      expect.objectContaining({ destination: 'INSTAGRAM_REELS', title: null, body: 'Legenda da IA, com ajuste', aiGenerated: true, edited: true }),
      expect.objectContaining({ destination: 'TIKTOK_VIDEO', title: null, body: 'Escrita à mão', aiGenerated: false, edited: false }),
      expect.objectContaining({ destination: 'YOUTUBE_SHORTS', title: 'Título da IA', body: 'Descrição copiada', aiGenerated: false, edited: false }),
    ]);
    // Opções por destino só onde existem; o TikTok vai como rascunho, sem opção nenhuma (nem no texto nem no alvo).
    expect(request.items[0]?.texts.map((text) => text.options !== undefined)).toEqual([true, false, true]);
    expect(request.targets).toEqual([
      { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
      { profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO' },
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_SHORTS' },
    ]);
  });

  it('descreve a origem do texto de cada destino', () => {
    const draft = draftOf((store) => {
      store.applyGeneratedTexts('__sem-video__', 'Base', [{ destination: 'INSTAGRAM_REELS', title: null, body: 'IA' }], true);
      store.applyGeneratedTexts('__sem-video__', 'Base', [{ destination: 'FACEBOOK_REELS', title: null, body: 'Base' }], false);
      store.editDestinationText('__sem-video__', 'TIKTOK_VIDEO', { body: 'Mão' });
    });
    const text = draft.spareText.byDestination;
    expect(originLabel(text.INSTAGRAM_REELS)).toBe('Gerado pela IA');
    expect(originLabel(text.FACEBOOK_REELS)).toBe('Cópia do texto-base');
    expect(originLabel(text.TIKTOK_VIDEO)).toBe('Escrito à mão');
    expect(originLabel(text.YOUTUBE_VIDEO)).toBe('Sem texto ainda');
  });

  it('o horário agendado é sempre o de Brasília', () => {
    expect(scheduledInstant('2026-12-05', '17:30')?.toISOString()).toBe('2026-12-05T20:30:00.000Z');
    expect(scheduledInstant('2026-12-05', '')).toBeNull();
    expect(scheduledInstant('05/12/2026', '17:30')).toBeNull();
  });

  it('resume a conta do que será criado', () => {
    const five: TargetRef[] = [
      { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
      { profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO' },
      { profileId: FANPAGE_1, destination: 'FACEBOOK_REELS' },
      { profileId: FANPAGE_2, destination: 'FACEBOOK_REELS' },
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' },
    ];
    expect(publishSummary(2, five).text).toBe('2 vídeos × 5 perfis = 10 publicações');
    expect(publishSummary(1, five.slice(0, 1)).text).toBe('1 vídeo × 1 perfil = 1 publicação');
    // Canal com Vídeo e Shorts conta duas vezes: a conta fala em destinos.
    const both: TargetRef[] = [
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' },
      { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_SHORTS' },
    ];
    expect(publishSummary(1, both).text).toBe('1 vídeo × 2 destinos = 2 publicações');
  });
});

describe('recusas do servidor no lugar certo', () => {
  const targets: TargetRef[] = [
    { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS' },
    { profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO' },
    { profileId: YOUTUBE_AURORA, destination: 'YOUTUBE_VIDEO' },
  ];
  const draft = draftOf((store) => {
    store.addAssets([mediaFixture(), mediaFixture({ id: mediaId(2), originalName: 'bastidores.mp4' })]);
    for (const video of store.getState().videos) {
      store.setBaseText(video.key, 'Texto-base');
      store.editDestinationText(video.key, 'INSTAGRAM_REELS', { body: 'Legenda' });
      store.editDestinationText(video.key, 'TIKTOK_VIDEO', { body: 'Legenda' });
      store.editDestinationText(video.key, 'YOUTUBE_VIDEO', { title: 'Título', body: 'Descrição' });
    }
  });
  const request = buildRequest(draft, targets);
  const map = (init: ConstructorParameters<typeof ApiError>[0]) =>
    mapPublishError(new ApiError(init), { request, videos: draft.videos, profiles });
  const [first, second] = draft.videos;

  it('TARGET_INVALID aponta cada perfil e manda para Conexões', () => {
    const [problem] = map({
      status: 422,
      code: 'TARGET_INVALID',
      message: 'Há perfis que não podem receber esta publicação.',
      meta: {
        targets: [
          { profileId: INSTAGRAM_AURORA, destination: 'INSTAGRAM_REELS', reason: 'CONNECTION_INACTIVE', message: 'A conexão expirou. Reconecte.', profileName: 'Clínica Aurora' },
          { profileId: TIKTOK_AURORA, destination: 'TIKTOK_VIDEO', reason: 'DESTINATION_NOT_SUPPORTED', message: 'Esta conta não atende este destino.' },
        ],
      },
    });
    expect(problem).toMatchObject({
      step: 'profiles',
      connections: true,
      messages: ['Clínica Aurora (Instagram): A conexão expirou. Reconecte.', 'Clínica Aurora (TikTok): Esta conta não atende este destino.'],
      profiles: [
        { profileId: INSTAGRAM_AURORA, message: 'A conexão expirou. Reconecte.' },
        { profileId: TIKTOK_AURORA, message: 'Esta conta não atende este destino.' },
      ],
    });
  });

  it('meta fora do contrato: fica só a mensagem do erro', () => {
    expect(map({ status: 422, code: 'TARGET_INVALID', message: 'Perfil inválido.', meta: { targets: 'x' } })).toEqual([
      { step: 'profiles', title: 'Alguns perfis não podem receber esta publicação', messages: ['Perfil inválido.'], connections: true },
    ]);
    expect(map({ status: 422, code: 'TEXT_TOO_LONG', message: 'Texto longo demais.', meta: { field: 'rodapé' } })).toEqual([
      { step: 'text', title: 'Texto acima do limite da rede', messages: ['Texto longo demais.'] },
    ]);
  });

  it('TEXT_MISSING abre o vídeo e o destino sem texto', () => {
    const [problem] = map({
      status: 422,
      code: 'TEXT_MISSING',
      message: 'Falta texto.',
      meta: { destinations: ['TIKTOK_VIDEO'], items: [{ index: 1, mediaAssetId: mediaId(2), destinations: ['TIKTOK_VIDEO'] }] },
    });
    expect(problem).toMatchObject({
      step: 'text',
      videoKey: second?.key,
      destination: 'TIKTOK_VIDEO',
      messages: ['“bastidores.mp4”: falta o texto de TikTok.'],
    });
  });

  it('TEXT_TOO_LONG leva a mensagem ao campo do destino', () => {
    const [problem] = map({
      status: 422,
      code: 'TEXT_TOO_LONG',
      message: 'O título para YouTube pode ter até 100 caracteres.',
      meta: { destination: 'YOUTUBE_VIDEO', field: 'title', limit: 100, unit: 'chars' },
    });
    expect(problem).toMatchObject({ step: 'text', destination: 'YOUTUBE_VIDEO', field: 'title', messages: ['O título para YouTube pode ter até 100 caracteres.'] });
  });

  it('VALIDATION_ERROR distribui cada detalhe pelo passo, vídeo, destino, campo e perfil', () => {
    const problems = map({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Dados inválidos.',
      details: [
        { path: 'items.1.texts.2.title', message: 'Informe o título para YouTube' },
        { path: 'targets.1.profileId', message: 'Perfil não encontrado' },
        { path: 'scheduledAt', message: 'Informe a data e a hora do agendamento' },
      ],
    });
    expect(problems.map((problem) => problem.step)).toEqual(['text', 'profiles', 'when']);
    expect(problems[0]).toMatchObject({
      videoKey: second?.key,
      destination: 'YOUTUBE_VIDEO',
      field: 'title',
      messages: ['YouTube: Informe o título para YouTube (vídeo “bastidores.mp4”)'],
    });
    expect(problems[1]).toMatchObject({
      messages: ['Clínica Aurora: Perfil não encontrado'],
      profiles: [{ profileId: TIKTOK_AURORA, message: 'Perfil não encontrado' }],
    });
    expect(problems[2]?.messages).toEqual(['Informe a data e a hora do agendamento']);
  });

  it('erros de vídeo, horário e os demais vão para o passo certo', () => {
    expect(
      map({ status: 409, code: 'MEDIA_NOT_READY', message: 'Vídeo não pronto.', meta: { media: [{ mediaAssetId: mediaId(), status: 'REJECTED' }] } })[0],
    ).toMatchObject({ step: 'videos', messages: [expect.stringContaining('“lancamento.mp4”')] });
    expect(
      map({
        status: 422,
        code: 'MEDIA_INVALID',
        message: 'Vídeo fora das regras.',
        meta: { media: [{ mediaAssetId: mediaId(), destination: 'YOUTUBE_VIDEO', reasons: ['Arquivo acima do limite'] }] },
      })[0],
    ).toMatchObject({ step: 'profiles', messages: ['“lancamento.mp4” não pode ir para YouTube: Arquivo acima do limite.'] });
    expect(map({ status: 422, code: 'SCHEDULE_IN_PAST', message: 'O horário já passou.' })).toEqual([
      { step: 'when', title: 'Horário no passado', messages: ['O horário já passou.'] },
    ]);
    expect(map({ status: 422, code: 'NO_TARGETS', message: 'Nenhum perfil escolhido.' })[0]).toMatchObject({ step: 'profiles' });
    expect(map({ status: 500, code: 'INTERNAL_ERROR', message: 'Erro interno.' })).toEqual([
      { step: 'general', title: 'Não foi possível publicar', messages: ['Erro interno.'] },
    ]);
    expect(first?.name).toBe('lancamento.mp4');
  });
});
