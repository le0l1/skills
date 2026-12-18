// 主控独占写入。子会话只回报工作结果，不能用自己的会话 ID 推进主控的任务。
import { randomUUID } from 'node:crypto'
import {
  lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, join, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const skillRoot = dirname(dirname(realpathSync(fileURLToPath(import.meta.url))))
const sessions = join(skillRoot, 'sessions')
const lifetime = 7 * 24 * 60 * 60 * 1000
const legacyFormat = 'paseo-swarm/1'
const format = 'paseo-swarm/2'
const validId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/
const reserved = /^(con|prn|aux|nul|com\d|lpt\d)$/i
const taskStates = ['waiting', 'ready', 'running', 'submitted', 'reviewing', 'rework', 'blocked', 'done']

function check(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

function isId(value) {
  return typeof value === 'string' && validId.test(value) && !reserved.test(value)
}

function text(value, field) {
  check(typeof value === 'string' && value.trim() && value.length <= 2000, '缺少或无效的 ' + field)
  return value.trim()
}

function planTasks(tasks) {
  check(Array.isArray(tasks) && tasks.length > 0, '至少提供一个任务')
  const ids = new Set()
  const files = new Set()
  const planned = []
  for (const task of tasks) {
    const { id, title, acceptance, dependsOn = [] } = task
    check(isId(id) && !ids.has(id), '任务 ID 无效或重复')
    check(Array.isArray(dependsOn) && dependsOn.every(key => ids.has(key)), '依赖必须先声明，禁止循环依赖')
    check(Array.isArray(task.files), '必须声明 files，只读任务传空数组')
    for (const file of task.files) {
      check(typeof file === 'string' && file.trim() === file && !win32.isAbsolute(file), '仅允许相对文件路径')
      const parts = file.split(/[\\/]/)
      check(parts.every(part => part && part !== '.' && part !== '..' && !/[:*?\0]/.test(part)), '文件路径无效')
      const key = parts.join('/').normalize('NFC').toLowerCase()
      check(!files.has(key), '多个任务声明了同一文件，请合并写入职责')
      files.add(key)
    }
    ids.add(id)
    planned.push({
      id, title: text(title, 'title'), acceptance: text(acceptance, 'acceptance'),
      files: task.files, dependsOn, status: dependsOn.length ? 'waiting' : 'ready',
      attempt: 0, rejections: 0,
    })
  }
  return planned
}

// 旧板没有成员池。仅从任务的明确绑定恢复成员，首次重开时才写入新版。
function membersOf(board) {
  if (board.format === format) {
    return board.members
  }
  const members = new Map()
  for (const task of board.tasks) {
    for (const role of ['worker', 'verifier']) {
      const agentId = task[role + 'Id']
      if (agentId === undefined) {
        continue
      }
      check(isId(agentId), '旧成员 ID 无效')
      const existing = members.get(agentId)
      check(!existing || existing.role === role, '旧成员角色冲突')
      members.set(agentId, { agentId, role, birthRunId: board.runId, legacy: true })
    }
  }
  return [...members.values()]
}

// 只检查已登记的成员。Paseo 的 swarm 标签固定记录创建轮次，不随任务切换覆盖。
function memberStatus(board, member, agents) {
  const matches = agents.filter(agent => agent.id === member.agentId)
  if (matches.length !== 1) {
    return null
  }
  const [agent] = matches
  const labels = agent.labels
  const parent = board.ownerId ?? board.sessionId
  if (agent.workspaceId !== board.workspaceId || agent.id === parent ||
      labels?.['paseo.parent-agent-id'] !== parent || labels?.role !== member.role ||
      labels?.swarm !== member.birthRunId || labels?.fusion ||
      (labels?.swarmSession !== board.sessionId && !(member.legacy && !labels?.swarmSession))) {
    return null
  }
  return agent
}

function isIdle(agent) {
  return agent?.status === 'idle' && agent.archivedAt === null && agent.activeTurn === null &&
    Array.isArray(agent.pendingPermissions) && agent.pendingPermissions.length === 0 &&
    (!agent.requiresAttention || agent.attentionReason === 'finished')
}

function reserve(board, { role, ids, profile, agents }) {
  check(board.format === format && board.status === 'active', '仅新版本活动任务板可分配成员')
  check(role === 'worker' || role === 'verifier', '无效的角色')
  check(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length, '缺少任务或任务重复')
  check(Array.isArray(agents), '需要 Paseo 成员快照')
  text(profile.provider, 'provider')
  text(profile.model, 'model')
  const review = role === 'verifier'
  const ready = review ? view(board).next.review : view(board).next.dispatch
  check(ids.every(id => ready.includes(id)), '任务尚未就绪或已预留')
  const tasks = ids.map(id => board.tasks.find(task => task.id === id))
  const busy = board.tasks.filter(task => task.status === (review ? 'reviewing' : 'running'))
  const reserved = board.reservations.filter(item => item.role === role)
  const slots = (review ? 1 : 4) - busy.length - reserved.length
  check(slots >= (review ? 1 : ids.length), '超过并发上限，请等待成员交付')

  const occupied = new Set(reserved.map(item => item.agentId))
  for (const task of busy) {
    occupied.add(task[role + 'Id'])
  }
  const available = []
  for (const member of board.members) {
    if (member.role !== role || occupied.has(member.agentId)) {
      continue
    }
    check(agents.some(agent => agent.id === member.agentId), '请先核对池中成员的实时状态')
    const agent = memberStatus(board, member, agents)
    if (isIdle(agent) && agent.provider === profile.provider && agent.model === profile.model &&
        (agent.thinkingOptionId ?? null) === (profile.thinkingOptionId ?? null) &&
        (agent.currentModeId ?? null) === (profile.modeId ?? null)) {
      available.push(agent.id)
    }
  }

  // 原任务返工优先占用原 Worker，验收任务可以合并成一批。
  const batches = review ? [tasks] : [
    ...tasks.filter(task => task.workerId),
    ...tasks.filter(task => !task.workerId),
  ].map(task => [task])
  for (const batch of batches) {
    const original = review ? null : batch[0].workerId
    const index = original ? available.indexOf(original) : 0
    check(index >= 0, '原 Worker 不可用，请核对后再派发')
    const [agentId] = available.splice(index, 1)
    board.reservations.push({
      key: randomUUID(), role, ids: batch.map(task => task.id), agentId: agentId ?? null,
    })
  }
}

function confirmReservation(board, event) {
  const entry = board.reservations.find(item => item.key === event.key)
  check(entry, '需要有效的成员预留')
  if (event.type !== 'release') {
    const role = event.type === 'start' ? 'worker' : 'verifier'
    check(entry.role === role && entry.ids.includes(event.id), '预留任务或角色不匹配')
    if (entry.agentId === null) {
      check(isId(event.agentId) && event.agentId !== board.ownerId &&
        !board.members.some(item => item.agentId === event.agentId), '需要新建成员的 ID')
      board.members.push({ agentId: event.agentId, role, birthRunId: board.runId })
      entry.agentId = event.agentId
    }
    check(entry.agentId === event.agentId, '必须复用已分配的成员')
    entry.ids = entry.ids.filter(id => id !== event.id)
    if (entry.ids.length) {
      return
    }
  }
  board.reservations = board.reservations.filter(item => item !== entry)
}

function snapshot(sessionId, workspaceId, plan, current) {
  return {
    format, sessionId, workspaceId, runId: randomUUID(), revision: 0,
    ownerId: process.env.PASEO_AGENT_ID ?? sessionId,
    members: current ? membersOf(current) : [], reservations: [],
    title: text(plan.title, 'title'), status: 'active', tasks: planTasks(plan.tasks),
  }
}

function advance(board, event) {
  const { type, id, agentId, summary } = event
  if (board.format === format) {
    if (type === 'release') {
      confirmReservation(board, event)
      return
    }
    if (type === 'start' || type === 'review') {
      confirmReservation(board, event)
    } else if (['submit', 'approve', 'reject'].includes(type)) {
      check(event.runId === board.runId, '收到其他轮次的回报')
    } else if (type === 'stop' || type === 'block') {
      check(!board.reservations.some(item => type === 'stop' || item.ids.includes(id)), '先核对尚未确认的派发')
    }
  }
  if (type === 'resume') {
    check(board.status === 'paused', '只能恢复已暂停的团队')
    board.status = 'active'
    return
  }
  if (type === 'stop') {
    check(['active', 'paused'].includes(board.status), '本轮已结束')
    board.status = 'stopped'
    return
  }
  check(board.status === 'active', '本轮未处于运行状态')
  if (type === 'pause') {
    board.status = 'paused'
    return
  }

  const task = board.tasks.find(item => item.id === id)
  check(task, '任务不存在')
  const { status } = task
  const invalid = id + ' 无法从 ' + status + ' 执行 ' + type
  switch (type) {
    case 'start':
      check(['ready', 'rework'].includes(status), invalid)
      check(isId(agentId) && !board.tasks.some(item => item.verifierId === agentId), 'Worker 身份无效或与验收人重叠')
      check(!task.workerId || task.workerId === agentId, '请复用原 Worker')
      check(!board.tasks.some(item => item.workerId === agentId && item.status === 'running'), '此 Worker 已在执行任务')
      task.workerId = agentId
      task.attempt++
      task.status = 'running'
      break
    case 'submit':
      check(status === 'running' && agentId === task.workerId, invalid)
      task.report = text(summary, '交付和自检结果')
      task.status = 'submitted'
      break
    case 'review':
      check(status === 'submitted', invalid)
      check(isId(agentId) && !board.tasks.some(item => item.workerId === agentId), '需要独立的验收人')
      task.verifierId = agentId
      task.status = 'reviewing'
      break
    case 'approve':
    case 'reject':
      check(status === 'reviewing' && task.verifierId === agentId, invalid)
      task.review = text(summary, '验收依据')
      if (type === 'approve') {
        task.status = 'done'
      } else {
        task.rejections++
        task.status = 'rework'
        if (task.rejections >= 2) {
          task.status = 'blocked'
          task.blockedReason = task.review
          task.resumeAt = 'rework'
        }
      }
      break
    case 'block':
      check(!['done', 'blocked', 'waiting'].includes(status), invalid)
      task.blockedReason = text(summary, '阻塞原因')
      task.resumeAt = status
      if (status === 'running') {
        task.resumeAt = 'ready'
      } else if (status === 'reviewing') {
        task.resumeAt = 'submitted'
      }
      task.status = 'blocked'
      break
    case 'unblock':
      check(status === 'blocked', invalid)
      task.resolution = text(summary, '解除阻塞的依据')
      task.status = task.resumeAt
      delete task.resumeAt
      delete task.blockedReason
      break
    default:
      throw new Error('未知动作 ' + type)
  }

  const done = new Set(board.tasks.filter(item => item.status === 'done').map(item => item.id))
  for (const item of board.tasks) {
    if (item.status === 'waiting' && item.dependsOn.every(key => done.has(key))) {
      item.status = 'ready'
    }
  }
  if (done.size === board.tasks.length) {
    board.status = 'done'
  }
}

function view(board) {
  const next = { dispatch: [], review: [], blocked: [] }
  const reserved = new Set(board.reservations?.flatMap(item => item.ids))
  for (const task of board.tasks) {
    if (reserved.has(task.id)) {
      continue
    }
    if (task.status === 'blocked') {
      next.blocked.push(task.id)
    } else if (board.status === 'active') {
      if (task.status === 'ready' || task.status === 'rework') {
        next.dispatch.push(task.id)
      } else if (task.status === 'submitted') {
        next.review.push(task.id)
      }
    }
  }
  return { ...board, token: board.runId + ':' + board.revision, next }
}

// 只读取本格式的普通文件。清理也使用同一套校验，绝不跟随符号链接。
function readBoard(sessionId) {
  const file = join(sessions, sessionId + '.json')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) {
    return null
  }
  check(stat.isFile() && stat.nlink === 1, '拒绝读取链接或非常规会话文件')
  const board = JSON.parse(readFileSync(file, 'utf8'))
  check([format, legacyFormat].includes(board.format) && board.sessionId === sessionId && isId(board.runId), '状态格式或会话 ID 不匹配')
  check(isId(board.workspaceId) && Number.isSafeInteger(board.revision) && board.revision > 0, '工作区或版本无效')
  check(['active', 'paused', 'done', 'stopped'].includes(board.status), '团队状态无效')
  check(Date.parse(board.expiresAt) - Date.parse(board.updatedAt) === lifetime, '会话时间无效')
  text(board.title, 'title')
  planTasks(board.tasks)
  if (board.reclaimed !== undefined) {
    check(Array.isArray(board.reclaimed) && board.reclaimed.every(isId) &&
      Date.parse(board.expiresAt) <= Date.now(), '过期回执无效')
  }
  if (board.format === format) {
    check(isId(board.ownerId) && Array.isArray(board.members) && Array.isArray(board.reservations), '会话池无效')
    const roles = new Map()
    for (const member of board.members) {
      check(isId(member.agentId) && member.agentId !== board.ownerId && !roles.has(member.agentId) &&
        isId(member.birthRunId) && ['worker', 'verifier'].includes(member.role), '成员身份无效')
      roles.set(member.agentId, member.role)
    }
    for (const task of board.tasks) {
      check((!task.workerId || roles.get(task.workerId) === 'worker') &&
        (!task.verifierId || roles.get(task.verifierId) === 'verifier'), '任务成员与池不匹配')
    }
    for (const entry of board.reservations) {
      check(isId(entry.key) && ['worker', 'verifier'].includes(entry.role) &&
        Array.isArray(entry.ids) && entry.ids.length && entry.ids.every(isId) &&
        (entry.agentId === null || roles.get(entry.agentId) === entry.role), '预留成员无效')
    }
  }
  for (const task of board.tasks) {
    check(taskStates.includes(task.status) && Number.isSafeInteger(task.attempt), '任务状态无效')
    check(Number.isSafeInteger(task.rejections) && task.rejections >= 0, '验收计数无效')
    if (task.status === 'blocked') {
      check(['ready', 'rework', 'submitted'].includes(task.resumeAt), '恢复状态无效')
    }
  }
  return board
}

function locked(sessionId, action) {
  const lock = join(sessions, sessionId + '.lock')
  try {
    mkdirSync(lock, { mode: 0o700 })
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('会话已加锁，请核对主控是否仍在写入')
    }
    throw error
  }
  try {
    return action()
  } finally {
    rmdirSync(lock)
  }
}

