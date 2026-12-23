import { MAX_ITEMS_PER_REQUEST, MEDIA_EXTENSIONS, MEDIA_MIME_TYPES, type MediaAsset } from '@octopus/shared';
import { CircleAlert, Clock, FolderOpen, TriangleAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  Button,
  FileDropzone,
  formatBytes,
  MediaStatusPill,
  notify,
  pluralize,
  ProgressBar,
  Spinner,
  StatusPill,
} from '@/design-system';
import { countedVideos, type AddResult, type DraftVideo, type PublishDraft, type PublishDraftStore } from '../draft-store';
import { formatDuration, type ServerProblem } from '../publish-model';
import { useDraftMedia } from '../queries';
import { MediaLibraryDialog } from './MediaLibraryDialog';
import { StepCard } from './StepCard';

const ACCEPT = [...MEDIA_MIME_TYPES, ...MEDIA_EXTENSIONS];

/** Avisa o que ficou de fora ao acrescentar vídeos ao lote. */
function announce(result: AddResult): void {
  if (result.overLimit > 0) {
    notify.error(
      `O lote aceita até ${MAX_ITEMS_PER_REQUEST} vídeos`,
      `${pluralize(result.overLimit, 'vídeo ficou', 'vídeos ficaram')} de fora. Publique este lote e envie os demais em seguida.`,
    );
  }
  if (result.duplicated > 0) {
    notify.info(result.duplicated === 1 ? 'Esse vídeo já está no lote' : `${result.duplicated} vídeos já estavam no lote`);
  }
}

/** Prévia vertical de um vídeo aprovado: o próprio arquivo (`contentUrl`), com a miniatura de capa quando chegar. */
function ReadyPreview({ asset, name }: { asset: MediaAsset; name: string }) {
  const media = useDraftMedia(asset);
  const current = media.data;
  return (
    <video
      controls
      playsInline
      preload="metadata"
      src={current.contentUrl}
      {...(current.thumbnailUrl ? { poster: current.thumbnailUrl } : {})}
      aria-label={`Prévia de ${name}`}
      className="size-full bg-dark object-contain"
    />
  );
}

function FrameMessage({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex size-full flex-col items-center justify-center gap-2 p-3 text-center">
      <span aria-hidden="true" className="[&_svg]:size-5 [&_svg]:stroke-[1.5]">
        {icon}
      </span>
      <div className="micro-meta flex w-full flex-col gap-2 text-fg">{children}</div>
    </div>
  );
}

interface VideoTileProps {
  video: DraftVideo;
  onRemove: () => void;
  onConfirm: () => void;
  onRetry: () => void;
}

