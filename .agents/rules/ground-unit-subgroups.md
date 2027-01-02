# Ground Unit Subgroup Requirements & Placement Rules

When placing ground air-defense and support units in Nuclear Option missions, organize combat units into self-supporting **subgroups** rather than scattering isolated launchers.

## Required Support Dependencies

| Combat Unit | `jsonKey` | Required Nearby Support | Optional / Recommended Support |
| --- | --- | --- | --- |
| **T9K41 Boltstrike** | `RadarSAM1` | **MSV Munitions** (`Truck2-M`) or **HLT Munitions** (`HLT-M`) within 300m | — (has integral 15km radar) |
| **MSV R9 Stratolance Launcher** | `Truck2-RSAM` | **MSV Munitions** (`Truck2-M`) **and** **MSV Radar** (`Truck2-R`) nearby | **MSV Fire Control** (`Truck2-FC`) to distribute targets across launchers |
| **StratoLance R9 Launcher (BDF)** | `SAMTrailer1` | **HLT Munitions** (`HLT-M`) **and** **HLT Radar** (`HLT-R`) nearby | **HLT Fire Control** (`HLT-FC`) to distribute targets across launchers |
| **MSV LADS / HLT-HEL** | `Truck2-LADS` / `LaserTrailer1` | None required (self-contained laser point defense) | — |
| **SPAAG / CRAM** | `SPAAG1`, `SPAAG2`, `Truck2-CRAM`, `CRAMTrailer1` | None required for initial firing | Munitions truck (`Truck2-M` / `HLT-M`) nearby for sustained rearming |

## Subgroup Formation & Placement Conventions

1. **Distinct locations per subgroup:** When a base deploys multiple weapon types (e.g., Boltstrike ×2, MSV LADS ×2, MSV R9 Stratolance ×2), place each weapon type as its own **subgroup** at a different location around the base rather than stacking all units in one cluster.
2. **Diamond formation with support in the middle:** Arrange each subgroup in a **diamond shape** around its center point (~25–45m radius):
   - Place support/command vehicles (**Munitions**, **Radar**, **Fire Control**) in the **middle** of the diamond (offset ~12–20m from each other if multiple support trucks are present so footprints never touch).
   - Place combat launchers/vehicles on the outer vertices of the diamond.
3. **Random heading by default:** Rotate each subgroup to a **random heading** (`0°–359°`) unless a specific heading or tactical facing is explicitly requested.
4. **Defensive unit discipline:**
   - Every defensive subgroup unit MUST set `"holdPosition": true` and `"waypoints": []`.
   - Ground units inside an airfield's `CaptureRange` MUST use `<AirfieldName>_<GroundUnitName>_<Number>` naming.
   - Always batch-verify every unit position with `no_check_placement` (`requireNaturalTerrain: true`, `allowRunwayOrApron: false`, `allowRoads: false`, `maxSlopeDeg: 12`) and verify clearance against all existing and deferred buildings/factories.
