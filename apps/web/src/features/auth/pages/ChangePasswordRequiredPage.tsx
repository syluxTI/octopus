import { useNavigate } from 'react-router';
import { HOME_PATH } from '@/app/paths';
import { Button, notify } from '@/design-system';
import { AuthLayout } from '../AuthLayout';
import { ChangePasswordForm } from '../ChangePasswordForm';
import { useLogout } from '../session';

/**
 * /trocar-senha — primeiro acesso com a senha definida pelo administrador (`mustChangePassword`).
 * Enquanto a senha não for trocada, a API só responde a esta troca, à sessão e ao "Sair".
 */
export default function ChangePasswordRequiredPage() {
  const navigate = useNavigate();
  const logout = useLogout();
  return (
    <AuthLayout
      title="Crie a sua senha"
      description="A senha atual foi definida pelo administrador. Troque por uma só sua para continuar."
    >
      <ChangePasswordForm
        currentLabel="Senha recebida do administrador"
        submitLabel="Salvar e continuar"
        onDone={() => {
          notify.success('Senha criada');
          void navigate(HOME_PATH, { replace: true });
        }}
        secondaryAction={
          <Button variant="ghost" loading={logout.isPending} onClick={() => logout.mutate()}>
            Sair
          </Button>
        }
      />
    </AuthLayout>
  );
}
