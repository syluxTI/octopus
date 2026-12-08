import { cn, InlineAlert } from '@/design-system';
import { TIKTOK_DRAFT_LIMIT_NOTICE, TIKTOK_DRAFT_NOTICE, TIKTOK_DRAFT_TITLE, tiktokOverLimitNote } from '../publish-model';

export interface TiktokDraftNoticeProps {
  /** Vídeos do lote: cada um vira um rascunho em cada conta do TikTok marcada. */
  videoCount: number;
  /** Em caixa de aviso (passo dos perfis) ou como nota curta (resumo antes de publicar). */
  boxed?: boolean;
  className?: string;
}

/**
 * Aviso do TikTok como rascunho (decisão D15): o vídeo chega na caixa de entrada da conta e a pessoa conclui o post
 * no aplicativo, onde escolhe quem vê. Inclui o limite de rascunhos pendentes por conta (valor do contrato).
 */
export function TiktokDraftNotice({ videoCount, boxed = false, className }: TiktokDraftNoticeProps) {
  const overLimit = tiktokOverLimitNote(videoCount);
  const lines = (
    <>
      <p>{TIKTOK_DRAFT_NOTICE}</p>
      {TIKTOK_DRAFT_LIMIT_NOTICE ? <p>{TIKTOK_DRAFT_LIMIT_NOTICE}</p> : null}
      {overLimit ? <p className="font-medium">{overLimit}</p> : null}
    </>
  );
  if (boxed) {
    return (
      <InlineAlert tone="info" title={TIKTOK_DRAFT_TITLE} className={className}>
        <div data-part="tiktok-draft" className="flex flex-col gap-1">
          {lines}
        </div>
      </InlineAlert>
    );
  }
  return (
    <div data-part="tiktok-draft" className={cn('micro-meta flex flex-col gap-1 text-fg-muted', className)}>
      {lines}
    </div>
  );
}
