import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { ContactLine, ExternalLink, LegalLayout, LegalSection } from '../components/LegalLayout';
import { GOOGLE_LINKS } from '../legal-links';

/** /termos — Termos de Uso (públicos, sem sessão). */
export default function TermsPage() {
  return (
    <LegalLayout
      title="Termos de Uso"
      lead={({ appName, companyName }) => (
        <p>
          Estes termos valem para quem usa o {appName}
          {companyName ? `, operado por ${companyName}` : ''}. Ao entrar no sistema ou conectar uma conta de rede social,
          você concorda com eles e com a <Link className="font-medium underline" to={PATHS.privacy}>Política de Privacidade</Link>.
        </p>
      )}
    >
      {(context) => (
        <>
          <LegalSection title="1. O que o serviço faz">
            <p>
              O {context.appName} publica ou agenda o mesmo vídeo vertical em vários perfis do Instagram, do TikTok, do
              Facebook e do YouTube (inclusive Shorts), adapta o texto para cada rede, acompanha a situação e os
              resultados de cada publicação e, quando ligado, reúne os comentários e sugere respostas para aprovação.
              O sistema não edita vídeos e só usa as APIs oficiais de cada rede.
            </p>
          </LegalSection>

          <LegalSection title="2. Conta de acesso">
            <ul>
              <li>As contas são criadas pela pessoa que administra o sistema; não há cadastro aberto.</li>
              <li>A senha é pessoal. Guarde-a em segredo e avise o administrador se suspeitar de uso indevido.</li>
              <li>Você responde pelo que for feito com a sua conta.</li>
            </ul>
          </LegalSection>

          <LegalSection title="3. Contas das redes conectadas">
            <ul>
              <li>Conecte apenas contas, páginas e canais que você tem autorização para administrar.</li>
              <li>
                A conexão é feita pelo login oficial de cada rede. Você pode desconectar a qualquer momento na aba
                Conexões ou revogar o acesso direto na rede (veja <Link to={PATHS.dataDeletion}>Exclusão de dados</Link>).
              </li>
              <li>
                O uso de cada rede continua sujeito aos termos dela. Ao conectar um canal do YouTube, você concorda em
                se vincular aos <ExternalLink href={GOOGLE_LINKS.youtubeTerms}>Termos de Serviço do YouTube</ExternalLink>
                ; o {context.appName} usa os Serviços de API do YouTube.
              </li>
            </ul>
          </LegalSection>

          <LegalSection title="4. Conteúdo que você publica">
            <ul>
              <li>Você é responsável pelos vídeos, textos e respostas enviados e precisa ter os direitos sobre eles.</li>
              <li>
                O conteúdo deve respeitar a lei e as regras de cada rede. É proibido usar o sistema para spam,
                conteúdo ilegal, enganoso ou que viole direitos de terceiros.
              </li>
              <li>
                Você autoriza o {context.appName} a guardar o conteúdo e a enviá-lo, em seu nome, aos perfis que
                escolher — e só a eles.
              </li>
            </ul>
          </LegalSection>

          <LegalSection title="5. Textos e respostas sugeridos por IA">
            <ul>
              <li>
                A adaptação do texto e as sugestões de resposta são geradas por um modelo de inteligência artificial e
                podem conter erros: revise antes de publicar.
              </li>
              <li>
                Nenhuma resposta a comentário é enviada automaticamente. Só vai para a rede o texto que uma pessoa
                aprovou.
              </li>
            </ul>
          </LegalSection>

          <LegalSection title="6. Limites e disponibilidade">
            <ul>
              <li>
                As redes impõem limites, revisões e regras próprias (cotas diárias, formatos aceitos, auditorias). Uma
                publicação pode atrasar, ficar restrita ou ser recusada pela rede; o sistema mostra o motivo e permite
                reenviar.
              </li>
              <li>
                No TikTok, o vídeo pode chegar como rascunho na caixa de entrada da conta, para você concluir a
                publicação no aplicativo do TikTok.
              </li>
              <li>
                O serviço depende das redes e de fornecedores de infraestrutura e pode ficar indisponível
                temporariamente. Mudanças nas APIs das redes podem alterar ou encerrar funções.
              </li>
              <li>
                Os arquivos de vídeo não ficam guardados para sempre: quando o espaço chega perto do limite, os mais
                antigos já publicados são removidos. Mantenha a sua própria cópia.
              </li>
            </ul>
          </LegalSection>

          <LegalSection title="7. Suspensão e encerramento">
            <p>
              O acesso pode ser bloqueado em caso de uso contrário a estes termos, à lei ou às regras das redes. Você
              pode pedir o encerramento da conta e a exclusão dos dados a qualquer momento, como descrito em{' '}
              <Link to={PATHS.dataDeletion}>Exclusão de dados</Link>.
            </p>
          </LegalSection>

          <LegalSection title="8. Mudanças e lei aplicável">
            <p>
              Estes termos podem ser atualizados; a data de “Última atualização” no topo indica a versão em vigor.
              Aplica-se a legislação brasileira, inclusive a Lei Geral de Proteção de Dados.
            </p>
            <ContactLine context={context} purpose="Em caso de dúvida sobre estes termos" />
          </LegalSection>
        </>
      )}
    </LegalLayout>
  );
}
