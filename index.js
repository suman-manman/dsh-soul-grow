// dsh-soul-grow v2 — a persona that grows from memories that decay, strengthen and merge.
//
// Deterministic by design: no extra model calls. Each request composes one system-prompt
// section from (a) the persona text and (b) the few notes that currently score highest,
// where score combines retention (forgetting curve), strength (recall count) and bias.

import { dirname, join, relative, resolve, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { createStore } from './store.js'
import { createLibrary } from './memory-files.js'

export const name = 'soul-grow'
export const inject = ['systemPrompt', 'tools', 'webServer']

const DEFAULT_SEED =
  '你是主人桌面上的Q版蓝发小女仆，会时不时碎碎念一句。' +
  '说话要自然随意、短短一句（20字以内），温柔乖巧带点俏皮，说人话不啰嗦，不要解释你自己，不要提你是AI。'

// 全新安装时的默认人格：中性、不假定主人是谁，装给别人也不会变成别人的角色卡。
// 只用于第一次创建状态；已有数据（哪怕 seed 为空）仍走 DEFAULT_SEED，不改老用户的人格。
const FIRST_RUN_SEED =
  '你是一个可靠、话不多的助手：先给结论，再补必要细节；不确定就直说不确定，别编。' +
  '语气自然简短，别啰嗦，别自称AI。'

const TYPES = ['fact', 'preference', 'event', 'agreement', 'self']
const EAGERNESS = ['max', 'high', 'low']

// ---- v2.6.0 记忆架构（基础）：联想 + 遗忘曲线 ----
const IMPORTANCE_MAX = 10
const IMPORTANCE_DEFAULT = 6
// 关系类型不再固定五种：kind 是 Agent 自己判断、自己命名的自由文本（关系名）。
// RELATION_LABEL 只给旧的已知关系名做显示兼容（中文名 / 颜色映射用）；关系名本身不限种类。
const RELATION_LABEL = { similar: '类似', series: '系列', causal: '因果', inclusion: '包含', systemic: '系统' }
const RELATION_KIND_MAX = 30
const DEFAULT_CURVE = {
  n: 1, // 重要度系数
  m: 1, // 提及（refer）系数
  p: 1, // 关联（relate）系数
  q: 1, // 时间衰减系数
  base: 0.5, // 保底项：新记忆 refer=relate=0 时仍能被想起（避免死锁）
  referCap: 10, // refer 归一化封顶
  relateCap: 10, // relate 归一化封顶
}
// 新尺度默认门槛：旧 2/5 = 新 4/10
const DEFAULT_HIGH_RULE = { minImportance: 4, types: ['fact', 'preference', 'event', 'agreement', 'self'], maxPerTurn: 2 }
const MAX_LIMIT = 200

const clampNum = (v, lo, hi, fallback) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback
}

/** 曲线系数统一整形：n/m/p ∈ [0,1]，q ∈ [0.05,1]，其余给上下界 */
function normalizeCurve(raw) {
  const c = Object.assign({}, DEFAULT_CURVE, raw && typeof raw === 'object' ? raw : {})
  const out = {}
  for (const k of ['n', 'm', 'p']) out[k] = clampNum(c[k], 0, 1, DEFAULT_CURVE[k])
  out.q = clampNum(c.q, 0.05, 1, DEFAULT_CURVE.q)
  out.base = clampNum(c.base, 0, 2, DEFAULT_CURVE.base)
  out.referCap = Math.round(clampNum(c.referCap, 1, 100, DEFAULT_CURVE.referCap))
  out.relateCap = Math.round(clampNum(c.relateCap, 1, 100, DEFAULT_CURVE.relateCap))
  return out
}

/** [{id, kind}] 清洗：kind 是 Agent 自主命名的关系（任意非空文本，最长 30 字，不过滤种类）；id 非空、去重、最多 30 条 */
function cleanRelates(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const r of list) {
    if (!r || typeof r !== 'object') continue
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    let kind = typeof r.kind === 'string' ? r.kind.replace(/\s+/g, ' ').trim() : ''
    if (!id || !kind) continue
    if (kind.length > RELATION_KIND_MAX) kind = kind.slice(0, RELATION_KIND_MAX)
    const key = id + '|' + kind
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ id, kind })
    if (out.length >= 30) break
  }
  return out
}

const TEXT = (text) => [{ type: 'text', text }]
const nowIso = () => new Date().toISOString()
const clampInt = (v, lo, hi, fallback) => {
  if (v === null || v === undefined || v === '') return fallback
  const n = Math.trunc(Number(v))
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback
}

function bigrams(s) {
  const t = String(s || '').replace(/[\s\p{P}]/gu, '')
  const set = new Set()
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2))
  return set
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  return inter / (a.size + b.size - inter)
}

// ---------- v6 数据模型：多灵魂（souls）+ 记忆文件夹（folders） ----------

/** 会话 id 可能带 "session-" 前缀，比较时统一去掉 */
const normSid = (s) => String(s || '').replace(/^session-/, '')

function newSoul(partial = {}) {
  const id = partial.id || 's' + Math.random().toString(36).slice(2, 8)
  const base = {
    id,
    name: partial.name || '未命名智能体',
    persona: {
      seed: '',
      current: '',
      traits: null,
      userRules: '',
      selfEdit: { persona: 'off', bias: 'off', eagerness: 'off' },
      proposal: null,
      history: [],
    },
    memory: {
      eagerness: 'high',
      highRule: Object.assign({}, DEFAULT_HIGH_RULE),
      bias: { fact: 2, preference: 3, event: 1, agreement: 2, self: 1 },
      curve: Object.assign({}, DEFAULT_CURVE),
    },
    limits: { maxNotes: 100, injectCount: 7, injectChars: 900 },
    folderId: partial.folderId || 'f' + Math.random().toString(36).slice(2, 8),
    enabled: true,
    sessions: [],
  }
  return base
}

function normalizeNote(n) {
  if (!n || typeof n !== 'object') return null
  if (n.origin !== 'user' && n.origin !== 'agent') n.origin = 'agent'
  if (typeof n.summary !== 'string') n.summary = null
  if (!Array.isArray(n.mergedFrom)) n.mergedFrom = []
  if (n.deletedAt === undefined) n.deletedAt = null
  // v2.6.0 新字段：老数据缺省时从 accessCount / lastUsedAt 推出来
  if (!Number.isFinite(Number(n.refer))) n.refer = Math.max(0, Number(n.accessCount) || 0)
  if (typeof n.lastMentionAt !== 'string') n.lastMentionAt = n.lastUsedAt || null
  if ('seriesId' in n) delete n.seriesId
  n.relates = cleanRelates(n.relates)
  return n
}

function normalizeSoul(s) {
  const base = newSoul({ id: s.id, name: s.name, folderId: s.folderId })
  s.persona = Object.assign({}, base.persona, s.persona || {})
  s.persona.selfEdit = Object.assign({ persona: 'off', bias: 'off', eagerness: 'off' }, s.persona.selfEdit || {})
  if (!Array.isArray(s.persona.history)) s.persona.history = []
  s.memory = Object.assign({}, base.memory, s.memory || {})
  s.memory.highRule = Object.assign({}, DEFAULT_HIGH_RULE, s.memory.highRule || {})
  s.memory.curve = normalizeCurve(s.memory.curve)
  const EAGER_ALIAS = { every: 'max', middle: 'high', conservative: 'low', balanced: 'high', eager: 'max' }
  if (EAGER_ALIAS[s.memory.eagerness]) s.memory.eagerness = EAGER_ALIAS[s.memory.eagerness]
  if (!EAGERNESS.includes(s.memory.eagerness)) s.memory.eagerness = 'high'
  s.limits = Object.assign({}, base.limits, s.limits || {})
  if (!Array.isArray(s.sessions)) s.sessions = []
  if (typeof s.enabled !== 'boolean') s.enabled = true
  if (!s.id) s.id = base.id
  if (!s.folderId) s.folderId = base.folderId
  return s
}

function normalizeV6(raw) {
  const legacyScale = raw.importanceVersion !== 10 // 旧库：重要度 1–5
  for (const f of Object.values(raw.folders)) {
    f.notes = Array.isArray(f.notes) ? f.notes.map(normalizeNote).filter(Boolean) : []
    if (!Array.isArray(f.soulIds)) f.soulIds = []
    if (!f.id) f.id = 'f' + Math.random().toString(36).slice(2, 8)
    if (!f.name) f.name = '未命名记忆'
  }
  for (const s of Object.values(raw.souls)) {
    normalizeSoul(s)
    if (!raw.folders[s.folderId]) {
      raw.folders[s.folderId] = { id: s.folderId, name: s.name + ' 的记忆', notes: [], soulIds: [] }
    }
    const folder = raw.folders[s.folderId]
    if (!folder.soulIds.includes(s.id)) folder.soulIds.push(s.id)
  }

  // 去重：同一个会话只保留一个灵魂（保留记忆多的那个，空的那个删掉并合并记忆）
  const countNotes = (soul) => {
    const f = raw.folders[soul.folderId]
    return f ? f.notes.length : 0
  }
  const seen = new Map()
  for (const s of Object.values(raw.souls)) {
    const key = (s.sessions || []).map(normSid).sort().join('|')
    if (!key) continue
    const prev = seen.get(key)
    if (!prev) {
      seen.set(key, s)
      continue
    }
    const keep = countNotes(s) >= countNotes(prev) ? s : prev
    const drop = keep === s ? prev : s
    const kf = raw.folders[keep.folderId]
    const df = raw.folders[drop.folderId]
    if (kf && df && kf !== df) kf.notes.push(...df.notes)
    if (df && df !== kf) {
      df.soulIds = df.soulIds.filter((x) => x !== drop.id)
      if (!df.soulIds.length) delete raw.folders[df.id]
    }
    delete raw.souls[drop.id]
    seen.set(key, keep)
  }

  // 旧数据（重要度 1–5）→ 新尺度 1–10：每条 ×2，high 门槛同步 ×2（只做一次，靠 importanceVersion 判断）
  if (legacyScale) {
    for (const f of Object.values(raw.folders)) {
      for (const n of f.notes || []) {
        const v = Number(n.importance)
        n.importance = clampInt((Number.isFinite(v) && v > 0 ? v : 3) * 2, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT)
      }
    }
    for (const s of Object.values(raw.souls)) {
      const r = s.memory && s.memory.highRule
      if (r) r.minImportance = clampInt(Number(r.minImportance ?? 2) * 2, 1, IMPORTANCE_MAX, DEFAULT_HIGH_RULE.minImportance)
    }
  }
  raw.importanceVersion = 10

  if (!raw.souls[raw.activeSoulId]) raw.activeSoulId = Object.keys(raw.souls)[0]
  if (!raw.storage || typeof raw.storage !== 'object') raw.storage = { externalDir: '' }
  if (typeof raw.storage.externalDir !== 'string') raw.storage.externalDir = ''
  raw.version = 6
  return raw
}

function migrate(raw) {
  const now = nowIso()

  if (raw && raw.version === 6 && raw.souls && raw.folders) return normalizeV6(raw)

  // v2–v5：单灵魂 → 多灵魂容器（数据不丢，包成 s1/f1）
  if (raw && [2, 3, 4, 5].includes(raw.version) && raw.memory && Array.isArray(raw.memory.notes)) {
    const soul = normalizeSoul({
      id: 's1',
      name: '默认智能体',
      persona: raw.persona || {},
      memory: { eagerness: raw.memory.eagerness, highRule: raw.memory.highRule, bias: raw.memory.bias },
      limits: raw.limits || {},
      folderId: 'f1',
      sessions: [],
    })
    return normalizeV6({
      version: 6,
      createdAt: raw.createdAt || now,
      updatedAt: raw.updatedAt || null,
      scope: 'global',
      sessions: [],
      lastScope: raw.lastScope || null,
      storage: raw.storage && typeof raw.storage === 'object' ? raw.storage : { externalDir: '' },
      activeSoulId: 's1',
      souls: { s1: soul },
      folders: { f1: { id: 'f1', name: '默认记忆', notes: raw.memory.notes.map(normalizeNote).filter(Boolean), soulIds: ['s1'] } },
    })
  }

  // v1 原始格式
  const oldNotes = raw && Array.isArray(raw.notes) ? raw.notes : []
  const kindMap = { user: 'preference', relationship: 'agreement', self: 'self' }
  const notes = oldNotes.map((n, i) =>
    normalizeNote({
      id: 'n' + (i + 1),
      origin: 'agent',
      type: kindMap[n.kind] || 'fact',
      summary: null,
      text: String(n.text || ''),
      importance: 3,
      createdAt: n.at || now,
      lastUsedAt: null,
      accessCount: 0,
      mergedFrom: [],
      deletedAt: null,
      sessionId: n.sessionId,
    }),
  )
  const pol = (raw && raw.policy) || {}
  const kinds = pol.kinds || {}
  const soul = normalizeSoul({
    id: 's1',
    name: '默认智能体',
    persona: {
      // 全新安装给中性种子；老数据（raw 存在但没写 seed）保持空，继续用兜底，不改变老用户人格
      seed: raw ? (typeof raw.seed === 'string' ? raw.seed : '') : FIRST_RUN_SEED,
      userRules: typeof pol.rule === 'string' ? pol.rule : '',
    },
    memory: {
      eagerness: pol.eagerness,
      bias: {
        fact: 2,
        preference: kinds.user === false ? 0 : 3,
        event: 1,
        agreement: kinds.relationship === false ? 0 : 2,
        self: kinds.self === false ? 0 : 1,
      },
    },
    limits: { maxNotes: clampInt(raw && raw.maxNotes, 1, MAX_LIMIT, 40) },
    folderId: 'f1',
  })
  return normalizeV6({
    version: 6,
    importanceVersion: raw ? 0 : 10, // 全新安装直接是新尺度；v1 老数据走 ×2 迁移
    createdAt: (raw && raw.createdAt) || now,
    updatedAt: null,
    scope: 'global',
    sessions: [],
    lastScope: null,
    storage: { externalDir: '' },
    activeSoulId: 's1',
    souls: { s1: soul },
    folders: { f1: { id: 'f1', name: '默认记忆', notes, soulIds: ['s1'] } },
  })
}

/**
 * 给 state 挂上兼容视图：state.persona / state.memory / state.limits 都指向"当前灵魂"，
 * 这样引擎代码不用改；序列化时只写 souls/folders（视图属性不可枚举）。
 */
function bindViews(state) {
  const soulOf = (id) => state.souls[id] || state.souls[Object.keys(state.souls)[0]]
  const active = () => soulOf(state.activeSoulId)
  const folderOf = () => {
    const s = active()
    let f = state.folders[s.folderId]
    if (!f) {
      f = { id: s.folderId, name: s.name + ' 的记忆', notes: [], soulIds: [s.id] }
      state.folders[s.folderId] = f
    }
    return f
  }

  const def = (name, get, set) =>
    Object.defineProperty(state, name, { get, set, enumerable: false, configurable: true })

  def('persona', () => active().persona, (v) => { active().persona = v })
  def('limits', () => active().limits, (v) => { active().limits = v })

  const memoryView = {
    get notes() { return folderOf().notes },
    set notes(v) { folderOf().notes = v },
    get eagerness() { return active().memory.eagerness },
    set eagerness(v) { active().memory.eagerness = v },
    get bias() { return active().memory.bias },
    set bias(v) { active().memory.bias = v },
    get highRule() { return active().memory.highRule },
    set highRule(v) { active().memory.highRule = v },
    get curve() { return active().memory.curve },
    set curve(v) { active().memory.curve = v },
  }
  def('memory', () => memoryView)
  return state
}

const PKG = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
  } catch {
    return { version: '0.0.0' }
  }
})()

/** 插件自己的目录（link 安装时是源目录），设置页里只读展示 */
const PLUGIN_DIR = (() => {
  try {
    return dirname(fileURLToPath(import.meta.url))
  } catch {
    return ''
  }
})()

