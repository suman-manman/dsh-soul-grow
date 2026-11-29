// dsh-soul-grow v2 — a persona that grows from memories that decay, strengthen and merge.
//
// Deterministic by design: no extra model calls. Each request composes one system-prompt
// section from (a) the persona text and (b) the few notes that currently score highest,
// where score combines retention (forgetting curve), strength (recall count) and bias.

import { dirname, join, relative, resolve, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { mkdirSync, readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { createStore } from './store.js'
import { createLibrary } from './memory-files.js'

export const name = 'soul-grow'
export const inject = ['systemPrompt', 'tools', 'webServer']

const DEFAULT_SEED =
  '你是主人桌面上的Q版蓝发小女仆，会时不时碎碎念一句。' +
  '说话要自然随意、短短一句（20字以内），温柔乖巧带点俏皮，说人话不啰嗦，不要解释你自己，不要提你是AI。'

const TYPES = ['fact', 'preference', 'event', 'agreement', 'self']
const EAGERNESS = ['max', 'high', 'low']
const DEFAULT_HIGH_RULE = { minImportance: 2, types: ['fact', 'preference', 'event', 'agreement', 'self'], maxPerTurn: 2 }
const MAX_LIMIT = 200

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
    },
    limits: { maxNotes: 100, injectCount: 7, injectChars: 900, retentionK: 1 },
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
  return n
}

function normalizeSoul(s) {
  const base = newSoul({ id: s.id, name: s.name, folderId: s.folderId })
  s.persona = Object.assign({}, base.persona, s.persona || {})
  s.persona.selfEdit = Object.assign({ persona: 'off', bias: 'off', eagerness: 'off' }, s.persona.selfEdit || {})
  if (!Array.isArray(s.persona.history)) s.persona.history = []
  s.memory = Object.assign({}, base.memory, s.memory || {})
  s.memory.highRule = Object.assign({}, DEFAULT_HIGH_RULE, s.memory.highRule || {})
  const EAGER_ALIAS = { every: 'max', middle: 'high', conservative: 'low', balanced: 'high', eager: 'max' }
  if (EAGER_ALIAS[s.memory.eagerness]) s.memory.eagerness = EAGER_ALIAS[s.memory.eagerness]
  if (!EAGERNESS.includes(s.memory.eagerness)) s.memory.eagerness = 'high'
  s.limits = Object.assign({}, base.limits, s.limits || {})
  if (!Number.isFinite(s.limits.retentionK)) s.limits.retentionK = 1
  if (!Array.isArray(s.sessions)) s.sessions = []
  if (typeof s.enabled !== 'boolean') s.enabled = true
  if (!s.id) s.id = base.id
  if (!s.folderId) s.folderId = base.folderId
  return s
}

