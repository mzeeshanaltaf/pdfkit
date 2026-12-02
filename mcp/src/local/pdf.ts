/**
 * The tools that never leave this machine: merge, split, rotate, organize, page numbers.
 *
 * Ported from the website's browser code (`frontend/lib/pdf/*.ts`), keeping its rules and its
 * error wording, with `File`/`Blob` swapped for `Uint8Array`. If a rule changes there, it
 * should change here too — the two are meant to give the same result for the same options.
 */
import { degrees, EncryptedPDFError, PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";

/** A message safe to hand straight to the agent. */
export class PdfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfError";
  }
}

const ENCRYPTED =
  "is password protected. Run pdfkit_unlock on it first (that tool uploads to the PDFKit server), then use the unlocked copy.";

function hasEncryptDictionary(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes("/Encrypt", 0, "latin1");
}

/**
 * pdf-lib only raises `EncryptedPDFError` when it reaches the trailer; on an AES-256 file it
 * usually trips over an encrypted object first with a plain parse error, so the bytes are
 * checked before calling a file corrupt.
 */
export async function loadPdf(bytes: Uint8Array, name: string): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { ignoreEncryption: false, updateMetadata: false });
  } catch (error) {
    if (error instanceof EncryptedPDFError || hasEncryptDictionary(bytes)) throw new PdfError(`${name} ${ENCRYPTED}`);
    throw new PdfError(`${name} could not be read as a PDF; it may be damaged.`);
  }
}

export async function savePdf(document: PDFDocument): Promise<Uint8Array> {
  return document.save({ useObjectStreams: true });
}

// --- page expressions -------------------------------------------------------------------

function assertPageExists(page: number, pageCount: number): void {
  if (page < 1) throw new PdfError("Page numbers start at 1.");
  if (page > pageCount) {
    throw new PdfError(`This PDF has ${pageCount} ${pageCount === 1 ? "page" : "pages"}, so page ${page} does not exist.`);
  }
}

export interface PageRange {
  from: number;
  to: number;
}

/** "1-3,5" → [{1,3},{5,5}], each part kept separate. `end` / `last` name the final page. */
export function parseRanges(expression: string, pageCount: number): PageRange[] {
  const ranges: PageRange[] = [];
  for (const rawPart of expression.split(",")) {
    const part = rawPart.trim().toLowerCase();
    if (part === "") continue;
    const match = /^([0-9]+|end|last)(?:\s*-\s*([0-9]+|end|last))?$/.exec(part);
    if (!match) throw new PdfError(`"${rawPart.trim()}" is not a page number or a range like 3-5.`);
    const value = (token: string) => (token === "end" || token === "last" ? pageCount : Number(token));
    const from = value(match[1]);
    const to = match[2] === undefined ? from : value(match[2]);
    assertPageExists(from, pageCount);
    assertPageExists(to, pageCount);
    if (to < from) throw new PdfError(`Range ${from}-${to} ends before it starts.`);
    ranges.push({ from, to });
  }
  if (ranges.length === 0) throw new PdfError("Enter the pages you want, for example 1,3-5.");
  return ranges;
}

/** Flattens an expression into page numbers, keeping the order and repeats as written. */
export function parsePages(expression: string, pageCount: number): number[] {
  return parseRanges(expression, pageCount).flatMap(({ from, to }) => {
    const pages: number[] = [];
    for (let page = from; page <= to; page += 1) pages.push(page);
    return pages;
  });
}

/** Folds an angle into 0/90/180/270; pdf-lib rejects anything else. */
export function normalizeAngle(angle: number): number {
  return (((Math.round(angle / 90) % 4) + 4) % 4) * 90;
}

async function copyInto(output: PDFDocument, source: PDFDocument, pages: number[]): Promise<PDFPage[]> {
  // pdf-lib indexes from 0; everything user-facing here is 1-based.
  return output.copyPages(source, pages.map((page) => page - 1));
}

// --- merge ------------------------------------------------------------------------------

export interface Source {
  name: string;
  bytes: Uint8Array;
}

export async function mergePdfs(sources: Source[]): Promise<{ data: Uint8Array; pages: number }> {
  if (sources.length < 2) throw new PdfError("Merging needs at least two PDFs.");
  const merged = await PDFDocument.create();
  for (const source of sources) {
    const document = await loadPdf(source.bytes, source.name);
    for (const page of await merged.copyPages(document, document.getPageIndices())) merged.addPage(page);
  }
  return { data: await savePdf(merged), pages: merged.getPageCount() };
}

// --- split ------------------------------------------------------------------------------

export type SplitMode = "ranges" | "every" | "pages";

export interface SplitChunk {
  label: string;
  pages: number[];
}

