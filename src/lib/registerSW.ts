import { reloadWhenSafe } from "./busy";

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

/** The build this tab last reloaded for. One reload each, never a loop. */
const RELOADED_FOR_KEY = "fluence-reloaded-for";

/** The entry bundle a copy of index.html asks for. Its name changes with every build. */
export const entryScript = (html: string): string | null =>
  html.match(/assets\/index-[\w-]+\.js/)?.[0] ?? null;

/**
 * Moves a running app to the newest build.
 *
 * The worker above only notices a deploy that changes sw.js itself, and most
 * do not. An app left open, or an installed one that the phone only freezes and
 * thaws, never reloads, so it could go on running old code for days after a fix
 * went out. This asks the server which build is current, whenever the app comes
 * back to the screen and every ten minutes while it stays there, and reloads
 * once it is safe to.
 */
export function keepUpToDate() {
  if (!import.meta.env.PROD) return;

  const running = entryScript(
    Array.from(document.scripts, (script) => script.src).join(" ")
  );
  if (!running) return;

  let lastCheck = Date.now();
  let found = false;

  const check = async () => {
    if (found || document.visibilityState !== "visible" || !navigator.onLine) return;
    if (Date.now() - lastCheck < 60 * 1000) return;
    lastCheck = Date.now();
    try {
      const page = new URL(import.meta.env.BASE_URL, window.location.href);
      const response = await fetch(page, { cache: "no-store" });
      if (!response.ok) return;
      const current = entryScript(await response.text());
      if (!current || current === running) return;
      found = true;
      // If a reload for this build still ended up on the old one, something in
      // between is holding on to it, and reloading again would not help.
      if (sessionStorage.getItem(RELOADED_FOR_KEY) === current) return;
      sessionStorage.setItem(RELOADED_FOR_KEY, current);
      reloadWhenSafe();
    } catch {
      /* no internet, or storage is blocked; the next check will do */
    }
  };

  document.addEventListener("visibilitychange", () => void check());
  window.addEventListener("focus", () => void check());
  window.setInterval(() => void check(), CHECK_EVERY_MS);
}