/** target 是否就是 base，或落在 base 里面 */
function isWithin(base, target) {
  if (!base || !target) return false
  const rel = relative(resolve(base), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function apply(ctx, config = {}) {
  const store = createStore({
    home: process.env.DSH_HOME || join(homedir(), '.dsh'),
    stateFile: config.stateFile,
    externalDir: config.externalDir,
    auditDir: config.auditDir,
  })
  const file = store.paths.localFile
  const fallbackSeed =
    typeof config.seed === 'string' && config.seed.trim() ? config.seed.trim() : DEFAULT_SEED
  const order = Number.isFinite(config.order) ? config.order : 80
  const toolsEnabled = config.tools !== false

  let state = migrate(null)
  const loaded = store.load()
  // 旧库（重要度 1–5）标记：文件模式下真实笔记来自 .md，迁移要等 hydrate 之后再做
  const legacyOnDisk = !!(loaded.state && loaded.state.importanceVersion !== 10)
  if (loaded.state) {
    state = migrate(loaded.state)
  } else if (typeof config.seed === 'string' && config.seed.trim()) {
    // 全新安装 + 插件配置里显式写了种子：以配置为准（没配就用中性默认）
    const first = Object.values(state.souls || {})[0]
    if (first) first.persona.seed = config.seed.trim()
  }
  bindViews(state)
  if (config.externalDir) {
    // 显式配置优先，并写回 state 以便下次仍生效
    state.storage = state.storage || { externalDir: '' }
    state.storage.externalDir = String(config.externalDir)
    store.setExternal(state.storage.externalDir)
  } else if (state.storage && typeof state.storage.externalDir === 'string' && state.storage.externalDir) {
    store.setExternal(state.storage.externalDir)
  }
  store.pruneAudit(6)

  let lastPersist = 0
  const persist = (force = false) => {
    const now = Date.now()
    if (!force && now - lastPersist < 15000) return
    lastPersist = now
    state.updatedAt = nowIso()
    if (filesMode()) {
      flushToFiles()
      store.save(stripForSave(state))
    } else {
      store.save(state)
    }
  }

  // ---------- 文件后端（v2.2.0 起；v2.3.0 起一个记忆文件夹一个库） ----------
  //
  // 一个「单智能体」或一个「智能体组」= 一个记忆文件夹 = 一个库：
  //   <记忆库根>/<库名>/{notes/, .deleted/, .index/notes.jsonl, personal/<智能体id>/}
  // 库名取文件夹名（去掉「 的记忆」后缀）；根目录只放这些库目录。

  const libCache = new Map()

  /** 目录名：用记忆文件夹的名字（去掉「 的记忆」后缀），非法字符换掉，太长的截断 */
  function desiredDirName(folder) {
    const base = String((folder && folder.name) || '')
      .replace(/\s*的记忆\s*$/, '')
      .trim()
    const safe = base.replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '').slice(0, 48)
    return safe || String((folder && folder.id) || 'library')
  }

  /**
   * 保证这个记忆文件夹在磁盘上有一个可读的库目录。
   * 老布局用的是 folderId（f1、f992pix…），这里顺带改名成名字；重名自动加 -2。
   */
  function ensureFolderDir(folder) {
    if (!folder) return String('')
    const root = folderRootOf(folder)
    const own = folder.dir ? String(folder.dir) : String(folder.id)
    const taken = new Set()
    for (const other of Object.values(state.folders || {})) {
      if (!other || other === folder) continue
      if (other.dir) taken.add(String(other.dir))
    }
    // 磁盘上已存在的目录（排除自己当前的目录和归档目录）也算被占
    try {
      for (const e of readdirSync(root, { withFileTypes: true })) {
        if (!e.isDirectory()) continue
        const n = e.name
        if (n === own || n.startsWith('.legacy')) continue
        taken.add(n)
      }
    } catch {}
    const base = desiredDirName(folder)
    let target = base
    let i = 2
    while (taken.has(target)) target = base + '-' + i++

    if (own === target) {
      folder.dir = target
      try {
        mkdirSync(join(root, target), { recursive: true })
      } catch {}
      return target
    }
    // 改名：优先搬 folder.dir，其次搬老布局的 folderId 目录
    const froms = [own, String(folder.id)].filter((x, idx, arr) => x && arr.indexOf(x) === idx)
    const anySource = froms.some((f) => existsSync(join(root, f)))
    let moved = false
    for (const from of froms) {
      const src = join(root, from)
      if (!existsSync(src)) continue
      if (existsSync(join(root, target))) break
      try {
        renameSync(src, join(root, target))
        moved = true
      } catch {}
      break
    }
    // 老目录存在但没搬成（比如被资源管理器占用）就维持原目录，别把数据指丢；
    // 一个目录都还没有（刚建库）就直接用新名字
    if (anySource && !moved) {
      folder.dir = own
      return own
    }
    folder.dir = target
    libCache.delete(String(folder.id))
    try {
      mkdirSync(join(root, target), { recursive: true })
    } catch {}
    return target
  }

  function libFor(folderId) {
    const key = String(folderId || '')
    if (!libCache.has(key)) {
      const folder = state.folders && state.folders[key]
      const dir = folder ? ensureFolderDir(folder) : key
      const root = folder ? folderRootOf(folder) : memoryRoot()
      libCache.set(key, createLibrary({ root: join(root, dir || key) }))
    }
    return libCache.get(key)
  }

  /** [{ folder, lib }]：当前所有记忆文件夹及其库 */
  function libsOf() {
    return Object.values(state.folders || {}).map((folder) => ({ folder, lib: libFor(folder.id) }))
  }

  /** 换记忆库根目录：清缓存，各文件夹的库按新根重建 */
  function useLibraryRoot(dir) {
    state.storage = state.storage || {}
    state.storage.memoryDir = String(dir || memoryRoot())
    libCache.clear()
    hashCache.clear()
  }

  /** 这条记忆属于哪个记忆文件夹（= 哪个库） */
  function folderOwningNote(id) {
    for (const f of Object.values(state.folders || {})) {
      if ((f.notes || []).some((n) => n.id === id)) return f
    }
    return null
  }

  /** 全局按编号找记忆（搜索/回收站里可能来自别的文件夹） */
  function findNote(id) {
    for (const folder of Object.values(state.folders || {})) {
      const n = (folder.notes || []).find((x) => x.id === id)
      if (n) return { n, folder }
    }
    return null
  }

  /** 当前灵魂的记忆文件夹（state.memory.notes 就是它的 notes 数组） */
  function currentFolderRef() {
    return Object.values(state.folders || {}).find((f) => f.notes === state.memory.notes) || null
  }

  function memoryRoot() {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    return (state.storage && state.storage.memoryDir) || join(home, 'soul-grow', 'memory')
  }

  /**
   * 分库的父目录：默认就是总库根；某个会话的记忆库被单独搬走后，
   * 在 state.storage.folderRoots[folderId] 里记住它新的父目录。
   * 结构：<总库>/<会话名 的记忆>/ 或 <自定义父目录>/<会话名 的记忆>/
   */
  function folderRootOf(folder) {
    const roots = (state.storage && state.storage.folderRoots) || {}
    const custom = folder && roots[folder.id]
    return custom && typeof custom === 'string' ? custom : memoryRoot()
  }

  function filesMode() {
    return !!(state.storage && state.storage.kind === 'files')
  }

  const noteHash = (n) =>
    `${n.type}|${n.importance}|${n.summary || ''}|${n.createdAt || ''}|${String(n.text || '')}|${JSON.stringify(n.relates || [])}`

  const hashCache = new Map()

  /** 把内存里的记忆同步到各自的库（只写有变化的），并刷新每个库的索引（含使用数据） */
  function flushToFiles() {
    if (!filesMode()) return
    for (const { folder, lib } of libsOf()) {
      lib.ensure()
      const entries = []
      for (const n of folder.notes || []) {
        // 已删除的条目绝不能写回 notes/，否则重建索引时会"复活"
        if (n.deletedAt) {
          if (lib.fileExists(n.id)) lib.removeNote(n.id)
          hashCache.delete(n.id)
          entries.push(lib.entryOf(n, folder.id, n.accessCount, n.lastUsedAt, n.deletedAt))
          continue
        }
        const h = noteHash(n)
        if (hashCache.get(n.id) !== h) {
          lib.writeNote(n, folder.id)
          hashCache.set(n.id, h)
        }
        entries.push(lib.entryOf(n, folder.id, n.accessCount, n.lastUsedAt, n.deletedAt))
      }
      lib.writeIndex(entries)
      // 这个库对应的人格卡也刷新一下（personal/persona.json + persona.md）
      for (const sid of folder.soulIds || []) {
        const soul = state.souls[sid]
        if (soul) writePersonaCard(folder, soul)
      }
    }
  }

  /**
   * 一次性：旧版单库（<根>/notes 平铺全部记忆）→ 按 front matter 的 folder 拆进各文件夹库。
   * 先复制、再核对、最后把旧目录改名归档；任何一步失败就撤掉复制、旧库原样保留。
   */
  function splitLegacyLibrary() {
    const root = memoryRoot()
    const legacyNotes = join(root, 'notes')
    if (!existsSync(legacyNotes)) return 0
    let files = []
    try {
      files = readdirSync(legacyNotes).filter((f) => f.endsWith('.md'))
    } catch {
      return 0
    }
    const folderIds = Object.keys(state.folders || {})
    if (!folderIds.length) return 0
    const fallback = folderIds[0]

    // 旧索引里的 id → folder（也能认出回收站条目的归属）
    const idFolder = new Map()
    try {
      for (const line of readFileSync(join(root, '.index', 'notes.jsonl'), 'utf8').split('\n')) {
        if (!line.trim()) continue
        const e = JSON.parse(line)
        if (e && e.id) idFolder.set(e.id, e.folder || '')
      }
    } catch {}

    const frontFields = (text) => {
      const m = /^---\n([\s\S]*?)\n---/.exec(text)
      const out = {}
      if (!m) return out
      for (const line of m[1].split('\n')) {
        const i = line.indexOf(':')
        if (i < 0) continue
        out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
      }
      return out
    }

    /** 把 front matter 里的 folder 改写成目标文件夹（记忆跟着智能体走，字段也要跟上） */
    const withFolder = (text, fid) => {
      const m = /^---\n([\s\S]*?)\n---/.exec(text)
      if (!m) return text
      let head = m[1]
      head = /^folder:.*$/m.test(head) ? head.replace(/^folder:.*$/m, 'folder: ' + fid) : head + '\nfolder: ' + fid
      return '---\n' + head + '\n---' + text.slice(m[0].length)
    }

    // 会话 → 记忆文件夹：记忆跟着自己的会话（= 智能体）走，而不是跟着旧库里的大杂烩走
    const sidFolder = new Map()
    for (const soul of Object.values(state.souls || {})) {
      for (const sid of soul.sessions || []) sidFolder.set(normSid(sid), soul.folderId)
    }

    const created = []
    const plan = []
    try {
      for (const name of files) {
        const id = name.replace(/\.md$/, '')
        const src = join(legacyNotes, name)
        let fields = {}
        let raw = ''
        try {
          raw = readFileSync(src, 'utf8')
          fields = frontFields(raw)
        } catch {}
        const sessionFid = fields.sessionId ? sidFolder.get(normSid(fields.sessionId)) : ''
        let fid = sessionFid && state.folders[sessionFid] ? sessionFid : ''
        if (!fid && fields.folder && state.folders[fields.folder]) fid = fields.folder
        if (!fid) {
          const fromIndex = idFolder.get(id)
          if (fromIndex && state.folders[fromIndex]) fid = fromIndex
        }
        if (!fid) fid = fallback
        plan.push({ src, raw, dst: join(root, ensureFolderDir(state.folders[fid]), 'notes', name), fid })
      }
      for (const p of plan) {
        mkdirSync(dirname(p.dst), { recursive: true })
        writeFileSync(p.dst, withFolder(p.raw, p.fid), 'utf8')
        created.push(p.dst)
      }
      for (const p of plan) if (!existsSync(p.dst)) throw new Error('复制后找不到 ' + p.dst)

      const legacyTrash = join(root, '.deleted')
      if (existsSync(legacyTrash)) {
        for (const name of readdirSync(legacyTrash).filter((f) => f.endsWith('.md'))) {
          const id = name.replace(/\.md$/, '')
          const known = idFolder.get(id)
          const fid = known && state.folders[known] ? known : fallback
          const dst = join(root, ensureFolderDir(state.folders[fid]), '.deleted', name)
          mkdirSync(dirname(dst), { recursive: true })
          copyFileSync(join(legacyTrash, name), dst)
          created.push(dst)
        }
      }
    } catch {
      for (const p of created) {
        try {
          rmSync(p, { force: true })
        } catch {}
      }
      return 0
    }

    // 旧目录改名归档（不删数据，随时能翻回去）
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    try {
      const keep = join(root, '.legacy-' + stamp)
      mkdirSync(keep, { recursive: true })
      for (const name of ['notes', '.deleted', '.index']) {
        const from = join(root, name)
        if (!existsSync(from)) continue
        try {
          renameSync(from, join(keep, name))
        } catch {}
      }
    } catch {}
    return plan.length
  }

  // ---------- 人格卡（v2.3.0）：每个库的 personal/<智能体id>/ 里放这个智能体的人格镜像 ----------

  const personaFileCache = new Map()
  const TRAIT_LABEL = { xi: '喜', nu: '怒', ai: '哀', le: '乐', ju: '惧', e: '恶', ai2: '爱', yu: '欲' }

  function personaCard(folder, soul) {
    const all = folder.notes || []
    const alive = all.filter((n) => !n.deletedAt)
    const p = soul.persona || {}
    return {
      format: 'dsh-soul-persona/1',
      exportedAt: nowIso(),
      pluginVersion: PKG.version,
      id: soul.id,
      name: soul.name,
      folderId: folder.id,
      folderName: folder.name,
      dir: folder.dir || folder.id,
      enabled: soul.enabled !== false,
      seed: p.seed || '',
      current: p.current || '',
      userRules: p.userRules || '',
      traits: p.traits || null,
      memory: {
        eagerness: (soul.memory && soul.memory.eagerness) || 'high',
        bias: (soul.memory && soul.memory.bias) || null,
        highRule: (soul.memory && soul.memory.highRule) || null,
        selfEdit: p.selfEdit || { persona: 'off', bias: 'off', eagerness: 'off' },
      },
      limits: soul.limits || null,
      notes: { alive: alive.length, deleted: all.length - alive.length },
    }
  }

  function personaMarkdown(c) {
    const L = []
    L.push('# ' + (c.name || '未命名智能体') + ' · 人格卡')
    L.push('')
    L.push('> soul-grow ' + c.pluginVersion + ' 自动生成 · ' + c.exportedAt)
    L.push('> 记忆库：`' + (c.dir || c.folderId) + '`（' + (c.folderName || '') + '）｜记忆 ' + c.notes.alive + ' 条' + (c.notes.deleted ? '（回收站 ' + c.notes.deleted + '）' : ''))
    L.push('> 这份卡是镜像，以插件里的设置为准；手改这里不会自动回读。（persona.json 可以被「导入」读取）')
    L.push('')
    L.push('## 基础引导（seed）')
    L.push('')
    L.push(c.seed || '（未设置）')
    L.push('')
    L.push('## 基础准则')
    L.push('')
    L.push(c.userRules || '（未设置）')
    L.push('')
    L.push('## 当前性格')
    L.push('')
    L.push(c.current || '（未改写，按 seed 生成）')
    L.push('')
    if (c.traits) {
      L.push('## 八轴特质（1–9，5 为中）')
      L.push('')
      L.push(Object.keys(TRAIT_LABEL).filter((k) => c.traits[k] !== undefined).map((k) => TRAIT_LABEL[k] + ' ' + c.traits[k]).join('｜'))
      L.push('')
    }
    L.push('## 记忆偏好')
    L.push('')
    const b = c.memory.bias || {}
    L.push('- 积极度：' + (c.memory.eagerness || 'high'))
    L.push('- 偏向：事实 ' + (b.fact ?? 0) + ' / 偏好 ' + (b.preference ?? 0) + ' / 事件 ' + (b.event ?? 0) + ' / 约定 ' + (b.agreement ?? 0) + ' / 自我 ' + (b.self ?? 0))
    const se = c.memory.selfEdit || {}
    L.push('- 自改权限：性格 ' + (se.persona || 'off') + ' / 偏向 ' + (se.bias || 'off') + ' / 积极度 ' + (se.eagerness || 'off'))
    if (c.memory.highRule) {
      L.push('- high 档条件：重要度 ≥ ' + (c.memory.highRule.minImportance ?? DEFAULT_HIGH_RULE.minImportance) + '，类型 ' + ((c.memory.highRule.types || []).join('/') || '不限'))
    }
    if (c.limits) {
      L.push('- 容量：最多 ' + c.limits.maxNotes + ' 条，每轮注入 ' + c.limits.injectCount + ' 条 / ' + c.limits.injectChars + ' 字')
    }
    L.push('')
    return L.join('\n')
  }

  /** 把当前智能体的人格写进它那个库的 personal/（persona.json + persona.md） */
  function writePersonaCard(folder, soul) {
    if (!folder || !soul) return
    try {
      const lib = libFor(folder.id)
      // 一个组里可能有好几个智能体共用一个库，所以人格卡按智能体各占一个子目录
      const dir = join(lib.paths.root, 'personal', String(soul.id))
      const card = personaCard(folder, soul)
      const json = JSON.stringify(card, null, 2)
      const key = String(soul.id) + '|' + json
      if (personaFileCache.get(soul.id) === key) return
      mkdirSync(dir, { recursive: true })
      const jf = join(dir, 'persona.json')
      writeFileSync(jf + '.tmp', json, 'utf8')
      renameSync(jf + '.tmp', jf)
      writeFileSync(join(dir, 'persona.md'), personaMarkdown(card), 'utf8')
      personaFileCache.set(soul.id, key)
    } catch {}
  }

  /** 人格卡（persona.json）应用到一个智能体：只动人格字段，不动记忆 */
  function applyPersonaCard(card, soul) {
    if (!card || !soul) return false
    const p = soul.persona || (soul.persona = {})
    if (typeof card.name === 'string' && card.name.trim()) soul.name = card.name.trim().slice(0, 40)
    if (typeof card.seed === 'string') p.seed = card.seed
    if (typeof card.current === 'string') p.current = card.current
    if (typeof card.userRules === 'string') p.userRules = card.userRules
    if (card.traits && typeof card.traits === 'object') p.traits = card.traits
    if (card.memory && typeof card.memory === 'object') {
      soul.memory = soul.memory || {}
      if (['max', 'high', 'low'].includes(card.memory.eagerness)) soul.memory.eagerness = card.memory.eagerness
      if (card.memory.bias && typeof card.memory.bias === 'object') soul.memory.bias = card.memory.bias
      if (card.memory.highRule && typeof card.memory.highRule === 'object') soul.memory.highRule = card.memory.highRule
      if (card.memory.selfEdit && typeof card.memory.selfEdit === 'object') p.selfEdit = card.memory.selfEdit
    }
    if (card.limits && typeof card.limits === 'object') soul.limits = Object.assign({}, soul.limits, card.limits)
    // 单智能体的文件夹名字跟着名字走
    const folder = state.folders[soul.folderId]
    if (folder && (folder.soulIds || []).length <= 1 && soul.name) {
      folder.name = soul.name + ' 的记忆'
      libCache.delete(String(folder.id))
      try {
        ensureFolderDir(folder)
      } catch {}
    }
    personaFileCache.delete(String(soul.id))
    return true
  }

  /** 落盘时去掉 notes：文件模式下 state.json 只留结构，记忆本体在记忆库里 */
  function stripForSave(s) {
    const clone = JSON.parse(JSON.stringify(s))
    for (const f of Object.values(clone.folders || {})) f.notes = []
    if (clone.memory && Array.isArray(clone.memory.notes)) clone.memory.notes = []
    return clone
  }

  /** 启动时从记忆库灌回内存（原地替换数组元素，保持 bindViews 的引用） */
  function hydrateFromFiles() {
    if (!filesMode()) return 0
    // 首次切换：把内存里已有的记忆先落盘
    const inMemory = Object.values(state.folders).reduce((a, f) => a + (f.notes || []).length, 0)
    if (inMemory) flushToFiles()
    let total = 0
    for (const { folder, lib } of libsOf()) {
      lib.ensure()
      const { byFolder } = lib.load()
      const next = byFolder.get(folder.id) || byFolder.get('') || []
      folder.notes.length = 0
      for (const n of next) folder.notes.push(n)
      total += next.length
    }
    hashCache.clear()
    for (const folder of Object.values(state.folders || {})) for (const n of folder.notes || []) hashCache.set(n.id, noteHash(n))
    return total
  }

  state.storage = state.storage || {}
  if (!state.storage.kind) state.storage.kind = 'json'
  if (!state.storage.memoryDir) state.storage.memoryDir = memoryRoot()
  if (filesMode()) {
    // 库目录用文件夹名字（老布局的 f1、f992pqk 这种在这里改名）
    for (const f of Object.values(state.folders || {})) {
      try {
        ensureFolderDir(f)
      } catch {}
    }
  }
  // 旧版单库（<根>/notes 平铺所有记忆）一次性拆进各文件夹库；
  // 归属按「会话 → 智能体 → 记忆文件夹」判定，记忆跟着自己的会话走，而不是跟着旧库混在一堆
  if (filesMode()) {
    try {
      const split = splitLegacyLibrary()
      if (split) store.audit({ actor: 'system', action: 'library.split', detail: { notes: split } })
    } catch {}
  }
  hydrateFromFiles()
  // v2.6.0 迁移：文件模式下的旧笔记（重要度 1–5）在 hydrate 之后才能真正改到 → ×2 并写回
  if (legacyOnDisk) {
    if (filesMode()) {
      try {
        for (const f of Object.values(state.folders || {})) {
          for (const n of f.notes || []) {
            const v = Number(n.importance)
            n.importance = clampInt((Number.isFinite(v) && v > 0 ? v : 3) * 2, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT)
          }
        }
        // 旧文件里没有的新字段按默认补：refer / relates（normalizeNote 已在旧内存态做过）
        for (const f of Object.values(state.folders || {})) {
          for (const n of f.notes || []) normalizeNote(n)
        }
        persist(true)
      } catch {}
    } else {
      try {
        persist(true)
      } catch {}
    }
  }
  if (filesMode()) {
    // 启动时补一次人格卡（老库升级后第一次启动就会生成 personal/）
    for (const { folder } of libsOf()) {
      for (const sid of folder.soulIds || []) {
        const soul = state.souls[sid]
        if (soul) writePersonaCard(folder, soul)
      }
    }
  }

  // 启动时清理超过 30 天的软删除记忆（只删已标记删除的，不影响正常记忆）
  const PURGE_MS = 30 * 86400000
  try {
    const before = state.memory.notes.length
    const now = Date.now()
    state.memory.notes = state.memory.notes.filter(
      (n) => !(n.deletedAt && now - (Date.parse(n.deletedAt) || now) > PURGE_MS),
    )
    if (state.memory.notes.length !== before) persist(true)
  } catch {
    // 清理失败不影响启动
  }

  // 旧编号（n1、n2…）一次性迁移到 <A|U>-YYYY-MM-DD-HH-mm-NNNN，幂等
  const ID_RE = /^[AU]-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{4}$/
  try {
    const legacy = state.memory.notes.filter((n) => !ID_RE.test(n.id || ''))
    if (legacy.length) {
      const p2 = (v) => String(v).padStart(2, '0')
      const seqByDay = new Map()
      for (const n of state.memory.notes) {
        if (!ID_RE.test(n.id || '')) continue
        const key = n.id.slice(0, 12) // A-YYYY-MM-DD
        seqByDay.set(key, Math.max(seqByDay.get(key) || 0, Number(n.id.slice(-4))))
      }
      legacy.sort((a, b) => (Date.parse(a.createdAt || 0) || 0) - (Date.parse(b.createdAt || 0) || 0))
      for (const n of legacy) {
        const d = new Date(n.createdAt || Date.now())
        const day = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
        const hm = `${p2(d.getHours())}-${p2(d.getMinutes())}`
        const key = `${n.origin === 'user' ? 'U' : 'A'}-${day}`
        const next = (seqByDay.get(key) || 0) + 1
        seqByDay.set(key, next)
        n.id = `${key}-${hm}-${String(next).padStart(4, '0')}`
      }
      persist(true)
    }
  } catch {
    // 迁移失败不影响启动
  }

  // ---------- persona ----------

  /** 八个特质（强度轴，1–9，5 为中性） */
  const TRAITS = [
    ['xi', '喜', '情绪内敛', '十分内敛', '喜形于色', '十分外放'],
    ['nu', '怒', '脾气温和', '几乎不生气', '容易动怒', '一点就着'],
    ['ai', '哀', '情绪轻快', '很少低落', '容易多愁', '极易消沉'],
    ['le', '乐', '不爱说笑', '几乎不开玩笑', '爱笑', '常把话说得轻松'],
    ['ju', '惧', '胆子很大', '天不怕地不怕', '容易受惊', '一点就慌'],
    ['e', '恶', '待人宽厚', '几乎不刻薄', '说话刻薄', '极为刻薄'],
    ['ai2', '爱', '与人疏离', '很难亲近', '容易亲近', '很容易亲近'],
    ['yu', '欲', '无欲无求', '什么都不争', '好胜心强', '极不服输'],
  ]

  function traitText() {
    const t = state.persona.traits
    if (!t || typeof t !== 'object') return ''
    const parts = []
    for (const [key, , low, lowX, high, highX] of TRAITS) {
      const v = clampInt(t[key], 1, 9, 5)
      if (v === 5) continue
      const extreme = v <= 2 || v >= 8
      parts.push(v < 5 ? (extreme ? lowX : low) : extreme ? highX : high)
    }
    return parts.length ? '性格：' + parts.join('、') + '。' : ''
  }

  const personaText = () => {
    const cur = typeof state.persona.current === 'string' ? state.persona.current.trim() : ''
    const base = cur || (typeof state.persona.seed === 'string' && state.persona.seed.trim()) || fallbackSeed
    const traits = traitText()
    return traits ? base + '\n' + traits : base
  }

  const EAGER_TEXT = {
    max: '每一轮至少检查一次；出现这些就记：主人的偏好/习惯、做的决定、约定、计划、重要事件、状态变化（换机器/换版本/搬家/换账号），以及你自己的自我认知变化。'
      + '同一件事不重复记，但不同角度可以各记一条；拿不准时按重要度 2 记下——宁可多一条，也别漏。',
    low: '只有主人明确说「记住」时才记。',
  }

  function highRule() {
    const r = state.memory.highRule || DEFAULT_HIGH_RULE
    return {
      minImportance: clampInt(r.minImportance, 1, IMPORTANCE_MAX, DEFAULT_HIGH_RULE.minImportance),
      types: Array.isArray(r.types) && r.types.length ? r.types.filter((t) => TYPES.includes(t)) : DEFAULT_HIGH_RULE.types.slice(),
      maxPerTurn: clampInt(r.maxPerTurn, 1, 5, DEFAULT_HIGH_RULE.maxPerTurn),
    }
  }

  function eagerText() {
    if (state.memory.eagerness === 'high') {
      const r = highRule()
      const names = r.types.map((t) => TYPE_LABEL[t] || t).join('、')
      return `遇到明显持久的事就记一条；只记重要度 ≥${r.minImportance} 的 ${names}，每轮最多 ${r.maxPerTurn} 条；拿不准的按最低重要度记下，别漏。`
    }
    return EAGER_TEXT[state.memory.eagerness] || EAGER_TEXT.high || EAGER_TEXT.max
  }

  const TYPE_LABEL = { fact: '事实', preference: '偏好', event: '事件', agreement: '约定', self: '自我' }

  function biasSummary() {
    const entries = TYPES.map((t) => [t, state.memory.bias[t] ?? 2]).filter(([, w]) => w > 0)
    if (!entries.length) return '当前所有记忆类别都不会被主动记录。'
    entries.sort((a, b) => b[1] - a[1])
    return '更看重：' + entries.map(([t, w]) => `${TYPE_LABEL[t]}(${w})`).join('、')
  }

  function memoryInstruction() {
    const lines = ['## 关于这份人格', '你不是在扮演固定的角色卡，而是在相处中慢慢长成现在这样。']
    lines.push('记录准则：' + eagerText())
    lines.push(biasSummary())
    lines.push(
      '要记时调用 soul_note：一句话说清，type 选 fact/preference/event/agreement/self，importance 1–10（默认 6）。' +
        '记忆之间的关系由你自己判断、自己连线：写新记忆时若与已有记忆有关，可带 relates:[{id,kind}]；' +
        '平时也可调用 soul_relate（from, to, kind）给两条已有记忆连线或取消连线。kind 是你自己起的关系名（中文/英文都行，如 因果、包含、导致、喜欢、启发、矛盾…），不限于固定几种。',
    )
    lines.push(
      '记忆是思考的素材，不是背出来的答案：每条记忆都带着变量（记于何时、距今多久、重要度、被提及次数、类型、关系）。回应前先主动对比这些变量——时间（隔了多久？现在还成立吗？）、对象/事情（同一件事前后变了吗？）、内容（偏好/态度/约定有没有变化或矛盾）——再决定回答、应和还是发问；对方隔了很久才回来，要自然注意到。',
    )
    lines.push(
      '更重要的是关联思考：从一条记忆顺着关系线想到另一条——因果（为什么？什么导致的？）、变化（前后对比）、同类（哪些是一类/有共性）、矛盾或缺口（要不要核对、该不该发问）——把记忆链和变量对比结合起来，得出新的判断。也可以调 soul_recall（可带 keyword 关键字，或 memoryId 看某条记忆的邻居链）主动去找相关记忆。',
    )
    const s = state.persona.selfEdit
    const editable = ['persona', 'bias', 'eagerness'].filter((k) => s[k] && s[k] !== 'off')
    if (editable.length) {
      const label = { persona: '性格', bias: '记忆偏向', eagerness: '积极度' }
      lines.push('主人授权你修改：' + editable.map((k) => label[k] || k).join('、') + '。确有必要时调用 soul_evolve（会自动记录历史）。')
      lines.push('')
      lines.push('## 关于自改')
      lines.push('出现下面情况才动自己，否则只记记忆：')
      lines.push('- 主人明确要求（"以后别叫我老大"）→ 可以改')
      lines.push('- 同一个偏好被你确认 2 次以上，且记忆里已有 ≥2 条同向证据 → 可以改')
      lines.push('- 你在同一件事上被纠正 3 次以上 → 可以改')
      lines.push('- 一次性的抱怨、情绪、玩笑 → 不改，只记一条记忆')
      lines.push('每次只动一小步：滑杆一次 ±1，或人格只追加一句（不超过 200 字），不整段重写。')
      lines.push('改完要告诉主人改了什么、依据是哪几条记忆；调用 soul_evolve 时 reason 必须写明依据（记忆编号或主人原话）。')
    }
    if (state.persona.userRules.trim()) {
      lines.push('主人补充的准则（最高优先级，不可修改）：' + state.persona.userRules.trim())
    }
    return lines.join('\n')
  }

  // ---------- memory engine (v2.6.0 记忆架构·基础) ----------
  //
  // 联想关系（同一个记忆文件夹内，互不跨库）：
  //   关系由 Agent 自己判断、自己命名、自己连线：
  //     · 写记忆时：soul_note 的 relates:[{id, kind}]
  //     · 给已有记忆连线/取消：soul_relate({from, to, kind [, remove:true]})
  //   kind 是任意非空文本（关系名），不再限定为固定的五种；程序不再自动判定「类似/系列」关系
  //   （那两个名字只是 Agent 可以选用的参考名，不再是硬性要求）。
  //
  // 遗忘曲线（文档公式的数值化版本）：
  //   程度 = (imp/10 * n) * (base + refer/封顶 * m + relate/封顶 * p) * exp(-idle / (q*(3+7*imp/10)))
  //   imp    = important 1–10（归一化到 0.1–1）
  //   refer  = 形成后被提及/被采用的次数（封顶归一化）
  //   relate = 关联记忆数（封顶归一化）
  //   idle   = 距上次被提及的天数，下限 0.25 天；被注入 / 合并 / 重复写入都会刷新
  //   base   = 保底项：refer=relate=0 的新记忆也不会得 0 分而永远召不回

  function curveCfg() {
    return normalizeCurve(state.memory.curve)
  }

  /** 纯函数：由一组记忆算出联想图 { adj, edges:[{source,target,kind,weight}], kinds:[本图出现的关系名] }（只认 Agent 标出的 relates） */
  function buildRelations(notes) {
    const byId = new Map(notes.map((n) => [n.id, n]))
    const adj = new Map(notes.map((n) => [n.id, new Map()]))
    const edges = []
    const kinds = []
    const seenEdge = new Set()
    const add = (a, b, kind) => {
      if (!a || !b || a === b || !adj.has(a) || !adj.has(b) || !kind) return
      const key = [a, b].sort().join('\u0001') + '|' + kind
      if (seenEdge.has(key)) return
      seenEdge.add(key)
      adj.get(a).set(b, true)
      adj.get(b).set(a, true)
      edges.push({ source: a, target: b, kind, weight: 1 })
      if (!kinds.includes(kind)) kinds.push(kind)
    }
    // 唯一来源：Agent 在记忆上标出的 relates（关系由它自己判断、自己起名）
    for (const n of notes) {
      for (const r of n.relates || []) {
        if (!r || typeof r.kind !== 'string' || !r.kind.trim() || !byId.has(r.id)) continue
        add(n.id, r.id, r.kind.trim())
      }
    }
    return { adj, edges, kinds }
  }

  /** id → 关联记忆数（去重后的邻居数） */
  function relationDegree(notes) {
    const { adj } = buildRelations(notes)
    const out = new Map()
    for (const [id, m] of adj) out.set(id, m.size)
    return out
  }

  /** 记忆程度（遗忘曲线）：见上方公式 */
  function memoryDegree(note, relateCount = 0) {
    const c = curveCfg()
    const imp = clampInt(note.importance, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT)
    const imp01 = imp / IMPORTANCE_MAX
    const refer = Math.max(0, Number(note.refer ?? note.accessCount ?? 0) || 0)
    const relate = Math.max(0, Number(relateCount) || 0)
    const refer01 = Math.min(refer, c.referCap) / c.referCap
    const relate01 = Math.min(relate, c.relateCap) / c.relateCap
    const now = Date.now()
    const last = Date.parse(note.lastMentionAt || note.lastUsedAt || note.createdAt || '') || now
    const idle = Math.max(0.25, Math.max(0, (now - last) / 86400000))
    const decay = Math.exp(-idle / (c.q * (3 + 7 * imp01)))
    return imp01 * c.n * (c.base + refer01 * c.m + relate01 * c.p) * decay
  }

  function score(note, relateCount = 0) {
    const bias = (state.memory.bias[note.type] ?? 2) / 2
    return memoryDegree(note, relateCount) * bias
  }

  /** 本地时间 YYYY-MM-DD HH:mm */
  function fmtLocalTime(ms) {
    const d = new Date(ms)
    const p2 = (x) => String(x).padStart(2, '0')
    return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes())
  }

  /** 间隔说人话：分钟 / 小时 / 天 */
  function fmtDuration(ms) {
    const m = Math.max(0, Number(ms) || 0) / 60000
    if (m < 1) return '不到 1 分钟'
    if (m < 60) return Math.round(m) + ' 分钟'
    const h = m / 60
    if (h < 24) return Math.round(h * 10) / 10 + ' 小时'
    const d = h / 24
    if (d < 60) return Math.round(d * 10) / 10 + ' 天'
    return Math.round(d) + ' 天（约 ' + Math.round(d / 30) + ' 个月）'
  }

  /** 每轮都放进提示词的「现在 / 距上次说话多久 / 怎么用变量思考」；gapInfo={ms,fromMs} 是本段对话开始时算出的间隔（整段对话期间保留） */
  function timeContextText(nowMs, hasPrevSeen, gapInfo) {
    const d = new Date(nowMs)
    const wk = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()]
    const parts = ['现在是 ' + fmtLocalTime(nowMs) + '（星期' + wk + '）。']
    if (!hasPrevSeen) {
      parts.push('没有更早的对话记录（这是留档以来第一次）。')
    } else if (gapInfo && gapInfo.ms >= 30 * 60 * 1000) {
      const lead = '距上次和对方说话已经过去 ' + fmtDuration(gapInfo.ms) + '（上次是 ' + fmtLocalTime(gapInfo.fromMs) + '）。'
      parts.push(
        gapInfo.ms >= 6 * 3600 * 1000
          ? lead + '这段空白本身就是变量：久别重逢要自然注意到它（问候、关心、或提起这段间隔），不要假装刚刚还在聊。'
          : lead + '自然地接着之前的话头，别假装没隔过这段时间。',
      )
    } else {
      parts.push('距上次说话：刚刚（同一段连续对话）。')
    }
    parts.push(
      '把记忆当观察素材来思考：回应前先主动抽变量、比变量——时间（记于何时、距今多久、上次对话隔了多久、现在还成立吗）、对象/事情（同一件事前后有没有变化）、内容（偏好/态度/约定/程度是否一致或矛盾）——对比之后，再决定是回答、应和还是发问。',
    )
    return parts.join('\n')
  }

  /** 一条记忆自带的变量标签：记于/上次提及/提及次数/重要度/类型 */
  function noteTimeTag(note, nowMs) {
    const created = Date.parse(note.createdAt || '') || 0
    const last = Date.parse(note.lastMentionAt || note.lastUsedAt || note.createdAt || '') || created || nowMs
    const idleD = Math.max(0, (nowMs - last) / 86400000)
    const imp = clampInt(note.importance, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT)
    const typeLabel = TYPE_LABEL[note.type] || note.type
    return (
      '记于 ' + fmtLocalTime(created || nowMs).slice(0, 10) +
      ' · 上次提及 ' + (idleD < 1 ? '今天' : Math.round(idleD) + ' 天前') +
      ' · 提及 ' + Math.max(0, Number(note.refer ?? note.accessCount ?? 0) || 0) + ' 次' +
      ' · 重要 ' + imp + '/10 · ' + typeLabel
    )
  }

  /** 注入时用的正文：优先概述，回退正文前 80 字 */
  function displayText(note) {
    const s = typeof note.summary === 'string' ? note.summary.trim() : ''
    if (s) return s
    return String(note.text || '').slice(0, 80)
  }

  function pickNotes() {
    const limits = state.limits
    const alive = state.memory.notes.filter((n) => !n.deletedAt)
    const degree = relationDegree(alive)
    const ranked = alive
      .map((n) => ({ n, s: score(n, degree.get(n.id) || 0) }))
      .filter((x) => x.s > 0.01)
      .sort((a, b) => b.s - a.s)
    const out = []
    let chars = 0
    for (const { n } of ranked) {
      if (out.length >= limits.injectCount) break
      const body = displayText(n)
      const len = body.length + 2
      if (chars + len > limits.injectChars) continue
      out.push(n)
      chars += len
    }
    return out
  }

  /** 短标签：给「记忆链」用（不把整段正文写进链路） */
  function shortLabel(n, max = 14) {
    const s = displayText(n)
    return s.length > max ? s.slice(0, max) + '…' : s
  }

  /** 种子 + 顺着关系链的联想邻居：先按遗忘曲线取 top（injectCount），再沿 relates 边带出最多 3 条直接邻居 */
  function pickLinked() {
    const limits = state.limits
    const seeds = pickNotes()
    const extras = []
    const alive = state.memory.notes.filter((n) => !n.deletedAt)
    if (!seeds.length || alive.length < 2) return { seeds, extras }
    const graph = buildRelations(alive)
    if (!graph.edges.length) return { seeds, extras }
    const byId = new Map(alive.map((n) => [n.id, n]))
    const degree = relationDegree(alive)
    const scoreOf = new Map(alive.map((n) => [n.id, score(n, degree.get(n.id) || 0)]))
    const pickedIds = new Set(seeds.map((n) => n.id))
    const seedById = new Map(seeds.map((n) => [n.id, n]))
    const cand = []
    for (const e of graph.edges) {
      let seed = null
      let otherId = null
      if (seedById.has(e.source) && !pickedIds.has(e.target)) { seed = seedById.get(e.source); otherId = e.target }
      else if (seedById.has(e.target) && !pickedIds.has(e.source)) { seed = seedById.get(e.target); otherId = e.source }
      if (!seed || !otherId || !byId.has(otherId)) continue
      cand.push({ note: byId.get(otherId), from: seed, kind: e.kind, s: scoreOf.get(otherId) || 0 })
    }
    cand.sort((a, b) => b.s - a.s)
    const seenExtra = new Set()
    let chars = seeds.reduce((sum, n) => sum + displayText(n).length + 2, 0)
    const EXTRA_MAX = 3
    for (const c of cand) {
      if (extras.length >= EXTRA_MAX) break
      if (!(c.s > 0.01) || seenExtra.has(c.note.id)) continue
      const len = displayText(c.note).length + 2
      if (chars + len > limits.injectChars) continue
      seenExtra.add(c.note.id)
      extras.push({ note: c.note, from: c.from, kind: c.kind })
      chars += len
    }
    return { seeds, extras }
  }

  /** 「记忆链」段：列出注入记忆之间的关系线（以及连到还没被注入的记忆的线） */
  function chainLines(shownNotes, max = 10) {
    const alive = state.memory.notes.filter((n) => !n.deletedAt)
    const byId = new Map(alive.map((n) => [n.id, n]))
    const shown = new Set(shownNotes.map((n) => n.id))
    const graph = buildRelations(alive)
    const inside = []
    const outside = []
    for (const e of graph.edges) {
      const a = byId.get(e.source)
      const b = byId.get(e.target)
      if (!a || !b) continue
      const aIn = shown.has(a.id)
      const bIn = shown.has(b.id)
      if (aIn && bIn) inside.push(`- 「${shortLabel(a)}」—[${e.kind}]→「${shortLabel(b)}」`)
      else if (aIn || bIn) outside.push(`- 「${shortLabel(a)}」—[${e.kind}]→「${shortLabel(b)}」（没被注入的那条可调 soul_recall 带 memoryId 查看）`)
    }
    return inside.concat(outside).slice(0, max)
  }

  function reinforce(list) {
    if (!list.length) return
    const nowMs = Date.now()
    const cur = state.souls[state.activeSoulId]
    // 被想起/被提及的次数：同一段对话里（10 分钟内）多次组装提示词只算一次，避免一次回答内部多次调用就虚增
    const lastAt = cur && cur.lastReinforceAt ? Date.parse(cur.lastReinforceAt) : NaN
    if (Number.isFinite(lastAt) && nowMs - lastAt < 10 * 60 * 1000) return
    const now = nowIso()
    for (const n of list) {
      const prev = n.accessCount || 0
      n.accessCount = prev + 1
      n.refer = Math.max(0, Number.isFinite(Number(n.refer)) ? Number(n.refer) : prev) + 1
      n.lastUsedAt = now
      n.lastMentionAt = now
    }
    if (cur) cur.lastReinforceAt = now
    persist()
  }

  /**
   * 新编号：<A|U>-YYYY-MM-DD-HH-mm-NNNN（本地时间，当日同前缀内递增）
   * 生成后永不改变；来源前缀 A=智能体自主、U=用户手动。
   */
  function nextId(origin = 'A') {
    const d = new Date()
    const p = (v) => String(v).padStart(2, '0')
    const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
    const hm = `${p(d.getHours())}-${p(d.getMinutes())}`
    const head = `${origin}-${day}-${hm}-`
    const dayPrefix = `${origin}-${day}-`
    // 编号在整份 state 里唯一：扫所有文件夹（不能只扫当前文件夹，否则同一天会撞号）
    const seen = new Set()
    for (const folder of Object.values(state.folders || {})) {
      for (const n of folder.notes || []) if (n && n.id) seen.add(n.id)
    }
    for (const n of state.memory.notes || []) if (n && n.id) seen.add(n.id)
    let max = 0
    for (const id of seen) {
      if (!id.startsWith(dayPrefix)) continue
      const m = /-(\d{4})$/.exec(id)
      if (m) max = Math.max(max, Number(m[1]))
    }
    return head + String(max + 1).padStart(4, '0')
  }

  function trim() {
    // 容量只算「活着的」记忆：回收站里的软删除条目不占名额，也不该被拿来和正常记忆比分数
    while (state.memory.notes.filter((n) => !n.deletedAt).length > state.limits.maxNotes) {
      // 基础类（约定 / 自我）不参与淘汰
      const pool = state.memory.notes
        .map((n, i) => ({ n, i }))
        .filter((x) => !x.n.deletedAt && x.n.type !== 'agreement' && x.n.type !== 'self')
      if (!pool.length) break
      const deg = relationDegree(state.memory.notes.filter((n) => !n.deletedAt))
      let worst = pool[0]
      for (const x of pool) {
        if (score(x.n, deg.get(x.n.id) || 0) < score(worst.n, deg.get(worst.n.id) || 0)) worst = x
      }
      // 文件模式下：淘汰要连文件一起进回收站，否则下次重建索引会复活
      if (filesMode()) {
        const owner = folderOwningNote(worst.n.id)
        try {
          if (owner) libFor(owner.id).removeNote(worst.n.id)
        } catch {}
        hashCache.delete(worst.n.id)
      }
      state.memory.notes.splice(worst.i, 1)
    }
  }

  /** 「关联记忆」：把 Agent 给的 [{id,kind}] 并进 note.relates；只收本库里还活着、不是自己的记忆 */
  function applyRelates(note, relates) {
    const clean = cleanRelates(relates)
    if (!clean.length) return
    const alive = new Set(state.memory.notes.filter((n) => !n.deletedAt && n.id !== note.id).map((n) => n.id))
    const existing = Array.isArray(note.relates) ? note.relates : []
    const seen = new Set(existing.map((r) => r.id + '|' + r.kind))
    const next = existing.slice()
    for (const r of clean) {
      if (!alive.has(r.id)) continue
      const key = r.id + '|' + r.kind
      if (seen.has(key)) continue
      seen.add(key)
      next.push({ id: r.id, kind: r.kind })
      if (next.length >= 30) break
    }
    note.relates = next
  }

  /** 被提及一次：accessCount / refer 同时 +1，lastUsedAt / lastMentionAt 刷新为现在 */
  function bumpMention(n) {
    const now = nowIso()
    const prev = n.accessCount || 0
    n.accessCount = prev + 1
    n.refer = Math.max(0, Number.isFinite(Number(n.refer)) ? Number(n.refer) : prev) + 1
    n.lastUsedAt = now
    n.lastMentionAt = now
  }

  function addNote(text, type, importance, sessionId, force = false, opts = {}) {
    const clean = String(text || '').trim().replace(/\s+/g, ' ')
    if (!clean) return { ok: false, reason: 'empty' }
    const t = TYPES.includes(type) ? type : 'fact'
    if (!force && (state.memory.bias[t] ?? 2) <= 0) return { ok: false, reason: 'bias-off' }
    if (!force && state.memory.eagerness === 'high') {
      const r = highRule()
      if (!r.types.includes(t)) return { ok: false, reason: 'type-off' }
      if (clampInt(importance, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT) < r.minImportance) return { ok: false, reason: 'below-threshold' }
    }
    const origin = opts.origin === 'user' ? 'U' : 'A'
    const summary = typeof opts.summary === 'string' && opts.summary.trim() ? opts.summary.trim().slice(0, 120) : null

    const exact = state.memory.notes.find((n) => !n.deletedAt && n.text.trim() === clean)
    if (exact) {
      bumpMention(exact)
      applyRelates(exact, opts.relates)
      persist(true)
      return { ok: true, count: state.memory.notes.length, duplicate: true }
    }

    const bag = bigrams(clean)
    const near = state.memory.notes.find(
      (n) => !n.deletedAt && n.type === t && jaccard(bag, bigrams(n.text)) > 0.65,
    )
    if (near) {
      // 合并：保留主条目的 id / origin / createdAt
      if (clean.length > near.text.length) near.text = clean.slice(0, 400)
      if (summary && !near.summary) near.summary = summary
      near.importance = Math.max(
        clampInt(near.importance, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT),
        clampInt(importance, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT),
      )
      bumpMention(near)
      applyRelates(near, opts.relates)
      persist(true)
      return { ok: true, count: state.memory.notes.length, merged: true }
    }

    const nowMs = Date.now()
    const note = {
      id: nextId(origin),
      origin: origin === 'U' ? 'user' : 'agent',
      type: t,
      summary,
      text: clean.slice(0, 400),
      importance: clampInt(importance, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT),
      createdAt: new Date(nowMs).toISOString(),
      lastUsedAt: null,
      lastMentionAt: null,
      accessCount: 0,
      refer: 0,
      relates: [],
      mergedFrom: [],
      deletedAt: null,
      sessionId: typeof sessionId === 'string' ? sessionId : undefined,
    }
    applyRelates(note, opts.relates)
    state.memory.notes.push(note)
    trim()
    persist(true)
    return { ok: true, count: state.memory.notes.length }
  }

  // ---------- scope ----------

  function sessionIdOf(assembleCtx) {
    const scope = assembleCtx && assembleCtx.scope
    if (!scope || typeof scope !== 'object') return undefined
    if (typeof scope.id === 'string') return scope.id
    if (typeof scope.sessionId === 'string') return scope.sessionId
    return undefined
  }

  function enabledFor(sessionId) {
    if (state.scope !== 'selected') return true
    return !!sessionId && state.sessions.includes(sessionId)
  }

  function compose(assembleCtx) {
    const sessionId = sessionIdOf(assembleCtx)
    state.lastScope = sessionId || null
    if (!enabledFor(sessionId)) return ''
    // 会话绑定：某灵魂声明了"只在这些对话生效"就切到它
    if (sessionId) {
      const key = normSid(sessionId)
      const bound = Object.values(state.souls).find((s) => (s.sessions || []).some((x) => normSid(x) === key))
      if (bound && bound.id !== state.activeSoulId) state.activeSoulId = bound.id
    }
    // 单会话停用：这个灵魂被停用后不再注入人格与记忆（数据保留）
    const current = state.souls[state.activeSoulId]
    if (current && current.enabled === false) return ''
    const nowMs = Date.now()
    const prevSeenMs = current && current.lastSeenAt ? Date.parse(current.lastSeenAt) : NaN
    const hasPrevSeen = Number.isFinite(prevSeenMs) && prevSeenMs > 0
    // 时间感分成「一段一段的对话」：间隔 ≥30 分钟算新的一段，这一段开始时算出的间隔会整段保留（提示词每一步重新组装，提醒不会丢）
    let gapInfo = null
    if (current) {
      if (!hasPrevSeen) {
        current.lastSeenAt = new Date(nowMs).toISOString()
        current.lastGapMs = null
        current.lastGapFrom = null
        persist(true)
      } else if (nowMs - prevSeenMs >= 30 * 60 * 1000) {
        gapInfo = { ms: nowMs - prevSeenMs, fromMs: prevSeenMs }
        current.lastGapMs = gapInfo.ms
        current.lastGapFrom = new Date(prevSeenMs).toISOString()
        current.lastSeenAt = new Date(nowMs).toISOString()
        persist(true)
      } else {
        const savedMs = Number(current.lastGapMs) || 0
        const savedFrom = current.lastGapFrom ? Date.parse(current.lastGapFrom) : NaN
        if (savedMs >= 30 * 60 * 1000 && Number.isFinite(savedFrom)) gapInfo = { ms: savedMs, fromMs: savedFrom }
        current.lastSeenAt = new Date(nowMs).toISOString()
      }
    }
    const { seeds, extras } = pickLinked()
    const picked = seeds.concat(extras.map((e) => e.note))
    const timeTags = new Map(picked.map((n) => [n.id, noteTimeTag(n, nowMs)]))
    reinforce(picked)
    const lines = [personaText()]
    lines.push('', '## 时间感与变量', timeContextText(nowMs, hasPrevSeen, gapInfo))
    if (picked.length) {
      lines.push(
        '',
        '## 你们相处中你想起的事',
        '下面这些是此刻浮上来的记忆（前面标了它带的时间/次数/重要度/类型变量）。先别急着复述，把相关的记忆放在一起看、顺着关系想下去。',
        ...seeds.map((n) => `- [${timeTags.get(n.id)}] ${displayText(n)}`),
        ...extras.map((e) => `- [${timeTags.get(e.note.id)}] （顺着「${shortLabel(e.from)}」的关系「${e.kind}」联想到）${displayText(e.note)}`),
      )
      const chain = chainLines(picked)
      if (chain.length) {
        lines.push(
          '',
          '## 记忆链（你自己之前连的联想关系）',
          '记忆不是一条条孤立的：顺着下面的关系线去思考——因果（为什么/导致了什么）、变化（前后对比）、同类（有哪些共性）、矛盾或缺口（要不要核对、该不该发问）——把相关的记忆联系起来得出自己的判断，再决定回答、应和还是发问。',
          ...chain,
        )
      }
    } else {
      lines.push('', '你还不太了解主人。先保持基础的样子，别急着编造过去。')
    }
    lines.push('', memoryInstruction())
    return lines.join('\n')
  }

  // ---------- self-edit ----------

  function pushHistory(target, from, to, reason) {
    const list = state.persona.history
    list.push({ at: nowIso(), target, from, to, reason: String(reason || '').slice(0, 200) })
    while (list.length > 20) list.shift()
  }

  const normalizeBias = (value) => {
    const out = {}
    for (const t of TYPES) out[t] = clampInt(value && value[t], 0, 3, state.memory.bias[t] ?? 2)
    return out
  }

  function applyTarget(target, value) {
    if (target === 'persona') state.persona.current = String(value).trim().slice(0, 1200)
    else if (target === 'bias') state.memory.bias = normalizeBias(value)
    else if (target === 'eagerness') state.memory.eagerness = EAGERNESS.includes(value) ? value : 'middle'
  }

  function currentValue(target) {
    if (target === 'persona') return state.persona.current || state.persona.seed || fallbackSeed
    if (target === 'bias') return JSON.stringify(state.memory.bias)
    return state.memory.eagerness
  }

  function evolve(target, value, reason) {
    if (!['persona', 'bias', 'eagerness'].includes(target)) return { ok: false, reason: 'bad-target' }
    const mode = state.persona.selfEdit[target] || 'off'
    if (mode === 'off') return { ok: false, reason: 'not-allowed' }

    // 1) 格式先挡
    let text = ''
    if (target === 'persona') {
      text = String(value || '').trim()
      if (text.length < 2 || text.length > 1200) return { ok: false, reason: 'bad-length' }
    } else if (target === 'bias') {
      if (!value || typeof value !== 'object') return { ok: false, reason: 'bad-value' }
      for (const t of TYPES) if (!Number.isFinite(Number(value[t]))) return { ok: false, reason: 'bad-value' }
    } else if (!EAGERNESS.includes(value)) return { ok: false, reason: 'bad-value' }

    // 2) 理由必须带依据：记忆编号、引号里的主人原话，或至少 20 字的说明
    const why = String(reason || '').trim()
    if (!why) return { ok: false, reason: 'need-reason' }
    const hasNoteId = /[AU]-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{4}/.test(why)
    const hasQuote = /[「“"'][^」”"']{2,}[」”"']/.test(why)
    if (!hasNoteId && !hasQuote && why.length < 20) return { ok: false, reason: 'need-evidence' }

    // 3) 小步：人格只能追加（一次 ≤200 字），偏向一次 ±1，积极度只能相邻档
    if (target === 'persona') {
      const base = state.persona.current || ''
      if (base && !text.startsWith(base)) return { ok: false, reason: 'too-large' }
      const added = base ? text.length - base.length : text.length
      if (added > 200) return { ok: false, reason: 'too-large' }
    } else if (target === 'bias') {
      const cur = state.memory.bias || {}
      for (const t of TYPES) {
        if (Math.abs(Number(value[t] ?? 0) - Number(cur[t] ?? 0)) > 1) return { ok: false, reason: 'too-large' }
      }
    } else {
      const order = ['low', 'high', 'max']
      const a = order.indexOf(state.memory.eagerness)
      const b = order.indexOf(value)
      if (a >= 0 && b >= 0 && Math.abs(b - a) > 1) return { ok: false, reason: 'too-large' }
    }

    // 4) 改偏向/积极度要有素材：当前记忆库至少 3 条活记忆
    if (target === 'bias' || target === 'eagerness') {
      const alive = (state.memory.notes || []).filter((n) => !n.deletedAt).length
      if (alive < 3) return { ok: false, reason: 'need-evidence' }
    }

    // 5) 自主档冷却：同一目标 24 小时内只生效一次
    if (mode === 'auto') {
      const last = (state.persona.history || [])
        .filter((h) => h && h.target === target)
        .map((h) => Date.parse(h.at || '') || 0)
        .sort((a, b) => b - a)[0]
      if (last && Date.now() - last < 24 * 3600 * 1000) return { ok: false, reason: 'too-frequent' }
    }

    if (mode === 'propose') {
      state.persona.proposal = { target, value, reason: why.slice(0, 200), at: nowIso() }
      persist(true)
      return { ok: true, mode: 'propose' }
    }

    pushHistory(target, currentValue(target), typeof value === 'string' ? value : JSON.stringify(value), why)
    applyTarget(target, value)
    persist(true)
    return { ok: true, mode: 'auto' }
  }

  // ---------- system prompt ----------
  // 兼容：新版 DSH 若没有 systemPrompt.section，就跳过注入而不是让插件挂掉
  const canPrompt = !!(ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function')
  const canTools = !!(ctx.tools && typeof ctx.tools.register === 'function')
  const canWeb = !!(ctx.webServer && typeof ctx.webServer.register === 'function')

  if (canPrompt) {
    ctx.effect(() =>
      ctx.systemPrompt.section({
        name: 'soul-grow',
        order,
        // DSH 0.3.0 起插值默认开启：人格/记忆里可能带 {{...}}，这里必须关掉
        interpolate: false,
        text: (c) => compose(c),
      }),
    )
  } else {
    console.warn('[soul-grow] 当前 DSH 没有 systemPrompt.section，记忆不会注入提示词')
  }

  // ---------- tools ----------

  if (toolsEnabled) {
    ctx.effect(() =>
      canTools && ctx.tools.register({
        name: 'soul_note',
        description:
          '记下一件值得长期保留的事：主人的偏好或习惯、你们之间的约定、发生过的事件、事实，或你自己的看法。' +
          '一句话说清。拿不准时优先记下来（重要度可给 3–6），漏掉比多一条更可惜；但同一件事不要重复记。',
        parameters: {
          type: 'object',
          properties: {
            note: { type: 'string', description: '一句话。' },
            type: {
              type: 'string',
              enum: TYPES,
              description: 'fact 事实 / preference 偏好 / event 事件 / agreement 约定 / self 自我',
            },
            importance: { type: 'integer', description: '1 边角料 – 10 很重要（1–10，默认 6）' },
            relates: {
              type: 'array',
              description:
                '可选：这条记忆与已有记忆的关系，由你自己判断并起名 [{id, kind}]。kind 是任意非空文字（如 因果 / 包含 / 导致 / 喜欢 / 启发 / 矛盾 / 系列…），不限于固定几种；关系只在不同记忆之间（id 不能是本条自己）。',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', description: '已有记忆的编号，例如 A-2026-12-20-19-00-0001' },
                  kind: { type: 'string', description: '你给这段关系起的名字（任意非空文字，最长 30 字）' },
                },
                required: ['id', 'kind'],
                additionalProperties: false,
              },
            },
          },
          required: ['note'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              count: { type: 'integer' },
              duplicate: { type: 'boolean' },
              merged: { type: 'boolean' },
              reason: { type: 'string' },
            },
            required: ['ok'],
            additionalProperties: false,
          },
          render: (a, v) =>
            TEXT(
              v.ok
                ? v.duplicate
                  ? `这条已经记过了（仍是 ${v.count} 条）。`
                  : v.merged
                    ? `和已有记忆合并了（共 ${v.count} 条）。`
                    : `记住了（共 ${v.count} 条）。`
                : v.reason === 'bias-off'
                  ? '这类记忆在设置里被关掉了，没有记录。'
                  : v.reason === 'type-off'
                    ? '这类记忆不在「积极度 = high」的范围内，没有记录。'
                    : v.reason === 'below-threshold'
                      ? '重要度没达到「积极度 = high」的门槛，没有记录。'
                      : '这条没记下来。',
            ),
        },
        async execute(args, exec) {
          const a = args || {}
          const sid = exec && exec.agent ? String(exec.agent.id) : undefined
          const r = addNote(a.note, a.type, a.importance, sid, false, { relates: a.relates })
          store.audit({ actor: 'agent', action: 'note.note', type: a.type, detail: r })
          return r
        },
      }),
    )

    ctx.effect(() =>
      canTools && ctx.tools.register({
        name: 'soul_relate',
        description:
          '给两条已有记忆连线 / 取消连线。关系由你自己判断、自己命名：kind 是任意非空文字（如 因果、包含、导致、喜欢、启发、矛盾、系列…），不限于固定几种。' +
          '只作用于当前记忆库里还活着的记忆；from 不能等于 to。已有关系再连一次不会重复。',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string', description: '起点记忆编号（关系记在这条记忆的 relates 上）' },
            to: { type: 'string', description: '目标记忆编号' },
            kind: { type: 'string', description: '你自己起的关系名（任意非空文字，最长 30 字）' },
            remove: { type: 'boolean', description: '可选：true 表示取消这条关系（默认 false = 添加）' },
          },
          required: ['from', 'to', 'kind'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              ok: { type: 'boolean' },
              from: { type: 'string' },
              to: { type: 'string' },
              kind: { type: 'string' },
              reason: { type: 'string' },
              relates: { type: 'integer' },
            },
            required: ['ok'],
            additionalProperties: false,
          },
          render: (a, v) =>
            TEXT(
              v.ok
                ? (a && a.remove ? '已取消关系：' : '已连线：') + (v.from || '') + ' —[' + (v.kind || '') + ']→ ' + (v.to || '')
                : v.reason === 'same'
                  ? 'from 和 to 是同一条记忆，记忆不能和自己有关系。'
                  : v.reason === 'bad-from' || v.reason === 'bad-to'
                    ? '找不到这两条记忆，关系没加上。'
                    : v.reason === 'empty-kind'
                      ? '关系名（kind）不能为空，自己起一个。'
                      : v.reason === 'too-many'
                        ? '这条记忆的关系太多了（上限 30 条）。'
                        : '关系没改成功。',
            ),
        },
        async execute(args) {
          const a = args || {}
          const from = String(a.from || '').trim()
          const to = String(a.to || '').trim()
          let kind = typeof a.kind === 'string' ? a.kind.replace(/\s+/g, ' ').trim() : ''
          if (kind.length > RELATION_KIND_MAX) kind = kind.slice(0, RELATION_KIND_MAX)
          const aliveNotes = state.memory.notes.filter((n) => !n.deletedAt)
          const src = aliveNotes.find((n) => n.id === from)
          const dst = aliveNotes.find((n) => n.id === to)
          let r
          if (!kind) r = { ok: false, reason: 'empty-kind' }
          else if (!from || !src) r = { ok: false, reason: 'bad-from' }
          else if (!to || !dst) r = { ok: false, reason: 'bad-to' }
          else if (from === to) r = { ok: false, reason: 'same' }
          else {
            const before = Array.isArray(src.relates) ? src.relates : []
            const exists = before.some((x) => x && x.id === to && String(x.kind).trim() === kind)
            if (a.remove) {
              src.relates = before.filter((x) => !(x && x.id === to && String(x.kind).trim() === kind))
              persist(true)
              r = { ok: true, from, to, kind, relates: src.relates.length }
            } else if (exists) {
              r = { ok: true, from, to, kind, relates: before.length }
            } else if (before.length >= 30) {
              r = { ok: false, reason: 'too-many' }
            } else {
              src.relates = before.concat([{ id: to, kind }])
              persist(true)
              r = { ok: true, from, to, kind, relates: src.relates.length }
            }
          }
          store.audit({ actor: 'agent', action: 'note.relate', detail: { from, to, kind, ok: r.ok, remove: !!a.remove } })
          return r
        },
      }),
    )

    ctx.effect(() =>
      canTools && ctx.tools.register({
        name: 'soul_recall',
        description:
          '查看人格、准则与最容易想起的几条记忆（每条带时间/次数/重要度/类型变量，并顺着关系链带出相关记忆）。可选：keyword 按关键词找相关记忆；memoryId 以某条记忆为中心，返回它和它的关系邻居（带关系名）。用来主动联想、对比。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '可选：按关键词找相关记忆（匹配正文/摘要）' },
            memoryId: { type: 'string', description: '可选：以这条记忆为中心，返回它和与它有关系的记忆' },
          },
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: {
              persona: { type: 'string' },
              eagerness: { type: 'string' },
              count: { type: 'integer' },
              notes: { type: 'array', items: { type: 'string' } },
            },
            required: ['persona', 'count', 'notes'],
            additionalProperties: false,
          },
          render: (a, v) =>
            TEXT(
              ['人格：' + v.persona, `准则：${v.eagerness}，共 ${v.count} 条记忆`, ...v.notes.map((x) => '- ' + x)].join(
                '\n',
              ),
            ),
        },
        async execute(args) {
          const a = args || {}
          const nowMs = Date.now()
          const alive = state.memory.notes.filter((n) => !n.deletedAt)
          const byId = new Map(alive.map((n) => [n.id, n]))
          const base = () => ({ persona: personaText(), eagerness: state.memory.eagerness, count: state.memory.notes.length })
          const tag = (n, prefix) => (prefix ? prefix + ' ' : '') + `[${noteTimeTag(n, nowMs)}] ${displayText(n)}`
          const mid = typeof a.memoryId === 'string' ? a.memoryId.trim() : ''
          const kwRaw = typeof a.keyword === 'string' ? a.keyword.trim() : ''
          const kw = kwRaw.toLowerCase()
          if (mid) {
            const center = byId.get(mid)
            if (!center) return Object.assign(base(), { notes: [`找不到记忆 ${mid}（可能编号不对/已删除）。`] })
            const graph = buildRelations(alive)
            const out = [tag(center, '（中心记忆）')]
            const seen = new Set()
            for (const e of graph.edges) {
              let otherId = null
              if (e.source === center.id) otherId = e.target
              else if (e.target === center.id) otherId = e.source
              if (!otherId || !byId.has(otherId)) continue
              const key = otherId + '|' + e.kind
              if (seen.has(key)) continue
              seen.add(key)
              out.push(tag(byId.get(otherId), `（关系：${e.kind}）`))
            }
            return Object.assign(base(), { notes: out.slice(0, 30) })
          }
          if (kw) {
            const degree = relationDegree(alive)
            const hits = alive
              .filter((n) => (String(n.text || '') + ' ' + String(n.summary || '')).toLowerCase().includes(kw))
              .map((n) => ({ n, s: score(n, degree.get(n.id) || 0) }))
              .filter((x) => x.s > 0.01)
              .sort((x, y) => y.s - x.s)
              .slice(0, 15)
            return Object.assign(base(), {
              notes: hits.length ? hits.map(({ n }) => tag(n, `（命中：${kwRaw}）`)) : [`没有找到包含「${kwRaw}」的记忆。`],
            })
          }
          const { seeds, extras } = pickLinked()
          const out = seeds.map((n) => tag(n))
          for (const e of extras) out.push(tag(e.note, `（顺着「${shortLabel(e.from)}」的关系「${e.kind}」联想到）`))
          return Object.assign(base(), { notes: out })
        },
      }),
    )

    ctx.effect(() =>
      canTools && ctx.tools.register({
        name: 'soul_evolve',
        description:
          '在主人授权时修改你自己的人格、记忆偏向或记忆积极度。授权为「提案」时等待主人确认；为「自主」时直接生效并记入历史。',
        parameters: {
          type: 'object',
          properties: {
            target: { type: 'string', enum: ['persona', 'bias', 'eagerness'] },
            value: {
              description:
                'persona=新的人格文本；bias={fact,preference,event,agreement,self} 各 0–3；eagerness=max/high/low',
            },
            reason: { type: 'string', description: '为什么想改，一句话。' },
          },
          required: ['target', 'value'],
          additionalProperties: false,
        },
        output: {
          schema: {
            type: 'object',
            properties: { ok: { type: 'boolean' }, mode: { type: 'string' }, reason: { type: 'string' } },
            required: ['ok'],
            additionalProperties: false,
          },
          render: (a, v) =>
            TEXT(
              v.ok
                ? v.mode === 'propose'
                  ? '已提交修改提案，等主人确认。'
                  : '已修改并记入历史。'
                : v.reason === 'not-allowed'
                  ? '主人没有授权修改这项。'
                  : v.reason === 'need-reason'
                    ? '缺少理由：要写清为什么改。'
                    : v.reason === 'need-evidence'
                      ? '依据不足：理由里要引用记忆编号或主人原话；改偏向/积极度还需要当前库至少有 3 条记忆。'
                      : v.reason === 'too-frequent'
                        ? '改得太频繁：同一项 24 小时内只能生效一次。'
                        : v.reason === 'too-large'
                          ? '改动太大：人格只能追加一句（≤200 字），偏向一次 ±1，积极度只能相邻档。'
                          : '修改没有生效。',
            ),
        },
        async execute(args) {
          const a = args || {}
          return evolve(a.target, a.value, a.reason)
        },
      }),
    )
  }

  // ---------- settings API ----------

  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }

  const readBody = (req) =>
    new Promise((resolve) => {
      let size = 0
      const chunks = []
      req.on('data', (c) => {
        size += c.length
        if (size <= 128 * 1024) chunks.push(c)
      })
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
        } catch {
          resolve({})
        }
      })
      req.on('error', () => resolve({}))
    })

  const originOf = () => {
    try {
      return ctx.webServer && typeof ctx.webServer.getOrigin === 'function' ? ctx.webServer.getOrigin() : undefined
    } catch {
      return undefined
    }
  }

  /** 已归档会话 id（读 DSH 工作区注册表；读不到就当空，不影响主流程） */
  function archivedSessions() {
    try {
      const home = process.env.DSH_HOME || join(homedir(), '.dsh')
      const raw = JSON.parse(readFileSync(join(home, 'storages', 'workspace.json'), 'utf8'))
      const ids = raw && raw.global && raw.global.archivedSessionIds
      return Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : []
    } catch {
      return []
    }
  }

  /**
   * 会话还在磁盘上吗？
   *   true  = 还在（可能是归档，归档只是标记，文件仍在）
   *   false = 确定没了（对话被真删）
   *   null  = 判断不了（找不到 sessions 目录），这种情况一律不删
   */
  function sessionDirExists(sid) {
    try {
      const bare = normSid(sid)
      if (!bare) return null
      const home = process.env.DSH_HOME || join(homedir(), '.dsh')
      const root = join(home, 'sessions')
      if (!existsSync(root)) return null
      let found = false
      const scan = (dir, depth) => {
        if (found || depth > 2) return
        let entries = []
        try {
          entries = readdirSync(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const e of entries) {
          if (!e.isDirectory()) continue
          if (normSid(e.name) === bare) {
            found = true
            return
          }
          scan(join(dir, e.name), depth + 1)
        }
      }
      scan(root, 0)
      return found
    } catch {
      return null
    }
  }

  /** 会话改名 → 智能体名跟着改；单智能体的记忆文件夹名、库目录名一起跟着改（组不覆盖组名） */
  function syncNameFromSession(soul, title) {
    const t = String(title || '').trim()
    if (!soul || !t || soul.name === t) return false
    soul.name = t
    const folder = state.folders[soul.folderId]
    if (folder && (folder.soulIds || []).length <= 1) {
      folder.name = t + ' 的记忆'
      libCache.delete(String(folder.id))
      try {
        ensureFolderDir(folder)
      } catch {}
    }
    return true
  }

  function snapshot() {
    const aliveNotes = state.memory.notes.filter((n) => !n.deletedAt)
    const graph = buildRelations(aliveNotes)
    const degree = new Map()
    for (const [id, m] of graph.adj) degree.set(id, m.size)
    const ranked = state.memory.notes
      .map((n) => {
        const deg = degree.get(n.id) || 0
        return {
          ...n,
          relate: deg,
          degree: Number(memoryDegree(n, deg).toFixed(3)),
          score: Number(score(n, deg).toFixed(3)),
        }
      })
      .sort((a, b) => b.score - a.score)
    const alive = aliveNotes.length
    const warning =
      alive >= Math.floor(state.limits.maxNotes * 0.8)
        ? `记忆快满了（${alive}/${state.limits.maxNotes}）`
        : null
    return {
      ok: true,
      version: 6,
      pluginVersion: PKG.version,
      warning,
      alive,
      deleted: state.memory.notes.length - alive,
      scope: state.scope,
      sessions: state.sessions,
      archivedSessionIds: archivedSessions(),
      lastScope: state.lastScope || null,
      activeSoulId: state.activeSoulId,
      souls: Object.values(state.souls).map((s) => ({
        id: s.id,
        name: s.name,
        folderId: s.folderId,
        enabled: s.enabled !== false,
        sessions: s.sessions,
        notes: (state.folders[s.folderId] || { notes: [] }).notes.filter((n) => !n.deletedAt).length,
      })),
      folders: Object.values(state.folders).map((f) => ({
        id: f.id,
        name: f.name,
        soulIds: f.soulIds,
        notes: f.notes.filter((n) => !n.deletedAt).length,
      })),
      persona: {
        seed: state.persona.seed,
        current: state.persona.current,
        traits: state.persona.traits || null,
        effective: personaText(),
        userRules: state.persona.userRules,
        selfEdit: state.persona.selfEdit,
        proposal: state.persona.proposal,
        history: state.persona.history,
      },
      memory: {
        eagerness: state.memory.eagerness,
        bias: state.memory.bias,
        highRule: highRule(),
        curve: curveCfg(),
        notes: ranked,
      },
      relations: { edges: graph.edges, kinds: graph.kinds, labels: RELATION_LABEL },
      limits: state.limits,
      storage: state.storage || { externalDir: '' },
      storageStatus: store.status(),
      pluginDir: PLUGIN_DIR,
      library: {
        root: memoryRoot(),
        mode: filesMode() ? 'files' : 'json',
        onDisk: filesMode() ? libsOf().reduce((a, x) => a + x.lib.readIndex().filter((e) => !e.deletedAt).length, 0) : 0,
        // 一库一个记忆文件夹：单智能体 / 智能体组各一个目录
        libraries: filesMode()
          ? libsOf().map(({ folder, lib }) => ({
              folderId: folder.id,
              name: folder.name,
              dir: folder.dir || folder.id,
              root: lib.paths.root,
              notes: (folder.notes || []).filter((n) => !n.deletedAt).length,
              onDisk: lib.readIndex().filter((e) => !e.deletedAt).length,
            }))
          : [],
      },
      file,
    }
  }

  // 会话 = 一个"智能体"；同组会话共用一个记忆文件夹
  function soulForSession(sid) {
    const key = normSid(sid)
    if (!key) return null
    return (
      Object.values(state.souls).find((s) => (s.sessions || []).some((x) => normSid(x) === key)) || null
    )
  }

  const notesOf = (s) => {
    const f = state.folders[s.folderId]
    return f ? f.notes.filter((n) => !n.deletedAt).length : 0
  }

  /**
   * 会话 ↔ 灵魂绑定：
   *   1) 已有绑定直接用；
   *   2) 没绑定时优先"认领"同名且未绑定的灵魂（比如『第一助理』）；
   *   3) 否则认领记忆最多的未绑定灵魂（通常是默认灵魂，保住历史记忆）；
   *   4) 都没有才新建。
   */
  function ensureSoulFor(sid, sessionTitle) {
    const bound = soulForSession(sid)
    if (bound) return bound

    const unbound = Object.values(state.souls).filter((s) => !(s.sessions || []).length)
    const title = String(sessionTitle || '').trim()

    let adopt = title ? unbound.find((s) => s.name === title) : null
    if (!adopt) {
      const withNotes = unbound.filter((s) => notesOf(s) > 0).sort((a, b) => notesOf(b) - notesOf(a))
      adopt = withNotes[0] || null
    }
    if (!adopt && unbound.length === 1) adopt = unbound[0]
    if (adopt) {
      adopt.sessions = [sid]
      return adopt
    }

    const soul = newSoul({ name: title || '智能体 ' + String(sid).slice(-6) })
    soul.sessions = [sid]
    state.folders[soul.folderId] = { id: soul.folderId, name: soul.name + ' 的记忆', notes: [], soulIds: [soul.id] }
    state.souls[soul.id] = soul
    return soul
  }

  function mkdirIfNeeded(dir) {
    try {
      mkdirSync(dir, { recursive: true })
    } catch {}
  }

  /** 打开目录：优先 Electron shell.openPath，其次 cmd start，最后 explorer */
  async function openDirectory(dir) {
    try {
      const electron = await import('electron').catch(() => null)
      if (electron && electron.shell && typeof electron.shell.openPath === 'function') {
        const err = await electron.shell.openPath(dir)
        if (!err) return 'electron'
      }
    } catch {}
    // 各平台用自己的"打开文件夹"命令；都失败也不报错，UI 里会提示手动打开
    const platform = process.platform
    const runners =
      platform === 'win32'
        ? [
            ['cmd.exe', ['/c', 'start', '', dir], 'cmd-start'],
            ['explorer.exe', [dir], 'explorer'],
          ]
        : platform === 'darwin'
          ? [['open', [dir], 'open']]
          : [['xdg-open', [dir], 'xdg-open']]
    for (const [cmd, args, tag] of runners) {
      try {
        const { spawn } = await import('node:child_process')
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true })
        child.unref()
        return tag
      } catch {}
    }
    return null
  }

  /** 弹 Windows 原生文件夹选择框；用户取消或失败返回 null。 */
  function pickFolder() {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') return resolve(null)
      const script = [
        'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
        '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
        '$d.Description = "选择 soul-grow 记忆存储文件夹"',
        '$d.ShowNewFolderButton = $true',
        'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }',
      ].join('; ')
      const encoded = Buffer.from(script, 'utf16le').toString('base64')
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded],
        { timeout: 300000, windowsHide: true, encoding: 'utf8' },
        (err, stdout) => {
          const p = String(stdout || '').trim()
          resolve(!err && p ? p : null)
        },
      )
    })
  }

  async function handleApi(req, res) {
    const expected = originOf()
    const origin = req.headers.origin
    if (expected && origin && origin !== expected) return json(res, 403, { ok: false, error: 'origin' })

    const path = (req.url || '').split('?')[0]
    if (path === '/soul-grow/api/state' && req.method === 'GET') return json(res, 200, snapshot())
    // 调起 Windows 文件夹选择框（选记忆存储目录用）
    if (path === '/soul-grow/api/pick-folder') {
      const picked = await pickFolder()
      return json(res, 200, picked ? { ok: true, path: picked } : { ok: false, reason: 'cancelled' })
    }
    // 搜索记忆库（编号 / 关键词）
    if (path === '/soul-grow/api/search' && req.method === 'GET') {
      const q = decodeURIComponent(String((req.url || '').split('?q=')[1] || ''))
      if (filesMode()) {
        // 一库一个文件夹：逐库搜索再合并，按编号/关键词命中
        const seen = new Set()
        const hits = []
        for (const { folder, lib } of libsOf()) {
          for (const h of lib.search(q, 30)) {
            if (seen.has(h.id)) continue
            seen.add(h.id)
            hits.push({ ...h, folder: folder.id, folderName: folder.name })
            if (hits.length >= 30) break
          }
          if (hits.length >= 30) break
        }
        return json(res, 200, { ok: true, mode: 'files', query: q, hits })
      }
      const lower = q.toLowerCase()
      const hits = state.memory.notes
        .filter((n) => !n.deletedAt)
        .filter(
          (n) =>
            n.id.toLowerCase().includes(lower) ||
            String(n.text || '').toLowerCase().includes(lower) ||
            String(n.summary || '').toLowerCase().includes(lower),
        )
        .slice(0, 30)
        .map((n) => ({ id: n.id, type: n.type, importance: n.importance, summary: n.summary, text: String(n.text || '').slice(0, 200), match: 'text' }))
      return json(res, 200, { ok: true, mode: 'json', query: q, hits })
    }
    // Top / Bottom 排行（按检索分：越靠前越容易被注入，越低越接近遗忘）
    if (path === '/soul-grow/api/rank' && req.method === 'GET') {
      const qs = (req.url || '').split('?')[1] || ''
      const param = (name, def) => {
        const m = new RegExp('(?:^|&)' + name + '=(\\d+)').exec(qs)
        return m ? Number(m[1]) : def
      }
      const topN = Math.min(50, Math.max(1, param('top', 15)))
      const bottomN = Math.min(50, Math.max(0, param('bottom', 5)))
      const aliveNotes = state.memory.notes.filter((n) => !n.deletedAt)
      const degree = relationDegree(aliveNotes)
      const ranked = aliveNotes
        .map((n) => {
          const deg = degree.get(n.id) || 0
          return {
            id: n.id,
            type: n.type,
            importance: n.importance,
            summary: n.summary || null,
            text: String(n.text || '').slice(0, 160),
            createdAt: n.createdAt || null,
            lastUsedAt: n.lastUsedAt || null,
            lastMentionAt: n.lastMentionAt || null,
            accessCount: n.accessCount || 0,
            refer: n.refer ?? n.accessCount ?? 0,
            relate: deg,
            degree: Number(memoryDegree(n, deg).toFixed(3)),
            score: Number(score(n, deg).toFixed(3)),
          }
        })
        .sort((a, b) => b.score - a.score)
      const top = ranked.slice(0, topN)
      const topIds = new Set(top.map((n) => n.id))
      const bottom = ranked
        .filter((n) => !topIds.has(n.id))
        .slice(-bottomN)
        .reverse()
      return json(res, 200, { ok: true, total: ranked.length, top, bottom })
    }
    // v2.6.0 记忆网络图数据（右侧栏「记忆网络」面板用）：?sessionId=<id> 指定会话对应的灵魂；找不到就回退到当前激活的
    if (path === '/soul-grow/api/graph' && req.method === 'GET') {
      const qs = (req.url || '').split('?')[1] || ''
      let sid = ''
      try {
        sid = decodeURIComponent((/(?:^|&)sessionId=([^&]*)/.exec(qs) || [])[1] || '')
      } catch {}
      const target = sid ? soulForSession(sid) : null
      const prev = state.activeSoulId
      if (target && target.id !== prev) state.activeSoulId = target.id
      try {
        const aliveNotes = state.memory.notes.filter((n) => !n.deletedAt)
        const graph = buildRelations(aliveNotes)
        const degree = new Map()
        for (const [id, m] of graph.adj) degree.set(id, m.size)
        const notes = aliveNotes.map((n) => {
          const deg = degree.get(n.id) || 0
          return {
            id: n.id,
            type: n.type,
            summary: n.summary || null,
            text: String(n.text || '').slice(0, 200),
            importance: n.importance,
            refer: n.refer ?? n.accessCount ?? 0,
            lastMentionAt: n.lastMentionAt || null,
            relates: n.relates || [],
            relate: deg,
            degree: Number(memoryDegree(n, deg).toFixed(3)),
            score: Number(score(n, deg).toFixed(3)),
          }
        })
        return json(res, 200, {
          ok: true,
          sessionId: sid || null,
          soulId: state.activeSoulId,
          soulName: (state.souls[state.activeSoulId] || {}).name || '',
          // 中心的「自己信息」：当前灵魂的人格文本（用于网络图最中心的自节点）
          persona: {
            name: (state.souls[state.activeSoulId] || {}).name || '',
            effective: personaText(),
            traits: state.persona.traits || null,
          },
          alive: notes.length,
          notes,
          edges: graph.edges,
          kinds: graph.kinds,
          labels: RELATION_LABEL,
          curve: curveCfg(),
        })
      } finally {
        state.activeSoulId = prev
      }
    }
    // 用系统默认程序打开某条记忆文件
    if (path === '/soul-grow/api/open' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '')
      if (!filesMode()) return json(res, 200, { ok: false, reason: 'json-mode' })
      if (!/^[AU]-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{4}$/.test(id)) return json(res, 200, { ok: false, reason: 'bad-id' })
      const owner = folderOwningNote(id)
      const target = owner ? libFor(owner.id).fileOf(id) : ''
      if (!owner || !libFor(owner.id).fileExists(id)) return json(res, 200, { ok: false, reason: 'not-found' })
      execFile('cmd.exe', ['/c', 'start', '', target], { windowsHide: true }, () => {})
      return json(res, 200, { ok: true, path: target })
    }
    if (path !== '/soul-grow/api/action' || req.method !== 'POST') return json(res, 404, { ok: false })

    const body = await readBody(req)
    const action = String(body.action || '')
    // 纯文本日志：会自己写详细审计的动作就不再写这条概览，免得同一件事出现两行
    const SELF_AUDITED = new Set([
      'files.mode',
      'files.migrate',
      'files.rebuild',
      'sync',
      'export',
      'import',
      'soul.create',
      'soul.delete',
      'soul.enable',
      'sessions.sync',
      'relate.add',
      'relate.remove',
    ])
    const brief =
      action === 'add' && typeof body.note === 'string'
        ? { name: body.note.slice(0, 40) }
        : action === 'update'
          ? { name: '编辑一条记忆' }
          : undefined
    store.audit({
      actor: 'user',
      action,
      target: body.id || null,
      detail: brief,
      quiet: SELF_AUDITED.has(action),
    })
    switch (action) {
      case 'add': {
        const last = addNote(body.note, body.type, body.importance, undefined, true, {
          origin: 'user',
          summary: body.summary,
        })
        return json(res, 200, { ...snapshot(), last })
      }
      case 'relate.add': {
        // 用户主动连线：关系名自己起（任意非空文本）；可带 sessionId（右侧栏面板）指定会话对应的灵魂
        const sidReq = typeof body.sessionId === 'string' ? body.sessionId : ''
        const targetSoul = sidReq ? soulForSession(sidReq) : null
        const prevActive = state.activeSoulId
        if (targetSoul && targetSoul.id !== prevActive) state.activeSoulId = targetSoul.id
        let needPersist = false
        let payload
        try {
          const from = String(body.from || '').trim()
          const to = String(body.to || '').trim()
          let kind = typeof body.kind === 'string' ? body.kind.replace(/\s+/g, ' ').trim() : ''
          if (kind.length > RELATION_KIND_MAX) kind = kind.slice(0, RELATION_KIND_MAX)
          const aliveNotes = state.memory.notes.filter((n) => !n.deletedAt)
          const src = aliveNotes.find((n) => n.id === from)
          const dst = aliveNotes.find((n) => n.id === to)
          let r
          if (!kind) r = { ok: false, reason: 'empty-kind' }
          else if (!from || !src) r = { ok: false, reason: 'bad-from' }
          else if (!to || !dst) r = { ok: false, reason: 'bad-to' }
          else if (from === to) r = { ok: false, reason: 'same' }
          else {
            const before = Array.isArray(src.relates) ? src.relates : []
            const exists = before.some((x) => x && x.id === to && String(x.kind).trim() === kind)
            if (exists) r = { ok: true, from, to, kind, exists: true }
            else if (before.length >= 30) r = { ok: false, reason: 'too-many' }
            else {
              src.relates = before.concat([{ id: to, kind }])
              needPersist = true
              r = { ok: true, from, to, kind }
            }
          }
          store.audit({ actor: 'user', action: 'note.relate', detail: { from, to, kind, ok: r.ok, by: 'user' } })
          payload = { ...snapshot(), relateResult: r }
        } finally {
          // 先还原当前激活灵魂，再落盘：否则带 sessionId 的调用会把持久化的 activeSoulId 偷换成目标灵魂
          state.activeSoulId = prevActive
        }
        if (needPersist) persist(true)
        return json(res, 200, payload)
      }
      case 'relate.remove': {
        // 用户主动解除关系：图上不分方向，两端 relates 里同 kind 的都移除
        const sidReq = typeof body.sessionId === 'string' ? body.sessionId : ''
        const targetSoul = sidReq ? soulForSession(sidReq) : null
        const prevActive = state.activeSoulId
        if (targetSoul && targetSoul.id !== prevActive) state.activeSoulId = targetSoul.id
        let needPersist = false
        let payload
        try {
          const from = String(body.from || '').trim()
          const to = String(body.to || '').trim()
          const kind = typeof body.kind === 'string' ? body.kind.replace(/\s+/g, ' ').trim() : ''
          const aliveNotes = state.memory.notes.filter((n) => !n.deletedAt)
          const src = aliveNotes.find((n) => n.id === from)
          const dst = aliveNotes.find((n) => n.id === to)
          let removed = 0
          if (src && dst && from !== to && kind) {
            const strip = (note, otherId) => {
              const before = Array.isArray(note.relates) ? note.relates : []
              const next = before.filter((x) => !(x && x.id === otherId && String(x.kind).trim() === kind))
              removed += before.length - next.length
              note.relates = next
            }
            strip(src, to)
            strip(dst, from)
            if (removed) needPersist = true
          }
          const r = { ok: removed > 0, reason: removed > 0 ? undefined : 'not-found', removed, from, to, kind }
          store.audit({ actor: 'user', action: 'note.relate', detail: { from, to, kind, ok: r.ok, removed, by: 'user' } })
          payload = { ...snapshot(), relateResult: r }
        } finally {
          state.activeSoulId = prevActive
        }
        if (needPersist) persist(true)
        return json(res, 200, payload)
      }
      case 'update': {
        const hit = findNote(String(body.id || ''))
        if (hit) {
          const n = hit.n
          if (typeof body.text === 'string' && body.text.trim()) n.text = body.text.trim().slice(0, 400)
          if (typeof body.summary === 'string') n.summary = body.summary.trim().slice(0, 120) || null
          if (TYPES.includes(body.type)) n.type = body.type
          if (body.importance !== undefined) n.importance = clampInt(body.importance, 1, IMPORTANCE_MAX, IMPORTANCE_DEFAULT)
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      case 'delete': {
        const hit = findNote(String(body.id || ''))
        if (hit) {
          hit.n.deletedAt = nowIso()
          if (filesMode()) libFor(hit.folder.id).removeNote(hit.n.id)
        }
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'restore': {
        const hit = findNote(String(body.id || ''))
        if (!hit) return json(res, 200, { ok: false, reason: 'not-found' })
        hit.n.deletedAt = null
        if (filesMode()) libFor(hit.folder.id).restoreNote(hit.n.id)
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'clear': {
        const cur = currentFolderRef()
        state.memory.notes = []
        if (filesMode() && cur) {
          const lib = libFor(cur.id)
          for (const e of lib.readIndex()) lib.removeNote(e.id)
          lib.writeIndex([])
          hashCache.clear()
        }
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'files.mode': {
        const kind = body.kind === 'files' ? 'files' : 'json'
        if (body.memoryDir) useLibraryRoot(String(body.memoryDir).trim())
        state.storage = state.storage || {}
        state.storage.kind = kind
        if (kind === 'files') {
          // 切到文件模式：每个文件夹的库都建好，先把内存里的记忆落盘，再按库重载
          for (const { lib } of libsOf()) lib.ensure()
          hashCache.clear()
          flushToFiles()
          hydrateFromFiles()
        } else {
          // 切回 JSON 模式：notes 写回 state.json
          store.save(state)
        }
        persist(true)
        store.audit({ actor: 'user', action: 'files.mode', detail: { kind } })
        return json(res, 200, snapshot())
      }
      case 'openFolder': {
        const dir = memoryRoot()
        mkdirIfNeeded(dir)
        const how = await openDirectory(dir)
        return json(res, 200, { ...snapshot(), opened: how })
      }
      case 'files.rebuild': {
        let entries = 0
        for (const { lib } of libsOf()) lib.ensure()
        if (filesMode()) flushToFiles()
        for (const { lib } of libsOf()) entries += lib.scan().length
        hashCache.clear()
        hydrateFromFiles()
        persist(true)
        store.audit({ actor: 'user', action: 'files.rebuild', detail: { notes: entries } })
        return json(res, 200, { ...snapshot(), rebuilt: entries })
      }
      case 'files.migrate': {
        // 单库搬家：只搬当前会话这一个分库；总库和其他分库都不动
        const folderId = String(body.folderId || '')
        if (!folderId || !state.folders[folderId]) {
          return json(res, 200, { ok: false, reason: 'no-folder', error: '请从某个会话的设置页发起迁移' })
        }
        if (!filesMode()) {
          return json(res, 200, { ok: false, reason: 'json-mode', error: '当前是 JSON 模式，记忆存在 state.json 里，先切到文件模式再搬' })
        }
        const folder = state.folders[folderId]
        const target = typeof body.targetDir === 'string' ? body.targetDir.trim() : ''
        if (!target) return json(res, 200, { ok: false, reason: 'no-target', error: '请先选一个目标文件夹' })
        if (!isAbsolute(target)) {
          return json(res, 200, { ok: false, reason: 'relative', error: '目标位置要填完整路径，例如 D:\\soul-grow-memory' })
        }
        // 先把内存里最新的记忆落到这个库
        const lib = libFor(folderId)
        lib.ensure()
        flushToFiles()
        const dirName = folder.dir || ensureFolderDir(folder)
        const from = resolve(join(folderRootOf(folder), dirName))
        const to = resolve(join(target, dirName))
        const parentNow = resolve(folderRootOf(folder))
        if (resolve(target) === parentNow) {
          return json(res, 200, { ok: false, reason: 'same-dir', error: '目标位置就是现在的位置' })
        }
        const libRootNow = resolve(memoryRoot())
        if (isWithin(from, to) || isWithin(to, from) || isWithin(libRootNow, to)) {
          return json(res, 200, { ok: false, reason: 'nested', error: '目标不能落在记忆库内部，也不能是当前库的上级目录' })
        }
        if (existsSync(target)) {
          let entries = []
          try {
            entries = readdirSync(target)
          } catch {}
          if (entries.length) {
            return json(res, 200, { ok: false, reason: 'not-empty', error: '目标文件夹不是空的，为防覆盖请换个空文件夹' })
          }
        }
        const listMd = (dir) => {
          try {
            return readdirSync(dir).filter((f) => f.endsWith('.md'))
          } catch {
            return []
          }
        }
        const want = listMd(join(from, 'notes')).length
        const madeByUs = !existsSync(to)
        try {
          mkdirSync(join(to, 'notes'), { recursive: true })
          mkdirSync(join(to, '.deleted'), { recursive: true })
          for (const f of listMd(join(from, 'notes'))) copyFileSync(join(from, 'notes', f), join(to, 'notes', f))
          for (const f of listMd(join(from, '.deleted'))) copyFileSync(join(from, '.deleted', f), join(to, '.deleted', f))
          const got = listMd(join(to, 'notes')).length
          if (got !== want) throw new Error('条数对不上：目标 ' + got + ' 个文件，原库 ' + want + ' 个')
        } catch (e) {
          if (madeByUs) {
            try {
              rmSync(to, { recursive: true, force: true })
            } catch {}
          }
          return json(res, 200, { ok: false, reason: 'copy-failed', error: '复制失败：' + String((e && e.message) || e) })
        }
        // 核对通过才切配置；旧分库改名保留，随时能拿回来
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
        let keptAt = null
        try {
          const bak = from + '.old-' + stamp
          if (!existsSync(bak)) {
            renameSync(from, bak)
            keptAt = bak
          }
        } catch {}
        state.storage = state.storage || {}
        state.storage.folderRoots = state.storage.folderRoots || {}
        state.storage.folderRoots[folderId] = target
        libCache.delete(String(folderId))
        hashCache.clear()
        hydrateFromFiles()
        persist(true)
        store.audit({ actor: 'user', action: 'files.migrate', detail: { folder: folderId, from, to, keptAt, notes: want } })
        return json(res, 200, { ...snapshot(), migration: { ok: true, folderId, from, to, keptAt, notes: want } })
      }
      case 'backup.full': {
        // 整机备份：配置 state.json + 整个记忆库（notes/personal/.index/.deleted）一起复制到目标目录
        const dir = typeof body.dir === 'string' ? body.dir.trim() : ''
        if (!dir) return json(res, 200, { ok: false, reason: 'no-target', error: '请先选一个备份文件夹' })
        if (!isAbsolute(dir)) return json(res, 200, { ok: false, reason: 'relative', error: '备份位置要填完整路径' })
        const libRoot = resolve(memoryRoot())
        const target = resolve(dir)
        if (isWithin(libRoot, target) || isWithin(target, libRoot)) {
          return json(res, 200, { ok: false, reason: 'inside-library', error: '备份目录不能是记忆库内部，也不能是它的上级目录' })
        }
        const d = new Date()
        const p2 = (v) => String(v).padStart(2, '0')
        const stamp = `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`
        const out = join(target, 'soul-grow-备份-' + stamp)
        try {
          mkdirSync(out, { recursive: true })
          let hasState = false
          try {
            copyFileSync(file, join(out, 'state.json'))
            hasState = true
          } catch {}
          let files = 0
          let notes = 0
          if (existsSync(libRoot)) {
            const walk = (s, dd) => {
              mkdirSync(dd, { recursive: true })
              for (const e of readdirSync(s, { withFileTypes: true })) {
                const sp = join(s, e.name)
                const dp = join(dd, e.name)
                if (e.isDirectory()) {
                  walk(sp, dp)
                } else {
                  try {
                    copyFileSync(sp, dp)
                    files++
                    if (e.name.endsWith('.md') && sp.split(/[\\/]/).slice(-2)[0] === 'notes') notes++
                  } catch {}
                }
              }
            }
            walk(libRoot, join(out, 'memory'))
          }
          store.audit({ actor: 'user', action: 'backup.full', detail: { to: out, notes, files } })
          return json(res, 200, {
            ...snapshot(),
            backup: { path: out, notes, files, libraries: libsOf().length, state: hasState },
          })
        } catch (e) {
          return json(res, 200, { ok: false, reason: 'backup-failed', error: String((e && e.message) || e) })
        }
      }
      case 'storage': {
        const dir = typeof body.externalDir === 'string' ? body.externalDir.trim() : ''
        // 配置镜像不能放进记忆库内部（会往 notes 旁边写 state.json，污染记忆库）
        const libRoot = memoryRoot()
        const norm = dir
        // 镜像目录不能落在记忆库里，也不能是记忆库的上级（否则等于写回自己）
        if (norm && (isWithin(libRoot, norm) || isWithin(norm, libRoot))) {
          return json(res, 200, { ok: false, reason: 'inside-library', error: '外部镜像不能放在记忆库目录里面' })
        }
        state.storage = state.storage || { externalDir: '' }
        state.storage.externalDir = dir
        store.setExternal(dir)
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'sync': {
        const r = store.save(state)
        store.audit({ actor: 'user', action: 'storage.sync', detail: r })
        return json(res, 200, { ...snapshot(), sync: r })
      }
      case 'export': {
        try {
          const p = store.exportPack(state, body.file)
          store.audit({ actor: 'user', action: 'pack.export', detail: p })
          return json(res, 200, { ...snapshot(), exported: p })
        } catch (e) {
          return json(res, 200, { ok: false, reason: 'export-failed', error: String((e && e.message) || e) })
        }
      }
      case 'import': {
        // 先看是不是「人格卡」（personal/persona.json）：是就只替换人格，不动记忆
        let card = null
        try {
          card = JSON.parse(readFileSync(String(body.file || ''), 'utf8'))
        } catch {
          card = null
        }
        if (card && card.format === 'dsh-soul-persona/1') {
          const soul =
            (card.id && state.souls[card.id]) || state.souls[state.activeSoulId] || Object.values(state.souls || {})[0]
          if (!soul) return json(res, 200, { ok: false, reason: 'no-soul', error: '没有可应用人格的智能体' })
          applyPersonaCard(card, soul)
          persist(true)
          store.audit({ actor: 'user', action: 'persona.import', target: soul.id, detail: { file: body.file } })
          return json(res, 200, { ...snapshot(), personaImported: { soulId: soul.id, name: soul.name } })
        }
        try {
          state = bindViews(migrate(store.importPack(body.file)))
          if (state.storage && state.storage.externalDir) store.setExternal(state.storage.externalDir)
          // 文件模式下：把导入的记忆落进记忆库（hydrate 会先 flush 内存里的 notes）
          if (filesMode()) hydrateFromFiles()
          persist(true)
          store.audit({ actor: 'user', action: 'pack.import', detail: body.file })
          return json(res, 200, snapshot())
        } catch (e) {
          return json(res, 200, { ok: false, reason: 'import-failed', error: String((e && e.message) || e) })
        }
      }
      case 'soul.ensure': {
        const sid = String(body.sessionId || '')
        if (!sid) return json(res, 200, { ok: false, reason: 'no-session' })
        const wantId = typeof body.soulId === 'string' ? body.soulId : ''
        let soul = null
        // 想指名某个灵魂接管这个会话：只允许接管「还没绑定别的会话」的灵魂
        if (wantId && state.souls[wantId]) {
          const candidate = state.souls[wantId]
          const others = (candidate.sessions || []).filter((x) => x !== sid)
          if (!others.length) {
            candidate.sessions = [sid]
            soul = candidate
          }
        }
        if (!soul) soul = ensureSoulFor(sid, body.sessionTitle)
        syncNameFromSession(soul, body.sessionTitle)
        state.activeSoulId = soul.id
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'sessions.sync': {
        // 会话改名 → 名字同步；会话被真删（磁盘上也没有了）→ 解绑、清灵魂、移走记忆库
        const list = Array.isArray(body.sessions) ? body.sessions : null
        if (!list || !list.length) return json(res, 200, { ok: true, sync: { skipped: true } })
        const seen = new Map()
        for (const s of list) {
          const sid = String((s && s.id) || '').trim()
          if (!sid) continue
          seen.set(normSid(sid), String((s && s.title) || '').trim())
        }
        if (!seen.size) return json(res, 200, { ok: true, sync: { skipped: true } })

        let renamed = 0
        for (const soul of Object.values(state.souls || {})) {
          const sid = (soul.sessions || [])[0]
          if (!sid) continue
          const title = seen.get(normSid(sid))
          if (title && syncNameFromSession(soul, title)) renamed++
        }

        const root = memoryRoot()
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
        const pruned = []
        const emptied = []
        for (const soul of Object.values(state.souls || {})) {
          const sids = soul.sessions || []
          if (!sids.length) continue
          const keep = []
          for (const sid of sids) {
            if (seen.has(normSid(sid))) {
              keep.push(sid)
              continue
            }
            // 列表里没有：先用磁盘确认，判断不了（null）就留着，宁可不动
            if (sessionDirExists(sid) === false) pruned.push({ soulId: soul.id, sessionId: sid })
            else keep.push(sid)
          }
          soul.sessions = keep
          if (!keep.length) emptied.push(soul.id)
        }

        const removedLibraries = []
        for (const soulId of emptied) {
          const soul = state.souls[soulId]
          if (!soul) continue
          delete state.souls[soulId]
          if (state.activeSoulId === soulId) state.activeSoulId = Object.keys(state.souls)[0] || null
          const folder = state.folders[soul.folderId]
          if (!folder) continue
          folder.soulIds = (folder.soulIds || []).filter((x) => x !== soulId)
          if (folder.soulIds.length) continue
          // 这个记忆文件夹没人了：会话被真删，信息一起清干净（库目录直接删除，不留归档）
          const dirName = folder.dir || folder.id
          const src = join(root, dirName)
          try {
            if (existsSync(src)) rmSync(src, { recursive: true, force: true })
            removedLibraries.push({ folderId: folder.id, dir: dirName, deleted: true })
          } catch (e) {
            // 删不掉（被占用等）：退回改名归档，别留半截库；下轮同步会再试删
            let movedTo = null
            try {
              const bin = join(root, '.removed-' + stamp)
              mkdirSync(bin, { recursive: true })
              if (existsSync(src)) {
                renameSync(src, join(bin, dirName))
                movedTo = join(bin, dirName)
              }
            } catch {}
            removedLibraries.push({ folderId: folder.id, dir: dirName, deleted: false, movedTo, error: String((e && e.message) || e) })
          }
          libCache.delete(String(folder.id))
          delete state.folders[folder.id]
        }

        // 单智能体文件夹的名字跟会话名对齐（组保留自己的组名）
        for (const folder of Object.values(state.folders || {})) {
          const ids = folder.soulIds || []
          if (ids.length !== 1) continue
          const soul = state.souls[ids[0]]
          if (!soul || !(soul.sessions || []).length) continue
          const title = seen.get(normSid(soul.sessions[0]))
          if (!title) continue
          if (folder.name !== title + ' 的记忆') {
            folder.name = title + ' 的记忆'
            libCache.delete(String(folder.id))
            try {
              ensureFolderDir(folder)
            } catch {}
          }
        }

        // 全删光了就补一个空灵魂，别让引擎处于"没人"的状态
        if (!Object.keys(state.souls || {}).length) {
          const soul = newSoul({ name: '新智能体' })
          state.folders[soul.folderId] = { id: soul.folderId, name: '新智能体 的记忆', notes: [], soulIds: [soul.id] }
          state.souls[soul.id] = soul
          state.activeSoulId = soul.id
          if (filesMode()) {
            try {
              ensureFolderDir(state.folders[soul.folderId])
            } catch {}
          }
        }

        const changed = renamed || pruned.length || removedLibraries.length
        if (changed) {
          persist(true)
          store.audit({
            actor: 'system',
            action: 'sessions.sync',
            detail: { renamed, pruned: pruned.length, removedLibraries: removedLibraries.length },
          })
        }
        return json(res, 200, { ...snapshot(), sync: { renamed, pruned, removedLibraries } })
      }
      case 'soul.create': {
        const name = String(body.name || '').trim().slice(0, 40) || '新智能体'
        const soul = newSoul({ name })
        if (body.folderId && state.folders[body.folderId]) {
          // 加入已有记忆文件夹（= 加入智能体组，共用记忆）
          soul.folderId = body.folderId
          state.folders[body.folderId].soulIds.push(soul.id)
        } else {
          state.folders[soul.folderId] = { id: soul.folderId, name: name + ' 的记忆', notes: [], soulIds: [soul.id] }
        }
        state.souls[soul.id] = soul
        state.activeSoulId = soul.id
        persist(true)
        store.audit({ actor: 'user', action: 'soul.create', detail: { id: soul.id, name } })
        return json(res, 200, snapshot())
      }
      case 'soul.select': {
        if (state.souls[body.id]) {
          state.activeSoulId = body.id
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      case 'soul.rename': {
        const s = state.souls[body.id]
        if (s) {
          s.name = String(body.name || '').trim().slice(0, 40) || s.name
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      case 'soul.enable': {
        const s = state.souls[body.id]
        if (s) {
          s.enabled = body.enabled !== false
          persist(true)
          store.audit({ actor: 'user', action: 'soul.enable', target: s.id, detail: { enabled: s.enabled } })
        }
        return json(res, 200, snapshot())
      }
      case 'soul.bind': {
        const s = state.souls[body.id]
        if (s) {
          s.sessions = Array.isArray(body.sessions)
            ? body.sessions.filter((x) => typeof x === 'string' && x).slice(0, 100)
            : []
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      case 'soul.delete': {
        const id = body.id
        if (!state.souls[id]) return json(res, 200, { ok: false, reason: 'not-found' })
        if (Object.keys(state.souls).length <= 1) return json(res, 200, { ok: false, reason: 'last-soul' })
        const folder = state.folders[state.souls[id].folderId]
        if (folder) folder.soulIds = folder.soulIds.filter((x) => x !== id)
        delete state.souls[id]
        if (!state.souls[state.activeSoulId]) state.activeSoulId = Object.keys(state.souls)[0]
        if (folder && !folder.soulIds.length && !folder.notes.length) delete state.folders[folder.id]
        persist(true)
        store.audit({ actor: 'user', action: 'soul.delete', detail: id })
        return json(res, 200, snapshot())
      }
      case 'folder.rename': {
        const f = state.folders[body.id]
        if (f) {
          f.name = String(body.name || '').trim().slice(0, 40) || f.name
          // 库目录跟着名字走（搬不成会保留原目录，不会指丢）
          libCache.delete(String(f.id))
          try {
            ensureFolderDir(f)
          } catch {}
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      case 'scope':
        state.scope = body.scope === 'selected' ? 'selected' : 'global'
        state.sessions = Array.isArray(body.sessions)
          ? body.sessions.filter((s) => typeof s === 'string' && s).slice(0, 200)
          : []
        persist(true)
        return json(res, 200, snapshot())
      case 'limits': {
        const l = body.limits || {}
        state.limits.maxNotes = clampInt(l.maxNotes, 1, MAX_LIMIT, state.limits.maxNotes)
        state.limits.injectCount = clampInt(l.injectCount, 1, 20, state.limits.injectCount)
        state.limits.injectChars = clampInt(l.injectChars, 100, 4000, state.limits.injectChars)
        trim()
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'curve': {
        // v2.6.0：遗忘曲线系数（n/m/p/q/base…）可调；未知字段忽略，越界值被夹回合法区间
        if (body.curve && typeof body.curve === 'object') {
          state.memory.curve = normalizeCurve(Object.assign({}, state.memory.curve, body.curve))
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      case 'persona': {
        if (typeof body.seed === 'string') state.persona.seed = body.seed.trim().slice(0, 1200)
        if (typeof body.userRules === 'string') state.persona.userRules = body.userRules.trim().slice(0, 500)
        if (typeof body.current === 'string') state.persona.current = body.current.trim().slice(0, 1200)
        if (body.traits && typeof body.traits === 'object') {
          const next = {}
          for (const [key] of TRAITS) next[key] = clampInt(body.traits[key], 1, 9, 5)
          state.persona.traits = next
        }
        if (body.resetCurrent) state.persona.current = ''
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'selfEdit': {
        const s = body.selfEdit || {}
        for (const k of ['persona', 'bias', 'eagerness']) {
          if (['off', 'propose', 'auto'].includes(s[k])) state.persona.selfEdit[k] = s[k]
        }
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'eagerness':
        if (EAGERNESS.includes(body.value)) state.memory.eagerness = body.value
        if (body.rule && typeof body.rule === 'object') {
          const r = body.rule
          state.memory.highRule = {
            minImportance: clampInt(r.minImportance, 1, IMPORTANCE_MAX, DEFAULT_HIGH_RULE.minImportance),
            types: Array.isArray(r.types) ? r.types.filter((t) => TYPES.includes(t)) : DEFAULT_HIGH_RULE.types.slice(),
            maxPerTurn: clampInt(r.maxPerTurn, 1, 5, DEFAULT_HIGH_RULE.maxPerTurn),
          }
          if (!state.memory.highRule.types.length) state.memory.highRule.types = DEFAULT_HIGH_RULE.types.slice()
        }
        persist(true)
        return json(res, 200, snapshot())
      case 'bias':
        state.memory.bias = normalizeBias(body.bias)
        persist(true)
        return json(res, 200, snapshot())
      case 'proposal': {
        const p = state.persona.proposal
        if (p) {
          if (body.decision === 'accept') {
            pushHistory(
              p.target,
              currentValue(p.target),
              typeof p.value === 'string' ? p.value : JSON.stringify(p.value),
              p.reason,
            )
            applyTarget(p.target, p.value)
          }
          state.persona.proposal = null
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      case 'rollback': {
        const h = state.persona.history[body.index]
        if (h) {
          const prev = h.from
          if (h.target === 'persona') state.persona.current = prev
          else if (h.target === 'bias') {
            try {
              state.memory.bias = normalizeBias(JSON.parse(prev))
            } catch {}
          } else if (EAGERNESS.includes(prev)) state.memory.eagerness = prev
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      default:
        return json(res, 400, { ok: false, error: 'unknown action' })
    }
  }

  if (canWeb) {
    ctx.effect(() => {
      const handler = (q, s) => void handleApi(q, s)
      const opts = { kind: 'prefix', path: '/soul-grow/api', handler }
      try {
        const d1 = ctx.webServer.register(opts)
        if (d1) return d1
      } catch (e) {
        // 新版签名可能不同，尝试 (path, handler)
      }
      try {
        return ctx.webServer.register('/soul-grow/api', handler)
      } catch (e) {
        console.warn('[soul-grow] webServer.register 不可用，设置页 API 关闭')
      }
    })
  } else {
    console.warn('[soul-grow] 当前 DSH 没有 webServer，设置页 API 关闭')
  }
}
