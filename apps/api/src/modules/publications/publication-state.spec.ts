import type { TargetStatus } from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { derivePublicationState, type TargetStateInput } from './publication-state.js';

const at = (iso: string): Date => new Date(iso);

function target(status: TargetStatus, extra: Partial<TargetStateInput> = {}): TargetStateInput {
  return { status, queuedAt: null, publishedAt: null, ...extra };
}

describe('derivePublicationState', () => {
  it('agendada: todas as entregas aguardando o horário', () => {
    const state = derivePublicationState('SCHEDULED', [target('SCHEDULED'), target('SCHEDULED')]);
    expect(state).toMatchObject({ status: 'SCHEDULED', finished: false, targetsTotal: 2 });
  });

  it('"publicar agora" recém-criada já aparece em andamento', () => {
    expect(derivePublicationState('NOW', [target('SCHEDULED')]).status).toBe('PROCESSING');
  });

  it('em andamento enquanto houver entrega na fila, publicando ou aguardando limite', () => {
    for (const status of ['QUEUED', 'PUBLISHING', 'WAITING_LIMIT'] as const) {
      const state = derivePublicationState('SCHEDULED', [
        target(status, { queuedAt: at('2026-12-02T12:00:00Z') }),
        target('PUBLISHED', { publishedAt: at('2026-12-02T12:01:00Z') }),
      ]);
      expect(state.status).toBe('PROCESSING');
      expect(state.finished).toBe(false);
    }
  });

  it('nova tentativa e reenvio (SCHEDULED que já passou pela fila) contam como em andamento', () => {
    const state = derivePublicationState('SCHEDULED', [
      target('SCHEDULED', { queuedAt: at('2026-12-02T12:00:00Z') }),
    ]);
    expect(state.status).toBe('PROCESSING');
  });

  it('agendada com parte cancelada continua agendada', () => {
    const state = derivePublicationState('SCHEDULED', [target('SCHEDULED'), target('CANCELED')]);
    expect(state).toMatchObject({ status: 'SCHEDULED', targetsTotal: 2 });
  });

  it('todas publicadas: PUBLISHED, com a primeira data de publicação', () => {
    const state = derivePublicationState('NOW', [
      target('PUBLISHED', { publishedAt: at('2026-12-02T12:05:00Z') }),
      target('PUBLISHED', { publishedAt: at('2026-12-02T12:03:00Z') }),
      target('SKIPPED'),
    ]);
    expect(state).toEqual({
      status: 'PUBLISHED',
      finished: true,
      targetsTotal: 3,
      targetsPublished: 2,
      targetsFailed: 0,
      firstPublishedAt: at('2026-12-02T12:03:00Z'),
    });
  });

  it('publicadas e com erro: PARTIAL; só com erro: FAILED', () => {
    const partial = derivePublicationState('NOW', [
      target('PUBLISHED', { publishedAt: at('2026-12-02T12:05:00Z') }),
      target('FAILED'),
    ]);
    expect(partial).toMatchObject({
      status: 'PARTIAL',
      finished: true,
      targetsPublished: 1,
      targetsFailed: 1,
    });

    const failed = derivePublicationState('NOW', [target('FAILED'), target('FAILED'), target('CANCELED')]);
    expect(failed).toMatchObject({
      status: 'FAILED',
      finished: true,
      targetsFailed: 2,
      firstPublishedAt: null,
    });
  });

  it('canceladas não rebaixam o resultado das que saíram', () => {
    const state = derivePublicationState('SCHEDULED', [
      target('PUBLISHED', { publishedAt: at('2026-12-02T12:05:00Z') }),
      target('CANCELED'),
    ]);
    expect(state.status).toBe('PUBLISHED');
  });

  it('sem entrega ativa (todas canceladas ou não enviadas): CANCELED', () => {
    expect(derivePublicationState('SCHEDULED', [target('CANCELED'), target('SKIPPED')])).toMatchObject({
      status: 'CANCELED',
      finished: true,
    });
    expect(derivePublicationState('NOW', []).status).toBe('CANCELED');
  });

  it('rascunho entregue no TikTok (DRAFT_SENT) conta como publicado e é final', () => {
    const onlyDraft = derivePublicationState('NOW', [target('DRAFT_SENT')]);
    expect(onlyDraft).toMatchObject({
      status: 'PUBLISHED',
      finished: true,
      targetsPublished: 1,
      targetsFailed: 0,
      firstPublishedAt: null,
    });

    const mixed = derivePublicationState('NOW', [
      target('DRAFT_SENT'),
      target('PUBLISHED', { publishedAt: at('2026-12-02T12:01:00Z') }),
      target('FAILED'),
    ]);
    expect(mixed).toMatchObject({
      status: 'PARTIAL',
      targetsPublished: 2,
      targetsFailed: 1,
      firstPublishedAt: at('2026-12-02T12:01:00Z'),
    });
  });
});
