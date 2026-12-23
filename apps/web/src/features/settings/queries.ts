import {
  aiIntegrationSchema,
  aiTestResponseSchema,
  integrationsResponseSchema,
  myAccountSchema,
  networkIntegrationSchema,
  userListResponseSchema,
  userSchema,
  workspaceListResponseSchema,
  workspaceSchema,
  type AiIntegration,
  type AiTestResponse,
  type CreateUserRequest,
  type CreateWorkspaceRequest,
  type IntegrationsResponse,
  type MyAccount,
  type Network,
  type NetworkIntegration,
  type ResetUserPasswordRequest,
  type Role,
  type SaveAiIntegrationRequest,
  type SaveNetworkIntegrationRequest,
  type SessionResponse,
  type UpdateMyAccountRequest,
  type UpdateUserRequest,
  type UpdateWorkspaceRequest,
  type User,
  type UserStatus,
  type Workspace,
} from '@octopus/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ApiError, apiFetch, apiUpload, GENERIC_ERROR_MESSAGE, isApiError } from '@/lib/api';
import { queryKeys } from '@/lib/query-keys';

// ── Minha conta (contracts/me.ts) ────────────────────────────────────────────
export function useMyAccount() {
  return useQuery({
    queryKey: queryKeys.me.account(),
    queryFn: ({ signal }): Promise<MyAccount> => apiFetch('/me', { schema: myAccountSchema, signal }),
  });
}

/** Depois de salvar a conta: atualiza o cartão e o que o cabeçalho mostra (nome, e-mail e foto da sessão). */
function applyAccount(client: QueryClient, account: MyAccount): void {
  client.setQueryData(queryKeys.me.account(), account);
  client.setQueryData<SessionResponse | null>(queryKeys.session(), (session) =>
    session
      ? { ...session, user: { ...session.user, name: account.name, email: account.email, photoUrl: account.photoUrl } }
      : session,
  );
  // O próprio usuário aparece na lista de usuários do Admin.
  void client.invalidateQueries({ queryKey: queryKeys.users.all });
}

export function useUpdateMyAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateMyAccountRequest): Promise<MyAccount> =>
      apiFetch('/me', { method: 'PATCH', body, schema: myAccountSchema }),
    onSuccess: (account) => applyAccount(client, account),
  });
}

export function useUploadMyPhoto() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (file: File): Promise<MyAccount> => {
      const form = new FormData();
      form.append('file', file);
      return apiUpload('/me/photo', form, { method: 'PUT', schema: myAccountSchema });
    },
    onSuccess: (account) => applyAccount(client, account),
  });
}

export function useRemoveMyPhoto() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (): Promise<MyAccount> => apiFetch('/me/photo', { method: 'DELETE', schema: myAccountSchema }),
    onSuccess: (account) => applyAccount(client, account),
  });
}

// ── Áreas de trabalho (contracts/users.ts, só ADMIN) ─────────────────────────
export function useWorkspaces(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.workspaces.list(),
    queryFn: async ({ signal }): Promise<Workspace[]> =>
      (await apiFetch('/workspaces', { schema: workspaceListResponseSchema, signal })).items,
    enabled: options.enabled ?? true,
  });
}

function invalidateDirectory(client: QueryClient): void {
  // Contagens das áreas dependem dos usuários e vice-versa.
  void client.invalidateQueries({ queryKey: queryKeys.workspaces.all });
  void client.invalidateQueries({ queryKey: queryKeys.users.all });
}

export function useCreateWorkspace() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateWorkspaceRequest): Promise<Workspace> =>
      apiFetch('/workspaces', { method: 'POST', body, schema: workspaceSchema }),
    onSuccess: () => invalidateDirectory(client),
  });
}

export function useUpdateWorkspace() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateWorkspaceRequest & { id: string }): Promise<Workspace> =>
      apiFetch(`/workspaces/${id}`, { method: 'PATCH', body, schema: workspaceSchema }),
    onSuccess: () => {
      invalidateDirectory(client);
      // O nome da área aparece na sessão (cabeçalho).
      void client.invalidateQueries({ queryKey: queryKeys.session() });
    },
  });
}

// ── Usuários (contracts/users.ts, só ADMIN) ──────────────────────────────────
export interface UserListFilters {
  page: number;
  pageSize: number;
  search?: string;
  workspaceId?: string;
  role?: Role;
  status?: UserStatus;
}

export function useUsers(filters: UserListFilters) {
  const params = {
    page: filters.page,
    pageSize: filters.pageSize,
    search: filters.search || undefined,
    workspaceId: filters.workspaceId,
    role: filters.role,
    status: filters.status,
  };
  return useQuery({
    queryKey: queryKeys.users.list(params),
    queryFn: ({ signal }) => apiFetch('/users', { query: params, schema: userListResponseSchema, signal }),
    placeholderData: keepPreviousData,
  });
}

export function useCreateUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateUserRequest): Promise<User> =>
      apiFetch('/users', { method: 'POST', body, schema: userSchema }),
    onSuccess: () => invalidateDirectory(client),
  });
}

export function useUpdateUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateUserRequest & { id: string }): Promise<User> =>
      apiFetch(`/users/${id}`, { method: 'PATCH', body, schema: userSchema }),
    onSuccess: () => {
      invalidateDirectory(client);
      // Se o Admin editou a si mesmo, o cabeçalho e "Minha conta" refletem.
      void client.invalidateQueries({ queryKey: queryKeys.session() });
      void client.invalidateQueries({ queryKey: queryKeys.me.all });
    },
  });
}

