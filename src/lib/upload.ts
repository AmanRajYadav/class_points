import { FinalError, textOf, withRetries } from "./retry";
import { blobToCanvas, canvasToBlob, release } from "./scan";
import { supabase } from "./supabase";

/**
 * Getting files from a phone to storage over a bad connection.
 *
 * Shared by homework and the exam checker. Each page is tried several times on
 * its own, so one dropped second no longer throws away the nine pages that had
 * already gone, and every message is something a student can act on.
 */

type Kind = "pdf" | "image";

/**
 * What a chosen file is. Some Android file managers hand files over with no
 * type at all, so the name has to do; "Use photos or a PDF" was shown to
 * students who had picked exactly that.
 */
const kindOf = (file: File): Kind | null => {
  const name = file.name.toLowerCase();
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (file.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif|avif|gif|bmp)$/.test(name)) return "image";
  return null;
};

export const isImage = (file: File): boolean => kindOf(file) === "image";

export interface UploadOptions {
  bucket: string;
  /** Files land here under names that are unique to this upload. */
  folder: string;
  maxPdfMb: number;
  /** Longest side and JPEG quality for photos that did not come from the scanner. */
  maxSide: number;
  quality: number;
  onStep: (text: string) => void;
}

/**
 * Makes a file ready to store. Pages from the scanner are already sized, so
 * they pass through. A gallery photo is shrunk; a PDF is kept.
 *
 * The type must be on the blob itself: Supabase ignores `contentType` for
 * blobs, and the bucket refuses anything it does not recognise.
 */
async function prepare(file: File, o: UploadOptions): Promise<{ blob: Blob; ext: string }> {
  const kind = kindOf(file);
  if (kind === "pdf") {
    if (file.size > o.maxPdfMb * 1024 * 1024) {
      throw new FinalError(`This PDF is bigger than ${o.maxPdfMb} MB. Scan the pages here instead.`);
    }
    if (file.size === 0) throw new FinalError("This PDF is empty. Choose it again, or scan the pages here.");
    return { blob: file.slice(0, file.size, "application/pdf"), ext: "pdf" };
  }
  if (kind !== "image") throw new FinalError("Only photos or a PDF can be sent.");
  if (file.name.startsWith("scan_")) return { blob: file, ext: "jpg" };

  try {
    const canvas = await blobToCanvas(file, o.maxSide);
    try {
      return { blob: await canvasToBlob(canvas, o.quality), ext: "jpg" };
    } finally {
      release(canvas);
    }
  } catch (error) {
    throw new FinalError(textOf(error) || "One of the photos could not be opened.");
  }
}

/** Uploads the files in order and returns where they were put. */
export async function uploadFiles(files: File[], o: UploadOptions): Promise<string[]> {
  const paths: string[] = [];
  const stamp = Date.now();

  for (let i = 0; i < files.length; i++) {
    const step = `Sending page ${i + 1} of ${files.length}…`;
    o.onStep(step);
    const { blob, ext } = await prepare(files[i], o);
    const path = `${o.folder}/${stamp}_${String(i + 1).padStart(2, "0")}.${ext}`;

    await withRetries(async (n) => {
      if (n > 0) o.onStep(`${step} Weak internet, trying again`);
      const { error } = await supabase.storage.from(o.bucket).upload(path, blob, { contentType: blob.type });
      if (!error) return;

      const text = textOf(error);
      // This name is used once, so if it is taken, an earlier try did arrive
      // and only its answer was lost.
      if (n > 0 && /already exists|duplicate/i.test(text)) return;
      if (/mime type|maximum allowed size|payload too large|too large/i.test(text)) {
        throw new FinalError("This file is too big or not a photo or PDF. Scan the pages here instead.");
      }
      // A token that has just run out renews itself here, before the next try.
      if (/row-level security|unauthorized|jwt/i.test(text)) await supabase.auth.getSession();
      throw error;
    });
    paths.push(path);
  }
  return paths;
}
