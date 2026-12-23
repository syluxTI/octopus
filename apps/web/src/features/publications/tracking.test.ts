import type { PublicationTarget } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { describeActionError, describeRetryRefusals, expiredProfilesOf } from './action-errors';
import {
  BLOCK_AURORA,
  BLOCK_CENTRO,
  DISABLED_MESSAGE,
  everySituationTargets,
  LIMIT_MESSAGE,
  POST_URL,
  profileId,
  publicationFixture,
  T,
  targetFixture,
} from './fixtures';
import {
  atTimeText,
  cancelableCount,
  countTargets,
  dayTimeText,
  describeTarget,
  groupByBlock,
  isMediaPurged,
  nextSafetyRefetch,
  ownTextOf,
  publicationOptionNotes,
  publicationWhenText,
  remainingText,
  SAFETY_REFETCH,
  sumCounts,
  TIKTOK_DRAFT_INSTRUCTION,
} from './tracking';

const TODAY = '2026-12-02';
const NOW = Date.parse('2026-12-02T15:00:00.000Z');
const byId = (id: string): PublicationTarget => {
  const target = everySituationTargets().find((item) => item.id === id);
  if (!target) throw new Error(`entrega ${id} fora do cenário`);
  return target;
};

describe('datas em Brasília', () => {
  it('dayTimeText: hoje, amanhã, ontem ou a data completa — pelo calendário de Brasília', () => {
    expect(dayTimeText('2026-12-02T20:30:00.000Z', TODAY)).toBe('hoje às 17:30');
    // 01:30 UTC do dia 3 ainda é dia 2 em Brasília
    expect(dayTimeText('2026-12-03T01:30:00.000Z', TODAY)).toBe('hoje às 22:30');
    expect(dayTimeText('2026-12-03T12:00:00.000Z', TODAY)).toBe('amanhã às 09:00');
    expect(dayTimeText('2026-12-02T00:10:00.000Z', TODAY)).toBe('ontem às 21:10');
    expect(dayTimeText('2026-12-05T12:00:00.000Z', TODAY)).toBe('05/12/2026 às 09:00');
  });

  it('atTimeText completa uma frase: "às 12:07", "amanhã às 05:00", "em 05/12/2026 às 09:00"', () => {
    expect(atTimeText('2026-12-02T15:07:00.000Z', TODAY)).toBe('às 12:07');
    expect(atTimeText('2026-12-03T08:00:00.000Z', TODAY)).toBe('amanhã às 05:00');
    expect(atTimeText('2026-12-05T12:00:00.000Z', TODAY)).toBe('em 05/12/2026 às 09:00');
  });
});

