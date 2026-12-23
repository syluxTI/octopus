import { PHOTO_MAX_BYTES, PHOTO_MIME_TYPES } from '@octopus/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Checkbox } from './Checkbox';
import { Field } from './Field';
import { ImageUpload } from './ImageUpload';
import { Input, PasswordInput, SearchInput } from './Input';
import { Select } from './Select';
import { Switch } from './Switch';
import { Textarea } from './Textarea';

describe('Field', () => {
  it('liga rótulo, ajuda e erro ao controle', () => {
    const { rerender } = render(
      <Field label="E-mail" hint="Usado para entrar." required>
        <Input type="email" />
      </Field>,
    );
    const input = screen.getByLabelText(/E-mail/);
    expect(input).toHaveAttribute('aria-required', 'true');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input).toHaveAccessibleDescription('Usado para entrar.');

    rerender(
      <Field label="E-mail" hint="Usado para entrar." error="E-mail já cadastrado" required>
        <Input type="email" />
      </Field>,
    );
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('E-mail já cadastrado Usado para entrar.');
    // o erro não depende só da cor: tem ícone e texto, e é anunciado
    const error = screen.getByText('E-mail já cadastrado');
    expect(error.closest('[aria-live="polite"]')).toBeInTheDocument();
    expect(error.parentElement!.querySelector('svg')).toBeInTheDocument();
  });

  it('clicar no rótulo foca o campo; o rótulo pode ficar só para leitores de tela', async () => {
    render(
      <Field label="Buscar" hideLabel>
        <SearchInput />
      </Field>,
    );
    expect(screen.getByText('Buscar')).toHaveClass('sr-only');
    await userEvent.click(screen.getByText('Buscar'));
    expect(screen.getByRole('searchbox', { name: 'Buscar' })).toHaveFocus();
  });

  it('serve também para Textarea e Select', () => {
    render(
      <>
        <Field label="Legenda" error="Texto obrigatório">
          <Textarea />
        </Field>
        <Field label="Perfil" hint="Define o que a pessoa vê.">
          <Select options={[{ value: 'ADMIN', label: 'Administrador' }]} onValueChange={() => undefined} />
        </Field>
      </>,
    );
    expect(screen.getByRole('textbox', { name: 'Legenda' })).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('combobox', { name: 'Perfil' })).toHaveAccessibleDescription('Define o que a pessoa vê.');
  });
});

