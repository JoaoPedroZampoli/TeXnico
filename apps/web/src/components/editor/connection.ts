import { HocuspocusProvider } from "@hocuspocus/provider";
import { ACCESS_REVOKED, SESSION_ENDED } from "@texcollab/shared";
import type * as Y from "yjs";

export type Role = "owner" | "editor" | "viewer";
export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "denied" | "signed-out";

/** getToken() throws it when nobody is signed in anymore, or somebody else is. */
export class SignedOutError extends Error {
  constructor() {
    super("Sua sessão terminou. Entre de novo.");
  }
}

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
 * token) is retried, keeping local edits. After "signed-out", reconnect() tries again with the same document, so what
 * was typed offline is sent once the person signs in.
 */
export function connectProject({ url, projectId, doc, getToken, forgetToken, onStatus, onSynced, onRole, retryMs = 2000 }: ConnectOptions) {
  let stopped = false;
  let signedOut = false;
  /** Something typed here has not reached the server. */
  let unsent = false;
  let wait = retryMs;
  /** The login ended and a new token was requested: another tab may have signed in again or changed the password. */
  let renewed = false;
  /** The last getToken() found nobody signed in. */
  let noLogin = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** The reconnect() in progress. */
  let attempt: Promise<boolean> | null = null;
  let endAttempt = (_connected: boolean) => {};
  /** connect() does nothing while the previous socket is still closing. */
  let connectOnceClosed = false;

  const giveUp = (status: "denied" | "signed-out") => {
    clearTimeout(retry);
    if (status === "denied") stopped = true;
    else signedOut = true;
    onStatus(status);
    provider.disconnect();
    endAttempt(false);
  };
  /** While signed out, only a successful connection changes the screen. */
  const report = (status: ConnectionStatus) => {
    if (!signedOut) onStatus(status);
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
    token: async () => {
      try {
        return await getToken();
      } catch (e) {
        noLogin = e instanceof SignedOutError;
        throw e;
      }
    },
    onStatus: ({ status }) => {
      if (stopped) return;
      if (status !== "connected") {
        // A new socket authenticates by itself.
        clearTimeout(retry);
        retry = undefined;
      }
      if (status === "disconnected" && connectOnceClosed) {
        connectOnceClosed = false;
        setTimeout(() => !stopped && provider.connect());
      }
      // The socket being open is not enough: nothing is saved until the server accepts the token.
      report(status === "connected" && !provider.isAuthenticated ? "connecting" : (status as ConnectionStatus));
    },
    onAuthenticated: () => {
      if (stopped) return;
      clearTimeout(retry);
      wait = retryMs;
      renewed = signedOut = false;
      onStatus("connected");
      endAttempt(true);
    },
    onAuthenticationFailed: ({ reason }) => {
      if (stopped) return;
      if (reason === ACCESS_REVOKED) return giveUp("denied");
      if (noLogin || (reason === SESSION_ENDED && renewed)) return giveUp("signed-out");
      forgetToken();
      report("connecting");
      if (reason === SESSION_ENDED) {
        renewed = true;
        return authenticateIn(0);
      }
      authenticateIn(wait);
      wait = Math.min(wait * 2, 30_000);
    },
    onSynced: ({ state }) => state && onSynced(),
    onUnsyncedChanges: ({ number }) => {
      if (number === 0) unsent = false;
    },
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
      endAttempt(false);
    },
  });
  doc.on("update", (_update: Uint8Array, origin: unknown) => {
    if (origin !== provider) unsent = true;
  });

  return {
    provider,
    hasUnsent: () => unsent,
    /**
     * After "signed-out": tries again, e.g. because the person may have signed in from another tab. Tells whether it
     * connected; without an answer in `timeoutMs`, says no but keeps trying.
     */
    reconnect: (timeoutMs = 10_000): Promise<boolean> => {
      if (!signedOut || stopped) return Promise.resolve(!stopped);
      attempt ??= new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => endAttempt(false), timeoutMs);
        endAttempt = (connected) => {
          clearTimeout(timer);
          attempt = null;
          resolve(connected);
        };
        renewed = noLogin = false;
        forgetToken();
        if (provider.configuration.websocketProvider.status === "connected") connectOnceClosed = true;
        else provider.connect();
      });
      return attempt;
    },
  };
}

/** Waits for the server to receive everything typed here. False if that did not happen in time (e.g. offline). */
export async function waitUntilReceived(provider: HocuspocusProvider, timeoutMs = 3000): Promise<boolean> {
  const received = () => provider.isAuthenticated && !provider.hasUnsyncedChanges;
  for (const end = Date.now() + timeoutMs; !received() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
  return received();
}
