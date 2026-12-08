import { CircleAlert, Info } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../utils/cn';

export interface InlineAlertProps {
  /** alert = erro ou pendência (laranja, anunciado na hora); info = aviso neutro. */
  tone?: 'alert' | 'info';
  title?: string;
  children: ReactNode;
  className?: string;
}

/** Aviso dentro do fluxo da página (erro de formulário, informação de contexto). */
export function InlineAlert({ tone = 'alert', title, children, className }: InlineAlertProps) {
  const Icon = tone === 'alert' ? CircleAlert : Info;
  return (
    <div
      role={tone === 'alert' ? 'alert' : 'status'}
      data-tone={tone}
      className={cn(
        'body-text flex items-start gap-3 rounded-inner px-4 py-3',
        tone === 'alert' ? 'bg-alert-soft text-alert-ink' : 'border border-line bg-canvas text-ink',
        className,
      )}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 stroke-[1.75]" />
      <div className="min-w-0">
        {title ? <p className="card-label font-semibold">{title}</p> : null}
        <div>{children}</div>
      </div>
    </div>
  );
}
