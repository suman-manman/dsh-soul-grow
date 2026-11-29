// Unit test for dsh-soul-grow v2: migration, memory engine, decay, bias, autonomy, API, storage.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { apply } from './index.js'

// 测试目录跟着插件目录走，换机器 / 换路径都不用改
const DIR = join(fileURLToPath(new URL('.', import.meta.url)), '.selftest')
mkdirSync(DIR, { recursive: true })
const STATE = DIR + '/.test-state.json'
const LOGS = DIR + '/.test-logs'
const EXT = DIR + '/.test-ext'
const PACK = DIR + '/.test-pack.dshpersona'
const LIB = DIR + '/.test-lib'

let pass = 0
let fail = 0
const check = (name, cond, detail = '') => {
  if (cond) {
    pass++
    console.log('PASS', name)
  } else {
    fail++
    console.log('FAIL', name, detail)
  }
}

function boot(file = STATE, config = {}) {
  const sections = []
  const tools = {}
  const routes = {}
  const ctx = {
    effect(fn) {
      fn()
    },
    systemPrompt: {
      section(s) {
        sections.push(s)
        return () => {}
      },
    },
    tools: {
      register(d) {
        tools[d.name] = d
        return () => {}
      },
    },
    webServer: {
      getOrigin: () => 'http://127.0.0.1:1',
      register(r) {
        routes[r.path] = r
        return () => {}
      },
    },
  }
  apply(ctx, Object.assign({ stateFile: file, seed: '测试种子。', auditDir: LOGS }, config))
  const post = (body) =>
    new Promise((resolve) => {
      const req = new EventEmitter()
      req.method = 'POST'
      req.url = '/soul-grow/api/action'
      req.headers = {}
      const res = { writeHead() {}, end(x) { resolve(JSON.parse(x)) } }
      routes['/soul-grow/api'].handler(req, res)
      req.emit('data', Buffer.from(JSON.stringify(body)))
      req.emit('end')
    })
  const get = (url) =>
    new Promise((resolve) => {
      const req = new EventEmitter()
      req.method = 'GET'
      req.url = url
      req.headers = {}
      const res = { writeHead() {}, end(x) { resolve(JSON.parse(x)) } }
      routes['/soul-grow/api'].handler(req, res)
    })
  return {
    ctx,
    sections,
    tools,
    post,
    get,
    text: (sid) => sections[0].text(sid ? { scope: { id: sid } } : {}),
    note: (args) => tools.soul_note.execute(args, { agent: { id: 's1' } }),
    evolve: (args) => tools.soul_evolve.execute(args, {}),
  }
}

const reset = () => {
  if (existsSync(STATE)) rmSync(STATE)
  if (existsSync(LOGS)) rmSync(LOGS, { recursive: true, force: true })
  if (existsSync(EXT)) rmSync(EXT, { recursive: true, force: true })
  if (existsSync(PACK)) rmSync(PACK)
  if (existsSync(LIB)) rmSync(LIB, { recursive: true, force: true })
}

// ---------- A. v1 → v2 migration ----------
reset()
writeFileSync(
  STATE,
  JSON.stringify({
    notes: [
      { text: '喜欢深夜写代码', kind: 'user', at: '2026-01-01T00:00:00.000Z' },
      { text: '周五回家', kind: 'relationship', at: '2026-01-02T00:00:00.000Z' },
    ],
    policy: { auto: true, eagerness: 'conservative', kinds: { user: false, relationship: true, self: true }, rule: '不要记录情绪' },
    maxNotes: 5,
    seed: '旧种子',
    scope: 'selected',
    sessions: ['s1'],
  }),
)
{
  const app = boot()
  const snap = await app.post({ action: 'limits', limits: {} })
  check('迁移：notes 类型映射', snap.memory.notes.some((n) => n.type === 'preference') && snap.memory.notes.some((n) => n.type === 'agreement'))
  check('迁移：conservative → low', snap.memory.notes.length === 2 && snap.memory.eagerness === 'low', snap.memory.eagerness)
  check('迁移：user 类别关掉 → 偏向 0', snap.memory.bias.preference === 0)
  check('迁移：准则进入 userRules', snap.persona.userRules === '不要记录情绪')
  check('迁移：seed 保留', snap.persona.seed === '旧种子')
  check('迁移：maxNotes 保留', snap.limits.maxNotes === 5)
  check('迁移：scope 归到全局', snap.scope === 'global' && snap.sessions.length === 0)
}

