import { zodResolver } from '@hookform/resolvers/zod';
import { createBlockRequestSchema, type Block, type CreateBlockRequest } from '@octopus/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Button, Dialog, Field, InlineAlert, Input, notify } from '@/design-system';
import { applyApiError } from '@/lib/form-errors';
import { useCreateBlock, useUpdateBlock } from '../queries';

export type BlockNameTarget = { mode: 'create' } | { mode: 'rename'; block: Block };

/** Criar (POST /blocks) ou renomear (PATCH /blocks/:id): um campo só, o nome do bloco. */
function BlockNameForm({ target, onClose }: { target: BlockNameTarget; onClose: () => void }) {
  const create = useCreateBlock();
  const update = useUpdateBlock();
  const pending = create.isPending || update.isPending;
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<CreateBlockRequest>({
    resolver: zodResolver(createBlockRequestSchema),
    defaultValues: { name: target.mode === 'rename' ? target.block.name : '' },
  });

  const onError = (error: unknown) =>
    setFormError(applyApiError(error, form.setError, ['name'], { BLOCK_NAME_IN_USE: 'name' }));

  const onSubmit = form.handleSubmit(({ name }) => {
    if (pending) return;
    setFormError(null);
    if (target.mode === 'create') {
      create.mutate(
        { name },
        {
          onSuccess: (block) => {
            notify.success('Bloco criado', block.name);
            onClose();
          },
          onError,
        },
      );
      return;
    }
    if (name === target.block.name) {
      onClose();
      return;
    }
    update.mutate(
      { id: target.block.id, name },
      {
        onSuccess: (block) => {
          notify.success('Bloco renomeado', block.name);
          onClose();
        },
        onError,
      },
    );
  });

  return (
    <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
      {formError ? <InlineAlert>{formError}</InlineAlert> : null}
      <Field
        label="Nome do bloco"
        hint="Um nome para reconhecer o conjunto de contas, como o da marca, da loja ou do cliente."
        error={form.formState.errors.name?.message}
        required
      >
        <Input autoComplete="off" autoFocus maxLength={60} {...form.register('name')} />
      </Field>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={onClose} disabled={pending}>
          Cancelar
        </Button>
        <Button type="submit" variant="primary" loading={pending}>
          {target.mode === 'create' ? 'Criar bloco' : 'Salvar'}
        </Button>
      </div>
    </form>
  );
}

export interface BlockNameDialogProps {
  /** null = fechado. */
  target: BlockNameTarget | null;
  onClose: () => void;
}

/** Diálogo de criar ou renomear bloco (RF-16). */
export function BlockNameDialog({ target, onClose }: BlockNameDialogProps) {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => (next ? undefined : onClose())}
      size="sm"
      title={target?.mode === 'rename' ? 'Renomear bloco' : 'Novo bloco de conexão'}
      description={
        target?.mode === 'rename'
          ? undefined
          : 'Um bloco reúne uma conta de cada rede: Facebook (com até 5 fanpages), Instagram, TikTok e YouTube.'
      }
    >
      {target ? (
        <BlockNameForm key={target.mode === 'rename' ? target.block.id : 'create'} target={target} onClose={onClose} />
      ) : null}
    </Dialog>
  );
}
