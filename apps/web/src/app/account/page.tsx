import type { Metadata } from "next";
import { and, eq, getDb, account } from "@texcollab/db";
import { AccountSettings } from "@/components/account/AccountSettings";
import { emailEnabled } from "@/lib/email";
import { sharedProjectsOwnedBy } from "@/lib/account";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "Minha conta", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const me = await requireUser("/account");
  const [credentials, sharedProjects] = await Promise.all([
    getDb()
      .select({ password: account.password })
      .from(account)
      .where(and(eq(account.userId, me.id), eq(account.providerId, "credential")))
      .limit(1),
    sharedProjectsOwnedBy(me.id),
  ]);
  return (
    <AccountSettings
      user={{ id: me.id, name: me.name, email: me.email, image: me.image ?? null, emailVerified: me.emailVerified }}
      hasPassword={!!credentials[0]?.password}
      canVerifyEmail={emailEnabled}
      sharedProjects={sharedProjects}
    />
  );
}
