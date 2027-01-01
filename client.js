// Settings page for dsh-soul-grow v2.3: 两页结构
//   第一页：选择会话（一个会话就是一个智能体）
//   第二页：基础记忆 / 基础性格 / 记忆调节 / 记忆 / 存储位置
window.__ModuleLoader__.load({
  id: 'soul-grow-260',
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

    // 右侧栏「记忆网络」tab（v2.6.0 外显）：kind / 定义 id / 导航服务引用
    const NAV_KIND = 'soul-grow-network'
    const TAB_ID = 'soul-grow-260-network'
    const nav = { sidebarRight: null }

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

    // ---------- 记忆网络可视化（v2.6.0）：纯 JS 力导向布局 + SVG，零依赖 ----------
    // 记忆点：颜色 + 形状一起区分旧五类记忆分类（见 TYPE_COLOR）；关系连线按关系名自动配色。
    // 关系由 Agent 自己判断、自己起名（不限于固定几种）——颜色按关系名自动分配：旧的已知名字保底色，其它名字从调色板里按名字稳定取色。
    const REL_COLOR = { similar: '#3b82f6', series: '#eab308', causal: '#ef4444', inclusion: '#22c55e', systemic: '#a855f7' }
    // 记忆分类颜色（旧五类）：节点颜色 + 形状一起区分类别；关系连线用上面的关系配色（按关系名自动分配）
    const TYPE_COLOR = { fact: '#3b82f6', preference: '#ec4899', event: '#f59e0b', agreement: '#22c55e', self: '#a855f7' }
    const REL_PALETTE = ['#38bdf8', '#fb7185', '#a3e635', '#f472b6', '#facc15', '#2dd4bf', '#fb923c', '#818cf8', '#e879f9', '#4ade80', '#f97316', '#60a5fa', '#c084fc', '#34d399', '#f87171']
    function relColor(kind) {
      if (REL_COLOR[kind]) return REL_COLOR[kind]
      let h = 0
      const s = String(kind || '')
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
      return REL_PALETTE[h % REL_PALETTE.length]
    }

    /** 稳定伪随机（FNV-1a 做种子 + mulberry32）：同一个 id 集合每次得到同样的初始散布，刷新/重绘不乱跳 */
    function seededRandom(seedStr) {
      let h = 2166136261
      for (let i = 0; i < seedStr.length; i++) {
        h ^= seedStr.charCodeAt(i)
        h = Math.imul(h, 16777619)
      }
      let s = h >>> 0
      return function () {
        s = (s + 0x6d2b79f5) | 0
        let t = Math.imul(s ^ (s >>> 15), 1 | s)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
      }
    }

    /**
     * 静态布局（v2.6.0 磁铁式 · 自由散布）：
     *   - 画布最中心是「自己」（不放进 nodes，绘制时画在中心）；
     *   - 记忆节点用极坐标随机散布（随机角度 + 随机半径，面积均匀）——**圆盘状自由散沙**，
     *     不按矩形/网格/分类排位；以 id 集合做随机种子，同一批数据每次布局一致；
     *   - 物理：记忆之间相互排斥；有联想关系的两条记忆被弹簧拉近；每条记忆都被中心的「自己」
     *     像磁铁一样吸住（回拉力 ∝ 距离，越靠外拉得越紧）；边界是「圆」——离中心太远就沿半径收回，
     *     而不是夹成矩形；离中心太近则沿半径推出去（给中心圆留位置）。
     */
    function layoutGraph(notes, edges, W, H) {
      const N = notes.length
      const cx = W / 2
      const cy = H / 2
      if (!N) return { nodes: [], links: [], cx, cy }
      // 磁力云是圆的；下方稍多留一点给节点标签
      const padX = Math.max(38, Math.min(92, W * 0.09))
      const padTop = Math.max(34, Math.min(60, H * 0.085))
      const padBottom = Math.max(44, Math.min(64, H * 0.12))
      const Rmax = Math.max(70, Math.min(W / 2 - padX, H / 2 - padBottom))
      const Rmin = 56 // 中心「自己」圆的半径 + 余量
      const seedStr =
        W + 'x' + H + '|' +
        notes.map((n) => n.id).join(',') + '|' +
        (edges || []).map((e) => e.source + '>' + e.target + ':' + e.kind).join(',')
      const rand = seededRandom(seedStr)
      // 1) 极坐标随机散布（圆盘内面积均匀 + 中心留空）
      const nodes = notes.map((n) => {
        const ang = rand() * Math.PI * 2
        const rr = Rmin + Math.sqrt(rand()) * Math.max(1, Rmax - Rmin)
        return { id: n.id, x: cx + Math.cos(ang) * rr, y: cy + Math.sin(ang) * rr, vx: 0, vy: 0 }
      })
      const byId = new Map(nodes.map((n) => [n.id, n]))
      // 2) 只有「不同记忆之间」才有关系：丢掉自环与指向不存在节点的边
      const links = (edges || [])
        .filter((e) => byId.has(e.source) && byId.has(e.target) && e.source !== e.target)
        .map((e) => ({ s: byId.get(e.source), t: byId.get(e.target), w: e.weight || 1, kind: e.kind }))
      const k = Math.sqrt((Math.PI * Rmax * Rmax) / N) * 0.72 // 理想间距
      const ITER = 380
      for (let iter = 0; iter < ITER; iter++) {
        for (const a of nodes) {
          a.vx = 0
          a.vy = 0
        }
        // 记忆点之间相互排斥
        for (let i = 0; i < N; i++) {
          for (let j = i + 1; j < N; j++) {
            const a = nodes[i]
            const b = nodes[j]
            let dx = a.x - b.x
            let dy = a.y - b.y
            let d2 = dx * dx + dy * dy
            if (d2 < 1) {
              dx = 0.4 + (i % 3) * 0.15
              dy = 0.4
              d2 = dx * dx + dy * dy
            }
            const f = ((k * k) / d2) * 0.05
            a.vx += dx * f
            a.vy += dy * f
            b.vx -= dx * f
            b.vy -= dy * f
          }
        }
        // 联想关系：有关系的两条记忆被弹簧拉近
        for (const l of links) {
          const dx = l.t.x - l.s.x
          const dy = l.t.y - l.s.y
          const d = Math.max(1, Math.sqrt(dx * dx + dy * dy))
          const f = ((d - k * 0.75) / d) * 0.05 * (0.6 + l.w)
          l.s.vx += dx * f
          l.s.vy += dy * f
          l.t.vx -= dx * f
          l.t.vy -= dy * f
        }
        const cool = Math.max(0.1, 1 - iter / ITER)
        // 3) 磁铁：中心的「自己」吸引每条记忆（磁力 ∝ 1/d²），圆形边界沿半径收放
        for (const a of nodes) {
          let dx = cx - a.x
          let dy = cy - a.y
          let d = Math.sqrt(dx * dx + dy * dy)
          if (d < 1) {
            dx = 0.3
            dy = 0.3
            d = Math.sqrt(dx * dx + dy * dy)
          }
          // 磁铁：中心「自己」像弹簧一样把每条记忆往怀里拉——越靠外拉得越紧（F ∝ 距离），
          // 和节点间的斥力平衡后自然形成内密外疏的圆盘状散沙，不会全挤到边界的圆环上
          const G = 0.04
          a.vx += dx * G
          a.vy += dy * G
          const vmax = 4.2 * cool + 0.3
          a.vx = Math.max(-vmax, Math.min(vmax, a.vx))
          a.vy = Math.max(-vmax, Math.min(vmax, a.vy))
          let ox = a.x - cx + a.vx
          let oy = a.y - cy + a.vy
          let od = Math.sqrt(ox * ox + oy * oy)
          if (od < 0.001) {
            ox = 1
            oy = 0
            od = 1
          }
          // 圆形磁力云：不夹 x/y 矩形；沿半径收/放到 [Rmin, Rmax]
          const nd = Math.max(Rmin, Math.min(Rmax, od))
          a.x = cx + (ox / od) * nd
          a.y = cy + (oy / od) * nd
        }
      }
      // 收尾：再整体沿半径轻收 4%，离圆边留一点余量（不破 Rmin）
      for (const a of nodes) {
        const ox = a.x - cx
        const oy = a.y - cy
        const od = Math.sqrt(ox * ox + oy * oy)
        if (od < 0.001) continue
        const nd = Math.max(Rmin, od * 0.96)
        a.x = cx + (ox / od) * nd
        a.y = cy + (oy / od) * nd
      }
      return { nodes, links, cx, cy }
    }

    /** 形状 = 旧五类记忆分类（节点统一中性浅灰、不上色；颜色只给连线）：事实● 偏好◆ 事件■ 约定⬢ 自我▲ */
    function nodeShapePoints(type, x, y, r) {
      const fmt = (arr) => arr.map((p) => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')
      if (type === 'preference') return fmt([[x, y - r * 1.08], [x + r * 1.08, y], [x, y + r * 1.08], [x - r * 1.08, y]])
      if (type === 'event') {
        const s = r * 0.86
        return fmt([[x - s, y - s], [x + s, y - s], [x + s, y + s], [x - s, y + s]])
      }
      if (type === 'agreement') {
        const arr = []
        for (let i = 0; i < 6; i++) {
          const a = Math.PI / 6 + (i * Math.PI) / 3
          arr.push([x + Math.cos(a) * r * 1.05, y + Math.sin(a) * r * 1.05])
        }
        return fmt(arr)
      }
      if (type === 'self') {
        const arr = []
        for (let i = 0; i < 3; i++) {
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / 3
          arr.push([x + Math.cos(a) * r * 1.18, y + Math.sin(a) * r * 1.18])
        }
        return fmt(arr)
      }
      return null // fact → 圆
    }

    function MemoryGraph(p) {
      const notes = p.notes || []
      // 只有「不同记忆之间」才有关系：自环（自己连自己）直接丢掉
      const edges = (p.edges || []).filter((e) => e.source !== e.target)
      const labels = p.labels || {}
      const self = p.self || {}
      const selfText = String(self.effective || '')
      const selfName = String(self.name || '')
      const [sel, setSel] = useState(null)
      // 中心磁力线（自己 → 每条记忆）的不透明度：可调、记住上次的值（默认 0.3）
      const [magOpacity, setMagOpacity] = useState(() => {
        try {
          const v = Number(window.localStorage.getItem('soul-grow-260-mag-opacity'))
          return Number.isFinite(v) && v >= 0 && v <= 1 ? v : 0.3
        } catch (e) {
          return 0.3
        }
      })
      const changeMagOpacity = (v) => {
        setMagOpacity(v)
        try {
          window.localStorage.setItem('soul-grow-260-mag-opacity', String(v))
        } catch (e) {}
      }
      const W = p.width || 720
      const H = p.height || 560
      const zoom = p.zoom || 1
      const layout = layoutGraph(notes, edges, W, H)
      const cx = layout.cx !== undefined ? layout.cx : W / 2
      const cy = layout.cy !== undefined ? layout.cy : H / 2
      const byId = new Map(notes.map((n) => [n.id, n]))
      const selSelf = sel === '__self__'
      const selNote = sel && !selSelf ? byId.get(sel) : null
      const neighbor = new Set()
      if (sel && !selSelf) {
        neighbor.add(sel)
        for (const e of edges) {
          if (e.source === sel) neighbor.add(e.target)
          if (e.target === sel) neighbor.add(e.source)
        }
      }
      if (!notes.length) {
        return h('div', { style: Object.assign({ marginTop: 8 }, hint) }, '还没有记忆，只有中心的「自己」。')
      }
      // 标签防重叠：节点多时默认只标 top5 重点；点中某个节点后只标它和直接邻居；其余靠悬停提示与下方详情
      const dense = notes.length > 12
      const topSet = new Set(
        notes
          .slice()
          .sort((a, b) => (b.importance || 0) + (b.relate || 0) * 1.5 - ((a.importance || 0) + (a.relate || 0) * 1.5))
          .slice(0, 5)
          .map((n) => n.id),
      )
      const selfR = 30
      const kindCount = {}
      for (const e of edges) kindCount[e.kind] = (kindCount[e.kind] || 0) + 1
      const kindList = Object.keys(kindCount).sort((a, b) => kindCount[b] - kindCount[a] || a.localeCompare(b))
      return h(
        'div',
        { style: { marginTop: 8 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4, fontSize: 12 } },
          h('span', { style: { color: C.dim } }, '磁力线不透明度'),
          h('input', {
            type: 'range',
            min: 0,
            max: 1,
            step: 0.05,
            value: magOpacity,
            'aria-label': '磁力线不透明度',
            onChange: (e) => changeMagOpacity(Number(e.target.value)),
            style: { width: 140, accentColor: '#94a3b8', cursor: 'pointer' },
          }),
          h('span', { style: { color: C.dim, minWidth: 36 } }, Math.round(magOpacity * 100) + '%'),
          h('span', { style: hint }, '（0 隐藏；只调中心浅灰细线，不影响关系连线）'),
        ),
        h(
          'svg',
          {
            viewBox: (W - W / zoom) / 2 + ' ' + (H - H / zoom) / 2 + ' ' + W / zoom + ' ' + H / zoom,
            style: { width: '100%', maxWidth: p.maxWidth || 760, height: 'auto', display: 'block', background: 'rgba(128,128,128,0.05)', borderRadius: 10, border: '1px solid ' + C.line },
          },
          // ① 磁力线：中心「自己」→ 每条记忆（最底层，浅灰细线）
          layout.nodes.map((n) => {
            const activeSel = sel && !selSelf
            const on = !activeSel || sel === n.id || neighbor.has(n.id)
            return h('line', {
              key: 'mag-' + n.id,
              x1: cx,
              y1: cy,
              x2: n.x,
              y2: n.y,
              stroke: '#cbd5e1',
              strokeWidth: 1,
              strokeOpacity: on ? magOpacity : magOpacity * 0.25,
            })
          }),
          // ② 联想关系线：只在不同记忆之间，按关系类型上色
          layout.links.map((l, i) =>
            h('line', {
              key: 'e' + i,
              x1: l.s.x,
              y1: l.s.y,
              x2: l.t.x,
              y2: l.t.y,
              stroke: relColor(l.kind),
              strokeWidth: l.kind === 'similar' ? 1.4 + Math.min(3, l.w * 3) : 1.8,
              strokeOpacity: sel && !selSelf ? (l.s.id === sel || l.t.id === sel ? 0.95 : 0.1) : 0.72,
              strokeDasharray: l.kind === 'series' ? '5 4' : null,
              strokeLinecap: 'round',
            }),
          ),
          // ③ 记忆点：统一中性浅灰、不上色；形状区分旧五类分类（事实● 偏好◆ 事件■ 约定⬢ 自我▲）
          layout.nodes.map((n) => {
            const note = byId.get(n.id)
            const r = 5 + Math.min(10, note.importance || 0) * 0.62 + Math.min(6, note.relate || 0) * 0.62
            const full = String((note && (note.summary || note.text)) || '')
            const dimmed = sel && !selSelf && !neighbor.has(n.id)
            const typeLabel = TYPE_LABEL[note.type] || note.type
            const pts = nodeShapePoints(note.type, n.x, n.y, r)
            const nodeFill = TYPE_COLOR[note.type] || '#cbd5e1'
            const shapeProps = pts ? { points: pts, fill: nodeFill } : { cx: n.x, cy: n.y, r: r, fill: nodeFill }
            return h(
              'g',
              { key: 'n' + n.id, style: { cursor: 'pointer' }, onClick: () => setSel(sel === n.id ? null : n.id) },
              h('title', null, '[' + typeLabel + '] ' + full),
              h(pts ? 'polygon' : 'circle', Object.assign({}, shapeProps, {
                stroke: sel === n.id ? C.text : 'rgba(255,255,255,0.75)',
                strokeWidth: sel === n.id ? 2.2 : 1,
                strokeLinejoin: 'round',
                opacity: dimmed ? 0.2 : 0.95,
              })),
            )
          }),
          // ④ 最中心：自己（人格信息）——像磁铁一样向外连接所有记忆点
          h(
            'g',
            { style: { cursor: 'pointer' }, onClick: () => setSel(selSelf ? null : '__self__') },
            h('title', null, '自己：' + (selfName || '') + '\n' + selfText.slice(0, 300)),
            h('circle', { cx: cx, cy: cy, r: selfR + 9, fill: 'none', stroke: 'rgba(203,213,225,0.35)', strokeWidth: 1, strokeDasharray: '3 4' }),
            h('circle', { cx: cx, cy: cy, r: selfR, fill: '#0f172a', stroke: '#e2e8f0', strokeWidth: 2.2 }),
            h('text', { x: cx, y: cy - 1, textAnchor: 'middle', fontSize: 15, fontWeight: 700, fill: '#f8fafc', pointerEvents: 'none' }, '自己'),
            h('text', { x: cx, y: cy + 15, textAnchor: 'middle', fontSize: 9, fill: '#94a3b8', pointerEvents: 'none' }, selfName ? selfName.slice(0, 6) : '人格'),
          ),
          // ⑤ 文字标签单独一层、画在所有圆点之上；并从节点「向远离中心的一侧」横向伸出——
          //    既不会被别的节点圆 / 中心「自己」盖住开头字，也不会压到中心的自己
          layout.nodes.map((n) => {
            const note = byId.get(n.id)
            const showLabel = !dense || (sel && !selSelf ? neighbor.has(n.id) : !sel && topSet.has(n.id))
            if (!showLabel) return null
            const r = 5 + Math.min(10, note.importance || 0) * 0.62 + Math.min(6, note.relate || 0) * 0.62
            const full = String((note && (note.summary || note.text)) || '')
            const label = full.length > 8 ? full.slice(0, 8) + '…' : full
            const dimmed = sel && !selSelf && !neighbor.has(n.id)
            const right = n.x >= cx
            return h(
              'text',
              {
                key: 'l' + n.id,
                x: right ? n.x + r + 5 : n.x - r - 5,
                y: n.y + 4,
                textAnchor: right ? 'start' : 'end',
                fontSize: 11,
                fill: C.text,
                stroke: 'rgba(0,0,0,0.75)',
                strokeWidth: 3,
                paintOrder: 'stroke',
                pointerEvents: 'none',
                opacity: dimmed ? 0.35 : 1,
              },
              label,
            )
          }),
        ),
        h(
          'div',
          { style: Object.assign({ marginTop: 6 }, hint) },
          '中心圆 = 自己（' + (selfName || '人格') + '）；外围自由散布的点 = 记忆（' + notes.length + ' 个）——颜色 + 形状一起区分旧五类分类：事实 ● 蓝 / 偏好 ◆ 粉 / 事件 ■ 橙 / 约定 ⬢ 绿 / 自我 ▲ 紫；点越大越重要 / 关联越多。',
        ),
        h(
          'div',
          { style: Object.assign({ marginTop: 2 }, hint) },
          '连线 = 联想关系（由 Agent 自己判断、自己起名，只在不同记忆之间；颜色按关系种类自动分配）：',
          kindList.length
            ? kindList.map((k) =>
                h(
                  'span',
                  { key: k },
                  h('span', { style: { display: 'inline-block', width: 9, height: 9, borderRadius: 5, background: relColor(k), marginRight: 4, marginLeft: 4, verticalAlign: 'middle' } }),
                  (labels[k] || k) + ' × ' + kindCount[k] + '　',
                ),
              )
            : h('span', null, '暂无——写记忆时用 soul_note 的 relates，或调 soul_relate 给已有记忆连线'),
        ),
        h('div', { style: Object.assign({ marginTop: 2 }, hint) }, '中心向外的浅灰细线 = 磁力线（自己 → 每条记忆）。'),
        dense
          ? h('div', { style: Object.assign({ marginTop: 2 }, hint) }, '节点较多（' + notes.length + ' 个）：只标出重点和点选关系的文字，其余悬停节点看完整内容。')
          : null,
        selSelf
          ? h(
              'div',
              { style: { marginTop: 8, padding: '8px 10px', borderRadius: 8, border: '1px solid ' + C.line, fontSize: 12, lineHeight: 1.6 } },
              h('div', { style: { fontFamily: 'monospace', fontSize: 11, color: C.dim } }, '自己 · ' + (selfName || '')),
              h('div', null, selfText || '（还没有人格文本）'),
            )
          : selNote
            ? h(
                'div',
                { style: { marginTop: 8, padding: '8px 10px', borderRadius: 8, border: '1px solid ' + C.line, fontSize: 12, lineHeight: 1.6 } },
                h('div', { style: { fontFamily: 'monospace', fontSize: 11, color: C.dim } }, selNote.id + ' · ' + (TYPE_LABEL[selNote.type] || selNote.type)),
                h('div', null, String(selNote.summary || selNote.text || '')),
                h('div', { style: hint }, '重要度 ' + selNote.importance + '/10 · 程度 ' + selNote.score + ' · 提及 ' + (selNote.refer || 0) + ' 次 · 关联 ' + (selNote.relate || 0) + ' 条'),
              )
            : h('div', { style: Object.assign({ marginTop: 6 }, hint) }, '点记忆点看它的重要度、程度、提及次数和关联数；点中心「自己」看人格文本。'),
      )
    }

    // 右侧栏「记忆网络」tab 正文：整列展示记忆网络（按当前会话对应的灵魂取数据）
    function MemoryNetworkTab(props) {
      const sid = props && props.sessionId ? String(props.sessionId) : ''
      const [data, setData] = useState(null)
      const [err, setErr] = useState('')
      const [zoom, setZoom] = useState(1)
      const load = () => {
        fetch('/soul-grow/api/graph' + (sid ? '?sessionId=' + encodeURIComponent(sid) : ''), { credentials: 'same-origin' })
          .then((r) => r.json())
          .then((j) => {
            if (j && j.ok) {
              setData(j)
              setErr('')
            } else setErr('读取记忆网络失败')
          })
          .catch(() => setErr('读取记忆网络失败'))
      }
      useEffect(() => {
        load()
      }, [sid])
      useEffect(() => {
        const t = setInterval(() => {
          try {
            if (document.hidden) return
          } catch {}
          load()
        }, 6000)
        return () => clearInterval(t)
      }, [sid])

      const doRelate = (body) =>
        fetch('/soul-grow/api/action', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(Object.assign({ sessionId: sid || undefined }, body)),
        })
          .then((r) => r.json())
          .then((j) => {
            if (j && j.ok) load()
            return j
          })

      if (err && !data) return h('div', { style: { padding: '14px 16px', color: C.err, fontSize: 13 } }, err + '（点刷新重试）')
      if (!data) return h('div', { style: { padding: '14px 16px', color: C.dim, fontSize: 13 } }, '读取记忆网络…')
      const notes = data.notes || []
      const edges = data.edges || []
      const labels = data.labels || {}
      const countBy = {}
      for (const e of edges) countBy[e.kind] = (countBy[e.kind] || 0) + 1
      const kindList = Object.keys(countBy).sort((a, b) => countBy[b] - countBy[a] || a.localeCompare(b))
      const btn = { padding: '4px 10px', borderRadius: 7, border: '1px solid ' + C.line, background: 'transparent', color: C.text, cursor: 'pointer', fontSize: 12 }
      return h(
        'div',
        { style: { padding: '12px 14px 20px', color: C.text, fontSize: 13, lineHeight: 1.6, height: '100%', boxSizing: 'border-box', overflow: 'auto' } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 } },
          h('span', { style: { fontWeight: 600, fontSize: 14 } }, '记忆网络'),
          h('span', { style: { color: C.dim, fontSize: 12 } }, (data.soulName ? data.soulName + ' · ' : '') + notes.length + ' 条记忆 · ' + edges.length + ' 条连线'),
          h('button', { type: 'button', style: btn, onClick: load }, '刷新'),
          h('button', { type: 'button', style: btn, onClick: () => setZoom((z) => Math.min(2.4, Math.round(z * 1.25 * 100) / 100)) }, '放大'),
          h('button', { type: 'button', style: btn, onClick: () => setZoom((z) => Math.max(0.6, Math.round(z * 0.8 * 100) / 100)) }, '缩小'),
          h('button', { type: 'button', style: btn, onClick: () => setZoom(1) }, '还原'),
        ),
        h('div', { style: hint }, '点节点查看详情并高亮它的关系；点中心「自己」看人格文本。记忆点自由散布，颜色 + 形状区分旧五类分类：事实 ● 蓝 / 偏好 ◆ 粉 / 事件 ■ 橙 / 约定 ⬢ 绿 / 自我 ▲ 紫；被中心的磁力线牵住、再按关系连线（连线颜色按关系种类自动分配）。'),
        h(
          'div',
          { style: Object.assign({ marginTop: 4 }, hint) },
          kindList.length
            ? kindList.map((k) =>
                h(
                  'span',
                  { key: k, style: { whiteSpace: 'nowrap', marginRight: 10 } },
                  h('span', { style: { display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: relColor(k), marginRight: 4, verticalAlign: 'middle' } }),
                  (labels[k] || k) + ' × ' + (countBy[k] || 0),
                ),
              )
            : '关系：暂无 —— 让 Agent 用 soul_note 的 relates 或 soul_relate 自己连线（关系名它自己起，不限种类）',
        ),
        h(RelateEditor, {
          notes: notes,
          edges: edges,
          labels: labels,
          listId: 'soul-grow-260-rel-kinds-tab',
          onAdd: (from, to, kind) => doRelate({ action: 'relate.add', from, to, kind }),
          onRemove: (from, to, kind) => doRelate({ action: 'relate.remove', from, to, kind }),
        }),
        notes.length
          ? h(MemoryGraph, { notes: notes, edges: edges, labels: labels, width: 720, height: 600, zoom: zoom, maxWidth: 1100, self: data.persona || { name: data.soulName || '', effective: '' } })
          : h('div', { style: Object.assign({ marginTop: 20 }, hint) }, '这个会话还没有记忆，网络图是空的。'),
        h('div', { style: Object.assign({ marginTop: 10 }, hint) }, '数据来自当前会话对应的灵魂（记忆库）；每条记忆 = 一个 .md 文件。'),
      )
    }

    // 用户主动连线 / 解除：设置页与右侧栏面板共用（关系名自己起，任意文字；只连当前库里的不同记忆）
    const RELATE_ERR = {
      'empty-kind': '关系名不能为空，自己起一个',
      same: '不能连自己（起点和终点是同一条记忆）',
      'bad-from': '请选择起点记忆（记忆可能已被删除）',
      'bad-to': '请选择目标记忆（记忆可能已被删除）',
      'too-many': '这条记忆的关系太多了（上限 30 条）',
      'not-found': '找不到这条关系（可能已经解除了）',
    }

    function RelateEditor(p) {
      const notes = p.notes || []
      const edges = p.edges || []
      const labels = p.labels || {}
      const [from, setFrom] = useState('')
      const [to, setTo] = useState('')
      const [kind, setKind] = useState('')
      const [busy, setBusy] = useState(false)
      const [msg, setMsg] = useState('')
      const idsKey = notes.map((n) => n.id).join(',')
      useEffect(() => {
        if (from && !notes.some((n) => n.id === from)) setFrom('')
        if (to && !notes.some((n) => n.id === to)) setTo('')
      }, [idsKey, from, to])
      if (notes.length < 2) return h('div', { style: Object.assign({ marginTop: 6 }, hint) }, '至少要有 2 条记忆才能手动连线。')
      const shortOf = (id) => {
        const n = notes.find((x) => x.id === id)
        return n ? String(n.summary || n.text || n.id).slice(0, 12) : id
      }
      const known = []
      for (const e of edges) if (e.kind && !known.includes(e.kind)) known.push(e.kind)
      for (const k of ['因果', '包含', '导致', '喜欢', '启发', '矛盾']) if (!known.includes(k)) known.push(k)
      const listId = p.listId || 'soul-grow-260-rel-kinds'
      const optOf = (n) => n.id.slice(-6) + ' · ' + String(n.summary || n.text || '').slice(0, 16)
      const submit = () => {
        const k = kind.trim()
        if (!from) return setMsg('请先选起点记忆')
        if (!to) return setMsg('请先选目标记忆')
        if (from === to) return setMsg('不能连自己，换一条目标记忆')
        if (!k) return setMsg('关系名不能为空，自己起一个（如 喜欢 / 导致 / 启发…）')
        setBusy(true)
        setMsg('')
        Promise.resolve()
          .then(() => p.onAdd(from, to, k))
          .then((r) => {
            const rr = r && r.relateResult ? r.relateResult : r
            if (rr && rr.ok === false) setMsg('没连上：' + (RELATE_ERR[rr.reason] || rr.reason || '未知原因'))
            else {
              setMsg('已连线：' + shortOf(from) + ' —[' + k + ']→ ' + shortOf(to))
              setKind('')
            }
          })
          .catch((e) => setMsg('没连上：' + (e && e.message ? e.message : e)))
          .finally(() => setBusy(false))
      }
      const remove = (e) => {
        setBusy(true)
        setMsg('')
        Promise.resolve()
          .then(() => p.onRemove(e.source, e.target, e.kind))
          .then((r) => {
            const rr = r && r.relateResult ? r.relateResult : r
            if (rr && rr.ok === false) setMsg('没取消：' + (RELATE_ERR[rr.reason] || rr.reason || '未知原因'))
            else setMsg('已解除关系：' + (labels[e.kind] || e.kind))
          })
          .catch((e2) => setMsg('没取消：' + (e2 && e2.message ? e2.message : e2)))
          .finally(() => setBusy(false))
      }
      const selStyle = Object.assign({}, input, { maxWidth: 210, minWidth: 150 })
      return h(
        'div',
        { style: { marginTop: 8, padding: '8px 10px', borderRadius: 8, border: '1px solid ' + C.line } },
        h('div', { style: { fontWeight: 600, fontSize: 12, marginBottom: 4 } }, '手动连线 / 解除（你自己来）'),
        h(
          Grid,
          null,
          h(
            'select',
            { value: from, onChange: (e) => setFrom(e.target.value), style: selStyle, title: '起点记忆' },
            h('option', { value: '' }, '起点记忆…'),
            notes.map((n) => h('option', { key: 'f' + n.id, value: n.id }, optOf(n))),
          ),
          h('span', { style: { color: C.dim } }, '—['),
          h('input', {
            value: kind,
            onChange: (e) => setKind(e.target.value),
            placeholder: '关系名（自己起，如 喜欢/导致/启发）',
            list: listId,
            style: Object.assign({}, input, { minWidth: 150, flex: 1 }),
          }),
          h('datalist', { id: listId }, known.map((k) => h('option', { key: k, value: k }))),
          h('span', { style: { color: C.dim } }, ']→'),
          h(
            'select',
            { value: to, onChange: (e) => setTo(e.target.value), style: selStyle, title: '目标记忆' },
            h('option', { value: '' }, '目标记忆…'),
            notes.map((n) => h('option', { key: 't' + n.id, value: n.id }, optOf(n))),
          ),
          h(Btn, { primary: true, disabled: busy, onClick: submit }, '连线'),
        ),
        msg ? h('div', { style: Object.assign({ marginTop: 4 }, hint) }, msg) : null,
        edges.length
          ? h(
              'div',
              { style: { marginTop: 6 } },
              edges.map((e, i) =>
                h(
                  Grid,
                  { key: 'r' + i, style: { marginTop: 2 } },
                  h(
                    'span',
                    { style: { fontSize: 12, flex: 1, minWidth: 180, wordBreak: 'break-all' } },
                    h('span', { style: { display: 'inline-block', width: 9, height: 9, borderRadius: 5, background: relColor(e.kind), marginRight: 4, verticalAlign: 'middle' } }),
                    shortOf(e.source) + ' —[' + (labels[e.kind] || e.kind) + ']→ ' + shortOf(e.target),
                  ),
                  h(Btn, { disabled: busy, onClick: () => remove(e) }, '解除'),
                ),
              ),
            )
          : h('div', { style: Object.assign({ marginTop: 4 }, hint) }, '还没有关系线——选两条记忆、起个关系名，点「连线」。'),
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
      const [rule, setRule] = useState({ minImportance: 4, types: ['fact', 'preference', 'event', 'agreement', 'self'], maxPerTurn: 2 })
      const [bias, setBias] = useState(null)
      const [limits, setLimits] = useState({ maxNotes: 40, injectCount: 7, injectChars: 900 })
      const [curve, setCurve] = useState({ n: 1, m: 1, p: 1, q: 1, base: 0.5 })
      const [newNote, setNewNote] = useState({ note: '', type: 'preference', importance: 6 })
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
      const [showGraph, setShowGraph] = useState(false)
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
        setLimits(nx.limits || { maxNotes: 40, injectCount: 7, injectChars: 900 })
        setCurve(Object.assign({ n: 1, m: 1, p: 1, q: 1, base: 0.5 }, (nx.memory && nx.memory.curve) || {}))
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
        if (pickedSessions.length > 1) {
          setMsg('一次只能进一个会话；请只勾选一个')
          return
        }
        setMsg('')
        const s = sessions.find((x) => x.id === pickedSessions[0])
        run({ action: 'soul.ensure', sessionId: pickedSessions[0], sessionTitle: s ? s.title : '' }).then(() => {
          setPickedSessions([])
          setPage('detail')
        })
      }

      const sessionRow = (s) => {
        const soul = soulOf(s.id)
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
        )
      }

      const pageList = h(
        'div',
        null,
        h(Sec, { title: '选择设置项', hint: '每个会话就是一个智能体；勾一个会话（或直接点会话名）进入设置，只影响它自己。' },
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
            h(Btn, { primary: true, disabled: busy || pickedSessions.length !== 1, onClick: confirmPick }, '进入设置'),
            h('span', { style: hint },
              pickedSessions.length === 0
                ? '勾一个会话，或直接点会话名进入'
                : pickedSessions.length === 1
                  ? '将进入这个会话的设置（只影响这一个会话）'
                  : '一次只能进一个会话'),
          ),
        ),
      )

      // ---------- 第二页 ----------
      const pageDetail = h(
        'div',
        null,
        h(Grid, { style: { marginBottom: 12 } },
          h(Btn, { onClick: () => { setPage('list'); setMsg('') } }, '← 返回'),
          h('span', { style: hint }, activeSoul ? titleOfSoul(activeSoul) : ''),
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
              h('div', null, '· 勾一个会话（或直接点会话名）进入设置；每个会话只改它自己的灵魂与记忆库。'),
              h('div', null, '· 「隐藏已归档会话」默认开启；取消勾选能看到已归档的，归档会话仍可进设置。'),
              h('div', null, '· 「绑到勾选的会话」只对"有记忆但没绑会话"的灵魂有效，绑完不会新建灵魂。'),

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '第二页 · 顶部'),
              h('div', null, '· 「停用 / 启用」：停用后本会话不再注入人格与记忆（模型看不到），但数据一条不删；随时可启用。'),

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

              h('div', { style: { fontWeight: 600, marginTop: 10 } }, '容量与遗忘曲线（条数上限 / 注入条数 / 字符预算 / n·m·p·q·base）'),
              h('div', null, '· 条数上限：记忆最多存多少条，超了会淘汰分数最低的（约定/自我不参与淘汰）。'),
              h('div', null, '· 注入条数 + 字符预算：每轮最多塞几条、多少字进提示词——调小省 token，调大记得更全。'),
              h('div', null, '· 遗忘曲线：程度 =（重要度/10 × n）×（base + 提及/10 × m + 关联/10 × p）× 衰减（q 越大忘得越慢，0.05–1 的 q；n/m/p 0–1；base 是新记忆的保底分 0–2）。改完点「保存遗忘曲线」，下一轮生效。'),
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
              h('div', { color: '#d9534f' }, '  ⚠ 「记忆库迁移」是换位置不是备份；只搬当前会话这一个库，其他库不动；旧目录改名保留。'),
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
                  h('input', { type: 'number', min: 1, max: 10, value: rule.minImportance,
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
              row('重要 n', '重要度系数（0~1）',
                h('input', { type: 'number', min: 0, max: 1, step: 0.05, value: curve.n ?? 1, style: Object.assign({}, input, { width: 90 }),
                  onChange: (e) => setCurve(Object.assign({}, curve, { n: Number(e.target.value) })) })),
              row('提及 m', '被提及次数系数（0~1）',
                h('input', { type: 'number', min: 0, max: 1, step: 0.05, value: curve.m ?? 1, style: Object.assign({}, input, { width: 90 }),
                  onChange: (e) => setCurve(Object.assign({}, curve, { m: Number(e.target.value) })) })),
              row('关联 p', '关联数系数（0~1）',
                h('input', { type: 'number', min: 0, max: 1, step: 0.05, value: curve.p ?? 1, style: Object.assign({}, input, { width: 90 }),
                  onChange: (e) => setCurve(Object.assign({}, curve, { p: Number(e.target.value) })) })),
              row('时间 q', '越大忘得越慢（0.05~1）',
                h('input', { type: 'number', min: 0.05, max: 1, step: 0.05, value: curve.q ?? 1, style: Object.assign({}, input, { width: 90 }),
                  onChange: (e) => setCurve(Object.assign({}, curve, { q: Number(e.target.value) })) })),
              row('保底 base', '新记忆保底分（0~2）',
                h('input', { type: 'number', min: 0, max: 2, step: 0.05, value: curve.base ?? 0.5, style: Object.assign({}, input, { width: 90 }),
                  onChange: (e) => setCurve(Object.assign({}, curve, { base: Number(e.target.value) })) })),
            )
          })(),
          h(Grid, null,
            h(Btn, { primary: true, disabled: busy, onClick: () => run({ action: 'limits', limits }) }, '保存容量'),
            h(Btn, { disabled: busy, onClick: () => run({ action: 'curve', curve }) }, '保存遗忘曲线'),
          ),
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
              type: 'number', min: 1, max: 10, value: newNote.importance,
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

        // ---- 4.6 记忆网络（v2.6.0 联想可视化） ----
        h(Sec, {
          title: '记忆网络',
          hint: '中心圆 = 自己（当前灵魂的人格信息）；外围自由散落的点 = 记忆（颜色 + 形状区分旧五类分类：事实 ● 蓝 / 偏好 ◆ 粉 / 事件 ■ 橙 / 约定 ⬢ 绿 / 自我 ▲ 紫）。连线 = 联想关系，由 Agent 自己判断、自己起名（不限于固定几种；连线颜色按关系种类自动分配）；从中心发散的浅灰细线是磁力线。',
        },
          h(Grid, null,
            h(Btn, { onClick: () => setShowGraph((v) => !v) }, showGraph ? '收起网络图' : '显示网络图'),
            h(Btn, { disabled: !nav.sidebarRight, onClick: () => { try { nav.sidebarRight.openTab(NAV_KIND); setMsg('已在右侧栏打开「记忆网络」') } catch (e) { setMsg('打开右侧栏失败：' + (e && e.message ? e.message : e)) } } }, '在右侧栏打开'),
            h('span', { style: hint }, '节点 ' + notes.length + ' 个 · 连线 ' + ((d.relations && d.relations.edges && d.relations.edges.length) || 0) + ' 条'),
          ),
          h(RelateEditor, {
            notes: notes,
            edges: (d.relations && d.relations.edges) || [],
            labels: (d.relations && d.relations.labels) || {},
            listId: 'soul-grow-260-rel-kinds',
            onAdd: (from, to, kind) => run({ action: 'relate.add', from, to, kind }),
            onRemove: (from, to, kind) => run({ action: 'relate.remove', from, to, kind }),
          }),
          showGraph
            ? h(MemoryGraph, {
                notes: notes,
                edges: (d.relations && d.relations.edges) || [],
                labels: (d.relations && d.relations.labels) || {},
                self: { name: ((d.souls || []).find((x) => x.id === d.activeSoulId) || {}).name || '', effective: (d.persona && d.persona.effective) || '' },
              })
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
          h('div', { style: { fontWeight: 600, fontSize: 13, margin: '16px 0 6px' } }, '记忆库迁移（只搬当前会话的这一个库）'),
          h(Grid, null,
            h('span', { style: Object.assign({ width: 64 }, hint) }, '当前库'),
            h('span', { style: { fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', color: C.dim, flex: 1, minWidth: 180 } },
              (() => {
                const lib = ((d.library && d.library.libraries) || []).find((x) => x.folderId === (activeFolder && activeFolder.id))
                return lib ? lib.root : '（未启用文件模式）'
              })()),
          ),
          h(Grid, { style: { marginTop: 6 } },
            h('span', { style: Object.assign({ width: 64 }, hint) }, '目标位置'),
            h('input', {
              value: moveTo,
              placeholder: '选一个空文件夹，作为这个会话记忆库的新位置',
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
                if (!confirm('把当前会话的记忆库搬到：\n' + to + '\n\n只搬这一个分库，总库和其他会话不动；先复制核对，成功后才切换，旧目录改名保留。继续？')) return
                setBusy(true)
                setMsg('')
                api
                  .post({ action: 'files.migrate', targetDir: to, folderId: (activeFolder && activeFolder.id) || '' })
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
            '这里只搬「' + ((activeFolder && activeFolder.name) || '当前会话') + '」这一个库：总库和其他会话的记忆库都不动。顺序是复制 → 核对条数 → 切换 → 旧目录改名。'),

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
      inject: ['slots', 'sidebarRightTabs', 'sidebarRight'],
      apply(ctx) {
        nav.sidebarRight = (ctx && ctx.sidebarRight) || null
        // 兼容：新版 DSH 若没有 slots.inject，就安静跳过设置页
        if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') {
          return
        }
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({ name: 'settings.section', id: 'soul-grow-260', order: 40, label: 'soul-grow' }, SoulGrow),
        )
        // 右侧栏「记忆网络」tab（v2.6.0 外显）：任意会话的右侧栏都能打开，引导页有入口
        try {
          if (ctx.sidebarRightTabs && typeof ctx.sidebarRightTabs.register === 'function') {
            const def = {
              id: TAB_ID,
              kind: NAV_KIND,
              title: () => '记忆网络',
              keepMounted: true,
              // 注意：guide 必须是「入口数组」，每项要有自己的 id（DSH 0.3.0 的 SidebarRightGuideEntry 契约）
              guide: [
                {
                  id: 'memory-network',
                  order: 20,
                  title: () => '记忆网络',
                  description: () => '记忆联想图：重要度、提及次数与彼此的关系',
                },
              ],
            }
            const reg = () => ctx.sidebarRightTabs.register(def)
            if (typeof ctx.effect === 'function') ctx.effect(reg)
            else reg()
            ctx.slots.inject('sidebar.right.pane.tab', () =>
              ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, MemoryNetworkTab),
            )
          }
        } catch (e) {
          try {
            console.warn('[soul-grow-260] register network tab failed', e)
          } catch {}
        }
      },
    }
  },
})
