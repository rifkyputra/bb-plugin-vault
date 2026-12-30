// Reading view: renders a note the way Obsidian's reading mode does, for the
// syntax this vault uses: wikilinks, image embeds, callouts and properties.
import { isValidElement, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { noteTitle, parseLinkText, stripFrontmatter } from "./markdown";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

/**
 * Rewrites `[[x]]` and `![[x]]` as Markdown links with private schemes so
 * react-markdown parses them; fenced and inline code are left untouched.
 */
export function wikilinksToMarkdown(body: string): string {
  let inFence = false;
  return body
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line
        .split(/(`[^`\n]*`)/)
        .map((part, i) =>
          i % 2 === 1
            ? part
            : part.replace(/(!?)\[\[([^\]\n]+?)\]\]/g, (_m, bang: string, raw: string) => {
                const ref = parseLinkText(raw, bang === "!");
                const href = `${ref.embed ? "vault-embed" : "wikilink"}:${encodeURIComponent(raw)}`;
                const label = (ref.alias ?? (ref.heading ? `${ref.target} › ${ref.heading}` : ref.target)).replace(/[[\]]/g, "");
                return ref.embed ? `![${label}](${href})` : `[${label}](${href})`;
              }),
        )
        .join("");
    })
    .join("\n");
}

function urlTransform(url: string): string {
  if (url.startsWith("wikilink:") || url.startsWith("vault-embed:")) return url;
  return defaultUrlTransform(url);
}

type MdNode = { type: string; value?: string; children?: MdNode[]; data?: Record<string, unknown> };

/** Turns `> [!note] Title` blockquotes into callouts, as Obsidian does. */
function remarkCallouts() {
  return (tree: MdNode) => {
    const walk = (node: MdNode) => {
      if (node.type === "blockquote") {
        const para = node.children?.[0];
        const first = para?.type === "paragraph" ? para.children?.[0] : undefined;
        const m = first?.type === "text" ? /^\[!([\w-]+)\]([+-]?)[ \t]*([^\n]*)\n?/.exec(first.value ?? "") : null;
        if (m && first) {
          const kind = m[1]!.toLowerCase();
          first.value = (first.value ?? "").slice(m[0].length);
          node.data = {
            hProperties: { className: `callout callout-${kind}`, "data-callout": kind, "data-title": m[3] || kind[0]!.toUpperCase() + kind.slice(1) },
          };
        }
      }
      node.children?.forEach(walk);
    };
    walk(tree);
  };
}

interface MermaidApi {
  initialize(config: Record<string, unknown>): void;
  render(id: string, code: string): Promise<{ svg: string }>;
}

let mermaidLoader: Promise<MermaidApi> | null = null;

/** Loads Mermaid once, from the plugin's own HTTP route, on the first diagram. */
function loadMermaid(): Promise<MermaidApi> {
  mermaidLoader ??= new Promise<MermaidApi>((resolve, reject) => {
    const existing = (window as unknown as { mermaid?: MermaidApi }).mermaid;
    if (existing) return resolve(existing);
    const script = document.createElement("script");
    script.src = "/api/v1/plugins/vault/http/mermaid.js";
    script.async = true;
    script.onload = () => {
      const api = (window as unknown as { mermaid?: MermaidApi }).mermaid;
      if (api) resolve(api);
      else reject(new Error("Mermaid did not load"));
    };
    script.onerror = () => {
      mermaidLoader = null;
      script.remove();
      reject(new Error("Mermaid could not be downloaded"));
    };
    document.head.appendChild(script);
  });
  return mermaidLoader;
}

/** A ```mermaid block drawn as a diagram, as Obsidian's reading view does. */
function Mermaid({ code }: { code: string }) {
  const id = "vault-mermaid-" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        const dark = document.documentElement.classList.contains("dark");
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default" });
        const result = await mermaid.render(id, code);
        if (live) setSvg(result.svg);
      } catch (cause) {
        if (live) setError(cause instanceof Error ? cause.message : String(cause));
      }
    })();
    return () => {
      live = false;
    };
  }, [id, code]);
  if (error) {
    return (
      <div className="vault-mermaid-error">
        <p>Mermaid could not draw this diagram: {error.split("\n")[0]}</p>
        <pre>
          <code>{code}</code>
        </pre>
      </div>
    );
  }
  if (!svg) return <div className="text-sm text-muted-foreground">Drawing diagram…</div>;
  // securityLevel "strict" makes mermaid sanitise the SVG it returns.
  return <div className="vault-mermaid" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function Properties({ data }: { data: Record<string, unknown> }) {
  const entries = Object.entries(data);
  if (entries.length === 0) return null;
  return (
    <div className="vault-properties">
      {entries.map(([key, value]) => (
        <div key={key} className="vault-property">
          <span className="vault-property-key">{key}</span>
          <span className="vault-property-value">{formatValue(value)}</span>
        </div>
      ))}
    </div>
  );
}

