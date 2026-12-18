// 通过真实命令行与隔离文件系统测试状态机。Paseo 快照是测试输入，不调用真实归档接口。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../scripts/swarm.mjs', import.meta.url))
const profile = { provider: 'pi', model: 'test/model', thinkingOptionId: 'high' }
const plan = (...ids) => ({
  title: '独立任务', tasks: ids.map(id => ({ id, title: id, files: [], acceptance: '给出依据' })),
})

function fixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'swarm-pool-'))
  context.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'scripts'))
  const script = join(root, 'scripts', 'swarm.mjs')
  const file = join(root, 'sessions', 'main.json')
  copyFileSync(source, script)

  function cli(args, payload, { owner = 'main', workspace = 'ws', error } = {}) {
    const result = spawnSync(process.execPath, [script, ...args, ...(payload ? ['-'] : [])], {
      input: JSON.stringify(payload), encoding: 'utf8',
      env: { ...process.env, PASEO_AGENT_ID: owner, PASEO_WORKSPACE_ID: workspace },
    })
    if (error) {
      assert.equal(result.status, 1)
      assert.match(result.stderr, error)
      return
    }
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }

  function expire() {
    const board = JSON.parse(readFileSync(file, 'utf8'))
    const now = Date.now()
    board.updatedAt = new Date(now - 8 * 86400000).toISOString()
    board.expiresAt = new Date(now - 86400000).toISOString()
    writeFileSync(file, JSON.stringify(board))
    return board
  }
  return { cli, expire, file }
}

function idle(board, id, role = 'worker') {
  return {
    id, workspaceId: 'ws', ...profile, currentModeId: null,
    labels: { 'paseo.parent-agent-id': 'main', role, swarm: board.runId, swarmSession: 'main' },
    status: 'idle', activeTurn: null, archivedAt: null, pendingPermissions: [],
  }
}

function allocation(ids, agents = [], role = 'worker') {
  return { role, ids, profile, agents }
}

function completeRound(cli) {
  let board = cli(['init'], plan('a'))
  const runId = board.runId
  board = cli(['reserve', board.token], allocation(['a']))
  assert.equal(board.reservations[0].agentId, null)
  board = cli(['update', board.token], [
    { type: 'start', key: board.reservations[0].key, id: 'a', agentId: 'worker' },
    { type: 'submit', id: 'a', agentId: 'worker', summary: '自检', runId },
  ])
  board = cli(['reserve', board.token], allocation(['a'], [], 'verifier'))
  board = cli(['update', board.token], [
    { type: 'review', id: 'a', key: board.reservations[0].key, agentId: 'verifier' },
    { type: 'approve', id: 'a', agentId: 'verifier', summary: '通过', runId },
  ])
  assert.equal(board.status, 'done')
  return board
}

test('同一 Session 跨轮复用，新增任务仅补一个缺口，拒绝旧版本和旧回报', context => {
  const { cli } = fixture(context)
  const old = completeRound(cli)
  const agents = [idle(old, 'worker'), idle(old, 'verifier', 'verifier')]
  agents[0].requiresAttention = true
  agents[0].attentionReason = 'finished'
  let board = cli(['init', old.token], plan('b', 'c'))
  assert.notEqual(board.runId, old.runId)
  assert.equal(board.tasks[0].report, undefined)
  const initial = board.token
  cli(['reserve', initial], allocation(['b']), { error: /实时状态/ })
  board = cli(['reserve', initial], allocation(['b', 'c'], agents))
  assert.deepEqual(board.reservations.map(item => item.agentId), ['worker', null])
  assert.deepEqual(board.next.dispatch, [])
  cli(['reserve', initial], allocation(['b'], agents), { error: /状态已变化/ })
  const key = board.reservations[0].key
  const start = { type: 'start', id: 'b', agentId: 'worker', key }
  cli(['update', board.token], { ...start, agentId: 'other' }, { error: /复用/ })
  board = cli(['update', board.token], [start, { type: 'release', key: board.reservations[1].key }])
  const submit = { type: 'submit', id: 'b', agentId: 'worker', summary: '新交付', runId: old.runId }
  cli(['update', board.token], submit, { error: /其他轮次/ })
  board = cli(['update', board.token], { ...submit, runId: board.runId })
  board = cli(['reserve', board.token], allocation(['b'], agents, 'verifier'))
  assert.equal(board.reservations[0].agentId, 'verifier')
  assert.deepEqual(board.next.dispatch, ['c'])
  assert.equal(board.members.length, 2)
})

