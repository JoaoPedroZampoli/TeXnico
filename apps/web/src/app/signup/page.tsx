import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/AuthForm";
import { socialProviders } from "@/lib/auth";
import { safeNext } from "@/lib/safe-next";
import { getSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "Criar conta",
  description: "Crie sua conta grátis e comece a escrever LaTeX em grupo, sem instalar nada.",
};

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  if (await getSession()) redirect(next);
  return <AuthForm mode="signup" next={next} providers={socialProviders} showSetupHint={process.env.NODE_ENV !== "production"} />;
}
