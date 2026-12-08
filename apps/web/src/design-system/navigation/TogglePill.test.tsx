import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { TogglePill } from './TogglePill';

function Harness({ onChange }: { onChange?: (pressed: boolean) => void }) {
  const [pressed, setPressed] = useState(false);
  return (
    <TogglePill
      pressed={pressed}
      onPressedChange={(next) => {
        setPressed(next);
        onChange?.(next);
      }}
    >
      Instagram
    </TogglePill>
  );
}

describe('TogglePill', () => {
  it('é um botão com aria-pressed: ligada em preto sólido, desligada com borda', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const pill = screen.getByRole('button', { name: 'Instagram' });
    expect(pill).toHaveAttribute('aria-pressed', 'false');
    expect(pill).toHaveClass('rounded-pill', 'border-line-control');
    expect(pill).not.toHaveClass('bg-action');

    await user.click(pill);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(pill).toHaveAttribute('aria-pressed', 'true');
    expect(pill).toHaveClass('bg-action', 'text-on-action');
  });

  it('alterna pelo teclado (Espaço e Enter)', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await user.tab();
    expect(screen.getByRole('button', { name: 'Instagram' })).toHaveFocus();
    await user.keyboard(' ');
    expect(onChange).toHaveBeenLastCalledWith(true);
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it('desabilitada não alterna; o tamanho xs usa a pílula de 28px', async () => {
    const user = userEvent.setup();
    const onPressedChange = vi.fn();
    render(
      <TogglePill pressed={false} onPressedChange={onPressedChange} size="xs" disabled>
        TikTok
      </TogglePill>,
    );
    const pill = screen.getByRole('button', { name: 'TikTok' });
    expect(pill).toHaveClass('h-pill-xs');
    await user.click(pill);
    expect(onPressedChange).not.toHaveBeenCalled();
  });
});
