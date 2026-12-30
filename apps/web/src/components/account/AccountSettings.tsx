"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, BadgeCheck } from "lucide-react";
import { createPassword } from "@/lib/actions";
import { authClient } from "@/lib/auth-client";
import { APP_NAME } from "@/lib/config";
import { Button, Input, Logo, Modal, Spinner } from "../ui";
import { UserMenu } from "../UserMenu";

interface Props {
  user: { id: string; name: string; email: string; image: string | null; emailVerified: boolean };
  /** False for people who only sign in with Google or GitHub. */
  hasPassword: boolean;
  canVerifyEmail: boolean;
  /** Owned projects that other people use: they must be transferred or deleted before the account. */
  sharedProjects: { id: string; name: string }[];
}

type Message = { ok: boolean; text: string } | null;

const ERRORS: Record<string, string> = {
  INVALID_PASSWORD: "Senha incorreta.",
  PASSWORD_TOO_SHORT: "A senha precisa ter pelo menos 8 caracteres.",
  SESSION_EXPIRED: "Por segurança, saia, entre de novo e repita a operação.",
  SESSION_NOT_FRESH: "Por segurança, saia, entre de novo e repita a operação.",
};
const errorText = (e: { code?: string; message?: string; status?: number }) =>
  e.status === 429
    ? "Muitas tentativas. Espere um pouco e tente de novo."
    : (ERRORS[e.code ?? ""] ?? e.message ?? "Algo deu errado. Tente novamente.");

function Section({ title, text, children }: { title: string; text?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-zinc-200 bg-white p-6">
      <h2 className="font-semibold">{title}</h2>
      {text && <p className="mt-1 text-sm leading-relaxed text-zinc-600">{text}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

function Notice({ message }: { message: Message }) {
  if (!message) return null;
  return (
    <p role={message.ok ? "status" : "alert"} className={`rounded-lg px-3 py-2 text-sm ${message.ok ? "bg-brand-50 text-brand-800" : "bg-red-50 text-red-700"}`}>
      {message.text}
    </p>
  );
}

export function AccountSettings({ user, hasPassword, canVerifyEmail, sharedProjects }: Props) {
  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-30 border-b border-zinc-200 bg-white/80 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link href="/projects" className="flex items-center gap-2.5 font-semibold">
            <Logo /> {APP_NAME}
          </Link>
          <UserMenu user={user} />
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        <Link href="/projects" className="inline-flex items-center gap-1.5 text-sm text-zinc-600 hover:text-zinc-900">
          <ArrowLeft size={14} /> Seus projetos
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">Minha conta</h1>
        <div className="mt-6 grid gap-5">
          <ProfileSection user={user} canVerifyEmail={canVerifyEmail} />
          <PasswordSection hasPassword={hasPassword} email={user.email} />
          <DeleteSection hasPassword={hasPassword} sharedProjects={sharedProjects} />
        </div>
      </main>
    </div>
  );
}

function ProfileSection({ user, canVerifyEmail }: Pick<Props, "user" | "canVerifyEmail">) {
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) return setMessage({ ok: false, text: "O nome não pode ficar vazio." });
    setBusy(true);
    const res = await authClient.updateUser({ name: clean });
    setBusy(false);
    if (res.error) return setMessage({ ok: false, text: errorText(res.error) });
    setName(clean);
    setMessage({ ok: true, text: "Nome salvo." });
    router.refresh();
  }

  async function verify() {
    setBusy(true);
    const res = await authClient.sendVerificationEmail({ email: user.email, callbackURL: "/account" });
    setBusy(false);
    setMessage(res.error ? { ok: false, text: errorText(res.error) } : { ok: true, text: `Enviamos um link de confirmação para ${user.email}.` });
  }

  return (
    <Section title="Perfil" text="É assim que as outras pessoas veem você nos projetos.">
      <form onSubmit={save} className="grid gap-4">
        <label className="grid gap-1.5 text-sm font-medium">
          Nome
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" />
        </label>
        <div className="grid gap-1.5 text-sm">
          <span className="font-medium">E-mail</span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-600">
            <span className="break-all">{user.email}</span>
            {user.emailVerified ? (
              <span className="inline-flex items-center gap-1 text-xs text-brand-700">
                <BadgeCheck size={14} /> Confirmado
              </span>
            ) : (
              canVerifyEmail && (
                <button type="button" onClick={verify} disabled={busy} className="text-xs font-medium text-zinc-900 underline underline-offset-4">
                  Confirmar e-mail
                </button>
              )
            )}
          </div>
        </div>
        <Notice message={message} />
        <div>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy && <Spinner />} Salvar
          </Button>
        </div>
      </form>
    </Section>
  );
}

