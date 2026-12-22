import { describe, expect, it } from 'vitest';
import { POST_NOT_FOUND_CODE } from '../metrics/metrics-common.js';
import type { ProfileCredentials } from '../provider.types.js';
import { ProviderError } from '../provider.types.js';
import { fakeFetch } from '../testing/fake-fetch.js';
import { COMMENT_SCOPES, hasCommentScopes } from './comment-scopes.js';
import { COMMENT_NOT_FOUND_CODE, COMMENTS_DISABLED_CODE } from './comments-common.js';
import { FacebookCommentsAdapter } from './facebook.comments.js';
import { InstagramCommentsAdapter } from './instagram.comments.js';
import { YouTubeCommentsAdapter } from './youtube.comments.js';

const TOKEN = 'token-secreto-de-teste';
const credentials = (profileExternalId: string): ProfileCredentials => ({
  accessToken: TOKEN,
  profileExternalId,
  accountExternalId: `conta-${profileExternalId}`,
});

const rejection = async (promise: Promise<unknown>): Promise<ProviderError> => {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ProviderError);
  return error as ProviderError;
};

describe('permissões de comentários', () => {
  it('exige todas as permissões da rede; lista vazia ou rede sem comentários = sem permissão', () => {
    expect(hasCommentScopes('INSTAGRAM', ['instagram_business_basic', ...COMMENT_SCOPES.INSTAGRAM])).toBe(
      true,
    );
    expect(hasCommentScopes('INSTAGRAM', ['instagram_business_basic'])).toBe(false);
    expect(hasCommentScopes('FACEBOOK', ['pages_manage_engagement'])).toBe(false);
    expect(hasCommentScopes('FACEBOOK', ['pages_manage_engagement', 'pages_read_user_content'])).toBe(true);
    expect(hasCommentScopes('YOUTUBE', ['https://www.googleapis.com/auth/youtube.force-ssl'])).toBe(true);
    expect(hasCommentScopes('YOUTUBE', [])).toBe(false);
    expect(hasCommentScopes('YOUTUBE', null)).toBe(false);
    expect(hasCommentScopes('TIKTOK', ['video.upload', ...COMMENT_SCOPES.INSTAGRAM])).toBe(false);
  });
});

