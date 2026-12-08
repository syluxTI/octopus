import { appDay } from '@polvo/shared';
import { Field, formatLongDate, formatTime, Input, PillSelector } from '@/design-system';
import type { PublishDraft, PublishDraftStore } from '../draft-store';
import { scheduledInstant, type ServerProblem } from '../publish-model';
import { StepCard } from './StepCard';

export interface WhenStepProps {
  store: PublishDraftStore;
  draft: PublishDraft;
  /** Agora, em milissegundos (a tela atualiza de tempos em tempos). */
  now: number;
  problems: readonly ServerProblem[];
  onDismissProblems: () => void;
}

/**
 * Passo 4 — quando (RF-12, RNF-05): agora ou agendado. Data e hora são SEMPRE de Brasília, qualquer que seja o
 * fuso do aparelho; a conversão para o instante enviado ao servidor usa as funções de tempo do contrato.
 */
export function WhenStep({ store, draft, now, problems, onDismissProblems }: WhenStepProps) {
  const scheduled = draft.mode === 'SCHEDULED';
  const today = appDay(now);
  const instant = scheduled ? scheduledInstant(draft.scheduleDay, draft.scheduleTime) : null;
  const past = instant !== null && instant.getTime() <= now;
  const dayIsPast = draft.scheduleDay !== '' && draft.scheduleDay < today;
  const pastMessage = `Esse horário já passou: agora são ${formatTime(now)} em Brasília.`;

  return (
    <StepCard
      step="when"
      number={4}
      title="Quando"
      description="Publique agora ou deixe agendado."
      problems={problems}
      onDismissProblems={onDismissProblems}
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
      </div>
    </StepCard>
  );
}
