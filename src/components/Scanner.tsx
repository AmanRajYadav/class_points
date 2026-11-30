import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Crop, Images, Loader2, RotateCw, Trash2, X } from "lucide-react";
import { holdReload } from "../lib/busy";
import {
  FULL,
  Filter,
  PageSettings,
  Pt,
  Quad,
  Rotation,
  blobToCanvas,
  canvasToBlob,
  detectPage,
  isFull,
  release,
  renderPage,
  renderPageUrl,
  rotate,
} from "../lib/scan";
import { DraftPage, deletePages, loadDraft, savePage } from "../lib/scanDraft";
import { friendlyError, wait } from "../lib/retry";
import { isImage } from "../lib/upload";

/**
 * The homework scanner: a camera that stays open, one tap per page.
 *
 * Built the way scanner apps work, because the first version (the phone's own
 * camera through a file picker) closed after every photo and, on the staff
 * screen, sent the first page before a second could be taken.
 *
 *  - The camera stays on. Each tap of the shutter adds a page to the strip at
 *    the bottom; nothing is sent until "Done".
 *  - Every page in the strip has a cross. It asks before deleting.
 *  - Tapping a page opens it: rotate, crop, brighten.
 *  - The photo is sent as it was taken. Nothing is straightened or cleaned
 *    unless he asks for it on the page ("Find the page" inside Crop).
 *
 * If the browser will not give a live camera (permission refused, an old
 * phone), the same screen works with the phone's own camera, one photo at a
 * time, and with photos from the gallery. Pages still collect in the strip.
 *
 *  - A call, a locked screen or another app takes the camera away. It starts
 *    again by itself; it used to stay black, and every photo after that was too.
 *  - Nothing fails silently. Every problem is said on the screen.
 *  - With `draftKey`, pages are kept on the phone until they have been sent.
 */

/** `source` is the camera frame, kept as a JPEG so twenty pages stay small in memory. */
type Page = DraftPage;

interface Props {
  open: boolean;
  title: string;
  /** Up to this many pages. */
  max?: number;
  /** Keeps unsent pages on this phone under this name, and brings them back. */
  draftKey?: string;
  /** What is happening while the pages are being sent. */
  progress?: string;
  onClose: () => void;
  /** Answers true once the pages are safe. The scanner then closes itself. */
  onDone: (files: File[]) => boolean | Promise<boolean>;
}

const SOURCE_SIDE = 2000;
const SEND_SIDE = 1500;
// Only inside an opened page, for a photo that came out dark. Nothing is
// applied on its own: Aman found (21 Nov 2026) that the automatic straightening
// and cleaning spoiled photos that were good as taken.
const FILTERS: { id: Filter; label: string }[] = [
  { id: "original", label: "As taken" },
  { id: "clean", label: "Brighter" },
  { id: "bw", label: "Black & white" },
];

// The installed app on an iPhone draws under the status bar and over the home
// bar (index.html asks for the whole screen). Without these, the top buttons sit
// under the clock and cannot be tapped. Found by Aman on his phone, 21 Nov 2026.
const SAFE_TOP: React.CSSProperties = { paddingTop: "env(safe-area-inset-top, 0px)" };
const SAFE_BOTTOM: React.CSSProperties = { paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 14px)" };

/** How long to wait for a live camera before offering the phone's own. */
const CAMERA_WAIT_MS = 8000;

let lastOrder = 0;
/** Grows with every page, so pages stay in the order they were taken even if
 *  a later one is ready sooner. Fits after pages saved on an earlier visit. */
const nextOrder = () => (lastOrder = Math.max(lastOrder + 1, Date.now()));

const thumbOf = (source: Blob, settings: PageSettings): Promise<string> =>
  renderPageUrl(source, settings, 360, 0.7);

/** Waits before each round of asking for the camera. */
const CAMERA_TRIES_MS = [0, 700, 1800];