// ---------- B. fresh memory engine ----------
reset()
const app = boot()
check('初始只有种子', app.text().includes('测试种子'))
check('默认准则 high', app.text().includes('只记重要度 ≥2'))

const r1 = await app.note({ note: '主人喜欢深夜写代码', type: 'preference', importance: 4 })
check('新增记忆', r1.ok === true && r1.count === 1, JSON.stringify(r1))

const dup = await app.note({ note: '主人喜欢深夜写代码', type: 'preference', importance: 4 })
check('完全相同 → duplicate', dup.duplicate === true && dup.count === 1, JSON.stringify(dup))

const merged = await app.note({ note: '主人很喜欢深夜写代码', type: 'preference', importance: 5 })
check('相似 → 合并', merged.merged === true && merged.count === 1, JSON.stringify(merged))

const offBias = await app.note({ note: '某个事实', type: 'event', importance: 2 })
check('偏向为 1 仍可记（event 默认 1）', offBias.ok === true)

const snapBias = await app.post({ action: 'bias', bias: { fact: 2, preference: 3, event: 0, agreement: 2, self: 1 } })
check('把 event 偏向设为 0', snapBias.memory.bias.event === 0)
const blocked = await app.note({ note: '另一个事件', type: 'event', importance: 3 })
check('偏向 0 的类别拒绝写入', blocked.ok === false && blocked.reason === 'bias-off', JSON.stringify(blocked))

const forced = await app.post({ action: 'add', note: '手动添加的事件', type: 'event', importance: 3 })
check('手动添加可强制写入', forced.memory.notes.some((n) => n.text === '手动添加的事件'))
check('手动添加返回 last', forced.last && forced.last.ok === true)

check('注入包含记忆', app.text().includes('深夜写代码'))

// ---------- C. decay / strength / injection cap ----------
reset()
writeFileSync(
  STATE,
  JSON.stringify({
    version: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    scope: 'global',
    sessions: [],
    persona: { seed: '', current: '', userRules: '', selfEdit: { persona: 'off', bias: 'off', eagerness: 'off' }, proposal: null, history: [] },
    memory: {
      eagerness: 'middle',
      bias: { fact: 2, preference: 3, event: 1, agreement: 2, self: 1 },
      notes: [
        { id: 'A-2026-01-01-08-00-0001', type: 'preference', text: '三十天前记住的旧偏好', importance: 3, createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, accessCount: 0 },
        { id: 'A-2026-01-02-08-00-0001', type: 'preference', text: '刚刚记住的新偏好', importance: 3, createdAt: new Date().toISOString(), lastUsedAt: null, accessCount: 0 },
      ],
    },
    limits: { maxNotes: 40, injectCount: 1, injectChars: 900 },
  }),
)
const dec = boot()
const t1 = dec.text()
check('衰减：只注入 1 条（injectCount=1）', t1.split('\n- ').length === 2, t1.split('\n- ').length + '')
check('衰减：注入的是新的那条', t1.includes('刚刚记住') && !t1.includes('三十天前'), t1.slice(0, 200))

const snapAfter = await dec.post({ action: 'limits', limits: { maxNotes: 40, injectCount: 5, injectChars: 900 } })
const strength = snapAfter.memory.notes.find((n) => n.id === 'A-2026-01-02-08-00-0001')
check('强化：被注入后 accessCount 增加', strength.accessCount >= 1, JSON.stringify(strength))
check('强化：lastUsedAt 已写入', !!strength.lastUsedAt)

// ---------- D. trim ----------
reset()
const trimApp = boot()
await trimApp.post({ action: 'limits', limits: { maxNotes: 2, injectCount: 7, injectChars: 900 } })
await trimApp.post({ action: 'add', note: '第一条', type: 'fact', importance: 1 })
await trimApp.post({ action: 'add', note: '第二条', type: 'fact', importance: 1 })
const trimmed = await trimApp.post({ action: 'add', note: '第三条', type: 'fact', importance: 5 })
check('超过条数上限自动淘汰', trimmed.memory.notes.length === 2, JSON.stringify(trimmed.memory.notes.map((n) => n.text)))

// ---------- E. autonomy ----------
reset()
const auto = boot()
const denied = await auto.evolve({ target: 'persona', value: '新的人格文本' })
check('未授权时拒绝修改', denied.ok === false && denied.reason === 'not-allowed', JSON.stringify(denied))

