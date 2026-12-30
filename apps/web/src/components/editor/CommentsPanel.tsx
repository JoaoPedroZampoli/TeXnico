"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, MessageSquarePlus, RotateCcw, Trash2, X } from "lucide-react";
import * as Y from "yjs";
import { colorForUser, resolveAnchor, type CommentOp, type CommentThread, type ResolvedFile } from "@texcollab/shared";
import { Avatar, Button, cn, Spinner } from "../ui";
import type { Me } from "./hooks";

export interface CommentDraft {
  fileId: string;
  start: unknown;
  end: unknown;
  quote: string;
}

/** Text being typed in the panel, by thread id (or NEW_COMMENT). Kept outside it, to survive closing the panel. */
export type CommentTexts = Map<string, string>;
export const NEW_COMMENT = "";

interface Props {
  doc: Y.Doc;
  threads: CommentThread[];
  files: ResolvedFile[];
  activeFileId: string | null;
  activeThreadId: string | null;
  draft: CommentDraft | null;
  texts: CommentTexts;
  me: Me;
  /** Editors and owners can delete anyone's comments. */
  canModerate: boolean;
  /** Applies an operation; resolves to false when it failed (the error was already shown). */
  onOp: (op: CommentOp) => Promise<boolean>;
  onCancelDraft: () => void;
  onSelect: (thread: CommentThread) => void;
  onClose: () => void;
}

const time = (at: number) => {
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleString("pt-BR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
};

const newThreadId = () => globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 20);

function Composer({
  placeholder,
  submitLabel,
  autoFocus,
  texts,
  textKey,
  onSubmit,
  onCancel,
}: {
  texts: CommentTexts;
  textKey: string;
  placeholder: string;
  submitLabel: string;
  autoFocus?: boolean;
  onSubmit: (text: string) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [text, setTextState] = useState(texts.get(textKey) ?? "");
  const setText = (value: string) => {
    setTextState(value);
    if (value.trim()) texts.set(textKey, value);
    else texts.delete(textKey);
  };
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  async function submit() {
    if (!text.trim() || busy) return;
    setBusy(true);
    const ok = await onSubmit(text);
    setBusy(false);
    if (ok) setText("");
  }

  return (
    <div className="grid gap-1.5">
      <textarea
        ref={ref}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape" && onCancel) onCancel();
        }}
        rows={2}
        placeholder={placeholder}
        className="min-h-14 w-full resize-y rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[13px] outline-none focus:border-zinc-400"
      />
      <div className="flex items-center justify-end gap-1.5">
        {onCancel && (
          <Button size="sm" variant="ghost" onClick={onCancel}>
            Cancelar
          </Button>
        )}
        <Button size="sm" variant="primary" onClick={submit} disabled={!text.trim() || busy} title="Ctrl+Enter">
          {busy && <Spinner size={12} />} {submitLabel}
        </Button>
      </div>
    </div>
  );
}

