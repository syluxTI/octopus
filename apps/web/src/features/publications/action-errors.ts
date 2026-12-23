import {
  connectionExpiredMetaSchema,
  NETWORK_LABELS,
  type Network,
  type PublicationDetail,
  type PublicationTarget,
} from '@octopus/shared';
import { pluralize } from '@/design-system';
import { errorMessage, isApiError } from '@/lib/api';

/** O que dizer quando a API recusa reenviar ou cancelar (a tela decide pelo `code`, nunca pelo texto). */

export type PublicationAction = 'retry-failed' | 'retry-target' | 'cancel';

/** Perfil que precisa ser reconectado antes de reenviar. */
export interface ExpiredProfile {
  id: string;
  /** "Loja Centro (Facebook · bloco Loja Centro)". */
  label: string;
  /** Motivo informado pela API, em pt-BR. */
  reason: string;
}

export interface ActionNotice {
  /** alert = pendência que pede ação do usuário; info = a tela só estava desatualizada. */
  tone: 'alert' | 'info';
  title: string;
  message: string;
  /** Perfis a reconectar (CONNECTION_EXPIRED com `meta` no formato do contrato). */
  profiles: ExpiredProfile[];
  /** Mostra o atalho para a aba Conexões. */
  reconnect: boolean;
}

const REFRESHED = 'A lista já mostra a situação atual.';

const FAILED_TITLE: Record<PublicationAction, string> = {
  'retry-failed': 'Não foi possível reenviar as falhas',
  'retry-target': 'Não foi possível reenviar a entrega',
  cancel: 'Não foi possível cancelar',
};

const describeProfile = (name: string, network: Network, blockName: string | null | undefined): string =>
  `${name} (${[NETWORK_LABELS[network], blockName ? `bloco ${blockName}` : null].filter(Boolean).join(' · ')})`;

/**
 * Perfis de `meta.profiles` do erro CONNECTION_EXPIRED (`connectionExpiredMetaSchema`). O bloco não vem no
 * erro: sai das entregas que a tela já tem. Fora do formato do contrato, não há lista: fica só a mensagem.
 */
export function expiredProfilesOf(
  meta: Record<string, unknown> | undefined,
  targets: readonly PublicationTarget[],
): ExpiredProfile[] {
  const parsed = connectionExpiredMetaSchema.safeParse(meta);
  if (!parsed.success) return [];
  const blockNames = new Map(targets.map((target) => [target.profile.id, target.profile.blockName]));
  return uniqueProfiles(
    parsed.data.profiles.map((profile) => ({
      id: profile.id,
      label: describeProfile(profile.name, profile.network, blockNames.get(profile.id)),
      reason: profile.reason,
    })),
  );
}

function uniqueProfiles(profiles: ExpiredProfile[]): ExpiredProfile[] {
  return [...new Map(profiles.map((profile) => [profile.id, profile])).values()];
}

/** Aviso para a recusa de uma ação. `targets` = entregas da publicação envolvida (para achar o bloco do perfil). */
export function describeActionError(
  error: unknown,
  action: PublicationAction,
  targets: readonly PublicationTarget[],
): ActionNotice {
  const code = isApiError(error) ? error.code : null;
  if (code === 'NOTHING_TO_RETRY') {
    return {
      tone: 'info',
      title: 'Nada para reenviar',
      message: `${action === 'retry-target' ? 'Esta entrega não está mais com erro.' : 'Não há mais entregas com erro aqui.'} ${REFRESHED}`,
      profiles: [],
      reconnect: false,
    };
  }
  if (code === 'PUBLICATION_INVALID_STATE') {
    return {
      tone: 'info',
      title: action === 'cancel' ? 'Não há mais o que cancelar' : 'A situação mudou',
      message: `${errorMessage(error)} ${REFRESHED}`,
      profiles: [],
      reconnect: false,
    };
  }
  if (code === 'CONNECTION_EXPIRED') {
    return {
      tone: 'alert',
      title: 'Reconecte antes de reenviar',
      message: errorMessage(error),
      profiles: expiredProfilesOf(isApiError(error) ? error.meta : undefined, targets),
      reconnect: true,
    };
  }
  return {
    tone: 'alert',
    title: FAILED_TITLE[action],
    message: errorMessage(error),
    profiles: [],
    reconnect: false,
  };
}

/**
 * Um aviso só para o "Reenviar falhas" do lote, que faz um pedido por publicação. Conexão expirada vem primeiro
 * (é o que pede ação), depois as outras falhas; "nada para reenviar" só aparece se nenhuma entrega voltou.
 */
export function describeRetryRefusals(
  refused: readonly { publication: PublicationDetail; error: unknown }[],
  requeued: number,
): ActionNotice | null {
  const notices = refused.map(({ publication, error }) =>
    describeActionError(error, 'retry-failed', publication.targets),
  );
  const expired = notices.filter((notice) => notice.reconnect);
  const [firstExpired] = expired;
  if (firstExpired) {
    return { ...firstExpired, profiles: uniqueProfiles(expired.flatMap((notice) => notice.profiles)) };
  }
  const failures = notices.filter((notice) => notice.tone === 'alert');
  const [firstFailure] = failures;
  if (firstFailure) {
    return refused.length === 1
      ? firstFailure
      : {
          ...firstFailure,
          title: `Não foi possível reenviar as falhas de ${pluralize(failures.length, 'vídeo', 'vídeos')}`,
        };
  }
  return requeued > 0 ? null : (notices[0] ?? null);
}
