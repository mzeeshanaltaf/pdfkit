/**
 * Self-check: starts the built server over stdio, calls every tool as an MCP client would, and
 * exits non-zero on the first failure.
 *
 *   npm run build && npm run smoke
 *
 * The seven server-side tools hit the real PDFKit API (PDFKIT_API_URL / PDFKIT_SITE_URL, the
 * production deployment by default), about a dozen jobs — well inside the per-IP rate limit.
 * Set SMOKE_LOCAL_ONLY=1 to skip them. Inputs are the repo's committed fixtures, copied into a
 * fresh temporary folder that the server is started in, so that folder is its only allowed root.
 */
import { strict as assert } from "node:assert";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.resolve(here, "../../frontend/test-fixtures");
const work = mkdtempSync(path.join(tmpdir(), "pdfkit-mcp-smoke-"));
const outside = mkdtempSync(path.join(tmpdir(), "pdfkit-mcp-outside-"));
for (const name of ["sample-text.pdf", "sample-scanned.pdf", "sample-protected.pdf"]) copyFileSync(path.join(fixtures, name), path.join(work, name));
copyFileSync(path.join(fixtures, "sample-text.pdf"), path.join(outside, "elsewhere.pdf"));
writeFileSync(path.join(work, "secrets.env"), "API_KEY=do-not-upload\n");

const env: Record<string, string> = { ...getDefaultEnvironment() };
for (const key of ["PDFKIT_API_URL", "PDFKIT_SITE_URL"]) if (process.env[key]) env[key] = process.env[key]!;

const client = new Client({ name: "pdfkit-smoke", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: "node", args: [path.resolve(here, "../dist/index.js")], cwd: work, env }));

type Out = { summary: string; outputs: { path: string; bytes: number }[]; processed_on: string };

async function call(name: string, args: Record<string, unknown>, onprogress?: (p: { progress: number }) => void) {
  const res = await client.callTool({ name, arguments: args }, onprogress ? { onprogress, timeout: 600_000 } : { timeout: 600_000 });
  return res as { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: unknown };
}
async function ok(name: string, args: Record<string, unknown>, onprogress?: (p: { progress: number }) => void): Promise<Out & Record<string, unknown>> {
  const res = await call(name, args, onprogress);
  assert.ok(!res.isError, `${name} failed: ${res.content.map((c) => c.text).join(" ")}`);
  const data = res.structuredContent as Out & Record<string, unknown>;
  for (const output of data.outputs ?? []) assert.ok(existsSync(output.path) && statSync(output.path).size === output.bytes, `${name}: ${output.path} missing or wrong size`);
  console.error(`  ✓ ${name}: ${data.summary ?? JSON.stringify(data).slice(0, 100)}`);
  return data;
}
async function fails(name: string, args: Record<string, unknown>, pattern: RegExp) {
  const res = await call(name, args);
  const text = res.content.map((c) => c.text).join(" ");
  assert.equal(res.isError, true, `${name} should have failed, got: ${text}`);
  assert.match(text, pattern, `${name} failed with an unexpected message: ${text}`);
  console.error(`  ✓ ${name} refused: ${text.slice(0, 110)}`);
}