describe('describeTarget — pílula e complemento de cada situação (RF-14)', () => {
  it('agendada: data e hora; em "publicar agora" a entrega recém-criada aparece como na fila', () => {
    const scheduled = targetFixture({ status: 'SCHEDULED', dueAt: '2026-12-03T12:00:00.000Z' });
    expect(describeTarget(scheduled, 'SCHEDULED', TODAY)).toMatchObject({
      group: 'QUEUE',
      label: 'Agendado',
      detail: 'amanhã às 09:00',
      canRetry: false,
    });
    expect(describeTarget(scheduled, 'NOW', TODAY)).toMatchObject({
      group: 'QUEUE',
      label: 'Na fila',
      detail: null,
    });
  });

  it('com intervalo entre perfis (P2), a entrega de "publicar agora" que ainda não saiu mostra a hora prevista, em Brasília', () => {
    const later = targetFixture({ status: 'SCHEDULED', dueAt: '2026-12-02T15:10:00.000Z' });
    expect(describeTarget(later, 'NOW', TODAY, 5)).toMatchObject({
      group: 'QUEUE',
      label: 'Na fila',
      detail: 'previsto às 12:10',
    });
    // Virou o dia em Brasília: a previsão diz o dia.
    const tomorrow = { ...later, dueAt: '2026-12-03T03:10:00.000Z' };
    expect(describeTarget(tomorrow, 'NOW', TODAY, 60).detail).toBe('previsto amanhã às 00:10');
    // Agendada: `dueAt` já é a hora de cada perfil.
    expect(describeTarget(later, 'SCHEDULED', TODAY, 5)).toMatchObject({ label: 'Agendado', detail: 'hoje às 12:10' });
    // Nova tentativa e entrega que já saiu não mudam.
    expect(describeTarget({ ...later, attempts: 1 }, 'NOW', TODAY, 5).detail).toBe('nova tentativa às 12:10');
    expect(describeTarget(byId(T.queued), 'NOW', TODAY, 5).detail).toBeNull();
    expect(describeTarget(byId(T.published), 'NOW', TODAY, 5).detail).toBe('hoje às 11:58');
  });

  it('nova tentativa pendente (SCHEDULED com tentativas): diz a hora e guarda o erro anterior como observação', () => {
    expect(describeTarget(byId(T.retryPending), 'NOW', TODAY)).toMatchObject({
      group: 'QUEUE',
      label: 'Agendado',
      detail: 'nova tentativa às 12:07',
      note: 'Tentativa anterior: O Facebook demorou demais para responder.',
      error: null,
      canRetry: false,
    });
  });

  it('aguardando limite: diz quando volta e o motivo da espera como aviso, não como erro', () => {
    expect(describeTarget(byId(T.waitingLimit), 'NOW', TODAY)).toMatchObject({
      group: 'QUEUE',
      tone: 'warning',
      detail: 'volta às 13:00',
      notice: LIMIT_MESSAGE,
      error: null,
      note: null,
      connectionsLink: null,
      canRetry: false,
    });
    // sem motivo informado, a pílula e a hora bastam
    expect(describeTarget({ ...byId(T.waitingLimit), errorMessage: null }, 'NOW', TODAY).notice).toBeNull();
    const tomorrow = { ...byId(T.waitingLimit), dueAt: '2026-12-03T08:00:00.000Z' };
    expect(describeTarget(tomorrow, 'NOW', TODAY).detail).toBe('volta amanhã às 05:00');
  });

  it('publicada: horário e link do post; endereço que não é http(s) nunca vira link', () => {
    expect(describeTarget(byId(T.published), 'NOW', TODAY)).toMatchObject({
      group: 'PUBLISHED',
      detail: 'hoje às 11:58',
      permalink: POST_URL,
    });
    const unsafe = { ...byId(T.published), permalink: 'javascript:alert(1)' };
    expect(describeTarget(unsafe, 'NOW', TODAY).permalink).toBeNull();
  });

  it('rascunho no TikTok: informativo, conta como publicado, com a instrução e sem link nem reenvio', () => {
    const draft = targetFixture({
      index: 40,
      destination: 'TIKTOK_VIDEO',
      status: 'DRAFT_SENT',
      finishedAt: '2026-12-02T14:58:00.000Z',
      // Mesmo que viesse um link, rascunho não tem post para abrir.
      permalink: 'https://www.tiktok.com/@clinica.aurora/video/1',
    });
    expect(describeTarget(draft, 'NOW', TODAY)).toMatchObject({
      group: 'PUBLISHED',
      tone: 'handoff',
      label: 'Rascunho no TikTok',
      detail: 'enviado hoje às 11:58',
      notice: TIKTOK_DRAFT_INSTRUCTION,
      error: null,
      permalink: null,
      canRetry: false,
      tiktokDraft: true,
    });
    expect(describeTarget(byId(T.published), 'NOW', TODAY).tiktokDraft).toBe(false);
    expect(countTargets([draft, byId(T.published)])).toMatchObject({ total: 2, published: 2, queue: 0 });
    // Situação final: não é cancelável nem prende a releitura de segurança.
    expect(cancelableCount(publicationFixture({ targets: [draft] }))).toBe(0);
    expect(nextSafetyRefetch([publicationFixture({ targets: [draft] })], NOW, true)).toBe(false);
  });

  it('rascunho que o TikTok informou como não publicado mostra o motivo no lugar da instrução', () => {
    const reason = 'O TikTok informou que o rascunho não foi publicado: prazo esgotado.';
    const draft = targetFixture({ index: 41, destination: 'TIKTOK_VIDEO', status: 'DRAFT_SENT', errorMessage: reason });
    expect(describeTarget(draft, 'NOW', TODAY)).toMatchObject({
      label: 'Rascunho no TikTok',
      notice: reason,
      error: null,
    });
  });

  it('com erro: o motivo da API como veio; conexão expirada e perfil desligado apontam para Conexões', () => {
    expect(describeTarget(byId(T.failedContent), 'NOW', TODAY)).toMatchObject({
      group: 'ERROR',
      tone: 'alert',
      error: 'O TikTok recusou o vídeo: duração acima do limite desta conta.',
      notice: null,
      connectionsLink: null,
      canRetry: true,
    });
    expect(describeTarget(byId(T.failedAuth), 'NOW', TODAY)).toMatchObject({
      error: 'O acesso a esta página expirou.',
      connectionsLink: 'Reconectar em Conexões',
      canRetry: true,
    });
    // perfil desligado em Conexões antes do envio: continua reenviável, mas antes é preciso ligar o perfil lá
    const disabled = {
      ...byId(T.failedContent),
      errorKind: 'PERMISSION' as const,
      errorMessage: DISABLED_MESSAGE,
    };
    expect(describeTarget(disabled, 'NOW', TODAY)).toMatchObject({
      error: DISABLED_MESSAGE,
      connectionsLink: 'Abrir Conexões',
      canRetry: true,
    });
    // os demais tipos de erro não mandam ninguém para Conexões
    for (const errorKind of ['TRANSIENT', 'RATE_LIMIT', 'CONTENT', 'UNKNOWN', null] as const) {
      expect(describeTarget({ ...disabled, errorKind }, 'NOW', TODAY).connectionsLink).toBeNull();
    }
    // sem mensagem da API ainda há um motivo na tela
    const silent = { ...byId(T.failedContent), errorMessage: null };
    expect(describeTarget(silent, 'NOW', TODAY).error).toBe('Conteúdo recusado pela rede.');
    expect(describeTarget({ ...silent, errorKind: null }, 'NOW', TODAY).error).toBe(
      'A rede não informou o motivo.',
    );
  });

  it('não enviada mostra o motivo; cancelada diz que não saiu; na fila e publicando não têm complemento', () => {
    expect(describeTarget(byId(T.skipped), 'NOW', TODAY)).toMatchObject({
      group: 'OTHER',
      label: 'Não enviado',
      note: 'Entrega dispensada antes do envio.',
    });
    expect(describeTarget(byId(T.canceled), 'NOW', TODAY)).toMatchObject({
      group: 'OTHER',
      note: 'Cancelada antes de sair.',
    });
    expect(describeTarget(byId(T.queued), 'NOW', TODAY)).toMatchObject({
      label: 'Na fila',
      detail: null,
      note: null,
    });
    expect(describeTarget(byId(T.publishing), 'NOW', TODAY)).toMatchObject({
      label: 'Publicando',
      tone: 'progress',
    });
  });
});

