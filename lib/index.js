import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, normalize, resolve, isAbsolute } from "node:path";

/**
 * dsh-knowledge host half: a zero-dependency local knowledge base for
 * DeepSeek Harness. Phase 1 — document KB:
 *
 *  - kb_add    ingest a file or folder (md/txt/json/code/...) into the store
 *  - kb_search full-text search over the FTS5 index (BM25), returning chunks
 *              with their source path, title and line span
 *  - kb_stats  size of the KB, doc/chunk counts
 *  - kb_list   list ingested documents (with mtime/size/kind)
 *
 * Storage: a single SQLite file under the DSH home dir
 * ($DSH_HOME/knowledge/kb.sqlite, default ~/.dsh/knowledge/kb.sqlite) built
 * with Node's built-in `node:sqlite` — zero npm dependencies, fully offline,
 * same engine DSH itself uses for session search. Chinese-friendly: the FTS5
 * table uses the `trigram` tokenizer, so CJK queries match without an
 * external word segmenter.
 *
 * @module dsh-knowledge
 */

const KB_SUBDIR = "knowledge";
const KB_FILE = "kb.sqlite";

/** Chunk sizing: keep chunks comfortably inside the model context window. */
const CHUNK_MAX_LEN = 800; // chars per chunk
const CHUNK_OVERLAP = 120; // chars of overlap between neighbours

/** Kinds by extension (everything else text-ish is treated as 'text'). */
const KIND_BY_EXT = {
  ".md": "markdown",
  ".markdown": "markdown",
  ".txt": "text",
  ".json": "json",
  ".jsonl": "jsonl",
  ".js": "code",
  ".mjs": "code",
  ".cjs": "code",
  ".ts": "code",
  ".tsx": "code",
  ".jsx": "code",
  ".py": "code",
  ".cs": "code",
  ".cpp": "code",
  ".h": "code",
  ".hpp": "code",
  ".c": "code",
  ".java": "code",
  ".yml": "code",
  ".yaml": "code",
  ".xml": "code",
  ".html": "code",
  ".css": "code",
  ".ps1": "code",
  ".sh": "code",
  ".bat": "code",
  ".cmd": "code",
  ".ini": "text",
  ".cfg": "text",
  ".conf": "text",
  ".log": "text",
  ".sql": "code",
  ".csv": "text",
  ".tsv": "text",
  ".gitignore": "text",
  ".editorconfig": "text"
};

/** Hard binary suffixes we refuse to read as text. */
const BINARY_EXTS = new Set([
  ".exe", ".dll", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp",
  ".pdf", ".zip", ".7z", ".rar", ".gz", ".tar", ".glb", ".bin", ".wasm",
  ".db", ".sqlite", ".mdf", ".pdb"
]);

/** Text injected into every assembled system prompt. */
const KB_SECTION_TEXT = `You have a LOCAL KNOWLEDGE BASE (\`dsh-knowledge\`) — an offline, full-text index of documents the user has imported (markdown, notes, configs, source code). Use it whenever the answer may live in the user's own files or past notes.

WHEN TO USE IT:
- The user asks about something that sounds like their own material: their notes, a project's docs/README, configs, past decisions, previously imported files.
- The user says things like "查一下知识库", "按我笔记里的说法", "上次我们是怎么解决的".
- You are unsure whether an answer is covered by the user's own documents — a quick \`kb_search\` is cheap and grounded.

HOW TO USE IT:
1. Call \`kb_search\` with a concise query (keywords work best; Chinese and English both supported).
2. Read the returned chunks; each carries the source path, title and line span.
3. Answer from the chunks; ALWAYS cite the source path (\`来源: <path> 第 <n> 行\` or \`来源: <path>\`). Never present retrieved text as your own knowledge — attribute it.
4. If the search returns nothing useful, say so plainly ("知识库中没有相关内容") and answer from general knowledge instead. Do not fabricate file paths.
5. To grow the KB, call \`kb_add\` with a file or folder path (relative to the workspace or absolute). Importing folders recursively is supported. Then \`kb_search\` again to confirm the material is findable.
6. \`kb_stats\` shows what is currently in the KB — useful before promising the user something is "in the knowledge base".

EXPERIENCE LIBRARY (phase 2) — ACTIVELY capture hard-won knowledge, never wait to be asked:
- When this conversation produces a REUSABLE solution — you fixed a bug, a config finally worked, a tricky setup succeeded, a workflow was validated (especially after debugging or trial-and-error) — call \`kb_remember\` ON YOUR OWN in the same reply, right after the answer. Distill the problem and the concrete working solution (commands, config keys, exact steps, gotchas) into a concise, self-contained entry.
- Do NOT spam: only record genuinely reusable experiences, not routine Q&A or chit-chat. One call per solved problem is right.
- The user can also ask explicitly ("记一下", "把这个存进知识库") — same behavior.
- \`kb_ingest_session\` reads PAST session logs (call with no args to list, or with sessionId for a transcript) — use it to backfill the experience library from earlier conversations.
- \`kb_experiences\` lists recorded experiences. Experience entries are searched by \`kb_search\` just like documents.

WEB PANEL (phase 3) — interactive knowledge-base browser:
- When the user wants to BROWSE or SEARCH the knowledge base interactively ("知识库面板", "打开知识库", "搜一下知识库里的东西"), emit a fenced block with the language tag \`kbquery\` containing a JSON spec, e.g.:
\`\`\`kbquery
{"placeholder":"搜索知识库…"}
\`\`\`
- The client renders a live search panel (input + result cards + click-to-open). You can pre-fill the search with \`{"q":"UE4.27 MCP"}\`.
- Also use \`kbquery\` when the user asks for a browsable overview of what is in the KB.

GALAXY GRAPH (phase 4) — knowledge graph (Obsidian style):
- The knowledge graph 🌌 entry is a draggable button docked bottom-right, just above the netease art-library icon (not on ordinary chat as a stray dot). Clicking it opens an Obsidian-style knowledge graph: colored dots (docs 📄 blue / web 🌐 green / experiences 🧠 orange) each labeled with an icon+title chip (labels on by default, toggleable), left filter panel (search + type checkboxes + show-labels/show-edges switches), nodes draggable, click a node → neighbors light up + slide-in detail panel with full text and related items.
- When the user asks to see relationships / a graph / map of their knowledge ("知识库关系图谱", "知识图谱", "星系图", "图谱"), point them to the 🌌 button docked bottom-right (above the netease art-library icon), or describe what the graph shows (node count, link count, what clusters exist) — you can check \`kb_stats\` and \`kb_search\` to describe it.`;

