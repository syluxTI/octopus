import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { Toaster } from '@/design-system';
import { createQueryClient } from '@/lib/query-client';
import { createAppRouter } from './router';

/** Provedores globais: dados (TanStack Query), roteador e avisos. */
export function App({ client, router }: { client?: QueryClient; router?: ReturnType<typeof createBrowserRouter> }) {
  const [queryClient] = useState(() => client ?? createQueryClient());
  const [appRouter] = useState(() => router ?? createAppRouter());
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={appRouter} />
      <Toaster />
    </QueryClientProvider>
  );
}
