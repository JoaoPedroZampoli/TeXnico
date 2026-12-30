"use client";

import { REALTIME_URL } from "@/lib/config";
import { SignedOutError } from "./connection";

let cached: { token: string; expiresAt: number } | null = null;
let inflight: Promise<string> | null = null;
let owner = { id: "", name: "" };

/**
 * The token carries the person's id and name, and this module outlives them: people sign out, sign in with another
 * account and change their name without reloading the page. Call it before connecting.
 */
export function setTokenOwner(me: { id: string; name: string }) {
  if (me.id === owner.id && me.name === owner.name) return;
  owner = { id: me.id, name: me.name };
  cached = null;
  inflight = null;
}

/** Returns a valid token for the realtime server, refreshing it shortly before it expires. */
export function getRealtimeToken(): Promise<string> {
  if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return Promise.resolve(cached.token);
  if (inflight) return inflight;
  const request = fetch("/api/realtime-token", { cache: "no-store" })
    .then(async (r) => {
      // The page decides what to do: leaving now would lose what was typed and not sent yet.
      if (r.status === 401) throw new SignedOutError();
      if (!r.ok) throw new Error("Não foi possível obter o token");
      const fresh: { token: string; expiresAt: number; userId: string } = await r.json();
      // Somebody signed in with another account in another tab.
      if (inflight === request && fresh.userId !== owner.id) throw new SignedOutError();
      // Asked for before the person changed: not to be reused.
      if (inflight === request) cached = fresh;
      return fresh.token;
    })
    .finally(() => {
      if (inflight === request) inflight = null;
    });
  inflight = request;
  return request;
}

/** Makes the next getRealtimeToken() fetch a new token. */
export function forgetRealtimeToken() {
  cached = null;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const token = await getRealtimeToken();
  let res: Response;
  try {
    res = await fetch(`${REALTIME_URL}${path}`, {
      ...init,
      headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new ApiError(0, "Servidor de compilação indisponível. Ele pode estar iniciando — tente de novo em alguns segundos.");
  }
  if (res.status === 401 && retry) {
    // The login behind the token ended, but there may be a newer one (e.g. the password was changed in another tab).
    forgetRealtimeToken();
    return request(path, init, false);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, body?.error ?? `Erro ${res.status}`);
  }
  return res;
}

export const api = {
  json: async <T>(path: string, body?: unknown): Promise<T> =>
    (await request(path, body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })).json(),
  arrayBuffer: async (path: string) => (await request(path)).arrayBuffer(),
  blob: async (path: string) => (await request(path)).blob(),
  upload: async (path: string, file: Blob): Promise<{ fileId: string }> =>
    (await request(path, { method: "POST", body: file, headers: { "Content-Type": "application/octet-stream" } })).json(),
};

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
