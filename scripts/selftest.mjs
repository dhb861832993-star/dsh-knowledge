/**
 * dsh-knowledge self-test: mounts the plugin against a mock DSH `ctx`,
 * registers the tools, and exercises the full ingest → search → stats → list
 * pipeline against a throwaway DSH_HOME (so the real KB is untouched).
 *
 * Run: node scripts/selftest.mjs
 */
import { apply, inject } from "../lib/index.js";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";

let failures = 0;
function assert(cond, label) {
  if (cond) {
    console.log(`  ✅ ${label}`);
  } else {
    failures++;
    console.error(`  ❌ ${label}`);
  }
}

// --- throwaway environment ------------------------------------------------
const sandbox = mkdtempSync(join(tmpdir(), "dsh-kb-test-"));
process.env.DSH_HOME = sandbox;

const notesDir = join(sandbox, "notes");
mkdirSync(notesDir, { recursive: true });
writeFileSync(
  join(notesDir, "ue4-mcp.md"),
  [
    "# UE4.27 MCP 配置",
    "",
    "MCP 服务器端口默认 23333,监听 127.0.0.1。",
    "连接命令:ue4-mcp --port 23333 --host 127.0.0.1",
    "工具清单:GetActorList、SetActorLocation、SpawnActor 等。",
    "",
    "## 常见问题",
    "连不上时先检查 UE 编辑器是否启动了 MCP 插件(Edit > Plugins > MCP)。",
    ""
  ].join("\n")
);
writeFileSync(
  join(notesDir, "deskbuddy.md"),
  [
    "# DeskBuddy 使用说明",
    "",
    "全局热键 Ctrl+Alt+Space 呼出主菜单。",
    "文件搜索支持正则,结果右键可复制路径。",
    "设置窗口可以切换深浅主题。",
    ""
  ].join("\n")
);

// --- mock ctx --------------------------------------------------------------
const tools = { registered: [], register(t) { this.registered.push(t); } };
const sections = [];
const webRoutes = [];
const mockWebServer = { register(r) { webRoutes.push(r); } };
const ctx = {
  workspaceRegistry: {
    list: () => [{ path: sandbox }]
  },
  reflect: {
    get(name, required) {
      if (name === "tools") return tools;
      if (name === "workspaceRegistry") return ctx.workspaceRegistry;
      if (name === "webServer") return mockWebServer;
      if (required) throw new Error(`mock: missing service ${name}`);
      return void 0;
    }
  },
  systemPrompt: {
    section(s) { sections.push(s); }
  },
  on() { /* no-op */ }
};

console.log("Mounting plugin against mock ctx…");
apply(ctx);
assert(inject.includes("systemPrompt"), "plugin declares systemPrompt injection");
assert(tools.registered.length === 8, `8 tools registered (got ${tools.registered.length})`);
assert(sections.length === 1 && sections[0].name === "dsh-knowledge:kb", "system prompt section injected");
assert(sections[0].text.includes("kb_remember"), "prompt teaches proactive kb_remember");
assert(sections[0].text.includes("kbquery"), "prompt teaches kbquery panel fence");

const byName = Object.fromEntries(tools.registered.map((t) => [t.name, t]));
const execStub = { agent: { session: { header: { cwd: sandbox } } } };

console.log("\nkb_add (folder ingest)…");
const addRes = await byName.kb_add.execute({ path: "notes", recursive: true }, execStub);
assert(addRes.ok === true, "kb_add ok");
assert(addRes.files.length === 2, `2 files ingested (got ${addRes.files.length})`);
const added = addRes.files.filter((f) => f.status === "added");
assert(added.length === 2, "both files reported added");
assert(addRes.totalChunks >= 2, `chunks produced (${addRes.totalChunks})`);

console.log("\nkb_add (unchanged re-ingest, no-op)…");
const addAgain = await byName.kb_add.execute({ path: "notes" }, execStub);
assert(addAgain.ok === true, "re-ingest ok");
assert(addAgain.files.every((f) => f.status === "unchanged"), "unchanged files skipped");

console.log("\nkb_search (Chinese query)…");
const zh = await byName.kb_search.execute({ query: "UE4.27 MCP 端口", limit: 3 }, execStub);
assert(zh.ok === true, "search ok");
assert(zh.hits.length >= 1, `found hits (${zh.hits.length})`);
if (zh.hits[0]) {
  assert(zh.hits[0].path.includes("ue4-mcp.md"), "top hit is the UE4 doc");
  assert(zh.hits[0].startLine >= 1 && zh.hits[0].endLine >= zh.hits[0].startLine, "line span present");
  assert(typeof zh.hits[0].snippet === "string" && zh.hits[0].snippet.length > 0, "snippet present");
}

