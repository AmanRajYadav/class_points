import { newestPage, reloadWhenSafe } from "./busy";

/**
 * Service-worker lifecycle.
 *
 * Two rules, both of which the previous setup broke:
 *  1. Never run a service worker in dev. It sat in front of Vite's module
 *     graph and served yesterday's modules on refresh.
 *  2. When a new build is deployed, take it over immediately instead of
 *     waiting for every tab to close.
 */
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;

  if (!import.meta.env.PROD) {
    // Tear down anything a previous build left registered on this origin,
    // otherwise a stale worker keeps intercepting the dev server.
    navigator.serviceWorker.getRegistrations().then((regs) => {
      regs.forEach((reg) => reg.unregister());
    });
    if (window.caches) {
      caches.keys().then((keys) => keys.forEach((k) => caches.delete(k)));
    }
    return;
  }

  // Under GitHub Pages the app lives at /<repo>/, and a worker can only
  // control pages at or below its own path — registering "/sw.js" would both
  // 404 and claim the wrong scope.
  const base = import.meta.env.BASE_URL;

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register(`${base}sw.js`, { scope: base })
      .then((registration) => {
        // Ask the browser to look for a new worker whenever the tab is
        // brought back to the foreground.
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") registration.update();
        });

        registration.addEventListener("updatefound", () => {
          const installing = registration.installing;
          if (!installing) return;

          installing.addEventListener("statechange", () => {
            // A new worker is ready and an old one is in control: activate the
            // new build and reload once so the user is never left on stale code.
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              installing.postMessage("SKIP_WAITING");
            }
          });
        });
      })
      .catch((err) => console.error("[Service Worker] Registration failed:", err));

    // The very first visit also changes controller, from none to one. Nothing
    // is out of date then, and a reload would interrupt somebody signing in.
    let controlled = Boolean(navigator.serviceWorker.controller);
    let reloading = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!controlled) {
        controlled = true;
        return;
      }
      if (reloading) return;
      reloading = true;
      reloadWhenSafe();
    });
  });
}

const CHECK_EVERY_MS = 10 * 60 * 1000;

/** Builds this tab has run or reloaded for, and when. */
const TRIED_KEY = "fluence-builds-tried";
/**
 * How long such a build is left alone. Right after a deploy, some servers still
 * hand out the old page, and the app must not be sent back and forth between
 * two builds. After this it is tried again, so nobody stays on the old one.
 */
const TRY_AGAIN_MS = 15 * 60 * 1000;

/** The entry bundle a copy of index.html asks for. Its name changes with every build. */
export const entryScript = (html: string): string | null =>
  html.match(/assets\/index-[\w-]+\.js/)?.[0] ?? null;

/** Every script and style that page asks for. */
const partsOf = (html: string): string[] => [...new Set(html.match(/assets\/[\w.-]+\.(?:js|css)/g) ?? [])];

/** Whether this tab may move to `build`, noting that it has. The one it leaves
 *  is noted too, or a server that is behind could send it straight back. */
const mayTry = (build: string, leaving?: string): boolean => {
  const tried = JSON.parse(sessionStorage.getItem(TRIED_KEY) ?? "{}") as Record<string, number>;
  if (Date.now() - (tried[build] ?? 0) < TRY_AGAIN_MS) return false;
  const now = Date.now();
  sessionStorage.setItem(
    TRIED_KEY,
    JSON.stringify({ ...tried, ...(leaving ? { [leaving]: now } : {}), [build]: now })
  );
  return true;
};

/**
 * Moves a running app to the newest build.
 *
 * The worker above only notices a deploy that changes sw.js itself, and most
 * do not. An app left open, or an installed one that the phone only freezes and
 * thaws, never reloads, so it could go on running old code for days after a fix
 * went out. This asks the server which build is current, whenever the app comes
 * back to the screen and every ten minutes while it stays there. It downloads
 * the new build first, so that weak internet cannot leave the switch half done,
 * and reloads once it is safe to.
 */
export function keepUpToDate() {
  if (!import.meta.env.PROD) return;

  const running = entryScript(
    Array.from(document.scripts, (script) => script.src).join(" ")
  );
  if (!running) return;
  try {
    mayTry(running);
  } catch {
    // Storage is blocked. Without it a loop could not be stopped.
    return;
  }

  let lastCheck = Date.now();
  let reloading = false;

  const check = async () => {
    if (reloading || document.visibilityState !== "visible" || !navigator.onLine) return;
    if (Date.now() - lastCheck < 60 * 1000) return;
    lastCheck = Date.now();
    try {
      const html = await newestPage();
      const newest = html && entryScript(html);
      if (!newest || newest === running) return;

      const base = new URL(import.meta.env.BASE_URL, window.location.href);
      const downloads = partsOf(html).map(async (part) => {
        const response = await fetch(new URL(part, base));
        // To the end, and not only until it starts to arrive.
        await response.arrayBuffer();
        return response.ok;
      });
      const complete = (await Promise.all(downloads)).every(Boolean);
      if (reloading || !complete || !mayTry(newest, running)) return;
      reloading = true;
      reloadWhenSafe();
    } catch {
      /* no internet, or it dropped halfway; the next check will do */
    }
  };

  document.addEventListener("visibilitychange", () => void check());
  window.addEventListener("focus", () => void check());
  window.setInterval(() => void check(), CHECK_EVERY_MS);
}