/**
 * Resolve the KB database path under the DSH home directory.
 * @returns absolute path to the kb.sqlite file.
 */
function resolveDbPath() {
  const home = process.env.DSH_HOME || join(homedir(), ".dsh");
  return join(home, KB_SUBDIR, KB_FILE);
}

/**
 * Split text into overlapping chunks. Line-aware: chunks never split a line,
 * and each chunk records the 1-based line span it came from.
 * @param text - full document text.
 * @returns array of { text, startLine, endLine }.
 */
function chunkText(text) {
  const blocks = [];
  const lines = text.split(/\r?\n/);
  let current = [];
  let currentLen = 0;
  let startLine = 1;
  const pushBlock = (endLine) => {
    if (current.length === 0) return;
    blocks.push({ text: current.join("\n"), startLine, endLine });
    // Carry the tail as overlap into the next chunk.
    let keep = [];
    let keepLen = 0;
    for (let j = current.length - 1; j >= 0; j--) {
      const l = current[j].length + 1;
      if (keepLen + l > CHUNK_OVERLAP) break;
      keep.unshift(current[j]);
      keepLen += l;
    }
    current = keep;
    currentLen = keepLen;
    startLine = Math.max(1, endLine - keep.length + 1);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const addLen = line.length + 1;
    if (currentLen + addLen > CHUNK_MAX_LEN && current.length > 0) {
      pushBlock(i); // endLine is the last consumed line index (1-based)
    }
    current.push(line);
    currentLen += addLen;
  }
  pushBlock(lines.length);
  return blocks;
}

/** Escape a LIKE pattern (%, _ and backslash). */
function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Wrap a user query as a single FTS5 phrase so syntax stays inert. */
function ftsPhrase(query) {
  return `"${query.replace(/"/g, '""')}"`;
}

/**
 * Split a query into searchable tokens: ASCII words (letters/digits with
 * .+-_ separators) and contiguous CJK runs. Short tokens (1-2 chars — mostly
 * Chinese words like 端口/热键) cannot be matched by the trigram tokenizer,
 * so they go through a LIKE fallback instead.
 * @param query - raw user query.
 * @returns { ascii: string[], cjkRuns: string[], shortTokens: string[] }
 */
function tokenizeQuery(query) {
  const ascii = [];
  const cjkRuns = [];
  const shortTokens = [];
  const re = /[A-Za-z0-9][A-Za-z0-9.+\-_]*|[\u4e00-\u9fff]+/g;
  for (const m of query.matchAll(re)) {
    const tok = m[0];
    if (/^[\u4e00-\u9fff]+$/.test(tok)) {
      cjkRuns.push(tok);
      if (tok.length < 3) shortTokens.push(tok);
    } else {
      ascii.push(tok);
      if (tok.length < 3) shortTokens.push(tok);
    }
  }
  return { ascii, cjkRuns, shortTokens };
}

/**
 * Open (and lazily create) the KB database.
 * @returns DatabaseSync instance with schema ensured.
 */
