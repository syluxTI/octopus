import { appDay, type PublicationDetail } from '@octopus/shared';
import { useId, useState, type FormEvent } from 'react';
import {
  Button,
  Dialog,
  Field,
  formatDateTime,
  formatLongDate,
  formatTime,
  InlineAlert,
  Input,
  notify,
} from '@/design-system';
import { useUpdatePublication } from '@/features/publications';
import { errorMessage, isApiError } from '@/lib/api';
import { checkSchedule, scheduleFieldsOf, type ScheduleFields } from '../schedule';

export interface RescheduleDialogProps {
  publication: PublicationDetail;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A API recusou porque a publicação não está mais só agendada (PUBLICATION_INVALID_STATE). */
  onInvalidState: (message: string) => void;
}

interface RescheduleFormProps {
  formId: string;
  publication: PublicationDetail;
  reschedule: ReturnType<typeof useUpdatePublication>;
  onDone: () => void;
  onInvalidState: (message: string) => void;
}

/** Campos e validação. Fica dentro do diálogo: a cada abertura começa da data agendada atual. */
function RescheduleForm({ formId, publication, reschedule, onDone, onInvalidState }: RescheduleFormProps) {
  const [fields, setFields] = useState<ScheduleFields>(() =>
    publication.scheduledAt ? scheduleFieldsOf(publication.scheduledAt) : { day: '', time: '' },
  );
  const [dayError, setDayError] = useState<string | undefined>(undefined);
  const [timeError, setTimeError] = useState<string | undefined>(undefined);
  const [failure, setFailure] = useState<string | undefined>(undefined);

  // Momento em que o diálogo abriu: basta para a prévia e para o mínimo da data; ao salvar vale o relógio da hora.
  const [openedAt] = useState(() => Date.now());
  // Prévia do que será gravado; os erros só aparecem ao salvar (ou vindos do servidor).
  const preview = checkSchedule(fields, openedAt).instant;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (reschedule.isPending) return;
    const check = checkSchedule(fields, Date.now());
    setDayError(check.dayError);
    setTimeError(check.timeError);
    setFailure(undefined);
    if (!check.instant) return;
    const scheduledAt = check.instant.toISOString();
    // A mesma data: não há o que pedir à API.
    if (publication.scheduledAt && Date.parse(publication.scheduledAt) === check.instant.getTime()) {
      onDone();
      return;
    }
    reschedule.mutate(
      { publicationId: publication.id, scheduledAt },
      {
        onSuccess: () => {
          notify.success(
            'Data alterada',
            `${publication.media.originalName} vai ao ar em ${formatDateTime(scheduledAt)}, horário de Brasília.`,
          );
          onDone();
        },
        onError: (error) => {
          const code = isApiError(error) ? error.code : null;
          if (code === 'PUBLICATION_INVALID_STATE') {
            // A situação mudou (começou a sair, foi cancelada): o formulário perdeu o sentido.
            onInvalidState(errorMessage(error));
            onDone();
          } else if (code === 'SCHEDULE_IN_PAST') {
            setTimeError(errorMessage(error));
          } else if (isApiError(error) && code === 'VALIDATION_ERROR' && error.fieldMessage('scheduledAt')) {
            setDayError(error.fieldMessage('scheduledAt'));
          } else {
            setFailure(errorMessage(error));
          }
        },
      },
    );
  };

  return (
    <form id={formId} noValidate onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Data (horário de Brasília)" required error={dayError}>
          <Input
            type="date"
            min={appDay(openedAt)}
            value={fields.day}
            onChange={(event) => {
              setFields((current) => ({ ...current, day: event.target.value }));
              setDayError(undefined);
            }}
          />
        </Field>
        <Field label="Hora (horário de Brasília)" required error={timeError}>
          <Input
            type="time"
            value={fields.time}
            onChange={(event) => {
              setFields((current) => ({ ...current, time: event.target.value }));
              setTimeError(undefined);
            }}
          />
        </Field>
      </div>
      <p className="micro-meta text-fg-muted">
        A data e a hora valem sempre no horário de Brasília, mesmo que este aparelho esteja em outro fuso. Todas as
        entregas que ainda não saíram passam para o novo horário.
      </p>
      <p role="status" data-part="schedule-preview" className="body-text text-fg">
        {preview ? `Vai ao ar em ${formatLongDate(preview)} às ${formatTime(preview)}, horário de Brasília.` : ''}
      </p>
      {failure ? <InlineAlert title="Não foi possível alterar a data">{failure}</InlineAlert> : null}
    </form>
  );
}

/**
 * Alterar a data e a hora de uma publicação agendada (PATCH /publications/:id). Mesma regra de quando se cria:
 * horário de Brasília e no futuro. Se a publicação já começou a sair, a API recusa e o detalhe explica.
 */
export function RescheduleDialog({ publication, open, onOpenChange, onInvalidState }: RescheduleDialogProps) {
  const formId = useId();
  const reschedule = useUpdatePublication();
  const close = () => onOpenChange(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (reschedule.isPending ? undefined : onOpenChange(next))}
      title="Alterar data e hora"
      description={
        publication.scheduledAt
          ? `Hoje esta publicação está agendada para ${formatDateTime(publication.scheduledAt)}.`
          : undefined
      }
      footer={
        <>
          <Button onClick={close} disabled={reschedule.isPending}>
            Voltar
          </Button>
          <Button type="submit" form={formId} variant="primary" loading={reschedule.isPending}>
            Salvar nova data
          </Button>
        </>
      }
    >
      <RescheduleForm
        formId={formId}
        publication={publication}
        reschedule={reschedule}
        onDone={close}
        onInvalidState={onInvalidState}
      />
    </Dialog>
  );
}
