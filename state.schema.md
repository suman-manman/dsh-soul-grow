# dsh-soul-grow v2 状态结构

```jsonc
{
  "version": 2,
  "createdAt": "ISO",
  "updatedAt": "ISO",

  "scope": "global | selected",       // 人格在哪些会话生效
  "sessions": ["session-id", "..."],

  "persona": {
    "seed": "",                      // 主人写的基础引导（空 = 内置）
    "current": "",                   // 当前生效文本（被自改过才有值）
    "userRules": "",                 // 主人补充的准则：智能体永远不能改
    "selfEdit": {                    // 每个目标独立授权：off | propose | auto
      "persona": "off",
      "bias": "off",
      "eagerness": "off"
    },
    "proposal": null,                // { target, value, reason, at } 待主人审
    "history": [                     // 最近 20 条，可逐条回滚
      { "at": "ISO", "target": "persona|bias|eagerness", "from": "...", "to": "...", "reason": "..." }
    ]
  },

  "memory": {
    "eagerness": "every | high | middle | low",   // 记多勤
    "bias": {                        // 记忆偏向 0–3：写入与召回双端生效
      "fact": 2, "preference": 3, "event": 1, "agreement": 2, "self": 1
    },
    "notes": [
      {
        "id": "n1",
        "type": "fact | preference | event | agreement | self",
        "text": "一句话",
        "importance": 3,             // 1–5，写入时由模型判断
        "createdAt": "ISO",
        "lastUsedAt": null,          // 上次被注入的时间（遗忘曲线起点）
        "accessCount": 0,            // 被注入次数 → 强度
        "sessionId": "来源会话"
      }
    ]
  },

  "limits": {
    "maxNotes": 40,                  // 1–200
    "injectCount": 7,                // 每次注入的条数上限（工作记忆容量）
    "injectChars": 900               // 注入文本的字符预算
  }
}
```

## 记忆的「生物式」规则（确定性，无额外模型调用）

| 规则 | 公式 / 做法 |
|---|---|
| 保持度 | `R = e^(-距上次使用天数 / (3 + importance×4))`：越重要忘得越慢 |
| 强度 | `S = 1 + 0.3 × min(accessCount, 10)`：被召回越多越牢 |
| 检索分 | `score = R × S × (bias[type] / 2)` |
| 注入 | 按 score 取前 `injectCount` 条，累计不超过 `injectChars` |
| 巩固 | 被注入即 `accessCount++`、`lastUsedAt = now` |
| 相似合并 | 同类型且字符二元组 Jaccard > 0.65 → 合并（保留更长文本、取较高重要度） |
| 淘汰 | 超过 `maxNotes` 时丢掉 score 最低的一条 |

`bias[type] = 0` 表示该类不主动写入、不参与召回（手动添加的仍保留）。

## 自治权

- 每个目标（人格 / 记忆偏向 / 积极度）独立三档：`off`、`propose`、`auto`
- `propose`：写入 `persona.proposal`，主人在设置页接受或拒绝
- `auto`：直接改，同时压入 `history`（保留 20 条，可回滚）
- **硬边界**：`userRules`、`limits.maxNotes`、`scope` 智能体不可改

## 从 v1 迁移

启动时自动迁移旧文件：`notes[].kind`（user/relationship/self）→ `type`；
`policy.eagerness`（conservative/balanced/eager）→ `low/middle/high`；
`policy.kinds` → `bias` 的 0 或原值；`policy.rule` → `persona.userRules`；`maxNotes` → `limits.maxNotes`。
