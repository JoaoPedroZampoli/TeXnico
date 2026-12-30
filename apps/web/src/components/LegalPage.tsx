import Link from "next/link";
import type { ReactNode } from "react";
import { APP_NAME } from "@/lib/config";
import { CONTACT_EMAIL } from "@/lib/site";
import { Logo } from "./ui";

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <div className="min-h-full bg-white">
      <header className="border-b border-zinc-100">
        <div className="mx-auto max-w-2xl px-6 py-3.5">
          <Link href="/" className="inline-flex items-center gap-2.5 font-semibold tracking-tight">
            <Logo /> {APP_NAME}
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-6 py-14">
        <h1 className="font-display text-4xl tracking-tight sm:text-5xl">{title}</h1>
        <p className="mt-3 text-sm text-zinc-500">Atualizado em {updated}</p>
        <div className="mt-10 space-y-4 leading-relaxed text-zinc-700 [&_a]:underline [&_a]:underline-offset-4 [&_h2]:pt-6 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-zinc-900 [&_li]:mt-1.5 [&_ul]:list-disc [&_ul]:pl-5">
          {children}
        </div>
      </main>
      <LegalFooter />
    </div>
  );
}

export function LegalFooter() {
  return (
    <footer className="mx-auto flex max-w-2xl gap-5 border-t border-zinc-100 px-6 py-8 text-sm text-zinc-500">
      <Link href="/privacidade" className="hover:text-zinc-900">Privacidade</Link>
      <Link href="/termos" className="hover:text-zinc-900">Termos de uso</Link>
    </footer>
  );
}

/** How to reach whoever runs this installation (CONTACT_EMAIL). */
export function Contact() {
  if (!CONTACT_EMAIL) return <>fale com a pessoa que administra este site</>;
  return (
    <>
      escreva para <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
    </>
  );
}
