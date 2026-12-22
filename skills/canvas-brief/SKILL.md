---
name: canvas-brief
description: 将方案提案、设计比选、问题复盘、走查验收或调研汇报交付为单文件交互式 HTML（分区白板画布 + 文档阅读视图 + 详情与评审抽屉 + 逐张巡检）。适用于设计评审、产品方案、技术决策、复盘与验收类交付物；普通短问答与常规单点修改不触发。
---

# canvas-brief · 通用交互式画布简报

把结构化结论做成**单文件、可离线打开**的交互评审简报：横屏分区白板（DOM 卡片 + 可选内嵌可交互 HTML 原型）+ 文档阅读视图 + 右侧详情与评审抽屉 + 逐张巡检 + 评审反馈闭环。默认**不画连线**，靠分区、流程步进提示与关联高亮表达结构。

## 适用 / 不适用

**适用**

- 方案提案与流程讲解（`proposal`）：产品改版方案、设计理念与交互流程、业务流程、技术架构
- 问题复盘与根因诊断（`triage`）：体验诊断、转化流失复盘、项目复盘、线上故障排障
- 多方案对比与设计比选（`comparison`）：交互原型并排试用、视觉/布局方案比选、产品/技术选型
- 走查、验收与调研汇总（`acceptance`）：设计走查、用户调研结论、发布验收、实验评估

**不适用**

- 一两句话就能答完的短问答
- 与「对外交付一份可读/可评审简报」无关的零散修改
- 需要替代上游数据采集或专业分析工具的场景（本 Skill 只负责结构化展示与评审闭环）

## 四类骨架怎么选

| 骨架 | 什么时候用 | Fixture |
|------|------------|---------|
| `proposal` | 讲清背景痛点、核心流程、取舍边界与验证计划 | `fixtures/proposal.json` |
| `triage` | 结论+证据等级、排查时间线、根因/排除项、改进动作 | `fixtures/triage.json` |
| `comparison` | 推荐结论、多方案并排（可嵌交互原型）、对比矩阵、落地路径 | `fixtures/comparison.json` |
| `acceptance` | 总判定与 KPI、通过/待确认/受阻分组、检查明细与限制 | `fixtures/acceptance.json` |

契约细节见 `reference/spec-schema.md`。

## 设计与内容底线

1. **横屏比例**：目标画布宽约 `1900~2200px`，1440×900 桌面 `fit` 约 `50%~72%`；避免细长竖条把缩放压到 35%。
2. **默认无连线**：`meta.showEdges` 缺省/`false`；`edges`/`relations` 仍可用于关联高亮与抽屉跳转。仅强拓扑场景显式 `showEdges: true`（此时工具栏有「连线：开/关」）。
3. **正面精简、抽屉承接**：卡片正面 1 句 summary + 少量短 bullet（或紧凑原型预览）；完整说明、截图、长表、片段与参考资料放 `detail`。
4. **证据诚实**：区分「已验证 / 推断 / 未验证」；不把取舍写成缺陷；不堆砌无意义图表。
5. **视觉克制**：白底、`#f7f7f8` 点阵、`#10a37f`、1px `#e6e6e9`；无渐变、无 CDN、无外链字体，单文件完全离线可用。

## 标准执行步骤

1. **选骨架**：复制最接近的 `fixtures/*.json`，改写成当前任务内容（不要编造敏感 PII）；做设计或交互比选时，可在卡片中使用 `kind: "embed"` 内嵌可交互 HTML 原型。
2. **校验**（从本 Skill 所在目录解析脚本路径，即与当前 `SKILL.md` 同级的 `scripts/render-canvas-brief.js`）：

```bash
SKILL_DIR="<当前 SKILL.md 所在目录>"
node "$SKILL_DIR/scripts/render-canvas-brief.js" \
  --input /path/to/spec.json --validate-only
```

3. **渲染**：

```bash
node "$SKILL_DIR/scripts/render-canvas-brief.js" \
  --input /path/to/spec.json \
  --out /path/to/brief.html \
  --base-dir /path/to/asset-root
```

4. **浏览器检查**（推荐 `ego-browser`）：
   - 桌面约 `1440×900`：零重叠、默认缩放舒适、抽屉不挡画布操作、双视图切换、「逐张看」、评审标记与「复制反馈 / 保存副本」可用
   - 移动约 `390×844`：默认文档视图、无横向溢出、底部抽屉可用
5. **交付与评审闭环**：
   - 给用户 HTML 路径 + 一行打开命令，例如 `open /path/to/brief.html`。
   - 评审者可在画布或「逐张看」模式下试用内嵌原型、对卡片标记「采纳 / 待改 / 弃用」、添加批注、拖拽微调分区位置；点**「复制反馈」**可直接贴回 Markdown 给 AI，或点**「保存副本」**下载带评审状态与布局的新 HTML。
   - 读取回传的离线副本时，运行 `--feedback` 提取结构化 Markdown（不执行页面脚本）：

```bash
node "$SKILL_DIR/scripts/render-canvas-brief.js" \
  --feedback /path/to/brief-reviewed.html
```

## 与其他 Skill 的协作

- **不替代**领域调研、数据分析或自动化校验类 Skill 的上游采集与核验。
- 上游 Skill 产出结论、截图或原型后，可整理为 canvas-brief JSON，由本 Skill **承接最终展示与评审交付**。
- 保持 `canvas-brief` 领域无关，不向渲染器硬编码特定业务或研发流程。

## 脚本与测试

- 渲染器：`scripts/render-canvas-brief.js`（零依赖；可 `require` 导出 `validateSpec` / `normalizeSpec` / `buildHtml` / `inlineImages` / `extractSpecFromHtml` / `formatFeedbackMarkdown`）
- 契约：`reference/spec-schema.md`
- 自检：`node --test tests/canvas-brief.test.js`

## 参考致谢

- 评审反馈闭环（卡片状态标记、批注、复制反馈、离线保存副本、`--feedback` 提取）、逐张巡检、动态点阵画布与沙盒 HTML 原型预览参考了 [tt-a1i/html-canvas](https://github.com/tt-a1i/html-canvas)。
