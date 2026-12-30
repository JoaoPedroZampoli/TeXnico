import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/AuthForm";
import { socialProviders } from "@/lib/auth";
import { safeNext } from "@/lib/safe-next";
import { getSession } from "@/lib/session";

export const metadata: Metadata = { title: "Entrar" };

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string; reset?: string }> }) {
  const { next: rawNext, reset } = await searchParams;
  const next = safeNext(rawNext);
  if (await getSession()) redirect(next);
  return (
    <AuthForm
      mode="login"
      next={next}
      providers={socialProviders}
      showSetupHint={process.env.NODE_ENV !== "production"}
      notice={reset ? "Senha alterada! Entre com a nova senha." : undefined}
    />
  );
}