describe('contagens e agrupamento', () => {
  it('conta as entregas nos grupos do contrato e soma as publicações do lote', () => {
    const counts = countTargets(everySituationTargets());
    expect(counts).toEqual({ total: 9, queue: 4, published: 1, failed: 2, other: 2 });
    expect(sumCounts([counts, counts])).toEqual({ total: 18, queue: 8, published: 2, failed: 4, other: 4 });
    expect(cancelableCount({ targets: everySituationTargets() })).toBe(3); // PUBLISHING já está saindo
  });

  it('remainingText diz o que ainda falta', () => {
    expect(remainingText({ total: 60, queue: 12, published: 45, failed: 3, other: 0 })).toBe(
      'Faltam 12 de 60 entregas.',
    );
    expect(remainingText({ total: 5, queue: 1, published: 4, failed: 0, other: 0 })).toBe(
      'Falta 1 de 5 entregas.',
    );
    expect(remainingText({ total: 5, queue: 0, published: 3, failed: 2, other: 0 })).toBe(
      'Terminou com 2 entregas com erro: veja os motivos e reenvie.',
    );
    expect(remainingText({ total: 5, queue: 0, published: 5, failed: 0, other: 0 })).toBe('Tudo publicado.');
    expect(remainingText({ total: 5, queue: 0, published: 4, failed: 0, other: 1 })).toBe(
      'Tudo o que foi enviado já está publicado.',
    );
    expect(remainingText({ total: 2, queue: 0, published: 0, failed: 0, other: 2 })).toBe(
      'Nada foi enviado: as entregas foram canceladas ou não enviadas.',
    );
  });

  it('agrupa por bloco em ordem alfabética, com quem saiu do bloco por último', () => {
    const orphan = targetFixture({
      index: 20,
      profile: { name: 'Perfil antigo', blockId: null, blockName: null },
    });
    const groups = groupByBlock([orphan, ...everySituationTargets()]);
    expect(groups.map((group) => [group.name, group.targets.length])).toEqual([
      [BLOCK_AURORA.name, 5],
      [BLOCK_CENTRO.name, 4],
      ['Sem bloco', 1],
    ]);
    expect(groups[0]?.counts).toEqual({ total: 5, queue: 2, published: 1, failed: 1, other: 1 });
  });

  it('publicationWhenText: enviada, primeiro post (ainda saindo), publicada, agendada para', () => {
    const base = publicationFixture();
    expect(publicationWhenText(base, TODAY)).toBe('Enviada hoje às 11:55');
    const started = { ...base, firstPublishedAt: '2026-12-02T14:58:00.000Z' };
    expect(publicationWhenText(started, TODAY)).toBe('Primeiro post hoje às 11:58');
    expect(publicationWhenText({ ...started, status: 'PARTIAL' }, TODAY)).toBe('Publicada hoje às 11:58');
    const scheduled = {
      ...base,
      mode: 'SCHEDULED' as const,
      status: 'SCHEDULED' as const,
      scheduledAt: '2026-12-03T12:00:00.000Z',
    };
    expect(publicationWhenText(scheduled, TODAY)).toBe('Agendada para amanhã às 09:00');
    expect(publicationWhenText({ ...scheduled, status: 'CANCELED' }, TODAY)).toBe(
      'Estava agendada para amanhã às 09:00',
    );
  });
});

