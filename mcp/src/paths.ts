/**
 * Every filesystem touch the tools make goes through this file.
 *
 * Three rules, each one a guard against a tool being talked into something the user did not
 * ask for:
 *
 * 1. **Reads and writes stay inside the allowed roots** (`config.configuredRoots`), checked on
 *    the *real* path, so a symlink inside the project cannot point a tool at `~/.ssh`.
 * 2. **Only PDFs are read.** An input must carry the `%PDF-` signature, so even a path inside
 *    the roots cannot be used to ship a `.env` or a key file to the server.
 * 3. **Nothing is overwritten unless asked.** Outputs get a free name (`report-compressed (2).pdf`)
 *    by default, are written with `O_EXCL`, and never follow a symlink at the target.
 */
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { configuredRoots } from "./config.js";

const PDF_MAGIC = Buffer.from("%PDF-", "latin1");
/** Real-world PDFs often carry junk before the header; every reader tolerates 1 KB of it. */
const MAGIC_WINDOW = 1024;

const caseInsensitive = process.platform === "win32" || process.platform === "darwin";

let rootsCache: Promise<string[]> | null = null;

/** The allowed roots, resolved through symlinks once. Missing directories are dropped. */
export function allowedRoots(): Promise<string[]> {
  rootsCache ??= (async () => {
    const resolved: string[] = [];
    for (const root of configuredRoots()) {
      try {
        resolved.push(await fs.realpath(root));
      } catch {
        console.error(`[pdfkit] ignoring allowed directory that does not exist: ${root}`);
      }
    }
    return resolved;
  })();
  return rootsCache;
}

