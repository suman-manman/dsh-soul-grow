# soul-grow 2.6.1 — Architecture Notes (English)

Package `soul-grow-260`, version **2.6.1**, DSH plugin. Zero third-party dependencies; all scoring/recall/forgetting is local computation with no extra model calls. This file describes the **final 2.6.1** behaviour; the Chinese `ARCHITECTURE-2.6.md` keeps the full historical change log (2.6.0 → 2.6.1).

---

## 1. Data model (per memory)

| Field | Meaning | Notes |
|---|---|---|
| `type` | fact / preference / event / agreement / self | legacy five types; also drives node shape & colour |
| `importance` | **1–10** (default 6) | old 1–5 libraries auto-migrated ×2; `highRule.minImportance` ×2 too |
| `text`, `summary` | content | `summary` used first for prompt/graph labels |
| `createdAt` | creation time | ISO |
| `refer` | times mentioned / injected | `soul_note` duplicates & merges also +1 |
| `lastMentionAt` | last time it was recalled/mentioned | used by the forgetting curve |
| `accessCount`, `lastUsedAt` | legacy usage counters | kept in sync |
| `relates` | `[{id, kind}]` — relations **written on this memory** | max 30 entries; `kind` free non-empty text ≤30 chars |

- `relate` / relation degree is **not stored**: computed from the relation graph as the number of distinct neighbours.
- **Relations** live in one place: `note.relates`. The graph is undirected (`A──B` same as `B──A`), same kind on the same pair is de-duplicated, self references are impossible, and relations never cross libraries (only checks notes alive in the current library).
- `seriesId` is gone (2.6.0 legacy field is dropped on load). Old `.md` `seriesId:` lines are ignored.

**Storage**: JSON state (`~/.dsh/soul-grow/state.json` by default) or **files mode** (`memory/<library>/`): each memory is `notes/<id>.md` with front matter `id,type,importance,createdAt,folder,sessionId,origin,summary,relates` + body. Usage data (`accessCount/refer/lastMentionAt/lastUsedAt`) goes to the rebuildable `.index/notes.jsonl`. Deleted notes move to `.deleted/`. Persona cards in `personal/<id>/persona.{md,json}`. Logs in `logs/` (plain-text + jsonl audit). One session = one agent = one library folder.

---

## 2. Relations (agent-judged, arbitrary kinds)

- **The only source of relations is the agent** (or the user via UI): `soul_note` with `relates:[{id, kind}]`, or `soul_relate({from, to, kind, remove?})`. There is **no automatic similarity/series linking** anymore.
- `kind` is any non-empty text: whitespace collapsed, trimmed, max 30 chars. The old names (similar/series/causal/inclusion/systemic) are allowed but are ordinary names with legacy colours.
- Validation: non-existent / self targets ignored; per-memory cap 30 (outgoing); adding the same `(id, kind)` is idempotent; `remove` deletes matching relations stored on either endpoint (graph is undirected).
- `buildRelations(notes)` → `{ adj: Map<id, Map<neighbour, true>>, edges:[{source,target,kind,weight:1}], kinds:[kinds present] }`.

---

## 3. Forgetting curve

```
imp01    = importance / 10
refer01  = min(refer, referCap) / referCap            (referCap default 10)
relate01 = min(relate, relateCap) / relateCap         (relateCap default 10)
idle     = max(0.25, days since lastMentionAt || lastUsedAt || createdAt)
decay    = exp(-idle / (q * (3 + 7 * imp01)))
degree   = (imp01 * n) * (base + refer01 * m + relate01 * p) * decay
score    = degree * (memory.bias[type] / 2)           (bias 0 → not recalled/injected)
```

Default coefficients: `n = m = p = q = 1`, `base = 0.5`, `referCap = relateCap = 10`. The old `retentionK` ("decay" slider) and `similarMin` / `seriesWindowMs` are removed.

**Recall / injection pipeline (`compose`)**
1. `pickNotes()`: alive notes with `score > 0.01`, sorted by score desc; limited by `injectCount` (default 7) and `injectChars` (default 900).
2. `pickLinked()`: after the seeds, adds up to **3** direct relation neighbours of the seeds that are not already picked (scored > 0.01, within the character budget); each is shown with "linked via ‹seed›'s relation ‹kind›".
3. `chainLines()`: lists up to 10 relation edges touching the injected memories (first edges among injected notes, then edges to non-injected notes).
4. `reinforce(picked)`: `accessCount+1`, `refer+1`, `lastUsedAt=lastMentionAt=now`, once per continuous conversation segment per soul — `lastReinforceAt` with a 10-minute debounce (repeated prompt assemblies inside one turn no longer inflate counters).
5. `trim()`: when **alive** notes exceed `maxNotes`, evict the lowest `score` (agreements & self are exempt; trash entries do not count and are not in the pool). In files mode eviction moves the `.md` to `.deleted/`.

