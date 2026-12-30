import { HocuspocusProvider } from "@hocuspocus/provider";
import { ACCESS_REVOKED } from "@texcollab/shared";
import type * as Y from "yjs";

export type Role = "owner" | "editor" | "viewer";
export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "denied";

interface ConnectOptions {
  url: string;
  projectId: string;
  doc: Y.Doc;
  getToken: () => Promise<string>;
  /** The server refused the token: the next getToken() must bring a new one. */
  forgetToken: () => void;
  onStatus: (status: ConnectionStatus) => void;
  onSynced: () => void;
  /** Called on every connection, and whenever the role changes while connected. */
  onRole: (role: Role) => void;
  /** Wait before trying to authenticate again; doubles on each failure, up to 30 s. */
  retryMs?: number;
}

/**
 * Connects a document to the realtime server. Only the server saying that this person has no access ends in
 * "denied"; any other authentication failure (network, database, expired token) is retried, keeping local edits.
 */
export function connectProject({ url, projectId, doc, getToken, forgetToken, onStatus, onSynced, onRole, retryMs = 2000 }: ConnectOptions) {
  let stopped = false;
  let wait = retryMs;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const deny = () => {
    stopped = true;
    clearTimeout(retry);
    onStatus("denied");
    provider.disconnect();
  };

  const authenticateLater = () => {
    clearTimeout(retry);
    const timer = setTimeout(async () => {
      if (stopped || provider.isAuthenticated) return;
      await provider.sendToken();
      // Still the latest attempt: the token was sent, and neither failed nor was replaced by a reconnection.
      if (!stopped && retry === timer) provider.startSync();
    }, wait);
    retry = timer;
    wait = Math.min(wait * 2, 30_000);
  };

  const provider: HocuspocusProvider = new HocuspocusProvider({
    url,
    name: projectId,
    document: doc,
    token: getToken,
    onStatus: ({ status }) => {
      if (stopped) return;
      if (status !== "connected") {
        // A new socket authenticates by itself.
        clearTimeout(retry);
        retry = undefined;
      }
      // The socket being open is not enough: nothing is saved until the server accepts the token.
      onStatus(status === "connected" && !provider.isAuthenticated ? "connecting" : (status as ConnectionStatus));
    },
    onAuthenticated: () => {
      if (stopped) return;
      clearTimeout(retry);
      wait = retryMs;
      onStatus("connected");
    },
    onAuthenticationFailed: ({ reason }) => {
      if (stopped) return;
      if (reason === ACCESS_REVOKED) return deny();
      forgetToken();
      onStatus("connecting");
      authenticateLater();
    },
    onSynced: ({ state }) => state && onSynced(),
    onStateless: ({ payload }) => {
      let msg: { type?: string; role?: Role | null };
      try {
        msg = JSON.parse(payload);
      } catch {
        return;
      }
      if (stopped || msg.type !== "access") return;
      if (msg.role) onRole(msg.role);
      else deny();
    },
    onDestroy: () => {
      stopped = true;
      clearTimeout(retry);
    },
  });
  return provider;
}
