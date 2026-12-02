/**
 * The tools that run entirely on this machine — nothing is uploaded: Merge, Split, Rotate,
 * Organize, Page numbers, PDF → JPG, and Info. The same split the website makes between its
 * in-browser tools and its server-side ones.
 */
import path from "node:path";

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import { MAX_LOCAL_BYTES, MAX_LOCAL_MB } from "../config.js";
import {
  addPageNumbers,
  mergePdfs,
  organizePdf,
  pageCount,
  parsePages,
  planSplit,
  rotatePdf,
  splitPdf,
  validatePageNumberOptions,
  type PageNumberOptions,
} from "../local/pdf.js";
import { inspect, JPG_QUALITIES, openDocument, renderPage } from "../local/render.js";
import { outputDirFor, readInputPdf, resolveOutputDir, resolveOutputFile, stem, writeOutput, type InputPdf } from "../paths.js";
import { describeOutputs, filesInput, LOCAL_ANNOTATIONS, outputDirInput, overwriteInput, progressReporter, result, ResultSchema, type Output } from "./common.js";

const LOCAL_NOTE = "Runs locally; the file never leaves this machine.";
const MAX_LOCAL_FILES = 50;

const readLocal = (file: string) => readInputPdf(file, MAX_LOCAL_BYTES, `${MAX_LOCAL_MB} MB local`);

async function readAll(files: string[]): Promise<InputPdf[]> {
  const inputs: InputPdf[] = [];
  for (const file of files) inputs.push(await readLocal(file));
  return inputs;
}

const pagesExpression = z
  .string()
  .min(1)
  .max(2000)
  .describe("Pages as a comma-separated list of numbers and ranges, 1-based, e.g. '1,3-5,8' or '10-end'");

/** Where a single combined output goes: the path asked for, or `<first input>-<suffix>.pdf`. */
async function singleOutput(first: InputPdf, outputPath: string | undefined, suffix: string) {
  return outputPath ? resolveOutputFile(outputPath, ".pdf") : { dir: path.dirname(first.path), name: `${stem(first.name)}-${suffix}.pdf` };
}

