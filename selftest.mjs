// Unit test for dsh-soul-grow v2: migration, memory engine, decay, bias, autonomy, API, storage.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { EventEmitter } from 'node:events'
import { apply } from './index.js'

// 测试目录跟着插件目录走，换机器 / 换路径都不用改
const DIR = join(fileURLToPath(new URL('.', import.meta.url)), '.selftest')
mkdirSync(DIR, { recursive: true })
// 关键隔离：默认 DSH_HOME 指到测试目录，任何"默认路径"都不会落到真实记忆库
process.env.DSH_HOME = DIR
const STATE = DIR + '/.test-state.json'
const LOGS = DIR + '/.test-logs'
const EXT = DIR + '/.test-ext'
const PACK = DIR + '/.test-pack.dshpersona'
const LIB = DIR + '/.test-lib'
const LIB2 = DIR + '/.test-lib2'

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

/** 从快照里取某个记忆文件夹的库根目录（库目录名是可读名，不是 folderId） */
const libRootOf = (snap, folderId) => {
  const list = (snap && snap.library && snap.library.libraries) || []
  const hit = list.find((x) => x.folderId === folderId)
  return (hit && hit.root) || join(LIB, folderId)
}

/** 递归找 .md；folderName 给定时只收「所在目录名等于它」的文件（notes / .deleted） */
const mdUnder = (root, folderName) => {
  const out = []
  const visit = (d) => {
    let es = []
    try {
      es = readdirSync(d, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of es) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (!e.name.startsWith('.legacy')) visit(p) // 归档目录不算进当前库
      } else if (e.name.endsWith('.md')) {
        const parent = p.split(/[\\/]/).slice(-2)[0]
        if (!folderName || parent === folderName) out.push(p)
      }
    }
  }
  visit(root)
  return out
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
  if (existsSync(LIB2)) rmSync(LIB2, { recursive: true, force: true })
  const HOME_T = DIR + '/.test-home'
  if (existsSync(HOME_T)) rmSync(HOME_T, { recursive: true, force: true })
  const BK_T = DIR + '/.test-backup'
  if (existsSync(BK_T)) rmSync(BK_T, { recursive: true, force: true })
  // DSH_HOME 指到测试目录后，默认数据目录也在里面，一并清掉
  const DEF_HOME = DIR + '/soul-grow'
  if (existsSync(DEF_HOME)) rmSync(DEF_HOME, { recursive: true, force: true })
  // 搬家时改名的旧库备份（.test-lib.old-*）也一并清掉
  try {
    for (const name of readdirSync(DIR)) {
      if (name.startsWith('.test-lib.old-')) rmSync(join(DIR, name), { recursive: true, force: true })
    }
  } catch {}
}