await auto.post({ action: 'selfEdit', selfEdit: { persona: 'propose', bias: 'off', eagerness: 'off' } })
const proposed = await auto.evolve({ target: 'persona', value: '更简洁的人格', reason: '想少说两句' })
check('提案模式写入提案', proposed.ok === true && proposed.mode === 'propose', JSON.stringify(proposed))
let snap = await auto.post({ action: 'eagerness', value: 'middle' })
check('提案出现在快照里', snap.persona.proposal && snap.persona.proposal.target === 'persona')

snap = await auto.post({ action: 'proposal', decision: 'accept' })
check('接受提案后人格生效', snap.persona.current === '更简洁的人格' && snap.persona.effective === '更简洁的人格')
check('接受提案后写历史', snap.persona.history.length === 1 && snap.persona.proposal === null)
check('新人格进入提示词', auto.text().includes('更简洁的人格'))

await auto.post({ action: 'selfEdit', selfEdit: { persona: 'auto', bias: 'auto', eagerness: 'auto' } })
const direct = await auto.evolve({ target: 'eagerness', value: 'high', reason: '想多记点' })
check('自主模式直接生效', direct.ok === true && direct.mode === 'auto')
snap = await auto.post({ action: 'eagerness', value: 'high' })
check('自主修改已落盘', snap.memory.eagerness === 'high')

const longText = 'x'.repeat(1300)
const tooLong = await auto.evolve({ target: 'persona', value: longText })
check('人格长度上限', tooLong.ok === false && tooLong.reason === 'bad-length', JSON.stringify(tooLong))

const badBias = await auto.evolve({ target: 'bias', value: { fact: 'x' } })
check('偏向非法值被拒', badBias.ok === false && badBias.reason === 'bad-value')

const biasOk = await auto.evolve({ target: 'bias', value: { fact: 1, preference: 3, event: 2, agreement: 3, self: 0 } })
check('偏向可自主修改', biasOk.ok === true)

// ---------- F. API surface ----------
reset()
const api = boot()
const added = await api.post({ action: 'add', note: 'API 记忆', type: 'fact', importance: 2 })
const id = added.memory.notes[0].id
check('新记忆 id 格式', /^[AU]-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{4}$/.test(id))
check('手动添加标记为 user', added.memory.notes[0].origin === 'user')
const updated = await api.post({ action: 'update', id, text: 'API 记忆（改）', type: 'preference', importance: 5 })
check('API 更新记忆', updated.memory.notes[0].text === 'API 记忆（改）' && updated.memory.notes[0].importance === 5)
check('更新不改 id', updated.memory.notes[0].id === id)
const removed = await api.post({ action: 'delete', id })
const hidden = removed.memory.notes.find((n) => n.id === id)
check('API 删除记忆（软删除）', !!hidden && !!hidden.deletedAt && removed.alive === 0)
const restored = await api.post({ action: 'restore', id })
const back = restored.memory.notes.find((n) => n.id === id)
check('API 恢复记忆', !!back && !back.deletedAt && restored.alive === 1)
await api.post({ action: 'delete', id })

await api.post({ action: 'add', note: '甲', type: 'fact', importance: 3 })
await api.post({ action: 'add', note: '乙', type: 'fact', importance: 3 })
const cleared = await api.post({ action: 'clear' })
check('API 清空记忆', cleared.memory.notes.length === 0)

const scoped = await api.post({ action: 'scope', scope: 'selected', sessions: ['s1'] })
check('API 保存作用范围', scoped.scope === 'selected')
check('指定会话内有人格', api.text('s1').includes('测试种子'))
check('其他会话无人格', api.text('s2') === '')

const persona = await api.post({ action: 'persona', seed: '改过的种子', userRules: '不要记录情绪' })
check('API 保存种子与准则', persona.persona.seed === '改过的种子' && persona.persona.userRules === '不要记录情绪')
await api.post({ action: 'scope', scope: 'global', sessions: [] })
check('准则进入提示词', api.text('s1').includes('不要记录情绪'))

// rollback
await api.post({ action: 'selfEdit', selfEdit: { persona: 'auto', bias: 'off', eagerness: 'off' } })
await api.evolve({ target: 'persona', value: '临时人格', reason: '测试' })
let s2 = await api.post({ action: 'eagerness', value: 'middle' })
const idx = s2.persona.history.length - 1
s2 = await api.post({ action: 'rollback', index: idx })
check('历史回滚恢复原人格', s2.persona.current !== '临时人格', s2.persona.current)

