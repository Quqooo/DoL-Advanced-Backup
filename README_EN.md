[简中](README.md) | **English**

# Advanced Backup

Backup and restore for [Degrees of Lewdity](https://gitgud.io/Vrelnir/degrees-of-lewdity). Export selected game saves, settings, mod packages, load order, and supported mod data to a ZIP backup.

- Requires: ModLoader >= 2.1.0
- Target version: DoL 0.5.12.13 (follows the latest localized build)
- Theoretical compatibility: DoL >= 0.4.2.7 (tested on `0.4.2.7` `0.5.0.5` `0.5.6.10`)
- Problems caused by changes in the game's own storage structure when restoring data across versions are outside this mod's maintenance scope

> [!Warning]
>
> A backup or restore may be incomplete if a game update changes how the game stores data or if the mod encounters an error. A restore may overwrite or delete local data. If a restore is interrupted, completed changes may remain in effect.
>
> Use the game's built-in save export to keep a separate file for any important save.

## Features

### Entry

The mod adds an `Advanced Backup` tab to the Saves window.

### Backup

Lists the data on this machine as a grouped tree. Four presets make selection quick, and you can also check
items freely to set the backup scope. The result is a `.zip` containing the selected data.

If selected data contains an unsupported value such as a `CryptoKey`, `FileList`, `ImageBitmap`, function, or `Symbol`,
the mod asks whether to skip the affected item and continue or cancel the export.

- Groups: Game Data (saves / feats / settings), Mod Loader (mod packs / order / state / image packs), external mod data, other
- Presets: **Full** / **Standard** / **Mods** / **Custom**
- Three compression levels: **Standard** (native browser deflate) / **None** / **ZSTD** (smallest)
- Back up native saves: optionally includes `.save` copies of selected saves under `saves/`, which can be extracted and imported manually from the game's Saves menu
- Self-restoring pack: the exported pack is itself a mod. Install it as a mod and reload to restore the data, which suits restoring on a device without this mod
- ModPack wrap: allows self-restoring backups larger than about 120 MiB to load on versions of ModLoader 2.60.0 and later affected by the large-archive integrity-check limit. The Thalia branch of ModLoader fixes this limit, so wrapping is unnecessary for that check. Thalia’s ModLoaderGui limits mod imports to 128 MiB, including ModPacks.
- Split export: on Android, backups over 32 MiB can be exported in multiple parts; place all parts in the same folder and open the last part (`.zip`) in an archive utility to extract the original backup

### Restore

The tree is the same as in Backup, and you can check items freely to set the restore scope.

Four restore modes are available: `Merge`, `Overwrite`, `Fill`, and `Clean`. How each mode handles each type of data:

| Data | Merge | Overwrite | Fill | Clean |
| --- | --- | --- | --- | --- |
| Auto saves, legacy saves | Overwrite selected items | Overwrite selected items | Write only if missing | Keep only selected items |
| Manual saves | Overwrite selected items | If any item in this group is selected, keep only selected items | Write only if missing | Keep only selected items |
| Feats | Merge (keep earlier unlocks and higher progress) | Overwrite selected items | Merge (keep earlier unlocks and higher progress) | Keep only selected items |
| Story flags, world snapshots | Overwrite selected items | Overwrite selected items | Write only if missing | Keep only selected items |
| Game settings, session storage | Overwrite selected items | Overwrite selected items | Write only if missing | Keep only selected items |
| Mod packs | Overwrite selected items | If any item in this group is selected, keep only selected items | Write only if missing | Keep only selected items |
| Mod order, disabled list | Merge both, keeping local order | Replace with backup content | Merge both, keeping local order | Replace with backup content |
| Image pack order | Merge order, keeping local order | Replace database with backup | Merge order, keeping local order | Replace database with backup |
| Decrypt passwords | Overwrite selected items | If any item in this group is selected, keep only selected items | Write only if missing | Keep only selected items |
| External mod data | Overwrite selected items | Overwrite selected items | Write only if missing | Keep only selected items |
| Other | Overwrite selected items | Overwrite selected items | Write only if missing | Overwrite selected items; keep unselected items by default |

### Snapshots

Saves a copy of your current local data as a restore point. Snapshots use the same format as backup packs.

- **Automatic**: created before every restore, keeps the last 3 snapshots
- **Manual**: unlimited; can be renamed, exported as a zip, deleted, or used directly as a restore source

## Interface

![Backup tab](assets/screenshots/panel_en.png)

## Mapping API

External mod data falls under "Other" by default, grouped by host. Register a mapping entry and the mod's localStorage keys and IndexedDB databases get a group of their own, with the display name from the entry. A mapping only affects grouping and display. It does not change the data or the address.

```js
window.AdvancedBackup.mapping.register({
  mod: 'MyMod',
  label: { zh: '我的模组', en: 'My Mod' },
  keys: ['mymod.settings', /^mymod\.cache\./],
  dbs: ['mymod-db'],
});
```

- `mod`: the identity. It matches the boot.json `name` or any `alias` exactly. The group path is `moddata/<mod>`.
- `label`: a string is shown as written; use `{ zh, en }` if the name must follow the interface language.
- `keys` / `sessionKeys` / `dbs`: a rule is an exact string, a regular expression, or `{ match, badge }`. `badge` is the purpose tag on the row, and it also only affects display. Supply at least one of the three fields.
- Registering the same `mod` again replaces the whole entry. An entry with an invalid structure is dropped with a console warning, and the other entries still apply; `register()` returns `false` when any entry was dropped.
- Evaluation order: pack mapping, then registered entries, then the built-in table. The first match wins.
- `mapping.list()` returns the effective table as a copy. Changing it in place does not affect the internal state.

If the call runs before this mod loads (both scripts use `inject_early`), push the entry into `window.AdvancedBackupMapping` instead. This mod reads the queue at startup and registers it:

```js
window.AdvancedBackupMapping ??= [];
window.AdvancedBackupMapping.push({ mod: 'MyMod', label: 'My Mod', keys: ['mymod.settings'] });
```

## AI Usage Disclosure

This mod was developed mainly with AI. Back up important data before use, and decide whether the mod fits your environment.
