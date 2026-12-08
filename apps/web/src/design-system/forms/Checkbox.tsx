import { Check } from 'lucide-react';
import { Checkbox as CheckboxPrimitive } from 'radix-ui';
import { useId, type ReactNode } from 'react';
import { cn } from '../utils/cn';

export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Rótulo visível (também aciona a caixa). Sem ele, informe aria-label. */
  label?: ReactNode;
  /** Texto auxiliar sob o rótulo. */
  description?: ReactNode;
  id?: string;
  disabled?: boolean;
  'aria-label'?: string;
  className?: string;
}

/** Caixa de seleção. A área de toque inclui o rótulo. */
export function Checkbox({
  checked,
  onCheckedChange,
  label,
  description,
  id,
  disabled = false,
  'aria-label': ariaLabel,
  className,
}: CheckboxProps) {
  const generated = useId();
  const controlId = id ?? generated;
  const descriptionId = description ? `${controlId}-description` : undefined;
  return (
    <div className={cn('flex min-h-10 items-start gap-3', className)}>
      <CheckboxPrimitive.Root
        id={controlId}
        checked={checked}
        disabled={disabled}
        aria-label={label ? undefined : ariaLabel}
        aria-describedby={descriptionId}
        onCheckedChange={(state) => onCheckedChange(state === true)}
        className="touch-target mt-2 grid size-5 shrink-0 place-items-center rounded-tick border border-line-field bg-field text-on-action transition-colors duration-(--duration-fast) hover:border-fg disabled:cursor-not-allowed disabled:opacity-45 data-[state=checked]:border-transparent data-[state=checked]:bg-action"
      >
        <CheckboxPrimitive.Indicator>
          <Check aria-hidden="true" className="size-3.5 stroke-[2.5]" />
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      {label ? (
        <div className="min-w-0 py-2">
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
    </div>
  );
}