// ---------- G. storage & audit ----------
reset()
const st = boot()
await st.post({ action: 'add', note: '审计目标', type: 'fact', importance: 2 })
const logFiles = existsSync(LOGS) ? readdirSync(LOGS).filter((f) => f.startsWith('audit-')) : []
check('审计日志已写入', logFiles.length > 0, JSON.stringify(logFiles))
const logText = logFiles.length ? readFileSync(join(LOGS, logFiles[0]), 'utf8') : ''
check('审计含 action', logText.includes('"action":"add"'))
check('审计含 target', logText.includes('"target"'))

const extBoot = boot(STATE, { externalDir: EXT })
await extBoot.post({ action: 'add', note: '外部镜像目标', type: 'fact', importance: 2 })
check('外部镜像已生成', existsSync(join(EXT, 'state.json')))
const extJson = existsSync(join(EXT, 'state.json')) ? JSON.parse(readFileSync(join(EXT, 'state.json'), 'utf8')) : null
const extNotes = extJson ? Object.values(extJson.folders || {}).flatMap((f) => f.notes || []) : []
check('镜像内容含记忆', extNotes.some((n) => n.text.includes('外部镜像')))
const stSnap = await extBoot.post({ action: 'storage', externalDir: '' })
check('存储状态可读', !!stSnap.storageStatus && stSnap.storageStatus.localFile === STATE)

const packBoot = boot()
const exported = await packBoot.post({ action: 'export', file: PACK })
check('导出人格包', existsSync(PACK), exported.exported || '')
const before = await packBoot.post({ action: 'clear' })
check('清空后为 0', before.alive === 0)
const imported = await packBoot.post({ action: 'import', file: PACK })
check('导入恢复记忆', imported.alive > 0, String(imported.alive))
const pcur = await packBoot.post({ action: 'persona', current: '手动人格' })
check('手动保存当前人格', pcur.persona.effective === '手动人格', pcur.persona.effective)

// ---------- H. 积极度三档与 high 条件 ----------
reset()
const g = boot()
await g.post({ action: 'eagerness', value: 'high', rule: { minImportance: 4, types: ['preference'], maxPerTurn: 1 } })
const gType = await g.note({ note: '一件小事', type: 'event', importance: 1 })
check('high：类型不在范围 → 不记', gType.ok === false && gType.reason === 'type-off', JSON.stringify(gType))
const gLow = await g.note({ note: '偏好但重要度不够', type: 'preference', importance: 2 })
check('high：低于门槛 → 不记', gLow.ok === false && gLow.reason === 'below-threshold', JSON.stringify(gLow))
const gOk = await g.note({ note: '喜欢喝冰美式', type: 'preference', importance: 4 })
check('high：符合条件 → 记下', gOk.ok === true && gOk.count === 1, JSON.stringify(gOk))
const gForce = await g.post({ action: 'add', note: '手动加的边角料', type: 'event', importance: 1 })
check('手动添加绕过条件', gForce.alive === 2, String(gForce.alive))
await g.post({ action: 'eagerness', value: 'max' })
const gMax = await g.note({ note: 'max 档随便记', type: 'event', importance: 1 })
check('max 档不受条件限制', gMax.ok === true, JSON.stringify(gMax))

// ---------- I. 多灵魂与记忆文件夹 ----------
reset()
const sg = boot()
const s0 = await sg.post({ action: 'limits', limits: {} })
check('初始只有一个灵魂', s0.souls.length === 1 && s0.folders.length === 1, JSON.stringify(s0.souls))
const made2 = await sg.post({ action: 'soul.create', name: '第二个' })
check('新建灵魂', made2.souls.length === 2 && made2.souls.some((x) => x.name === '第二个'))
const soul2 = made2.souls.find((x) => x.name === '第二个')
check('新建后自动切换', made2.activeSoulId === soul2.id)
const n2 = await sg.post({ action: 'add', note: '第二个灵魂的记忆', type: 'fact', importance: 3 })
check('记进当前灵魂的文件夹', n2.alive === 1, String(n2.alive))
await sg.post({ action: 'soul.select', id: s0.souls[0].id })
const backHome = await sg.post({ action: 'limits', limits: {} })
check('切回原灵魂后记忆隔离', backHome.alive === 0, String(backHome.alive))
const joined = await sg.post({ action: 'soul.create', name: '组员', folderId: soul2.folderId })
const sharedFolder = joined.folders.find((f) => f.id === soul2.folderId)
check('加入同一文件夹即组共享', sharedFolder && sharedFolder.soulIds.length === 2, JSON.stringify(sharedFolder))
const delOne = await sg.post({ action: 'soul.delete', id: soul2.id })
check('删除非唯一灵魂', delOne.souls.length === 2, String(delOne.souls.length))
const lastSoulId = delOne.souls[0].id
await sg.post({ action: 'soul.delete', id: delOne.souls[1].id })
const cantDeleteLast = await sg.post({ action: 'soul.delete', id: lastSoulId })
check('最后一个灵魂不能删', cantDeleteLast.ok === false && cantDeleteLast.reason === 'last-soul', JSON.stringify(cantDeleteLast))

