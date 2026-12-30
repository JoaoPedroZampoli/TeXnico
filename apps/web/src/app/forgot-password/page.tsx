import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ForgotPasswordForm, ResetUnavailable } from "@/components/auth/PasswordReset";
import { emailEnabled } from "@/lib/email";
import { getSession } from "@/lib/session";
import { CONTACT_EMAIL } from "@/lib/site";

export const metadata: Metadata = { title: "Esqueci a senha", robots: { index: false, follow: false } };

// Whether e-mail is configured is only known at runtime: the Docker image is built without RESEND_API_KEY.
export const dynamic = "force-dynamic";

export default async function Page() {
  if (await getSession()) redirect("/projects");
  if (!emailEnabled) return <ResetUnavailable contact={CONTACT_EMAIL} />;
  return <ForgotPasswordForm localHint={!process.env.RESEND_API_KEY} />;
}