describe('nextSafetyRefetch — releitura de segurança', () => {
  const only = (...targets: PublicationTarget[]) => [{ targets }];

  it('para (false) quando nada está em aberto ou ainda não há dados', () => {
    expect(nextSafetyRefetch(undefined, NOW, true)).toBe(false);
    expect(
      nextSafetyRefetch(
        only(byId(T.published), byId(T.failedAuth), byId(T.skipped), byId(T.canceled)),
        NOW,
        true,
      ),
    ).toBe(false);
  });

  it('com algo na fila ou saindo, relê no ritmo curto: mais curto ainda sem o tempo real', () => {
    expect(nextSafetyRefetch(only(byId(T.published), byId(T.queued)), NOW, true)).toBe(SAFETY_REFETCH.liveMs);
    expect(nextSafetyRefetch(only(byId(T.publishing)), NOW, false)).toBe(SAFETY_REFETCH.offlineMs);
  });

  it('se tudo o que falta tem hora marcada, espera até a mais próxima (entre o ritmo curto e o teto)', () => {
    const inOneMinute = targetFixture({ status: 'WAITING_LIMIT', dueAt: '2026-12-02T15:01:00.000Z' });
    const tomorrow = targetFixture({ index: 2, status: 'SCHEDULED', dueAt: '2026-12-03T12:00:00.000Z' });
    const overdue = targetFixture({ index: 3, status: 'SCHEDULED', dueAt: '2026-12-02T14:59:00.000Z' });
    expect(nextSafetyRefetch(only(inOneMinute, tomorrow), NOW, true)).toBe(60_000);
    expect(nextSafetyRefetch(only(tomorrow), NOW, true)).toBe(SAFETY_REFETCH.maxMs);
    expect(nextSafetyRefetch(only(overdue, tomorrow), NOW, true)).toBe(SAFETY_REFETCH.liveMs);
  });
});