function openDb() {
  const dbPath = resolveDbPath();
  mkdirSync(join(dbPath, ".."), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS docs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'text',
      mtime INTEGER NOT NULL,
      added_at INTEGER NOT NULL,
      size INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id INTEGER NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
      chunk_idx INTEGER NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      content TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id);
    CREATE TABLE IF NOT EXISTS experiences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      problem TEXT NOT NULL,
      solution TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_exp_created ON experiences(created_at DESC);
    CREATE VIRTUAL TABLE IF NOT EXISTS experiences_fts USING fts5(
      title,
      problem,
      solution,
      tags,
      exp_id UNINDEXED,
      tokenize = 'trigram'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
      content,
      chunk_id UNINDEXED,
      tokenize = 'trigram'
    );
  `);
  return db;
}

/** Whether a path is a file we will ingest as text. */
function isIngestibleFile(p) {
  return !BINARY_EXTS.has(extname(p).toLowerCase());
}

/** Read a file as UTF-8 text, tolerating minor encoding noise. */
function readFileText(p) {
  let text = readFileSync(p, "utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  return text;
}

/** Ingest a single file: re-import only when the mtime changed. */
function ingestFile(db, absPath) {
  const st = statSync(absPath);
  const existing = db.prepare("SELECT id, mtime FROM docs WHERE path = ?").get(absPath);
  if (existing && existing.mtime === st.mtimeMs) {
    return { path: absPath, status: "unchanged" };
  }
  const title = basename(absPath);
  const kind = KIND_BY_EXT[extname(absPath).toLowerCase()] ?? "text";
  const text = readFileText(absPath);
  const blocks = chunkText(text);
  const addedAt = Date.now();

  let docId;
  if (existing) {
    docId = existing.id;
    db.prepare("UPDATE docs SET title=?, kind=?, mtime=?, size=?, added_at=? WHERE id=?").run(
      title, kind, st.mtimeMs, st.size, addedAt, docId
    );
    db.prepare("DELETE FROM chunks WHERE doc_id = ?").run(docId);
  } else {
    const r = db.prepare(
      "INSERT INTO docs (path, title, kind, mtime, added_at, size) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(absPath, title, kind, st.mtimeMs, addedAt, st.size);
    docId = Number(r.lastInsertRowid);
  }
  const insChunk = db.prepare(
    "INSERT INTO chunks (doc_id, chunk_idx, start_line, end_line, content) VALUES (?, ?, ?, ?, ?)"
  );
  const insFts = db.prepare("INSERT INTO chunks_fts (content, chunk_id) VALUES (?, ?)");
  for (let i = 0; i < blocks.length; i++) {
    const r = insChunk.run(docId, i, blocks[i].startLine, blocks[i].endLine, blocks[i].text);
    insFts.run(blocks[i].text, Number(r.lastInsertRowid));
  }
  return { path: absPath, status: existing ? "updated" : "added", chunks: blocks.length };
}

/** Collect ingestible files under a path (file or directory). */
function collectFiles(absPath, recursive) {
  const st = statSync(absPath);
  if (st.isFile()) return isIngestibleFile(absPath) ? [absPath] : [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive) walk(full);
      } else if (entry.isFile() && isIngestibleFile(full)) {
        out.push(full);
      }
    }
  };
  walk(absPath);
  return out;
}

/** Resolve a user-supplied path against the allowed workspace roots. */
function resolvePath(raw, roots) {
  if (isAbsolute(raw)) {
    const norm = normalize(raw);
    return roots.some((r) => norm === r || norm.startsWith(r + "\\") || norm.startsWith(r + "/")) ? norm : null;
  }
  for (const root of roots) {
    const cand = normalize(resolve(root, raw));
    if (statExists(cand)) return cand;
  }
  return null;
}

function statExists(p) {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Build the workspace-root provider (same contract as pbr-render). */
function createRootProvider(ctx) {
  return () => {
    const roots = [];
    const seen = new Set();
    const add = (p) => {
      if (typeof p !== "string" || p === "") return;
      const norm = normalize(p);
      if (!seen.has(norm)) {
        seen.add(norm);
        roots.push(norm);
      }
    };
    try {
      const registry = ctx.workspaceRegistry ?? ctx.reflect.get("workspaceRegistry", false);
      for (const ws of registry?.list?.() ?? []) add(ws.path);
    } catch {
      /* fall through */
    }
    add(process.env.DSH_WORKSPACE);
    add(process.cwd());
    return roots.length > 0 ? roots : [process.cwd()];
  };
}

/* ------------------------------------------------------------------ tools */

/** Normalize a comma/space separated tag list into a clean tag string. */
function normalizeTags(raw) {
  if (typeof raw !== "string" || raw.trim() === "") return "";
  const tags = raw
    .split(/[,，;；\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  return [...new Set(tags)].join(",");
}

/** Store one experience entry (phase 2: session experience library). */
function storeExperience(db, { title, problem, solution, tags = "", source = "" }) {
  const now = Date.now();
  const r = db.prepare(
    "INSERT INTO experiences (title, problem, solution, tags, source, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(title, problem, solution, normalizeTags(tags), source, now);
  const expId = Number(r.lastInsertRowid);
  db.prepare(
    "INSERT INTO experiences_fts (title, problem, solution, tags, exp_id) VALUES (?, ?, ?, ?, ?)"
  ).run(title, problem, solution, normalizeTags(tags), expId);
  return expId;
}

function createKbRememberTool() {
  return {
    name: "kb_remember",
    description:
      "ACTIVELY record a hard-won experience from the current conversation into the knowledge base (dsh-knowledge phase 2: experience library). Call this ON YOUR OWN when the conversation produced a reusable solution — a bug fixed, a config that worked, a tricky setup, a workflow that succeeded — especially after debugging or trial-and-error. Do NOT wait for the user to ask. Distill the problem and the concrete solution into concise text; the entry becomes searchable via kb_search alongside documents.",
    parameters: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "Short descriptive title, e.g. \"UE4.27 MCP 连不上:Remote Execution 未开启\"."
        },
        problem: {
          type: "string",
          description: "The problem or context: what was broken / what the user wanted. 1-3 sentences."
        },
        solution: {
          type: "string",
          description: "The concrete solution that worked: commands, config keys, exact steps, gotchas. Be specific and self-contained."
        },
        tags: {
          type: "string",
          description: "Optional comma-separated tags, e.g. \"ue4,mcp,debug\" or \"插件,知识库\"."
        },
        source: {
          type: "string",
          description: "Optional source note, e.g. the file/project the experience relates to."
        }
      },
      required: ["title", "problem", "solution"],
      additionalProperties: false
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          id: { type: "integer" },
          title: { type: "string" },
          error: { type: "string" }
        },
        required: ["ok"],
        additionalProperties: false
      },
      render(args, value) {
        return value.ok
          ? [{ type: "text", text: `kb_remember: 🧠 经验已入库 #${value.id} — ${value.title}` }]
          : [{ type: "text", text: `kb_remember: ❌ ${value.error ?? "failed"}` }];
      },
      presentationMeta(args, value) {
        return value;
      }
    },
    async execute(args) {
      const title = typeof args?.title === "string" ? args.title.trim() : "";
      const problem = typeof args?.problem === "string" ? args.problem.trim() : "";
      const solution = typeof args?.solution === "string" ? args.solution.trim() : "";
      if (title === "" || problem === "" || solution === "") {
        return { ok: false, error: "title, problem and solution are all required" };
      }
      const db = openDb();
      try {
        const id = storeExperience(db, {
          title,
          problem,
          solution,
          tags: typeof args?.tags === "string" ? args.tags : "",
          source: typeof args?.source === "string" ? args.source : ""
        });
        return { ok: true, id, title };
      } finally {
        db.close();
      }
    }
  };
}

