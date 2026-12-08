import { Switch as SwitchPrimitive } from 'radix-ui';
import { useId, type ReactNode } from 'react';
import { cn } from '../utils/cn';

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Rótulo visível (também aciona o interruptor). Sem ele, informe aria-label. */
  label?: ReactNode;
  description?: ReactNode;
  id?: string;
  disabled?: boolean;
  'aria-label'?: string;
  className?: string;
}

/** Interruptor liga/desliga (role="switch"): ligado em preto sólido. */
export function Switch({
  checked,
  onCheckedChange,
  label,
  description,
  id,
  disabled = false,
  'aria-label': ariaLabel,
  className,
}: SwitchProps) {
  const generated = useId();
  const controlId = id ?? generated;
  const descriptionId = description ? `${controlId}-description` : undefined;
  return (
    <div className={cn('flex min-h-10 items-center justify-between gap-4', className)}>
      {label ? (
        <div className="min-w-0 py-1">
          <label htmlFor={controlId} className="body-text block text-fg">
            {label}
          </label>
          {description ? (
            <p id={descriptionId} className="micro-meta mt-0.5 text-fg-muted">
              {description}
            </p>
          ) : null}
        </div>
      ) : null}
      <SwitchPrimitive.Root
        id={controlId}
        checked={checked}
        disabled={disabled}
        aria-label={label ? undefined : ariaLabel}
        aria-describedby={descriptionId}
        onCheckedChange={onCheckedChange}
        className="touch-target relative h-6 w-11 shrink-0 rounded-pill border border-line-field bg-field transition-colors duration-(--duration-base) ease-standard disabled:cursor-not-allowed disabled:opacity-45 data-[state=checked]:border-transparent data-[state=checked]:bg-action"
      >
        <SwitchPrimitive.Thumb className="block size-4 translate-x-[3px] rounded-pill bg-fg-secondary transition-transform duration-(--duration-base) ease-standard data-[state=checked]:translate-x-[23px] data-[state=checked]:bg-on-action" />
      </SwitchPrimitive.Root>
    </div>
  );
}
