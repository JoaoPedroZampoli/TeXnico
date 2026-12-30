"use client";

import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import * as Y from "yjs";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  Decoration,
  showTooltip,
  type DecorationSet,
  type Tooltip,
} from "@codemirror/view";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { setDiagnostics, lintGutter, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import { StateEffect, StateField } from "@codemirror/state";
import { latex } from "codemirror-lang-latex";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";
import { getContents, resolveAnchor, type CommentThread } from "@texcollab/shared";
import type { Collab } from "./hooks";
import type { Diagnostic } from "./types";

export interface CodeEditorHandle {
  gotoLine(line: number, column?: number): void;
  /** Puts the cursor at `pos` and scrolls it into view (without selecting, so no "Comentar" button appears). */
  reveal(pos: number): void;
  getCursor(): { line: number; column: number } | null;
  focus(): void;
}

const PHRASES = EditorState.phrases.of({
  Find: "Buscar",
  Replace: "Substituir",
  next: "próximo",
  previous: "anterior",
  all: "todos",
  "match case": "diferenciar maiúsculas",
  "by word": "palavra inteira",
  regexp: "regex",
  replace: "substituir",
  "replace all": "substituir todos",
  close: "fechar",
  "Go to line": "Ir para a linha",
  go: "ir",
});

/* Flash highlight for "go to line" / SyncTeX jumps. */
const flashEffect = StateEffect.define<number | null>();
const flashField = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(flashEffect)) {
        deco = e.value === null ? Decoration.none : Decoration.set([Decoration.line({ class: "cm-flash-line" }).range(e.value)]);
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/* Comment highlights. Positions come from the threads' Yjs anchors and then follow edits through `map`. */
interface CommentRange {
  id: string;
  from: number;
  to: number;
}
const setCommentsEffect = StateEffect.define<{ ranges: CommentRange[]; active: string | null }>();
const commentField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setCommentsEffect)) continue;
      const len = tr.state.doc.length;
      const marks = e.value.ranges
        .map((r) => ({ ...r, from: Math.min(r.from, len), to: Math.min(r.to, len) }))
        .filter((r) => r.to > r.from)
        .sort((a, b) => a.from - b.from || a.to - b.to)
        .map((r) =>
          Decoration.mark({
            class: r.id === e.value.active ? "cm-comment cm-comment-active" : "cm-comment",
            threadId: r.id,
          }).range(r.from, r.to),
        );
      deco = Decoration.set(marks, true);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Thread ids whose highlight covers `pos`, innermost (shortest) first. */
function threadsAt(state: EditorState, pos: number): string[] {
  const hits: { id: string; len: number }[] = [];
  state.field(commentField).between(pos, pos, (from, to, deco) => {
    if (from <= pos && pos <= to) hits.push({ id: deco.spec.threadId as string, len: to - from });
  });
  return hits.sort((a, b) => a.len - b.len).map((h) => h.id);
}