describe('recusas das ações', () => {
  const targets = everySituationTargets();
  const refusal = (
    code: 'NOTHING_TO_RETRY' | 'PUBLICATION_INVALID_STATE' | 'CONNECTION_EXPIRED',
    meta?: Record<string, unknown>,
  ) => new ApiError({ status: 409, code, message: 'Mensagem da API.', meta });
  const expiredMeta = (...indexes: number[]) => ({
    profiles: indexes.map((index) => {
      const target = targets.find((item) => item.profile.id === profileId(index));
      if (!target) throw new Error(`perfil ${index} fora do cenário`);
      return {
        id: target.profile.id,
        name: target.profile.name,
        network: target.profile.network,
        reason: 'O acesso expirou.',
      };
    }),
  });

  it('NOTHING_TO_RETRY e PUBLICATION_INVALID_STATE são avisos neutros: a tela só estava desatualizada', () => {
    expect(describeActionError(refusal('NOTHING_TO_RETRY'), 'retry-failed', targets)).toMatchObject({
      tone: 'info',
      title: 'Nada para reenviar',
      message: 'Não há mais entregas com erro aqui. A lista já mostra a situação atual.',
      reconnect: false,
    });
    expect(describeActionError(refusal('NOTHING_TO_RETRY'), 'retry-target', targets).message).toBe(
      'Esta entrega não está mais com erro. A lista já mostra a situação atual.',
    );
    expect(describeActionError(refusal('PUBLICATION_INVALID_STATE'), 'cancel', targets)).toMatchObject({
      tone: 'info',
      title: 'Não há mais o que cancelar',
      message: 'Mensagem da API. A lista já mostra a situação atual.',
    });
    expect(describeActionError(refusal('PUBLICATION_INVALID_STATE'), 'retry-target', targets).title).toBe(
      'A situação mudou',
    );
  });

  it('CONNECTION_EXPIRED lista os perfis de meta.profiles (formato do contrato), com o bloco que a tela conhece', () => {
    const unknown = {
      id: 'ffffffff-0000-4000-8000-000000000000',
      name: 'Perfil Novo',
      network: 'TIKTOK',
      reason: 'Token revogado.',
    };
    const meta = { profiles: [...expiredMeta(8, 1, 8).profiles, unknown] };
    const notice = describeActionError(refusal('CONNECTION_EXPIRED', meta), 'retry-failed', targets);
    expect(notice).toMatchObject({
      tone: 'alert',
      title: 'Reconecte antes de reenviar',
      message: 'Mensagem da API.',
      reconnect: true,
    });
    expect(notice.profiles).toEqual([
      { id: profileId(8), label: 'Loja Centro (Facebook · bloco Loja Centro)', reason: 'O acesso expirou.' },
      {
        id: profileId(1),
        label: 'Clínica Aurora (Instagram · bloco Clínica Aurora)',
        reason: 'O acesso expirou.',
      },
      { id: unknown.id, label: 'Perfil Novo (TikTok)', reason: 'Token revogado.' },
    ]);
  });

  it('meta fora do formato do contrato: sem lista de perfis, só a mensagem do erro (e o atalho para Conexões)', () => {
    expect(expiredProfilesOf(undefined, targets)).toEqual([]);
    expect(expiredProfilesOf({ profiles: [profileId(8)] }, targets)).toEqual([]);
    expect(expiredProfilesOf({ profiles: [{ id: profileId(8), name: 'Loja Centro' }] }, targets)).toEqual([]);
    expect(
      describeActionError(refusal('CONNECTION_EXPIRED', { profiles: 'tudo' }), 'retry-target', targets),
    ).toEqual({
      tone: 'alert',
      title: 'Reconecte antes de reenviar',
      message: 'Mensagem da API.',
      profiles: [],
      reconnect: true,
    });
  });

  it('qualquer outro erro mostra a mensagem da API com o título da ação', () => {
    const error = new ApiError({ status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Fila fora do ar.' });
    expect(describeActionError(error, 'retry-target', targets)).toMatchObject({
      tone: 'alert',
      title: 'Não foi possível reenviar a entrega',
      message: 'Fila fora do ar.',
    });
    expect(describeActionError(new Error('x'), 'cancel', targets).title).toBe('Não foi possível cancelar');
  });

  it('reenvio do lote: junta os perfis a reconectar; "nada para reenviar" só aparece se nada voltou para a fila', () => {
    const first = publicationFixture({ targets });
    const second = publicationFixture({ id: 'd0000000-0000-4000-8000-000000000002', targets });
    expect(describeRetryRefusals([], 3)).toBeNull();
    expect(describeRetryRefusals([{ publication: first, error: refusal('NOTHING_TO_RETRY') }], 3)).toBeNull();
    expect(
      describeRetryRefusals([{ publication: first, error: refusal('NOTHING_TO_RETRY') }], 0)?.title,
    ).toBe('Nada para reenviar');
    const expired = describeRetryRefusals(
      [
        { publication: first, error: refusal('CONNECTION_EXPIRED', expiredMeta(8)) },
        { publication: second, error: refusal('CONNECTION_EXPIRED', expiredMeta(8, 2)) },
        {
          publication: second,
          error: new ApiError({ status: 500, code: 'INTERNAL_ERROR', message: 'Erro.' }),
        },
      ],
      1,
    );
    expect(expired).toMatchObject({ title: 'Reconecte antes de reenviar', reconnect: true });
    expect(expired?.profiles.map((profile) => profile.label)).toEqual([
      'Loja Centro (Facebook · bloco Loja Centro)',
      'Clínica Aurora (TikTok · bloco Clínica Aurora)',
    ]);
    const failures = describeRetryRefusals(
      [
        {
          publication: first,
          error: new ApiError({ status: 500, code: 'INTERNAL_ERROR', message: 'Erro interno.' }),
        },
        {
          publication: second,
          error: new ApiError({ status: 500, code: 'INTERNAL_ERROR', message: 'Erro interno.' }),
        },
      ],
      0,
    );
    expect(failures).toMatchObject({
      title: 'Não foi possível reenviar as falhas de 2 vídeos',
      message: 'Erro interno.',
    });
  });
});

describe('opções da publicação e texto próprio (P2), vídeo com arquivo removido (P6)', () => {
  it('descreve só as opções ligadas', () => {
    expect(publicationOptionNotes({})).toEqual([]);
    expect(publicationOptionNotes({ varyTextPerProfile: false, staggerMinutes: 0 })).toEqual([]);
    expect(publicationOptionNotes({ varyTextPerProfile: true, staggerMinutes: 0 })).toEqual([
      'Texto diferente em cada perfil',
    ]);
    expect(publicationOptionNotes({ varyTextPerProfile: true, staggerMinutes: 1 })).toEqual([
      'Texto diferente em cada perfil',
      'Intervalo de 1 minuto entre perfis da mesma rede',
    ]);
    expect(publicationOptionNotes({ staggerMinutes: 90 })).toEqual([
      'Intervalo de 1 hora e 30 minutos entre perfis da mesma rede',
    ]);
  });

  it('texto próprio pronto para copiar: título e corpo quando há título; null quando vale o texto da rede', () => {
    expect(ownTextOf(targetFixture())).toBeNull();
    expect(ownTextOf(targetFixture({ text: null }))).toBeNull();
    expect(ownTextOf(targetFixture({ text: { title: null, body: ' Legenda só deste perfil ' } }))).toBe(
      'Legenda só deste perfil',
    );
    expect(ownTextOf(targetFixture({ text: { title: 'Título próprio', body: 'Descrição própria' } }))).toBe(
      'Título próprio\n\nDescrição própria',
    );
  });

  it('sabe quando o arquivo do vídeo foi removido', () => {
    expect(isMediaPurged({})).toBe(false);
    expect(isMediaPurged({ purgedAt: null })).toBe(false);
    expect(isMediaPurged({ purgedAt: '2026-12-01T03:00:00.000Z' })).toBe(true);
  });
});
