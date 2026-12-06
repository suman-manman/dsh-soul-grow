// soul-grow · 实验性增强模块
//
// 状态：**实验性验证阶段，不稳定**。
// 默认全部关闭；不开启时本模块不产生任何行为变化（compose 不追加、数据不改、不写文件）。
//
// 三个能力（都来自 soul-core 的验证方向）：
//   links     联想：用字符二元组把相似记忆连起来，注入时带出 1–2 条"相关记忆"
//   educate   教育：约定/自我/主人准则作为硬约束，并写清"记忆怎么用"
//   heartbeat 心跳：手动触发一次整理，写一篇日记到 logs/diary-YYYY-MM.md
//
// 设计约束：
//   * 不新增依赖、不改现有数据结构（links 只在内存算）
//   * 不改召回算法本身，只在注入时"叠加"相关内容
//   * 心跳只写日志，不删/不改记忆

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join as joinPath } from 'node:path'

export const DEFAULT_EXPERIMENTAL = {
  enabled: false,
  links: true,
  educate: true,
  heartbeat: false,
  lastTickAt: null,
  lastDiary: null,
}

const PUNCT = /[\s\p{P}]/gu

export function normalizeExperimental(raw) {
  const out = Object.assign({}, DEFAULT_EXPERIMENTAL)
  if (raw && typeof raw === 'object') {
    for (const k of ['enabled', 'links', 'educate', 'heartbeat']) {
      if (typeof raw[k] === 'boolean') out[k] = raw[k]
    }
    if (typeof raw.lastTickAt === 'string') out.lastTickAt = raw.lastTickAt
    if (typeof raw.lastDiary === 'string') out.lastDiary = raw.lastDiary
  }
  return out
}

export function bigrams(text) {
  const t = String(text || '').replace(PUNCT, '')
  const set = new Set()
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2))
  return set
}

export function jaccard(a, b) {
  const A = typeof a === 'string' ? bigrams(a) : a
  const B = typeof b === 'string' ? bigrams(b) : b
  if (!A.size || !B.size) return 0
  let inter = 0
  for (const x of A) if (B.has(x)) inter++
  return inter / (A.size + B.size - inter)
}

/** 纯内存联想图：同类型 + 相似度 ≥ 阈值，每篇最多 linkMax 条 */
export function buildLinks(notes, opts = {}) {
  const min = opts.min ?? 0.15
  const linkMax = opts.linkMax ?? 3
  const list = notes.filter((n) => n && !n.deletedAt && String(n.text || '').trim())
  const map = new Map()
  for (const a of list) {
    const cand = []
    for (const b of list) {
      if (a.id === b.id || a.type !== b.type) continue
      let w = jaccard(a.text, b.text)
      const ta = String(a.text)
      const tb = String(b.text)
      if (ta && tb && (ta.includes(tb) || tb.includes(ta))) w = Math.max(w, 0.8)
      if (w >= min) cand.push({ to: b.id, weight: Number(w.toFixed(3)) })
    }
    cand.sort((x, y) => y.weight - x.weight)
    map.set(a.id, cand.slice(0, linkMax))
  }
  return map
}

/** 从已注入的记忆出发，找 1–2 条相关但没被注入的 */
export function relatedNotes(notes, pickedIds, opts = {}) {
  const limit = opts.limit ?? 2
  const links = buildLinks(notes, opts)
  const seen = new Set(pickedIds)
  const scored = new Map()
  for (const id of pickedIds) {
    for (const link of links.get(id) || []) {
      if (seen.has(link.to)) continue
      scored.set(link.to, (scored.get(link.to) || 0) + link.weight)
    }
  }
  const byId = new Map(notes.map((n) => [n.id, n]))
  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id, w]) => ({ note: byId.get(id), weight: w }))
    .filter((x) => x.note && !x.note.deletedAt)
    .slice(0, limit)
}

const LABEL = { agreement: '约定', self: '自我', rule: '宪法' }

