'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { spawnSync } = require('child_process');

const SKILL_DIR = path.resolve(__dirname, '..');
const SCRIPT = path.join(SKILL_DIR, 'scripts', 'render-canvas-brief.js');
const FIXTURES = path.join(SKILL_DIR, 'fixtures');
const {
  validateSpec,
  normalizeSpec,
  buildHtml,
  inlineImages,
  extractSpecFromHtml,
  formatFeedbackMarkdown,
  escapeHtml,
  embedJson,
} = require(SCRIPT);

const FIXTURE_NAMES = ['proposal', 'triage', 'comparison', 'acceptance'];

function readFixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8'));
}

function extractScripts(html) {
  const scripts = [];
  const re = /<script(?![^>]*\bsrc\b)[^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(html))) {
    if (match[1].trim()) scripts.push(match[1]);
  }
  return scripts;
}

function assertSelfContained(html) {
  assert.equal(/<script\s+[^>]*src\s*=/i.test(html), false, 'must not have script src');
  assert.equal(/\shref\s*=\s*["']https?:/i.test(html), false, 'must not have http href');
  assert.equal(/\ssrc\s*=\s*["']https?:/i.test(html), false, 'must not have http src');
  assert.match(html, /window\.REPORT_SPEC/);
  extractScripts(html).forEach((body, index) => {
    assert.doesNotThrow(() => new vm.Script(body, { filename: `inline-${index}.js` }));
  });
}

test('validateSpec + buildHtml for all 4 fixtures', () => {
  for (const name of FIXTURE_NAMES) {
    const raw = readFixture(name);
    const spec = validateSpec(raw, { baseDir: FIXTURES });
    assert.equal(spec.meta.showEdges, false);
    assert.ok(spec.zones.length >= 3);
    assert.ok(spec.nodes.length >= 5);
    const html = buildHtml(raw, { baseDir: FIXTURES, view: 'auto' });
    assert.ok(html.includes('<!DOCTYPE html>'));
    assertSelfContained(html);
    assert.match(html, /data-layout=/);
    assert.match(html, /\.span-3/);
    // Toggle element exists; client hides it unless meta.showEdges===true
    assert.match(html, /id="btn-edge-toggle"/);
    assert.match(html, /\bhidden\b/);
    assert.match(html, /id="drawer"/);
    assert.match(html, /btn-view-canvas/);
  }
});

test('default showEdges normalizes to false; explicit true enables config', () => {
  const base = readFixture('proposal');
  delete base.meta.showEdges;
  const normalized = normalizeSpec(base);
  assert.equal(normalized.meta.showEdges, false);

  const withFalse = normalizeSpec({ ...base, meta: { ...base.meta, showEdges: false } });
  assert.equal(withFalse.meta.showEdges, false);

  const withTrue = normalizeSpec({
    ...base,
    meta: { ...base.meta, showEdges: true },
    edges: base.edges && base.edges.length ? base.edges : [
      { id: 'e', from: base.nodes[0].id, to: base.nodes[1].id, kind: 'relate' },
    ],
  });
  assert.equal(withTrue.meta.showEdges, true);

  const htmlOff = buildHtml(base, { baseDir: FIXTURES });
  assert.match(htmlOff, /showEdges":false|"showEdges": false/);

  const htmlOn = buildHtml(
    { ...base, meta: { ...base.meta, showEdges: true } },
    { baseDir: FIXTURES }
  );
  const emb = JSON.parse(htmlOn.match(/window\.REPORT_SPEC\s*=\s*(\{[\s\S]*?\});/)[1]);
  assert.equal(emb.meta.showEdges, true);
  assert.match(htmlOn, /edgesConfigured|showEdges === true/);
});

test('relations[] alias normalizes into edges[]', () => {
  const raw = readFixture('triage');
  assert.ok(Array.isArray(raw.relations) && raw.relations.length);
  assert.equal(raw.edges, undefined);
  const spec = normalizeSpec(raw);
  assert.ok(Array.isArray(spec.edges));
  assert.equal(spec.relations, undefined);
  assert.equal(spec.edges.length, raw.relations.length);
  assert.equal(spec.edges[0].from, raw.relations[0].from);
  assert.equal(spec.edges[0].to, raw.relations[0].to);
});

test('flow zones set --flow-cols dynamically (not hardcoded 5)', () => {
  const raw = readFixture('comparison');
  const html = buildHtml(raw, { baseDir: FIXTURES });
  assert.match(html, /--flow-cols/);
  assert.equal(html.includes('repeat(5,'), false);
  assert.match(html, /repeat\(var\(--flow-cols/);

  // client assigns style from node count
  assert.match(html, /setProperty\('--flow-cols'/);

  const flowZone = raw.zones.find((z) => z.layout === 'flow');
  const count = raw.nodes.filter((n) => n.zone === flowZone.id).length;
  assert.ok(count >= 2 && count <= 6);
  assert.notEqual(count, 5);
});

test('XSS and </script> embedding escapes', () => {
  const evil = {
    meta: { title: 'Escape <script>alert(1)</script>', showEdges: false },
    summary: { headline: 'A & B <C>', oneLiner: 'x' },
    archetype: { id: 'proposal', label: 't' },
    zones: [{ id: 'z1', title: '01 Z', row: 1, col: 1, width: 800, layout: 'stack', tone: 'neutral' }],
    nodes: [
      {
        id: 'n1',
        zone: 'z1',
        kind: 'summary',
        title: 'Title <img src=x onerror=alert(1)>',
        summary: 'Hello & goodbye',
        bullets: ['<b>bold</b>'],
        detail: {
          paragraphs: ['</script><script>alert(1)</script>'],
          codeBlocks: [{ label: 'x', code: '</script>' }],
        },
        layout: { order: 1, span: 12 },
      },
    ],
    edges: [],
  };

  assert.equal(escapeHtml('<a>'), '&lt;a&gt;');
  const embedded = embedJson({ x: '</script>' });
  assert.equal(embedded.includes('</script>'), false);
  assert.match(embedded, /\\u003c/);

  const html = buildHtml(evil, { baseDir: FIXTURES });
  assert.match(html, /<title>Escape &lt;script&gt;alert\(1\)&lt;\/script&gt;<\/title>/);
  assert.equal(html.includes('<img src=x onerror=alert(1)>'), false);
  const specLiteral = html.match(/window\.REPORT_SPEC\s*=\s*(\{[\s\S]*?\});/)[1];
  assert.equal(/<\/script/i.test(specLiteral), false);
  assert.match(specLiteral, /\\u003c/);
  // Card titles are client-rendered via esc(); verify payload still carries raw text safely in JSON
  const emb = JSON.parse(specLiteral);
  assert.match(emb.nodes[0].title, /<img src=x onerror=alert\(1\)>/);
  assertSelfContained(html);
});

test('inlineImages converts local png/svg to data URI', () => {
  const raw = {
    meta: { title: 'img', showEdges: false },
    zones: [{ id: 'z', title: 'Z', row: 1, col: 1, width: 600, layout: 'stack' }],
    nodes: [
      {
        id: 'png',
        zone: 'z',
        title: 'PNG',
        kind: 'image',
        image: { src: 'assets/dot.png', alt: 'dot' },
        layout: { order: 1, span: 12 },
      },
      {
        id: 'svg',
        zone: 'z',
        title: 'SVG',
        kind: 'image',
        image: { src: 'assets/mark.svg', caption: 'mark' },
        layout: { order: 2, span: 12 },
      },
    ],
    edges: [],
  };
  const validated = validateSpec(raw, { baseDir: FIXTURES });
  const inlined = inlineImages(validated, FIXTURES);
  assert.match(inlined.nodes[0].image.src, /^data:image\/png;base64,/);
  assert.match(inlined.nodes[1].image.src, /^data:image\/svg\+xml;base64,/);

  const html = buildHtml(raw, { baseDir: FIXTURES });
  assert.match(html, /data:image\/png;base64,/);
  assert.match(html, /data:image\/svg\+xml;base64,/);
  assert.equal(/\ssrc\s*=\s*["']https?:/i.test(html), false);
});

test('CLI --validate-only exit codes', () => {
  const ok = spawnSync(process.execPath, [SCRIPT, '--input', path.join(FIXTURES, 'proposal.json'), '--validate-only'], {
    encoding: 'utf8',
  });
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  assert.match(ok.stdout, /校验通过/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-brief-bad-'));
  const badPath = path.join(tmp, 'bad.json');
  fs.writeFileSync(badPath, JSON.stringify({ meta: { title: 'x' }, zones: [], nodes: [] }), 'utf8');
  const bad = spawnSync(process.execPath, [SCRIPT, '--input', badPath, '--validate-only'], {
    encoding: 'utf8',
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr || bad.stdout, /校验失败|缺少 zones/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('CLI renders default out path next to input', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-brief-out-'));
  const input = path.join(tmp, 'sample.json');
  fs.writeFileSync(input, JSON.stringify(readFixture('comparison')), 'utf8');
  const run = spawnSync(process.execPath, [SCRIPT, '--input', input], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const out = path.join(tmp, 'sample.html');
  assert.equal(fs.existsSync(out), true);
  assertSelfContained(fs.readFileSync(out, 'utf8'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('review normalization, HTML extraction, and --feedback CLI', () => {
  const base = readFixture('comparison');
  const firstNode = base.nodes[0];
  const secondNode = base.nodes[1];
  const firstZone = base.zones[0];

  const withReview = {
    ...base,
    review: {
      nodes: {
        [firstNode.id]: {
          status: 'adopt',
          notes: [{ id: 'n1', text: '优先推进该方案' }],
        },
        [secondNode.id]: {
          status: 'question',
          notes: [{ id: 'n2', text: '补充回滚耗时数据' }],
        },
        'non-existent': { status: 'reject', notes: [{ id: 'n3', text: 'ignored' }] },
      },
      zonePositions: {
        [firstZone.id]: { x: 120, y: 60 },
        'missing-zone': { x: 1, y: 2 },
      },
    },
  };

  const html = buildHtml(withReview, { baseDir: FIXTURES });
  assertSelfContained(html);
  assert.match(html, /id="report-spec-script"/);
  assert.match(html, /id="btn-tour-start"/);
  assert.match(html, /id="btn-copy-feedback"/);
  assert.match(html, /id="btn-save-copy"/);
  assert.match(html, /id="tour-bar"/);

  const extracted = extractSpecFromHtml(html);
  assert.equal(extracted.review.nodes[firstNode.id].status, 'adopt');
  assert.equal(extracted.review.nodes['non-existent'], undefined);
  assert.deepEqual(extracted.review.zonePositions[firstZone.id], { x: 120, y: 60 });
  assert.equal(extracted.review.zonePositions['missing-zone'], undefined);

  const md = formatFeedbackMarkdown(extracted);
  assert.match(md, /采纳 1 · 待改 1 · 弃用 0 · 批注 2/);
  assert.match(md, /优先推进该方案/);
  assert.match(md, /补充回滚耗时数据/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-brief-fb-'));
  const htmlPath = path.join(tmp, 'reviewed.html');
  fs.writeFileSync(htmlPath, html, 'utf8');
  const run = spawnSync(process.execPath, [SCRIPT, '--feedback', htmlPath], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  assert.match(run.stdout, /简报评审反馈/);
  assert.match(run.stdout, /优先推进该方案/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('embed kind inlines local prototype HTML safely', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canvas-brief-embed-'));
  fs.writeFileSync(path.join(tmp, 'proto.html'), '<!doctype html><html><body><button>Try</button></body></html>', 'utf8');

  const raw = {
    meta: { title: 'embed test', showEdges: false },
    zones: [{ id: 'z1', title: '01 原型', row: 1, col: 1, width: 900, layout: 'stack' }],
    nodes: [
      {
        id: 'p1',
        zone: 'z1',
        kind: 'embed',
        title: '交互原型 A',
        embed: { src: 'proto.html', width: 480, height: 320, caption: '测试原型' },
        layout: { order: 1, span: 12 },
      },
    ],
    edges: [],
  };

  const html = buildHtml(raw, { baseDir: tmp });
  assertSelfContained(html);
  const extracted = extractSpecFromHtml(html);
  assert.match(extracted.nodes[0].embed.html, /<button>Try<\/button>/);
  assert.equal(extracted.nodes[0].embed.inlined, true);

  assert.throws(() => {
    validateSpec(
      {
        ...raw,
        nodes: [{ ...raw.nodes[0], embed: { src: '../outside.html' } }],
      },
      { baseDir: tmp }
    );
  }, /越界/);

  fs.rmSync(tmp, { recursive: true, force: true });
});
