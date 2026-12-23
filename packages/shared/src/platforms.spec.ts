import { describe, expect, it } from 'vitest';
import {
  bodyLength,
  checkMediaCompatibility,
  countHashtags,
  countMentions,
  DESTINATION_RULES,
  fallbackDestinationText,
  limitHashtags,
  limitMentions,
  removeForbiddenChars,
  validateDestinationText,
} from './platforms.js';
import { DESTINATIONS } from './enums.js';

describe('regras das redes', () => {
  it('conta hashtags e menções sem confundir com e-mail ou entidade', () => {
    expect(countHashtags('Oi #octopus #Promoção2026 e fulano#nao &#39;')).toBe(2);
    expect(countMentions('fala @loja.oficial e @maria, contato@empresa.com')).toBe(2);
  });

  it('mede a descrição do YouTube em bytes', () => {
    expect(bodyLength('YOUTUBE_VIDEO', 'ação')).toBe(6);
    expect(bodyLength('INSTAGRAM_REELS', 'ação')).toBe(4);
  });

  it('exige título no YouTube e recusa excesso de hashtags no Instagram', () => {
    expect(validateDestinationText('YOUTUBE_SHORTS', { title: null, body: 'x' }).map((i) => i.code)).toEqual([
      'TITLE_REQUIRED',
    ]);
    const tags = Array.from({ length: 31 }, (_, index) => `#t${index}`).join(' ');
    expect(
      validateDestinationText('INSTAGRAM_REELS', { title: null, body: tags }).map((i) => i.code),
    ).toEqual(['TOO_MANY_HASHTAGS']);
    expect(validateDestinationText('TIKTOK_VIDEO', { title: null, body: 'a'.repeat(2201) })[0]?.code).toBe(
      'BODY_TOO_LONG',
    );
    expect(validateDestinationText('FACEBOOK_REELS', { title: null, body: 'tudo certo #ok' })).toEqual([]);
  });

  it('recusa "<" e ">" no título e na descrição do YouTube, e só lá', () => {
    const issues = validateDestinationText('YOUTUBE_VIDEO', {
      title: 'Antes <e> depois',
      body: 'preço > custo',
    });
    expect(issues.map((issue) => [issue.field, issue.code])).toEqual([
      ['title', 'INVALID_CHARACTERS'],
      ['body', 'INVALID_CHARACTERS'],
    ]);
    expect(issues[0]?.message).toBe('O título para YouTube não pode ter "<" e ">"');
    expect(issues[1]?.message).toBe('O texto para YouTube não pode ter ">"');
    expect(validateDestinationText('YOUTUBE_SHORTS', { title: 'ok', body: 'a < b' })[0]?.code).toBe(
      'INVALID_CHARACTERS',
    );
    expect(validateDestinationText('INSTAGRAM_REELS', { title: null, body: 'a < b > c' })).toEqual([]);
    expect(removeForbiddenChars('YOUTUBE_VIDEO', 'a <b> c  < d')).toBe('a b c d');
    expect(removeForbiddenChars('TIKTOK_VIDEO', 'a <b> c')).toBe('a <b> c');
  });

  it('limita hashtags e menções mantendo as primeiras', () => {
    expect(limitHashtags('Oi #a #b #c fim #d', 2)).toBe('Oi #a #b fim');
    expect(limitHashtags('Oi #a #b', 5)).toBe('Oi #a #b');
    expect(limitMentions('Com @ana, @bia e @caio. Fale com contato@loja.com', 2)).toBe(
      'Com @ana, @bia e caio. Fale com contato@loja.com',
    );
  });

  it('a cópia do texto-base sempre passa na validação do destino', () => {
    const tags = Array.from({ length: 40 }, (_, index) => `#t${index}`).join(' ');
    const mentions = Array.from({ length: 25 }, (_, index) => `@p${index}`).join(' ');
    const base = `Oferta <relâmpago> só hoje\n\n${mentions}\n${'texto longo '.repeat(600)}\n${tags}`;
    for (const destination of DESTINATIONS) {
      const text = fallbackDestinationText(destination, base);
      expect(validateDestinationText(destination, text), destination).toEqual([]);
    }
    expect(fallbackDestinationText('YOUTUBE_SHORTS', base).title).toBe('Oferta relâmpago só hoje');
    expect(countHashtags(fallbackDestinationText('INSTAGRAM_REELS', `oi ${tags}`).body)).toBe(30);
  });

  it('gera o texto de reserva dentro dos limites, com título para o YouTube', () => {
    const base = `Primeira linha bem chamativa #novidade\n\n${'detalhe '.repeat(900)}`;
    const youtube = fallbackDestinationText('YOUTUBE_VIDEO', base);
    expect(youtube.title).toBe('Primeira linha bem chamativa');
    expect(bodyLength('YOUTUBE_VIDEO', youtube.body)).toBeLessThanOrEqual(
      DESTINATION_RULES.YOUTUBE_VIDEO.bodyMax,
    );
    const instagram = fallbackDestinationText('INSTAGRAM_REELS', base);
    expect(instagram.title).toBeNull();
    expect(instagram.body.length).toBeLessThanOrEqual(2200);
    expect(validateDestinationText('YOUTUBE_VIDEO', youtube)).toEqual([]);
  });

  it('recusa vídeo de 2 minutos no Reels do Facebook e avisa no TikTok acima de 3 minutos', () => {
    const twoMinutes = { durationMs: 120_000, sizeBytes: 50_000_000 };
    expect(checkMediaCompatibility('FACEBOOK_REELS', twoMinutes).ok).toBe(false);
    expect(checkMediaCompatibility('INSTAGRAM_REELS', twoMinutes).ok).toBe(true);
    const fourMinutes = { durationMs: 240_000, sizeBytes: 50_000_000 };
    const tiktok = checkMediaCompatibility('TIKTOK_VIDEO', fourMinutes);
    expect(tiktok.ok).toBe(true);
    expect(tiktok.warnings).toHaveLength(1);
    expect(checkMediaCompatibility('YOUTUBE_SHORTS', fourMinutes).ok).toBe(false);
    expect(
      checkMediaCompatibility('INSTAGRAM_REELS', { durationMs: 60_000, sizeBytes: 400_000_000 }).ok,
    ).toBe(false);
    expect(checkMediaCompatibility('YOUTUBE_VIDEO', twoMinutes).warnings[0]).toContain('Short');
  });
});