// ---------- A0. 全新安装的默认值（用户端首装体验）----------
{
  reset()
  const s0 = boot(STATE, { seed: '' })
  const snap0 = await s0.post({ action: 'limits', limits: {} })
  check(
    '全新安装：默认种子是中性助手（不是私人角色卡）',
    snap0.persona.seed.includes('可靠') && !snap0.persona.seed.includes('女仆'),
    String(snap0.persona.seed).slice(0, 30),
  )
  check('全新安装：默认 JSON 模式，不擅自建库', snap0.library.mode === 'json')
  check('全新安装：记忆为空', snap0.alive === 0)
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

// ---------- E. autonomy（自改：触发条件 + 硬门槛）----------
reset()
const auto = boot()
const denied = await auto.evolve({ target: 'persona', value: '新的人格文本' })
check('未授权时拒绝修改', denied.ok === false && denied.reason === 'not-allowed', JSON.stringify(denied))
check('未授权时提示词不写自改', !auto.text().includes('关于自改'))

// 改偏向/积极度需要素材：先攒 3 条记忆
const e1 = await auto.post({ action: 'add', note: '主人要结论先行，不喜欢绕', type: 'preference', importance: 3 })
await auto.post({ action: 'add', note: '主人喜欢短句', type: 'preference', importance: 3 })
await auto.post({ action: 'add', note: '主人晚上在线', type: 'fact', importance: 2 })
const noteId = e1.memory.notes[0].id

await auto.post({ action: 'selfEdit', selfEdit: { persona: 'propose', bias: 'off', eagerness: 'off' } })
check('授权后提示词写清自改时机', auto.text().includes('关于自改') && auto.text().includes('只记记忆'))

const noReason = await auto.evolve({ target: 'persona', value: '更简洁的人格' })
check('无理由被拒', noReason.ok === false && noReason.reason === 'need-reason', JSON.stringify(noReason))
const weak = await auto.evolve({ target: 'persona', value: '更简洁的人格', reason: '想少说两句' })
check('理由缺证据被拒', weak.ok === false && weak.reason === 'need-evidence', JSON.stringify(weak))

const proposed = await auto.evolve({ target: 'persona', value: '更简洁的人格', reason: '记忆 ' + noteId + ' 说主人要结论先行' })
check('提案模式写入提案', proposed.ok === true && proposed.mode === 'propose', JSON.stringify(proposed))
let snap = await auto.post({ action: 'eagerness', value: 'middle' })
check('提案出现在快照里', snap.persona.proposal && snap.persona.proposal.target === 'persona')

snap = await auto.post({ action: 'proposal', decision: 'accept' })
check('接受提案后人格生效', snap.persona.current === '更简洁的人格' && snap.persona.effective === '更简洁的人格')
check('接受提案后写历史', snap.persona.history.length === 1 && snap.persona.proposal === null)
check('新人格进入提示词', auto.text().includes('更简洁的人格'))

// 小步：人格只能追加
const rewrite = await auto.evolve({ target: 'persona', value: '完全不同的人格', reason: '记忆 ' + noteId + ' 说要短' })
check('人格不能整段重写', rewrite.ok === false && rewrite.reason === 'too-large', JSON.stringify(rewrite))
const bigAdd = await auto.evolve({
  target: 'persona',
  value: '更简洁的人格' + 'x'.repeat(201),
  reason: '记忆 ' + noteId + ' 说要短',
})
check('人格追加超 200 字被拒', bigAdd.ok === false && bigAdd.reason === 'too-large')
const appended = await auto.evolve({
  target: 'persona',
  value: '更简洁的人格。再加一句：少用感叹号。',
  reason: '记忆 ' + noteId + ' 说要短',
})
check('人格可以追加一句', appended.ok === true, JSON.stringify(appended))

// 自主档：相邻档、冷却、幅度
await auto.post({ action: 'selfEdit', selfEdit: { persona: 'auto', bias: 'auto', eagerness: 'auto' } })
const direct = await auto.evolve({ target: 'eagerness', value: 'max', reason: '记忆 ' + noteId + ' 显示喜欢短句，想少记点' })
check('自主模式直接生效', direct.ok === true && direct.mode === 'auto', JSON.stringify(direct))
snap = await auto.post({ action: 'eagerness', value: 'max' })
check('自主修改已落盘', snap.memory.eagerness === 'max')
const freq = await auto.evolve({ target: 'eagerness', value: 'high', reason: '记忆 ' + noteId + ' 又想多记点' })
check('同一目标 24 小时内冷却', freq.ok === false && freq.reason === 'too-frequent', JSON.stringify(freq))

const jump = await auto.evolve({
  target: 'bias',
  value: { fact: 0, preference: 3, event: 1, agreement: 2, self: 1 },
  reason: '记忆 ' + noteId + ' 说事实不重要',
})
check('偏向一次只能挪一格', jump.ok === false && jump.reason === 'too-large', JSON.stringify(jump))
const badBias = await auto.evolve({ target: 'bias', value: { fact: 'x' } })
check('偏向非法值被拒', badBias.ok === false && badBias.reason === 'bad-value')
const biasOk = await auto.evolve({
  target: 'bias',
  value: { fact: 1, preference: 3, event: 1, agreement: 2, self: 1 },
  reason: '记忆 ' + noteId + ' 说事实不重要',
})
check('偏向可小幅修改', biasOk.ok === true, JSON.stringify(biasOk))

const longText = 'x'.repeat(1300)
const tooLong = await auto.evolve({ target: 'persona', value: longText })
check('人格长度上限', tooLong.ok === false && tooLong.reason === 'bad-length', JSON.stringify(tooLong))

// 素材不足：全新实例没有记忆，不能改偏向
reset()
const thin = boot()
await thin.post({ action: 'selfEdit', selfEdit: { persona: 'off', bias: 'auto', eagerness: 'off' } })
const noMaterial = await thin.evolve({
  target: 'bias',
  value: { fact: 1, preference: 2, event: 1, agreement: 2, self: 1 },
  reason: '记忆 U-2026-12-01-10-00-0001 说事实不重要',
})
check('素材不足时拒绝改偏向', noMaterial.ok === false && noMaterial.reason === 'need-evidence', JSON.stringify(noMaterial))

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
const evo = await api.evolve({ target: 'persona', value: '临时人格', reason: '用户原话说「测试一下回滚」' })
check('自主自改成功并写历史', evo.ok === true && evo.mode === 'auto', JSON.stringify(evo))
let s2 = await api.post({ action: 'eagerness', value: 'middle' })
check('历史里有这次自改', s2.persona.history.length >= 1, String(s2.persona.history.length))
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
const humanFiles = existsSync(LOGS) ? readdirSync(LOGS).filter((f) => f.startsWith('纯文本-')) : []
check('纯文本日志已写入', humanFiles.length > 0, JSON.stringify(humanFiles))
const humanText = humanFiles.length ? readFileSync(join(LOGS, humanFiles[0]), 'utf8') : ''
check('纯文本日志是人话', humanText.includes('新增记忆'), humanText.split('\n')[0] || '')
check('纯文本日志带时间', /^\ufeff?\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\s{2}我/.test(humanText), JSON.stringify(humanText.slice(0, 40)))
check('纯文本日志不进 jsonl 体积', humanText.length > 0 && logText.length > 0)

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
const libFid = switched.folders[0].id
const libRootM = libRootOf(switched, libFid)
check('一库一文件夹：库目录用可读名字', existsSync(join(libRootM, 'notes')) && !/^f[0-9a-z]{1,8}$/.test(libRootM.split(/[\\\\/]/).pop()), libRootM)
const notesDir = join(libRootM, 'notes')
const mdFiles = existsSync(notesDir) ? readdirSync(notesDir).filter((f) => f.endsWith('.md')) : []
check('每条记忆一个文件', mdFiles.length === 1, JSON.stringify(mdFiles))
const rawState = readFileSync(STATE, 'utf8')
check('state.json 不再存正文', !rawState.includes('文件模式的第一条记忆'))
const hit = await sm.get('/soul-grow/api/search?q=' + encodeURIComponent('文件模式'))
check('搜索命中关键词', hit.ok && hit.hits.length === 1, JSON.stringify(hit).slice(0, 160))
const hitById = await sm.get('/soul-grow/api/search?q=' + encodeURIComponent(mdFiles[0].replace('.md', '')))
check('搜索命中编号', hitById.ok && hitById.hits.length === 1)
const del = await sm.post({ action: 'delete', id: mdFiles[0].replace('.md', '') })
const trashFiles = existsSync(join(libRootM, '.deleted')) ? readdirSync(join(libRootM, '.deleted')) : []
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
  const oMode = await so.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const notesPath = join(libRootOf(oMode, oMode.folders[0].id), 'notes')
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
  const oMode2 = await so2.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const afterTrim = await so2.post({ action: 'files.rebuild' })
  check('淘汰后重建不复活', afterTrim.alive <= 2, String(afterTrim.alive))
  check('淘汰后文件数与内存一致', mdUnder(LIB, 'notes').length === afterTrim.alive, String(afterTrim.alive))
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
// ---------- Q. 记忆库搬家 ----------
{
  reset()
  const rnd = () => Math.random().toString(36).slice(2, 8)
  const sq = boot()
  await sq.post({ action: 'add', note: '搬家测试甲 ' + rnd(), type: 'fact', importance: 3 })
  await sq.post({ action: 'add', note: '搬家测试乙 ' + rnd(), type: 'preference', importance: 4 })
  const qMode = await sq.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const qFid = qMode.folders[0].id
  const beforeCount = mdUnder(LIB, 'notes').length

  const same = await sq.post({ action: 'files.migrate', targetDir: LIB })
  check('搬家：拒绝原地', same.ok === false && same.reason === 'same-dir', JSON.stringify(same).slice(0, 100))
  const nested = await sq.post({ action: 'files.migrate', targetDir: join(LIB, 'sub') })
  check('搬家：拒绝目标在库内部', nested.ok === false && nested.reason === 'nested', JSON.stringify(nested).slice(0, 100))
  const rel = await sq.post({ action: 'files.migrate', targetDir: 'relative-dir' })
  check('搬家：拒绝相对路径', rel.ok === false && rel.reason === 'relative')
  mkdirSync(LIB2, { recursive: true })
  writeFileSync(join(LIB2, 'someone.txt'), 'not mine')
  const notEmpty = await sq.post({ action: 'files.migrate', targetDir: LIB2 })
  check('搬家：拒绝非空目标', notEmpty.ok === false && notEmpty.reason === 'not-empty', JSON.stringify(notEmpty).slice(0, 100))
  check('搬家：拒绝后原库没被动', mdUnder(LIB, 'notes').length === beforeCount)
  rmSync(LIB2, { recursive: true, force: true })

  const moved = await sq.post({ action: 'files.migrate', targetDir: LIB2 })
  check('搬家：迁移成功', moved.ok === true && moved.library.root === resolve(LIB2), JSON.stringify(moved.library || moved).slice(0, 140))
  check('搬家：目标条数一致', mdUnder(LIB2, 'notes').length === beforeCount, String(beforeCount))
  check('搬家：旧目录改名保留', !!(moved.migration && moved.migration.keptAt) && existsSync(moved.migration.keptAt))
  check('搬家：原库位置已不在', !existsSync(LIB))
  check('搬家：召回仍能读到', sq.sections[0].text({}).includes('搬家测试甲'))

  const sq2 = boot()
  const re = await sq2.post({ action: 'limits', limits: {} })
  check('搬家：重启后从新库读回', re.alive === beforeCount && sq2.sections[0].text({}).includes('搬家测试甲'), String(re.alive))
  const again = await sq2.post({ action: 'files.migrate', targetDir: join(LIB2, 'inside') })
  check('搬家：换库后仍守卫库内', again.ok === false && again.reason === 'nested', JSON.stringify(again).slice(0, 100))

  reset() // 收尾：别把搬家出来的旧库备份留在测试目录里
}

// ---------- R. 一库一文件夹：单智能体 / 智能体组 ----------
{
  reset()
  const rnd = () => Math.random().toString(36).slice(2, 8)
  const sr = boot()
  const base = await sr.post({ action: 'limits', limits: {} })
  const fidA = base.folders[0].id
  await sr.post({ action: 'add', note: '甲的库 ' + rnd(), type: 'fact', importance: 3 })

  const madeB = await sr.post({ action: 'soul.create', name: '乙' })
  const soulB = madeB.souls.find((s) => s.name === '乙')
  await sr.post({ action: 'soul.select', id: soulB.id })
  await sr.post({ action: 'add', note: '乙的库 ' + rnd(), type: 'fact', importance: 3 })

  // 丙 与 乙 同组（同一个记忆文件夹 = 同一个库）
  const madeC = await sr.post({ action: 'soul.create', name: '丙', folderId: soulB.folderId })
  const soulC = madeC.souls.find((s) => s.name === '丙')
  await sr.post({ action: 'soul.select', id: soulC.id })
  await sr.post({ action: 'add', note: '丙的库 ' + rnd(), type: 'fact', importance: 3 })

  const rm = await sr.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  check('一库一文件夹：每个记忆文件夹一个库目录', (rm.library.libraries || []).length === 2, JSON.stringify((rm.library.libraries || []).map((x) => x.root)))
  const libA = libRootOf(rm, fidA)
const libB = libRootOf(rm, soulB.folderId)
check('一库一文件夹：根下就是库目录', !existsSync(join(LIB, 'notes')) && existsSync(join(libA, 'notes')), JSON.stringify(readdirSync(LIB)))
  check('一库一文件夹：甲库 1 条', mdUnder(libA, 'notes').length === 1, String(mdUnder(libA, 'notes').length))
  check('一库一文件夹：组库 2 条', mdUnder(libB, 'notes').length === 2, String(mdUnder(libB, 'notes').length))
  check('一库一文件夹：三个库文件总数为 3', mdUnder(LIB, 'notes').length === 3, String(mdUnder(LIB, 'notes').length))
  check('一库一文件夹：当前智能体只读到自己的 2 条', rm.alive === 2, String(rm.alive))

  const hits = await sr.get('/soul-grow/api/search?q=' + encodeURIComponent('乙的库'))
  check('搜索跨库命中', hits.ok && hits.hits.length === 1, JSON.stringify(hits).slice(0, 120))
  check('搜索命中带库名', !!(hits.hits[0] && hits.hits[0].folderName), JSON.stringify(hits.hits[0] || {}))

  const sr2 = boot()
  const snapR = await sr2.post({ action: 'limits', limits: {} })
  check('一库一文件夹：重启后当前库 2 条', snapR.alive === 2, String(snapR.alive))
  check('一库一文件夹：重启后另一库还在', mdUnder(libA, 'notes').length === 1, String(mdUnder(libA, 'notes').length))
  reset()
}

// ---------- S. 旧版单库自动拆分 ----------
{
  reset()
  const s1 = boot()
  await s1.post({ action: 'add', note: '旧库甲 ' + Math.random().toString(36).slice(2, 8), type: 'fact', importance: 3 })
  await s1.post({ action: 'add', note: '旧库乙 ' + Math.random().toString(36).slice(2, 8), type: 'preference', importance: 3 })
  const sm = await s1.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const fid = sm.folders[0].id
  const libDir = libRootOf(sm, fid)

  // 手工还原成旧版布局：<根>/notes 平铺 + <根>/.index + <根>/.deleted
  mkdirSync(join(LIB, 'notes'), { recursive: true })
  mkdirSync(join(LIB, '.index'), { recursive: true })
  mkdirSync(join(LIB, '.deleted'), { recursive: true })
  const files = readdirSync(join(libDir, 'notes'))
  const entries = []
  for (const f of files) {
    copyFileSync(join(libDir, 'notes', f), join(LIB, 'notes', f))
    entries.push({
      id: f.replace('.md', ''),
      folder: fid,
      type: 'fact',
      importance: 3,
      createdAt: null,
      sessionId: null,
      origin: 'agent',
      summary: null,
      text: '',
      accessCount: 0,
      lastUsedAt: null,
      deletedAt: null,
    })
  }
  const trashName = 'A-2026-12-02-10-00-0001.md'
  writeFileSync(
    join(LIB, '.deleted', trashName),
    '---\nid: ' + trashName.replace('.md', '') + '\ntype: fact\nimportance: 3\ncreatedAt: 2026-12-02T02:00:00.000Z\nfolder: ' + fid + '\n---\n\n旧回收站条目\n',
  )
  writeFileSync(join(LIB, '.index', 'notes.jsonl'), entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  rmSync(libDir, { recursive: true, force: true })

  const s2 = boot() // 启动 → 自动拆分
  const snapS = await s2.post({ action: 'limits', limits: {} })
  check('旧库拆分：记忆条数没丢', snapS.alive === 2, String(snapS.alive))
  check('旧库拆分：落到文件夹库', mdUnder(libRootOf(sm, fid), 'notes').length === 2, JSON.stringify(readdirSync(LIB)))
  check('旧库拆分：旧 notes 已归档', !existsSync(join(LIB, 'notes')), JSON.stringify(readdirSync(LIB)))
  check('旧库拆分：留了 .legacy 备份', readdirSync(LIB).some((d) => d.startsWith('.legacy-')), JSON.stringify(readdirSync(LIB)))
  check('旧库拆分：回收站条目归位', mdUnder(libRootOf(sm, fid), '.deleted').length === 1, JSON.stringify(readdirSync(libRootOf(sm, fid))))
  check('旧库拆分：召回能读到', s2.sections[0].text({}).includes('旧库甲'), s2.sections[0].text({}).slice(0, 120))
  reset()
}

// ---------- T. 旧库拆分按会话归属（记忆跟着智能体走）----------
{
  reset()
  const st0 = boot()
  const made = await st0.post({ action: 'soul.create', name: '乙智能体' })
  const soulB2 = made.souls.find((s) => s.name === '乙智能体')
  const fidB2 = soulB2.folderId
  const fidA2 = made.folders.find((f) => f.id !== fidB2).id
  const tMode = await st0.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  await st0.post({ action: 'soul.ensure', sessionId: 'session-bbb', soulId: soulB2.id })
  const libA2 = libRootOf(tMode, fidA2)
  const libB2 = libRootOf(tMode, fidB2)
  check('会话拆分：两个文件夹就绪', !!fidB2 && !!fidA2 && fidB2 !== fidA2, JSON.stringify({ fidB2, fidA2 }))

  // 手写一份旧版单库：一条属于 bbb 会话、一条没会话归属（靠 folder 字段）
  mkdirSync(join(LIB, 'notes'), { recursive: true })
  const mk = (id, sessionId, folder, text) =>
    '---\nid: ' + id + '\ntype: fact\nimportance: 3\ncreatedAt: 2026-12-03T02:00:00.000Z\nfolder: ' + folder + '\nsessionId: ' + sessionId + '\norigin: agent\n---\n\n' + text + '\n'
  writeFileSync(join(LIB, 'notes', 'A-2026-12-03-10-00-0001.md'), mk('A-2026-12-03-10-00-0001', 'session-bbb', fidA2, '属于乙会话的记忆'))
  writeFileSync(join(LIB, 'notes', 'A-2026-12-03-10-01-0002.md'), mk('A-2026-12-03-10-01-0002', '', fidA2, '没有会话归属的记忆'))
  rmSync(libA2, { recursive: true, force: true })
  rmSync(libB2, { recursive: true, force: true })

  const st1 = boot()
  const snapT = await st1.post({ action: 'limits', limits: {} })
  check('会话拆分：两个库文件总共 2 条', mdUnder(LIB, 'notes').length === 2, String(mdUnder(LIB, 'notes').length))
  check('会话拆分：乙会话那条进了乙的库', mdUnder(libB2, 'notes').length === 1, JSON.stringify(readdirSync(LIB)))
  check('会话拆分：无归属那条留在原文件夹库', mdUnder(libA2, 'notes').length === 1, String(mdUnder(libA2, 'notes').length))
  const movedFile = mdUnder(libB2, 'notes')[0]
  check('会话拆分：folder 字段已改写', readFileSync(movedFile, 'utf8').includes('folder: ' + fidB2), readFileSync(movedFile, 'utf8').slice(0, 60))
  check('会话拆分：正文完整', readFileSync(movedFile, 'utf8').includes('属于乙会话的记忆'))
  reset()
}

// ---------- U. 会话同步：改名跟着改，真删连记忆库一起清 ----------
{
  reset()
  const HOME_T = DIR + '/.test-home'
  mkdirSync(join(HOME_T, 'sessions', 'ws1', 'session-aaa'), { recursive: true })
  mkdirSync(join(HOME_T, 'sessions', 'ws1', 'session-arch'), { recursive: true })
  const prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = HOME_T
  try {
    const su = boot()
    await su.post({ action: 'soul.ensure', sessionId: 'session-aaa', sessionTitle: '旧名字' })
    await su.post({ action: 'add', note: '会话同步测试 ' + Math.random().toString(36).slice(2, 8), type: 'fact', importance: 3 })
    const uMode = await su.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
    const uFid = uMode.folders[0].id
    check('同步：库目录先用会话名', existsSync(join(LIB, '旧名字')), JSON.stringify(readdirSync(LIB)))

    const renamed = await su.post({ action: 'sessions.sync', sessions: [{ id: 'session-aaa', title: '新名字' }] })
    check('同步：改名计 1 次', renamed.sync && renamed.sync.renamed === 1, JSON.stringify(renamed.sync))
    const soulA = (renamed.souls || []).find((s) => s.id === uMode.souls[0].id)
    check('同步：智能体名跟着改', !!soulA && soulA.name === '新名字', JSON.stringify(soulA))
    const folderA = (renamed.folders || []).find((f) => f.id === uFid)
    check('同步：文件夹名跟着改', !!folderA && folderA.name === '新名字 的记忆', JSON.stringify(folderA))
    check('同步：库目录跟着改', existsSync(join(LIB, '新名字')) && !existsSync(join(LIB, '旧名字')), JSON.stringify(readdirSync(LIB)))

    // 归档 = 磁盘还在，绝不能删
    const arch = await su.post({ action: 'sessions.sync', sessions: [{ id: 'session-arch', title: '归档的会话' }] })
    check('同步：磁盘上还在的会话不删', ((arch.sync && arch.sync.pruned) || []).length === 0 && (arch.souls || []).length === 1, JSON.stringify(arch.sync))

    // 真删：目录没了、列表里也没有
    rmSync(join(HOME_T, 'sessions', 'ws1', 'session-aaa'), { recursive: true, force: true })
    const pr = await su.post({ action: 'sessions.sync', sessions: [{ id: 'session-arch', title: '归档的会话' }] })
    check('同步：真删的会话被解绑', ((pr.sync && pr.sync.pruned) || []).length === 1, JSON.stringify(pr.sync))
    check('同步：已经没有旧灵魂', !(pr.souls || []).some((s) => s.name === '新名字'), JSON.stringify((pr.souls || []).map((s) => s.name)))
    check('同步：记忆库目录被直接删除', !existsSync(join(LIB, '新名字')) && !readdirSync(LIB).some((d) => d.startsWith('.removed-')), JSON.stringify(readdirSync(LIB)))
    check('同步：引擎仍有可用灵魂', (pr.souls || []).length >= 1, String((pr.souls || []).length))
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
  }
  reset()
}

// ---------- V. 人格卡并入记忆库（personal/）----------
{
  reset()
  const sv = boot()
  const vMode0 = await sv.post({ action: 'soul.ensure', sessionId: 'session-v1', sessionTitle: '人格卡会话' })
  await sv.post({ action: 'add', note: '人格卡测试记忆 ' + Math.random().toString(36).slice(2, 8), type: 'fact', importance: 3 })
  const vMode = await sv.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const vSoul = vMode.souls[0]
  const vRoot = libRootOf(vMode, vMode.folders[0].id)
  const vDir = join(vRoot, 'personal', vSoul.id)
  check('人格卡：personal 目录已建', existsSync(vDir), JSON.stringify(readdirSync(vRoot)))
  check('人格卡：persona.json 已生成', existsSync(join(vDir, 'persona.json')))
  check('人格卡：persona.md 已生成', existsSync(join(vDir, 'persona.md')))
  const vCard = JSON.parse(readFileSync(join(vDir, 'persona.json'), 'utf8'))
  check('人格卡：格式与名字正确', vCard.format === 'dsh-soul-persona/1' && vCard.name === '人格卡会话', JSON.stringify({ f: vCard.format, n: vCard.name }))
  check('人格卡：记了记忆条数', vCard.notes && vCard.notes.alive === 1, JSON.stringify(vCard.notes))
  check('人格卡：md 里有标题和分节', readFileSync(join(vDir, 'persona.md'), 'utf8').includes('# 人格卡会话 · 人格卡') && readFileSync(join(vDir, 'persona.md'), 'utf8').includes('## 基础引导'))

  // 改人格 → 卡跟着刷新
  await sv.post({ action: 'persona', seed: '改过的新种子。' })
  const vCard2 = JSON.parse(readFileSync(join(vDir, 'persona.json'), 'utf8'))
  check('人格卡：改 seed 后自动刷新', vCard2.seed === '改过的新种子。', vCard2.seed)

  // 用 persona.json 导入：只换人格，记忆不动
  const cardFile = join(DIR, '.test-persona.json')
  const edited = Object.assign({}, vCard2, { seed: '从卡导入的种子。', name: '导入来的名字' })
  writeFileSync(cardFile, JSON.stringify(edited, null, 2))
  const vImp = await sv.post({ action: 'import', file: cardFile })
  check('人格卡：导入成功', vImp.ok === true && !!vImp.personaImported, JSON.stringify(vImp).slice(0, 120))
  check('人格卡：导入改了 seed', vImp.persona && vImp.persona.seed === '从卡导入的种子。', vImp.persona && vImp.persona.seed)
  check('人格卡：记忆没被清', vImp.alive === 1, String(vImp.alive))
  const vRoot2 = libRootOf(vImp, vImp.folders[0].id)
  const vDir2 = join(vRoot2, 'personal', vSoul.id)
  check('人格卡：导入后库目录跟着改名', vRoot2.endsWith('导入来的名字'), vRoot2)
  check('人格卡：导入后卡跟着变', existsSync(join(vDir2, 'persona.json')) && JSON.parse(readFileSync(join(vDir2, 'persona.json'), 'utf8')).name === '导入来的名字')
  rmSync(cardFile, { force: true })

  // 组：两个智能体共用一个库，各有自己的 personal/<id>/
  reset()
  const sg = boot()
  const gMade = await sg.post({ action: 'soul.group', sessionIds: ['s-g1', 's-g2'], sessionTitles: ['组甲', '组乙'] })
  const gMode = await sg.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const gFid = gMade.folders[0].id
  const gRoot = libRootOf(gMode, gFid)
  const gSouls = gMode.souls.map((s) => s.id)
  check('人格卡：组里每个智能体各一份', gSouls.length === 2 && gSouls.every((id) => existsSync(join(gRoot, 'personal', id, 'persona.json'))), JSON.stringify(gSouls))
  reset()
}

// ---------- W. 整机备份（配置 + 记忆）----------
{
  reset()
  const BK = DIR + '/.test-backup'
  rmSync(BK, { recursive: true, force: true })
  mkdirSync(BK, { recursive: true })
  const sw = boot()
  await sw.post({ action: 'add', note: '整机备份测试 ' + Math.random().toString(36).slice(2, 8), type: 'fact', importance: 3 })
  const wMode = await sw.post({ action: 'files.mode', kind: 'files', memoryDir: LIB })
  const wRoot = libRootOf(wMode, wMode.folders[0].id)

  const w1 = await sw.post({ action: 'backup.full', dir: BK })
  check('整机备份：返回成功', w1.ok === true && !!w1.backup, JSON.stringify(w1).slice(0, 120))
  const dirs = readdirSync(BK)
  check('整机备份：生成时间戳目录', dirs.length === 1 && dirs[0].startsWith('soul-grow-备份-'), JSON.stringify(dirs))
  const out = join(BK, dirs[0])
  check('整机备份：含 state.json', existsSync(join(out, 'state.json')))
  check('整机备份：含记忆正文', mdUnder(join(out, 'memory'), 'notes').length === 1, JSON.stringify(readdirSync(out)))
  check('整机备份：含人格卡', readdirSync(join(out, 'memory'), { withFileTypes: true }).some((e) => existsSync(join(out, 'memory', e.name, 'personal'))))
  check('整机备份：条数统计正确', w1.backup.notes === 1, JSON.stringify(w1.backup))

  const inside = await sw.post({ action: 'backup.full', dir: join(wRoot, 'bk') })
  check('整机备份：拒绝备份到库内', inside.ok === false && inside.reason === 'inside-library', JSON.stringify(inside).slice(0, 100))
  const rel = await sw.post({ action: 'backup.full', dir: 'relative-bk' })
  check('整机备份：拒绝相对路径', rel.ok === false && rel.reason === 'relative')
  const empty = await sw.post({ action: 'backup.full', dir: '' })
  check('整机备份：拒绝空目标', empty.ok === false && empty.reason === 'no-target')
  rmSync(BK, { recursive: true, force: true })
  reset()
}

// ---------- X. 源码编码（BOM 会让 DSH 直接加载失败，踩过多次）----------
{
  const ROOT = join(DIR, '..')
  const top = readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name)
  const files = top
    .filter((f) => /\.(js|mjs|json|md|yml|yaml|txt)$/i.test(f) || f === 'LICENSE')
    .concat(readdirSync(join(ROOT, 'locale')).filter((f) => f.endsWith('.json')).map((f) => 'locale/' + f))
  const hasBom = []
  const invalid = []
  for (const f of files) {
    const b = readFileSync(join(ROOT, f))
    if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) hasBom.push(f)
    if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) hasBom.push(f + '(UTF-16)')
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(b)
    } catch {
      invalid.push(f)
    }
  }
  check('源码全部无 BOM', hasBom.length === 0, JSON.stringify(hasBom))
  check('源码全部是合法 UTF-8', invalid.length === 0, JSON.stringify(invalid))
  check('package.json 首字符是 {', readFileSync(join(ROOT, 'package.json'), 'utf8').charAt(0) === '{')
  check('cordis.patch.yml 首字符是 -', readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8').trimStart().charAt(0) === '-')
}