export function planSplit(
  mode: SplitMode,
  options: { ranges?: string; every?: number; pages?: string; merge?: boolean },
  pageCount: number,
): SplitChunk[] {
  let chunks: SplitChunk[];
  const rangeChunk = ({ from, to }: PageRange): SplitChunk => ({
    label: from === to ? `page-${from}` : `${from}-${to}`,
    pages: Array.from({ length: to - from + 1 }, (_, index) => from + index),
  });

  switch (mode) {
    case "ranges":
      if (!options.ranges) throw new PdfError('mode "ranges" needs `ranges`, for example "1-3,4-10".');
      chunks = parseRanges(options.ranges, pageCount).map(rangeChunk);
      break;
    case "every": {
      const every = options.every;
      if (!every || !Number.isInteger(every) || every < 1) {
        throw new PdfError('mode "every" needs `every`: a whole number of pages, 1 or more.');
      }
      chunks = [];
      for (let from = 1; from <= pageCount; from += every) chunks.push(rangeChunk({ from, to: Math.min(from + every - 1, pageCount) }));
      break;
    }
    case "pages":
      if (!options.pages) throw new PdfError('mode "pages" needs `pages`, for example "1,3-5".');
      chunks = parsePages(options.pages, pageCount).map((page) => ({ label: `page-${page}`, pages: [page] }));
      break;
  }

  return options.merge ? [{ label: "extract", pages: chunks.flatMap((chunk) => chunk.pages) }] : chunks;
}

export async function splitPdf(source: Source, chunks: SplitChunk[]): Promise<{ label: string; data: Uint8Array; pages: number }[]> {
  const document = await loadPdf(source.bytes, source.name);
  const results = [];
  for (const chunk of chunks) {
    const output = await PDFDocument.create();
    for (const page of await copyInto(output, document, chunk.pages)) output.addPage(page);
    results.push({ label: chunk.label, data: await savePdf(output), pages: chunk.pages.length });
  }
  return results;
}

/** Page count without the cost of a full plan, for validating options up front. */
export async function pageCount(source: Source): Promise<number> {
  return (await loadPdf(source.bytes, source.name)).getPageCount();
}

// --- rotate -----------------------------------------------------------------------------

/** Turns the chosen pages (all by default) by `angle` on top of their existing rotation. */
export async function rotatePdf(source: Source, angle: number, pages?: string): Promise<{ data: Uint8Array; rotated: number }> {
  const document = await loadPdf(source.bytes, source.name);
  const all = document.getPages();
  const chosen = pages ? new Set(parsePages(pages, all.length)) : null;
  let rotated = 0;
  all.forEach((page, index) => {
    if (chosen && !chosen.has(index + 1)) return;
    // /Rotate is absolute, so the existing angle is added to rather than overwritten.
    page.setRotation(degrees(normalizeAngle(page.getRotation().angle + angle)));
    rotated += 1;
  });
  return { data: await savePdf(document), rotated };
}

// --- organize ---------------------------------------------------------------------------

export interface OrganizeItem {
  /** 1-based index into the sources; ignored for a blank page. */
  file: number;
  page: number;
  rotate: number;
  blank: boolean;
}

const A4: [number, number] = [595.28, 841.89];

/**
 * Builds a new document from an explicit page list that may span files, repeat pages, drop
 * pages, rotate them individually and insert blanks — the whole model of the Organize tool.
 */
export async function organizePdf(sources: Source[], items: OrganizeItem[]): Promise<{ data: Uint8Array; pages: number }> {
  if (items.length === 0) throw new PdfError("The new document has no pages in it.");

  const documents = new Map<number, PDFDocument>();
  for (const item of items) {
    if (item.blank) continue;
    const source = sources[item.file - 1];
    if (!source) throw new PdfError(`file ${item.file} does not exist: there ${sources.length === 1 ? "is 1 file" : `are ${sources.length} files`}.`);
    if (!documents.has(item.file)) documents.set(item.file, await loadPdf(source.bytes, source.name));
    assertPageExists(item.page, documents.get(item.file)!.getPageCount());
  }

  const output = await PDFDocument.create();
  // Each source is copied once with all of its wanted pages, rather than once per page.
  const queues = new Map<number, { pages: PDFPage[]; taken: number }>();
  for (const [file, document] of documents) {
    const wanted = items.filter((item) => !item.blank && item.file === file).map((item) => item.page);
    queues.set(file, { pages: await copyInto(output, document, wanted), taken: 0 });
  }

  const first = [...queues.values()].find((queue) => queue.pages.length > 0)?.pages[0];
  const blankSize: [number, number] = first ? [first.getWidth(), first.getHeight()] : A4;

  for (const item of items) {
    if (item.blank) {
      output.addPage(blankSize);
      continue;
    }
    const queue = queues.get(item.file)!;
    const page = queue.pages[queue.taken];
    queue.taken += 1;
    output.addPage(page);
    if (normalizeAngle(item.rotate) !== 0) {
      page.setRotation(degrees(normalizeAngle(page.getRotation().angle + item.rotate)));
    }
  }

  return { data: await savePdf(output), pages: output.getPageCount() };
}

// --- page numbers -----------------------------------------------------------------------

export type Horizontal = "left" | "center" | "right";
export type Vertical = "top" | "middle" | "bottom";
export type FontFamily = "helvetica" | "times" | "courier";

