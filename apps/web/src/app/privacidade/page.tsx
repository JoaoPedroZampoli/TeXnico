import type { Metadata } from "next";
import Link from "next/link";
import { Contact, LegalPage } from "@/components/LegalPage";
import { APP_NAME } from "@/lib/config";

export const metadata: Metadata = {
  title: "Política de privacidade",
  description: `Quais dados o ${APP_NAME} guarda, para que servem e como apagá-los.`,
};
// CONTACT_EMAIL is read at runtime: the Docker image is built without it.
export const dynamic = "force-dynamic";

export default function PrivacyPage() {
  return (
    <LegalPage title="Política de privacidade" updated="24 de dezembro de 2026">
      <p>O {APP_NAME} guarda só o necessário para funcionar. Não há anúncios nem ferramentas de rastreamento, e seus dados não são vendidos.</p>

      <h2>O que guardamos</h2>
      <ul>
        <li><b>Conta:</b> nome, e-mail e foto (se você entrar com Google ou GitHub). Da senha guardamos só um código irreversível (hash), que não permite descobri-la.</li>
        <li><b>Projetos:</b> textos, arquivos enviados, comentários, mensagens do chat e versões anteriores.</li>
        <li><b>Acesso:</b> endereço IP e navegador de cada sessão, para manter você conectado e proteger a conta.</li>
      </ul>

      <h2>Para que usamos</h2>
      <p>Para prestar o serviço que você pediu: entrar na conta, editar em grupo, gerar o PDF e enviar os e-mails da conta, como o de recuperação de senha. Os dados de acesso servem à segurança do serviço.</p>

      <h2>Quem pode ver</h2>
      <ul>
        <li><b>Participantes do projeto</b> veem o conteúdo dele, além do seu nome, e-mail e foto. Quem tem um link de convite ativo pode entrar no projeto.</li>
        <li><b>Quem administra o site</b> tem acesso técnico ao servidor e ao banco de dados. O conteúdo dos projetos fica criptografado no banco, mas não de ponta a ponta: o servidor tem a chave, porque precisa ler o texto para gerar o PDF.</li>
        <li><b>Fornecedores</b> de hospedagem, banco de dados e envio de e-mail processam os dados para o site funcionar, e podem estar fora do Brasil. O Google e o GitHub participam só se você escolher entrar por eles.</li>
      </ul>

      <h2>Cookies</h2>
      <p>Usamos apenas os cookies que mantêm você conectado. Preferências do editor, como a compilação automática, ficam salvas no seu navegador.</p>

      <h2>Por quanto tempo</h2>
      <p>Os dados ficam guardados enquanto a conta ou o projeto existir. Ao excluir um projeto, o conteúdo e as versões dele são apagados do banco. Cópias de segurança dos fornecedores podem durar mais algum tempo.</p>

      <h2>Seus direitos</h2>
      <p>Pela LGPD, você pode acessar, corrigir, levar e apagar seus dados. Em <Link href="/account">Minha conta</Link> dá para mudar o nome e excluir a conta, e cada projeto pode ser baixado em .zip.</p>
      <p>Ao excluir a conta, os projetos que são só seus também são apagados. O que você escreveu em projetos de outras pessoas, incluindo comentários e chat com o seu nome, continua neles.</p>
      <p>Para dúvidas ou outros pedidos, <Contact />.</p>
    </LegalPage>
  );
}
