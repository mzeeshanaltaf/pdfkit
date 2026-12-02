import { FileLock2, FolderLock, KeyRound, Laptop, ShieldCheck, Upload } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { CodeBlock } from "@/components/mcp/code-block";
import { APP_NAME, MAX_UPLOAD_LABEL } from "@/lib/constants";
import {
  MCP_CLIENTS,
  MCP_COMMAND,
  MCP_EXAMPLES,
  MCP_NODE_VERSION,
  MCP_NPM_URL,
  MCP_PACKAGE,
  MCP_SETTINGS,
  MCP_SOURCE_URL,
  MCP_TOOLS,
  type McpTool,
} from "@/lib/mcp";
import { TOOLS, toolHref } from "@/lib/tools";

const DESCRIPTION = `Give Claude Code, Cursor, Codex and other coding agents ${APP_NAME}'s PDF tools: compress, OCR, convert to Markdown or Word, merge, split and more, by file path.`;

export const metadata: Metadata = {
  title: "MCP server for coding agents",
  description: DESCRIPTION,
  alternates: { canonical: "/mcp" },
  openGraph: { title: `${APP_NAME} MCP server`, description: DESCRIPTION, url: "/mcp" },
};

const LINK_CLASS =
  "rounded-sm text-foreground underline underline-offset-4 transition-colors hover:text-brand focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

const LOCAL = MCP_TOOLS.filter((tool) => tool.runs === "local");
const SERVER = MCP_TOOLS.filter((tool) => tool.runs === "server");

const SAFEGUARDS = [
  {
    icon: Laptop,
    title: "Half the tools never upload",
    body: `${LOCAL.length} tools run inside the server process on your machine, the same split the website makes between browser and server.`,
  },
  {
    icon: Upload,
    title: "Uploads are deleted in the same request",
    body: `The other tools send the file over HTTPS to the ${APP_NAME} API, which deletes it as the response is sent. Only the file name travels, never its folder path.`,
  },
  {
    icon: FolderLock,
    title: "Confined to your project",
    body: "Tools can only read and write inside the folder your agent started in, plus any you add. Symlinks are resolved first, so a link cannot point them elsewhere.",
  },
  {
    icon: FileLock2,
    title: "Only PDFs are read",
    body: "Every input must start with a PDF header. A prompt hidden in a document cannot talk your agent into uploading a .env file or an SSH key.",
  },
  {
    icon: ShieldCheck,
    title: "Nothing is overwritten",
    body: "Results get new names beside the input, such as report-compressed.pdf. Replacing a file needs overwrite set, and even then a symlink is refused.",
  },
  {
    icon: KeyRound,
    title: "No account, no API key",
    body: `The server asks the website for the same two-minute token a browser gets, and the same per-IP limits apply. There is no key to leak.`,
  },
];

function ToolRow({ tool }: { tool: McpTool }) {
  const site = tool.toolId ? TOOLS.find((candidate) => candidate.id === tool.toolId) : undefined;
  return (
    <li className="py-3">
      <code className="font-mono text-[13px] text-foreground">{tool.name}</code>
      <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">
        {tool.summary}
        {site && (
          <>
            {". "}
            <Link href={toolHref(site)} className={LINK_CLASS}>
              {site.name}
            </Link>
          </>
        )}
      </p>
    </li>
  );
}

