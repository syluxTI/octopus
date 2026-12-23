import { WORKSPACE_HEADER } from '@octopus/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { setSelectedWorkspaceId } from '@/lib/workspace';
import { WS_OTHER } from '@/test/fixtures';
import { createTestQueryClient } from '@/test/render';
import { API, apiError, server } from '@/test/server';
import { BATCH_ID, batchFixture } from './fixtures';
import { usePublicationBatch } from './queries';

describe('leituras do acompanhamento ao trocar de área de trabalho', () => {
  it('a leitura que saiu na área anterior não entrega a resposta dela à tela da área nova', async () => {
    const client = createTestQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const held: { workspace: string | null; release: () => void }[] = [];
    server.use(
      http.get(`*${API}/publications/batches/:batchId`, async ({ request }) => {
        const workspace = request.headers.get(WORKSPACE_HEADER);
        await new Promise<void>((resolve) => held.push({ workspace, release: resolve }));
        // O lote é da área da própria pessoa; na outra área ele não existe.
        return workspace === null ? HttpResponse.json(batchFixture()) : apiError(404, 'NOT_FOUND', 'Lote de publicações não encontrado.');
      }),
    );

    // Na própria área, a leitura do lote sai e ainda não voltou.
    const before = renderHook(() => usePublicationBatch(BATCH_ID), { wrapper });
    await waitFor(() => expect(held).toHaveLength(1));

    // O ADMIN troca de área: o cache da anterior é descartado e a página remonta no mesmo endereço.
    setSelectedWorkspaceId(WS_OTHER.id);
    void client.cancelQueries();
    client.removeQueries();
    before.unmount();
    const after = renderHook(() => usePublicationBatch(BATCH_ID), { wrapper });
    // A leitura da área nova sai por conta própria, sem esperar a da anterior.
    await waitFor(() => expect(held.map((read) => read.workspace)).toEqual([null, WS_OTHER.id]));

    // A resposta da área anterior chega atrasada: não aparece na tela da área nova.
    held[0]?.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(after.result.current.data).toBeUndefined();

    held[1]?.release();
    await waitFor(() => expect(after.result.current.isError).toBe(true));
    expect(after.result.current.data).toBeUndefined();
  });
});
