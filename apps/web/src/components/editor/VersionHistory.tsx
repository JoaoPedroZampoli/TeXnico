"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, History, RotateCcw, Save, Tag, Trash2, X } from "lucide-react";
import * as Y from "yjs";
import {
  diffHunks,
  diffLines,
  diffStats,
  snapshotPath,
  takeSnapshot,
  type FileEntry,
  type VersionSnapshot,
} from "@texcollab/shared";
import { Button, cn, Input, Spinner } from "../ui";
import { api } from "./realtime";

interface VersionInfo {
  id: string;
  kind: "auto" | "manual" | "backup";
  label: string | null;
  size: number;
  createdAt: number;
  authors: { id: string; name: string }[];
}

type FileStatus = "added" | "removed" | "modified" | "moved" | "same";

interface FileChange {
  id: string;
  kind: FileEntry["kind"];
  path: string;
  oldPath: string | null;
  status: FileStatus;
  before: string | null;
  after: string | null;
  added: number;
  removed: number;
}

const EMPTY: VersionSnapshot = { files: [], contents: {}, settings: { mainFileId: null, compiler: "pdflatex" } };

const STATUS: Record<Exclude<FileStatus, "same">, { label: string; className: string }> = {
  added: { label: "Novo", className: "bg-emerald-100 text-emerald-800" },
  removed: { label: "Excluído", className: "bg-red-100 text-red-700" },
  modified: { label: "Alterado", className: "bg-amber-100 text-amber-800" },
  moved: { label: "Renomeado", className: "bg-sky-100 text-sky-800" },
};

/** Files that differ between two snapshots (`before` is the older one). */
function compareSnapshots(before: VersionSnapshot, after: VersionSnapshot): FileChange[] {
  const a = new Map(before.files.map((f) => [f.id, f]));
  const b = new Map(after.files.map((f) => [f.id, f]));
  const out: FileChange[] = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const fa = a.get(id);
    const fb = b.get(id);
    const kind = (fb ?? fa)!.kind;
    if (kind === "folder") continue;
    const pa = fa ? snapshotPath(before, id) : null;
    const pb = fb ? snapshotPath(after, id) : null;
    const ta = fa?.kind === "text" ? (before.contents[id] ?? "") : null;
    const tb = fb?.kind === "text" ? (after.contents[id] ?? "") : null;
    let status: FileStatus;
    if (!fa) status = "added";
    else if (!fb) status = "removed";
    else if (ta !== tb || fa.assetId !== fb.assetId) status = "modified";
    else if (pa !== pb) status = "moved";
    else status = "same";
    const stats = status === "same" || kind !== "text" ? { added: 0, removed: 0 } : diffStats(diffLines(ta ?? "", tb ?? ""));
    out.push({ id, kind, path: pb ?? pa ?? "?", oldPath: pa && pb && pa !== pb ? pa : null, status, before: ta, after: tb, ...stats });
  }
  return out.sort((x, y) => x.path.localeCompare(y.path));
}

const dayLabel = (at: number) => {
  const d = new Date(at);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return "Hoje";
  if (d.toDateString() === yesterday.toDateString()) return "Ontem";
  return d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
};
const hour = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const fullDate = (at: number) => new Date(at).toLocaleString("pt-BR", { day: "2-digit", month: "long", hour: "2-digit", minute: "2-digit" });

function versionTitle(v: VersionInfo) {
  if (v.label) return v.label;
  if (v.kind === "backup") return "Antes de restaurar";
  return fullDate(v.createdAt);
}