/**
 * The sharpest rear camera the phone will give. Some phones refuse the large
 * size outright instead of offering a smaller one, so then ask for less.
 *
 * Asks again for a few seconds. Just after another app has used the camera, or
 * when it has stopped by itself, the first request often fails and the next one
 * works. It used to be given up at once.
 */
async function openCamera(wanted: () => boolean): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("no camera api");
  const tries: MediaTrackConstraints[] = [
    { facingMode: { ideal: "environment" }, width: { ideal: 2560 }, height: { ideal: 1440 } },
    { facingMode: { ideal: "environment" } },
  ];
  let failure: unknown;
  for (const pause of CAMERA_TRIES_MS) {
    if (pause) await wait(pause);
    for (const video of tries) {
      if (!wanted()) throw new Error("no longer needed");
      try {
        return await navigator.mediaDevices.getUserMedia({ audio: false, video });
      } catch (error) {
        failure = error;
        // Asking again changes nothing after "no", or when there is no camera.
        if (error instanceof DOMException && ["NotAllowedError", "NotFoundError"].includes(error.name)) throw error;
      }
    }
  }
  throw failure;
}

// ---------------------------------------------------------------------------
// Crop: four handles on the picture
// ---------------------------------------------------------------------------
const CropView: React.FC<{
  page: Page;
  onCancel: () => void;
  onApply: (quad: Quad) => void;
}> = ({ page, onCancel, onApply }) => {
  const [url, setUrl] = useState("");
  const [quad, setQuad] = useState<Quad>(page.quad);
  const [auto, setAuto] = useState<Quad | null>(null);
  const [failed, setFailed] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const base = await blobToCanvas(page.source, 1200);
        const turned = rotate(base, page.rotation);
        if (alive) {
          setUrl(turned.toDataURL("image/jpeg", 0.8));
          setAuto(detectPage(turned));
        }
        release(base, turned);
      } catch (e) {
        if (alive) setFailed(friendlyError(e));
      }
    })();
    return () => {
      alive = false;
    };
  }, [page.source, page.rotation]);

  const move = (e: React.PointerEvent) => {
    if (drag.current === null || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const p: Pt = {
      x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
      y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
    };
    setQuad((q) => q.map((old, i) => (i === drag.current ? p : old)) as Quad);
  };

  const points = quad.map((p) => `${p.x * 100},${p.y * 100}`).join(" ");

  return (
    <div className="absolute inset-0 bg-black flex flex-col" style={SAFE_TOP}>
      <div className="flex items-center justify-between px-4 py-3 text-white">
        <button onClick={onCancel} className="text-sm font-bold px-3 py-2 cursor-pointer">Cancel</button>
        <p className="text-sm font-black">Drag the corners to the page</p>
        <button onClick={() => onApply(quad)} className="text-sm font-black px-4 py-2 rounded-xl bg-emerald-500 text-white cursor-pointer">Apply</button>
      </div>
      <div className="flex-1 min-h-0 flex items-center justify-center p-5">
        {url ? (
          <div
            ref={box}
            className="relative max-h-full max-w-full touch-none select-none"
            onPointerMove={move}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
          >
            <img src={url} alt="" draggable={false} className="block max-h-[60vh] max-w-full" />
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
              <polygon points={points} fill="rgba(16,185,129,0.15)" stroke="#10b981" strokeWidth="0.6" vectorEffect="non-scaling-stroke" />
            </svg>
            {quad.map((p, i) => (
              <div
                key={i}
                onPointerDown={(e) => {
                  drag.current = i;
                  (e.currentTarget.parentElement as HTMLElement).setPointerCapture(e.pointerId);
                }}
                className="absolute w-11 h-11 -ml-[22px] -mt-[22px] rounded-full border-[3px] border-white bg-emerald-500/70 shadow-lg"
                style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
              />
            ))}
          </div>
        ) : failed ? (
          <p className="text-sm font-bold text-white/80 text-center">{failed}</p>
        ) : (
          <Loader2 className="w-7 h-7 text-white animate-spin" />
        )}
      </div>
      <div className="flex items-center justify-center gap-3 px-4 pt-2" style={SAFE_BOTTOM}>
        <button onClick={() => setQuad(FULL)} className="text-sm font-bold px-4 py-2.5 rounded-xl bg-white/10 text-white cursor-pointer">Whole photo</button>
        <button
          onClick={() => auto && setQuad(auto)}
          disabled={!auto}
          className="text-sm font-bold px-4 py-2.5 rounded-xl bg-white/10 text-white disabled:opacity-40 cursor-pointer"
        >
          Find the page
        </button>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// One page, opened from the strip
// ---------------------------------------------------------------------------
const PageView: React.FC<{
  page: Page;
  number: number;
  total: number;
  onBack: () => void;
  onChange: (patch: Partial<PageSettings>) => void;
  onDelete: () => void;
}> = ({ page, number, total, onBack, onChange, onDelete }) => {
  const [url, setUrl] = useState(page.thumb);
  const [busy, setBusy] = useState(false);
  const [cropping, setCropping] = useState(false);

  useEffect(() => {
    let alive = true;
    setBusy(true);
    renderPageUrl(page.source, page, 1100, 0.85)
      // The small picture is already showing, so a failure here only means
      // a less sharp preview.
      .catch(() => null)
      .then((next) => {
        if (!alive) return;
        if (next) setUrl(next);
        setBusy(false);
      });
    return () => {
      alive = false;
    };
  }, [page.source, page.rotation, page.quad, page.filter]);

  if (cropping) {
    return (
      <CropView
        page={page}
        onCancel={() => setCropping(false)}
        onApply={(quad) => {
          onChange({ quad });
          setCropping(false);
        }}
      />
    );
  }

  return (
    <div className="absolute inset-0 bg-black flex flex-col" style={SAFE_TOP}>
      <div className="flex items-center justify-between px-4 py-3 text-white">
        <button onClick={onBack} className="text-sm font-black px-4 py-2 rounded-xl bg-white/10 cursor-pointer">Back</button>
        <p className="text-sm font-black">Page {number} of {total}</p>
        <button onClick={onDelete} className="p-2.5 rounded-xl bg-rose-500/20 text-rose-300 cursor-pointer" title="Delete this page">
          <Trash2 className="w-5 h-5" />
        </button>
      </div>
      <div className="flex-1 min-h-0 flex items-center justify-center p-4 relative">
        <img src={url} alt={`Page ${number}`} className="max-h-full max-w-full rounded-lg bg-white" />
        {busy && <Loader2 className="absolute w-7 h-7 text-white animate-spin" />}
      </div>
      <div className="px-4 pt-2 space-y-3" style={SAFE_BOTTOM}>
        <div className="flex justify-center gap-2">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => onChange({ filter: f.id })}
              className={`text-sm font-black px-3 py-2.5 rounded-xl cursor-pointer whitespace-nowrap ${
                page.filter === f.id ? "bg-white text-slate-900" : "bg-white/10 text-white"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="flex justify-center gap-2">
          <button
            onClick={() => onChange({ rotation: (((page.rotation + 90) % 360) as Rotation), quad: FULL })}
            className="flex items-center gap-2 text-sm font-bold px-4 py-2.5 rounded-xl bg-white/10 text-white cursor-pointer"
          >
            <RotateCw className="w-4 h-4" /> Rotate
          </button>
          <button
            onClick={() => setCropping(true)}
            className="flex items-center gap-2 text-sm font-bold px-4 py-2.5 rounded-xl bg-white/10 text-white cursor-pointer"
          >
            <Crop className="w-4 h-4" /> Crop{isFull(page.quad) ? "" : " ✓"}
          </button>
        </div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// The scanner
// ---------------------------------------------------------------------------
export const Scanner: React.FC<Props> = ({ open, title, max = 20, draftKey, progress, onClose, onDone }) => {
  const [pages, showPages] = useState<Page[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [live, setLive] = useState<"starting" | "on" | "off">("starting");
  /** Pages taken or chosen that are still being prepared. Done waits for them. */
  const [working, setWorking] = useState(0);
  const [finishing, setFinishing] = useState(false);
  const [flash, setFlash] = useState(false);
  const [note, setNote] = useState("");
  /** Adding one starts the camera again. */
  const [cameraRun, setCameraRun] = useState(0);

  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const nativeCamera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const noteTimer = useRef<number | null>(null);
  /** True from the first tap on Done, before the screen has had time to change. */
  const busySending = useRef(false);
  /** A page could not be kept on the phone, so leaving would lose it. */
  const notKept = useRef(false);
  /** Taps in a row that found the camera not ready. */
  const misses = useRef(0);
  /** Changes each time the scanner opens or closes, so a page still being
   *  prepared when it closed cannot turn up in the next homework. */
  const visit = useRef(0);

  /** The pages right now, for work that finishes later than the tap that began it. */
  const pagesNow = useRef<Page[]>([]);
  const setPages = useCallback((update: (list: Page[]) => Page[]) => {
    pagesNow.current = update(pagesNow.current);
    showPages(pagesNow.current);
  }, []);

  const say = useCallback((text: string) => {
    setNote(text);
    if (noteTimer.current) window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(""), 5000);
  }, []);

  const stopCamera = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);
  const restartCamera = useCallback(() => setCameraRun((n) => n + 1), []);

  // A fresh start each time it opens, plus whatever was left unsent last time.
  useEffect(() => {
    const mine = ++visit.current;
    setPages(() => []);
    setOpenId(null);
    setFinishing(false);
    setWorking(0);
    setNote("");
    busySending.current = false;
    notKept.current = false;
    if (!open || !draftKey) return;

    void loadDraft(draftKey).then((saved) => {
      if (mine !== visit.current || saved.length === 0) return;
      setPages((list) => {
        const have = new Set(list.map((p) => p.id));
        return [...saved.filter((p) => !have.has(p.id)), ...list].sort((x, y) => x.order - y.order);
      });
      say(`${saved.length} page${saved.length > 1 ? "s" : ""} you scanned earlier ${saved.length > 1 ? "are" : "is"} still here.`);
    });
  }, [open, draftKey, say, setPages]);

  // The app must not reload itself to update while this is open.
  useEffect(() => (open ? holdReload() : undefined), [open]);

  // The camera runs only while the scanner is open and no page is being edited.
  useEffect(() => {
    if (!open || openId) return;
    let cancelled = false;
    setLive("starting");

    // A few phones never answer at all. Offer the phone's own camera meanwhile;
    // if the live one does arrive, it takes over.
    const slow = window.setTimeout(() => {
      if (!cancelled) setLive((now) => (now === "starting" ? "off" : now));
    }, CAMERA_WAIT_MS);

    void (async () => {
      try {
        const s = await openCamera(() => !cancelled);
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = s;
        // Another app took the camera, or the phone closed it.
        s.getVideoTracks()[0]?.addEventListener("ended", () => {
          if (!cancelled && document.visibilityState === "visible") restartCamera();
        });
        if (video.current) {
          video.current.srcObject = s;
          // On some iPhones this promise never settles although the picture is
          // running, which left the scanner loading for ever.
          await Promise.race([video.current.play().catch(() => undefined), wait(2500)]);
        }
        if (!cancelled) setLive("on");
      } catch {
        if (!cancelled) setLive("off");
      } finally {
        window.clearTimeout(slow);
      }
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(slow);
      stopCamera();
    };
  }, [open, openId, cameraRun, stopCamera, restartCamera]);

  // Let the camera go in the background (the phone takes it anyway, and leaves
  // a black picture behind) and start it again on return.
  useEffect(() => {
    if (!open) return;
    const onChange = () => {
      if (document.visibilityState === "hidden") stopCamera();
      else restartCamera();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [open, stopCamera, restartCamera]);

  useEffect(
    () => () => {
      stopCamera();
      if (noteTimer.current) window.clearTimeout(noteTimer.current);
    },
    [stopCamera]
  );

  /**
   * Adds one picture as a page. The canvas is used up. The caller has already
   * counted it in `working`, and says which visit and which place it belongs to.
   */
  const addSource = useCallback(
    async (canvas: HTMLCanvasElement, mine: number, order: number) => {
      try {
        const source = await canvasToBlob(canvas, 0.9);
        release(canvas);
        // Kept exactly as taken. Crop, rotate and brighten are there if he opens the page.
        const settings: PageSettings = { rotation: 0, quad: FULL, filter: "original" };
        const thumb = await thumbOf(source, settings);
        if (mine !== visit.current) return;

        const page: Page = { id: `p${order}`, order, source, thumb, ...settings };
        setPages((list) => [...list, page].sort((x, y) => x.order - y.order));
        if (draftKey) {
          void savePage(draftKey, page).then((kept) => {
            if (!kept && mine === visit.current) notKept.current = true;
          });
        }
        window.setTimeout(() => strip.current?.scrollTo({ left: strip.current.scrollWidth, behavior: "smooth" }), 60);
      } catch (e) {
        release(canvas);
        if (mine === visit.current) say(`That page was not saved. ${friendlyError(e)}`);
      } finally {
        if (mine === visit.current) setWorking((n) => n - 1);
      }
    },
    [draftKey, say, setPages]
  );

  const shoot = () => {
    const v = video.current;
    if (!v || pages.length + working >= max) return;

    // A camera that has been taken away still shows its last picture, or black.
    // `muted` also means that, but a few phones report it for a working camera,
    // so it is believed once and no more.
    const track = stream.current?.getVideoTracks()[0];
    const gone = !track || track.readyState !== "live" || (track.muted && misses.current === 0);
    if (gone || v.paused || !v.videoWidth) {
      misses.current += 1;
      if (misses.current >= 3) {
        misses.current = 0;
        stopCamera();
        setLive("off");
      } else if (gone) {
        say("The camera had stopped. It is starting again, then tap once more.");
        restartCamera();
      } else {
        void v.play().catch(() => undefined);
        say("The camera is still starting. Tap again in a second.");
      }
      return;
    }
    if (!track.muted) misses.current = 0;

    // The preview fills its box and hides what does not fit, so keep only the
    // part that was on screen: what the student saw is what is scanned.
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const cw = v.clientWidth || vw;
    const ch = v.clientHeight || vh;
    const shown = Math.max(cw / vw, ch / vh);
    const sw = Math.min(vw, cw / shown);
    const sh = Math.min(vh, ch / shown);
    const fit = Math.min(1, SOURCE_SIDE / Math.max(sw, sh));
    const frame = document.createElement("canvas");
    frame.width = Math.max(1, Math.round(sw * fit));
    frame.height = Math.max(1, Math.round(sh * fit));
    const g = frame.getContext("2d");
    if (!g) {
      release(frame);
      say("This phone is low on memory. Close other apps and try again.");
      return;
    }
    g.imageSmoothingQuality = "high";
    g.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, frame.width, frame.height);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 120);
    if (navigator.vibrate) navigator.vibrate(20);
    setWorking((n) => n + 1);
    void addSource(frame, visit.current, nextOrder());
  };

  const addFiles = async (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    // Cleared at once, so choosing the same photo again still counts.
    input.value = "";

    const mine = visit.current;
    const photos = files.filter(isImage);
    const room = Math.max(0, max - pages.length - working);
    const batch = photos.slice(0, room).map((file) => ({ file, order: nextOrder() }));
    let unreadable = files.length - photos.length;

    // All of them from the start. Opening a photo takes a second, and Done used
    // to be ready in between: it sent the pages without the rest of them.
    setWorking((n) => n + batch.length);
    for (const { file, order } of batch) {
      let canvas: HTMLCanvasElement;
      try {
        canvas = await blobToCanvas(file, SOURCE_SIDE);
      } catch {
        if (mine !== visit.current) return;
        unreadable += 1;
        setWorking((n) => n - 1);
        continue;
      }
      // The scanner was closed. These belong to nobody now, least of all to the
      // student it was opened for next.
      if (mine !== visit.current) return release(canvas);
      await addSource(canvas, mine, order);
      if (mine !== visit.current) return;
    }
    if (unreadable > 0) {
      say(`${unreadable} file${unreadable > 1 ? "s" : ""} could not be opened as a photo. Scan ${unreadable > 1 ? "those pages" : "that page"} with the camera.`);
    } else if (photos.length > room) {
      say(`Only ${max} pages fit. The last ${photos.length - room} were left out.`);
    }
  };

  const change = (id: string, patch: Partial<PageSettings>) => {
    const page = pagesNow.current.find((p) => p.id === id);
    if (!page) return;
    const mine = visit.current;
    const next = { ...page, ...patch };
    setPages((list) => list.map((p) => (p.id === id ? next : p)));
    // At once, in case the phone closes the app before the small picture is ready.
    if (draftKey) void savePage(draftKey, next);
    void thumbOf(next.source, next)
      // Keep the old small picture; the page itself has the change.
      .catch(() => next.thumb)
      .then((thumb) => {
        // Deleted meanwhile, or changed again: then this one is out of date, and
        // saving it would bring the page or the old version back.
        if (mine !== visit.current || !pagesNow.current.includes(next)) return;
        const done = { ...next, thumb };
        setPages((list) => list.map((p) => (p === next ? done : p)));
        if (draftKey) void savePage(draftKey, done);
      });
  };

  const remove = (id: string) => {
    const index = pages.findIndex((p) => p.id === id);
    if (index < 0) return;
    if (!window.confirm(`Do you want to delete page ${index + 1}?`)) return;
    setPages((list) => list.filter((p) => p.id !== id));
    setOpenId((cur) => (cur === id ? null : cur));
    if (draftKey) void deletePages(draftKey, [id]);
  };

  /** Removes these from the phone. Only these: saved pages that had not
   *  appeared yet were neither sent nor thrown away. */
  const forget = async (list: Page[]) => {
    if (draftKey) await deletePages(draftKey, list.map((p) => p.id));
  };

  const close = () => {
    if (finishing) return;
    const taken = pages.length + working;
    if (taken && !window.confirm(`Throw away ${taken} scanned page${taken > 1 ? "s" : ""}?`)) return;
    void forget(pagesNow.current);
    // Now, so that a change still being prepared cannot bring its page back.
    setPages(() => []);
    onClose();
  };

  /**
   * The phone's Back button, or a swipe from the edge of the screen. It used to
   * close the scanner and lose every page. Answers whether to leave.
   */
  const goBack = (): boolean => {
    if (finishing) return false;
    if (openId !== null) {
      setOpenId(null);
      return false;
    }
    // Pages kept on the phone are there the next time, so there is nothing to ask.
    const kept = Boolean(draftKey) && !notKept.current && working === 0;
    if (pages.length + working > 0 && !kept && !window.confirm("Leave the scanner? The scanned pages will be lost.")) {
      return false;
    }
    onClose();
    return true;
  };
  const goBackNow = useRef(goBack);
  goBackNow.current = goBack;

  // While open, the scanner is a step of its own in the phone's history, so
  // Back arrives here and not at the screen behind it.
  useEffect(() => {
    if (!open) return;
    const id = Date.now();
    window.history.pushState({ scanner: id }, "");
    let left = false;
    const onBack = () => {
      if (window.history.state?.scanner === id) return; // our own forward()
      left = goBackNow.current();
      // Staying: go forward to the step again. Adding a new one instead looks
      // right, but until the screen is touched Chrome skips steps added that
      // way, so pressing Back a second time closed the app during an upload.
      if (!left) window.history.forward();
    };
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("popstate", onBack);
      // Closed some other way: take the extra step out again, if it is still
      // the current one.
      if (!left && window.history.state?.scanner === id) window.history.back();
    };
  }, [open]);

  const finish = async () => {
    if (!pages.length || working || finishing || busySending.current) return;
    if (pages.length > max) {
      const extra = pages.length - max;
      say(`Only ${max} pages can be sent. Delete ${extra} page${extra > 1 ? "s" : ""} first.`);
      return;
    }
    busySending.current = true;
    setFinishing(true);
    const mine = visit.current;
    try {
      const files: File[] = [];
      for (let i = 0; i < pages.length; i++) {
        const c = await renderPage(pages[i].source, pages[i], SEND_SIDE);
        try {
          const blob = await canvasToBlob(c, 0.72);
          files.push(new File([blob], `scan_${String(i + 1).padStart(2, "0")}.jpg`, { type: "image/jpeg" }));
        } finally {
          release(c);
        }
      }
      if (!(await onDone(files))) return;
      // Before closing, or opening it again at once would bring the sent pages back.
      await forget(pages);
      onClose();
    } catch (e) {
      window.alert(`The pages are not sent yet. ${friendlyError(e)}`);
    } finally {
      if (mine === visit.current) {
        busySending.current = false;
        setFinishing(false);
      }
    }
  };

  if (!open) return null;

  const openPage = pages.find((p) => p.id === openId);
  const count = pages.length + working;
  const full = count >= max;

  // Rendered on <body>, not where it is used: the screens of this app sit inside
  // animated containers, and a "fixed" box inside a transformed parent is fixed
  // to that parent, not to the phone. Found in testing: the scanner opened
  // somewhere down the page, out of sight.
  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black text-white flex flex-col" style={SAFE_TOP} role="dialog" aria-label="Scan homework">
      <input ref={nativeCamera} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void addFiles(e.target)} />
      <input ref={gallery} type="file" accept="image/*" multiple className="hidden" onChange={(e) => void addFiles(e.target)} />

      {/* Top bar: only close and the name. Done is at the bottom, under the thumb. */}
      <div className="flex items-center gap-2 px-3 py-2">
        <button onClick={close} className="w-11 h-11 shrink-0 rounded-full bg-white/10 flex items-center justify-center cursor-pointer" aria-label="Close">
          <X className="w-5 h-5" />
        </button>
        <p className="flex-1 min-w-0 text-center text-sm font-black truncate">{title}</p>
        <p className="w-11 shrink-0 text-center text-xs font-black text-white/60">{count}/{max}</p>
      </div>

      {/* Camera: edge to edge */}
      <div className="flex-1 min-h-0 relative overflow-hidden bg-neutral-900">
        <video ref={video} playsInline muted autoPlay className={`absolute inset-0 w-full h-full object-cover ${live === "on" ? "" : "hidden"}`} />
        {live === "starting" && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-white/70" />
          </div>
        )}
        {live === "off" && (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8 gap-3">
            <p className="text-sm font-bold text-white/80">The camera did not open here.</p>
            <p className="text-xs text-white/50">Allow the camera for this site, or use the button below. Each photo is added as a page.</p>
            <button onClick={() => nativeCamera.current?.click()} disabled={full} className="text-sm font-black px-5 py-3 rounded-2xl bg-white text-slate-900 cursor-pointer">
              Take a photo
            </button>
            <button onClick={restartCamera} className="text-xs font-bold px-4 py-2 rounded-xl text-white/70 underline underline-offset-2 cursor-pointer">
              Try the camera again
            </button>
          </div>
        )}
        {note && (
          <p role="status" className="absolute bottom-3 inset-x-3 mx-auto max-w-sm text-center text-[13px] font-bold bg-amber-400 text-slate-900 px-4 py-2.5 rounded-2xl shadow-lg">
            {note}
          </p>
        )}
        {flash && <div className="absolute inset-0 bg-white/80 pointer-events-none" />}
        {live === "on" && (
          <p className="absolute top-3 left-1/2 -translate-x-1/2 text-[11px] font-bold bg-black/55 px-3 py-1 rounded-full whitespace-nowrap pointer-events-none">
            {full ? `Limit of ${max} pages reached` : "Keep the whole page inside"}
          </p>
        )}
      </div>

      {/* The strip: every page taken so far */}
      <div ref={strip} className="flex gap-2.5 overflow-x-auto px-3 pt-3 pb-1 h-[84px] shrink-0 items-center">
        {count === 0 && (
          <p className="text-xs text-white/40 font-semibold w-full text-center">Pages you scan appear here. Tap one to fix it.</p>
        )}
        {pages.map((p, i) => (
          <div key={p.id} className="relative shrink-0">
            <button onClick={() => setOpenId(p.id)} className="block cursor-pointer" aria-label={`Open page ${i + 1}`}>
              <img src={p.thumb} alt={`Page ${i + 1}`} className="h-[64px] w-[48px] object-cover rounded-md border-2 border-white/40 bg-white" />
              <span className="absolute bottom-1 left-1 text-[10px] font-black bg-black/70 rounded px-1">{i + 1}</span>
            </button>
            <button
              onClick={() => remove(p.id)}
              aria-label={`Delete page ${i + 1}`}
              className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-rose-500 flex items-center justify-center shadow cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
        {working > 0 && (
          <div className="shrink-0 h-[64px] w-[48px] rounded-md border-2 border-dashed border-white/30 flex items-center justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-white/70" />
          </div>
        )}
      </div>

      {/* Controls: gallery, shutter, Done */}
      <div className="grid grid-cols-3 items-center px-4 pt-2 shrink-0" style={SAFE_BOTTOM}>
        <button
          onClick={() => gallery.current?.click()}
          disabled={full}
          className="justify-self-start flex flex-col items-center gap-1 min-w-[64px] py-1 text-[11px] font-bold text-white/80 disabled:opacity-40 cursor-pointer"
        >
          <span className="w-12 h-12 rounded-full bg-white/10 flex items-center justify-center"><Images className="w-6 h-6" /></span>
          Gallery
        </button>
        <button
          onClick={live === "on" ? shoot : () => nativeCamera.current?.click()}
          disabled={full || live === "starting"}
          aria-label="Scan a page"
          className="justify-self-center w-[76px] h-[76px] rounded-full border-4 border-white flex items-center justify-center disabled:opacity-40 cursor-pointer active:scale-95 transition-transform"
        >
          <span className="w-[60px] h-[60px] rounded-full bg-white" />
        </button>
        <button
          onClick={() => void finish()}
          disabled={!pages.length || working > 0 || finishing}
          className="justify-self-end flex items-center justify-center gap-1.5 min-w-[104px] h-[52px] px-3 rounded-2xl text-[15px] whitespace-nowrap font-black bg-emerald-500 disabled:bg-white/10 disabled:text-white/40 cursor-pointer disabled:cursor-default active:scale-95 transition-transform"
        >
          {finishing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Check className="w-5 h-5" />}
          Done{pages.length ? ` (${pages.length})` : ""}
        </button>
      </div>

      {openPage && (
        <PageView
          page={openPage}
          number={pages.indexOf(openPage) + 1}
          total={pages.length}
          onBack={() => setOpenId(null)}
          onChange={(patch) => change(openPage.id, patch)}
          onDelete={() => remove(openPage.id)}
        />
      )}

      {/* Over everything: on slow internet this takes a while, and with only a
          small spinner it looked as if the app had stopped. */}
      {finishing && (
        <div className="absolute inset-0 z-10 bg-black/85 flex flex-col items-center justify-center text-center gap-4 px-8" role="status">
          <Loader2 className="w-10 h-10 animate-spin" />
          <p className="text-lg font-black">{progress || "Getting the pages ready…"}</p>
          <p className="text-xs font-semibold text-white/60">Keep this screen open until it is done.</p>
        </div>
      )}
    </div>,
    document.body
  );
};
