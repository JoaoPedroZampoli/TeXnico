"use client";

import Link from "next/link";
import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { Eye, EyeOff } from "lucide-react";
import { PaperPreview } from "@/components/auth/PaperPreview";
import { Logo, cn } from "@/components/ui";
import { APP_NAME } from "@/lib/config";

/** Layout shared by every signed-out page: the form on the left, a sheet of paper being written on the right. */
export function AuthShell({
  title,
  subtitle,
  headline,
  authorName,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  /** Sentence above the sheet of paper (large screens only). */
  headline: string;
  /** Shown live as one of the document's authors. */
  authorName?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-full bg-white lg:grid-cols-2">
      <div className="flex flex-col px-6 py-6 sm:px-10">
        <Link
          href="/"
          className="flex items-center gap-2.5 self-start rounded-lg font-semibold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-600"
        >
          <Logo /> {APP_NAME}
        </Link>
        <main className="mx-auto flex w-full max-w-[25rem] flex-1 flex-col justify-center py-12">
          <h1 className="font-display text-4xl leading-tight tracking-tight text-balance sm:text-[2.75rem]">{title}</h1>
          {subtitle && <p className="mt-3 text-[15px] leading-relaxed text-zinc-600">{subtitle}</p>}
          <div className="mt-8">{children}</div>
        </main>
      </div>
      <div className="sticky top-0 hidden h-screen p-3 pl-0 lg:block" aria-hidden>
        <PaperPreview headline={headline} name={authorName} />
      </div>
    </div>
  );
}

/** Link inside a sentence. */
export function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      className="font-medium text-brand-700 underline decoration-brand-700/30 underline-offset-4 transition-colors hover:decoration-brand-700"
    >
      {children}
    </Link>
  );
}

const FIELD =
  "h-11 w-full rounded-xl border border-zinc-300 bg-white px-3.5 text-base outline-none transition placeholder:text-zinc-500 hover:border-zinc-400 focus:border-brand-600 focus:ring-4 focus:ring-brand-100 sm:text-[15px]";

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "className"> & {
  label: string;
  /** Shown at the end of the label's line, e.g. the "forgot password" link. */
  action?: ReactNode;
};

/** Labelled input. Password fields get a button that shows what was typed. */
export function Field({ label, action, type, ...props }: FieldProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const isPassword = type === "password";
  return (
    <div className="grid gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {action}
      </div>
      <div className="relative">
        <input id={id} type={isPassword && visible ? "text" : type} {...props} className={cn(FIELD, isPassword && "pr-12")} />
        {isPassword && (
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? "Ocultar senha" : "Mostrar senha"}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-zinc-500 hover:text-zinc-900 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-brand-600"
          >
            {visible ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        )}
      </div>
    </div>
  );
}

const NOTICE = {
  error: "bg-red-50 text-red-800",
  success: "bg-brand-50 text-brand-800",
  setup: "border border-dashed border-amber-300 bg-amber-50 text-amber-900",
};

export function Notice({ kind, children }: { kind: keyof typeof NOTICE; children: ReactNode }) {
  return (
    <div
      role={kind === "error" ? "alert" : kind === "success" ? "status" : undefined}
      className={cn("rounded-xl px-3.5 py-2.5 leading-relaxed", kind === "setup" ? "text-xs" : "text-sm", NOTICE[kind])}
    >
      {children}
    </div>
  );
}
