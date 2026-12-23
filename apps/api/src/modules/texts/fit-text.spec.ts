import {
  bodyLength,
  countHashtags,
  countMentions,
  DESTINATION_RULES,
  DESTINATIONS,
  utf8Length,
  validateDestinationText,
} from '@octopus/shared';
import { describe, expect, it } from 'vitest';
import { cutToLimit, fitDestinationText, limitHashtags, limitMentions } from './fit-text.js';

const BASE = 'Coleção de inverno no ar\nPeças novas toda semana #inverno';
const chars = (text: string): number => text.length;

describe('cutToLimit', () => {
  it('não mexe no texto que já cabe', () => {
    expect(cutToLimit('Texto curto.', 50, chars)).toBe('Texto curto.');
  });

  it('prefere terminar em fim de frase, sem reticências', () => {
    const text =
      'Primeira frase completa aqui. Segunda frase também completa! Terceira frase que não vai caber inteira.';
    const cut = cutToLimit(text, 70, chars);
    expect(cut).toBe('Primeira frase completa aqui. Segunda frase também completa!');
  });

  it('sem fim de frase por perto, corta em fim de palavra e põe reticências', () => {
    const text =
      'uma legenda corrida sem nenhuma pontuação que segue por muitas e muitas palavras até passar do limite';
    const cut = cutToLimit(text, 40, chars);
    expect(cut.length).toBeLessThanOrEqual(40);
    expect(cut.endsWith('…')).toBe(true);
    expect(text.startsWith(cut.slice(0, -1))).toBe(true);
    // A palavra seguinte começa logo depois do trecho mantido: nenhuma palavra foi partida.
    expect(text.charAt(cut.length - 1)).toBe(' ');
  });

  it('em último caso corta no maior trecho que cabe, sem partir um emoji', () => {
    const cut = cutToLimit('😀'.repeat(30), 21, chars);
    expect(cut.length).toBeLessThanOrEqual(21);
    expect(cut).toBe(`${'😀'.repeat(10)}…`);
  });

  it('respeita a unidade recebida (bytes UTF-8)', () => {
    const text = 'ação ção ção '.repeat(40);
    const cut = cutToLimit(text, 100, utf8Length);
    expect(utf8Length(cut)).toBeLessThanOrEqual(100);
    expect(cut.length).toBeLessThan(100);
  });
});

describe('limitHashtags e limitMentions', () => {
  it('mantém as primeiras hashtags e remove o excesso, inclusive as coladas', () => {
    const body = 'Texto da legenda\n\n#um #dois #tres#colada #quatro';
    const limited = limitHashtags(body, 2);
    expect(limited).toBe('Texto da legenda\n\n#um #dois');
    expect(countHashtags(limited)).toBe(2);
    expect(limitHashtags(body, 10)).toBe(body);
  });

  it('tira o "@" das menções excedentes e mantém o nome', () => {
    const limited = limitMentions('Com @ana, @bia e @caio. Fale com contato@loja.com', 2);
    expect(limited).toBe('Com @ana, @bia e caio. Fale com contato@loja.com');
    expect(countMentions(limited)).toBe(2);
  });
});

