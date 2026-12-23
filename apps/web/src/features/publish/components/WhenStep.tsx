import { appDay } from '@octopus/shared';
import { Field, formatLongDate, formatTime, Input, PillSelector, Switch } from '@/design-system';
import type { PublishDraft, PublishDraftStore, TargetRef } from '../draft-store';
import {
  formatMinutesSpan,
  scheduledInstant,
  STAGGER_CHOICES,
  staggerForecast,
  staggerLabel,
  VARY_TEXT_DESCRIPTION,
  VARY_TEXT_NEEDS_AI,
  type ServerProblem,
} from '../publish-model';
import { StepCard } from './StepCard';

export interface WhenStepProps {
  store: PublishDraftStore;
  draft: PublishDraft;
  /** Agora, em milissegundos (a tela atualiza de tempos em tempos). */
  now: number;
  /** Alvos efetivos (perfis que vão no envio): a previsão do intervalo conta os perfis de cada rede. */
  targets: readonly TargetRef[];
  /** `aiEnabled` de GET /config; null enquanto a configuração não chegou. */
  aiEnabled: boolean | null;
  problems: readonly ServerProblem[];
  onDismissProblems: () => void;
  /** Publica de novo sem o texto diferente em cada perfil (quando a IA recusou a criação). */
  onPublishWithoutVariation: () => void;
}

/**
 * Passo 4 — quando (RF-12, RNF-05): agora ou agendado. Data e hora são SEMPRE de Brasília, qualquer que seja o
 * fuso do aparelho; a conversão para o instante enviado ao servidor usa as funções de tempo do contrato.
 * Aqui ficam também as duas opções do envio (decisão P2), desligadas por padrão: texto diferente em cada perfil
 * (pela IA) e intervalo entre perfis da mesma rede.
 */
export function WhenStep({
  store,
  draft,
  now,
  targets,
  aiEnabled,
  problems,
  onDismissProblems,
  onPublishWithoutVariation,
}: WhenStepProps) {
  const scheduled = draft.mode === 'SCHEDULED';
  const today = appDay(now);
  const instant = scheduled ? scheduledInstant(draft.scheduleDay, draft.scheduleTime) : null;
  const past = instant !== null && instant.getTime() <= now;
  const dayIsPast = draft.scheduleDay !== '' && draft.scheduleDay < today;
  const pastMessage = `Esse horário já passou: agora são ${formatTime(now)} em Brasília.`;
  const stagger = draft.staggerMinutes;
  const forecast = staggerForecast(targets, stagger);
  const staggerPreview =
    stagger === 0
      ? 'Todos os perfis saem ao mesmo tempo.'
      : forecast
        ? `Perfis da mesma rede saem a cada ${formatMinutesSpan(stagger)}. ${forecast.text}`
        : `Perfis da mesma rede saem a cada ${formatMinutesSpan(stagger)}. Só faz diferença com mais de um perfil marcado na mesma rede.`;

  return (
    <StepCard
      step="when"
      number={4}
      title="Quando"
      description="Publique agora ou deixe agendado."
      problems={problems}
      onDismissProblems={onDismissProblems}
      onPublishWithoutVariation={onPublishWithoutVariation}
    >
      <div className="flex flex-col gap-4">
        <PillSelector
          label="Quando publicar"
          size="md"
          value={draft.mode}
          onValueChange={(mode) => store.setSchedule({ mode })}
          options={[
            { value: 'NOW', label: 'Publicar agora' },
            { value: 'SCHEDULED', label: 'Agendar' },
          ]}
        />

        {scheduled ? (
          <>
            <div className="grid gap-3 @sm:grid-cols-2">
              <Field
                label="Data (horário de Brasília)"
                required
                error={dayIsPast ? 'Escolha hoje ou uma data futura.' : undefined}
              >
                <Input
                  type="date"
                  min={today}
                  value={draft.scheduleDay}
                  onChange={(event) => store.setSchedule({ scheduleDay: event.target.value })}
                />
              </Field>
              <Field label="Hora (horário de Brasília)" required error={past && !dayIsPast ? pastMessage : undefined}>
                <Input
                  type="time"
                  value={draft.scheduleTime}
                  onChange={(event) => store.setSchedule({ scheduleTime: event.target.value })}
                />
              </Field>
            </div>
            <p className="micro-meta text-fg-muted">
              A data e a hora valem sempre no horário de Brasília, mesmo que este aparelho esteja em outro fuso.
            </p>
            <p role="status" data-part="schedule-preview" className="body-text text-fg">
              {instant && !past
                ? `Vai ao ar em ${formatLongDate(instant)} às ${formatTime(instant)}, horário de Brasília.`
                : instant
                  ? ''
                  : 'Informe a data e a hora para agendar.'}
            </p>
          </>
        ) : (
          <p className="body-text text-fg-muted">
            As publicações entram na fila de envio assim que você clicar em “Publicar agora”.
          </p>
        )}

        <section aria-label="Opções do envio" className="flex min-w-0 flex-col gap-4 border-t border-line pt-4">
          <Switch
            label="Texto diferente em cada perfil"
            description={aiEnabled === false ? `${VARY_TEXT_DESCRIPTION} ${VARY_TEXT_NEEDS_AI}` : VARY_TEXT_DESCRIPTION}
            checked={draft.varyTextPerProfile && aiEnabled !== false}
            disabled={aiEnabled !== true}
            onCheckedChange={(varyTextPerProfile) => store.setPublishOptions({ varyTextPerProfile })}
          />
          <div className="flex min-w-0 flex-col gap-2">
            <p className="body-text text-fg">Intervalo entre perfis da mesma rede</p>
            <PillSelector
              label="Intervalo entre perfis da mesma rede"
              size="xs"
              scrollable
              value={String(stagger)}
              onValueChange={(value) => store.setPublishOptions({ staggerMinutes: Number(value) })}
              options={(STAGGER_CHOICES.includes(stagger) ? STAGGER_CHOICES : [...STAGGER_CHOICES, stagger]).map((minutes) => ({
                value: String(minutes),
                label: staggerLabel(minutes),
              }))}
            />
            <p role="status" data-part="stagger-preview" className="micro-meta text-fg-muted">
              {staggerPreview}
            </p>
          </div>
        </section>
      </div>
    </StepCard>
  );
}
