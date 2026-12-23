import {
  authorizeResponseSchema,
  blockListResponseSchema,
  blockSchema,
  connectionSchema,
  facebookPagesResponseSchema,
  profileSchema,
  type AuthorizeResponse,
  type Block,
  type BlockListResponse,
  type Connection,
  type CreateBlockRequest,
  type FacebookPagesResponse,
  type Network,
  type Profile,
  type SelectFacebookPagesRequest,
  type UpdateBlockRequest,
} from '@octopus/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

/**
 * Consultas e ações da aba Conexões (contracts/connections.ts). As chaves usam as raízes `blocks`,
 * `connections` e `profiles`: o tempo real refaz essas consultas a cada `connection.updated`.
 */

// ── Blocos ───────────────────────────────────────────────────────────────────
/** GET /blocks — blocos da área ativa, com conexões, perfis e os totais do cabeçalho. */
export function useBlocks() {
  return useQuery({
    queryKey: queryKeys.blocks.list(),
    queryFn: ({ signal }): Promise<BlockListResponse> => apiFetch('/blocks', { schema: blockListResponseSchema, signal }),
  });
}

/** Tudo o que depende de blocos, conexões e perfis (a seleção de destinos em Publicar usa `profiles`). */
function invalidateConnections(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: queryKeys.blocks.all });
  void client.invalidateQueries({ queryKey: queryKeys.connections.all });
  void client.invalidateQueries({ queryKey: queryKeys.profiles.all });
}

/** Troca uma conexão dentro da lista em cache, para a tela refletir a resposta antes da releitura. */
function putConnection(client: QueryClient, connection: Connection): void {
  client.setQueryData<BlockListResponse>(queryKeys.blocks.list(), (current) =>
    current
      ? {
          ...current,
          items: current.items.map((block) => ({
            ...block,
            connections: block.connections.map((item) => (item.id === connection.id ? connection : item)),
          })),
        }
      : current,
  );
}

/** Tira da lista em cache o que acabou de ser removido (a releitura confirma em seguida, com os totais). */
function dropFromCache(client: QueryClient, removed: { blockId?: string; connectionId?: string }): void {
  client.setQueryData<BlockListResponse>(queryKeys.blocks.list(), (current) =>
    current
      ? {
          ...current,
          items: current.items
            .filter((block) => block.id !== removed.blockId)
            .map((block) => ({
              ...block,
              connections: block.connections.filter((connection) => connection.id !== removed.connectionId),
            })),
        }
      : current,
  );
}

function putProfile(client: QueryClient, profile: Profile): void {
  client.setQueryData<BlockListResponse>(queryKeys.blocks.list(), (current) =>
    current
      ? {
          ...current,
          items: current.items.map((block) => ({
            ...block,
            connections: block.connections.map((connection) => ({
              ...connection,
              profiles: connection.profiles.map((item) => (item.id === profile.id ? profile : item)),
            })),
          })),
        }
      : current,
  );
}

export function useCreateBlock() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateBlockRequest): Promise<Block> =>
      apiFetch('/blocks', { method: 'POST', body, schema: blockSchema }),
    onSuccess: () => invalidateConnections(client),
  });
}

export function useUpdateBlock() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateBlockRequest & { id: string }): Promise<Block> =>
      apiFetch(`/blocks/${id}`, { method: 'PATCH', body, schema: blockSchema }),
    onSuccess: () => invalidateConnections(client),
  });
}

/** DELETE /blocks/:id — desconecta as contas do bloco; o histórico é preservado. */
export function useDeleteBlock() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string): Promise<void> => apiFetch(`/blocks/${id}`, { method: 'DELETE' }),
    onSuccess: (_result, blockId) => dropFromCache(client, { blockId }),
    // Também na recusa: se o bloco já não existe, a lista precisa refletir isso.
    onSettled: () => invalidateConnections(client),
  });
}

// ── Login oficial (RF-19) ────────────────────────────────────────────────────
/** POST /blocks/:id/connections/:network/authorize — devolve o endereço do login oficial da rede. */
export function useAuthorizeConnection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ blockId, network }: { blockId: string; network: Network }): Promise<AuthorizeResponse> =>
      apiFetch(`/blocks/${blockId}/connections/${network.toLowerCase()}/authorize`, {
        method: 'POST',
        schema: authorizeResponseSchema,
      }),
    // A recusa costuma significar que a tela está desatualizada (rede já conectada ou não configurada).
    onError: () => {
      invalidateConnections(client);
      void client.invalidateQueries({ queryKey: queryKeys.config() });
    },
  });
}

/** POST /connections/:id/reconnect — mesmo fluxo de login, para a MESMA conta (RF-20). */
export function useReconnectConnection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (connectionId: string): Promise<AuthorizeResponse> =>
      apiFetch(`/connections/${connectionId}/reconnect`, { method: 'POST', schema: authorizeResponseSchema }),
    onError: () => {
      invalidateConnections(client);
      void client.invalidateQueries({ queryKey: queryKeys.config() });
    },
  });
}

// ── Conexões ─────────────────────────────────────────────────────────────────
/** POST /connections/:id/check — consulta a rede agora e atualiza a situação. */
export function useCheckConnection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (connectionId: string): Promise<Connection> =>
      apiFetch(`/connections/${connectionId}/check`, { method: 'POST', schema: connectionSchema }),
    onSuccess: (connection) => {
      putConnection(client, connection);
      invalidateConnections(client);
    },
  });
}

/** DELETE /connections/:id — apaga os tokens; os perfis ficam desligados para preservar o histórico (RF-21). */
export function useDisconnectConnection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (connectionId: string): Promise<void> => apiFetch(`/connections/${connectionId}`, { method: 'DELETE' }),
    onSuccess: (_result, connectionId) => dropFromCache(client, { connectionId }),
    onSettled: () => invalidateConnections(client),
  });
}

// ── Fanpages do Facebook (RF-17, RN-02) ──────────────────────────────────────
/**
 * GET /connections/:id/facebook-pages — fanpages que a conta administra. A lista vem do Facebook na hora:
 * não fica em cache depois que o diálogo fecha.
 */
export function useFacebookPages(connectionId: string | null) {
  return useQuery({
    queryKey: queryKeys.connections.facebookPages(connectionId ?? ''),
    queryFn: ({ signal }): Promise<FacebookPagesResponse> =>
      apiFetch(`/connections/${connectionId ?? ''}/facebook-pages`, { schema: facebookPagesResponseSchema, signal }),
    enabled: connectionId !== null,
    staleTime: 0,
    gcTime: 0,
  });
}

/** PUT /connections/:id/facebook-pages — lista COMPLETA das fanpages do bloco (até 5). */
export function useSelectFacebookPages() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ connectionId, ...body }: SelectFacebookPagesRequest & { connectionId: string }): Promise<Connection> =>
      apiFetch(`/connections/${connectionId}/facebook-pages`, { method: 'PUT', body, schema: connectionSchema }),
    onSuccess: (connection) => {
      putConnection(client, connection);
      invalidateConnections(client);
    },
  });
}

// ── Perfis ───────────────────────────────────────────────────────────────────
/** PATCH /profiles/:id — liga ou desliga o perfil na seleção de destinos. */
export function useSetProfileEnabled() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }): Promise<Profile> =>
      apiFetch(`/profiles/${id}`, { method: 'PATCH', body: { enabled }, schema: profileSchema }),
    onSuccess: (profile) => {
      putProfile(client, profile);
      invalidateConnections(client);
    },
  });
}
