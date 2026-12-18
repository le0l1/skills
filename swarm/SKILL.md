---
name: swarm
description: 用 Paseo 在同一工作区协调多个命名 Worker 并行实施或调查，由独立 Verifier 验收。用于用户请求 Swarm、蜂群协作或并行分工，以及查询、接续和停止已有 Swarm。单搭档 Fusion 和普通单人任务不触发。
---

# Swarm

当前会话是 Coordinator。先读 `paseo` skill。用 Paseo MCP 管理成员，用本技能的 Node.js 脚本维护任务板。所有成员遵守用户最新指令、工作区规则和授权范围。用户只想讨论方案时不启动团队。

## 入口与存储

命令中的 `<脚本>` 代表本文件同目录下的 `scripts/swarm.mjs`，从技能实际安装位置解析并引用完整路径。使用 Node.js 20 或更高版本。只由主控执行命令，所有写操作按顺序提交。JSON 参数也可用 `-` 从标准输入读取，避免把不可信文本拼成 shell 命令。

- 一个主控会话对应一个 `sessions/<sessionId>.json`，相对技能真实目录存放。优先使用 `--session ID`，其次使用主控的 `PASEO_AGENT_ID`。没有这两者时，首次 init 生成 UUID，向用户展示并在后续命令显式传入。ID 允许 1 到 128 个英文字母、数字、下划线或连字符，以字母或数字开头。
- 用 `inspect_workspace` 核对当前项目。脚本读取 `PASEO_WORKSPACE_ID`。宿主缺少此变量时，每次都传 `--workspace ID` 并在派发时指定同一 workspaceId。禁止猜测或创建替代工作区。仅原主控可推进其成员池，其他会话显式指定 ID 只用于查询。手工指定 sessionId 时必须保持一致，ownerId 为主控真实的 Paseo Agent ID。
- 同一个 Session 共用 members，按角色记录 agentId 和创建时的 birthRunId。新轮次只继承成员，重置任务、预留、报告和验收结果。每次写入续期 7 天，查看与回收不续期。无后台计时器。只有主控调用 Paseo MCP 才能发送任务和归档成员。
- 状态只存必要且脱敏的信息。不得记录密钥、完整对话或本机绝对路径。若目录不可写，报告具体阻塞，不在项目内另存。禁止手改状态或删除锁来绕过冲突。

## 开始任务

1. 解析用户目标与验收标准，检查现有工作区改动。把独立工作分给命名 Worker，每个文件只归一个任务，公共接口先确定，冲突的构建串行。只读调查用空文件列表。同时最多 4 个 Worker 和 1 位独立 Verifier。默认共享工作区，未经授权不创建分支或 worktree。
2. 通过 `list_profiles` 阅读 notes，配合 `list_models`、`inspect_provider` 核实可用性。优先遵守用户指定模型。建议 Worker 用已配置的低成本 `pi/<vendor>/<model>`（thinking `high`，不传 `modeId`），Verifier 用已配置的高能力推理模型 Profile。按 Paseo 规则展开配置。首次派发前一次确认整队模型，已指定或已确认时直接沿用。不可用时报告，禁止静默换模型。
3. 开始新任务前执行 `node <脚本> gc` 并按下文回收过期成员。执行 `node <脚本> status`。已有活动任务时先核对是否要接续。没有本会话时 init，新任务接替已完成或已停止的同一会话时在 init 和计划间加上旧 token。每轮产生新的 runId。向用户简报分工、会话 ID 和依赖。

示例计划按依赖顺序声明。files 是具体相对文件名，只用于检查声明冲突，实际改动仍需复核。

```sh
node <脚本> init '{"title":"修复解析与导出","tasks":[{"id":"parse","title":"修复解析","files":["src/parse.ts"],"acceptance":"空输入通过测试"},{"id":"export","title":"核对导出","files":[],"dependsOn":["parse"],"acceptance":"给出接口兼容性证据"}]}'
```

## 派发与验收

只处理脚本给出的 `next.dispatch` 与 `next.review`，在并发上限内同时派发独立项。所有状态写入都用最近一次输出的 token。返回版本冲突时重新读板核对 runId、任务、成员和轮次，禁止重复发送已接收的工作。

### Session 成员分配

1. 从 `members` 按角色取出成员，通过当前主机的 `get_agent_status` 并行核对。取结果的 `snapshot`，仅保留 id、workspaceId、labels 中的归属和角色标签、provider、model、thinkingOptionId、currentModeId、status、archivedAt、requiresAttention、attentionReason。保留 activeTurn 为空时的 null，否则用 true，pendingPermissions 按个数转成布尔值数组。禁止把完整快照、授权内容或密钥交给脚本。不要用任务名或标题认领成员。
2. 对同角色、同配置的任务执行一次 `node <脚本> reserve TOKEN -`。标准输入示例如下，首次无成员时 agents 为空。原任务返工优先复用原 Worker。日常只选同一主控、会话、工作区和角色的 idle 成员，匹配 provider、model、thinkingOptionId 和 modeId。一次验收可合并多个任务。预留未确认前不重复派发。

```json
{"role":"worker","ids":["parse"],"profile":{"provider":"pi","model":"<vendor>/<model>","thinkingOptionId":"high"},"agents":[]}
```

