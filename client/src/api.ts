// Typed RPC client. Types come straight from `server/src/actions.ts` — no
// codegen. `createActionClient` returns a proxy that POSTs `{action, args}`
// to `./actions` and returns the typed response.
//
// Per-device isolation (public APK / shared link): every phone or browser
// gets one permanent random ID in localStorage, sent with every action.
// The server scopes jobs, clips and templates to that ID, so each user
// only ever sees their own clips. Clearing app data starts a fresh library.

import type { Actions } from "../../server/src/actions";
import { createActionClient } from "@hatch/space-sdk/client";

const DEVICE_KEY = "clipkaro-device-id";

const sessionDeviceId = `dev-${Date.now().toString(36)}-${Math.random()
  .toString(36)
  .slice(2, 14)}`;

export function getDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_KEY);
    if (existing && /^[A-Za-z0-9-]{8,80}$/.test(existing)) return existing;
    const fresh =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
    localStorage.setItem(DEVICE_KEY, fresh);
    return fresh;
  } catch {
    // Storage blocked (rare WebView setting): keep one ID for this session
    // so the flow still works end to end.
    return sessionDeviceId;
  }
}

const rawApi = createActionClient<typeof Actions>();

type AnyAction = (args: Record<string, unknown>) => Promise<unknown>;

// Inject deviceId into every call so no call site can forget it.
export const api = new Proxy(rawApi, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== "function") return value;
    const fn = value as AnyAction;
    return (args: Record<string, unknown> = {}) =>
      fn({ deviceId: getDeviceId(), ...args });
  },
}) as typeof rawApi;

// Re-exported for convenience so client code can do
//
//     import { api, type ApiResponse } from "./api";
//     type Article = ApiResponse<typeof api, "listArticles">["articles"][number];
//
// They are also available directly from "@hatch/space-sdk/client".
export type { ApiRequest, ApiResponse } from "@hatch/space-sdk/client";
