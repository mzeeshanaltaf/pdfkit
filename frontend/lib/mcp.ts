import type { ToolId } from "./tools";

/**
 * Everything the `/mcp` page says about the MCP server, in one place, so the page, the footer
 * and `llms.txt` cannot disagree about the package name or the tool list.
 *
 * The package itself lives in `mcp/` at the repo root. If a tool is added there, add it here.
 */
export const MCP_PACKAGE = "pdfkit-mcp-server";
export const MCP_NPM_URL = `https://www.npmjs.com/package/${MCP_PACKAGE}`;
export const MCP_SOURCE_URL = "https://github.com/mzeeshanaltaf/pdfkit/tree/main/mcp";
export const MCP_COMMAND = `npx -y ${MCP_PACKAGE}`;
/**
 * The `--` is quoted on purpose. PowerShell strips a bare `--` before it reaches an npm-installed
 * CLI (`claude.ps1`, `codex.ps1`), and the CLI then rejects `-y` as an unknown option. A
 * double-quoted `"--"` reaches the CLI as `--` in PowerShell, Command Prompt and POSIX shells
 * alike; single quotes would not, because cmd passes them through literally.
 *
 * `--scope user` because Claude Code's default scope ties the server to the exact folder the
 * command ran in, so it silently fails to load everywhere else.
 */
export const CLAUDE_ADD_COMMAND = `claude mcp add --scope user pdfkit "--" ${MCP_COMMAND}`;
export const CODEX_ADD_COMMAND = `codex mcp add pdfkit "--" ${MCP_COMMAND}`;
export const MCP_NODE_VERSION = "20.3";

export type McpRuntime = "local" | "server";

export interface McpTool {
  name: string;
  /** The website tool it mirrors, for the link; null for MCP-only helpers. */
  toolId: ToolId | null;
  runs: McpRuntime;
  summary: string;
}

export const MCP_TOOLS: McpTool[] = [
  { name: "pdfkit_info", toolId: null, runs: "local", summary: "Page count, metadata, and whether the PDF is a scan" },
  { name: "pdfkit_merge", toolId: "merge", runs: "local", summary: "Combine PDFs in the order given" },
  { name: "pdfkit_split", toolId: "split", runs: "local", summary: "Split by ranges or every N pages, or extract pages" },
  { name: "pdfkit_rotate", toolId: "rotate", runs: "local", summary: "Turn all pages, or only some" },
  { name: "pdfkit_organize", toolId: "organize", runs: "local", summary: "Reorder, delete, duplicate, rotate pages, insert blanks" },
  { name: "pdfkit_add_page_numbers", toolId: "page-numbers", runs: "local", summary: "Stamp numbers with a template like Page {n} of {N}" },
  { name: "pdfkit_pdf_to_jpg", toolId: "pdf-to-jpg", runs: "local", summary: "Render pages as JPG images" },
  { name: "pdfkit_compress", toolId: "compress", runs: "server", summary: "Shrink PDFs with Ghostscript at three strengths" },
  { name: "pdfkit_ocr", toolId: "ocr", runs: "server", summary: "Add a searchable text layer to scans, 14 languages" },
  { name: "pdfkit_pdf_to_markdown", toolId: "pdf-to-markdown", runs: "server", summary: "Convert to Markdown, with OCR for scanned pages" },
  { name: "pdfkit_pdf_to_word", toolId: "pdf-to-word", runs: "server", summary: "Convert to an editable .docx" },
  { name: "pdfkit_protect", toolId: "protect", runs: "server", summary: "Encrypt with a password (AES-256)" },
  { name: "pdfkit_unlock", toolId: "unlock", runs: "server", summary: "Remove a password or restrictions" },
  { name: "pdfkit_extract_images", toolId: "pdf-to-jpg", runs: "server", summary: "Pull embedded pictures out as JPGs" },
  { name: "pdfkit_list_ocr_languages", toolId: null, runs: "server", summary: "The OCR languages the server has installed" },
];

const stdioJson = (key: "mcpServers" | "servers", extra: Record<string, unknown> = {}, env?: Record<string, string>) =>
  JSON.stringify(
    {
      [key]: {
        pdfkit: { ...extra, command: "npx", args: ["-y", MCP_PACKAGE], ...(env ? { env } : {}) },
      },
    },
    null,
    2,
  )
    // Short string arrays on one line, the way people write these files by hand.
    .replace(/\[\s+("[^"\n]*"(?:,\s+"[^"\n]*")*)\s+\]/g, (_, items: string) => `[${items.replace(/,\s+/g, ", ")}]`);

