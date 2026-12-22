#!/usr/bin/env node
'use strict';

/**
 * canvas-brief · 通用交互式画布简报渲染器（零外部依赖）
 *
 * 用法:
 *   node render-canvas-brief.js --input <spec.json> [--out <brief.html>]
 *     [--view auto|canvas|doc] [--base-dir <dir>] [--validate-only]
 *   node render-canvas-brief.js --feedback <brief.html|spec.json>
 */

const fs = require('fs');
const path = require('path');

function printHelp() {
  console.log(`用法:
  node render-canvas-brief.js --input <spec.json> [--out <brief.html>] [options]
  node render-canvas-brief.js --feedback <brief.html|spec.json>

参数:
  --input <file>        通用结构化简报 JSON
  --out <file>          输出自包含 HTML（默认：<input同目录>/<basename>.html）
  --view <mode>         初始视图：auto | canvas | doc（默认 auto）
  --base-dir <dir>      本地图片/原型相对路径解析根目录（默认 input 所在目录）
  --validate-only       只校验契约，不写 HTML
  --feedback <file>     提取回传 HTML 或 JSON 中的评审决策与批注（Markdown）
  --help                显示帮助
`);
}

function parseArgs(argv) {
  const args = {};
  const booleanKeys = new Set(['help', 'validate-only']);
  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) throw new Error(`参数格式错误：${token}`);
    const key = token.slice(2);
    if (booleanKeys.has(key)) {
      args[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`缺少 --${key} 的值`);
    args[key] = value;
    i += 1;
  }
  return args;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function embedJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
};

const EMBED_EXTS = new Set(['.html', '.htm']);
const VALID_REVIEW_STATUSES = new Set(['adopt', 'question', 'reject']);
const REVIEW_STATUS_LABEL = {
  adopt: '采纳 / 认可',
  question: '存疑 / 待改',
  reject: '弃用 / 忽略',
};

function isRemoteOrDataUrl(src) {
  const value = String(src || '');
  return /^(data:|https?:\/\/|\/\/)/i.test(value);
}

function normalizeReview(rawReview, nodeIds, zoneIds) {
  const result = { nodes: {}, zonePositions: {} };
  if (!rawReview || typeof rawReview !== 'object') return result;

  if (rawReview.nodes && typeof rawReview.nodes === 'object') {
    Object.keys(rawReview.nodes).forEach((nodeId) => {
      if (nodeIds && !nodeIds.has(nodeId)) return;
      const entry = rawReview.nodes[nodeId];
      if (!entry || typeof entry !== 'object') return;
      const cleaned = {};
      if (VALID_REVIEW_STATUSES.has(entry.status)) {
        cleaned.status = entry.status;
      }
      if (Array.isArray(entry.notes)) {
        const notes = entry.notes
          .filter((n) => n && typeof n.text === 'string' && n.text.trim())
          .map((n, idx) => ({
            id: String(n.id || `note-${idx + 1}`),
            text: n.text.trim(),
            updatedAt: n.updatedAt ? String(n.updatedAt) : undefined,
          }));
        if (notes.length) cleaned.notes = notes;
      }
      if (cleaned.status || (cleaned.notes && cleaned.notes.length)) {
        result.nodes[nodeId] = cleaned;
      }
    });
  }

  if (rawReview.zonePositions && typeof rawReview.zonePositions === 'object') {
    Object.keys(rawReview.zonePositions).forEach((zoneId) => {
      if (zoneIds && !zoneIds.has(zoneId)) return;
      const pos = rawReview.zonePositions[zoneId];
      if (!pos || typeof pos !== 'object') return;
      const x = Number(pos.x);
      const y = Number(pos.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        result.zonePositions[zoneId] = { x: Math.round(x), y: Math.round(y) };
      }
    });
  }

  return result;
}

function normalizeSpec(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('spec 必须是对象');
  const spec = JSON.parse(JSON.stringify(raw));
  spec.meta = spec.meta || {};
  if (spec.meta.showEdges !== true) spec.meta.showEdges = false;
  if (!spec.meta.title) throw new Error('缺少 meta.title');

  const edges = Array.isArray(spec.edges) ? spec.edges.slice() : [];
  const relations = Array.isArray(spec.relations) ? spec.relations : [];
  relations.forEach((rel) => {
    edges.push({
      id: rel.id || `${rel.from || rel.source}->${rel.to || rel.target}`,
      from: rel.from || rel.source,
      to: rel.to || rel.target,
      label: rel.label || '',
      kind: rel.kind || rel.type || 'relate',
    });
  });
  spec.edges = edges;
  delete spec.relations;

  if (!Array.isArray(spec.zones) || !spec.zones.length) throw new Error('缺少 zones[]');
  if (!Array.isArray(spec.nodes) || !spec.nodes.length) throw new Error('缺少 nodes[]');

  const zoneIds = new Set(spec.zones.map((z) => z.id));
  const nodeIds = new Set();
  spec.nodes.forEach((node, index) => {
    if (!node || !node.id) throw new Error(`nodes[${index}] 缺少 id`);
    if (nodeIds.has(node.id)) throw new Error(`重复 node.id: ${node.id}`);
    nodeIds.add(node.id);
    if (!node.zone || !zoneIds.has(node.zone)) {
      throw new Error(`节点 ${node.id} 的 zone 无效: ${node.zone}`);
    }
    if (!node.title) throw new Error(`节点 ${node.id} 缺少 title`);
  });

  spec.edges.forEach((edge, index) => {
    if (!edge || !edge.from || !edge.to) throw new Error(`edges[${index}] 缺少 from/to`);
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      throw new Error(`edges[${index}] 引用了不存在的节点: ${edge.from} -> ${edge.to}`);
    }
  });

  spec.review = normalizeReview(spec.review, nodeIds, zoneIds);

  return spec;
}

function resolveContainedPath(baseDir, relPath, label) {
  const root = path.resolve(baseDir);
  const abs = path.resolve(root, relPath);
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${label}路径越界: ${relPath}`);
  }
  return abs;
}

function validateSpec(raw, options) {
  const opts = options || {};
  const spec = normalizeSpec(raw);
  const baseDir = opts.baseDir ? path.resolve(opts.baseDir) : null;
  const missingAssets = [];

  spec.nodes.forEach((node) => {
    if (node.image && node.image.src) {
      const src = String(node.image.src);
      if (!isRemoteOrDataUrl(src)) {
        if (!baseDir) {
          missingAssets.push(`${node.id}: ${src}（未提供 baseDir，无法校验本地图片）`);
        } else {
          const abs = resolveContainedPath(baseDir, src, `节点 ${node.id} 的图片`);
          if (!fs.existsSync(abs)) missingAssets.push(`${node.id}: ${src}`);
          const ext = path.extname(abs).toLowerCase();
          if (!IMAGE_MIME[ext]) {
            throw new Error(`节点 ${node.id} 的图片类型不支持: ${ext || '(无扩展名)'}`);
          }
        }
      }
    }

    if (node.embed && node.embed.src && !node.embed.html) {
      const src = String(node.embed.src);
      if (!baseDir) {
        missingAssets.push(`${node.id}: ${src}（未提供 baseDir，无法校验本地原型 HTML）`);
      } else {
        const abs = resolveContainedPath(baseDir, src, `节点 ${node.id} 的原型`);
        if (!fs.existsSync(abs)) missingAssets.push(`${node.id}: ${src}`);
        const ext = path.extname(abs).toLowerCase();
        if (!EMBED_EXTS.has(ext)) {
          throw new Error(`节点 ${node.id} 的原型文件类型不支持: ${ext || '(无扩展名)'}`);
        }
      }
    }
  });

  if (missingAssets.length) {
    throw new Error(`本地资源不存在:\n- ${missingAssets.join('\n- ')}`);
  }

  return spec;
}

function inlineImages(spec, baseDir) {
  const root = path.resolve(baseDir || process.cwd());
  const cloned = JSON.parse(JSON.stringify(spec));
  cloned.nodes.forEach((node) => {
    if (node.image && node.image.src) {
      const src = String(node.image.src);
      if (!isRemoteOrDataUrl(src)) {
        const abs = resolveContainedPath(root, src, '图片');
        if (!fs.existsSync(abs)) {
          node.image.missing = true;
          node.image.placeholder = `缺图：${src}`;
        } else {
          const ext = path.extname(abs).toLowerCase();
          const mime = IMAGE_MIME[ext];
          if (!mime) throw new Error(`不支持的图片类型: ${ext}`);
          const buf = fs.readFileSync(abs);
          node.image.src = `data:${mime};base64,${buf.toString('base64')}`;
          node.image.inlined = true;
        }
      }
    }

    if (node.embed && node.embed.src && !node.embed.html) {
      const src = String(node.embed.src);
      const abs = resolveContainedPath(root, src, '原型');
      if (!fs.existsSync(abs)) {
        node.embed.missing = true;
        node.embed.placeholder = `缺原型：${src}`;
      } else {
        const ext = path.extname(abs).toLowerCase();
        if (!EMBED_EXTS.has(ext)) throw new Error(`不支持的原型文件类型: ${ext}`);
        node.embed.html = fs.readFileSync(abs, 'utf8');
        node.embed.inlined = true;
      }
    }
  });
  return cloned;
}

function extractSpecFromHtml(html) {
  const text = String(html || '');
  const byId = text.match(/<script\s+id=["']report-spec-script["'][^>]*>([\s\S]*?)<\/script>/i);
  const body = byId ? byId[1] : text;
  const match = byId
    ? body.match(/window\.REPORT_SPEC\s*=\s*(\{[\s\S]*\})\s*;/)
    : body.match(/window\.REPORT_SPEC\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (!match) {
    throw new Error('未在 HTML 中找到内嵌的 window.REPORT_SPEC 数据');
  }
  return JSON.parse(match[1]);
}

function formatFeedbackMarkdown(rawSpec) {
  const spec = normalizeSpec(rawSpec);
  const reviewNodes = (spec.review && spec.review.nodes) || {};
  const zoneById = new Map();
  (spec.zones || []).forEach((z) => zoneById.set(z.id, z));

  const sortedZones = (spec.zones || []).slice().sort((a, b) => {
    const rowDiff = (a.row || 1) - (b.row || 1);
    if (rowDiff !== 0) return rowDiff;
    return (a.col || 1) - (b.col || 1);
  });

  const counts = { adopt: 0, question: 0, reject: 0, notes: 0 };
  const sections = [];

  sortedZones.forEach((zone) => {
    const nodes = (spec.nodes || [])
      .filter((n) => n.zone === zone.id)
      .sort((a, b) => ((a.layout && a.layout.order) || 0) - ((b.layout && b.layout.order) || 0));

    const items = [];
    nodes.forEach((node) => {
      const entry = reviewNodes[node.id];
      if (!entry) return;
      const hasStatus = Boolean(entry.status && REVIEW_STATUS_LABEL[entry.status]);
      const notes = Array.isArray(entry.notes) ? entry.notes.filter((n) => n && n.text) : [];
      if (!hasStatus && !notes.length) return;

      if (hasStatus) counts[entry.status] += 1;
      counts.notes += notes.length;

      const statusTag = hasStatus ? `[${REVIEW_STATUS_LABEL[entry.status]}] ` : '';
      let block = `- ${statusTag}**${node.title}** (\`${node.id}\`)`;
      if (notes.length) {
        notes.forEach((note) => {
          const singleLine = String(note.text).replace(/\r?\n/g, ' / ');
          block += `\n  - 批注：${singleLine}`;
        });
      }
      items.push(block);
    });

    if (items.length) {
      sections.push(`## ${zone.title}\n\n${items.join('\n')}`);
    }
  });

  const lines = [`# 简报评审反馈：${spec.meta.title}`];
  const totalReviewed = counts.adopt + counts.question + counts.reject;
  if (!totalReviewed && !counts.notes) {
    lines.push('', '暂无评审决策或批注。');
    return lines.join('\n');
  }

  lines.push(
    '',
    `概览：采纳 ${counts.adopt} · 待改 ${counts.question} · 弃用 ${counts.reject} · 批注 ${counts.notes}`,
    '',
    ...sections
  );
  return lines.join('\n');
}

