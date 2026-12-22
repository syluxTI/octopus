import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { ContactLine, ExternalLink, LegalLayout, LegalSection } from '../components/LegalLayout';
import { REVOKE_LINKS } from '../legal-links';

/** /exclusao-de-dados — como pedir a exclusão dos dados e revogar o acesso em cada rede (pública, sem sessão). */
export default function DataDeletionPage() {
  return (
    <LegalLayout
      title="Exclusão de dados"
      lead={({ appName }) => (
        <p>
          Como apagar os dados que o {appName} guarda sobre você e sobre as contas de redes sociais que você conectou, e
          como retirar o acesso do sistema em cada rede.
        </p>
      )}
    >
      {(context) => (
        <>
          <LegalSection title="1. Desconectar uma conta de rede social">
            <ol>
              <li>Entre no {context.appName} e abra a aba Conexões.</li>
              <li>No bloco da conta, escolha desconectar a rede (Instagram, Facebook, TikTok ou YouTube).</li>
            </ol>
            <p>
              Os tokens de acesso daquela conta são apagados na hora e o sistema deixa de publicar, ler métricas e
              coletar comentários nela. No TikTok e no Google, o acesso também é revogado na própria rede quando a
              conta não está conectada em outro lugar do sistema. O histórico das publicações já feitas continua na
              Biblioteca até você pedir a exclusão (seção 3).
            </p>
          </LegalSection>

          <LegalSection title="2. Revogar o acesso direto na rede">
            <p>Você também pode retirar o acesso sem entrar no {context.appName}:</p>
            <ul>
              <li>
                <strong>Google / YouTube:</strong> abra{' '}
                <ExternalLink href={REVOKE_LINKS.google}>myaccount.google.com/permissions</ExternalLink>, escolha o
                aplicativo e toque em “Remover acesso”.
              </li>
              <li>
                <strong>Facebook:</strong> em Configurações e privacidade → Configurações →{' '}
                <ExternalLink href={REVOKE_LINKS.facebook}>Integrações comerciais</ExternalLink> (ou “Aplicativos e
                sites”), remova o aplicativo.
              </li>
              <li>
                <strong>Instagram:</strong> em Configurações →{' '}
                <ExternalLink href={REVOKE_LINKS.instagram}>Apps e sites</ExternalLink> (ou “Permissões de apps”),
                remova o aplicativo.
              </li>
              <li>
                <strong>TikTok:</strong> no aplicativo, em Configurações e privacidade → Segurança e permissões →
                Gerenciar permissões de apps, remova o acesso.
              </li>
            </ul>
            <p>
              Depois da revogação, a conexão aparece como expirada no {context.appName} e nada mais é publicado nem
              lido naquela conta.
            </p>
          </LegalSection>

          <LegalSection title="3. Pedir a exclusão dos dados">
            <ContactLine context={context} purpose="Para pedir a exclusão" />
            <p>Diga no pedido o e-mail da sua conta no sistema e o que deseja apagar:</p>
            <ul>
              <li>a sua conta de acesso (nome, e-mail, foto e sessões);</li>
              <li>os dados de uma conta de rede conectada (identificadores, nome, foto, tokens);</li>
              <li>vídeos, textos, histórico de publicações, métricas e comentários coletados.</li>
            </ul>
            <p>
              O pedido é respondido dentro do prazo previsto na Lei Geral de Proteção de Dados. Depois de confirmado,
              os dados são apagados do sistema; podem permanecer apenas os registros que a lei obriga a manter.
              Publicações já feitas continuam nas redes: para removê-las, apague o post na própria rede.
            </p>
          </LegalSection>

          <LegalSection title="4. O que é apagado sozinho">
            <ul>
              <li>
                Arquivos de vídeo antigos já publicados, quando o espaço de armazenamento chega perto do limite
                (histórico, miniaturas e números continuam).
              </li>
              <li>Tokens de acesso, assim que a conta é desconectada.</li>
              <li>Sessões de login, quando expiram ou quando você sai.</li>
            </ul>
            <p>
              Mais detalhes sobre o tratamento dos dados estão na{' '}
              <Link to={PATHS.privacy}>Política de Privacidade</Link>.
            </p>
          </LegalSection>
        </>
      )}
    </LegalLayout>
  );
}
