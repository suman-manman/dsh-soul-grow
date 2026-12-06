# soul-grow v2.5.0 · Settings guide (English)

> Ships with the release package. The same notes are available inline in the settings panel.

## Page 1 · Choose what to edit

- One session = one agent. Select one to edit it; select two or more and they form a group — **a group shares one memory library**.
- "Hide archived sessions" is on by default. Archiving is only a flag; the session file and memories stay.
- Group actions: *Rename* changes the display name only; *Remove* copies the memories and renumbers them; ⚠ *Dissolve* keeps shared memories only in the first member.
- *Bind to selected session* only applies to agents that have memories but no bound session.
- If a session is **really deleted** in DSH (its folder under `~/.dsh/sessions` is gone too), the next time the settings page opens the plugin unbinds it, removes the agent, and **deletes its memory library folder** (all of that session’s information goes with it; only if the folder is locked does it fall back to `.removed-<timestamp>/` for a retry). Archived sessions are never touched.

## Page 2

- **Disable / enable** — a disabled session gets no persona or memories injected; data is kept.
- **Seed** — the starting text for the persona; one or two sentences is enough. *Restore to seed* reverts.
- **Traits** — eight sliders from 1 to 9, 5 = neutral. Only values away from 5 are written into the prompt; all-5 writes nothing.
- **Manual persona** — directly effective text, takes precedence over the sliders.
- **Self-edit** — off / propose / auto. It only acts with evidence: an explicit request, the same preference confirmed twice with ≥2 supporting memories, or the same thing corrected ≥3 times; one-off moods only become memories. Hard gates: the reason must cite a memory id or the user’s words, persona edits may only append (≤200 chars), bias ±1 per edit, eagerness only to an adjacent level, bias/eagerness need ≥3 memories, and auto mode allows one change per target per 24h. ⚠ *auto* hands over the right to rewrite itself; *propose* is recommended.
- **Eagerness** — max (judge every turn) / high (when conditions match) / low (only when asked).
- **High conditions** — minimum importance, max per turn, allowed types (⚠ no type = nothing is remembered).
- **Bias 0–3** — 0 = never store/recall, 3 = highest priority; changes recall ordering.
- **Capacity** — max notes (⚠ lowering it evicts immediately), inject count, character budget, decay adjustment (higher = forgets slower).
- **Memory library** — switch JSON / file backend (⚠ in file mode `state.json` no longer holds the text); rebuild index; search / open / delete; Top 15 and Bottom 5; restore from trash; ⚠ clear-all is irreversible; open the library folder in the file manager.
  - In file mode there is **one library per memory folder**: `<memory root>/<library name>/{notes, .deleted, .index, personal}`. The folder name equals the session/group name.
  - `personal/<agent id>/` holds the persona card: `persona.md` for humans, `persona.json` for import (replaces persona only, keeps memories).
- **Storage & backup** (former "File settings" + "Config mirror & persona pack", merged):
  - **Current location** — plugin dir / log dir / config file / library root, read-only, refreshed every 6 seconds.
  - **Config mirror** — mirrors `state.json` only, never the memories; ⚠ must not point inside the library or its parent.
  - **Full backup** — copies config + the whole library into `soul-grow-backup-<timestamp>\` for offline archiving.
  - **Library migration** — copy → verify count → switch → old folder renamed and kept; failure leaves the original untouched.
  - **Persona pack** — export `.dshpersona` (includes memories); importing `persona.json` replaces only the persona; ⚠ importing `.dshpersona` replaces everything, export first.

- **Experimental (unstable, off by default)** — master switch plus links / educate / heartbeat. When off, identical to 2.4.0. Export a persona pack before enabling.

## Logs

- `<DSH_HOME>/soul-grow/logs/纯文本-YYYY-MM.log` — plain-text activity log.
- `<DSH_HOME>/soul-grow/logs/audit-YYYY-MM.jsonl` — machine audit log.
- Kept for 6 months, then pruned automatically.

## General notes

1. Reload the page (Ctrl+F5) after UI changes; restart DSH after server changes.
2. Export a persona pack or run a full backup before big changes.
3. `Unexpected token` usually means a file was saved with a BOM. Run `node selftest.mjs` — the encoding check names the file.
4. Do not run two DSH instances against the same `DSH_HOME`; they overwrite `state.json`.
