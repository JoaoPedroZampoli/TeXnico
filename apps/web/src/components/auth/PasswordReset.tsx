"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { MailCheck } from "lucide-react";
import { authClient } from "@/lib/auth-client";
import { AuthShell, Field, Notice, TextLink } from "@/components/auth/AuthShell";
import { Button, Spinner } from "@/components/ui";

function Card({ title, subtitle, children }: { title: string; subtitle?: ReactNode; children?: ReactNode }) {
  return (
    <AuthShell title={title} subtitle={subtitle} headline="Seu trabalho está onde você deixou.">
      {children}
      <p className="mt-6 text-sm text-zinc-600">
        Lembrou a senha? <TextLink href="/login">Entrar</TextLink>
      </p>
    </AuthShell>
  );
}

/** Public site without e-mail configured: say so, instead of pretending a link was sent. */
export function ResetUnavailable({ contact }: { contact: string | null }) {
  return (
    <Card
      title="Esqueceu a senha?"
      subtitle={
        <>
          Este site ainda não envia e-mails, então não dá para trocar a senha por aqui. Para recuperar a conta,{" "}
          {contact ? (
            <>
              escreva para <TextLink href={`mailto:${contact}`}>{contact}</TextLink>
            </>
          ) : (
            "fale com a pessoa que administra o site"
          )}
          .
        </>
      }
    />
  );
}

export function ForgotPasswordForm({ localHint }: { localHint: boolean }) {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const res = await authClient.requestPasswordReset({
      email: email.trim(),
      redirectTo: `${window.location.origin}/reset-password`,
    });
    setLoading(false);
    if (res.error) {
      setError(res.error.status === 429 ? "Muitas tentativas. Espere um pouco e tente de novo." : "Não foi possível enviar o e-mail. Tente novamente.");
      return;
    }
    setSentTo(email.trim());
  }

  if (sentTo) {
    return (
      <Card title="Confira seu e-mail">
        <Notice kind="success">
          <div className="flex gap-3">
            <MailCheck className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              Se existir uma conta com <b className="wrap-anywhere">{sentTo}</b>, enviamos um link para criar uma nova senha. Ele vale por 1
              hora. Não achou? Olhe a caixa de spam.
            </p>
          </div>
        </Notice>
        {localHint && (
          <div className="mt-3">
            <Notice kind="setup">
              <b>Site rodando neste computador:</b> sem <code>RESEND_API_KEY</code>, nenhum e-mail é enviado. O link aparece no terminal
              onde o site está rodando.
            </Notice>
          </div>
        )}
        <Button size="lg" className="mt-4 w-full" onClick={() => setSentTo(null)}>
          Usar outro e-mail
        </Button>
      </Card>
    );
  }

  return (
    <Card title="Esqueceu a senha?" subtitle="Informe o e-mail da sua conta e enviaremos um link para criar uma nova.">
      <form onSubmit={submit} className="grid gap-4">
        <Field label="E-mail" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" autoFocus placeholder="voce@exemplo.com" />
        {error && <Notice kind="error">{error}</Notice>}
        <Button type="submit" variant="primary" size="lg" className="mt-1" disabled={loading}>
          {loading && <Spinner />} Enviar link
        </Button>
      </form>
    </Card>
  );
}

export function ResetPasswordForm({ token, invalid }: { token: string | null; invalid: boolean }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(invalid || !token);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password !== confirm) return setError("As senhas não são iguais.");
    setLoading(true);
    const res = await authClient.resetPassword({ newPassword: password, token: token! });
    if (res.error) {
      setLoading(false);
      if (res.error.code === "INVALID_TOKEN") return setExpired(true);
      return setError(res.error.code === "PASSWORD_TOO_SHORT" ? "A senha precisa ter pelo menos 8 caracteres." : res.error.message ?? "Algo deu errado. Tente novamente.");
    }
    router.replace("/login?reset=1");
  }

  if (expired) {
    return (
      <Card title="Link inválido ou expirado" subtitle="Os links de redefinição valem por 1 hora e só podem ser usados uma vez.">
        <Link
          href="/forgot-password"
          className="flex h-11 w-full items-center justify-center rounded-xl bg-zinc-900 text-[15px] font-medium text-white transition-colors hover:bg-zinc-800"
        >
          Pedir um novo link
        </Link>
      </Card>
    );
  }

  return (
    <Card title="Escolha uma nova senha" subtitle="Depois de salvar, você sai de todos os outros dispositivos.">
      <form onSubmit={submit} className="grid gap-4">
        <Field label="Nova senha" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" autoFocus placeholder="Pelo menos 8 caracteres" />
        <Field label="Repita a nova senha" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={8} autoComplete="new-password" />
        {error && <Notice kind="error">{error}</Notice>}
        <Button type="submit" variant="primary" size="lg" className="mt-1" disabled={loading}>
          {loading && <Spinner />} Salvar nova senha
        </Button>
      </form>
    </Card>
  );
}
