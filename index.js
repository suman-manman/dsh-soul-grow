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
import {
  composeEducation,
  normalizeExperimental,
  relatedNotes,
  tickDiary,
} from './experimental.js'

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
  raw.experimental = normalizeExperimental(raw.experimental)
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
    const root = memoryRoot()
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
      libCache.set(key, createLibrary({ root: join(memoryRoot(), dir || key) }))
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

  function filesMode() {
    return !!(state.storage && state.storage.kind === 'files')
  }

  const noteHash = (n) =>
    `${n.type}|${n.importance}|${n.summary || ''}|${n.createdAt || ''}|${String(n.text || '')}`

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
      L.push('- high 档条件：重要度 ≥ ' + (c.memory.highRule.minImportance ?? 2) + '，类型 ' + ((c.memory.highRule.types || []).join('/') || '不限'))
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
      minImportance: clampInt(r.minImportance, 1, 5, DEFAULT_HIGH_RULE.minImportance),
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
    lines.push('要记时调用 soul_note：一句话说清，type 选 fact/preference/event/agreement/self，importance 1–5。')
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
    // 实验性：教育段（约定/自我/主人准则当硬约束）
    const ex = state.experimental
    const exOn = !!(ex && ex.enabled)
    if (exOn && ex.educate) {
      const edu = composeEducation(state.memory.notes, state.persona)
      if (edu.length) lines.push('', ...edu)
    }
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
    // 实验性：联想，把与已注入记忆相关但没被选中的 1–2 条带出来
    if (exOn && ex.links && picked.length) {
      try {
        const extra = relatedNotes(state.memory.notes.filter((n) => !n.deletedAt), picked.map((n) => n.id), { limit: 2 })
        if (extra.length) {
          lines.push('', '## 相关的记忆', '这些跟上面有关，可以一起参考，不必刻意提起：', ...extra.map((x) => `- ${displayText(x.note)}`))
        }
      } catch {}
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
          '一句话说清。拿不准时优先记下来（重要度可给 1–2），漏掉比多一条更可惜；但同一件事不要重复记。',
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
      experimental: state.experimental,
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
      'soul.group',
      'soul.ungroup',
      'group.dissolve',
      'sessions.sync',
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
      case 'experimental': {
        state.experimental = normalizeExperimental(body.experimental)
        persist(true)
        return json(res, 200, snapshot())
      }
      case 'experimental.tick': {
        // store 顶层没有 auditDir，从 status() 取
        const logs = (store.status && store.status()) || {}
        const r = tickDiary({ auditDir: logs.auditDir || '' }, state.memory.notes, state)
        state.experimental = normalizeExperimental(state.experimental)
        state.experimental.lastTickAt = nowIso()
        if (r.diary) state.experimental.lastDiary = r.diary
        persist(true)
        return json(res, 200, { ...snapshot(), tick: r })
      }
      case 'add': {
        const last = addNote(body.note, body.type, body.importance, undefined, true, {
          origin: 'user',
          summary: body.summary,
        })
        return json(res, 200, { ...snapshot(), last })
      }
      case 'update': {
        const hit = findNote(String(body.id || ''))
        if (hit) {
          const n = hit.n
          if (typeof body.text === 'string' && body.text.trim()) n.text = body.text.trim().slice(0, 400)
          if (typeof body.summary === 'string') n.summary = body.summary.trim().slice(0, 120) || null
          if (TYPES.includes(body.type)) n.type = body.type
          if (body.importance !== undefined) n.importance = clampInt(body.importance, 1, 5, 3)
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
        // 记忆库搬家：先复制 → 核对条数 → 才切配置；旧目录改名保留，任何一步失败都不动原库
        const target = typeof body.targetDir === 'string' ? body.targetDir.trim() : ''
        if (!target) return json(res, 200, { ok: false, reason: 'no-target', error: '请先选一个目标文件夹' })
        if (!isAbsolute(target)) {
          return json(res, 200, { ok: false, reason: 'relative', error: '目标位置要填完整路径，例如 D:\\soul-grow-memory' })
        }
        if (!filesMode()) {
          return json(res, 200, {
            ok: false,
            reason: 'json-mode',
            error: '当前是 JSON 模式，记忆存在 state.json 里，先切到文件模式再搬',
          })
        }
        const from = resolve(memoryRoot())
        const to = resolve(target)
        if (from === to) return json(res, 200, { ok: false, reason: 'same-dir', error: '目标位置就是现在的位置' })
        if (isWithin(from, to) || isWithin(to, from)) {
          return json(res, 200, { ok: false, reason: 'nested', error: '目标不能是记忆库内部目录，也不能是它的上级目录' })
        }
        if (existsSync(to)) {
          let entries = []
          try {
            entries = readdirSync(to)
          } catch {}
          if (entries.length) {
            return json(res, 200, { ok: false, reason: 'not-empty', error: '目标文件夹不是空的，为防覆盖请换个空文件夹' })
          }
        }
        // 先把内存里最新的记忆落到旧库，再按文件搬
        // 先把内存里最新的记忆落到各库，再整根搬家
        for (const { lib } of libsOf()) lib.ensure()
        flushToFiles()
        const listMd = (dir) => {
          try {
            return readdirSync(dir).filter((f) => f.endsWith('.md'))
          } catch {
            return []
          }
        }
        const plan = libsOf().map(({ folder, lib }) => ({
          folderId: folder.id,
          from: lib.paths.root,
          to: join(to, folder.dir || folder.id),
          count: listMd(join(lib.paths.root, 'notes')).length,
        }))
        const wantTotal = plan.reduce((a, p) => a + p.count, 0)
        const madeByUs = !existsSync(to)
        try {
          for (const p of plan) {
            mkdirSync(join(p.to, 'notes'), { recursive: true })
            mkdirSync(join(p.to, '.deleted'), { recursive: true })
            for (const f of listMd(join(p.from, 'notes'))) copyFileSync(join(p.from, 'notes', f), join(p.to, 'notes', f))
            for (const f of listMd(join(p.from, '.deleted'))) {
              copyFileSync(join(p.from, '.deleted', f), join(p.to, '.deleted', f))
            }
          }
          const gotTotal = plan.reduce((a, p) => a + listMd(join(p.to, 'notes')).length, 0)
          if (gotTotal !== wantTotal) {
            throw new Error('条数对不上：目标 ' + gotTotal + ' 个文件，原库 ' + wantTotal + ' 个')
          }
        } catch (e) {
          if (madeByUs) {
            try {
              rmSync(to, { recursive: true, force: true })
            } catch {}
          }
          return json(res, 200, { ok: false, reason: 'copy-failed', error: '复制失败：' + String((e && e.message) || e) })
        }
        // 核对通过才切配置；旧根目录改名保留，随时能拿回来
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
        let keptAt = null
        try {
          const bak = from + '.old-' + stamp
          if (!existsSync(bak)) {
            renameSync(from, bak)
            keptAt = bak
          }
        } catch {}
        useLibraryRoot(to)
        state.storage = state.storage || {}
        state.storage.kind = 'files'
        state.storage.memoryDir = to
        for (const { lib } of libsOf()) lib.ensure()
        hashCache.clear()
        hydrateFromFiles()
        persist(true)
        store.audit({ actor: 'user', action: 'files.migrate', detail: { from, to, keptAt, notes: wantTotal } })
        return json(res, 200, {
          ...snapshot(),
          migration: { ok: true, from, to, keptAt, notes: wantTotal },
        })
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
