import { pageConflictSchema, type FacebookPageOption, type PageConflict } from '@octopus/shared';
import { z } from 'zod';

/** Regras do diálogo de fanpages (RF-17, RN-02) que não dependem de componente. */

/** Fanpages já escolhidas neste bloco, na ordem em que a API as lista. */
export function initialSelection(items: readonly FacebookPageOption[]): string[] {
  return items.filter((page) => page.selected).map((page) => page.externalId);
}

export type PageBlockedReason = 'OTHER_BLOCK' | 'NO_PERMISSION' | 'LIMIT';

/**
 * Por que uma fanpage não pode ser marcada agora (null = pode). Uma fanpage já marcada sempre pode ser
 * desmarcada, mesmo que tenha deixado de ser elegível.
 */
export function blockedReason(page: FacebookPageOption, checked: boolean, limitReached: boolean): PageBlockedReason | null {
  if (checked) return null;
  if (page.inOtherBlock) return 'OTHER_BLOCK';
  if (!page.canPublish) return 'NO_PERMISSION';
  if (limitReached) return 'LIMIT';
  return null;
}

export function sameSelection(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');
}

// ── PAGE_IN_ANOTHER_BLOCK → meta.pages ───────────────────────────────────────
const pageConflictsSchema = z.array(pageConflictSchema);

/** Lê `meta.pages` do erro PAGE_IN_ANOTHER_BLOCK (formato do contrato); fora do formato devolve lista vazia. */
export function parseConflictingPages(meta: Record<string, unknown> | undefined): PageConflict[] {
  const parsed = pageConflictsSchema.safeParse(meta?.['pages']);
  return parsed.success ? parsed.data : [];
}

/** "Aurora Kids (bloco Loja Centro)" para cada fanpage em conflito; só o nome quando o bloco dono não veio. */
export function describeConflicts(conflicts: readonly PageConflict[]): string[] {
  return conflicts.map((conflict) => (conflict.block ? `${conflict.name} (bloco ${conflict.block.name})` : conflict.name));
}

/** TOO_MANY_PAGES traz o limite em `meta.max`; sem ele vale o limite que a lista informou. */
export function limitFromError(meta: Record<string, unknown> | undefined, fallback: number): number {
  const max = meta?.['max'];
  return typeof max === 'number' && Number.isInteger(max) && max > 0 ? max : fallback;
}
