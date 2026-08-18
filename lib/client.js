/**
 * dsh-knowledge client half (browser):
 *  1. kbquery fences → interactive search panel.
 *  2. Top-right 🌌 button → knowledge galaxy: force-directed, Apple-style
 *     visual language — soft glassmorphism, generous radii, gentle light,
 *     restrained Apple system colors (blue/green/orange), deep neutral
 *     background. Layout settles static (related nodes cluster, no overlap).
 *     Hover = tooltip; click = focus + slide-in detail; drag = pan;
 *     wheel = zoom at cursor; double-click = reset.
 *
 * Data comes from the host JSON API (/plugins/dsh-knowledge/api/*).
 * Registration protocol: window.__ModuleLoader__.load({id, factory}).
 */

window.__ModuleLoader__.load({
  id: "dsh-knowledge",
  factory: () => {
    "use strict";

    const API_BASE = "/plugins/dsh-knowledge/api";
    const LANG = "kbquery";

    // ---- Apple-style design tokens ----
    const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, system-ui, sans-serif";
    const COLORS = {
      // Apple system palette (dark mode)
      doc: { main: "#0A84FF", light: "#64B5FF", glow: "rgba(10,132,255,", ring: "rgba(10,132,255,0.55)" },
      web: { main: "#30D158", light: "#6FE38F", glow: "rgba(48,209,88,", ring: "rgba(48,209,88,0.5)" },
      exp: { main: "#FF9F0A", light: "#FFC24D", glow: "rgba(255,159,10,", ring: "rgba(255,159,10,0.5)" },
      // neutrals
      textPrimary: "#F5F5F7",
      textSecondary: "rgba(235,235,245,0.62)",
      textTertiary: "rgba(235,235,245,0.34)",
      glassBg: "rgba(28,30,38,0.62)",
      glassBorder: "rgba(255,255,255,0.08)",
      bgTop: "#0a0b0f",
      bgBottom: "#05060a"
    };

    const handled = new Map();

    function blockText(block) {
      return (block.textContent ?? "").trim();
    }

    function isKbBlock(block) {
      const text = blockText(block);
      // pre-mode: the fence marker is part of the block text.
      if (/^```kbquery/i.test(text)) return true;
      // banner-mode: the host renders the language tag in the block banner.
      const info = block.querySelector(".infostring, .banner, [class*='infostring'], [class*='banner']");
      if (info !== null && /kbquery/i.test(info.textContent ?? "")) return true;
      // Spec-only match: require a kbquery-specific field so JSON fences of
      // other plugins (img/pbr3d) are never hijacked into a KB panel.
      const spec = specOfBlock(block);
      return spec !== null && (typeof spec.q === "string" || typeof spec.placeholder === "string");
    }

    function specOfBlock(block) {
      const pre = block.querySelector("pre");
      if (pre) {
        const parsed = tryParseSpec((pre.textContent ?? "").trim());
        if (parsed !== null) return parsed;
      }
      const text = blockText(block);
      const stripped = text.replace(/^```kbquery\s*/i, "").replace(/\s*```\s*$/, "").trim();
      return tryParseSpec(stripped);
    }

    function tryParseSpec(body) {
      if (typeof body !== "string" || body.trim() === "") return null;
      try {
        const value = JSON.parse(body.trim());
        return value && typeof value === "object" ? value : null;
      } catch {
        return null;
      }
    }

    function mountTarget(block) {
      const container = document.createElement("div");
      container.className = "dsh-knowledge-panel";
      container.style.cssText =
        "position:relative;width:100%;margin:10px 0;border-radius:14px;overflow:hidden;" +
        "border:1px solid " + COLORS.glassBorder + ";background:" + COLORS.glassBg + ";" +
        "backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%);" +
        "font:13px/1.6 " + FONT + ";box-shadow:0 8px 32px rgba(0,0,0,0.35);";
      block.after(container);
      return container;
    }

    function hideSource(el) {
      el.style.display = "none";
    }

    /** Escapes HTML. */
    function esc(s) {
      return String(s ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      }[c]));
    }

    /** Fetch JSON from the host API. */
    async function api(path) {
      const res = await fetch(`${API_BASE}${path}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }

    /**
     * kbquery search panel — quiet glass card, generous spacing.
     */
    function buildPanel(container, spec) {
      const placeholder = typeof spec.placeholder === "string" ? spec.placeholder : "搜索知识库…";
      const initialQ = typeof spec.q === "string" ? spec.q : "";

      const header = document.createElement("div");
      header.style.cssText = "display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid " + COLORS.glassBorder + ";";
      const title = document.createElement("span");
      title.textContent = "📚 知识库";
      title.style.cssText = "font-weight:600;color:" + COLORS.textPrimary + ";white-space:nowrap;font-size:13px;letter-spacing:.1px;";
      const input = document.createElement("input");
      input.type = "search";
      input.placeholder = placeholder;
      input.value = initialQ;
      input.style.cssText =
        "flex:1;min-width:0;padding:7px 12px;border-radius:10px;border:1px solid " + COLORS.glassBorder + ";" +
        "background:rgba(0,0,0,0.28);color:" + COLORS.textPrimary + ";font:13px/1.5 " + FONT + ";outline:none;" +
        "transition:border-color .15s;";
      input.addEventListener("focus", () => (input.style.borderColor = "rgba(10,132,255,0.55)"));
      input.addEventListener("blur", () => (input.style.borderColor = COLORS.glassBorder));
      const stats = document.createElement("span");
      stats.textContent = "…";
      stats.style.cssText = "color:" + COLORS.textTertiary + ";font-size:11px;white-space:nowrap;";
      header.append(title, input, stats);
      container.appendChild(header);

      const body = document.createElement("div");
      body.style.cssText = "max-height:480px;overflow-y:auto;padding:10px;";
      container.appendChild(body);

      const refreshStats = async () => {
        try {
          const s = await api("/stats");
          stats.textContent = `${s.docs ?? 0} 文档 · ${s.experiences ?? 0} 经验`;
        } catch {
          stats.textContent = "离线";
        }
      };
      refreshStats();

      const renderResults = (data) => {
        body.innerHTML = "";
        const hits = (data.hits ?? []).filter(Boolean);
        if (hits.length === 0) {
          const empty = document.createElement("div");
          empty.textContent = input.value.trim() ? "没有匹配的内容" : "输入关键词开始搜索";
          empty.style.cssText = "padding:28px;text-align:center;color:" + COLORS.textTertiary + ";font-size:13px;";
          body.appendChild(empty);
          return;
        }
        for (const h of hits) {
          const card = document.createElement("div");
          card.style.cssText =
            "padding:11px 13px;margin-bottom:7px;border-radius:12px;background:rgba(255,255,255,0.045);" +
            "border:1px solid rgba(255,255,255,0.05);transition:background .15s;cursor:default;";
          const isExp = h.kind === "experience";
          const head = document.createElement("div");
          head.style.cssText = "display:flex;align-items:center;gap:7px;";
          const badge = document.createElement("span");
          badge.textContent = isExp ? "🧠" : "📄";
          badge.style.cssText = "font-size:12px;";
          const name = document.createElement("span");
          name.textContent = h.title || "(无标题)";
          name.style.cssText = "font-weight:600;color:" + COLORS.textPrimary + ";overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;";
          head.append(badge, name);
          const meta = document.createElement("div");
          meta.textContent = `${isExp ? "经验" : h.kind ?? "文档"} · ${h.path ?? ""}${h.startLine ? ` · 第 ${h.startLine} 行` : ""}`;
          meta.style.cssText = "color:" + COLORS.textTertiary + ";font-size:11px;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
          const snip = document.createElement("div");
          snip.textContent = h.snippet ?? "";
          snip.style.cssText = "color:" + COLORS.textSecondary + ";font-size:12px;margin-top:5px;white-space:pre-wrap;word-break:break-word;max-height:66px;overflow:hidden;line-height:1.55;";
          card.append(head, meta, snip);
          body.appendChild(card);
        }
      };

      let timer = null;
      const runSearch = async () => {
        const q = input.value.trim();
        if (q === "") {
          renderResults({ hits: [] });
          return;
        }
        body.innerHTML = '<div style="padding:20px;text-align:center;color:' + COLORS.textTertiary + ';">搜索中…</div>';
        try {
          const data = await api(`/search?q=${encodeURIComponent(q)}&limit=8`);
          renderResults(data);
        } catch (e) {
          body.innerHTML = `<div style="padding:20px;color:#FF453A;">⚠️ 搜索失败:${esc(e.message)}</div>`;
        }
      };
      input.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(runSearch, 300);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          clearTimeout(timer);
          runSearch();
        }
      });

      if (initialQ) runSearch();
      else refreshStats().then(() => renderResults({ hits: [] }));
    }

    // ---- DOM watcher (kbquery fences) ----
    function scan() {
      for (const [el, state] of handled) {
        if (!el.isConnected) {
          handled.delete(el);
        }
      }
      const candidates = document.querySelectorAll(".md-code-block, .code-block, .code-block-small, pre");
      for (const block of candidates) {
        if (!isKbBlock(block)) continue;
        if (handled.has(block)) continue;
        const spec = specOfBlock(block);
        if (spec === null) continue;
        const streaming = block.closest("[data-streaming]") !== null;
        if (streaming) continue;
        handled.set(block, { spec });
        const container = mountTarget(block);
        hideSource(block);
        buildPanel(container, spec);
      }
    }

    // ================================================================ galaxy

    const GALAXY = {
      open: false,
      el: null,
      ctx: null,
      canvas: null,
      wrap: null,
      anim: null,
      styleTag: null,
      data: { nodes: [], edges: [] },
      layout: [],
      camera: { x: 0, y: 0, zoom: 1 },
      hover: null,
      focus: null,
      drag: { active: false, lastX: 0, lastY: 0, moved: false },
      stars: null
    };

    /** Deterministic pseudo-random from a string. */
    function hash01(key) {
      let h = 2166136261;
      for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return ((h >>> 0) % 100000) / 100000;
    }

    /** Force-directed layout: springs (shared keywords) cluster, coulomb
     *  repulsion + center gravity separate clusters, no overlap, static. */
    function computeLayout(data, W, H) {
      const nodes = data.nodes.map((n) => {
        const base = n.type === "exp" ? 8 : 10;
        return {
          key: n.key,
          type: n.type,
          title: n.title,
          keywords: n.keywords ?? [],
          r: base + Math.min(8, (n.keywords?.length ?? 0)),
          x: W / 2 + (hash01(n.key) - 0.5) * Math.min(W, H) * 0.5,
          y: H / 2 + (hash01(n.key + ":y") - 0.5) * Math.min(W, H) * 0.5,
          vx: 0, vy: 0
        };
      });
      const byKey = new Map(nodes.map((n) => [n.key, n]));
      const edges = (data.edges ?? []).map((e) => ({ a: byKey.get(e.source), b: byKey.get(e.target), w: Math.max(1, e.weight ?? 1) }));

      const scale = Math.min(W, H);
      const restBase = scale * 0.055;
      const restMin = scale * 0.028;
      const kSpring = 0.045;
      const kRep = 900;
      const kCenter = 0.004;
      const damping = 0.82;

      for (let iter = 0; iter < 420; iter++) {
        for (let i = 0; i < nodes.length; i++) {
          for (let j = i + 1; j < nodes.length; j++) {
            const a = nodes[i], b = nodes[j];
            let dx = b.x - a.x, dy = b.y - a.y;
            let d2 = dx * dx + dy * dy;
            if (d2 < 1) { dx = (hash01(a.key + i) - 0.5); dy = (hash01(b.key + j) - 0.5); d2 = 1; }
            const d = Math.sqrt(d2);
            const f = kRep / d2;
            const fx = (dx / d) * f, fy = (dy / d) * f;
            a.vx -= fx; a.vy -= fy;
            b.vx += fx; b.vy += fy;
          }
        }
        for (const e of edges) {
          const a = e.a, b = e.b;
          const dx = b.x - a.x, dy = b.y - a.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const rest = Math.max(restMin, restBase - e.w * 3);
          const f = kSpring * (d - rest);
          const fx = (dx / d) * f, fy = (dy / d) * f;
          a.vx += fx; a.vy += fy;
          b.vx -= fx; b.vy -= fy;
        }
        const cx = W / 2, cy = H / 2;
        for (const n of nodes) {
          const dx = cx - n.x, dy = cy - n.y;
          n.vx += dx * kCenter;
          n.vy += dy * kCenter;
          const targetR = n.type === "doc" ? scale * 0.13 : n.type === "web" ? scale * 0.2 : scale * 0.27;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const rErr = (d - targetR) * 0.002;
          n.vx += (dx / d) * rErr;
          n.vy += (dy / d) * rErr;
          n.vx *= damping;
          n.vy *= damping;
          n.x += n.vx;
          n.y += n.vy;
        }
      }
      for (const n of nodes) {
        n.x = Math.max(40, Math.min(W - 40, n.x));
        n.y = Math.max(40, Math.min(H - 40, n.y));
      }
      return nodes;
    }

    /** Shade a hex color by delta (-255..255). */
    function shade(hex, delta) {
      const m = /^#([0-9a-f]{6})$/i.exec(hex);
      if (!m) return hex;
      const n = parseInt(m[1], 16);
      const c = (shift) => Math.max(0, Math.min(255, ((n >> shift) & 255) + delta));
      return `#${((c(16) << 16) | (c(8) << 8) | c(0)).toString(16).padStart(6, "0")}`;
    }

    // ---- background: quiet deep space, subtle glow, tiny stars ----
    function initStars(W, H) {
      const stars = [];
      const count = Math.min(150, Math.floor((W * H) / 9000));
      for (let i = 0; i < count; i++) {
        stars.push({
          x: Math.random(), y: Math.random(),
          r: Math.random() * 0.9 + 0.2,
          tw: Math.random() * Math.PI * 2,
          speed: 0.3 + Math.random() * 1.2
        });
      }
      return stars;
    }

    function drawBackground(ctx, W, H) {
      const t = Date.now() / 1000;
      // smooth vertical gradient (near-black, slightly cool)
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, COLORS.bgTop);
      bg.addColorStop(1, COLORS.bgBottom);
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      // two very soft ambient glows (like macOS wallpapers) — subtle
      const glows = [
        { x: W * 0.3, y: H * 0.32, r: Math.max(W, H) * 0.35, c: "rgba(50,70,120,0.055)" },
        { x: W * 0.72, y: H * 0.68, r: Math.max(W, H) * 0.38, c: "rgba(90,50,110,0.045)" }
      ];
      for (const g of glows) {
        const grad = ctx.createRadialGradient(g.x, g.y, 0, g.x, g.y, g.r);
        grad.addColorStop(0, g.c);
        grad.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);
      }

      // fine starfield
      const stars = GALAXY.stars || (GALAXY.stars = initStars(W, H));
      for (const s of stars) {
        const a = 0.12 + 0.3 * Math.abs(Math.sin(t * s.speed + s.tw));
        ctx.fillStyle = `rgba(220,228,255,${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(s.x * W, s.y * H, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    /** Apple-style planet: soft gradient sphere, gentle highlight, no hard edges. */
    function drawPlanet(ctx, x, y, r, color, hovered, focused, dimmed) {
      const alpha = dimmed ? 0.3 : 1;
      // halo — faint, expands on hover
      const halo = ctx.createRadialGradient(x, y, r * 0.5, x, y, r * (hovered ? 3.1 : 2.3));
      halo.addColorStop(0, `${color.glow}${hovered ? 0.32 : 0.16})`);
      halo.addColorStop(1, `${color.glow}0)`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(x, y, r * (hovered ? 3.1 : 2.3), 0, Math.PI * 2);
      ctx.fill();

      // soft sphere
      const body = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.15, x, y, r * 1.15);
      body.addColorStop(0, focused ? "#ffffff" : color.light);
      body.addColorStop(0.42, color.main);
      body.addColorStop(1, shade(color.main, -55));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      // inner shadow at the limb for depth (soft)
      const limb = ctx.createRadialGradient(x + r * 0.25, y + r * 0.25, r * 0.25, x, y, r);
      limb.addColorStop(0, "rgba(0,0,0,0)");
      limb.addColorStop(1, "rgba(0,0,0,0.32)");
      ctx.fillStyle = limb;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      // tiny specular catch-light
      ctx.fillStyle = "rgba(255,255,255,0.5)";
      ctx.beginPath();
      ctx.ellipse(x - r * 0.32, y - r * 0.38, r * 0.14, r * 0.08, -0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (focused) {
        ctx.strokeStyle = "rgba(255,255,255,0.85)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x, y, r + 3.5, 0, Math.PI * 2);
        ctx.stroke();
      } else if (hovered) {
        ctx.strokeStyle = "rgba(255,255,255,0.4)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x, y, r + 3, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    /** Node key at a screen point (camera-aware). */
    function nodeAt(px, py) {
      const cam = GALAXY.camera;
      const wx = (px - cam.x) / cam.zoom;
      const wy = (py - cam.y) / cam.zoom;
      let best = null, bestD = Infinity;
      for (const n of GALAXY.layout) {
        const d = Math.hypot(n.x - wx, n.y - wy);
        if (d < n.r * 1.3 + 3 && d < bestD) {
          bestD = d;
          best = n;
        }
      }
      return best;
    }

    function focusSet() {
      if (!GALAXY.focus) return null;
      const set = new Set([GALAXY.focus]);
      for (const e of GALAXY.data.edges ?? []) {
        if (e.source === GALAXY.focus) set.add(e.target);
        if (e.target === GALAXY.focus) set.add(e.source);
      }
      return set;
    }

    /** Render one frame. */
    function render(ctx, W, H) {
      ctx.clearRect(0, 0, W, H);
      drawBackground(ctx, W, H);

      const data = GALAXY.data;
      if (!data || data.nodes.length === 0) {
        ctx.fillStyle = COLORS.textTertiary;
        ctx.font = `14px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("知识库还是空的 — 用 kb_add 导入文件,或用 kb_add_url 剪藏网页", W / 2, H / 2 - 10);
        ctx.fillStyle = COLORS.textTertiary;
        ctx.font = `12px ${FONT}`;
        ctx.fillText("之后这里会点亮一颗颗知识星球 ✨", W / 2, H / 2 + 18);
        return;
      }

      const cam = GALAXY.camera;
      const toS = (x, y) => ({ x: x * cam.zoom + cam.x, y: y * cam.zoom + cam.y });
      const focus = focusSet();
      const layoutByKey = new Map(GALAXY.layout.map((n) => [n.key, n]));

      // ---- links: hairline, quiet ----
      for (const e of data.edges ?? []) {
        const a = layoutByKey.get(e.source);
        const b = layoutByKey.get(e.target);
        if (!a || !b) continue;
        const pa = toS(a.x, a.y), pb = toS(b.x, b.y);
        const dim = focus !== null && (!focus.has(e.source) || !focus.has(e.target));
        const strength = Math.min(0.5, 0.12 + (e.weight ?? 1) * 0.07);
        const alpha = dim ? 0.04 : strength;
        ctx.strokeStyle = `rgba(140,160,220,${alpha.toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }

      // ---- center core: a calm, softly glowing orb ----
      const cx = W / 2, cy = H / 2;
      const t = Date.now() / 1000;
      const coreR = 24 * cam.zoom;
      const breathe = 1 + 0.035 * Math.sin(t * 0.8);
      const aura = ctx.createRadialGradient(cx, cy, coreR * 0.4, cx, cy, coreR * 3 * breathe);
      aura.addColorStop(0, "rgba(150,170,230,0.28)");
      aura.addColorStop(0.4, "rgba(120,140,210,0.1)");
      aura.addColorStop(1, "rgba(100,120,190,0)");
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR * 3 * breathe, 0, Math.PI * 2);
      ctx.fill();
      const coreBody = ctx.createRadialGradient(cx - coreR * 0.3, cy - coreR * 0.35, coreR * 0.2, cx, cy, coreR);
      coreBody.addColorStop(0, "#f4f6ff");
      coreBody.addColorStop(0.55, "#c6d2f2");
      coreBody.addColorStop(1, "#8ea0d8");
      ctx.fillStyle = coreBody;
      ctx.beginPath();
      ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(40,50,90,0.9)";
      ctx.font = `600 ${Math.max(10, 11 * cam.zoom)}px ${FONT}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("知识库", cx, cy + 0.5);

      // ---- planets ----
      for (const n of GALAXY.layout) {
        const p = toS(n.x, n.y);
        const color = COLORS[n.type] ?? COLORS.doc;
        const r = n.r * cam.zoom;
        const hovered = GALAXY.hover === n.key;
        const focused = GALAXY.focus === n.key;
        const dimmed = focus !== null && !focus.has(n.key);
        drawPlanet(ctx, p.x, p.y, r, color, hovered, focused, dimmed);
        if (hovered || focused || cam.zoom > 1.15) {
          const label = (n.title ?? "").slice(0, hovered || focused ? 32 : 16);
          ctx.font = `${hovered || focused ? 11 : 9}px ${FONT}`;
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.shadowColor = "rgba(0,0,0,0.9)";
          ctx.shadowBlur = 5;
          ctx.fillStyle = hovered || focused ? "#ffffff" : COLORS.textSecondary;
          ctx.fillText(label, p.x, p.y + r + 6);
          ctx.shadowBlur = 0;
        }
      }
    }

    // ---- tooltip ----
    let tooltip = null;
    function ensureTooltip() {
      if (tooltip && tooltip.isConnected) return tooltip;
      tooltip = document.createElement("div");
      tooltip.style.cssText =
        "position:fixed;z-index:100001;pointer-events:none;padding:10px 14px;border-radius:12px;" +
        "background:rgba(24,26,34,0.85);border:1px solid " + COLORS.glassBorder + ";" +
        "box-shadow:0 12px 40px rgba(0,0,0,0.5);font:12px/1.55 " + FONT + ";color:" + COLORS.textPrimary + ";" +
        "max-width:320px;backdrop-filter:blur(20px) saturate(180%);-webkit-backdrop-filter:blur(20px) saturate(180%);" +
        "display:none;";
      document.body.appendChild(tooltip);
      return tooltip;
    }
    function showTooltip(n, px, py) {
      const el = ensureTooltip();
      const color = COLORS[n.type] ?? COLORS.doc;
      const kind = n.type === "exp" ? "经验" : n.type === "web" ? "网页" : "文档";
      el.innerHTML =
        `<div style="color:${color.main};font-size:11px;font-weight:600;letter-spacing:.4px;margin-bottom:3px;">${kind}</div>` +
        `<div style="font-weight:600;font-size:12.5px;margin-bottom:3px;">${esc(n.title ?? "")}</div>` +
        `<div style="color:${COLORS.textTertiary};font-size:11px;">${esc(n.keywords?.join(" · ") ?? "")}</div>`;
      el.style.display = "block";
      const rect = el.getBoundingClientRect();
      let x = px + 16, y = py + 14;
      if (x + rect.width > window.innerWidth - 10) x = px - rect.width - 14;
      if (y + rect.height > window.innerHeight - 10) y = py - rect.height - 10;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    }
    function hideTooltip() {
      if (tooltip) tooltip.style.display = "none";
    }

    // ---- galaxy overlay ----
    function openGalaxy() {
      if (GALAXY.open) return;
      GALAXY.open = true;

      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:99998;display:flex;flex-direction:column;" +
        "background:" + COLORS.bgBottom + ";animation:dshKgFadeIn .22s ease;";
      const styleTag = document.createElement("style");
      styleTag.textContent = `
        @keyframes dshKgFadeIn { from { opacity:0; } to { opacity:1; } }
        @keyframes dshKgSlideIn { from { transform:translateX(26px); opacity:0; } to { transform:none; opacity:1; } }
        .dsh-kg-glass { background:${COLORS.glassBg}; backdrop-filter:blur(24px) saturate(180%); -webkit-backdrop-filter:blur(24px) saturate(180%); border-bottom:1px solid ${COLORS.glassBorder}; }
        .dsh-kg-btn { border:0;background:rgba(255,255,255,0.06);color:${COLORS.textSecondary};border-radius:10px;padding:7px 13px;cursor:pointer;font:12.5px ${FONT};transition:background .18s, transform .1s;letter-spacing:.2px; }
        .dsh-kg-btn:hover { background:rgba(255,255,255,0.12); color:${COLORS.textPrimary}; }
        .dsh-kg-btn:active { transform:scale(0.96); }
      `;
      document.head.appendChild(styleTag);
      GALAXY.el = overlay;
      GALAXY.styleTag = styleTag;

      // ---- top bar: quiet glass ----
      const topBar = document.createElement("div");
      topBar.className = "dsh-kg-glass";
      topBar.style.cssText = "display:flex;align-items:center;gap:20px;padding:12px 22px;";
      const titleGroup = document.createElement("div");
      titleGroup.style.cssText = "display:flex;flex-direction:column;gap:2px;";
      const title = document.createElement("span");
      title.innerHTML = `<span style="font-size:15px;opacity:.9;">🌌</span> <b style="color:${COLORS.textPrimary};font-size:14px;font-weight:600;letter-spacing:.2px;">知识库星系</b>`;
      title.style.cssText = "display:flex;align-items:center;gap:8px;";
      const sub = document.createElement("span");
      sub.id = "dsh-kg-stats";
      sub.textContent = "加载中…";
      sub.style.cssText = "color:" + COLORS.textTertiary + ";font-size:11px;";
      titleGroup.append(title, sub);

      const legend = document.createElement("div");
      legend.style.cssText = "display:flex;gap:18px;align-items:center;";
      for (const [type, label] of [["doc", "文档"], ["web", "网页"], ["exp", "经验"]]) {
        const c = COLORS[type];
        const item = document.createElement("span");
        item.style.cssText = "display:inline-flex;align-items:center;gap:7px;color:" + COLORS.textSecondary + ";font-size:11.5px;";
        const dot = document.createElement("span");
        dot.style.cssText = `width:9px;height:9px;border-radius:50%;background:radial-gradient(circle at 35% 35%,${c.light},${c.main});`;
        item.append(dot, document.createTextNode(label));
        legend.appendChild(item);
      }
      const hint = document.createElement("span");
      hint.textContent = "点击聚焦 · 拖拽平移 · 滚轮缩放 · 双击复位";
      hint.style.cssText = "color:" + COLORS.textTertiary + ";font-size:11px;";
      const spacer = document.createElement("span");
      spacer.style.cssText = "flex:1;";

      const resetBtn = document.createElement("button");
      resetBtn.className = "dsh-kg-btn";
      resetBtn.textContent = "复位";
      resetBtn.title = "重置视角";
      const refreshBtn = document.createElement("button");
      refreshBtn.className = "dsh-kg-btn";
      refreshBtn.textContent = "刷新";
      refreshBtn.title = "重新加载图谱";
      const close = document.createElement("button");
      close.className = "dsh-kg-btn";
      close.textContent = "关闭";
      close.style.background = "rgba(255,255,255,0.07)";
      topBar.append(titleGroup, legend, hint, spacer, resetBtn, refreshBtn, close);

      const wrap = document.createElement("div");
      wrap.style.cssText = "flex:1;position:relative;overflow:hidden;cursor:grab;";
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "width:100%;height:100%;display:block;";
      wrap.appendChild(canvas);
      overlay.append(topBar, wrap);
      document.body.appendChild(overlay);

      GALAXY.wrap = wrap;
      GALAXY.canvas = canvas;
      const ctx = canvas.getContext("2d");
      GALAXY.ctx = ctx;

      let resize = null;
      const doResize = () => {
        const rect = wrap.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(200, Math.floor(rect.width * dpr));
        canvas.height = Math.max(200, Math.floor(rect.height * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      };
      doResize();
      resize = doResize;
      GALAXY._resize = resize;
      window.addEventListener("resize", resize);

      const toLocal = (ev) => {
        const rect = canvas.getBoundingClientRect();
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
      };
      canvas.addEventListener("mousedown", (ev) => {
        GALAXY.drag = { active: true, lastX: ev.clientX, lastY: ev.clientY, moved: false };
        wrap.style.cursor = "grabbing";
      });
      window.addEventListener("mousemove", (ev) => {
        if (GALAXY.drag.active) {
          const dx = ev.clientX - GALAXY.drag.lastX;
          const dy = ev.clientY - GALAXY.drag.lastY;
          if (Math.abs(dx) + Math.abs(dy) > 3) GALAXY.drag.moved = true;
          GALAXY.camera.x += dx;
          GALAXY.camera.y += dy;
          GALAXY.drag.lastX = ev.clientX;
          GALAXY.drag.lastY = ev.clientY;
        } else {
          const p = toLocal(ev);
          const n = nodeAt(p.x, p.y);
          GALAXY.hover = n?.key ?? null;
          wrap.style.cursor = n ? "pointer" : "grab";
          if (n) showTooltip(n, ev.clientX, ev.clientY);
          else hideTooltip();
        }
      });
      window.addEventListener("mouseup", () => {
        GALAXY.drag.active = false;
        wrap.style.cursor = GALAXY.hover ? "pointer" : "grab";
      });
      canvas.addEventListener("click", (ev) => {
        if (GALAXY.drag.moved) return;
        const p = toLocal(ev);
        const n = nodeAt(p.x, p.y);
        if (n) {
          GALAXY.focus = n.key;
          showNodeDetail(n);
        } else {
          GALAXY.focus = null;
          hideTooltip();
        }
      });
      canvas.addEventListener("dblclick", () => {
        GALAXY.camera = { x: 0, y: 0, zoom: 1 };
        GALAXY.focus = null;
        hideTooltip();
      });
      canvas.addEventListener("wheel", (ev) => {
        ev.preventDefault();
        const p = toLocal(ev);
        const old = GALAXY.camera.zoom;
        const next = Math.min(2.6, Math.max(0.45, old * (ev.deltaY > 0 ? 0.9 : 1.11)));
        const k = next / old;
        GALAXY.camera.x = p.x - (p.x - GALAXY.camera.x) * k;
        GALAXY.camera.y = p.y - (p.y - GALAXY.camera.y) * k;
        GALAXY.camera.zoom = next;
      }, { passive: false });
      canvas.addEventListener("mouseleave", hideTooltip);

      (async () => {
        try {
          const s = await api("/stats");
          const el = document.getElementById("dsh-kg-stats");
          if (el) el.textContent = `${s.docs ?? 0} 个文档 · ${s.experiences ?? 0} 条经验`;
        } catch { /* keep */ }
      })();
      const loadGraph = async () => {
        try {
          const data = await api("/graph");
          GALAXY.data = data;
          const rect = wrap.getBoundingClientRect();
          GALAXY.layout = computeLayout(data, Math.max(400, rect.width), Math.max(400, rect.height));
          GALAXY.camera = { x: 0, y: 0, zoom: 1 };
        } catch {
          GALAXY.data = { nodes: [], edges: [] };
          GALAXY.layout = [];
        }
      };
      loadGraph();

      refreshBtn.addEventListener("click", loadGraph);
      resetBtn.addEventListener("click", () => {
        GALAXY.camera = { x: 0, y: 0, zoom: 1 };
        GALAXY.focus = null;
        hideTooltip();
      });

      const loop = () => {
        if (!GALAXY.open) return;
        const rect = wrap.getBoundingClientRect();
        const W = rect.width, H = rect.height;
        if (W > 0 && H > 0) render(ctx, W, H);
        GALAXY.anim = requestAnimationFrame(loop);
      };
      loop();

      close.addEventListener("click", closeGalaxy);
    }

    /** Slide-in detail panel — Apple-style glass sheet. */
    async function showNodeDetail(n) {
      GALAXY.focus = n.key;
      const existing = document.getElementById("dsh-kg-detail");
      if (existing) existing.remove();

      const panel = document.createElement("div");
      panel.id = "dsh-kg-detail";
      panel.style.cssText =
        "position:fixed;top:0;right:0;bottom:0;width:min(420px,88vw);z-index:100000;" +
        "display:flex;flex-direction:column;background:rgba(20,22,30,0.82);backdrop-filter:blur(28px) saturate(180%);" +
        "-webkit-backdrop-filter:blur(28px) saturate(180%);border-left:1px solid " + COLORS.glassBorder + ";" +
        "box-shadow:-24px 0 70px rgba(0,0,0,0.45);animation:dshKgSlideIn .26s cubic-bezier(.25,.8,.3,1);";
      const color = COLORS[n.type] ?? COLORS.doc;
      const kind = n.type === "exp" ? "经验" : n.type === "web" ? "网页" : "文档";

      const head = document.createElement("div");
      head.style.cssText = "padding:22px 24px 14px;border-bottom:1px solid " + COLORS.glassBorder + ";";
      const kindLine = document.createElement("div");
      kindLine.textContent = kind;
      kindLine.style.cssText = `color:${color.main};font-size:11px;font-weight:600;letter-spacing:.8px;margin-bottom:7px;text-transform:uppercase;`;
      const title = document.createElement("div");
      title.textContent = n.title ?? n.path ?? "";
      title.style.cssText = "color:" + COLORS.textPrimary + ";font-size:17px;font-weight:650;line-height:1.45;word-break:break-word;letter-spacing:.1px;";
      const path = document.createElement("div");
      path.textContent = n.path ?? "";
      path.style.cssText = "color:" + COLORS.textTertiary + ";font-size:11px;margin-top:7px;word-break:break-all;line-height:1.5;";
      const close = document.createElement("button");
      close.textContent = "✕";
      close.style.cssText =
        "position:absolute;top:16px;right:16px;border:0;background:rgba(255,255,255,0.07);color:" + COLORS.textSecondary + ";" +
        "border-radius:50%;width:30px;height:30px;cursor:pointer;font-size:12px;transition:background .15s;";
      close.addEventListener("click", () => { panel.remove(); GALAXY.focus = null; });
      close.addEventListener("mouseenter", () => (close.style.background = "rgba(255,110,110,0.3)"));
      close.addEventListener("mouseleave", () => (close.style.background = "rgba(255,255,255,0.07)"));
      head.append(kindLine, title, path, close);

      const body = document.createElement("div");
      body.style.cssText = "flex:1;overflow-y:auto;padding:18px 24px 28px;";
      const content = document.createElement("div");
      content.style.cssText = "color:" + COLORS.textSecondary + ";font-size:13px;line-height:1.8;white-space:pre-wrap;word-break:break-word;";
      content.textContent = "加载全文…";
      body.appendChild(content);

      const relatedTitle = document.createElement("div");
      relatedTitle.textContent = "关联知识";
      relatedTitle.style.cssText = "color:" + COLORS.textSecondary + ";font-size:12px;font-weight:600;margin:22px 0 10px;letter-spacing:.2px;";
      const relatedBox = document.createElement("div");
      relatedBox.style.cssText = "display:flex;flex-direction:column;gap:7px;";
      body.append(relatedTitle, relatedBox);

      const links = (GALAXY.data.edges ?? []).filter(
        (e) => e.source === n.key || e.target === n.key
      ).sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
      const layoutByKey = new Map(GALAXY.layout.map((l) => [l.key, l]));
      if (links.length === 0) {
        relatedBox.innerHTML = `<div style="color:${COLORS.textTertiary};font-size:12px;">暂无关联条目</div>`;
      } else {
        for (const e of links.slice(0, 8)) {
          const otherKey = e.source === n.key ? e.target : e.source;
          const other = layoutByKey.get(otherKey);
          if (!other) continue;
          const row = document.createElement("button");
          row.style.cssText =
            "display:flex;align-items:center;gap:9px;text-align:left;padding:9px 12px;border-radius:11px;" +
            "border:1px solid " + COLORS.glassBorder + ";background:rgba(255,255,255,0.04);color:" + COLORS.textSecondary + ";" +
            "cursor:pointer;font:12.5px " + FONT + ";transition:background .15s;";
          const dot = document.createElement("span");
          const rc = COLORS[other.type] ?? COLORS.doc;
          dot.style.cssText = `width:8px;height:8px;border-radius:50%;background:${rc.main};flex:0 0 auto;`;
          const label = document.createElement("span");
          label.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:" + COLORS.textPrimary + ";";
          label.textContent = other.title ?? otherKey;
          const weight = document.createElement("span");
          weight.textContent = `关联 ${e.weight ?? 1}`;
          weight.style.cssText = "color:" + COLORS.textTertiary + ";font-size:10px;flex:0 0 auto;";
          row.append(dot, label, weight);
          row.addEventListener("mouseenter", () => (row.style.background = "rgba(255,255,255,0.09)"));
          row.addEventListener("mouseleave", () => (row.style.background = "rgba(255,255,255,0.04)"));
          row.addEventListener("click", () => {
            GALAXY.focus = otherKey;
            showNodeDetail(other);
          });
          relatedBox.appendChild(row);
        }
      }

      panel.append(head, body);
      document.body.appendChild(panel);

      try {
        const data = await api(`/doc?key=${encodeURIComponent(n.key)}`);
        content.textContent = data.text || "(无内容)";
        if (data.url) {
          const linkRow = document.createElement("div");
          linkRow.style.cssText = "margin-top:18px;padding-top:16px;border-top:1px solid " + COLORS.glassBorder + ";";
          const a = document.createElement("a");
          a.href = data.url;
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = `在浏览器打开原文 ↗`;
          a.style.cssText = "color:" + COLORS.doc.main + ";font-size:12.5px;text-decoration:none;";
          a.addEventListener("mouseenter", () => (a.style.textDecoration = "underline"));
          a.addEventListener("mouseleave", () => (a.style.textDecoration = "none"));
          linkRow.appendChild(a);
          body.appendChild(linkRow);
        }
      } catch (e) {
        content.textContent = `⚠️ 读取失败: ${e.message}`;
      }
    }

    function closeGalaxy() {
      if (!GALAXY.open) return;
      GALAXY.open = false;
      cancelAnimationFrame(GALAXY.anim);
      if (GALAXY._resize) window.removeEventListener("resize", GALAXY._resize);
      GALAXY.styleTag?.remove();
      GALAXY.el?.remove();
      document.getElementById("dsh-kg-detail")?.remove();
      hideTooltip();
      GALAXY.el = null;
      GALAXY.ctx = null;
      GALAXY.canvas = null;
      GALAXY.wrap = null;
      GALAXY._resize = null;
      GALAXY.styleTag = null;
      GALAXY.hover = null;
      GALAXY.focus = null;
      GALAXY.stars = null;
    }

    /** Top-right floating button; draggable; auto-avoids DSH chrome. */
    function mountGalaxyButton() {
      if (document.querySelector(".dsh-knowledge-galaxy-btn")) return;
      const btn = document.createElement("button");
      btn.className = "dsh-knowledge-galaxy-btn";
      btn.title = "知识库星系图谱 (按住可拖动)";
      btn.innerHTML = `<span style="font-size:16px;line-height:1;opacity:.92;">🌌</span>`;
      btn.style.cssText =
        "position:absolute;width:38px;height:38px;border-radius:11px;cursor:grab;user-select:none;pointer-events:auto;" +
        "border:1px solid " + COLORS.glassBorder + ";background:rgba(24,26,34,0.7);" +
        "backdrop-filter:blur(18px) saturate(180%);-webkit-backdrop-filter:blur(18px) saturate(180%);" +
        "display:flex;align-items:center;justify-content:center;z-index:30;" +
        "box-shadow:0 6px 24px rgba(0,0,0,0.45);transition:transform .18s ease, box-shadow .18s ease;touch-action:none;";
      btn.addEventListener("mouseenter", () => {
        btn.style.transform = "translateY(-1.5px) scale(1.05)";
        btn.style.boxShadow = "0 10px 30px rgba(0,0,0,0.55), 0 0 0 1px rgba(10,132,255,0.35)";
      });
      btn.addEventListener("mouseleave", () => {
        btn.style.transform = "";
        btn.style.boxShadow = "";
      });

      let dragging = false, moved = false, startX = 0, startY = 0, origX = 0, origY = 0;
      const onDown = (ev) => {
        dragging = true;
        moved = false;
        const pos = btn.getBoundingClientRect();
        startX = ev.clientX; startY = ev.clientY;
        origX = pos.left; origY = pos.top;
        btn.style.cursor = "grabbing";
        ev.preventDefault();
      };
      const onMove = (ev) => {
        if (!dragging) return;
        const dx = ev.clientX - startX, dy = ev.clientY - startY;
        if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
        btn.style.left = `${origX + dx}px`;
        btn.style.top = `${origY + dy}px`;
        btn.style.right = "auto";
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        btn.style.cursor = "grab";
        if (!moved) openGalaxy();
        const r = btn.getBoundingClientRect();
        if (r.right > window.innerWidth) btn.style.left = `${window.innerWidth - r.width - 8}px`;
        if (r.top < 4) btn.style.top = "4px";
      };
      btn.addEventListener("mousedown", onDown);
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      btn.addEventListener("touchstart", (ev) => onDown(ev.touches[0]), { passive: false });
      window.addEventListener("touchmove", (ev) => { if (dragging) onMove(ev.touches[0]); }, { passive: false });
      window.addEventListener("touchend", onUp);

      const overlay = document.querySelector('[data-shell-overlay]');
      if (overlay) {
        overlay.appendChild(btn);
        btn.style.top = "14px";
        btn.style.right = "14px";
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const siblings = Array.from(overlay.children).filter(
              (c) => c !== btn && c.getBoundingClientRect().width > 0 && c.getBoundingClientRect().height > 0
            );
            if (siblings.length > 0) {
              const lefts = siblings.map((c) => c.getBoundingClientRect().left).filter((v) => v > 0);
              if (lefts.length > 0) {
                const leftmost = Math.min(...lefts);
                btn.style.left = `${Math.max(8, leftmost - 50)}px`;
                btn.style.right = "auto";
              }
            }
            const r = btn.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (hit && hit !== btn && !overlay.contains(hit) && hit.closest?.(".dsh-knowledge-galaxy-btn") === null) {
              btn.style.top = "64px";
            }
          });
        });
      } else {
        btn.style.position = "fixed";
        btn.style.top = "14px";
        btn.style.right = "14px";
        document.body.appendChild(btn);
      }
      btn._cleanup = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      return btn;
    }

    // ---- wiring ----
    let scheduled = false;
    const schedule = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        scan();
      });
    };

    let observer = null;
    let interval = null;

    const apply = () => {
      if (observer) return;
      observer = new MutationObserver(() => schedule());
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });
      interval = window.setInterval(scan, 1500);
      scan();
      mountGalaxyButton();
    };
    const dispose = () => {
      if (observer) observer.disconnect();
      if (interval !== null) window.clearInterval(interval);
      observer = null;
      interval = null;
      handled.clear();
      closeGalaxy();
      document.querySelectorAll(".dsh-knowledge-galaxy-btn").forEach((b) => {
        if (typeof b._cleanup === "function") b._cleanup();
        b.remove();
      });
    };

    return {
      apply,
      inject: ["sessions"],
      dispose
    };
  }
});
