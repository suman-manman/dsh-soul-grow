// soul-grow 存储层
//
// 只负责"数据放哪、怎么同步、怎么留痕"，不掺任何记忆/人格逻辑：
//   load() / save(state)     本地读写（原子替换），可选镜像到外部目录
//   status()                 路径、在线状态、最近一次同步
//   setExternal(dir)         运行时切换外部目录（来自 state.storage）
//   audit(event)             追加审计日志（按月一个 jsonl，永不抛错）
//   exportPack()/importPack() 人格包导出/导入
//
// 设计约束：
//   * 所有落盘都是"写临时文件 → rename"，避免拔盘/断电写坏；
//   * 外部目录不可用时静默降级，业务照常跑，只在 status 里报告；
//   * 日志目录与记忆目录分开（记忆可共享，日志跟实例走）。

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

const PACK_FORMAT = 'dsh-soul-pack/1'

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  writeFileSync(tmp, text, 'utf8')
  renameSync(tmp, file)
}

export function createStore(options = {}) {
  const home = options.home
  const localFile = options.stateFile || join(home, 'soul-grow', 'state.json')
  const auditDir = options.auditDir || join(home, 'soul-grow', 'logs')
  let externalDir = options.externalDir || ''
  let lastSyncAt = null
  let lastError = null

  const externalFile = () => (externalDir ? join(externalDir, 'state.json') : '')

  function online() {
    if (!externalDir) return false
    try {
      mkdirSync(externalDir, { recursive: true })
      return true
    } catch {
      return false
    }
  }

  function load() {
    let state = null
    let source = 'local'
    try {
      state = readJson(localFile)
    } catch {
      state = null
    }

    const ext = externalFile()
    if (ext && online()) {
      try {
        const remote = readJson(ext)
        const a = state ? Date.parse(state.updatedAt || 0) || 0 : 0
        const b = remote ? Date.parse(remote.updatedAt || 0) || 0 : 0
        if (remote && b > a) {
          state = remote
          source = 'external'
        }
      } catch {
        // 外部文件不存在或损坏：继续用本地
      }
    }
    return { state, source, online: online() }
  }

  function save(state) {
    let ok = false
    lastError = null
    try {
      writeAtomic(localFile, JSON.stringify(state, null, 2))
      ok = true
    } catch (e) {
      lastError = e && e.message ? e.message : String(e)
    }

    let synced = false
    const ext = externalFile()
    if (ext && online()) {
      try {
        writeAtomic(ext, JSON.stringify(state, null, 2))
        synced = true
        lastSyncAt = new Date().toISOString()
      } catch (e) {
        lastError = e && e.message ? e.message : String(e)
      }
    }
    return { ok, synced }
  }

  function setExternal(dir) {
    externalDir = typeof dir === 'string' ? dir.trim() : ''
    return online()
  }

  function status() {
    return {
      localFile,
      auditDir,
      externalDir,
      externalFile: externalFile(),
      online: online(),
      lastSyncAt,
      lastError,
    }
  }

  function audit(event) {
    try {
      mkdirSync(auditDir, { recursive: true })
      const d = new Date()
      const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n'
      appendFileSync(join(auditDir, `audit-${month}.jsonl`), line, 'utf8')
    } catch {
      // 审计失败绝不影响主流程
    }
  }

  /** 清理超过 keepMonths 个月的审计文件 */
  function pruneAudit(keepMonths = 6) {
    try {
      const cutoff = new Date()
      cutoff.setMonth(cutoff.getMonth() - keepMonths)
      const keep = cutoff.toISOString().slice(0, 7)
      for (const name of readdirSync(auditDir)) {
        const m = /^audit-(\d{4}-\d{2})\.jsonl$/.exec(name)
        if (m && m[1] < keep) unlinkSync(join(auditDir, name))
      }
    } catch {
      // ignore
    }
  }

  function exportPack(state, targetFile) {
    const out = targetFile || join(dirname(localFile), `soul-${Date.now()}.dshpersona`)
    const pack = {
      format: PACK_FORMAT,
      exportedAt: new Date().toISOString(),
      state,
    }
    writeAtomic(out, JSON.stringify(pack, null, 2))
    return out
  }

  function importPack(file) {
    const raw = readJson(file)
    const state = raw && raw.format === PACK_FORMAT ? raw.state : raw
    const okV6 = state && state.souls && state.folders
    const okLegacy = state && state.memory && Array.isArray(state.memory.notes)
    if (!okV6 && !okLegacy) {
      throw new Error('不是有效的人格包')
    }
    return state
  }

  function fileSize(file) {
    try {
      return statSync(file).size
    } catch {
      return 0
    }
  }

  return {
    paths: { localFile, auditDir, external: externalFile },
    load,
    save,
    status,
    setExternal,
    audit,
    pruneAudit,
    exportPack,
    importPack,
    fileSize,
    exists: (f) => existsSync(f),
  }
}