// ---------- J. 八个性格滑杆 ----------
reset()
const tj = boot()
await tj.post({ action: 'persona', traits: { xi: 5, nu: 8, ai: 5, le: 5, ju: 5, e: 1, ai2: 5, yu: 5 } })
const tText = tj.text()
check('特质：极端值用强化措辞', tText.includes('一点就着'), tText.slice(0, 120))
check('特质：反向极端用强化措辞', tText.includes('几乎不刻薄'))
check('特质：中性的不写进提示词', !tText.includes('爱笑'))
const tMid = await tj.post({ action: 'persona', traits: { xi: 5, nu: 5, ai: 5, le: 4, ju: 5, e: 5, ai2: 5, yu: 5 } })
check('特质：温和偏离用常规措辞', tj.text().includes('不爱说笑'), tj.text().slice(0, 120))
const tSnap = await tj.post({ action: 'persona', traits: { xi: 3 } })
check('特质：未给的默认 5', !!tSnap.persona.traits && tSnap.persona.traits.xi === 3 && tSnap.persona.traits.nu === 5, JSON.stringify(tSnap.persona.traits))

// ---------- K. 会话即智能体 / 勾选成组 ----------
reset()
const sk = boot()
const k1 = await sk.post({ action: 'soul.ensure', sessionId: 'sess-a' })
check('ensure：按会话建灵魂', k1.souls.some((s) => (s.sessions || []).includes('sess-a')))
await sk.post({ action: 'add', note: 'A 会话的记忆', type: 'fact', importance: 3 })
const k2 = await sk.post({ action: 'soul.ensure', sessionId: 'sess-b' })
check('ensure：第二个会话独立', k2.souls.filter((s) => (s.sessions || []).length).length === 2, JSON.stringify(k2.souls.map((s) => s.sessions)))
await sk.post({ action: 'add', note: 'B 会话的记忆', type: 'fact', importance: 3 })
const groupedK = await sk.post({ action: 'soul.group', sessionIds: ['sess-a', 'sess-b'] })
const sharedK = groupedK.folders.find((f) => f.soulIds.length === 2)
check('成组：两会话共用一个文件夹', !!sharedK, JSON.stringify(groupedK.folders))
check('成组：记忆合并', sharedK && sharedK.notes === 2, JSON.stringify(sharedK))
const afterK = await sk.post({ action: 'limits', limits: {} })
check('成组后两个会话看到同样的记忆', afterK.alive === 2, String(afterK.alive))
const unK = await sk.post({ action: 'soul.ungroup', sessionId: 'sess-b' })
const withNotes = unK.folders.filter((f) => f.notes > 0)
check('拆组：各自独立', withNotes.length === 2, JSON.stringify(withNotes))
const needTwo = await sk.post({ action: 'soul.group', sessionIds: ['sess-a'] })
check('成组：少于两个会话被拒', needTwo.ok === false && needTwo.reason === 'need-two')

// ---------- L. v2.1：编号跨文件夹唯一 / 解散组 / 指名绑定 ----------
reset()
const sl = boot()
await sl.post({ action: 'soul.ensure', sessionId: 'sess-x' })
await sl.post({ action: 'add', note: 'X 的第一条', type: 'fact', importance: 3 })
await sl.post({ action: 'soul.create', name: 'Y' })
await sl.post({ action: 'add', note: 'Y 的第一条', type: 'fact', importance: 3 })
const raw = JSON.parse(readFileSync(STATE, 'utf8'))
const allIds = Object.values(raw.folders).flatMap((f) => f.notes.map((n) => n.id))
check('编号跨文件夹不重复', new Set(allIds).size === allIds.length, JSON.stringify(allIds))

