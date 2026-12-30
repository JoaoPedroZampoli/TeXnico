"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import {
  colorForUser,
  getChat,
  getComments,
  readThreads,
  type CommentThread,
  getFiles,
  getSettingsMap,
  listFiles,
  readSettings,
  type ChatMessage,
  type ProjectSettings,
  type ResolvedFile,
} from "@texcollab/shared";
import { REALTIME_WS_URL } from "@/lib/config";
import { getRealtimeToken } from "./realtime";

export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "denied";

export interface Collab {
  doc: Y.Doc;
  provider: HocuspocusProvider;
}

export interface Me {
  id: string;
  name: string;
  image: string | null;
}

export type Role = "owner" | "editor" | "viewer";

/**
 * Connects to the project's collaborative document. `role` starts with the value the page loaded with and
 * follows changes pushed by the server (the owner changed it, or ownership was transferred); losing access
 * entirely turns `status` into "denied".
 */
export function useCollab(projectId: string, me: Me, initialRole: Role) {
  const [collab, setCollab] = useState<Collab | null>(null);
  const [status, setStatus] = useState<ConnectionStatus>("connecting");
  const [synced, setSynced] = useState(false);
  const [role, setRole] = useState<Role>(initialRole);
  const roleRef = useRef(initialRole);
  // Bumped to rebuild the connection from a clean document.
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    const doc = new Y.Doc();
    let denied = false;
    const deny = () => {
      denied = true;
      setStatus("denied");
    };
    const provider = new HocuspocusProvider({
      url: REALTIME_WS_URL,
      name: projectId,
      document: doc,
      token: getRealtimeToken,
      onStatus: ({ status }) => !denied && setStatus(status as ConnectionStatus),
      onSynced: ({ state }) => state && setSynced(true),
      onAuthenticationFailed: deny,
      onStateless: ({ payload }) => {
        let msg: { type?: string; role?: Role | null };
        try {
          msg = JSON.parse(payload);
        } catch {
          return;
        }
        if (msg.type !== "access") return;
        if (msg.role) {
          // Edits made just before a downgrade were rejected by the server but stay in the local document,
          // and later edits would depend on them. Start over from the server's copy.
          if (msg.role === "viewer" && roleRef.current !== "viewer") setGeneration((g) => g + 1);
          roleRef.current = msg.role;
          setRole(msg.role);
        } else {
          deny();
          provider.disconnect();
        }
      },
    });
    const { color, colorLight } = colorForUser(me.id);
    provider.awareness?.setLocalStateField("user", { id: me.id, name: me.name, image: me.image, color, colorLight });
    setCollab({ doc, provider });
    return () => {
      provider.destroy();
      doc.destroy();
      setCollab(null);
      setSynced(false);
    };
  }, [projectId, me.id, me.name, me.image, generation]);

  return { collab, status, synced, role };
}

/** Subscribes to a Yjs type and recomputes a derived value on every change. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function useYValue<T>(type: Y.AbstractType<any> | null, compute: () => T, deep = false): T {
  const [value, setValue] = useState<T>(compute);
  useEffect(() => {
    if (!type) return;
    const update = () => setValue(compute());
    update();
    if (deep) {
      type.observeDeep(update);
      return () => type.unobserveDeep(update);
    }
    type.observe(update);
    return () => type.unobserve(update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type]);
  return value;
}

export const useFiles = (doc: Y.Doc | null): ResolvedFile[] =>
  useYValue(doc ? getFiles(doc) : null, () => (doc ? listFiles(doc) : []));

export const useSettings = (doc: Y.Doc | null): ProjectSettings =>
  useYValue(doc ? getSettingsMap(doc) : null, () => (doc ? readSettings(doc) : { mainFileId: null, compiler: "pdflatex" }));

export const useChat = (doc: Y.Doc | null): ChatMessage[] =>
  useYValue(doc ? getChat(doc) : null, () => (doc ? getChat(doc).toArray() : []));

export const useComments = (doc: Y.Doc | null): CommentThread[] =>
  useYValue(doc ? getComments(doc) : null, () => (doc ? readThreads(doc) : []), true);

export interface PresenceUser {
  clientId: number;
  id: string;
  name: string;
  image: string | null;
  color: string;
  fileId: string | null;
}

/** Other people currently connected (one entry per user, most recent tab wins). */
export function usePresence(provider: HocuspocusProvider | null, meId: string): PresenceUser[] {
  const awareness = provider?.awareness ?? null;
  const subscribe = (cb: () => void) => {
    awareness?.on("change", cb);
    return () => awareness?.off("change", cb);
  };
  const snapshotKey = () => {
    if (!awareness) return "[]";
    const list: PresenceUser[] = [];
    const seen = new Set<string>();
    awareness.getStates().forEach((s, clientId) => {
      const u = s.user;
      if (!u || clientId === awareness.clientID || u.id === meId || seen.has(u.id)) return;
      seen.add(u.id);
      list.push({ clientId, id: u.id, name: u.name, image: u.image ?? null, color: u.color, fileId: s.fileId ?? null });
    });
    list.sort((a, b) => a.name.localeCompare(b.name));
    return JSON.stringify(list);
  };
  const key = useSyncExternalStore(subscribe, snapshotKey, () => "[]");
  return useMemo(() => JSON.parse(key), [key]);
}
