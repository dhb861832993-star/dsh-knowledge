/**
 * Zero-dependency web clipping for dsh-knowledge phase 3.
 *
 * Fetches a URL, extracts the readable main content, and converts it to
 * Markdown — no npm packages: Node's built-in fetch + hand-rolled heuristics.
 *
 * Extraction strategy (readability-lite):
 *  1. decode the body (charset from Content-Type / <meta>, default utf-8)
 *  2. drop <script>/<style>/<noscript>/<svg>/<form>/<iframe>
 *  3. prefer <article>, then <main>, then [role=main], then the largest
 *     text-density container under <body> (a cheap "biggest blob" heuristic)
 *  4. walk the chosen subtree, emitting Markdown headings/links/code/lists
 *     and collapsing whitespace
 *
 * @module dsh-knowledge/clip
 */

const MAX_BYTES = 4 * 1024 * 1024; // 4 MiB safety ceiling for page bodies

/** Node names we drop entirely before extraction. */
const SKIP_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "FORM", "IFRAME", "TEMPLATE",
  "CANVAS", "VIDEO", "AUDIO", "OBJECT", "EMBED", "ASIDE", "FOOTER", "NAV"
]);

const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);
const BLOCK_TAGS = new Set([
  "P", "DIV", "SECTION", "ARTICLE", "MAIN", "HEADER", "BLOCKQUOTE",
  "PRE", "UL", "OL", "LI", "TABLE", "TR", "TD", "TH", "HR", "BR", "FIGCAPTION"
]);

/** Tiny DOM: parse the page into a tree of { tag, attrs, children, text }. */
function parseHtml(html) {
  const root = { tag: "#root", attrs: {}, children: [], text: "", parent: null };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<![^>]*>|<\/?([a-zA-Z][a-zA-Z0-9-]*)((?:\s[^<>]*?)?)\s*\/?>|([^<]+)/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const full = m[0];
    if (full.startsWith("<!--") || full.startsWith("<!")) continue;
    const tag = m[1];
    if (tag) {
      const isClose = /^<\//.test(full);
      const selfClose = /\/>$/.test(full) || ["br", "hr", "img", "input", "meta", "link"].includes(tag.toLowerCase());
      if (isClose) {
        // pop until matching tag (tolerant of mismatches)
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tag.toLowerCase() === tag.toLowerCase()) {
            stack.length = i;
            break;
          }
        }
      } else {
        const attrs = {};
        const attrRe = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]*))?/g;
        let am;
        const attrStr = m[2] ?? "";
        while ((am = attrRe.exec(attrStr)) !== null) {
          let v = am[2];
          if (v === undefined) v = "";
          else if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
          attrs[am[1].toLowerCase()] = v;
        }
        const node = { tag, attrs, children: [], text: "" };
        node.parent = stack[stack.length - 1];
        stack[stack.length - 1].children.push(node);
        if (!selfClose) stack.push(node);
      }
    } else {
      const text = m[3];
      if (text && stack.length > 0) {
        const cur = stack[stack.length - 1];
        if (cur.tag !== "script" && cur.tag !== "style") {
          cur.text += text;
        }
      }
    }
  }
  return root;
}

/** Flatten a subtree to visible text (used for density scoring). */
function textOf(node) {
  if (node.tag === "#root") return node.children.map(textOf).join(" ");
  if (SKIP_TAGS.has(node.tag.toUpperCase())) return "";
  let t = node.text;
  for (const c of node.children) t += " " + textOf(c);
  return t;
}

/** Text length of the visible text under a node. */
function textLength(node) {
  let n = 0;
  const walk = (nd) => {
    if (SKIP_TAGS.has(nd.tag.toUpperCase())) return;
    n += nd.text.length;
    for (const c of nd.children) walk(c);
  };
  walk(node);
  return n;
}

/**
 * Pick the best content container under body: prefer semantic tags, else the
 * subtree with the most text (the "biggest blob" heuristic).
 */
