import * as Y from "yjs";
import { getContents, newId } from "./index";

/**
 * Comment threads live in the project's Y.Doc, in the top-level map "comments" (thread id → Y.Map).
 * Each thread is anchored to a range of a text file with Yjs relative positions, so the highlight follows
 * the text as people edit around it. Replies are a Y.Array, so concurrent replies never overwrite each other.
 */

export interface CommentMessage {
  id: string;
  userId: string;
  name: string;
  text: string;
  at: number;
}

export interface CommentThread {
  id: string;
  fileId: string;
  /** Y.RelativePosition JSON. */
  start: unknown;
  end: unknown;
  /** The text that was selected when the thread was created. */
  quote: string;
  createdAt: number;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: number | null;
  messages: CommentMessage[];
}

export type CommentOp =
  | { type: "create"; threadId: string; fileId: string; start: unknown; end: unknown; quote: string; text: string }
  | { type: "reply"; threadId: string; text: string }
  | { type: "resolve"; threadId: string; resolved: boolean }
  | { type: "deleteThread"; threadId: string }
  | { type: "deleteMessage"; threadId: string; messageId: string };

export const MAX_COMMENT_TEXT = 4000;
export const MAX_QUOTE = 300;

export const getComments = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("comments");

export function readThread(id: string, m: Y.Map<unknown>): CommentThread | null {
  const messages = m.get("messages");
  if (!(messages instanceof Y.Array)) return null;
  return {
    id,
    fileId: String(m.get("fileId") ?? ""),
    start: m.get("start"),
    end: m.get("end"),
    quote: String(m.get("quote") ?? ""),
    createdAt: Number(m.get("createdAt") ?? 0),
    resolved: m.get("resolved") === true,
    resolvedBy: (m.get("resolvedBy") as string | undefined) ?? null,
    resolvedAt: (m.get("resolvedAt") as number | undefined) ?? null,
    messages: messages.toArray() as CommentMessage[],
  };
}

export function readThreads(doc: Y.Doc): CommentThread[] {
  const out: CommentThread[] = [];
  getComments(doc).forEach((m, id) => {
    const t = m instanceof Y.Map ? readThread(id, m) : null;
    if (t && t.messages.length) out.push(t);
  });
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/** Relative positions for a selection [from, to) of a text file. The end sticks to the character before it. */
export function createAnchor(ytext: Y.Text, from: number, to: number) {
  return {
    start: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, from, 0)),
    end: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(ytext, to, -1)),
  };
}

/** Current [from, to) of a thread in its file, or null if the file is gone. from === to means the text was deleted. */
export function resolveAnchor(doc: Y.Doc, thread: Pick<CommentThread, "fileId" | "start" | "end">): { from: number; to: number } | null {
  const ytext = getContents(doc).get(thread.fileId);
  if (!ytext) return null;
  try {
    const s = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(thread.start), doc);
    const e = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(thread.end), doc);
    if (!s || !e || s.type !== ytext || e.type !== ytext) return null;
    return { from: s.index, to: Math.max(s.index, e.index) };
  } catch {
    return null;
  }
}

/**
 * Puts back the comments of a file whose text was just restored: those without a place in the text anymore return to
 * the passage they quote. If it appears more than once, there is no way to tell which one it was, so nothing changes.
 */
export function reattachComments(doc: Y.Doc, fileId: string) {
  const ytext = getContents(doc).get(fileId);
  if (!ytext) return;
  const content = ytext.toString();
  getComments(doc).forEach((m) => {
    if (!(m instanceof Y.Map) || m.get("fileId") !== fileId) return;
    const at = resolveAnchor(doc, { fileId, start: m.get("start"), end: m.get("end") });
    if (at && at.to > at.from) return;
    // The quote has its spaces collapsed, and may have been cut in the middle of a character.
    const words = String(m.get("quote") ?? "").replace(/[\ud800-\udbff]$/, "").trim().split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const pattern = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"), "g");
    const found = pattern.exec(content);
    if (!found || pattern.exec(content)) return;
    const anchor = createAnchor(ytext, found.index, found.index + found[0].length);
    m.set("start", anchor.start);
    m.set("end", anchor.end);
  });
}

const cleanText = (t: unknown) => (typeof t === "string" ? t.trim().slice(0, MAX_COMMENT_TEXT) : "");

export interface CommentActor {
  id: string;
  name: string;
  /** Editors and owners may delete anyone's comments; others only their own. */
  canModerate: boolean;
}

/** Applies a comment operation. Returns an error message (pt-BR), or null on success. */
export function applyCommentOp(doc: Y.Doc, op: CommentOp, actor: CommentActor): string | null {
  const comments = getComments(doc);
  const thread = typeof op.threadId === "string" ? comments.get(op.threadId) : undefined;
  const message = (text: string): CommentMessage => ({ id: newId(), userId: actor.id, name: actor.name, text, at: Date.now() });

  switch (op.type) {
    case "create": {
      const text = cleanText(op.text);
      if (!text) return "Escreva um comentário.";
      if (thread) return "Esse comentário já existe.";
      if (typeof op.threadId !== "string" || !/^[A-Za-z0-9_-]{8,40}$/.test(op.threadId)) return "Comentário inválido.";
      if (!getContents(doc).get(op.fileId)) return "Arquivo não encontrado.";
      const anchor = resolveAnchor(doc, op);
      if (!anchor) return "Trecho inválido.";
      doc.transact(() => {
        const m = new Y.Map<unknown>();
        m.set("fileId", op.fileId);
        m.set("start", op.start);
        m.set("end", op.end);
        m.set("quote", String(op.quote ?? "").slice(0, MAX_QUOTE));
        m.set("createdAt", Date.now());
        m.set("resolved", false);
        const messages = new Y.Array<CommentMessage>();
        messages.push([message(text)]);
        m.set("messages", messages);
        comments.set(op.threadId, m);
      });
      return null;
    }
    case "reply": {
      const text = cleanText(op.text);
      if (!text) return "Escreva uma resposta.";
      const messages = thread?.get("messages");
      if (!(messages instanceof Y.Array)) return "Comentário não encontrado.";
      doc.transact(() => {
        messages.push([message(text)]);
        // Replying to a resolved thread reopens it.
        if (thread!.get("resolved") === true) thread!.set("resolved", false);
      });
      return null;
    }
    case "resolve": {
      if (!thread) return "Comentário não encontrado.";
      doc.transact(() => {
        thread.set("resolved", !!op.resolved);
        thread.set("resolvedBy", op.resolved ? actor.name : null);
        thread.set("resolvedAt", op.resolved ? Date.now() : null);
      });
      return null;
    }
    case "deleteThread": {
      if (!thread) return null;
      const first = (thread.get("messages") as Y.Array<CommentMessage> | undefined)?.get(0);
      if (!actor.canModerate && first?.userId !== actor.id) return "Só quem criou o comentário pode excluí-lo.";
      comments.delete(op.threadId);
      return null;
    }
    case "deleteMessage": {
      const messages = thread?.get("messages");
      if (!(messages instanceof Y.Array)) return "Comentário não encontrado.";
      const list = messages.toArray() as CommentMessage[];
      const index = list.findIndex((m) => m.id === op.messageId);
      if (index < 0) return null;
      if (!actor.canModerate && list[index].userId !== actor.id) return "Você só pode excluir suas próprias mensagens.";
      // Deleting the first message removes the whole thread.
      if (index === 0) comments.delete(op.threadId);
      else messages.delete(index, 1);
      return null;
    }
    default:
      return "Operação inválida.";
  }
}