console.log("\nkb_search (English query)…");
const en = await byName.kb_search.execute({ query: "DeskBuddy 热键", limit: 3 }, execStub);
assert(en.ok === true, "search ok");
assert(en.hits.some((h) => h.path.includes("deskbuddy.md")), "found deskbuddy hotkey");

console.log("\nkb_search (pathFilter)…");
const pf = await byName.kb_search.execute({ query: "MCP", pathFilter: "ue4", limit: 5 }, execStub);
assert(pf.ok === true && pf.hits.every((h) => h.path.includes("ue4")), "pathFilter narrows results");

console.log("\nkb_search (no match)…");
const none = await byName.kb_search.execute({ query: "zzz_no_such_term_qqq", limit: 3 }, execStub);
assert(none.ok === true && none.hits.length === 0, "no-match returns empty hits");

console.log("\nkb_stats…");
const stats = await byName.kb_stats.execute({}, execStub);
assert(stats.ok === true, "stats ok");
assert(stats.docs === 2, `docs == 2 (got ${stats.docs})`);
assert(stats.chunks >= 2, `chunks >= 2 (got ${stats.chunks})`);
assert(stats.dbPath.includes("knowledge") && stats.dbPath.endsWith("kb.sqlite"), "db path points at kb.sqlite");

console.log("\nkb_list…");
const list = await byName.kb_list.execute({ limit: 10 }, execStub);
assert(list.ok === true && list.docs.length === 2, `lists 2 docs (got ${list.docs.length})`);
assert(list.docs.every((d) => d.title && d.kind && typeof d.mtime === "number"), "list rows carry metadata");
assert(list.docs.every((d) => Number.isInteger(d.mtime)), "mtime is an integer (schema-safe)");

console.log("\nkb_add (path outside workspace rejected)…");
const outside = await byName.kb_add.execute({ path: join(tmpdir(), "elsewhere.txt") }, execStub);
assert(outside.ok === false, "outside-workspace path rejected");

console.log("\nkb_add (missing path)…");
const missing = await byName.kb_add.execute({ path: "no-such-dir" }, execStub);
assert(missing.ok === false, "missing path rejected");

// --- phase 2: experience library --------------------------------------------
console.log("\nkb_remember (record experience)…");
const rem = await byName.kb_remember.execute({
  title: "MCP 连不上:Remote Execution 未开启",
  problem: "UE4.27 编辑器 MCP 连接失败,工具无响应",
  solution: "编辑 F:\\UE4_high\\Config\\DefaultEngine.ini 设置 bRemoteExecution=True,然后重启编辑器。",
  tags: "ue4,mcp,debug",
  source: "UE4.27 项目"
}, execStub);
assert(rem.ok === true && typeof rem.id === "number", `kb_remember ok (id=${rem.id})`);

const rem2 = await byName.kb_remember.execute({ title: "only-title" }, execStub);
assert(rem2.ok === false, "missing fields rejected");

console.log("\nkb_remember (duplicate-ish re-record)…");
const rem3 = await byName.kb_remember.execute({
  title: "DeskBuddy 全局热键设置",
  problem: "想改 DeskBuddy 的呼出热键",
  solution: "设置窗口 > 热键,或改 config.json 的 Hotkey 字段后重载。",
  tags: "deskbuddy,config"
}, execStub);
assert(rem3.ok === true, "second experience recorded");

console.log("\nkb_experiences (list)…");
const expList = await byName.kb_experiences.execute({ limit: 10 }, execStub);
assert(expList.ok === true && expList.experiences.length === 2, `lists 2 experiences (got ${expList.experiences.length})`);
assert(expList.experiences[0].title.includes("DeskBuddy"), "newest experience first");

console.log("\nkb_search (finds experiences too)…");
const expHit = await byName.kb_search.execute({ query: "Remote Execution 连不上", limit: 3 }, execStub);
assert(expHit.ok === true && expHit.hits.some((h) => h.kind === "experience"), "experience searchable via kb_search");

console.log("\nkb_ingest_session (list sessions, empty sandbox)…");
const sessList = await byName.kb_ingest_session.execute({}, execStub);
assert(sessList.ok === true && sessList.mode === "list", "session list mode ok");