test('隔离主控、工作区、角色、配置和状态，池外同名成员也不可借用', context => {
  const { cli } = fixture(context)
  const old = completeRound(cli)
  const original = idle(old, 'worker')
  const other = cli(['init'], plan('b'), { owner: 'other' })
  assert.deepEqual(other.members, [])
  cli(['init', old.token, '--session', 'main'], plan('b'), { owner: 'other', error: /原主控/ })
  cli(['init', old.token], plan('b'), { workspace: 'wrong', error: /工作区/ })
  let board = cli(['init', old.token], plan('b'))
  const label = change => ({ labels: { ...original.labels, ...change } })
  for (const change of [
    label({ 'paseo.parent-agent-id': 'other' }), label({ swarmSession: 'other' }),
    label({ role: 'verifier' }), label({ swarm: 'other' }), label({ fusion: 'sidekick' }),
    { workspaceId: 'other' }, { provider: 'other' }, { model: 'other' }, { thinkingOptionId: 'low' },
    { currentModeId: 'full-access' }, { status: 'running' }, { status: 'closed' }, { status: 'error' },
    { requiresAttention: true, attentionReason: 'permission' },
    { pendingPermissions: [{}] }, { activeTurn: {} }, { archivedAt: new Date().toISOString() },
  ]) {
    board = cli(['reserve', board.token], allocation(['b'], [{ ...original, ...change }, idle(old, 'external')]))
    assert.equal(board.reservations[0].agentId, null, JSON.stringify(change))
    board = cli(['update', board.token], { type: 'release', key: board.reservations[0].key })
  }
})

test('分批派发不能重复占用同一 Worker，支持停止重开和并发上限', context => {
  const { cli } = fixture(context)
  const old = completeRound(cli)
  const agents = [idle(old, 'worker')]
  let board = cli(['init', old.token], plan('a', 'b', 'c', 'd', 'e'))
  board = cli(['reserve', board.token], allocation(['a'], agents))
  board = cli(['reserve', board.token], allocation(['b'], agents))
  assert.deepEqual(board.reservations.map(item => item.agentId), ['worker', null])
  cli(['reserve', board.token], allocation(['c', 'd', 'e'], agents), { error: /上限/ })
  cli(['update', board.token], { type: 'stop' }, { error: /尚未确认/ })
  board = cli(['update', board.token], [
    ...board.reservations.map(item => ({ type: 'release', key: item.key })), { type: 'stop' },
  ])
  board = cli(['init', board.token], plan('next'))
  assert.deepEqual(board.members, old.members)
})

test('合并验收后返工优先原 Worker，旧验收回报不能解锁依赖', context => {
  const { cli } = fixture(context)
  const first = plan('a', 'b', 'c')
  first.tasks[2].dependsOn = ['a', 'b']
  let board = cli(['init'], first)
  const runId = board.runId
  board = cli(['reserve', board.token], allocation(['a', 'b']))
  board = cli(['update', board.token], board.reservations.flatMap(({ key, ids: [id] }) => [
    { type: 'start', id, key, agentId: id },
    { type: 'submit', id, agentId: id, runId, summary: '自检通过' },
  ]))
  board = cli(['reserve', board.token], allocation(['a', 'b'], [], 'verifier'))
  assert.equal(board.reservations.length, 1)
  const key = board.reservations[0].key
  board = cli(['update', board.token], ['a', 'b'].map(id => ({ type: 'review', id, agentId: 'v', key })))
  const approval = { type: 'approve', id: 'a', agentId: 'v', summary: '已验证', runId }
  cli(['update', board.token], { ...approval, runId: 'previous' }, { error: /其他轮次/ })
  board = cli(['update', board.token], [approval, { ...approval, id: 'b', type: 'reject', summary: '缺少证据' }])
  assert.deepEqual(board.next.dispatch, ['b'])
  board = cli(['reserve', board.token], allocation(['b'], [idle(board, 'a'), idle(board, 'b')]))
  assert.equal(board.reservations[0].agentId, 'b')
  assert.equal(board.tasks[2].status, 'waiting')
})

