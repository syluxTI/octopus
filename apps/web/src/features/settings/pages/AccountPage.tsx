import { AccountCard } from '../components/AccountCard';
import { PasswordCard } from '../components/PasswordCard';

/** /configuracoes — Minha conta e Senha, lado a lado no computador e empilhados no celular. */
export default function AccountPage() {
  return (
    <div className="grid items-start gap-cards lg:grid-cols-2">
      <AccountCard />
      <PasswordCard />
    </div>
  );
}