const groupedL = await sl.post({ action: 'soul.group', sessionIds: ['sess-x', 'sess-y'] })
const sharedL = groupedL.folders.find((f) => f.soulIds.length === 2)
const dissolved = await sl.post({ action: 'group.dissolve', folderId: sharedL.id })
const groupsLeft = dissolved.folders.filter((f) => f.soulIds.length > 1)
check('解散组：不再有共享文件夹', groupsLeft.length === 0, JSON.stringify(dissolved.folders))
check('解散组：记忆留在留存者手里', dissolved.folders.some((f) => f.notes >= 1), JSON.stringify(dissolved.folders))
const rawAfterDissolve = JSON.parse(readFileSync(STATE, 'utf8'))
const idsAfterDissolve = Object.values(rawAfterDissolve.folders).flatMap((f) => f.notes.map((n) => n.id))
check('解散组后编号仍唯一', new Set(idsAfterDissolve).size === idsAfterDissolve.length, JSON.stringify(idsAfterDissolve))

const unUn = await sl.post({ action: 'soul.ungroup', sessionId: 'sess-y' })
const rawUngroup = JSON.parse(readFileSync(STATE, 'utf8'))
const idsUngroup = Object.values(rawUngroup.folders).flatMap((f) => f.notes.map((n) => n.id))
check('拆组复制记忆时重新发号', new Set(idsUngroup).size === idsUngroup.length, JSON.stringify(idsUngroup))

reset()
const sb = boot()
const sbCreated = await sb.post({ action: 'soul.create', name: '待绑定的她' })
const freeId = sbCreated.souls.find((s) => s.name === '待绑定的她').id
const boundSb = await sb.post({ action: 'soul.ensure', sessionId: 'sess-z', soulId: freeId })
const bindTarget = boundSb.souls.find((s) => s.id === freeId)
check('指名绑定：会话挂到指定灵魂', !!bindTarget && (bindTarget.sessions || []).includes('sess-z'), JSON.stringify(bindTarget))
check('指名绑定：不会多建灵魂', boundSb.souls.length === 2, String(boundSb.souls.length))


{
// ---------- M. v2.2 文件记忆库 ----------
reset()
const sm = boot()
await sm.note({ note: '文件模式的第一条记忆', type: 'fact', importance: 3 })
const switched = await sm.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
check('切到文件模式', switched.ok === true && switched.library.mode === 'files', JSON.stringify(switched.library))
const notesDir = join(LIB, 'notes')
const mdFiles = existsSync(notesDir) ? readdirSync(notesDir).filter((f) => f.endsWith('.md')) : []
check('每条记忆一个文件', mdFiles.length === 1, JSON.stringify(mdFiles))
const rawState = readFileSync(STATE, 'utf8')
check('state.json 不再存正文', !rawState.includes('文件模式的第一条记忆'))
const hit = await sm.get('/soul-grow/api/search?q=' + encodeURIComponent('文件模式'))
check('搜索命中关键词', hit.ok && hit.hits.length === 1, JSON.stringify(hit).slice(0, 160))
const hitById = await sm.get('/soul-grow/api/search?q=' + encodeURIComponent(mdFiles[0].replace('.md', '')))
check('搜索命中编号', hitById.ok && hitById.hits.length === 1)
const del = await sm.post({ action: 'delete', id: mdFiles[0].replace('.md', '') })
const trashFiles = existsSync(join(LIB, '.deleted')) ? readdirSync(join(LIB, '.deleted')) : []
check('删除后文件进回收站', trashFiles.length === 1, JSON.stringify(trashFiles))
const back = await sm.post({ action: 'restore', id: mdFiles[0].replace('.md', '') })
const backFiles = readdirSync(notesDir).filter((f) => f.endsWith('.md'))
check('恢复后文件回来', backFiles.length === 1)
const rebuilt = await sm.post({ action: 'files.rebuild' })
check('重建索引不丢记忆', rebuilt.alive === 1 && rebuilt.rebuilt >= 1, JSON.stringify(rebuilt).slice(0, 120))
const sm2 = boot()
check('重启后从文件库读回记忆', sm2.sections[0].text({}).includes('文件模式的第一条记忆'))
const snap2 = await sm2.post({ action: 'limits', limits: {} })
check('重启后记忆数一致', snap2.alive === 1, String(snap2.alive))
}


