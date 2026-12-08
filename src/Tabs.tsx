// Right-hand panes: Outline, Backlinks and Properties, as in Obsidian's right sidebar.
import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { extractHeadings, extractLinks, noteTitle, resolveLink, stripFrontmatter } from "./markdown";
import { formatValue } from "./Reading";
import { setState, useVault } from "./store";
import { pathFromSubPath, useVaultActions, useVaultData } from "./actions";

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="p-3 text-xs text-muted-foreground">{children}</p>;
}

/** The open note's text: the editor's unsaved copy when it has one. */
function useCurrentContent(path: string | null): string | null {
  const live = useVault((s) => (s.live && s.live.path === path ? s.live.content : null));
  return live;
}

export function OutlineTab({ subPath }: { subPath: string }) {
  useVaultData();
  const path = pathFromSubPath(subPath);
  const content = useCurrentContent(path);
  const headings = useMemo(() => (content === null ? [] : extractHeadings(content)), [content]);
  if (!path) return <Empty>Open a note to see its outline.</Empty>;
  if (headings.length === 0) return <Empty>No headings in this note.</Empty>;
  const min = Math.min(...headings.map((h) => h.level));
  return (
    <ul className="p-2 text-[13px]">
      {headings.map((h, i) => (
        <li key={i}>
          <button
            type="button"
            className="w-full truncate rounded px-2 py-1 text-left text-foreground/85 hover:bg-accent"
            style={{ paddingLeft: 8 + (h.level - min) * 14 }}
            onClick={() => setState({ jump: { path, line: h.line, nonce: Date.now() } })}
          >
            {h.text}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function BacklinksTab({ subPath }: { subPath: string }) {
  useVaultData();
  const { openPath, followLink } = useVaultActions();
  const path = pathFromSubPath(subPath);
  const backlinks = useVault((s) => (path ? s.backlinks[path] : undefined));
  const files = useVault((s) => s.files);
  const indexed = useVault((s) => Object.keys(s.index).length > 0);
  const content = useCurrentContent(path);
  const outgoing = useMemo(() => {
    if (!path || content === null) return [];
    const seen = new Set<string>();
    return extractLinks(content)
      .filter((l) => !l.embed)
      .map((l) => ({ target: l.target, resolved: resolveLink(l.target, path, files) }))
      .filter((l) => {
        const key = l.resolved ?? l.target;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }, [path, content, files]);

  if (!path) return <Empty>Open a note to see its links.</Empty>;
  return (
    <div className="space-y-3 p-2 text-[13px]">
      <section>
        <h3 className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Linked mentions {backlinks ? `· ${backlinks.length}` : ""}
        </h3>
        {!indexed ? (
          <Empty>Indexing links…</Empty>
        ) : !backlinks || backlinks.length === 0 ? (
          <Empty>No notes link here.</Empty>
        ) : (
          <ul>
            {backlinks.map((p) => (
              <li key={p}>
                <NoteButton path={p} onClick={() => openPath(p)} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Outgoing links · {outgoing.length}</h3>
        {outgoing.length === 0 ? (
          <Empty>This note links nowhere.</Empty>
        ) : (
          <ul>
            {outgoing.map((l) => (
              <li key={l.resolved ?? l.target}>
                <NoteButton
                  path={l.resolved ?? l.target}
                  missing={!l.resolved}
                  onClick={() => void followLink(l.target, null, path)}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function NoteButton({ path, missing, onClick }: { path: string; missing?: boolean; onClick(): void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full flex-col rounded px-2 py-1 text-left hover:bg-accent" title={path}>
      <span className={cn("truncate", missing ? "text-muted-foreground italic" : "text-foreground")}>{noteTitle(path)}</span>
      {path.includes("/") ? <span className="truncate text-[11px] text-muted-foreground">{path.slice(0, path.lastIndexOf("/"))}</span> : null}
    </button>
  );
}

export function PropertiesTab({ subPath }: { subPath: string }) {
  useVaultData();
  const path = pathFromSubPath(subPath);
  const content = useCurrentContent(path);
  const data = useMemo(() => (content === null ? null : stripFrontmatter(content).data), [content]);
  if (!path) return <Empty>Open a note to see its properties.</Empty>;
  if (!data || Object.keys(data).length === 0) return <Empty>This note has no properties.</Empty>;
  return (
    <dl className="space-y-2 p-3 text-[13px]">
      {Object.entries(data).map(([key, value]) => (
        <div key={key}>
          <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{key}</dt>
          <dd className="break-words text-foreground">{formatValue(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
