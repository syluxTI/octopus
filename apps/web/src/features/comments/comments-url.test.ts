import { describe, expect, it } from 'vitest';
import {
  commentsPath,
  hasNarrowingFilters,
  parseCommentsView,
  withCommentFilters,
  withCommentPage,
} from './comments-url';
import { commentListParams } from './queries';

const PROFILE = 'a0000000-0000-4000-8000-000000000001';
const parse = (search: string) => parseCommentsView(new URLSearchParams(search));

describe('endereço da aba Comentários', () => {
  it('sem parâmetros: caixa Pendentes, sem filtros, página 1', () => {
    expect(parse('')).toEqual({ box: 'pending', network: null, profileId: null, search: '', page: 1 });
  });

  it('lê caixa, rede, perfil, busca e página', () => {
    expect(parse(`caixa=bloqueados&rede=YouTube&perfil=${PROFILE}&busca=%20preço%20&pagina=3`)).toEqual({
      box: 'blocked',
      network: 'YOUTUBE',
      profileId: PROFILE,
      search: 'preço',
      page: 3,
    });
  });

  it('ignora valores desconhecidos (o TikTok não tem comentários)', () => {
    expect(parse('caixa=lixo&rede=tiktok&perfil=123&pagina=0')).toEqual(parse(''));
  });

  it('mudar um filtro volta à primeira página e a caixa padrão não aparece no endereço', () => {
    const current = new URLSearchParams('caixa=todos&pagina=4&outro=1');
    expect(withCommentFilters(current, { network: 'INSTAGRAM' }).toString()).toBe('caixa=todos&outro=1&rede=instagram');
    expect(withCommentFilters(current, { box: 'pending' }).toString()).toBe('outro=1');
    expect(withCommentPage(current, 1).toString()).toBe('caixa=todos&outro=1');
    expect(withCommentPage(current, 2).get('pagina')).toBe('2');
  });

  it('monta o caminho já filtrado', () => {
    expect(commentsPath()).toBe('/comentarios');
    expect(commentsPath({ box: 'replied', search: 'oi' })).toBe('/comentarios?caixa=respondidos&busca=oi');
  });

  it('só rede, perfil e busca contam como filtros a limpar', () => {
    expect(hasNarrowingFilters(parse('caixa=todos'))).toBe(false);
    expect(hasNarrowingFilters(parse('busca=x'))).toBe(true);
  });

  it('traduz a caixa para o status do contrato', () => {
    expect(commentListParams(parse(''), 1)).toEqual({ page: 1, pageSize: 10, status: 'PENDING' });
    expect(commentListParams(parse('caixa=todos&rede=facebook'), 2)).toEqual({ page: 2, pageSize: 10, network: 'FACEBOOK' });
    expect(commentListParams(parse('caixa=ignorados'), 1)['status']).toBe('IGNORED');
  });
});