try {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 15, `expected 15 tools, got ${tools.map((t) => t.name).join(", ")}`);
  for (const tool of tools) assert.ok(tool.description && tool.annotations, `${tool.name} lacks a description or annotations`);
  console.error(`listed ${tools.length} tools`);

  console.error("local tools");
  const info = (await ok("pdfkit_info", { file: "sample-text.pdf" })) as unknown as { pages: number; needs_ocr: boolean };
  assert.equal(info.pages, 5);
  assert.equal(info.needs_ocr, false);
  const scan = (await ok("pdfkit_info", { file: "sample-scanned.pdf" })) as unknown as { needs_ocr: boolean };
  assert.equal(scan.needs_ocr, true);

  const merged = await ok("pdfkit_merge", { files: ["sample-text.pdf", "sample-scanned.pdf"] });
  const mergedInfo = (await ok("pdfkit_info", { file: merged.outputs[0].path })) as unknown as { pages: number };
  assert.equal(mergedInfo.pages, 7);

  assert.equal((await ok("pdfkit_split", { file: "sample-text.pdf", mode: "ranges", ranges: "1-2,3-end" })).outputs.length, 2);
  assert.equal((await ok("pdfkit_split", { file: "sample-text.pdf", mode: "every", every: 1, output_dir: "pages" })).outputs.length, 5);
  const extracted = await ok("pdfkit_split", { file: "sample-text.pdf", mode: "pages", pages: "1,3", merge: true });
  assert.equal(((await ok("pdfkit_info", { file: extracted.outputs[0].path })) as unknown as { pages: number }).pages, 2);
  await fails("pdfkit_split", { file: "sample-text.pdf", mode: "pages", pages: "9" }, /has 5 pages/);

  await ok("pdfkit_rotate", { files: ["sample-text.pdf"], angle: 90, pages: "2" });
  const organized = await ok("pdfkit_organize", {
    files: ["sample-text.pdf", "sample-scanned.pdf"],
    pages: [{ file: 2, page: 1 }, { page: 3, rotate: 180 }, { blank: true }, { page: 1 }],
  });
  assert.equal(((await ok("pdfkit_info", { file: organized.outputs[0].path })) as unknown as { pages: number }).pages, 4);
  await ok("pdfkit_add_page_numbers", { files: ["sample-text.pdf"], template: "Page {n} of {N}", horizontal: "right", facing: true });
  let jpgProgress = 0;
  const jpgs = await ok("pdfkit_pdf_to_jpg", { files: ["sample-text.pdf"], pages: "1-2" }, () => (jpgProgress += 1));
  assert.equal(jpgs.outputs.length, 2);
  assert.ok(jpgProgress > 0, "pdf_to_jpg sent no progress notifications");

  console.error("safety");
  await fails("pdfkit_info", { file: path.join(outside, "elsewhere.pdf") }, /outside the folders/);
  await fails("pdfkit_info", { file: "secrets.env" }, /not a PDF/);
  await fails("pdfkit_merge", { files: ["sample-text.pdf", "sample-text.pdf"], output_path: path.join(outside, "x.pdf") }, /outside the folders/);
  await fails("pdfkit_info", { file: "../" + path.basename(outside) + "/elsewhere.pdf" }, /outside the folders/);
  await fails("pdfkit_merge", { files: ["sample-text.pdf"] }, /Input validation|too_small|at least/i);
  await fails("pdfkit_rotate", { files: ["sample-protected.pdf"], angle: 90 }, /password protected/);
  // No overwrite: a second identical run gets a new name, and the first file is untouched.
  const again = await ok("pdfkit_rotate", { files: ["sample-text.pdf"], angle: 90, pages: "2" });
  assert.match(path.basename(again.outputs[0].path), /\(2\)\.pdf$/);
  const replaced = await ok("pdfkit_rotate", { files: ["sample-text.pdf"], angle: 180, overwrite: true });
  assert.equal(path.basename(replaced.outputs[0].path), "sample-text-rotated.pdf");

  if (process.env.SMOKE_LOCAL_ONLY) {
    console.error("server-side tools skipped (SMOKE_LOCAL_ONLY)");
  } else {
    console.error("server-side tools (live API)");
    const languages = (await ok("pdfkit_list_ocr_languages", {})) as unknown as { languages: { code: string }[] };
    assert.ok(languages.languages.some((l) => l.code === "eng"));

    const compressed = await ok("pdfkit_compress", { files: ["sample-text.pdf", "sample-scanned.pdf"], level: "recommended", output_dir: "compressed" });
    assert.equal(compressed.outputs.length, 2);

    const md = await ok("pdfkit_pdf_to_markdown", { files: ["sample-text.pdf"], include_content: true });
    assert.ok(typeof md.markdown === "string" && (md.markdown as string).length > 100, "markdown content missing");

    let ocrProgress = 0;
    await ok("pdfkit_ocr", { files: ["sample-scanned.pdf"], languages: ["eng"] }, () => (ocrProgress += 1));
    console.error(`    (${ocrProgress} progress notifications during OCR)`);

    await ok("pdfkit_pdf_to_word", { files: ["sample-text.pdf"] });

    const protectedOut = await ok("pdfkit_protect", { files: ["sample-text.pdf"], password: "s3cret-pass" });
    assert.ok(!JSON.stringify(protectedOut).includes("s3cret-pass"), "password leaked into the result");
    await fails("pdfkit_unlock", { files: [protectedOut.outputs[0].path] }, /password/i);
    await fails("pdfkit_unlock", { files: [protectedOut.outputs[0].path], password: "wrong" }, /did not open/);
    await ok("pdfkit_unlock", { files: ["sample-protected.pdf"], password: "hunter2" });

    const images = await ok("pdfkit_extract_images", { files: ["sample-scanned.pdf"] });
    assert.ok(images.outputs.length >= 1 && images.outputs[0].path.includes("sample-scanned-images"));
  }

  console.error("\nSmoke test passed");
} finally {
  await client.close();
  mkdirSync(work, { recursive: true });
  rmSync(work, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
}
