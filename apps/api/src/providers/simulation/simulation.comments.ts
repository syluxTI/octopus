import { type CommentNetwork, NETWORK_LABELS } from '@octopus/shared';
import type {
  CommentsAdapter,
  CommentsPage,
  ListCommentsInput,
  NetworkComment,
  ReplyCommentInput,
} from '../comments/comment.types.js';
import { type Clock, systemClock } from '../oauth/oauth-common.js';
import { type ProfileCredentials, ProviderError } from '../provider.types.js';
import { parseSimulationToken, simulationHash, throwSimulatedFailure } from './simulation.codec.js';

/**
 * SIMULAÇÃO DOS COMENTÁRIOS — imita a leitura e a resposta de comentários quando `PROVIDERS_SIMULATION=true`
 * (recusada em produção). Nada sai para a internet e nada é sorteado.
 *
 * LER: cada post tem de 2 a 5 comentários de primeiro nível, sempre os mesmos (saem do identificador do post):
 * mesmo id, autor, texto e data a cada leitura — coletar duas vezes não cria nada novo. As datas ficam nas
 * primeiras 48 horas depois de uma data fixa derivada do post. Vêm em páginas de `SIMULATION_COMMENTS_PAGE_SIZE`,
 * dos mais recentes para os mais antigos, com cursor.
 * RESPONDER: devolve um identificador derivado do comentário e do texto — repetir a mesma resposta devolve o
 * mesmo identificador (como a simulação não guarda estado, `findReply` nunca encontra nada).
 *
 * PROVOCAR FALHAS, mesma convenção das outras simulações (`simulation.codec.ts`): identificador da conta ou do
 * perfil contendo `falha-comentarios-<tipo>` faz a leitura falhar; `falha-resposta-<tipo>` faz a resposta falhar.
 * Monte com `simulationFailureMarker('comentarios', 'AUTH')`.
 */
export const SIMULATION_COMMENTS_OPERATION = 'comentarios';
export const SIMULATION_REPLY_OPERATION = 'resposta';
export const SIMULATION_COMMENTS_PAGE_SIZE = 3;

const HOUR_MS = 3_600_000;
const EPOCH_MS = Date.UTC(2026, 0, 1);

const AUTHORS = [
  'Ana Souza',
  'Bruno Lima',
  'Carla Mendes',
  'Diego Rocha',
  'Elisa Prado',
  'Fábio Nunes',
  'Gabi Torres',
  'Heitor Alves',
] as const;

const TEXTS = [
  'Amei esse vídeo! Tem mais conteúdo assim?',
  'Qual é o horário de atendimento de vocês?',
  'Muito bom, parabéns pelo trabalho!',
  'Onde encontro mais informações sobre isso?',
  'Vocês entregam para todo o Brasil?',
  'Não entendi a parte final, pode explicar melhor?',
  'Que ideia ótima, vou testar hoje mesmo.',
  'Faz um vídeo mostrando os bastidores!',
  'Chegou certinho aqui, obrigado!',
  'Tem como parcelar?',
] as const;

/** Comentários de um post simulado, dos mais recentes para os mais antigos. Função pura; exportada para os testes. */
export function simulatedComments(network: CommentNetwork, postExternalId: string): NetworkComment[] {
  const hash = simulationHash(`comentarios:${network}:${postExternalId}`);
  const count = 2 + (hash.readUInt8(0) % 4);
  const base = EPOCH_MS + (hash.readUInt32BE(1) % (300 * 24)) * HOUR_MS;
  const comments: NetworkComment[] = [];
  for (let index = 0; index < count; index += 1) {
    const item = simulationHash(`comentarios:${network}:${postExternalId}:${index}`);
    const key = item.toString('hex').slice(0, 16);
    comments.push({
      externalId: `sim-comentario-${key}`,
      authorName: AUTHORS[item.readUInt8(8) % AUTHORS.length] as string,
      authorExternalId: `sim-autor-${item.toString('hex').slice(16, 28)}`,
      authorAvatarUrl: null,
      text: TEXTS[item.readUInt8(9) % TEXTS.length] as string,
      postedAt: new Date(base + (item.readUInt16BE(10) % (48 * 60)) * 60_000),
    });
  }
  return comments.sort((left, right) => right.postedAt.getTime() - left.postedAt.getTime());
}

/** Identificador da resposta simulada a um comentário (o mesmo para o mesmo texto). */
export function simulatedReplyId(commentExternalId: string, text: string): string {
  return `sim-resposta-${simulationHash(`resposta:${commentExternalId}:${text}`).toString('hex').slice(0, 16)}`;
}

export class SimulationCommentsAdapter implements CommentsAdapter {
  private readonly label: string;

  constructor(
    readonly network: CommentNetwork,
    private readonly now: Clock = systemClock,
  ) {
    this.label = NETWORK_LABELS[network];
  }

  listComments(input: ListCommentsInput): Promise<CommentsPage> {
    return this.attempt(() => {
      this.assertCredentials(input.credentials, SIMULATION_COMMENTS_OPERATION);
      const all = simulatedComments(this.network, input.postExternalId);
      const start = Math.max(0, Number.parseInt(input.cursor ?? '0', 10) || 0);
      const comments = all.slice(start, start + SIMULATION_COMMENTS_PAGE_SIZE);
      const next = start + SIMULATION_COMMENTS_PAGE_SIZE;
      return { comments, received: comments.length, nextCursor: next < all.length ? String(next) : null };
    });
  }

  replyToComment(input: ReplyCommentInput): Promise<{ externalId: string }> {
    return this.attempt(() => {
      this.assertCredentials(input.credentials, SIMULATION_REPLY_OPERATION);
      if (input.text.trim() === '') {
        throw new ProviderError('CONTENT', `O ${this.label} recusou a resposta: o texto está vazio.`, {
          code: 'simulated_empty_reply',
        });
      }
      return { externalId: simulatedReplyId(input.commentExternalId, input.text) };
    });
  }

  findReply(input: ReplyCommentInput): Promise<{ externalId: string } | null> {
    return this.attempt(() => {
      this.assertCredentials(input.credentials, SIMULATION_REPLY_OPERATION);
      return null;
    });
  }

  /** Como uma rede de verdade, a falha chega como promessa rejeitada. */
  private attempt<T>(run: () => T): Promise<T> {
    try {
      return Promise.resolve(run());
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** Token da simulação de outra rede ou vencido → AUTH; marcador `falha-<operação>-<tipo>` → a falha. */
  private assertCredentials(credentials: ProfileCredentials, operation: string): void {
    const token = parseSimulationToken(credentials.accessToken);
    if (token) {
      const expectedKind = this.network === 'FACEBOOK' ? 'pt' : 'at';
      if (token.network !== this.network || token.kind !== expectedKind) {
        throw new ProviderError('AUTH', `O acesso simulado ao ${this.label} é inválido.`, {
          code: 'simulated_invalid_token',
        });
      }
      if (token.expiresAt !== null && token.expiresAt.getTime() <= this.now().getTime()) {
        throw new ProviderError(
          'AUTH',
          `O acesso simulado ao ${this.label} expirou. Conecte a conta novamente.`,
          { code: 'simulated_token_expired' },
        );
      }
    }
    for (const id of [credentials.profileExternalId, credentials.accountExternalId, token?.accountId]) {
      if (id) throwSimulatedFailure(this.network, id, operation);
    }
  }
}