export function VersionHistory({
  projectId,
  doc,
  canEdit,
  isOwner,
  isMobile,
  received,
  onClose,
  onMessage,
}: {
  projectId: string;
  doc: Y.Doc;
  canEdit: boolean;
  isOwner: boolean;
  isMobile: boolean;
  /** Waits for the server to receive the latest edits; false if it could not. */
  received: () => Promise<boolean>;
  onClose: () => void;
  onMessage: (text: string, error?: boolean) => void;
}) {
  const [versions, setVersions] = useState<VersionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [cache, setCache] = useState<Record<string, VersionSnapshot>>({});
  const [compare, setCompare] = useState<"previous" | "current">("previous");
  const [fileId, setFileId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  /** Name typed for "Salvar versão agora" (null = form closed). */
  const [newLabel, setNewLabel] = useState<string | null>(null);
  const [current, setCurrent] = useState(() => takeSnapshot(doc));

  // Keep "agora" in sync with the live document.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onUpdate = () => {
      if (timer) return;
      timer = setTimeout(() => ((timer = null), setCurrent(takeSnapshot(doc))), 500);
    };
    doc.on("update", onUpdate);
    return () => {
      doc.off("update", onUpdate);
      if (timer) clearTimeout(timer);
    };
  }, [doc]);

  const load = useCallback(async () => {
    try {
      const { versions } = await api.json<{ versions: VersionInfo[] }>(`/projects/${projectId}/versions`);
      setVersions(versions);
      setError(null);
      return versions;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }, [projectId]);

  useEffect(() => {
    load().then((list) => !isMobile && list?.[0] && setSelectedId((s) => s ?? list[0].id));
  }, [load, isMobile]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const index = versions?.findIndex((v) => v.id === selectedId) ?? -1;
  const selected = index >= 0 ? versions![index] : null;
  const previous = index >= 0 ? (versions![index + 1] ?? null) : null;

  // Fetch the snapshots needed for the comparison.
  useEffect(() => {
    const need = [selected?.id, compare === "previous" ? previous?.id : null].filter((id): id is string => !!id && !cache[id]);
    if (!need.length) return;
    let cancelled = false;
    Promise.all(need.map((id) => api.json<{ snapshot: VersionSnapshot }>(`/projects/${projectId}/versions/${id}`).then((r) => [id, r.snapshot] as const)))
      .then((pairs) => !cancelled && setCache((c) => ({ ...c, ...Object.fromEntries(pairs) })))
      .catch((e) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, [selected?.id, previous?.id, compare, cache, projectId]);

  const snap = selected ? cache[selected.id] : undefined;
  const base = compare === "previous" ? (previous ? cache[previous.id] : EMPTY) : snap;
  const target = compare === "previous" ? snap : current;
  const changes = useMemo(() => (base && target ? compareSnapshots(base, target) : null), [base, target]);
  const changed = changes?.filter((c) => c.status !== "same") ?? [];
  const unchangedCount = (changes?.length ?? 0) - changed.length;
  const activeChange = changed.find((c) => c.id === fileId) ?? changed[0] ?? null;

  useEffect(() => {
    setConfirmRestore(false);
    setConfirmDelete(false);
    setNaming(null);
  }, [selectedId]);

  /** The server saves and restores its own copy, so what was typed here must have arrived there first. */
  async function requireReceived() {
    if (!(await received())) throw new Error("Suas últimas alterações ainda não chegaram ao servidor. Espere a conexão voltar e tente de novo.");
  }

  async function saveNow() {
    const label = (newLabel ?? "").trim();
    setBusy("save");
    try {
      await requireReceived();
      await api.json(`/projects/${projectId}/versions`, { label: label || null });
      const list = await load();
      if (list?.[0]) setSelectedId(list[0].id);
      setNewLabel(null);
      onMessage(label ? `Versão “${label}” salva.` : "Versão salva.");
    } catch (e) {
      onMessage((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  }

  async function saveLabel() {
    if (!selected || naming === null) return;
    setBusy("label");
    try {
      await api.json(`/projects/${projectId}/versions/${selected.id}/label`, { label: naming });
      await load();
      setNaming(null);
    } catch (e) {
      onMessage((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  }

  async function restore(restoreFileId?: string) {
    if (!selected) return;
    setBusy(restoreFileId ? `file:${restoreFileId}` : "project");
    try {
      await requireReceived();
      await api.json(`/projects/${projectId}/versions/${selected.id}/restore`, restoreFileId ? { fileId: restoreFileId } : {});
      await load();
      setConfirmRestore(false);
      onMessage(
        restoreFileId
          ? "Arquivo restaurado. O estado anterior ficou salvo no histórico."
          : "Projeto restaurado. O estado anterior ficou salvo no histórico.",
      );
      if (!restoreFileId) onClose();
    } catch (e) {
      onMessage((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  }

  async function remove(older: boolean) {
    if (!selected) return;
    setBusy("delete");
    try {
      const { deleted, freed } = await api.json<{ deleted: number; freed: number }>(`/projects/${projectId}/versions/${selected.id}/delete`, { older });
      const list = await load();
      // The version that took its place in the list, or the one above when it was the last.
      if (list) setSelectedId(isMobile ? null : (list[Math.min(index, list.length - 1)]?.id ?? null));
      const mb = (freed / 1024 / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
      onMessage((deleted > 1 ? `${deleted} versões excluídas.` : "Versão excluída.") + (freed >= 100_000 ? ` ${mb} MB liberados.` : ""));
    } catch (e) {
      onMessage((e as Error).message, true);
    } finally {
      setConfirmDelete(false);
      setBusy(null);
    }
  }

  /* ---------- version list ---------- */

  const groups: { day: string; items: VersionInfo[] }[] = [];
  for (const v of versions ?? []) {
    const day = dayLabel(v.createdAt);
    if (groups.at(-1)?.day !== day) groups.push({ day, items: [] });
    groups.at(-1)!.items.push(v);
  }

  const list = (
    <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
      {!versions && !error && (
        <div className="flex items-center justify-center gap-2 p-8 text-sm text-zinc-500">
          <Spinner /> Carregando…
        </div>
      )}
      {error && <p className="m-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {versions?.length === 0 && (
        <div className="p-6 text-center text-sm leading-relaxed text-zinc-500">
          <History className="mx-auto mb-2" size={22} />
          Ainda não há versões salvas. Elas são criadas sozinhas a cada ~10 minutos de edição e quando todos saem do projeto.
        </div>
      )}
      {groups.map((g) => (
        <div key={g.day}>
          <p className="sticky top-0 z-10 bg-zinc-50/95 px-3 pt-3 pb-1 text-[11px] font-semibold tracking-wide text-zinc-500 uppercase backdrop-blur">{g.day}</p>
          {g.items.map((v) => (
            <button
              key={v.id}
              onClick={() => (setSelectedId(v.id), setFileId(null))}
              className={cn(
                "block w-full border-l-2 px-3 py-2 text-left transition",
                v.id === selectedId ? "border-zinc-900 bg-white" : "border-transparent hover:bg-white/70",
              )}
            >
              <span className="flex items-center gap-2">
                <span className="text-[13px] font-medium text-zinc-900">{hour(v.createdAt)}</span>
                {v.label && (
                  <span className="flex min-w-0 items-center gap-1 truncate rounded bg-zinc-900 px-1.5 py-0.5 text-[11px] text-white">
                    <Tag size={10} className="shrink-0" /> <span className="truncate">{v.label}</span>
                  </span>
                )}
                {!v.label && v.kind === "backup" && <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-[11px] text-zinc-600">Antes de restaurar</span>}
                {!v.label && v.kind === "manual" && <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-[11px] text-zinc-600">Salva manualmente</span>}
              </span>
              {v.authors.length > 0 && <span className="mt-0.5 block truncate text-xs text-zinc-500">{v.authors.map((a) => a.name).join(", ")}</span>}
            </button>
          ))}
        </div>
      ))}
    </div>
  );

  /* ---------- detail ---------- */

  const detail = selected && (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-zinc-200 px-3 py-2">
        {isMobile && (
          <Button size="icon" variant="ghost" onClick={() => setSelectedId(null)} aria-label="Voltar à lista">
            <ChevronLeft size={16} />
          </Button>
        )}
        {naming !== null ? (
          <form
            className="flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              saveLabel();
            }}
          >
            <Input autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} placeholder="Nome da versão" className="h-8 w-56" maxLength={120} />
            <Button size="sm" variant="primary" type="submit" disabled={busy === "label"}>
              Salvar
            </Button>
            <Button size="sm" variant="ghost" type="button" onClick={() => setNaming(null)}>
              Cancelar
            </Button>
          </form>
        ) : (
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{versionTitle(selected)}</p>
            <p className="truncate text-xs text-zinc-500">
              {fullDate(selected.createdAt)}
              {selected.authors.length > 0 && ` · ${selected.authors.map((a) => a.name).join(", ")}`}
            </p>
          </div>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <div className="flex rounded-lg border border-zinc-200 p-0.5 text-xs">
            {(
              [
                ["previous", "O que mudou nesta versão"],
                ["current", "Comparar com agora"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} onClick={() => setCompare(k)} className={cn("rounded-md px-2 py-1", compare === k ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-100")}>
                {label}
              </button>
            ))}
          </div>
          {canEdit && naming === null && (
            <Button size="sm" variant="ghost" onClick={() => setNaming(selected.label ?? "")}>
              <Tag size={13} /> {selected.label ? "Renomear" : "Dar nome"}
            </Button>
          )}
          {canEdit &&
            (confirmRestore ? (
              <span className="flex items-center gap-1.5 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-900">
                Todo o projeto volta a esta versão.
                <Button size="sm" variant="primary" onClick={() => restore()} disabled={busy === "project"}>
                  {busy === "project" && <Spinner size={12} />} Restaurar
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmRestore(false)}>
                  Cancelar
                </Button>
              </span>
            ) : (
              <Button size="sm" onClick={() => setConfirmRestore(true)}>
                <RotateCcw size={13} /> Restaurar projeto
              </Button>
            ))}
          {isOwner &&
            (confirmDelete ? (
              <span className="flex flex-wrap items-center gap-1.5 rounded-lg bg-red-50 px-2 py-1 text-xs text-red-800">
                Não dá para desfazer.
                <Button size="sm" onClick={() => remove(false)} disabled={busy === "delete"}>
                  Excluir só esta
                </Button>
                {previous && (
                  <Button size="sm" onClick={() => remove(true)} disabled={busy === "delete"}>
                    Excluir esta e as anteriores
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                  Cancelar
                </Button>
              </span>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)} title="Libera o espaço dos arquivos que só esta versão guarda">
                <Trash2 size={13} /> Excluir
              </Button>
            ))}
        </div>
      </div>

      {!changes ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-zinc-500">
          <Spinner /> Carregando versão…
        </div>
      ) : changed.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-6 text-center text-sm text-zinc-500">
          {compare === "previous" ? "Nenhum arquivo mudou nesta versão (só o chat ou os comentários)." : "Esta versão é igual ao projeto atual."}
        </div>
      ) : (
        <div className={cn("flex min-h-0 flex-1", isMobile && "flex-col")}>
          <div className={cn("scrollbar-thin shrink-0 overflow-y-auto border-zinc-200 bg-zinc-50 p-1.5", isMobile ? "max-h-40 border-b" : "w-60 border-r")}>
            {changed.map((c) => (
              <button
                key={c.id}
                onClick={() => setFileId(c.id)}
                className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]", c.id === activeChange?.id ? "bg-white shadow-sm" : "hover:bg-white/70")}
              >
                <span className="min-w-0 flex-1 truncate" title={c.oldPath ? `${c.oldPath} → ${c.path}` : c.path}>
                  {c.path}
                </span>
                {c.kind === "text" && (c.added > 0 || c.removed > 0) && (
                  <span className="shrink-0 font-mono text-[11px]">
                    {c.added > 0 && <span className="text-emerald-700">+{c.added}</span>} {c.removed > 0 && <span className="text-red-600">−{c.removed}</span>}
                  </span>
                )}
                <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium", STATUS[c.status as Exclude<FileStatus, "same">].className)}>
                  {STATUS[c.status as Exclude<FileStatus, "same">].label}
                </span>
              </button>
            ))}
            {unchangedCount > 0 && <p className="px-2 pt-2 text-[11px] text-zinc-500">{unchangedCount} arquivo(s) sem mudanças</p>}
          </div>
          {activeChange && <FileDiff change={activeChange} compare={compare} canRestore={canEdit && !!snap?.files.some((f) => f.id === activeChange.id)} busy={busy === `file:${activeChange.id}`} onRestore={() => restore(activeChange.id)} />}
        </div>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-white">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-zinc-200 px-3">
        <History size={16} className="text-zinc-500" />
        <h2 className="text-sm font-semibold">Histórico de versões</h2>
        <div className="ml-auto flex items-center gap-1.5">
          {canEdit &&
            (newLabel === null ? (
              <Button size="sm" onClick={() => setNewLabel("")}>
                <Save size={13} /> Salvar versão<span className="hidden sm:inline"> agora</span>
              </Button>
            ) : (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveNow();
                }}
              >
                <Input
                  autoFocus
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setNewLabel(null))}
                  placeholder="Nome (opcional), ex.: Entregue ao orientador"
                  className="h-8 w-44 sm:w-72"
                  maxLength={120}
                />
                <Button size="sm" variant="primary" type="submit" disabled={busy === "save"}>
                  {busy === "save" && <Spinner size={12} />} Salvar
                </Button>
                <Button size="sm" variant="ghost" type="button" onClick={() => setNewLabel(null)}>
                  Cancelar
                </Button>
              </form>
            ))}
          <Button size="icon" variant="ghost" onClick={onClose} aria-label="Fechar histórico" title="Fechar (Esc)">
            <X size={16} />
          </Button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        {(!isMobile || !selected) && <div className={cn("flex min-h-0 flex-col bg-zinc-50", isMobile ? "flex-1" : "w-72 shrink-0 border-r border-zinc-200")}>{list}</div>}
        {detail}
        {!isMobile && !selected && versions && versions.length > 0 && (
          <div className="flex flex-1 items-center justify-center text-sm text-zinc-500">Escolha uma versão na lista.</div>
        )}
      </div>
    </div>
  );
}

function FileDiff({ change, compare, canRestore, busy, onRestore }: { change: FileChange; compare: "previous" | "current"; canRestore: boolean; busy: boolean; onRestore: () => void }) {
  const hunks = useMemo(
    () => (change.kind === "text" ? diffHunks(diffLines(change.before ?? "", change.after ?? "")) : []),
    [change.kind, change.before, change.after],
  );
  // In "compare with now", green lines exist now but not in the version (restoring removes them).
  const legend =
    compare === "previous"
      ? { add: "adicionado nesta versão", del: "removido nesta versão" }
      : { add: "existe agora, não na versão", del: "existe na versão, não agora" };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-zinc-100 px-3 py-1.5 text-xs text-zinc-500">
        <span className="font-medium text-zinc-800">{change.path}</span>
        {change.oldPath && <span>(antes: {change.oldPath})</span>}
        {change.kind === "text" && (
          <>
            <span className="text-emerald-700">+ {legend.add}</span>
            <span className="text-red-600">− {legend.del}</span>
          </>
        )}
        {canRestore && (
          <Button size="sm" className="ml-auto" onClick={onRestore} disabled={busy} title="Volta só este arquivo ao conteúdo desta versão">
            {busy ? <Spinner size={12} /> : <RotateCcw size={13} />} Restaurar este arquivo
          </Button>
        )}
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto bg-white font-mono text-[12.5px] leading-[1.55]">
        {change.kind !== "text" ? (
          <p className="p-6 font-sans text-sm text-zinc-500">
            {change.status === "added" ? "Arquivo enviado." : change.status === "removed" ? "Arquivo excluído." : change.status === "moved" ? "Arquivo renomeado ou movido." : "Arquivo substituído por outro."}
          </p>
        ) : (
          <table className="w-full border-collapse">
            <tbody>
              {hunks.map((h, i) =>
                h.type === "skip" ? (
                  <tr key={i}>
                    <td colSpan={4} className="bg-zinc-50 px-3 py-1 font-sans text-[11px] text-zinc-500">
                      ⋯ {h.count} {h.count === 1 ? "linha igual" : "linhas iguais"}
                    </td>
                  </tr>
                ) : (
                  h.lines.map((l, j) => (
                    <tr key={`${i}-${j}`} className={l.type === "add" ? "bg-emerald-50" : l.type === "del" ? "bg-red-50" : ""}>
                      <td className="w-10 pr-2 text-right align-top text-zinc-500 select-none">{l.oldNo ?? ""}</td>
                      <td className="w-10 pr-2 text-right align-top text-zinc-500 select-none">{l.newNo ?? ""}</td>
                      <td className={cn("w-4 align-top select-none", l.type === "add" ? "text-emerald-700" : "text-red-600")}>{l.type === "add" ? "+" : l.type === "del" ? "−" : ""}</td>
                      <td className={cn("pr-4 break-all whitespace-pre-wrap", l.type === "add" ? "text-emerald-900" : l.type === "del" ? "text-red-900" : "text-zinc-700")}>{l.text || " "}</td>
                    </tr>
                  ))
                ),
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
