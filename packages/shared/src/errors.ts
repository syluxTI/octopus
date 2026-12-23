import { z } from 'zod';

/**
 * Códigos de erro estáveis da API. O front decide o comportamento pelo `code`,
 * nunca pelo texto de `message` (que é pt-BR, pronto para exibição).
 */
export const ERROR_CODES = [
  // genéricos
  'VALIDATION_ERROR', // 422 — corpo/query/parâmetro inválido (ver details)
  'UNAUTHENTICATED', // 401 — sem sessão válida
  'FORBIDDEN', // 403 — perfil sem permissão
  'CSRF_INVALID', // 403 — token CSRF ausente/incorreto ou origem não permitida
  'NOT_FOUND', // 404
  'CONFLICT', // 409
  'PAYLOAD_TOO_LARGE', // 413
  'RATE_LIMITED', // 429 — ver retryAfterSeconds
  'INTERNAL_ERROR', // 500
  'SERVICE_UNAVAILABLE', // 503 — dependência fora do ar (fila, cache, armazenamento)
  // acesso
  'INVALID_CREDENTIALS', // 401
  'ACCOUNT_BLOCKED', // 403 — usuário bloqueado pelo Admin (sessões derrubadas)
  'ACCOUNT_LOCKED', // 429 — bloqueio temporário por tentativas de login
  'WORKSPACE_INACTIVE', // 403 — área de trabalho desativada (sessão); 409 ao pôr um usuário em área desativada
  'PASSWORD_CHANGE_REQUIRED', // 403 — senha definida pelo Admin: só é possível trocar a senha
  'CURRENT_PASSWORD_INVALID', // 400
  'WEAK_PASSWORD', // 422
  'EMAIL_IN_USE', // 409
  'LAST_ADMIN', // 409 — não é possível bloquear/rebaixar o último Admin ativo
  'SELF_ACTION_FORBIDDEN', // 409 — não é possível bloquear a si mesmo nem tirar o próprio perfil de Admin
  // arquivos (foto de perfil)
  'FILE_TYPE_NOT_ALLOWED', // 415
  'FILE_TOO_LARGE', // 413
  // conexões
  'BLOCK_NAME_IN_USE', // 409
  'NETWORK_ALREADY_CONNECTED', // 409 — o bloco já tem conta desta rede
  'ACCOUNT_IN_ANOTHER_BLOCK', // 409 — a mesma conta já está em outro bloco
  'PAGE_IN_ANOTHER_BLOCK', // 409 — RN-02: a fanpage pertence a outro bloco (meta: pages)
  'TOO_MANY_PAGES', // 422 — mais de 5 fanpages
  'PROVIDER_NOT_CONFIGURED', // 409 — rede sem credenciais de aplicativo configuradas (ou IA sem chave, no teste da chave)
  'OAUTH_STATE_INVALID', // 400 — retorno do login oficial inválido ou expirado
  'SINGLE_ACCOUNT_REQUIRED', // 409 — o login do Instagram precisa liberar exatamente uma conta para o bloco
  'OAUTH_DENIED', // 400 — o usuário negou o acesso na rede
  'CONNECTION_EXPIRED', // 409 — conexão expirada: reconectar
  'PROVIDER_ERROR', // 502 — a rede respondeu com erro (message traz o motivo)
  // mídia
  'MEDIA_NOT_VERTICAL', // 422 — RN-01: o vídeo não é 9:16
  'MEDIA_INVALID', // 422 — arquivo não é um vídeo aceito
  'MEDIA_TOO_LARGE', // 413
  'MEDIA_NOT_READY', // 409 — vídeo ainda em envio/processamento ou recusado
  'MEDIA_IN_USE', // 409 — vídeo usado em publicação não pode ser apagado
  'MEDIA_PURGED', // 410 — o arquivo do vídeo foi removido para liberar espaço (histórico e miniatura continuam)
  'UPLOAD_INVALID_STATE', // 409 — envio já concluído, cancelado ou com partes faltando
  // publicações
  'NO_TARGETS', // 422 — nenhum perfil selecionado
  'TARGET_INVALID', // 422 — perfil desligado, desconectado ou que não aceita o destino (meta: targets)
  'TEXT_MISSING', // 422 — falta o texto de um destino selecionado (meta: destinations)
  'TEXT_TOO_LONG', // 422 — texto acima do limite da rede (meta: destination, limit)
  'SCHEDULE_IN_PAST', // 422
  'PUBLICATION_INVALID_STATE', // 409 — ação não permitida na situação atual
  'NOTHING_TO_RETRY', // 409 — não há entregas com erro
  // comentários
  'COMMENT_INVALID_STATE', // 409 — ação não permitida na situação atual do comentário
  'COMMENTS_NOT_AUTHORIZED', // 409 — a conexão não concedeu a permissão de comentários: reconectar
  'AI_UNAVAILABLE', // 503 — a IA não respondeu ou recusou (sem chave não é erro: 200 com o texto-base copiado)
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

/** Erro de um campo (validação). `path` usa pontos: "items.0.baseText". */
export const fieldErrorSchema = z.object({
  path: z.string(),
  message: z.string(),
});
export type FieldError = z.infer<typeof fieldErrorSchema>;

/** Corpo de TODA resposta de erro da API. */
export const apiErrorBodySchema = z.object({
  statusCode: z.number().int(),
  code: errorCodeSchema,
  /** pt-BR, pronto para exibição. */
  message: z.string(),
  details: z.array(fieldErrorSchema).optional(),
  retryAfterSeconds: z.number().int().optional(),
  /** Dados extras específicos do código. Nunca contém segredo. */
  meta: z.record(z.string(), z.unknown()).optional(),
  /** Identificador da requisição, para localizar no log. */
  requestId: z.string().optional(),
});
export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;