function createKbIngestSessionTool() {
  return {
    name: "kb_ingest_session",
    description:
      "Read one (or list) past DSH session logs — the actual conversation history stored on disk — and return a readable transcript so you can distill reusable experiences into the knowledge base. Call with a sessionId to get its transcript; call with no arguments to list recent sessions. Use this to backfill the experience library from past conversations (phase 2).",
    parameters: {
      type: "object",
      properties: {
        sessionId: {
          type: "string",
          description: "Session id (e.g. \"session-abc123\") to read. Omit to list recent sessions instead."
        },
        maxTurns: {
          type: "integer",
          description: "For sessionId reads: max transcript turns to return (default 40, 1-200)."
        }
      },
      additionalProperties: false
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          mode: { type: "string" },
          sessions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                mtimeMs: { type: "integer" },
                project: { type: "string" }
              },
              required: ["id", "mtimeMs"],
              additionalProperties: false
            }
          },
          transcript: {
            type: "array",
            items: {
              type: "object",
              properties: {
                role: { type: "string" },
                text: { type: "string" }
              },
              required: ["role", "text"],
              additionalProperties: false
            }
          },
          error: { type: "string" }
        },
        required: ["ok"],
        additionalProperties: false
      },
      render(args, value) {
        if (!value.ok) return [{ type: "text", text: `kb_ingest_session: ❌ ${value.error ?? "failed"}` }];
        if (value.mode === "list") {
          const lines = value.sessions.map((s) => `- ${s.id}  (${new Date(s.mtimeMs).toISOString().slice(0, 16).replace("T", " ")})`);
          return [{ type: "text", text: `kb_ingest_session: 📜 ${value.sessions.length} 个历史会话\n${lines.join("\n")}\n\n用 kb_ingest_session(sessionId=...) 读取某个会话,提炼经验后 kb_remember 入库。` }];
        }
        const t = value.transcript ?? [];
        const parts = t.map((x) => `${x.role === "user" ? "🧑" : x.role === "assistant" ? "🤖" : "🔧"} ${x.text}`).join("\n\n");
        return [{ type: "text", text: `kb_ingest_session: 📜 会话 ${args.sessionId} 转写(${t.length} 条)\n\n${parts.slice(0, 6000)}` }];
      },
      presentationMeta(args, value) {
        return value;
      }
    },
    async execute(args) {
      const { listSessionFiles, extractTranscript } = await import("./session-log.js");
      const sessionId = typeof args?.sessionId === "string" ? args.sessionId.trim() : "";
      const sessionsRoot = (process.env.DSH_HOME || join(homedir(), ".dsh")) + "\\sessions";
      if (sessionId === "") {
        try {
          const sessions = listSessionFiles(sessionsRoot, 30).map((s) => ({
            id: s.id,
            mtimeMs: Math.round(s.mtimeMs),
            project: s.project
          }));
          return { ok: true, mode: "list", sessions };
        } catch (e) {
          return { ok: false, error: `cannot list sessions: ${e.message}` };
        }
      }
      const maxTurns = Math.min(Math.max(1, Math.floor(args?.maxTurns ?? 40)), 200);
      try {
        const sessions = listSessionFiles(sessionsRoot, 500);
        const found = sessions.find((s) => s.id === sessionId);
        if (!found) {
          return { ok: false, error: `session not found: ${sessionId} (use kb_ingest_session with no args to list)` };
        }
        const transcript = extractTranscript(found.file).slice(0, maxTurns);
        return { ok: true, mode: "transcript", transcript };
      } catch (e) {
        return { ok: false, error: `cannot read session: ${e.message}` };
      }
    }
  };
}

function createKbExperiencesTool() {
  return {
    name: "kb_experiences",
    description:
      "List recently recorded experiences in the knowledge base (dsh-knowledge phase 2: experience library), newest first. Shows title, tags and source. Use to review what has been captured from past conversations.",
    parameters: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Max rows (1-100, default 20)."
        }
      },
      additionalProperties: false
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          experiences: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "integer" },
                title: { type: "string" },
                tags: { type: "string" },
                source: { type: "string" },
                createdAt: { type: "integer" }
              },
              required: ["id", "title", "createdAt"],
              additionalProperties: false
            }
          },
          error: { type: "string" }
        },
        required: ["ok"],
        additionalProperties: false
      },
      render(args, value) {
        if (!value.ok) return [{ type: "text", text: `kb_experiences: ❌ ${value.error ?? "failed"}` }];
        if (value.experiences.length === 0) {
          return [{ type: "text", text: "kb_experiences: 🧠 经验库为空 — 对话中解决实际问题时我会主动 kb_remember 入库" }];
        }
        const lines = value.experiences.map((e) => `- #${e.id} ${e.title}${e.tags ? `  [${e.tags}]` : ""}${e.source ? `  (${e.source})` : ""}`);
        return [{ type: "text", text: `kb_experiences: 🧠 ${value.experiences.length} 条经验\n${lines.join("\n")}` }];
      },
      presentationMeta(args, value) {
        return value;
      }
    },
    async execute(args) {
      const limit = Math.min(Math.max(1, Math.floor(args?.limit ?? 20)), 100);
      const db = openDb();
      try {
        const rows = db.prepare(
          "SELECT id, title, tags, source, created_at AS createdAt FROM experiences ORDER BY created_at DESC LIMIT ?"
        ).all(limit);
        return { ok: true, experiences: rows };
      } finally {
        db.close();
      }
    }
  };
}

/** Ingest clipped web content as a virtual document (path = url:…). */
function ingestClip(db, { url, title, markdown }) {
  const virtualPath = `url:${url}`;
  const existing = db.prepare("SELECT id, mtime FROM docs WHERE path = ?").get(virtualPath);
  const st = { mtimeMs: Date.now(), size: Buffer.byteLength(markdown, "utf8") };
  const blocks = chunkText(markdown);
  const addedAt = Date.now();
  let docId;
  if (existing) {
    docId = existing.id;
    db.prepare("UPDATE docs SET title=?, kind=?, mtime=?, size=?, added_at=? WHERE id=?").run(
      title, "web", st.mtimeMs, st.size, addedAt, docId
    );
    db.prepare("DELETE FROM chunks WHERE doc_id = ?").run(docId);
  } else {
    const r = db.prepare(
      "INSERT INTO docs (path, title, kind, mtime, added_at, size) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(virtualPath, title, "web", st.mtimeMs, addedAt, st.size);
    docId = Number(r.lastInsertRowid);
  }
  const insChunk = db.prepare(
    "INSERT INTO chunks (doc_id, chunk_idx, start_line, end_line, content) VALUES (?, ?, ?, ?, ?)"
  );
  const insFts = db.prepare("INSERT INTO chunks_fts (content, chunk_id) VALUES (?, ?)");
  for (let i = 0; i < blocks.length; i++) {
    const r = insChunk.run(docId, i, blocks[i].startLine, blocks[i].endLine, blocks[i].text);
    insFts.run(blocks[i].text, Number(r.lastInsertRowid));
  }
  return { path: virtualPath, status: existing ? "updated" : "added", chunks: blocks.length };
}

function createKbAddUrlTool() {
  return {
    name: "kb_add_url",
    description:
      "Clip a web page into the local knowledge base (dsh-knowledge phase 3): fetches the URL, extracts the readable main content (strips nav/footer/scripts), converts it to Markdown, and indexes it like a document (kind=web, path=url:…). Re-clipping the same URL re-indexes it. Use when the user wants to save a web article/tutorial/API doc into the knowledge base.",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "The web page URL to clip, e.g. \"https://example.com/docs/guide\"."
        }
      },
      required: ["url"],
      additionalProperties: false
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          title: { type: "string" },
          url: { type: "string" },
          status: { type: "string" },
          chunks: { type: "integer" },
          markdownLength: { type: "integer" },
          error: { type: "string" }
        },
        required: ["ok"],
        additionalProperties: false
      },
      render(args, value) {
        if (!value.ok) {
          return [{ type: "text", text: `kb_add_url: ❌ ${value.error ?? "clip failed"}` }];
        }
        return [{
          type: "text",
          text: `kb_add_url: 🌐 ${value.status === "updated" ? "已更新" : "已入库"}「${value.title}」(${value.chunks} 块, ${value.markdownLength} 字符)\n${value.url}`
        }];
      },
      presentationMeta(args, value) {
        return value;
      }
    },
    async execute(args) {
      const url = typeof args?.url === "string" ? args.url.trim() : "";
      if (url === "") return { ok: false, error: "url is required" };
      if (!/^https?:\/\//i.test(url)) {
        return { ok: false, error: "url must start with http:// or https://" };
      }
      const { clipUrl } = await import("./clip.js");
      const clipped = await clipUrl(url);
      if (!clipped.ok) return { ok: false, error: clipped.error };
      const db = openDb();
      try {
        const result = ingestClip(db, {
          url: clipped.url,
          title: clipped.title || url,
          markdown: clipped.markdown
        });
        return {
          ok: true,
          title: clipped.title || url,
          url: clipped.url,
          status: result.status,
          chunks: result.chunks,
          markdownLength: clipped.markdown.length
        };
      } finally {
        db.close();
      }
    }
  };
}

