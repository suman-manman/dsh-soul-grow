# CHANGELOG (English, condensed)

> The authoritative changelog is the Chinese [CHANGELOG.md](./CHANGELOG.md).

## 2.4-r1 — 2026-12-12

**Single-session edition**: based on 2.4.0, groups are gone and each settings page belongs to one session.

- Page 2 acts on the current session only: no in-group member switcher, no shared-library hints.
- Page 1 is single-select: tick one session to open its settings; no more multi-select grouping.
- **All grouping features removed**: group list, group, rename, remove, dissolve, shared memory and their docs. Old grouped data still loads and is shown per session.
- **Library migration is per-library**: moves only the current session library, layout `<root>/<session 的记忆>/`; other libraries and the root stay put. The new parent is stored in `state.storage.folderRoots` and survives restarts.
- Self-test: 193 checks (group tests removed, single-library migration tests added).

## 2.4.0 — 2026-12-05

- **Self-edit now actually happens**: previously the model had permission but no trigger. The system prompt now injects a "self-edit" section whenever any permission is on — only when the user explicitly asks, when the same preference has been confirmed twice with at least two supporting memories, or when the same thing has been corrected three times; one-off complaints only get a note. Small steps only.
- **Hard gates**: `reason` must cite a memory id or the user’s own words; persona edits may only append (≤200 chars); bias moves ±1 per edit; eagerness can only move to an adjacent level; bias/eagerness edits need at least 3 memories in the library; auto mode allows one change per target per 24h. Rejections return `need-reason` / `need-evidence` / `too-large` / `too-frequent`.
- **UI**: each permission dropdown explains when it will act, auto mode shows a warning, and pending proposals moved to the top of the page.
- Self-test: **205 checks**.

## 2.3.1 — 2026-12-05

- **Deleting a session now deletes its data**: instead of moving the library to `.removed-<timestamp>/`, the library folder is removed outright (notes, persona cards, index and trash included). If the folder is locked, it falls back to the old `.removed-` rename and retries on the next sync. Group members keep their shared library; only the deleted session is unbound.
- **Test isolation**: the self-test points `DSH_HOME` at `.selftest` and cleans the default data folder, so tests never write into the real library path.

## 2.3.0 — 2026-12-05

**One library per memory folder** — a single agent or an agent group owns one library, with the internal layout unchanged (`notes/`, `.deleted/`, `.index/`, plus `personal/`).

- Layout: `<memory root>/<library name>/{notes, .deleted, .index, personal}`; the folder name is the session/group name (the ` 的记忆` suffix is dropped), legacy `f1`-style directories are renamed on startup.
- **Legacy split**: on first start, an old flat library (`<root>/notes`) is split by **session ownership** (`sessionId → agent → memory folder`), falling back to the `folder` front-matter field; the old directory is archived as `.legacy-<timestamp>`.
- Search, trash, delete/restore, eviction, clear and index rebuild all operate per library.
- **Persona cards**: every library gets `personal/<agent id>/persona.md` (human) and `persona.json` (importable, persona only), refreshed on every save.
- **Storage & backup** block merges the old "File settings" and "Config mirror & persona pack": current locations (auto-refreshed), config mirror, **full backup** (`backup.full`), library migration, persona packs.
- **Session sync**: renaming a session renames the agent, folder and library directory; deleting a session in DSH (gone from `~/.dsh/sessions`) removes the agent and moves its library to `.removed-<timestamp>/`. Archived sessions are never touched.
- Plain-text log (`logs/纯文本-YYYY-MM.log`) alongside the JSONL audit log.
- First-run default persona is a neutral assistant, not a personal character card.
- Self-test: **193 checks**.

## 2.2.5 — 2026-11-29

Auto-memory sensitivity: concrete rules for `max`, one extra sentence for `high`, updated tool description.

## 2.2.3 — 2026-11-28

First npm release as `dsh-soul-grow`; LICENSE / README / settings guide included.

## 2.2.2 — 2026-11-28

Fixes: deleted notes no longer "revive" after index rebuild or restart; evicted notes are moved to trash. Rank view (Top 15 / Bottom 5); open library folder.

## 2.2.0 — 2026-11-27

File memory library: one `.md` per memory, rebuildable index, JSON/file backend switch.

## 2.1.x — 2026-11-20 … 27

Group dissolve, named binding, globally unique IDs, settings page rework.

## 2.0.0 — 2026-11-14

Major rework: soul / memory folder / memory note layers, eight persona traits, shared memory groups.

## 1.x / 0.5.0 — 2026-10-31 … 11-13

Early versions: single soul, self-edit, retrieval scoring, storage layer, persona packs.