describe('fitDestinationText', () => {
  it('devolve o texto válido como veio, com título só nos destinos que têm título', () => {
    const fitted = fitDestinationText(
      'INSTAGRAM_REELS',
      { title: 'Sobrou um título', body: ' Legenda #moda ' },
      BASE,
    );
    expect(fitted).toEqual({ title: null, body: 'Legenda #moda', adjusted: false });

    const youtube = fitDestinationText(
      'YOUTUBE_VIDEO',
      { title: 'Coleção de inverno', body: 'Descrição' },
      BASE,
    );
    expect(youtube).toEqual({ title: 'Coleção de inverno', body: 'Descrição', adjusted: false });
  });

  it('corta o título longo em fim de palavra, em uma linha só', () => {
    const title = `Novidade\n${'palavra '.repeat(30)}`;
    const fitted = fitDestinationText('YOUTUBE_SHORTS', { title, body: 'Descrição' }, BASE);
    expect(fitted.adjusted).toBe(true);
    expect(fitted.title).not.toContain('\n');
    expect(fitted.title?.length).toBeLessThanOrEqual(DESTINATION_RULES.YOUTUBE_SHORTS.titleMax ?? 0);
    expect(fitted.title?.endsWith('palavra…')).toBe(true);
  });

  it('sem título, usa a primeira linha do texto (sem hashtags) e, por fim, a do texto-base', () => {
    const fromBody = fitDestinationText(
      'YOUTUBE_VIDEO',
      { title: null, body: '\nLançamento hoje #novo\nMais detalhes' },
      BASE,
    );
    expect(fromBody.title).toBe('Lançamento hoje');
    expect(fromBody.adjusted).toBe(true);

    const fromBase = fitDestinationText('YOUTUBE_VIDEO', { title: '  ', body: '#so #hashtags' }, BASE);
    expect(fromBase.title).toBe('Coleção de inverno no ar');
  });

  it('corta a legenda acima do limite em fim de frase e devolve as hashtags ao final', () => {
    const max = DESTINATION_RULES.INSTAGRAM_REELS.bodyMax;
    const body = `${'Uma frase de tamanho médio para encher a legenda. '.repeat(60).trim()}\n\n#inverno #moda #novidade`;
    expect(body.length).toBeGreaterThan(max);
    const fitted = fitDestinationText('INSTAGRAM_REELS', { title: null, body }, BASE);
    expect(fitted.adjusted).toBe(true);
    expect(fitted.body.length).toBeLessThanOrEqual(max);
    expect(fitted.body.length).toBeGreaterThan(max * 0.9);
    expect(fitted.body.endsWith('encher a legenda.\n\n#inverno #moda #novidade')).toBe(true);
    expect(validateDestinationText('INSTAGRAM_REELS', fitted)).toEqual([]);
  });

  it('mede a descrição do YouTube em bytes', () => {
    const max = DESTINATION_RULES.YOUTUBE_VIDEO.bodyMax;
    const body = 'Descrição com acentuação e emoção 🎬. '.repeat(140).trim();
    expect(body.length).toBeLessThan(max * 1.2);
    expect(bodyLength('YOUTUBE_VIDEO', body)).toBeGreaterThan(max);
    const fitted = fitDestinationText('YOUTUBE_VIDEO', { title: 'Título', body }, BASE);
    expect(bodyLength('YOUTUBE_VIDEO', fitted.body)).toBeLessThanOrEqual(max);
    expect(fitted.body.endsWith('🎬.')).toBe(true);
  });

  it('remove hashtags e menções acima do máximo do destino', () => {
    const { hashtagMax, mentionMax } = DESTINATION_RULES.INSTAGRAM_REELS;
    const hashtags = Array.from({ length: (hashtagMax ?? 0) + 5 }, (_, i) => `#tag${i}`).join(' ');
    const mentions = Array.from({ length: (mentionMax ?? 0) + 3 }, (_, i) => `@perfil${i}`).join(' ');
    const fitted = fitDestinationText(
      'INSTAGRAM_REELS',
      { title: null, body: `Legenda ${mentions}\n\n${hashtags}` },
      BASE,
    );
    expect(countHashtags(fitted.body)).toBe(hashtagMax);
    expect(countMentions(fitted.body)).toBe(mentionMax);
    expect(fitted.body).toContain(`#tag${(hashtagMax ?? 0) - 1}`);
    expect(fitted.body).not.toContain(`#tag${hashtagMax ?? 0}`);
    expect(fitted.body).toContain(`perfil${(mentionMax ?? 0) + 2}`);
    expect(fitted.adjusted).toBe(true);
  });

  it('tira "<" e ">" do título e da descrição do YouTube, e só de lá', () => {
    const draft = { title: 'Antes <e> depois', body: 'preço > custo <fim>' };
    const youtube = fitDestinationText('YOUTUBE_VIDEO', draft, 'base');
    expect(youtube).toEqual({ title: 'Antes e depois', body: 'preço custo fim', adjusted: true });
    expect(validateDestinationText('YOUTUBE_VIDEO', youtube)).toEqual([]);
    const tiktok = fitDestinationText('TIKTOK_VIDEO', { title: null, body: draft.body }, 'base');
    expect(tiktok).toEqual({ title: null, body: draft.body, adjusted: false });
  });

  it('o resultado sempre passa na validação do destino, por pior que seja a entrada', () => {
    const worst = {
      title: 'T'.repeat(500),
      body: `${'semespaçonenhum'.repeat(800)} ${'#x '.repeat(80)}${'@y '.repeat(60)}`,
    };
    for (const destination of DESTINATIONS) {
      const fitted = fitDestinationText(destination, worst, BASE);
      expect(validateDestinationText(destination, fitted)).toEqual([]);
      expect(fitted.title === null).toBe(!DESTINATION_RULES[destination].titleRequired);
      expect(fitted.body.length).toBeGreaterThan(0);
    }
  });
});
