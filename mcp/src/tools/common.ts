/** Schemas, result shapes and helpers every tool shares. */
import type { ServerContext } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { ProgressReporter } from "../api.js";
import { formatBytes, type WrittenFile } from "../paths.js";

export const filesInput = (max: number) =>
  z
    .array(z.string().min(1))
    .min(1)
    .max(max)
    .describe(
      `Paths of the input PDFs (1-${max}), absolute or relative to the working directory. Only files inside the allowed folders can be read.`,
    );

export const outputDirInput = z
  .string()
  .optional()
  .describe("Folder to write results into (created if missing). Defaults to each input's own folder.");

export const overwriteInput = z
  .boolean()
  .default(false)
  .describe("Replace an existing file with the same name. Off by default: a free name like 'x (2).pdf' is used instead.");

export const OutputFileSchema = z.object({
  path: z.string().describe("Absolute path of the written file"),
  bytes: z.number().int(),
  source: z.string().optional().describe("The input this output came from"),
});

export const ResultSchema = z.object({
  summary: z.string(),
  outputs: z.array(OutputFileSchema),
  processed_on: z.enum(["local", "server", "sandbox"]).describe(
    "'local' never left this machine; 'server'/'sandbox' were processed by PDFKit's API and deleted after the response",
  ),
});
export type Result = z.infer<typeof ResultSchema>;

export type Output = WrittenFile & { source?: string };

export function result(summary: string, outputs: Output[], processedOn: string | undefined): {
  content: { type: "text"; text: string }[];
  structuredContent: Result;
} {
  const placement = processedOn === "sandbox" ? "sandbox" : processedOn === "local" ? "local" : "server";
  const data: Result = {
    summary,
    outputs: outputs.map(({ path, bytes, source }) => (source ? { path, bytes, source } : { path, bytes })),
    processed_on: placement,
  };
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }], structuredContent: data };
}

export function describeOutputs(outputs: Output[]): string {
  if (outputs.length === 1) return `${outputs[0].path} (${formatBytes(outputs[0].bytes)})`;
  return `${outputs.length} files`;
}

/**
 * Bridges PDFKit progress to MCP progress notifications — only when the client asked for them
 * by sending a progress token. Notifications are fire-and-forget: a failed one must never fail
 * the tool call.
 */
export function progressReporter(ctx: ServerContext): ProgressReporter | undefined {
  const token = ctx.mcpReq._meta?.progressToken;
  if (token === undefined) return undefined;
  let last = -1;
  return (percent, message) => {
    const rounded = Math.round(percent);
    if (rounded === last) return;
    last = rounded;
    void ctx.mcpReq
      .notify({ method: "notifications/progress", params: { progressToken: token, progress: rounded, total: 100, message } })
      .catch(() => {});
  };
}

/** Annotations for tools that upload to the PDFKit API and write new files locally. */
export const REMOTE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

/** Annotations for tools that run entirely on this machine. */
export const LOCAL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;
