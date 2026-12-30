import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/auth/PasswordReset";

export const metadata: Metadata = { title: "Nova senha", robots: { index: false, follow: false } };

/** Better Auth redirects here from the e-mail link with ?token=… (or ?error=INVALID_TOKEN). */
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string; error?: string }> }) {
  const { token, error } = await searchParams;
  return <ResetPasswordForm token={token ?? null} invalid={!!error} />;
}
