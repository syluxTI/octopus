import { zodResolver } from '@hookform/resolvers/zod';
import { loginRequestSchema, type LoginRequest } from '@octopus/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Navigate, useSearchParams } from 'react-router';
import { NEXT_PARAM, PATHS, safeNextPath } from '@/app/paths';
import { Button, Field, formatCountdown, InlineAlert, Input, PasswordInput, Spinner } from '@/design-system';
import { AuthLayout } from '../AuthLayout';
import { describeLoginError } from '../login-errors';
import { useLogin, useSession } from '../session';
import { useLockCountdown } from '../use-lock-countdown';

/** /login — e-mail e senha. Depois de entrar, volta para a tela pedida (?next=) ou vai para o Dashboard. */
export default function LoginPage() {
  const { user, isLoading } = useSession();
  const [params] = useSearchParams();
  const login = useLogin();
  const lock = useLockCountdown();
  const [failure, setFailure] = useState<{ message: string; locked: boolean } | null>(null);
  const form = useForm<LoginRequest>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { email: '', password: '' },
  });
  const { errors } = form.formState;

  if (user) {
    const next = safeNextPath(params.get(NEXT_PARAM));
    return <Navigate to={user.mustChangePassword ? PATHS.changePassword : next} replace />;
  }
  if (isLoading) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Spinner size="lg" label="Carregando o Octopus" />
      </div>
    );
  }

  const isLocked = lock.remaining > 0;
  const onSubmit = form.handleSubmit((values) => {
    if (isLocked) return;
    setFailure(null);
    login.mutate(values, {
      onError: (error) => {
        const view = describeLoginError(error);
        setFailure({ message: view.message, locked: view.lockSeconds !== undefined });
        if (view.lockSeconds !== undefined) lock.start(view.lockSeconds);
        else form.setFocus('password');
      },
    });
  });

  return (
    <AuthLayout title="Entrar" description="Use o e-mail e a senha da sua conta.">
      <form noValidate onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
        {failure ? (
          <InlineAlert>
            {failure.locked && !isLocked ? 'O bloqueio terminou. Você já pode tentar de novo.' : failure.message}
            {isLocked ? (
              <span className="mt-1 block font-semibold">
                Tente de novo em <span className="tabular">{formatCountdown(lock.remaining)}</span>.
              </span>
            ) : null}
          </InlineAlert>
        ) : null}
        <Field label="E-mail" error={errors.email?.message}>
          <Input
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
            {...form.register('email')}
          />
        </Field>
        <Field label="Senha" error={errors.password?.message}>
          <PasswordInput autoComplete="current-password" {...form.register('password')} />
        </Field>
        <Button
          type="submit"
          variant="primary"
          size="lg"
          fullWidth
          loading={login.isPending}
          disabled={isLocked}
          className="mt-1"
        >
          Entrar
        </Button>
        <p className="micro-meta text-center text-fg-muted">
          Esqueceu a senha? Peça ao administrador para definir uma nova.
        </p>
      </form>
    </AuthLayout>
  );
}
