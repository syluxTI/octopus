import { X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useRef, type ReactNode } from 'react';
import { IconButton } from '../actions/IconButton';
import { cn } from '../utils/cn';

export interface DetailPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** Linha sob o título (situação, data...). */
  description?: ReactNode;
  children: ReactNode;
  /** Rodapé fixo com as ações (botões). */
  footer?: ReactNode;
  /** Nome do botão de fechar (padrão "Fechar"). */
  closeLabel?: string;
  className?: string;
}

/**
 * Painel de detalhe (Radix Dialog) para conteúdo extenso — prévia, textos e listas — sem sair da tela.
 * Computador: coluna larga na lateral direita; celular: tela cheia, com o cabeçalho e o rodapé sempre à vista.
 * Para formulários curtos, use o <SidePanel>.
 */
export function DetailPanel({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  closeLabel = 'Fechar',
  className,
}: DetailPanelProps) {
  // Controlado por `open` (sem Trigger do Radix): guardamos quem tinha o foco ao abrir para devolvê-lo ao fechar.
  const opener = useRef<HTMLElement | null>(null);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-(--z-overlay) bg-overlay data-[state=open]:animate-fade-in" />
        <DialogPrimitive.Content
          data-surface="card"
          data-panel="detail"
          onOpenAutoFocus={() => {
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(event) => {
            const target = opener.current;
            opener.current = null;
            if (!target || !target.isConnected || target === document.body) return;
            event.preventDefault();
            target.focus();
          }}
          {...(description ? {} : { 'aria-describedby': undefined })}
          className={cn(
            'fixed inset-0 z-(--z-modal) flex flex-col bg-card shadow-float outline-none',
            'data-[state=open]:animate-slide-in-up md:inset-y-3 md:left-auto md:right-3 md:w-[min(44rem,calc(100vw-1.5rem))]',
            'md:rounded-card md:data-[state=open]:animate-slide-in-right',
            className,
          )}
        >
          <div className="flex items-start justify-between gap-3 border-b border-line px-card pb-4 pt-card">
            <div className="min-w-0">
              <DialogPrimitive.Title className="section-title break-words text-fg">{title}</DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description asChild>
                  <div className="body-text mt-1.5 text-fg-muted">{description}</div>
                </DialogPrimitive.Description>
              ) : null}
            </div>
            <DialogPrimitive.Close asChild>
              <IconButton label={closeLabel} icon={<X />} variant="ghost" className="-mr-2 -mt-2" />
            </DialogPrimitive.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-card py-5">{children}</div>
          {footer ? (
            <div className="flex flex-wrap justify-end gap-2 border-t border-line px-card py-4">{footer}</div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
