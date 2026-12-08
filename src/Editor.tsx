// The note editor: CodeMirror 6 on the raw Markdown, styled to read like
// Obsidian's source mode. The text is never re-serialised, so files edited
// here, in Obsidian and by agents keep their exact formatting.
import { useEffect, useRef } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, placeholder, drawSelection, highlightActiveLine } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { autocompletion, closeBrackets, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { tags } from "@lezer/highlight";
import { noteTitle, parseLinkText } from "./markdown";
import { getState } from "./store";

const highlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.6em", fontWeight: "700" },
  { tag: tags.heading2, fontSize: "1.4em", fontWeight: "700" },
  { tag: tags.heading3, fontSize: "1.2em", fontWeight: "650" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: "650" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, color: "var(--primary)" },
  { tag: tags.url, color: "var(--muted-foreground)" },
  { tag: [tags.processingInstruction, tags.meta], color: "var(--muted-foreground)" },
  { tag: tags.monospace, fontFamily: "var(--font-mono, ui-monospace, monospace)" },
  { tag: tags.quote, color: "var(--muted-foreground)" },
  { tag: tags.keyword, color: "var(--primary)" },
  { tag: [tags.string, tags.regexp], color: "color-mix(in oklab, var(--primary) 70%, var(--foreground))" },
  { tag: tags.comment, color: "var(--muted-foreground)", fontStyle: "italic" },
]);

const theme = EditorView.theme({
  "&": { fontSize: "15px", backgroundColor: "transparent", color: "var(--foreground)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.65", overflow: "visible" },
  ".cm-content": { maxWidth: "720px", margin: "0 auto", padding: "8px 24px 40vh", caretColor: "var(--foreground)" },
  ".cm-activeLine": { backgroundColor: "color-mix(in oklab, var(--foreground) 4%, transparent)" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "color-mix(in oklab, var(--primary) 25%, transparent) !important",
  },
  ".cm-tooltip": { backgroundColor: "var(--popover, var(--card))", border: "1px solid var(--border)", borderRadius: "8px" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--accent)", color: "var(--accent-foreground)" },
  ".cm-wikilink": { color: "var(--primary)", cursor: "pointer" },
});

/** `[[` autocomplete over every file in the vault. */
function wikilinkCompletion(context: CompletionContext): CompletionResult | null {
  const before = context.matchBefore(/!?\[\[[^\]\n|#]*/);
  if (!before) return null;
  const start = before.text.indexOf("[[") + 2;
  const { files, config } = getState();
  const close = context.state.sliceDoc(context.pos, context.pos + 2) === "]]" ? "" : "]]";
  return {
    from: before.from + start,
    options: files.map((path) => {
      const isNote = path.toLowerCase().endsWith(".md");
      const title = isNote ? noteTitle(path) : path.slice(path.lastIndexOf("/") + 1);
      // Obsidian inserts the shortest unique name; the full path when the name repeats.
      const unique = files.filter((p) => noteTitle(p) === noteTitle(path)).length === 1;
      const insert = unique ? title : isNote ? path.slice(0, -3) : path;
      return {
        label: title,
        detail: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
        apply: config.useMarkdownLinks ? insert : insert + close,
        type: isNote ? "text" : "variable",
      };
    }),
    validFor: /^[^\]\n|#]*$/,
  };
}

/** The wikilink under a document position, if any. */
function wikilinkAt(view: EditorView, pos: number): string | null {
  const line = view.state.doc.lineAt(pos);
  const offset = pos - line.from;
  for (const m of line.text.matchAll(/!?\[\[([^\]\n]+?)\]\]/g)) {
    if (offset >= m.index! && offset <= m.index! + m[0].length) return m[1]!;
  }
  return null;
}

export function Editor(props: {
  path: string;
  initial: string;
  onChange(content: string): void;
  onFollowLink(target: string, heading: string | null): void;
  jumpToLine: number | null;
  jumpNonce: number;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;

  useEffect(() => {
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: props.initial,
        extensions: [
          history(),
          drawSelection(),
          highlightActiveLine(),
          closeBrackets(),
          EditorView.lineWrapping,
          markdown({ base: markdownLanguage, codeLanguages: languages }),
          syntaxHighlighting(highlight),
          autocompletion({ override: [wikilinkCompletion], icons: false }),
          keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
          placeholder("Start writing…"),
          theme,
          EditorView.updateListener.of((update) => {
            if (update.docChanged) callbacks.current.onChange(update.state.doc.toString());
          }),
          EditorView.domEventHandlers({
            mousedown(event, v) {
              if (!(event.metaKey || event.ctrlKey)) return false;
              const pos = v.posAtCoords({ x: event.clientX, y: event.clientY });
              const raw = pos === null ? null : wikilinkAt(v, pos);
              if (!raw) return false;
              event.preventDefault();
              const ref = parseLinkText(raw);
              callbacks.current.onFollowLink(ref.target, ref.heading);
              return true;
            },
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // A new path mounts a new editor (the parent keys on it); `initial` is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const editor = view.current;
    if (!editor || props.jumpToLine === null) return;
    const lineNo = Math.min(props.jumpToLine + 1, editor.state.doc.lines);
    const line = editor.state.doc.line(lineNo);
    editor.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "start", yMargin: 24 }) });
    editor.focus();
  }, [props.jumpToLine, props.jumpNonce]);

  return <div ref={host} />;
}
