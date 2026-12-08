import { ImagePlus, Trash2, Upload } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { Button } from '../actions/Button';
import { Avatar } from '../data/Avatar';
import { cn } from '../utils/cn';
import { formatBytes } from '../utils/format';

export interface ImageUploadProps {
  /** Rótulo do grupo (ex.: "Foto de perfil"). */
  label: string;
  /** Nome da pessoa: iniciais quando não há imagem. */
  name: string;
  /** URL da imagem salva, ou null. */
  currentUrl: string | null;
  /** Envia o arquivo escolhido. Se a Promise rejeitar, a prévia continua para tentar de novo. */
  onUpload: (file: File) => Promise<unknown>;
  /** Remove a imagem salva. Sem isso, o botão "Remover" não aparece. */
  onRemove?: () => Promise<unknown>;
  /** Tipos aceitos (MIME). */
  accept: readonly string[];
  /** Tamanho máximo em bytes. */
  maxBytes: number;
  /** Erro vindo da API (ex.: FILE_TOO_LARGE). */
  error?: string | undefined;
  disabled?: boolean;
  className?: string;
}

const TYPE_NAMES: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/webp': 'WebP',
  'image/gif': 'GIF',
};

function listTypes(accept: readonly string[]): string {
  const names = accept.map((type) => TYPE_NAMES[type] ?? type);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} ou ${names[names.length - 1]}`;
}

/**
 * Envio de imagem com prévia: escolher → conferir a prévia → enviar (ou cancelar); remover a imagem salva.
 * Confere tipo e tamanho antes de enviar e mostra o motivo quando recusa.
 */
export function ImageUpload({
  label,
  name,
  currentUrl,
  onUpload,
  onRemove,
  accept,
  maxBytes,
  error,
  disabled = false,
  className,
}: ImageUploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const groupId = useId();
  const [pending, setPending] = useState<{ file: File; url: string } | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);

  // Libera a URL temporária da prévia quando ela sai de cena.
  useEffect(() => {
    if (!pending) return;
    return () => URL.revokeObjectURL(pending.url);
  }, [pending]);

  const hint = `${listTypes(accept)}, até ${formatBytes(maxBytes)}.`;
  const shownError = localError ?? error ?? null;

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!accept.includes(file.type)) {
      setLocalError(`Formato não aceito. Use ${listTypes(accept)}.`);
      return;
    }
    if (file.size > maxBytes) {
      setLocalError(`A imagem tem ${formatBytes(file.size)}. O limite é ${formatBytes(maxBytes)}.`);
      return;
    }
    setLocalError(null);
    setPending({ file, url: URL.createObjectURL(file) });
  };

  const upload = async () => {
    if (!pending) return;
    setBusy('upload');
    try {
      await onUpload(pending.file);
      setPending(null);
    } catch {
      // O erro chega por `error` (quem chama decide a mensagem); a prévia fica para nova tentativa.
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!onRemove) return;
    setBusy('remove');
    try {
      await onRemove();
    } catch {
      // idem: erro exibido por quem chama
    } finally {
      setBusy(null);
    }
  };

  return (
    <div role="group" aria-labelledby={`${groupId}-label`} className={cn('flex flex-wrap items-center gap-4', className)}>
      <Avatar name={name} src={pending?.url ?? currentUrl} size="xl" decorative />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div>
          <p id={`${groupId}-label`} className="card-label text-fg">
            {label}
          </p>
          <p id={`${groupId}-hint`} className="micro-meta text-fg-muted">
            {pending ? `Prévia: ${pending.file.name} (${formatBytes(pending.file.size)})` : hint}
          </p>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={accept.join(',')}
          onChange={onPick}
          disabled={disabled || busy !== null}
          aria-label={`${label}: escolher arquivo`}
          aria-describedby={`${groupId}-hint`}
          className="sr-only"
          tabIndex={-1}
        />
        <div className="flex flex-wrap gap-2">
          {pending ? (
            <>
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Upload />}
                loading={busy === 'upload'}
                disabled={disabled}
                onClick={() => void upload()}
              >
                Enviar foto
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy !== null}
                onClick={() => {
                  setPending(null);
                  setLocalError(null);
                }}
              >
                Cancelar
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<ImagePlus />}
                disabled={disabled || busy !== null}
                onClick={() => inputRef.current?.click()}
              >
                {currentUrl ? 'Trocar foto' : 'Escolher foto'}
              </Button>
              {currentUrl && onRemove ? (
                <Button
                  variant="ghost"
                  size="sm"
                  leftIcon={<Trash2 />}
                  loading={busy === 'remove'}
                  disabled={disabled}
                  onClick={() => void remove()}
                >
                  Remover
                </Button>
              ) : null}
            </>
          )}
        </div>
        <div aria-live="polite">
          {shownError ? <p className="micro-meta font-medium text-alert-ink">{shownError}</p> : null}
        </div>
      </div>
    </div>
  );
}
