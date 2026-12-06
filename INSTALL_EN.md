# Install & quick start (v2.3, English)

> Full documentation: [README_EN.md](./README_EN.md). Chinese original: [设置说明.md](./设置说明.md) / [README.md](./README.md).

## 1. Install

**npm / pnpm**

```bash
pnpm add dsh-soul-grow
```

Enable `dsh-soul-grow` in the DSH plugin page, then **fully quit and restart DSH**.

**Directory install**

1. Place the plugin folder somewhere stable, e.g. `D:\plugins\soul-grow`;
2. DSH → Plugins → Add plugin → Directory → pick the folder → Install → Enable;
3. Restart DSH.

**Package install**

DSH → Plugins → Add plugin → select the `.tgz`.

## 2. First run

1. Page 2 → *Basic memory* → write one short seed (the default is a neutral assistant);
2. Memory library → *Switch to file mode* if you want readable `.md` files;
3. Chat normally — the agent decides what to remember.

## 3. Where data lives

```
<DSH_HOME>/soul-grow/
├─ state.json ·············· config & structure (no memory text)
├─ logs/ ··················· pure text + JSONL audit
└─ memory/<library name>/{notes, .deleted, .index, personal}
```

## 4. Backup / move / migrate

Settings → page 2 → *Storage & backup*:

- **Config mirror** — auto-mirror `state.json` to a USB stick or cloud folder (config only);
- **Full backup** — copy config + the whole memory library into `soul-grow-backup-<timestamp>\`;
- **Library migration** — move the library to another drive: copy → verify → switch, old folder renamed and kept;
- **Persona pack** — export `.dshpersona` (includes memories); import `persona.json` to replace only the persona.

## 5. Uninstall & rollback

- Uninstalling keeps the data under `<DSH_HOME>/soul-grow/`;
- Full cleanup: export a persona pack, then delete that folder;
- Rollback to JSON backend: Memory library → *Switch back to JSON mode*.

## 6. Self-test

```bash
node selftest.mjs      # 205 checks
```

## 7. License

MIT.