function VideoTile({ video, onRemove, onConfirm, onRetry }: VideoTileProps) {
  const { status, asset } = video;
  const percent = video.sizeBytes > 0 ? (video.uploadedBytes / video.sizeBytes) * 100 : 0;
  const inProgress = status === 'checking' || status === 'queued' || status === 'uploading' || status === 'finishing';
  const details = [
    formatBytes(video.sizeBytes),
    asset?.durationMs != null ? formatDuration(asset.durationMs) : null,
    asset?.width != null && asset.height != null ? `${asset.width} × ${asset.height}` : null,
  ].filter(Boolean);

  return (
    <li data-video={video.key} data-status={status} className="flex min-w-0 flex-col gap-2">
      <div data-surface="dark" className="aspect-9/16 overflow-hidden rounded-inner bg-dark">
        {status === 'ready' && asset ? (
          <ReadyPreview asset={asset} name={video.name} />
        ) : status === 'uploading' ? (
          <FrameMessage icon={<Spinner size="md" decorative />}>
            <p className="kpi-integer">{Math.round(percent)}%</p>
            <ProgressBar value={percent} label={`Envio de ${video.name}`} />
            <p>Enviando</p>
          </FrameMessage>
        ) : status === 'finishing' ? (
          <FrameMessage icon={<Spinner size="md" decorative />}>
            <ProgressBar value={null} label={`Conferência de ${video.name}`} />
            <p>O servidor está conferindo o vídeo</p>
          </FrameMessage>
        ) : status === 'checking' ? (
          <FrameMessage icon={<Spinner size="md" decorative />}>
            <p>Lendo o arquivo</p>
          </FrameMessage>
        ) : status === 'queued' ? (
          <FrameMessage icon={<Clock />}>
            <p>Na fila de envio</p>
          </FrameMessage>
        ) : status === 'confirm' ? (
          <FrameMessage icon={<TriangleAlert />}>
            <p>Parece não ser vertical</p>
          </FrameMessage>
        ) : (
          <FrameMessage icon={<CircleAlert />}>
            <p>{status === 'rejected' ? 'Vídeo recusado' : 'O envio falhou'}</p>
          </FrameMessage>
        )}
      </div>

      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="card-label truncate text-fg" title={video.name}>
          {video.name}
        </p>
        <p className="micro-meta tabular text-fg-muted">{details.join(' · ')}</p>
        <div>
          {status === 'ready' ? (
            <MediaStatusPill status="READY" size="sm" />
          ) : status === 'uploading' ? (
            <MediaStatusPill status="UPLOADING" size="sm" />
          ) : status === 'finishing' ? (
            <MediaStatusPill status="PROCESSING" size="sm" />
          ) : status === 'rejected' ? (
            <MediaStatusPill status="REJECTED" size="sm" />
          ) : status === 'failed' ? (
            <MediaStatusPill status="FAILED" size="sm" />
          ) : status === 'confirm' ? (
            <StatusPill tone="warning" size="sm">
              Aguardando você
            </StatusPill>
          ) : (
            <StatusPill tone="neutral" size="sm">
              {status === 'checking' ? 'Lendo o arquivo' : 'Na fila'}
            </StatusPill>
          )}
        </div>
        {/* Motivo da recusa ou da falha: o texto que o servidor devolveu (ou o da conferência no navegador). */}
        <div aria-live="polite">
          {video.error ? <p className="micro-meta font-medium text-alert-ink">{video.error}</p> : null}
          {video.warning && status === 'confirm' ? <p className="micro-meta text-fg-muted">{video.warning}</p> : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {status === 'confirm' ? (
            <Button size="sm" onClick={onConfirm} aria-label={`Enviar ${video.name} mesmo assim`}>
              Enviar mesmo assim
            </Button>
          ) : null}
          {status === 'failed' && video.canRetry ? (
            <Button size="sm" onClick={onRetry} aria-label={`Tentar de novo o envio de ${video.name}`}>
              Tentar de novo
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            onClick={onRemove}
            aria-label={inProgress ? `Cancelar o envio de ${video.name}` : `Remover ${video.name}`}
          >
            {inProgress ? 'Cancelar envio' : 'Remover'}
          </Button>
        </div>
      </div>
    </li>
  );
}

export interface VideoStepProps {
  store: PublishDraftStore;
  draft: PublishDraft;
  /** `mediaMaxBytes` de GET /config; null enquanto a configuração não chegou. */
  maxBytes: number | null;
  problems: readonly ServerProblem[];
  onDismissProblems: () => void;
}

/** Passo 1 — vídeos do lote (RF-07, RN-01): enviar em partes, acompanhar, ver a prévia e reaproveitar os já enviados. */
export function VideoStep({ store, draft, maxBytes, problems, onDismissProblems }: VideoStepProps) {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const counted = countedVideos(draft).length;
  const full = counted >= MAX_ITEMS_PER_REQUEST;
  const hasVideos = draft.videos.length > 0;
  const limit = maxBytes !== null ? `, até ${formatBytes(maxBytes)} cada` : '';

  return (
    <StepCard
      step="videos"
      number={1}
      title="Vídeos"
      description={`Vídeos verticais (9:16) já editados. De 1 a ${MAX_ITEMS_PER_REQUEST} por vez.`}
      action={
        <Button size="sm" leftIcon={<FolderOpen />} onClick={() => setLibraryOpen(true)}>
          Vídeos já enviados
        </Button>
      }
      problems={problems}
      onDismissProblems={onDismissProblems}
    >
      <div className="flex flex-col gap-4">
        <FileDropzone
          label={hasVideos ? 'Adicionar mais vídeos' : 'Arraste os vídeos para cá'}
          hint={
            full
              ? `O lote já tem ${MAX_ITEMS_PER_REQUEST} vídeos, o máximo por vez.`
              : `MP4 ou MOV na vertical${limit}. O arquivo é conferido pelo servidor ao terminar o envio.`
          }
          buttonLabel="Escolher vídeos"
          accept={ACCEPT}
          compact={hasVideos}
          disabled={maxBytes === null || full}
          onFiles={(files) => {
            if (maxBytes !== null) announce(store.addFiles(files, maxBytes));
          }}
        />

        {hasVideos ? (
          <>
            <p className="micro-meta tabular text-fg-secondary">
              {counted} de {MAX_ITEMS_PER_REQUEST} vídeos no lote
            </p>
            <ul aria-label="Vídeos do lote" className="grid list-none grid-cols-2 gap-3 @md:grid-cols-3">
              {draft.videos.map((video) => (
                <VideoTile
                  key={video.key}
                  video={video}
                  onRemove={() => store.removeVideo(video.key)}
                  onConfirm={() => store.confirmUpload(video.key)}
                  onRetry={() => store.retryUpload(video.key)}
                />
              ))}
            </ul>
          </>
        ) : null}
      </div>

      {libraryOpen ? (
        <MediaLibraryDialog
          presentIds={draft.videos.flatMap((video) => (video.mediaId ? [video.mediaId] : []))}
          room={Math.max(0, MAX_ITEMS_PER_REQUEST - counted)}
          onClose={() => setLibraryOpen(false)}
          onAdd={(assets) => announce(store.addAssets(assets))}
        />
      ) : null}
    </StepCard>
  );
}
