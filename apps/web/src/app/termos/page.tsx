import type { Metadata } from "next";
import Link from "next/link";
import { Contact, LegalPage } from "@/components/LegalPage";
import { APP_NAME } from "@/lib/config";

export const metadata: Metadata = { title: "Termos de uso", description: `As regras para usar o ${APP_NAME}.` };
// CONTACT_EMAIL is read at runtime: the Docker image is built without it.
export const dynamic = "force-dynamic";

export default function TermsPage() {
  return (
    <LegalPage title="Termos de uso" updated="24 de dezembro de 2026">
      <p>Ao criar uma conta no {APP_NAME}, você concorda com estes termos e com a <Link href="/privacidade">política de privacidade</Link>.</p>

      <h2>O serviço</h2>
      <p>O {APP_NAME} é um editor de LaTeX para escrever em grupo pelo navegador. O uso é gratuito.</p>

      <h2>Seu conteúdo é seu</h2>
      <p>Você continua dono de tudo o que escreve e envia. O {APP_NAME} só guarda, processa e mostra esse conteúdo a quem participa do projeto, para o serviço funcionar.</p>

      <h2>Sua conta</h2>
      <ul>
        <li>Use um e-mail seu e mantenha a senha em segredo.</li>
        <li>Cuidado com os links de convite: qualquer pessoa com o link pode entrar no projeto até você revogá-lo.</li>
        <li>O dono de um projeto decide quem participa e pode excluí-lo para todos.</li>
      </ul>

      <h2>O que não pode</h2>
      <ul>
        <li>Enviar conteúdo ilegal ou que viole direitos de outras pessoas.</li>
        <li>Tentar acessar projetos alheios, burlar a segurança ou sobrecarregar o servidor.</li>
      </ul>
      <p>Contas que fizerem isso podem ser suspensas ou removidas.</p>

      <h2>Disponibilidade</h2>
      <p>O serviço é oferecido como está e pode ficar fora do ar, mudar ou ser encerrado. Baixe cópias dos trabalhos importantes, principalmente perto de um prazo de entrega. Nada aqui limita direitos que a lei garante a você.</p>

      <h2>Mudanças e contato</h2>
      <p>Se estes termos mudarem, a data no topo desta página também muda. Para dúvidas, <Contact />.</p>
    </LegalPage>
  );
}
