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

// 人类可读日志的动词表（jsonl 那份是给机器查的，这份是给人看的）
const ACTION_TEXT = {
  add: '新增记忆',
  update: '修改记忆',
  delete: '删除记忆',
  restore: '恢复记忆',
  clear: '清空记忆',
  proposal: '处理自改提案',
  rollback: '回滚人格',
  persona: '保存人格',
  selfEdit: '改自改权限',
  eagerness: '改积极度',
  bias: '改记忆偏向',
  limits: '改容量',
  scope: '改生效范围',
  storage: '设置配置镜像',
  sync: '同步配置',
  'storage.sync': '同步配置',
  'files.mode': '切换存储模式',
  'files.rebuild': '重建索引',
  'files.migrate': '记忆库搬家',
  'library.split': '旧库拆分',
  'sessions.sync': '会话同步',
  export: '导出人格包',
  import: '导入人格包',
  'pack.export': '导出人格包',
  'pack.import': '导入人格包',
  'persona.import': '导入人格卡',
  openFolder: '打开记忆库',
  'note.note': '记一条记忆',
  'note.relate': '记忆连线',
  'relate.add': '手动连线',
  'relate.remove': '解除连线',
  curve: '改遗忘曲线',
  'soul.ensure': '接入会话',
  'soul.create': '新建智能体',
  'soul.select': '切换智能体',
  'soul.rename': '重命名智能体',
  'soul.enable': '启停用智能体',
  'soul.bind': '绑定会话',
  'soul.delete': '删除智能体',
  'soul.group': '组建智能体组',
  'soul.ungroup': '移出智能体组',
  'folder.rename': '记忆文件夹改名',
  'group.dissolve': '解散智能体组',
}

const ACTOR_TEXT = { user: '我', agent: '她自己', system: '系统' }

const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

/** 把 detail 压成一行人话（JSON 太长，日志要能一眼看懂） */
function summarize(detail) {
  if (detail === undefined || detail === null) return ''
  if (typeof detail !== 'object') return clip(detail, 80)
  const parts = []
  if (detail.name) parts.push(clip(detail.name, 30))
  if (detail.kind === 'files' || detail.kind === 'json') parts.push(detail.kind === 'files' ? '切到文件模式' : '切回 JSON 模式')
  if (detail.kind && detail.kind !== 'files' && detail.kind !== 'json' && detail.from !== undefined && detail.to !== undefined) {
    parts.push('「' + clip(detail.from, 26) + '」—[' + clip(detail.kind, 20) + ']→「' + clip(detail.to, 26) + '」')
  }
  if (detail.enabled !== undefined) parts.push(detail.enabled ? '启用' : '停用')
  if (detail.notes !== undefined) parts.push(String(detail.notes) + ' 条')
  if (detail.renamed !== undefined) parts.push('改名 ' + detail.renamed + ' 个')
  if (Array.isArray(detail.pruned)) parts.push('删会话 ' + detail.pruned.length + ' 个')
  if (Array.isArray(detail.removedLibraries)) parts.push('移走记忆库 ' + detail.removedLibraries.length + ' 个')
  if (detail.from && detail.to && !(detail.kind && detail.kind !== 'files' && detail.kind !== 'json')) parts.push('→ ' + clip(detail.to, 60))
  else if (detail.to && !(detail.kind && detail.kind !== 'files' && detail.kind !== 'json')) parts.push('→ ' + clip(detail.to, 60))
  if (detail.file) parts.push(clip(detail.file, 60))
  if (detail.keptAt) parts.push('旧库已保留')
  if (!parts.length) {
    const s = JSON.stringify(detail)
    return s && s !== '{}' ? clip(s, 80) : ''
  }
  return clip(parts.join('，'), 120)
}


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
      // 同时写一份给人看的纯文本日志（失败不影响主流程）；quiet 的动作由调用方自己写详细版
      if (!event.quiet) {
        try {
          const file = join(auditDir, `纯文本-${month}.log`)
          const pad = (v) => String(v).padStart(2, '0')
          const at = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
          const who = ACTOR_TEXT[event.actor] || event.actor || '系统'
          const what = ACTION_TEXT[event.action] || event.action || '操作'
          const target = event.target ? `「${clip(event.target, 40)}」` : ''
          const sum = summarize(event.detail)
          const text = `${at}  ${who}  ${what}${target}${sum ? '  ' + sum : ''}\n`
          // 一律 UTF-8 无 BOM：整个数据目录保持"无 BOM"，老记事本也认（Win10 19045 起默认支持）
          appendFileSync(file, text, 'utf8')
        } catch {
          // 纯文本日志失败忽略
        }
      }
    } catch {
      // 审计失败绝不影响主流程
    }
  }

  /** 清理超过 keepMonths 个月的审计文件（jsonl + 纯文本） */
  function pruneAudit(keepMonths = 6) {
    try {
      const cutoff = new Date()
      cutoff.setMonth(cutoff.getMonth() - keepMonths)
      const keep = cutoff.toISOString().slice(0, 7)
      for (const name of readdirSync(auditDir)) {
        const m = /^(?:audit|纯文本)-(\d{4}-\d{2})\.(?:jsonl|log)$/.exec(name)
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