function buildHtml(rawSpec, options) {
  const opts = options || {};
  const baseDir = opts.baseDir || process.cwd();
  const normalized = validateSpec(rawSpec, { baseDir });
  const spec = inlineImages(normalized, baseDir);
  const title = escapeHtml(spec.meta.title || 'Canvas Brief');
  const initialView = opts.view || spec.meta.defaultView || 'auto';
  const json = embedJson(spec);
  const css = getCss();
  const clientJs = getClientJs();

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light">
<meta name="description" content="${escapeHtml(spec.summary && spec.summary.oneLiner ? spec.summary.oneLiner : spec.meta.subtitle || '')}">
<title>${title}</title>
<style>
${css}
</style>
</head>
<body data-initial-view="${escapeHtml(initialView)}">
<div id="app" class="app">
  <header class="toolbar" role="banner">
    <div class="toolbar-brand">
      <span class="brand-mark" aria-hidden="true">✳</span>
      <div class="brand-text">
        <div class="brand-title">${escapeHtml((spec.meta.eyebrow || 'CANVAS REPORT').split('/')[0].trim())}</div>
        <div class="brand-sub">${escapeHtml(spec.meta.subtitle || spec.meta.title)}</div>
      </div>
      <div class="review-summary" id="review-summary" hidden aria-live="polite"></div>
    </div>
    <div class="toolbar-center" role="tablist" aria-label="视图切换">
      <button type="button" class="view-btn is-active" data-view="canvas" id="btn-view-canvas" role="tab" aria-selected="true">画布视图</button>
      <button type="button" class="view-btn" data-view="doc" id="btn-view-doc" role="tab" aria-selected="false">文档视图</button>
    </div>
    <div class="toolbar-right">
      <div class="zone-jumps" id="zone-jumps" aria-label="分区聚焦"></div>
      <button type="button" class="edge-toggle" id="btn-edge-toggle" hidden aria-pressed="true">连线：开</button>
      <div class="review-actions" id="review-actions">
        <button type="button" class="action-btn is-accent" id="btn-tour-start" title="按顺序逐张聚焦查看并评审">逐张看 →</button>
        <button type="button" class="action-btn" id="btn-copy-feedback" title="复制评审决策和批注为 Markdown，直接粘贴给 AI">复制反馈</button>
        <button type="button" class="action-btn" id="btn-save-copy" title="保存带当前评审状态、批注与布局的离线 HTML 副本">保存副本</button>
      </div>
      <div class="zoom-controls" id="zoom-controls">
        <button type="button" id="btn-zoom-out" title="缩小 (−)" aria-label="缩小">−</button>
        <button type="button" id="zoom-label" class="zoom-label" title="点击恢复 100%" aria-label="恢复 100%">100%</button>
        <button type="button" id="btn-zoom-in" title="放大 (+)" aria-label="放大">+</button>
        <button type="button" id="btn-fit" title="适应画布 (F / 0)" aria-label="适应画布">适应</button>
        <button type="button" id="btn-reset-layout" title="重置手动拖拽的分区位置" aria-label="重置布局">重置</button>
        <button type="button" id="btn-toggle-notes" title="隐藏或显示卡片批注 (N)" aria-label="显隐批注" aria-pressed="false">批注</button>
        <button type="button" id="btn-help" title="快捷键与操作说明 (?)" aria-label="操作说明" aria-expanded="false">?</button>
      </div>
    </div>
  </header>

  <div class="tour-bar" id="tour-bar" hidden role="region" aria-label="逐张看巡检">
    <button type="button" class="tour-btn" id="tour-exit">← 返回画布</button>
    <div class="tour-meta">
      <span class="tour-zone" id="tour-zone"></span>
      <span class="tour-title" id="tour-title"></span>
    </div>
    <div class="tour-nav">
      <button type="button" class="tour-btn" id="tour-prev" aria-label="上一张" title="上一张 (←)">‹</button>
      <span class="tour-page" id="tour-page">1 / 1</span>
      <button type="button" class="tour-btn" id="tour-next" aria-label="下一张" title="下一张 (→)">›</button>
    </div>
    <div class="tour-review">
      <button type="button" class="status-chip" data-tour-status="adopt">采纳</button>
      <button type="button" class="status-chip" data-tour-status="question">待改</button>
      <button type="button" class="status-chip" data-tour-status="reject">弃用</button>
      <button type="button" class="tour-btn" id="tour-focus-note">写批注</button>
    </div>
    <kbd class="tour-kbd">Esc</kbd>
  </div>

  <main class="main">
    <section id="canvas-view" class="canvas-view" aria-label="无限画布">
      <div class="canvas-viewport" id="canvas-viewport">
        <div class="canvas-world" id="canvas-world">
          <div class="zones-root" id="zones-root"></div>
          <svg class="edge-layer" id="edge-layer" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"></svg>
        </div>
      </div>
      <aside class="minimap" id="minimap" aria-label="小地图" hidden>
        <canvas id="minimap-canvas" width="160" height="100"></canvas>
      </aside>
      <div class="help-popover" id="help-popover" hidden role="dialog" aria-label="操作说明">
        <div class="help-title">画布操作与快捷键</div>
        <p><b>滚轮</b> 以指针为中心缩放 · <b>拖拽空白区</b> 或 <b>空格+拖拽</b> 平移</p>
        <p><b>拖拽分区标题</b> 微调布局 · <b>重置</b> 恢复自动排布</p>
        <p><b>点击卡片</b> 打开详情与评审抽屉 · <b>双击原型卡</b> 进入可交互态</p>
        <p><kbd>F</kbd>/<kbd>0</kbd> 适应画布 · <kbd>N</kbd> 显隐批注 · <kbd>←</kbd><kbd>→</kbd> 逐张切换 · <kbd>Esc</kbd> 退出</p>
        <p><b>复制反馈</b> 复制 Markdown 给 AI · <b>保存副本</b> 离线保存评审与布局</p>
      </div>
    </section>

    <section id="doc-view" class="doc-view" hidden aria-label="文档视图"></section>
  </main>

  <aside class="drawer" id="drawer" aria-hidden="true" aria-label="详情抽屉">
    <div class="drawer-backdrop" id="drawer-backdrop"></div>
    <div class="drawer-panel" role="dialog" aria-modal="true" aria-labelledby="drawer-title">
      <div class="drawer-head">
        <div>
          <div class="drawer-kicker" id="drawer-kicker"></div>
          <h2 class="drawer-title" id="drawer-title"></h2>
        </div>
        <button type="button" class="drawer-close" id="drawer-close" aria-label="关闭">✕</button>
      </div>
      <div class="drawer-body" id="drawer-body"></div>
    </div>
  </aside>

  <div class="toast" id="toast" role="status" aria-live="polite" hidden></div>
</div>

<script id="report-spec-script">
window.REPORT_SPEC = ${json};
</script>
<script>
${clientJs}
</script>
</body>
</html>`;
}

function getCss() {
  return `:root {
  --bg: #ffffff;
  --soft: #f7f7f8;
  --text: #0d0d0d;
  --muted: #6b6b76;
  --line: #e6e6e9;
  --green: #10a37f;
  --green-bg: #e7f6f1;
  --red: #d92d20;
  --red-bg: #fdeceb;
  --amber: #b54708;
  --amber-bg: #fef4e6;
  --blue: #175cd3;
  --blue-bg: #eef4ff;
  --pink: #be185d;
  --pink-bg: #fdf2f8;
  --pink-line: #f5c2d9;
  --toolbar-h: 52px;
  --drawer-w: 400px;
  --radius: 12px;
  --font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; height: 100%; overflow: hidden; background: var(--soft); color: var(--text); font: 14px/1.6 var(--font); }
button { font: inherit; color: inherit; cursor: pointer; background: none; border: 0; }
button:focus-visible, .card:focus-visible, .doc-locate:focus-visible, textarea:focus-visible { outline: 2px solid var(--green); outline-offset: 2px; }
::selection { background: #d7ebe3; }
.app { height: 100%; display: flex; flex-direction: column; min-width: 0; }
.toolbar {
  height: var(--toolbar-h); flex-shrink: 0; display: flex; align-items: center; gap: 10px;
  padding: 0 14px; background: rgba(255,255,255,.97); border-bottom: 1px solid var(--line); z-index: 40;
}
.toolbar-brand { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
.brand-mark {
  width: 28px; height: 28px; border-radius: 50%; border: 1.5px solid var(--text);
  display: grid; place-items: center; flex-shrink: 0; font-size: 16px;
}
.brand-text { min-width: 0; }
.brand-title { font-size: 12px; font-weight: 650; letter-spacing: .04em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.brand-sub { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.review-summary {
  display: inline-flex; align-items: center; gap: 6px; padding: 3px 9px; border-radius: 999px;
  border: 1px solid var(--line); background: var(--soft); font-size: 11px; color: var(--muted);
  white-space: nowrap; flex-shrink: 0;
}
.review-summary .dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; margin-right: 3px; vertical-align: 1px; }
.review-summary .dot-adopt { background: var(--green); }
.review-summary .dot-question { background: var(--amber); }
.review-summary .dot-reject { background: var(--red); }
.review-summary .dot-note { background: var(--pink); }
.toolbar-center {
  display: inline-flex; padding: 3px; border: 1px solid var(--line); border-radius: 999px; background: var(--soft); flex-shrink: 0;
}
.view-btn {
  padding: 5px 12px; border-radius: 999px; font-size: 12px; color: var(--muted); font-weight: 500; white-space: nowrap;
}
.view-btn.is-active { background: #fff; color: var(--text); box-shadow: 0 1px 2px rgba(0,0,0,.06); }
.toolbar-right { display: flex; align-items: center; gap: 6px; flex: 1.4; justify-content: flex-end; min-width: 0; }
.zone-jumps { display: flex; gap: 3px; flex-wrap: nowrap; overflow: hidden; }
.zone-jump {
  padding: 4px 7px; border-radius: 8px; font-size: 11px; color: var(--muted); border: 1px solid transparent; white-space: nowrap;
}
.zone-jump:hover { background: var(--soft); color: var(--text); }
.zone-jump.is-active { border-color: var(--line); background: #fff; color: var(--text); }
.review-actions { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; }
.action-btn {
  padding: 5px 9px; border-radius: 8px; border: 1px solid var(--line); background: #fff;
  font-size: 11.5px; color: var(--text); white-space: nowrap; transition: background .12s, border-color .12s;
}
.action-btn:hover { background: var(--soft); border-color: #d4d4da; }
.action-btn.is-accent { border-color: #b7e2d4; background: var(--green-bg); color: var(--green); font-weight: 600; }
.action-btn.is-accent:hover { background: #d6f0e7; }
.zoom-controls { display: inline-flex; align-items: center; gap: 1px; border: 1px solid var(--line); border-radius: 10px; padding: 2px; background: #fff; flex-shrink: 0; }
.zoom-controls button { padding: 4px 7px; border-radius: 7px; font-size: 11.5px; color: var(--muted); white-space: nowrap; }
.zoom-controls button:hover { background: var(--soft); color: var(--text); }
.zoom-controls button[aria-pressed="true"],
.zoom-controls button[aria-expanded="true"] { background: var(--green-bg); color: var(--green); }
.zoom-label { min-width: 44px; text-align: center; font-size: 11px; color: var(--muted); font-variant-numeric: tabular-nums; }
.edge-toggle {
  padding: 5px 9px; border-radius: 8px; border: 1px solid var(--line); background: #fff;
  font-size: 11.5px; color: var(--muted); white-space: nowrap; flex-shrink: 0;
}
.edge-toggle:hover { color: var(--text); background: var(--soft); }
.edge-toggle[aria-pressed="true"] { color: var(--green); border-color: #b7e2d4; background: var(--green-bg); }
.tour-bar {
  position: fixed; top: calc(var(--toolbar-h) + 10px); left: 50%; transform: translateX(-50%);
  z-index: 55; display: flex; align-items: center; gap: 10px; max-width: calc(100vw - 32px);
  padding: 6px 10px; border-radius: 12px; border: 1px solid var(--line);
  background: rgba(255,255,255,.97); box-shadow: 0 10px 28px rgba(0,0,0,.1);
}
.tour-meta { display: flex; align-items: center; gap: 6px; min-width: 0; max-width: 300px; }
.tour-zone { font-size: 11px; color: var(--muted); white-space: nowrap; }
.tour-title { font-size: 12.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tour-nav { display: inline-flex; align-items: center; gap: 4px; border-left: 1px solid var(--line); border-right: 1px solid var(--line); padding: 0 8px; }
.tour-page { font-size: 11.5px; color: var(--muted); font-variant-numeric: tabular-nums; min-width: 42px; text-align: center; }
.tour-btn { padding: 4px 8px; border-radius: 7px; font-size: 11.5px; color: var(--text); border: 1px solid var(--line); background: #fff; white-space: nowrap; }
.tour-btn:hover { background: var(--soft); }
.tour-review { display: inline-flex; align-items: center; gap: 4px; }
.tour-kbd {
  padding: 2px 6px; border-radius: 5px; border: 1px solid var(--line); background: var(--soft);
  font-family: var(--mono); font-size: 10.5px; color: var(--muted);
}
.status-chip {
  padding: 4px 9px; border-radius: 7px; border: 1px solid var(--line); background: #fff;
  font-size: 11.5px; color: var(--muted); white-space: nowrap; transition: background .12s, color .12s, border-color .12s;
}
.status-chip:hover { background: var(--soft); color: var(--text); }
.status-chip[data-status="adopt"][aria-pressed="true"],
.status-chip[data-tour-status="adopt"][aria-pressed="true"] { background: var(--green); border-color: var(--green); color: #fff; }
.status-chip[data-status="question"][aria-pressed="true"],
.status-chip[data-tour-status="question"][aria-pressed="true"] { background: var(--amber); border-color: var(--amber); color: #fff; }
.status-chip[data-status="reject"][aria-pressed="true"],
.status-chip[data-tour-status="reject"][aria-pressed="true"] { background: var(--red); border-color: var(--red); color: #fff; }
.main { flex: 1; min-height: 0; position: relative; overflow: hidden; }
.canvas-view, .doc-view { position: absolute; inset: 0; }
.canvas-viewport {
  position: absolute; inset: 0; overflow: hidden; cursor: grab; touch-action: none;
  background-color: var(--soft);
  background-image: radial-gradient(circle, #d4d4dc var(--dot-r, 1px), transparent calc(var(--dot-r, 1px) + 0.6px));
  background-size: var(--dot-gap, 24px) var(--dot-gap, 24px);
  background-position: var(--dot-x, 0px) var(--dot-y, 0px);
}
.canvas-viewport.is-panning { cursor: grabbing; }
.canvas-viewport.is-space { cursor: grab; }
.canvas-world { position: absolute; left: 0; top: 0; transform-origin: 0 0; will-change: transform; }
.zones-root { position: relative; z-index: 2; }
.edge-layer { position: absolute; left: 0; top: 0; overflow: visible; pointer-events: none; z-index: 4; }
.edge-path { fill: none; stroke: #8c8c96; stroke-width: 1.75; transition: stroke .15s, opacity .15s, stroke-dasharray .15s; }
.edge-path.is-aux { stroke: #8c8c96; stroke-width: 1.35; stroke-dasharray: 4 4; opacity: 0.32; }
.edge-path.is-dim { opacity: .14; }
.edge-path.is-hot { stroke: var(--green); stroke-width: 2.25; opacity: 1; stroke-dasharray: none; }
.edge-label { pointer-events: none; opacity: 1; transition: opacity .15s; }
.edge-label.is-aux { opacity: 0; }
.edge-label.is-dim { opacity: 0; }
.edge-label.is-hot { opacity: 1; }
.edge-label-bg { fill: #fff; stroke: var(--line); stroke-width: 1; }
.edge-label-text { fill: var(--muted); font-size: 10px; font-family: var(--font); }
.edge-label.is-hot .edge-label-bg { stroke: #b7e2d4; }
.edge-label.is-hot .edge-label-text { fill: var(--green); font-weight: 600; }
.help-popover {
  position: absolute; right: 14px; top: 14px; z-index: 30; width: 320px; max-width: calc(100% - 28px);
  padding: 12px 14px; border-radius: 12px; border: 1px solid var(--line);
  background: rgba(255,255,255,.98); box-shadow: 0 12px 32px rgba(0,0,0,.1); font-size: 12px; color: var(--muted);
}
.help-title { font-size: 12.5px; font-weight: 650; color: var(--text); margin-bottom: 8px; }
.help-popover p { margin: 0 0 6px; line-height: 1.6; }
.help-popover p:last-child { margin-bottom: 0; }
.help-popover b { color: var(--text); font-weight: 600; }
.help-popover kbd {
  padding: 1px 5px; border-radius: 4px; border: 1px solid var(--line); background: var(--soft);
  font-family: var(--mono); font-size: 10.5px; color: var(--text);
}
.zone {
  position: absolute; background: #fff; border: 1px solid var(--line); border-radius: 16px;
  padding: 14px 14px 16px; box-shadow: 0 10px 30px rgba(0,0,0,.04);
}
.zone.is-dragging { box-shadow: 0 16px 38px rgba(0,0,0,.12); border-color: #c8c8d2; z-index: 12; }
.zone-head {
  display: flex; align-items: baseline; justify-content: space-between; gap: 10px;
  margin-bottom: 12px; padding: 2px 4px; border-radius: 8px; cursor: grab; user-select: none;
}
.zone-head:hover { background: var(--soft); }
.zone.is-dragging .zone-head { cursor: grabbing; }
.zone-title { font-size: 14px; font-weight: 650; letter-spacing: -.02em; margin: 0; }
.zone-sub { font-size: 11px; color: var(--muted); margin: 3px 0 0; }
.zone-tone {
  width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; margin-top: 4px;
  background: var(--muted);
}
.zone[data-tone="green"] .zone-tone { background: var(--green); }
.zone[data-tone="blue"] .zone-tone { background: var(--blue); }
.zone[data-tone="amber"] .zone-tone { background: var(--amber); }
.zone[data-tone="red"] .zone-tone { background: var(--red); }
.zone-body { display: grid; gap: 10px; }
.zone[data-layout="grid"] .zone-body {
  grid-template-columns: repeat(12, minmax(0, 1fr));
}
.zone[data-layout="flow"] .zone-body {
  grid-template-columns: repeat(var(--flow-cols, 4), minmax(0, 1fr));
  column-gap: 28px;
  row-gap: 14px;
}
.zone[data-layout="flow"] .zone-body > .card {
  position: relative;
}
.zone[data-layout="flow"] .zone-body > .card:not(:last-child)::after {
  content: "→";
  position: absolute;
  top: 50%;
  right: -20px;
  transform: translateY(-50%);
  width: 16px;
  text-align: center;
  color: #c2c2ca;
  font-size: 16px;
  line-height: 1;
  pointer-events: none;
  z-index: 1;
}
.zone[data-layout="stack"] .zone-body {
  grid-template-columns: 1fr;
}
.card {
  background: #fff; border: 1px solid var(--line); border-radius: var(--radius); padding: 10px 12px;
  min-width: 0; cursor: pointer; transition: border-color .15s, box-shadow .15s, opacity .15s;
  user-select: text; -webkit-user-select: text;
}
.zone[data-layout="flow"] .card { min-height: 0; max-height: 260px; overflow: hidden; }
.card:hover { border-color: #d2d2d8; box-shadow: 0 8px 20px rgba(0,0,0,.05); }
.card.is-selected { border-color: var(--green); box-shadow: 0 0 0 1.5px var(--green); }
.card.is-related { border-color: #9bd9c4; background: #f3faf7; }
.card.is-dim { opacity: .72; }
.card.review-adopt { border-color: #82d1b6; box-shadow: 0 0 0 1px var(--green); }
.card.review-question { border-color: #f3c18c; box-shadow: 0 0 0 1px var(--amber); }
.card.review-reject { border-color: #f0b1ab; opacity: .68; }
.card.review-reject .card-title { text-decoration: line-through; color: var(--muted); }
.card-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 6px; }
.card-top-right { display: inline-flex; align-items: center; gap: 5px; flex-shrink: 0; }
.badge {
  display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px;
  font-size: 10.5px; font-weight: 600; background: var(--soft); color: var(--muted); white-space: nowrap;
}
.badge.green { background: var(--green-bg); color: var(--green); }
.badge.red { background: var(--red-bg); color: var(--red); }
.badge.amber { background: var(--amber-bg); color: var(--amber); }
.badge.blue { background: var(--blue-bg); color: var(--blue); }
.badge.pink { background: var(--pink-bg); color: var(--pink); }
.card-kind { font-size: 10px; color: #9a9aa3; font-family: var(--mono); }
.card-title { margin: 0 0 6px; font-size: 13.5px; font-weight: 650; letter-spacing: -.015em; line-height: 1.35; }
.card-summary { margin: 0; font-size: 12px; color: var(--muted); line-height: 1.65; }
.card-bullets { margin: 8px 0 0; padding-left: 16px; }
.card-bullets li { font-size: 11.5px; color: #4a4a55; margin-bottom: 4px; line-height: 1.5; }
.card-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-top: 8px; }
.card-metrics .metric-hint { display: none; }
.metric-pill {
  border: 1px solid var(--line); border-radius: 10px; padding: 6px 8px; background: var(--soft); min-width: 0;
}
.metric-value { font-size: 16px; font-weight: 650; letter-spacing: -.03em; color: var(--text); }
.metric-label { font-size: 10.5px; color: var(--muted); margin-top: 2px; }
.metric-hint { font-size: 10px; color: #9a9aa3; margin-top: 2px; }
.card-table-wrap { overflow: auto; margin-top: 8px; border: 1px solid var(--line); border-radius: 10px; }
.card-table { width: 100%; border-collapse: collapse; font-size: 11px; }
.card-table th, .card-table td {
  padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; line-height: 1.45;
}
.card-table th { background: var(--soft); color: var(--muted); font-weight: 600; white-space: nowrap; }
.card-table tr:last-child td { border-bottom: 0; }
.card-image {
  margin-top: 8px; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; background: var(--soft);
}
.card-image img { display: block; width: 100%; max-height: 160px; object-fit: cover; }
.card-image .cap { padding: 6px 8px; font-size: 10.5px; color: var(--muted); }
.card-image.missing { padding: 18px 12px; text-align: center; color: var(--muted); font-size: 12px; }
.card-embed {
  margin-top: 8px; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; background: #fff;
}
.card-embed-frame { position: relative; width: 100%; height: 180px; overflow: hidden; background: #fff; }
.card-embed-frame iframe {
  position: absolute; left: 0; top: 0; border: 0; transform-origin: 0 0; pointer-events: none; background: #fff;
}
.card.is-live { border-color: var(--blue); box-shadow: 0 0 0 1.5px var(--blue); }
.card.is-live .card-embed-frame iframe { pointer-events: auto; }
.card-embed-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 5px 8px; border-top: 1px solid var(--line); background: var(--soft); font-size: 10.5px; color: var(--muted);
}
.card-code {
  margin-top: 8px; padding: 8px 10px; border: 1px solid var(--line); border-radius: 10px;
  background: var(--soft); font-family: var(--mono); font-size: 11px; white-space: pre-wrap;
  overflow: hidden; max-height: 96px; line-height: 1.45; color: #3f3f48;
}
.card-notes {
  margin-top: 8px; padding: 6px 8px; border-radius: 8px; border: 1px solid var(--pink-line);
  background: var(--pink-bg); font-size: 11px; color: var(--pink); line-height: 1.45;
}
.card-notes-item { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card-notes-item + .card-notes-item { margin-top: 3px; }
body.is-notes-hidden .card-notes,
body.is-notes-hidden .note-count-badge { display: none !important; }
.doc-image { margin: 10px 0; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.doc-image img { display: block; width: 100%; max-height: 360px; object-fit: contain; background: var(--soft); }
.doc-image .cap { padding: 8px 10px; font-size: 12px; color: var(--muted); }
.doc-embed { margin: 10px 0; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; background: #fff; }
.doc-embed iframe { display: block; width: 100%; height: 320px; border: 0; background: #fff; }
.doc-embed .cap { padding: 8px 10px; font-size: 12px; color: var(--muted); border-top: 1px solid var(--line); background: var(--soft); }
.span-12 { grid-column: span 12; }
.span-6 { grid-column: span 6; }
.span-4 { grid-column: span 4; }
.span-3 { grid-column: span 3; }
.span-auto { grid-column: span 1; }
.minimap {
  position: absolute; right: 14px; bottom: 14px; width: 168px; height: 108px; z-index: 20;
  background: rgba(255,255,255,.94); border: 1px solid var(--line); border-radius: 10px;
  box-shadow: 0 8px 24px rgba(0,0,0,.08); padding: 4px; cursor: pointer;
}
.minimap canvas { width: 100%; height: 100%; display: block; border-radius: 6px; }
.doc-view {
  overflow: auto; background: var(--bg); -webkit-overflow-scrolling: touch;
}
.doc-inner { max-width: 960px; margin: 0 auto; padding: 36px 28px 80px; }
.doc-hero { margin-bottom: 28px; padding-bottom: 22px; border-bottom: 1px solid var(--line); }
.doc-eyebrow { font-size: 11px; letter-spacing: .12em; color: var(--muted); font-weight: 600; margin-bottom: 12px; }
.doc-hero h1 { margin: 0 0 12px; font-size: clamp(28px, 4vw, 42px); line-height: 1.15; letter-spacing: -.04em; font-weight: 650; }
.doc-lead { margin: 0; color: var(--muted); font-size: 15px; line-height: 1.8; max-width: 760px; }
.doc-pills { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.doc-section { margin: 0 0 36px; }
.doc-section-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.doc-section-head h2 { margin: 0; font-size: 24px; letter-spacing: -.03em; font-weight: 650; }
.doc-section-head p { margin: 6px 0 0; font-size: 12.5px; color: var(--muted); max-width: 560px; }
.doc-card {
  border: 1px solid var(--line); border-radius: 14px; padding: 16px 18px; margin-bottom: 12px; background: #fff;
}
.doc-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; flex-wrap: wrap; }
.doc-card-badges { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.doc-card h3 { margin: 0 0 8px; font-size: 16px; letter-spacing: -.02em; }
.doc-card p { margin: 0 0 8px; color: #4a4a55; font-size: 13.5px; }
.doc-card ul { margin: 0; padding-left: 18px; }
.doc-card li { margin-bottom: 4px; color: #4a4a55; font-size: 13px; }
.doc-locate {
  border: 1px solid var(--line); border-radius: 8px; padding: 4px 10px; font-size: 11px; color: var(--green); background: var(--green-bg); white-space: nowrap;
}
.doc-notes {
  margin-top: 10px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--pink-line);
  background: var(--pink-bg); font-size: 12.5px; color: var(--pink);
}
.doc-notes strong { display: block; margin-bottom: 4px; font-size: 11.5px; }
.doc-table-wrap { overflow: auto; border: 1px solid var(--line); border-radius: 10px; margin: 10px 0; }
.doc-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.doc-table th, .doc-table td { padding: 10px 12px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
.doc-table th { background: var(--soft); color: var(--muted); font-weight: 600; }
.doc-metrics { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 10px; margin-top: 10px; }
.doc-metric { border: 1px solid var(--line); border-radius: 10px; padding: 12px; background: var(--soft); }
.doc-metric strong { display: block; font-size: 22px; letter-spacing: -.03em; }
.doc-metric span { font-size: 11px; color: var(--muted); }
.doc-code {
  margin: 10px 0 0; padding: 12px 14px; background: var(--soft); border: 1px solid var(--line);
  border-radius: 10px; font-family: var(--mono); font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere;
}
.doc-callout {
  background: var(--soft); border-radius: 12px; padding: 14px 16px; font-size: 13px; color: #4a4a55; line-height: 1.75; margin: 12px 0 20px;
}
.doc-callout strong { color: var(--text); }
.drawer { position: fixed; inset: 0; z-index: 60; pointer-events: none; }
.drawer.is-open { pointer-events: none; }
.drawer-backdrop {
  display: none;
  position: absolute; inset: 0; background: rgba(13,13,13,.18); opacity: 0; transition: opacity .2s;
  pointer-events: none;
}
.drawer.is-open .drawer-backdrop { opacity: 1; }
.drawer-panel {
  position: absolute; top: var(--toolbar-h); right: 0; width: min(var(--drawer-w), 100%);
  height: calc(100% - var(--toolbar-h));
  background: #fff; border-left: 1px solid var(--line); box-shadow: -12px 0 40px rgba(0,0,0,.08);
  transform: translateX(105%); transition: transform .22s ease; display: flex; flex-direction: column;
  pointer-events: auto;
}
.drawer.is-open .drawer-panel { transform: translateX(0); }
.drawer-head {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
  padding: 18px 18px 12px; border-bottom: 1px solid var(--line);
}
.drawer-kicker { font-size: 10.5px; letter-spacing: .08em; color: var(--muted); font-weight: 600; margin-bottom: 6px; }
.drawer-title { margin: 0; font-size: 18px; letter-spacing: -.025em; line-height: 1.3; font-weight: 650; }
.drawer-close { width: 32px; height: 32px; border-radius: 8px; border: 1px solid var(--line); color: var(--muted); flex-shrink: 0; }
.drawer-close:hover { background: var(--soft); color: var(--text); }
.drawer-body { flex: 1; overflow: auto; padding: 16px 18px 28px; }
.drawer-body p { margin: 0 0 12px; font-size: 13px; color: #3f3f48; line-height: 1.75; }
.drawer-body h4 { margin: 16px 0 8px; font-size: 12.5px; color: var(--muted); letter-spacing: .04em; text-transform: uppercase; }
.drawer-review {
  margin: 0 0 14px; padding: 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--soft);
}
.drawer-review-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.drawer-review-label { font-size: 11.5px; font-weight: 600; color: var(--muted); }
.drawer-review-chips { display: flex; gap: 6px; flex-wrap: wrap; }
.drawer-notes-list { display: grid; gap: 6px; margin: 10px 0 8px; }
.drawer-note-item {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;
  padding: 8px 10px; border-radius: 8px; border: 1px solid var(--pink-line); background: var(--pink-bg);
  font-size: 12px; color: var(--pink); line-height: 1.5;
}
.drawer-note-text { flex: 1; white-space: pre-wrap; overflow-wrap: anywhere; }
.drawer-note-del {
  padding: 2px 6px; border-radius: 5px; font-size: 11px; color: var(--pink); background: #fff; border: 1px solid var(--pink-line); flex-shrink: 0;
}
.drawer-note-form { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.drawer-note-input {
  width: 100%; min-height: 58px; resize: vertical; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--line); background: #fff; font: 12.5px/1.5 var(--font); color: var(--text);
}
.drawer-note-actions { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.drawer-note-hint { font-size: 10.5px; color: var(--muted); }
.drawer-kv { display: grid; gap: 6px; margin: 0 0 12px; }
.drawer-kv-row { display: grid; grid-template-columns: 88px 1fr; gap: 8px; font-size: 12.5px; }
.drawer-kv-row span { color: var(--muted); }
.drawer-code-wrap { position: relative; margin: 0 0 12px; }
.drawer-code {
  margin: 0; padding: 12px 14px; padding-right: 64px; background: var(--soft); border: 1px solid var(--line);
  border-radius: 10px; font-family: var(--mono); font-size: 11.5px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55;
}
.copy-btn {
  position: absolute; top: 8px; right: 8px; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--line);
  background: #fff; font-size: 11px; color: var(--muted);
}
.copy-btn:hover { color: var(--text); }
.hop-list { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 8px; }
.hop-chip {
  border: 1px solid var(--line); border-radius: 999px; padding: 4px 10px; font-size: 11.5px; background: var(--soft); color: var(--text);
}
.hop-chip:hover { border-color: #b7e2d4; color: var(--green); }
.file-list { margin: 0; padding-left: 16px; }
.file-list li { font-family: var(--mono); font-size: 11.5px; margin-bottom: 4px; color: #4a4a55; overflow-wrap: anywhere; }
.toast {
  position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 80;
  padding: 8px 14px; border-radius: 999px; background: #17171a; color: #fff; font-size: 12px;
  box-shadow: 0 10px 26px rgba(0,0,0,.2);
}
@media (max-width: 1180px) {
  .zone-jumps { display: none; }
}
@media (max-width: 768px) {
  html, body { overflow: auto; height: auto; min-height: 100%; }
  .app { height: auto; min-height: 100vh; }
  .toolbar { height: auto; min-height: var(--toolbar-h); flex-wrap: wrap; padding: 8px 10px; gap: 8px; }
  .toolbar-brand { flex: 1 1 100%; }
  .toolbar-center { order: 2; }
  .toolbar-right { flex: 1 1 100%; justify-content: space-between; flex-wrap: wrap; }
  .zone-jumps, #btn-tour-start, #btn-reset-layout, #btn-help { display: none; }
  .tour-bar { display: none !important; }
  .main { position: relative; height: calc(100vh - 96px); min-height: 60vh; }
  body[data-view="doc"] .main { height: auto; min-height: calc(100vh - 96px); }
  body[data-view="doc"] .doc-view { position: relative; inset: auto; }
  .minimap, .help-popover { display: none !important; }
  .doc-inner { padding: 20px 14px 56px; }
  .doc-section-head { flex-wrap: wrap; align-items: flex-start; }
  .doc-card { min-width: 0; overflow-wrap: anywhere; }
  .doc-metrics { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .card-metrics { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .drawer.is-open { pointer-events: auto; }
  .drawer-backdrop { display: block; pointer-events: auto; }
  .drawer-panel {
    top: auto; left: 0; right: 0; width: 100%; height: min(78vh, 640px);
    border-left: 0; border-top: 1px solid var(--line); border-radius: 16px 16px 0 0;
    transform: translateY(105%);
  }
  .drawer.is-open .drawer-panel { transform: translateY(0); }
  .zone[data-layout="flow"] .zone-body,
  .zone[data-layout="grid"] .zone-body { grid-template-columns: 1fr; column-gap: 10px; }
  .zone[data-layout="flow"] .zone-body > .card:not(:last-child)::after {
    content: "↓";
    top: auto;
    right: auto;
    left: 50%;
    bottom: -18px;
    transform: translateX(-50%);
  }
  .span-12, .span-6, .span-4, .span-3, .span-auto { grid-column: span 1; }
}
@media print {
  html, body { overflow: visible; height: auto; background: #fff; }
  .toolbar, .tour-bar, .minimap, .drawer, .canvas-view, .doc-locate, .toast, .help-popover { display: none !important; }
  .doc-view { display: block !important; position: static !important; overflow: visible !important; }
  .doc-inner { max-width: none; padding: 0; }
  .doc-card, .doc-section { break-inside: avoid; }
}
body[data-view="doc"] .zoom-controls,
body[data-view="doc"] #btn-tour-start { display: none; }
body[data-view="canvas"] .doc-view { display: none !important; }
body[data-view="doc"] .canvas-view { display: none !important; }
`;
}

function getClientJs() {
  return `(function () {
  'use strict';

  var SPEC = window.REPORT_SPEC;
  if (!SPEC) throw new Error('REPORT_SPEC missing');

  var STATUS_LABEL = {
    adopt: '采纳 / 认可',
    question: '存疑 / 待改',
    reject: '弃用 / 忽略'
  };
  var STATUS_SHORT = {
    adopt: '已采纳',
    question: '待改',
    reject: '已弃用'
  };
  var STATUS_TONE = {
    adopt: 'green',
    question: 'amber',
    reject: 'red'
  };

  function initReviewState(raw) {
    var src = (raw && typeof raw === 'object') ? raw : {};
    var out = { nodes: {}, zonePositions: {} };
    if (src.nodes && typeof src.nodes === 'object') {
      Object.keys(src.nodes).forEach(function (id) {
        var item = src.nodes[id];
        if (!item || typeof item !== 'object') return;
        var next = {};
        if (item.status && STATUS_LABEL[item.status]) next.status = item.status;
        if (Array.isArray(item.notes) && item.notes.length) {
          next.notes = item.notes.map(function (n, idx) {
            return { id: n.id || ('note-' + (idx + 1)), text: String(n.text || ''), updatedAt: n.updatedAt };
          }).filter(function (n) { return n.text.trim().length > 0; });
        }
        if (next.status || (next.notes && next.notes.length)) out.nodes[id] = next;
      });
    }
    if (src.zonePositions && typeof src.zonePositions === 'object') {
      Object.keys(src.zonePositions).forEach(function (zid) {
        var pos = src.zonePositions[zid];
        if (pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))) {
          out.zonePositions[zid] = { x: Math.round(Number(pos.x)), y: Math.round(Number(pos.y)) };
        }
      });
    }
    return out;
  }

  var state = {
    view: 'canvas',
    scale: 1,
    tx: 40,
    ty: 40,
    selectedId: null,
    hoverId: null,
    liveNodeId: null,
    panning: false,
    panMoved: false,
    draggingZone: null,
    spaceDown: false,
    startX: 0,
    startY: 0,
    originTx: 0,
    originTy: 0,
    selectingText: false,
    edgesVisible: true,
    notesHidden: false,
    tourActive: false,
    tourIndex: 0,
    orderedNodeIds: [],
    review: initReviewState(SPEC.review),
    layout: { zones: {}, nodes: {}, bounds: { w: 1400, h: 900 } },
    zoneGap: 56
  };

  var els = {
    app: document.getElementById('app'),
    viewport: document.getElementById('canvas-viewport'),
    world: document.getElementById('canvas-world'),
    zonesRoot: document.getElementById('zones-root'),
    edgeLayer: document.getElementById('edge-layer'),
    canvasView: document.getElementById('canvas-view'),
    docView: document.getElementById('doc-view'),
    zoneJumps: document.getElementById('zone-jumps'),
    zoomLabel: document.getElementById('zoom-label'),
    minimap: document.getElementById('minimap'),
    minimapCanvas: document.getElementById('minimap-canvas'),
    drawer: document.getElementById('drawer'),
    drawerBackdrop: document.getElementById('drawer-backdrop'),
    drawerClose: document.getElementById('drawer-close'),
    drawerKicker: document.getElementById('drawer-kicker'),
    drawerTitle: document.getElementById('drawer-title'),
    drawerBody: document.getElementById('drawer-body'),
    btnCanvas: document.getElementById('btn-view-canvas'),
    btnDoc: document.getElementById('btn-view-doc'),
    btnZoomIn: document.getElementById('btn-zoom-in'),
    btnZoomOut: document.getElementById('btn-zoom-out'),
    btnFit: document.getElementById('btn-fit'),
    btnResetLayout: document.getElementById('btn-reset-layout'),
    btnToggleNotes: document.getElementById('btn-toggle-notes'),
    btnHelp: document.getElementById('btn-help'),
    helpPopover: document.getElementById('help-popover'),
    btnEdgeToggle: document.getElementById('btn-edge-toggle'),
    btnTourStart: document.getElementById('btn-tour-start'),
    btnCopyFeedback: document.getElementById('btn-copy-feedback'),
    btnSaveCopy: document.getElementById('btn-save-copy'),
    reviewSummary: document.getElementById('review-summary'),
    tourBar: document.getElementById('tour-bar'),
    tourExit: document.getElementById('tour-exit'),
    tourZone: document.getElementById('tour-zone'),
    tourTitle: document.getElementById('tour-title'),
    tourPrev: document.getElementById('tour-prev'),
    tourNext: document.getElementById('tour-next'),
    tourPage: document.getElementById('tour-page'),
    tourFocusNote: document.getElementById('tour-focus-note'),
    toast: document.getElementById('toast')
  };

  var nodeMap = {};
  var zoneMap = {};
  (SPEC.zones || []).forEach(function (z) { zoneMap[z.id] = z; });
  (SPEC.nodes || []).forEach(function (n) { nodeMap[n.id] = n; });

  var edgeIndex = { out: {}, in: {}, byNode: {} };
  (SPEC.edges || []).forEach(function (e) {
    if (!edgeIndex.out[e.from]) edgeIndex.out[e.from] = [];
    if (!edgeIndex.in[e.to]) edgeIndex.in[e.to] = [];
    edgeIndex.out[e.from].push(e);
    edgeIndex.in[e.to].push(e);
    edgeIndex.byNode[e.from] = edgeIndex.byNode[e.from] || [];
    edgeIndex.byNode[e.to] = edgeIndex.byNode[e.to] || [];
    edgeIndex.byNode[e.from].push(e);
    edgeIndex.byNode[e.to].push(e);
  });

  function sortedZonesList() {
    return (SPEC.zones || []).slice().sort(function (a, b) {
      var r = (a.row || 1) - (b.row || 1);
      if (r !== 0) return r;
      return (a.col || 1) - (b.col || 1);
    });
  }

  function rebuildOrderedNodes() {
    var list = [];
    sortedZonesList().forEach(function (zone) {
      var nodes = (SPEC.nodes || []).filter(function (n) { return n.zone === zone.id; })
        .sort(function (a, b) { return ((a.layout && a.layout.order) || 0) - ((b.layout && b.layout.order) || 0); });
      nodes.forEach(function (n) { list.push(n.id); });
    });
    state.orderedNodeIds = list;
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toneClass(tone) {
    return ['green', 'red', 'amber', 'blue'].indexOf(tone) >= 0 ? tone : 'neutral';
  }

  function spanClass(span) {
    if (span === 12 || span === '12') return 'span-12';
    if (span === 6 || span === '6') return 'span-6';
    if (span === 4 || span === '4') return 'span-4';
    if (span === 3 || span === '3') return 'span-3';
    return 'span-auto';
  }

  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function isMobile() {
    return window.matchMedia('(max-width: 768px)').matches;
  }

  var toastTimer = null;
  function showToast(msg) {
    if (!els.toast) return;
    els.toast.textContent = msg;
    els.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, 2200);
  }

  function getNodeReview(nodeId) {
    return state.review.nodes[nodeId] || null;
  }

  function setNodeStatus(nodeId, status) {
    var cur = state.review.nodes[nodeId] || {};
    if (cur.status === status) {
      delete cur.status;
    } else {
      cur.status = status;
    }
    if (!cur.status && (!cur.notes || !cur.notes.length)) {
      delete state.review.nodes[nodeId];
    } else {
      state.review.nodes[nodeId] = cur;
    }
    onReviewChanged(nodeId);
  }

  function addNodeNote(nodeId, text) {
    var trimmed = String(text || '').trim();
    if (!trimmed) return false;
    var cur = state.review.nodes[nodeId] || {};
    if (!Array.isArray(cur.notes)) cur.notes = [];
    cur.notes.push({
      id: 'note-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      text: trimmed,
      updatedAt: new Date().toISOString()
    });
    state.review.nodes[nodeId] = cur;
    onReviewChanged(nodeId);
    return true;
  }

  function deleteNodeNote(nodeId, noteId) {
    var cur = state.review.nodes[nodeId];
    if (!cur || !Array.isArray(cur.notes)) return;
    cur.notes = cur.notes.filter(function (n) { return n.id !== noteId; });
    if (!cur.notes.length) delete cur.notes;
    if (!cur.status && !cur.notes) delete state.review.nodes[nodeId];
    onReviewChanged(nodeId);
  }

  function onReviewChanged(nodeId) {
    syncReviewSummary();
    updateCardReviewUi(nodeId);
    renderDoc();
    if (state.selectedId === nodeId && els.drawer.classList.contains('is-open')) {
      openInspector(nodeId);
    }
    if (state.tourActive) syncTourBar();
    if (state.view === 'canvas') {
      measureNodes();
      drawEdges();
      drawMinimap();
    }
  }

  function syncReviewSummary() {
    if (!els.reviewSummary) return;
    var counts = { adopt: 0, question: 0, reject: 0, notes: 0 };
    Object.keys(state.review.nodes).forEach(function (id) {
      var entry = state.review.nodes[id];
      if (!entry) return;
      if (entry.status && counts[entry.status] != null) counts[entry.status] += 1;
      if (Array.isArray(entry.notes)) counts.notes += entry.notes.length;
    });
    var parts = [];
    if (counts.adopt) parts.push('<span><i class="dot dot-adopt"></i>采纳 ' + counts.adopt + '</span>');
    if (counts.question) parts.push('<span><i class="dot dot-question"></i>待改 ' + counts.question + '</span>');
    if (counts.reject) parts.push('<span><i class="dot dot-reject"></i>弃用 ' + counts.reject + '</span>');
    if (counts.notes) parts.push('<span><i class="dot dot-note"></i>批注 ' + counts.notes + '</span>');
    if (!parts.length) {
      els.reviewSummary.hidden = true;
      els.reviewSummary.innerHTML = '';
    } else {
      els.reviewSummary.hidden = false;
      els.reviewSummary.innerHTML = parts.join('');
    }
  }

  function buildFeedbackMarkdown() {
    var counts = { adopt: 0, question: 0, reject: 0, notes: 0 };
    var sections = [];
    sortedZonesList().forEach(function (zone) {
      var nodes = (SPEC.nodes || []).filter(function (n) { return n.zone === zone.id; })
        .sort(function (a, b) { return ((a.layout && a.layout.order) || 0) - ((b.layout && b.layout.order) || 0); });
      var items = [];
      nodes.forEach(function (node) {
        var entry = state.review.nodes[node.id];
        if (!entry) return;
        var hasStatus = !!(entry.status && STATUS_LABEL[entry.status]);
        var notes = Array.isArray(entry.notes) ? entry.notes.filter(function (n) { return n && n.text; }) : [];
        if (!hasStatus && !notes.length) return;
        if (hasStatus) counts[entry.status] += 1;
        counts.notes += notes.length;
        var tag = hasStatus ? '[' + STATUS_LABEL[entry.status] + '] ' : '';
        var block = '- ' + tag + '**' + node.title + '** (\`' + node.id + '\`)';
        notes.forEach(function (n) {
          block += '\\n  - 批注：' + String(n.text).replace(/\\r?\\n/g, ' / ');
        });
        items.push(block);
      });
      if (items.length) {
        sections.push('## ' + zone.title + '\\n\\n' + items.join('\\n'));
      }
    });

    if (!counts.adopt && !counts.question && !counts.reject && !counts.notes) {
      return '';
    }
    return [
      '# 简报评审反馈：' + (SPEC.meta && SPEC.meta.title ? SPEC.meta.title : 'Canvas Brief'),
      '',
      '概览：采纳 ' + counts.adopt + ' · 待改 ' + counts.question + ' · 弃用 ' + counts.reject + ' · 批注 ' + counts.notes,
      ''
    ].concat(sections).join('\\n');
  }

  function copyText(text, onOk) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onOk, function () { fallbackCopy(text, onOk); });
    } else {
      fallbackCopy(text, onOk);
    }
  }

  function fallbackCopy(text, onOk) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); if (onOk) onOk(); } catch (e) {}
    document.body.removeChild(ta);
  }

  function saveOfflineCopy() {
    var snapshot = JSON.parse(JSON.stringify(SPEC));
    snapshot.review = JSON.parse(JSON.stringify(state.review));
    var safeJson = JSON.stringify(snapshot)
      .replace(/</g, '\\\\u003c')
      .replace(/>/g, '\\\\u003e')
      .replace(/\\u2028/g, '\\\\u2028')
      .replace(/\\u2029/g, '\\\\u2029');

    var clonedDoc = document.documentElement.cloneNode(true);
    var specScript = clonedDoc.querySelector('#report-spec-script');
    if (specScript) {
      specScript.textContent = '\\nwindow.REPORT_SPEC = ' + safeJson + ';\\n';
    }
    var toastEl = clonedDoc.querySelector('#toast');
    if (toastEl) toastEl.hidden = true;
    var html = '<!DOCTYPE html>\\n' + clonedDoc.outerHTML;
    var blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    var baseName = String((SPEC.meta && SPEC.meta.title) || 'canvas-brief')
      .replace(/[\\\\/:*?"<>|\\s]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'canvas-brief';
    a.href = url;
    a.download = baseName + '-reviewed.html';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    showToast('已下载离线副本（含评审状态、批注与布局）');
  }

  function applyTransform() {
    els.world.style.transform = 'translate(' + state.tx + 'px,' + state.ty + 'px) scale(' + state.scale + ')';
    els.zoomLabel.textContent = Math.round(state.scale * 100) + '%';
    var gap = Math.max(12, 24 * state.scale);
    var dotR = Math.max(0.75, Math.min(1.5, state.scale));
    els.viewport.style.setProperty('--dot-gap', gap.toFixed(2) + 'px');
    els.viewport.style.setProperty('--dot-x', state.tx.toFixed(1) + 'px');
    els.viewport.style.setProperty('--dot-y', state.ty.toFixed(1) + 'px');
    els.viewport.style.setProperty('--dot-r', dotR.toFixed(2) + 'px');
    drawMinimap();
  }

  function setScaleAt(nextScale, clientX, clientY) {
    var rect = els.viewport.getBoundingClientRect();
    var px = clientX - rect.left;
    var py = clientY - rect.top;
    var prev = state.scale;
    var scale = clamp(nextScale, 0.35, 1.8);
    var wx = (px - state.tx) / prev;
    var wy = (py - state.ty) / prev;
    state.scale = scale;
    state.tx = px - wx * scale;
    state.ty = py - wy * scale;
    applyTransform();
  }

  function fitToView() {
    var b = state.layout.bounds;
    var rect = els.viewport.getBoundingClientRect();
    var pad = 48;
    var sx = (rect.width - pad * 2) / Math.max(b.w, 1);
    var sy = (rect.height - pad * 2) / Math.max(b.h, 1);
    var scale = clamp(Math.min(sx, sy, 1), 0.35, 1.8);
    state.scale = scale;
    state.tx = (rect.width - b.w * scale) / 2;
    state.ty = Math.max(24, (rect.height - b.h * scale) / 2);
    applyTransform();
  }

  function focusZone(zoneId, opts) {
    var z = state.layout.zones[zoneId];
    if (!z) return;
    var rect = els.viewport.getBoundingClientRect();
    var targetScale = clamp((opts && opts.scale) || 0.85, 0.35, 1.8);
    state.scale = targetScale;
    state.tx = rect.width / 2 - (z.x + z.w / 2) * targetScale;
    state.ty = rect.height / 2 - (z.y + z.h / 2) * targetScale;
    applyTransform();
    Array.prototype.forEach.call(els.zoneJumps.querySelectorAll('.zone-jump'), function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-zone') === zoneId);
    });
  }

  function focusNode(nodeId, opts) {
    var n = state.layout.nodes[nodeId];
    if (!n) return;
    var rect = els.viewport.getBoundingClientRect();
    var drawerOffset = (opts && opts.avoidDrawer && !isMobile()) ? 400 : 0;
    var usableW = Math.max(320, rect.width - drawerOffset);
    var targetScale = clamp((opts && opts.scale) || Math.max(state.scale, 0.92), 0.35, 1.8);
    state.scale = targetScale;
    state.tx = usableW / 2 - (n.x + n.w / 2) * targetScale;
    state.ty = rect.height / 2 - (n.y + n.h / 2) * targetScale;
    applyTransform();
    selectNode(nodeId, false);
  }

  function setLiveNode(nodeId) {
    if (state.liveNodeId && state.liveNodeId !== nodeId) {
      var prev = els.zonesRoot.querySelector('.card[data-node-id="' + state.liveNodeId + '"]');
      if (prev) prev.classList.remove('is-live');
    }
    state.liveNodeId = nodeId || null;
    if (state.liveNodeId) {
      var cur = els.zonesRoot.querySelector('.card[data-node-id="' + state.liveNodeId + '"]');
      if (cur) cur.classList.add('is-live');
    }
  }

  function renderCardReviewMarkup(nodeId) {
    var rev = getNodeReview(nodeId);
    var statusBadge = '';
    var noteBadge = '';
    var notesHtml = '';
    if (rev && rev.status && STATUS_SHORT[rev.status]) {
      statusBadge = '<span class="badge ' + STATUS_TONE[rev.status] + '">' + esc(STATUS_SHORT[rev.status]) + '</span>';
    }
    if (rev && Array.isArray(rev.notes) && rev.notes.length) {
      noteBadge = '<span class="badge pink note-count-badge">批注 ' + rev.notes.length + '</span>';
      notesHtml = '<div class="card-notes">';
      rev.notes.slice(0, 2).forEach(function (n) {
        notesHtml += '<div class="card-notes-item">· ' + esc(n.text) + '</div>';
      });
      if (rev.notes.length > 2) {
        notesHtml += '<div class="card-notes-item">… 共 ' + rev.notes.length + ' 条批注</div>';
      }
      notesHtml += '</div>';
    }
    return { statusBadge: statusBadge, noteBadge: noteBadge, notesHtml: notesHtml, status: rev && rev.status };
  }

  function updateCardReviewUi(nodeId) {
    var card = els.zonesRoot.querySelector('.card[data-node-id="' + nodeId + '"]');
    if (!card) return;
    var info = renderCardReviewMarkup(nodeId);
    card.classList.remove('review-adopt', 'review-question', 'review-reject');
    if (info.status) card.classList.add('review-' + info.status);
    var slot = card.querySelector('.card-review-badges');
    if (slot) slot.innerHTML = info.statusBadge + info.noteBadge;
    var oldNotes = card.querySelector('.card-notes');
    if (oldNotes) oldNotes.remove();
    if (info.notesHtml) {
      card.insertAdjacentHTML('beforeend', info.notesHtml);
    }
  }

  function renderCards() {
    els.zonesRoot.innerHTML = '';
    els.zoneJumps.innerHTML = '';

    (SPEC.zones || []).forEach(function (zone) {
      var zoneEl = document.createElement('div');
      zoneEl.className = 'zone';
      zoneEl.setAttribute('data-zone-id', zone.id);
      zoneEl.setAttribute('data-tone', zone.tone || 'neutral');
      zoneEl.setAttribute('data-layout', zone.layout || 'grid');
      zoneEl.style.width = (zone.width || 1100) + 'px';

      var nodes = (SPEC.nodes || []).filter(function (n) { return n.zone === zone.id; })
        .sort(function (a, b) {
          return ((a.layout && a.layout.order) || 0) - ((b.layout && b.layout.order) || 0);
        });

      if ((zone.layout || 'grid') === 'flow') {
        zoneEl.style.setProperty('--flow-cols', String(Math.max(1, nodes.length || 1)));
      }

      var cardsHtml = nodes.map(function (node) {
        return renderCardHtml(node, zone.id);
      }).join('');

      zoneEl.innerHTML =
        '<div class="zone-head" title="拖动可微调分区位置">' +
          '<div>' +
            '<div style="display:flex;gap:8px;align-items:center">' +
              '<span class="zone-tone"></span>' +
              '<h3 class="zone-title">' + esc(zone.title) + '</h3>' +
            '</div>' +
            (zone.subtitle ? '<p class="zone-sub">' + esc(zone.subtitle) + '</p>' : '') +
          '</div>' +
        '</div>' +
        '<div class="zone-body">' + cardsHtml + '</div>';

      els.zonesRoot.appendChild(zoneEl);

      var head = zoneEl.querySelector('.zone-head');
      head.addEventListener('mousedown', function (ev) {
        if (state.view !== 'canvas' || ev.button !== 0 || state.spaceDown) return;
        ev.stopPropagation();
        var z = state.layout.zones[zone.id];
        if (!z) return;
        state.draggingZone = {
          id: zone.id,
          el: zoneEl,
          startX: ev.clientX,
          startY: ev.clientY,
          originX: z.x,
          originY: z.y
        };
        zoneEl.classList.add('is-dragging');
      });

      var jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'zone-jump';
      jump.setAttribute('data-zone', zone.id);
      jump.textContent = String(zone.title || zone.id).replace(/^\\d+\\s*/, '').slice(0, 8);
      jump.title = zone.title;
      jump.addEventListener('click', function () {
        setView('canvas');
        focusZone(zone.id);
      });
      els.zoneJumps.appendChild(jump);
    });

    Array.prototype.forEach.call(els.zonesRoot.querySelectorAll('.card'), function (card) {
      var id = card.getAttribute('data-node-id');
      card.addEventListener('click', function () {
        if (state.panMoved) return;
        if (state.liveNodeId === id) return;
        if (window.getSelection && String(window.getSelection()).length > 0) return;
        selectNode(id, true);
      });
      card.addEventListener('dblclick', function (ev) {
        var node = nodeMap[id];
        if (!node || node.kind !== 'embed' || !node.embed || !node.embed.html) return;
        ev.stopPropagation();
        setLiveNode(id);
        showToast('已进入原型交互态，按 Esc 退出');
      });
      card.addEventListener('mouseenter', function () {
        state.hoverId = id;
        updateHighlight();
      });
      card.addEventListener('mouseleave', function () {
        state.hoverId = null;
        updateHighlight();
      });
    });

    scaleEmbedIframes();
  }

  function scaleEmbedIframes() {
    Array.prototype.forEach.call(els.zonesRoot.querySelectorAll('.card-embed-frame'), function (wrap) {
      var iframe = wrap.querySelector('iframe');
      if (!iframe) return;
      var w = Number(wrap.getAttribute('data-embed-w')) || 800;
      var h = Number(wrap.getAttribute('data-embed-h')) || 520;
      var boxW = wrap.clientWidth || 320;
      var ratio = Math.min(1, boxW / w);
      iframe.style.width = w + 'px';
      iframe.style.height = h + 'px';
      iframe.style.transform = 'scale(' + ratio + ')';
      wrap.style.height = Math.max(120, Math.min(260, Math.round(h * ratio))) + 'px';
    });
  }

  function renderCardHtml(node, zoneId) {
    var zoneMeta = zoneMap[zoneId] || {};
    var defaultSpan = zoneMeta.layout === 'flow' ? 'auto' : 12;
    var span = (node.layout && node.layout.span != null) ? node.layout.span : defaultSpan;
    var badgeTone = toneClass(node.tone);
    var revInfo = renderCardReviewMarkup(node.id);
    var reviewClass = revInfo.status ? (' review-' + revInfo.status) : '';

    var html = '<article class="card ' + spanClass(span) + reviewClass + '" data-node-id="' + esc(node.id) + '" tabindex="0">';
    html += '<div class="card-top"><span class="badge ' + badgeTone + '">' + esc(node.badge || node.kind || '') + '</span>';
    html += '<span class="card-top-right"><span class="card-review-badges">' + revInfo.statusBadge + revInfo.noteBadge + '</span>';
    html += '<span class="card-kind">' + esc(node.kind || '') + '</span></span></div>';
    html += '<h4 class="card-title">' + esc(node.title) + '</h4>';
    if (node.summary) html += '<p class="card-summary">' + esc(node.summary) + '</p>';

    if (node.kind === 'metrics' && node.metrics && node.metrics.length) {
      html += '<div class="card-metrics">';
      node.metrics.forEach(function (m) {
        html += '<div class="metric-pill"><div class="metric-value">' + esc(m.value) + '</div>';
        html += '<div class="metric-label">' + esc(m.label) + '</div>';
        if (m.hint) html += '<div class="metric-hint">' + esc(m.hint) + '</div>';
        html += '</div>';
      });
      html += '</div>';
    } else if (node.kind === 'matrix' && node.table) {
      html += renderTable(node.table, 'card-table-wrap', 'card-table');
    } else if (node.kind === 'code') {
      var preview = '';
      if (node.code) preview = node.code;
      else if (node.detail && node.detail.codeBlocks && node.detail.codeBlocks[0]) preview = node.detail.codeBlocks[0].code || '';
      var nl = String.fromCharCode(10);
      var lines = String(preview).split(nl).slice(0, 4).join(nl);
      if (String(preview).split(nl).length > 4) lines += nl + '…';
      html += '<pre class="card-code">' + esc(lines) + '</pre>';
      if (node.bullets && node.bullets.length) {
        html += '<ul class="card-bullets">';
        node.bullets.slice(0, 2).forEach(function (b) { html += '<li>' + esc(b) + '</li>'; });
        html += '</ul>';
      }
    } else if (node.kind === 'embed' && node.embed) {
      if (node.embed.missing || !node.embed.html) {
        html += '<div class="card-image missing">' + esc(node.embed.placeholder || '缺原型内容') + '</div>';
      } else {
        var ew = Number(node.embed.width) || 800;
        var eh = Number(node.embed.height) || 520;
        html += '<div class="card-embed">';
        html += '<div class="card-embed-frame" data-embed-w="' + ew + '" data-embed-h="' + eh + '">';
        html += '<iframe sandbox="allow-scripts allow-forms" srcdoc="' + esc(node.embed.html) + '" title="' + esc(node.title) + '"></iframe>';
        html += '</div>';
        html += '<div class="card-embed-foot"><span>' + esc(node.embed.caption || (ew + '×' + eh)) + '</span><span>双击交互</span></div>';
        html += '</div>';
      }
    } else if (node.bullets && node.bullets.length) {
      html += '<ul class="card-bullets">';
      node.bullets.forEach(function (b) { html += '<li>' + esc(b) + '</li>'; });
      html += '</ul>';
    }

    if (node.image && node.image.src) {
      if (node.image.missing) {
        html += '<div class="card-image missing">' + esc(node.image.placeholder || '缺图') + '</div>';
      } else {
        html += '<div class="card-image"><img src="' + esc(node.image.src) + '" alt="' + esc(node.image.alt || node.title || '') + '">';
        if (node.image.caption) html += '<div class="cap">' + esc(node.image.caption) + '</div>';
        html += '</div>';
      }
    }
    html += revInfo.notesHtml;
    html += '</article>';
    return html;
  }

  function renderTable(table, wrapClass, tableClass) {
    var html = '<div class="' + wrapClass + '"><table class="' + tableClass + '"><thead><tr>';
    (table.columns || []).forEach(function (c) { html += '<th>' + esc(c) + '</th>'; });
    html += '</tr></thead><tbody>';
    (table.rows || []).forEach(function (row) {
      html += '<tr>';
      row.forEach(function (cell) { html += '<td>' + esc(cell) + '</td>'; });
      html += '</tr>';
    });
    html += '</tbody></table></div>';
    return html;
  }

  function recomputeBounds() {
    var maxRight = 1200;
    var maxBottom = 800;
    Object.keys(state.layout.zones).forEach(function (id) {
      var z = state.layout.zones[id];
      maxRight = Math.max(maxRight, z.x + z.w + 48);
      maxBottom = Math.max(maxBottom, z.y + z.h + 56);
    });
    state.layout.bounds = { w: maxRight, h: maxBottom };
  }

  function layoutZones() {
    scaleEmbedIframes();
    var zones = SPEC.zones || [];
    var byRow = {};
    zones.forEach(function (z) {
      var row = z.row || 1;
      if (!byRow[row]) byRow[row] = [];
      byRow[row].push(z);
    });

    var rowKeys = Object.keys(byRow).map(Number).sort(function (a, b) { return a - b; });
    var top = 24;
    var gapX = 48;
    var gapY = state.zoneGap;

    rowKeys.forEach(function (row) {
      var list = byRow[row].slice().sort(function (a, b) { return (a.col || 1) - (b.col || 1); });
      var left = 24;
      var rowHeight = 0;
      list.forEach(function (zone) {
        var el = els.zonesRoot.querySelector('[data-zone-id="' + zone.id + '"]');
        if (!el) return;
        var saved = state.review.zonePositions[zone.id];
        var x = saved ? saved.x : left;
        var y = saved ? saved.y : top;
        el.style.left = x + 'px';
        el.style.top = y + 'px';
        var w = el.offsetWidth;
        var h = el.offsetHeight;
        state.layout.zones[zone.id] = { id: zone.id, x: x, y: y, w: w, h: h, el: el };
        left += w + gapX;
        rowHeight = Math.max(rowHeight, h);
      });
      top += rowHeight + gapY;
    });

    recomputeBounds();
    measureNodes();
    drawEdges();
    drawMinimap();
  }

  function measureNodes() {
    state.layout.nodes = {};
    Array.prototype.forEach.call(els.zonesRoot.querySelectorAll('.card'), function (card) {
      var id = card.getAttribute('data-node-id');
      var zoneEl = card.closest('.zone');
      if (!zoneEl) return;
      var zoneId = zoneEl.getAttribute('data-zone-id');
      var z = state.layout.zones[zoneId];
      if (!z) return;
      state.layout.nodes[id] = {
        id: id,
        x: z.x + card.offsetLeft,
        y: z.y + card.offsetTop,
        w: card.offsetWidth,
        h: card.offsetHeight,
        el: card,
        zoneId: zoneId
      };
    });
  }

  function anchorPoint(nodeLayout, other, prefer) {
    var cx = nodeLayout.x + nodeLayout.w / 2;
    var cy = nodeLayout.y + nodeLayout.h / 2;
    var ox = other.x + other.w / 2;
    var oy = other.y + other.h / 2;
    var dx = ox - cx;
    var dy = oy - cy;

    if (prefer === 'horizontal') {
      if (dx >= 0) return { x: nodeLayout.x + nodeLayout.w, y: cy, side: 'right' };
      return { x: nodeLayout.x, y: cy, side: 'left' };
    }

    if (nodeLayout.y + nodeLayout.h <= other.y - 8) {
      return { x: cx, y: nodeLayout.y + nodeLayout.h, side: 'bottom' };
    }
    if (other.y + other.h <= nodeLayout.y - 8) {
      return { x: cx, y: nodeLayout.y, side: 'top' };
    }

    if (Math.abs(dx) >= Math.abs(dy)) {
      if (dx >= 0) return { x: nodeLayout.x + nodeLayout.w, y: cy, side: 'right' };
      return { x: nodeLayout.x, y: cy, side: 'left' };
    }
    if (dy >= 0) return { x: cx, y: nodeLayout.y + nodeLayout.h, side: 'bottom' };
    return { x: cx, y: nodeLayout.y, side: 'top' };
  }

  function edgePath(a, b) {
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    if (Math.abs(dx) < 2 || Math.abs(dy) < 2) {
      return 'M ' + a.x + ' ' + a.y + ' L ' + b.x + ' ' + b.y;
    }
    var mx = a.x + dx / 2;
    if (a.side === 'right' || a.side === 'left') {
      return 'M ' + a.x + ' ' + a.y +
        ' C ' + mx + ' ' + a.y + ', ' + mx + ' ' + b.y + ', ' + b.x + ' ' + b.y;
    }
    var my = a.y + dy / 2;
    return 'M ' + a.x + ' ' + a.y +
      ' C ' + a.x + ' ' + my + ', ' + b.x + ' ' + my + ', ' + b.x + ' ' + b.y;
  }

  function edgesConfigured() {
    return !!(SPEC.meta && SPEC.meta.showEdges === true && (SPEC.edges || []).length);
  }

  function edgesEnabled() {
    return edgesConfigured() && state.edgesVisible !== false;
  }

  function drawEdges() {
    var svg = els.edgeLayer;
    var b = state.layout.bounds;
    svg.setAttribute('width', String(b.w + 80));
    svg.setAttribute('height', String(b.h + 80));
    if (!edgesEnabled()) {
      svg.innerHTML = '';
      svg.style.display = 'none';
      return;
    }
    svg.style.display = '';
    svg.innerHTML = '<defs>' +
      '<marker id="arrow-flow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8c8c96"></path></marker>' +
      '<marker id="arrow-aux" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#8c8c96"></path></marker>' +
      '<marker id="arrow-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#10a37f"></path></marker>' +
      '</defs>';

    (SPEC.edges || []).forEach(function (edge) {
      var from = state.layout.nodes[edge.from];
      var to = state.layout.nodes[edge.to];
      if (!from || !to) return;
      var isFlow = edge.kind === 'flow';
      var a = anchorPoint(from, to, isFlow ? 'horizontal' : null);
      var bpt = anchorPoint(to, from, isFlow ? 'horizontal' : null);
      var inset = 6;
      if (bpt.side === 'left') bpt.x += inset;
      if (bpt.side === 'right') bpt.x -= inset;
      if (bpt.side === 'top') bpt.y += inset;
      if (bpt.side === 'bottom') bpt.y -= inset;

      var g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('data-edge-id', edge.id);
      g.setAttribute('data-from', edge.from);
      g.setAttribute('data-to', edge.to);
      g.setAttribute('data-kind', edge.kind || 'relate');
      g.setAttribute('class', 'edge-group' + (isFlow ? ' is-flow' : ' is-aux'));

      var pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      pathEl.setAttribute('class', 'edge-path' + (isFlow ? '' : ' is-aux'));
      pathEl.setAttribute('d', edgePath(a, bpt));
      pathEl.setAttribute('marker-end', isFlow ? 'url(#arrow-flow)' : 'url(#arrow-aux)');
      g.appendChild(pathEl);

      if (edge.label) {
        var midX = (a.x + bpt.x) / 2;
        var midY = (a.y + bpt.y) / 2;
        var label = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        label.setAttribute('class', 'edge-label' + (isFlow ? '' : ' is-aux'));
        var text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        text.setAttribute('class', 'edge-label-text');
        text.setAttribute('text-anchor', 'middle');
        text.setAttribute('dominant-baseline', 'middle');
        text.setAttribute('x', String(midX));
        text.setAttribute('y', String(midY));
        text.textContent = edge.label;
        label.appendChild(text);
        g.appendChild(label);
        svg.appendChild(g);
        var bb = text.getBBox();
        var padX = 8;
        var padY = 4;
        var rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        rect.setAttribute('class', 'edge-label-bg');
        rect.setAttribute('x', String(bb.x - padX));
        rect.setAttribute('y', String(bb.y - padY));
        rect.setAttribute('width', String(bb.width + padX * 2));
        rect.setAttribute('height', String(bb.height + padY * 2));
        rect.setAttribute('rx', '999');
        rect.setAttribute('ry', '999');
        label.insertBefore(rect, text);
      } else {
        svg.appendChild(g);
      }
    });
  }

  function relatedIds(nodeId) {
    var set = {};
    set[nodeId] = true;
    var edges = edgeIndex.byNode[nodeId] || [];
    edges.forEach(function (e) {
      set[e.from] = true;
      set[e.to] = true;
    });
    return set;
  }

  function updateHighlight() {
    var focus = state.hoverId || state.selectedId;
    var related = focus ? relatedIds(focus) : null;
    Array.prototype.forEach.call(els.zonesRoot.querySelectorAll('.card'), function (card) {
      var id = card.getAttribute('data-node-id');
      card.classList.toggle('is-selected', id === state.selectedId);
      card.classList.toggle('is-related', !!(related && related[id] && id !== state.selectedId && id !== state.hoverId));
      card.classList.toggle('is-dim', !!(related && !related[id]));
    });
    Array.prototype.forEach.call(els.edgeLayer.querySelectorAll('.edge-group'), function (g) {
      var from = g.getAttribute('data-from');
      var to = g.getAttribute('data-to');
      var kind = g.getAttribute('data-kind') || 'relate';
      var isFlow = kind === 'flow';
      var hot = !!(related && related[from] && related[to] && (from === focus || to === focus));
      var dim = !!(related && !hot);
      var pathEl = g.querySelector('.edge-path');
      var label = g.querySelector('.edge-label');
      if (pathEl) {
        pathEl.classList.toggle('is-hot', hot);
        pathEl.classList.toggle('is-dim', dim);
        if (hot) pathEl.setAttribute('marker-end', 'url(#arrow-hot)');
        else pathEl.setAttribute('marker-end', isFlow ? 'url(#arrow-flow)' : 'url(#arrow-aux)');
      }
      if (label) {
        label.classList.toggle('is-hot', hot);
        label.classList.toggle('is-dim', dim && isFlow);
        if (!isFlow) {
          label.classList.toggle('is-aux', !hot);
          if (hot) label.classList.remove('is-aux');
        }
      }
    });
  }

  function selectNode(nodeId, openDrawer) {
    state.selectedId = nodeId;
    updateHighlight();
    if (openDrawer) openInspector(nodeId);
  }

  function openInspector(nodeId, focusNoteInput) {
    var node = nodeMap[nodeId];
    if (!node) return;
    var detail = node.detail || {};
    var rev = getNodeReview(nodeId) || {};
    var curStatus = rev.status || '';
    var curNotes = Array.isArray(rev.notes) ? rev.notes : [];

    els.drawerKicker.textContent = detail.kicker || ((node.badge || '') + ' · ' + (node.kind || ''));
    els.drawerTitle.textContent = node.title || nodeId;

    var html = '<div class="drawer-review">';
    html += '<div class="drawer-review-head"><span class="drawer-review-label">评审决策与批注</span></div>';
    html += '<div class="drawer-review-chips">';
    html += '<button type="button" class="status-chip" data-status="adopt" aria-pressed="' + (curStatus === 'adopt' ? 'true' : 'false') + '">采纳 / 认可</button>';
    html += '<button type="button" class="status-chip" data-status="question" aria-pressed="' + (curStatus === 'question' ? 'true' : 'false') + '">存疑 / 待改</button>';
    html += '<button type="button" class="status-chip" data-status="reject" aria-pressed="' + (curStatus === 'reject' ? 'true' : 'false') + '">弃用 / 忽略</button>';
    html += '</div>';
    if (curNotes.length) {
      html += '<div class="drawer-notes-list">';
      curNotes.forEach(function (n) {
        html += '<div class="drawer-note-item"><span class="drawer-note-text">' + esc(n.text) + '</span>';
        html += '<button type="button" class="drawer-note-del" data-del-note="' + esc(n.id) + '" aria-label="删除批注">删除</button></div>';
      });
      html += '</div>';
    }
    html += '<div class="drawer-note-form">';
    html += '<textarea class="drawer-note-input" id="drawer-note-input" placeholder="记录对该卡片的具体意见、修改建议或疑问…"></textarea>';
    html += '<div class="drawer-note-actions"><span class="drawer-note-hint">⌘/Ctrl + Enter 提交</span>';
    html += '<button type="button" class="action-btn is-accent" id="drawer-note-submit">添加批注</button></div>';
    html += '</div></div>';

    if (node.summary) html += '<p>' + esc(node.summary) + '</p>';
    (detail.paragraphs || []).forEach(function (p) { html += '<p>' + esc(p) + '</p>'; });

    if (detail.kv && detail.kv.length) {
      html += '<h4>关键字段</h4><div class="drawer-kv">';
      detail.kv.forEach(function (row) {
        html += '<div class="drawer-kv-row"><span>' + esc(row.label) + '</span><div>' + esc(row.value) + '</div></div>';
      });
      html += '</div>';
    }

    if (detail.sections && detail.sections.length) {
      detail.sections.forEach(function (sec) {
        html += '<h4>' + esc(sec.heading) + '</h4>';
        (sec.paragraphs || []).forEach(function (p) { html += '<p>' + esc(p) + '</p>'; });
        if (sec.items && sec.items.length) {
          html += '<ul class="card-bullets">';
          sec.items.forEach(function (it) { html += '<li>' + esc(it) + '</li>'; });
          html += '</ul>';
        }
      });
    }

    if (node.bullets && node.bullets.length && node.kind !== 'metrics') {
      html += '<h4>要点</h4><ul class="card-bullets">';
      node.bullets.forEach(function (b) { html += '<li>' + esc(b) + '</li>'; });
      html += '</ul>';
    }

    if (node.table) {
      html += '<h4>对比表</h4>' + renderTable(node.table, 'card-table-wrap', 'card-table');
    }

    if (node.kind === 'code' && node.code) {
      html += '<h4>片段</h4><div class="drawer-code-wrap">';
      html += '<pre class="drawer-code" id="code-' + esc(nodeId) + '-main">' + esc(node.code) + '</pre>';
      html += '<button type="button" class="copy-btn" data-copy="code-' + esc(nodeId) + '-main">复制</button></div>';
    }

    if (node.kind === 'embed' && node.embed && node.embed.html) {
      html += '<h4>原型交互预览</h4><div class="doc-embed">';
      html += '<iframe sandbox="allow-scripts allow-forms" srcdoc="' + esc(node.embed.html) + '" title="' + esc(node.title) + '"></iframe>';
      if (node.embed.caption) html += '<div class="cap">' + esc(node.embed.caption) + '</div>';
      html += '</div>';
    }

    if (detail.codeBlocks && detail.codeBlocks.length) {
      html += '<h4>详细片段 / 链接</h4>';
      detail.codeBlocks.forEach(function (block, idx) {
        var codeId = 'code-' + nodeId + '-' + idx;
        html += '<div class="drawer-code-wrap">';
        if (block.label) html += '<div style="font-size:11px;color:var(--muted);margin-bottom:6px">' + esc(block.label) + '</div>';
        html += '<pre class="drawer-code" id="' + esc(codeId) + '">' + esc(block.code) + '</pre>';
        html += '<button type="button" class="copy-btn" data-copy="' + esc(codeId) + '">复制</button>';
        html += '</div>';
      });
    }

    if (node.image && node.image.src && !node.image.missing) {
      html += '<h4>配图</h4><div class="doc-image"><img src="' + esc(node.image.src) + '" alt="' + esc(node.image.alt || '') + '">';
      if (node.image.caption) html += '<div class="cap">' + esc(node.image.caption) + '</div>';
      html += '</div>';
    }

    if (detail.files && detail.files.length) {
      html += '<h4>关联资料 / 文件</h4><ul class="file-list">';
      detail.files.forEach(function (f) { html += '<li>' + esc(f) + '</li>'; });
      html += '</ul>';
    }

    if (detail.notes && detail.notes.length) {
      html += '<h4>备注</h4><ul class="card-bullets">';
      detail.notes.forEach(function (n) { html += '<li>' + esc(n) + '</li>'; });
      html += '</ul>';
    }

    var upstream = edgeIndex.in[nodeId] || [];
    var downstream = edgeIndex.out[nodeId] || [];
    if (upstream.length) {
      html += '<h4>上游来源</h4><div class="hop-list">';
      upstream.forEach(function (e) {
        var n = nodeMap[e.from];
        html += '<button type="button" class="hop-chip" data-hop="' + esc(e.from) + '">' + esc((n && n.title) || e.from) + (e.label ? ' · ' + esc(e.label) : '') + '</button>';
      });
      html += '</div>';
    }
    if (downstream.length) {
      html += '<h4>下游影响</h4><div class="hop-list">';
      downstream.forEach(function (e) {
        var n = nodeMap[e.to];
        html += '<button type="button" class="hop-chip" data-hop="' + esc(e.to) + '">' + esc((n && n.title) || e.to) + (e.label ? ' · ' + esc(e.label) : '') + '</button>';
      });
      html += '</div>';
    }

    els.drawerBody.innerHTML = html;
    els.drawer.classList.add('is-open');
    els.drawer.setAttribute('aria-hidden', 'false');

    Array.prototype.forEach.call(els.drawerBody.querySelectorAll('[data-status]'), function (btn) {
      btn.addEventListener('click', function () {
        setNodeStatus(nodeId, btn.getAttribute('data-status'));
      });
    });

    Array.prototype.forEach.call(els.drawerBody.querySelectorAll('[data-del-note]'), function (btn) {
      btn.addEventListener('click', function () {
        deleteNodeNote(nodeId, btn.getAttribute('data-del-note'));
      });
    });

    var noteInput = document.getElementById('drawer-note-input');
    var noteSubmit = document.getElementById('drawer-note-submit');
    function submitNote() {
      if (!noteInput) return;
      if (addNodeNote(nodeId, noteInput.value)) {
        showToast('已添加批注');
      }
    }
    if (noteSubmit) noteSubmit.addEventListener('click', submitNote);
    if (noteInput) {
      noteInput.addEventListener('keydown', function (ev) {
        if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
          ev.preventDefault();
          submitNote();
        }
      });
      if (focusNoteInput) noteInput.focus();
    }

    Array.prototype.forEach.call(els.drawerBody.querySelectorAll('.copy-btn'), function (btn) {
      btn.addEventListener('click', function () {
        var pre = document.getElementById(btn.getAttribute('data-copy'));
        if (!pre) return;
        copyText(pre.textContent || '', function () {
          btn.textContent = '已复制';
          setTimeout(function () { btn.textContent = '复制'; }, 1200);
        });
      });
    });
    Array.prototype.forEach.call(els.drawerBody.querySelectorAll('[data-hop]'), function (btn) {
      btn.addEventListener('click', function () {
        var id = btn.getAttribute('data-hop');
        setView('canvas');
        focusNode(id, { avoidDrawer: true });
        openInspector(id);
      });
    });
  }

  function closeDrawer() {
    els.drawer.classList.remove('is-open');
    els.drawer.setAttribute('aria-hidden', 'true');
  }

  function startTour(fromNodeId) {
    if (!state.orderedNodeIds.length) return;
    setView('canvas');
    state.tourActive = true;
    var idx = fromNodeId ? state.orderedNodeIds.indexOf(fromNodeId) : 0;
    state.tourIndex = idx >= 0 ? idx : 0;
    els.tourBar.hidden = false;
    goTourIndex(state.tourIndex);
  }

  function stopTour() {
    state.tourActive = false;
    els.tourBar.hidden = true;
    closeDrawer();
  }

  function syncTourBar() {
    if (!state.tourActive || !state.orderedNodeIds.length) return;
    var nodeId = state.orderedNodeIds[state.tourIndex];
    var node = nodeMap[nodeId];
    var zone = node ? zoneMap[node.zone] : null;
    els.tourZone.textContent = zone ? zone.title : '';
    els.tourTitle.textContent = node ? node.title : nodeId;
    els.tourPage.textContent = (state.tourIndex + 1) + ' / ' + state.orderedNodeIds.length;
    var rev = getNodeReview(nodeId) || {};
    Array.prototype.forEach.call(els.tourBar.querySelectorAll('[data-tour-status]'), function (btn) {
      btn.setAttribute('aria-pressed', rev.status === btn.getAttribute('data-tour-status') ? 'true' : 'false');
    });
  }

  function goTourIndex(nextIdx) {
    var total = state.orderedNodeIds.length;
    if (!total) return;
    state.tourIndex = (nextIdx + total) % total;
    var nodeId = state.orderedNodeIds[state.tourIndex];
    focusNode(nodeId, { avoidDrawer: true, scale: 0.95 });
    openInspector(nodeId);
    syncTourBar();
  }

  function renderDoc() {
    var s = SPEC.summary || {};
    var meta = SPEC.meta || {};
    var html = '<div class="doc-inner">';
    html += '<div class="doc-hero">';
    html += '<div class="doc-eyebrow">' + esc(meta.eyebrow || 'CANVAS REPORT') + '</div>';
    html += '<h1>' + esc(s.headline || meta.title) + '</h1>';
    html += '<p class="doc-lead">' + esc(s.lead || '') + '</p>';
    if (s.oneLiner) html += '<div class="doc-callout"><strong>一句话总结：</strong>' + esc(s.oneLiner) + '</div>';
    html += '<div class="doc-pills">';
    (meta.tags || []).forEach(function (t) {
      html += '<span class="badge green">' + esc(t) + '</span>';
    });
    if (meta.branch) html += '<span class="badge">' + esc(meta.branch) + '</span>';
    html += '</div></div>';

    sortedZonesList().forEach(function (zone) {
      html += '<section class="doc-section" id="doc-' + esc(zone.id) + '">';
      html += '<div class="doc-section-head"><div><h2>' + esc(zone.title) + '</h2>';
      if (zone.subtitle) html += '<p>' + esc(zone.subtitle) + '</p>';
      html += '</div>';
      html += '<button type="button" class="doc-locate" data-focus-zone="' + esc(zone.id) + '">在画布中定位</button>';
      html += '</div>';

      var nodes = (SPEC.nodes || []).filter(function (n) { return n.zone === zone.id; })
        .sort(function (a, b) { return ((a.layout && a.layout.order) || 0) - ((b.layout && b.layout.order) || 0); });

      nodes.forEach(function (node) {
        var rev = getNodeReview(node.id);
        html += '<article class="doc-card" id="doc-node-' + esc(node.id) + '">';
        html += '<div class="doc-card-head"><div class="doc-card-badges"><span class="badge ' + toneClass(node.tone) + '">' + esc(node.badge || '') + '</span>';
        if (rev && rev.status && STATUS_SHORT[rev.status]) {
          html += '<span class="badge ' + STATUS_TONE[rev.status] + '">' + esc(STATUS_SHORT[rev.status]) + '</span>';
        }
        html += '</div>';
        html += '<button type="button" class="doc-locate" data-focus-node="' + esc(node.id) + '">在画布中定位</button></div>';
        html += '<h3>' + esc(node.title) + '</h3>';
        if (node.summary) html += '<p>' + esc(node.summary) + '</p>';
        if (node.metrics && node.metrics.length) {
          html += '<div class="doc-metrics">';
          node.metrics.forEach(function (m) {
            html += '<div class="doc-metric"><strong>' + esc(m.value) + '</strong><span>' + esc(m.label) + '</span></div>';
          });
          html += '</div>';
        }
        if (node.table) html += renderTable(node.table, 'doc-table-wrap', 'doc-table');
        if (node.bullets && node.bullets.length) {
          html += '<ul>';
          node.bullets.forEach(function (b) { html += '<li>' + esc(b) + '</li>'; });
          html += '</ul>';
        }
        if (node.kind === 'code' && node.code) {
          html += '<pre class="doc-code">' + esc(node.code) + '</pre>';
        }
        if (node.kind === 'embed' && node.embed && node.embed.html) {
          html += '<div class="doc-embed"><iframe sandbox="allow-scripts allow-forms" srcdoc="' + esc(node.embed.html) + '" title="' + esc(node.title) + '"></iframe>';
          if (node.embed.caption) html += '<div class="cap">' + esc(node.embed.caption) + '</div>';
          html += '</div>';
        }
        if (node.image && node.image.src && !node.image.missing) {
          html += '<div class="doc-image"><img src="' + esc(node.image.src) + '" alt="' + esc(node.image.alt || node.title || '') + '">';
          if (node.image.caption) html += '<div class="cap">' + esc(node.image.caption) + '</div>';
          html += '</div>';
        } else if (node.image && node.image.missing) {
          html += '<p class="muted">' + esc(node.image.placeholder || '缺图') + '</p>';
        }
        var detail = node.detail || {};
        (detail.paragraphs || []).forEach(function (p) { html += '<p>' + esc(p) + '</p>'; });
        if (detail.sections) {
          detail.sections.forEach(function (sec) {
            html += '<h4 style="margin:14px 0 6px;font-size:13px">' + esc(sec.heading) + '</h4>';
            (sec.paragraphs || []).forEach(function (p) { html += '<p>' + esc(p) + '</p>'; });
          });
        }
        if (detail.codeBlocks) {
          detail.codeBlocks.forEach(function (block) {
            html += '<pre class="doc-code">' + esc((block.label ? ('// ' + block.label + String.fromCharCode(10)) : '') + (block.code || '')) + '</pre>';
          });
        }
        if (detail.files && detail.files.length) {
          html += '<ul class="file-list">';
          detail.files.forEach(function (f) { html += '<li>' + esc(f) + '</li>'; });
          html += '</ul>';
        }
        if (rev && Array.isArray(rev.notes) && rev.notes.length) {
          html += '<div class="doc-notes"><strong>评审批注</strong>';
          rev.notes.forEach(function (n) {
            html += '<div>· ' + esc(n.text) + '</div>';
          });
          html += '</div>';
        }
        html += '</article>';
      });
      html += '</section>';
    });

    html += '</div>';
    els.docView.innerHTML = html;

    Array.prototype.forEach.call(els.docView.querySelectorAll('[data-focus-zone]'), function (btn) {
      btn.addEventListener('click', function () {
        setView('canvas');
        focusZone(btn.getAttribute('data-focus-zone'));
      });
    });
    Array.prototype.forEach.call(els.docView.querySelectorAll('[data-focus-node]'), function (btn) {
      btn.addEventListener('click', function () {
        setView('canvas');
        focusNode(btn.getAttribute('data-focus-node'), { avoidDrawer: true });
        openInspector(btn.getAttribute('data-focus-node'));
      });
    });
  }

  function setView(view) {
    state.view = view;
    document.body.setAttribute('data-view', view);
    els.btnCanvas.classList.toggle('is-active', view === 'canvas');
    els.btnDoc.classList.toggle('is-active', view === 'doc');
    els.btnCanvas.setAttribute('aria-selected', view === 'canvas' ? 'true' : 'false');
    els.btnDoc.setAttribute('aria-selected', view === 'doc' ? 'true' : 'false');
    els.canvasView.hidden = view !== 'canvas';
    els.docView.hidden = view !== 'doc';
    if (view === 'doc') {
      if (state.tourActive) stopTour();
      els.helpPopover.hidden = true;
      els.btnHelp.setAttribute('aria-expanded', 'false');
    } else if (view === 'canvas') {
      layoutZones();
    }
  }

  function drawMinimap() {
    if (isMobile()) {
      els.minimap.hidden = true;
      return;
    }
    els.minimap.hidden = false;
    var canvas = els.minimapCanvas;
    var ctx = canvas.getContext('2d');
    var dpr = window.devicePixelRatio || 1;
    var cssW = 160;
    var cssH = 100;
    canvas.width = cssW * dpr;
    canvas.height = cssH * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.fillStyle = '#f7f7f8';
    ctx.fillRect(0, 0, cssW, cssH);

    var b = state.layout.bounds;
    var pad = 8;
    var sx = (cssW - pad * 2) / Math.max(b.w, 1);
    var sy = (cssH - pad * 2) / Math.max(b.h, 1);
    var s = Math.min(sx, sy);
    var ox = pad + (cssW - pad * 2 - b.w * s) / 2;
    var oy = pad + (cssH - pad * 2 - b.h * s) / 2;

    var toneColor = { green: '#10a37f', blue: '#175cd3', amber: '#b54708', red: '#d92d20', neutral: '#c8c8ce' };
    (SPEC.zones || []).forEach(function (zone) {
      var z = state.layout.zones[zone.id];
      if (!z) return;
      ctx.fillStyle = toneColor[zone.tone] || toneColor.neutral;
      ctx.globalAlpha = 0.25;
      ctx.fillRect(ox + z.x * s, oy + z.y * s, z.w * s, z.h * s);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = toneColor[zone.tone] || '#999';
      ctx.lineWidth = 1;
      ctx.strokeRect(ox + z.x * s, oy + z.y * s, z.w * s, z.h * s);
    });

    var rect = els.viewport.getBoundingClientRect();
    var vx = (-state.tx) / state.scale;
    var vy = (-state.ty) / state.scale;
    var vw = rect.width / state.scale;
    var vh = rect.height / state.scale;
    ctx.strokeStyle = '#10a37f';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ox + vx * s, oy + vy * s, vw * s, vh * s);

    els.minimap._map = { ox: ox, oy: oy, s: s, b: b };
  }

  function bindCanvasInteractions() {
    els.viewport.addEventListener('wheel', function (ev) {
      if (state.view !== 'canvas') return;
      ev.preventDefault();
      var factor = ev.deltaY < 0 ? 1.08 : 1 / 1.08;
      setScaleAt(state.scale * factor, ev.clientX, ev.clientY);
    }, { passive: false });

    function shouldStartPan(target) {
      if (state.spaceDown) return true;
      if (target.closest && (target.closest('.card') || target.closest('.zone-head'))) return false;
      return true;
    }

    els.viewport.addEventListener('mousedown', function (ev) {
      if (state.view !== 'canvas' || ev.button !== 0) return;
      if (state.liveNodeId && !(ev.target.closest && ev.target.closest('.card.is-live'))) {
        setLiveNode(null);
      }
      if (!shouldStartPan(ev.target)) {
        state.selectingText = true;
        return;
      }
      state.panning = true;
      state.panMoved = false;
      state.startX = ev.clientX;
      state.startY = ev.clientY;
      state.originTx = state.tx;
      state.originTy = state.ty;
      els.viewport.classList.add('is-panning');
    });

    window.addEventListener('mousemove', function (ev) {
      if (state.draggingZone) {
        var dz = state.draggingZone;
        var nx = Math.round(dz.originX + (ev.clientX - dz.startX) / state.scale);
        var ny = Math.round(dz.originY + (ev.clientY - dz.startY) / state.scale);
        dz.el.style.left = nx + 'px';
        dz.el.style.top = ny + 'px';
        var z = state.layout.zones[dz.id];
        if (z) {
          z.x = nx;
          z.y = ny;
        }
        state.review.zonePositions[dz.id] = { x: nx, y: ny };
        recomputeBounds();
        measureNodes();
        drawEdges();
        drawMinimap();
        return;
      }
      if (!state.panning) return;
      var dx = ev.clientX - state.startX;
      var dy = ev.clientY - state.startY;
      if (Math.abs(dx) + Math.abs(dy) > 3) state.panMoved = true;
      state.tx = state.originTx + dx;
      state.ty = state.originTy + dy;
      applyTransform();
    });

    window.addEventListener('mouseup', function () {
      if (state.draggingZone) {
        state.draggingZone.el.classList.remove('is-dragging');
        state.draggingZone = null;
      }
      state.panning = false;
      state.selectingText = false;
      els.viewport.classList.remove('is-panning');
      setTimeout(function () { state.panMoved = false; }, 0);
    });

    var touchState = null;
    els.viewport.addEventListener('touchstart', function (ev) {
      if (state.view !== 'canvas' || ev.touches.length !== 1) return;
      if (ev.target.closest && ev.target.closest('.card')) return;
      var t = ev.touches[0];
      touchState = { x: t.clientX, y: t.clientY, tx: state.tx, ty: state.ty };
    }, { passive: true });
    els.viewport.addEventListener('touchmove', function (ev) {
      if (!touchState || ev.touches.length !== 1) return;
      var t = ev.touches[0];
      state.tx = touchState.tx + (t.clientX - touchState.x);
      state.ty = touchState.ty + (t.clientY - touchState.y);
      applyTransform();
    }, { passive: true });
    els.viewport.addEventListener('touchend', function () { touchState = null; });

    els.minimap.addEventListener('click', function (ev) {
      var map = els.minimap._map;
      if (!map) return;
      var rect = els.minimap.getBoundingClientRect();
      var mx = ev.clientX - rect.left;
      var my = ev.clientY - rect.top;
      var wx = (mx - map.ox) / map.s;
      var wy = (my - map.oy) / map.s;
      var vr = els.viewport.getBoundingClientRect();
      state.tx = vr.width / 2 - wx * state.scale;
      state.ty = vr.height / 2 - wy * state.scale;
      applyTransform();
    });
  }

  function syncEdgeToggle() {
    if (!els.btnEdgeToggle) return;
    if (!edgesConfigured()) {
      els.btnEdgeToggle.hidden = true;
      return;
    }
    els.btnEdgeToggle.hidden = false;
    var on = state.edgesVisible !== false;
    els.btnEdgeToggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    els.btnEdgeToggle.textContent = on ? '连线：开' : '连线：关';
  }

  function toggleNotesVisibility() {
    state.notesHidden = !state.notesHidden;
    document.body.classList.toggle('is-notes-hidden', state.notesHidden);
    els.btnToggleNotes.setAttribute('aria-pressed', state.notesHidden ? 'true' : 'false');
    els.btnToggleNotes.textContent = state.notesHidden ? '批注(隐)' : '批注';
  }

  function toggleHelpPopover(force) {
    var open = typeof force === 'boolean' ? force : els.helpPopover.hidden;
    els.helpPopover.hidden = !open;
    els.btnHelp.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function bindToolbar() {
    els.btnCanvas.addEventListener('click', function () { setView('canvas'); });
    els.btnDoc.addEventListener('click', function () { setView('doc'); closeDrawer(); });
    if (els.btnEdgeToggle) {
      els.btnEdgeToggle.addEventListener('click', function () {
        state.edgesVisible = !(state.edgesVisible !== false);
        syncEdgeToggle();
        drawEdges();
        updateHighlight();
      });
    }
    els.btnTourStart.addEventListener('click', function () {
      if (state.tourActive) stopTour();
      else startTour(state.selectedId);
    });
    els.btnCopyFeedback.addEventListener('click', function () {
      var md = buildFeedbackMarkdown();
      if (!md) {
        showToast('暂无评审决策或批注');
        return;
      }
      copyText(md, function () {
        showToast('已复制 Markdown 反馈，可直接粘贴给 AI');
      });
    });
    els.btnSaveCopy.addEventListener('click', saveOfflineCopy);

    els.btnZoomIn.addEventListener('click', function () {
      var r = els.viewport.getBoundingClientRect();
      setScaleAt(state.scale * 1.12, r.left + r.width / 2, r.top + r.height / 2);
    });
    els.btnZoomOut.addEventListener('click', function () {
      var r = els.viewport.getBoundingClientRect();
      setScaleAt(state.scale / 1.12, r.left + r.width / 2, r.top + r.height / 2);
    });
    els.zoomLabel.addEventListener('click', function () {
      var r = els.viewport.getBoundingClientRect();
      setScaleAt(1, r.left + r.width / 2, r.top + r.height / 2);
    });
    els.btnFit.addEventListener('click', fitToView);
    els.btnResetLayout.addEventListener('click', function () {
      state.review.zonePositions = {};
      layoutZones();
      fitToView();
      showToast('已重置分区布局');
    });
    els.btnToggleNotes.addEventListener('click', toggleNotesVisibility);
    els.btnHelp.addEventListener('click', function () { toggleHelpPopover(); });

    els.tourExit.addEventListener('click', stopTour);
    els.tourPrev.addEventListener('click', function () { goTourIndex(state.tourIndex - 1); });
    els.tourNext.addEventListener('click', function () { goTourIndex(state.tourIndex + 1); });
    els.tourFocusNote.addEventListener('click', function () {
      var nodeId = state.orderedNodeIds[state.tourIndex];
      if (nodeId) openInspector(nodeId, true);
    });
    Array.prototype.forEach.call(els.tourBar.querySelectorAll('[data-tour-status]'), function (btn) {
      btn.addEventListener('click', function () {
        var nodeId = state.orderedNodeIds[state.tourIndex];
        if (nodeId) setNodeStatus(nodeId, btn.getAttribute('data-tour-status'));
      });
    });

    els.drawerClose.addEventListener('click', function () {
      if (state.tourActive) stopTour();
      else closeDrawer();
    });
    els.drawerBackdrop.addEventListener('click', closeDrawer);

    window.addEventListener('keydown', function (ev) {
      var inField = !!(ev.target && /input|textarea/i.test(ev.target.tagName));
      if (ev.key === ' ' && !ev.repeat && !inField) {
        state.spaceDown = true;
        els.viewport.classList.add('is-space');
      }
      if (ev.key === 'Escape') {
        if (state.liveNodeId) {
          setLiveNode(null);
          return;
        }
        if (!els.helpPopover.hidden) {
          toggleHelpPopover(false);
          return;
        }
        if (state.tourActive) {
          stopTour();
          return;
        }
        closeDrawer();
        return;
      }
      if (inField) return;
      if (state.tourActive) {
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          goTourIndex(state.tourIndex - 1);
          return;
        }
        if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          goTourIndex(state.tourIndex + 1);
          return;
        }
      }
      if (ev.key === '+' || ev.key === '=') {
        ev.preventDefault();
        els.btnZoomIn.click();
      } else if (ev.key === '-' || ev.key === '_') {
        ev.preventDefault();
        els.btnZoomOut.click();
      } else if (ev.key === '0' || ev.key === 'f' || ev.key === 'F') {
        if (state.view === 'canvas') {
          ev.preventDefault();
          fitToView();
        }
      } else if (ev.key === 'n' || ev.key === 'N') {
        ev.preventDefault();
        toggleNotesVisibility();
      } else if (ev.key === '?') {
        if (state.view === 'canvas') {
          ev.preventDefault();
          toggleHelpPopover();
        }
      }
    });
    window.addEventListener('keyup', function (ev) {
      if (ev.key === ' ') {
        state.spaceDown = false;
        els.viewport.classList.remove('is-space');
      }
    });
  }

  function boot() {
    rebuildOrderedNodes();
    renderCards();
    renderDoc();
    syncReviewSummary();
    bindToolbar();
    syncEdgeToggle();
    bindCanvasInteractions();

    var initial = document.body.getAttribute('data-initial-view') || 'auto';
    var view = initial;
    if (view === 'auto') view = isMobile() ? 'doc' : 'canvas';
    setView(view);

    requestAnimationFrame(function () {
      layoutZones();
      if (view === 'canvas') fitToView();
    });

    window.addEventListener('resize', function () {
      if (state.view === 'canvas') layoutZones();
      drawMinimap();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();`;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv);
  } catch (err) {
    console.error(String(err.message || err));
    process.exit(1);
  }

  if (args.help || (!args.input && !args.feedback)) {
    printHelp();
    process.exit(args.help ? 0 : 1);
  }

  if (args.feedback) {
    const targetPath = path.resolve(args.feedback);
    if (!fs.existsSync(targetPath)) {
      console.error(`文件不存在: ${targetPath}`);
      process.exit(1);
    }
    try {
      const content = fs.readFileSync(targetPath, 'utf8');
      const spec = /\.json$/i.test(targetPath)
        ? JSON.parse(content)
        : extractSpecFromHtml(content);
      console.log(formatFeedbackMarkdown(spec));
      process.exit(0);
    } catch (err) {
      console.error(`读取反馈失败: ${err.message || err}`);
      process.exit(1);
    }
  }

  const inputPath = path.resolve(args.input);
  if (!fs.existsSync(inputPath)) {
    console.error(`输入文件不存在: ${inputPath}`);
    process.exit(1);
  }

  const baseDir = path.resolve(args['base-dir'] || path.dirname(inputPath));
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  } catch (err) {
    console.error(`读取/解析 spec 失败: ${err.message || err}`);
    process.exit(1);
  }

  let spec;
  try {
    spec = validateSpec(raw, { baseDir });
  } catch (err) {
    console.error(`校验失败: ${err.message || err}`);
    process.exit(1);
  }

  if (args['validate-only']) {
    console.log('✓ 校验通过');
    console.log(`  title=${spec.meta.title}`);
    console.log(`  archetype=${(spec.archetype && spec.archetype.id) || '-'} showEdges=${spec.meta.showEdges}`);
    console.log(`  zones=${spec.zones.length} nodes=${spec.nodes.length} edges=${spec.edges.length}`);
    process.exit(0);
  }

  if (args.view && !['canvas', 'doc', 'auto'].includes(args.view)) {
    console.error('--view 仅支持 auto | canvas | doc');
    process.exit(1);
  }

  const outPath = path.resolve(
    args.out || path.join(path.dirname(inputPath), `${path.basename(inputPath, path.extname(inputPath))}.html`)
  );

  const html = buildHtml(raw, { view: args.view || 'auto', baseDir });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');
  console.log(`✓ 已生成 ${outPath} (${Buffer.byteLength(html)} bytes)`);
  console.log(`  zones=${spec.zones.length} nodes=${spec.nodes.length} edges=${spec.edges.length} showEdges=${spec.meta.showEdges}`);
}

module.exports = {
  validateSpec,
  normalizeSpec,
  buildHtml,
  inlineImages,
  extractSpecFromHtml,
  formatFeedbackMarkdown,
  escapeHtml,
  embedJson,
  parseArgs,
};

if (require.main === module) {
  main();
}
