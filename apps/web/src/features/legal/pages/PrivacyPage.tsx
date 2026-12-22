import { Link } from 'react-router';
import { PATHS } from '@/app/paths';
import { ContactLine, ExternalLink, LegalLayout, LegalSection } from '../components/LegalLayout';
import { GOOGLE_LINKS } from '../legal-links';

/**
 * /privacidade — Política de Privacidade (pública, sem sessão). O texto descreve o que o sistema faz de verdade:
 * docs/PLANEJAMENTO.md (§3, §5, §9) e docs/integracoes.md (permissões pedidas em cada rede).
 */
export default function PrivacyPage() {
  return (
    <LegalLayout
      title="Política de Privacidade"
      lead={({ appName, companyName }) => (
        <p>
          O {appName} é uma plataforma que publica o mesmo vídeo vertical em vários perfis do Instagram, do TikTok, do
          Facebook e do YouTube (inclusive Shorts) e acompanha os resultados.
          {companyName ? ` É operado por ${companyName}.` : ''} Esta política explica quais dados o sistema trata, para
          quê, com quem são compartilhados e como você exerce os seus direitos.
        </p>
      )}
    >
      {(context) => (
        <>
          <LegalSection title="1. Dados que tratamos">
            <ul>
              <li>
                <strong>Conta de acesso ao {context.appName}:</strong> nome, e-mail, foto de perfil (opcional), perfil
                de acesso, área de trabalho, senha (guardada apenas como resumo criptográfico Argon2id, nunca em texto)
                e dados da sessão de login.
              </li>
              <li>
                <strong>Contas das redes conectadas por você:</strong> identificador da conta, da página ou do canal,
                nome, nome de usuário, foto, endereço público do perfil, número de seguidores e os tokens de acesso
                emitidos pela rede no login oficial (OAuth). Os tokens ficam cifrados (AES-256-GCM). O {context.appName}{' '}
                nunca vê nem guarda a sua senha das redes.
              </li>
              <li>
                <strong>Conteúdo enviado por você:</strong> os vídeos, as miniaturas geradas a partir deles, o
                texto-base, os textos adaptados para cada rede e as opções de publicação (data, perfis de destino,
                privacidade).
              </li>
              <li>
                <strong>Resultados das publicações:</strong> situação de cada envio, link do post e métricas fornecidas
                pelas redes (visualizações, alcance, curtidas, comentários, compartilhamentos, salvamentos e
                seguidores).
              </li>
              <li>
                <strong>Comentários das publicações</strong> (somente se a coleta estiver ligada na área de trabalho):
                texto do comentário, nome e foto pública de quem comentou, data, e a resposta sugerida, aprovada e
                enviada. Valem para Instagram, Facebook e YouTube; o TikTok não oferece esse recurso.
              </li>
              <li>
                <strong>Registros de segurança:</strong> auditoria de ações relevantes (login, conexões, publicações,
                gestão de usuários) e registros técnicos do servidor, sem tokens nem senhas.
              </li>
            </ul>
            <p>
              O sistema usa apenas o cookie de sessão necessário para manter o login. Não há cookies de publicidade nem
              de rastreamento.
            </p>
          </LegalSection>

          <LegalSection title="2. Para que usamos">
            <ul>
              <li>Autenticar você e proteger a conta.</li>
              <li>Publicar ou agendar, a seu pedido, os vídeos nos perfis que você escolher.</li>
              <li>Mostrar o histórico de publicações e o painel de resultados.</li>
              <li>
                Coletar comentários e sugerir respostas. Nenhuma resposta é publicada sem que uma pessoa aprove o
                texto.
              </li>
              <li>Adaptar o texto-base ao formato de cada rede, quando a adaptação por IA está ligada.</li>
              <li>Manter a segurança do serviço e investigar falhas.</li>
            </ul>
            <p>
              Não vendemos dados, não os usamos para publicidade e não os usamos para treinar modelos de inteligência
              artificial.
            </p>
          </LegalSection>

          <LegalSection title="3. Permissões pedidas em cada rede">
            <p>
              As redes são acessadas somente pelas APIs oficiais, com as permissões abaixo, e apenas para as funções
              descritas nesta política.
            </p>
            <ul>
              <li>
                <strong>Instagram (Meta):</strong> identificação da conta profissional, publicação de conteúdo
                (Reels), leitura e resposta de comentários e leitura de métricas.
              </li>
              <li>
                <strong>Facebook (Meta):</strong> lista das Páginas que você administra, publicação de vídeos e Reels
                na Página, leitura e resposta de comentários e leitura de métricas da Página.
              </li>
              <li>
                <strong>TikTok:</strong> identificação básica e números da conta, envio de vídeo (publicação ou
                rascunho na caixa de entrada da conta) e leitura dos vídeos públicos e das métricas deles.
              </li>
              <li>
                <strong>YouTube (Google):</strong> envio de vídeos ao canal, leitura dos dados do canal e dos vídeos,
                leitura e resposta de comentários e leitura de métricas (YouTube Analytics).
              </li>
            </ul>
            <p>
              Os dados recebidos da Meta e do TikTok são usados exclusivamente para as funções acima, em nome da conta
              que autorizou o acesso, e não são repassados a terceiros fora do que está descrito na seção 5.
            </p>
          </LegalSection>

          <LegalSection title="4. Serviços de API do YouTube e dados do Google">
            <p>
              O {context.appName} usa os Serviços de API do YouTube. Ao conectar um canal, você concorda em se vincular
              aos <ExternalLink href={GOOGLE_LINKS.youtubeTerms}>Termos de Serviço do YouTube</ExternalLink>. O
              tratamento de dados pelo Google é descrito na{' '}
              <ExternalLink href={GOOGLE_LINKS.privacy}>Política de Privacidade do Google</ExternalLink>.
            </p>
            <p>
              Do YouTube, o sistema acessa e guarda: identificador, nome e foto do canal, número de inscritos, os
              vídeos enviados por ele, as métricas desses vídeos e, com a coleta ligada, os comentários deles. As
              métricas são atualizadas periodicamente enquanto o canal estiver conectado.
            </p>
            <p>
              Você pode revogar o acesso do {context.appName} a qualquer momento na página de segurança da sua Conta do
              Google, em <ExternalLink href={GOOGLE_LINKS.permissions}>myaccount.google.com/permissions</ExternalLink>,
              ou desconectando o canal na aba Conexões.
            </p>
            <p>
              O uso e a transferência, pelo {context.appName}, de informações recebidas das APIs do Google seguem a{' '}
              <ExternalLink href={GOOGLE_LINKS.userDataPolicy}>
                Política de Dados do Usuário dos Serviços de API do Google
              </ExternalLink>
              , inclusive os requisitos de Uso Limitado (“Limited Use”).
            </p>
          </LegalSection>

          <LegalSection title="5. Com quem compartilhamos">
            <ul>
              <li>
                <strong>As próprias redes</strong> (Meta, TikTok e Google), pelas APIs oficiais: o vídeo, o texto e as
                respostas aprovadas vão para a rede em que você mandou publicar.
              </li>
              <li>
                <strong>Anthropic</strong> (fornecedora do modelo Claude): recebe o texto-base, para adaptá-lo a cada
                rede, e o texto do comentário com as orientações de tom, para sugerir a resposta. Vídeos, tokens e
                senhas não são enviados. Comentário que bate na lista de bloqueio da área não é enviado.
              </li>
              <li>
                <strong>Infraestrutura de hospedagem</strong> usada por quem opera o serviço, para manter o sistema e
                os arquivos no ar.
              </li>
              <li>Autoridades, quando houver obrigação legal.</li>
            </ul>
          </LegalSection>

          <LegalSection title="6. Por quanto tempo guardamos">
            <ul>
              <li>
                <strong>Vídeos:</strong> ficam guardados até o espaço de armazenamento chegar perto do limite; a partir
                daí, os arquivos mais antigos já publicados são removidos. Histórico, miniaturas e números continuam.
              </li>
              <li>
                <strong>Tokens das redes:</strong> até você desconectar a conta. Ao desconectar, os tokens são
                apagados; no TikTok e no Google o acesso também é revogado na rede quando a conta não está conectada em
                outro lugar do sistema.
              </li>
              <li>
                <strong>Histórico, métricas e comentários:</strong> enquanto a área de trabalho existir, ou até o
                pedido de exclusão.
              </li>
              <li>
                <strong>Conta de acesso e registros de auditoria:</strong> enquanto a conta existir e pelo tempo
                necessário para cumprir obrigações legais.
              </li>
            </ul>
          </LegalSection>

          <LegalSection title="7. Segurança">
            <ul>
              <li>Senhas com Argon2id; sessão em cookie HttpOnly e SameSite; proteção contra CSRF; limite de tentativas de login.</li>
              <li>Tokens das redes e chaves dos aplicativos cifrados com AES-256-GCM; nunca aparecem em respostas nem em registros.</li>
              <li>Cada pessoa só enxerga os dados da própria área de trabalho; toda rota exige o perfil de acesso certo.</li>
              <li>Conexão com as redes apenas pelo login oficial (OAuth), em HTTPS.</li>
            </ul>
          </LegalSection>

          <LegalSection title="8. Seus direitos (LGPD)">
            <p>
              Pela Lei Geral de Proteção de Dados (Lei nº 13.709/2018), você pode pedir: confirmação de que tratamos os
              seus dados; acesso; correção; anonimização, bloqueio ou eliminação; portabilidade; informação sobre com
              quem compartilhamos; e a revogação do consentimento. Também pode reclamar à Autoridade Nacional de
              Proteção de Dados (ANPD).
            </p>
            <p>
              Nome, e-mail, foto e senha podem ser corrigidos por você em Configurações. O passo a passo para apagar os
              dados e revogar o acesso das redes está em <Link to={PATHS.dataDeletion}>Exclusão de dados</Link>.
            </p>
            <ContactLine context={context} purpose="Para exercer qualquer um desses direitos" />
          </LegalSection>

          <LegalSection title="9. Mudanças nesta política">
            <p>
              Quando esta política mudar, a data de “Última atualização” no topo da página muda junto. A versão em
              vigor é sempre a publicada neste endereço.
            </p>
          </LegalSection>
        </>
      )}
    </LegalLayout>
  );
}
