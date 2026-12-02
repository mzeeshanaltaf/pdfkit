/**
 * pdf.js on Node, for the two jobs pdf-lib cannot do: rasterising pages (PDF → JPG) and
 * reading the text layer (does this document need OCR?).
 *
 * Loaded lazily, so a session that never renders anything never pays for pdf.js and the
 * native canvas binding at startup.
 */
import { createRequire } from "node:module";
import path from "node:path";

import { PdfError } from "./pdf.js";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfDocumentProxy = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;

const require = createRequire(import.meta.url);
const PDFJS_ROOT = path.dirname(require.resolve("pdfjs-dist/package.json"));
/**
 * On Node, pdf.js reads these with `fs.readFile`. It insists on a literal trailing `/` even on
 * Windows, and `fs` accepts forward slashes everywhere, so the path is written that way.
 */
const dataDir = (name: string) => `${path.join(PDFJS_ROOT, name).split(path.sep).join("/")}/`;

let pdfjsPromise: Promise<PdfJs> | null = null;
function pdfjs(): Promise<PdfJs> {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjsPromise;
}

export async function openDocument(bytes: Uint8Array, name: string, password?: string): Promise<PdfDocumentProxy> {
  const { getDocument } = await pdfjs();
  try {
    return await getDocument({
      // pdf.js takes ownership of (and detaches) the buffer it is given, so it gets a copy.
      data: bytes.slice(),
      password,
      cMapUrl: dataDir("cmaps"),
      cMapPacked: true,
      standardFontDataUrl: dataDir("standard_fonts"),
      wasmUrl: dataDir("wasm"),
      verbosity: 0,
    }).promise;
  } catch (error) {
    const { name: kind, message } = (error ?? {}) as { name?: string; message?: string };
    if (kind === "PasswordException" || /password/i.test(message ?? "")) {
      throw new PdfError(`${name} is password protected. Run pdfkit_unlock on it first, then use the unlocked copy.`);
    }
    console.error(`[pdfkit] pdf.js could not open ${name}:`, error);
    throw new PdfError(`${name} could not be read as a PDF; it may be damaged.`);
  }
}

export const JPG_QUALITIES = {
  normal: { scale: 2, quality: 85, dpi: 144 },
  high: { scale: 3, quality: 92, dpi: 216 },
} as const;
export type JpgQuality = keyof typeof JPG_QUALITIES;

/** Same ceiling as the website: a poster-sized page should not allocate a gigapixel bitmap. */
const MAX_EDGE_PX = 8000;

/** Renders one page (1-based) to JPEG bytes on a white background. */
export async function renderPage(document: PdfDocumentProxy, pageNumber: number, quality: JpgQuality): Promise<Uint8Array> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const spec = JPG_QUALITIES[quality];
  const page = await document.getPage(pageNumber);
  try {
    // The viewport defaults to the page's own /Rotate, so a sideways page renders as read.
    const natural = page.getViewport({ scale: 1 });
    const scale = Math.min(spec.scale, MAX_EDGE_PX / Math.max(natural.width, natural.height));
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.max(1, Math.floor(viewport.width)), Math.max(1, Math.floor(viewport.height)));
    const context = canvas.getContext("2d");
    // JPEG has no alpha: anything transparent would otherwise come out black.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvas: canvas as unknown as HTMLCanvasElement,
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
    }).promise;
    return new Uint8Array(await canvas.encode("jpeg", spec.quality));
  } finally {
    page.cleanup();
  }
}

export interface PdfInfo {
  pages: number;
  title?: string;
  author?: string;
  producer?: string;
  firstPageSize: { width_pt: number; height_pt: number };
  /** Pages (of those sampled) that carry any extractable text. */
  textPagesSampled: number;
  pagesSampled: number;
}

/** Page count, metadata, and a sample of the text layer — enough to plan the next tool call. */
export async function inspect(bytes: Uint8Array, name: string): Promise<PdfInfo> {
  const document = await openDocument(bytes, name);
  try {
    const { info } = (await document.getMetadata()) as { info: Record<string, unknown> };
    const text = (key: string) => (typeof info?.[key] === "string" && (info[key] as string).trim()) || undefined;

    const first = await document.getPage(1);
    const { width, height } = first.getViewport({ scale: 1 });
    first.cleanup();

    // Sampled, not exhaustive: the first five pages say whether this is a scan.
    const pagesSampled = Math.min(document.numPages, 5);
    let textPagesSampled = 0;
    for (let pageNumber = 1; pageNumber <= pagesSampled; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      if (content.items.some((item) => "str" in item && item.str.trim().length > 0)) textPagesSampled += 1;
      page.cleanup();
    }

    return {
      pages: document.numPages,
      title: text("Title"),
      author: text("Author"),
      producer: text("Producer"),
      firstPageSize: { width_pt: Math.round(width), height_pt: Math.round(height) },
      textPagesSampled,
      pagesSampled,
    };
  } finally {
    await document.loadingTask.destroy();
  }
}
