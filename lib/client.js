/**
 * dsh-knowledge client half (browser):
 *  1. kbquery fences → interactive search panel.
 *  2. Top-right 🌌 button → knowledge graph (Obsidian-style usability):
 *     - nodes carry an ICON + always-visible short label + type color
 *       (doc 📄 blue / web 🌐 green / exp 🧠 orange) — triple recognition
 *     - nodes are DRAGGABLE to arrange (pinned after drop)
 *     - toolbar search filters nodes live; legend toggles types on/off
 *     - click a node → neighbors + links light up, others dim; a slide-in
 *       detail panel shows full text + related items
 *     - drag empty space = pan, wheel = zoom at cursor, Esc/double-click =
 *       reset, Esc also closes the detail panel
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

    // ---- design tokens ----
    const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, system-ui, sans-serif";
    const ICONS = { doc: "📄", web: "🌐", exp: "🧠" };
    const TYPE_META = {
      doc: { label: "文档", icon: "📄", main: "#0A84FF", light: "#5EB0FF", dark: "#0653B8", halo: "rgba(10,132,255," },
      web: { label: "网页", icon: "🌐", main: "#30D158", light: "#6FE39A", dark: "#0E9F4E", halo: "rgba(48,209,88," },
      exp: { label: "经验", icon: "🧠", main: "#FF9F0A", light: "#FFC24D", dark: "#C26A00", halo: "rgba(255,159,10," }
    };
    const NEUTRAL = {
      textPrimary: "#F2F4F8",
      textSecondary: "rgba(235,237,245,0.66)",
      textTertiary: "rgba(235,237,245,0.36)",
      glassBg: "rgba(24,26,34,0.72)",
      glassBorder: "rgba(255,255,255,0.09)",
      bgTop: "#101218",
      bgBottom: "#0a0c11",
      panelBg: "rgba(18,20,27,0.9)"
    };

    const handled = new Map();

    function blockText(block) {
      return (block.textContent ?? "").trim();
    }
    function isKbBlock(block) {
      if (/^```kbquery/i.test(blockText(block))) return true;
      return specOfBlock(block) !== null;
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
        "position:relative;width:100%;margin:10px 0;border-radius:12px;overflow:hidden;" +
        "border:1px solid " + NEUTRAL.glassBorder + ";background:" + NEUTRAL.glassBg + ";" +
        "backdrop-filter:blur(18px) saturate(160%);-webkit-backdrop-filter:blur(18px) saturate(160%);" +
        "font:13px/1.6 " + FONT + ";box-shadow:0 6px 24px rgba(0,0,0,0.3);";
      block.after(container);
      return container;
    }
    function hideSource(el) {
      el.style.display = "none";
    }
    function esc(s) {
      return String(s ?? "").replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
      }[c]));
    }
    async function api(path) {
      const res = await fetch(`${API_BASE}${path}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }

    // ---- kbquery search panel (quiet, consistent) ----
    function buildPanel(container, spec) {
      const placeholder = typeof spec.placeholder === "string" ? spec.placeholder : "搜索知识库…";
      const initialQ = typeof spec.q === "string" ? spec.q : "";

      const header = document.createElement("div");
      header.style.cssText = "display:flex;align-items:center;gap:10px;padding:11px 13px;border-bottom:1px solid " + NEUTRAL.glassBorder + ";";
      const title = document.createElement("span");
      title.textContent = "📚 知识库";
      title.style.cssText = "font-weight:600;color:" + NEUTRAL.textPrimary + ";white-space:nowrap;font-size:13px;";
      const input = document.createElement("input");
      input.type = "search";
      input.placeholder = placeholder;
      input.value = initialQ;
      input.style.cssText =
        "flex:1;min-width:0;padding:6px 11px;border-radius:9px;border:1px solid " + NEUTRAL.glassBorder + ";" +
        "background:rgba(0,0,0,0.3);color:" + NEUTRAL.textPrimary + ";font:13px/1.5 " + FONT + ";outline:none;transition:border-color .15s;";
      input.addEventListener("focus", () => (input.style.borderColor = "rgba(10,132,255,0.55)"));
      input.addEventListener("blur", () => (input.style.borderColor = NEUTRAL.glassBorder));
      const stats = document.createElement("span");
      stats.textContent = "…";
      stats.style.cssText = "color:" + NEUTRAL.textTertiary + ";font-size:11px;white-space:nowrap;";
      header.append(title, input, stats);
      container.appendChild(header);

      const body = document.createElement("div");
      body.style.cssText = "max-height:460px;overflow-y:auto;padding:9px;";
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
          empty.style.cssText = "padding:26px;text-align:center;color:" + NEUTRAL.textTertiary + ";font-size:13px;";
          body.appendChild(empty);
          return;
        }
        for (const h of hits) {
          const card = document.createElement("div");
          card.style.cssText =
            "padding:10px 12px;margin-bottom:6px;border-radius:10px;background:rgba(255,255,255,0.04);" +
            "border:1px solid rgba(255,255,255,0.05);";
          const isExp = h.kind === "experience";
          const head = document.createElement("div");
          head.style.cssText = "display:flex;align-items:center;gap:7px;";
          const badge = document.createElement("span");
          badge.textContent = isExp ? ICONS.exp : ICONS.doc;
          badge.style.cssText = "font-size:12px;";
          const name = document.createElement("span");
          name.textContent = h.title || "(无标题)";
          name.style.cssText = "font-weight:600;color:" + NEUTRAL.textPrimary + ";overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;";
          head.append(badge, name);
          const meta = document.createElement("div");
          meta.textContent = `${isExp ? "经验" : h.kind ?? "文档"} · ${h.path ?? ""}${h.startLine ? ` · 第 ${h.startLine} 行` : ""}`;
          meta.style.cssText = "color:" + NEUTRAL.textTertiary + ";font-size:11px;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
          const snip = document.createElement("div");
          snip.textContent = h.snippet ?? "";
          snip.style.cssText = "color:" + NEUTRAL.textSecondary + ";font-size:12px;margin-top:5px;white-space:pre-wrap;word-break:break-word;max-height:64px;overflow:hidden;line-height:1.55;";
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
        body.innerHTML = '<div style="padding:20px;text-align:center;color:' + NEUTRAL.textTertiary + ';">搜索中…</div>';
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

    // ---- DOM watcher ----
    function scan() {
      for (const [el, state] of handled) {
        if (!el.isConnected) handled.delete(el);
      }
      const candidates = document.querySelectorAll(".md-code-block, .code-block, .code-block-small, pre");
      for (const block of candidates) {
        if (!isKbBlock(block)) continue;
        if (handled.has(block)) continue;
        const spec = specOfBlock(block);
        if (spec === null) continue;
        if (block.closest("[data-streaming]") !== null) continue;
        handled.set(block, { spec });
        const container = mountTarget(block);
        hideSource(block);
        buildPanel(container, spec);
      }
    }

    // ================================================================ graph

    const G = {
      open: false,
      el: null,
      ctx: null,
      canvas: null,
      wrap: null,
      anim: null,
      styleTag: null,
      data: { nodes: [], edges: [] },
      layout: [], // {key,type,title,keywords,x,y,r, pinned}
      camera: { x: 0, y: 0, zoom: 1 },
      hover: null,
      focus: null,
      drag: { active: false, mode: null, lastX: 0, lastY: 0, moved: false, node: null },
      filter: { text: "", types: { doc: true, web: true, exp: true } },
      showLabels: true,
      showEdges: true,
      settle: 0, // 0..1 entrance animation progress (0 = all at center)
      ripples: [], // {x, y, r0, born} click ripples
      // interactive drag physics: while dragging a node it acts as an anchor
      // and pulls its neighbors along springs; on release they spring back.
      dragSpring: { active: false, anchor: null, vel: new Map() },
      stars: null
    };

    function hash01(key) {
      let h = 2166136261;
      for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return ((h >>> 0) % 100000) / 100000;
    }

    /** Approx visual extent of a node (dot radius + SHORT label chip). Labels
     *  are deliberately compact (≈5 chars at rest) so nodes stay close and
     *  readable; full titles appear on hover/focus. */
    function nodeVisualExtent(n) {
      const dot = Math.max(7, n.r * 0.72);
      // compact default label ~5 chars wide + icon + padding
      const labelW = 16 + 5 * 5.2 + 10;
      return Math.max(dot + 6, labelW * 0.72);
    }
    /** Map content weight to a node radius: docs 9–19, experiences 8–15,
     *  so big documents are clearly bigger than small notes. */
    function weightRadius(n) {
      const w = Math.max(1, Number(n.weight) || 1);
      if (n.type === "exp") return Math.min(15, 8 + Math.log2(w) * 2.2);
      return Math.min(19, 9 + Math.log2(w) * 2.6);
    }

    /** Force-directed layout (springs for shared keywords, repulsion, center
     *  gravity). Pinned nodes stay put. Settles static — no overlap. */
    function computeLayout(data, W, H) {
      const nodes = data.nodes.map((n) => {
        const base = n.type === "exp" ? 9 : 11;
        return {
          key: n.key,
          type: n.type,
          title: n.title,
          keywords: n.keywords ?? [],
          weight: n.weight ?? 1,
          r: Math.max(base, weightRadius(n)),
          x: W / 2 + (hash01(n.key) - 0.5) * Math.min(W, H) * 0.5,
          y: H / 2 + (hash01(n.key + ":y") - 0.5) * Math.min(W, H) * 0.5,
          vx: 0, vy: 0, pinned: false,
          driftA: hash01(n.key + ":drift") * Math.PI * 2,
          driftS: 0.35 + hash01(n.key + ":ds") * 0.7
        };
      });
      const byKey = new Map(nodes.map((n) => [n.key, n]));
      const edges = (data.edges ?? []).map((e) => ({ a: byKey.get(e.source), b: byKey.get(e.target), w: Math.max(1, e.weight ?? 1) }));
      const scale = Math.min(W, H);
      const restBase = scale * 0.06;
      const restMin = scale * 0.03;
      const kSpring = 0.045, kRep = 950, kCenter = 0.004, damping = 0.82;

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
            // hard minimum separation: never let label footprints collide
            const minSep = (nodeVisualExtent(a) + nodeVisualExtent(b)) * 0.62 + 2;
            if (d < minSep) {
              const push = (minSep - d) * 0.5;
              const ux = dx / d, uy = dy / d;
              a.x -= ux * push; a.y -= uy * push;
              b.x += ux * push; b.y += uy * push;
            }
          }
        }
        for (const e of edges) {
          const a = e.a, b = e.b;
          if (a.pinned && b.pinned) continue;
          const dx = b.x - a.x, dy = b.y - a.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const rest = Math.max(restMin, restBase - e.w * 3);
          const f = kSpring * (d - rest);
          const fx = (dx / d) * f, fy = (dy / d) * f;
          if (!a.pinned) { a.vx += fx; a.vy += fy; }
          if (!b.pinned) { b.vx -= fx; b.vy -= fy; }
        }
        const cx = W / 2, cy = H / 2;
        for (const n of nodes) {
          if (n.pinned) continue;
          const dx = cx - n.x, dy = cy - n.y;
          n.vx += dx * kCenter;
          n.vy += dy * kCenter;
          const targetR = n.type === "doc" ? scale * 0.14 : n.type === "web" ? scale * 0.21 : scale * 0.28;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          n.vx += (dx / d) * (d - targetR) * 0.002;
          n.vy += (dy / d) * (d - targetR) * 0.002;
          n.vx *= damping;
          n.vy *= damping;
          n.x += n.vx;
          n.y += n.vy;
        }
      }
      for (const n of nodes) {
        n.x = Math.max(36, Math.min(W - 36, n.x));
        n.y = Math.max(36, Math.min(H - 36, n.y));
      }

      // ---- collision resolution: separate nodes so their VISUAL bounding
      // boxes (chip + label below) never overlap. Runs after the physics
      // settles; pinned nodes stay put, others are pushed apart. ----
      // visual footprint = dot radius + the always-on label chip extending
      // to the right (approx text width at ~6px/char, capped).
      const visualR = (n) => nodeVisualExtent(n) * 0.6;
      for (let pass = 0; pass < 160; pass++) {
        let movedAny = false;
        for (let i = 0; i < nodes.length; i++) {
          for (let j = i + 1; j < nodes.length; j++) {
            const a = nodes[i], b = nodes[j];
            if (a.pinned && b.pinned) continue;
            const dx = b.x - a.x, dy = b.y - a.y;
            const d = Math.hypot(dx, dy) || 0.01;
            const minD = (visualR(a) + visualR(b)) * 1.0 + 8;
            if (d >= minD) continue;
            const push = (minD - d) / 2 + 0.5;
            const nx = dx / d, ny = dy / d;
            if (!a.pinned) { a.x -= nx * push; a.y -= ny * push; }
            if (!b.pinned) { b.x += nx * push; b.y += ny * push; }
            movedAny = true;
          }
        }
        if (!movedAny) break;
      }
      // re-clamp after collision push
      for (const n of nodes) {
        n.x = Math.max(30, Math.min(W - 30, n.x));
        n.y = Math.max(30, Math.min(H - 30, n.y));
        // entrance animation: keep target in tx/ty, start from near-center
        n.tx = n.x;
        n.ty = n.y;
        const a = hash01(n.key + ":spread") * Math.PI * 2;
        const spread = Math.min(W, H) * 0.05;
        n.x = W / 2 + Math.cos(a) * spread * (0.4 + hash01(n.key + ":r") * 0.6);
        n.y = H / 2 + Math.sin(a) * spread * (0.4 + hash01(n.key + ":r") * 0.6);
      }
      return nodes;
    }

    function shade(hex, delta) {
      const m = /^#([0-9a-f]{6})$/i.exec(hex);
      if (!m) return hex;
      const n = parseInt(m[1], 16);
      const c = (shift) => Math.max(0, Math.min(255, ((n >> shift) & 255) + delta));
      return `#${((c(16) << 16) | (c(8) << 8) | c(0)).toString(16).padStart(6, "0")}`;
    }

    // ---- background: flat deep neutral (Obsidian-like, no decoration) ----
    function drawBackground(ctx, W, H) {
      ctx.fillStyle = NEUTRAL.bgBottom;
      ctx.fillRect(0, 0, W, H);
      // very subtle center vignette for depth, nothing else
      const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.2, W / 2, H / 2, Math.max(W, H) * 0.75);
      vg.addColorStop(0, "rgba(255,255,255,0.015)");
      vg.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = vg;
      ctx.fillRect(0, 0, W, H);
    }

    /**
     * Draw one node — Obsidian-style: a plain colored dot. Size reflects
     * content weight. Labels appear ONLY on hover/focus (Obsidian behaviour);
     * a small label toggle can force-show them.
     */
    function drawNode(ctx, n, px, py, zoom) {
      const meta = TYPE_META[n.type] ?? TYPE_META.doc;
      const hovered = G.hover === n.key;
      const focused = G.focus === n.key;
      const r = Math.max(4, (n.r * 0.62) * zoom) * (hovered || focused ? 1.5 : 1) * (n._br ?? 1);
      const dimmed = dimFactor(n);
      const alpha = 1 - dimmed * 0.9;

      ctx.globalAlpha = alpha;

      // soft halo (only when hovered/focused or showLabels)
      if (hovered || focused) {
        const halo = ctx.createRadialGradient(px, py, r * 0.4, px, py, r * 3.2);
        halo.addColorStop(0, `${meta.halo}0.35)`);
        halo.addColorStop(1, `${meta.halo}0)`);
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(px, py, r * 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // the dot itself (flat color — Obsidian style)
      ctx.fillStyle = meta.main;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
      // subtle darker rim so dots read on dark bg
      ctx.strokeStyle = "rgba(0,0,0,0.35)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.stroke();

      // selection ring (focus)
      if (focused) {
        ctx.strokeStyle = "rgba(255,255,255,0.9)";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(px, py, r + 3.5, 0, Math.PI * 2);
        ctx.stroke();
      }

      // label: compact by default (≈5 chars, icon hidden) so nodes stay close;
      // hover/focus expands to full "icon + title" chip.
      if ((G.showLabels || hovered || focused) && zoom >= 0.75) {
        const expanded = hovered || focused;
        // compact default label: 5 chars; expanded: up to 30
        const maxLen = expanded ? 30 : zoom < 0.95 ? 4 : 6;
        let label = (n.title ?? "").trim();
        label = label.length > maxLen ? label.slice(0, maxLen - 1) + "…" : label;
        const fs = expanded ? 11 : 9.5;
        ctx.font = `${fs}px ${FONT}`;
        const tw = ctx.measureText(label).width;
        const iconW = expanded ? 14 : 0;
        const padX = expanded ? 5 : 4, padY = 2;
        const lx = px + r + 4;
        const ly = py - (fs / 2) - padY;
        const w = tw + iconW + padX * 2 + (expanded ? 2 : 0);
        const h = fs + padY * 2 + 1;
        // chip background
        ctx.fillStyle = expanded ? "rgba(22,25,34,0.94)" : "rgba(10,12,18,0.6)";
        ctx.strokeStyle = expanded ? "rgba(255,255,255,0.32)" : "rgba(255,255,255,0.1)";
        ctx.lineWidth = 1;
        roundRect(ctx, lx, ly, w, h, 5);
        ctx.fill();
        ctx.stroke();
        if (expanded) {
          ctx.font = `11px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(meta.icon, lx + 8, py + 0.5);
        }
        ctx.font = `${fs}px ${FONT}`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillStyle = expanded ? "#ffffff" : NEUTRAL.textSecondary;
        ctx.fillText(label, lx + iconW + 4, py + 0.5);
      }
      ctx.globalAlpha = 1;
    }

    function roundRect(ctx, x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    /** Dim factor 0..1 for a node (filter text / type / focus). */
    function dimFactor(n) {
      const f = G.filter;
      if (!f.types[n.type]) return 1;
      if (f.text) {
        const hay = `${n.title ?? ""} ${(n.keywords ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(f.text.toLowerCase())) return 1;
      }
      if (G.focus) {
        const set = focusSet();
        if (!set.has(n.key)) return 0.85;
      }
      return 0;
    }

    function focusSet() {
      if (!G.focus) return null;
      const set = new Set([G.focus]);
      for (const e of G.data.edges ?? []) {
        if (e.source === G.focus) set.add(e.target);
        if (e.target === G.focus) set.add(e.source);
      }
      return set;
    }

    /** Node under a world-space point. */
    function nodeAtWorld(wx, wy) {
      let best = null, bestD = Infinity;
      for (const n of G.layout) {
        const d = Math.hypot(n.x + (n.dx ?? 0) - wx, n.y + (n.dy ?? 0) - wy);
        const hitR = Math.max(7, n.r * 0.62 * 1.5 + 4);
        if (d < hitR && d < bestD) {
          bestD = d;
          best = n;
        }
      }
      return best;
    }

    /** Render one frame. */
    function render(ctx, W, H) {
      ctx.clearRect(0, 0, W, H);
      drawBackground(ctx, W, H);

      const data = G.data;
      if (!data || data.nodes.length === 0) {
        ctx.fillStyle = NEUTRAL.textTertiary;
        ctx.font = `13.5px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("知识库还是空的 — 让模型用 kb_add 导入文件,或用 kb_add_url 剪藏网页", W / 2, H / 2 - 12);
        ctx.fillText("之后这里会点亮一颗颗知识节点 ✨", W / 2, H / 2 + 16);
        return;
      }

      const cam = G.camera;
      const toS = (x, y) => ({ x: x * cam.zoom + cam.x, y: y * cam.zoom + cam.y });
      const focus = focusSet();
      const layoutByKey = new Map(G.layout.map((n) => [n.key, n]));

      // ---- entrance animation + idle drift: nodes glide from center to
      // their settled position, then keep a slow organic wander around it
      // (Obsidian particle feel). Each node records a short trail.
      // While a node is being dragged it becomes a spring anchor that pulls
      // its neighbors along; those neighbors keep velocity and spring back.
      G.settle = Math.min(1, G.settle + 0.018);
      const ease = 1 - Math.pow(1 - G.settle, 3); // cubic ease-out
      const tSec = Date.now() / 1000;
      const ds = G.dragSpring;
      // clear the released anchor once neighbors have eased back (or timeout)
      if (ds.anchor && !ds.active && ds._releasedAt) {
        const allStill = (data.edges ?? []).every((e) => {
          if (e.source !== ds.anchor.key && e.target !== ds.anchor.key) return true;
          const other = e.source === ds.anchor.key ? layoutByKey.get(e.target) : layoutByKey.get(e.source);
          return !other || (!other.vx && !other.vy);
        });
        if (allStill || Date.now() - ds._releasedAt > 900) {
          ds.anchor = null;
          ds._releasedAt = 0;
        }
      }

      // ---- drag spring physics: anchor pulls 1-hop neighbors, which in
      // turn pull their neighbors (2-hop, attenuated) — chain reaction ----
      if (ds.active && ds.anchor && G.drag.mode === "node") {
        const ax = ds.anchor.x, ay = ds.anchor.y;
        const restBase = Math.min(W, H) * 0.06;
        const neighborKeys = new Set();
        for (const e of data.edges ?? []) {
          if (e.source === ds.anchor.key) neighborKeys.add(e.target);
          else if (e.target === ds.anchor.key) neighborKeys.add(e.source);
        }
        // pass 1: direct neighbors ease toward the anchor at rest distance
        // (position interpolation — smooth, no oscillation)
        for (const e of data.edges ?? []) {
          let other = null;
          if (e.source === ds.anchor.key) other = layoutByKey.get(e.target);
          else if (e.target === ds.anchor.key) other = layoutByKey.get(e.source);
          if (!other || other.pinned) continue;
          const d = Math.hypot(ax - other.x, ay - other.y) || 1;
          const rest = Math.max(24, restBase - (e.weight ?? 1) * 4);
          // desired point: along the line from anchor to node, at rest length
          const tx = ax + ((other.x - ax) / d) * rest;
          const ty = ay + ((other.y - ay) / d) * rest;
          other.x += (tx - other.x) * 0.055;
          other.y += (ty - other.y) * 0.055;
          other.vx = (tx - other.x) * 0.4;
          other.vy = (ty - other.y) * 0.4;
        }
        // pass 2: neighbors-of-neighbors ease toward their neighbor (barely)
        for (const nk of neighborKeys) {
          const nb = layoutByKey.get(nk);
          if (!nb || nb.pinned) continue;
          for (const e of data.edges ?? []) {
            let other = null;
            if (e.source === nk) other = layoutByKey.get(e.target);
            else if (e.target === nk) other = layoutByKey.get(e.source);
            if (!other || other.pinned || other.key === ds.anchor.key || neighborKeys.has(other.key)) continue;
            const d = Math.hypot(nb.x - other.x, nb.y - other.y) || 1;
            const rest = Math.max(24, restBase - (e.weight ?? 1) * 4);
            const tx = nb.x + ((other.x - nb.x) / d) * rest;
            const ty = nb.y + ((other.y - nb.y) / d) * rest;
            other.x += (tx - other.x) * 0.03;
            other.y += (ty - other.y) * 0.03;
            other.vx = (tx - other.x) * 0.25;
            other.vy = (ty - other.y) * 0.25;
          }
        }
      }

      for (const n of G.layout) {
        if (n.pinned) { n.x = n.tx; n.y = n.ty; continue; }
        // nodes influenced by drag spring keep their spring position until
        // released; then ease back to target. (was pulled → has residual vx)
        const influenced = ds.active && ds.anchor && ds.anchor.key !== n.key && (n.vx || n.vy);
        if (influenced) {
          n._br = 1 + 0.03 * Math.sin(tSec * 1.1 + hash01(n.key + ":b") * Math.PI * 2);
          n.dx = 0; n.dy = 0;
          if (n.trail) n.trail.length = 0;
          continue;
        }
        // released neighbors: ease smoothly back to their settled target
        if (ds.anchor && !ds.active && ds.anchor.key !== n.key && (n.vx || n.vy)) {
          n.x = n.x + (n.tx - n.x) * 0.05;
          n.y = n.y + (n.ty - n.y) * 0.05;
          n.vx *= 0.9;
          n.vy *= 0.9;
          if (Math.abs(n.tx - n.x) < 0.5 && Math.abs(n.ty - n.y) < 0.5) { n.vx = 0; n.vy = 0; }
          n._br = 1;
          n.dx = 0; n.dy = 0;
          if (n.trail) n.trail.length = 0;
          continue;
        }
        n.x = n.x + (n.tx - n.x) * ease;
        n.y = n.y + (n.ty - n.y) * ease;
        // idle breathing: tiny radial wobble around the target
        n._br = 1 + 0.03 * Math.sin(tSec * 1.1 + hash01(n.key + ":b") * Math.PI * 2);
        // gentle drift: two out-of-phase sines → organic wander, ±6px
        if (G.settle > 0.85) {
          const amp = 6;
          const dx = Math.sin(tSec * n.driftS + n.driftA) * amp * 0.6 + Math.sin(tSec * n.driftS * 0.53 + n.driftA * 2.7) * amp * 0.4;
          const dy = Math.cos(tSec * n.driftS * 0.7 + n.driftA * 1.4) * amp * 0.6 + Math.cos(tSec * n.driftS * 0.43 + n.driftA * 3.1) * amp * 0.4;
          n.dx = dx;
          n.dy = dy;
          // trail (recent screen-ish world positions, fixed length)
          if (!n.trail) n.trail = [];
          n.trail.push({ x: n.x + dx, y: n.y + dy, t: tSec });
          if (n.trail.length > 6) n.trail.shift();
        } else {
          n.dx = 0; n.dy = 0;
          if (n.trail) n.trail.length = 0;
        }
      }

      // ---- edges (drawn UNDER nodes; endpoints at dot edge, not center) ----
      if (G.showEdges) for (const e of data.edges ?? []) {
        const a = layoutByKey.get(e.source);
        const b = layoutByKey.get(e.target);
        if (!a || !b) continue;
        // skip fully hidden endpoints
        const da = dimFactor(a), db = dimFactor(b);
        if (da >= 1 && db >= 1) continue;
        const ax = a.x + (a.dx ?? 0), ay = a.y + (a.dy ?? 0), bx = b.x + (b.dx ?? 0), by = b.y + (b.dy ?? 0);
        const dx = bx - ax, dy = by - ay;
        const d = Math.hypot(dx, dy) || 1;
        const offA = Math.max(4, a.r * 0.62) * (a.type === "exp" ? 1 : 1) + 2; // dot radius
        const offB = Math.max(4, b.r * 0.62) + 2;
        const ux = dx / d, uy = dy / d;
        const pa = toS(ax + ux * offA, ay + uy * offA);
        const pb = toS(bx - ux * offB, by - uy * offB);
        const related = focus !== null && (focus.has(e.source) && focus.has(e.target));
        const strength = Math.min(0.42, 0.12 + (e.weight ?? 1) * 0.06);
        const alpha = related ? Math.max(strength, 0.45) : strength * (1 - Math.max(da, db) * 0.85);
        // Obsidian-style: neutral light line
        ctx.strokeStyle = `rgba(200,210,230,${Math.min(0.5, alpha).toFixed(3)})`;
        ctx.lineWidth = related ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }

      // ---- nodes (with motion trail) ----
      for (const n of G.layout) {
        const px = n.x + (n.dx ?? 0);
        const py = n.y + (n.dy ?? 0);
        // faint trail of recent positions (fades with age)
        if (n.trail && n.trail.length > 1) {
          const meta = TYPE_META[n.type] ?? TYPE_META.doc;
          for (let i = 0; i < n.trail.length - 1; i++) {
            const tp = toS(n.trail[i].x, n.trail[i].y);
            const fade = (i / (n.trail.length - 1)) * 0.22;
            ctx.fillStyle = `${meta.halo}${fade.toFixed(3)})`;
            const tr = Math.max(2, (n.r * 0.5) * cam.zoom * (i / (n.trail.length - 1) * 0.8 + 0.2));
            ctx.beginPath();
            ctx.arc(tp.x, tp.y, tr, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        const p = toS(px, py);
        drawNode(ctx, n, p.x, p.y, cam.zoom);
      }

      // ---- click ripples (expanding rings) ----
      const now = Date.now();
      G.ripples = G.ripples.filter((rp) => now - rp.born < 650);
      for (const rp of G.ripples) {
        const age = (now - rp.born) / 650;
        const p = toS(rp.x, rp.y);
        const rr = (6 + age * 46) * cam.zoom;
        ctx.strokeStyle = `rgba(255,255,255,${(0.5 * (1 - age)).toFixed(3)})`;
        ctx.lineWidth = 1.6 * (1 - age) + 0.4;
        ctx.beginPath();
        ctx.arc(p.x, p.y, rr, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // ---- tooltip ----
    let tooltip = null;
    function ensureTooltip() {
      if (tooltip && tooltip.isConnected) return tooltip;
      tooltip = document.createElement("div");
      tooltip.style.cssText =
        "position:fixed;z-index:100001;pointer-events:none;padding:9px 13px;border-radius:10px;" +
        "background:rgba(22,24,32,0.9);border:1px solid " + NEUTRAL.glassBorder + ";" +
        "box-shadow:0 10px 34px rgba(0,0,0,0.5);font:12px/1.55 " + FONT + ";color:" + NEUTRAL.textPrimary + ";" +
        "max-width:300px;backdrop-filter:blur(16px) saturate(160%);-webkit-backdrop-filter:blur(16px) saturate(160%);display:none;";
      document.body.appendChild(tooltip);
      return tooltip;
    }
    function showTooltip(n, px, py) {
      const el = ensureTooltip();
      const meta = TYPE_META[n.type] ?? TYPE_META.doc;
      el.innerHTML =
        `<div style="color:${meta.main};font-size:11px;font-weight:600;margin-bottom:3px;">${meta.icon} ${meta.label}</div>` +
        `<div style="font-weight:600;font-size:12.5px;margin-bottom:3px;">${esc(n.title ?? "")}</div>` +
        `<div style="color:${NEUTRAL.textTertiary};font-size:11px;">${esc(n.keywords?.join(" · ") ?? "")}</div>`;
      el.style.display = "block";
      const rect = el.getBoundingClientRect();
      // show above-right of the cursor so it never covers the inline label
      let x = px + 12, y = py - rect.height - 12;
      if (y < 8) y = py + 14;
      if (x + rect.width > window.innerWidth - 10) x = px - rect.width - 12;
      if (x < 8) x = 8;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
    }
    function hideTooltip() {
      if (tooltip) tooltip.style.display = "none";
    }

    // ---- main overlay ----
    function openGraph() {
      if (G.open) return;
      G.open = true;
      G.filter = { text: "", types: { doc: true, web: true, exp: true } };

      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:99998;display:flex;flex-direction:row;background:" + NEUTRAL.bgBottom + ";animation:dshKgFadeIn .2s ease;";
      const styleTag = document.createElement("style");
      styleTag.textContent = `
        @keyframes dshKgFadeIn { from { opacity:0; } to { opacity:1; } }
        @keyframes dshKgSlideIn { from { transform:translateX(28px); opacity:0; } to { transform:none; opacity:1; } }
        .dsh-kg-glass { background:${NEUTRAL.glassBg}; backdrop-filter:blur(22px) saturate(170%); -webkit-backdrop-filter:blur(22px) saturate(170%); border-bottom:1px solid ${NEUTRAL.glassBorder}; }
        .dsh-kg-btn { border:0;background:rgba(255,255,255,0.055);color:${NEUTRAL.textSecondary};border-radius:9px;padding:6px 12px;cursor:pointer;font:12.5px ${FONT};transition:background .15s, transform .1s; }
        .dsh-kg-btn:hover { background:rgba(255,255,255,0.12); color:${NEUTRAL.textPrimary}; }
        .dsh-kg-btn:active { transform:scale(0.96); }
        @media (max-width: 1150px) { .dsh-kg-hint { display:none; } }
        .dsh-kg-btn.on { background:rgba(10,132,255,0.22); color:#fff; }
      `;
      document.head.appendChild(styleTag);
      G.el = overlay;
      G.styleTag = styleTag;

      // ---- left filter panel (Obsidian Graph View style) ----
      const side = document.createElement("div");
      side.style.cssText =
        "width:220px;flex:0 0 auto;display:flex;flex-direction:column;gap:14px;padding:16px 14px;" +
        "background:" + NEUTRAL.panelBg + ";border-right:1px solid " + NEUTRAL.glassBorder + ";overflow-y:auto;";

      const sideTitle = document.createElement("div");
      sideTitle.innerHTML = `<span style="font-size:14px;">🌌</span> <b style="color:${NEUTRAL.textPrimary};font-size:13px;">知识图谱</b>`;
      sideTitle.style.cssText = "display:flex;align-items:center;gap:8px;";

      // stats
      const sideStats = document.createElement("div");
      sideStats.id = "dsh-kg-stats";
      sideStats.textContent = "加载中…";
      sideStats.style.cssText = "color:" + NEUTRAL.textTertiary + ";font-size:11px;line-height:1.6;";

      // search
      const searchLabel = document.createElement("div");
      searchLabel.textContent = "过滤";
      searchLabel.style.cssText = "color:" + NEUTRAL.textSecondary + ";font-size:11px;font-weight:600;margin-bottom:6px;";
      const search = document.createElement("input");
      search.type = "search";
      search.placeholder = "搜索节点…";
      search.style.cssText =
        "width:100%;box-sizing:border-box;padding:6px 10px;border-radius:8px;border:1px solid " + NEUTRAL.glassBorder + ";" +
        "background:rgba(0,0,0,0.3);color:" + NEUTRAL.textPrimary + ";font:12.5px " + FONT + ";outline:none;transition:border-color .15s;";
      search.addEventListener("focus", () => (search.style.borderColor = "rgba(10,132,255,0.55)"));
      search.addEventListener("blur", () => (search.style.borderColor = NEUTRAL.glassBorder));
      search.addEventListener("input", () => {
        G.filter.text = search.value.trim();
      });

      // type toggles (checklist style)
      const typeLabel = document.createElement("div");
      typeLabel.textContent = "显示类型";
      typeLabel.style.cssText = "color:" + NEUTRAL.textSecondary + ";font-size:11px;font-weight:600;margin-bottom:6px;";
      const typeList = document.createElement("div");
      typeList.style.cssText = "display:flex;flex-direction:column;gap:6px;";
      const typeBtns = {};
      for (const [type, meta] of Object.entries(TYPE_META)) {
        const row = document.createElement("label");
        row.style.cssText = "display:flex;align-items:center;gap:8px;cursor:pointer;color:" + NEUTRAL.textSecondary + ";font-size:12px;";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = true;
        box.style.cssText = "accent-color:" + meta.main + ";width:13px;height:13px;cursor:pointer;";
        const dot = document.createElement("span");
        dot.style.cssText = `width:9px;height:9px;border-radius:50%;background:${meta.main};flex:0 0 auto;`;
        const lbl = document.createElement("span");
        lbl.textContent = `${meta.icon} ${meta.label}`;
        box.addEventListener("change", () => {
          G.filter.types[type] = box.checked;
        });
        row.append(box, dot, lbl);
        typeBtns[type] = { box, row };
        typeList.appendChild(row);
      }

      // show labels toggle (Obsidian has this)
      const lblRow = document.createElement("label");
      lblRow.style.cssText = "display:flex;align-items:center;gap:8px;cursor:pointer;color:" + NEUTRAL.textSecondary + ";font-size:12px;";
      const lblBox = document.createElement("input");
      lblBox.type = "checkbox";
      lblBox.checked = true;
      lblBox.style.cssText = "accent-color:rgba(10,132,255,0.8);width:13px;height:13px;cursor:pointer;";
      const lblText = document.createElement("span");
      lblText.textContent = "显示标签";
      lblBox.addEventListener("change", () => {
        G.showLabels = lblBox.checked;
      });
      lblRow.append(lblBox, lblText);

      // show edges toggle
      const edgeRow = document.createElement("label");
      edgeRow.style.cssText = "display:flex;align-items:center;gap:8px;cursor:pointer;color:" + NEUTRAL.textSecondary + ";font-size:12px;";
      const edgeBox = document.createElement("input");
      edgeBox.type = "checkbox";
      edgeBox.checked = true;
      edgeBox.style.cssText = "accent-color:rgba(10,132,255,0.8);width:13px;height:13px;cursor:pointer;";
      const edgeText = document.createElement("span");
      edgeText.textContent = "显示连线";
      edgeBox.addEventListener("change", () => {
        G.showEdges = edgeBox.checked;
      });
      edgeRow.append(edgeBox, edgeText);

      // buttons
      const btnRow = document.createElement("div");
      btnRow.style.cssText = "display:flex;gap:6px;margin-top:auto;";
      const resetBtn = document.createElement("button");
      resetBtn.className = "dsh-kg-btn";
      resetBtn.textContent = "⟲ 复位";
      resetBtn.title = "重置视角与筛选";
      resetBtn.style.cssText += ";flex:1;";
      const refreshBtn = document.createElement("button");
      refreshBtn.className = "dsh-kg-btn";
      refreshBtn.textContent = "↻";
      refreshBtn.title = "重新加载图谱";
      refreshBtn.style.cssText += ";flex:0 0 auto;";
      const closeBtn = document.createElement("button");
      closeBtn.className = "dsh-kg-btn";
      closeBtn.textContent = "✕";
      closeBtn.title = "关闭 (Esc)";
      closeBtn.style.cssText += ";flex:0 0 auto;";
      btnRow.append(resetBtn, refreshBtn, closeBtn);

      side.append(sideTitle, sideStats, searchLabel, search, typeLabel, typeList, lblRow, edgeRow, btnRow);

      const wrap = document.createElement("div");
      wrap.style.cssText = "flex:1;position:relative;overflow:hidden;cursor:grab;";
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "width:100%;height:100%;display:block;";
      wrap.appendChild(canvas);
      overlay.append(side, wrap);
      document.body.appendChild(overlay);

      G.wrap = wrap;
      G.canvas = canvas;
      const ctx = canvas.getContext("2d");
      G.ctx = ctx;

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
      G._resize = resize;
      window.addEventListener("resize", resize);

      // ---- interactions ----
      const toLocal = (ev) => {
        const rect = canvas.getBoundingClientRect();
        return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
      };
      const toWorld = (p) => ({
        x: (p.x - G.camera.x) / G.camera.zoom,
        y: (p.y - G.camera.y) / G.camera.zoom
      });

      canvas.addEventListener("mousedown", (ev) => {
        const p = toLocal(ev);
        const w = toWorld(p);
        const n = nodeAtWorld(w.x, w.y);
        if (n) {
          // press the node — spring activates only once a real drag starts
          // (moved > threshold), so a plain click never yanks neighbors.
          G.drag = { active: true, mode: "node", node: n, lastX: ev.clientX, lastY: ev.clientY, moved: false };
          G.dragSpring.active = false;
          G.dragSpring.anchor = null;
          wrap.style.cursor = "grabbing";
        } else {
          // pan the canvas
          G.drag = { active: true, mode: "pan", node: null, lastX: ev.clientX, lastY: ev.clientY, moved: false };
          wrap.style.cursor = "grabbing";
        }
      });
      window.addEventListener("mousemove", (ev) => {
        if (G.drag.active) {
          const dx = (ev.clientX - G.drag.lastX) / G.camera.zoom;
          const dy = (ev.clientY - G.drag.lastY) / G.camera.zoom;
          if (Math.abs(dx) + Math.abs(dy) > 2) G.drag.moved = true;
          if (G.drag.mode === "node" && G.drag.node) {
            // start the spring only when the user actually drags (not a click)
            if (!G.dragSpring.active && G.drag.moved) {
              G.dragSpring.active = true;
              G.dragSpring.anchor = G.drag.node;
              for (const e of G.data.edges ?? []) {
                let other = null;
                if (e.source === G.drag.node.key) other = G.layout.find((l) => l.key === e.target);
                else if (e.target === G.drag.node.key) other = G.layout.find((l) => l.key === e.source);
                if (other && !other.pinned) { other.vx = 0; other.vy = 0; }
              }
            }
            G.drag.node.x += dx;
            G.drag.node.y += dy;
            G.drag.node.tx = G.drag.node.x;
            G.drag.node.ty = G.drag.node.y;
            G.drag.node.pinned = true;
          } else {
            G.camera.x += ev.clientX - G.drag.lastX;
            G.camera.y += ev.clientY - G.drag.lastY;
          }
          G.drag.lastX = ev.clientX;
          G.drag.lastY = ev.clientY;
        } else {
          // detail panel open → ignore graph hover under it (avoid overlap)
          if (document.getElementById("dsh-kg-detail") !== null) {
            G.hover = null;
            hideTooltip();
            return;
          }
          const p = toLocal(ev);
          const w = toWorld(p);
          const n = nodeAtWorld(w.x, w.y);
          G.hover = n?.key ?? null;
          wrap.style.cursor = n ? "pointer" : "grab";
          if (n) showTooltip(n, ev.clientX, ev.clientY);
          else hideTooltip();
        }
      });
      window.addEventListener("mouseup", () => {
        G.drag.active = false;
        if (G.drag.mode === "node" && G.dragSpring.anchor) {
          // release the spring: neighbors will ease back to their targets
          G.dragSpring.active = false;
          G.dragSpring._releasedAt = Date.now();
        }
        wrap.style.cursor = G.hover ? "pointer" : "grab";
      });
      canvas.addEventListener("click", (ev) => {
        if (G.drag.moved) return;
        const p = toLocal(ev);
        const w = toWorld(p);
        const n = nodeAtWorld(w.x, w.y);
        if (n) {
          G.focus = n.key;
          G.ripples.push({ x: n.x, y: n.y, born: Date.now() });
          showDetail(n);
        } else {
          G.focus = null;
          document.getElementById("dsh-kg-detail")?.remove();
          hideTooltip();
        }
      });
      canvas.addEventListener("dblclick", () => {
        G.camera = { x: 0, y: 0, zoom: 1 };
        G.focus = null;
        document.getElementById("dsh-kg-detail")?.remove();
        hideTooltip();
      });
      canvas.addEventListener("wheel", (ev) => {
        ev.preventDefault();
        const p = toLocal(ev);
        const old = G.camera.zoom;
        const next = Math.min(2.4, Math.max(0.5, old * (ev.deltaY > 0 ? 0.9 : 1.11)));
        const k = next / old;
        G.camera.x = p.x - (p.x - G.camera.x) * k;
        G.camera.y = p.y - (p.y - G.camera.y) * k;
        G.camera.zoom = next;
      }, { passive: false });
      canvas.addEventListener("mouseleave", hideTooltip);

      const onKey = (ev) => {
        if (ev.key === "Escape") {
          if (document.getElementById("dsh-kg-detail")) {
            document.getElementById("dsh-kg-detail").remove();
            G.focus = null;
          } else {
            closeGraph();
          }
        }
      };
      window.addEventListener("keydown", onKey);
      G._onKey = onKey;

      // ---- data ----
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
          G.data = data;
          const rect = wrap.getBoundingClientRect();
          const W = Math.max(420, rect.width), H = Math.max(420, rect.height);
          G.layout = computeLayout(data, W, H);
          G.settle = 0; // restart entrance animation
          // fit-to-view: zoom so the whole layout (incl. labels) is visible
          // (uses tx/ty — the settled targets — not the animating x/y)
          if (G.layout.length > 0) {
            const pad = 70;
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const n of G.layout) {
              const v = nodeVisualExtent(n);
              minX = Math.min(minX, n.tx - v);
              minY = Math.min(minY, n.ty - v);
              maxX = Math.max(maxX, n.tx + v);
              maxY = Math.max(maxY, n.ty + v);
            }
            const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
            const fit = Math.min((W - pad) / bw, (H - pad) / bh, 1.15);
            const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
            G.camera = {
              x: W / 2 - cx * fit,
              y: H / 2 - cy * fit,
              zoom: Math.max(0.5, fit)
            };
          } else {
            G.camera = { x: 0, y: 0, zoom: 1 };
          }
        } catch {
          G.data = { nodes: [], edges: [] };
          G.layout = [];
        }
      };
      loadGraph();
      refreshBtn.addEventListener("click", () => { G.layout = []; loadGraph(); });
      resetBtn.addEventListener("click", () => {
        G.filter = { text: "", types: { doc: true, web: true, exp: true } };
        G.showLabels = true;
        G.showEdges = true;
        search.value = "";
        for (const b of Object.values(typeBtns)) b.box.checked = true;
        lblBox.checked = true;
        edgeBox.checked = true;
        document.getElementById("dsh-kg-detail")?.remove();
        hideTooltip();
        // refit view
        const rect = wrap.getBoundingClientRect();
        const W = Math.max(420, rect.width), H = Math.max(420, rect.height);
        if (G.layout.length > 0) {
          const pad = 70;
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (const n of G.layout) {
            const v = nodeVisualExtent(n);
            minX = Math.min(minX, n.tx - v);
            minY = Math.min(minY, n.ty - v);
            maxX = Math.max(maxX, n.tx + v);
            maxY = Math.max(maxY, n.ty + v);
          }
          const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
          const fit = Math.min((W - pad) / bw, (H - pad) / bh, 1.15);
          G.camera = { x: W / 2 - (minX + maxX) / 2 * fit, y: H / 2 - (minY + maxY) / 2 * fit, zoom: Math.max(0.5, fit) };
        } else {
          G.camera = { x: 0, y: 0, zoom: 1 };
        }
      });

      const loop = () => {
        if (!G.open) return;
        const rect = wrap.getBoundingClientRect();
        const W = rect.width, H = rect.height;
        if (W > 0 && H > 0) render(ctx, W, H);
        G.anim = requestAnimationFrame(loop);
      };
      loop();

      closeBtn.addEventListener("click", closeGraph);
    }

    /** Slide-in detail panel (Obsidian-style, right side). */
    async function showDetail(n) {
      G.focus = n.key;
      const existing = document.getElementById("dsh-kg-detail");
      if (existing) existing.remove();

      const panel = document.createElement("div");
      panel.id = "dsh-kg-detail";
      panel.style.cssText =
        "position:fixed;top:0;right:0;bottom:0;width:min(400px,86vw);z-index:100000;" +
        "display:flex;flex-direction:column;background:" + NEUTRAL.panelBg + ";backdrop-filter:blur(24px) saturate(170%);" +
        "-webkit-backdrop-filter:blur(24px) saturate(170%);border-left:1px solid " + NEUTRAL.glassBorder + ";" +
        "box-shadow:-22px 0 64px rgba(0,0,0,0.45);animation:dshKgSlideIn .24s cubic-bezier(.25,.8,.3,1);";
      const meta = TYPE_META[n.type] ?? TYPE_META.doc;

      const head = document.createElement("div");
      head.style.cssText = "padding:20px 22px 12px;border-bottom:1px solid " + NEUTRAL.glassBorder + ";";
      const kindLine = document.createElement("div");
      kindLine.innerHTML = `${meta.icon} ${meta.label}`;
      kindLine.style.cssText = `color:${meta.main};font-size:11px;font-weight:600;letter-spacing:.6px;margin-bottom:6px;`;
      const title = document.createElement("div");
      title.textContent = n.title ?? n.path ?? "";
      title.style.cssText = "color:" + NEUTRAL.textPrimary + ";font-size:16px;font-weight:650;line-height:1.45;word-break:break-word;";
      const path = document.createElement("div");
      path.textContent = n.path ?? "";
      path.style.cssText = "color:" + NEUTRAL.textTertiary + ";font-size:11px;margin-top:6px;word-break:break-all;line-height:1.5;";
      // keyword chips
      const chips = document.createElement("div");
      chips.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;margin-top:9px;";
      for (const kw of (n.keywords ?? []).slice(0, 6)) {
        const c = document.createElement("span");
        c.textContent = `#${kw}`;
        c.style.cssText = "padding:2px 8px;border-radius:7px;background:rgba(255,255,255,0.06);color:" + NEUTRAL.textSecondary + ";font-size:10.5px;";
        chips.appendChild(c);
      }
      const close = document.createElement("button");
      close.textContent = "✕";
      close.style.cssText =
        "position:absolute;top:14px;right:14px;border:0;background:rgba(255,255,255,0.07);color:" + NEUTRAL.textSecondary + ";" +
        "border-radius:50%;width:28px;height:28px;cursor:pointer;font-size:12px;transition:background .15s;";
      close.addEventListener("click", () => { panel.remove(); G.focus = null; });
      head.append(kindLine, title, path, chips, close);

      const body = document.createElement("div");
      body.style.cssText = "flex:1;overflow-y:auto;padding:16px 22px 26px;";
      const content = document.createElement("div");
      content.style.cssText = "color:" + NEUTRAL.textSecondary + ";font-size:13px;line-height:1.8;white-space:pre-wrap;word-break:break-word;";
      content.textContent = "加载全文…";
      body.appendChild(content);

      const relatedTitle = document.createElement("div");
      relatedTitle.textContent = "关联知识";
      relatedTitle.style.cssText = "color:" + NEUTRAL.textSecondary + ";font-size:12px;font-weight:600;margin:20px 0 9px;";
      const relatedBox = document.createElement("div");
      relatedBox.style.cssText = "display:flex;flex-direction:column;gap:6px;";
      body.append(relatedTitle, relatedBox);

      const links = (G.data.edges ?? []).filter(
        (e) => e.source === n.key || e.target === n.key
      ).sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
      const layoutByKey = new Map(G.layout.map((l) => [l.key, l]));
      if (links.length === 0) {
        relatedBox.innerHTML = `<div style="color:${NEUTRAL.textTertiary};font-size:12px;">暂无关联条目</div>`;
      } else {
        for (const e of links.slice(0, 8)) {
          const otherKey = e.source === n.key ? e.target : e.source;
          const other = layoutByKey.get(otherKey);
          if (!other) continue;
          const om = TYPE_META[other.type] ?? TYPE_META.doc;
          const row = document.createElement("button");
          row.style.cssText =
            "display:flex;align-items:center;gap:9px;text-align:left;padding:8px 11px;border-radius:9px;" +
            "border:1px solid " + NEUTRAL.glassBorder + ";background:rgba(255,255,255,0.035);color:" + NEUTRAL.textSecondary + ";" +
            "cursor:pointer;font:12.5px " + FONT + ";transition:background .15s;";
          const icon = document.createElement("span");
          icon.textContent = om.icon;
          icon.style.cssText = "font-size:13px;flex:0 0 auto;";
          const label = document.createElement("span");
          label.style.cssText = "flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:" + NEUTRAL.textPrimary + ";";
          label.textContent = other.title ?? otherKey;
          const wTag = document.createElement("span");
          wTag.textContent = `关联 ${e.weight ?? 1}`;
          wTag.style.cssText = "color:" + NEUTRAL.textTertiary + ";font-size:10px;flex:0 0 auto;";
          row.append(icon, label, wTag);
          row.addEventListener("click", () => showDetail(other));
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
          linkRow.style.cssText = "margin-top:16px;padding-top:14px;border-top:1px solid " + NEUTRAL.glassBorder + ";";
          const a = document.createElement("a");
          a.href = data.url;
          a.target = "_blank";
          a.rel = "noopener";
          a.textContent = `在浏览器打开原文 ↗`;
          a.style.cssText = "color:" + NEUTRAL.doc.main + ";font-size:12.5px;text-decoration:none;";
          linkRow.appendChild(a);
          body.appendChild(linkRow);
        }
      } catch (e) {
        content.textContent = `⚠️ 读取失败: ${e.message}`;
      }
    }

    function closeGraph() {
      if (!G.open) return;
      G.open = false;
      cancelAnimationFrame(G.anim);
      if (G._resize) window.removeEventListener("resize", G._resize);
      if (G._onKey) window.removeEventListener("keydown", G._onKey);
      G.styleTag?.remove();
      G.el?.remove();
      document.getElementById("dsh-kg-detail")?.remove();
      hideTooltip();
      G.el = null;
      G.ctx = null;
      G.canvas = null;
      G.wrap = null;
      G._resize = null;
      G._onKey = null;
      G.styleTag = null;
      G.hover = null;
      G.focus = null;
      G.stars = null;
      G.drag = { active: false, mode: null, lastX: 0, lastY: 0, moved: false, node: null };
    }

    /** Top-right floating button; draggable; auto-avoids DSH chrome. */
    function mountGalaxyButton() {
      if (document.querySelector(".dsh-knowledge-galaxy-btn")) return;
      const btn = document.createElement("button");
      btn.className = "dsh-knowledge-galaxy-btn";
      btn.title = "知识图谱 (按住可拖动)";
      btn.innerHTML = `<span style="font-size:15px;line-height:1;">🌌</span>`;
      btn.style.cssText =
        "position:fixed;width:40px;height:40px;border-radius:10px;cursor:grab;user-select:none;pointer-events:auto;" +
        "border:1px solid " + NEUTRAL.glassBorder + ";background:rgba(22,24,32,0.72);" +
        "backdrop-filter:blur(16px) saturate(160%);-webkit-backdrop-filter:blur(16px) saturate(160%);" +
        "display:flex;align-items:center;justify-content:center;z-index:2147482980;" +
        "right:18px;bottom:76px;" +
        "box-shadow:0 5px 20px rgba(0,0,0,0.45);transition:transform .16s ease, box-shadow .16s ease;touch-action:none;";
      btn.addEventListener("mouseenter", () => {
        btn.style.transform = "translateY(-1.5px) scale(1.05)";
        btn.style.boxShadow = "0 9px 28px rgba(0,0,0,0.55), 0 0 0 1px rgba(10,132,255,0.35)";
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
        btn.style.bottom = "auto";
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        btn.style.cursor = "grab";
        if (!moved) openGraph();
        const r = btn.getBoundingClientRect();
        if (r.right > window.innerWidth) btn.style.left = `${window.innerWidth - r.width - 8}px`;
        if (r.top < 4) btn.style.top = "4px";
        if (r.bottom > window.innerHeight) btn.style.bottom = "8px";
        if (r.left < 4) btn.style.left = "4px";
      };
      btn.addEventListener("mousedown", onDown);
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      btn.addEventListener("touchstart", (ev) => onDown(ev.touches[0]), { passive: false });
      window.addEventListener("touchmove", (ev) => { if (dragging) onMove(ev.touches[0]); }, { passive: false });
      window.addEventListener("touchend", onUp);

      // Default dock: bottom-right, just above the netease art-library FAB
      // (that FAB sits at right:18px; bottom:18px; 48x48).
      document.body.appendChild(btn);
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
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      interval = window.setInterval(scan, 1500);
      scan();
      // 🌌 docked bottom-right, just above the netease art-library FAB — not a
      // stray dot, a deliberate corner button.
      mountGalaxyButton();
    };
    const dispose = () => {
      if (observer) observer.disconnect();
      if (interval !== null) window.clearInterval(interval);
      observer = null;
      interval = null;
      handled.clear();
      closeGraph();
      document.querySelectorAll(".dsh-knowledge-galaxy-btn").forEach((b) => {
        if (typeof b._cleanup === "function") b._cleanup();
        b.remove();
      });
    };

    return { apply, inject: ["sessions"], dispose };
  }
});
