---
name: canvas-brief
description: 将排障分析、技术方案、多方案对比、验收或调研汇报交付为单文件交互式 HTML（分区白板画布 + 一键切换文档视图 + 详情抽屉）。适用于报告/方案/对比/验收类交付物；普通短问答与常规代码修改不触发。
---

# canvas-brief · 通用交互式画布简报

把结构化结论做成**单文件、可离线打开**的交互评审简报：横屏分区白板（DOM 卡片 + 可选内嵌交互原型）+ 文档阅读视图 + 右侧详情与评审抽屉 + 逐张巡检 + 评审反馈闭环。默认**不画连线**，靠分区、流程步进提示与关联高亮表达结构。

## 适用 / 不适用

**适用**

- 技术方案与机制讲解（proposal）
- 线上排障与复盘（triage）
- 多方案对比与决策（comparison）
- 验收、冒烟、调研汇总（acceptance）

**不适用**

- 一两句话就能答完的短问答
- 常规代码修改、纯重构、与「对外交付一份可读报告」无关的任务
- 需要替代领域采集/监控查询的场景（本 Skill 只负责展示交付）

## 四类骨架怎么选

| 骨架 | 什么时候用 | Fixture |
|------|------------|---------|
| `proposal` | 讲清背景、机制、取舍、边界与验证 | `fixtures/proposal.json` |
| `triage` | 结论+证据等级、时间线、根因/排除、止血 | `fixtures/triage.json` |
| `comparison` | 决策结论、并排方案、矩阵、落地路径 | `fixtures/comparison.json` |
| `acceptance` | 总判定、分组结果、规则表、方法与限制 | `fixtures/acceptance.json` |

契约细节见 `reference/spec-schema.md`。

## 设计与内容底线

1. **横屏比例**：目标画布宽约 `1900~2200px`，1440×900 桌面 `fit` 约 `50%~72%`；避免细长竖条把缩放压到 35%。
2. **默认无连线**：`meta.showEdges` 缺省/`false`；`edges`/`relations` 仍可用于关联高亮与抽屉跳转。仅强拓扑场景显式 `showEdges: true`（此时工具栏有「连线：开/关」）。
3. **正面精简、抽屉承接**：卡片正面 1 句 summary + 少量短 bullet；完整说明、代码、路径、长表放 `detail`。
4. **证据诚实**：区分「已验证 / 推断 / 未验证」；不把设计取舍写成缺陷；不堆砌无意义图表。
5. **视觉克制**：白底、`#f7f7f8` 点阵、`#10a37f`、1px `#e6e6e9`；无渐变、无 CDN、无外链字体。

## 标准执行步骤

1. **选骨架**：复制最接近的 `fixtures/*.json`，改写成当前任务内容（不要编造敏感 PII）。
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
   - 用户可在画布或「逐张看」模式下对卡片标记「采纳 / 待改 / 弃用」、添加批注、拖拽微调分区位置；点**「复制反馈」**可直接贴回 Markdown 给 AI，或点**「保存副本」**下载带评审状态与布局的新 HTML。
   - 读取用户回传的离线副本时，运行 `--feedback` 提取结构化 Markdown（不执行页面脚本）：

```bash
node "$SKILL_DIR/scripts/render-canvas-brief.js" \
  --feedback /path/to/brief-reviewed.html
```

## 与领域 Skill 的协作

- **不替代**领域分析、监控查询或验收类 Skill 的采集、查询与规则校验。
- 领域 Skill 产出结论/证据后，可整理为 canvas-brief JSON，由本 Skill **承接最终展示交付**。
- 不要把领域专用逻辑写进本渲染器；保持 `canvas-brief` 通用。

## 脚本与测试

- 渲染器：`scripts/render-canvas-brief.js`（零依赖；可 `require` 导出 `validateSpec` / `normalizeSpec` / `buildHtml` / `inlineImages` / `extractSpecFromHtml` / `formatFeedbackMarkdown`）
- 契约：`reference/spec-schema.md`
- 自检：`node --test tests/canvas-brief.test.js`

## 参考致谢

- 评审反馈闭环（卡片状态标记、批注、复制反馈、离线保存副本、`--feedback` 提取）、逐张巡检、动态点阵画布与沙盒 HTML 原型预览参考了 [tt-a1i/html-canvas](https://github.com/tt-a1i/html-canvas)。
