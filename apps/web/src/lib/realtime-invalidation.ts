import type { RealtimeEventType } from '@octopus/shared';
import type { QueryClient } from '@tanstack/react-query';
import { QUERY_DOMAINS, type QueryDomain } from './query-keys';

/**
 * Consultas refeitas por cada evento do tempo real. O 1º elemento da chave de consulta é o domínio
 * (lib/query-keys.ts): quem usa as raízes de lá é atualizado sozinho.
 */
export const REALTIME_INVALIDATIONS: Record<RealtimeEventType, readonly QueryDomain[]> = {
  // Uma entrega mudou de situação: acompanhamento da publicação e Biblioteca.
  'target.updated': ['publications'],
  // Situação geral ou contadores da publicação: listas, detalhe e o cartão de publicações do Dashboard.
  'publication.updated': ['publications', 'dashboard'],
  // Conectou, expirou, reconectou ou foi removida: blocos, conexões e os perfis disponíveis em Publicar.
  'connection.updated': ['blocks', 'connections', 'profiles'],
  // Vídeo terminou de processar (miniatura pronta, recusado ou falhou).
  'media.updated': ['media', 'publications'],
  // Métricas novas: o Dashboard recarrega.
  'metrics.updated': ['dashboard'],
  // Comentário coletado, sugerido, respondido, ignorado ou com erro: a aba Comentários e o selo do menu.
  'comment.updated': ['comments'],
};

/** Domínios que o tempo real nunca derruba: sessão e configuração têm o próprio ciclo. */
const KEPT_ON_RECONNECT: readonly string[] = [QUERY_DOMAINS.session, QUERY_DOMAINS.config];

/**
 * Janela em que eventos repetidos do mesmo domínio viram UMA releitura. Um lote grande dispara dezenas de
 * eventos por segundo: sem isso, cada evento cancelaria a leitura em andamento e começaria outra, e a tela
 * ficaria sem dados novos até a rajada acabar.
 */
export const INVALIDATION_WINDOW_MS = 300;

interface DomainSchedule {
  /** Domínios dentro da janela (já houve releitura há pouco), com o temporizador que a encerra. */
  cooling: Map<QueryDomain, ReturnType<typeof setTimeout>>;
  /** Domínios que receberam evento durante a janela: ganham uma releitura quando ela terminar. */
  dirty: Set<QueryDomain>;
}
const schedules = new WeakMap<QueryClient, DomainSchedule>();

function scheduleOf(client: QueryClient): DomainSchedule {
  let schedule = schedules.get(client);
  if (!schedule) {
    schedule = { cooling: new Map(), dirty: new Set() };
    schedules.set(client, schedule);
  }
  return schedule;
}

const ofDomain = (domain: QueryDomain) => (query: { queryKey: readonly unknown[] }) => query.queryKey[0] === domain;

function openWindow(client: QueryClient, domain: QueryDomain): void {
  const schedule = scheduleOf(client);
  schedule.cooling.set(
    domain,
    setTimeout(() => {
      schedule.cooling.delete(domain);
      if (!schedule.dirty.has(domain)) return;
      // Ainda lendo: espera a leitura terminar em vez de cancelá-la; a releitura final fica para a próxima janela.
      if (client.isFetching({ predicate: ofDomain(domain) }) > 0) {
        openWindow(client, domain);
        return;
      }
      schedule.dirty.delete(domain);
      refetchDomain(client, domain);
    }, INVALIDATION_WINDOW_MS),
  );
}

function refetchDomain(client: QueryClient, domain: QueryDomain): void {
  void client.invalidateQueries({ predicate: ofDomain(domain) });
  openWindow(client, domain);
}

/**
 * Refaz as consultas dos domínios. O primeiro evento refaz na hora; os que chegam nos próximos
 * INVALIDATION_WINDOW_MS são juntados em uma única releitura no fim da janela (a última mudança nunca se perde).
 */
export function invalidateDomains(client: QueryClient, domains: readonly QueryDomain[]): void {
  const schedule = scheduleOf(client);
  for (const domain of new Set(domains)) {
    if (schedule.cooling.has(domain)) schedule.dirty.add(domain);
    else refetchDomain(client, domain);
  }
}

/** Ao reconectar: tudo pode ter mudado enquanto a conexão esteve fora (os eventos não são reenviados). */
export function invalidateAllAfterReconnect(client: QueryClient): void {
  // Tudo será refeito agora: o que estava agendado pelas janelas deixa de ser necessário.
  const schedule = schedules.get(client);
  if (schedule) {
    for (const timer of schedule.cooling.values()) clearTimeout(timer);
    schedule.cooling.clear();
    schedule.dirty.clear();
  }
  void client.invalidateQueries({ predicate: (query) => !KEPT_ON_RECONNECT.includes(String(query.queryKey[0])) });
}