function PasswordSection({ hasPassword, email }: { hasPassword: boolean; email: string }) {
  const router = useRouter();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (next !== repeat) return setMessage({ ok: false, text: "As senhas não são iguais." });
    setBusy(true);
    let error: string | null = null;
    if (hasPassword) {
      const res = await authClient.changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: true });
      if (res.error) error = errorText(res.error);
    } else {
      const res = await createPassword(next);
      if (!res.ok) error = res.error;
    }
    setBusy(false);
    if (error) return setMessage({ ok: false, text: error });
    setCurrent("");
    setNext("");
    setRepeat("");
    setMessage({ ok: true, text: hasPassword ? "Senha alterada. Você saiu dos outros dispositivos." : "Senha criada. Agora você também pode entrar com e-mail e senha." });
    router.refresh();
  }

  return (
    <Section title={hasPassword ? "Trocar a senha" : "Criar uma senha"} text={hasPassword ? undefined : "Você entra com Google ou GitHub. Com uma senha, também pode entrar pelo e-mail."}>
      <form onSubmit={save} className="grid gap-4">
        <input type="email" value={email} autoComplete="username" readOnly hidden />
        {hasPassword && (
          <label className="grid gap-1.5 text-sm font-medium">
            Senha atual
            <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" />
          </label>
        )}
        <label className="grid gap-1.5 text-sm font-medium">
          Nova senha
          <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} autoComplete="new-password" placeholder="Pelo menos 8 caracteres" />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          Repita a nova senha
          <Input type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required minLength={8} autoComplete="new-password" />
        </label>
        <Notice message={message} />
        <div>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy && <Spinner />} {hasPassword ? "Trocar senha" : "Criar senha"}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function DeleteSection({ hasPassword, sharedProjects }: Pick<Props, "hasPassword" | "sharedProjects">) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await authClient.deleteUser(hasPassword ? { password } : {});
    if (res.error) {
      setBusy(false);
      return setError(errorText(res.error));
    }
    // Full page load, so nothing from the deleted account stays in memory.
    window.location.href = "/";
  }

  return (
    <Section title="Excluir a conta" text="Apaga sua conta e os projetos que são só seus. Essa ação não pode ser desfeita.">
      {sharedProjects.length > 0 ? (
        <div className="rounded-lg bg-amber-50 px-4 py-3 text-sm leading-relaxed text-amber-900">
          <p>Outras pessoas usam projetos dos quais você é dono. Antes de excluir a conta, transfira a posse (em Compartilhar) ou exclua cada um:</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            {sharedProjects.map((p) => (
              <li key={p.id}>
                <Link href={`/project/${p.id}`} className="font-medium underline underline-offset-4">
                  {p.name}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <Button variant="danger" onClick={() => setOpen(true)}>
          Excluir minha conta
        </Button>
      )}
      <Modal open={open} onClose={() => !busy && setOpen(false)} title="Excluir a conta">
        <form onSubmit={remove} className="grid gap-4">
          <p className="text-sm leading-relaxed text-zinc-600">
            Sua conta e todos os projetos que são só seus serão apagados para sempre. Se quiser guardar algum, baixe o .zip antes.
          </p>
          {hasPassword && (
            <label className="grid gap-1.5 text-sm font-medium">
              Digite sua senha para confirmar
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoFocus autoComplete="current-password" />
            </label>
          )}
          {error && <Notice message={{ ok: false, text: error }} />}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={() => setOpen(false)} disabled={busy}>
              Cancelar
            </Button>
            <Button type="submit" variant="danger" disabled={busy}>
              {busy && <Spinner />} Excluir para sempre
            </Button>
          </div>
        </form>
      </Modal>
    </Section>
  );
}
