// Compatibility with Obsidian's HTML Viewer.
//
// Obsidian runs vault HTML same-origin, so pages reach the vault through
// `window.parent.app.vault.adapter`. Here the page runs in a sandboxed iframe
// with an opaque origin (it cannot touch bb's session or DOM). A shim injected
// into the page replaces `window.parent` with an object exposing that adapter,
// and forwards each call to the Vault page over postMessage.
import { dirname, normalisePath } from "./markdown";

/** Runs first inside the page. Kept as plain ES5 so it works in any page. */
const SHIM = `(function (vaultRoot) {
  var real = window.parent, seq = 0, pending = {};
  window.addEventListener("message", function (e) {
    var d = e.data;
    if (e.source !== real || !d || d.type !== "vault-bridge-result" || !pending[d.id]) return;
    var p = pending[d.id]; delete pending[d.id];
    if (d.error) p[1](new Error(d.error)); else p[0](d.result);
  });
  function call(op, args) {
    return new Promise(function (resolve, reject) {
      var id = ++seq; pending[id] = [resolve, reject];
      real.postMessage({ type: "vault-bridge", id: id, op: op, args: args }, "*");
    });
  }
  var adapter = {
    exists: function (path) { return call("exists", { path: path }); },
    read: function (path) { return call("read", { path: path }); },
    write: function (path, data) { return call("write", { path: path, data: String(data) }); },
    // Obsidian returns an app:// URL; here it is the vault's bb file preview URL.
    getResourcePath: function (path) {
      return vaultRoot + String(path).split("/").map(encodeURIComponent).join("/");
    }
  };
  var shimParent = {
    app: { vault: { adapter: adapter } },
    postMessage: function () { return real.postMessage.apply(real, arguments); }
  };
  try { Object.defineProperty(window, "parent", { value: shimParent, configurable: true }); } catch (e) {}
  // Relative links open in the Vault view instead of leaving it.
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    if (!a || a.target === "_blank") return;
    var href = a.getAttribute("href");
    if (!href || /^([a-z][a-z0-9+.-]*:|#|\\/\\/)/i.test(href)) return;
    e.preventDefault();
    call("open", { href: href });
  }, true);
})(__VAULT_ROOT__);`;

/**
 * Inserts `<base>` (so relative assets load from the vault preview) and the shim.
 * `vaultRootUrl` and `baseUrl` both end in "/": the vault folder and the page's folder.
 */
export function prepareHtml(html: string, baseUrl: string, vaultRootUrl: string): string {
  const shim = SHIM.replace("__VAULT_ROOT__", JSON.stringify(vaultRootUrl).replace(/</g, "\\u003c"));
  const head = `<base href="${baseUrl.replace(/"/g, "&quot;")}"><script>${shim}</script>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + head);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  return head + html;
}

export interface BridgeHandlers {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  open(path: string): void;
}

/** Vault-relative path for a link `href` written in the page at `pagePath`. */
export function resolveHref(pagePath: string, href: string): string {
  const clean = decodeURIComponent(href.split(/[?#]/)[0] ?? "");
  const dir = dirname(pagePath);
  return normalisePath(clean.startsWith("/") ? clean : dir ? `${dir}/${clean}` : clean);
}

/** Answers bridge calls from one iframe. Returns the listener's disposer. */
export function listenToBridge(frame: () => HTMLIFrameElement | null, pagePath: string, handlers: BridgeHandlers): () => void {
  const onMessage = async (event: MessageEvent) => {
    const win = frame()?.contentWindow;
    const msg = event.data as { type?: string; id?: number; op?: string; args?: { path?: unknown; data?: unknown; href?: unknown } };
    if (!win || event.source !== win || msg?.type !== "vault-bridge" || typeof msg.id !== "number") return;
    const reply = (result: unknown, error?: string) =>
      win.postMessage({ type: "vault-bridge-result", id: msg.id, result, error }, "*");
    try {
      const path = typeof msg.args?.path === "string" ? normalisePath(msg.args.path) : "";
      if (msg.op !== "open" && (path === "" || path.split("/").includes(".."))) throw new Error("Path must stay inside the vault");
      switch (msg.op) {
        case "exists":
          return reply(await handlers.exists(path));
        case "read":
          return reply(await handlers.read(path));
        case "write":
          await handlers.write(path, typeof msg.args?.data === "string" ? msg.args.data : "");
          return reply(null);
        case "open":
          if (typeof msg.args?.href === "string") handlers.open(resolveHref(pagePath, msg.args.href));
          return reply(null);
        default:
          throw new Error(`Unsupported vault call: ${String(msg.op)}`);
      }
    } catch (error) {
      reply(null, error instanceof Error ? error.message : String(error));
    }
  };
  const listener = (event: MessageEvent) => void onMessage(event);
  window.addEventListener("message", listener);
  return () => window.removeEventListener("message", listener);
}