function save(board, renew = true) {
  if (renew) {
    const now = Date.now()
    board.updatedAt = new Date(now).toISOString()
    board.expiresAt = new Date(now + lifetime).toISOString()
  }
  board.revision++
  const temp = join(sessions, randomUUID() + '.tmp')
  writeFileSync(temp, JSON.stringify(board, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  try {
    renameSync(temp, join(sessions, board.sessionId + '.json'))
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}

// 归档由主控调用 Paseo。这里只给出可归档名单，收到归档回执后才删除最后一份成员索引。
function reclaim(sessionId, workspaceId, token, { agents, archived = [], unusedKeys = [] }) {
  check(Array.isArray(agents) && Array.isArray(archived) && archived.every(isId), '缺少回收证据')
  check(Array.isArray(unusedKeys) && unusedKeys.every(isId), '预留核对结果无效')
  return locked(sessionId, () => {
    const board = readBoard(sessionId)
    check(board && board.workspaceId === workspaceId && view(board).token === token, '回收目标已变化')
    check(Date.parse(board.expiresAt) <= Date.now(), '会话未过期')
    const archive = []
    const deferred = []
    const closed = []
    const members = membersOf(board)
    const unresolved = []
    for (const entry of board.reservations ?? []) {
      if (entry.agentId) {
        continue
      }
      const found = agents.filter(agent => agent.labels?.swarmDispatch === entry.key)
      if (found.length === 1 && isId(found[0].id) && !members.some(item => item.agentId === found[0].id)) {
        const member = { agentId: found[0].id, role: entry.role, birthRunId: board.runId }
        if (memberStatus(board, member, agents)) {
          members.push(member)
          continue
        }
      }
      if (found.length || !unusedKeys.includes(entry.key)) {
        unresolved.push(entry)
      }
    }
    const settled = new Set(board.reclaimed ?? [])
    for (const member of members) {
      if (settled.has(member.agentId)) {
        continue
      }
      const agent = memberStatus(board, member, agents)
      if (agent && Number.isFinite(Date.parse(agent.archivedAt))) {
        settled.add(member.agentId)
        continue
      }
      if (isIdle(agent)) {
        if (archived.includes(member.agentId)) {
          settled.add(member.agentId)
        } else {
          archive.push(member.agentId)
        }
      } else if (agent?.status === 'closed' && agent.activeTurn === null && agent.pendingPermissions?.length === 0) {
        closed.push(member.agentId)
        settled.add(member.agentId)
      } else {
        deferred.push(member.agentId)
      }
    }
    const deleted = !archive.length && !deferred.length && !unresolved.length
    if (deleted) {
      unlinkSync(join(sessions, sessionId + '.json'))
    } else if (settled.size > (board.reclaimed?.length ?? 0) || unresolved.length < (board.reservations?.length ?? 0)) {
      if (board.format === format) {
        board.reservations = unresolved
      }
      board.reclaimed = [...settled]
      save(board, false)
    }
    return { archive, deferred, closed, unresolved, deleted, token: view(board).token }
  })
}

function collect(workspaceId) {
  let deleted = 0
  let skipped = 0
  const expired = []
  for (const entry of readdirSync(sessions, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) {
      continue
    }
    const sessionId = basename(entry.name, '.json')
    if (!isId(sessionId)) {
      continue
    }
    try {
      // 活跃会话不抢锁。到期候选在持锁后再读取一次，防止误删刚刚续期的状态。
      const candidate = readBoard(sessionId)
      if (!candidate || Date.parse(candidate.expiresAt) > Date.now()) {
        continue
      }
      locked(sessionId, () => {
        const board = readBoard(sessionId)
        if (!board || Date.parse(board.expiresAt) > Date.now()) {
          return
        }
        const members = membersOf(board)
        if (board.workspaceId !== workspaceId) {
          skipped++
        } else if (!members.length && !board.reservations?.length) {
          unlinkSync(join(sessions, entry.name))
          deleted++
        } else {
          expired.push({
            sessionId, token: view(board).token,
            members: members.filter(member => !board.reclaimed?.includes(member.agentId)),
            reservations: board.reservations ?? [],
          })
        }
      })
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') {
        throw error
      }
      skipped++
    }
  }
  return { deleted, skipped, expired }
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { session: { type: 'string' }, workspace: { type: 'string' } },
  })
  const [command, ...args] = positionals
  check(['init', 'status', 'update', 'reserve', 'gc', 'reclaim'].includes(command),
    '用法：init [旧令牌] 计划 | status | reserve 令牌 派发 | update 令牌 动作 | gc | reclaim 令牌 回执')
  const directory = lstatSync(sessions, { throwIfNoEntry: false })
  check(!directory || directory.isDirectory(), 'sessions 必须是 Skill 下的真实目录')
  const sessionId = values.session ?? process.env.PASEO_AGENT_ID ?? (command === 'init' ? randomUUID() : undefined)
  const workspaceId = process.env.PASEO_WORKSPACE_ID ?? values.workspace
  check(isId(workspaceId) && (!values.workspace || values.workspace === workspaceId), '需要当前 Paseo 工作区 ID，可用 --workspace 指定')
  if (command === 'gc') {
    check(args.length === 0 && !values.session, 'gc 仅列出本工作区过期池')
    return directory ? collect(workspaceId) : { deleted: 0, skipped: 0, expired: [] }
  }
  check(isId(sessionId), '需要合法的 --session 或 PASEO_AGENT_ID')
  if (command === 'status') {
    check(args.length === 0, 'status 只接受会话和工作区选项')
    const board = readBoard(sessionId)
    check(board && board.workspaceId === workspaceId, '当前工作区没有此会话')
    check(Date.parse(board.expiresAt) > Date.now(), '此会话已过期')
    return view(board)
  }

  check(args.length === 2 || (command === 'init' && args.length === 1), '参数数量错误，请确认版本令牌和 JSON')
  const source = args.pop()
  const payload = JSON.parse(source === '-' ? readFileSync(0, 'utf8') : source)
  const token = args[0]
  if (command === 'reclaim') {
    return reclaim(sessionId, workspaceId, token, payload)
  }
  if (!directory) {
    mkdirSync(sessions, { mode: 0o700, recursive: true })
  }
  const cleanup = collect(workspaceId)
  const board = locked(sessionId, () => {
    const current = readBoard(sessionId)
    check(!current || current.workspaceId === workspaceId, '会话属于其他工作区')
    check(!current || !process.env.PASEO_AGENT_ID || (current.ownerId ?? current.sessionId) === process.env.PASEO_AGENT_ID,
      '只能由原主控推进当前 Session 的任务')
    check(!current || Date.parse(current.expiresAt) > Date.now(), '会话已过期，请先 gc 并回收成员')
    check(token === (current ? view(current).token : undefined), '状态已变化，请先执行 status 核对本轮任务和版本')
    let result
    if (command === 'init') {
      check(!current || ['done', 'stopped'].includes(current.status), '当前会话有未结束的任务')
      result = snapshot(sessionId, workspaceId, payload, current)
    } else if (command === 'reserve') {
      check(current, '没有可分配的会话')
      reserve(current, payload)
      result = current
    } else {
      check(current, '没有可更新的会话')
      const events = Array.isArray(payload) ? payload : [payload]
      check(events.length > 0, '缺少动作')
      for (const event of events) {
        advance(current, event)
      }
      result = current
    }
    save(result)
    return result
  })
  return { ...view(board), cleanup }
}

try {
  console.log(JSON.stringify(main(), null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
