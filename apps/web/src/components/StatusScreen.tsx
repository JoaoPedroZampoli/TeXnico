import type { ReactNode } from "react";
import { Logo } from "./ui";

/** Centered full-page message, used by the error and "not found" screens. */
export function StatusScreen({ title, text, children }: { title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center p-6 text-center">
      <Logo size={40} />
      <h1 className="mt-6 text-xl font-semibold">{title}</h1>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-zinc-600">{text}</p>
      {children && <div className="mt-6 flex flex-wrap justify-center gap-2">{children}</div>}
    </div>
  );
}
