import {
  COMMENT_REPLY_MAX,
  COMMENT_STATUS_LABELS,
  DESTINATION_LABELS,
  replyCommentRequestSchema,
  type Comment,
  type CommentStatus,
} from '@octopus/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, RotateCcw, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import {
  Avatar,
  Button,
  Card,
  Field,
  formatDateTime,
  formatRelativeDateTime,
  InlineAlert,
  NetworkBadge,
  notify,
  ProgressBar,
  StatusPill,
  Textarea,
  type StatusTone,
} from '@/design-system';
import { queryKeys } from '@/lib/query-keys';
import { describeCommentError, type CommentErrorView } from '../comment-errors';
import { useCommentAction, type CommentAction } from '../queries';

/**
 * Tom da pílula por situação. Economia cromática: só FAILED usa o laranja de alerta (a rede recusou a resposta).
 * SUGGESTED usa "handoff": o sistema fez a parte dele e falta a pessoa aprovar.
 */
const COMMENT_STATUS_TONE: Record<CommentStatus, StatusTone> = {
  NEW: 'neutral',
  SUGGESTED: 'handoff',
  SENDING: 'progress',
  REPLIED: 'success',
  IGNORED: 'muted',
  BLOCKED: 'warning',
  FAILED: 'alert',
};

/** Situações em que a pessoa pode escrever e aprovar a resposta (contrato: NEW, SUGGESTED, BLOCKED ou FAILED). */
const CAN_REPLY: readonly CommentStatus[] = ['NEW', 'SUGGESTED', 'BLOCKED', 'FAILED'];
/** Situações que voltam para a caixa de pendentes. */
const CAN_RESTORE: readonly CommentStatus[] = ['IGNORED', 'BLOCKED', 'FAILED'];
/** Situações em que a IA pode sugerir (comentário bloqueado não vai para a IA). */
const CAN_SUGGEST: readonly CommentStatus[] = ['NEW', 'SUGGESTED', 'FAILED'];
const CAN_IGNORE: readonly CommentStatus[] = ['NEW', 'SUGGESTED', 'FAILED'];

/** Texto com que a caixa de resposta abre: o que foi aprovado e falhou, ou a sugestão da IA. */
const baseTextOf = (comment: Comment): string =>
  (comment.status === 'FAILED' ? comment.replyText : null) ?? comment.suggestion ?? '';

export interface CommentCardProps {
  comment: Comment;
  /** Há chave da IA (GET /config → aiEnabled): sem ela o botão de sugestão não aparece. */
  aiEnabled: boolean;
  /** Momento da leitura da lista: referência de "hoje" e "ontem". */
  now: number;
}

/**
 * Um comentário coletado: de quem, em qual perfil e publicação, a situação e o que dá para fazer. O texto que
 * estiver na caixa é o texto aprovado: "Aprovar e responder" envia exatamente ele para a rede.
 */