/** 教育段：硬约束 + 记忆怎么用。返回字符串数组（空数组 = 不追加） */
export function composeEducation(notes, persona, opts = {}) {
  const alive = notes.filter((n) => n && !n.deletedAt && !n.archived)
  const lines = []
  const rules = String((persona && persona.userRules) || '').trim()
  if (rules) {
    lines.push('## 主人写下的准则（最高优先级，不可违反）')
    lines.push(rules)
    lines.push('')
  }
  for (const type of ['agreement', 'self']) {
    const list = alive.filter((n) => n.type === type)
    if (!list.length) continue
    lines.push('## ' + (type === 'agreement' ? '约定（主人明确要求过的，优先于偏好）' : '你对自己的认识'))
    for (const n of list.slice(0, 8)) lines.push('- ' + n.text)
    lines.push('')
  }
  const pref = alive.filter((n) => n.type === 'preference')
  const fact = alive.filter((n) => n.type === 'fact')
  const event = alive.filter((n) => n.type === 'event')
  if (pref.length || fact.length || event.length) {
    lines.push('## 你记得的事该怎么用')
    if (pref.length) {
      lines.push('- 偏好类：影响你的说话方式和默认做法，不必每次说出来。')
      lines.push('  例如：' + pref.slice(0, 3).map((n) => n.text).join('；'))
    }
    if (fact.length) {
      lines.push('- 事实类：当作已知背景，别再问一遍。')
      lines.push('  例如：' + fact.slice(0, 3).map((n) => n.text).join('；'))
    }
    if (event.length) {
      lines.push('- 事件类：用来理解上下文和情绪，不要逐条复述。')
      lines.push('  例如：' + event.slice(0, 2).map((n) => n.text).join('；'))
    }
    lines.push('- 约定和自我是硬约束，跟偏好冲突时以它们为准。')
    lines.push('')
  }
  return lines
}

const dayKey = (d) => {
  const p = (v) => String(v).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const monthKey = (d) => dayKey(d).slice(0, 7)

function simpleScore(n, now) {
  const last = Date.parse(n.lastUsedAt || n.createdAt || '') || now
  const days = Math.max(0, (now - last) / 86400000)
  const imp = Math.min(5, Math.max(1, Number(n.importance) || 3))
  const retention = Math.exp(-days / (3 + imp * 4))
  const strength = 1 + 0.3 * Math.min(Number(n.accessCount) || 0, 10)
  return retention * strength
}

/**
 * 心跳：只读 + 只写日记，不改记忆
 * @returns {{added:number, similar:number, top:Array, diary:string|null}}
 */
export function tickDiary(store, notes, state, now = Date.now()) {
  const alive = notes.filter((n) => n && !n.deletedAt)
  const today = dayKey(new Date(now))
  const added = alive.filter((n) => String(n.createdAt || '').slice(0, 10) === today).length

  // 相似对（只统计，不动数据）
  let similar = 0
  for (let i = 0; i < alive.length; i++) {
    for (let j = i + 1; j < alive.length; j++) {
      if (alive[i].type !== alive[j].type) continue
      if (jaccard(alive[i].text, alive[j].text) > 0.65) similar++
    }
  }

  const top = alive
    .map((n) => ({ n, s: simpleScore(n, now) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, 3)

  const lines = []
  lines.push(`## 心跳 ${new Date(now).toTimeString().slice(0, 5)}`)
  lines.push(`- 库里有 ${alive.length} 条记忆`)
  if (added) lines.push(`- 今天新记了 ${added} 条`)
  if (similar) lines.push(`- 发现 ${similar} 对很像的记忆（可以合并）`)
  if (top.length) lines.push(`- 最容易想起来的是：${top.map((x) => x.n.text.slice(0, 18)).join('；')}`)
  if (!added && !similar) lines.push('- 今天没什么变化，安静的一天')

  let diary = null
  try {
    if (store && store.auditDir) {
      mkdirSync(store.auditDir, { recursive: true })
      const file = joinPath(store.auditDir, `diary-${monthKey(new Date(now))}.md`)
      const head = existsSync(file) ? readFileSync(file, 'utf8').replace(/\s+$/, '') : `# ${monthKey(new Date(now))} 日记`
      writeFileSync(file, head + '\n\n' + lines.join('\n') + '\n', 'utf8')
      diary = file
    }
  } catch {
    diary = null
  }
  return { added, similar, top: top.map((x) => ({ id: x.n.id, text: x.n.text, score: Number(x.s.toFixed(3)) })), diary }
}
