import { useId } from 'react';
import { Card, CardHeader, formatBytes, formatPercent, InlineAlert, ProgressBar, Skeleton } from '@/design-system';
import { errorMessage } from '@/lib/api';
import { useAppConfig } from '@/lib/use-app-config';

/** A partir deste uso a barra fica em alerta: a remoção dos arquivos antigos está próxima ou em andamento. */
export const STORAGE_ALERT_PERCENT = 90;

/**
 * Espaço dos vídeos (só ADMIN; GET /config → storage). Mostra o usado e o teto e explica a regra de retenção: os
 * arquivos ficam guardados até o espaço chegar perto do limite; aí os mais antigos já publicados são removidos.
 */
export function StorageCard({ className }: { className?: string }) {
  const titleId = useId();
  const config = useAppConfig();
  const storage = config.data?.storage;
  const quota = storage?.quotaBytes ?? null;
  const percent = storage && quota && quota > 0 ? Math.min(100, (storage.usedBytes / quota) * 100) : null;

  return (
    <Card as="section" aria-labelledby={titleId} className={className}>
      <CardHeader
        titleId={titleId}
        title="Espaço dos vídeos"
        description="Quanto os arquivos de vídeo ocupam no armazenamento do sistema inteiro."
      />
      {!config.data ? (
        config.isError ? (
          <InlineAlert title="Não foi possível ler o espaço dos vídeos">
            {errorMessage(config.error)}{' '}
            <button type="button" className="font-semibold underline" onClick={() => void config.refetch()}>
              Tentar de novo
            </button>
          </InlineAlert>
        ) : (
          <Skeleton shape="block" className="h-11" />
        )
      ) : !storage ? (
        <p className="body-text text-fg-muted">O servidor não informou o espaço usado.</p>
      ) : (
        <div className="flex flex-col gap-3">
          <p data-part="storage-usage" className="flex flex-wrap items-baseline gap-x-2">
            <span className="kpi-integer text-fg">{formatBytes(storage.usedBytes)}</span>
            <span className="kpi-fraction text-fg-secondary">
              {quota !== null ? `de ${formatBytes(quota)} usados` : 'usados · sem teto configurado'}
            </span>
          </p>
          {percent !== null ? (
            <>
              <ProgressBar
                value={percent}
                label="Espaço dos vídeos usado"
                tone={percent >= STORAGE_ALERT_PERCENT ? 'alert' : 'default'}
              />
              <p className="micro-meta tabular text-fg-secondary">{formatPercent(Math.round(percent))} do teto</p>
            </>
          ) : (
            <p className="micro-meta text-fg-secondary">Sem teto configurado: nada é removido sozinho.</p>
          )}
          <p className="body-text text-fg-muted">
            Os vídeos ficam guardados até o espaço chegar perto do limite; aí os arquivos mais antigos já publicados
            são removidos — histórico, miniaturas e números continuam.
          </p>
        </div>
      )}
    </Card>
  );
}