console.log("\nkb_ingest_session (unknown id)…");
const sessMiss = await byName.kb_ingest_session.execute({ sessionId: "session-nope" }, execStub);
assert(sessMiss.ok === false, "unknown session rejected");

// --- phase 3: web clipping --------------------------------------------------
console.log("\nkb_add_url (local test server)…");
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end([
    "<html><head><title>本地测试文章</title></head><body>",
    "<nav>导航</nav>",
    "<article>",
    "<h1>三期的网页剪藏测试</h1>",
    "<p>这是一个用于测试 kb_add_url 的本地页面,包含 <strong>加粗</strong> 和 <a href=\"https://example.com\">链接</a>。</p>",
    "<p>关键词:独角兽飞行器。</p>",
    "</article>",
    "<footer>页脚</footer>",
    "</body></html>"
  ].join(""));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const testUrl = `http://127.0.0.1:${port}/page`;

const clip = await byName.kb_add_url.execute({ url: testUrl }, execStub);
assert(clip.ok === true, "kb_add_url ok");
assert(clip.title === "本地测试文章", `title extracted (${clip.title})`);
assert(clip.status === "added" && clip.chunks >= 1, "clipped content ingested as web doc");

const clipSearch = await byName.kb_search.execute({ query: "独角兽飞行器", limit: 3 }, execStub);
assert(clipSearch.ok === true && clipSearch.hits.some((h) => h.kind === "web"), "clipped page searchable");

const clipAgain = await byName.kb_add_url.execute({ url: testUrl }, execStub);
assert(clipAgain.ok === true && clipAgain.status === "updated", "re-clip updates instead of duplicating");

const clipBad = await byName.kb_add_url.execute({ url: "not-a-url" }, execStub);
assert(clipBad.ok === false, "non-http url rejected");

const clipMissing = await byName.kb_add_url.execute({ url: "http://127.0.0.1:1/nope" }, execStub);
assert(clipMissing.ok === false, "unreachable url rejected");
await new Promise((resolve) => server.close(resolve));

// --- phase 3b: galaxy graph + doc APIs ---------------------------------------
console.log("\n/api/graph (galaxy)…");
assert(webRoutes.length === 1 && webRoutes[0].path.includes("/api"), "api route registered");
const apiHandler = webRoutes[0].handler;
const apiCall = async (url) => {
  let out = null;
  await apiHandler({ method: "GET", url }, {
    writeHead(s) { out = { status: s }; },
    end(b) { out.body = JSON.parse(b); }
  });
  return out;
};
const graph = await apiCall("/plugins/dsh-knowledge/api/graph");
assert(graph.body.ok === true, "graph ok");
assert(graph.body.nodes.length >= 2, `graph has nodes (${graph.body.nodes.length})`);
assert(graph.body.nodes.some((n) => n.type === "exp"), "graph includes experiences");
assert(Array.isArray(graph.body.edges), "graph has edges array");

console.log("\n/api/doc (full text)…");
const firstNode = graph.body.nodes[0];
const doc = await apiCall(`/plugins/dsh-knowledge/api/doc?key=${encodeURIComponent(firstNode.key)}`);
assert(doc.body.ok === true && typeof doc.body.text === "string" && doc.body.text.length > 0, "doc returns full text");
const expNode = graph.body.nodes.find((n) => n.type === "exp");
if (expNode) {
  const expDoc = await apiCall(`/plugins/dsh-knowledge/api/doc?key=${encodeURIComponent(expNode.key)}`);
  assert(expDoc.body.ok === true && expDoc.body.text.includes(expNode.title.slice(0, 10)), "exp doc includes title");
}
const badDoc = await apiCall("/plugins/dsh-knowledge/api/doc?key=zzz");
assert(badDoc.body.ok === false, "unknown doc key rejected");

// --- cleanup ---------------------------------------------------------------
// Note: the sandbox is intentionally NOT deleted here. Node's node:sqlite on
// Windows can race its async close handle against process exit; deleting the
// live DB directory triggers a libuv assertion. The temp dir is under the OS
// temp folder and gets cleaned up by the system.

console.log(failures === 0 ? "\n🎉 ALL TESTS PASSED" : `\n💥 ${failures} FAILURE(S)`);
// Let libuv drain pending handle closes before exiting (avoids a known
// node:sqlite-on-Windows assertion race at process teardown).
await new Promise((resolve) => setTimeout(resolve, 100));
process.exit(failures === 0 ? 0 : 1);