export function formatValue(value: unknown): ReactNode {
  if (Array.isArray(value)) {
    return (
      <span className="flex flex-wrap gap-1">
        {value.map((v, i) => (
          <span key={i} className="vault-pill">
            {typeof v === "object" ? JSON.stringify(v) : String(v)}
          </span>
        ))}
      </span>
    );
  }
  if (value === null || value === undefined) return <span className="text-muted-foreground">empty</span>;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function Embed(props: {
  raw: string;
  resolve(target: string): string | null;
  loadImage(path: string): Promise<string>;
  onOpen(target: string, heading: string | null): void;
}) {
  const ref = parseLinkText(props.raw, true);
  const path = props.resolve(ref.target);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!path || !IMAGE_EXT.test(path)) return;
    let live = true;
    props.loadImage(path).then(
      (url) => live && setSrc(url),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  if (path && IMAGE_EXT.test(path)) {
    // Obsidian sizes images with `![[pic.png|300]]`.
    const width = ref.alias && /^\d+$/.test(ref.alias) ? Number(ref.alias) : undefined;
    if (failed) return <span className="text-destructive">Cannot load {ref.target}</span>;
    return src ? <img src={src} alt={ref.target} width={width} className="vault-embed-image" /> : <span className="text-muted-foreground">Loading {ref.target}…</span>;
  }
  // Note transclusion is phase 2; show a link to the note meanwhile.
  return (
    <a className={path ? "vault-link" : "vault-link vault-link-missing"} onClick={() => props.onOpen(ref.target, ref.heading)}>
      ↳ {path ? noteTitle(path) : ref.target}
    </a>
  );
}

export function Reading(props: {
  content: string;
  resolve(target: string): string | null;
  loadImage(path: string): Promise<string>;
  onOpen(target: string, heading: string | null): void;
  /** Zero-based file line of a heading to scroll to (from the Outline). */
  jumpToLine: number | null;
  jumpNonce: number;
}) {
  const { data, body, bodyStartLine } = stripFrontmatter(props.content);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (props.jumpToLine === null) return;
    const target = root.current?.querySelector(`[data-line="${props.jumpToLine}"]`);
    target?.scrollIntoView({ block: "start" });
  }, [props.jumpToLine, props.jumpNonce]);
  type HeadingProps = { node?: { position?: { start: { line: number } } }; children?: ReactNode };
  const heading =
    (Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") =>
    ({ node, children }: HeadingProps) => {
      // react-markdown lines are 1-based within the body; the Outline uses 0-based file lines.
      const line = node?.position ? node.position.start.line - 1 + bodyStartLine : undefined;
      return <Tag data-line={line}>{children}</Tag>;
    };
  return (
    <div className="vault-reading" ref={root}>
      {data ? <Properties data={data} /> : null}
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkCallouts]}
        rehypePlugins={[rehypeHighlight]}
        urlTransform={urlTransform}
        components={{
          h1: heading("h1"),
          h2: heading("h2"),
          h3: heading("h3"),
          h4: heading("h4"),
          h5: heading("h5"),
          h6: heading("h6"),
          pre({ children }) {
            const child = Array.isArray(children) ? children[0] : children;
            if (isValidElement(child)) {
              const el = child as ReactElement<{ className?: string; children?: ReactNode }>;
              if (/\blanguage-mermaid\b/.test(el.props.className ?? "")) {
                return <Mermaid code={String(el.props.children ?? "").replace(/\n$/, "")} />;
              }
            }
            return <pre>{children}</pre>;
          },
          a({ href, children }) {
            if (href?.startsWith("wikilink:")) {
              const ref = parseLinkText(decodeURIComponent(href.slice("wikilink:".length)));
              const exists = props.resolve(ref.target) !== null;
              return (
                <a
                  href="#"
                  className={exists ? "vault-link" : "vault-link vault-link-missing"}
                  onClick={(e) => {
                    e.preventDefault();
                    props.onOpen(ref.target, ref.heading);
                  }}
                >
                  {children}
                </a>
              );
            }
            const local = href && !/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith("#");
            if (local) {
              const ref = parseLinkText(decodeURIComponent(href));
              return (
                <a
                  href="#"
                  className="vault-link"
                  onClick={(e) => {
                    e.preventDefault();
                    props.onOpen(ref.target, ref.heading);
                  }}
                >
                  {children}
                </a>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            );
          },
          img({ src, alt }) {
            const url = typeof src === "string" ? src : "";
            if (url.startsWith("vault-embed:")) {
              return <Embed raw={decodeURIComponent(url.slice("vault-embed:".length))} resolve={props.resolve} loadImage={props.loadImage} onOpen={props.onOpen} />;
            }
            if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) {
              return <Embed raw={decodeURIComponent(url)} resolve={props.resolve} loadImage={props.loadImage} onOpen={props.onOpen} />;
            }
            return <img src={url} alt={alt ?? ""} className="vault-embed-image" />;
          },
          blockquote({ node: _node, children, ...rest }) {
            const r = rest as Record<string, unknown>;
            const kind = r["data-callout"] as string | undefined;
            if (!kind) return <blockquote>{children}</blockquote>;
            return (
              <div className={`callout callout-${kind}`} data-callout={kind}>
                <div className="callout-title">{r["data-title"] as string}</div>
                <div className="callout-content">{children}</div>
              </div>
            );
          },
        }}
      >
        {wikilinksToMarkdown(body)}
      </ReactMarkdown>
    </div>
  );
}