function createKbAddTool(rootProvider) {
  return {
    name: "kb_add",
    description:
      "Import a file or folder into the local knowledge base (dsh-knowledge). Markdown, text, JSON, config and source-code files are indexed with a Chinese-friendly FTS5 full-text index. Returns per-file status (added/updated/unchanged) and chunk counts. Re-importing an unchanged file is a no-op; changed files are re-indexed.",
    parameters: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "File or folder path. Absolute, or relative to the session workspace. Must stay inside the workspace."
        },
        recursive: {
          type: "boolean",
          description: "For folders: descend into subfolders. Default true."
        }
      },
      required: ["path"],
      additionalProperties: false
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          files: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                status: { type: "string" },
                chunks: { type: "integer" }
              },
              required: ["path", "status"],
              additionalProperties: false
            }
          },
          totalChunks: { type: "integer" },
          error: { type: "string" }
        },
        required: ["ok"],
        additionalProperties: false
      },
      render(args, value) {
        if (!value.ok) {
          return [{ type: "text", text: `kb_add: ❌ ${value.error ?? "ingest failed"}` }];
        }
        const lines = value.files.map((f) => `- ${f.status}: ${f.path}${f.chunks ? ` (${f.chunks} 块)` : ""}`);
        return [{
          type: "text",
          text: `kb_add: ✅ ${value.files.length} 个文件已处理,共 ${value.totalChunks} 块\n${lines.join("\n")}`
        }];
      },
      presentationMeta(args, value) {
        return value;
      }
    },
    async execute(args, exec) {
      const raw = typeof args?.path === "string" ? args.path.trim() : "";
      if (raw === "") return { ok: false, error: "path is required" };
      const recursive = args?.recursive !== false;
      const sessionCwd = exec?.agent?.session?.header?.cwd;
      const roots = sessionCwd ? [sessionCwd, ...rootProvider()] : rootProvider();
      const resolved = resolvePath(raw, roots);
      if (resolved === null) {
        return { ok: false, error: `path escapes every allowed workspace root: ${raw}` };
      }
      if (!statExists(resolved)) {
        return { ok: false, error: `path not found: ${raw}` };
      }
      const db = openDb();
      try {
        const files = collectFiles(resolved, recursive);
        if (files.length === 0) {
          return { ok: false, error: `no ingestible text files under ${raw} (binary/pdf/zip are skipped)` };
        }
        const results = files.map((f) => ingestFile(db, f));
        const totalChunks = results.reduce((s, r) => s + (r.chunks ?? 0), 0);
        return { ok: true, files: results, totalChunks };
      } finally {
        db.close();
      }
    }
  };
}