export default function McpPage() {
  return (
    <div className="mx-auto w-full max-w-[1400px] px-4 pt-16 pb-20 sm:px-6 lg:pt-24">
      <section className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-end lg:gap-16">
        <div>
          <h1 className="text-4xl font-semibold tracking-tighter text-balance md:text-5xl">
            Use {APP_NAME} from your coding agent
          </h1>
          <p className="mt-5 max-w-[56ch] text-lg leading-relaxed text-muted-foreground">
            Ask your agent to compress, OCR or convert a PDF by path. Results land beside the
            original file.
          </p>
        </div>
        <div>
          <CodeBlock code={`claude mcp add pdfkit -- ${MCP_COMMAND}`} label="Claude Code install command" />
          <p className="mt-3 text-sm text-muted-foreground">
            Needs Node.js {MCP_NODE_VERSION} or newer. Other clients are below.
          </p>
        </div>
      </section>

      <section className="mt-20 border-t border-border pt-14" aria-labelledby="clients">
        <h2 id="clients" className="text-2xl font-semibold tracking-tight">
          Add it to your client
        </h2>
        <p className="mt-3 max-w-[65ch] text-base leading-relaxed text-muted-foreground">
          It is a standard stdio server, so any MCP client can start it with{" "}
          <code className="font-mono text-[13px] text-foreground">{MCP_COMMAND}</code>. Restart
          the client after adding it.
        </p>

        <div className="mt-10 space-y-10">
          {MCP_CLIENTS.map((client) => (
            <div key={client.id} className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:items-start lg:gap-16">
              <div>
                <h3 className="font-medium tracking-tight">{client.name}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{client.where}</p>
                {client.note && (
                  <p className="mt-3 max-w-[48ch] text-sm leading-relaxed text-muted-foreground">{client.note}</p>
                )}
              </div>
              <CodeBlock code={client.code} label={`${client.name} configuration`} />
            </div>
          ))}
        </div>
      </section>

      <section className="mt-20 border-t border-border pt-14" aria-labelledby="tools">
        <h2 id="tools" className="text-2xl font-semibold tracking-tight">
          What your agent gets
        </h2>
        <p className="mt-3 max-w-[65ch] text-base leading-relaxed text-muted-foreground">
          The same {TOOLS.length} tools as the website, plus two helpers. Each tool description tells
          the agent whether a file is uploaded, so you can approve those calls separately.
        </p>

        <div className="mt-10 grid grid-cols-1 gap-10 md:grid-cols-2 md:gap-16">
          <div>
            <h3 className="flex items-center gap-2 font-medium tracking-tight">
              <Laptop className="size-4 text-brand" aria-hidden />
              On your machine
            </h3>
            <ul className="mt-2 divide-y divide-border">
              {LOCAL.map((tool) => (
                <ToolRow key={tool.name} tool={tool} />
              ))}
            </ul>
          </div>
          <div>
            <h3 className="flex items-center gap-2 font-medium tracking-tight">
              <Upload className="size-4 text-brand" aria-hidden />
              Uploaded, processed, deleted
            </h3>
            <ul className="mt-2 divide-y divide-border">
              {SERVER.map((tool) => (
                <ToolRow key={tool.name} tool={tool} />
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="mt-20 border-t border-border pt-14" aria-labelledby="examples">
        <h2 id="examples" className="text-2xl font-semibold tracking-tight">
          Ask in plain words
        </h2>
        <ul className="mt-8 flex flex-wrap gap-3">
          {MCP_EXAMPLES.map((example) => (
            <li
              key={example}
              className="rounded-xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-card-foreground"
            >
              {example}
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-20 rounded-xl border border-border bg-muted/40 px-5 py-12 sm:px-10 sm:py-14" aria-labelledby="security">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16">
          <div>
            <h2 id="security" className="text-2xl font-semibold tracking-tight text-balance md:text-3xl">
              How it keeps your files safe
            </h2>
            <p className="mt-4 max-w-[48ch] text-base leading-relaxed text-muted-foreground">
              The details behind the server-side half are in the{" "}
              <Link href="/privacy" className={LINK_CLASS}>
                privacy policy
              </Link>
              . The package is open source on{" "}
              <a href={MCP_SOURCE_URL} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
                GitHub
              </a>
              .
            </p>
          </div>
          <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:gap-x-10">
            {SAFEGUARDS.map(({ icon: Icon, title, body }) => (
              <div key={title} className="flex gap-4">
                <Icon className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
                <div>
                  <h3 className="font-medium tracking-tight">{title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{body}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="mt-20 grid grid-cols-1 gap-14 lg:grid-cols-2 lg:gap-16">
        <div aria-labelledby="settings">
          <h2 id="settings" className="text-2xl font-semibold tracking-tight">
            Settings
          </h2>
          <p className="mt-3 max-w-[60ch] text-base leading-relaxed text-muted-foreground">
            All optional. Set them in the <code className="font-mono text-[13px] text-foreground">env</code>{" "}
            block of your client&apos;s configuration.
          </p>
          <dl className="mt-8 space-y-6">
            {MCP_SETTINGS.map((setting) => (
              <div key={setting.name}>
                <dt className="font-mono text-[13px] text-foreground">{setting.name}</dt>
                <dd className="mt-1 text-sm leading-relaxed text-muted-foreground">
                  {setting.description} Default: {setting.defaultValue}.
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div aria-labelledby="limits">
          <h2 id="limits" className="text-2xl font-semibold tracking-tight">
            Limits and troubleshooting
          </h2>
          <div className="mt-8 space-y-6 text-sm leading-relaxed text-muted-foreground">
            <p>
              <span className="font-medium text-foreground">Server-side tools</span> take up to 10 files per call,{" "}
              {MAX_UPLOAD_LABEL} each and 150 MB together, with a per-IP limit of about 20 jobs a minute.
              Local tools have no limit beyond the file size setting.
            </p>
            <p>
              <span className="font-medium text-foreground">&quot;Outside the folders this server may access&quot;</span>{" "}
              means the PDF is not in your project. Move it there, or add its folder to PDFKIT_ALLOWED_DIRS.
            </p>
            <p>
              <span className="font-medium text-foreground">The server will not start on Windows.</span> Use{" "}
              <code className="font-mono text-[13px] text-foreground">cmd</code> as the command and{" "}
              <code className="font-mono text-[13px] text-foreground">/c npx -y {MCP_PACKAGE}</code> as its
              arguments.
            </p>
            <p>
              <span className="font-medium text-foreground">A password-protected PDF</span> works with Compress,
              OCR and the converters only after pdfkit_unlock. Your agent will ask you for the password; it is
              used for that one request and never appears in a tool result.
            </p>
            <p>
              Releases are published to{" "}
              <a href={MCP_NPM_URL} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
                npm
              </a>{" "}
              as {MCP_PACKAGE}. To pin a version, write it after the name, for example {MCP_PACKAGE}@0.1.0.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
