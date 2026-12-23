import {
  MAX_FACEBOOK_PAGES_PER_BLOCK,
  NETWORK_LABELS,
  type Block,
  type Connection,
  type Network,
} from '@octopus/shared';
import { Clock, Ellipsis, LogIn, RefreshCw, Unplug } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import {
  Avatar,
  Button,
  ConnectionStatusPill,
  formatDate,
  formatRelativeDateTime,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  NetworkBadge,
  notify,
} from '@/design-system';
import { useSession } from '@/features/auth/session';
import { errorMessage } from '@/lib/api';
import {
  connectionOf,
  handleOf,
  needsAttention,
  reconnectDeadline,
  statusReasonOf,
  visibleProfiles,
} from '../connection-view';
import { goToOfficialLogin, INVALID_LOGIN_ADDRESS_MESSAGE, useLeavingForLogin } from '../official-login';
import { useAuthorizeConnection, useCheckConnection, useReconnectConnection } from '../queries';
import { ProfileRow } from './ProfileRow';

const NOT_CONFIGURED = 'Não configurada neste servidor';

/**
 * Quem resolve uma rede sem aplicativo configurado: o ADMIN cadastra as chaves em Configurações → Integrações;
 * o Cliente procura o administrador.
 */
function NotConfiguredHelp({ label, linkClassName }: { label: string; linkClassName: string }) {
  const { isAdmin } = useSession();
  if (!isAdmin) return <>Peça ao administrador do Octopus para cadastrar o aplicativo do {label}.</>;
  return (
    <>
      Cadastre o aplicativo do {label} em{' '}
      <Link to={PATHS.settingsIntegrations} className={linkClassName}>
        Configurações → Integrações
      </Link>
      .
    </>
  );
}

interface AvailableProps {
  block: Block;
  network: Network;
  configured: boolean;
  titleId: string;
}