// ---------- N. 排行视图（Top15 / 最低5）----------
{
  reset()
  const sn = boot()
  for (let i = 1; i <= 22; i++) {
    await sn.post({ action: 'add', note: '排行测试第 ' + i + ' 条 ' + Math.random().toString(36).slice(2, 12), type: 'fact', importance: (i % 5) + 1 })
  }
  const rr = await sn.get('/soul-grow/api/rank?top=15&bottom=5')
  check('排行：返回成功', rr.ok === true && rr.total === 22, JSON.stringify({ ok: rr.ok, total: rr.total }))
  check('排行：最高 15 条', (rr.top || []).length === 15, String((rr.top || []).length))
  check('排行：最低 5 条', (rr.bottom || []).length === 5, String((rr.bottom || []).length))
  const desc = rr.top.every((n, i) => i === 0 || rr.top[i - 1].score >= n.score)
  check('排行：最高组按分数降序', desc)
  const asc = rr.bottom.every((n, i) => i === 0 || rr.bottom[i - 1].score <= n.score)
  check('排行：最低组按分数升序', asc)
  const overlap = rr.top.some((a) => rr.bottom.some((b) => b.id === a.id))
  check('排行：两组不重复', !overlap)
}

// ---------- O. 删除 / 淘汰不复活（文件模式）----------
{
  reset()
  const so = boot()
  await so.post({ action: 'add', note: '复活测试甲 ' + Math.random().toString(36).slice(2, 8), type: 'fact', importance: 3 })
  await so.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const notesPath = join(LIB, 'notes')
  const before = readdirSync(notesPath).filter((f) => f.endsWith('.md'))
  check('文件模式：先有 1 个文件', before.length === 1, String(before.length))
  const delId = before[0].replace('.md', '')
  await so.post({ action: 'delete', id: delId })
  check('删除后 notes 目录已空', readdirSync(notesPath).filter((f) => f.endsWith('.md')).length === 0)
  const afterDel = await so.post({ action: 'files.rebuild' })
  check('删除后重建索引不复活', afterDel.alive === 0, String(afterDel.alive))
  check('删除后重建仍是空目录', readdirSync(notesPath).filter((f) => f.endsWith('.md')).length === 0)

  // 淘汰：上限 2，写 3 条，重建后不能超过 2
  reset()
  const so2 = boot()
  await so2.post({ action: 'limits', limits: { maxNotes: 2 } })
  for (let i = 0; i < 3; i++) {
    await so2.post({ action: 'add', note: '淘汰测试 ' + i + ' ' + Math.random().toString(36).slice(2, 8), type: 'fact', importance: 3 })
  }
  await so2.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const afterTrim = await so2.post({ action: 'files.rebuild' })
  check('淘汰后重建不复活', afterTrim.alive <= 2, String(afterTrim.alive))
  check('淘汰后文件数与内存一致', readdirSync(join(LIB, 'notes')).filter((f) => f.endsWith('.md')).length === afterTrim.alive, String(afterTrim.alive))
}

// ---------- P. 配置镜像目录守卫 ----------
{
  reset()
  const sp = boot()
  await sp.post({ action: 'add', note: '守卫测试 ' + Math.random().toString(36).slice(2, 8), type: 'fact', importance: 2 })
  await sp.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const rejectInside = await sp.post({ action: 'storage', externalDir: join(LIB, 'notes') })
  check('拒绝把镜像放进记忆库内部', rejectInside.ok === false && rejectInside.reason === 'inside-library', JSON.stringify(rejectInside).slice(0, 100))
  const rejectRoot = await sp.post({ action: 'storage', externalDir: LIB })
  check('拒绝把镜像设成记忆库根目录', rejectRoot.ok === false && rejectRoot.reason === 'inside-library')
  const parent = join(LIB, '..')
  const rejectParent = await sp.post({ action: 'storage', externalDir: parent })
  check('拒绝把镜像设成记忆库父目录', rejectParent.ok === false && rejectParent.reason === 'inside-library', JSON.stringify(rejectParent).slice(0, 100))
  const okDir = await sp.post({ action: 'storage', externalDir: EXT })
  check('正常的独立目录可以设置', okDir.ok !== false && okDir.storage && okDir.storage.externalDir === EXT)
}
console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