test('旧轮次原地收尾，新轮次从 v1 任务恢复成员，仍校验原标签', context => {
  const { cli, file } = fixture(context)
  const board = cli(['init'], plan('a'))
  const legacy = JSON.parse(readFileSync(file, 'utf8'))
  legacy.format = 'paseo-swarm/1'
  delete legacy.members
  delete legacy.ownerId
  delete legacy.reservations
  writeFileSync(file, JSON.stringify(legacy))
  const done = cli(['update', board.token], [
    { type: 'start', id: 'a', agentId: 'worker' },
    { type: 'submit', id: 'a', agentId: 'worker', summary: '完成' },
    { type: 'review', id: 'a', agentId: 'verifier' },
    { type: 'approve', id: 'a', agentId: 'verifier', summary: '通过' },
  ])
  assert.equal(done.format, legacy.format)
  const next = cli(['init', done.token], plan('b'))
  const agent = idle(done, 'worker')
  delete agent.labels.swarmSession
  const allocated = cli(['reserve', next.token], allocation(['b'], [agent]))
  assert.equal(allocated.reservations[0].agentId, 'worker')
  assert.equal(allocated.members.length, 2)
})

test('到期只回收本池经确认的空闲成员，保留失败项和忙碌项，成功后删除 JSON', context => {
  const { cli, expire, file } = fixture(context)
  const board = completeRound(cli)
  const worker = idle(board, 'worker')
  const verifier = idle(board, 'verifier', 'verifier')
  const busy = { ...verifier, status: 'running' }
  const args = ['reclaim', board.token]
  cli(args, { agents: [worker, verifier] }, { error: /未过期/ })
  const expired = expire()
  assert.equal(cli(['gc'], null, { workspace: 'foreign' }).expired.length, 0)
  cli(args, { agents: [worker] }, { workspace: 'foreign', error: /回收目标/ })
  assert.equal(cli(['gc']).expired[0].members.length, 2)
  const rejected = cli(args, { agents: [{ ...worker, workspaceId: 'other' }, busy], archived: ['worker'] })
  assert.deepEqual(rejected.archive, [])
  assert.deepEqual(rejected.deferred, ['worker', 'verifier'])
  const first = cli(args, { agents: [worker, busy, idle(board, 'stranger')] })
  assert.deepEqual(first.archive, ['worker'])
  assert.deepEqual(first.deferred, ['verifier'])
  assert.equal(first.deleted, false)
  assert.deepEqual(cli(args, { agents: [worker, busy] }).archive, ['worker'])
  const partial = cli(args, { agents: [worker, busy], archived: ['worker'] })
  assert.equal(partial.deleted, false)
  assert.equal(JSON.parse(readFileSync(file)).expiresAt, expired.expiresAt)
  assert.equal(cli(['gc']).expired[0].members.length, 1)
  cli(args, { agents: [verifier] }, { error: /回收目标/ })
  const final = cli(['reclaim', partial.token], { agents: [verifier], archived: ['verifier'] })
  assert.equal(final.deleted, true)
  assert.ok(!existsSync(file))
  assert.deepEqual(cli(['gc']).expired, [])
})

test('无成员过期自动删除，未完成的创建预留先核对，再回收', context => {
  const { cli, expire, file } = fixture(context)
  cli(['init'], plan('a'))
  expire()
  assert.equal(cli(['gc']).deleted, 1)
  const board = cli(['init'], plan('b'))
  const pending = cli(['reserve', board.token], allocation(['b']))
  expire()
  const check = cli(['reclaim', pending.token], { agents: [] })
  assert.equal(check.unresolved.length, 1)
  const agent = idle(board, 'lost')
  agent.labels.swarmDispatch = pending.reservations[0].key
  const found = cli(['reclaim', check.token], { agents: [agent] })
  assert.deepEqual(found.archive, ['lost'])
  assert.equal(found.deleted, false)
  const closed = cli(['reclaim', found.token], { agents: [{ ...agent, status: 'closed' }] })
  assert.deepEqual(closed.archive, [])
  assert.deepEqual(closed.closed, ['lost'])
  assert.ok(!existsSync(file))
})
