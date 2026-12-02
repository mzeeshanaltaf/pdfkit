/**
 * The server-side half: PDFKit's FastAPI service, reached exactly the way the website's own
 * browser code reaches it.
 *
 * Authentication is the site's anonymous short-lived token (`POST /api/token`). It is a cost
 * gate against scripted abuse, not an identity — PDFKit has no accounts — and the same per-IP
 * rate limits apply here as in a browser. Nothing is stored server-side: each request's files
 * are deleted once the response has been sent.
 */
import { randomBytes } from "node:crypto";

import { unzipSync } from "fflate";

import { API_URL, REQUEST_TIMEOUT_MS, SERVER_NAME, SITE_URL, VERSION } from "./config.js";
import type { InputPdf } from "./paths.js";
import { safeName } from "./paths.js";

const USER_AGENT = `${SERVER_NAME}/${VERSION} (+${SITE_URL}/mcp)`;

/** A server-side failure, with the backend's machine-readable `detail` kept on `code`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Backend `detail` codes, rewritten for the reader that matters here: an agent deciding what
 * to do next. Anything not listed is already a sentence (`"x.pdf is over the 50 MB limit."`)
 * and is passed through.
 */
const MESSAGES: Record<string, string> = {
  password_required:
    "This PDF is password protected. Ask the user for its password, then pass it as `password` to pdfkit_unlock (and use the unlocked copy).",
  wrong_password: "The password did not open this PDF. Ask the user for the correct password.",
  no_images_found: "There are no embedded images in this PDF. To get pictures of the pages, use pdfkit_pdf_to_jpg instead.",
  password_missing: "A password is required for this tool.",
  password_invalid: "A PDF password cannot contain a line break.",
  server_busy: "The PDFKit server is busy with other documents. Wait about 30 seconds and try again.",
  processing_timed_out:
    "This file took too long to process on the server and was stopped. Try fewer files per call, or fewer pages.",
  ocr_unavailable: "OCR is not available on the PDFKit server right now. Try again later.",
  needs_ocr: "This PDF is a scan with no text layer. Call again with ocr=\"auto\".",
  document_unreadable: "This PDF could not be read well enough to convert.",
  document_too_complex: "This PDF is too large or complex to convert. Try splitting it with pdfkit_split first.",
  rate_limited:
    "PDFKit's rate limit was reached (it allows about 20 jobs a minute and 120 an hour per IP address). Wait a minute and try again.",
  too_many_files: "Too many files in one call: send at most 10.",
  no_files: "No files were sent.",
};

const AUTH_CODES = new Set(["auth_required", "auth_expired", "auth_invalid"]);

async function errorFromResponse(response: Response): Promise<ApiError> {
  let detail = "";
  try {
    const parsed = (await response.json()) as { detail?: unknown } | null;
    detail = typeof parsed?.detail === "string" ? parsed.detail : "";
  } catch {
    // A proxy's HTML error page carries nothing useful.
  }
  const known = MESSAGES[detail];
  if (known) return new ApiError(response.status, detail, known);
  if (response.status === 429) return new ApiError(429, "rate_limited", MESSAGES.rate_limited);
  if (response.status >= 500 || !detail) {
    return new ApiError(
      response.status,
      detail || `http_${response.status}`,
      `The PDFKit server could not process this file (HTTP ${response.status}). Try again; if it keeps failing, the file may be damaged.`,
    );
  }
  return new ApiError(response.status, detail, detail);
}

function networkError(error: unknown): Error {
  if (error instanceof DOMException && error.name === "TimeoutError") {
    return new Error(`The PDFKit server did not finish within ${REQUEST_TIMEOUT_MS / 60000} minutes. Try fewer files per call.`);
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return new Error("Cancelled.");
  }
  return new Error(`Could not reach the PDFKit server at ${API_URL}. Check the network connection and try again.`);
}

// --- token -----------------------------------------------------------------------------

let cached: { token: string; expiresAt: number } | null = null;

/** A token with at least 20 seconds left. The backend only checks it at request start. */
async function token(signal: AbortSignal, fresh = false): Promise<string> {
  if (!fresh && cached && cached.expiresAt - Date.now() > 20_000) return cached.token;

  let response: Response;
  try {
    response = await fetch(`${SITE_URL}/api/token`, {
      method: "POST",
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
  } catch (error) {
    throw networkError(error);
  }
  if (response.status === 429) throw new ApiError(429, "rate_limited", MESSAGES.rate_limited);
  if (!response.ok) {
    throw new ApiError(response.status, "token_unavailable", `Could not get an access token from ${SITE_URL} (HTTP ${response.status}). Try again shortly.`);
  }
  const body = (await response.json()) as { token?: unknown; expiresAt?: unknown };
  if (typeof body.token !== "string" || typeof body.expiresAt !== "number") {
    throw new ApiError(502, "token_unavailable", `${SITE_URL}/api/token returned an unexpected response.`);
  }
  cached = { token: body.token, expiresAt: body.expiresAt };
  return body.token;
}

// --- progress ----------------------------------------------------------------------------

export type ProgressReporter = (percent: number, message?: string) => void;

interface ProgressState {
  phase?: string;
  step?: string;
  percent?: number;
  file?: { index?: number; total?: number; name?: string };
}

/**
 * Follows the job's server-sent progress stream and hands each update to `report`.
 *
 * Strictly best-effort, like everything about progress in PDFKit: a stream that cannot be
 * opened, or dies halfway, changes nothing about the job itself.
 */
async function followProgress(jobId: string, auth: string, report: ProgressReporter, signal: AbortSignal): Promise<void> {
  try {
    const response = await fetch(`${API_URL}/progress/${jobId}`, {
      headers: { Authorization: `Bearer ${auth}`, "User-Agent": USER_AGENT, Accept: "text/event-stream" },
      signal,
    });
    if (!response.ok || !response.body) return;

    const decoder = new TextDecoder();
    let buffer = "";
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        boundary = buffer.indexOf("\n\n");

        let event = "message";
        let data = "";
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (event === "end") return;
        if (event !== "state" || !data) continue;

        const state = JSON.parse(data) as ProgressState;
        if (typeof state.percent !== "number") continue;
        const file = state.file?.total && state.file.total > 1 ? ` (file ${state.file.index}/${state.file.total})` : "";
        report(Math.max(0, Math.min(100, state.percent)), `${state.step ?? state.phase ?? "Working"}${file}`);
      }
    }
  } catch {
    // Aborted when the job finished, or the stream dropped: either way, nothing to do.
  }
}

