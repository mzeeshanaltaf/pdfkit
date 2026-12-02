/**
 * The tools that upload to PDFKit's API: Compress, OCR, Protect, Unlock, PDF → Word,
 * PDF → Markdown, extract images, plus the OCR language list.
 *
 * Every description says the file is uploaded, so an agent (and the user approving the call)
 * knows which tools leave the machine. The API keeps nothing: each request's files are deleted
 * once the response has been sent.
 */
import path from "node:path";

import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { ApiError, ocrLanguages, runRemote } from "../api.js";
import { MAX_BATCH_BYTES, MAX_BATCH_MB, MAX_FILES_PER_REQUEST, MAX_UPLOAD_BYTES, MAX_UPLOAD_MB, SITE_URL } from "../config.js";
import { formatBytes, outputDirFor, readInputPdf, resolveOutputDir, stem, writeOutput, type InputPdf } from "../paths.js";
import {
  describeOutputs,
  filesInput,
  outputDirInput,
  overwriteInput,
  progressReporter,
  REMOTE_ANNOTATIONS,
  result,
  ResultSchema,
  type Output,
} from "./common.js";

const UPLOAD_NOTE = `Uploads the file(s) to the PDFKit server (${SITE_URL}); nothing is kept there after the response.`;

const languagesInput = z
  .array(z.string().regex(/^[a-z_]{3,8}$/))
  .max(3)
  .optional()
  .describe("Tesseract language codes, most likely first, at most 3 (e.g. ['eng'], ['deu','eng']). Defaults to English. pdfkit_list_ocr_languages lists what is installed.");

async function readBatch(files: string[]): Promise<InputPdf[]> {
  const inputs: InputPdf[] = [];
  let total = 0;
  for (const file of files) {
    const input = await readInputPdf(file, MAX_UPLOAD_BYTES, `${MAX_UPLOAD_MB} MB upload`);
    total += input.size;
    if (total > MAX_BATCH_BYTES) {
      throw new Error(`These files add up to more than the ${MAX_BATCH_MB} MB per-call limit. Send them in smaller groups.`);
    }
    inputs.push(input);
  }
  return inputs;
}

/**
 * One batch through one endpoint, outputs written to disk.
 *
 * The API returns outputs in input order (one file per input, zipped when there are several),
 * so when the counts match each output goes next to its own input; otherwise everything goes
 * to the first input's folder.
 */
async function runBatch(
  endpoint: string,
  inputs: InputPdf[],
  fields: Record<string, string>,
  outputDir: string | undefined,
  overwrite: boolean,
  ctx: ServerContext,
): Promise<{ outputs: Output[]; processedOn?: string }> {
  const response = await runRemote(endpoint, inputs, fields, { signal: ctx.mcpReq.signal, onProgress: progressReporter(ctx) });
  const paired = response.files.length === inputs.length;
  const outputs: Output[] = [];
  for (const [index, file] of response.files.entries()) {
    const source = paired ? inputs[index] : inputs[0];
    const dir = await outputDirFor(source, outputDir);
    const written = await writeOutput(dir, file.name, file.data, overwrite);
    outputs.push(paired ? { ...written, source: source.path } : written);
  }
  return { outputs, processedOn: response.processedOn };
}

