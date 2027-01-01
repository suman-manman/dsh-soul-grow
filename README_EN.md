# soul-grow

A persona & memory plugin for DSH: the agent **slowly remembers you**. Its persona starts from a one-line seed and grows preferences, agreements and a sense of self out of the things remembered while you spend time together. Memories fade or strengthen over time and link into an associative network.

## What this plugin does

- **Persona**: a "base seed" as the starting point, plus eight personality sliders and a manual definition; the persona can modify itself over time (off / propose / auto).
- **Memory**: after each turn the agent itself decides what is worth remembering (fact / preference / event / agreement / self), rated 1–10 importance. You can also add, edit and delete memories by hand.
- **Forgetting curve**: every memory gets a "degree" score from importance × times mentioned × related count × time since last mention. It decides which memories are recalled first each turn and which are evicted first when the library is full.
- **Associative relation network**: relations between memories are judged and named by the agent itself (cause, leads-to, likes, contradicts… no fixed set of kinds); you can also draw or remove relations manually.
- **Memory network graph**: a disc-shaped graph with "self" in the centre, shown in the settings page or the right sidebar; click a node for details.
- **Memory injection & thinking**: each turn the most relevant memories are injected, together with relation neighbours, a "memory chain" list, a sense of time (now / time since last talk) and per-memory variable tags, so the agent can compare variables, follow relations and then answer, echo or ask.
- **Readable, portable data**: one memory = one `.md` file; JSON / files storage backends can be switched; backups, migration and persona-pack export included.

## Installation

Works with DSH `0.3.0-rc.4` through `0.4.0-rc.2` (both tested; declared in `engines.dsh`). No third-party dependencies, no npm packages need to be installed.

**Option 1 — install from the package (recommended)**

1. Copy `soul-grow-en-v2.6.1.tgz` to your machine (or use the copy on the USB drive).
2. Open DSH → Plugins page → Add plugin → choose the `.tgz` file → Install → Enable.
3. Fully quit DSH and start it again.

**Option 2 — install from a folder**

1. Unzip `soul-grow-en-v2.6.1.zip` and put the `soul-grow-260` folder somewhere permanent (e.g. `D:\plugins\soul-grow-260`, not a temp folder).
2. DSH → Plugins page → Add plugin → Directory → select that folder → Install → Enable.
3. Fully quit DSH and start it again.

**Option 3 — DSH command (when the folder already exists locally)**

```bash
dsh plugin --profile desktop add link:D:/plugins/soul-grow-260
```

Then make sure it is enabled on the Plugins page and restart DSH.

When installed, **Settings → soul-grow** appears (package / entry id is `soul-grow-260`, the page is labelled `soul-grow`).

## Usage

### First run

1. Settings → soul-grow: pick a session on page 1 (one session = one agent = one independent memory library), then open its settings.
2. Under "Base memory" write a one-line seed (default is a neutral assistant; make it any character you like). For tone, adjust the eight sliders under "Base personality" or write a manual definition.
3. Under "Memory tuning" pick eagerness:
   - `high` (default): only clearly durable things are remembered, and only above the threshold (default importance ≥4); threshold, types and per-turn limit are adjustable.
   - `max`: judged every turn, more eager to remember.
   - `low`: only when you explicitly say "remember this".
   Next to it: memory bias (preference 3 = highest priority, 0 = neither remembered nor recalled) and capacity (max notes / injected count / character budget).
4. Just chat normally — no manual action needed; the agent decides what to remember, how important it is, and names/link relations between memories.

### Memories and the forgetting curve

- Settings → "Memory library": search, edit, delete, restore from trash, add memories by hand; switch to file mode (one `.md` per memory) or back to JSON mode.
- Settings → "Memory tuning" → **Forgetting curve**: five coefficients; save with "Save forgetting curve", effective next turn:

| Coefficient | Meaning | Default |
|---|---|---|
| Importance n | overall importance factor (0–1) | 1 |
| Mention m | mention-count factor (0–1) | 1 |
| Relation p | relation-count factor (0–1) | 1 |
| Time q | larger = forgets more slowly (0.05–1) | 1 |
| Base base | floor score for new memories (0–2) | 0.5 |

