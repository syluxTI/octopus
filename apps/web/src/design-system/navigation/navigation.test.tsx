import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppHeader } from './AppHeader';
import { PillNav, type PillNavItem } from './PillNav';
import { PillSelector } from './PillSelector';

const TABS: PillNavItem[] = [
  { to: '/dashboard', label: 'Dashboard' },
  { to: '/publicar', label: 'Publicar' },
  { to: '/conexoes', label: 'Conexões' },
  { to: '/biblioteca', label: 'Biblioteca' },
  { to: '/configuracoes', label: 'Configurações' },
];

function Where() {
  return <output data-testid="rota">{useLocation().pathname}</output>;
}

function renderNav(initial = '/publicar', props: Partial<Parameters<typeof PillNav>[0]> = {}) {
  return render(
    <MemoryRouter initialEntries={[initial]}>
      <PillNav label="Abas do sistema" items={TABS} {...props} />
      <Routes>
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('PillNav', () => {
  it('é uma navegação com as abas em ordem e a atual marcada', () => {
    renderNav('/publicar');
    const nav = screen.getByRole('navigation', { name: 'Abas do sistema' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Dashboard', 'Publicar', 'Conexões', 'Biblioteca', 'Configurações']);
    expect(within(nav).getByRole('link', { name: 'Publicar' })).toHaveAttribute('aria-current', 'page');
    expect(links.filter((link) => link.hasAttribute('aria-current'))).toHaveLength(1);
  });

  it('ativa: pílula preta sólida com texto branco; inativas com borda', () => {
    renderNav('/publicar');
    const active = screen.getByRole('link', { name: 'Publicar' });
    const inactive = screen.getByRole('link', { name: 'Conexões' });
    expect(active).toHaveClass('rounded-pill', 'bg-action', 'text-on-action');
    expect(inactive).toHaveClass('rounded-pill', 'border');
    expect(inactive).not.toHaveClass('bg-action');
  });

  it('a aba continua ativa nas sub-rotas, exceto com end', () => {
    const { unmount } = renderNav('/configuracoes/usuarios');
    expect(screen.getByRole('link', { name: 'Configurações' })).toHaveAttribute('aria-current', 'page');
    unmount();
    renderNav('/configuracoes/usuarios', {
      items: [
        { to: '/configuracoes', label: 'Minha conta', end: true },
        { to: '/configuracoes/usuarios', label: 'Usuários' },
      ],
    });
    expect(screen.getByRole('link', { name: 'Minha conta' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: 'Usuários' })).toHaveAttribute('aria-current', 'page');
  });

  it('teclado: Tab entra, setas/Home/End movem o foco e dão a volta, Enter abre', async () => {
    const user = userEvent.setup();
    renderNav('/dashboard');
    const link = (name: string) => screen.getByRole('link', { name });
    await user.tab();
    expect(link('Dashboard')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(link('Publicar')).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(link('Biblioteca')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(link('Conexões')).toHaveFocus();
    await user.keyboard('{End}');
    expect(link('Configurações')).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(link('Dashboard')).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(link('Configurações')).toHaveFocus();
    await user.keyboard('{Home}');
    expect(link('Dashboard')).toHaveFocus();

    // mover o foco não troca de tela; Enter troca
    expect(screen.getByTestId('rota')).toHaveTextContent('/dashboard');
    await user.keyboard('{ArrowRight}{ArrowRight}{Enter}');
    expect(screen.getByTestId('rota')).toHaveTextContent('/conexoes');
    expect(link('Conexões')).toHaveAttribute('aria-current', 'page');
  });

  it('cada aba também é alcançada por Tab', async () => {
    const user = userEvent.setup();
    renderNav('/dashboard');
    await user.tab();
    await user.tab();
    expect(screen.getByRole('link', { name: 'Publicar' })).toHaveFocus();
  });

  it('clicar abre a aba', async () => {
    renderNav('/dashboard');
    await userEvent.click(screen.getByRole('link', { name: 'Biblioteca' }));
    expect(screen.getByTestId('rota')).toHaveTextContent('/biblioteca');
  });

  it('no celular vira barra rolável; a sub-navegação usa a pílula de 32px', () => {
    renderNav('/dashboard', { scrollable: true, size: 'sm' });
    expect(screen.getByRole('navigation')).toHaveClass('scroll-pills');
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveClass('h-pill-sm');
  });
});

describe('PillSelector', () => {
  const options = [
    { value: '7d', label: '7 dias' },
    { value: '30d', label: '30 dias' },
    { value: '90d', label: '90 dias' },
    { value: 'all', label: 'Tudo', disabled: true },
  ] as const;

  function Harness({ onChange }: { onChange?: (value: string) => void }) {
    const [value, setValue] = useState<(typeof options)[number]['value']>('30d');
    return (
      <PillSelector
        label="Período"
        value={value}
        options={options}
        onValueChange={(next) => {
          setValue(next);
          onChange?.(next);
        }}
      />
    );
  }

  it('é um grupo de opções com uma só marcada', () => {
    render(<Harness />);
    const group = screen.getByRole('radiogroup', { name: 'Período' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((radio) => radio.textContent)).toEqual(['7 dias', '30 dias', '90 dias', 'Tudo']);
    expect(radios.filter((radio) => radio.getAttribute('aria-checked') === 'true')).toHaveLength(1);
    expect(screen.getByRole('radio', { name: '30 dias' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '30 dias' })).toHaveClass('bg-action', 'h-pill-sm');
    expect(screen.getByRole('radio', { name: 'Tudo' })).toBeDisabled();
  });

  it('clique troca a seleção', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole('radio', { name: '90 dias' }));
    expect(onChange).toHaveBeenCalledWith('90d');
    expect(screen.getByRole('radio', { name: '90 dias' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '30 dias' })).not.toBeChecked();
  });

  it('teclado: um Tab entra na opção marcada e as setas trocam, pulando a desativada', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const radio = (name: string) => screen.getByRole('radio', { name });
    // A seta move o foco e, com a tecla ainda pressionada, marca a opção (comportamento de grupo de rádio).
    const arrow = async (key: 'ArrowRight' | 'ArrowLeft', expected: string) => {
      await user.keyboard(`{${key}>}`);
      await waitFor(() => expect(radio(expected)).toHaveFocus());
      await user.keyboard(`{/${key}}`);
      expect(radio(expected)).toBeChecked();
    };
    await user.tab();
    expect(radio('30 dias')).toHaveFocus();
    await arrow('ArrowRight', '90 dias');
    await arrow('ArrowRight', '7 dias');
    await arrow('ArrowLeft', '90 dias');
    expect(onChange.mock.calls.map(([value]) => value as string)).toEqual(['90d', '7d', '90d']);
    expect(radio('Tudo')).not.toBeChecked();
  });

  it('tamanhos reduzidos do guia: 32px (sm) e 28px (xs)', () => {
    const { rerender } = render(
      <PillSelector label="Rede" size="xs" value="a" options={[{ value: 'a', label: 'Todas' }]} onValueChange={() => undefined} />,
    );
    expect(screen.getByRole('radio')).toHaveClass('h-pill-xs');
    rerender(<PillSelector label="Rede" size="md" value="a" options={[{ value: 'a', label: 'Todas' }]} onValueChange={() => undefined} />);
    expect(screen.getByRole('radio')).toHaveClass('h-pill');
  });
});

describe('AppHeader', () => {
  it('organiza as três zonas: marca, navegação e utilitários', () => {
    render(<AppHeader brand={<span>Octopus</span>} nav={<nav aria-label="Abas">abas</nav>} utilities={<button type="button">Perfil</button>} />);
    const header = screen.getByRole('banner');
    const zone = (name: string) => header.querySelector(`[data-zone="${name}"]`);
    expect(zone('brand')).toHaveTextContent('Octopus');
    expect(zone('nav')).toContainElement(screen.getByRole('navigation', { name: 'Abas' }));
    expect(zone('utilities')).toContainElement(screen.getByRole('button', { name: 'Perfil' }));
  });

  it('sem navegação não cria a zona central', () => {
    render(<AppHeader brand={<span>Octopus</span>} />);
    expect(screen.getByRole('banner').querySelector('[data-zone="nav"]')).toBeNull();
  });
});
