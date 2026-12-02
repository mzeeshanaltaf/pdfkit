#!/usr/bin/env node
/**
 * PDFKit MCP server: the PDFKit toolset (https://pdfkit.zeeshanai.cloud) for coding agents.
 *
 * stdio only. A local process is what lets the tools take file paths: a hosted endpoint would
 * need every PDF pasted into the tool call as base64. Seven tools run entirely here; seven
 * upload to the PDFKit API, the same way the website's own server-side tools do.
 */
// stdout is the JSON-RPC channel: one stray `console.log` from a dependency (pdf-lib and pdf.js
// both log parse warnings) would corrupt it. Everything console-shaped goes to stderr instead.
console.log = console.info = console.debug = console.warn = console.error;

import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { API_URL, APP_NAME, SERVER_NAME, VERSION } from "./config.js";
import { allowedRoots } from "./paths.js";
import { registerLocalTools } from "./tools/local.js";
import { registerRemoteTools } from "./tools/remote.js";

const INSTRUCTIONS = `${APP_NAME} works on PDF files by path and writes its results as new files beside the input (or in output_dir), never overwriting unless overwrite=true.

Local (nothing uploaded): pdfkit_info, pdfkit_merge, pdfkit_split, pdfkit_rotate, pdfkit_organize, pdfkit_add_page_numbers, pdfkit_pdf_to_jpg.
Uploaded to the ${APP_NAME} API and deleted after the response: pdfkit_compress, pdfkit_ocr, pdfkit_protect, pdfkit_unlock, pdfkit_pdf_to_word, pdfkit_pdf_to_markdown, pdfkit_extract_images.

To read a PDF's content, use pdfkit_pdf_to_markdown. Run pdfkit_info first when you need the page count or want to know whether a PDF is a scan. Files can only be read from and written to the allowed folders (the working directory, plus PDFKIT_ALLOWED_DIRS).`;

function createServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: VERSION }, { instructions: INSTRUCTIONS });
  registerLocalTools(server);
  registerRemoteTools(server);
  return server;
}

serveStdio(createServer);

// stderr only: stdout carries the protocol.
void allowedRoots().then((roots) => {
  console.error(`${SERVER_NAME} ${VERSION} on stdio · API ${API_URL} · allowed folders: ${roots.join(", ") || "(none — set PDFKIT_ALLOWED_DIRS)"}`);
});
