import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FileDropzone } from './FileDropzone';

const video = (name: string) => new File([new Uint8Array(8)], name, { type: 'video/mp4' });

function setup(props: Partial<Parameters<typeof FileDropzone>[0]> = {}) {
  const onFiles = vi.fn();
  render(
    <FileDropzone
      label="Arraste os vídeos para cá"
      hint="MP4 ou MOV, até 1 GB cada."
      accept={['video/mp4', '.mov']}
      onFiles={onFiles}
      {...props}
    />,
  );
  return { onFiles, zone: screen.getByRole('group', { name: 'Arraste os vídeos para cá' }) };
}

/** Dados de um arraste de arquivos, como o navegador entrega. */
const dragData = (files: File[]) => ({ dataTransfer: { files, types: ['Files'] } });

describe('FileDropzone', () => {
  it('é um grupo nomeado, com as regras ligadas ao botão e ao seletor de arquivos', () => {
    const { zone } = setup();
    const button = screen.getByRole('button', { name: 'Escolher arquivos' });
    expect(button).toHaveAccessibleDescription('MP4 ou MOV, até 1 GB cada.');
    const input = screen.getByLabelText('Arraste os vídeos para cá: escolher arquivos');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('accept', 'video/mp4,.mov');
    expect(input).toHaveAttribute('multiple');
    expect(zone).toHaveClass('rounded-inner', 'border-dashed');
  });

  it('entrega os arquivos escolhidos pelo seletor, na ordem, e aceita escolher os mesmos de novo', async () => {
    const user = userEvent.setup();
    const { onFiles } = setup();
    const input = screen.getByLabelText<HTMLInputElement>('Arraste os vídeos para cá: escolher arquivos');
    await user.upload(input, [video('a.mp4'), video('b.mp4')]);
    expect(onFiles).toHaveBeenCalledTimes(1);
    expect((onFiles.mock.calls[0]![0] as File[]).map((file) => file.name)).toEqual(['a.mp4', 'b.mp4']);
    expect(input.value).toBe('');
    await user.upload(input, video('a.mp4'));
    expect(onFiles).toHaveBeenCalledTimes(2);
  });

  it('o botão abre o seletor do sistema (caminho do teclado)', async () => {
    const user = userEvent.setup();
    setup();
    const input = screen.getByLabelText<HTMLInputElement>('Arraste os vídeos para cá: escolher arquivos');
    const click = vi.spyOn(input, 'click');
    screen.getByRole('button', { name: 'Escolher arquivos' }).focus();
    await user.keyboard('{Enter}');
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('destaca a área enquanto arquivos passam por cima e entrega o que for solto', () => {
    const { onFiles, zone } = setup();
    const files = [video('solto.mp4')];
    fireEvent.dragEnter(zone, dragData(files));
    expect(zone).toHaveAttribute('data-over', 'true');
    fireEvent.dragLeave(zone);
    expect(zone).not.toHaveAttribute('data-over');
    fireEvent.dragEnter(zone, dragData(files));
    fireEvent.drop(zone, dragData(files));
    expect(zone).not.toHaveAttribute('data-over');
    expect(onFiles).toHaveBeenCalledWith(files);
  });

  it('arrastar texto (sem arquivos) não ativa a área', () => {
    const { zone } = setup();
    fireEvent.dragEnter(zone, { dataTransfer: { files: [], types: ['text/plain'] } });
    expect(zone).not.toHaveAttribute('data-over');
  });

  it('com multiple=false entrega só o primeiro arquivo solto', () => {
    const { onFiles, zone } = setup({ multiple: false });
    expect(screen.getByRole('button', { name: 'Escolher arquivo' })).toBeInTheDocument();
    fireEvent.drop(zone, dragData([video('um.mp4'), video('dois.mp4')]));
    expect((onFiles.mock.calls[0]![0] as File[]).map((file) => file.name)).toEqual(['um.mp4']);
  });

  it('desabilitada: não entrega o que for solto, mas também não deixa o navegador abrir o arquivo', () => {
    const { onFiles, zone } = setup({ disabled: true });
    const over = { dataTransfer: { files: [video('a.mp4')], types: ['Files'], dropEffect: 'copy' } };
    // `fireEvent` devolve false quando o evento foi cancelado (preventDefault): sem isso o navegador navega até o arquivo.
    expect(fireEvent.dragOver(zone, over)).toBe(false);
    expect(over.dataTransfer.dropEffect).toBe('none');
    expect(fireEvent.drop(zone, dragData([video('a.mp4')]))).toBe(false);
    expect(zone).not.toHaveAttribute('data-over');
    expect(onFiles).not.toHaveBeenCalled();
    // Texto arrastado segue o comportamento normal do navegador.
    expect(fireEvent.dragOver(zone, { dataTransfer: { files: [], types: ['text/plain'] } })).toBe(true);
  });

  it('habilitada: aceita o arraste sem trocar o efeito do cursor', () => {
    const { zone } = setup();
    const over = { dataTransfer: { files: [video('a.mp4')], types: ['Files'], dropEffect: 'copy' } };
    expect(fireEvent.dragOver(zone, over)).toBe(false);
    expect(over.dataTransfer.dropEffect).toBe('copy');
  });

  it('desabilitada: não aceita soltar nem escolher', () => {
    const { onFiles, zone } = setup({ disabled: true, compact: true, buttonLabel: 'Adicionar vídeos' });
    expect(screen.getByRole('button', { name: 'Adicionar vídeos' })).toBeDisabled();
    expect(screen.getByLabelText('Arraste os vídeos para cá: adicionar vídeos')).toBeDisabled();
    fireEvent.dragEnter(zone, dragData([video('a.mp4')]));
    fireEvent.drop(zone, dragData([video('a.mp4')]));
    expect(zone).not.toHaveAttribute('data-over');
    expect(onFiles).not.toHaveBeenCalled();
  });
});