const theme = EditorView.theme({
  ".cm-comment": { backgroundColor: "rgb(250 204 21 / 0.22)", borderBottom: "2px solid rgb(234 179 8 / 0.55)", cursor: "pointer" },
  ".cm-comment-active": { backgroundColor: "rgb(250 204 21 / 0.45)", borderBottomColor: "rgb(202 138 4)" },
  ".cm-tooltip.cm-comment-tooltip": { border: "none", background: "transparent", boxShadow: "none" },
  ".cm-comment-button": {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    padding: "3px 8px",
    borderRadius: "6px",
    background: "#18181b",
    color: "#fff",
    fontSize: "12px",
    fontFamily: "inherit",
    cursor: "pointer",
    boxShadow: "0 4px 12px rgb(0 0 0 / 0.15)",
  },
  ".cm-comment-button:hover": { background: "#3f3f46" },
  "&": { backgroundColor: "#fff" },
  ".cm-content": { padding: "12px 0 40vh" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 14px", minWidth: "40px" },
  ".cm-tooltip": { borderRadius: "8px", border: "1px solid #e4e4e7", boxShadow: "0 8px 24px rgb(0 0 0 / 0.08)" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { background: "#18181b" },
  ".cm-panels": { borderColor: "#e4e4e7" },
});

const LATEX_EXT = /\.(tex|sty|cls|ltx|dtx|tikz|def|bbx|cbx)$/i;

interface Props {
  collab: Collab;
  fileId: string;
  fileName: string;
  readOnly: boolean;
  diagnostics: Diagnostic[];
  /** Comment threads of this file (unresolved ones are highlighted). */
  threads: CommentThread[];
  activeThreadId: string | null;
  onCompile: () => void;
  onSyncToPdf: () => void;
  /** The user wants to comment on the selected range. */
  onComment: (from: number, to: number) => void;
  /** The user clicked a highlighted comment. */
  onSelectThread: (threadId: string) => void;
}

export const CodeEditor = forwardRef<CodeEditorHandle, Props>(function CodeEditor(
  { collab, fileId, fileName, readOnly, diagnostics, threads, activeThreadId, onCompile, onSyncToPdf, onComment, onSelectThread },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const undoManagers = useRef(new Map<string, { ytext: Y.Text; undo: Y.UndoManager }>());
  // Restoring a deleted file brings back its id with a new Y.Text.
  const ytext = getContents(collab.doc).get(fileId);
  const viewState = useRef(new Map<string, { anchor: number; head: number; scroll: number }>());
  const callbacks = useRef({ onCompile, onSyncToPdf, onComment, onSelectThread });
  callbacks.current = { onCompile, onSyncToPdf, onComment, onSelectThread };
  const comments = useRef({ threads, activeThreadId });
  comments.current = { threads, activeThreadId };

  /** Recomputes the highlights from the threads' anchors. */
  const pushComments = useRef(() => {});
  pushComments.current = () => {
    const v = view.current;
    if (!v) return;
    const ranges: CommentRange[] = [];
    for (const t of comments.current.threads) {
      if (t.resolved || t.fileId !== fileId) continue;
      const r = resolveAnchor(collab.doc, t);
      if (r && r.to > r.from) ranges.push({ id: t.id, ...r });
    }
    v.dispatch({ effects: setCommentsEffect.of({ ranges, active: comments.current.activeThreadId }) });
  };

  useEffect(() => {
    const v = new EditorView({ parent: host.current! });
    view.current = v;
    const managers = undoManagers.current;
    return () => {
      v.destroy();
      view.current = null;
      managers.forEach((m) => m.undo.destroy());
      managers.clear();
    };
  }, [collab]);

  // (Re)build the editor state whenever the file or permissions change.
  useEffect(() => {
    const v = view.current;
    if (!v || !ytext) return;

    let manager = undoManagers.current.get(fileId);
    if (manager?.ytext !== ytext) {
      manager?.undo.destroy();
      manager = { ytext, undo: new Y.UndoManager(ytext) };
      undoManagers.current.set(fileId, manager);
    }

    const requestComment = (view: EditorView) => {
      const { from, to } = view.state.selection.main;
      if (from === to) return false;
      callbacks.current.onComment(from, to);
      view.dispatch({ selection: { anchor: to } }); // hides the "Comentar" button
      return true;
    };
    // Small "Comentar" button next to a non-empty selection.
    const selectionTooltip = (state: EditorState): readonly Tooltip[] => {
      const r = state.selection.main;
      if (r.empty) return [];
      return [
        {
          pos: r.head,
          above: r.head <= r.anchor,
          strictSide: true,
          arrow: false,
          create: (view) => {
            const dom = document.createElement("div");
            dom.className = "cm-comment-tooltip";
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "cm-comment-button";
            btn.textContent = "Comentar";
            btn.title = "Comentar o trecho selecionado (Ctrl+Alt+M)";
            btn.onmousedown = (e) => e.preventDefault();
            btn.onclick = () => requestComment(view);
            dom.appendChild(btn);
            return { dom };
          },
        },
      ];
    };
    const commentTooltip = StateField.define<readonly Tooltip[]>({
      create: selectionTooltip,
      update: (tt, tr) => (tr.docChanged || tr.selection ? selectionTooltip(tr.state) : tt),
      provide: (f) => showTooltip.computeN([f], (s) => s.field(f)),
    });

    const extensions: Extension[] = [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      indentOnInput(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      bracketMatching(),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      lintGutter(),
      EditorView.lineWrapping,
      PHRASES,
      theme,
      flashField,
      commentField,
      commentTooltip,
      EditorView.domEventHandlers({
        click: (e, view) => {
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos === null || !view.state.selection.main.empty) return false;
          const [id] = threadsAt(view.state, pos);
          if (id) callbacks.current.onSelectThread(id);
          return false;
        },
      }),
      keymap.of([
        { key: "Mod-Alt-m", preventDefault: true, run: (view) => requestComment(view) },
        { key: "Mod-s", preventDefault: true, run: () => (callbacks.current.onCompile(), true) },
        { key: "Mod-Enter", preventDefault: true, run: () => (callbacks.current.onCompile(), true) },
        { key: "Mod-Alt-ArrowRight", preventDefault: true, run: () => (callbacks.current.onSyncToPdf(), true) },
        ...yUndoManagerKeymap,
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...searchKeymap,
        ...foldKeymap,
        ...completionKeymap,
        indentWithTab,
      ]),
      LATEX_EXT.test(fileName)
        ? latex({ enableLinting: false, autoCloseTags: true, enableTooltips: true, enableAutocomplete: true, autoCloseBrackets: true })
        : [],
      yCollab(ytext, collab.provider.awareness, { undoManager: manager.undo }),
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
    ];

    const saved = viewState.current.get(fileId);
    const content = ytext.toString();
    const clamp = (n: number) => Math.min(Math.max(0, n), content.length);
    v.setState(
      EditorState.create({
        doc: content,
        extensions,
        selection: saved ? EditorSelection.single(clamp(saved.anchor), clamp(saved.head)) : undefined,
      }),
    );
    if (saved) requestAnimationFrame(() => (v.scrollDOM.scrollTop = saved.scroll));
    else v.scrollDOM.scrollTop = 0;
    pushComments.current();

    return () => {
      const sel = v.state.selection.main;
      viewState.current.set(fileId, { anchor: sel.anchor, head: sel.head, scroll: v.scrollDOM.scrollTop });
    };
  }, [collab, fileId, ytext, fileName, readOnly]);

  useEffect(() => {
    pushComments.current();
  }, [threads, activeThreadId, fileId, collab]);

  // Compile diagnostics for this file → squiggles + gutter markers.
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const doc = v.state.doc;
    const cm: CmDiagnostic[] = diagnostics
      .filter((d) => d.line && d.line <= doc.lines)
      .map((d) => {
        const line = doc.line(d.line!);
        return {
          from: line.from,
          to: line.to,
          severity: d.level === "error" ? "error" : d.level === "warning" ? "warning" : "info",
          message: d.message,
        };
      });
    v.dispatch(setDiagnostics(v.state, cm));
  }, [diagnostics, fileId, collab]);

  useImperativeHandle(ref, () => ({
    gotoLine(lineNo, column = 0) {
      const v = view.current;
      if (!v) return;
      const line = v.state.doc.line(Math.min(Math.max(1, lineNo), v.state.doc.lines));
      const pos = Math.min(line.from + Math.max(0, column), line.to);
      v.dispatch({
        selection: { anchor: pos },
        effects: [EditorView.scrollIntoView(pos, { y: "center" }), flashEffect.of(line.from)],
      });
      v.focus();
      setTimeout(() => view.current === v && v.dispatch({ effects: flashEffect.of(null) }), 1700);
    },
    reveal(pos) {
      const v = view.current;
      if (!v) return;
      const p = Math.min(Math.max(0, pos), v.state.doc.length);
      v.dispatch({ selection: { anchor: p }, effects: EditorView.scrollIntoView(p, { y: "center" }) });
    },
    getCursor() {
      const v = view.current;
      if (!v) return null;
      const head = v.state.selection.main.head;
      const line = v.state.doc.lineAt(head);
      return { line: line.number, column: head - line.from };
    },
    focus: () => view.current?.focus(),
  }));

  return <div ref={host} className="h-full min-h-0 overflow-hidden" />;
});
