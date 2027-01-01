# soul-grow 2.6.0 记忆架构（基础）· 实现说明

> 来源：`D:\文档\记忆架构.docx`（联想模型 + 遗忘曲线模型 + 记忆网络可视化）
> 状态：**独立实验版**，目录 `D:\plugins\soul-grow-260`，包名 `soul-grow-260`，版本 `2.6.0`。
> 未安装进 profile、未发布 npm / GitHub；原插件 `D:\plugins\soul-grow`（2.4.2）未被改动。
> 全部本地计算，零第三方依赖，不额外调用模型。

---

## 一、数据模型（每条记忆新增字段）

| 字段 | 含义 | 来源 |
|---|---|---|
| `importance` | 重要度 **1–10**（旧版 1–5 自动 ×2） | 记忆设置 high 门槛 + Agent 调 `soul_note` 赋值 |
| `refer` | 形成后被「提及/采用」的次数（≥0） | 被注入提示词、重复写入、相似合并时 +1；旧数据从 `accessCount` 迁入 |
| `lastMentionAt` | 最近一次被提及的时间（ISO） | 同上的时机刷新；旧数据回退 `lastUsedAt` |
| `seriesId` | 所属「系列」编号（`S-<会话短id>-<毫秒时间戳>`），无会话为 `null` | 同一会话里距上一条 ≤10 分钟则沿用同一 seriesId，否则新开一组 |
| `relates` | 显式关联 `[{id, kind}]`（最多 30 条） | `soul_note` 的 `relates` 参数（或直接编辑 .md 的 `relates:` 行） |

- `relate`（关联记忆数）不入库，由联想图实时算出（去重后的邻居数）。
- 文件后端：`.md` front matter 新增 `seriesId:`、`relates:`（JSON 一行）；`refer / lastMentionAt / accessCount / lastUsedAt` 只写 `.index/notes.jsonl`（与旧版使用数据一样）。
- 旧数据迁移：`state.importanceVersion` 缺失视为旧库 → 全部记忆重要度 ×2、`highRule.minImportance` ×2，写入 `importanceVersion: 10`；
  JSON 模式在 `migrate()` 里做；文件模式在 `hydrateFromFiles()` 之后把真正的 `.md` 记忆 ×2 并 `persist(true)` 写回。
  迁移幂等（重启不二次翻倍）。

---

## 二、联想模型（同一个记忆文件夹内，互不跨库）

| 类型 | kind | 怎么产生 | 边权重 |
|---|---|---|---|
| 类似记忆 | `similar` | 正文去空白/标点后的**二字组 Jaccard 相似度 ≥ `similarMin`（默认 0.3）**，自动 | 相似度（0–1） |
| 系列记忆 | `series` | 同一会话里 10 分钟（`seriesWindowMs`）内形成的多条记忆共用 `seriesId`，自动 | 1 |
| 关联记忆 | `causal` 因果 / `inclusion` 包含 / `systemic` 系统（也允许显式 `similar`） | Agent 调 `soul_note` 时带 `relates:[{id,kind}]`；只收本库里存在、非自己的记忆；不存在的 id 被忽略 | 1 |

- 关系按无向边处理；同一对记忆可以有多种边（如既 similar 又 causal）。
- `relate`(某条记忆的关联数) = 与它有边的不同邻居数；`relationDegree` 用于归一化时封顶 `relateCap`(10)。
- 说明：因果/包含/系统的语义判断不在本地公式里做——必须由写记忆的 Agent（或人）标出；纯本地只能自动算「类似」和「系列」。

---

## 三、遗忘曲线（文档公式的数值化）

文档：`记忆程度 = (important*n) * (refer*m + relate*p) / (time*q)`，n/m/p/q ∈ 0–1。

实现（为了除零、量纲、新记忆死锁三个问题做了必要修正）：

```
imp01    = importance / 10                       // 1–10 → 0.1–1.0
refer01  = min(refer, referCap) / referCap       // referCap 默认 10
relate01 = min(relate, relateCap) / relateCap     // relateCap 默认 10
idle     = max(0.25, 距上次被提及的天数)          // 下限 0.25 天（6 小时）
decay    = exp(-idle / (q * (3 + 7 * imp01)))     // 沿用原版指数遗忘，重要度越高衰减越慢
degree   = (imp01 * n) * (base + refer01*m + relate01*p) * decay
score    = degree * (memory.bias[type] / 2)       // 类型偏向仍生效（0 → 不提）
```

