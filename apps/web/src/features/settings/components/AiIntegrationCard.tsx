import { INTEGRATION_SOURCE_LABELS, type AiIntegration, type AiModelSource } from '@octopus/shared';
import { Sparkles } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Button, Card, ConfirmDialog, Field, InlineAlert, Input, notify, StatusPill } from '@/design-system';
import { errorMessage, isApiError } from '@/lib/api';
import {
  AI_FORM_FIELDS,
  checkAiForm,
  panelSavedText,
  SOURCE_TONE,
  splitApiError,
  waitText,
  type AiFieldErrors,
} from '../integration-form';
import { useClearAiIntegration, useSaveAiIntegration, useTestAiIntegration } from '../queries';
import { SecretInput } from './IntegrationFields';

const MODEL_SOURCE_TEXT: Record<AiModelSource, string> = {
  PANEL: 'escolhido aqui',
  ENV: 'definido no servidor',
  DEFAULT: 'padrão do sistema',
};

/** O que o teste da chave devolveu, pronto para a tela. */
interface TestOutcome {
  tone: 'info' | 'alert';
  title: string;
  message: string;
}

function testFailure(error: unknown): TestOutcome {
  if (isApiError(error) && error.code === 'RATE_LIMITED') {
    return {
      tone: 'alert',
      title: 'Muitos testes seguidos',
      message: error.retryAfterSeconds
        ? `Espere ${waitText(error.retryAfterSeconds)} para testar de novo.`
        : error.message,
    };
  }
  if (isApiError(error) && error.code === 'PROVIDER_NOT_CONFIGURED') {
    return { tone: 'alert', title: 'Não há chave para testar', message: error.message };
  }
  return { tone: 'alert', title: 'Não foi possível testar a chave', message: errorMessage(error) };
}

export interface AiIntegrationCardProps {
  ai: AiIntegration;
  className?: string;
}

