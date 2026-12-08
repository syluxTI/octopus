import { useMemo, type ReactNode } from 'react';
import { RealtimeContext, useRealtime, type UseRealtimeOptions } from './use-realtime';

/** Monta a conexão do tempo real e a oferece às telas (`useRealtimeEvent`, `useRealtimeStatus`). */
export function RealtimeProvider({ children, ...options }: UseRealtimeOptions & { children: ReactNode }) {
  const handle = useRealtime(options);
  const value = useMemo(
    () => ({ client: handle.client, status: handle.status, workspaceId: options.workspaceId ?? null }),
    [handle.client, handle.status, options.workspaceId],
  );
  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}
