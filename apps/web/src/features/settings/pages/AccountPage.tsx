import { AccountCard } from '../components/AccountCard';
import { CommentSettingsCard } from '../components/CommentSettingsCard';
import { PasswordCard } from '../components/PasswordCard';

/**
 * /configuracoes — Minha conta e Senha, lado a lado no computador e empilhados no celular; embaixo, as preferências
 * de comentários da área de trabalho ativa (todos os perfis de acesso).
 */
export default function AccountPage() {
  return (
    <div className="grid items-start gap-cards lg:grid-cols-2">
      <AccountCard />
      <PasswordCard />
      <CommentSettingsCard className="min-w-0 lg:col-span-2" />
    </div>
  );
}
