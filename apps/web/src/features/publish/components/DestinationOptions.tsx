import { YOUTUBE_PRIVACY_LABELS, YOUTUBE_PRIVACY_STATUSES, type Destination, type InstagramOptions, type YoutubeOptions } from '@octopus/shared';
import { Checkbox, Field, NetworkBadge, Select, Switch } from '@/design-system';

export interface DestinationOptionsProps {
  destinations: readonly Destination[];
  youtube: YoutubeOptions;
  instagram: InstagramOptions;
  onYoutubeChange: (patch: Partial<YoutubeOptions>) => void;
  onInstagramChange: (patch: Partial<InstagramOptions>) => void;
}

/**
 * Opções por destino (vão em `texts[].options` e valem para todos os perfis daquele destino), com os padrões do
 * contrato. As do YouTube valem para Vídeo e para Shorts. Só aparecem as redes que têm perfil marcado.
 */
export function DestinationOptions({ destinations, youtube, instagram, onYoutubeChange, onInstagramChange }: DestinationOptionsProps) {
  const hasYoutube = destinations.includes('YOUTUBE_VIDEO') || destinations.includes('YOUTUBE_SHORTS');
  const hasInstagram = destinations.includes('INSTAGRAM_REELS');
  if (!hasYoutube && !hasInstagram) return null;
  return (
    <>
      {hasInstagram ? (
        <section aria-label="Opções do Instagram" className="flex min-w-0 flex-col gap-2 rounded-inner border border-line p-4">
          <NetworkBadge network="INSTAGRAM" size="sm" showLabel />
          <Switch
            label="Mostrar também no feed do perfil"
            description="Vale para todas as contas do Instagram marcadas."
            checked={instagram.shareToFeed}
            onCheckedChange={(shareToFeed) => onInstagramChange({ shareToFeed })}
          />
        </section>
      ) : null}

      {hasYoutube ? (
        <section aria-label="Opções do YouTube" className="flex min-w-0 flex-col gap-2 rounded-inner border border-line p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <NetworkBadge network="YOUTUBE" size="sm" showLabel />
            <p className="micro-meta text-fg-secondary">Valem para Vídeo e para Shorts</p>
          </div>
          <Field label="Visibilidade no YouTube">
            <Select
              value={youtube.privacyStatus}
              onValueChange={(privacyStatus) => onYoutubeChange({ privacyStatus })}
              options={YOUTUBE_PRIVACY_STATUSES.map((status) => ({ value: status, label: YOUTUBE_PRIVACY_LABELS[status] }))}
            />
          </Field>
          <Checkbox
            label="Feito para crianças"
            description="O YouTube exige esta declaração em todo vídeo."
            checked={youtube.madeForKids}
            onCheckedChange={(madeForKids) => onYoutubeChange({ madeForKids })}
          />
          <Checkbox
            label="Notificar os inscritos"
            checked={youtube.notifySubscribers}
            onCheckedChange={(notifySubscribers) => onYoutubeChange({ notifySubscribers })}
          />
          <Checkbox
            label="Contém conteúdo alterado ou sintético"
            description="Conteúdo alterado ou sintético que parece real."
            checked={youtube.containsSyntheticMedia}
            onCheckedChange={(containsSyntheticMedia) => onYoutubeChange({ containsSyntheticMedia })}
          />
          <Checkbox
            label="Inclui promoção paga"
            description="Parceria ou patrocínio."
            checked={youtube.paidProductPlacement}
            onCheckedChange={(paidProductPlacement) => onYoutubeChange({ paidProductPlacement })}
          />
        </section>
      ) : null}
    </>
  );
}
