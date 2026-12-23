# userscripts

Tampermonkey only reads from this repo. Each slot file has a fixed update URL; a script assigned to a slot must keep that slot's `@updateURL` and `@downloadURL`. To free a slot, put the empty stub back with a `@version` higher than the script's last one. A script can only go into a slot whose current version is lower than its own: slots 01 and 02 sit at stub versions 3 and 2 after testing.

| Slot | Script |
|---|---|
| 01 | (empty) |
| 02 | (empty) |
| 03 | Bilibili Audio Only |
| 04 | Bilingual Webpage Translate |
| 05 | Dictation Hotkey |
| 06 | Stop Auto Scroll |
| 07 | Turn Off the Light |
| 08 | (empty) |
| 09 | (empty) |
| 10 | (empty) |
| 11 | (empty) |
| 12 | (empty) |
| 13 | (empty) |
| 14 | (empty) |
| 15 | (empty) |
| 16 | (empty) |
| 17 | (empty) |
| 18 | (empty) |
| 19 | (empty) |
| 20 | (empty) |

## New device

Install Tampermonkey, then Utilities → Import from file → `Userscript Slots.zip`. Keep every slot enabled: disabled scripts are not updated by default.

## Tested behavior (Tampermonkey 5.5.1, 2026-12-23)

- A slot update can change `@name`, `@match` and `@grant`; the script is replaced in place, with no duplicate entry.
- Code-only updates install without asking ("Don't ask me for simple script updates" is on).
- Filling or freeing a slot changes `@match` / `@grant`, so Tampermonkey opens its update page once for confirmation.
- `raw.githubusercontent.com` caches files for up to about 5 minutes after a push.
