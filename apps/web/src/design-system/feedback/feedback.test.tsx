import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Inbox } from 'lucide-react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '../actions/Button';
import { ConfirmDialog, Dialog, SidePanel } from './Dialog';
import { EmptyState } from './EmptyState';
import { InlineAlert } from './InlineAlert';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Tooltip } from './Menu';
import { notify } from './notify';
import { Skeleton } from './Skeleton';
import { Spinner } from './Spinner';
import { Toaster } from './Toaster';

describe('Dialog', () => {
  function Harness({ description }: { description?: string }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Abrir</Button>
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title="Nova área de trabalho"
          description={description}
          footer={<Button variant="primary">Criar área</Button>}
        >
          <input aria-label="Nome da área" />
        </Dialog>
      </>
    );
  }

  it('abre com título e descrição acessíveis, prende o foco e fecha com Esc devolvendo o foco', async () => {
    const user = userEvent.setup();
    render(<Harness description="As áreas separam os dados de cada cliente." />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Abrir' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nova área de trabalho' });
    expect(dialog).toHaveAccessibleDescription('As áreas separam os dados de cada cliente.');
    expect(dialog).toHaveAttribute('data-surface', 'card');
    expect(dialog).toContainElement(document.activeElement as HTMLElement);

    // o foco não escapa do diálogo
    for (let step = 0; step < 6; step += 1) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Abrir' })).toHaveFocus());
  });

  it('o botão Fechar fecha; sem descrição não sobra referência vazia', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('button', { name: 'Abrir' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).not.toHaveAttribute('aria-describedby');
    await user.click(within(dialog).getByRole('button', { name: 'Fechar' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('SidePanel', () => {
  it('é um diálogo lateral com rodapé de ações', async () => {
    const onOpenChange = vi.fn();
    render(
      <SidePanel open onOpenChange={onOpenChange} title="Editar usuário" side="left" footer={<Button variant="primary">Salvar</Button>}>
        <p>Conteúdo</p>
      </SidePanel>,
    );
    const panel = screen.getByRole('dialog', { name: 'Editar usuário' });
    expect(panel).toHaveAttribute('data-side', 'left');
    expect(within(panel).getByRole('button', { name: 'Salvar' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('ConfirmDialog', () => {
  const base = { title: 'Bloquear usuário?', description: 'A pessoa perde o acesso na hora.', confirmLabel: 'Bloquear' };

  it('pede confirmação com papel de alerta e confirma', async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(<ConfirmDialog {...base} open tone="danger" onOpenChange={onOpenChange} onConfirm={onConfirm} />);
    const dialog = screen.getByRole('alertdialog', { name: 'Bloquear usuário?' });
    expect(dialog).toHaveAccessibleDescription('A pessoa perde o acesso na hora.');
    // o foco começa na ação segura
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toHaveFocus();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Bloquear' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('enquanto confirma não fecha nem confirma de novo; o erro aparece dentro do diálogo', async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    const { rerender } = render(<ConfirmDialog {...base} open loading onOpenChange={onOpenChange} onConfirm={onConfirm} />);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: 'Cancelar' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Bloquear' })).toHaveAttribute('aria-busy', 'true');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Bloquear' }));
    await userEvent.keyboard('{Escape}');
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
    rerender(<ConfirmDialog {...base} open error="Não é possível bloquear o último administrador." onOpenChange={onOpenChange} onConfirm={onConfirm} />);
    expect(within(dialog).getByText('Não é possível bloquear o último administrador.')).toBeInTheDocument();
  });
});

describe('Menu', () => {
  it('abre pelo botão, lista as ações e chama a escolhida', async () => {
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const onBlock = vi.fn();
    render(
      <Menu>
        <MenuTrigger asChild>
          <Button>Ações de Marina</Button>
        </MenuTrigger>
        <MenuContent>
          <MenuLabel>Marina Duarte</MenuLabel>
          <MenuItem onSelect={onEdit}>Editar</MenuItem>
          <MenuSeparator />
          <MenuItem tone="danger" onSelect={onBlock}>
            Bloquear
          </MenuItem>
        </MenuContent>
      </Menu>,
    );
    await user.click(screen.getByRole('button', { name: 'Ações de Marina' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Editar', 'Bloquear']);
    expect(within(menu).getByRole('menuitem', { name: 'Bloquear' })).toHaveClass('text-alert-ink');
    await user.click(within(menu).getByRole('menuitem', { name: 'Editar' }));
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onBlock).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  });

  it('funciona pelo teclado', async () => {
    const user = userEvent.setup();
    const onBlock = vi.fn();
    render(
      <Menu>
        <MenuTrigger asChild>
          <Button>Ações</Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem>Editar</MenuItem>
          <MenuItem onSelect={onBlock}>Bloquear</MenuItem>
        </MenuContent>
      </Menu>,
    );
    await user.tab();
    await user.keyboard('{Enter}');
    await screen.findByRole('menu');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onBlock).toHaveBeenCalledTimes(1);
  });
});

describe('Tooltip', () => {
  it('mostra a dica ao focar o elemento', async () => {
    const user = userEvent.setup();
    render(
      <Tooltip content="Métrica enviada pela rede uma vez por dia">
        <button type="button">Detalhes</button>
      </Tooltip>,
    );
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    await user.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Métrica enviada pela rede uma vez por dia');
  });
});

describe('avisos e estados', () => {
  it('EmptyState: título no nível pedido, descrição e ação', () => {
    render(
      <EmptyState
        as="h3"
        icon={<Inbox />}
        title="Nenhum vídeo publicado ainda"
        description="Quando você publicar, ele aparece aqui."
        action={<Button variant="primary">Publicar um vídeo</Button>}
      />,
    );
    expect(screen.getByRole('heading', { level: 3, name: 'Nenhum vídeo publicado ainda' })).toBeInTheDocument();
    expect(screen.getByText('Quando você publicar, ele aparece aqui.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publicar um vídeo' })).toBeInTheDocument();
  });

  it('InlineAlert: alerta interrompe; informação é anunciada sem interromper', () => {
    render(
      <>
        <InlineAlert title="Não foi possível publicar">A conexão expirou.</InlineAlert>
        <InlineAlert tone="info">O texto-base será copiado.</InlineAlert>
      </>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Não foi possível publicar');
    expect(alert).toHaveTextContent('A conexão expirou.');
    expect(alert).toHaveClass('text-alert-ink');
    const info = screen.getByRole('status');
    expect(info).toHaveTextContent('O texto-base será copiado.');
    expect(info.className).not.toMatch(/alert/);
  });

  it('Spinner anuncia o carregamento; decorativo fica fora da leitura', () => {
    const { container, rerender } = render(<Spinner label="Carregando usuários" />);
    expect(screen.getByRole('status', { name: 'Carregando usuários' })).toBeInTheDocument();
    rerender(<Spinner decorative />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });

  it('Skeleton é decorativo', () => {
    render(<Skeleton className="h-4" />);
    expect(screen.getByTestId('skeleton')).toHaveAttribute('aria-hidden', 'true');
  });

  it('notify mostra avisos rápidos de sucesso, erro e informação', async () => {
    render(<Toaster />);
    act(() => {
      notify.success('Conta atualizada');
      notify.error('Não foi possível salvar', 'Tente de novo em instantes.');
      notify.info('Sessão renovada');
    });
    expect(await screen.findByText('Conta atualizada')).toBeInTheDocument();
    expect(await screen.findByText('Não foi possível salvar')).toBeInTheDocument();
    expect(screen.getByText('Tente de novo em instantes.')).toBeInTheDocument();
    expect(await screen.findByText('Sessão renovada')).toBeInTheDocument();
  });
});