function pickContent(root) {
  const body = root.children.find((c) => c.tag.toLowerCase() === "body") ?? root;
  const semantic = [];
  const walk = (nd, depth) => {
    if (SKIP_TAGS.has(nd.tag.toUpperCase())) return;
    const t = nd.tag.toLowerCase();
    if (t === "article" || t === "main" || (nd.attrs.role === "main")) {
      semantic.push({ node: nd, score: textLength(nd) });
    }
    if (depth < 12) for (const c of nd.children) walk(c, depth + 1);
  };
  walk(body, 0);
  if (semantic.length > 0) {
    semantic.sort((a, b) => b.score - a.score);
    return semantic[0].node;
  }
  // Biggest blob: prefer BLOCK containers (p/div/section) with the most
  // visible text, not bare leaf nodes (which flatten everything into one run).
  let best = body;
  let bestLen = -1;
  const BLOCKY = new Set(["p", "div", "section", "article", "main", "ul", "ol", "table", "blockquote"]);
  const scan = (nd, depth) => {
    if (SKIP_TAGS.has(nd.tag.toUpperCase())) return;
    const len = textLength(nd);
    const tag = nd.tag.toLowerCase();
    if (len > bestLen && len > 200 && BLOCKY.has(tag)) {
      bestLen = len;
      best = nd;
    }
    if (depth < 12) for (const c of nd.children) scan(c, depth + 1);
  };
  for (const c of body.children) scan(c, 1);
  // If we found a blocky blob, go up to its nearest section/article/main
  // ancestor (if any) so headings around it are kept.
  let node = best;
  while (node !== body && node.tag !== "#root") {
    const t = node.tag.toLowerCase();
    if (t === "article" || t === "main" || t === "section") break;
    node = node.parent ?? body;
  }
  return node === body ? best : node;
}

/** Convert the chosen subtree to Markdown. */
function toMarkdown(node, depth = 0) {
  const out = [];
  const walk = (nd, d) => {
    if (SKIP_TAGS.has(nd.tag.toUpperCase())) return;
    const tag = nd.tag.toLowerCase();
    if (tag === "#root") {
      for (const c of nd.children) walk(c, d);
      return;
    }
    if (tag === "br") {
      out.push("");
      return;
    }
    if (tag === "hr") {
      out.push("---");
      return;
    }
    if (HEADING_TAGS.has(nd.tag.toUpperCase())) {
      const level = Math.min(6, Number(nd.tag[1]) + d);
      const txt = collapseWs(textOf(nd));
      if (txt) out.push(`${"#".repeat(level)} ${txt}`);
      return;
    }
    if (tag === "li") {
      const txt = inlineMarkdown(nd);
      if (txt) out.push(`- ${txt}`);
      return;
    }
    if (tag === "pre") {
      const txt = collapseWs(textOf(nd));
      if (txt) out.push("```\n" + txt + "\n```");
      return;
    }
    if (tag === "blockquote") {
      const txt = inlineMarkdown(nd);
      if (txt) out.push(`> ${txt}`);
      return;
    }
    if (tag === "img") {
      const alt = nd.attrs.alt ?? "";
      const src = nd.attrs.src ?? "";
      if (src) out.push(`![${alt}](${src})`);
      return;
    }
    if (tag === "p" || tag === "div" || tag === "section" || tag === "article" ||
        tag === "main" || tag === "header" || tag === "table" || tag === "tr" ||
        tag === "ul" || tag === "ol" || tag === "figure") {
      // Block container: walk children so nested blocks keep their own
      // structure. Text that sits directly in the container joins the run;
      // add a separator blank line around it.
      const ownText = collapseWs(nd.text);
      if (ownText) out.push(ownText);
      const before = out.length;
      for (const c of nd.children) walk(c, d);
      // Ensure the container ends with a blank separator when it produced
      // content but no child pushed a trailing blank.
      if (out.length > before && out[out.length - 1] !== "") out.push("");
      return;
    }
    // Remaining tags: inline content appends to the current line (or starts
    // one). Inline children like <a>/<strong>/<em>/<code> are flattened.
    const inline = inlineMarkdown(nd);
    if (inline) {
      if (out.length > 0 && out[out.length - 1] !== "") {
        out[out.length - 1] += inline;
      } else {
        out.push(inline);
      }
    }
    return;
  };
  walk(node, 0);
  // Collapse runs of blank lines and trim.
  const lines = out.map((l) => (l === "" ? "" : l.replace(/\s+/g, " ").trim()));
  const cleaned = [];
  for (const l of lines) {
    if (l === "" && (cleaned.length === 0 || cleaned[cleaned.length - 1] === "")) continue;
    cleaned.push(l);
  }
  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === "") cleaned.pop();
  return cleaned.join("\n");
}

/**
 * Flatten a subtree into inline Markdown (used inside paragraphs/lists):
 * text, links, bold/italic/code, images. Block-level children are joined
 * with a space.
 */
