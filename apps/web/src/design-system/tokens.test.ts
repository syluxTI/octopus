// @ts-expect-error -- módulo do Node (existe no Vitest); o pacote web não carrega os tipos do Node de propósito
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Lidos do disco, a partir da raiz do pacote: o Vitest esvazia arquivos .css importados, mesmo com ?raw.
const root = (globalThis as unknown as { process: { cwd: () => string } }).process.cwd();
const read = (file: string): string => String((readFileSync as (path: string, encoding: string) => unknown)(`${root}/src/styles/${file}`, 'utf8'));
const tokensCss = read('tokens.css');
const baseCss = read('base.css');

/** Lê `--nome: #hex;` do tokens.css (primeira definição, a de :root). */
function token(name: string): string {
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(tokensCss);
  if (!match?.[1]) throw new Error(`token --${name} não encontrado como cor hexadecimal`);
  return match[1].toLowerCase();
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** Razão de contraste WCAG 2.x entre duas cores. */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe('tokens do guia', () => {
  it('têm os nomes e os valores do guia visual (§2)', () => {
    expect({
      'surface-canvas': token('surface-canvas'),
      'surface-card': token('surface-card'),
      'surface-dark': token('surface-dark'),
      'ink-primary': token('ink-primary'),
      'ink-secondary': token('ink-secondary'),
      'accent-warm': token('accent-warm'),
      'accent-slate': token('accent-slate'),
      'semantic-alert': token('semantic-alert'),
    }).toEqual({
      'surface-canvas': '#f3f3f1',
      'surface-card': '#ffffff',
      'surface-dark': '#0d0d0d',
      'ink-primary': '#111111',
      'ink-secondary': '#767676',
      'accent-warm': '#d99b38',
      'accent-slate': '#4b748a',
      'semantic-alert': '#e84e1b',
    });
  });

  it('são expostos ao Tailwind e as paletas padrão ficam desligadas', () => {
    expect(tokensCss).toMatch(/@theme inline\s*{/);
    for (const reset of ['--color-*: initial', '--text-*: initial', '--radius-*: initial', '--shadow-*: initial']) {
      expect(tokensCss).toContain(reset);
    }
    for (const name of ['canvas', 'card', 'dark', 'ink', 'ink-secondary', 'warm', 'slate', 'alert']) {
      expect(tokensCss).toMatch(new RegExp(`--color-${name}:\\s*var\\(--`));
    }
  });

  it('a escala tipográfica do guia existe como utilitários nomeados', () => {
    for (const utility of ['display-score', 'page-title', 'kpi-integer', 'kpi-fraction', 'card-label', 'micro-meta', 'tabular']) {
      expect(tokensCss).toMatch(new RegExp(`@utility ${utility}\\s*{`));
    }
    expect(tokensCss).toMatch(/@utility tabular\s*{[^}]*tabular-nums/);
    expect(tokensCss).toContain('Plus Jakarta Sans');
    // fonte servida pelo próprio app (pacote instalado), sem CDN
    expect(tokensCss).toContain("@import '@fontsource-variable/plus-jakarta-sans");
    expect(tokensCss + baseCss).not.toMatch(/https?:\/\/fonts\./);
  });

  it('geometria: raio de cartão 24–28px, pílula total, círculo de 36px, respiro 20–24px e espaço 12–16px', () => {
    const rem = (name: string) =>
      Array.from(tokensCss.matchAll(new RegExp(`--${name}:\\s*([\\d.]+)rem`, 'g')), (match) => Number(match[1]) * 16);
    expect(rem('radius-card-size')).toEqual([24, 28]);
    expect(rem('space-card')).toEqual([20, 24]);
    expect(rem('space-grid')).toEqual([12, 16]);
    expect(rem('spacing-circle')).toEqual([36]);
    expect(tokensCss).toMatch(/--radius-pill:\s*9999px/);
  });
});

describe('contraste', () => {
  it('texto principal acima de 12:1 nas superfícies claras e na escura', () => {
    expect(contrast(token('ink-primary'), token('surface-canvas'))).toBeGreaterThan(12);
    expect(contrast(token('ink-primary'), token('surface-card'))).toBeGreaterThan(12);
    expect(contrast(token('ink-on-dark'), token('surface-dark'))).toBeGreaterThan(12);
  });

  it('texto de apoio e de erro alcançam 4,5:1 (AA) em qualquer superfície clara', () => {
    for (const surface of [token('surface-canvas'), token('surface-card')]) {
      expect(contrast(token('ink-muted'), surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(token('semantic-alert-ink'), surface)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token('ink-secondary'), token('surface-card'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token('ink-on-dark-secondary'), token('surface-dark'))).toBeGreaterThanOrEqual(4.5);
  });

  it('texto branco legível sobre todos os tons do destaque em gradiente e do botão de perigo', () => {
    for (const name of ['accent-warm-deep', 'accent-warm-mid', 'accent-slate-deep', 'accent-slate', 'semantic-alert-ink']) {
      expect(contrast('#ffffff', token(name))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('o contorno dos campos alcança 3:1 sobre o cartão', () => {
    const alpha = Number(/--line-input:\s*rgba\(0, 0, 0, ([\d.]+)\)/.exec(tokensCss)?.[1]);
    const gray = Math.round(255 * (1 - alpha)).toString(16).padStart(2, '0');
    expect(contrast(`#${gray}${gray}${gray}`, token('surface-card'))).toBeGreaterThanOrEqual(3);
  });
});

describe('acessibilidade global', () => {
  it('foco visível em todo elemento interativo', () => {
    expect(baseCss).toMatch(/:focus-visible\s*{\s*outline:\s*2px solid var\(--focus-ring\);\s*outline-offset:\s*2px;/);
  });

  it('respeita prefers-reduced-motion e prefers-contrast', () => {
    expect(baseCss).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(baseCss).toMatch(/animation-duration:\s*0\.01ms !important/);
    expect(baseCss).toMatch(/@media \(prefers-contrast: more\)/);
  });
});
