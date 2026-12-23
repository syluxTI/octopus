import {
  appDay,
  DESTINATION_FORMAT_LABELS,
  DESTINATION_LABELS,
  type Block,
  type Connection,
  type ConnectionStatus,
  type Destination,
  type Network,
  type Profile,
} from '@octopus/shared';
import { formatDate } from '@/design-system';

/** Regras de apresentação da aba Conexões que não dependem de componente (fáceis de testar). */

/** id do cartão do bloco na página (para levar o bloco à vista no retorno do login). */
export function blockDomId(blockId: string): string {
  return `bloco-${blockId}`;
}

export function connectionOf(block: Block, network: Network): Connection | undefined {
  return block.connections.find((connection) => connection.network === network);
}

/** EXPIRED e ERROR são pendências reais (RF-20): só elas recebem o alerta laranja. */
export function needsAttention(status: ConnectionStatus): boolean {
  return status !== 'ACTIVE';
}

/** Motivo padrão quando a API não informa `statusReason`. */
export function statusReasonOf(status: ConnectionStatus, reason: string | null): string {
  if (reason?.trim()) return reason.trim();
  return status === 'EXPIRED'
    ? 'O acesso a esta conta expirou. Reconecte para voltar a publicar.'
    : 'A rede recusou o acesso a esta conta. Verifique de novo ou reconecte.';
}

/**
 * Perfis que aparecem na linha da rede: os que têm conta conectada por trás. Perfis desligados do bloco
 * (`connected: false`) existem só para o histórico e não entram aqui.
 */
export function visibleProfiles(connection: Connection): Profile[] {
  return connection.profiles.filter((profile) => profile.connected);
}

/** "@usuario" (sem repetir o @ quando a rede já o envia) ou null. */
export function handleOf(username: string | null): string | null {
  const clean = username?.trim();
  if (!clean) return null;
  return clean.startsWith('@') ? clean : `@${clean}`;
}

/** Endereço público do perfil, só quando é http(s): nunca vira link um endereço de outro esquema. */
export function safeExternalUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** "Instagram · Reels", "YouTube · Vídeo", "YouTube Shorts" (o formato não se repete quando já está no nome). */
export function destinationText(destination: Destination): string {
  const label = DESTINATION_LABELS[destination];
  const format = DESTINATION_FORMAT_LABELS[destination];
  return label.includes(format) ? label : `${label} · ${format}`;
}

// ── Prazo para reconectar (`reconnectBy`) ────────────────────────────────────
/** A partir de quantos dias o prazo vira aviso. */
export const RECONNECT_SOON_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Dias de calendário (Brasília) de `now` até `instant`; negativo quando já passou. */
export function calendarDaysUntil(instant: string | number | Date, now: string | number | Date): number {
  const startOf = (value: string | number | Date) => Date.parse(`${appDay(value)}T00:00:00Z`);
  return Math.round((startOf(instant) - startOf(now)) / DAY_MS);
}

export interface ReconnectDeadline {
  text: string;
  /** true quando falta pouco (ou o prazo já passou): a tela mostra como aviso. */
  soon: boolean;
}

/** "Reconectar até 15/01/2027", sempre na data de Brasília, com aviso quando faltar pouco. */
export function reconnectDeadline(reconnectBy: string, now: string | number | Date): ReconnectDeadline {
  const date = formatDate(reconnectBy);
  const days = calendarDaysUntil(reconnectBy, now);
  if (days < 0) return { text: `O prazo para reconectar venceu em ${date}`, soon: true };
  if (days === 0) return { text: `Reconectar até hoje (${date})`, soon: true };
  if (days === 1) return { text: `Reconectar até amanhã (${date})`, soon: true };
  if (days <= RECONNECT_SOON_DAYS) return { text: `Reconectar até ${date} · faltam ${days} dias`, soon: true };
  return { text: `Reconectar até ${date}`, soon: false };
}