export function CommentCard({ comment, aiEnabled, now }: CommentCardProps) {
  const client = useQueryClient();
  const action = useCommentAction(comment.id);
  const [failure, setFailure] = useState<CommentErrorView | null>(null);
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);

  // A caixa acompanha a sugestão enquanto a pessoa não mexeu nela; depois de editada, o que foi digitado fica.
  const base = baseTextOf(comment);
  const [text, setText] = useState(base);
  const [syncedBase, setSyncedBase] = useState(base);
  if (base !== syncedBase) {
    if (text === syncedBase) setText(base);
    setSyncedBase(base);
  }

  const { status } = comment;
  const canReply = CAN_REPLY.includes(status);
  const pendingKind = action.isPending ? action.variables?.kind : undefined;
  const busy = action.isPending;

  const run = (request: CommentAction, onDone: (saved: Comment) => void) => {
    setFailure(null);
    setFieldError(undefined);
    action.mutate(request, {
      onSuccess: onDone,
      onError: (error) => {
        const view = describeCommentError(error);
        if (view.stale) {
          // A situação já é outra: mostrar o erro dentro de um cartão que vai mudar confunde; avisa e relê.
          notify.error('Comentário atualizado', view.message);
          void client.invalidateQueries({ queryKey: queryKeys.comments.all });
          return;
        }
        if (view.aiOff) void client.invalidateQueries({ queryKey: queryKeys.config() });
        setFailure(view);
      },
    });
  };

  const approve = () => {
    const request = replyCommentRequestSchema.safeParse({ text });
    if (!request.success) {
      setFieldError(request.error.issues[0]?.message ?? 'Escreva a resposta');
      return;
    }
    run({ kind: 'reply', body: request.data }, () =>
      notify.success('Resposta aprovada', `Está sendo enviada para ${comment.profile.name}.`),
    );
  };
  const suggest = () =>
    run({ kind: 'suggest' }, (saved) => {
      // Pedido explícito: a sugestão nova substitui o que estava na caixa.
      const next = baseTextOf(saved);
      setText(next);
      setSyncedBase(next);
    });
  const ignore = () => run({ kind: 'ignore' }, () => notify.success('Comentário ignorado'));
  const restore = () => run({ kind: 'restore' }, () => notify.success('Comentário de volta aos pendentes'));

  const username = comment.profile.username ? `@${comment.profile.username.replace(/^@/, '')}` : null;

  return (
    <Card as="article" aria-label={`Comentário de ${comment.authorName}`} data-status={status} className="flex h-full flex-col gap-4">
      {/* Rede e perfil · situação */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <NetworkBadge network={comment.network} size="sm" alert={status === 'FAILED'} />
          <p className="micro-meta min-w-0 truncate text-fg-secondary">
            <span className="card-label text-fg">{comment.profile.name}</span>
            {username ? ` · ${username}` : ''} · {DESTINATION_LABELS[comment.destination]}
          </p>
        </div>
        <StatusPill tone={COMMENT_STATUS_TONE[status]}>{COMMENT_STATUS_LABELS[status]}</StatusPill>
      </div>

      {/* Autor, quando e o texto */}
      <div className="flex items-start gap-3">
        <Avatar name={comment.authorName} src={comment.authorAvatarUrl} decorative />
        <div className="min-w-0 flex-1">
          <h2 className="card-label text-fg">{comment.authorName}</h2>
          <p className="micro-meta text-fg-secondary">
            <time dateTime={comment.postedAt} title={`${formatDateTime(comment.postedAt)} (horário de Brasília)`}>
              {formatRelativeDateTime(comment.postedAt, now)}
            </time>
          </p>
          <p data-part="comment-text" className="body-text mt-2 whitespace-pre-wrap break-words text-fg">
            {comment.text}
          </p>
        </div>
      </div>

      {/* Publicação em que o comentário foi feito */}
      <div className="flex items-center gap-3 rounded-inner border border-line bg-canvas p-2.5">
        {comment.publication.thumbnailUrl ? (
          <img
            src={comment.publication.thumbnailUrl}
            alt=""
            loading="lazy"
            className="aspect-[9/16] w-9 shrink-0 rounded-tick object-cover"
          />
        ) : null}
        <p className="micro-meta min-w-0 flex-1 text-fg-muted">
          <span className="sr-only">Publicação: </span>
          <span className="line-clamp-2">{comment.publication.baseTextExcerpt || 'Publicação sem texto'}</span>
        </p>
        {comment.postPermalink ? (
          <Button asChild size="sm" variant="ghost" rightIcon={<ExternalLink />}>
            <a href={comment.postPermalink} target="_blank" rel="noreferrer noopener">
              Ver o post
            </a>
          </Button>
        ) : null}
      </div>

      {status === 'BLOCKED' ? (
        <InlineAlert tone="info" title="Sem sugestão automática">
          {comment.blockedTerm ? (
            <>
              O comentário contém o termo <strong>“{comment.blockedTerm}”</strong> da lista de bloqueio.
            </>
          ) : (
            'O comentário bateu na lista de bloqueio.'
          )}{' '}
          Se quiser responder, escreva e aprove você mesmo.
        </InlineAlert>
      ) : null}

      {status === 'FAILED' ? (
        <InlineAlert title="A rede recusou a resposta">
          {comment.errorMessage ?? 'A rede não informou o motivo.'} Você pode corrigir o texto e aprovar de novo.
        </InlineAlert>
      ) : null}

      {status === 'SENDING' ? (
        <div className="flex flex-col gap-2">
          <p className="micro-meta text-fg-secondary">Resposta aprovada, a caminho da rede</p>
          <ProgressBar value={null} label={`Enviando a resposta para ${comment.authorName}`} />
          {comment.replyText ? (
            <p data-part="reply-text" className="body-text whitespace-pre-wrap break-words text-fg">
              {comment.replyText}
            </p>
          ) : null}
        </div>
      ) : null}

      {status === 'REPLIED' ? (
        <div className="flex flex-col gap-1.5 rounded-inner bg-canvas px-4 py-3">
          <p className="micro-meta text-fg-secondary">
            Respondido
            {comment.repliedAt ? (
              <>
                {' '}
                <time dateTime={comment.repliedAt} title={`${formatDateTime(comment.repliedAt)} (horário de Brasília)`}>
                  {formatRelativeDateTime(comment.repliedAt, now)}
                </time>
              </>
            ) : null}
            {comment.repliedByName ? ` · aprovado por ${comment.repliedByName}` : ''}
          </p>
          <p data-part="reply-text" className="body-text whitespace-pre-wrap break-words text-fg">
            {comment.replyText ?? ''}
          </p>
        </div>
      ) : null}

      {status === 'IGNORED' ? (
        <p className="micro-meta text-fg-secondary">Você decidiu não responder a este comentário.</p>
      ) : null}

      {failure ? (
        <InlineAlert>
          {failure.message}
          {failure.needsReconnect ? (
            <>
              {' '}
              <Link to={PATHS.connections} className="font-semibold underline">
                Abrir Conexões
              </Link>
            </>
          ) : null}
        </InlineAlert>
      ) : null}

      {canReply ? (
        <Field
          label="Resposta"
          hint={
            comment.suggestion && status !== 'BLOCKED'
              ? 'Sugestão da IA. Edite à vontade: o que estiver aqui é o que será publicado.'
              : 'O que estiver aqui é o que será publicado.'
          }
          error={fieldError}
        >
          <Textarea
            rows={3}
            value={text}
            limit={COMMENT_REPLY_MAX}
            placeholder="Escreva a resposta"
            onChange={(event) => {
              setText(event.target.value);
              if (fieldError) setFieldError(undefined);
            }}
          />
        </Field>
      ) : null}

      {canReply || CAN_RESTORE.includes(status) ? (
        <div className="mt-auto flex flex-wrap items-center gap-2">
          {canReply ? (
            <Button variant="primary" loading={pendingKind === 'reply'} disabled={busy} onClick={approve}>
              Aprovar e responder
            </Button>
          ) : null}
          {aiEnabled && CAN_SUGGEST.includes(status) ? (
            <Button leftIcon={<Sparkles />} loading={pendingKind === 'suggest'} disabled={busy} onClick={suggest}>
              {comment.suggestion ? 'Gerar outra sugestão' : 'Gerar sugestão'}
            </Button>
          ) : null}
          {CAN_IGNORE.includes(status) ? (
            <Button variant="ghost" loading={pendingKind === 'ignore'} disabled={busy} onClick={ignore}>
              Ignorar
            </Button>
          ) : null}
          {CAN_RESTORE.includes(status) ? (
            <Button
              variant="ghost"
              leftIcon={<RotateCcw />}
              loading={pendingKind === 'restore'}
              disabled={busy}
              onClick={restore}
            >
              Voltar para pendentes
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
