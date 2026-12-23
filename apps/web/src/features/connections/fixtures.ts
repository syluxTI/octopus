import {
  MAX_FACEBOOK_PAGES_PER_BLOCK,
  NETWORK_PROFILE_KIND,
  PROFILE_KIND_DESTINATIONS,
  type Block,
  type BlockListResponse,
  type Connection,
  type FacebookPageOption,
  type FacebookPagesResponse,
  type Network,
  type Profile,
} from '@octopus/shared';

/** Dados de exemplo dos testes da aba Conexões, sempre no formato do contrato (contracts/connections.ts). */

const id = (group: string, index: number): string => `${group}-0000-4000-8000-${String(index).padStart(12, '0')}`;

export const BLOCK_AURORA = { id: id('b0000000', 1), name: 'Clínica Aurora' } as const;
export const BLOCK_CENTRO = { id: id('b0000000', 2), name: 'Loja Centro' } as const;

const NETWORK_INDEX: Record<Network, number> = { FACEBOOK: 1, INSTAGRAM: 2, TIKTOK: 3, YOUTUBE: 4 };
/** Conexão da rede no bloco Clínica Aurora. */
export const connectionId = (network: Network): string => id('c0000000', NETWORK_INDEX[network]);
/** Perfil nº `index` da rede (as fanpages do Facebook usam 1, 2, 3...). */
export const profileId = (network: Network, index = 1): string => id(`a000000${NETWORK_INDEX[network]}`, index);

const ACCOUNTS: Record<Network, Pick<Connection, 'displayName' | 'username'>> = {
  FACEBOOK: { displayName: 'Marina Duarte', username: null },
  INSTAGRAM: { displayName: 'Clínica Aurora', username: 'clinicaaurora' },
  TIKTOK: { displayName: 'Clínica Aurora', username: 'clinica.aurora' },
  YOUTUBE: { displayName: 'Marina Duarte', username: null },
};

const PROFILES: Record<Network, Pick<Profile, 'name' | 'username' | 'url' | 'followerCount'>> = {
  FACEBOOK: { name: 'Clínica Aurora', username: null, url: 'https://www.facebook.com/clinicaaurora', followerCount: 8400 },
  INSTAGRAM: { name: 'Clínica Aurora', username: 'clinicaaurora', url: 'https://www.instagram.com/clinicaaurora/', followerCount: 12400 },
  TIKTOK: { name: 'Clínica Aurora', username: 'clinica.aurora', url: 'https://www.tiktok.com/@clinica.aurora', followerCount: 3100 },
  YOUTUBE: { name: 'Canal Aurora', username: '@canalaurora', url: 'https://www.youtube.com/@canalaurora', followerCount: 1 },
};

export function profileFixture(network: Network, overrides: Partial<Profile> = {}): Profile {
  const kind = NETWORK_PROFILE_KIND[network];
  return {
    id: profileId(network),
    blockId: BLOCK_AURORA.id,
    blockName: BLOCK_AURORA.name,
    connectionId: connectionId(network),
    kind,
    network,
    ...PROFILES[network],
    avatarUrl: null,
    status: 'ACTIVE',
    statusReason: null,
    enabled: true,
    connected: true,
    destinations: [...PROFILE_KIND_DESTINATIONS[kind]],
    ...overrides,
  };
}

/** Conexão do bloco Clínica Aurora. Facebook nasce sem fanpages; as demais, com o seu perfil único. */
export function connectionFixture(network: Network, overrides: Partial<Connection> = {}): Connection {
  return {
    id: connectionId(network),
    blockId: BLOCK_AURORA.id,
    network,
    ...ACCOUNTS[network],
    avatarUrl: null,
    status: 'ACTIVE',
    statusReason: null,
    scopes: [],
    reconnectBy: null,
    connectedAt: '2026-11-02T13:00:00.000Z',
    lastCheckedAt: '2026-12-02T13:12:00.000Z',
    accountAccessExpired: false,
    profiles: network === 'FACEBOOK' ? [] : [profileFixture(network)],
    ...overrides,
  };
}

export function blockFixture(overrides: Partial<Block> = {}): Block {
  return { ...BLOCK_AURORA, position: 0, createdAt: '2026-11-02T12:00:00.000Z', connections: [], ...overrides };
}

/** As duas fanpages já escolhidas no bloco Clínica Aurora. */
export const fanpagesFixture = (): Profile[] => [
  profileFixture('FACEBOOK'),
  profileFixture('FACEBOOK', {
    id: profileId('FACEBOOK', 2),
    name: 'Aurora Estética',
    url: 'https://www.facebook.com/auroraestetica',
    followerCount: 950,
  }),
];

/** Resposta de GET /blocks com os totais calculados como a API calcula. */
export function blockListFixture(items: Block[]): BlockListResponse {
  const connections = items.flatMap((block) => block.connections);
  return {
    items,
    totals: {
      blocks: items.length,
      profilesAvailable: connections
        .filter((connection) => connection.status === 'ACTIVE')
        .flatMap((connection) => connection.profiles)
        .filter((profile) => profile.connected && profile.enabled && profile.status === 'ACTIVE').length,
      connectionsNeedingAttention: connections.filter((connection) => connection.status !== 'ACTIVE').length,
    },
  };
}

/**
 * Cenário padrão: Clínica Aurora com Facebook (2 fanpages), Instagram expirado e YouTube ativo, TikTok por
 * conectar; e Loja Centro sem nenhuma conta. Totais: 2 blocos, 3 perfis disponíveis, 1 conexão pedindo atenção.
 */
export function blocksFixture(): Block[] {
  return [
    blockFixture({
      connections: [
        connectionFixture('FACEBOOK', { profiles: fanpagesFixture() }),
        connectionFixture('INSTAGRAM', {
          status: 'EXPIRED',
          statusReason: 'O Instagram encerrou o acesso desta conta. Reconecte para voltar a publicar.',
          profiles: [profileFixture('INSTAGRAM', { status: 'EXPIRED' })],
        }),
        connectionFixture('YOUTUBE'),
      ],
    }),
    blockFixture({ ...BLOCK_CENTRO, position: 1, createdAt: '2026-11-20T12:00:00.000Z' }),
  ];
}

export function facebookPageFixture(overrides: Partial<FacebookPageOption> = {}): FacebookPageOption {
  return {
    externalId: '100200300',
    name: 'Clínica Aurora',
    avatarUrl: null,
    category: 'Clínica médica',
    selected: false,
    inOtherBlock: null,
    canPublish: true,
    ...overrides,
  };
}

export function facebookPagesFixture(items: FacebookPageOption[]): FacebookPagesResponse {
  return { items, max: MAX_FACEBOOK_PAGES_PER_BLOCK };
}

/**
 * Fanpages que a conta administra: duas já escolhidas neste bloco, uma livre, uma de outro bloco (RN-02) e
 * uma em que a conta não pode publicar.
 */
export function pagesFixture(): FacebookPageOption[] {
  return [
    facebookPageFixture({ selected: true }),
    facebookPageFixture({ externalId: '100200301', name: 'Aurora Estética', category: 'Estética', selected: true }),
    facebookPageFixture({ externalId: '100200302', name: 'Aurora Kids', category: null }),
    facebookPageFixture({
      externalId: '100200303',
      name: 'Loja Centro',
      category: 'Loja',
      inOtherBlock: { ...BLOCK_CENTRO },
    }),
    facebookPageFixture({ externalId: '100200304', name: 'Aurora Parceiros', category: 'Comunidade', canPublish: false }),
  ];
}
