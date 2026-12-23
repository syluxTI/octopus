import {
  CONNECTION_STATUSES,
  MEDIA_STATUSES,
  PUBLICATION_STATUSES,
  TARGET_STATUSES,
  USER_STATUSES,
} from '@octopus/shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Avatar } from './Avatar';
import { Carousel } from './Carousel';
import { DataTable, type DataTableColumn } from './DataTable';
import { Pagination } from './Pagination';
import {
  ConnectionStatusPill,
  MediaStatusPill,
  PublicationStatusPill,
  StatusPill,
  TargetStatusPill,
  UserStatusPill,
} from './StatusPill';
import {
  CONNECTION_STATUS_TONE,
  MEDIA_STATUS_TONE,
  PUBLICATION_STATUS_TONE,
  TARGET_STATUS_TONE,
  USER_STATUS_TONE,
} from './status-tones';

describe('StatusPill', () => {
  it('mostra a situação em texto, com o tom marcado', () => {
    render(<StatusPill tone="alert">Com erro</StatusPill>);
    const pill = screen.getByText('Com erro').closest('[data-tone]');
    expect(pill).toHaveAttribute('data-tone', 'alert');
    expect(pill).toHaveClass('rounded-pill', 'text-alert-ink');
  });

  it('a cor saturada de alerta fica só no tom de alerta', () => {
    const { container } = render(
      <>
        <StatusPill tone="success">a</StatusPill>
        <StatusPill tone="progress">b</StatusPill>
        <StatusPill tone="warning">c</StatusPill>
        <StatusPill tone="neutral">d</StatusPill>
        <StatusPill tone="muted">e</StatusPill>
      </>,
    );
    expect(container.innerHTML).not.toMatch(/alert/);
  });

  it('toda situação do contrato tem tom e rótulo em pt-BR', () => {
    for (const status of CONNECTION_STATUSES) expect(CONNECTION_STATUS_TONE[status]).toBeTruthy();
    for (const status of TARGET_STATUSES) expect(TARGET_STATUS_TONE[status]).toBeTruthy();
    for (const status of PUBLICATION_STATUSES) expect(PUBLICATION_STATUS_TONE[status]).toBeTruthy();
    for (const status of MEDIA_STATUSES) expect(MEDIA_STATUS_TONE[status]).toBeTruthy();
    for (const status of USER_STATUSES) expect(USER_STATUS_TONE[status]).toBeTruthy();

    render(
      <>
        <ConnectionStatusPill status="EXPIRED" />
        <TargetStatusPill status="WAITING_LIMIT" />
        <PublicationStatusPill status={PUBLICATION_STATUSES[0]} />
        <MediaStatusPill status={MEDIA_STATUSES[0]} />
        <UserStatusPill status="BLOCKED" />
      </>,
    );
    expect(screen.getByText('Bloqueado').closest('[data-tone]')).toHaveAttribute('data-tone', 'muted');
    expect(screen.getByText('Expirada').closest('[data-tone]')).toHaveAttribute('data-tone', 'alert');
    expect(document.querySelectorAll('[data-tone]')).toHaveLength(5);
  });
});

