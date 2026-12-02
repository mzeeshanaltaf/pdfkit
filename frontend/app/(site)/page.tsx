import { ArrowRight, FolderX, Laptop, UserX } from "lucide-react";
import Link from "next/link";

import { ToolCard } from "@/components/landing/tool-card";
import { CodeBlock } from "@/components/mcp/code-block";
import { SiteJsonLd } from "@/components/seo/json-ld";
import { APP_DESCRIPTION, APP_NAME, APP_TAGLINE } from "@/lib/constants";
import { MCP_COMMAND } from "@/lib/mcp";
import { TOOLS } from "@/lib/tools";

const PRINCIPLES = [
  {
    icon: Laptop,
    title: "Your machine does the work",
    body: "Merging, splitting, rotating, organising, numbering and page-to-image conversion all happen in the browser tab. Nothing is uploaded.",
  },
  {
    icon: FolderX,
    title: "The server keeps nothing",
    body: "Compression, OCR, passwords, image extraction and the Word and Markdown converters need real tooling, so those files are sent, processed and deleted in the same request.",
  },
  {
    icon: UserX,
    title: "No account, no queue",
    body: "There is nothing to sign up for and no daily limit. Open a tool, drop a file, get the result.",
  },
];

export default function HomePage() {
  return (
    <>
      <section className="mx-auto w-full max-w-[1400px] px-4 pt-16 pb-10 sm:px-6 lg:pt-24">
        <div className="max-w-2xl">
          <h1 className="text-4xl font-semibold tracking-tighter text-balance md:text-5xl lg:text-6xl">
            {APP_TAGLINE}
          </h1>
          <p className="mt-5 max-w-[60ch] text-lg leading-relaxed text-muted-foreground">
            {APP_DESCRIPTION}
          </p>
        </div>
      </section>

      <section className="mx-auto w-full max-w-[1400px] px-4 pb-20 sm:px-6">
        <h2 className="sr-only">All tools</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {TOOLS.map((tool) => (
            <ToolCard key={tool.id} tool={tool} />
          ))}
        </div>
      </section>

      <section className="mx-auto w-full max-w-[1400px] px-4 pb-16 sm:px-6">
        <div className="grid grid-cols-1 gap-6 rounded-xl border border-border bg-card p-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-center md:gap-10 md:p-8">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">Working in a coding agent?</h2>
            <p className="mt-2 max-w-[52ch] text-sm leading-relaxed text-muted-foreground">
              Claude Code, Cursor, Codex and other MCP clients can run every tool on local files
              through the {APP_NAME} MCP server.
            </p>
            <Link
              href="/mcp"
              className="mt-4 inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-brand underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              Set up the MCP server
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
          <CodeBlock code={`claude mcp add pdfkit -- ${MCP_COMMAND}`} label="Claude Code install command" />
        </div>
      </section>

      <section className="border-t border-border bg-muted/40">
        <div className="mx-auto grid w-full max-w-[1400px] gap-10 px-4 py-16 sm:px-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:gap-16 lg:py-20">
          <h2 className="text-2xl font-semibold tracking-tight text-balance md:text-3xl">
            Built so your documents stay yours
          </h2>

          <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-1 lg:gap-7">
            {PRINCIPLES.map(({ icon: Icon, title, body }) => (
              <div key={title} className="flex gap-4">
                <Icon className="mt-0.5 size-5 shrink-0 text-brand" aria-hidden />
                <div>
                  <h3 className="font-medium tracking-tight">{title}</h3>
                  <p className="mt-1.5 max-w-[58ch] text-sm leading-relaxed text-muted-foreground">
                    {body}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <SiteJsonLd />
    </>
  );
}