/** Rede ainda sem conta neste bloco: "Conectar" leva ao login oficial (RF-19). */
function AvailableNetwork({ block, network, configured, titleId }: AvailableProps) {
  const label = NETWORK_LABELS[network];
  const authorize = useAuthorizeConnection();
  // Depois que o navegador começa a sair para a rede, o botão continua em espera (sem segundo clique) até a
  // página sair de fato — ou até ficar claro que a pessoa continuou aqui.
  const [leaving, markLeaving] = useLeavingForLogin();

  const connect = () => {
    if (authorize.isPending || leaving) return;
    const failed = `Não foi possível abrir o login do ${label}`;
    authorize.mutate(
      { blockId: block.id, network },
      {
        onSuccess: ({ authorizeUrl }) => {
          if (goToOfficialLogin(authorizeUrl)) markLeaving();
          else notify.error(failed, INVALID_LOGIN_ADDRESS_MESSAGE);
        },
        onError: (error) => notify.error(failed, errorMessage(error)),
      },
    );
  };

  return (
    <div className="flex items-start gap-3">
      <NetworkBadge network={network} className={configured ? undefined : 'opacity-45'} />
      {/* Em telas estreitas o botão desce, mas continua alinhado ao texto (e não sob o selo). */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
        <div className="min-w-0 flex-1 basis-52">
          <h3 id={titleId} className="card-label text-fg">
            {label}
          </h3>
          {configured ? (
            <p className="micro-meta text-fg-muted">
              Não conectado. O login é feito na página oficial do {label}
              {network === 'FACEBOOK' ? `; depois você escolhe até ${MAX_FACEBOOK_PAGES_PER_BLOCK} fanpages.` : '.'}
            </p>
          ) : (
            <p className="micro-meta text-fg-muted">
              <span className="font-medium text-fg">{NOT_CONFIGURED}.</span>{' '}
              <NotConfiguredHelp label={label} linkClassName="font-semibold text-fg underline" />
            </p>
          )}
        </div>
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Conectar ${label} ao bloco ${block.name}`}
          disabled={!configured}
          loading={authorize.isPending || leaving}
          onClick={connect}
        >
          Conectar
        </Button>
      </div>
    </div>
  );
}

interface ConnectedProps {
  block: Block;
  connection: Connection;
  configured: boolean;
  now: number;
  titleId: string;
  onChoosePages: (connection: Connection) => void;
  onDisconnect: (connection: Connection) => void;
}

/** Rede conectada: conta, situação (RF-20), prazo para reconectar, ações e os perfis com seus interruptores. */
function ConnectedNetwork({ block, connection, configured, now, titleId, onChoosePages, onDisconnect }: ConnectedProps) {
  const network = connection.network;
  const label = NETWORK_LABELS[network];
  const attention = needsAttention(connection.status);
  const reconnect = useReconnectConnection();
  const check = useCheckConnection();
  const [leaving, markLeaving] = useLeavingForLogin();
  const reconnecting = reconnect.isPending || leaving;

  const profiles = visibleProfiles(connection);
  const handle = handleOf(connection.username);
  // Só Facebook: o acesso da CONTA venceu. As fanpages escolhidas continuam publicando (cada uma tem o seu
  // token); só listar e trocar fanpages depende de reconectar. É aviso, não pendência.
  const accountAccessExpired = network === 'FACEBOOK' && connection.accountAccessExpired;
  // Com a conexão já expirada ou com erro, o painel de alerta é quem pede a reconexão: o prazo não se repete.
  const deadline = !attention && connection.reconnectBy ? reconnectDeadline(connection.reconnectBy, now) : null;

  const startReconnect = () => {
    if (reconnecting) return;
    const failed = `Não foi possível abrir o login do ${label}`;
    reconnect.mutate(connection.id, {
      onSuccess: ({ authorizeUrl }) => {
        if (goToOfficialLogin(authorizeUrl)) markLeaving();
        else notify.error(failed, INVALID_LOGIN_ADDRESS_MESSAGE);
      },
      onError: (error) => notify.error(failed, errorMessage(error)),
    });
  };

  const runCheck = () => {
    if (check.isPending) return;
    check.mutate(connection.id, {
      onSuccess: (checked) => {
        if (needsAttention(checked.status)) {
          notify.error(
            `${label}: conexão ${checked.status === 'EXPIRED' ? 'expirada' : 'com erro'}`,
            statusReasonOf(checked.status, checked.statusReason),
          );
        } else {
          notify.success(`${label}: conexão ativa`, 'A rede confirmou o acesso agora.');
        }
      },
      onError: (error) => notify.error(`Não foi possível verificar o ${label}`, errorMessage(error)),
    });
  };

  return (
    <>
      <div className="flex items-start gap-3">
        <NetworkBadge network={network} alert={attention} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h3 id={titleId} className="card-label text-fg">
              {label}
            </h3>
            <ConnectionStatusPill status={connection.status} size="sm" />
          </div>
          <div data-part="account" className="mt-1.5 flex min-w-0 items-center gap-2">
            <Avatar size="sm" name={connection.displayName} src={connection.avatarUrl} decorative />
            <p className="body-text min-w-0 truncate text-fg">
              {connection.displayName}
              {handle ? <span className="text-fg-muted"> {handle}</span> : null}
            </p>
          </div>
          <p className="micro-meta mt-1 text-fg-muted">
            Conectada em {formatDate(connection.connectedAt)}
            {connection.lastCheckedAt
              ? ` · verificada ${formatRelativeDateTime(connection.lastCheckedAt, now)}`
              : ' · ainda não verificada'}
          </p>
          {deadline ? (
            deadline.soon ? (
              // Aviso (tom âmbar): ainda não é pendência, então não usa o laranja de alerta.
              <p
                data-part="deadline"
                data-soon="true"
                className="micro-meta mt-1.5 inline-flex max-w-full items-start gap-1.5 rounded-inner bg-warm-soft px-2.5 py-1 font-medium text-fg"
              >
                <Clock aria-hidden="true" className="mt-px size-3.5 shrink-0 stroke-[1.75]" />
                <span>{deadline.text}</span>
              </p>
            ) : (
              <p data-part="deadline" className="micro-meta mt-0.5 text-fg-muted">
                {deadline.text}
              </p>
            )
          ) : null}
        </div>
        <Menu>
          <MenuTrigger asChild>
            <IconButton label={`Ações do ${label} no bloco ${block.name}`} icon={<Ellipsis />} loading={check.isPending} />
          </MenuTrigger>
          <MenuContent>
            <MenuItem disabled={check.isPending} onSelect={runCheck}>
              <RefreshCw aria-hidden="true" />
              Verificar agora
            </MenuItem>
            <MenuItem disabled={!configured || reconnecting} onSelect={startReconnect}>
              <LogIn aria-hidden="true" />
              Reconectar
            </MenuItem>
            <MenuSeparator />
            <MenuItem tone="danger" onSelect={() => onDisconnect(connection)}>
              <Unplug aria-hidden="true" />
              Desconectar
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>

      {attention ? (
        <div
          data-part="attention"
          className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-inner bg-alert-soft px-4 py-3 sm:ml-12"
        >
          <p className="body-text min-w-0 flex-1 basis-56 text-alert-ink">
            <span className="sr-only">Atenção: </span>
            {statusReasonOf(connection.status, connection.statusReason)}
            {configured ? null : (
              <>
                {` O ${label} não está configurado neste servidor: não é possível reconectar agora. `}
                <NotConfiguredHelp label={label} linkClassName="font-semibold underline" />
              </>
            )}
          </p>
          <Button
            size="sm"
            variant="primary"
            aria-label={`Reconectar ${label} do bloco ${block.name}`}
            disabled={!configured}
            loading={reconnecting}
            onClick={startReconnect}
          >
            Reconectar
          </Button>
        </div>
      ) : null}

      {accountAccessExpired && !attention ? (
        // Tom âmbar, sem o laranja de alerta: nada deixou de ser publicado.
        <div
          data-part="account-access"
          className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-inner bg-warm-soft px-4 py-3 sm:ml-12"
        >
          <p className="body-text min-w-0 flex-1 basis-56 text-fg">
            O acesso da conta do Facebook venceu. As fanpages escolhidas continuam publicando; para listar ou trocar
            fanpages, reconecte: na volta do login, a escolha de fanpages abre sozinha.
            {configured ? null : (
              <>
                {` O ${label} não está configurado neste servidor: não é possível reconectar agora. `}
                <NotConfiguredHelp label={label} linkClassName="font-semibold underline" />
              </>
            )}
          </p>
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Reconectar ${label} do bloco ${block.name}`}
            disabled={!configured}
            loading={reconnecting}
            onClick={startReconnect}
          >
            Reconectar
          </Button>
        </div>
      ) : null}

      <div className="mt-3 sm:pl-12">
        {network === 'FACEBOOK' ? (
          <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="micro-meta text-fg-muted">
              Fanpages:{' '}
              <span className="tabular font-medium text-fg">
                {profiles.length} de {MAX_FACEBOOK_PAGES_PER_BLOCK}
              </span>
            </p>
            {/* Com o acesso da conta vencido, a lista de fanpages só abre depois do login: o botão vai direto para ele. */}
            <Button
              size="sm"
              variant={profiles.length === 0 ? 'primary' : 'secondary'}
              aria-label={
                accountAccessExpired
                  ? `Escolher fanpages do bloco ${block.name} (reconectar o Facebook antes)`
                  : `Escolher fanpages do bloco ${block.name}`
              }
              disabled={accountAccessExpired && !configured}
              loading={accountAccessExpired && reconnecting}
              onClick={() => (accountAccessExpired ? startReconnect() : onChoosePages(connection))}
            >
              Escolher fanpages
            </Button>
          </div>
        ) : null}
        {profiles.length > 0 ? (
          <ul aria-label={`Perfis do ${label} no bloco ${block.name}`} className="flex list-none flex-col gap-2">
            {profiles.map((profile) => (
              <ProfileRow key={profile.id} profile={profile} connectionNeedsAttention={attention} />
            ))}
          </ul>
        ) : (
          <p className="micro-meta text-fg-muted">
            {network === 'FACEBOOK'
              ? `Nenhuma fanpage escolhida. Escolha até ${MAX_FACEBOOK_PAGES_PER_BLOCK} para publicar no Facebook por este bloco.`
              : 'Esta conta ainda não tem perfil para receber publicações. Use “Verificar agora” para consultar a rede de novo.'}
          </p>
        )}
      </div>
    </>
  );
}

