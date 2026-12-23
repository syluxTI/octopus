import { NETWORKS, type Block, type Connection, type Network } from '@octopus/shared';
import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useId } from 'react';
import {
  Card,
  IconButton,
  Menu,
  MenuContent,
  MenuItem,
  MenuTrigger,
  pluralize,
  StatusPill,
} from '@/design-system';
import { blockDomId, needsAttention, visibleProfiles } from '../connection-view';
import { NetworkRow } from './NetworkRow';

export interface BlockCardProps {
  block: Block;
  /** Redes com aplicativo configurado no servidor; null = ainda não se sabe (a API decide ao conectar). */
  networksConfigured: readonly Network[] | null;
  now: number;
  onRename: (block: Block) => void;
  onDelete: (block: Block) => void;
  onChoosePages: (block: Block, connection: Connection) => void;
  onDisconnect: (block: Block, connection: Connection) => void;
}

/** Cartão de um bloco de conexão (RF-16): nome próprio, ações do bloco e uma linha para cada rede. */
export function BlockCard({
  block,
  networksConfigured,
  now,
  onRename,
  onDelete,
  onChoosePages,
  onDisconnect,
}: BlockCardProps) {
  const titleId = useId();
  const attention = block.connections.filter((connection) => needsAttention(connection.status)).length;
  const profiles = block.connections.flatMap(visibleProfiles);
  const enabledProfiles = profiles.filter((profile) => profile.enabled).length;

  return (
    <Card
      as="section"
      id={blockDomId(block.id)}
      aria-labelledby={titleId}
      tabIndex={-1}
      data-block={block.id}
      className="min-w-0 scroll-mt-24"
    >
      <div className="mb-4 flex items-start justify-between gap-3 border-b border-line pb-4">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="section-title break-words text-fg">
            {block.name}
          </h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="micro-meta text-fg-muted">
              {block.connections.length} de {NETWORKS.length} redes conectadas
              {profiles.length > 0
                ? ` · ${enabledProfiles} de ${pluralize(profiles.length, 'perfil ligado', 'perfis ligados')}`
                : ''}
            </p>
            {attention > 0 ? (
              <StatusPill tone="alert" size="sm">
                {attention === 1 ? '1 conexão pede atenção' : `${attention} conexões pedem atenção`}
              </StatusPill>
            ) : null}
          </div>
        </div>
        <Menu>
          <MenuTrigger asChild>
            <IconButton label={`Ações do bloco ${block.name}`} icon={<Ellipsis />} />
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => onRename(block)}>
              <Pencil aria-hidden="true" />
              Renomear
            </MenuItem>
            <MenuItem tone="danger" onSelect={() => onDelete(block)}>
              <Trash2 aria-hidden="true" />
              Apagar bloco
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>

      <ul aria-label={`Redes do bloco ${block.name}`} className="list-none divide-y divide-line">
        {NETWORKS.map((network) => (
          <NetworkRow
            key={network}
            block={block}
            network={network}
            configured={networksConfigured === null || networksConfigured.includes(network)}
            now={now}
            onChoosePages={(connection) => onChoosePages(block, connection)}
            onDisconnect={(connection) => onDisconnect(block, connection)}
          />
        ))}
      </ul>
    </Card>
  );
}
