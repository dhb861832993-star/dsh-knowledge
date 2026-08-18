// Quick clip-extraction sanity check (no network).
import { parseHtml, pickContent, toMarkdown } from "../lib/clip.js";

const html = [
  "<html><head><title>测试页面</title></head><body>",
  "<nav>导航链接 首页 关于</nav>",
  "<main>",
  "<h1>标题一</h1>",
  "<p>这是第一段正文内容,介绍知识库插件。</p>",
  "<ul><li>条目A</li><li>条目B</li></ul>",
  "<pre>code here</pre>",
  "<p>第二段,包含 <a href=\"https://example.com\">链接文字</a> 和 <strong>加粗</strong> 内容。</p>",
  "<h2>子标题</h2>",
  "<p>结尾段落。</p>",
  "</main>",
  "<footer>页脚信息</footer>",
  "</body></html>"
].join("");

const root = parseHtml(html);
const content = pickContent(root);
console.log("=== picked:", content.tag, "| len:", (await import("../lib/clip.js")).textLength(content), "===");
const md = toMarkdown(content);
console.log("=== extracted markdown ===");
console.log(md);
const checks = [
  ["title heading", md.includes("# 标题一")],
  ["subheading", md.includes("## 子标题")],
  ["paragraph", md.includes("这是第一段正文内容")],
  ["list items", md.includes("- 条目A") && md.includes("- 条目B")],
  ["code block", md.includes("```") && md.includes("code here")],
  ["link preserved", md.includes("[链接文字](https://example.com)")],
  ["nav excluded", !md.includes("导航链接")],
  ["footer excluded", !md.includes("页脚信息")]
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log(ok ? `  ✅ ${name}` : `  ❌ ${name}`);
  if (!ok) failed++;
}
process.exit(failed === 0 ? 0 : 1);