- **保底项 `base`（默认 0.5）**：新记忆 refer=relate=0 时仍 >0 分，能被召回；否则 0 分 → 永远召不回 → 也永远不会被提及（死锁）。
- **time 用「距上次被提及」而非总年龄**：被注入/合并/重复写入都会刷新 `lastMentionAt`，老记忆能「回春」；纯按 createdAt 会全部归零。
- **归一化/封顶**：important 已经 /10；refer、relate 各除以封顶（默认 10）避免大数压倒；idle 下限 0.25 避免除零。
- 与原版区别：去掉旧 `retention()`（指数 + `retentionK`）和 `strength = 1+0.3*access`；`limits.retentionK` 仍保留在状态里但不再参与打分。
- 系数可调：设置 API `POST /soul-grow/api/action {action:'curve', curve:{n,m,p,q,base,referCap,relateCap,similarMin,seriesWindowMs}}`，越界自动夹回（n/m/p∈[0,1]、q∈[0.05,1]、base∈[0,2]…）。快照 `memory.curve` 可见当前值。

### 召回 / 淘汰

- `pickNotes()`：alive 记忆按 `score` 降序，>0.01 分才要；仍受 `injectCount`(7) 与 `injectChars`(900) 限制。
- 被选中的记忆 `reinforce()`：`accessCount+1`、`refer+1`、`lastUsedAt=lastMentionAt=now`。
- `trim()`：超过 `maxNotes` 时按 `score` 最低淘汰（agreement/self 仍豁免；文件模式进回收站）。
- 快照里每条记忆带 `score`(含偏向)、`degree`(不含偏向)、`relate`。

---

## 四、界面（client.js）

- 重要度输入框：min 1 / max 10；新记忆默认 6；high 默认门槛 4（旧 2/5 等价）。
- 新增设置页「**记忆网络**」区块（记忆库与存储与备份之间）：
  - 按钮「显示网络图 / 收起网络图」；
  - 纯 JS 静态力导向布局（220 次迭代）+ SVG，无动画、无依赖；
  - 节点颜色=记忆类型（事实蓝 / 偏好粉 / 事件橙 / 约定绿 / 自我紫），圆圈半径随重要度与关联数增大；
  - 连线颜色=关系：类似蓝（越粗越像）、系列黄虚线、因果红、包含绿、系统紫（细虚线）；
  - 点任一节点显示：编号、类型、正文、重要度/10、程度分、提及次数、关联数、seriesId。
- 快照新增：`relations: { edges:[{source,target,kind,weight}], kinds:[...], labels:{...} }`；记忆字段 `refer/lastMentionAt/seriesId/relates/relate/degree/score`。
- API rank 接口每条附带 `refer/relate/degree/seriesId/lastMentionAt`。

---

## 五、工具与提示词

- `soul_note`：`importance` 描述改为 1–10（默认 6）；新增可选参数 `relates:[{id,kind}]`（kind 枚举 similar/series/causal/inclusion/systemic；必需 id、kind）。
- 系统提示「要记时……」一行改为说明 importance 1–10 与 relates 用法。
- `highRule` 系列动作（设置/校验）阈值范围改为 1–10，默认 4。

---

## 六、自测

`node selftest.mjs` → **229 通过 / 0 失败**（旧 193 项全部保留并通过 + 新增 36 项）：
新测试覆盖：默认曲线/门槛、重要度 1–10 夹取、新记忆字段与保底分、注入刷新 refer、重要度/refer/时间对分数的影响、类似/系列/因果关联、无效 relates 忽略、curve 越界夹取、JSON 模式旧库迁移与幂等、文件模式新字段持久化与读回、文件模式旧库迁移（md/索引 ×2 写回，重启不翻倍）。
测试目录 `.selftest` 在插件目录内，DSH_HOME 指向它，不碰真实数据。

---

## 七、已知边界 / 后续可做

1. 因果/包含/系统关系需要 Agent 在写记忆时主动带 `relates`；目前没有设置页手动画线的 UI。
2. 系列归组用「同一会话 + 10 分钟窗口」近似「某一次事件/对话」；跨 10 分钟或换会话会新开组。
3. `refer` 的计数口径 = 被注入 + 重复写入 + 相似合并；不是对对话文本做逐字「提及」检测。
4. 网络图是静态布局（每次打开重新按确定性规则布局），不支持拖拽/缩放/搜索高亮。
5. 记忆网络只在设置页该会话的当前库里显示；跨库不连线。
6. 曲线系数只能通过 API/脚本调整，设置页暂未放滑杆。
7. 默认系数（n=m=p=q=1、base=0.5、封顶 10、similarMin 0.3、窗口 10 分钟）只是合理起点，建议拿真实记忆库试跑后再调。

---

## 八、外显：右侧栏「记忆网络」面板（2026-12-20 追加）

