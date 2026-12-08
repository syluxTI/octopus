import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ArrowRight, Plus } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button';
import { IconButton } from './IconButton';

describe('Button', () => {
  it('é uma pílula; por padrão é secundário e não envia formulário', () => {
    render(<Button>Cancelar</Button>);
    const button = screen.getByRole('button', { name: 'Cancelar' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveClass('rounded-pill', 'border', 'h-field');
  });

  it.each([
    ['primary', 'bg-action'],
    ['secondary', 'border-line-field'],
    ['ghost', 'bg-transparent'],
    ['danger', 'bg-alert-ink'],
  ] as const)('variação %s', (variant, className) => {
    render(<Button variant={variant}>Ação</Button>);
    expect(screen.getByRole('button', { name: 'Ação' })).toHaveClass(className);
  });

  it('tamanhos e largura total', () => {
    const { rerender } = render(<Button size="sm">A</Button>);
    expect(screen.getByRole('button')).toHaveClass('h-pill-sm');
    rerender(<Button size="lg" fullWidth>A</Button>);
    expect(screen.getByRole('button')).toHaveClass('h-12', 'w-full');
  });

  it('clique chama a ação; desativado não', async () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Salvar</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    rerender(<Button onClick={onClick} disabled>Salvar</Button>);
    await userEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('carregando: marca aria-busy, troca o ícone pelo indicador e ignora cliques (sem perder o foco)', async () => {
    const onClick = vi.fn();
    render(
      <Button loading onClick={onClick} leftIcon={<Plus data-testid="icone" />} rightIcon={<ArrowRight data-testid="seta" />}>
        Salvando
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Salvando' });
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toBeEnabled();
    expect(screen.queryByTestId('icone')).not.toBeInTheDocument();
    expect(screen.queryByTestId('seta')).not.toBeInTheDocument();
    await userEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('envia o formulário quando type="submit"', async () => {
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" variant="primary">Entrar</Button>
      </form>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('asChild aplica a aparência a um link', () => {
    render(
      <Button asChild variant="primary" leftIcon={<Plus />}>
        <a href="/publicar">Publicar</a>
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Publicar' });
    expect(link).toHaveAttribute('href', '/publicar');
    expect(link).toHaveClass('rounded-pill', 'bg-action');
    expect(link).not.toHaveAttribute('type');
  });
});

describe('IconButton', () => {
  it('círculo de 36px com nome acessível obrigatório e ícone fora da leitura', () => {
    render(<IconButton label="Abrir menu" icon={<Plus />} />);
    const button = screen.getByRole('button', { name: 'Abrir menu' });
    expect(button).toHaveClass('size-circle', 'rounded-pill', 'touch-target');
    expect(button).toHaveAttribute('title', 'Abrir menu');
    expect(button.querySelector('svg')!.parentElement).toHaveAttribute('aria-hidden', 'true');
  });

  it('variações: sólido (ação do guia), contorno e discreto', () => {
    const { rerender } = render(<IconButton label="a" icon={<Plus />} variant="solid" />);
    expect(screen.getByRole('button')).toHaveClass('bg-action', 'text-on-action');
    rerender(<IconButton label="a" icon={<Plus />} />);
    expect(screen.getByRole('button')).toHaveClass('border');
    rerender(<IconButton label="a" icon={<Plus />} variant="ghost" />);
    expect(screen.getByRole('button')).toHaveClass('bg-transparent');
  });

  it('carregando marca aria-busy; asChild vira link com o mesmo nome', () => {
    const { rerender } = render(<IconButton label="Atualizar" icon={<Plus data-testid="icone" />} loading />);
    expect(screen.getByRole('button', { name: 'Atualizar' })).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByTestId('icone')).not.toBeInTheDocument();
    rerender(
      <IconButton asChild label="Ver publicações" icon={null}>
        <a href="/biblioteca">
          <ArrowRight aria-hidden="true" />
        </a>
      </IconButton>,
    );
    expect(screen.getByRole('link', { name: 'Ver publicações' })).toHaveAttribute('href', '/biblioteca');
  });
});