export function useSetUserBlocked() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, blocked }: { id: string; blocked: boolean }): Promise<User> =>
      apiFetch(`/users/${id}/${blocked ? 'block' : 'unblock'}`, { method: 'POST', schema: userSchema }),
    onSuccess: () => invalidateDirectory(client),
  });
}

export function useResetUserPassword() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: ResetUserPasswordRequest & { id: string }): Promise<User> =>
      apiFetch(`/users/${id}/password`, { method: 'POST', body, schema: userSchema }),
    onSuccess: () => invalidateDirectory(client),
  });
}

// ── Integrações (contracts/integrations.ts, só ADMIN) ────────────────────────
export function useIntegrations() {
  return useQuery({
    queryKey: queryKeys.integrations.overview(),
    queryFn: ({ signal }): Promise<IntegrationsResponse> =>
      apiFetch('/integrations', { schema: integrationsResponseSchema, signal }),
  });
}

/**
 * Gravações que levam segredo (chave secreta do aplicativo, chave da IA): a mutação sai do cache assim que a
 * tela a solta (`reset()` depois de salvar), para o segredo não ficar guardado em memória junto com ela.
 */
const SECRET_MUTATION = { gcTime: 0 } as const;

/** Conexões e Publicar leem de GET /config quais redes estão configuradas e se a IA está ligada. */
function refreshAppConfig(client: QueryClient): void {
  void client.invalidateQueries({ queryKey: queryKeys.config() });
}

/**
 * Depois de gravar ou apagar o aplicativo de uma rede: o cartão passa a mostrar a resposta. Se ela não vier no
 * formato do contrato, a tela relê tudo em vez de guardar um cartão quebrado.
 */
function applyNetworkIntegration(client: QueryClient, network: Network, saved: unknown): void {
  const parsed = networkIntegrationSchema.safeParse(saved);
  const current = client.getQueryData<IntegrationsResponse>(queryKeys.integrations.overview());
  if (parsed.success && parsed.data.network === network && current) {
    client.setQueryData<IntegrationsResponse>(queryKeys.integrations.overview(), {
      ...current,
      networks: current.networks.map((item) => (item.network === network ? parsed.data : item)),
    });
  } else {
    void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
  }
  refreshAppConfig(client);
}

function applyAiIntegration(client: QueryClient, saved: unknown): void {
  const parsed = aiIntegrationSchema.safeParse(saved);
  const current = client.getQueryData<IntegrationsResponse>(queryKeys.integrations.overview());
  if (parsed.success && current) {
    client.setQueryData<IntegrationsResponse>(queryKeys.integrations.overview(), { ...current, ai: parsed.data });
  } else {
    void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
  }
  refreshAppConfig(client);
}

export function useSaveNetworkIntegration() {
  const client = useQueryClient();
  return useMutation({
    ...SECRET_MUTATION,
    mutationFn: ({ network, body }: { network: Network; body: SaveNetworkIntegrationRequest }): Promise<NetworkIntegration> =>
      apiFetch(`/integrations/networks/${network}`, { method: 'PUT', body, schema: networkIntegrationSchema }),
    onSuccess: (saved, { network }) => applyNetworkIntegration(client, network, saved),
  });
}

export function useClearNetworkIntegration() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (network: Network): Promise<NetworkIntegration> =>
      apiFetch(`/integrations/networks/${network}`, { method: 'DELETE', schema: networkIntegrationSchema }),
    onSuccess: (saved, network) => applyNetworkIntegration(client, network, saved),
  });
}

export function useSaveAiIntegration() {
  const client = useQueryClient();
  return useMutation({
    ...SECRET_MUTATION,
    mutationFn: (body: SaveAiIntegrationRequest): Promise<AiIntegration> =>
      apiFetch('/integrations/ai', { method: 'PUT', body, schema: aiIntegrationSchema }),
    onSuccess: (saved) => applyAiIntegration(client, saved),
  });
}

export function useClearAiIntegration() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (): Promise<AiIntegration> => apiFetch('/integrations/ai', { method: 'DELETE', schema: aiIntegrationSchema }),
    onSuccess: (saved) => applyAiIntegration(client, saved),
  });
}

/** POST /integrations/ai/test — confere na Anthropic a chave e o modelo EM USO (os já gravados). */
export function useTestAiIntegration() {
  const client = useQueryClient();
  return useMutation({
    // Sem chave em uso (409): a tela mostrava uma chave que não existe mais. Relê as integrações.
    onError: (error) => {
      if (isApiError(error) && error.code === 'PROVIDER_NOT_CONFIGURED') {
        void client.invalidateQueries({ queryKey: queryKeys.integrations.all });
      }
    },
    mutationFn: async (): Promise<AiTestResponse> => {
      // Aqui nada é gravado: resposta fora do contrato é erro, e não um resultado de teste sem frase.
      const result = aiTestResponseSchema.safeParse(await apiFetch('/integrations/ai/test', { method: 'POST' }));
      if (!result.success) throw new ApiError({ status: 200, code: 'UNKNOWN_ERROR', message: GENERIC_ERROR_MESSAGE });
      return result.data;
    },
  });
}