function isInside(root: string, candidate: string): boolean {
  const a = caseInsensitive ? root.toLowerCase() : root;
  const b = caseInsensitive ? candidate.toLowerCase() : candidate;
  const relative = path.relative(a, b);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function assertAllowed(realPath: string, shown: string): Promise<void> {
  const roots = await allowedRoots();
  if (roots.length === 0) {
    throw new Error(
      "No folder is allowed yet: this server was started from the filesystem root or your home folder, which are never allowed implicitly. Set "
        + "PDFKIT_ALLOWED_DIRS in the MCP server's configuration to the folder(s) holding your PDFs.",
    );
  }
  if (!roots.some((root) => isInside(root, realPath))) {
    throw new Error(
      `${shown} is outside the folders this server may access (${roots.join(", ")}). Move the `
        + "file into one of them, or add its folder to PDFKIT_ALLOWED_DIRS in the MCP server's "
        + "configuration.",
    );
  }
}

/** Relative paths are taken against the first root — the agent's working directory. */
async function absolute(input: string): Promise<string> {
  const roots = await allowedRoots();
  return path.resolve(roots[0] ?? process.cwd(), input);
}

export interface InputPdf {
  /** Real, absolute path. */
  path: string;
  /** Just the file name, which is all that is ever sent to the server. */
  name: string;
  size: number;
  bytes: Uint8Array<ArrayBuffer>;
}

/**
 * Resolves, checks and reads one input PDF.
 *
 * `maxBytes` is checked against `stat` before anything is read, so an oversized file costs
 * nothing.
 */
export async function readInputPdf(input: string, maxBytes: number, limitLabel: string): Promise<InputPdf> {
  const requested = await absolute(input);
  let real: string;
  try {
    real = await fs.realpath(requested);
  } catch {
    throw new Error(`File not found: ${input}. Check the path; relative paths are resolved from ${path.dirname(requested)}.`);
  }
  await assertAllowed(real, input);

  const stat = await fs.stat(real);
  if (!stat.isFile()) throw new Error(`${input} is not a file.`);
  if (stat.size === 0) throw new Error(`${input} is empty.`);
  if (stat.size > maxBytes) {
    throw new Error(`${path.basename(real)} is ${formatBytes(stat.size)}, over the ${limitLabel} limit.`);
  }

  const bytes = new Uint8Array(await fs.readFile(real));
  const head = Buffer.from(bytes.subarray(0, MAGIC_WINDOW));
  if (!head.includes(PDF_MAGIC)) {
    throw new Error(`${path.basename(real)} is not a PDF file (no %PDF- header). These tools only read PDFs.`);
  }

  return { path: real, name: path.basename(real), size: stat.size, bytes };
}

/**
 * Resolves an output directory, creating it if needed.
 *
 * The check runs on the nearest ancestor that already exists, resolved through symlinks —
 * the only part of a not-yet-created path that can point anywhere surprising.
 */
export async function resolveOutputDir(requested: string): Promise<string> {
  const target = await absolute(requested);
  let existing = target;
  const missing: string[] = [];
  for (;;) {
    try {
      existing = await fs.realpath(existing);
      break;
    } catch {
      const parent = path.dirname(existing);
      if (parent === existing) throw new Error(`Cannot create ${requested}.`);
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
  await assertAllowed(existing, requested);
  const stat = await fs.stat(existing);
  if (!stat.isDirectory()) throw new Error(`${requested} is not a directory.`);

  const final = path.join(existing, ...missing);
  if (missing.length > 0) await fs.mkdir(final, { recursive: true });
  return final;
}

/** The directory an output goes in: the one asked for, or the input's own. */
export async function outputDirFor(input: InputPdf, outputDir?: string): Promise<string> {
  return outputDir ? resolveOutputDir(outputDir) : path.dirname(input.path);
}

/**
 * Splits a requested output *file* path into its checked directory and a safe name, forcing
 * the expected extension so a tool cannot be asked to write `~/.bashrc`.
 */
export async function resolveOutputFile(requested: string, extension: string): Promise<{ dir: string; name: string }> {
  const target = await absolute(requested);
  const dir = await resolveOutputDir(path.dirname(target));
  let name = safeName(path.basename(target));
  if (!name.toLowerCase().endsWith(extension)) name += extension;
  return { dir, name };
}

const UNSAFE = /[\u0000-\u001f<>:"/\\|?*\u007f]+/g;

/**
 * A server- or tool-chosen name reduced to a plain basename. Zip entries and
 * Content-Disposition values come from the network, so `../../x` is treated as hostile
 * whatever the server's own sanitising already did.
 */
export function safeName(raw: string, fallback = "document.pdf"): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  const cleaned = base.replace(UNSAFE, "_").replace(/^[.\s]+/, "").trim().slice(0, 150);
  return cleaned || fallback;
}

export function stem(name: string): string {
  const ext = path.extname(name);
  return ext ? name.slice(0, -ext.length) : name;
}

export interface WrittenFile {
  path: string;
  bytes: number;
}

/**
 * Writes one output. Without `overwrite`, an existing name gets a ` (n)` suffix and the
 * write uses `O_EXCL`, so a race cannot clobber a file either. With it, the bytes go to a
 * temporary sibling first and are renamed over the target, so a failed write never leaves a
 * half-written file where the old one was — and a symlink at the target is refused rather
 * than followed.
 */
export async function writeOutput(
  dir: string,
  name: string,
  data: Uint8Array,
  overwrite: boolean,
): Promise<WrittenFile> {
  const clean = safeName(name);

  if (overwrite) {
    const target = path.join(dir, clean);
    const existing = await fs.lstat(target).catch(() => null);
    if (existing?.isSymbolicLink()) throw new Error(`Refusing to overwrite ${target}: it is a symbolic link.`);
    if (existing?.isDirectory()) throw new Error(`Refusing to overwrite ${target}: it is a directory.`);
    const temp = path.join(dir, `.${clean}.${randomBytes(4).toString("hex")}.tmp`);
    await fs.writeFile(temp, data, { flag: "wx" });
    await fs.rename(temp, target);
    return { path: target, bytes: data.byteLength };
  }

  const base = stem(clean);
  const ext = path.extname(clean);
  for (let attempt = 1; attempt < 1000; attempt += 1) {
    const candidate = path.join(dir, attempt === 1 ? clean : `${base} (${attempt})${ext}`);
    try {
      const handle = await fs.open(candidate, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
      try {
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
      return { path: candidate, bytes: data.byteLength };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error(`Could not find a free file name for ${clean} in ${dir}.`);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
