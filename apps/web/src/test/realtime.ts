import type { RealtimeEvent } from '@octopus/shared';
import { act } from '@testing-library/react';
import { vi } from 'vitest';
import { FakeEventSource } from './fake-event-source';

/** Troca o EventSource por um dublê controlado pelo teste (desfaça com `vi.unstubAllGlobals()`). */
export function installFakeRealtime(): void {
  FakeEventSource.reset();
  vi.stubGlobal('EventSource', FakeEventSource);
}

/** A conexão do tempo real abriu. */
export function openRealtime(): void {
  act(() => FakeEventSource.last().open());
}

/** O servidor mandou um evento do contrato. */
export function emitRealtime(event: RealtimeEvent): void {
  act(() => FakeEventSource.last().emit(event.type, event));
}
