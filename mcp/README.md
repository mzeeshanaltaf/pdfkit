# pdfkit-mcp-server

An MCP server that gives coding agents (Claude Code, Cursor, Codex, VS Code, Gemini CLI and any other MCP client) the [PDFKit](https://pdfkit.zeeshanai.cloud) PDF tools. Point your agent at a PDF by path; results are written beside it.

Full setup guide for every client: **https://pdfkit.zeeshanai.cloud/mcp**

## Install

Requires Node.js 20.3 or newer.

```bash
claude mcp add --scope user pdfkit "--" npx -y pdfkit-mcp-server
```

`--scope user` makes the server available in every project. Without it, Claude Code adds it only to the folder you ran the command in.

The quotes around `"--"` let the same line work in PowerShell, which otherwise drops a bare `--` and fails with `unknown option '-y'`.

Any other client: run `npx -y pdfkit-mcp-server` as a stdio server, for example:

```json
{
  "mcpServers": {
    "pdfkit": { "command": "npx", "args": ["-y", "pdfkit-mcp-server"] }
  }
}
```

## Tools

| Tool | What it does | Where it runs |
|---|---|---|
| `pdfkit_info` | Page count, metadata, and whether the PDF is a scan | Local |
| `pdfkit_merge` | Combine PDFs in order | Local |
| `pdfkit_split` | Split by ranges or every N pages, or extract pages | Local |
| `pdfkit_rotate` | Rotate all pages or some | Local |
| `pdfkit_organize` | Reorder, delete, duplicate, rotate pages, insert blanks, across files | Local |
| `pdfkit_add_page_numbers` | Stamp page numbers from a template | Local |
| `pdfkit_pdf_to_jpg` | Render pages as JPG | Local |
| `pdfkit_compress` | Shrink PDFs (Ghostscript) | PDFKit API |
| `pdfkit_ocr` | Add a searchable text layer to scans (14 languages) | PDFKit API |
| `pdfkit_pdf_to_markdown` | Convert to Markdown, OCR'ing scanned pages | PDFKit API |
| `pdfkit_pdf_to_word` | Convert to .docx | PDFKit API |
| `pdfkit_protect` | Encrypt with a password (AES-256) | PDFKit API |
| `pdfkit_unlock` | Remove a password or restrictions | PDFKit API |
| `pdfkit_extract_images` | Pull out embedded images as JPG | PDFKit API |
| `pdfkit_list_ocr_languages` | List installed OCR languages | PDFKit API (no upload) |

## Security and privacy

- **Local tools never upload.** API tools send the file over HTTPS to the PDFKit API, which deletes it as the response is sent. Only the file's name is sent, never its folder path.
- **Folder boundary.** Tools read and write only inside the directory the client started the server in, plus `PDFKIT_ALLOWED_DIRS`. Paths are resolved through symlinks before the check. The home folder and the filesystem root are never allowed implicitly.
- **PDFs only.** Every input must carry a `%PDF-` header, so a prompt-injected agent cannot be steered into uploading a `.env` file or a key.
- **No overwrites.** Outputs get a free name (`x-compressed (2).pdf`) unless `overwrite: true`; writes use `O_EXCL`, and a symlink at the target is refused.
- **Passwords** for Protect/Unlock are sent for that request only and never appear in a tool result or a log line. They do pass through your agent's conversation, so give them only when needed.
- **No API key.** The server uses the same anonymous two-minute token the website uses, with the same per-IP rate limits (about 20 jobs a minute, 120 an hour).
- Tools carry MCP annotations (`openWorldHint: true` on the uploading ones), so clients can ask for approval on exactly those.

## Settings

| Variable | Default | |
|---|---|---|
| `PDFKIT_ALLOWED_DIRS` | the working directory | Extra allowed folders, separated by `;` (Windows) or `:` |
| `PDFKIT_MAX_LOCAL_MB` | `200` | Largest file the local tools open |
| `PDFKIT_TIMEOUT_SECONDS` | `1800` | Ceiling on one API call |
| `PDFKIT_API_URL` | `https://api.pdfkit.zeeshanai.cloud` | For a self-hosted PDFKit (https only, except localhost) |
| `PDFKIT_SITE_URL` | `https://pdfkit.zeeshanai.cloud` | Where tokens are minted, for a self-hosted PDFKit |

API limits: 10 files, 50 MB each and 150 MB together per call.

## Development

```bash
npm install
npm run build
npm run smoke                     # every tool, against the live API
SMOKE_LOCAL_ONLY=1 npm run smoke  # local tools and safety checks only
npx @modelcontextprotocol/inspector node dist/index.js
```

Source: https://github.com/mzeeshanaltaf/pdfkit/tree/main/mcp