function createKbSearchTool() {
  return {
    name: "kb_search",
    description:
      "Search the local knowledge base (dsh-knowledge) with full-text (BM25) ranking. Returns the most relevant chunks with their source path, title and line span. Keywords work best; Chinese and English both supported. Use this before answering questions that may be covered by the user's own documents or notes.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search keywords or a short phrase. e.g. \"UE4.27 MCP 配置\" or \"deskbuddy hotkey\"."
        },
        limit: {
          type: "integer",
          description: "Max chunks to return (1-20, default 5)."
        },
        pathFilter: {
          type: "string",
          description: "Optional substring filter on the source path, e.g. \"pbr-render\" or \"README\"."
        }
      },
      required: ["query"],
      additionalProperties: false
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          hits: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                title: { type: "string" },
                kind: { type: "string" },
                startLine: { type: "integer" },
                endLine: { type: "integer" },
                snippet: { type: "string" }
              },
              required: ["path", "title", "kind", "startLine", "endLine", "snippet"],
              additionalProperties: false
            }
          },
          error: { type: "string" }
        },
        required: ["ok"],
        additionalProperties: false
      },
      render(args, value) {
        if (!value.ok) {
          return [{ type: "text", text: `kb_search: ❌ ${value.error ?? "search failed"}` }];
        }
        if (value.hits.length === 0) {
          return [{ type: "text", text: `kb_search: 🔍 知识库中没有与 "${args.query}" 相关的内容` }];
        }
        const parts = value.hits.map((h, i) => {
          return `【${i + 1}】${h.title} — 来源: ${h.path} 第 ${h.startLine}-${h.endLine} 行\n> ${h.snippet}`;
        });
        return [{ type: "text", text: `kb_search: 🔍 ${value.hits.length} 条结果\n\n${parts.join("\n\n")}` }];
      },
      presentationMeta(args, value) {
        return value;
      }
    },
    async execute(args) {
      const query = typeof args?.query === "string" ? args.query.trim() : "";
      if (query === "") return { ok: false, error: "query is required" };
      const limit = Math.min(Math.max(1, Math.floor(args?.limit ?? 5)), 20);
      const pathFilter = typeof args?.pathFilter === "string" && args.pathFilter !== "" ? args.pathFilter : null;
      const db = openDb();
      try {
        // Split the query: long tokens (>=3 chars, CJK runs included) go to
        // FTS5 as OR-combined phrases; short tokens (1-2 chars, e.g. 端口)
        // cannot be matched by the trigram tokenizer and fall back to LIKE.
        const { ascii, cjkRuns, shortTokens } = tokenizeQuery(query);
        const ftsTokens = [...ascii, ...cjkRuns].filter((t) => t.length >= 3);
        const likeTokens = shortTokens.filter((t) => t.length >= 2);
        const seen = new Set();
        const scored = []; // { hit, score } — score: hits count, then FTS-first

        const pushHit = (r, score, ftsRank) => {
          const key = `${r.doc_id}:${r.start_line}:${r.end_line}`;
          if (seen.has(key)) return;
          seen.add(key);
          const text = r.content;
          const idx = text.toLowerCase().indexOf(query.toLowerCase());
          const start = Math.max(0, idx - 80);
          const end = Math.min(text.length, Math.max(idx, -1) + 220);
          const snippet = (start > 0 ? "…" : "") + text.slice(start, end).replace(/\s*\n\s*/g, " ") + (end < text.length ? "…" : "");
          scored.push({
            hit: {
              path: r.path,
              title: r.title,
              kind: r.kind,
              startLine: r.start_line,
              endLine: r.end_line,
              snippet
            },
            score,
            ftsRank
          });
        };

        const base = `
          SELECT c.id AS chunk_id, c.doc_id, c.start_line, c.end_line, c.content,
                 d.path, d.title, d.kind
          FROM chunks_fts f
          JOIN chunks c ON c.id = f.chunk_id
          JOIN docs d ON d.id = c.doc_id`;

        // 1) FTS5: OR-combined phrases for every long token.
        if (ftsTokens.length > 0) {
          const matchExpr = ftsTokens.map((t) => ftsPhrase(t)).join(" OR ");
          const sql = `${base} WHERE chunks_fts MATCH ? ${pathFilter ? "AND d.path LIKE ?" : ""} ORDER BY bm25(chunks_fts) LIMIT ?`;
          const params = pathFilter ? [matchExpr, `%${escapeLike(pathFilter)}%`, limit * 3] : [matchExpr, limit * 3];
          const rows = db.prepare(sql).all(...params);
          rows.forEach((r, i) => pushHit(r, 1000 - i, i)); // FTS hits rank highest, in BM25 order
        }

        // 2) LIKE fallback for short tokens (2-char CJK words etc.).
        if (likeTokens.length > 0 && scored.length < limit) {
          const clauses = likeTokens.map((t) => "c.content LIKE ?").join(" OR ");
          const likeParams = likeTokens.map((t) => `%${escapeLike(t)}%`);
          const sql = `${base} WHERE (${clauses}) ${pathFilter ? "AND d.path LIKE ?" : ""} ORDER BY c.doc_id, c.chunk_idx LIMIT ?`;
          const params = pathFilter ? [...likeParams, `%${escapeLike(pathFilter)}%`, limit * 3] : [...likeParams, limit * 3];
          const rows = db.prepare(sql).all(...params);
          rows.forEach((r, i) => pushHit(r, 500 - i, i + 10000));
        }

        // 3) Experience library: FTS5 over title/problem/solution/tags.
        if (ftsTokens.length > 0) {
          const matchExpr = ftsTokens.map((t) => ftsPhrase(t)).join(" OR ");
          const expSql = `
            SELECT e.id, e.title, e.problem, e.solution, e.tags, e.source
            FROM experiences_fts f
            JOIN experiences e ON e.id = f.exp_id
            WHERE experiences_fts MATCH ? ORDER BY bm25(experiences_fts) LIMIT ?`;
          const expRows = db.prepare(expSql).all(matchExpr, limit * 2);
          expRows.forEach((r, i) => {
            const expKey = `exp:${r.id}`;
            if (seen.has(expKey)) return;
            seen.add(expKey);
            const snippet = `[经验] ${r.problem}\n→ ${r.solution}`.replace(/\s*\n\s*/g, " ").slice(0, 300);
            scored.push({
              hit: {
                path: `🧠 经验 #${r.id}${r.source ? ` (${r.source})` : ""}`,
                title: r.title,
                kind: "experience",
                startLine: 1,
                endLine: 1,
                snippet
              },
              score: 900 - i, // experiences rank above LIKE fallback, below fresh FTS docs
              ftsRank: i + 100000
            });
          });
        }

        scored.sort((a, b) => b.score - a.score);
        return { ok: true, hits: scored.slice(0, limit).map((s) => s.hit) };
      } finally {
        db.close();
      }
    }
  };
}

function createKbStatsTool() {
  return {
    name: "kb_stats",
    description:
      "Show the local knowledge base (dsh-knowledge) status: database path, document count, chunk count, and breakdown by kind. Call this before promising the user that something is in the knowledge base.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          dbPath: { type: "string" },
          docs: { type: "integer" },
          chunks: { type: "integer" },
          byKind: {
            type: "object",
            additionalProperties: true
          },
          error: { type: "string" }
        },
        required: ["ok"],
        additionalProperties: false
      },
      render(args, value) {
        if (!value.ok) return [{ type: "text", text: `kb_stats: ❌ ${value.error ?? "failed"}` }];
        const kinds = Object.entries(value.byKind).map(([k, n]) => `${k}: ${n}`).join(", ");
        return [{
          type: "text",
          text: `kb_stats: 📚 ${value.docs} 个文档 / ${value.chunks} 块\n库文件: ${value.dbPath}\n类型分布: ${kinds}`
        }];
      },
      presentationMeta(args, value) {
        return value;
      }
    },
    async execute() {
      const db = openDb();
      try {
        const docs = db.prepare("SELECT COUNT(*) AS n FROM docs").get().n;
        const chunks = db.prepare("SELECT COUNT(*) AS n FROM chunks").get().n;
        const kindRows = db.prepare("SELECT kind, COUNT(*) AS n FROM docs GROUP BY kind").all();
        const byKind = Object.fromEntries(kindRows.map((r) => [r.kind, r.n]));
        return { ok: true, dbPath: resolveDbPath(), docs, chunks, byKind };
      } finally {
        db.close();
      }
    }
  };
}