3. 读取本次新增的 `reservations`。agentId 有值时用 `send_agent_prompt`，设置 `activeTurnBehavior: queue`。只有 agentId 为 null 才能 `create_agent` 补缺，使用当前 workspaceId，标题 `[Swarm] @名称`，labels 设置 `swarmSession: sessionId`、`swarm: runId`、`swarmDispatch: key`、`role`、`name`。复用不覆盖创建标签。两种派发都设 `notifyOnFinish: true`。禁止嵌套派发、跨主机或借用 Fusion 搭档。
4. 每份提示明确本轮 runId、预留 key、任务 ID、attempt 和权限，旧任务约束与结论不自动继承。通知必须核对来源、runId、任务和 attempt。用成员实际回报中的 runId 提交结果，丢弃历史通知。派发成功后按预留 key 记账，合并验收用同一个 key 和同一 agentId 在一组 update 中逐项 review。
5. 恢复时以当前任务绑定和预留为准。创建成功但未记账时按工作区、父主控和 swarmDispatch 找回。复用发送结果不明时核对该成员活动里的 key，避免重发。确认未送达才 release。忙碌或信息不足先核对。旧版 `paseo-swarm/1` 活动轮次沿用原 start/review 格式，无需 reserve，下一次 init 自动承接可核实的旧成员。

未注入 PASEO_AGENT_ID 时，使用主控的实际 Paseo Agent ID 作为显式 sessionId，避免无法验证父子关系。profile 中无对应设置时省略 thinkingOptionId 和 modeId。Paseo 的 finished 提醒不影响空闲成员复用。新一轮不会清空已有对话，派发前核对本轮上下文和权限。

### 交付

- 一次交代 runId、任务 ID、下一次 attempt、角色、目标、写入白名单、禁止动作、依赖结论、验收标准和自检命令。Worker 完成后一次回报标识、实际变更、自检命令及结果、风险、阻塞或需要转交给 @成员 的问题。禁止成员写任务板、提交、推送或自行扩大授权。只读任务禁止改动。Pi 的范围靠指令和结果复核约束。
- 用完成通知驱动调度，不轮询、不打断成员检查半成品。主控负责转交跨任务问题和用户指示。宿主不能唤醒主控时明确说明需通过 resume 接续。
- Worker 自检完成才能提交。Verifier 读取实际 diff 或原始调查证据，独立执行适用验证，明确通过或列出具体问题，禁止自己改实现。退回原 Worker 修复，再验收。第二次仍被拒则阻塞，主控重新评估。所有任务通过后主控复核整体结果，向用户分别说明已验证、未验证和风险。

### 更新任务板

`node <脚本> update TOKEN JSON` 接受单个动作或按序执行的一组动作。整组检查通过才一次写入。以下 ID 用实际返回值替换。

```json
{"type":"start","id":"parse","key":"预留返回的 key","agentId":"worker-id"}
```

| 动作 | 额外字段 | 条件与结果 |
|---|---|---|
| start | id, agentId, key | ready 或 rework 派发成功，进入 running |
| submit | id, agentId, runId, summary | 原 Worker 交付和自检，进入 submitted |
| review | id, agentId, key | 独立 Verifier 接单，进入 reviewing |
| approve / reject | id, agentId, runId, summary | 当前验收人提供证据，通过后解锁依赖，否则返工或阻塞 |
| release | key | 已确认没有发出的任务释放预留 |
| block / unblock | id, summary | 记录阻塞或解除依据，确认旧执行已停止后才允许重新派发 |
| pause / resume / stop | 无 | 暂停、继续或终止调度，Paseo 成员需另行协调 |

## 查询和控制

- `$swarm board` 或 `status` 只读展示任务、成员、依赖、状态、阻塞及到期时间。对照 Paseo 实际状态，idle 不能视作验收通过。
- `$swarm @名称 指令` 只向本轮对应成员转交。普通消息排队，用户叫停或缩小授权时立即中止受影响的工作并核实。
- `$swarm pause` 先停止派发，使用 `cancel_agent` 中断本轮正在执行的成员并确认结果。将确认中断的工作标为 block 后 pause。若未全部中断，明确说明仍在运行的成员。stop 同样处理后记录 stop，不归档、不删除会话。
- `$swarm resume [原会话ID]` 先 status，按成员 ID 和未确认预留核对实际结果与通知。复用成员的 swarm 标签可能来自旧轮次。暂停时先 resume，再按依据解除阻塞或补登结果。活跃成员继续等待，缺证据或权限时报告阻塞。

## 过期回收

在 `$swarm gc`、开始任务或写操作返回 `cleanup.expired` 时处理本工作区过期池。gc 只自动删除无成员、无预留的过期状态。有成员的按以下流程处理，每次用最新返回的 token。

1. 逐项核对 expired 里的成员，按分配时的方式取得实时快照。未记账的创建按 swarmDispatch 和父主控查找，将查到的快照也放入 agents。仅在明确未创建时将该 key 放入 unusedKeys。
2. 执行 `node <脚本> --session 原ID reclaim TOKEN -`，输入 `{"agents":[],"archived":[],"unusedKeys":[]}`，填入上述核对结果。只处理 archive 返回的 ID。closed 已关闭，仅解除本地记录。deferred、unresolved 保留待下次核对。
3. 按授权范围逐项处理。归档前重新确认仍为同一主控的空闲子 Agent 且没有待授权操作，再调用 Paseo `archive_agent`。此接口可中断执行，不得用于运行中、身份不明或未核准的成员。禁止删除工作区或终止进程。
4. 把实际成功归档的 ID 放入 archived，连同归档前的核实快照再次 reclaim。失败或权限不足时报告并保留状态，部分成功记录回执且不续期。deleted 为 true 表示该过期 JSON 已移除。
