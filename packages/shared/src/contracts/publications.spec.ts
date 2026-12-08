import { describe, expect, it } from 'vitest';
import { createPublicationsRequestSchema, resolveTargetOptions } from './publications.js';

const MEDIA = '11111111-1111-4111-8111-111111111111';
const PROFILE = '22222222-2222-4222-8222-222222222222';

function body(targetOptions?: Record<string, unknown>, textOptions?: Record<string, unknown>) {
  return {
    items: [
      {
        mediaAssetId: MEDIA,
        baseText: 'Texto',
        texts: [{ destination: 'TIKTOK_VIDEO', body: 'Legenda', options: textOptions }],
      },
    ],
    targets: [{ profileId: PROFILE, destination: 'TIKTOK_VIDEO', options: targetOptions }],
    mode: 'NOW',
  };
}

describe('opções por entrega', () => {
  it('TikTok sem privacidade escolhida não passa', () => {
    const parsed = createPublicationsRequestSchema.safeParse(body());
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['targets', 0, 'options', 'privacyLevel']);
  });

  it('a privacidade do alvo fecha as opções, com interações desmarcadas por padrão', () => {
    expect(createPublicationsRequestSchema.safeParse(body({ privacyLevel: 'SELF_ONLY' })).success).toBe(true);
    const resolved = resolveTargetOptions('TIKTOK_VIDEO', { allowComment: true }, { privacyLevel: 'SELF_ONLY' });
    expect(resolved).toEqual({
      success: true,
      options: {
        privacyLevel: 'SELF_ONLY',
        allowComment: true,
        allowDuet: false,
        allowStitch: false,
        brandOrganic: false,
        brandedContent: false,
        aiGenerated: false,
      },
    });
  });

  it('conteúdo de marca não pode ser privado e opção de tipo errado é recusada', () => {
    const branded = resolveTargetOptions('TIKTOK_VIDEO', { brandedContent: true }, { privacyLevel: 'SELF_ONLY' });
    expect(branded.success).toBe(false);
    expect(createPublicationsRequestSchema.safeParse(body({ privacyLevel: 'TODOS' })).success).toBe(false);
    expect(
      createPublicationsRequestSchema.safeParse(body({ privacyLevel: 'SELF_ONLY' }, { allowDuet: 'sim' })).success,
    ).toBe(false);
  });

  it('YouTube declara promoção paga como "não" por padrão', () => {
    const resolved = resolveTargetOptions('YOUTUBE_SHORTS', undefined, undefined);
    expect(resolved.success && resolved.options).toMatchObject({ paidProductPlacement: false, privacyStatus: 'public' });
  });
});
