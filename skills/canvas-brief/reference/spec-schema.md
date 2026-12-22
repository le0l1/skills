# canvas-brief JSON 契约

单文件交互简报的输入规范。渲染器：`scripts/render-canvas-brief.js`。

## 1. 顶层结构

```json
{
  "meta": {},
  "summary": {},
  "archetype": {},
  "zones": [],
  "nodes": [],
  "edges": [],
  "relations": [],
  "review": {}
}
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `meta` | 是 | 标题、视图、是否画连线等 |
| `summary` | 建议 | 文档视图英雄区文案 |
| `archetype` | 建议 | `proposal` / `triage` / `comparison` / `acceptance` |
| `zones[]` | 是 | 分区（行/列/宽度/layout） |
| `nodes[]` | 是 | 卡片 |
| `edges[]` | 否 | 关联边；缺省视为 `[]` |
| `relations[]` | 否 | `edges` 别名，归一化时合并进 `edges` 后删除 |
| `review` | 否 | 评审状态、批注与手动分区位置（离线保存副本自动回写，缺省为空） |

### `meta`

| 字段 | 说明 |
|------|------|
| `title` | 必填，HTML 标题 |
| `subtitle` / `eyebrow` | 工具栏与文档头 |
| `showEdges` | **缺省 `false`**；仅显式 `true` 时渲染 SVG 连线并显示「连线：开/关」 |
| `defaultView` | `auto` \| `canvas` \| `doc` |
| `tags` / `branch` / `generatedAt` | 可选元信息 |

### `summary`

- `headline` / `lead` / `oneLiner` / `principles[]`

### `archetype`

- `id`：`proposal` \| `triage` \| `comparison` \| `acceptance`
- `label` / `layout`

## 2. `zones[]`

| 字段 | 说明 |
|------|------|
| `id` | 唯一 |
| `title` / `subtitle` | 分区标题 |
| `row` / `col` | 画布行列（同行按 `col` 从左到右） |
| `width` | 像素宽度 |
| `layout` | `grid` \| `flow` \| `stack` |
| `tone` | `green` \| `blue` \| `amber` \| `red` \| `neutral` |

- `grid`：12 列网格，子卡用 `layout.span`
- `flow`：按该区节点数设置 `--flow-cols`（2~6 步友好）；无 SVG 时用淡 `→` 提示顺序
- `stack`：单列堆叠

## 3. `nodes[]`

| 字段 | 说明 |
|------|------|
| `id` / `zone` / `title` | 必填 |
| `kind` | 见下表 |
| `tone` / `badge` / `summary` | 正面展示 |
| `bullets[]` | 正面短列表 |
| `metrics[]` | `{ label, value, hint? }`，`kind=metrics` |
| `table` | `{ columns, rows }`，`kind=matrix` |
| `code` | 字符串，`kind=code` |
| `image` | `{ src, caption?, alt? }` |
| `embed` | `{ html?, src?, width?, height?, caption? }`，`kind=embed` 可交互 HTML 原型预览 |
| `layout` | `{ order, span }`，`span` 为 `12\|6\|4\|3\|auto` |
| `detail` | 抽屉与文档展开内容 |

### `kind`

`summary`（核心结论） · `metrics`（关键指标） · `step`（流程/时间线步骤） · `matrix`（对比/规则矩阵） · `checklist`（清单/走查项） · `decision`（决策/取舍） · `pain`（痛点/问题） · `files`（关联资料/交付件） · `test`（验证/测试结论） · `code`（代码/配置片段） · `image`（截图/视觉稿） · `embed`（可交互 HTML 原型）

### `detail` 常用字段

- `kicker` / `paragraphs[]` / `kv[]` / `sections[]` / `codeBlocks[]` / `files[]` / `notes[]`

### 图片 `image.src`

- `data:` / `http(s)://`：原样保留（交付物仍建议内嵌，避免外链）
- 本地相对路径：渲染期按 `--base-dir`（默认 JSON 目录）读入并转为 `data:<mime>;base64,...`
- 支持：`.png` `.jpg` `.jpeg` `.webp` `.svg`（及 `.gif`）
- 校验失败：`--validate-only` / 渲染前抛错

### 内嵌原型 `embed`（`kind: "embed"`）

- 可直接提供 `embed.html` 字符串，或提供相对路径 `embed.src`（`.html` / `.htm`），渲染期按 `--base-dir` 自动读入并内联为 `iframe srcdoc`（沙盒属性 `allow-scripts allow-forms`）。
- 画布默认态下作为静态缩略预览（不抢滚轮和拖拽）；双击卡片进入交互态，按 `Esc` 退出。

### `review`（评审与布局回存）

```json
{
  "nodes": {
    "n1": {
      "status": "adopt",
      "notes": [{ "id": "note-1", "text": "建议保留此方案", "updatedAt": "2026-12-22T00:00:00.000Z" }]
    }
  },
  "zonePositions": {
    "z1": { "x": 40, "y": 24 }
  }
}
```

- `status`：`adopt`（采纳 / 认可）\| `question`（存疑 / 待改）\| `reject`（弃用 / 忽略）
- 用户点击「保存副本」后自动写回 HTML 内嵌 JSON，可用 `node scripts/render-canvas-brief.js --feedback <brief.html>` 提取为 Markdown。

## 4. `edges[]` / `relations[]`

```json
{ "id": "e1", "from": "n-a", "to": "n-b", "label": "因果", "kind": "flow|support|relate|verify" }
```

`relations` 可用 `source/target` 或 `from/to`。归一化后只保留 `edges`。

- `showEdges !== true`：**不画线**，仍用于关联高亮与抽屉上下游
- `showEdges === true`：画 SVG；工具栏可临时关闭显示

## 5. 四类骨架排布参考（宽约 1900~2200）

### proposal（方案与流程讲解）

1. Row1：背景结论（~1040）∥ 演进对比（~1032）
2. Row2：核心流程 flow（全宽 ~2120）
3. Row3：边界/交付件/验证 四列（全宽）

### triage（复盘与诊断）

1. Row1：结论与证据 ∥ 根因/排除/缺口
2. Row2：排查时间线 flow（3~5 步）
3. Row3：落点 / 改进措施 / 示意截图

### comparison（多方案比选）

1. Row1：推荐结论 + 评估指标
2. Row2：方案并排（支持 `embed` 交互原型）+ 对比矩阵
3. Row3：前提边界 ∥ 落地路径 flow

### acceptance（走查与验收）

1. Row1：总判定 + KPI
2. Row2：通过 / 待确认 / 受阻
3. Row3：检查明细+截图 ∥ 方法与限制

## 6. 信息分层（克制规范）

| 层级 | 放什么 | 上限建议 |
|------|--------|----------|
| 卡片正面 | 标题、1 句 summary、≤4 条短 bullet / 紧凑 metrics / 短语矩阵 | 避免长段落 |
| `detail` | 完整说明、代码、路径、分段、备注 | 抽屉可读即可 |
| 连线 | 默认关闭 | 仅强拓扑打开 |

**为何默认 `showEdges: false`：** 方案讲解与验收阅读以分区扫描为主；满屏贝塞尔线会干扰。需要上下游时用悬浮/选中关联高亮与抽屉跳转即可。