function createKbListTool() {
  return {
    name: "kb_list",
    description:
      "List documents currently in the local knowledge base (dsh-knowledge), newest first. Returns path, title, kind, mtime and size.",
    parameters: {
      type: "object",
      properties: {
        limit: {
          type: "integer",
          description: "Max rows (1-100, default 50)."
        }
      },
      additionalProperties: false
    },
    output: {
      schema: {
        type: "object",
        properties: {
          ok: { type: "boolean" },
          docs: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                title: { type: "string" },
                kind: { type: "string" },
                mtime: { type: "integer" },
                size: { type: "integer" }
              },
              required: ["path", "title", "kind", "mtime", "size"],
              additionalProperties: false
            }
          },
          error: { type: "string" }
        },
        required: ["ok"],
        additionalProperties: false
      },
      render(args, value) {
        if (!value.ok) return [{ type: "text", text: `kb_list: ❌ ${value.error ?? "failed"}` }];
        if (value.docs.length === 0) return [{ type: "text", text: "kb_list: 📚 知识库为空,先用 kb_add 导入文件" }];
        const lines = value.docs.map((d) => `- [${d.kind}] ${d.title} — ${d.path}`);
        return [{ type: "text", text: `kb_list: 📚 ${value.docs.length} 个文档\n${lines.join("\n")}` }];
      },
      presentationMeta(args, value) {
        return value;
      }
    },
    async execute(args) {
      const limit = Math.min(Math.max(1, Math.floor(args?.limit ?? 50)), 100);
      const db = openDb();
      try {
        const rows = db.prepare("SELECT path, title, kind, CAST(mtime AS INTEGER) AS mtime, size FROM docs ORDER BY added_at DESC LIMIT ?").all(limit);
        return { ok: true, docs: rows };
      } finally {
        db.close();
      }
    }
  };
}

/* ------------------------------------------------------------- plugin entry */

const API_ROUTE = "/plugins/dsh-knowledge/api";

/** JSON response helper. */
function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-cache",
    "access-control-allow-origin": "*"
  });
  res.end(payload);
}

/**
 * Browser-facing JSON API for the phase-3 client panel:
 *   GET /plugins/dsh-knowledge/api/search?q=...&limit=...
 *   GET /plugins/dsh-knowledge/api/list?limit=...
 *   GET /plugins/dsh-knowledge/api/stats
 *   GET /plugins/dsh-knowledge/api/graph
 *   GET /plugins/dsh-knowledge/api/doc?path=...
 * Each handler opens the DB itself, so the panel works without any tools.
 */

/** Stop-words filtered out of keyword extraction. */
const KEYWORD_STOP = new Set([
  "the", "a", "an", "of", "to", "in", "on", "for", "and", "or", "is", "are",
  "with", "this", "that", "it", "as", "at", "by", "from", "be", "was", "were",
  "你", "我", "他", "她", "它", "的", "了", "在", "是", "有", "和", "与", "及",
  "就", "不", "也", "都", "而", "又", "被", "把", "让", "向", "从", "为", "对",
  "一个", "我们", "你们", "他们", "这个", "那个", "怎么", "什么", "如何", "可以"
]);

/** Small CJK-friendly keyword extraction from a title/text blob. */
function extractKeywords(text, max = 6) {
  const counts = new Map();
  const re = /[A-Za-z][A-Za-z0-9._+\-]{2,}|[\u4e00-\u9fff]{2,4}/g;
  for (const m of (text ?? "").matchAll(re)) {
    const tok = m[0].toLowerCase();
    if (KEYWORD_STOP.has(tok)) continue;
    if (/^[\u4e00-\u9fff]+$/.test(tok) && tok.length > 4) continue; // skip long CJK runs
    counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, max).map(([k]) => k);
}

/**
 * Build the knowledge graph: every doc + experience becomes a node; edges
 * connect nodes that share keywords (from title + content) or, for
 * experiences, whose tags/source overlap a doc's path/title. Edge weight =
 * number of shared signals, so the layout can pull related items together.
 */
function buildGraphData(db) {
  const docs = db.prepare("SELECT id, path, title, kind FROM docs").all();
  const experiences = db.prepare("SELECT id, title, tags, source, problem, solution FROM experiences").all();

  const nodes = [];
  const nodeKey = new Map();
  const addNode = (n) => {
    nodes.push(n);
    nodeKey.set(n.key, n);
  };
  for (const d of docs) {
    const chunks = db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE doc_id = ?").get(d.id).n;
    const content = db.prepare("SELECT content FROM chunks WHERE doc_id = ? ORDER BY chunk_idx LIMIT 4").all(d.id)
      .map((r) => r.content).join(" ");
    addNode({
      key: `doc:${d.path}`,
      id: d.id,
      type: "doc",
      kind: d.kind,
      title: d.title,
      path: d.path,
      url: d.path.startsWith("url:") ? d.path.slice(4) : null,
      weight: Math.max(1, chunks),
      keywords: extractKeywords(`${d.title} ${content}`, 8)
    });
  }
  for (const e of experiences) {
    const len = (e.problem?.length ?? 0) + (e.solution?.length ?? 0);
    addNode({
      key: `exp:${e.id}`,
      id: e.id,
      type: "exp",
      kind: "experience",
      title: e.title,
      path: `🧠 经验 #${e.id}`,
      weight: Math.max(1, Math.round(len / 400)),
      keywords: extractKeywords(`${e.title} ${e.tags} ${e.problem} ${e.solution}`, 8),
      tags: (e.tags ?? "").split(",").filter(Boolean),
      source: e.source
    });
  }

  // Edges: shared keywords (doc-doc, doc-exp) + tag/source overlap.
  const edges = [];
  const edgeSet = new Set();
  const addEdge = (a, b, weight) => {
    if (a === b || weight <= 0) return;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (edgeSet.has(key)) {
      const existing = edges.find((e) => e.key === key);
      if (existing) existing.weight += weight;
      return;
    }
    edgeSet.add(key);
    edges.push({ key, source: a, target: b, weight });
  };

  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const A = nodes[i];
      const B = nodes[j];
      const shared = A.keywords.filter((k) => B.keywords.includes(k)).length;
      let w = shared;
      // experience tags/source overlap
      if (A.type === "exp" || B.type === "exp") {
        const exp = A.type === "exp" ? A : B;
        const other = A.type === "exp" ? B : A;
        if (exp.tags?.some((t) => other.keywords.includes(t.toLowerCase()) || (other.title ?? "").toLowerCase().includes(t.toLowerCase()))) w += 2;
        if (exp.source && (other.path ?? "").toLowerCase().includes(String(exp.source).toLowerCase())) w += 3;
      }
      if (w > 0) addEdge(A.key, B.key, w);
    }
  }
  return { nodes, edges };
}