export function CommentsPanel({ doc, threads, files, activeFileId, activeThreadId, draft, texts, me, canModerate, onOp, onCancelDraft, onSelect, onClose }: Props) {
  const [tab, setTab] = useState<"open" | "resolved">("open");
  const listRef = useRef<HTMLDivElement>(null);
  const paths = useMemo(() => new Map(files.map((f) => [f.id, f.path])), [files]);

  const open = threads.filter((t) => !t.resolved);
  const resolved = threads.filter((t) => t.resolved);
  // Current file first (in text order), then other files by path; deleted files last.
  const visible = useMemo(() => {
    // Someone else resolving or reopening a thread must not take it away from who is typing a reply to it.
    const replying = (t: CommentThread) => t.id === activeThreadId && texts.has(t.id);
    const list = threads.filter((t) => t.resolved === (tab === "resolved") || replying(t)).map((t) => ({ t, pos: resolveAnchor(doc, t)?.from ?? Infinity }));
    const rank = (t: CommentThread) => (t.fileId === activeFileId ? 0 : paths.has(t.fileId) ? 1 : 2);
    return list
      .sort((a, b) => rank(a.t) - rank(b.t) || (paths.get(a.t.fileId) ?? "").localeCompare(paths.get(b.t.fileId) ?? "") || a.pos - b.pos)
      .map((x) => x.t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threads, tab, activeFileId, paths, doc]);

  // Go to the tab of a thread when it is selected, but not every time some thread changes.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (shown.current === activeThreadId) return;
    const t = threads.find((x) => x.id === activeThreadId);
    if (activeThreadId && !t) return; // not here yet
    shown.current = activeThreadId;
    if (t) setTab(t.resolved ? "resolved" : "open");
  }, [activeThreadId, threads]);

  useEffect(() => {
    if (!activeThreadId) return;
    listRef.current?.querySelector(`[data-thread="${activeThreadId}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeThreadId, tab]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-zinc-50">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-zinc-200 bg-white pr-1.5 pl-3">
        <span className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">Comentários</span>
        <button onClick={onClose} className="rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700" aria-label="Fechar comentários">
          <X size={15} />
        </button>
      </div>
      <div className="flex shrink-0 gap-1 border-b border-zinc-200 bg-white px-2 py-1.5">
        {(
          [
            ["open", `Abertos (${open.length})`],
            ["resolved", `Resolvidos (${resolved.length})`],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={cn("rounded-md px-2 py-1 text-xs", tab === k ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100")}
          >
            {label}
          </button>
        ))}
      </div>

      <div ref={listRef} className="scrollbar-thin min-h-0 flex-1 space-y-2 overflow-y-auto p-2">
        {draft && (
          <div className="rounded-xl border border-amber-300 bg-white p-2.5 shadow-sm">
            <Quote text={draft.quote} />
            <Composer
              autoFocus
              texts={texts}
              textKey={NEW_COMMENT}
              placeholder="Escreva um comentário…"
              submitLabel="Comentar"
              onCancel={() => (texts.delete(NEW_COMMENT), onCancelDraft())}
              onSubmit={async (text) => {
                const ok = await onOp({ type: "create", threadId: newThreadId(), fileId: draft.fileId, start: draft.start, end: draft.end, quote: draft.quote, text });
                if (ok) onCancelDraft();
                return ok;
              }}
            />
          </div>
        )}

        {!draft && visible.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 pt-10 text-center text-sm text-zinc-500">
            <MessageSquarePlus size={22} />
            {tab === "open" ? (
              <p>
                Nenhum comentário aberto. Selecione um trecho do código e clique em <b className="text-zinc-500">Comentar</b> (ou{" "}
                <kbd className="text-xs">Ctrl+Alt+M</kbd>).
              </p>
            ) : (
              <p>Nenhum comentário resolvido.</p>
            )}
          </div>
        )}

        {visible.map((t) => (
          <ThreadCard
            key={t.id}
            doc={doc}
            thread={t}
            path={paths.get(t.fileId) ?? null}
            showPath={t.fileId !== activeFileId}
            active={t.id === activeThreadId}
            me={me}
            canModerate={canModerate}
            texts={texts}
            onOp={onOp}
            onReply={async (text) => {
              const ok = await onOp({ type: "reply", threadId: t.id, text });
              // Replying reopens a resolved thread.
              if (ok) setTab("open");
              return ok;
            }}
            onSelect={() => onSelect(t)}
          />
        ))}
      </div>
    </div>
  );
}

function Quote({ text, gone }: { text: string; gone?: boolean }) {
  return (
    <div className="mb-2 border-l-2 border-amber-400 pl-2">
      <p className="line-clamp-2 font-mono text-[11.5px] break-all text-zinc-500">{text || "…"}</p>
      {gone && <p className="mt-0.5 text-[11px] text-zinc-500 italic">Este trecho foi removido do texto.</p>}
    </div>
  );
}

function ThreadCard({
  doc,
  thread,
  path,
  showPath,
  active,
  me,
  canModerate,
  texts,
  onOp,
  onReply,
  onSelect,
}: {
  texts: CommentTexts;
  onReply: (text: string) => Promise<boolean>;
  doc: Y.Doc;
  thread: CommentThread;
  path: string | null;
  showPath: boolean;
  active: boolean;
  me: Me;
  canModerate: boolean;
  onOp: (op: CommentOp) => Promise<boolean>;
  onSelect: () => void;
}) {
  const anchor = resolveAnchor(doc, thread);
  const gone = !anchor || anchor.from === anchor.to;
  const first = thread.messages[0];
  const canDeleteThread = canModerate || first?.userId === me.id;

  return (
    <div
      data-thread={thread.id}
      onClick={onSelect}
      className={cn(
        "cursor-pointer rounded-xl border bg-white p-2.5 transition",
        active ? "border-amber-400 shadow-sm ring-2 ring-amber-100" : "border-zinc-200 hover:border-zinc-300",
      )}
    >
      {showPath && <p className="mb-1 truncate text-[11px] font-medium text-zinc-500">{path ?? "Arquivo excluído"}</p>}
      <Quote text={thread.quote} gone={gone && !!path} />

      <div className="space-y-2.5">
        {thread.messages.map((m, i) => (
          <div key={m.id} className="group flex gap-2">
            <Avatar name={m.name} color={colorForUser(m.userId).color} size={22} />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-1.5">
                <span className="truncate text-[12.5px] font-semibold text-zinc-800">{m.userId === me.id ? "Você" : m.name}</span>
                <span className="shrink-0 text-[11px] text-zinc-500">{time(m.at)}</span>
                {i > 0 && (canModerate || m.userId === me.id) && (
                  <button
                    onClick={(e) => (e.stopPropagation(), onOp({ type: "deleteMessage", threadId: thread.id, messageId: m.id }))}
                    className="ml-auto rounded p-0.5 text-zinc-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-red-600"
                    title="Excluir resposta"
                    aria-label="Excluir resposta"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
              <p className="text-[13px] break-words whitespace-pre-wrap text-zinc-700">{m.text}</p>
            </div>
          </div>
        ))}
      </div>

      {thread.resolved && thread.resolvedBy && (
        <p className="mt-2 flex items-center gap-1 text-[11px] text-emerald-700">
          <Check size={12} /> Resolvido por {thread.resolvedBy}
          {thread.resolvedAt ? ` · ${time(thread.resolvedAt)}` : ""}
        </p>
      )}

      <div className="mt-2 flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onOp({ type: "resolve", threadId: thread.id, resolved: !thread.resolved })}>
          {thread.resolved ? (
            <>
              <RotateCcw size={12} /> Reabrir
            </>
          ) : (
            <>
              <Check size={12} /> Resolver
            </>
          )}
        </Button>
        {canDeleteThread && (
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs hover:text-red-600"
            onClick={() => window.confirm("Excluir este comentário e todas as respostas?") && onOp({ type: "deleteThread", threadId: thread.id })}
          >
            <Trash2 size={12} /> Excluir
          </Button>
        )}
      </div>

      {active && (
        <div className="mt-2 border-t border-zinc-100 pt-2" onClick={(e) => e.stopPropagation()}>
          <Composer texts={texts} textKey={thread.id} placeholder="Responder…" submitLabel="Responder" onSubmit={onReply} />
        </div>
      )}
    </div>
  );
}
