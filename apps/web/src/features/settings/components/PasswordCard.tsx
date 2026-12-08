import { useId } from 'react';
import { Card, CardHeader, notify } from '@/design-system';
import { ChangePasswordForm } from '@/features/auth/ChangePasswordForm';

/** Senha (RF-27): confere a atual, troca e encerra as outras sessões abertas. */
export function PasswordCard() {
  const titleId = useId();
  return (
    <Card as="section" aria-labelledby={titleId}>
      <CardHeader
        titleId={titleId}
        title="Senha"
        description="Ao trocar, as outras sessões abertas com a sua conta são encerradas."
      />
      <ChangePasswordForm
        submitLabel="Trocar senha"
        onDone={() => notify.success('Senha alterada', 'As outras sessões foram encerradas.')}
      />
    </Card>
  );
}
