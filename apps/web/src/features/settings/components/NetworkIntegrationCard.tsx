import {
  INTEGRATION_SOURCE_LABELS,
  NETWORK_APP_FIELD_LABELS,
  NETWORK_LABELS,
  type NetworkIntegration,
  type SaveNetworkIntegrationRequest,
} from '@octopus/shared';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Button, Card, ConfirmDialog, Field, InlineAlert, Input, NetworkBadge, notify, StatusPill } from '@/design-system';
import { errorMessage } from '@/lib/api';
import {
  checkNetworkForm,
  NETWORK_FORM_FIELDS,
  panelSavedText,
  reconnectWarning,
  SOURCE_TONE,
  splitApiError,
  type NetworkFieldErrors,
} from '../integration-form';
import { NETWORK_GUIDES } from '../integration-guides';
import { useClearNetworkIntegration, useSaveNetworkIntegration } from '../queries';
import { CopyableValue, SecretInput } from './IntegrationFields';

export interface NetworkIntegrationCardProps {
  integration: NetworkIntegration;
  /** Simulação das redes ligada no servidor: a chave fica gravada, mas ainda não é usada. */
  simulation: boolean;
}

/** Aplicativo de uma rede: situação, identificador, chave secreta, endereço de retorno e onde achar as chaves. */
export function NetworkIntegrationCard({ integration, simulation }: NetworkIntegrationCardProps) {
  const { network, source, connectedAccounts } = integration;
  const label = NETWORK_LABELS[network];
  const names = NETWORK_APP_FIELD_LABELS[network];
  const guide = NETWORK_GUIDES[network];
  const titleId = useId();
  const save = useSaveNetworkIntegration();
  const clear = useClearNetworkIntegration();

  // null = a pessoa não mexeu: o campo acompanha o identificador em uso.
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftConfig, setDraftConfig] = useState<string | null>(null);
  const [secret, setSecret] = useState('');
  const [secretTouched, setSecretTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<NetworkFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'replace' | 'clear' | null>(null);
  const [clearError, setClearError] = useState<string | undefined>(undefined);
  // Remonta o campo do segredo depois de gravar: ele volta vazio e oculto.
  const [secretVersion, setSecretVersion] = useState(0);
  const [guideOpen, setGuideOpen] = useState(source === 'NONE');
  const idRef = useRef<HTMLInputElement>(null);
  const configRef = useRef<HTMLInputElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);

  const clientId = draftId ?? integration.clientId ?? '';
  const configId = draftConfig ?? integration.configId ?? '';
  const check = checkNetworkForm(integration, clientId, secret, configId);
  const dirty = check.idChanged || check.configChanged || secret.trim() !== '';
  const busy = save.isPending || clear.isPending;
  const invalid = check.body === null || Boolean(serverErrors.clientId ?? serverErrors.configId ?? serverErrors.clientSecret);
  // "Salvar" fica desligado enquanto há erro, então o motivo precisa estar à vista sem depender de um envio:
  // o identificador acusa o erro assim que algo é digitado no cartão; a chave secreta, depois que a pessoa passa
  // por ela (antes disso, a ajuda do campo já diz quando ela é obrigatória) ou, na hora, quando trocar o
  // identificador de um aplicativo já gravado passa a exigi-la.
  const shownErrors: NetworkFieldErrors = {
    clientId: serverErrors.clientId ?? (submitted || dirty || draftId !== null ? check.errors.clientId : undefined),
    configId: serverErrors.configId ?? (submitted || draftConfig !== null ? check.errors.configId : undefined),
    clientSecret:
      serverErrors.clientSecret ??
      (submitted || secretTouched || (check.idChanged && check.panelHasSecret) ? check.errors.clientSecret : undefined),
  };

  const focusFirst = (errors: NetworkFieldErrors) => {
    if (errors.clientId) idRef.current?.focus();
    else if (errors.configId) configRef.current?.focus();
    else if (errors.clientSecret) secretRef.current?.focus();
  };

  /** Esvazia o que foi digitado, inclusive a chave secreta. */
  const resetDraft = () => {
    setDraftId(null);
    setDraftConfig(null);
    setSecret('');
    setSecretTouched(false);
    setSubmitted(false);
    setServerErrors({});
    setFormError(null);
    setSecretVersion((current) => current + 1);
  };

  const send = (body: SaveNetworkIntegrationRequest) => {
    if (busy) return;
    setFormError(null);
    save.mutate(
      { network, body },
      {
        onSuccess: () => {
          resetDraft();
          setConfirming(null);
          // Solta a mutação: o corpo enviado (com a chave secreta) não fica guardado.
          save.reset();
          notify.success(
            `Chaves do ${label} gravadas`,
            simulation
              ? 'Elas passam a valer quando a simulação for desligada no servidor.'
              : 'Passam a valer em poucos segundos.',
          );
        },
        onError: (error) => {
          setConfirming(null);
          const { fieldErrors, message } = splitApiError(error, NETWORK_FORM_FIELDS);
          setServerErrors(fieldErrors);
          setFormError(message);
          focusFirst(fieldErrors);
        },
      },
    );
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setSubmitted(true);
    if (invalid || !check.body) {
      focusFirst({ ...check.errors, ...serverErrors });
      return;
    }
    if (!dirty) return;
    // As contas conectadas pertencem ao aplicativo em uso: trocar de aplicativo pede confirmação.
    if (check.idChanged && integration.clientId !== null && connectedAccounts > 0) {
      setConfirming('replace');
      return;
    }
    send(check.body);
  };

  const confirmClear = () => {
    if (busy) return;
    setClearError(undefined);
    clear.mutate(network, {
      onSuccess: () => {
        resetDraft();
        setConfirming(null);
        notify.success(
          `Chaves do ${label} apagadas`,
          integration.envFallback ? 'A chave configurada no servidor voltou a valer.' : `O ${label} ficou sem configuração.`,
        );
      },
      onError: (error) => setClearError(errorMessage(error)),
    });
  };

  const situation =
    source === 'PANEL'
      ? panelSavedText(integration.updatedAt, integration.updatedBy)
      : source === 'ENV'
        ? `A chave do ${label} vem do servidor, onde foi configurada na instalação. Se você gravar uma aqui, a daqui passa a valer no lugar dela.`
        : `Sem chave, ainda não dá para conectar contas do ${label}. Preencha os campos abaixo e salve.`;

  const secretHint = check.panelHasSecret
    ? check.idChanged
      ? 'A chave gravada pertence ao aplicativo anterior.'
      : 'Já existe uma chave secreta gravada, e ela não é exibida. Deixe em branco para manter a atual, ou cole outra para trocar.'
    : source === 'ENV'
      ? 'Para gravar aqui, cole também a chave secreta: a que está no servidor não é copiada.'
      : 'Obrigatória. Depois de gravada, ela não volta a ser exibida.';

  return (
    <Card as="section" aria-labelledby={titleId} data-network={network} data-source={source} className="flex min-w-0 flex-col">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-3">
          <NetworkBadge network={network} />
          <div className="min-w-0">
            <h3 id={titleId} className="section-title text-fg">
              {label}
            </h3>
            <p className="micro-meta text-fg-muted">{names.app}</p>
          </div>
        </div>
        <StatusPill tone={SOURCE_TONE[source]}>{INTEGRATION_SOURCE_LABELS[source]}</StatusPill>
      </div>

      <p data-part="situation" className="body-text mt-3 text-fg-muted">
        {situation}
      </p>
      {source !== 'NONE' && !integration.configured ? (
        <p className="body-text mt-2 font-medium text-alert-ink">
          Falta a chave secreta: enquanto ela não for gravada, não dá para conectar contas do {label}.
        </p>
      ) : null}

      <form noValidate autoComplete="off" onSubmit={onSubmit} className="mt-5 flex flex-1 flex-col gap-4">
        {formError ? <InlineAlert>{formError}</InlineAlert> : null}

        <Field label={names.clientId} error={shownErrors.clientId} required>
          <Input
            ref={idRef}
            value={clientId}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => {
              setDraftId(event.target.value);
              setServerErrors((current) => ({ ...current, clientId: undefined }));
            }}
          />
        </Field>

        {names.configId ? (
          <Field
            label={names.configId}
            hint="O número da configuração criada no painel da Meta. Não é segredo."
            error={shownErrors.configId}
            required
          >
            <Input
              ref={configRef}
              value={configId}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => {
                setDraftConfig(event.target.value);
                setServerErrors((current) => ({ ...current, configId: undefined }));
              }}
            />
          </Field>
        ) : null}

        <Field label={names.clientSecret} hint={secretHint} error={shownErrors.clientSecret} required={check.secretRequired}>
          <SecretInput
            key={secretVersion}
            ref={secretRef}
            subject={`a chave secreta do ${label}`}
            value={secret}
            placeholder={check.panelHasSecret && !check.idChanged ? 'Chave secreta gravada' : undefined}
            onBlur={() => setSecretTouched(true)}
            onChange={(event) => {
              setSecret(event.target.value);
              setSecretTouched(true);
              setServerErrors((current) => ({ ...current, clientSecret: undefined }));
            }}
          />
        </Field>

        <CopyableValue
          label="Endereço de retorno"
          value={integration.redirectUri}
          copyLabel={`Copiar o endereço de retorno do ${label}`}
          hint={`Este endereço precisa estar cadastrado no aplicativo, senão o login do ${label} é recusado. ${guide.redirectHint}`}
        />

        <details
          open={guideOpen}
          onToggle={(event) => setGuideOpen(event.currentTarget.open)}
          className="rounded-inner border border-line bg-canvas px-4 py-3"
        >
          <summary className="card-label cursor-pointer text-fg">Onde encontro estas chaves?</summary>
          <div className="body-text mt-2 flex flex-col gap-2 text-fg-muted">
            <p>
              No portal <span className="font-medium text-fg">{guide.portal}</span>:
            </p>
            <ol className="flex list-decimal flex-col gap-1 pl-5">
              {guide.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            <p>
              <a href={guide.link.href} target="_blank" rel="noreferrer noopener" className="font-semibold text-fg underline">
                {guide.link.label}
                <span className="sr-only"> (abre em outra aba)</span>
              </a>
            </p>
          </div>
        </details>

        <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
          <Button
            type="submit"
            variant="primary"
            aria-label={`Salvar as chaves do ${label}`}
            loading={save.isPending}
            disabled={!dirty || invalid || clear.isPending}
          >
            Salvar
          </Button>
          {dirty ? (
            <Button variant="ghost" aria-label={`Desfazer as mudanças do ${label}`} disabled={busy} onClick={resetDraft}>
              Desfazer
            </Button>
          ) : null}
          {source === 'PANEL' ? (
            <Button
              variant="ghost"
              className="text-alert-ink"
              aria-label={`Apagar o que foi gravado aqui para o ${label}`}
              disabled={busy}
              onClick={() => {
                setClearError(undefined);
                setConfirming('clear');
              }}
            >
              Apagar o que foi gravado aqui
            </Button>
          ) : null}
        </div>
      </form>

      <ConfirmDialog
        open={confirming === 'replace'}
        onOpenChange={(next) => (next ? undefined : setConfirming(null))}
        title={`Trocar o aplicativo do ${label}?`}
        description={
          <>
            <p>Você mudou o identificador: o Octopus passa a usar outro aplicativo do {label}.</p>
            <p className="mt-2">{reconnectWarning(label, connectedAccounts)}</p>
          </>
        }
        confirmLabel="Trocar e salvar"
        loading={save.isPending}
        onConfirm={() => (check.body ? send(check.body) : setConfirming(null))}
      />

      <ConfirmDialog
        open={confirming === 'clear'}
        onOpenChange={(next) => (next ? undefined : setConfirming(null))}
        title={`Apagar as chaves do ${label} gravadas aqui?`}
        description={
          <>
            <p>
              {integration.envFallback
                ? `A chave do ${label} configurada no servidor volta a valer.`
                : `O ${label} fica sem configuração e não dá para conectar contas novas.`}
            </p>
            {connectedAccounts > 0 ? <p className="mt-2">{reconnectWarning(label, connectedAccounts)}</p> : null}
          </>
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