export interface NetworkRowProps {
  block: Block;
  network: Network;
  /** false = rede sem credenciais de aplicativo neste servidor (GET /config → networksConfigured). */
  configured: boolean;
  /** Momento da última leitura dos dados: base de "hoje/ontem" e do prazo para reconectar. */
  now: number;
  onChoosePages: (connection: Connection) => void;
  onDisconnect: (connection: Connection) => void;
}

/** Linha de uma rede dentro do bloco: conectada (conta, situação, perfis) ou pronta para conectar. */
export function NetworkRow({ block, network, configured, now, onChoosePages, onDisconnect }: NetworkRowProps) {
  const titleId = useId();
  const connection = connectionOf(block, network);
  return (
    <li className="py-4 first:pt-0 last:pb-0">
      <div
        role="group"
        aria-labelledby={titleId}
        data-network={network}
        data-state={connection ? connection.status : configured ? 'DISCONNECTED' : 'NOT_CONFIGURED'}
      >
        {connection ? (
          <ConnectedNetwork
            key={connection.id}
            block={block}
            connection={connection}
            configured={configured}
            now={now}
            titleId={titleId}
            onChoosePages={onChoosePages}
            onDisconnect={onDisconnect}
          />
        ) : (
          <AvailableNetwork block={block} network={network} configured={configured} titleId={titleId} />
        )}
      </div>
    </li>
  );
}