function normalizeV6(raw) {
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
    persona: { seed: raw && typeof raw.seed === 'string' ? raw.seed : '', userRules: typeof pol.rule === 'string' ? pol.rule : '' },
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
  if (loaded.state) state = migrate(loaded.state)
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

  // ---------- 文件后端（v2.2.0） ----------

  let library = createLibrary({ root: memoryRoot() })

  /** 换记忆库目录：重建 library 并重新灌内存 */
  function useLibraryRoot(dir) {
    state.storage = state.storage || {}
    state.storage.memoryDir = String(dir || memoryRoot())
    library = createLibrary({ root: state.storage.memoryDir })
    hashCache.clear()
  }

  function memoryRoot() {
    const home = process.env.DSH_HOME || join(homedir(), '.dsh')
    return (state.storage && state.storage.memoryDir) || join(home, 'soul-grow', 'memory')
  }

  function filesMode() {
    return !!(state.storage && state.storage.kind === 'files')
  }

  const noteHash = (n) =>
    `${n.type}|${n.importance}|${n.summary || ''}|${n.createdAt || ''}|${String(n.text || '')}`

  const hashCache = new Map()

  /** 把内存里的记忆同步到文件库（只写有变化的），并刷新索引（含使用数据） */
  function flushToFiles() {
    if (!filesMode()) return
    library.ensure()
    const entries = []
    for (const folder of Object.values(state.folders)) {
      for (const n of folder.notes || []) {
        // 已删除的条目绝不能写回 notes/，否则重建索引时会"复活"
        if (n.deletedAt) {
          if (library.fileExists(n.id)) library.removeNote(n.id)
          hashCache.delete(n.id)
          entries.push(library.entryOf(n, folder.id, n.accessCount, n.lastUsedAt, n.deletedAt))
          continue
        }
        const h = noteHash(n)
        if (hashCache.get(n.id) !== h) {
          library.writeNote(n, folder.id)
          hashCache.set(n.id, h)
        }
        entries.push(library.entryOf(n, folder.id, n.accessCount, n.lastUsedAt, n.deletedAt))
      }
    }
    library.writeIndex(entries)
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
    library.ensure()
    // 首次切换：把内存里已有的记忆先落盘
    const inMemory = Object.values(state.folders).reduce((a, f) => a + (f.notes || []).length, 0)
    if (inMemory) flushToFiles()
    const { byFolder } = library.load()
    let total = 0
    for (const folder of Object.values(state.folders)) {
      const next = byFolder.get(folder.id) || []
      folder.notes.length = 0
      for (const n of next) folder.notes.push(n)
      total += next.length
    }
    const orphans = byFolder.get('') || []
    if (orphans.length) {
      const first = Object.values(state.folders)[0]
      if (first) for (const n of orphans) first.notes.push(n)
      total += orphans.length
    }
    hashCache.clear()
    for (const folder of Object.values(state.folders || {})) for (const n of folder.notes || []) hashCache.set(n.id, noteHash(n))
    return total
  }

  state.storage = state.storage || {}
  if (!state.storage.kind) state.storage.kind = 'json'
  if (!state.storage.memoryDir) state.storage.memoryDir = memoryRoot()
  hydrateFromFiles()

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
    max: '每一轮都重新判断要不要记；宁可多记一条，也别漏掉。',
    low: '只有主人明确说「记住」时才记。',
  }

  function highRule() {
    const r = state.memory.highRule || DEFAULT_HIGH_RULE
    return {
      minImportance: clampInt(r.minImportance, 1, 5, DEFAULT_HIGH_RULE.minImportance),
      types: Array.isArray(r.types) && r.types.length ? r.types.filter((t) => TYPES.includes(t)) : DEFAULT_HIGH_RULE.types.slice(),
      maxPerTurn: clampInt(r.maxPerTurn, 1, 5, DEFAULT_HIGH_RULE.maxPerTurn),
    }
  }

  function eagerText() {
    if (state.memory.eagerness === 'high') {
      const r = highRule()
      const names = r.types.map((t) => TYPE_LABEL[t] || t).join('、')
      return `遇到明显持久的事就记一条；只记重要度 ≥${r.minImportance} 的 ${names}，每轮最多 ${r.maxPerTurn} 条。`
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
    lines.push('要记时调用 soul_note：一句话说清，type 选 fact/preference/event/agreement/self，importance 1–5。')
    const s = state.persona.selfEdit
    const editable = ['persona', 'bias', 'eagerness'].filter((k) => s[k] && s[k] !== 'off')
    if (editable.length) {
      lines.push('主人授权你修改：' + editable.join('、') + '。确有必要时调用 soul_evolve（会自动记录历史）。')
    }
    if (state.persona.userRules.trim()) {
      lines.push('主人补充的准则（最高优先级，不可修改）：' + state.persona.userRules.trim())
    }
    return lines.join('\n')
  }

  // ---------- memory engine ----------

  function retention(note) {
    const now = Date.now()
    const last = Date.parse(note.lastUsedAt || note.createdAt || '') || now
    const days = Math.max(0, (now - last) / 86400000)
    const imp = clampInt(note.importance, 1, 5, 3)
    const k = Number.isFinite(state.limits.retentionK) ? state.limits.retentionK : 1
    return Math.exp(-days / (k * (3 + imp * 4)))
  }

  function score(note) {
    const strength = 1 + 0.3 * Math.min(note.accessCount || 0, 10)
    const bias = (state.memory.bias[note.type] ?? 2) / 2
    return retention(note) * strength * bias
  }

  /** 注入时用的正文：优先概述，回退正文前 80 字 */
  function displayText(note) {
    const s = typeof note.summary === 'string' ? note.summary.trim() : ''
    if (s) return s
    return String(note.text || '').slice(0, 80)
  }

  function pickNotes() {
    const limits = state.limits
    const ranked = state.memory.notes
      .filter((n) => !n.deletedAt)
      .map((n) => ({ n, s: score(n) }))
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

  function reinforce(list) {
    if (!list.length) return
    const now = nowIso()
    for (const n of list) {
      n.accessCount = (n.accessCount || 0) + 1
      n.lastUsedAt = now
    }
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
    while (state.memory.notes.length > state.limits.maxNotes) {
      // 基础类（约定 / 自我）不参与淘汰
      const pool = state.memory.notes
        .map((n, i) => ({ n, i }))
        .filter((x) => x.n.type !== 'agreement' && x.n.type !== 'self')
      if (!pool.length) break
      let worst = pool[0]
      for (const x of pool) if (score(x.n) < score(worst.n)) worst = x
      // 文件模式下：淘汰要连文件一起进回收站，否则下次重建索引会复活
      if (filesMode && filesMode()) {
        try {
          library.removeNote(worst.n.id)
        } catch {}
        hashCache.delete(worst.n.id)
      }
      state.memory.notes.splice(worst.i, 1)
    }
  }

  function addNote(text, type, importance, sessionId, force = false, opts = {}) {
    const clean = String(text || '').trim().replace(/\s+/g, ' ')
    if (!clean) return { ok: false, reason: 'empty' }
    const t = TYPES.includes(type) ? type : 'fact'
    if (!force && (state.memory.bias[t] ?? 2) <= 0) return { ok: false, reason: 'bias-off' }
    if (!force && state.memory.eagerness === 'high') {
      const r = highRule()
      if (!r.types.includes(t)) return { ok: false, reason: 'type-off' }
      if (clampInt(importance, 1, 5, 3) < r.minImportance) return { ok: false, reason: 'below-threshold' }
    }
    const origin = opts.origin === 'user' ? 'U' : 'A'
    const summary = typeof opts.summary === 'string' && opts.summary.trim() ? opts.summary.trim().slice(0, 120) : null

    const exact = state.memory.notes.find((n) => !n.deletedAt && n.text.trim() === clean)
    if (exact) {
      exact.accessCount = (exact.accessCount || 0) + 1
      exact.lastUsedAt = nowIso()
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
      near.importance = Math.max(clampInt(near.importance, 1, 5, 3), clampInt(importance, 1, 5, 3))
      near.accessCount = (near.accessCount || 0) + 1
      near.lastUsedAt = nowIso()
      persist(true)
      return { ok: true, count: state.memory.notes.length, merged: true }
    }

    state.memory.notes.push({
      id: nextId(origin),
      origin: origin === 'U' ? 'user' : 'agent',
      type: t,
      summary,
      text: clean.slice(0, 400),
      importance: clampInt(importance, 1, 5, 3),
      createdAt: nowIso(),
      lastUsedAt: null,
      accessCount: 0,
      mergedFrom: [],
      deletedAt: null,
      sessionId: typeof sessionId === 'string' ? sessionId : undefined,
    })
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
    const picked = pickNotes()
    reinforce(picked)
    const lines = [personaText()]
    if (picked.length) {
      lines.push(
        '',
        '## 你们相处中你想起的事',
        '下面这些是此刻浮上来的记忆，让它们自然影响语气和判断，不要逐条复述，也不要一次全说。',
        ...picked.map((n) => `- ${displayText(n)}`),
      )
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

    if (target === 'persona') {
      const text = String(value || '').trim()
      if (text.length < 2 || text.length > 1200) return { ok: false, reason: 'bad-length' }
    } else if (target === 'bias') {
      if (!value || typeof value !== 'object') return { ok: false, reason: 'bad-value' }
      for (const t of TYPES) if (!Number.isFinite(Number(value[t]))) return { ok: false, reason: 'bad-value' }
    } else if (!EAGERNESS.includes(value)) return { ok: false, reason: 'bad-value' }

    if (mode === 'propose') {
      state.persona.proposal = { target, value, reason: String(reason || '').slice(0, 200), at: nowIso() }
      persist(true)
      return { ok: true, mode: 'propose' }
    }

    pushHistory(target, currentValue(target), typeof value === 'string' ? value : JSON.stringify(value), reason)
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
    ctx.effect(() => ctx.systemPrompt.section({ name: 'soul-grow', order, text: (c) => compose(c) }))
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
          '一句话说清；只在确实该记时调用，不要记流水账。',
        parameters: {
          type: 'object',
          properties: {
            note: { type: 'string', description: '一句话。' },
            type: {
              type: 'string',
              enum: TYPES,
              description: 'fact 事实 / preference 偏好 / event 事件 / agreement 约定 / self 自我',
            },
            importance: { type: 'integer', minimum: 1, maximum: 5, description: '1 边角料 – 5 很重要' },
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
          const r = addNote(a.note, a.type, a.importance, exec && exec.agent ? String(exec.agent.id) : undefined)
          store.audit({ actor: 'agent', action: 'note.note', type: a.type, detail: r })
          return r
        },
      }),
    )

    ctx.effect(() =>
      canTools && ctx.tools.register({
        name: 'soul_recall',
        description: '查看你当前的人格、记忆准则，以及此刻最容易想起的几条记忆。',
        parameters: { type: 'object', properties: {}, additionalProperties: false },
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
        async execute() {
          return {
            persona: personaText(),
            eagerness: state.memory.eagerness,
            count: state.memory.notes.length,
            notes: pickNotes().map((n) => displayText(n)),
          }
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

  function snapshot() {
    const ranked = state.memory.notes
      .map((n) => ({ ...n, score: Number(score(n).toFixed(3)) }))
      .sort((a, b) => b.score - a.score)
    const alive = state.memory.notes.filter((n) => !n.deletedAt).length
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
      memory: { eagerness: state.memory.eagerness, bias: state.memory.bias, highRule: highRule(), notes: ranked },
      limits: state.limits,
      storage: state.storage || { externalDir: '' },
      storageStatus: store.status(),
      library: {
        root: memoryRoot(),
        notesDir: join(memoryRoot(), 'notes'),
        deletedDir: join(memoryRoot(), '.deleted'),
        mode: filesMode() ? 'files' : 'json',
        onDisk: filesMode() ? library.readIndex().filter((e) => !e.deletedAt).length : 0,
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
    try {
      const { spawn } = await import('node:child_process')
      const child = spawn('cmd.exe', ['/c', 'start', '', dir], { detached: true, stdio: 'ignore', windowsHide: true })
      child.unref()
      return 'cmd-start'
    } catch {}
    try {
      execFile('explorer.exe', [dir], () => {})
      return 'explorer'
    } catch {}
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
        const hits = library.search(q, 30)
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
      const ranked = state.memory.notes
        .filter((n) => !n.deletedAt)
        .map((n) => ({
          id: n.id,
          type: n.type,
          importance: n.importance,
          summary: n.summary || null,
          text: String(n.text || '').slice(0, 160),
          createdAt: n.createdAt || null,
          lastUsedAt: n.lastUsedAt || null,
          accessCount: n.accessCount || 0,
          score: Number(score(n).toFixed(3)),
        }))
        .sort((a, b) => b.score - a.score)
      const top = ranked.slice(0, topN)
      const topIds = new Set(top.map((n) => n.id))
      const bottom = ranked
        .filter((n) => !topIds.has(n.id))
        .slice(-bottomN)
        .reverse()
      return json(res, 200, { ok: true, total: ranked.length, top, bottom })
    }
    // 用系统默认程序打开某条记忆文件
    if (path === '/soul-grow/api/open' && req.method === 'POST') {
      const body = await readBody(req)
      const id = String(body.id || '')
      if (!filesMode()) return json(res, 200, { ok: false, reason: 'json-mode' })
      if (!/^[AU]-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{4}$/.test(id)) return json(res, 200, { ok: false, reason: 'bad-id' })
      const target = library.fileOf(id)
      if (!library.fileExists(id)) return json(res, 200, { ok: false, reason: 'not-found' })
      execFile('cmd.exe', ['/c', 'start', '', target], { windowsHide: true }, () => {})
      return json(res, 200, { ok: true, path: target })
    }
    if (path !== '/soul-grow/api/action' || req.method !== 'POST') return json(res, 404, { ok: false })

    const body = await readBody(req)
    const action = String(body.action || '')
    store.audit({ actor: 'user', action, target: body.id || null })
    switch (action) {
      case 'add': {
        const last = addNote(body.note, body.type, body.importance, undefined, true, {
          origin: 'user',
          summary: body.summary,
        })
        return json(res, 200, { ...snapshot(), last })
      }
      case 'update': {
        const n = state.memory.notes.find((x) => x.id === body.id)
        if (n) {
          if (typeof body.text === 'string' && body.text.trim()) n.text = body.text.trim().slice(0, 400)
          if (typeof body.summary === 'string') n.summary = body.summary.trim().slice(0, 120) || null
          if (TYPES.includes(body.type)) n.type = body.type
          if (body.importance !== undefined) n.importance = clampInt(body.importance, 1, 5, 3)
          persist(true)
        }
        return json(res, 200, snapshot())
      }
      case 'delete': {
        const n = state.memory.notes.find((x) => x.id === body.id)
        if (n) n.deletedAt = nowIso()
        if (n && filesMode()) library.removeNote(n.id)
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'restore': {
        const n = state.memory.notes.find((x) => x.id === body.id)
        if (!n) return json(res, 200, { ok: false, reason: 'not-found' })
        n.deletedAt = null
        if (filesMode()) library.restoreNote(n.id)
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'clear':
        state.memory.notes = []
        if (filesMode()) {
          for (const e of library.readIndex()) library.removeNote(e.id)
          library.writeIndex([])
          hashCache.clear()
        }
        persist(true)
        return json(res, 200, snapshot())
      case 'files.mode': {
        const kind = body.kind === 'files' ? 'files' : 'json'
        if (body.memoryDir) useLibraryRoot(String(body.memoryDir).trim())
        state.storage = state.storage || {}
        state.storage.kind = kind
        if (kind === 'files') {
          // 切到文件模式：先把内存里的记忆落盘，再按库重载
          library.ensure()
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
        library.ensure()
        if (filesMode()) flushToFiles()
        const entries = library.scan()
        hashCache.clear()
        hydrateFromFiles()
        persist(true)
        store.audit({ actor: 'user', action: 'files.rebuild', detail: { notes: entries.length } })
        return json(res, 200, { ...snapshot(), rebuilt: entries.length })
      }
      case 'storage': {
        const dir = typeof body.externalDir === 'string' ? body.externalDir.trim() : ''
        // 配置镜像不能放进记忆库内部（会往 notes 旁边写 state.json，污染记忆库）
        const libRoot = memoryRoot()
        const norm = dir
        const within = (base, target) => {
          if (!base || !target) return false
          const rel = relative(resolve(base), resolve(target))
          return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
        }
        // 镜像目录不能落在记忆库里，也不能是记忆库的上级（否则等于写回自己）
        if (norm && (within(libRoot, norm) || within(norm, libRoot))) {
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
        state.activeSoulId = soul.id
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'group.dissolve': {
        const fid = String(body.folderId || '')
        const folder = state.folders[fid]
        if (!folder) return json(res, 200, { ok: false, reason: 'not-found' })
        const members = (folder.soulIds || []).map((id) => state.souls[id]).filter(Boolean)
        if (members.length <= 1) return json(res, 200, { ok: false, reason: 'not-a-group' })
        const keep = members[0]
        keep.folderId = fid
        folder.soulIds = [keep.id]
        if (typeof folder.name !== 'string' || !folder.name.trim() || / \+ /.test(folder.name)) {
          folder.name = keep.name + ' 的记忆'
        }
        const detached = []
        for (const s of members.slice(1)) {
          const nf = {
            id: 'f' + Math.random().toString(36).slice(2, 8),
            name: s.name + ' 的记忆',
            notes: [],
            soulIds: [s.id],
          }
          state.folders[nf.id] = nf
          s.folderId = nf.id
          detached.push(s.id)
        }
        persist(true)
        store.audit({ actor: 'user', action: 'group.dissolve', detail: { folder: fid, kept: keep.id, detached } })
        return json(res, 200, snapshot())
      }
      case 'soul.group': {
        const ids = Array.isArray(body.sessionIds)
          ? body.sessionIds.filter((x) => typeof x === 'string' && x).slice(0, 50)
          : []
        if (ids.length < 2) return json(res, 200, { ok: false, reason: 'need-two' })
        const titles = Array.isArray(body.sessionTitles) ? body.sessionTitles : []
        const souls = ids.map((sid, i) => ensureSoulFor(sid, titles[i]))
        const targetId = souls[0].folderId
        if (!state.folders[targetId]) {
          state.folders[targetId] = { id: targetId, name: '共享记忆', notes: [], soulIds: [] }
        }
        const target = state.folders[targetId]
        for (const s of souls.slice(1)) {
          const f = state.folders[s.folderId]
          if (f && f.id !== targetId) {
            // 合并记忆到共享文件夹
            for (const n of f.notes) target.notes.push(n)
            f.soulIds = f.soulIds.filter((x) => x !== s.id)
            if (!f.soulIds.length) delete state.folders[f.id]
          }
          s.folderId = targetId
        }
        target.soulIds = souls.map((s) => s.id)
        if (typeof body.name === 'string' && body.name.trim()) target.name = body.name.trim().slice(0, 40)
        else target.name = souls.map((s) => s.name).join(' + ').slice(0, 40)
        state.activeSoulId = souls[0].id
        persist(true)
        store.audit({ actor: 'user', action: 'soul.group', detail: { sessions: ids, folder: targetId } })
        return json(res, 200, snapshot())
      }
      case 'soul.ungroup': {
        const sid = String(body.sessionId || '')
        const soul = soulForSession(sid)
        if (!soul) return json(res, 200, { ok: false, reason: 'not-found' })
        const folder = state.folders[soul.folderId]
        if (!folder || folder.soulIds.length <= 1) return json(res, 200, snapshot())
        const newFolder = {
          id: 'f' + Math.random().toString(36).slice(2, 8),
          name: soul.name + ' 的记忆',
          // 复制一份记忆，但重新发号——编号在整份 state 内必须唯一，直接拷 id 会和组里撞号
          notes: folder.notes.map((n) => ({ ...JSON.parse(JSON.stringify(n)), id: nextId(n.origin === 'user' ? 'U' : 'A') })),
          soulIds: [soul.id],
        }
        state.folders[newFolder.id] = newFolder
        folder.soulIds = folder.soulIds.filter((x) => x !== soul.id)
        soul.folderId = newFolder.id
        persist(true)
        store.audit({ actor: 'user', action: 'soul.ungroup', detail: { session: sid } })
        return json(res, 200, snapshot())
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
        if (l.retentionK !== undefined) {
          const k = Number(l.retentionK)
          if (Number.isFinite(k)) state.limits.retentionK = Math.min(3, Math.max(0.5, k))
        }
        trim()
        persist(true)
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
            minImportance: clampInt(r.minImportance, 1, 5, DEFAULT_HIGH_RULE.minImportance),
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
