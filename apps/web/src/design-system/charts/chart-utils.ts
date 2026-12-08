/** Utilidades puras dos micrográficos (guia §5.3): sem eixos, sem rótulos, cor herdada do texto (currentColor). */

export interface MicroChartProps {
  /** Texto alternativo obrigatório: diz o que o gráfico mostra (ex.: "Publicações nos últimos 7 dias"). */
  label: string;
  className?: string;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Arredonda para 2 casas (coordenadas SVG estáveis e curtas). */
export function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface Point {
  x: number;
  y: number;
}

/** Curva suave que passa por todos os pontos (Catmull-Rom convertida em Bézier cúbica). */
export function smoothPath(points: readonly Point[]): string {
  const first = points[0];
  if (!first) return '';
  if (points.length === 1) return `M${round(first.x)} ${round(first.y)}`;
  let path = `M${round(first.x)} ${round(first.y)}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[index - 1] ?? points[index]!;
    const p1 = points[index]!;
    const p2 = points[index + 1]!;
    const p3 = points[index + 2] ?? p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    path += ` C${round(c1x)} ${round(c1y)} ${round(c2x)} ${round(c2y)} ${round(p2.x)} ${round(p2.y)}`;
  }
  return path;
}

/** Índices dos máximos locais, do maior para o menor valor (no máximo `limit`). */
export function findPeaks(values: readonly number[], limit: number): number[] {
  const peaks: number[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    const before = values[index - 1] ?? Number.NEGATIVE_INFINITY;
    const after = values[index + 1] ?? Number.NEGATIVE_INFINITY;
    if (value > before && value >= after && values.length > 1) peaks.push(index);
  }
  return peaks
    .sort((a, b) => values[b]! - values[a]!)
    .slice(0, limit)
    .sort((a, b) => a - b);
}
