/**
 * Runtime configuration, read once from the environment at startup.
 *
 * Every value has a default that points at the public PDFKit deployment, so the ordinary
 * install is one config line with no environment at all. The variables exist for two
 * people: someone self-hosting PDFKit (`PDFKIT_API_URL`, `PDFKIT_SITE_URL`), and someone
 * who wants the server to reach files outside the directory their agent was started in
 * (`PDFKIT_ALLOWED_DIRS`).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
) as { name: string; version: string };

export const SERVER_NAME = pkg.name;
export const VERSION = pkg.version;
export const APP_NAME = "PDFKit";

/**
 * Files only ever travel over TLS. Plain http is accepted for loopback alone, which is what a
 * local `docker compose up` of PDFKit serves on — anything else would put a document (and,
 * for Protect/Unlock, its password) on the wire in the clear.
 */
function secureUrl(name: string, raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} is not a valid URL: ${raw}`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error(`${name} must use https (plain http is allowed for localhost only).`);
  }
  return url.toString().replace(/\/+$/, "");
}

/** The FastAPI service that runs the server-side tools. */
export const API_URL = secureUrl(
  "PDFKIT_API_URL",
  process.env.PDFKIT_API_URL ?? "https://api.pdfkit.zeeshanai.cloud",
);

/** The website, which mints the short-lived API tokens at `/api/token`. */
export const SITE_URL = secureUrl(
  "PDFKIT_SITE_URL",
  process.env.PDFKIT_SITE_URL ?? "https://pdfkit.zeeshanai.cloud",
);

/** Mirrors the backend's own caps, so an oversized batch fails here before any upload. */
export const MAX_UPLOAD_MB = 50;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
export const MAX_FILES_PER_REQUEST = 10;
export const MAX_BATCH_MB = 150;
export const MAX_BATCH_BYTES = MAX_BATCH_MB * 1024 * 1024;

/**
 * Local tools have no server cap, but pdf-lib holds the whole document in memory (twice, while
 * it saves), so an unbounded input is an easy way to take down the agent's host process.
 */
export const MAX_LOCAL_MB = Number(process.env.PDFKIT_MAX_LOCAL_MB ?? 200);
export const MAX_LOCAL_BYTES = MAX_LOCAL_MB * 1024 * 1024;

/**
 * Upper bound on one server-side request, upload and download included. OCR on a ten-file
 * batch of scans is the slow case; the server enforces its own per-file ceilings well inside
 * this, so hitting it means the connection is stuck, not that the work is slow.
 */
export const REQUEST_TIMEOUT_MS = Number(process.env.PDFKIT_TIMEOUT_SECONDS ?? 1800) * 1000;

/**
 * The directories tools may read from and write to. Defaults to the working directory the
 * client started the server in — for a coding agent, the project — and is extended with
 * `PDFKIT_ALLOWED_DIRS` (separated by the platform's path delimiter: `;` on Windows, `:`
 * elsewhere).
 *
 * This is the main defence against prompt injection: a document the agent has read cannot
 * talk it into uploading a PDF from somewhere the user never pointed it at.
 */
export function configuredRoots(): string[] {
  const extra = (process.env.PDFKIT_ALLOWED_DIRS ?? "")
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => path.resolve(entry));

  const roots = [process.cwd(), ...extra];
  // A client that launches its servers from `/`, `C:\` or the home folder (Claude Desktop and
  // some IDEs do) would otherwise grant every PDF on the machine by accident. Explicit entries
  // are taken at their word; the implicit default is not.
  return roots.filter((root, index) => index > 0 || !isTooBroad(root));
}

function isTooBroad(candidate: string): boolean {
  const resolved = path.resolve(candidate);
  const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  return path.dirname(resolved) === resolved || same(resolved, path.resolve(homedir()));
}