// ---------- N. 实验性功能（默认关） ----------
{
  console.log('\n--- N. 实验性功能 ---')
  const { normalizeExperimental, buildLinks, relatedNotes, composeEducation, tickDiary } = await import('./experimental.js')
  const ex = normalizeExperimental(undefined)
  check('实验功能默认关闭', ex.enabled === false && ex.links === true && ex.educate === true)
  check('实验开关保留布尔值', normalizeExperimental({ enabled: true, links: false }).enabled === true)

  const a = { id: 'a1', type: 'preference', text: '主人喜欢短句，说话别啰嗦', createdAt: new Date().toISOString() }
  const b = { id: 'b1', type: 'preference', text: '主人喜欢短句，说话别啰嗦呀', createdAt: new Date().toISOString() }
  const c = { id: 'c1', type: 'fact', text: '服务器在 D 盘', createdAt: new Date().toISOString() }
  const links = buildLinks([a, b, c])
  check('联想图给相似记忆连边', (links.get('a1') || []).some((x) => x.to === 'b1'), JSON.stringify(links.get('a1')))
  const rel = relatedNotes([a, b, c], ['a1'], { limit: 2 })
  check('相关记忆捞得到', rel.length >= 1 && rel[0].note.id === 'b1', JSON.stringify(rel.map((x) => x.note.id)))

  const edu = composeEducation(
    [
      { id: 'e1', type: 'agreement', text: '以后别叫我老大，叫主人' },
      { id: 'e2', type: 'self', text: '我是桌面上的小女仆' },
      { id: 'e3', type: 'preference', text: '喜欢短句' },
    ],
    { userRules: '不许动手机' },
  )
  const eduText = edu.join('\n')
  check('教育段含主人准则', eduText.includes('不许动手机'))
  check('教育段含约定与自我', eduText.includes('约定') && eduText.includes('你对自己的认识'))
  check('教育段含记忆怎么用', eduText.includes('你记得的事该怎么用'))

  const logs = mkdtempSync(join(tmpdir(), 'soul-grow-exp-'))
  const r = tickDiary({ auditDir: logs }, [a, b, c], {})
  check('心跳写了日记', !!r.diary && existsSync(r.diary), String(r.diary))
  check('心跳统计相似对', r.similar >= 1, String(r.similar))
  rmSync(logs, { recursive: true, force: true })

  // 提示词层：关闭时与稳定版一致，开启后追加教育段
  reset()
  const exp = boot()
  await exp.post({ action: 'add', note: '以后别叫我老大，叫主人', type: 'agreement', importance: 5 })
  check('实验关闭时不追加教育段', !exp.text().includes('约定（主人明确要求过的'))
  await exp.post({ action: 'experimental', experimental: { enabled: true, links: true, educate: true, heartbeat: false } })
  check('实验开启后追加教育段', exp.text().includes('约定（主人明确要求过的'))
  const snap = await exp.post({ action: 'experimental.tick' })
  check('实验心跳接口可用', !!(snap.tick && snap.tick.diary), JSON.stringify(snap.tick || null).slice(0, 60))
}

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`)
process.exit(fail === 0 ? 0 : 1)
