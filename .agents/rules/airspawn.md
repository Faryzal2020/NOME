# AirSpawn Missions (`AirSpawnPlugin`)

When creating, modifying, or testing a Nuclear Option mission with mid-air spawns (`AirSpawnPlugin`), **always read [docs/airspawn-plugin-guide.md](../../docs/airspawn-plugin-guide.md) first** instead of hunting across plugin C# source files, schemas, and existing missions.

Critical rules to remember up front:
1. **Two files are required:** A custom `SavedAirbase` entry in `<MissionName>.json`'s `airbases[]` **and** a sibling `<MissionName>.airspawns.json` sidecar in the same folder with matching `airbaseUniqueName`. (`nome_save_mission` does **not** write or copy `.airspawns.json`.)
2. **Explicitly set `"IsOverride": false`:** `nome_upsert_airbase` defaults `IsOverride` to `true`, which breaks custom airbases. Always pass `"IsOverride": false` and `"Capturable": false`.
3. **Solid ground for `SelectionPosition`:** Never set `SelectionPosition` to airspawn altitude or over ocean—the loadout preview requires solid terrain beneath it (sample ground via `no_sample_terrain` or borrow `SelectionPosition` from a built-in airbase on the map).
4. **AI spawns & aircraft lists:** `allowAiSpawn` defaults to `false` (set `true` if AI should spawn there). Use `hangarPreset` (`Large`, `Medium`, `Revetment`, `Small`, `Helipad`, `All`, or `Custom` + `allowedAircraft` `jsonKey`s) — full schema and `jsonKey` table are in [docs/airspawn-plugin-guide.md](../../docs/airspawn-plugin-guide.md).
