# dsh-soul-grow

> A persona plugin for DeepSeek Harness that **remembers you over time**.
> The persona starts from one short seed and grows from the things you both remember.
> Scoring, recall and forgetting are local formulas — no extra model calls.

- Zero third-party dependencies (Node built-ins only)
- One memory = one `.md` file: readable, editable, portable
- The index is a rebuildable cache — lose it and nothing is lost
- JSON or file backend, switchable both ways at any time

---

## Install

### Option 1: npm / pnpm

```bash
pnpm add dsh-soul-grow
```

Enable `dsh-soul-grow` in the DSH plugin page, then **fully quit and restart DSH** (server code loads at startup).

### Option 2: directory install (development / self-host)

1. Put the plugin folder somewhere stable, e.g. `D:\plugins\soul-grow`;
2. DSH → Plugins → Add plugin → Directory → pick that folder → Install → Enable;
3. Restart DSH.

### Option 3: package install

DSH → Plugins → Add plugin → select the `.tgz`.

You know it loaded when a two-page `soul-grow` section appears under Settings.

## First run, three steps

1. **Write a seed** under *Basic memory* on page 2, e.g. "You are a concise assistant: conclusion first, then details."
2. **(Recommended) switch to file mode**: Memory library → *Switch to file mode*. Each memory becomes a readable `.md` file.
3. **Just chat**. It picks what is worth remembering according to your eagerness and bias settings. Memories fade over time, strengthen when recalled, and similar ones merge automatically.

The default persona is a neutral assistant. Replace the seed to make it anything you like.

## Supported environment

| Item | Requirement |
|---|---|
| DSH | 0.2.2 series verified; 0.1.x unsupported (different plugin loading) |
| Node | ≥ 18 (ESM + optional chaining) |
| OS | Windows native; macOS / Linux work, but the folder picker only exists on Windows — type paths manually elsewhere |

## Where the data lives

`DSH_HOME` defaults to `%USERPROFILE%\.dsh` (`~/.dsh` on macOS/Linux).

```
<DSH_HOME>/soul-grow/
├─ state.json ·············· config & structure (no memory text)
├─ logs/
│  ├─ 纯文本-YYYY-MM.log ·· human-readable log
│  └─ audit-YYYY-MM.jsonl · machine audit log
└─ memory/ ················· library root (file mode)
   └─ <library name>/ ····· one single agent / one group = one library
      ├─ notes/ ··········· memory text, one .md per memory
      ├─ .deleted/ ········ trash
      ├─ .index/notes.jsonl  rebuildable index
      └─ personal/<agent id>/
         ├─ persona.md ··· human-readable persona card
         └─ persona.json · machine-readable, importable
```

The library folder name is the session/group name; the plugin renames the folder when the session is renamed.

## Backup, moving, new machine

Settings → page 2 → *Storage & backup*:

| Goal | Feature |
|---|---|
| Auto-backup config to a USB stick / cloud folder | Config mirror (only `state.json`) |
| Full snapshot of config + memories | Full backup (creates `soul-grow-backup-<timestamp>\`) |
| Move the memory library to another drive | Library migration (copy → verify → switch; old folder renamed, kept) |
| Take one agent with you | Copy `memory/<library name>` |
| Pack into one file | Export persona pack `.dshpersona` (includes memories) |

## Notes

- Do not run two DSH instances against the same `DSH_HOME`; they will overwrite `state.json`.
- Memory `.md` files are UTF-8 without BOM — use an editor that handles UTF-8.
- The changelog and developer schema notes are Chinese-only; the plugin UI is Chinese.

## Uninstall & rollback

- Removing the plugin does **not** delete data; it stays under `<DSH_HOME>/soul-grow/`;
- Full reset: export a persona pack first, then delete that folder;
- Back to JSON backend: Memory library → *Switch back to JSON mode*.

## Experimental (unstable, off by default)

Three directions ported from soul-core, each behind its own toggle in Settings → Experimental:

- **Links** — compose 1–2 related memories by similarity.
- **Educate** — agreements / self-knowledge / owner rules as hard constraints.
- **Heartbeat** — manual tidy-up that writes `logs/diary-YYYY-MM.md`.

Off by default; when off, behaviour is identical to 2.4.0 (no prompt text, no writes, no data changes).
Export a persona pack before enabling.

## Development

```bash
node selftest.mjs      # 217 checks, all must pass
```

Zero third-party dependencies. When publishing to npm, note that `package.json`'s `name` is `soul-grow` locally (link install), while the published package must be `dsh-soul-grow`; the `name` in `cordis.patch.yml` must be updated too.

## License

MIT © 2026 soul-grow contributors