export function registerRemoteTools(server: McpServer): void {
  server.registerTool(
    "pdfkit_compress",
    {
      title: "Compress PDF",
      description: `Make PDFs smaller with Ghostscript, writing '<name>-compressed.pdf' next to each input.

level: 'recommended' (good quality, the default), 'extreme' (smallest, visibly softer images), 'less' (near-original quality).
Returns each output's path and size; compare with the input size to report the saving. ${UPLOAD_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_FILES_PER_REQUEST),
        level: z.enum(["recommended", "extreme", "less"]).default("recommended").describe("Compression strength"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Compress PDF", ...REMOTE_ANNOTATIONS },
    },
    async ({ files, level, output_dir, overwrite }, ctx) => {
      const inputs = await readBatch(files);
      const { outputs, processedOn } = await runBatch("/compress", inputs, { level }, output_dir, overwrite, ctx);
      const before = inputs.reduce((sum, input) => sum + input.size, 0);
      const after = outputs.reduce((sum, output) => sum + output.bytes, 0);
      const change = before > 0 ? Math.round((1 - after / before) * 100) : 0;
      const verdict = change > 0 ? `${change}% smaller` : "no smaller: the PDF was already well compressed";
      return result(`Compressed ${formatBytes(before)} → ${formatBytes(after)} (${verdict}). Wrote ${describeOutputs(outputs)}.`, outputs, processedOn);
    },
  );

  server.registerTool(
    "pdfkit_ocr",
    {
      title: "OCR PDF",
      description: `Add a searchable, selectable text layer to scanned PDFs with OCRmyPDF, writing '<name>-ocr.pdf'. Pages that already have text are left alone.

Use pdfkit_info first if unsure whether a PDF is a scan. To get the text itself rather than a searchable PDF, use pdfkit_pdf_to_markdown (it runs OCR when needed). Large scans can take several minutes. ${UPLOAD_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_FILES_PER_REQUEST),
        languages: languagesInput,
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "OCR PDF", ...REMOTE_ANNOTATIONS },
    },
    async ({ files, languages, output_dir, overwrite }, ctx) => {
      const inputs = await readBatch(files);
      const fields: Record<string, string> = languages?.length ? { languages: languages.join(",") } : {};
      const { outputs, processedOn } = await runBatch("/ocr", inputs, fields, output_dir, overwrite, ctx);
      return result(`Added a text layer. Wrote ${describeOutputs(outputs)}.`, outputs, processedOn);
    },
  );

  server.registerTool(
    "pdfkit_protect",
    {
      title: "Protect PDF",
      description: `Encrypt PDFs with a password (AES-256), writing '<name>-protected.pdf'. The original is not changed.

Only use a password the user gave you. It is sent to the server over HTTPS for this request only, never logged, and never included in this tool's result. ${UPLOAD_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_FILES_PER_REQUEST),
        password: z.string().min(1).max(512).regex(/^[^\r\n\0]*$/, "A PDF password cannot contain a line break.").describe("The password to open the PDF with"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Protect PDF", ...REMOTE_ANNOTATIONS },
    },
    async ({ files, password, output_dir, overwrite }, ctx) => {
      const inputs = await readBatch(files);
      const { outputs, processedOn } = await runBatch("/protect", inputs, { password }, output_dir, overwrite, ctx);
      return result(`Encrypted with AES-256. Wrote ${describeOutputs(outputs)}.`, outputs, processedOn);
    },
  );

  server.registerTool(
    "pdfkit_unlock",
    {
      title: "Unlock PDF",
      description: `Remove the password and restrictions from PDFs, writing '<name>-unlocked.pdf'.

Try without a password first: files with only an owner password (no printing/copying) unlock without one. If the result says a password is required, ask the user for it. The password is never included in this tool's result. ${UPLOAD_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_FILES_PER_REQUEST),
        password: z.string().max(512).regex(/^[^\r\n\0]*$/, "A PDF password cannot contain a line break.").optional().describe("The password that opens the PDF, if it has one"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Unlock PDF", ...REMOTE_ANNOTATIONS },
    },
    async ({ files, password, output_dir, overwrite }, ctx) => {
      const inputs = await readBatch(files);
      const fields: Record<string, string> = password ? { password } : {};
      const { outputs, processedOn } = await runBatch("/unlock", inputs, fields, output_dir, overwrite, ctx);
      return result(`Removed the password. Wrote ${describeOutputs(outputs)}.`, outputs, processedOn);
    },
  );

  server.registerTool(
    "pdfkit_pdf_to_word",
    {
      title: "PDF to Word",
      description: `Convert PDFs to editable Word documents (.docx) with pdf2docx, keeping layout, tables and images where possible.

ocr: 'off' (default, right for PDFs with real text) or 'auto' (read scanned pages first; slower). ${UPLOAD_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_FILES_PER_REQUEST),
        ocr: z.enum(["off", "auto"]).default("off").describe("'auto' runs OCR on pages without text"),
        languages: languagesInput,
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "PDF to Word", ...REMOTE_ANNOTATIONS },
    },
    async ({ files, ocr, languages, output_dir, overwrite }, ctx) => {
      const inputs = await readBatch(files);
      const fields: Record<string, string> = { ocr };
      if (languages?.length) fields.languages = languages.join(",");
      const { outputs, processedOn } = await runBatch("/convert/word", inputs, fields, output_dir, overwrite, ctx);
      return result(`Converted to Word. Wrote ${describeOutputs(outputs)}.`, outputs, processedOn);
    },
  );

  const MARKDOWN_LIMIT = 25_000;
  server.registerTool(
    "pdfkit_pdf_to_markdown",
    {
      title: "PDF to Markdown",
      description: `Convert PDFs to Markdown (headings, lists, tables) and write '<name>.md' next to each input. The best way to read a PDF's content.

ocr: 'auto' (default) reads scanned pages with OCR; 'off' skips it and fails on scans.
include_content: also return the Markdown in this result (up to ${MARKDOWN_LIMIT.toLocaleString("en")} characters, then truncated); otherwise read the written .md file. ${UPLOAD_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_FILES_PER_REQUEST),
        ocr: z.enum(["auto", "off"]).default("auto").describe("'auto' runs OCR on pages without text"),
        languages: languagesInput,
        include_content: z.boolean().default(false).describe("Return the Markdown text in the result as well as writing it"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema.extend({
        markdown: z.string().optional().describe("The converted text, when include_content was set"),
        truncated: z.boolean().optional(),
      }),
      annotations: { title: "PDF to Markdown", ...REMOTE_ANNOTATIONS },
    },
    async ({ files, ocr, languages, include_content, output_dir, overwrite }, ctx) => {
      const inputs = await readBatch(files);
      const fields: Record<string, string> = { ocr };
      if (languages?.length) fields.languages = languages.join(",");
      const response = await runRemote("/convert/markdown", inputs, fields, { signal: ctx.mcpReq.signal, onProgress: progressReporter(ctx) });

      const paired = response.files.length === inputs.length;
      const outputs: Output[] = [];
      const texts: string[] = [];
      for (const [index, file] of response.files.entries()) {
        const source = paired ? inputs[index] : inputs[0];
        const written = await writeOutput(await outputDirFor(source, output_dir), file.name, file.data, overwrite);
        outputs.push(paired ? { ...written, source: source.path } : written);
        if (include_content) {
          const body = new TextDecoder().decode(file.data);
          texts.push(response.files.length > 1 ? `<!-- ${path.basename(written.path)} -->\n${body}` : body);
        }
      }

      const base = result(`Converted to Markdown. Wrote ${describeOutputs(outputs)}.`, outputs, response.processedOn);
      if (!include_content) return base;
      const joined = texts.join("\n\n");
      const truncated = joined.length > MARKDOWN_LIMIT;
      const markdown = truncated ? joined.slice(0, MARKDOWN_LIMIT) : joined;
      const data = { ...base.structuredContent, markdown, ...(truncated ? { truncated } : {}) };
      return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }], structuredContent: data };
    },
  );

  server.registerTool(
    "pdfkit_extract_images",
    {
      title: "Extract images from PDF",
      description: `Pull the embedded pictures (photos, figures, logos) out of PDFs as JPGs, into a '<name>-images' folder per input. Tiny images are skipped.

This extracts images inside the PDF. To get a picture of each whole page instead, use pdfkit_pdf_to_jpg, which also runs locally. ${UPLOAD_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_FILES_PER_REQUEST),
        quality: z.enum(["normal", "high"]).default("normal").describe("JPEG quality: 'normal' (80) or 'high' (92)"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Extract images from PDF", ...REMOTE_ANNOTATIONS },
    },
    async ({ files, quality, output_dir, overwrite }, ctx) => {
      const inputs = await readBatch(files);
      const outputs: Output[] = [];
      const empty: string[] = [];
      let processedOn: string | undefined;
      // One request per file: the API zips every file's images together, and this keeps each
      // set next to the PDF it came from.
      for (const input of inputs) {
        try {
          const response = await runRemote("/images/extract", [input], { quality }, { signal: ctx.mcpReq.signal, onProgress: progressReporter(ctx) });
          processedOn = response.processedOn;
          const dir = await resolveOutputDir(path.join(await outputDirFor(input, output_dir), `${stem(input.name)}-images`));
          for (const file of response.files) outputs.push({ ...(await writeOutput(dir, file.name, file.data, overwrite)), source: input.path });
        } catch (error) {
          if (error instanceof ApiError && error.code === "no_images_found") empty.push(input.name);
          else throw error;
        }
      }
      if (outputs.length === 0) throw new Error(`No embedded images were found in ${empty.join(", ")}. To get pictures of the pages, use pdfkit_pdf_to_jpg.`);
      const note = empty.length ? ` No images in: ${empty.join(", ")}.` : "";
      const folders = [...new Set(outputs.map((output) => path.dirname(output.path)))];
      return result(`Extracted ${outputs.length} image${outputs.length === 1 ? "" : "s"} into ${folders.join(", ")}.${note}`, outputs, processedOn);
    },
  );

  server.registerTool(
    "pdfkit_list_ocr_languages",
    {
      title: "List OCR languages",
      description: "List the OCR languages the PDFKit server has installed, as Tesseract codes and names. Pass the codes as `languages` to pdfkit_ocr, pdfkit_pdf_to_word or pdfkit_pdf_to_markdown.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ languages: z.array(z.object({ code: z.string(), name: z.string() })) }),
      annotations: { title: "List OCR languages", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (_args, ctx) => {
      const languages = (await ocrLanguages(ctx.mcpReq.signal)).map(({ code, name }) => ({ code, name }));
      const data = { languages };
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data };
    },
  );
}