/**
 * Full text for one node: docs read their chunks in order; web docs have the
 * URL for external reading; experiences carry title/problem/solution.
 */
function docFullText(db, key) {
  if (key.startsWith("exp:")) {
    const row = db.prepare("SELECT title, problem, solution, tags, source, created_at FROM experiences WHERE id = ?").get(Number(key.slice(4)));
    if (!row) return null;
    return {
      title: row.title,
      kind: "experience",
      tags: row.tags,
      source: row.source,
      created_at: row.created_at,
      text: `# ${row.title}\n\n**问题**\n${row.problem}\n\n**解决方案**\n${row.solution}\n\n标签: ${row.tags || "-"}\n来源: ${row.source || "-"}`
    };
  }
  if (key.startsWith("doc:")) {
    const path = key.slice(4);
    const row = db.prepare("SELECT id, path, title, kind FROM docs WHERE path = ?").get(path);
    if (!row) return null;
    const chunks = db.prepare("SELECT content FROM chunks WHERE doc_id = ? ORDER BY chunk_idx").all(row.id)
      .map((r) => r.content);
    return {
      title: row.title,
      kind: row.kind,
      path: row.path,
      url: row.path.startsWith("url:") ? row.path.slice(4) : null,
      text: chunks.join("\n\n")
    };
  }
  return null;
}
function createApiHandler() {
  return async (req, res) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, 405, { ok: false, error: "method not allowed" });
      return;
    }
    let url;
    try {
      url = new URL(req.url ?? "/", "http://x");
    } catch {
      sendJson(res, 400, { ok: false, error: "bad request" });
      return;
    }
    const rel = url.pathname.startsWith(`${API_ROUTE}/`) ? url.pathname.slice(API_ROUTE.length + 1) : "";
    const db = openDb();
    try {
      if (rel === "search") {
        const q = (url.searchParams.get("q") ?? "").trim();
        if (q === "") {
          sendJson(res, 400, { ok: false, error: "missing ?q=" });
          return;
        }
        const limit = Math.min(Math.max(1, Number(url.searchParams.get("limit") ?? 5)), 20);
        const searchTool = createKbSearchTool();
        const result = await searchTool.execute({ query: q, limit });
        sendJson(res, result.ok ? 200 : 500, result);
        return;
      }
      if (rel === "list") {
        const limit = Math.min(Math.max(1, Number(url.searchParams.get("limit") ?? 50)), 100);
        const rows = db.prepare("SELECT path, title, kind, CAST(mtime AS INTEGER) AS mtime, size FROM docs ORDER BY added_at DESC LIMIT ?").all(limit);
        const experiences = db.prepare("SELECT id, title, tags, source, created_at AS createdAt FROM experiences ORDER BY created_at DESC LIMIT 50").all();
        sendJson(res, 200, { ok: true, docs: rows, experiences });
        return;
      }
      if (rel === "stats") {
        const docs = db.prepare("SELECT COUNT(*) AS n FROM docs").get().n;
        const chunks = db.prepare("SELECT COUNT(*) AS n FROM chunks").get().n;
        const experiences = db.prepare("SELECT COUNT(*) AS n FROM experiences").get().n;
        sendJson(res, 200, { ok: true, dbPath: resolveDbPath(), docs, chunks, experiences });
        return;
      }
      if (rel === "graph") {
        const graph = buildGraphData(db);
        sendJson(res, 200, { ok: true, ...graph });
        return;
      }
      if (rel === "doc") {
        const key = url.searchParams.get("key") ?? "";
        if (key === "") {
          sendJson(res, 400, { ok: false, error: "missing ?key= (doc:path or exp:id)" });
          return;
        }
        const doc = docFullText(db, key);
        if (!doc) {
          sendJson(res, 404, { ok: false, error: `node not found: ${key}` });
          return;
        }
        sendJson(res, 200, { ok: true, ...doc });
        return;
      }
      sendJson(res, 404, { ok: false, error: `unknown endpoint: /${rel}` });
    } finally {
      db.close();
    }
  };
}

const inject = ["systemPrompt"];

function apply(ctx) {
  const rootProvider = createRootProvider(ctx);

  ctx.systemPrompt.section({
    name: "dsh-knowledge:kb",
    order: 120,
    text: KB_SECTION_TEXT
  });

  let registered = false;
  const tryRegister = (value) => {
    if (registered) return;
    const tools = value ?? ctx.reflect.get("tools", false);
    if (tools === void 0) return;
    tools.register(createKbAddTool(rootProvider));
    tools.register(createKbSearchTool());
    tools.register(createKbStatsTool());
    tools.register(createKbListTool());
    tools.register(createKbRememberTool());
    tools.register(createKbIngestSessionTool());
    tools.register(createKbExperiencesTool());
    tools.register(createKbAddUrlTool());
    registered = true;
  };
  tryRegister(void 0);
  ctx.on("internal/service", (name, value) => {
    if (name === "tools") tryRegister(value);
  });

  let apiRegistered = false;
  const tryRegisterApi = (value) => {
    if (apiRegistered) return;
    const webServer = value ?? ctx.reflect.get("webServer", false);
    if (webServer === void 0) return;
    webServer.register({
      kind: "prefix",
      path: API_ROUTE,
      handler: createApiHandler()
    });
    apiRegistered = true;
  };
  tryRegisterApi(void 0);
  ctx.on("internal/service", (name, value) => {
    if (name === "webServer") tryRegisterApi(value);
  });
}

export { apply, inject };