describe('Instagram', () => {
  const build = (replies: Parameters<typeof fakeFetch>[0]) => {
    const fake = fakeFetch(replies);
    return { ...fake, adapter: new InstagramCommentsAdapter({ graphVersion: 'v27.0', http: fake.http }) };
  };

  it('lista os comentários de primeiro nível, sem os do próprio perfil e sem os vazios, com o cursor', async () => {
    const { adapter, calls } = build([
      {
        json: {
          data: [
            {
              id: 'c1',
              text: ' Amei! ',
              timestamp: '2026-12-20T10:00:00+0000',
              from: { id: 'u1', username: 'ana' },
            },
            {
              id: 'c2',
              text: 'Obrigado!',
              timestamp: '2026-12-20T11:00:00+0000',
              from: { id: 'ig-1', username: 'loja' },
            },
            { id: 'c3', text: 'Eu de novo', timestamp: '2026-12-20T11:30:00+0000', username: 'Loja' },
            { id: 'c4', text: '', timestamp: '2026-12-20T12:00:00+0000', username: 'bia' },
            { id: 'c5', text: 'Sem autor', timestamp: '2026-12-20T13:00:00+0000' },
          ],
          paging: { cursors: { after: 'CURSOR-2' }, next: 'https://graph.instagram.com/proxima' },
        },
      },
    ]);
    const page = await adapter.listComments({
      destination: 'INSTAGRAM_REELS',
      credentials: credentials('ig-1'),
      postExternalId: 'midia-1',
      profileUsername: 'loja',
      cursor: 'CURSOR-1',
    });

    expect(page.nextCursor).toBe('CURSOR-2');
    expect(page.received).toBe(5);
    expect(page.comments).toEqual([
      {
        externalId: 'c1',
        text: 'Amei!',
        postedAt: new Date('2026-12-20T10:00:00.000Z'),
        authorName: 'ana',
        authorExternalId: 'u1',
        authorAvatarUrl: null,
      },
      {
        externalId: 'c5',
        text: 'Sem autor',
        postedAt: new Date('2026-12-20T13:00:00.000Z'),
        authorName: 'Usuário',
        authorExternalId: null,
        authorAvatarUrl: null,
      },
    ]);
    const call = calls[0]!;
    expect(call.url.origin + call.url.pathname).toBe('https://graph.instagram.com/v27.0/midia-1/comments');
    expect(Object.fromEntries(call.url.searchParams)).toEqual({
      fields: 'id,text,timestamp,username,from',
      limit: '50',
      after: 'CURSOR-1',
    });
    // O token vai no cabeçalho, nunca na URL.
    expect(call.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(call.url.href).not.toContain(TOKEN);
  });

  it('sem `paging.next` a leitura termina', async () => {
    const { adapter } = build([{ json: { data: [], paging: { cursors: { after: 'X' } } } }]);
    const page = await adapter.listComments({
      destination: 'INSTAGRAM_REELS',
      credentials: credentials('ig-1'),
      postExternalId: 'midia-1',
    });
    expect(page).toEqual({ comments: [], received: 0, nextCursor: null });
  });

  it('responde em /<comentário>/replies com `message` e devolve o id', async () => {
    const { adapter, calls } = build([{ json: { id: 'resposta-1' } }]);
    await expect(
      adapter.replyToComment({
        credentials: credentials('ig-1'),
        postExternalId: 'midia-1',
        commentExternalId: 'c1',
        text: 'Obrigado pelo carinho!',
      }),
    ).resolves.toEqual({ externalId: 'resposta-1' });
    const call = calls[0]!;
    expect(call.method).toBe('POST');
    expect(call.url.pathname).toBe('/v27.0/c1/replies');
    expect(call.form.get('message')).toBe('Obrigado pelo carinho!');
  });

  it('acha a resposta já publicada pelo próprio perfil com o mesmo texto', async () => {
    const data = [
      { id: 'r1', text: 'Obrigado!', from: { id: 'outro', username: 'fulano' } },
      { id: 'r2', text: 'Obrigado!', from: { id: 'ig-1', username: 'loja' } },
    ];
    const input = {
      credentials: credentials('ig-1'),
      postExternalId: 'midia-1',
      commentExternalId: 'c1',
      text: 'Obrigado!',
    };
    await expect(build([{ json: { data } }]).adapter.findReply(input)).resolves.toEqual({ externalId: 'r2' });
    await expect(
      build([{ json: { data } }]).adapter.findReply({ ...input, text: 'Outro texto' }),
    ).resolves.toBeNull();
  });

  it('classifica os erros da Meta: token recusado é AUTH e a mensagem não traz o token', async () => {
    const { adapter } = build([
      {
        status: 400,
        json: { error: { message: 'Invalid OAuth access token.', type: 'OAuthException', code: 190 } },
      },
    ]);
    const error = await rejection(
      adapter.listComments({
        destination: 'INSTAGRAM_REELS',
        credentials: credentials('ig-1'),
        postExternalId: 'midia-1',
      }),
    );
    expect(error.kind).toBe('AUTH');
    expect(error.message).not.toContain(TOKEN);
  });
});

describe('Facebook', () => {
  const build = (replies: Parameters<typeof fakeFetch>[0]) => {
    const fake = fakeFetch(replies);
    return { ...fake, adapter: new FacebookCommentsAdapter({ graphVersion: 'v27.0', http: fake.http }) };
  };

  it('lista só o primeiro nível, mais recentes primeiro, sem os comentários da própria Página', async () => {
    const { adapter, calls } = build([
      {
        json: {
          data: [
            {
              id: 'v1_10',
              message: 'Quanto custa?',
              created_time: '2026-12-21T09:00:00+0000',
              from: { id: 'p9', name: 'Bruno' },
            },
            {
              id: 'v1_11',
              message: 'Chama no direct',
              created_time: '2026-12-21T09:05:00+0000',
              from: { id: 'pagina-1', name: 'Loja' },
            },
            { id: 'v1_12', message: 'Top', created_time: '2026-12-21T09:10:00+0000' },
          ],
          paging: { cursors: { before: 'A', after: 'B' } },
        },
      },
    ]);
    const page = await adapter.listComments({
      destination: 'FACEBOOK_REELS',
      credentials: credentials('pagina-1'),
      postExternalId: 'video-1',
    });
    expect(page.nextCursor).toBeNull();
    expect(
      page.comments.map((comment) => [comment.externalId, comment.authorName, comment.authorExternalId]),
    ).toEqual([
      ['v1_10', 'Bruno', 'p9'],
      ['v1_12', 'Usuário', null],
    ]);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      fields: 'id,from,message,created_time',
      filter: 'toplevel',
      order: 'reverse_chronological',
      limit: '100',
    });
    expect(calls[0]!.url.pathname).toBe('/v27.0/video-1/comments');
  });

  it('responde como a Página em /{comentário}/comments', async () => {
    const { adapter, calls } = build([{ json: { id: 'v1_99' } }]);
    await expect(
      adapter.replyToComment({
        credentials: credentials('pagina-1'),
        postExternalId: 'video-1',
        commentExternalId: 'v1_10',
        text: 'Oi, Bruno!',
      }),
    ).resolves.toEqual({ externalId: 'v1_99' });
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.pathname).toBe('/v27.0/v1_10/comments');
    expect(calls[0]!.form.get('message')).toBe('Oi, Bruno!');
    expect(calls[0]!.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('falta de permissão é PERMISSION; resposta sem id é erro', async () => {
    const denied = build([
      {
        status: 403,
        json: {
          error: { message: '(#200) Requires pages_manage_engagement', type: 'OAuthException', code: 200 },
        },
      },
    ]);
    const input = {
      credentials: credentials('pagina-1'),
      postExternalId: 'video-1',
      commentExternalId: 'v1_10',
      text: 'Oi',
    };
    expect((await rejection(denied.adapter.replyToComment(input))).kind).toBe('PERMISSION');
    await rejection(build([{ json: { success: true } }]).adapter.replyToComment(input));
  });
});

describe('YouTube', () => {
  const build = (replies: Parameters<typeof fakeFetch>[0]) => {
    const fake = fakeFetch(replies);
    return { ...fake, adapter: new YouTubeCommentsAdapter({ http: fake.http }) };
  };
  const thread = (id: string, channel: string, text: string) => ({
    id: `thread-${id}`,
    snippet: {
      topLevelComment: {
        id,
        snippet: {
          authorDisplayName: `@${channel}`,
          authorProfileImageUrl: `https://yt3.ggpht.com/${channel}`,
          authorChannelId: { value: channel },
          textDisplay: `<b>${text}</b>`,
          textOriginal: text,
          publishedAt: '2026-12-19T08:00:00Z',
        },
      },
    },
  });

  it('lista com commentThreads.list e lê o comentário de primeiro nível, sem os do próprio canal', async () => {
    const { adapter, calls } = build([
      {
        json: {
          items: [thread('Ugx1', 'UC-fa', 'Muito bom'), thread('Ugx2', 'UC-canal', 'Valeu, pessoal')],
          nextPageToken: 'PROXIMA',
        },
      },
    ]);
    const page = await adapter.listComments({
      destination: 'YOUTUBE_SHORTS',
      credentials: credentials('UC-canal'),
      postExternalId: 'video-abc',
    });
    expect(page.nextCursor).toBe('PROXIMA');
    expect(page.comments).toEqual([
      {
        externalId: 'Ugx1',
        text: 'Muito bom',
        postedAt: new Date('2026-12-19T08:00:00.000Z'),
        authorName: '@UC-fa',
        authorExternalId: 'UC-fa',
        authorAvatarUrl: 'https://yt3.ggpht.com/UC-fa',
      },
    ]);
    expect(calls[0]!.url.origin + calls[0]!.url.pathname).toBe(
      'https://www.googleapis.com/youtube/v3/commentThreads',
    );
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      part: 'snippet',
      videoId: 'video-abc',
      maxResults: '100',
      order: 'time',
      textFormat: 'plainText',
    });
  });

  it('responde com comments.insert (parentId + textOriginal)', async () => {
    const { adapter, calls } = build([{ json: { id: 'Ugx1.resposta', snippet: {} } }]);
    await expect(
      adapter.replyToComment({
        credentials: credentials('UC-canal'),
        postExternalId: 'video-abc',
        commentExternalId: 'Ugx1',
        text: 'Obrigado!',
      }),
    ).resolves.toEqual({ externalId: 'Ugx1.resposta' });
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.pathname).toBe('/youtube/v3/comments');
    expect(calls[0]!.url.searchParams.get('part')).toBe('snippet');
    expect(JSON.parse(calls[0]!.body ?? '{}')).toEqual({
      snippet: { parentId: 'Ugx1', textOriginal: 'Obrigado!' },
    });
  });

  const googleError = (status: number, reason: string) => ({
    status,
    json: {
      error: {
        code: status,
        message: `Erro ${reason}`,
        errors: [{ reason, domain: 'youtube.commentThread' }],
      },
    },
  });

  it('traduz os erros próprios dos comentários', async () => {
    const list = (reply: ReturnType<typeof googleError>) =>
      rejection(
        build([reply]).adapter.listComments({
          destination: 'YOUTUBE_SHORTS',
          credentials: credentials('UC-canal'),
          postExternalId: 'video-abc',
        }),
      );
    const send = (reply: ReturnType<typeof googleError>) =>
      rejection(
        build([reply]).adapter.replyToComment({
          credentials: credentials('UC-canal'),
          postExternalId: 'video-abc',
          commentExternalId: 'Ugx1',
          text: 'Oi',
        }),
      );

    expect(await list(googleError(403, 'commentsDisabled'))).toMatchObject({
      kind: 'PERMISSION',
      code: COMMENTS_DISABLED_CODE,
    });
    expect(await list(googleError(404, 'videoNotFound'))).toMatchObject({
      kind: 'CONTENT',
      code: POST_NOT_FOUND_CODE,
    });
    expect(await list(googleError(403, 'quotaExceeded'))).toMatchObject({ kind: 'RATE_LIMIT' });
    expect(await send(googleError(404, 'parentCommentNotFound'))).toMatchObject({
      kind: 'CONTENT',
      code: COMMENT_NOT_FOUND_CODE,
    });
    expect(await send(googleError(400, 'commentTextTooLong'))).toMatchObject({ kind: 'CONTENT' });
    expect(await send(googleError(400, 'processingFailure'))).toMatchObject({ kind: 'TRANSIENT' });
    expect(await send(googleError(403, 'forbidden'))).toMatchObject({ kind: 'PERMISSION' });
  });

  it('acha a resposta do próprio canal com o mesmo texto', async () => {
    const { adapter, calls } = build([
      {
        json: {
          items: [
            { id: 'Ugx1.a', snippet: { textOriginal: 'Obrigado!', authorChannelId: { value: 'UC-outro' } } },
            { id: 'Ugx1.b', snippet: { textOriginal: 'Obrigado!', authorChannelId: { value: 'UC-canal' } } },
          ],
        },
      },
    ]);
    await expect(
      adapter.findReply({
        credentials: credentials('UC-canal'),
        postExternalId: 'video-abc',
        commentExternalId: 'Ugx1',
        text: ' Obrigado! ',
      }),
    ).resolves.toEqual({ externalId: 'Ugx1.b' });
    expect(calls[0]!.url.searchParams.get('parentId')).toBe('Ugx1');
  });
});
