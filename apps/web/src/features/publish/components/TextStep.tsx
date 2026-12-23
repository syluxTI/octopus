import {
  BASE_TEXT_MAX,
  bodyLength,
  countHashtags,
  countMentions,
  DESTINATION_LABELS,
  DESTINATION_RULES,
  fallbackDestinationText,
  type Destination,
} from '@octopus/shared';
import { CircleAlert, Copy, RotateCcw, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import {
  Button,
  cn,
  ConfirmDialog,
  Field,
  formatNumber,
  InlineAlert,
  Input,
  notify,
  PillSelector,
  Select,
  StatusPill,
  Textarea,
} from '@/design-system';
import { useSession } from '@/features/auth/session';
import { errorMessage, isApiError } from '@/lib/api';
import {
  activeTextOf,
  countedVideos,
  isEdited,
  SPARE_TEXT,
  type DestinationDraftText,
  type PublishDraft,
  type PublishDraftStore,
} from '../draft-store';
import {
  destinationTextState,
  originLabel,
  textStates,
  TIKTOK_CAPTION_HINT,
  TIKTOK_CAPTION_LABEL,
  type ServerProblem,
} from '../publish-model';
import { useAdaptText } from '../queries';
import { StepCard } from './StepCard';

const GUIDANCE_MAX = 500;

function Counter({ label, count, max }: { label: string; count: number; max: number }) {
  const over = count > max;
  return (
    <span data-over={over || undefined} className={cn('tabular', over ? 'font-medium text-alert-ink' : 'text-fg-secondary')}>
      {formatNumber(count)}/{formatNumber(max)} {label}
      {over ? <span className="sr-only"> (acima do limite)</span> : null}
    </span>
  );
}

interface DestinationEditorProps {
  destination: Destination;
  text: DestinationDraftText | undefined;
  onChange: (patch: { title?: string; body?: string }) => void;
  onRestore: () => void;
  /** Recusa do servidor para um campo deste destino (some quando o texto é alterado). */
  serverError?: { field: 'title' | 'body'; message: string } | undefined;
}

/** Prévia editável de um destino: título (só onde existe) e corpo, com os contadores e os avisos das regras da rede. */
function DestinationEditor({ destination, text, onChange, onRestore, serverError }: DestinationEditorProps) {
  const rules = DESTINATION_RULES[destination];
  const label = DESTINATION_LABELS[destination];
  const state = destinationTextState(destination, text);
  const title = text?.title ?? '';
  const body = text?.body ?? '';
  const sentBody = body.trim();
  const errorOf = (field: 'title' | 'body') => {
    const local = state.issues.filter((issue) => issue.field === field).map((issue) => issue.message);
    if (local.length > 0) return local.join('. ');
    return serverError?.field === field ? serverError.message : undefined;
  };
  const forbidden = rules.forbiddenChars.length > 0 ? ` Não use ${rules.forbiddenChars.join(' nem ')}.` : '';

  return (
    <div data-destination={destination} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <StatusPill tone={text ? (isEdited(text) ? 'warning' : 'neutral') : 'muted'} size="sm">
          {originLabel(text)}
        </StatusPill>
        {text?.generated && isEdited(text) ? (
          <Button size="sm" variant="ghost" leftIcon={<RotateCcw />} onClick={onRestore}>
            Desfazer edições
          </Button>
        ) : null}
      </div>

      {rules.titleMax !== null ? (
        <Field label={`Título do ${label}`} required={rules.titleRequired} error={errorOf('title')}>
          <div className="flex min-w-0 flex-col gap-1">
            <Input value={title} onChange={(event) => onChange({ title: event.target.value })} />
            <p className="micro-meta self-end">
              <Counter label="caracteres" count={title.trim().length} max={rules.titleMax} />
            </p>
          </div>
        </Field>
      ) : null}

      <Field
        label={
          destination === 'TIKTOK_VIDEO'
            ? TIKTOK_CAPTION_LABEL
            : `${rules.titleMax !== null ? 'Descrição' : 'Legenda'} do ${label}`
        }
        hint={
          destination === 'TIKTOK_VIDEO'
            ? TIKTOK_CAPTION_HINT
            : `É o texto que vai para o ${label}, já com as hashtags.${forbidden}`
        }
        error={errorOf('body')}
      >
        <Textarea rows={7} value={body} onChange={(event) => onChange({ body: event.target.value })} />
      </Field>
      <p className="micro-meta -mt-1 flex flex-wrap justify-end gap-x-3 gap-y-0.5">
        <Counter
          label={rules.bodyUnit === 'bytes' ? 'bytes' : 'caracteres'}
          count={bodyLength(destination, sentBody)}
          max={rules.bodyMax}
        />
        {rules.hashtagMax !== null ? <Counter label="hashtags" count={countHashtags(sentBody)} max={rules.hashtagMax} /> : null}
        {rules.mentionMax !== null ? <Counter label="menções" count={countMentions(sentBody)} max={rules.mentionMax} /> : null}
      </p>
    </div>
  );
}

interface AdaptFailure {
  /** Texto (vídeo) em que a adaptação falhou. */
  key: string;
  baseText: string;
  destinations: Destination[];
  message: string;
  /** 503 AI_UNAVAILABLE: a IA está fora do ar. */
  unavailable: boolean;
}

export interface TextStepProps {
  store: PublishDraftStore;
  draft: PublishDraft;
  /** Destinos marcados no passo 3 (na ordem das telas). */
  destinations: readonly Destination[];
  /** `aiEnabled` de GET /config; null enquanto a configuração não chegou. */
  aiEnabled: boolean | null;
  /** Destino aberto na prévia (a página guarda, para poder levar a pessoa até um problema). */
  activeDestination: Destination | null;
  onActiveDestinationChange: (destination: Destination) => void;
  problems: readonly ServerProblem[];
  onDismissProblems: () => void;
}

/**
 * Passo 2 — texto (RF-08 a RF-10, RN-03): texto-base de cada vídeo, adaptação por IA para os destinos marcados
 * e prévia sempre editável de cada rede. Vale o que estiver na tela na hora de publicar.
 */
export function TextStep({
  store,
  draft,
  destinations,
  aiEnabled,
  activeDestination,
  onActiveDestinationChange,
  problems,
  onDismissProblems,
}: TextStepProps) {
  const adapt = useAdaptText();
  const { isAdmin } = useSession();
  const [failure, setFailure] = useState<AdaptFailure | null>(null);
  const [confirmRedo, setConfirmRedo] = useState(false);

  const videos = countedVideos(draft);
  const { key, text } = activeTextOf(draft);
  const baseText = text.baseText.trim();
  const states = textStates(text, destinations);
  const missing = states.filter((state) => state.missing).map((state) => state.destination);
  const withText = destinations.filter((destination) => !missing.includes(destination));
  const shown = activeDestination && destinations.includes(activeDestination) ? activeDestination : destinations[0];
  const copyOnly = aiEnabled === false;
  const stale = text.adaptedFrom !== null && withText.length > 0 && text.adaptedFrom.trim() !== baseText;
  // A IA entregou as outras redes, mas não esta: o servidor mandou a cópia do texto-base.
  const anyFromAi = destinations.some((destination) => text.byDestination[destination]?.aiGenerated);
  const copies = anyFromAi
    ? destinations.filter((destination) => {
        const item = text.byDestination[destination];
        return item?.generated && !item.aiGenerated;
      })
    : [];
  const currentFailure = failure?.key === key ? failure : null;
  // Recusa do servidor que aponta um campo do destino aberto: aparece no próprio campo.
  const fieldProblem = problems.find(
    (problem) => problem.field && problem.destination === shown && (!problem.videoKey || problem.videoKey === key),
  );
  const serverError =
    fieldProblem?.field && fieldProblem.messages[0] ? { field: fieldProblem.field, message: fieldProblem.messages[0] } : undefined;

  /** Cópia do texto-base para os destinos, já dentro das regras de cada rede (sem IA). */
  const copyBaseText = (targetKey: string, source: string, targets: readonly Destination[]) => {
    store.applyGeneratedTexts(
      targetKey,
      source,
      targets.map((destination) => ({ destination, ...fallbackDestinationText(destination, source), aiGenerated: false })),
      false,
    );
    setFailure(null);
  };

  const run = (targets: readonly Destination[]) => {
    if (adapt.isPending || baseText === '' || targets.length === 0) return;
    setFailure(null);
    const guidance = draft.guidance.trim();
    const request = { baseText, destinations: [...targets], ...(guidance && !copyOnly ? { guidance } : {}) };
    // Promessa (e não os retornos de `mutate`): o texto chega ao rascunho mesmo se a pessoa mudar de aba no meio.
    adapt.mutateAsync(request).then(
      (response) => {
        const wanted = response.texts.filter((item) => targets.includes(item.destination));
        store.applyGeneratedTexts(key, baseText, wanted, response.aiGenerated);
        const first = wanted[0]?.destination;
        if (first && (!shown || !wanted.some((item) => item.destination === shown))) onActiveDestinationChange(first);
      },
      (error: unknown) =>
        setFailure({
          key,
          baseText,
          destinations: [...targets],
          message: errorMessage(error),
          unavailable: isApiError(error) && error.code === 'AI_UNAVAILABLE',
        }),
    );
  };

  const redoAll = () => {
    if (withText.some((destination) => {
      const item = text.byDestination[destination];
      return item ? isEdited(item) || !item.generated : false;
    })) {
      setConfirmRedo(true);
      return;
    }
    run(destinations);
  };

  const canAdapt = baseText !== '' && baseText.length <= BASE_TEXT_MAX && destinations.length > 0;
  const verb = copyOnly ? 'Copiar' : 'Adaptar';
  const shownText = shown ? text.byDestination[shown] : undefined;

  return (
    <StepCard
      step="text"
      number={2}
      title="Texto"
      description="Escreva o texto-base; cada rede recebe a sua versão, que você pode ajustar antes de publicar."
      problems={problems}
      onDismissProblems={onDismissProblems}
    >
      <div className="flex flex-col gap-4">
        {videos.length > 1 ? (
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Vídeo deste texto" className="min-w-0 flex-1 basis-56">
              <Select
                value={key === SPARE_TEXT ? undefined : key}
                onValueChange={(next) => store.setActiveVideo(next)}
                options={videos.map((video, index) => ({ value: video.key, label: `${index + 1}. ${video.name}` }))}
              />
            </Field>
            <Button
              leftIcon={<Copy />}
              onClick={() => {
                store.copyTextToAll(key);
                notify.success('Texto usado em todos os vídeos', `O texto-base e as versões de cada rede foram copiados para os outros ${videos.length - 1}.`);
              }}
              disabled={baseText === ''}
            >
              Usar este texto em todos
            </Button>
          </div>
        ) : null}

        <Field label="Texto-base" required hint="A mensagem do vídeo, do seu jeito. É dela que sai a versão de cada rede.">
          <Textarea
            rows={5}
            limit={BASE_TEXT_MAX}
            value={text.baseText}
            onChange={(event) => store.setBaseText(key, event.target.value)}
            placeholder="Ex.: Três erros comuns ao gravar na vertical, e como evitar cada um."
          />
        </Field>

        {copyOnly ? (
          <InlineAlert tone="info" title="Adaptação por IA desligada">
            Este servidor está sem a chave da IA: o texto-base será copiado para cada rede, sem adaptação. Você pode
            ajustar cada versão abaixo.{' '}
            {isAdmin ? (
              <>
                Para ligar a adaptação, grave a chave em{' '}
                <Link to={PATHS.settingsIntegrations} className="font-semibold underline">
                  Configurações → Integrações
                </Link>
                .
              </>
            ) : (
              'Para ligar a adaptação, fale com o administrador do Octopus.'
            )}
          </InlineAlert>
        ) : (
          <Field label="Orientação de tom (opcional)" hint="Vale para todos os vídeos deste lote.">
            <Input
              value={draft.guidance}
              maxLength={GUIDANCE_MAX}
              onChange={(event) => store.setGuidance(event.target.value)}
              placeholder="Ex.: descontraído, sem emojis, com convite para comentar"
            />
          </Field>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {missing.length > 0 || withText.length === 0 ? (
            <Button
              leftIcon={copyOnly ? <Copy /> : <Sparkles />}
              loading={adapt.isPending}
              disabled={!canAdapt || aiEnabled === null}
              onClick={() => run(missing)}
            >
              {withText.length === 0
                ? `${verb} para as redes`
                : `${verb} para ${missing.length === 1 && missing[0] ? DESTINATION_LABELS[missing[0]] : 'as redes que faltam'}`}
            </Button>
          ) : null}
          {withText.length > 0 ? (
            <Button
              variant={missing.length > 0 ? 'ghost' : 'secondary'}
              leftIcon={copyOnly ? <Copy /> : <Sparkles />}
              loading={adapt.isPending && missing.length === 0}
              disabled={!canAdapt || aiEnabled === null || adapt.isPending}
              onClick={redoAll}
            >
              {verb} de novo
            </Button>
          ) : null}
          {destinations.length === 0 ? (
            <p className="micro-meta text-fg-muted">Marque os perfis no passo 3 para gerar a versão de cada rede.</p>
          ) : baseText === '' ? (
            <p className="micro-meta text-fg-muted">Escreva o texto-base para gerar a versão de cada rede.</p>
          ) : null}
        </div>

        {currentFailure ? (
          <InlineAlert title={currentFailure.unavailable ? 'A adaptação por IA está fora do ar' : 'Não foi possível adaptar o texto'}>
            <p>{currentFailure.message}</p>
            <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              <button
                type="button"
                className="font-semibold underline"
                onClick={() => copyBaseText(currentFailure.key, currentFailure.baseText, currentFailure.destinations)}
              >
                Copiar o texto-base para as redes
              </button>
              <button type="button" className="font-semibold underline" onClick={() => run(currentFailure.destinations)}>
                Tentar de novo
              </button>
            </p>
          </InlineAlert>
        ) : null}

        {destinations.length > 0 && shown ? (
          <div className="flex flex-col gap-3 border-t border-line pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="card-label text-fg">Prévia por rede</h3>
              {stale ? (
                <p role="status" className="micro-meta text-fg-muted">
                  O texto-base mudou depois da última adaptação: as versões abaixo não acompanham sozinhas.
                </p>
              ) : null}
            </div>
            <PillSelector
              label="Rede da prévia"
              scrollable
              value={shown}
              onValueChange={onActiveDestinationChange}
              options={states.map((state) => ({
                value: state.destination,
                label: DESTINATION_LABELS[state.destination],
                ...(state.missing || state.issues.length > 0 ? { icon: <CircleAlert data-part="pending" /> } : {}),
              }))}
            />
            {copies.length > 0 ? (
              <p role="status" className="micro-meta text-fg-muted">
                {copies.length === 1 && copies[0]
                  ? `O texto de ${DESTINATION_LABELS[copies[0]]} é a cópia do seu texto-base: a IA não entregou a versão dessa rede.`
                  : `Os textos de ${copies.map((destination) => DESTINATION_LABELS[destination]).join(', ')} são a cópia do seu texto-base: a IA não entregou a versão dessas redes.`}
              </p>
            ) : null}
            <DestinationEditor
              key={`${key}-${shown}`}
              destination={shown}
              text={shownText}
              serverError={serverError}
              onChange={(patch) => {
                store.editDestinationText(key, shown, patch);
                if (problems.length > 0) onDismissProblems();
              }}
              onRestore={() => {
                if (shownText?.generated) store.editDestinationText(key, shown, { ...shownText.generated });
              }}
            />
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmRedo}
        onOpenChange={setConfirmRedo}
        title={`${verb} de novo?`}
        description={`As versões de ${withText.map((destination) => DESTINATION_LABELS[destination]).join(', ')} que estão na tela, incluindo o que você editou, serão substituídas.`}
        confirmLabel={`${verb} de novo`}
        onConfirm={() => {
          setConfirmRedo(false);
          run(destinations);
        }}
      />
    </StepCard>
  );
}