**Time sense (`lastSeenAt` per soul)**
- Conversations are split into segments: a gap ≥30 min starts a new segment; the gap measured at that moment is stored (`lastGapMs`, `lastGapFrom`) and shown on **every** prompt of the same segment, so the reminder is not lost when the prompt is rebuilt during the turn.
- <30 min → "just now (same conversation)"; 30 min–6 h → "…ago, continue naturally"; ≥6 h → "…ago — long time no see, notice the gap naturally".
- Every memory is injected with tags: written-on date · last mentioned (today / N days ago) · mentions · importance/10 · type.

**Prompt pieces** (`memoryInstruction`): record rules & bias summary, variable-thinking guidance (time / object / content comparisons), and associative-thinking guidance (cause / change / similarity / contradiction-or-gap along relation lines). `soul_recall` can be called without arguments (default recall incl. linked neighbours) or with `keyword` (text search) / `memoryId` (a memory plus its relation neighbourhood with relation names).

---

## 4. Tools & settings API

Tools: `soul_note({note,type?,importance?,relates?})`, `soul_relate({from,to,kind,remove?})`, `soul_recall({keyword?,memoryId?})`, `soul_evolve(...)`.

Settings actions (`POST /soul-grow/api/action`): add/update/delete/restore/clear notes; `relate.add` / `relate.remove` (`from,to,kind`, optional `sessionId` to target a session's soul — temporarily switches soul for the snapshot, restores before persisting); `curve` (`n,m,p,q,base` clamped: n/m/p ∈[0,1], q∈[0.05,1], base∈[0,2]); `limits`, `eagerness`, `bias`, `persona`, `selfEdit`, file-mode & backup actions, etc.
Graph endpoint: `GET /soul-grow/api/graph?sessionId=` → `{ok, soulId, soulName, alive, notes:[{id,type,summary,text,importance,refer,lastMentionAt,relates,relate,degree,score}], edges, kinds, labels, curve}` (falls back to the active soul; restores `activeSoulId` in `finally`).

---

## 5. Client UI

- Settings page (`settings.section`, label **soul-grow**) + right-sidebar tab "memory network" (`sidebar.right.pane.tab` keyed slot + guide entry).
- **Memory graph** (`MemoryGraph`): deterministic force-directed **disc** layout: polar initial scatter, pairwise repulsion, relation springs, central spring pull (G=0.04), soft circular boundary `[Rmin=56, Rmax]`; 380 iterations; seeded RNG from ids/edges/size. Canvas 720×560 inline / 720×600 sidebar.
- Node style: shape + colour by type — fact ● `#3b82f6`, preference ◆ `#ec4899`, event ■ `#f59e0b`, agreement ⬢ `#22c55e`, self ▲ `#a855f7`; radius `5 + min(10,importance)*0.62 + min(6,relate)*0.62`.
- Relations: coloured by kind — legacy names keep old colours (similar blue, series yellow dashed, causal red, inclusion green, systemic purple), other names take a stable palette colour hashed from the name; legend is dynamic (kind × count).
- Magnetic field lines (centre → each node): opacity slider above the graph (0–100%, default 30%, stored in `localStorage` key `soul-grow-260-mag-opacity`); non-neighbour lines dim to 25% of that.
- Labels: own layer drawn above all nodes, extending horizontally **outward** from the node (right-side nodes left-aligned, left-side nodes right-aligned) so nothing is hidden behind dots; dense mode (>12 notes) labels only top-5 / selected neighbourhood.
- **Manual link editor** (`RelateEditor`, shared by settings page & sidebar): two selects (start/target memory), free-text relation name with datalist suggestions, Link button; list of current relations with colour dot, "source —[kind]→ target" and Unlink buttons; error/success messages.
- Forgetting-curve inputs (n/m/p/q/base) and "Save forgetting curve" button in the settings page; mood/self-edit/memory-library panels etc. unchanged from 2.4.

---

## 6. Compatibility & tests

- `engines.dsh = ">=0.3.0-rc.4 <0.5.0-0"`, node ≥18. Verified on DSH 0.3.0-rc.4 and 0.4.0-rc.2 (real web-profile boot in isolation: plugin loads; `/soul-grow/api` state/action/graph OK; client module served).
- Self-test: `node selftest.mjs` → **281 passed / 0 failed** (isolated `DSH_HOME` under the plugin folder `.selftest`, never touches real data).
- Known legacy-data note: in very old real libraries `refer` / `accessCount` may be inflated by the pre-2.6.1 per-prompt-assembly counting bug; scoring caps them at `referCap`, but the raw counters are not rewritten automatically.
