// Pure Markdown helpers shared by the backend and the frontend.
// No bb, DOM or Node imports: both bundles include this file.
import { parse as parseYaml } from "yaml";

export interface LinkRef {
  /** Link target as written, without alias or heading: "folder/Note". */
  target: string;
  /** Heading after `#`, or null. */
  heading: string | null;
  /** Alias after `|`, or null. */
  alias: string | null;
  /** True for `![[...]]` embeds and `![](...)` images. */
  embed: boolean;
}

export interface Heading {
  level: number;
  text: string;
  /** Zero-based line number in the full file. */
  line: number;
}

const WIKILINK = /(!?)\[\[([^\]\n]+?)\]\]/g;
const MD_LINK = /(!?)\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const FENCE = /^\s*(```|~~~)/;

/** Splits `Note#Heading|Alias` into its parts. */
export function parseLinkText(raw: string, embed = false): LinkRef {
  let rest = raw.trim();
  let alias: string | null = null;
  const pipe = rest.indexOf("|");
  if (pipe >= 0) {
    alias = rest.slice(pipe + 1).trim() || null;
    rest = rest.slice(0, pipe);
  }
  let heading: string | null = null;
  const hash = rest.indexOf("#");
  if (hash >= 0) {
    heading = rest.slice(hash + 1).trim() || null;
    rest = rest.slice(0, hash);
  }
  return { target: rest.trim(), heading, alias, embed };
}

/** Replaces fenced code blocks and inline code with spaces so links inside them are ignored. */
function maskCode(content: string): string {
  const lines = content.split("\n");
  let inFence = false;
  const masked = lines.map((line) => {
    if (FENCE.test(line)) {
      inFence = !inFence;
      return "";
    }
    return inFence ? "" : line.replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length));
  });
  return masked.join("\n");
}

/** Every wikilink and local Markdown link in a note, in document order. */
export function extractLinks(content: string): LinkRef[] {
  const text = maskCode(stripFrontmatter(content).body);
  const links: Array<LinkRef & { index: number }> = [];
  for (const m of text.matchAll(WIKILINK)) {
    links.push({ ...parseLinkText(m[2]!, m[1] === "!"), index: m.index! });
  }
  for (const m of text.matchAll(MD_LINK)) {
    const href = m[2]!;
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#")) continue;
    let decoded = href;
    try {
      decoded = decodeURIComponent(href);
    } catch {
      // keep the raw href
    }
    const ref = parseLinkText(decoded, m[1] === "!");
    links.push({ ...ref, alias: null, index: m.index! });
  }
  return links
    .filter((l) => l.target !== "")
    .sort((a, b) => a.index - b.index)
    .map(({ index: _index, ...link }) => link);
}

/** ATX headings outside code blocks and frontmatter. */
export function extractHeadings(content: string): Heading[] {
  const { bodyStartLine } = stripFrontmatter(content);
  const lines = content.split("\n");
  const headings: Heading[] = [];
  let inFence = false;
  for (let i = bodyStartLine; i < lines.length; i++) {
    const line = lines[i]!;
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) headings.push({ level: m[1]!.length, text: m[2]!, line: i });
  }
  return headings;
}

export interface Frontmatter {
  /** Parsed YAML properties, or null when there is no frontmatter or it does not parse. */
  data: Record<string, unknown> | null;
  /** The raw YAML text between the fences, or null. */
  raw: string | null;
  /** The note text after the frontmatter. */
  body: string;
  /** Zero-based line where the body starts. */
  bodyStartLine: number;
}

export function stripFrontmatter(content: string): Frontmatter {
  const m = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
  if (!m) return { data: null, raw: null, body: content, bodyStartLine: 0 };
  let data: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = parseYaml(m[1]!);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = null;
  }
  return {
    data,
    raw: m[1]!,
    body: content.slice(m[0].length),
    bodyStartLine: m[0].split("\n").length - 1,
  };
}

// ---------------------------------------------------------------------------
// Link resolution

const NOTE_EXT = ".md";

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

/** File name without `.md`; other extensions are kept, as Obsidian shows them. */
export function noteTitle(path: string): string {
  const name = basename(path);
  return name.toLowerCase().endsWith(NOTE_EXT) ? name.slice(0, -NOTE_EXT.length) : name;
}

/** Number of leading folder segments two paths share. */
function sharedDepth(a: string, b: string): number {
  const pa = dirname(a).split("/");
  const pb = dirname(b).split("/");
  let n = 0;
  while (n < pa.length && n < pb.length && pa[n] === pb[n] && pa[n] !== "") n++;
  return n;
}

/**
 * Resolves a link target to a vault path the way Obsidian does, or returns null.
 *
 * Order: an exact vault path (with or without `.md`), then a path relative to the
 * linking note's folder, then every file whose name matches. Obsidian links
 * "shortest path when possible", so a bare name usually has one match; when it
 * has several, pick the candidate that shares the most folders with `fromPath`,
 * then the shortest path, then alphabetical order so the result is stable.
 */
export function resolveLink(
  target: string,
  fromPath: string,
  paths: readonly string[],
): string | null {
  const slashed = target.replace(/\\/g, "/");
  const clean = slashed.replace(/^\.?\//, "");
  if (clean === "") return null;
  // `./x` and `../x` are relative to the linking note, so try that first.
  const explicitlyRelative = /^\.\.?\//.test(slashed);
  const lower = new Map(paths.map((p) => [p.toLowerCase(), p]));
  const withExt = (p: string) => (/\.[a-z0-9]+$/i.test(p) && !p.toLowerCase().endsWith(NOTE_EXT) ? [p, p + NOTE_EXT] : [p + NOTE_EXT, p]);

  const dir = dirname(fromPath);
  const relative = () => {
    for (const candidate of withExt(dir ? `${dir}/${slashed}` : slashed)) {
      const hit = lower.get(normalisePath(candidate).toLowerCase());
      if (hit) return hit;
    }
    return null;
  };
  if (explicitlyRelative) {
    const hit = relative();
    if (hit) return hit;
  }
  for (const candidate of withExt(clean)) {
    const hit = lower.get(candidate.toLowerCase());
    if (hit) return hit;
  }
  if (dir !== "") {
    const hit = relative();
    if (hit) return hit;
  }
  const wanted = withExt(basename(clean)).map((n) => n.toLowerCase());
  const suffix = clean.includes("/") ? clean.toLowerCase() : null;
  const matches = paths.filter((p) => {
    const lp = p.toLowerCase();
    if (!wanted.includes(basename(lp))) return false;
    return suffix === null || withExt(suffix).some((s) => lp.endsWith("/" + s.toLowerCase()) || lp === s.toLowerCase());
  });
  if (matches.length === 0) return null;
  return matches.sort(
    (a, b) =>
      sharedDepth(b, fromPath) - sharedDepth(a, fromPath) ||
      a.length - b.length ||
      a.localeCompare(b),
  )[0]!;
}

/** Collapses `.` and `..` segments. */
export function normalisePath(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** Where a new note named `name` goes, following `.obsidian/app.json`. */
export function newNotePath(
  name: string,
  config: { newFileLocation?: string; newFileFolderPath?: string },
  currentPath: string | null,
): string {
  const file = name.toLowerCase().endsWith(NOTE_EXT) ? name : name + NOTE_EXT;
  if (file.includes("/")) return normalisePath(file);
  let folder = "";
  if (config.newFileLocation === "folder") folder = config.newFileFolderPath ?? "";
  else if (config.newFileLocation === "current" && currentPath) folder = dirname(currentPath);
  return normalisePath(folder ? `${folder}/${file}` : file);
}