// --- the request ---------------------------------------------------------------------------

export interface ResultFile {
  name: string;
  data: Uint8Array;
}

export interface ApiResult {
  files: ResultFile[];
  /** `server` or `sandbox`, from `X-Processed-On`. */
  processedOn?: string;
}

export interface CallOptions {
  signal: AbortSignal;
  onProgress?: ProgressReporter;
}

const FILENAME_STAR = /filename\*=(?:utf-8|UTF-8)''([^;]+)/;
const FILENAME_PLAIN = /filename="?([^";]+)"?/;

function dispositionName(header: string | null): string | null {
  if (!header) return null;
  const encoded = FILENAME_STAR.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1]);
    } catch {
      // Fall through to the plain form.
    }
  }
  return FILENAME_PLAIN.exec(header)?.[1]?.trim() ?? null;
}

async function send(
  endpoint: string,
  inputs: InputPdf[],
  fields: Record<string, string>,
  { signal, onProgress }: CallOptions,
  freshToken: boolean,
): Promise<Response> {
  const auth = await token(signal, freshToken);
  const jobId = randomBytes(16).toString("hex");

  const watcher = new AbortController();
  // Opened before the POST, like the website does, so a fast job's start cannot be missed.
  const progress = onProgress
    ? followProgress(jobId, auth, onProgress, AbortSignal.any([signal, watcher.signal]))
    : Promise.resolve();

  const form = new FormData();
  // Only the bare file name leaves this machine — never the directory it sits in.
  for (const input of inputs) form.append("files", new Blob([input.bytes], { type: "application/pdf" }), input.name);
  for (const [name, value] of Object.entries(fields)) form.append(name, value);

  try {
    return await fetch(`${API_URL}${endpoint}`, {
      method: "POST",
      body: form,
      headers: { Authorization: `Bearer ${auth}`, "X-Job-Id": jobId, "User-Agent": USER_AGENT },
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  } catch (error) {
    throw networkError(error);
  } finally {
    // The response headers mean the server's work is done; the stream has nothing left to say.
    watcher.abort();
  }
}

/**
 * Posts a batch to one backend endpoint and returns its output file(s).
 *
 * One input comes back as itself and several come back zipped; either way the caller gets a
 * flat list of named files. An auth failure is retried once with a fresh token — reaching
 * the caller means the retry failed too.
 */
export async function runRemote(
  endpoint: string,
  inputs: InputPdf[],
  fields: Record<string, string>,
  options: CallOptions,
): Promise<ApiResult> {
  let response = await send(endpoint, inputs, fields, options, false);
  if (response.status === 401) {
    const error = await errorFromResponse(response);
    if (!AUTH_CODES.has(error.code)) throw error;
    response = await send(endpoint, inputs, fields, options, true);
  }
  if (!response.ok) {
    const error = await errorFromResponse(response);
    if (AUTH_CODES.has(error.code)) {
      throw new ApiError(401, error.code, "The PDFKit server rejected the access token twice. Its token service may be misconfigured; try again later.");
    }
    throw error;
  }

  let body: Uint8Array;
  try {
    body = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw networkError(error);
  }
  // A long job's response has been seen arriving truncated-but-2xx through the proxy, so the
  // bytes are checked against what the server declared. Only for an unencoded body, though:
  // the proxy gzips text (Markdown), and then Content-Length is the *compressed* size while
  // fetch hands back the decompressed bytes.
  const declared = Number(response.headers.get("Content-Length"));
  const encoded = (response.headers.get("Content-Encoding") ?? "identity") !== "identity";
  if (!encoded && Number.isFinite(declared) && declared > 0 && body.byteLength !== declared) {
    throw new Error("The download from the PDFKit server was cut off partway through. Try again.");
  }

  const processedOn = response.headers.get("X-Processed-On") ?? undefined;
  const contentType = response.headers.get("Content-Type") ?? "";

  if (contentType.startsWith("application/zip")) {
    const entries = unzipSync(body);
    const files = Object.entries(entries)
      .filter(([name]) => !name.endsWith("/"))
      .map(([name, data]) => ({ name: safeName(name, "output"), data }));
    return { files, processedOn };
  }

  const name = safeName(dispositionName(response.headers.get("Content-Disposition")) ?? "output", "output");
  return { files: [{ name, data: body }], processedOn };
}

/** `GET /ocr/languages` — open, no token. */
export async function ocrLanguages(signal: AbortSignal): Promise<{ code: string; name: string }[]> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}/ocr/languages`, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
  } catch (error) {
    throw networkError(error);
  }
  if (!response.ok) throw await errorFromResponse(response);
  return (await response.json()) as { code: string; name: string }[];
}