/** Chave e modelo da IA que adapta o texto para cada rede: situação, gravação, apagamento e teste da chave. */
export function AiIntegrationCard({ ai, className }: AiIntegrationCardProps) {
  const titleId = useId();
  const save = useSaveAiIntegration();
  const clear = useClearAiIntegration();
  const test = useTestAiIntegration();

  const [apiKey, setApiKey] = useState('');
  // null = a pessoa não mexeu: o campo acompanha o modelo em uso.
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<AiFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [action, setAction] = useState<'save' | 'default-model' | null>(null);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | undefined>(undefined);
  const [outcome, setOutcome] = useState<TestOutcome | null>(null);
  // Remonta o campo da chave depois de gravar: ele volta vazio e oculto.
  const [keyVersion, setKeyVersion] = useState(0);
  const keyRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);

  const model = draftModel ?? ai.model;
  const check = checkAiForm(ai, apiKey, model);
  const dirty = check.hasKey || check.modelChanged;
  const busy = save.isPending || clear.isPending;
  const invalid = (dirty && check.body === null) || Boolean(serverErrors.apiKey ?? serverErrors.model);
  const shownErrors: AiFieldErrors = {
    apiKey: serverErrors.apiKey ?? (submitted || apiKey !== '' ? check.errors.apiKey : undefined),
    model: serverErrors.model ?? (submitted || draftModel !== null ? check.errors.model : undefined),
  };
  const panelKey = ai.source === 'PANEL';
  const panelModel = ai.modelSource === 'PANEL';

  const focusFirst = (errors: AiFieldErrors) => {
    if (errors.apiKey) keyRef.current?.focus();
    else if (errors.model) modelRef.current?.focus();
  };

  /** Esvazia a chave digitada (ela não fica na tela depois de gravada). */
  const dropKey = () => {
    setApiKey('');
    setKeyVersion((current) => current + 1);
  };

  const resetDraft = () => {
    dropKey();
    setDraftModel(null);
    setSubmitted(false);
    setServerErrors({});
    setFormError(null);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    if (invalid) {
      focusFirst({ ...check.errors, ...serverErrors });
      return;
    }
    if (!check.body) return;
    const { hasKey, modelChanged } = check;
    setFormError(null);
    setAction('save');
    save.mutate(check.body, {
      onSuccess: () => {
        resetDraft();
        setOutcome(null);
        // Solta a mutação: o corpo enviado (com a chave) não fica guardado.
        save.reset();
        notify.success(
          hasKey && modelChanged ? 'Chave e modelo da IA gravados' : hasKey ? 'Chave da IA gravada' : 'Modelo da IA gravado',
          'Passam a valer em poucos segundos.',
        );
      },
      onError: (error) => {
        const { fieldErrors, message } = splitApiError(error, AI_FORM_FIELDS);
        setServerErrors(fieldErrors);
        setFormError(message);
        focusFirst(fieldErrors);
      },
    });
  };

  /** PUT com `model: null`: volta ao modelo do servidor ou ao padrão do sistema. A chave digitada não é enviada. */
  const backToDefaultModel = () => {
    if (busy) return;
    setFormError(null);
    setAction('default-model');
    save.mutate(
      { model: null },
      {
        onSuccess: (saved) => {
          setDraftModel(null);
          setServerErrors((current) => ({ ...current, model: undefined }));
          setOutcome(null);
          save.reset();
          notify.success('Modelo padrão de volta', typeof saved?.model === 'string' ? `Modelo em uso: ${saved.model}.` : undefined);
        },
        onError: (error) => setFormError(errorMessage(error)),
      },
    );
  };

  const confirmClear = () => {
    if (busy) return;
    setClearError(undefined);
    clear.mutate(undefined, {
      onSuccess: () => {
        resetDraft();
        setOutcome(null);
        setClearing(false);
        notify.success(
          'Chave e modelo da IA apagados daqui',
          !panelKey
            ? 'O modelo voltou ao do servidor ou ao padrão do sistema.'
            : ai.envFallback
              ? 'A chave configurada no servidor voltou a valer.'
              : 'A adaptação por IA ficou desligada: o texto-base é copiado para cada rede.',
        );
      },
      onError: (error) => setClearError(errorMessage(error)),
    });
  };

  const runTest = () => {
    if (test.isPending) return;
    setOutcome(null);
    test.mutate(undefined, {
      onSuccess: (result) =>
        setOutcome(
          result.ok
            ? { tone: 'info', title: 'Teste aprovado', message: result.message }
            : { tone: 'alert', title: 'O teste não passou', message: result.message },
        ),
      onError: (error) => setOutcome(testFailure(error)),
    });
  };

  const situation =
    ai.source === 'PANEL'
      ? panelSavedText(ai.updatedAt, ai.updatedBy)
      : ai.source === 'ENV'
        ? 'A chave da IA vem do servidor, onde foi configurada na instalação. Se você gravar uma aqui, a daqui passa a valer no lugar dela.'
        : 'Nenhuma chave da IA configurada: a adaptação automática está desligada.';

  const keyHint =
    panelKey && ai.keySet
      ? 'Já existe uma chave gravada, e ela não é exibida. Deixe em branco para manter a atual, ou cole outra para trocar.'
      : ai.source === 'ENV'
        ? 'Em uso: a chave do servidor. Cole outra aqui se quiser trocar.'
        : 'Cole a chave criada no Console da Anthropic, na área de chaves de API (API keys). Depois de gravada, ela não volta a ser exibida.';

  const testNote = !ai.keySet
    ? 'Grave uma chave para poder testar.'
    : dirty
      ? 'Salve as mudanças antes de testar: o teste confere a chave e o modelo já gravados.'
      : 'Confere com a Anthropic se a chave em uso é aceita e se o modelo existe.';

  return (
    <Card as="section" aria-labelledby={titleId} data-source={ai.source} className={className}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="inline-grid size-circle shrink-0 place-items-center rounded-pill border border-line text-fg">
            <Sparkles className="size-4 stroke-[1.5]" />
          </span>
          <div className="min-w-0">
            <h3 id={titleId} className="section-title text-fg">
              Inteligência artificial
            </h3>
            <p className="micro-meta text-fg-muted">Chave da Anthropic (Claude), que adapta o texto para cada rede</p>
          </div>
        </div>
        <StatusPill tone={SOURCE_TONE[ai.source]}>{INTEGRATION_SOURCE_LABELS[ai.source]}</StatusPill>
      </div>

      <p data-part="situation" className="body-text mt-3 text-fg-muted">
        {situation}
      </p>
      <p className="body-text mt-2 text-fg-muted">
        Sem chave, o Octopus continua funcionando: ele copia o texto-base para cada rede, sem adaptar.
      </p>

      <form noValidate autoComplete="off" onSubmit={onSubmit} className="mt-5 flex flex-col gap-4">
        {formError ? <InlineAlert>{formError}</InlineAlert> : null}

        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Field label="Chave da IA (API key)" hint={keyHint} error={shownErrors.apiKey} required={!ai.keySet}>
            <SecretInput
              key={keyVersion}
              ref={keyRef}
              subject="a chave da IA"
              value={apiKey}
              placeholder={panelKey && ai.keySet ? 'Chave gravada' : undefined}
              onChange={(event) => {
                setApiKey(event.target.value);
                setServerErrors((current) => ({ ...current, apiKey: undefined }));
              }}
            />
          </Field>

          <div className="flex min-w-0 flex-col items-start gap-2">
            <Field
              className="w-full"
              label="Modelo"
              hint={
                <>
                  Em uso: <span className="font-medium text-fg">{ai.model}</span> ({MODEL_SOURCE_TEXT[ai.modelSource]}).
                  {ai.modelSource === 'DEFAULT' ? null : ` O padrão do sistema é ${ai.defaultModel}.`} Só troque se
                  souber o nome exato do modelo: um nome errado faz a adaptação falhar.
                </>
              }
              error={shownErrors.model}
            >
              <Input
                ref={modelRef}
                value={model}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onChange={(event) => {
                  setDraftModel(event.target.value);
                  setServerErrors((current) => ({ ...current, model: undefined }));
                }}
              />
            </Field>
            {panelModel ? (
              <Button
                size="sm"
                variant="secondary"
                loading={save.isPending && action === 'default-model'}
                disabled={clear.isPending || (save.isPending && action !== 'default-model')}
                onClick={backToDefaultModel}
              >
                Voltar ao modelo padrão
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="submit"
            variant="primary"
            aria-label="Salvar a chave e o modelo da IA"
            loading={save.isPending && action === 'save'}
            disabled={!dirty || invalid || clear.isPending || (save.isPending && action !== 'save')}
          >
            Salvar
          </Button>
          {dirty ? (
            <Button variant="ghost" aria-label="Desfazer as mudanças da IA" disabled={busy} onClick={resetDraft}>
              Desfazer
            </Button>
          ) : null}
          {panelKey || panelModel ? (
            <Button
              variant="ghost"
              className="text-alert-ink"
              aria-label="Apagar o que foi gravado aqui para a IA"
              disabled={busy}
              onClick={() => {
                setClearError(undefined);
                setClearing(true);
              }}
            >
              Apagar o que foi gravado aqui
            </Button>
          ) : null}
        </div>
      </form>

      <div className="mt-5 flex flex-col gap-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="secondary" loading={test.isPending} disabled={!ai.keySet || dirty || busy} onClick={runTest}>
            Testar chave
          </Button>
          <p className="micro-meta min-w-0 flex-1 basis-56 text-fg-muted">{testNote}</p>
        </div>
        {outcome ? (
          <InlineAlert tone={outcome.tone} title={outcome.title}>
            {outcome.message}
          </InlineAlert>
        ) : null}
      </div>

      <ConfirmDialog
        open={clearing}
        onOpenChange={(next) => (next ? undefined : setClearing(false))}
        title="Apagar o que foi gravado aqui para a IA?"
        description={
          panelKey ? (
            <>
              <p>
                {ai.envFallback
                  ? 'A chave da IA configurada no servidor volta a valer.'
                  : 'O Octopus fica sem chave da IA: a adaptação automática é desligada e o texto-base passa a ser copiado para cada rede.'}
              </p>
              {panelModel ? (
                <p className="mt-2">O modelo escolhido aqui também é apagado: volta o do servidor ou o padrão do sistema.</p>
              ) : null}
            </>
          ) : (
            <p>
              Aqui só está gravado o modelo. Ele é apagado e volta o do servidor ou o padrão do sistema; a chave em uso
              não muda.
            </p>
          )
        }
        confirmLabel="Apagar"
        tone="danger"
        loading={clear.isPending}
        error={clearError}
        onConfirm={confirmClear}
      />
    </Card>
  );
}
