import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '../actions/Button';
import { DetailPanel } from './DetailPanel';

describe('DetailPanel', () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Abrir detalhe</Button>
        <DetailPanel
          open={open}
          onOpenChange={setOpen}
          title="promo-dezembro.mp4"
          description="Publicada ontem às 09:00"
          footer={<Button variant="primary">Reutilizar</Button>}
        >
          <p>Entregas por perfil</p>
        </DetailPanel>
      </>
    );
  }

  it('é um diálogo com título, descrição, conteúdo e rodapé; Esc fecha e o foco volta a quem abriu', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Abrir detalhe' });
    await user.click(opener);

    const panel = screen.getByRole('dialog', { name: 'promo-dezembro.mp4' });
    expect(panel).toHaveAttribute('data-panel', 'detail');
    expect(panel).toHaveAccessibleDescription('Publicada ontem às 09:00');
    expect(within(panel).getByText('Entregas por perfil')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Reutilizar' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('o botão de fechar avisa quem controla e aceita outro nome', async () => {
    const onOpenChange = vi.fn();
    render(
      <DetailPanel open onOpenChange={onOpenChange} title="Publicação" closeLabel="Fechar o detalhe">
        <p>Conteúdo</p>
      </DetailPanel>,
    );
    const panel = screen.getByRole('dialog', { name: 'Publicação' });
    expect(panel).not.toHaveAttribute('aria-describedby');
    await userEvent.click(within(panel).getByRole('button', { name: 'Fechar o detalhe' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