Formula: `degree = (importance/10 × n) × (base + mentions/10 × m + relations/10 × p) × exp(-days since last mention / (q × (3 + 7 × importance/10)))`

### Memory network graph

- **Open**: Settings → soul-grow → "Memory network" → "Show graph"; or "Open in right sidebar" to view the full-height "Memory network" tab in a session's right sidebar (refresh / zoom in / zoom out / reset).
- **Reading the graph**:
  - Centre circle = "self" (the current agent's persona name);
  - Memory dots use **colour + shape** for the five types: fact ● blue, preference ◆ pink, event ■ orange, agreement ⬢ green, self ▲ purple; bigger dot = higher importance / more relations;
  - Lines = associative relations (colours assigned automatically by relation name; the legend lists how many of each kind exist); pale thin lines radiating from the centre = magnetic field lines;
  - Click any node to highlight its relations and show details (text, importance, degree, mentions, relations); click the centre "self" to read the persona text;
  - The "Magnetic line opacity" slider above the graph adjusts the opacity of the pale thin lines (0 = hidden) and remembers the value.
- **Who defines relations**: the agent marks them in `relates` when writing memories, or calls `soul_relate` to link/unlink at any time. You can do it yourself in "Manual link / unlink" on the settings page or the right-sidebar graph: pick start memory → type a relation name (anything you like, e.g. likes / leads-to / inspires) → pick target memory → "Link"; every relation listed below has an "Unlink" button. Relations only connect distinct live memories in the current library; one memory can hold up to 30 relations.
- **Active recall by the agent**: the agent can call `soul_recall` (default includes relation neighbours; pass `keyword` to search by keyword, or `memoryId` to see one memory's relation neighbourhood).

### Where the data lives (structure diagram)

`DSH_HOME` defaults to `C:\Users\<you>\.dsh` (or whatever `DSH_HOME` is set to).

```
<DSH_HOME>\soul-grow\
├─ state.json ·············· config & structure (persona, rules, capacity, curve; no memory text in files mode)
├─ logs\
│  ├─ 纯文本-YYYY-MM.log ··· human-readable log (Chinese filename), open in Notepad
│  └─ audit-YYYY-MM.jsonl ·· machine audit trail
└─ memory\ ················· memory library root (files mode)
   └─ <library name>\ ······ one session = one library, named after the session
      ├─ notes\ ············ memory text (one .md per memory)
      ├─ .deleted\ ········· trash
      ├─ .index\notes.jsonl  rebuildable index
      └─ personal\<agent id>\
         ├─ persona.md ····· human-readable persona card
         └─ persona.json ··· machine-readable, persona-only import
```

- Backup / moving: Settings → "Storage & backup" has full backup, memory-library migration, persona-pack export/import; optional config mirror (only `state.json`).
- Uninstalling the plugin does not delete data; it stays in the folder above — copy it to take everything with you.

## Effects

What you will notice once installed:

- **Every turn**: in the background the agent updates memories (records new ones, merges duplicates, links existing ones) without interrupting the chat and without extra model calls; only a small number of high-scoring memories are injected each turn to save context.
- **Memories fade and strengthen**: memories not mentioned for a long time sink in the ranking (slower for high-importance ones); memories used often, with more relations, or just mentioned today are recalled more easily. When the library is full the lowest-degree memories are evicted first (agreements and self are exempt).
- **Thinking with memory chains**: injected memories are not isolated — there are relation neighbours found along the chain, a "memory chain" relation list, and per-memory tags (written on / last mentioned / mentions / importance / type); the agent compares time, objects and content for changes and contradictions before answering, echoing or asking.
- **Sense of time**: the agent knows the current time and how long since the last conversation — after a long gap it naturally notices the gap (a "long time no see" greeting or concern) instead of pretending you were just chatting.
- **Memory network graph**: "self" in the centre linked by magnetic lines to a constellation of memory dots; related memories pulled together into clusters; five memory types distinguishable by colour and shape at a glance, relation lines coloured automatically by relation name; hover a node for full text & type, click for importance, degree and relation count.
- **A persona that grows**: it starts as the one-line seed you wrote; the more time you spend together, the more it carries your preferences, agreements and shared events — and its tone and judgement change with them.