- 新增右侧栏 tab 类型：定义 id `soul-grow-260-network`、kind `soul-grow-network`（标题「记忆网络」），并向右侧栏引导页贡献一张入口卡片（guide，order 20）。
- 正文通过 keyed slot `sidebar.right.pane.tab`（key `soul-grow-260-network`）注册；面板按当前会话的 `sessionId`（标准 prop）取对应灵魂的数据。
- Host 新接口：`GET /soul-grow/api/graph?sessionId=<id>` → `{ ok, soulId, soulName, alive, notes:[{id,type,summary,text,importance,refer,lastMentionAt,seriesId,relates,relate,degree,score}], edges, kinds, labels, curve }`；找不到该会话的灵魂时回退到当前激活灵魂；计算期间临时切换 activeSoulId 并在 finally 里还原，不落盘。
- 面板功能：刷新、放大/缩小/还原（viewBox 缩放）、每 6 秒自动刷新（页面隐藏时跳过）；点节点高亮它的直接关系并淡化无关节点/连线，底部显示该记忆的重要度、程度、提及次数、关联数、系列与正文。
- 设置页「记忆网络」区块也加了「在右侧栏打开」按钮（`ctx.sidebarRight.openTab('soul-grow-network')`），并同步获得点选高亮/淡化。
- client 插件 inject 增加 `sidebarRightTabs`、`sidebarRight`（DSH 0.3.0 的右侧栏服务名，见 `dsh-client-ui-sidebar-right/src/client/index.ts`）。
- 自测：236 通过 / 0 失败（+7 条 graph 接口测试）；另用 mock window+React+ctx 验证过 apply() 的注册（设置页 + 右侧栏 tab + 引导入口）。

---

## 九、关系改为「Agent 自主判断 + 自己连线」（2026-12-20 更新）

- 关系的唯一来源：**Agent 自己判断、自己命名、自己连线**；程序不再按内容相似（Jaccard）或同会话时间窗自动生成「类似 / 系列」边（旧字段 similarMin / seriesWindowMs 仅为兼容保留，已不参与计算）。
- `soul_note` 的 `relates: [{id, kind}]`：`kind` 由枚举白名单改为**任意非空文本**（最长 30 字，空白折叠），不再限定五种；旧名字 similar / series / causal / inclusion / systemic 仍可用，但只是普通取值。
- 新增工具 `soul_relate({ from, to, kind, remove? })`：给两条已有记忆连线（`remove: true` 取消）；只作用于当前库里还活着的记忆，from ≠ to，重复添加同一关系幂等，单条记忆最多 30 条关系。
- 清理/校验：`cleanRelates` 只要求 id/kind 非空、去重、≤30 条；不合法（空、指向不存在/自己）忽略；关系仍只在不同记忆之间（无自环），不跨库。
- 快照 `relations.kinds` 与 `/soul-grow/api/graph` 的 `kinds`：改为「本图实际出现的关系名列表」（不再固定五种）。
- 可视化：图例动态列出当前出现的关系名 × 条数并带色点；连线颜色：旧五个已知名保留原色（similar 蓝 / series 黄虚线 / causal 红 / inclusion 绿 / systemic 紫），其它自定关系名按名字哈希从调色板稳定取色；除 series 外都是实线。
- 遗忘曲线里的 relate（关联数）仍按「不同邻居数」统计，只由 Agent 标出的关系决定。
- 自测：248 通过 / 0 失败（更新了旧自动关系断言，新增 16 项：无自动边、自定关系名、kinds 反映自定义、soul_relate 连线/幂等/自环拒绝/空名拒绝/不存在目标拒绝/remove 取消等）。

---

## 十、用户主动连线（2026-12-20 追加）

- 界面上也能自己连线：设置页「记忆网络」区块与右侧栏「记忆网络」面板里都有「手动连线 / 解除」区：
  - 选起点记忆、选目标记忆、输入关系名（自己起，任意文字；带已有关系名下拉建议 + 旧五个参考名）、点「连线」；
  - 下方列出当前关系线（色点 + 起点 —[关系名]→ 终点），每条有「解除」按钮；
  - 失败会显示原因（空关系名 / 不能连自己 / 记忆不存在 / 太多 / 找不到）。
- Host 设置 API 新增动作：
  - `POST /soul-grow/api/action { action:'relate.add', from, to, kind, sessionId? }` → 校验同 soul_relate，存到 from 那条记忆的 relates；返回快照 + `relateResult`；
  - `POST /soul-grow/api/action { action:'relate.remove', from, to, kind, sessionId? }` → 图不分方向，两端 relates 里同 kind 的都移除；返回快照 + `relateResult`；
  - 带 `sessionId`（右侧栏面板用）时临时切到该会话对应的灵魂再操作， finally 还原 activeSoulId（与 /graph 接口同样做法），不会改到别的库。
