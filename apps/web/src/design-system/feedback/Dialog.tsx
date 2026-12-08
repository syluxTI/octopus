import { X } from 'lucide-react';
import { AlertDialog, Dialog as DialogPrimitive } from 'radix-ui';
import { useRef, type ReactNode } from 'react';
import { Button } from '../actions/Button';
import { IconButton } from '../actions/IconButton';
import { cn } from '../utils/cn';

/**
 * Devolve o foco a quem abriu. Estes diálogos são controlados por `open` (sem Trigger do Radix), então o
 * Radix não sabe para onde voltar: guardamos o elemento focado na abertura e o focamos de novo ao fechar.
 */
function useReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    },
    onCloseAutoFocus: (event: Event) => {
      const target = opener.current;
      opener.current = null;
      if (!target || !target.isConnected || target === document.body) return;
      event.preventDefault();
      target.focus();
    },
  };
}

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** Rodapé com as ações (botões). */
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}

const SIZES = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl' } as const;

/** Diálogo modal centralizado (Radix): foco preso, Esc fecha, o foco volta a quem abriu. */
export function Dialog({ open, onOpenChange, title, description, children, footer, size = 'md' }: DialogProps) {
  const returnFocus = useReturnFocus();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-(--z-overlay) bg-overlay data-[state=open]:animate-fade-in" />
        <div className="pointer-events-none fixed inset-0 z-(--z-modal) grid place-items-center p-4">
          <DialogPrimitive.Content
            data-surface="card"
            {...returnFocus}
            {...(description ? {} : { 'aria-describedby': undefined })}
            className={cn(
              'pointer-events-auto flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-card bg-card shadow-float outline-none data-[state=open]:animate-pop-in',
              SIZES[size],
            )}
          >
            <div className="flex items-start justify-between gap-3 px-card pt-card">
              <div className="min-w-0">
                <DialogPrimitive.Title className="section-title text-fg">{title}</DialogPrimitive.Title>
                {description ? (
                  <DialogPrimitive.Description className="body-text mt-1 text-fg-muted">
                    {description}
                  </DialogPrimitive.Description>
                ) : null}
              </div>
              <DialogPrimitive.Close asChild>
                <IconButton label="Fechar" icon={<X />} variant="ghost" className="-mr-2 -mt-2" />
              </DialogPrimitive.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-card py-4">{children}</div>
            {footer ? (
              <div className="flex flex-wrap justify-end gap-2 px-card pb-card">{footer}</div>
            ) : (
              <div className="h-2 shrink-0" />
            )}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export interface SidePanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Lado em que o painel abre no desktop (padrão direita). No celular sobe da base. */
  side?: 'right' | 'left';
}

/**
 * Painel lateral (Radix Dialog): formulários de criar/editar e detalhes, sem sair da tela.
 * Desktop: coluna na lateral; celular: folha que sobe da base.
 */
export function SidePanel({ open, onOpenChange, title, description, children, footer, side = 'right' }: SidePanelProps) {
  const returnFocus = useReturnFocus();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-(--z-overlay) bg-overlay data-[state=open]:animate-fade-in" />
        <DialogPrimitive.Content
          data-surface="card"
          data-side={side}
          {...returnFocus}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={cn(
            'fixed inset-x-0 bottom-0 z-(--z-modal) flex max-h-[92dvh] flex-col rounded-t-card bg-card shadow-float outline-none',
            'data-[state=open]:animate-slide-in-up md:inset-y-3 md:max-h-none md:w-[28rem] md:rounded-card',
            side === 'right'
              ? 'md:left-auto md:right-3 md:data-[state=open]:animate-slide-in-right'
              : 'md:left-3 md:right-auto md:data-[state=open]:animate-slide-in-left',
          )}
        >
          <div className="flex items-start justify-between gap-3 px-card pt-card">
            <div className="min-w-0">
              <DialogPrimitive.Title className="section-title text-fg">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="body-text mt-1 text-fg-muted">
                  {description}
                </DialogPrimitive.Description>
              ) : null}
            </div>
            <DialogPrimitive.Close asChild>
              <IconButton label="Fechar" icon={<X />} variant="ghost" className="-mr-2 -mt-2" />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-card py-4">{children}</div>
          {footer ? <div className="flex flex-wrap justify-end gap-2 px-card pb-card pt-2">{footer}</div> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  /** danger = ação de bloquear/remover (botão em laranja escuro). */
  tone?: 'default' | 'danger';
  onConfirm: () => void;
  /** Mostra espera no botão de confirmar e impede fechar. */
  loading?: boolean;
  /** Erro da tentativa (fica dentro do diálogo). */
  error?: string | undefined;
}

/** Confirmação de ação sensível (Radix AlertDialog): o foco começa em "Cancelar" e Esc cancela. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = 'Cancelar',
  tone = 'default',
  onConfirm,
  loading = false,
  error,
}: ConfirmDialogProps) {
  const returnFocus = useReturnFocus();
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => (loading ? undefined : onOpenChange(next))}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-(--z-overlay) bg-overlay data-[state=open]:animate-fade-in" />
        <div className="pointer-events-none fixed inset-0 z-(--z-modal) grid place-items-center p-4">
          <AlertDialog.Content
            data-surface="card"
            {...returnFocus}
            className="pointer-events-auto w-full max-w-sm rounded-card bg-card p-card shadow-float outline-none data-[state=open]:animate-pop-in"
          >
            <AlertDialog.Title className="section-title text-fg">{title}</AlertDialog.Title>
            <AlertDialog.Description asChild>
              <div className="body-text mt-2 text-fg-muted">{description}</div>
            </AlertDialog.Description>
            <div aria-live="polite">
              {error ? <p className="micro-meta mt-3 font-medium text-alert-ink">{error}</p> : null}
            </div>
            <div className="mt-6 flex flex-wrap justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button variant="secondary" disabled={loading}>
                  {cancelLabel}
                </Button>
              </AlertDialog.Cancel>
              <Button variant={tone === 'danger' ? 'danger' : 'primary'} loading={loading} onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </div>
          </AlertDialog.Content>
        </div>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