describe('Input', () => {
  it('fora de um Field funciona com aria-label e repassa as propriedades', async () => {
    const onChange = vi.fn();
    render(<Input aria-label="Nome" placeholder="Seu nome" onChange={onChange} />);
    const input = screen.getByRole('textbox', { name: 'Nome' });
    expect(input).toHaveAttribute('type', 'text');
    expect(input).toHaveClass('h-field', 'rounded-pill');
    await userEvent.type(input, 'Ana');
    expect(input).toHaveValue('Ana');
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('PasswordInput alterna entre esconder e mostrar a senha', async () => {
    render(
      <Field label="Senha">
        <PasswordInput />
      </Field>,
    );
    const input = screen.getByLabelText('Senha');
    expect(input).toHaveAttribute('type', 'password');
    const toggle = screen.getByRole('button', { name: 'Mostrar senha' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Ocultar senha' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Textarea', () => {
  it('conta os caracteres e avisa ao passar do limite, sem bloquear a digitação', async () => {
    render(
      <Field label="Legenda">
        <Textarea limit={10} defaultValue="Olá" />
      </Field>,
    );
    const textarea = screen.getByRole('textbox', { name: 'Legenda' });
    const counter = () => document.querySelector('p[id][class*="tabular"]')!;
    expect(counter()).toHaveTextContent('3/10');
    expect(counter()).toHaveTextContent('3 de 10 caracteres');
    expect(counter()).not.toHaveAttribute('data-over');
    expect(textarea.getAttribute('aria-describedby')).toContain(counter().id);

    await userEvent.type(textarea, ', Octopus!!');
    expect(textarea).toHaveValue('Olá, Octopus!!');
    expect(counter()).toHaveTextContent('14/10');
    expect(counter()).toHaveAttribute('data-over', 'true');
    expect(counter()).toHaveTextContent('14 de 10 caracteres: acima do limite');
    expect(textarea).toHaveAttribute('aria-invalid', 'true');

    await userEvent.clear(textarea);
    expect(counter()).toHaveTextContent('0/10');
    expect(textarea).not.toHaveAttribute('aria-invalid');
  });

  it('campo controlado: o contador acompanha o valor; sem limite só conta', () => {
    function Controlled() {
      const [value, setValue] = useState('abc');
      return (
        <>
          <Textarea aria-label="Texto" showCount value={value} onChange={(event) => setValue(event.target.value)} />
          <button type="button" onClick={() => setValue('')}>
            Limpar
          </button>
        </>
      );
    }
    render(<Controlled />);
    expect(screen.getByText('3 caracteres')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Limpar' }));
    expect(screen.getByText('0 caracteres')).toBeInTheDocument();
  });

  it('sem limite nem showCount não mostra contador', () => {
    render(<Textarea aria-label="Texto" />);
    expect(screen.queryByText(/caracteres/)).not.toBeInTheDocument();
  });
});

describe('Select', () => {
  const options = [
    { value: 'ADMIN', label: 'Administrador' },
    { value: 'CLIENT', label: 'Cliente' },
    { value: 'X', label: 'Indisponível', disabled: true },
  ];

  it('mostra o texto de espera, abre a lista e devolve o valor escolhido', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState<string | undefined>(undefined);
      return (
        <Field label="Perfil">
          <Select
            value={value}
            options={options}
            placeholder="Escolha o perfil"
            onValueChange={(next) => {
              setValue(next);
              onValueChange(next);
            }}
          />
        </Field>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole('combobox', { name: 'Perfil' });
    expect(trigger).toHaveTextContent('Escolha o perfil');
    await user.click(trigger);
    const list = await screen.findByRole('listbox');
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual(['Administrador', 'Cliente', 'Indisponível']);
    expect(within(list).getByRole('option', { name: 'Indisponível' })).toHaveAttribute('aria-disabled', 'true');
    await user.click(within(list).getByRole('option', { name: 'Cliente' }));
    expect(onValueChange).toHaveBeenCalledWith('CLIENT');
    await waitFor(() => expect(trigger).toHaveTextContent('Cliente'));
  });

  it('funciona pelo teclado', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(<Select aria-label="Situação" value="ADMIN" options={options} onValueChange={onValueChange} />);
    await user.tab();
    expect(screen.getByRole('combobox', { name: 'Situação' })).toHaveFocus();
    await user.keyboard('{Enter}');
    await screen.findByRole('listbox');
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onValueChange).toHaveBeenCalledWith('CLIENT');
  });

  it('filtro em pílula (sm) e desativado', () => {
    render(<Select aria-label="Situação" size="sm" disabled options={options} onValueChange={() => undefined} />);
    const trigger = screen.getByRole('combobox', { name: 'Situação' });
    expect(trigger).toHaveClass('h-pill-sm');
    expect(trigger).toBeDisabled();
  });
});

describe('Checkbox e Switch', () => {
  it('Checkbox: rótulo clicável, descrição ligada e teclado', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [checked, setChecked] = useState(false);
      return <Checkbox checked={checked} onCheckedChange={setChecked} label="Publicar no Shorts" description="Vídeos de até 3 minutos." />;
    }
    render(<Harness />);
    const box = screen.getByRole('checkbox', { name: 'Publicar no Shorts' });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription('Vídeos de até 3 minutos.');
    await user.click(screen.getByText('Publicar no Shorts'));
    expect(box).toBeChecked();
    box.focus();
    await user.keyboard(' ');
    expect(box).not.toBeChecked();
  });

  it('Checkbox sem rótulo visível usa aria-label; desativado não muda', async () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox checked={false} onCheckedChange={onCheckedChange} aria-label="Selecionar linha" disabled />);
    const box = screen.getByRole('checkbox', { name: 'Selecionar linha' });
    await userEvent.click(box);
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it('Switch: papel de interruptor, clique e teclado', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [checked, setChecked] = useState(true);
      return <Switch checked={checked} onCheckedChange={setChecked} label="Agendar publicação" />;
    }
    render(<Harness />);
    const toggle = screen.getByRole('switch', { name: 'Agendar publicação' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toBeChecked();
  });
});

describe('ImageUpload', () => {
  const png = (name = 'foto.png', size = 4) => new File([new Uint8Array(size)], name, { type: 'image/png' });
  const base = { label: 'Foto de perfil', name: 'Marina Duarte', accept: PHOTO_MIME_TYPES, maxBytes: PHOTO_MAX_BYTES };
  const fileInput = () => screen.getByLabelText<HTMLInputElement>('Foto de perfil: escolher arquivo');

  it('sem foto: iniciais, formatos aceitos e botão para escolher', () => {
    render(<ImageUpload {...base} currentUrl={null} onUpload={() => Promise.resolve()} onRemove={() => Promise.resolve()} />);
    const group = screen.getByRole('group', { name: 'Foto de perfil' });
    expect(within(group).getByText('MD')).toBeInTheDocument();
    expect(within(group).getByText('JPEG, PNG ou WebP, até 2 MB.')).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Escolher foto' })).toBeInTheDocument();
    expect(within(group).queryByRole('button', { name: 'Remover' })).not.toBeInTheDocument();
    expect(fileInput()).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
  });

  it('escolher mostra a prévia; enviar chama onUpload e fecha a prévia', async () => {
    const user = userEvent.setup();
    const onUpload = vi.fn(() => Promise.resolve());
    const { container } = render(<ImageUpload {...base} currentUrl={null} onUpload={onUpload} />);
    const file = png();
    await user.upload(fileInput(), file);
    expect(screen.getByText('Prévia: foto.png (4 B)')).toBeInTheDocument();
    expect(container.querySelector('img')).toHaveAttribute('src', expect.stringMatching(/^blob:/));
    expect(onUpload).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Enviar foto' }));
    expect(onUpload).toHaveBeenCalledWith(file);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Escolher foto' })).toBeInTheDocument());
    expect(container.querySelector('img')).toBeNull();
  });

  it('cancelar descarta a prévia sem enviar', async () => {
    const user = userEvent.setup();
    const onUpload = vi.fn(() => Promise.resolve());
    render(<ImageUpload {...base} currentUrl="/api/v1/users/1/photo?v=1" onUpload={onUpload} />);
    await user.upload(fileInput(), png());
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(onUpload).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Trocar foto' })).toBeInTheDocument();
  });

  it('se o envio falhar, a prévia fica para tentar de novo e o erro da API aparece', async () => {
    const user = userEvent.setup();
    const onUpload = vi.fn(() => Promise.reject(new Error('falhou')));
    const { rerender } = render(<ImageUpload {...base} currentUrl={null} onUpload={onUpload} />);
    await user.upload(fileInput(), png());
    await user.click(screen.getByRole('button', { name: 'Enviar foto' }));
    await waitFor(() => expect(onUpload).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Enviar foto' })).toBeEnabled();
    rerender(<ImageUpload {...base} currentUrl={null} onUpload={onUpload} error="A imagem é grande demais." />);
    expect(screen.getByText('A imagem é grande demais.')).toBeInTheDocument();
  });

  it('recusa formato e tamanho fora do contrato antes de enviar', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const onUpload = vi.fn(() => Promise.resolve());
    render(<ImageUpload {...base} currentUrl={null} onUpload={onUpload} />);
    await user.upload(fileInput(), new File(['gif'], 'animada.gif', { type: 'image/gif' }));
    expect(screen.getByText('Formato não aceito. Use JPEG, PNG ou WebP.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar foto' })).not.toBeInTheDocument();

    await user.upload(fileInput(), png('enorme.png', PHOTO_MAX_BYTES + 1024 * 1024));
    expect(screen.getByText('A imagem tem 3 MB. O limite é 2 MB.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Enviar foto' })).not.toBeInTheDocument();

    // um arquivo válido limpa o aviso
    await user.upload(fileInput(), png());
    expect(screen.queryByText(/O limite é/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enviar foto' })).toBeInTheDocument();
  });

  it('com foto salva permite remover', async () => {
    const onRemove = vi.fn(() => Promise.resolve());
    const { container } = render(
      <ImageUpload {...base} currentUrl="/api/v1/users/1/photo?v=1" onUpload={() => Promise.resolve()} onRemove={onRemove} />,
    );
    expect(container.querySelector('img')).toHaveAttribute('src', '/api/v1/users/1/photo?v=1');
    await userEvent.click(screen.getByRole('button', { name: 'Remover' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it('desativado trava a escolha', () => {
    render(<ImageUpload {...base} currentUrl={null} onUpload={() => Promise.resolve()} disabled />);
    expect(screen.getByRole('button', { name: 'Escolher foto' })).toBeDisabled();
    expect(fileInput()).toBeDisabled();
  });
});
