import { HocuspocusProvider } from "@hocuspocus/provider";
import { ACCESS_REVOKED, SESSION_ENDED } from "@texcollab/shared";
import type * as Y from "yjs";

export type Role = "owner" | "editor" | "viewer";
export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "denied" | "signed-out";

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
 * Connects a document to the realtime server. It gives up only when the server says that this person has no access
 * ("denied") or that the login ended ("signed-out"); any other authentication failure (network, database, expired
 * token) is retried, keeping local edits.
 */
export function connectProject({ url, projectId, doc, getToken, forgetToken, onStatus, onSynced, onRole, retryMs = 2000 }: ConnectOptions) {
  let stopped = false;
  let wait = retryMs;
  /** The login ended and a new token was requested: another tab may have signed in again or changed the password. */
  let renewed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const giveUp = (status: "denied" | "signed-out") => {
    stopped = true;
    clearTimeout(retry);
    onStatus(status);
    provider.disconnect();
  };

  const authenticateIn = (delay: number) => {
    clearTimeout(retry);
    const timer = setTimeout(async () => {
      if (stopped || provider.isAuthenticated) return;
      await provider.sendToken();
      // Still the latest attempt: the token was sent, and neither failed nor was replaced by a reconnection.
      if (!stopped && retry === timer) provider.startSync();
    }, delay);
    retry = timer;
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
      renewed = false;
      onStatus("connected");
    },
    onAuthenticationFailed: ({ reason }) => {
      if (stopped) return;
      if (reason === ACCESS_REVOKED) return giveUp("denied");
      if (reason === SESSION_ENDED && renewed) return giveUp("signed-out");
      forgetToken();
      onStatus("connecting");
      if (reason === SESSION_ENDED) {
        renewed = true;
        return authenticateIn(0);
      }
      authenticateIn(wait);
      wait = Math.min(wait * 2, 30_000);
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
      else giveUp("denied");
    },
    onDestroy: () => {
      stopped = true;
      clearTimeout(retry);
    },
  });
  return provider;
}

/** Waits for the server to receive everything typed here. False if that did not happen in time (e.g. offline). */
export async function waitUntilReceived(provider: HocuspocusProvider, timeoutMs = 3000): Promise<boolean> {
  const received = () => provider.isAuthenticated && !provider.hasUnsyncedChanges;
  for (const end = Date.now() + timeoutMs; !received() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
  return received();
}
