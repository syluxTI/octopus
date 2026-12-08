import { round } from './chart-utils';

export interface TimelineScale {
  min: number;
  max: number;
  /** Marcas do eixo vertical, em números redondos, da menor para a maior (sempre inclui o zero). */
  ticks: number[];
}

/**
 * Escala vertical: sempre parte do zero (valores negativos descem abaixo da linha de base) e termina em um
 * número redondo, com o menor passo "limpo" (1, 2 ou 5 × potência de 10) que caiba em `maxIntervals`
 * intervalos. Contagens inteiras nunca ganham marcas fracionadas.
 */
export function timelineScale(values: readonly number[], maxIntervals = 4): TimelineScale {
  let low = 0;
  let high = 0;
  for (const value of values) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  if (low === 0 && high === 0) return { min: 0, max: 1, ticks: [0] };
  const onlyIntegers = values.every(Number.isInteger);
  let power = 10 ** (Math.floor(Math.log10(high - low)) - 1);
  let step = 0;
  while (step === 0) {
    for (const factor of [1, 2, 5]) {
      const candidate = factor * power;
      if (onlyIntegers && candidate < 1) continue;
      if (Math.ceil(high / candidate) - Math.floor(low / candidate) <= maxIntervals) {
        step = candidate;
        break;
      }
    }
    power *= 10;
  }
  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  const ticks: number[] = [];
  for (let tick = min; tick <= max + step / 2; tick += step) ticks.push(round(tick));
  return { min, max, ticks };
}