function inlineMarkdown(node, depth = 0) {
  if (depth > 24) return "";
  const tag = node.tag.toLowerCase();
  if (tag === "#root") {
    return node.children.map((c) => inlineMarkdown(c, depth + 1)).filter(Boolean).join(" ");
  }
  if (SKIP_TAGS.has(node.tag.toUpperCase())) return "";
  const own = collapseWs(node.text);
  if (tag === "a") {
    const txt = inlineChildren(node, depth + 1) || own;
    const href = node.attrs.href ?? "";
    if (txt && href && !href.startsWith("#")) return `[${txt}](${href})`;
    return txt;
  }
  if (tag === "strong" || tag === "b") {
    const txt = inlineChildren(node, depth + 1) || own;
    return txt ? `**${txt}**` : "";
  }
  if (tag === "em" || tag === "i") {
    const txt = inlineChildren(node, depth + 1) || own;
    return txt ? `*${txt}*` : "";
  }
  if (tag === "code") {
    const txt = collapseWs(node.text);
    return txt ? `\`${txt}\`` : "";
  }
  if (tag === "img") {
    const alt = node.attrs.alt ?? "";
    const src = node.attrs.src ?? "";
    return src ? `![${alt}](${src})` : "";
  }
  if (tag === "br") return " ";
  if (tag === "p" || tag === "div" || tag === "li" || tag === "span" ||
      tag === "section" || tag === "article" || tag === "main" || tag === "blockquote") {
    const parts = [];
    if (own) parts.push(own);
    for (const c of node.children) {
      const sub = inlineMarkdown(c, depth + 1);
      if (sub) parts.push(sub);
    }
    return parts.filter(Boolean).join(" ");
  }
  // default inline
  const parts = [];
  if (own) parts.push(own);
  for (const c of node.children) {
    const sub = inlineMarkdown(c, depth + 1);
    if (sub) parts.push(sub);
  }
  return parts.filter(Boolean).join(" ");
}

/** Inline-markdown of a node's CHILDREN (not the node itself). */
function inlineChildren(node, depth) {
  if (depth > 24) return "";
  const parts = [];
  for (const c of node.children) {
    const sub = inlineMarkdown(c, depth + 1);
    if (sub) parts.push(sub);
  }
  return parts.filter(Boolean).join(" ");
}

function collapseWs(s) {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

/** Decode a response body given charset hints. */
function decodeBody(buf, charset) {
  const name = (charset ?? "utf-8").toLowerCase().replace(/["']/g, "").trim();
  const label = name === "gb2312" || name === "gbk" ? "gbk" : name;
  try {
    return new TextDecoder(label).decode(buf);
  } catch {
    return new TextDecoder("utf-8").decode(buf);
  }
}

/**
 * Clip a URL: fetch, extract main content, convert to Markdown.
 * @param url - the page URL.
 * @param maxBytes - optional cap (default 4 MiB).
 * @returns { ok, title?, markdown?, url?, error? }
 */
export async function clipUrl(url, maxBytes = MAX_BYTES) {
  let res;
  try {
    res = await fetch(url, {
      redirect: "follow",
      headers: {
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 dsh-knowledge/0.1",
        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
      }
    });
  } catch (e) {
    return { ok: false, error: `fetch failed: ${e.message ?? e}` };
  }
  if (!res.ok) {
    return { ok: false, error: `HTTP ${res.status} ${res.statusText}` };
  }
  const contentType = res.headers.get("content-type") ?? "";
  const charsetMatch = /charset=([^;\s]+)/i.exec(contentType);
  let charset = charsetMatch ? charsetMatch[1] : null;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) {
    return { ok: false, error: `page too large (${buf.length} bytes > ${maxBytes} cap)` };
  }
  let html = decodeBody(buf, charset);
  // charset may be declared in <meta> — re-decode if it differs.
  const metaCharset = /<meta[^>]+charset=["']?([a-zA-Z0-9-]+)/i.exec(html);
  if (metaCharset && metaCharset[1].toLowerCase() !== (charset ?? "utf-8").toLowerCase()) {
    html = decodeBody(buf, metaCharset[1]);
  }
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? collapseWs(titleMatch[1]) : "";
  const root = parseHtml(html);
  const content = pickContent(root);
  const markdown = toMarkdown(content);
  if (markdown.trim() === "") {
    return { ok: false, error: "no readable content extracted (page may be JS-rendered)" };
  }
  return { ok: true, title, markdown, url };
}

/** Escape a LIKE pattern (%, _ and backslash). */
export function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

// Exported for self-tests (the fetch path is exercised via kb_add_url).
export { parseHtml, pickContent, toMarkdown, textLength };
