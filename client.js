// Settings page for dsh-soul-grow v2.3: 两页结构
//   第一页：选择更改项（单智能体 / 智能体组）
//   第二页：基础记忆 / 基础性格 / 记忆调节 / 记忆 / 存储位置
window.__ModuleLoader__.load({
  id: 'soul-grow',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const api = {
      get: () => fetch('/soul-grow/api/state', { credentials: 'same-origin' }).then((r) => r.json()),
      post: (body) =>
        fetch('/soul-grow/api/action', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).then((r) => r.json()),
      pickFolder: () =>
        fetch('/soul-grow/api/pick-folder', { method: 'POST', credentials: 'same-origin' }).then((r) => r.json()),
    }

    const C = {
      text: 'var(--dsw-alias-label-primary, inherit)',
      dim: 'var(--dsw-alias-label-secondary, #888)',
      line: 'var(--dsw-alias-border-l3, rgb(128 128 128 / 30%))',
      bg: 'var(--dsw-alias-bg-base, transparent)',
      fill: 'var(--dsw-specific-sidebar-fill, rgb(128 128 128 / 8%))',
      warn: '#b8860b',
      err: '#d9534f',
    }
    const box = { border: '1px solid ' + C.line, borderRadius: 10, padding: '12px 14px', marginBottom: 12, background: C.fill }
    const input = { padding: '6px 9px', borderRadius: 7, border: '1px solid ' + C.line, background: C.bg, color: C.text, fontSize: 13 }
    const fullInput = Object.assign({}, input, { width: '100%', boxSizing: 'border-box', resize: 'vertical' })
    const hint = { color: C.dim, fontSize: 12 }

    const TYPES = [
      ['fact', '事实'],
      ['preference', '偏好'],
      ['event', '事件'],
      ['agreement', '约定'],
      ['self', '自我'],
    ]
    const TYPE_LABEL = TYPES.reduce((m, [k, v]) => Object.assign(m, { [k]: v }), {})
    const TRAIT_LIST = [
      ['xi', '喜', '内敛', '喜形于色'],
      ['nu', '怒', '不易动怒', '容易动怒'],
      ['ai', '哀', '轻快', '多愁'],
      ['le', '乐', '不说笑', '爱笑'],
      ['ju', '惧', '胆大', '易怕'],
      ['e', '恶', '宽厚', '刻薄'],
      ['ai2', '爱', '疏离', '亲近'],
      ['yu', '欲', '无求', '好胜'],
    ]
    const EAGER = [
      ['max', 'max · 每轮都形成记忆点（最费上下文）'],
      ['high', 'high · 明显的事就记（可设条件）'],
      ['low', 'low · 只在明确要求时记'],
    ]
    const MODES = [
      ['off', '关闭'],
      ['propose', '提案'],
      ['auto', '自主'],
    ]

    function Btn(p) {
      return h(
        'button',
        {
          type: 'button',
          onClick: p.onClick,
          disabled: p.disabled,
          style: {
            flex: 'none',
            padding: '5px 11px',
            borderRadius: 7,
            border: '1px solid ' + C.line,
            background: p.primary ? C.text : 'transparent',
            color: p.primary ? C.bg : C.text,
            cursor: p.disabled ? 'default' : 'pointer',
            fontSize: 12,
            opacity: p.disabled ? 0.45 : 1,
          },
        },
        p.children,
      )
    }

    function Grid(p) {
      return h('div', { style: Object.assign({ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }, p.style) }, p.children)
    }

    function Sec(p) {
      return h(
        'div',
        { style: Object.assign({}, box, p.style) },
        h('div', { style: { fontWeight: 600, marginBottom: p.hint ? 4 : 8 } }, p.title),
        p.hint ? h('div', { style: Object.assign({ marginBottom: 8 }, hint) }, p.hint) : null,
        p.children,
      )
    }

    function SoulGrow(props) {
      const [d, setD] = useState(null)
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const [page, setPage] = useState('list')
      const [seed, setSeed] = useState('')
      const [rules, setRules] = useState('')
      const [current, setCurrent] = useState('')
      const [traits, setTraits] = useState({})
      const [scope, setScope] = useState('global')
      const [picked, setPicked] = useState([])
      const [eager, setEager] = useState('high')
      const [rule, setRule] = useState({ minImportance: 2, types: ['fact', 'preference', 'event', 'agreement', 'self'], maxPerTurn: 2 })
      const [bias, setBias] = useState(null)
      const [limits, setLimits] = useState({ maxNotes: 40, injectCount: 7, injectChars: 900, retentionK: 1 })
      const [newNote, setNewNote] = useState({ note: '', type: 'preference', importance: 3 })
      const [edit, setEdit] = useState(null)
      const [openId, setOpenId] = useState(null)
      const [extDir, setExtDir] = useState('')
      const [moveTo, setMoveTo] = useState('')
      const [backupTo, setBackupTo] = useState('')
      const [importPath, setImportPath] = useState('')
      const [newSoulName, setNewSoulName] = useState('')
      const [renamingFolder, setRenamingFolder] = useState('')
      const [renameName, setRenameName] = useState('')
      const [confirmDisband, setConfirmDisband] = useState('')
      const [hideArchived, setHideArchived] = useState(true)
      const [searchQ, setSearchQ] = useState('')
      const [showNotes, setShowNotes] = useState(false)
      const [rank, setRank] = useState(null)
      const [searchHits, setSearchHits] = useState(null)
      const [libBusy, setLibBusy] = useState(false)
      const [pickedSessions, setPickedSessions] = useState([])

      const hook = props && typeof props.useSessions === 'function' ? props.useSessions : null
      const byId = hook ? hook((s) => (s && s.byId ? s.byId : undefined)) : undefined
      const sessions = Object.values(byId || {})
        .map((s) => ({ id: s && s.id, title: (s && s.title) || (s && s.id) || '未命名会话' }))
        .filter((s) => typeof s.id === 'string')

      const apply = (nx) => {
        if (!nx || !nx.ok) {
          if (nx && nx.error) setMsg('操作失败：' + nx.error)
          return
        }
        setD(nx)
        setSeed((nx.persona && nx.persona.seed) || '')
        setRules((nx.persona && nx.persona.userRules) || '')
        setCurrent((nx.persona && nx.persona.current) || '')
        setTraits((nx.persona && nx.persona.traits) || {})
        setScope(nx.scope || 'global')
        setPicked(nx.sessions || [])
        setEager((nx.memory && nx.memory.eagerness) || 'high')
        if (nx.memory && nx.memory.highRule) setRule(nx.memory.highRule)
        setBias((nx.memory && nx.memory.bias) || null)
        setLimits(nx.limits || { maxNotes: 40, injectCount: 7, injectChars: 900, retentionK: 1 })
        setExtDir((nx.storage && nx.storage.externalDir) || '')
        return nx
      }

      const run = (body) => {
        setBusy(true)
        setMsg('')
        return api
          .post(body)
          .then(apply)
          .finally(() => setBusy(false))
      }

      /** 只刷新只读信息（路径 / 库列表 / 条数），不动正在编辑的表单 */
      const refresh = () =>
        api
          .get()
          .then((nx) => {
            if (nx && nx.ok) setD(nx)
          })
          .catch(() => {})

      useEffect(() => {
        api.get().then(apply)
      }, [])

      // 路径、库列表、条数这些只读信息定时跟磁盘对齐（不碰表单，正在输入的字不会丢）
      useEffect(() => {
        const tick = () => {
          try {
            if (typeof document !== 'undefined' && document.hidden) return
          } catch {}
          refresh()
        }
        const timer = setInterval(tick, 6000)
        let onVis = null
        try {
          onVis = () => {
            if (!document.hidden) tick()
          }
          document.addEventListener('visibilitychange', onVis)
        } catch {}
        return () => {
          clearInterval(timer)
          try {
            if (onVis) document.removeEventListener('visibilitychange', onVis)
          } catch {}
        }
      }, [])

      // 会话改名/被删：打开设置页时跟 DSH 同步一次（删掉的会话，插件里连记忆库一起清）
      const sessionSig = sessions.map((s) => s.id + '\u0001' + s.title).join('\u0002')
      useEffect(() => {
        if (!sessions.length) return
        let gone = false
        api
          .post({ action: 'sessions.sync', sessions: sessions.map((s) => ({ id: s.id, title: s.title })) })
          .then((nx) => {
            if (gone || !nx || !nx.ok) return
            const c = nx.sync || {}
            const bits = []
            if (c.renamed) bits.push('改名 ' + c.renamed + ' 个')
            if (c.pruned && c.pruned.length) bits.push('删除会话 ' + c.pruned.length + ' 个')
            if (c.removedLibraries && c.removedLibraries.length) bits.push('删除记忆库 ' + c.removedLibraries.length + ' 个')
            if (!bits.length) return
            apply(nx)
            setMsg('已同步会话：' + bits.join('，'))
          })
          .catch(() => {})
        return () => {
          gone = true
        }
      }, [sessionSig])

      if (!d) return h('div', { style: { padding: 16, color: C.dim } }, '读取中…')

      const all = d.memory.notes || []
      const notes = all.filter((n) => !n.deletedAt)
      const trashed = all.filter((n) => n.deletedAt)
      const selfEdit = d.persona.selfEdit || {}
      const st = d.storageStatus || {}
      const storage = d.storage || { externalDir: '' }
      const dirtyScope =
        scope !== d.scope || picked.slice().sort().join(',') !== (d.sessions || []).slice().sort().join(',')
      const dirtyBias = JSON.stringify(bias) !== JSON.stringify(d.memory.bias)

      // ---------- 第一页：会话 = 智能体 ----------
      const souls = d.souls || []
      const folders = d.folders || []
      const soulOf = (sid) => souls.find((s) => (s.sessions || []).includes(sid)) || null
      const activeSoul = souls.find((s) => s.id === d.activeSoulId) || souls[0]
      const activeFolder = activeSoul ? folders.find((f) => f.id === activeSoul.folderId) : null
      const groupMates = activeFolder ? souls.filter((s) => s.folderId === activeFolder.id) : []
      const groups = folders
        .map((f) => ({ folder: f, members: souls.filter((s) => s.folderId === f.id && (s.sessions || []).length) }))
        .filter((g) => g.members.length > 1)
      const groupedSoulIds = new Set(groups.flatMap((g) => g.members.map((m) => m.id)))

      // 第一页按「会话标题」显示对象，第二页顶部和记忆库名都跟着它，三处叫法保持一致
      const titleOfSoul = (soul) => {
        const sid = ((soul && soul.sessions) || [])[0]
        const s = sessions.find((x) => x.id === sid)
        return s ? s.title : soul ? soul.name : ''
      }
      const labelOfFolder = (folderId) => {
        const f = folders.find((x) => x.id === folderId)
        const members = souls.filter((s) => s.folderId === folderId && (s.sessions || []).length)
        if (members.length === 1) return titleOfSoul(members[0])
        return f ? f.name : String(folderId)
      }

      // 已归档 / 未归档分开
      const archivedSet = new Set(d.archivedSessionIds || [])
      const activeList = sessions.filter((s) => !archivedSet.has(s.id))
      const archivedList = sessions.filter((s) => archivedSet.has(s.id))

      const openSession = (sid) => {
        setMsg('')
        const s = sessions.find((x) => x.id === sid)
        run({ action: 'soul.ensure', sessionId: sid, sessionTitle: s ? s.title : '' }).then(() => setPage('detail'))
      }

      const confirmPick = () => {
        if (!pickedSessions.length) return
        setMsg('')
        const titles = pickedSessions.map((id) => {
          const s = sessions.find((x) => x.id === id)
          return s ? s.title : ''
        })
        if (pickedSessions.length === 1) {
          run({ action: 'soul.ensure', sessionId: pickedSessions[0], sessionTitle: titles[0] }).then(() => {
            setPickedSessions([])
            setPage('detail')
          })
        } else {
          run({ action: 'soul.group', sessionIds: pickedSessions, sessionTitles: titles }).then(() => {
            setPickedSessions([])
            setPage('detail')
          })
        }
      }

      const sessionRow = (s) => {
        const soul = soulOf(s.id)
        const inGroup = soul && groupedSoulIds.has(soul.id)
        return h(Grid, { key: s.id, style: { marginBottom: 6 } },
          h('input', {
            type: 'checkbox',
            checked: pickedSessions.includes(s.id),
            onChange: () =>
              setPickedSessions((cur) => (cur.includes(s.id) ? cur.filter((x) => x !== s.id) : cur.concat(s.id))),
          }),
          h(Btn, { primary: !!(soul && soul.id === d.activeSoulId), onClick: () => openSession(s.id) },
            s.title + (soul && soul.id === d.activeSoulId ? '（当前）' : '')),
          h('span', { style: hint }, (soul ? soul.notes : 0) + ' 条记忆'),
          inGroup ? h('span', { style: Object.assign({}, hint, { color: C.warn }) }, '组内共享') : null,
        )
      }

      const pageList = h(
        'div',
        null,
        h(Sec, { title: '选择设置项', hint: '每个会话就是一个智能体；选 1 个进设置，选 2 个以上点「确定」自动成组（组内共用记忆）。' },
          h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6 } }, '智能体（会话）'),
          souls.filter((s) => !(s.sessions || []).length && s.notes > 0).map((s) =>
            h(Grid, { key: 'u-' + s.id, style: { marginBottom: 6 } },
              h('span', { style: hint }, '「' + s.name + '」有 ' + s.notes + ' 条记忆，还没绑定会话'),
              h(Btn, {
                disabled: busy || pickedSessions.length !== 1,
                onClick: () => {
                  run({ action: 'soul.ensure', sessionId: pickedSessions[0], soulId: s.id }).then(() => {
                    setPickedSessions([])
                    setPage('detail')
                  })
                },
              }, pickedSessions.length === 1 ? '绑到勾选的会话' : '先勾一个会话'),
            )),
          h(Grid, { style: { marginBottom: 8 } },
            h('label', { style: Object.assign({ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }, hint) },
              h('input', {
                type: 'checkbox',
                checked: hideArchived,
                onChange: () => setHideArchived((v) => !v),
              }),
              '隐藏已归档会话' + (archivedList.length ? '（' + archivedList.length + '）' : '')),
          ),
          sessions.length === 0
            ? h('div', { style: Object.assign({ marginBottom: 6 }, hint) }, '还没读到会话列表。')
            : activeList.map(sessionRow),
          hideArchived || archivedList.length === 0
            ? null
            : h('div', { style: { marginTop: 12 } },
                h('div', { style: { fontWeight: 600, fontSize: 13, marginBottom: 6, color: C.dim } },
                  '已归档会话（' + archivedList.length + '）'),
                archivedList.map(sessionRow)),
          h(Grid, { style: { marginTop: 8 } },
            h(Btn, { primary: true, disabled: busy || pickedSessions.length === 0, onClick: confirmPick }, '确定'),
            h('span', { style: hint },
              pickedSessions.length === 0
                ? '选 1 个 = 单会话；选 2 个以上 = 自动成组'
                : pickedSessions.length === 1
                  ? '将进入这个会话的设置'
                  : '将把这 ' + pickedSessions.length + ' 个会话组成一个组'),
          ),

          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 6px' } }, '智能体组'),
          groups.length === 0
            ? h('div', { style: Object.assign({ marginBottom: 6 }, hint) }, '还没有组。勾 2 个以上会话点「确定」就能成组。')
            : groups.map((g) => {
                const members = g.members.map((m) => {
                  const sid = (m.sessions || [])[0]
                  const s = sessions.find((x) => x.id === sid)
                  return { soul: m, sid: sid, name: s ? s.title : m.name }
                })
                return h('div', { key: g.folder.id, style: { marginBottom: 10 } },
                  h(Grid, null,
                    h(Btn, { onClick: () => openSession(members[0].sid) }, g.folder.name),
                    h('span', { style: hint }, g.members.length + ' 个会话 · ' + g.folder.notes + ' 条共享记忆'),
                    h(Btn, {
                      disabled: busy,
                      onClick: () => {
                        setRenamingFolder(g.folder.id)
                        setRenameName(g.folder.name)
                        setConfirmDisband('')
                      },
                    }, '改名'),
                    confirmDisband === g.folder.id
                      ? h(Btn, {
                          disabled: busy,
                          onClick: () => {
                            run({ action: 'group.dissolve', folderId: g.folder.id }).then(() => {
                              setConfirmDisband('')
                              setRenamingFolder('')
                            })
                          },
                        }, '确认解散')
                      : h(Btn, {
                          disabled: busy,
                          onClick: () => {
                            setConfirmDisband(g.folder.id)
                            setRenamingFolder('')
                          },
                        }, '解散'),
                  ),
                  renamingFolder === g.folder.id
                    ? h(Grid, { style: { marginTop: 6 } },
                        h('input', {
                          value: renameName,
                          onChange: (e) => setRenameName(e.target.value),
                          style: Object.assign({}, input, { minWidth: 160 }),
                        }),
                        h(Btn, {
                          primary: true,
                          disabled: busy || !renameName.trim(),
                          onClick: () =>
                            run({ action: 'folder.rename', id: g.folder.id, name: renameName.trim() }).then(() =>
                              setRenamingFolder(''),
                            ),
                        }, '保存'),
                        h(Btn, { onClick: () => setRenamingFolder('') }, '取消'),
                      )
                    : null,
                  h('div', { style: { marginTop: 6 } },
                    members.map((m) =>
                      h(Grid, { key: m.sid, style: { marginBottom: 4 } },
                        h('span', { style: hint }, '· ' + m.name),
                        h(Btn, { disabled: busy, onClick: () => run({ action: 'soul.ungroup', sessionId: m.sid }) }, '移出'),
                      ),
                    ),
                  ),
                )
              }),
        ),
      )

      // ---------- 第二页 ----------
      const pageDetail = h(
        'div',
        null,
        h(Grid, { style: { marginBottom: 12 } },
          h(Btn, { onClick: () => { setPage('list'); setMsg('') } }, '← 返回'),
          h('span', { style: hint }, activeSoul ? titleOfSoul(activeSoul) : ''),
          groupMates.length > 1
            ? h('select', { value: d.activeSoulId, onChange: (e) => run({ action: 'soul.select', id: e.target.value }), style: input },
                groupMates.map((s) => h('option', { key: s.id, value: s.id }, titleOfSoul(s))))
            : null,
          groupMates.length > 1 ? h('span', { style: hint }, '组内共享记忆') : null,
          h(Btn, {
            primary: !!(activeSoul && activeSoul.enabled === false),
            disabled: busy || !activeSoul,
            onClick: () => run({ action: 'soul.enable', id: d.activeSoulId, enabled: !(activeSoul && activeSoul.enabled === false) }),
          }, activeSoul && activeSoul.enabled === false ? '启用' : '停用'),
          activeSoul && activeSoul.enabled === false
            ? h('span', { style: Object.assign({}, hint, { color: C.warn }) }, '已停用：本会话不再注入人格与记忆，数据保留')
            : null,
        ),

        // 待审提案置顶：一眼就能看到它在想什么
        d.persona.proposal
          ? h('div', { style: { padding: '10px 12px', borderRadius: 8, marginBottom: 12, border: '1px solid ' + C.warn } },
              h('div', { style: { fontWeight: 600, fontSize: 13, color: C.warn } },
                '待审提案：' + (d.persona.proposal.target === 'persona' ? '性格' : d.persona.proposal.target === 'bias' ? '记忆偏向' : '积极度')),
              h('div', { style: Object.assign({ margin: '4px 0' }, hint) }, d.persona.proposal.reason || '（无理由）'),
              h('pre', { style: { whiteSpace: 'pre-wrap', fontSize: 12, margin: '6px 0' } },
                typeof d.persona.proposal.value === 'string'
                  ? d.persona.proposal.value
                  : JSON.stringify(d.persona.proposal.value)),
              h(Grid, null,
                h(Btn, { primary: true, disabled: busy, onClick: () => run({ action: 'proposal', decision: 'accept' }) }, '接受'),
                h(Btn, { disabled: busy, onClick: () => run({ action: 'proposal', decision: 'reject' }) }, '拒绝'),
              ))
          : null,

        // ---- 0. 说明与提醒（全部选项） ----
        d.alive === 0 && (!d.library || d.library.mode !== 'files')
          ? h('div', { style: { padding: '8px 12px', borderRadius: 8, marginBottom: 12, border: '1px solid ' + C.line, fontSize: 13, color: C.warn } },
              '第一次用？三步：① 在「基础记忆」写一句基础引导（她从这里起步）→ ② 想看到可读的记忆文件，去「记忆库」点「切换到文件模式」→ ③ 正常聊天，她自己挑该记的事。')
          : null,
        h(Sec, { title: '说明与提醒', hint: '每一项设置到底影响什么、有什么风险，都写在这里。出问题先看这一屏。' },
          h('details', { style: { fontSize: 12 }, open: false },
            h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '点开看：每个选项的说明与提醒（含危险操作）'),
            h('div', { style: { marginTop: 8, lineHeight: 1.7 } },

              h('div', { style: { fontWeight: 600, marginTop: 6 } }, '第一页 · 选择设置项'),
              h('div', null, '· 选 1 个会话 = 只改这个会话的灵魂；选 2 个以上 = 自动成组，组内共用一个记忆文件夹。'),
              h('div', null, '· 「隐藏已归档会话」默认开启；取消勾选能看到已归档的，归档会话仍可进设置。'),
              h('div', null, '· 组操作：「改名」只改显示名；「移出」把某个成员拆出去并复制一份记忆（会重新发号）；'),
              h('div', { color: '#d9534f' }, '  ⚠ 「解散」= 只留第一个成员保留共享记忆，其余成员各拿一个空文件夹，记忆不会跟着走。'),
              h('div', null, '· 「绑到勾选的会话」只对"有记忆但没绑会话"的灵魂有效，绑完不会新建灵魂。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '第二页 · 顶部'),
              h('div', null, '· 「停用 / 启用」：停用后本会话不再注入人格与记忆（模型看不到），但数据一条不删；随时可启用。'),
              h('div', null, '· 组内有多成员时会多一个下拉框，切换当前编辑哪一个灵魂。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '基础记忆'),
              h('div', null, '· 「基础引导」：人格的种子，写一两句就够，太长的规则应放「基础准则」。留空则用内置默认。'),
              h('div', null, '· 「还原为种子」：丢弃自改后的文字，回到种子版本（历史里还能回滚）。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '基础性格'),
              h('div', null, '· 八个滑杆 1–9，5 为中性：偏离越大，措辞越强；只把偏离 5 的维度写进提示词，所以"全是 5"等于不写。'),
              h('div', null, '· 滑杆只影响"说话方式"的文字描述，不改变模型能力、不影响记忆。'),
              h('div', null, '· 「手动定义」：直接写生效的人格文字，优先级高于滑杆；留空则用「基础引导」。'),
              h('div', null, '· 「是否允许其自行修改」三档：关闭 / 提案（等你点接受）/ 自主（立即生效并留历史）。'),
              h('div', { color: '#d9534f' }, '  ⚠ 选「自主」等于把人格修改权交给模型；建议先用「提案」跑一段时间。'),
              h('div', null, '· 「历史记录」保留最近 20 条改动，可逐条回滚；回滚本身也会记一条历史。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '记忆调节'),
              h('div', null, '· 「积极度」：max 每轮都判断要不要记；high 只在满足条件时记；low 只有你明确说「记住」才记。'),
              h('div', null, '· high 的条件：重要度下限、每轮最多几条、只记哪些类型。门槛调高 = 记更少但更精。'),
              h('div', { color: '#d9534f' }, '  ⚠ 「类型」全不勾 = 一条都不主动记，容易误以为插件坏了。'),
              h('div', null, '· 「记忆偏向」0–3：0 = 该类不主动记、也不参与召回；3 = 最优先。改它会改变注入排序。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '容量（条数上限 / 注入条数 / 字符预算 / 衰减调节）'),
              h('div', null, '· 条数上限：记忆最多存多少条，超了会淘汰分数最低的（约定/自我不参与淘汰）。'),
              h('div', null, '· 注入条数 + 字符预算：每轮最多塞几条、多少字进提示词——调小省 token，调大记得更全。'),
              h('div', null, '· 衰减调节：越大忘得越慢（0.5–3）。默认 1。'),
              h('div', { color: '#d9534f' }, '  ⚠ 条数上限调小会立刻淘汰旧记忆，且不可撤销；调前先导出人格包。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '记忆库'),
              h('div', null, '· 后端 JSON：记忆全在 state.json；后端「文件」：一条一个 .md，插件只留可重建索引。'),
              h('div', { color: '#d9534f' }, '  ⚠ 切换到文件模式后，state.json 里不再保存正文；切回 JSON 会重新写回。两向都建议先导出人格包。'),
              h('div', null, '· 「重建索引」：索引只是缓存，坏了/手改过文件就点它；不会动记忆内容。'),
              h('div', null, '· 搜索：按编号前缀或关键词（正文+摘要）；「打开」用系统默认程序打开那个 .md。'),
              h('div', null, '· 「删除」= 移到回收站（.deleted），可在下面「回收站」里恢复；30 天后自动清理。'),
              h('div', { color: '#d9534f' }, '  ⚠ 「清空全部」会删掉所有记忆，不可撤销——先导出人格包。'),
              h('div', null, '· 「Top15 / 最低5」：按实际检索分排序，最高的最常被注入，最低的就是"快被忘掉"的那几条。'),
              h('div', null, '· 「在资源管理器打开记忆库」：批量看/改文件用；改完记得回来点「重建索引」。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '存储与备份'),
              h('div', null, '· 「现在在哪」：插件目录、日志目录、配置文件、记忆库目录，都只读展示。'),
              h('div', null, '· 「配置镜像」：填一个目录（U 盘/另一块盘/网盘同步夹），每次保存把 state.json 镜像一份；只含配置，不含记忆。'),
              h('div', { color: '#d9534f' }, '  ⚠ 多台机器同时改同一份镜像会互相覆盖（最后写入者胜），别两边开着改。'),
              h('div', null, '· 「整机备份」：选个目录点「开始备份」，把 state.json + 整个 memory 复制成「soul-grow-备份-时间戳」文件夹，配置和记忆一起留底。'),
              h('div', { color: '#d9534f' }, '  ⚠ 「记忆库迁移」是换位置不是备份；旧目录改名保留，新位置在用。'),
              h('div', null, '· 「浏览…」调起系统文件夹选择框，选完要再点对应的保存/开始按钮才生效。'),
              h('div', null, '· 「导出人格包」= 人格 + 记忆打包成 .dshpersona，换机器/备份用；「导入」会整体替换当前状态。'),
              h('div', null, '· 每个库里的 personal/<智能体 id>/ 是人格卡：persona.md 给人看，persona.json 可以「导入」——只替换人格，不动记忆。'),
              h('div', null, '· 日志在插件数据目录的 logs/ 下：纯文本-年月.log 是人话流水（记事本直接看），audit-年月.jsonl 是机器审计（排查用）。'),
              h('div', { color: '#d9534f' }, '  ⚠ 导入前先导出一次当前状态，导入不可撤销。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '记忆展示'),
              h('div', null, '· 记忆列表默认折叠，避免刷屏；要看单条细节用「记忆库」搜索，或打开文件。'),
              h('div', null, '· 「回收站」里的条目可以恢复；恢复后要重新重建索引（文件模式下）。'),
            ),
          ),
        ),

        // ---- 1. 基础记忆 ----
        h(Sec, { title: '基础记忆', hint: '只保留人工输入。智能体只能读，不能改。' },
          h('div', { style: Object.assign({ marginBottom: 4 }, hint) }, '基础引导'),
          h('textarea', {
            rows: 3,
            value: seed,
            placeholder: d.persona.effective,
            onChange: (e) => setSeed(e.target.value),
            style: fullInput,
          }),
          h('div', { style: Object.assign({ marginTop: 8, marginBottom: 4 }, hint) }, '准则（最高优先级，智能体不可改）'),
          h('textarea', {
            rows: 2,
            value: rules,
            onChange: (e) => setRules(e.target.value),
            style: fullInput,
          }),
          h(Grid, { style: { marginTop: 8 } },
            h(Btn, { primary: true, disabled: busy, onClick: () => run({ action: 'persona', seed, userRules: rules }) }, '保存'),
            d.persona.current
              ? h(Btn, { disabled: busy, onClick: () => run({ action: 'persona', resetCurrent: true }) }, '还原为种子')
              : null,
          ),
        ),

        // ---- 2. 基础性格 ----
        h(Sec, { title: '基础性格', hint: '滑杆 1–9，5 为中性；只把偏离 5 的维度写进人格描述。手写文字作为补充叠加。' },
          h('div', { style: Object.assign({ marginBottom: 4 }, hint) }, '八个特质'),
          TRAIT_LIST.map(([key, label, low, high]) => {
            const v = traits[key] ?? 5
            return h(Grid, { key, style: { marginBottom: 3 } },
              h('span', { style: { width: 24, fontSize: 12 } }, label),
              h('span', { style: { width: 68, fontSize: 11, color: C.dim, textAlign: 'right' } },
                v < 5 ? low : v > 5 ? high : '中性'),
              h('input', {
                type: 'range',
                min: 1,
                max: 9,
                step: 1,
                value: v,
                onChange: (e) => setTraits(Object.assign({}, traits, { [key]: Number(e.target.value) })),
                style: { flex: 1, accentColor: C.text },
              }),
              h('span', { style: { width: 16, fontSize: 12, textAlign: 'right' } }, String(v)))
          }),
          h(Grid, { style: { marginTop: 8, marginBottom: 12 } },
            h(Btn, { primary: true, disabled: busy, onClick: () => run({ action: 'persona', traits }) }, '保存滑杆'),
            h(Btn, { disabled: busy, onClick: () => run({ action: 'persona', traits: { xi: 5, nu: 5, ai: 5, le: 5, ju: 5, e: 5, ai2: 5, yu: 5 } }) }, '全部归中'),
          ),
          h('div', { style: Object.assign({ marginBottom: 4 }, hint) }, '手动定义（留空则用基础引导）'),
          h('textarea', {
            rows: 3,
            value: current,
            placeholder: d.persona.effective,
            onChange: (e) => setCurrent(e.target.value),
            style: fullInput,
          }),
          h(Grid, { style: { marginTop: 8, marginBottom: 12 } },
            h(Btn, { primary: true, disabled: busy, onClick: () => run({ action: 'persona', current }) }, '保存性格'),
          ),
          h('div', { style: Object.assign({ marginBottom: 6 }, hint) }, '是否允许其自行修改（只在有依据、小步的前提下才会动）'),
          ['persona', 'bias', 'eagerness'].map((k) =>
            h(Grid, { key: k, style: { marginBottom: 4 } },
              h('span', { style: { width: 80, fontSize: 13 } },
                k === 'persona' ? '性格' : k === 'bias' ? '记忆偏向' : '积极度'),
              h('select', {
                value: selfEdit[k] || 'off',
                onChange: (e) => run({ action: 'selfEdit', selfEdit: Object.assign({}, selfEdit, { [k]: e.target.value }) }),
                style: input,
              }, MODES.map(([v, label]) => h('option', { key: v, value: v }, label))),
              h('span', { style: Object.assign({ flex: 1, minWidth: 150 }, hint) },
                k === 'persona'
                  ? '只能追加一句（≤200 字），24 小时最多生效一次'
                  : k === 'bias'
                    ? '一次只挪一格，且库里至少 3 条记忆'
                    : '一次只能换相邻档，且库里至少 3 条记忆'),
            )),
          ['persona', 'bias', 'eagerness'].some((k) => (selfEdit[k] || 'off') === 'auto')
            ? h('div', { style: { fontSize: 12, color: C.warn, marginTop: 4 } },
                '自主 = 交出修改权，同一项 24 小时最多一次，改动都可在下面「历史记录」里回滚；建议先跑一段时间「提案」。')
            : null,
          d.persona.history && d.persona.history.length
            ? h('details', { style: { marginTop: 10 } },
                h('summary', { style: { cursor: 'pointer', fontSize: 13 } }, '历史记录（' + d.persona.history.length + '）'),
                d.persona.history.slice().reverse().map((x, i) =>
                  h('div', { key: i, style: { fontSize: 12, color: C.dim, padding: '4px 0', borderBottom: '1px solid ' + C.line } },
                    h('span', null, x.at.slice(0, 16).replace('T', ' ') + ' · ' + x.target + (x.reason ? ' · ' + x.reason : '')),
                    h('div', { style: { marginTop: 2 } },
                      h(Btn, { disabled: busy, onClick: () => run({ action: 'rollback', index: d.persona.history.length - 1 - i }) }, '回滚到这一版')))))
            : null,
        ),

        // ---- 3. 记忆调节 ----
        h(Sec, { title: '记忆调节', hint: '积极度决定记多勤；偏向决定更看重哪一类（0 = 该类不主动记、不参与召回）。' },
          h(Grid, { style: { marginBottom: 10 } },
            h('span', { style: { fontSize: 13, width: 64 } }, '积极度'),
            h('select', { value: eager, onChange: (e) => setEager(e.target.value), style: Object.assign({}, input, { flex: 1 }) },
              EAGER.map(([v, label]) => h('option', { key: v, value: v }, label))),
            h(Btn, { primary: true, disabled: busy || eager === d.memory.eagerness, onClick: () => run({ action: 'eagerness', value: eager, rule }) }, '保存'),
          ),
          eager === 'high'
            ? h('div', { style: { border: '1px solid ' + C.line, borderRadius: 8, padding: '8px 10px', marginBottom: 10 } },
                h('div', { style: Object.assign({ marginBottom: 6 }, hint) }, 'high 的条件（只有 max / low 没有参数）'),
                h(Grid, { style: { marginBottom: 6 } },
                  h('span', { style: { fontSize: 12 } }, '重要度 ≥'),
                  h('input', { type: 'number', min: 1, max: 5, value: rule.minImportance,
                    onChange: (e) => setRule(Object.assign({}, rule, { minImportance: Number(e.target.value) })),
                    style: Object.assign({}, input, { width: 56 }) }),
                  h('span', { style: { fontSize: 12 } }, '每轮最多'),
                  h('input', { type: 'number', min: 1, max: 5, value: rule.maxPerTurn,
                    onChange: (e) => setRule(Object.assign({}, rule, { maxPerTurn: Number(e.target.value) })),
                    style: Object.assign({}, input, { width: 56 }) }),
                  h('span', { style: { fontSize: 12 } }, '条'),
                ),
                h(Grid, { style: { marginBottom: 6 } },
                  h('span', { style: { fontSize: 12, width: 56 } }, '只记类型'),
                  TYPES.map(([t, label]) =>
                    h('label', { key: t, style: { display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, cursor: 'pointer' } },
                      h('input', {
                        type: 'checkbox',
                        checked: (rule.types || []).includes(t),
                        onChange: () =>
                          setRule(Object.assign({}, rule, {
                            types: (rule.types || []).includes(t)
                              ? rule.types.filter((x) => x !== t)
                              : (rule.types || []).concat(t),
                          })),
                      }),
                      label)),
                ),
                h(Btn, { primary: true, disabled: busy, onClick: () => run({ action: 'eagerness', value: eager, rule }) }, '保存条件'),
              )
            : null,

          bias
            ? h('div', { style: { marginBottom: 6 } },
                h('div', { style: Object.assign({ marginBottom: 4 }, hint) }, '记忆偏向（0–3）'),
                TYPES.map(([t, label]) =>
                  h(Grid, { key: t, style: { marginBottom: 3 } },
                    h('span', { style: { width: 60, fontSize: 12 } }, label),
                    h('input', {
                      type: 'range',
                      min: 0,
                      max: 3,
                      step: 1,
                      value: bias[t] ?? 2,
                      onChange: (e) => setBias(Object.assign({}, bias, { [t]: Number(e.target.value) })),
                      style: { flex: 1, accentColor: C.text },
                    }),
                    h('span', { style: { width: 18, fontSize: 12, textAlign: 'right' } }, String(bias[t] ?? 2)))))
            : null,
          h(Grid, { style: { marginBottom: 10 } },
            h(Btn, { primary: true, disabled: busy || !dirtyBias, onClick: () => run({ action: 'bias', bias }) }, '保存偏向'),
          ),

          (() => {
            const row = (label, hintText, node) =>
              h(Grid, { style: { marginBottom: 8, alignItems: 'center' } },
                h('span', { style: { fontSize: 12, color: C.dim, width: 78, flex: 'none', textAlign: 'right' } }, label),
                node,
                hintText ? h('span', { style: Object.assign({}, hint) }, hintText) : null)
            return h('div', { style: { marginBottom: 4 } },
              row('条数上限', '最多记多少条（1–200）',
                h('input', { type: 'number', min: 1, max: 200, value: limits.maxNotes, style: Object.assign({}, input, { width: 90 }),
                  onChange: (e) => setLimits(Object.assign({}, limits, { maxNotes: Number(e.target.value) })) })),
              row('注入条数', '每轮最多注入几条（1–20）',
                h('input', { type: 'number', min: 1, max: 20, value: limits.injectCount, style: Object.assign({}, input, { width: 90 }),
                  onChange: (e) => setLimits(Object.assign({}, limits, { injectCount: Number(e.target.value) })) })),
              row('字符预算', '注入内容的总字数上限（100–4000）',
                h('input', { type: 'number', min: 100, max: 4000, step: 50, value: limits.injectChars, style: Object.assign({}, input, { width: 100 }),
                  onChange: (e) => setLimits(Object.assign({}, limits, { injectChars: Number(e.target.value) })) })),
              row('衰减调节', '越大忘得越慢（0.5–3）',
                h('input', { type: 'number', min: 0.5, max: 3, step: 0.1, value: limits.retentionK ?? 1, style: Object.assign({}, input, { width: 90 }),
                  onChange: (e) => setLimits(Object.assign({}, limits, { retentionK: Number(e.target.value) })) })),
            )
          })(),
          h(Btn, { primary: true, disabled: busy, onClick: () => run({ action: 'limits', limits }) }, '保存容量'),
        ),

        // ---- 4.5 记忆库（文件模式 + 搜索） ----
        h(Sec, {
          title: '记忆库',
          hint: '文件模式下，每条记忆是记忆库里的一个 .md 文件，插件只保留可重建的索引；搜索直接查库，点「打开」用系统程序打开。',
        },
          h(Grid, null,
            h('span', { style: hint }, '当前后端：' + ((d.library && d.library.mode) === 'files' ? '文件' : 'JSON（state.json）')),
            h(Btn, {
              disabled: busy,
              onClick: () =>
                run({
                  action: 'files.mode',
                  kind: (d.library && d.library.mode) === 'files' ? 'json' : 'files',
                  memoryDir: d.library && d.library.root,
                }),
            }, (d.library && d.library.mode) === 'files' ? '切回 JSON 模式' : '切换到文件模式'),
            (d.library && d.library.mode) === 'files'
              ? h(Btn, { disabled: busy, onClick: () => run({ action: 'files.rebuild' }) }, '重建索引')
              : null,
          ),
          d.library && d.library.mode === 'files'
            ? h('div', { style: Object.assign({ marginTop: 6 }, hint) }, '记忆库：' + d.library.root + '（' + (d.library.onDisk || 0) + ' 个文件）')
            : null,
          h(Grid, { style: { marginTop: 8 } },
            h('input', {
              value: searchQ,
              placeholder: '输入记忆编号或关键词',
              onChange: (e) => setSearchQ(e.target.value),
              style: Object.assign({}, input, { flex: 1, minWidth: 200 }),
            }),
            h(Btn, {
              disabled: libBusy || !searchQ.trim(),
              onClick: () => {
                setLibBusy(true)
                fetch('/soul-grow/api/search?q=' + encodeURIComponent(searchQ), { credentials: 'same-origin' })
                  .then((r) => r.json())
                  .then(setSearchHits)
                  .catch(() => setSearchHits({ ok: false, hits: [] }))
                  .finally(() => setLibBusy(false))
              },
            }, '搜索'),
          ),
          h(Grid, { style: { marginTop: 8 } },
            h('input', {
              value: newNote.note,
              placeholder: '手动加一条记忆…',
              onChange: (e) => setNewNote(Object.assign({}, newNote, { note: e.target.value })),
              style: Object.assign({}, input, { flex: 1, minWidth: 200 }),
            }),
            h('select', {
              value: newNote.type,
              onChange: (e) => setNewNote(Object.assign({}, newNote, { type: e.target.value })),
              style: input,
            }, TYPES.map(([v, label]) => h('option', { key: v, value: v }, label))),
            h('input', {
              type: 'number', min: 1, max: 5, value: newNote.importance,
              onChange: (e) => setNewNote(Object.assign({}, newNote, { importance: Number(e.target.value) })),
              style: Object.assign({}, input, { width: 56 }),
            }),
            h(Btn, {
              primary: true,
              disabled: busy || !newNote.note.trim(),
              onClick: () =>
                run({ action: 'add', note: newNote.note, type: newNote.type, importance: newNote.importance }).then(() =>
                  setNewNote(Object.assign({}, newNote, { note: '' })),
                ),
            }, '加一条'),
          ),
          h(Grid, { style: { marginTop: 8 } },
            h(Btn, { disabled: busy, onClick: () => run({ action: 'openFolder' }).then((snap) => {
              setMsg(snap && snap.opened ? '已在资源管理器打开：' + snap.opened : '打开失败：系统未响应，可手动打开记忆库目录')
            }) }, '在资源管理器打开记忆库'),
            h(Btn, {
              disabled: libBusy,
              onClick: () => {
                if (rank) { setRank(null); return }
                setLibBusy(true)
                fetch('/soul-grow/api/rank?top=15&bottom=5', { credentials: 'same-origin' })
                  .then((r) => r.json())
                  .then(setRank)
                  .catch(() => setRank({ ok: false, top: [], bottom: [] }))
                  .finally(() => setLibBusy(false))
              },
            }, rank ? '收起排行' : 'Top15 / 最低5'),
            trashed.length ? h('span', { style: hint }, '回收站 ' + trashed.length + ' 条（30 天后自动清理）') : null,
            notes.length
              ? h(Btn, { disabled: busy, onClick: () => { if (confirm('清空全部 ' + notes.length + ' 条记忆？不可撤销。')) run({ action: 'clear' }) } }, '清空全部')
              : null,
          ),
          trashed.length
            ? h('div', { style: { marginTop: 8 } },
                trashed.map((n) =>
                  h(Grid, { key: n.id, style: { padding: '3px 0' } },
                    h('span', { style: { fontSize: 11, color: C.dim, flex: 1, fontFamily: 'monospace', wordBreak: 'break-all' } }, n.id),
                    h(Btn, { disabled: busy, onClick: () => run({ action: 'restore', id: n.id }) }, '恢复'))))
            : null,
          rank && rank.ok
            ? h('div', { style: { marginTop: 10 } },
                h('div', { style: { fontWeight: 600, fontSize: 12, marginBottom: 4 } }, '分数最高的 15 条（最常被想起，注入优先）'),
                (rank.top || []).map((n) =>
                  h(Grid, { key: 't-' + n.id, style: { padding: '3px 0' } },
                    h('span', { style: { fontSize: 11, color: C.dim, width: 44 } }, String(n.score)),
                    h('span', { style: { fontSize: 11, color: C.dim, width: 34 } }, TYPE_LABEL[n.type] || n.type),
                    h('span', { style: { fontSize: 11, flex: 1, wordBreak: 'break-all' } }, n.id + ' ' + String(n.summary || n.text || '').slice(0, 30)))),
                h('div', { style: { fontWeight: 600, fontSize: 12, margin: '10px 0 4px' } }, '分数最低的 5 条（最先被遗忘）'),
                (rank.bottom || []).map((n) =>
                  h(Grid, { key: 'b-' + n.id, style: { padding: '3px 0' } },
                    h('span', { style: { fontSize: 11, color: C.err || C.warn, width: 44 } }, String(n.score)),
                    h('span', { style: { fontSize: 11, color: C.dim, width: 34 } }, TYPE_LABEL[n.type] || n.type),
                    h('span', { style: { fontSize: 11, flex: 1, wordBreak: 'break-all' } }, n.id + ' ' + String(n.summary || n.text || '').slice(0, 30)))),
              )
            : null,
          searchHits
            ? searchHits.hits && searchHits.hits.length
              ? h('div', { style: { marginTop: 8 } },
                  searchHits.hits.map((hh) =>
                    h(Grid, { key: hh.id, style: { marginBottom: 4 } },
                      h('span', { style: hint }, hh.id + ' · ' + hh.type + ' · ' + String(hh.summary || hh.text || '').slice(0, 40)),
                      h(Btn, {
                        disabled: libBusy,
                        onClick: () =>
                          fetch('/soul-grow/api/open', {
                            method: 'POST',
                            credentials: 'same-origin',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({ id: hh.id }),
                          }),
                      }, '打开'),
                      h(Btn, {
                        disabled: libBusy,
                        onClick: () => {
                          setLibBusy(true)
                          api
                            .post({ action: 'delete', id: hh.id })
                            .then(() => {
                              setMsg('已删除：' + hh.id + '（移到回收站，可在记忆列表恢复）')
                              return fetch('/soul-grow/api/search?q=' + encodeURIComponent(searchQ), {
                                credentials: 'same-origin',
                              }).then((r) => r.json())
                            })
                            .then((hits) => {
                              setSearchHits(hits)
                              return api.get().then(apply)
                            })
                            .finally(() => setLibBusy(false))
                        },
                      }, '删除'),
                    ),
                  ))
              : h('div', { style: Object.assign({ marginTop: 6 }, hint) }, '没找到匹配的记忆')
            : null,
        ),

        // ---- 5. 存储与备份（位置 / 镜像 / 整机备份 / 搬家 / 人格包） ----
        h(Sec, { title: '存储与备份', hint: '东西放在哪、怎么留底、怎么搬走，都在这一块。配置走「镜像」，记忆走「整机备份」或「搬家」；每个库里 notes/ 是记忆、.deleted/ 是回收站、.index/ 是可重建的索引、personal/ 是人格卡。' },

          // 5.1 现在在哪
          h(Grid, { style: { marginBottom: 6 } },
            h('span', { style: { fontWeight: 600, fontSize: 13 } }, '现在在哪'),
            h('span', { style: hint }, '· 每 6 秒自动跟磁盘对齐'),
            h(Btn, { disabled: busy, onClick: () => refresh().then(() => setMsg('已刷新：路径和库列表都是刚从磁盘读的')) }, '立即刷新'),
          ),
          h('div', { style: { fontSize: 13, marginBottom: 2 } }, '插件文件位置：'),
          h('div', { style: { fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', color: C.dim, margin: '2px 0 8px' } },
            d.pluginDir || '（未知）'),
          h('div', { style: { fontSize: 13 } }, '日志位置：'),
          h('div', { style: { fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', color: C.dim, margin: '2px 0 8px' } },
            (st.auditDir || '（未知）') + '（纯文本-年月.log 给人看；audit-年月.jsonl 给机器查）'),
          h('div', { style: { fontSize: 13 } }, '配置文件（只存设置，不含记忆正文）：'),
          h('div', { style: { fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', color: C.dim, margin: '2px 0 8px' } },
            st.localFile || d.file),
          h('div', { style: { fontSize: 13 } }, '记忆库位置：'),
          h('div', { style: { fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', color: C.dim, margin: '2px 0 6px' } },
            d.library && d.library.mode === 'files'
              ? d.library.root + '（共 ' + (d.library.libraries || []).length + ' 个库，' + (d.library.onDisk || 0) + ' 个文件）'
              : '未启用文件模式，记忆在 ' + (st.localFile || d.file)),
          d.library && d.library.mode === 'files' && (d.library.libraries || []).length
            ? h('div', { style: { margin: '0 0 4px' } },
                d.library.libraries.slice(0, 8).map((x) =>
                  h('div', { key: x.folderId, style: { fontSize: 11, color: C.dim, fontFamily: 'monospace', wordBreak: 'break-all' } },
                    '· ' + labelOfFolder(x.folderId) + '：' + (x.notes || 0) + ' 条 → ' + x.root)),
                d.library.libraries.length > 8
                  ? h('div', { style: hint }, '…共 ' + d.library.libraries.length + ' 个库，只列前 8 个')
                  : null)
            : null,

          // 5.2 配置镜像
          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 6px' } }, '配置镜像（只备配置，不含记忆）'),
          h(Grid, null,
            h('input', { value: extDir, placeholder: '例如 D:\\soul-grow-config',
              onChange: (e) => setExtDir(e.target.value),
              style: Object.assign({}, input, { flex: 1, minWidth: 220 }) }),
            h(Btn, { disabled: busy, onClick: () => {
              setMsg('')
              api.pickFolder().then((r) => {
                if (r && r.ok && r.path) setExtDir(r.path)
                else if (r && r.reason === 'cancelled') setMsg('已取消选择')
                else setMsg('弹不出选择框（当前系统或运行环境不支持），请手动粘贴完整路径')
              })
            } }, '浏览…'),
            h(Btn, { primary: true, disabled: busy, onClick: () => run({ action: 'storage', externalDir: extDir }) }, '保存位置'),
            h(Btn, { disabled: busy || !storage.externalDir, onClick: () => run({ action: 'sync' }) }, '立即同步'),
          ),
          h('div', { style: Object.assign({ marginTop: 6 }, hint) },
            '配置镜像：' + (storage.externalDir || '未设置') + (storage.externalDir ? (st.online ? ' · 在线' : ' · 离线') : '') + (storage.externalDir && d.library && d.library.root && storage.externalDir.startsWith(d.library.root) ? '  ⚠ 不要填记忆库内部目录' : '')),
          st.lastSyncAt ? h('div', { style: hint }, '最近同步：' + st.lastSyncAt) : null,
          st.lastError ? h('div', { style: { fontSize: 12, color: C.err } }, '错误：' + st.lastError) : null,

          // 5.3 整机备份
          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 6px' } }, '整机备份（配置 + 记忆一起复制）'),
          h(Grid, null,
            h('input', {
              value: backupTo,
              placeholder: '选一个备份文件夹，例如 F:\\soul-grow-backup',
              onChange: (e) => setBackupTo(e.target.value),
              style: Object.assign({}, input, { flex: 1, minWidth: 220 }),
            }),
            h(Btn, {
              disabled: busy,
              onClick: () => {
                setMsg('')
                api.pickFolder().then((r) => {
                  if (r && r.ok && r.path) setBackupTo(r.path)
                  else if (r && r.reason === 'cancelled') setMsg('已取消选择')
                  else setMsg('弹不出选择框（当前系统或运行环境不支持），请手动粘贴完整路径')
                })
              },
            }, '浏览…'),
            h(Btn, {
              primary: true,
              disabled: busy || !backupTo.trim(),
              onClick: () => {
                const to = backupTo.trim()
                if (!to) return
                setBusy(true)
                setMsg('')
                api
                  .post({ action: 'backup.full', dir: to })
                  .then((nx) => {
                    if (nx && nx.ok && nx.backup) {
                      apply(nx)
                      setMsg('备份完成：' + nx.backup.notes + ' 条记忆 + 配置 → ' + nx.backup.path)
                    } else {
                      setMsg('备份失败：' + ((nx && (nx.error || nx.reason)) || '未知原因'))
                    }
                  })
                  .catch((e) => setMsg('备份失败：' + String((e && e.message) || e)))
                  .finally(() => setBusy(false))
              },
            }, '开始备份'),
          ),
          h('div', { style: Object.assign({ marginTop: 6 }, hint) },
            '存成「<目标>\\soul-grow-备份-年月日-时分秒\\」，里面有 state.json（配置）和 memory（全部记忆库）。拷到 U 盘或网盘就是完整留底。'),

          // 5.4 记忆库迁移
          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 6px' } }, '记忆库迁移（把库挪到别的盘）'),
          h(Grid, null,
            h('span', { style: Object.assign({ width: 64 }, hint) }, '原位置'),
            h('span', { style: { fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', color: C.dim, flex: 1, minWidth: 180 } },
              (d.library && d.library.mode === 'files' && d.library.root) || '（未启用文件模式）'),
          ),
          h(Grid, { style: { marginTop: 6 } },
            h('span', { style: Object.assign({ width: 64 }, hint) }, '目标位置'),
            h('input', {
              value: moveTo,
              placeholder: '选一个空文件夹，例如 D:\\soul-grow-memory',
              onChange: (e) => setMoveTo(e.target.value),
              style: Object.assign({}, input, { flex: 1, minWidth: 180 }),
            }),
            h(Btn, {
              disabled: busy,
              onClick: () => {
                setMsg('')
                api.pickFolder().then((r) => {
                  if (r && r.ok && r.path) setMoveTo(r.path)
                  else if (r && r.reason === 'cancelled') setMsg('已取消选择')
                  else setMsg('弹不出选择框（当前系统或运行环境不支持），请手动粘贴完整路径')
                })
              },
            }, '浏览…'),
            h(Btn, {
              primary: true,
              disabled: busy || !moveTo.trim(),
              onClick: () => {
                const to = moveTo.trim()
                if (!confirm('把记忆库搬到：\n' + to + '\n\n会先复制并核对条数，成功后才切换；旧目录改名保留、不删除。继续？')) return
                setBusy(true)
                setMsg('')
                api
                  .post({ action: 'files.migrate', targetDir: to })
                  .then((nx) => {
                    if (nx && nx.ok) {
                      const m = nx.migration || {}
                      apply(nx)
                      setMoveTo('')
                      setMsg(
                        '迁移完成：' + (m.notes || 0) + ' 条已搬到 ' + m.to +
                          (m.keptAt ? '；旧目录保留为 ' + m.keptAt : '；旧目录改名失败，请手动清理'),
                      )
                    } else {
                      setMsg('迁移失败：' + ((nx && (nx.error || nx.reason)) || '未知原因'))
                    }
                  })
                  .catch((e) => setMsg('迁移失败：' + String((e && e.message) || e)))
                  .finally(() => setBusy(false))
              },
            }, '开始迁移'),
          ),
          h('div', { style: Object.assign({ marginTop: 6 }, hint) },
            '顺序是：复制 → 核对条数 → 切换配置 → 旧目录改名。中途失败不动原库，原位置照样能用。'),

          // 5.5 人格包
          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 6px' } }, '人格包（单个人格或整机打包）'),
          h(Grid, null,
            h(Btn, { disabled: busy, onClick: () => run({ action: 'export' }) }, '导出人格包'),
            h('input', { value: importPath, placeholder: '导入：.dshpersona 或 persona.json 完整路径',
              onChange: (e) => setImportPath(e.target.value),
              style: Object.assign({}, input, { flex: 1, minWidth: 200 }) }),
            h(Btn, { disabled: busy || !importPath.trim(), onClick: () => run({ action: 'import', file: importPath.trim() }) }, '导入'),
          ),
          h('div', { style: Object.assign({ marginTop: 6 }, hint) },
            '「导出人格包」= 配置 + 记忆打成一个 .dshpersona；「导入 persona.json」= 只换人格、不动记忆。导入会整体替换当前状态，导入前先导出一份。'),
          d.exported ? h('div', { style: Object.assign({ marginTop: 6 }, hint) }, '已导出：' + d.exported) : null,
        ),

        // 5.6 实验性功能（默认关，标注不稳定）
        h(Sec, {
          title: '实验性功能（不稳定）',
          hint: '这些是从 soul-core 移植过来的验证方向，目前处于实验性验证阶段，默认关闭。开启前建议先导出一份人格包；出现异常先关掉总开关即可回到稳定行为。',
        },
          h(Grid, null,
            h('span', { style: { fontSize: 13, fontWeight: 600 } }, '总开关'),
            h('label', { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 } },
              h('input', {
                type: 'checkbox',
                checked: !!(d.experimental && d.experimental.enabled),
                onChange: (e) => run({ action: 'experimental', experimental: Object.assign({}, d.experimental || {}, { enabled: e.target.checked }) }),
              }),
              '开启实验性增强',
            ),
          ),
          h('div', { style: hint }, '关闭时与稳定版完全一致：不追加提示词、不写任何文件、不改任何数据。'),
          ['links', 'educate', 'heartbeat'].map((k) =>
            h('label', { key: k, style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, marginTop: 6 } },
              h('input', {
                type: 'checkbox',
                checked: !!(d.experimental && d.experimental[k]),
                onChange: (e) => run({ action: 'experimental', experimental: Object.assign({}, d.experimental || {}, { [k]: e.target.checked }) }),
              }),
              k === 'links' ? '联想：注入时带出 1–2 条相关记忆'
                : k === 'educate' ? '教育：约定 / 自我 / 主人准则当硬约束'
                  : '心跳：手动整理并写日记（只写日志，不动记忆）',
            ),
          ),
          h(Grid, { style: { marginTop: 10 } },
            h(Btn, { disabled: busy || !(d.experimental && d.experimental.enabled), onClick: () => run({ action: 'experimental.tick' }) }, '跑一次心跳'),
            h('span', { style: hint }, d.experimental && d.experimental.lastDiary ? '上次日记：' + d.experimental.lastDiary : '还没跑过心跳'),
          ),
        ),

        h('div', { style: hint }, '状态文件：' + d.file + '（当前 ' + ((d.memory && d.memory.notes ? d.memory.notes.length : 0)) + ' 条记忆在内存）'),
        msg ? h('div', { style: { fontSize: 12, color: C.warn, marginTop: 6 } }, msg) : null,
        )

      return h(
        'div',
        { style: { padding: '4px 2px 28px', color: C.text, fontSize: 14, lineHeight: 1.6 } },
        h('p', { style: Object.assign({ margin: '0 0 14px' }, hint) },
          '记忆会随时间淡去、被用到时变牢、相似的自动合并；每轮只注入最容易想起的几条。改动保存后下一轮生效。'),
        d.warning ? h('div', { style: { padding: '8px 12px', borderRadius: 8, marginBottom: 12, border: '1px solid ' + C.line, color: C.warn, fontSize: 13 } }, d.warning) : null,
        (d.version || 0) < 6
          ? h('div', { style: { padding: '8px 12px', borderRadius: 8, marginBottom: 12, border: '1px solid ' + C.line, color: C.err, fontSize: 13 } },
              '插件服务端还是 v' + d.version + '，多智能体要重启 DSH 才生效（刷新页面不够）。')
          : null,
        page === 'list' ? pageList : pageDetail,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 兼容：新版 DSH 若没有 slots.inject，就安静跳过设置页
        if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') {
          return
        }
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id: 'soul-grow', order: 40, label: 'soul-grow' }, SoulGrow),
        )
      },
    }
  },
})
