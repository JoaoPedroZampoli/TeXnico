import Link from "next/link";
import { StatusScreen } from "@/components/StatusScreen";

export default function NotFound() {
  return (
    <StatusScreen title="Página não encontrada" text="O endereço está errado, a página não existe mais ou você não tem acesso a ela.">
      <Link href="/projects" className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800">
        Ir para meus projetos
      </Link>
    </StatusScreen>
  );
}
