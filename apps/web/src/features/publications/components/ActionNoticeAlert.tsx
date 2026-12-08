import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { InlineAlert } from '@/design-system';
import type { ActionNotice } from '../action-errors';

export interface ActionNoticeAlertProps {
  notice: ActionNotice;
  onDismiss: () => void;
  className?: string;
}

/** Recusa de uma ação (reenviar, cancelar) dentro da página: o motivo, os perfis a reconectar e o caminho. */
export function ActionNoticeAlert({ notice, onDismiss, className }: ActionNoticeAlertProps) {
  return (
    <InlineAlert tone={notice.tone} title={notice.title} {...(className ? { className } : {})}>
      <p>{notice.message}</p>
      {notice.profiles.length > 0 ? (
        <ul aria-label="Perfis para reconectar" className="mt-1 list-disc pl-5">
          {notice.profiles.map((profile) => (
            <li key={profile.id}>
              <span className="font-semibold">{profile.label}</span>: {profile.reason}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
        {notice.reconnect ? (
          <Link to={PATHS.connections} className="font-semibold underline">
            Abrir Conexões
          </Link>
        ) : null}
        <button type="button" className="font-semibold underline" onClick={onDismiss}>
          Fechar aviso
        </button>
      </p>
    </InlineAlert>
  );
}
