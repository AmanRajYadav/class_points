import React from "react";
import { buildHash } from "../lib/useRoute";

/** One automatic reload per tab, so a fault that stays cannot loop. */
const RELOADED_KEY = "fluence-reloaded-after-error";

/**
 * A part of the app is fetched when it is first opened (Swipe Maths). Either
 * there is no internet, or a deploy has replaced the file since this app was
 * opened.
 */
const isMissingPart = (error: Error): boolean =>
  /dynamically imported module|importing a module script failed|error loading dynamically|failed to fetch dynamically/i.test(
    error.message
  );

/**
 * Catches a fault anywhere on the screen.
 *
 * Without it, React takes the whole app off the page and leaves it white, with
 * nothing to tap. Nothing is lost by reloading: unsaved points and unsent
 * pages are kept on the phone.
 */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  declare props: { children: React.ReactNode };
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("[app]", error);
    // Never clears the app's saved copy: without internet that copy is all
    // there is. The page itself always comes from the server first, so a plain
    // reload is enough to find the new file.
    if (!isMissingPart(error) || !navigator.onLine) return;
    try {
      if (sessionStorage.getItem(RELOADED_KEY)) return;
      sessionStorage.setItem(RELOADED_KEY, "1");
    } catch {
      return;
    }
    window.location.reload();
  }

  /** Starts at the menu, or a screen with a fault would open straight onto it. */
  private openAgain = () => {
    window.location.hash = buildHash({ view: "menu" });
    window.location.reload();
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6 font-sans">
        <div className="bg-white rounded-3xl border border-slate-200 p-8 max-w-md w-full text-center">
          <h1 className="text-lg font-black text-slate-900">
            {isMissingPart(error) ? "This part could not be downloaded" : "Something went wrong here"}
          </h1>
          <p className="text-sm text-slate-500 font-medium mt-2 leading-relaxed">
            {isMissingPart(error) && "It needs the internet the first time it is opened. "}
            Nothing is lost. Points that were not saved yet and scanned pages are kept on this phone. Open the
            app again and carry on.
          </p>
          <button
            onClick={this.openAgain}
            className="mt-5 px-6 py-3 bg-indigo-600 text-white font-black text-sm rounded-2xl cursor-pointer"
          >
            Open the app again
          </button>
        </div>
      </div>
    );
  }
}
