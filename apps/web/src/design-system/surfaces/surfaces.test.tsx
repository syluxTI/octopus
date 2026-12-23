import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Logo } from '../brand/Logo';
import { AtmosphericBackground } from './AtmosphericBackground';
import { Card, CardHeader, GlassCard } from './Card';
import { DarkPanel } from './DarkPanel';

describe('superfícies', () => {
  it('Card: raio e respiro do guia, e a superfície declarada para o texto se adaptar', () => {
    render(<Card data-testid="card">conteúdo</Card>);
    const card = screen.getByTestId('card');
    expect(card).toHaveAttribute('data-surface', 'card');
    expect(card).toHaveClass('rounded-card', 'p-card', 'bg-card', 'shadow-card');
  });

  it.each([
    ['glass', 'surface-glass'],
    ['featured', 'surface-featured'],
    ['dark', 'bg-dark'],
    ['canvas', 'bg-canvas'],
  ] as const)('tom %s', (tone, className) => {
    render(<Card tone={tone} data-testid="card" />);
    expect(screen.getByTestId('card')).toHaveAttribute('data-surface', tone);
    expect(screen.getByTestId('card')).toHaveClass(className);
  });

  it('Card aceita outro elemento e sem respiro', () => {
    render(<Card as="section" padding="none" aria-label="Resumo" />);
    const section = screen.getByRole('region', { name: 'Resumo' });
    expect(section.tagName).toBe('SECTION');
    expect(section).not.toHaveClass('p-card');
  });

  it('GlassCard é o cartão translúcido', () => {
    render(<GlassCard data-testid="glass" />);
    expect(screen.getByTestId('glass')).toHaveAttribute('data-surface', 'glass');
    expect(screen.getByTestId('glass')).toHaveClass('surface-glass');
  });

  it('CardHeader: título no nível pedido, descrição e ações', () => {
    render(<CardHeader as="h3" titleId="t" title="Minha conta" description="Seus dados de acesso." actions={<button type="button">Editar</button>} />);
    expect(screen.getByRole('heading', { level: 3, name: 'Minha conta' })).toHaveAttribute('id', 't');
    expect(screen.getByText('Seus dados de acesso.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Editar' })).toBeInTheDocument();
  });

  it('DarkPanel: zona escura com transição curva no topo ou cantos inteiros', () => {
    const { rerender } = render(<DarkPanel curve="top" aria-label="Evolução" />);
    const panel = screen.getByRole('region', { name: 'Evolução' });
    expect(panel).toHaveAttribute('data-surface', 'dark');
    expect(panel).toHaveClass('bg-dark', 'rounded-t-zone');
    rerender(<DarkPanel aria-label="Evolução" />);
    expect(panel).toHaveClass('rounded-zone');
  });

  it('AtmosphericBackground é decorativo e não captura cliques', () => {
    const { rerender } = render(<AtmosphericBackground />);
    const background = screen.getByTestId('atmospheric-background');
    expect(background).toHaveAttribute('aria-hidden', 'true');
    expect(background).toHaveClass('pointer-events-none', 'fixed');
    rerender(<AtmosphericBackground position="absolute" intensity="vivid" />);
    expect(background).toHaveClass('absolute', 'atmosphere');
  });
});

describe('Logo', () => {
  it('marca original em SVG com o nome Octopus como texto alternativo', () => {
    const { container } = render(<Logo />);
    const logo = screen.getByRole('img', { name: 'Octopus' });
    expect(logo.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(logo).toHaveTextContent('Octopus');
    expect(container.querySelector('image, img')).toBeNull();
  });

  it('variante só com o símbolo', () => {
    render(<Logo variant="mark" />);
    const logo = screen.getByRole('img', { name: 'Octopus' });
    expect(logo.querySelector('svg')).toBeInTheDocument();
    expect(logo).not.toHaveTextContent('Octopus');
  });
});