- 用户连线与 Agent 连线共用同一份数据（note.relates）和同一套渲染；权限上不限制谁建的关系，用户可解除 Agent 连的、Agent 也可继续补充。
- 自测：257 通过 / 0 失败（新增 9 项：relate.add/remove 成功、快照出现、自环拒绝、空名拒绝、不存在起点拒绝、重复解除 not-found、反向解除等）。

---

## 十一、清理失效功能 + 整体优化（2026-12-20 第二轮）

对照当前实现逐项核查「写了但已经不起作用」的选项/字段，全部清掉：

| 已删除 | 原因 |
|---|---|
| `limits.retentionK`（设置页「衰减调节」0.5–3 输入框 + `limits` 动作里的处理 + `normalizeSoul` 默认） | 换成遗忘曲线后打分只用 `curve.q`，retentionK 已不参与任何计算——滑杆是假的 |
| `curve.similarMin` / `curve.seriesWindowMs`（DEFAULT_CURVE / normalizeCurve / curve 动作） | 类似/系列自动连边早已取消，这两个参数不再被读 |
| `seriesId` / `seriesFor()`（每条记忆的自动系列归组：字段生成、noteHash、快照/排行/graph 输出、.md 的 seriesId 行、详情里的「系列」） | 「系列」现在只是 Agent 可自选的关系名；自动按会话时间窗归组已移除，再生成 seriesId 是无效元数据。旧数据里的该字段在加载时丢弃，旧 .md 里的 `seriesId:` 行被解析时忽略（兼容） |
| `RELATION_KINDS` 常量 | 关系名已开放，不再有种类白名单 |
| 客户端关系名建议里的「系列 / 类似」 | 避免和旧概念混淆（仍可手动输入任意名，包括这两个） |

**优化（顺手做的）**：

- 设置页「记忆调节」的容量区：把假的「衰减调节」换成**真实可用的遗忘曲线系数** 5 个输入框（重要 n / 提及 m / 关联 p / 时间 q / 保底 base）+ 「保存遗忘曲线」按钮（走既有 `curve` 动作，服务端会夹到合法范围）；新状态 `curve` 随快照同步。
- 相关说明文字同步更新（容量与遗忘曲线）。
- 文件后端：新写的 .md 不再写无用的 `seriesId:` 行（旧文件读取仍兼容）。
- 自测：**259 通过 / 0 失败**（更新旧断言；新增：curve 不含废弃字段、limits 默认不含 retentionK、不再生成 seriesId、文件模式 .md 不再写 seriesId）。

---

## 十二、缺陷排查与修复（2027-01-01）

逐项复查 2.6.0 全部源码（index.js / memory-files.js / store.js / client.js）并对新功能做专项测试后修掉：

1. **带 sessionId 的用户连线会改写持久化的 activeSoulId**：右侧栏面板对着某个会话连线时，`relate.add/relate.remove` 临时切到目标灵魂并 `persist(true)`，把磁盘上的 `activeSoulId` 写成了目标灵魂。现在先算好快照、还原 `activeSoulId` 再 `persist`。
2. **纯文本审计日志把关系名误标成存储模式**：`summarize()` 原先对任意 `detail.kind` 都输出「切回 JSON 模式」，于是关系名「一对」被写成存储模式切换。现在只在 kind 为 files/json 时走该分支，并补了 `note.relate / relate.add / relate.remove / curve` 的中文动词；relate 动作不再多写一行空概览。
3. **容量淘汰把回收站条目算进 maxNotes**：`trim()` 的 `state.memory.notes.length` 包含已软删除条目，删除几条后新增记忆会误触发淘汰、甚至淘汰正常记忆。改为只统计活着的记忆，淘汰池也排除 `deletedAt` 条目。
4. **时间感提醒只出现一次**：改成「对话分段」——间隔 ≥30 分钟才算新的一段；本段开始算出的间隔写入 `lastGapMs/lastGapFrom`，**整段对话期间每步组装提示词都保留**；<30 分钟显示「刚刚」；≥6 小时才用「久别重逢/这段空白」的措辞，30 分钟~6 小时用「自然地接着之前的话头」。
5. **提及次数虚增（历史数据）**：旧逻辑每组装一次提示词就 +1（一次回答内多次步骤也加），真实库里旧记忆 refer 已上千。代码改为同一段对话（10 分钟内）只计一次；但旧数据里的虚高数字**没有自动改写**（要清洗需主人确认）。

自测：**281 通过 / 0 失败**（新增 7 项回归：回收站不占容量、2 小时措辞、重逢提醒整段保留、sessionId 连线不改持久化 activeSoulId、纯文本日志正确、文件模式用户连线往返、反向解除不复活）。
