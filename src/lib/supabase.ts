import { createClient, SupabaseClient } from "@supabase/supabase-js";

/**
 * An unset GitHub Actions variable arrives as an empty string, not as
 * undefined, so `??` would happily pass "" straight through to createClient —
 * which throws "supabaseUrl is required" at module load and takes the whole
 * app down before it can render the setup screen. Treat blank as absent.
 */
const configured = (value: unknown): string | undefined => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : undefined;
};

const url = configured(import.meta.env.VITE_SUPABASE_URL);
const anonKey = configured(import.meta.env.VITE_SUPABASE_ANON_KEY);

/**
 * True when the app was built with Supabase credentials. When false the UI
 * shows a setup screen instead of silently falling back to browser-only
 * storage — silent fallback is exactly what made data look "saved" when it
 * wasn't.
 */
export const isSupabaseConfigured = Boolean(url && anonKey);

/**
 * Every request ends, one way or the other.
 *
 * A phone that slept, or moved from wifi to mobile data, can leave a request
 * that never fails and never answers. The save queue sends one change at a
 * time, so a single one of those used to stop every later save until the app
 * was closed. Uploads and the AI check get longer, because they are slow when
 * they are working. A big PDF gets time for its size, at 20 KB a second.
 */
const timeLimit = (url: string, body: RequestInit["body"]): number => {
  if (url.includes("/storage/v1/object/") || url.includes("/storage/v1/upload/")) {
    return Math.max(120_000, sizeOf(body) / 20);
  }
  if (url.includes("/functions/v1/check-")) return 170_000;
  return 20_000;
};

/** The bytes of the files in an upload. */
const sizeOf = (body: RequestInit["body"]): number => {
  if (body instanceof Blob) return body.size;
  let bytes = 0;
  if (body instanceof FormData) {
    body.forEach((value) => {
      if (value instanceof Blob) bytes += value.size;
    });
  }
  return bytes;
};

const fetchWithTimeLimit: typeof fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const controller = new AbortController();
  const outer = init?.signal;
  if (outer?.aborted) controller.abort(outer.reason);
  else outer?.addEventListener("abort", () => controller.abort(outer.reason), { once: true });

  // Not cleared when the headers arrive: the body can stall too. Once the
  // answer has been read in full, aborting does nothing.
  setTimeout(() => controller.abort(), timeLimit(url, init?.body));
  return fetch(input, { ...init, signal: controller.signal });
};

/** Where Supabase keeps this device's sign-in. */
export const AUTH_STORAGE_KEY = "classpoints-auth";

export const supabase: SupabaseClient = createClient(
  url ?? "https://placeholder.supabase.co",
  anonKey ?? "placeholder",
  {
    auth: {
      // The teacher signs in once per device and stays signed in.
      persistSession: true,
      autoRefreshToken: true,
      storageKey: AUTH_STORAGE_KEY,
    },
    global: { fetch: fetchWithTimeLimit },
    realtime: { params: { eventsPerSecond: 5 } },
  }
);