export interface PageNumberOptions {
  vertical: Vertical;
  horizontal: Horizontal;
  /** Mirror left/right on even pages, the way a bound book reads. */
  facing: boolean;
  margin: "small" | "recommended" | "big";
  firstNumber: number;
  fromPage: number;
  /** Clamped to the document; `undefined` means the last page. */
  toPage?: number;
  template: string;
  font: FontFamily;
  size: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color: string;
}

const MARGIN_POINTS = { small: 16, recommended: 32, big: 56 } as const;

export function validatePageNumberOptions(options: PageNumberOptions): void {
  if (!options.template.includes("{n}")) throw new PdfError("The template needs {n} in it, where the number goes.");
  if (!/^#[0-9a-f]{6}$/i.test(options.color)) throw new PdfError("The colour has to be a hex value like #222222.");
  if (options.toPage !== undefined && options.toPage < options.fromPage) {
    throw new PdfError(`to_page ${options.toPage} comes before from_page ${options.fromPage}.`);
  }
}

/**
 * Stamps the numbers. A range running off the end of a shorter document numbers what it can,
 * and one starting past the end leaves that document untouched — the tool takes several
 * files at once and they need not be the same length.
 */
export async function addPageNumbers(source: Source, options: PageNumberOptions): Promise<{ data: Uint8Array; numbered: number }> {
  const document = await loadPdf(source.bytes, source.name);
  const count = document.getPageCount();
  const toPage = Math.min(options.toPage ?? count, count);
  if (options.fromPage > count) return { data: await savePdf(document), numbered: 0 };

  const font = await document.embedFont(standardFont(options));
  const color = hexToRgb(options.color);
  const pages = document.getPages();
  // {N} counts the numbers actually stamped, not the paper.
  const lastNumber = options.firstNumber + (toPage - options.fromPage);

  for (let pageNumber = options.fromPage; pageNumber <= toPage; pageNumber += 1) {
    const value = options.firstNumber + (pageNumber - options.fromPage);
    const text = options.template.replaceAll("{n}", String(value)).replaceAll("{N}", String(lastNumber));
    let horizontal = options.horizontal;
    // Parity follows the sheet, not the printed number: it is the paper that is bound.
    if (options.facing && horizontal !== "center" && pageNumber % 2 === 0) horizontal = horizontal === "left" ? "right" : "left";
    stamp(pages[pageNumber - 1], toWinAnsi(text), horizontal, options, font, color);
  }

  return { data: await savePdf(document), numbered: toPage - options.fromPage + 1 };
}

function stamp(page: PDFPage, text: string, horizontal: Horizontal, options: PageNumberOptions, font: PDFFont, color: ReturnType<typeof rgb>): void {
  if (text === "") return;
  const { width, height } = page.getSize();
  const rotation = normalizeAngle(page.getRotation().angle);
  // Layout happens in what the reader sees, then converts back to user space.
  const visualWidth = rotation % 180 === 0 ? width : height;
  const visualHeight = rotation % 180 === 0 ? height : width;

  const { size } = options;
  const margin = MARGIN_POINTS[options.margin];
  const textWidth = font.widthOfTextAtSize(text, size);
  const ascent = font.heightAtSize(size, { descender: false });
  const descent = font.heightAtSize(size) - ascent;

  const x =
    horizontal === "left" ? margin
    : horizontal === "right" ? Math.max(margin, visualWidth - margin - textWidth)
    : Math.max(margin, (visualWidth - textWidth) / 2);
  const y =
    options.vertical === "top" ? visualHeight - margin - ascent
    : options.vertical === "middle" ? (visualHeight - ascent - descent) / 2 + descent
    : margin + descent;

  const anchor = toUserSpace(x, y, rotation, width, height);
  page.drawText(text, { x: anchor.x, y: anchor.y, size, font, color, rotate: degrees(rotation) });

  if (options.underline) {
    const underlineY = y - size * 0.14;
    page.drawLine({
      start: toUserSpace(x, underlineY, rotation, width, height),
      end: toUserSpace(x + textWidth, underlineY, rotation, width, height),
      thickness: Math.max(0.5, size * 0.055),
      color,
    });
  }
}

function toUserSpace(x: number, y: number, rotation: number, width: number, height: number): { x: number; y: number } {
  switch (rotation) {
    case 90:
      return { x: width - y, y: x };
    case 180:
      return { x: width - x, y: height - y };
    case 270:
      return { x: y, y: height - x };
    default:
      return { x, y };
  }
}

const FONTS: Record<FontFamily, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
  courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
};

function standardFont({ font, bold, italic }: PageNumberOptions): StandardFonts {
  return FONTS[font][(bold ? 1 : 0) + (italic ? 2 : 0)];
}

/** The 14 standard fonts only encode WinAnsi; fold what people paste, drop the rest. */
function toWinAnsi(text: string): string {
  const substitutions: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "…": "..." };
  return text
    .replace(/[‘’“”–—…]/g, (char) => substitutions[char])
    .replace(/[^ -~ -ÿ]/g, "")
    .trim();
}

function hexToRgb(hex: string): ReturnType<typeof rgb> {
  const value = Number.parseInt(hex.slice(1), 16);
  return rgb(((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255);
}