export interface McpClient {
  id: string;
  name: string;
  /** Where the snippet goes, or how to run it. */
  where: string;
  language: "shell" | "json" | "toml";
  code: string;
  note?: string;
}

export const MCP_CLIENTS: McpClient[] = [
  {
    id: "claude-code",
    name: "Claude Code",
    where: "Run once, from any folder",
    language: "shell",
    code: CLAUDE_ADD_COMMAND,
    note: `Works as-is in PowerShell, Command Prompt, bash and zsh. Keep the quotes around "--": PowerShell drops a bare -- and the command then fails with "unknown option '-y'". --scope user makes the server available in every project; without it, only the folder you ran the command in gets it. To share it with your team through .mcp.json, use --scope project instead. On native Windows, if the server does not connect, wrap npx in cmd /c: claude mcp add --scope user pdfkit "--" cmd /c ${MCP_COMMAND}`,
  },
  {
    id: "codex",
    name: "OpenAI Codex CLI",
    where: "~/.codex/config.toml",
    language: "toml",
    code: `[mcp_servers.pdfkit]\ncommand = "npx"\nargs = ["-y", "${MCP_PACKAGE}"]`,
    note: `Or run: ${CODEX_ADD_COMMAND} (keep the quotes around "--", or PowerShell drops it).`,
  },
  {
    id: "cursor",
    name: "Cursor",
    where: ".cursor/mcp.json in your project",
    language: "json",
    code: stdioJson("mcpServers", {}, { PDFKIT_ALLOWED_DIRS: "${workspaceFolder}" }),
  },
  {
    id: "vscode",
    name: "VS Code (Copilot agent mode)",
    where: ".vscode/mcp.json in your project",
    language: "json",
    code: stdioJson("servers", { type: "stdio" }, { PDFKIT_ALLOWED_DIRS: "${workspaceFolder}" }),
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    where: "~/.gemini/settings.json",
    language: "json",
    code: stdioJson("mcpServers"),
  },
  {
    id: "windsurf",
    name: "Windsurf",
    where: "~/.codeium/windsurf/mcp_config.json",
    language: "json",
    code: stdioJson("mcpServers", {}, { PDFKIT_ALLOWED_DIRS: "/path/to/your/pdfs" }),
    note: "Windsurf starts servers outside your project, so name the folder that holds your PDFs.",
  },
  {
    id: "claude-desktop",
    name: "Claude Desktop",
    where: "Settings, Developer, Edit Config (claude_desktop_config.json)",
    language: "json",
    code: stdioJson("mcpServers", {}, { PDFKIT_ALLOWED_DIRS: "/path/to/your/pdfs" }),
    note: "Claude Desktop starts servers from your home folder, which is never allowed by default. Name the folder that holds your PDFs.",
  },
];

export interface McpSetting {
  name: string;
  defaultValue: string;
  description: string;
}

export const MCP_SETTINGS: McpSetting[] = [
  {
    name: "PDFKIT_ALLOWED_DIRS",
    defaultValue: "the folder the agent started in",
    description:
      "Extra folders the tools may read and write, separated by ; on Windows and : elsewhere. Your home folder and the drive root are never allowed unless you list them here.",
  },
  {
    name: "PDFKIT_MAX_LOCAL_MB",
    defaultValue: "200",
    description: "Largest file the local tools will open.",
  },
  {
    name: "PDFKIT_TIMEOUT_SECONDS",
    defaultValue: "1800",
    description: "Longest a server-side call may take, upload and download included.",
  },
  {
    name: "PDFKIT_API_URL",
    defaultValue: "https://api.pdfkit.zeeshanai.cloud",
    description: "Only for a self-hosted PDFKit. Must be https, except on localhost.",
  },
  {
    name: "PDFKIT_SITE_URL",
    defaultValue: "https://pdfkit.zeeshanai.cloud",
    description: "Only for a self-hosted PDFKit: where access tokens are issued.",
  },
];

export const MCP_EXAMPLES = [
  "Compress every PDF in ./invoices and tell me how much space it saved.",
  "Read docs/spec.pdf and summarise the security requirements.",
  "This scan is in German and English. OCR it so I can search it.",
  "Split report.pdf into pages 1-4, 5-12 and 13 to the end.",
  "Add Page {n} of {N} at the bottom right of thesis.pdf.",
  "Merge cover.pdf with chapters/*.pdf, then password-protect the result.",
];
