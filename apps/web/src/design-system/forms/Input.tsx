import { Eye, EyeOff, Search } from 'lucide-react';
import { forwardRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from '../utils/cn';
import { FIELD_BASE, useFieldControl } from './field-context';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Ícone à esquerda, dentro do campo. */
  leftIcon?: ReactNode;
  /** Elemento à direita, dentro do campo (ex.: botão de mostrar senha). */
  rightSlot?: ReactNode;
}

/** Campo de texto de uma linha (pílula de 44px). Dentro de um <Field> já vem ligado ao rótulo e ao erro. */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { leftIcon, rightSlot, className, type, ...rest },
  ref,
) {
  const field = useFieldControl();
  const input = (
    <input
      ref={ref}
      type={type ?? 'text'}
      {...field}
      {...rest}
      className={cn(
        FIELD_BASE,
        'h-field rounded-pill px-4',
        leftIcon ? 'pl-11' : null,
        rightSlot ? 'pr-12' : null,
        leftIcon || rightSlot ? null : className,
      )}
    />
  );
  if (!leftIcon && !rightSlot) return input;
  return (
    <div className={cn('relative min-w-0', className)}>
      {leftIcon ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-4 grid place-items-center text-fg-secondary [&_svg]:size-4 [&_svg]:stroke-[1.5]"
        >
          {leftIcon}
        </span>
      ) : null}
      {input}
      {rightSlot ? <span className="absolute inset-y-0 right-1 grid place-items-center">{rightSlot}</span> : null}
    </div>
  );
});

export type PasswordInputProps = Omit<InputProps, 'type' | 'rightSlot'>;

/** Campo de senha com botão para mostrar/ocultar o que foi digitado. */
export const PasswordInput = forwardRef<HTMLInputElement, PasswordInputProps>(function PasswordInput(props, ref) {
  const [visible, setVisible] = useState(false);
  return (
    <Input
      ref={ref}
      {...props}
      type={visible ? 'text' : 'password'}
      rightSlot={
        <button
          type="button"
          aria-label={visible ? 'Ocultar senha' : 'Mostrar senha'}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
          className="touch-target inline-grid size-circle place-items-center rounded-pill text-fg-secondary transition-colors duration-(--duration-fast) hover:bg-hover hover:text-fg"
        >
          {visible ? (
            <EyeOff aria-hidden="true" className="size-4 stroke-[1.5]" />
          ) : (
            <Eye aria-hidden="true" className="size-4 stroke-[1.5]" />
          )}
        </button>
      }
    />
  );
});

export type SearchInputProps = Omit<InputProps, 'type' | 'leftIcon'>;

/** Campo de busca (type="search") com lupa. Sem <Field>, informe aria-label. */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(props, ref) {
  return <Input ref={ref} {...props} type="search" leftIcon={<Search />} />;
});
