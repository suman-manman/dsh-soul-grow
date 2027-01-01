// soul-grow 记忆库（文件后端，v2.2.0）
//
// 设计要点：
//   * 每条记忆 = 一个 .md 文件，文件名就是编号；正文在 front matter 之后。
//   * 文件是唯一真相；`.index/notes.jsonl` 只是派生缓存（id → 路径/类型/重要度/摘要/正文/使用数据）。
//   * 使用数据（accessCount / lastUsedAt）只写索引，不写回记忆文件，避免每轮回写文件。
//   * 删除 = 移到 `.deleted/`，可恢复；索引里标记 deletedAt。
//   * 索引坏了/缺了：scan() 从目录重建，内容不丢。

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const FM = '---\n'

function esc(v) {
  return String(v == null ? '' : v).replace(/\r?\n/g, ' ')
}

export function createLibrary(options = {}) {
  const root = options.root
  const notesDir = join(root, 'notes')
  const deletedDir = join(root, '.deleted')
  const indexDir = join(root, '.index')
  const indexFile = join(indexDir, 'notes.jsonl')
  const personalDir = join(root, 'personal')

  function ensure() {
    for (const d of [root, notesDir, deletedDir, indexDir, personalDir]) mkdirSync(d, { recursive: true })
  }

  function fileOf(id) {
    return join(notesDir, `${id}.md`)
  }
  function trashOf(id) {
    return join(deletedDir, `${id}.md`)
  }

  function render(note, folderId) {
    const head = [
      FM.trim(),
      `id: ${esc(note.id)}`,
      `type: ${esc(note.type)}`,
      `importance: ${Number(note.importance) || 3}`,
      `createdAt: ${esc(note.createdAt || '')}`,
      `folder: ${esc(folderId || '')}`,
      `sessionId: ${esc(note.sessionId || '')}`,
      `origin: ${esc(note.origin || 'agent')}`,
      `summary: ${esc(note.summary || '')}`,
      `relates: ${esc(JSON.stringify(Array.isArray(note.relates) ? note.relates : []))}`,
      `---`,
      '',
      String(note.text || ''),
      '',
    ]
    return head.join('\n')
  }

  function parse(text, fallbackId) {
    const out = { id: fallbackId, type: 'fact', importance: 3, createdAt: null, folder: '', sessionId: '', origin: 'agent', summary: null, relates: [], text: '' }
    if (text.startsWith(FM)) {
      const end = text.indexOf('\n---', 3)
      if (end > 0) {
        const head = text.slice(3, end).split('\n')
        for (const line of head) {
          const i = line.indexOf(':')
          if (i < 0) continue
          const k = line.slice(0, i).trim()
          const v = line.slice(i + 1).trim()
          if (!k) continue
          if (k === 'importance') out.importance = Number(v) || 3
          else if (k === 'relates') {
            try {
              const arr = JSON.parse(v)
              out.relates = Array.isArray(arr) ? arr.filter((r) => r && typeof r.id === 'string' && typeof r.kind === 'string') : []
            } catch {
              out.relates = []
            }
          } else if (k in out) out[k] = v
        }
        out.text = text.slice(end, end + 4).trim() === '---' ? text.slice(end + 4).trim() : text
      }
    } else {
      out.text = text.trim()
    }
    if (!out.summary) out.summary = null
    if (!out.id) out.id = fallbackId
    return out
  }

  function entryOf(note, folderId, accessCount = 0, lastUsedAt = null, deletedAt = null) {
    return {
      id: note.id,
      folder: folderId || note.folder || '',
      type: note.type,
      importance: Number(note.importance) || 3,
      createdAt: note.createdAt || null,
      sessionId: note.sessionId || null,
      origin: note.origin || 'agent',
      summary: note.summary || null,
      text: String(note.text || '').slice(0, 500),
      accessCount: Number(accessCount) || 0,
      lastUsedAt: lastUsedAt || null,
      refer: Number.isFinite(Number(note.refer)) ? Number(note.refer) : Number(accessCount) || 0,
      lastMentionAt: note.lastMentionAt || lastUsedAt || null,
      relates: Array.isArray(note.relates) ? note.relates : [],
      deletedAt: deletedAt || null,
    }
  }

  function writeIndex(entries) {
    ensure()
    const lines = entries.map((e) => JSON.stringify(e)).join('\n')
    const tmp = `${indexFile}.tmp`
    writeFileSync(tmp, lines + (lines ? '\n' : ''), 'utf8')
    renameSync(tmp, indexFile)
  }

  function readIndex() {
    try {
      const raw = readFileSync(indexFile, 'utf8')
      return raw.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    } catch {
      return []
    }
  }

  /** 从 notes/ 目录重建索引（内容不丢，只重建缓存） */
  function scan() {
    ensure()
    const entries = []
    let files = []
    try {
      files = readdirSync(notesDir).filter((f) => f.endsWith('.md'))
    } catch {
      files = []
    }
    for (const f of files) {
      const id = f.replace(/\.md$/, '')
      try {
        const note = parse(readFileSync(join(notesDir, f), 'utf8'), id)
        entries.push(entryOf(note, note.folder))
      } catch {
        // 单个坏文件跳过，不影响其它
      }
    }
    // 回收站里的记一条 deleted 占位，避免“删了又回来”
    try {
      for (const f of readdirSync(deletedDir).filter((x) => x.endsWith('.md'))) {
        const id = f.replace(/\.md$/, '')
        if (entries.some((e) => e.id === id)) continue
        entries.push({ id, folder: '', type: 'fact', importance: 3, createdAt: null, sessionId: null, origin: 'agent', summary: null, text: '', accessCount: 0, lastUsedAt: null, refer: 0, lastMentionAt: null, relates: [], deletedAt: new Date().toISOString() })
      }
    } catch {}
    writeIndex(entries)
    return entries
  }

  /** 加载：优先索引；索引缺失/与目录对不上就重建 */
  function load() {
    ensure()
    let entries = readIndex()
    let fileCount = 0
    try {
      fileCount = readdirSync(notesDir).filter((f) => f.endsWith('.md')).length
    } catch {}
    const alive = entries.filter((e) => !e.deletedAt).length
    if (!entries.length || Math.abs(alive - fileCount) > 0) entries = scan()

    const byFolder = new Map()
    for (const e of entries) {
      if (e.deletedAt) continue
      const note = {
        id: e.id,
        type: e.type || 'fact',
        importance: Number(e.importance) || 3,
        createdAt: e.createdAt || null,
        sessionId: e.sessionId || undefined,
        origin: e.origin || 'agent',
        summary: e.summary || null,
        text: String(e.text || ''),
        accessCount: Number(e.accessCount) || 0,
        lastUsedAt: e.lastUsedAt || null,
        refer: Number.isFinite(Number(e.refer)) ? Number(e.refer) : Number(e.accessCount) || 0,
        lastMentionAt: e.lastMentionAt || e.lastUsedAt || null,
        relates: Array.isArray(e.relates) ? e.relates : [],
        mergedFrom: [],
        deletedAt: null,
      }
      const key = e.folder || ''
      if (!byFolder.has(key)) byFolder.set(key, [])
      byFolder.get(key).push(note)
    }
    return { entries, byFolder }
  }

  function writeNote(note, folderId) {
    ensure()
    writeFileSync(fileOf(note.id), render(note, folderId), 'utf8')
  }

  function removeNote(id) {
    ensure()
    try {
      renameSync(fileOf(id), trashOf(id))
      return true
    } catch {
      return false
    }
  }

  function restoreNote(id) {
    ensure()
    try {
      renameSync(trashOf(id), fileOf(id))
      return true
    } catch {
      return false
    }
  }

  function fileExists(id) {
    try {
      return statSync(fileOf(id)).isFile()
    } catch {
      return false
    }
  }

  function purge(id) {
    try {
      rmSync(trashOf(id), { force: true })
    } catch {}
  }

  /** 搜索：编号前缀 / 关键词（大小写不敏感，正文+摘要+类型） */
  function search(query, limit = 20) {
    const q = String(query || '').trim()
    if (!q) return []
    const entries = readIndex().filter((e) => !e.deletedAt)
    const lower = q.toLowerCase()
    const hits = []
    for (const e of entries) {
      const idHit = e.id.toLowerCase().startsWith(lower) || e.id.toLowerCase().includes(lower)
      const textHit = (e.text || '').toLowerCase().includes(lower) || String(e.summary || '').toLowerCase().includes(lower)
      if (idHit || textHit) hits.push({ ...e, match: idHit ? 'id' : 'text' })
      if (hits.length >= limit) break
    }
    return hits
  }

  return {
    paths: { root, notesDir, deletedDir, indexFile, personalDir },
    ensure,
    load,
    scan,
    writeNote,
    removeNote,
    restoreNote,
    purge,
    fileExists,
    fileOf,
    search,
    entryOf,
    readIndex,
    writeIndex,
  }
}
