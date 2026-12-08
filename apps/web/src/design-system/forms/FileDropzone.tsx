import { Upload } from 'lucide-react';
import { useId, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react';
import { Button } from '../actions/Button';
import { cn } from '../utils/cn';

export interface FileDropzoneProps {
  /** Título visível da área (ex.: "Arraste os vídeos para cá"). */
  label: string;
  /** Regras em uma linha (formatos, tamanho). */
  hint?: ReactNode;
  /** Tipos aceitos pelo seletor do sistema: MIME ("video/mp4") e/ou extensões (".mov"). Quem recebe confere de novo. */
  accept: readonly string[];
  /** Vários arquivos de uma vez (padrão) ou um só. */
  multiple?: boolean;
  /** Texto do botão que abre o seletor de arquivos. */
  buttonLabel?: string;
  /** Ícone no círculo (padrão: seta de envio). */
  icon?: ReactNode;
  /** Arquivos soltos ou escolhidos, na ordem em que vieram. */
  onFiles: (files: File[]) => void;
  /** Versão baixa, em linha: para quando já há arquivos na tela e a área vira "adicionar mais". */
  compact?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * Área para soltar arquivos ou escolhê-los pelo seletor do sistema. Arrastar é um atalho: pelo teclado o caminho
 * é o botão, que abre o mesmo seletor. Não confere tipo nem tamanho — entrega os arquivos a quem chamou.
 * Desabilitada, ignora o que for solto nela (sem deixar o navegador abrir o arquivo). Fora da área quem decide é a
 * tela: se soltar um arquivo ali não pode tirar a pessoa da página, a tela trata `dragover` e `drop` em `window`.
 */
export function FileDropzone({
  label,
  hint,
  accept,
  multiple = true,
  buttonLabel = multiple ? 'Escolher arquivos' : 'Escolher arquivo',
  icon,
  onFiles,
  compact = false,
  disabled = false,
  className,
}: FileDropzoneProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  // Contador de entradas: arrastar por cima dos filhos dispara dragenter/dragleave em sequência.
  const depth = useRef(0);
  const [over, setOver] = useState(false);

  const deliver = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    onFiles(multiple ? files : files.slice(0, 1));
  };

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    deliver(event.target.files);
    // Permite escolher de novo o mesmo arquivo.
    event.target.value = '';
  };

  const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

  const onDragEnter = (event: DragEvent) => {
    if (disabled || !hasFiles(event)) return;
    event.preventDefault();
    depth.current += 1;
    setOver(true);
  };
  const onDragOver = (event: DragEvent) => {
    if (!hasFiles(event)) return;
    // Sempre: sem isto, soltar o arquivo aqui faria o navegador abri-lo no lugar da página.
    event.preventDefault();
    if (disabled) event.dataTransfer.dropEffect = 'none';
  };
  const onDragLeave = () => {
    depth.current = Math.max(0, depth.current - 1);
    if (depth.current === 0) setOver(false);
  };
  const onDrop = (event: DragEvent) => {
    depth.current = 0;
    setOver(false);
    // Desabilitada, a área não entrega os arquivos, mas também não deixa o navegador navegar até eles.
    if (hasFiles(event) || !disabled) event.preventDefault();
    if (disabled) return;
    deliver(event.dataTransfer?.files);
  };

  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      data-over={over || undefined}
      data-disabled={disabled || undefined}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={cn(
        'flex min-w-0 rounded-inner border border-dashed border-line-field bg-canvas text-fg',
        'transition-[background-color,border-color] duration-(--duration-fast) ease-standard',
        'data-[over]:border-solid data-[over]:border-fg data-[over]:bg-hover data-[disabled]:opacity-50',
        compact ? 'flex-wrap items-center gap-3 px-4 py-3' : 'flex-col items-center gap-3 px-5 py-8 text-center',
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'inline-grid shrink-0 place-items-center rounded-pill border border-line bg-card text-fg [&_svg]:stroke-[1.5]',
          compact ? 'size-circle [&_svg]:size-4' : 'size-12 [&_svg]:size-5',
        )}
      >
        {icon ?? <Upload />}
      </span>
      <div className={cn('min-w-0', compact && 'flex-1 basis-44')}>
        <p id={`${id}-label`} className="card-label text-fg">
          {label}
        </p>
        {hint ? (
          <p id={`${id}-hint`} className="micro-meta mt-0.5 text-fg-muted">
            {hint}
          </p>
        ) : null}
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={accept.join(',')}
        multiple={multiple}
        disabled={disabled}
        onChange={onPick}
        aria-label={`${label}: ${buttonLabel.toLocaleLowerCase('pt-BR')}`}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="sr-only"
        tabIndex={-1}
      />
      <Button
        variant="secondary"
        size={compact ? 'sm' : 'md'}
        disabled={disabled}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onClick={() => inputRef.current?.click()}
      >
        {buttonLabel}
      </Button>
    </div>
  );
}
