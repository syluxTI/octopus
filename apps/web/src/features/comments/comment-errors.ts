import { errorMessage, isApiError } from '@/lib/api';

/** O que a tela faz com a falha de uma ação sobre comentários. */
export interface CommentErrorView {
  message: string;
  /** A conexão do perfil não concedeu a permissão de comentários: a saída é reconectar em Conexões. */
  needsReconnect: boolean;
  /** O comentário mudou de situação em outro lugar: a lista precisa ser relida. */
  stale: boolean;
  /** Não há chave da IA: as sugestões estão desligadas e a configuração precisa ser relida. */
  aiOff: boolean;
}

const waitText = (seconds: number | undefined): string =>
  seconds && seconds > 0 ? `Tente de novo em ${Math.ceil(seconds)} s.` : 'Espere um instante e tente de novo.';

/** Traduz os erros previstos no contrato (contracts/comments.ts) em texto e próximo passo. */
export function describeCommentError(error: unknown): CommentErrorView {
  const view: CommentErrorView = { message: errorMessage(error), needsReconnect: false, stale: false, aiOff: false };
  if (!isApiError(error)) return view;
  switch (error.code) {
    case 'COMMENT_INVALID_STATE':
      return {
        ...view,
        stale: true,
        message: 'Este comentário mudou de situação enquanto você olhava. A lista foi atualizada.',
      };
    case 'COMMENTS_NOT_AUTHORIZED':
      return {
        ...view,
        needsReconnect: true,
        message: 'A conexão deste perfil não tem a permissão de comentários. Reconecte a conta para responder.',
      };
    case 'PROVIDER_NOT_CONFIGURED':
      return {
        ...view,
        aiOff: true,
        message: 'As sugestões automáticas estão desligadas (não há chave da IA). Escreva a resposta você mesmo.',
      };
    case 'AI_UNAVAILABLE':
      return { ...view, message: 'A IA não respondeu agora. Tente de novo em instantes ou escreva a resposta.' };
    case 'RATE_LIMITED':
      return { ...view, message: `Muitas ações em pouco tempo. ${waitText(error.retryAfterSeconds)}` };
    default:
      return error.status === 429
        ? { ...view, message: `Muitas ações em pouco tempo. ${waitText(error.retryAfterSeconds)}` }
        : view;
  }
}