describe('Avatar', () => {
  it('sem foto mostra as iniciais e o nome como texto alternativo', () => {
    render(<Avatar name="Marina Duarte" />);
    const avatar = screen.getByRole('img', { name: 'Marina Duarte' });
    expect(avatar).toHaveTextContent('MD');
    expect(avatar).toHaveClass('size-circle', 'rounded-pill');
  });

  it('com foto mostra a imagem e volta às iniciais se ela falhar', () => {
    render(<Avatar name="Marina Duarte" src="/api/v1/users/1/photo?v=2" />);
    const avatar = screen.getByRole('img', { name: 'Marina Duarte' });
    const image = avatar.querySelector('img')!;
    expect(image).toHaveAttribute('src', '/api/v1/users/1/photo?v=2');
    expect(avatar).not.toHaveTextContent('MD');
    fireEvent.error(image);
    expect(avatar.querySelector('img')).toBeNull();
    expect(avatar).toHaveTextContent('MD');
  });

  it('decorativo não é lido (o nome já está ao lado)', () => {
    const { container } = render(<Avatar name="Marina Duarte" decorative size="xl" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('Pagination', () => {
  it('mostra o intervalo, a página e navega', async () => {
    const onPageChange = vi.fn();
    render(<Pagination page={2} totalPages={5} total={97} pageSize={20} onPageChange={onPageChange} label="Páginas de usuários" />);
    const nav = screen.getByRole('navigation', { name: 'Páginas de usuários' });
    expect(within(nav).getByText('21–40 de 97')).toBeInTheDocument();
    expect(within(nav).getByText('Página 2 de 5')).toBeInTheDocument();
    await userEvent.click(within(nav).getByRole('button', { name: 'Próxima página' }));
    await userEvent.click(within(nav).getByRole('button', { name: 'Página anterior' }));
    expect(onPageChange.mock.calls).toEqual([[3], [1]]);
  });

  it('trava os botões nos extremos e quando desativada', () => {
    const { rerender } = render(<Pagination page={1} totalPages={3} onPageChange={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Próxima página' })).toBeEnabled();
    rerender(<Pagination page={3} totalPages={3} onPageChange={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Próxima página' })).toBeDisabled();
    rerender(<Pagination page={2} totalPages={3} disabled onPageChange={() => undefined} />);
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Próxima página' })).toBeDisabled();
  });

  it('última página mostra o intervalo até o total; lista vazia não mostra intervalo', () => {
    const { rerender } = render(<Pagination page={5} totalPages={5} total={97} pageSize={20} onPageChange={() => undefined} />);
    expect(screen.getByText('81–97 de 97')).toBeInTheDocument();
    rerender(<Pagination page={1} totalPages={0} total={0} pageSize={20} onPageChange={() => undefined} />);
    expect(screen.getByText('Página 1 de 1')).toBeInTheDocument();
    expect(screen.queryByText(/de 0/)).not.toBeInTheDocument();
  });
});

describe('DataTable', () => {
  interface Row {
    id: string;
    name: string;
    role: string;
  }
  const rows: Row[] = [
    { id: '1', name: 'Marina Duarte', role: 'Administrador' },
    { id: '2', name: 'Rafael Monteiro', role: 'Cliente' },
  ];
  const columns: DataTableColumn<Row>[] = [
    { id: 'name', header: 'Usuário', primary: true, cell: (row) => row.name },
    { id: 'role', header: 'Perfil', cell: (row) => row.role },
    { id: 'actions', header: 'Ações', hideLabel: true, align: 'right', cell: (row) => <button type="button">Editar {row.name}</button> },
  ];

  it('é uma tabela de verdade: legenda, cabeçalhos e uma linha por item', () => {
    render(<DataTable caption="Usuários do sistema" columns={columns} rows={rows} rowKey={(row) => row.id} />);
    const table = screen.getByRole('table', { name: 'Usuários do sistema' });
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual(['Usuário', 'Perfil', 'Ações']);
    const bodyRows = within(table).getAllByRole('row').slice(1);
    expect(bodyRows).toHaveLength(2);
    expect(within(bodyRows[1]!).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      'Rafael Monteiro',
      'Cliente',
      'Editar Rafael Monteiro',
    ]);
  });

  it('no celular cada célula carrega o rótulo da coluna (menos a principal e a de ações)', () => {
    render(<DataTable caption="Usuários" columns={columns} rows={rows} rowKey={(row) => row.id} />);
    const table = screen.getByRole('table');
    expect(table).toHaveClass('max-md:block');
    const cells = within(within(table).getAllByRole('row')[1]!).getAllByRole('cell');
    expect(cells.map((cell) => cell.getAttribute('data-label'))).toEqual([null, 'Perfil', null]);
    expect(within(table).getAllByRole('rowgroup')[0]).toHaveClass('max-md:sr-only');
  });

  it('carregando mostra esqueletos; sem linhas mostra o estado vazio', () => {
    const { rerender } = render(
      <DataTable caption="Usuários" columns={columns} rows={[]} rowKey={(row) => row.id} loading empty={<p>Nenhum usuário</p>} />,
    );
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getAllByTestId('skeleton').length).toBeGreaterThan(0);
    expect(screen.queryByText('Nenhum usuário')).not.toBeInTheDocument();
    rerender(<DataTable caption="Usuários" columns={columns} rows={[]} rowKey={(row) => row.id} empty={<p>Nenhum usuário</p>} />);
    expect(screen.getByText('Nenhum usuário')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('Carousel', () => {
  it('lista os itens, aceita foco e tem botões com nome', async () => {
    const scrollBy = vi.fn();
    render(
      <Carousel label="Melhores vídeos" header={<h3>Melhores vídeos</h3>}>
        <article>Um</article>
        <article>Dois</article>
        {null}
      </Carousel>,
    );
    const list = screen.getByRole('list', { name: 'Melhores vídeos' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(list).toHaveAttribute('tabindex', '0');
    list.scrollBy = scrollBy;
    await userEvent.click(screen.getByRole('button', { name: 'Próximos' }));
    await userEvent.click(screen.getByRole('button', { name: 'Anteriores' }));
    expect(scrollBy).toHaveBeenCalledTimes(2);
    expect((scrollBy.mock.calls[0]![0] as ScrollToOptions).left).toBeGreaterThan(0);
    expect((scrollBy.mock.calls[1]![0] as ScrollToOptions).left).toBeLessThan(0);
  });
});
