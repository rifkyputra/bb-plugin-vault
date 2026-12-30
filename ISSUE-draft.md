# Issue draft for: https://github.com/rifkyputra/bb-plugin-vault/issues/new

Title: **Syntax highlighting for fenced code blocks in the reading view**

---

The reading view renders fenced code blocks without any tokenization — no colors for ```` ```python ````, ```` ```js ````, etc. The note editor already highlights code (CodeMirror + `@codemirror/lang-markdown` + `language-data`), so the reading view is the only surface without it.

**Repro**

1. Open any note containing a fenced block with a language tag, e.g.:

   ````markdown
   ```python
   def hello():
       return "world"
   ```
   ````

2. Reading view: plain monospace, no tokens colored. Editor (Ctrl/Cmd+E): highlighted.

**Environment:** bb 0.52.1, plugin vault v0.1.0 (70a9dee), Linux.

**Suggested fix**

Add `rehype-highlight` to the existing ReactMarkdown pipeline in the reading view and ship a small hljs theme bound to light/dark. This is intentionally minimal — no Shiki/WASM, no new lazy-loading machinery:

- `src/Reading.tsx`: +2 lines (`import rehypeHighlight`, `rehypePlugins={[rehypeHighlight]}`)
- `app.css`: ~26 lines of `hljs-*` colors (GitHub light/dark), scoped to the plugin container and `.dark`
- deps: `rehype-highlight@7.0.2`, `highlight.js@11.11.2`

Fences without an info string are skipped cleanly (stay monospace). All 12 existing plugin tests pass with the patch.

I have this running as a local patch and would be happy to open a PR if you're open to it. Another option would be reusing bb core's fenced-code highlighter (`bb-code-highlight`, already used in chat messages), if the plugin SDK exposes it to plugins — that would keep theme consistency with the rest of bb.