export function registerLocalTools(server: McpServer): void {
  server.registerTool(
    "pdfkit_info",
    {
      title: "PDF info",
      description: `Read a PDF's page count, title, author, first-page size, and whether it has a text layer — use it before choosing page ranges, or to decide whether a document needs OCR ('needs_ocr' is true for scans). ${LOCAL_NOTE}`,
      inputSchema: z.strictObject({ file: z.string().min(1).describe("Path of the PDF") }),
      outputSchema: z.object({
        path: z.string(),
        bytes: z.number(),
        pages: z.number(),
        title: z.string().optional(),
        author: z.string().optional(),
        producer: z.string().optional(),
        first_page_size_pt: z.object({ width: z.number(), height: z.number() }),
        text_pages_sampled: z.number().describe("Of the first pages_sampled pages, how many carry text"),
        pages_sampled: z.number(),
        needs_ocr: z.boolean().describe("True when none of the sampled pages has text: a scan"),
      }),
      annotations: { title: "PDF info", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ file }) => {
      const input = await readLocal(file);
      const info = await inspect(input.bytes, input.name);
      const data = {
        path: input.path,
        bytes: input.size,
        pages: info.pages,
        ...(info.title ? { title: info.title } : {}),
        ...(info.author ? { author: info.author } : {}),
        ...(info.producer ? { producer: info.producer } : {}),
        first_page_size_pt: { width: info.firstPageSize.width_pt, height: info.firstPageSize.height_pt },
        text_pages_sampled: info.textPagesSampled,
        pages_sampled: info.pagesSampled,
        needs_ocr: info.textPagesSampled === 0,
      };
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data };
    },
  );

  server.registerTool(
    "pdfkit_merge",
    {
      title: "Merge PDF",
      description: `Combine several PDFs into one, in the order given. Writes '<first>-merged.pdf' next to the first file unless output_path is set. ${LOCAL_NOTE}`,
      inputSchema: z.strictObject({
        files: z.array(z.string().min(1)).min(2).max(MAX_LOCAL_FILES).describe("PDFs to merge, in order (at least 2)"),
        output_path: z.string().optional().describe("Where to write the merged PDF (a file path ending in .pdf)"),
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Merge PDF", ...LOCAL_ANNOTATIONS },
    },
    async ({ files, output_path, overwrite }) => {
      const inputs = await readAll(files);
      const merged = await mergePdfs(inputs.map(({ name, bytes }) => ({ name, bytes })));
      const target = await singleOutput(inputs[0], output_path, "merged");
      const written = await writeOutput(target.dir, target.name, merged.data, overwrite);
      return result(`Merged ${inputs.length} files (${merged.pages} pages) into ${written.path}.`, [written], "local");
    },
  );

  server.registerTool(
    "pdfkit_split",
    {
      title: "Split PDF",
      description: `Split one PDF into several, or pull pages out of it. ${LOCAL_NOTE}

mode:
  - 'ranges': one PDF per range in \`ranges\`, e.g. '1-3,4-10' → two files
  - 'every': a new PDF every \`every\` pages, e.g. every=1 → one file per page
  - 'pages': one PDF per page listed in \`pages\`; with merge=true, a single PDF of just those pages (extract)
Outputs are named '<name>-<range>.pdf'. Use pdfkit_info to get the page count first.`,
      inputSchema: z.strictObject({
        file: z.string().min(1).describe("Path of the PDF to split"),
        mode: z.enum(["ranges", "every", "pages"]),
        ranges: pagesExpression.optional().describe("mode 'ranges': comma-separated ranges, each one output file, e.g. '1-3,4-10'"),
        every: z.number().int().min(1).optional().describe("mode 'every': pages per output file"),
        pages: pagesExpression.optional(),
        merge: z.boolean().default(false).describe("Put every selected page into one PDF instead of one file each"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Split PDF", ...LOCAL_ANNOTATIONS },
    },
    async ({ file, mode, ranges, every, pages, merge, output_dir, overwrite }) => {
      const input = await readLocal(file);
      const source = { name: input.name, bytes: input.bytes };
      const chunks = planSplit(mode, { ranges, every, pages, merge }, await pageCount(source));
      if (chunks.length > 500) throw new Error(`That would write ${chunks.length} files; split into at most 500 per call.`);
      const dir = await outputDirFor(input, output_dir);
      const outputs: Output[] = [];
      for (const chunk of await splitPdf(source, chunks)) {
        outputs.push({ ...(await writeOutput(dir, `${stem(input.name)}-${chunk.label}.pdf`, chunk.data, overwrite)), source: input.path });
      }
      return result(`Split into ${outputs.length} PDF${outputs.length === 1 ? "" : "s"}: ${describeOutputs(outputs)} in ${dir}.`, outputs, "local");
    },
  );

  server.registerTool(
    "pdfkit_rotate",
    {
      title: "Rotate PDF",
      description: `Turn pages clockwise by 90, 180 or 270 degrees, on top of any rotation they already have. All pages by default, or only \`pages\`. Writes '<name>-rotated.pdf'. ${LOCAL_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_LOCAL_FILES),
        angle: z.union([z.literal(90), z.literal(180), z.literal(270), z.literal(-90)]).describe("Degrees clockwise (-90 = anticlockwise)"),
        pages: pagesExpression.optional().describe("Only rotate these pages, e.g. '2,4-6'. Default: every page"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Rotate PDF", ...LOCAL_ANNOTATIONS },
    },
    async ({ files, angle, pages, output_dir, overwrite }) => {
      const outputs: Output[] = [];
      for (const input of await readAll(files)) {
        const rotated = await rotatePdf({ name: input.name, bytes: input.bytes }, angle, pages);
        const written = await writeOutput(await outputDirFor(input, output_dir), `${stem(input.name)}-rotated.pdf`, rotated.data, overwrite);
        outputs.push({ ...written, source: input.path });
      }
      return result(`Rotated by ${angle}°. Wrote ${describeOutputs(outputs)}.`, outputs, "local");
    },
  );

  const PageItem = z.strictObject({
    file: z.number().int().min(1).default(1).describe("1-based index into `files` (default 1)"),
    page: z.number().int().min(1).optional().describe("1-based page number in that file"),
    rotate: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270), z.literal(-90)]).default(0).describe("Extra clockwise rotation for this page"),
    blank: z.boolean().default(false).describe("Insert an empty page here instead (sized like the first page)"),
  });

  server.registerTool(
    "pdfkit_organize",
    {
      title: "Organize PDF",
      description: `Build a new PDF from an exact list of pages: reorder, delete (leave out), duplicate, rotate single pages, insert blank pages, or combine pages from several files. ${LOCAL_NOTE}

Example — swap pages 1 and 2 of a 3-page file and drop page 3: files=['a.pdf'], pages=[{page:2},{page:1}].
Example — cover from b.pdf then all of a.pdf: files=['a.pdf','b.pdf'], pages=[{file:2,page:1},{file:1,page:1},{file:1,page:2},...].
For simple cases prefer pdfkit_split (extract pages) or pdfkit_rotate. Writes '<first>-organized.pdf' unless output_path is set.`,
      inputSchema: z.strictObject({
        files: z.array(z.string().min(1)).min(1).max(MAX_LOCAL_FILES).describe("Source PDFs, referred to by 1-based position in `pages`"),
        pages: z.array(PageItem).min(1).max(5000).describe("The pages of the new document, in order"),
        output_path: z.string().optional().describe("Where to write the result (a file path ending in .pdf)"),
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Organize PDF", ...LOCAL_ANNOTATIONS },
    },
    async ({ files, pages, output_path, overwrite }) => {
      const inputs = await readAll(files);
      const items = pages.map((item, index) => {
        if (!item.blank && item.page === undefined) throw new Error(`pages[${index}] needs a \`page\` number, or blank: true.`);
        return { file: item.file, page: item.page ?? 1, rotate: item.rotate, blank: item.blank };
      });
      const organized = await organizePdf(inputs.map(({ name, bytes }) => ({ name, bytes })), items);
      const target = await singleOutput(inputs[0], output_path, "organized");
      const written = await writeOutput(target.dir, target.name, organized.data, overwrite);
      return result(`Built a ${organized.pages}-page PDF: ${written.path}.`, [written], "local");
    },
  );

  server.registerTool(
    "pdfkit_add_page_numbers",
    {
      title: "Add page numbers",
      description: `Stamp page numbers onto PDFs, writing '<name>-numbered.pdf'. ${LOCAL_NOTE}

template uses {n} for the number and {N} for the last number, e.g. 'Page {n} of {N}'. Numbering can start part-way through (from_page) and at any number (first_number). facing=true mirrors left/right on even pages, as in a printed book.`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_LOCAL_FILES),
        vertical: z.enum(["bottom", "top", "middle"]).default("bottom"),
        horizontal: z.enum(["center", "left", "right"]).default("center"),
        facing: z.boolean().default(false).describe("Mirror the horizontal position on even pages"),
        margin: z.enum(["recommended", "small", "big"]).default("recommended").describe("Distance from the edge: small 16pt, recommended 32pt, big 56pt"),
        template: z.string().min(3).max(100).default("{n}").describe("Text to stamp; must contain {n}"),
        first_number: z.number().int().min(0).default(1),
        from_page: z.number().int().min(1).default(1).describe("First page to number"),
        to_page: z.number().int().min(1).optional().describe("Last page to number (default: the last page)"),
        font: z.enum(["helvetica", "times", "courier"]).default("helvetica"),
        size: z.number().int().min(6).max(48).default(12),
        bold: z.boolean().default(false),
        italic: z.boolean().default(false),
        underline: z.boolean().default(false),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#222222").describe("Hex colour like #222222"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "Add page numbers", ...LOCAL_ANNOTATIONS },
    },
    async (args) => {
      const options: PageNumberOptions = {
        vertical: args.vertical,
        horizontal: args.horizontal,
        facing: args.facing,
        margin: args.margin,
        firstNumber: args.first_number,
        fromPage: args.from_page,
        toPage: args.to_page,
        template: args.template,
        font: args.font,
        size: args.size,
        bold: args.bold,
        italic: args.italic,
        underline: args.underline,
        color: args.color,
      };
      validatePageNumberOptions(options);
      const outputs: Output[] = [];
      const skipped: string[] = [];
      for (const input of await readAll(args.files)) {
        const numbered = await addPageNumbers({ name: input.name, bytes: input.bytes }, options);
        if (numbered.numbered === 0) skipped.push(input.name);
        const written = await writeOutput(await outputDirFor(input, args.output_dir), `${stem(input.name)}-numbered.pdf`, numbered.data, args.overwrite);
        outputs.push({ ...written, source: input.path });
      }
      const note = skipped.length ? ` Unchanged (shorter than from_page): ${skipped.join(", ")}.` : "";
      return result(`Added page numbers. Wrote ${describeOutputs(outputs)}.${note}`, outputs, "local");
    },
  );

  server.registerTool(
    "pdfkit_pdf_to_jpg",
    {
      title: "PDF to JPG",
      description: `Render PDF pages as JPG images, into a '<name>-jpg' folder per input ('<name>-page-01.jpg', ...). quality 'normal' is ${JPG_QUALITIES.normal.dpi} dpi, 'high' is ${JPG_QUALITIES.high.dpi} dpi. Use \`pages\` to render only some pages. To pull out the pictures embedded in a PDF instead, use pdfkit_extract_images. ${LOCAL_NOTE}`,
      inputSchema: z.strictObject({
        files: filesInput(MAX_LOCAL_FILES),
        quality: z.enum(["normal", "high"]).default("normal"),
        pages: pagesExpression.optional().describe("Only render these pages, e.g. '1-3'. Default: every page"),
        output_dir: outputDirInput,
        overwrite: overwriteInput,
      }),
      outputSchema: ResultSchema,
      annotations: { title: "PDF to JPG", ...LOCAL_ANNOTATIONS },
    },
    async ({ files, quality, pages, output_dir, overwrite }, ctx) => {
      const inputs = await readAll(files);
      const report = progressReporter(ctx);
      const outputs: Output[] = [];

      const plans = [];
      for (const input of inputs) {
        const document = await openDocument(input.bytes, input.name);
        const wanted = pages ? [...new Set(parsePages(pages, document.numPages))] : Array.from({ length: document.numPages }, (_, i) => i + 1);
        plans.push({ input, document, wanted });
      }
      const total = plans.reduce((sum, plan) => sum + plan.wanted.length, 0);
      if (total > 1000) throw new Error(`That is ${total} pages; render at most 1000 per call (use \`pages\`).`);

      try {
        for (const { input, document, wanted } of plans) {
          const dir = await resolveOutputDir(path.join(await outputDirFor(input, output_dir), `${stem(input.name)}-jpg`));
          // Zero-padded so the images sort in page order.
          const padding = String(document.numPages).length;
          for (const pageNumber of wanted) {
            if (ctx.mcpReq.signal.aborted) throw new Error("Cancelled.");
            const jpeg = await renderPage(document, pageNumber, quality);
            const name = `${stem(input.name)}-page-${String(pageNumber).padStart(padding, "0")}.jpg`;
            outputs.push({ ...(await writeOutput(dir, name, jpeg, overwrite)), source: input.path });
            report?.((outputs.length / total) * 100, `Rendered page ${pageNumber} of ${input.name}`);
          }
        }
      } finally {
        for (const plan of plans) await plan.document.loadingTask.destroy();
      }

      const folders = [...new Set(outputs.map((output) => path.dirname(output.path)))];
      return result(`Rendered ${outputs.length} page${outputs.length === 1 ? "" : "s"} into ${folders.join(", ")}.`, outputs, "local");
    },
  );
}
