/**
 * Chaves que a coleta de métricas guarda no Redis, pelo `CacheService` (espaço `cache`, sempre com prazo).
 * São só controle de ritmo — perder uma delas nunca perde dado: no pior caso uma coleta é repetida mais cedo.
 */

/** Marca "este perfil já está na fila / aguardando o prazo de uma falha": o agendador não o enfileira de novo. */
export function profileHoldKey(profileId: string): string {
  return `metrics:hold:profile:${profileId}`;
}

/** Falhas passageiras seguidas de uma entrega ou de um perfil (para a espera crescente). */
export function failureCountKey(kind: 'target' | 'profile', id: string): string {
  return `metrics:falhas:${kind}:${id}`;
}
