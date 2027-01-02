using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using Newtonsoft.Json;
using NuclearOption.MissionEditorScripts;
using NuclearOption.Networking;
using NuclearOption.SavedMission;
using UnityEngine;

namespace AirSpawnPlugin
{
    public class AirSpawnSidecarConfig
    {
        public string missionName;
        public List<AirSpawnEntry> airSpawns = new List<AirSpawnEntry>();
    }

    public class AirSpawnEntry
    {
        public string airbaseUniqueName = "";
        public float altitude = 8000f;
        public float heading = 0f;
        public float speedOverride = 0f; // <= 0 means auto cruise speed per aircraft
        public float spawnSpreadRadius = 120f;
        public bool allowAiSpawn = false;
        public bool includeWarheadStorage = false;
        public string hangarPreset = "Large"; // Large, Medium, Revetment, Small, Helipad, All, Custom
        public List<string> allowedAircraft = new List<string>();
    }

    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public class AirSpawnPlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.air_spawn_plugin";
        public const string PluginName = "Air Spawn Plugin";
        public const string PluginVersion = "0.1.0";

        public const string LargeHangarKey = "hangar_large1";
        public const string MediumHangarKey = "hangar_med";
        public const string RevetmentKey = "revetment1";
        public const string SmallHangarKey = "hangar_underground_small";
        public const string HelipadKey = "Helipad";
        private const float ProxyUndergroundY = -500f;

        internal static readonly string[] PresetNames = { "Large", "Medium", "Revetment", "Small", "Helipad", "All", "Custom" };

        internal static AirSpawnPlugin Instance;
        internal static ManualLogSource Log;

        private Harmony _harmony;
        private readonly object _lock = new object();
        private readonly List<AirSpawnEntry> _entries = new List<AirSpawnEntry>();
        private readonly HashSet<Building> _proxyBuildings = new HashSet<Building>();
        private readonly Dictionary<Building, AirSpawnEntry> _proxyToEntry = new Dictionary<Building, AirSpawnEntry>();
        private readonly Dictionary<string, (int slot, float lastTime)> _spawnSlots = new Dictionary<string, (int, float)>(StringComparer.OrdinalIgnoreCase);

        private string _loadedSidecarPath;
        private string _loadedMissionName;
        private bool _editorDirty;
        private EditorAirSpawnUI _editorUi;

        internal bool IsEditorDirty => _editorDirty;
        internal string GetLoadedSidecarPath() => _loadedSidecarPath;
        internal List<AirSpawnEntry> GetEditableEntries() => _entries;
        internal void MarkEditorDirty() => _editorDirty = true;

        private void Awake()
        {
            Instance = this;
            Log = Logger;
            Log.LogInfo($"{PluginName} v{PluginVersion} loaded.");

            _editorUi = new EditorAirSpawnUI(this);

            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(MissionManagerSetMissionPatch));
            _harmony.PatchAll(typeof(MissionOnSceneLoadedPatch));
            _harmony.PatchAll(typeof(AirbaseTrySpawnAircraftPatch));
            _harmony.PatchAll(typeof(AirbaseCanSpawnAircraftPatch));
            _harmony.PatchAll(typeof(HangarAircraftFilterPatch));
            _harmony.PatchAll(typeof(UnitPartTakeDamagePatch));
            _harmony.PatchAll(typeof(UnitPartApplyDamagePatch));
            _harmony.PatchAll(typeof(AiPilotTakeoffStateFixedUpdatePatch));

            MissionSaveLoad.AfterSave.AddListener(this, OnMissionSaved);
            if (MissionManager.CurrentMission != null)
            {
                OnMissionLoaded(MissionManager.CurrentMission);
            }
        }

        private void Update()
        {
            _editorUi?.OnUpdate();
        }

        private void OnGUI()
        {
            _editorUi?.OnGUI();
        }

        private void OnDestroy()
        {
            _editorUi?.Dispose();
            MissionSaveLoad.AfterSave.RemoveListener(this);
            _harmony?.UnpatchSelf();
            _proxyBuildings.Clear();
            _proxyToEntry.Clear();
            Instance = null;
        }

        internal bool TryGetProxyEntry(Unit unit, out AirSpawnEntry entry)
        {
            entry = null;
            if (unit is Building b && _proxyToEntry.TryGetValue(b, out entry))
            {
                return true;
            }
            return false;
        }

        internal static bool IsCustomAircraftMode(AirSpawnEntry entry)
        {
            return entry != null && string.Equals(entry.hangarPreset, "Custom", StringComparison.OrdinalIgnoreCase);
        }

        internal static bool IsAircraftAllowed(AirSpawnEntry entry, AircraftDefinition definition)
        {
            if (entry == null || definition == null) return false;
            if (!IsCustomAircraftMode(entry)) return true;
            if (entry.allowedAircraft == null || entry.allowedAircraft.Count == 0) return false;
            for (int i = 0; i < entry.allowedAircraft.Count; i++)
            {
                if (string.Equals(entry.allowedAircraft[i], definition.jsonKey, StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }

        internal static List<AircraftDefinition> GetPresetAircraft(string preset)
        {
            var result = new List<AircraftDefinition>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var prefab in ResolveProxyPrefabsForPreset(preset, null))
            {
                var hangar = prefab != null ? prefab.GetComponent<Hangar>() : null;
                if (hangar == null) continue;
                var avail = AccessTools.Field(typeof(Hangar), "availableAircraft")?.GetValue(hangar) as AircraftDefinition[];
                if (avail == null) continue;
                foreach (var def in avail)
                {
                    if (def != null && !string.IsNullOrEmpty(def.jsonKey) && seen.Add(def.jsonKey))
                    {
                        result.Add(def);
                    }
                }
            }
            return result;
        }

        internal static List<GameObject> ResolveProxyPrefabsForPreset(string preset, List<string> customAllowed)
        {
            var prefabs = new List<GameObject>();
            string p = string.IsNullOrWhiteSpace(preset) ? "Large" : preset.Trim();

            if (p.Equals("Medium", StringComparison.OrdinalIgnoreCase))
            {
                var med = ResolveHangarPrefabByKey(MediumHangarKey, "medium");
                if (med != null) prefabs.Add(med);
                return prefabs;
            }
            if (p.Equals("Revetment", StringComparison.OrdinalIgnoreCase))
            {
                var rev = ResolveHangarPrefabByKey(RevetmentKey, "revetment");
                if (rev != null) prefabs.Add(rev);
                return prefabs;
            }
            if (p.Equals("Small", StringComparison.OrdinalIgnoreCase))
            {
                var sm = ResolveHangarPrefabByKey(SmallHangarKey, "small");
                if (sm != null) prefabs.Add(sm);
                return prefabs;
            }
            if (p.Equals("Helipad", StringComparison.OrdinalIgnoreCase))
            {
                var heli = ResolveHangarPrefabByKey(HelipadKey, "helipad");
                if (heli != null) prefabs.Add(heli);
                return prefabs;
            }
            if (p.Equals("All", StringComparison.OrdinalIgnoreCase))
            {
                var large = ResolveLargeHangarPrefab();
                var heli = ResolveHangarPrefabByKey(HelipadKey, "helipad");
                if (large != null) prefabs.Add(large);
                if (heli != null && heli != large) prefabs.Add(heli);
                return prefabs;
            }
            if (p.Equals("Custom", StringComparison.OrdinalIgnoreCase))
            {
                var large = ResolveLargeHangarPrefab();
                var heli = ResolveHangarPrefabByKey(HelipadKey, "helipad");
                if (customAllowed == null || customAllowed.Count == 0)
                {
                    if (large != null) prefabs.Add(large);
                    return prefabs;
                }

                var largeKeys = GetPrefabAircraftKeys(large);
                var heliKeys = GetPrefabAircraftKeys(heli);
                bool needLarge = false;
                bool needHeli = false;
                foreach (string key in customAllowed)
                {
                    if (string.IsNullOrWhiteSpace(key)) continue;
                    bool inLarge = largeKeys.Contains(key);
                    bool inHeli = heliKeys.Contains(key);
                    if (inLarge) needLarge = true;
                    else if (inHeli) needHeli = true;
                    else { needLarge = true; needHeli = true; }
                }
                if (needLarge && large != null) prefabs.Add(large);
                if (needHeli && heli != null && heli != large) prefabs.Add(heli);
                if (prefabs.Count == 0 && large != null) prefabs.Add(large);
                return prefabs;
            }

            var defLarge = ResolveLargeHangarPrefab();
            if (defLarge != null) prefabs.Add(defLarge);
            return prefabs;
        }

        private static HashSet<string> GetPrefabAircraftKeys(GameObject prefab)
        {
            var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var hangar = prefab != null ? prefab.GetComponent<Hangar>() : null;
            if (hangar == null) return keys;
            var avail = AccessTools.Field(typeof(Hangar), "availableAircraft")?.GetValue(hangar) as AircraftDefinition[];
            if (avail == null) return keys;
            foreach (var def in avail)
            {
                if (def != null && !string.IsNullOrEmpty(def.jsonKey))
                    keys.Add(def.jsonKey);
            }
            return keys;
        }

        private static GameObject ResolveHangarPrefabByKey(string key, string fallbackSubstring)
        {
            if (Encyclopedia.i == null) return null;
            if (!string.IsNullOrEmpty(key) && Encyclopedia.i.TryGetPrefab(key, out var prefab) && prefab != null)
            {
                return prefab;
            }
            if (Encyclopedia.i.buildings != null && !string.IsNullOrEmpty(fallbackSubstring))
            {
                foreach (var b in Encyclopedia.i.buildings)
                {
                    if (b?.unitPrefab == null || b.unitPrefab.GetComponent<Hangar>() == null) continue;
                    if ((b.jsonKey != null && b.jsonKey.IndexOf(fallbackSubstring, StringComparison.OrdinalIgnoreCase) >= 0) ||
                        (b.unitName != null && b.unitName.IndexOf(fallbackSubstring, StringComparison.OrdinalIgnoreCase) >= 0))
                    {
                        return b.unitPrefab;
                    }
                }
            }
            return ResolveLargeHangarPrefab();
        }

        internal bool IsProxyBuilding(Unit unit)
        {
            if (unit is Building b)
            {
                return _proxyBuildings.Contains(b);
            }
            return false;
        }

        internal bool TryGetAirSpawnEntry(Airbase airbase, out AirSpawnEntry entry)
        {
            entry = null;
            if (airbase == null || airbase.SavedAirbase == null)
            {
                return false;
            }
            string uniqueName = airbase.SavedAirbase.UniqueName;
            if (string.IsNullOrEmpty(uniqueName))
            {
                return false;
            }
            lock (_lock)
            {
                for (int i = 0; i < _entries.Count; i++)
                {
                    if (string.Equals(_entries[i].airbaseUniqueName, uniqueName, StringComparison.OrdinalIgnoreCase))
                    {
                        entry = _entries[i];
                        return true;
                    }
                }
            }
            return false;
        }

        internal void OnMissionSceneLoadedServer(Mission mission)
        {
            _proxyBuildings.Clear();
            _spawnSlots.Clear();

            if (GameManager.gameState == GameState.Editor)
            {
                return;
            }

            if (NetworkManagerNuclearOption.i == null || !NetworkManagerNuclearOption.i.Server.Active)
            {
                return;
            }

            // Belt-and-suspenders: ensure sidecar is loaded if not already populated for this mission
            if (mission != null)
            {
                bool needsLoad;
                lock (_lock)
                {
                    needsLoad = _entries.Count == 0 && !string.Equals(_loadedMissionName, mission.Name, StringComparison.OrdinalIgnoreCase);
                }
                if (needsLoad)
                {
                    OnMissionLoaded(mission);
                }
            }

            _proxyToEntry.Clear();

            List<AirSpawnEntry> snapshot;
            lock (_lock)
            {
                snapshot = _entries.ToList();
            }

            if (snapshot.Count == 0)
            {
                return;
            }

            GameObject storagePrefab = null;
            int initializedCount = 0;

            foreach (var entry in snapshot)
            {
                if (string.IsNullOrWhiteSpace(entry.airbaseUniqueName))
                {
                    continue;
                }

                if (!FactionRegistry.airbaseLookup.TryGetValue(entry.airbaseUniqueName, out var airbase) || airbase == null)
                {
                    Log.LogWarning($"AirSpawn entry '{entry.airbaseUniqueName}' not found in FactionRegistry.airbaseLookup.");
                    continue;
                }

                if (airbase.SavedAirbase != null)
                {
                    airbase.SavedAirbase.Capturable = false;
                }
                if (airbase.capture != null)
                {
                    airbase.capture.SetCapturable(false);
                }

                GlobalPosition center = airbase.center != null
                    ? airbase.center.GlobalPosition()
                    : (airbase.SavedAirbase != null ? airbase.SavedAirbase.Center : default);

                // Spawn hidden invincible proxy hangar(s) underground matching the configured preset/custom crafts
                if (airbase.hangars.Count == 0)
                {
                    var proxyPrefabs = ResolveProxyPrefabsForPreset(entry.hangarPreset, entry.allowedAircraft);
                    if (proxyPrefabs.Count == 0)
                    {
                        Log.LogError($"Could not resolve any proxy hangar prefab for AirSpawn '{entry.airbaseUniqueName}' (preset='{entry.hangarPreset}').");
                        continue;
                    }

                    int spawnedHere = 0;
                    for (int pIdx = 0; pIdx < proxyPrefabs.Count; pIdx++)
                    {
                        GlobalPosition proxyPos = new GlobalPosition(center.x + pIdx * 60f, ProxyUndergroundY, center.z);
                        string proxyName = pIdx == 0
                            ? $"__AirSpawnProxy_{entry.airbaseUniqueName}"
                            : $"__AirSpawnProxy_{entry.airbaseUniqueName}_{pIdx}";
                        Building proxyHangar = NetworkSceneSingleton<Spawner>.i.SpawnBuilding(
                            proxyPrefabs[pIdx],
                            proxyPos,
                            Quaternion.identity,
                            airbase.CurrentHQ,
                            airbase,
                            proxyName,
                            capturable: false,
                            factoryOptions: null);

                        if (proxyHangar != null)
                        {
                            _proxyBuildings.Add(proxyHangar);
                            _proxyToEntry[proxyHangar] = entry;
                            spawnedHere++;
                        }
                    }

                    if (spawnedHere > 0)
                    {
                        initializedCount++;
                        string modeDesc = IsCustomAircraftMode(entry)
                            ? $"Custom({entry.allowedAircraft?.Count ?? 0} crafts)"
                            : $"Preset({entry.hangarPreset ?? "Large"})";
                        Log.LogInfo($"Spawned {spawnedHere} hidden proxy hangar(s) [{modeDesc}] for AirSpawn '{entry.airbaseUniqueName}', target alt={entry.altitude:F0}m, hdg={entry.heading:F0}°.");
                    }
                    else
                    {
                        Log.LogError($"Failed to spawn proxy hangar(s) for AirSpawn '{entry.airbaseUniqueName}'.");
                    }
                }
                else
                {
                    initializedCount++;
                    Log.LogInfo($"AirSpawn '{entry.airbaseUniqueName}' already has {airbase.hangars.Count} hangar(s); air-spawn interception active.");
                }

                if (entry.includeWarheadStorage && !airbase.HasStorage())
                {
                    if (storagePrefab == null)
                    {
                        storagePrefab = ResolveWarheadStoragePrefab();
                    }
                    if (storagePrefab != null)
                    {
                        GlobalPosition storagePos = new GlobalPosition(center.x + 80f, ProxyUndergroundY, center.z);
                        string storageName = $"__AirSpawnStorage_{entry.airbaseUniqueName}";
                        Building proxyStorage = NetworkSceneSingleton<Spawner>.i.SpawnBuilding(
                            storagePrefab,
                            storagePos,
                            Quaternion.identity,
                            airbase.CurrentHQ,
                            airbase,
                            storageName,
                            capturable: false,
                            factoryOptions: null);

                        if (proxyStorage != null)
                        {
                            _proxyBuildings.Add(proxyStorage);
                            Log.LogInfo($"Spawned hidden proxy WarheadStorage for AirSpawn '{entry.airbaseUniqueName}'.");
                        }
                    }
                    else
                    {
                        Log.LogWarning($"AirSpawn '{entry.airbaseUniqueName}' requested warhead storage, but no WarheadStorage building prefab was found.");
                    }
                }
            }

            Log.LogInfo($"Initialized {initializedCount}/{snapshot.Count} Air Spawn(s) for mission '{mission?.Name}'.");
        }

        internal Airbase.TrySpawnResult ExecuteAirSpawn(
            Airbase airbase,
            AirSpawnEntry entry,
            Player player,
            AircraftDefinition definition,
            LiveryKey livery,
            Loadout loadout,
            Dictionary<VehicleDefinition, FactionHQ.RuntimeSupply> cargoSupply,
            float fuelLevel)
        {
            if (player == null && !entry.allowAiSpawn)
            {
                return default;
            }

            if (definition == null || definition.unitPrefab == null)
            {
                return default;
            }

            // Enforce custom individual aircraft whitelist and hangar compatibility
            if (!IsAircraftAllowed(entry, definition))
            {
                return default;
            }

            if (!airbase.CanSpawnAircraft(definition))
            {
                return default;
            }

            GlobalPosition baseCenter = airbase.center != null
                ? airbase.center.GlobalPosition()
                : airbase.SavedAirbase.Center;

            Quaternion spawnRot = Quaternion.Euler(0f, entry.heading, 0f);
            Vector3 forward = spawnRot * Vector3.forward;
            Vector3 right = spawnRot * Vector3.right;

            // Stagger simultaneous spawns within a 15s window so players never collide mid-air
            int slot = NextSpawnSlot(entry.airbaseUniqueName);
            Vector3 offset = ComputeSlotOffset(slot, entry.spawnSpreadRadius, forward, right);

            GlobalPosition spawnPos = new GlobalPosition(
                baseCenter.x + offset.x,
                Mathf.Max(0f, entry.altitude + offset.y),
                baseCenter.z + offset.z);

            float speed = ComputeSpawnSpeed(definition, entry.speedOverride);
            Vector3 startingVel = forward * speed;

            Aircraft aircraft = NetworkSceneSingleton<Spawner>.i.SpawnAircraft(
                player,
                definition.unitPrefab,
                loadout,
                fuelLevel,
                livery,
                spawnPos,
                spawnRot,
                startingVel,
                spawningHangar: null,
                HQ: airbase.CurrentHQ,
                uniqueName: null,
                skill: 1f,
                bravery: 0.5f);

            if (aircraft == null)
            {
                Log.LogError($"Spawner.SpawnAircraft returned null for AirSpawn '{entry.airbaseUniqueName}' ({definition.unitName}).");
                return default;
            }

            if (loadout == null && aircraft.weaponManager != null)
            {
                aircraft.Networkloadout = aircraft.weaponManager.SelectAIAircraftWeapons(airbase);
            }

            if (player != null)
            {
                player.FlyOwnedAirframe(definition);
            }
            else if (airbase.CurrentHQ != null)
            {
                airbase.CurrentHQ.AddSupplyUnit(definition, -1);
            }

            if (cargoSupply != null && cargoSupply.Count > 0 && airbase.CurrentHQ != null)
            {
                airbase.CurrentHQ.WithdrawReservedVehicles(cargoSupply);
            }

            Log.LogInfo($"Air-spawned {definition.unitName} for {(player != null ? player.name : "AI")} at '{entry.airbaseUniqueName}' pos=({spawnPos.x:F0}, {spawnPos.y:F0}, {spawnPos.z:F0}) hdg={entry.heading:F0}° spd={speed:F0}m/s (slot {slot}).");
            return new Airbase.TrySpawnResult(allowed: true, hangar: null, delayedSpawn: false);
        }

        private int NextSpawnSlot(string airbaseUniqueName)
        {
            float now = Time.realtimeSinceStartup;
            if (_spawnSlots.TryGetValue(airbaseUniqueName, out var state) && (now - state.lastTime) < 15f)
            {
                int next = (state.slot + 1) % 8;
                _spawnSlots[airbaseUniqueName] = (next, now);
                return next;
            }
            _spawnSlots[airbaseUniqueName] = (0, now);
            return 0;
        }

        private static Vector3 ComputeSlotOffset(int slot, float spreadRadius, Vector3 forward, Vector3 right)
        {
            if (slot == 0 || spreadRadius <= 1f)
            {
                return Vector3.zero;
            }
            // Echelon / ring stagger: alternating left/right, slightly back, slight altitude step
            int pair = (slot + 1) / 2;
            float side = (slot % 2 == 1) ? 1f : -1f;
            float lateral = side * spreadRadius * pair;
            float trail = -spreadRadius * 0.5f * pair;
            float altStep = 30f * pair;
            Vector3 horiz = right * lateral + forward * trail;
            return new Vector3(horiz.x, altStep, horiz.z);
        }

        private static float ComputeSpawnSpeed(AircraftDefinition definition, float speedOverride)
        {
            AircraftParameters p = definition?.aircraftParameters;
            if (p == null)
            {
                return speedOverride > 0f ? speedOverride : 200f;
            }

            float maxSafe = p.maxSpeed > 40f ? p.maxSpeed * 0.85f : 280f;
            float minSafe = Mathf.Max(p.takeoffSpeed * 1.4f, 110f);

            if (speedOverride > 0f)
            {
                return Mathf.Clamp(speedOverride, 40f, maxSafe);
            }

            float target = p.cornerSpeed > 0f
                ? p.cornerSpeed
                : (p.maxSpeed > 0f ? p.maxSpeed * 0.55f : 200f);

            return Mathf.Clamp(target, minSafe, maxSafe);
        }

        private static GameObject ResolveLargeHangarPrefab()
        {
            if (Encyclopedia.i == null)
            {
                return null;
            }

            if (Encyclopedia.i.TryGetPrefab(LargeHangarKey, out var prefab) && prefab != null)
            {
                return prefab;
            }

            // Fallback: search Encyclopedia buildings for Large Aircraft Hangar
            if (Encyclopedia.i.buildings != null)
            {
                foreach (var b in Encyclopedia.i.buildings)
                {
                    if (b == null || b.unitPrefab == null) continue;
                    if (b.unitPrefab.GetComponent<Hangar>() == null) continue;
                    if ((b.jsonKey != null && b.jsonKey.IndexOf("large", StringComparison.OrdinalIgnoreCase) >= 0) ||
                        (b.unitName != null && b.unitName.IndexOf("Large", StringComparison.OrdinalIgnoreCase) >= 0))
                    {
                        return b.unitPrefab;
                    }
                }
            }
            return null;
        }

        private static GameObject ResolveWarheadStoragePrefab()
        {
            if (Encyclopedia.i?.buildings == null)
            {
                return null;
            }
            foreach (var b in Encyclopedia.i.buildings)
            {
                if (b == null || b.unitPrefab == null) continue;
                if (b.unitPrefab.GetComponent<WarheadStorage>() != null &&
                    b.unitPrefab.GetComponent<Hangar>() == null)
                {
                    return b.unitPrefab;
                }
            }
            // Fallback: any building with WarheadStorage (e.g. shelter)
            foreach (var b in Encyclopedia.i.buildings)
            {
                if (b?.unitPrefab != null && b.unitPrefab.GetComponent<WarheadStorage>() != null)
                {
                    return b.unitPrefab;
                }
            }
            return null;
        }

        // ============================================================
        // Editor Helper: Create & Place a new Custom Airbase Air Spawn
        // ============================================================

        internal bool CreateAirSpawnAtCamera(
            string displayName,
            string factionName,
            float altitude,
            float heading,
            out AirSpawnEntry createdEntry,
            out string error)
        {
            createdEntry = null;
            error = null;

            var mission = MissionManager.CurrentMission;
            if (mission == null)
            {
                error = "No mission is currently loaded.";
                return false;
            }

            if (NetworkManagerNuclearOption.i == null || NetworkManagerNuclearOption.i.ServerObjectManager == null)
            {
                error = "ServerObjectManager is not active.";
                return false;
            }

            Camera cam = Camera.main;
            GlobalPosition camPos = cam != null
                ? cam.transform.position.ToGlobalPosition()
                : new GlobalPosition(0f, altitude, 0f);

            string uniqueName = GenerateUniqueAirbaseName(mission, "AirSpawn");
            if (string.IsNullOrWhiteSpace(displayName))
            {
                displayName = uniqueName.Replace("_", " ");
            }

            GlobalPosition centerPos = new GlobalPosition(camPos.x, altitude, camPos.z);
            GlobalPosition selectionPos = FindSafeSelectionPosition(centerPos, factionName);

            SavedAirbase saved = new SavedAirbase
            {
                UniqueName = uniqueName,
                DisplayName = displayName,
                faction = factionName ?? "",
                Disabled = false,
                Capturable = false,
                CaptureDefense = 10f,
                CaptureRange = 1000f,
                Center = centerPos,
                SelectionPosition = selectionPos,
                SavedInMission = true
            };
            saved.AfterLoadEditor(null, null);

            mission.airbases.Add(saved);
            Airbase airbase = mission.SpawnCustomAirbase(saved, NetworkManagerNuclearOption.i.ServerObjectManager);
            if (airbase == null)
            {
                mission.airbases.Remove(saved);
                error = "Failed to spawn Custom Airbase in editor.";
                return false;
            }

            if (!string.IsNullOrEmpty(factionName))
            {
                airbase.EditorSetFaction(factionName, setAttachedAirbaseFaction: false);
            }
            MissionEditor.CreateFlagForAirbase(airbase);

            var entry = new AirSpawnEntry
            {
                airbaseUniqueName = uniqueName,
                altitude = altitude,
                heading = heading,
                speedOverride = 0f,
                spawnSpreadRadius = 120f,
                allowAiSpawn = false,
                includeWarheadStorage = false
            };

            lock (_lock)
            {
                _entries.Add(entry);
                _editorDirty = true;
            }

            createdEntry = entry;
            Log.LogInfo($"Created AirSpawn '{uniqueName}' ({displayName}) for faction '{factionName}' at ({centerPos.x:F0}, {centerPos.y:F0}, {centerPos.z:F0}), preview at ({selectionPos.x:F0}, {selectionPos.y:F0}, {selectionPos.z:F0}).");
            return true;
        }

        internal static GlobalPosition FindSafeSelectionPosition(GlobalPosition centerPos, string factionName)
        {
            // 1. Try raycasting down to solid terrain directly below Center (if above sea level)
            Vector3 localTop = new GlobalPosition(centerPos.x, 5000f, centerPos.z).ToLocalPosition();
            Vector3 localBottom = new GlobalPosition(centerPos.x, -50f, centerPos.z).ToLocalPosition();
            if (Physics.Linecast(localTop, localBottom, out var hit, PhysicsLayers.StaticsMask))
            {
                GlobalPosition hitGlobal = hit.point.ToGlobalPosition();
                if (hitGlobal.y > 1.5f)
                {
                    return new GlobalPosition(hitGlobal.x, hitGlobal.y + 1.5f, hitGlobal.z);
                }
            }

            // 2. Otherwise (e.g., over open ocean), borrow SelectionPosition from a built-in airbase
            //    of the same faction first, or any built-in airbase with valid ground below it.
            Airbase bestSameFaction = null;
            Airbase bestAny = null;
            float bestSameDist = float.MaxValue;
            float bestAnyDist = float.MaxValue;

            foreach (var ab in FactionRegistry.airbaseLookup.Values)
            {
                if (ab == null || !ab.BuiltIn || ab.aircraftSelectionTransform == null) continue;
                GlobalPosition selPos = ab.aircraftSelectionTransform.GlobalPosition();
                if (!HasSolidGroundUnder(selPos)) continue;

                float dist = Vector2.Distance(new Vector2(centerPos.x, centerPos.z), new Vector2(selPos.x, selPos.z));
                bool sameFaction = !string.IsNullOrEmpty(factionName) &&
                                   ab.SavedAirbase != null &&
                                   string.Equals(ab.SavedAirbase.faction, factionName, StringComparison.OrdinalIgnoreCase);

                if (sameFaction && dist < bestSameDist)
                {
                    bestSameDist = dist;
                    bestSameFaction = ab;
                }
                if (dist < bestAnyDist)
                {
                    bestAnyDist = dist;
                    bestAny = ab;
                }
            }

            Airbase chosen = bestSameFaction ?? bestAny;
            if (chosen != null)
            {
                return chosen.aircraftSelectionTransform.GlobalPosition();
            }

            return new GlobalPosition(centerPos.x, 10f, centerPos.z);
        }

        internal static bool HasSolidGroundUnder(GlobalPosition pos)
        {
            Vector3 localPos = pos.ToLocalPosition();
            return Physics.Linecast(
                localPos + Vector3.up * 5f,
                localPos - Vector3.up * 100f,
                out _,
                (int)PhysicsLayers.StaticsMask | (int)PhysicsLayers.ShipsMask);
        }

        private static string GenerateUniqueAirbaseName(Mission mission, string prefix)
        {
            var existing = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            if (mission?.airbases != null)
            {
                foreach (var ab in mission.airbases)
                {
                    if (!string.IsNullOrEmpty(ab?.UniqueName)) existing.Add(ab.UniqueName);
                }
            }
            foreach (var key in FactionRegistry.airbaseLookup.Keys)
            {
                if (!string.IsNullOrEmpty(key)) existing.Add(key);
            }

            for (int i = 1; i < 1000; i++)
            {
                string candidate = $"{prefix}_{i}";
                if (!existing.Contains(candidate))
                {
                    return candidate;
                }
            }
            return $"{prefix}_{Guid.NewGuid().ToString("N").Substring(0, 6)}";
        }

        // ============================================================
        // Sidecar Persistence (Auto-save + Canonical User Sync)
        // ============================================================

        private void OnMissionSaved(MissionKey key)
        {
            try
            {
                List<AirSpawnEntry> snapshot;
                lock (_lock)
                {
                    snapshot = _entries.ToList();
                }

                if (snapshot.Count == 0 && (string.IsNullOrEmpty(_loadedSidecarPath) || !File.Exists(_loadedSidecarPath)))
                {
                    return;
                }

                if (TryResolveSidecarWritePath(key, MissionManager.CurrentMission?.Name, out string outPath))
                {
                    WriteSidecarFile(outPath, key.Name ?? MissionManager.CurrentMission?.Name, snapshot);
                    lock (_lock)
                    {
                        _loadedSidecarPath = outPath;
                        _loadedMissionName = key.Name ?? MissionManager.CurrentMission?.Name;
                        _editorDirty = false;
                    }
                    Log.LogInfo($"Auto-saved {snapshot.Count} AirSpawn(s) to {outPath}");
                    _editorUi?.ShowToast($"Auto-saved Air Spawns: {Path.GetFileName(outPath)}");
                }
            }
            catch (Exception ex)
            {
                Log.LogError($"Failed to auto-save AirSpawn sidecar: {ex}");
            }
        }

        internal bool SaveSidecarForCurrentMission(out string savedPath, out string error)
        {
            savedPath = null;
            error = null;
            try
            {
                var mission = MissionManager.CurrentMission;
                string missionName = mission?.Name;
                if (string.IsNullOrWhiteSpace(missionName))
                {
                    error = "No mission is currently loaded.";
                    return false;
                }

                string outPath = null;
                if (mission.LoadKey.HasValue)
                {
                    TryResolveSidecarWritePath(mission.LoadKey.Value, missionName, out outPath);
                }
                if (string.IsNullOrEmpty(outPath))
                {
                    string userJson = MissionGroup.UserGroup.GetJsonPath(missionName);
                    string userDir = Path.GetDirectoryName(userJson);
                    if (!string.IsNullOrEmpty(userDir) && Directory.Exists(userDir))
                    {
                        outPath = Path.Combine(userDir, Path.GetFileNameWithoutExtension(userJson) + ".airspawns.json");
                    }
                    else
                    {
                        string configDir = Path.Combine(Paths.ConfigPath, "AirSpawnPlugin");
                        outPath = Path.Combine(configDir, SanitizeFileName(missionName) + ".airspawns.json");
                    }
                }

                List<AirSpawnEntry> snapshot;
                lock (_lock)
                {
                    snapshot = _entries.ToList();
                }

                WriteSidecarFile(outPath, missionName, snapshot);

                // Also sync to canonical User Missions folder if outPath was a temp/autosave path
                try
                {
                    string userJson = MissionGroup.UserGroup.GetJsonPath(missionName);
                    string userDir = Path.GetDirectoryName(userJson);
                    if (!string.IsNullOrEmpty(userDir) && Directory.Exists(userDir))
                    {
                        string canonicalPath = Path.Combine(userDir, Path.GetFileNameWithoutExtension(userJson) + ".airspawns.json");
                        if (!string.Equals(canonicalPath, outPath, StringComparison.OrdinalIgnoreCase))
                        {
                            WriteSidecarFile(canonicalPath, missionName, snapshot);
                            outPath = canonicalPath;
                        }
                    }
                }
                catch { }

                lock (_lock)
                {
                    _loadedSidecarPath = outPath;
                    _loadedMissionName = missionName;
                    _editorDirty = false;
                }
                savedPath = outPath;
                Log.LogInfo($"Saved {snapshot.Count} AirSpawn(s) to {outPath}");
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                Log.LogError($"Failed to save AirSpawn sidecar: {ex}");
                return false;
            }
        }

        internal void OnMissionLoaded(Mission mission)
        {
            if (mission == null)
            {
                // MissionManager.SetNullMission() runs between Editor <-> Playtest transitions.
                // Preserve unsaved in-editor entries across the null transition; otherwise clear state.
                lock (_lock)
                {
                    if (!_editorDirty)
                    {
                        _entries.Clear();
                        _loadedSidecarPath = null;
                        _loadedMissionName = null;
                    }
                }
                return;
            }

            bool keepUnsavedEditorEntries = false;
            lock (_lock)
            {
                if (_editorDirty &&
                    !string.IsNullOrEmpty(_loadedMissionName) &&
                    string.Equals(_loadedMissionName, mission.Name, StringComparison.OrdinalIgnoreCase) &&
                    _entries.Count > 0)
                {
                    keepUnsavedEditorEntries = true;
                }
                else
                {
                    _entries.Clear();
                    _loadedSidecarPath = null;
                    _loadedMissionName = mission.Name;
                    _editorDirty = false;
                }
            }

            if (keepUnsavedEditorEntries)
            {
                Log.LogInfo($"Preserving {_entries.Count} unsaved in-editor AirSpawn(s) for mission '{mission.Name}'.");
                return;
            }

            string sidecarPath = FindSidecarForMission(mission);
            if (string.IsNullOrEmpty(sidecarPath) || !File.Exists(sidecarPath))
            {
                return;
            }

            try
            {
                string json = File.ReadAllText(sidecarPath, Encoding.UTF8);
                var cfg = JsonConvert.DeserializeObject<AirSpawnSidecarConfig>(json);
                if (cfg?.airSpawns != null)
                {
                    lock (_lock)
                    {
                        _entries.AddRange(cfg.airSpawns);
                        _loadedSidecarPath = sidecarPath;
                        _loadedMissionName = mission.Name;
                    }
                    Log.LogInfo($"Loaded {cfg.airSpawns.Count} AirSpawn(s) from {sidecarPath}");
                }
            }
            catch (Exception ex)
            {
                Log.LogError($"Failed to load AirSpawn sidecar '{sidecarPath}': {ex}");
            }
        }

        private static string FindSidecarForMission(Mission mission)
        {
            // 1. Check alongside LoadKey mission file
            try
            {
                if (mission.LoadKey.HasValue)
                {
                    var key = mission.LoadKey.Value;
                    if (key.Group != null && key.Group.TryGetFilePath(key, out string missionPath) && !string.IsNullOrEmpty(missionPath))
                    {
                        string dir = Path.GetDirectoryName(missionPath);
                        string stem = Path.GetFileNameWithoutExtension(missionPath);
                        string candidate = Path.Combine(dir, stem + ".airspawns.json");
                        if (File.Exists(candidate))
                        {
                            return candidate;
                        }
                    }
                }
            }
            catch { }

            // 2. Check User Missions folder
            if (!string.IsNullOrEmpty(mission.Name))
            {
                try
                {
                    string userJson = MissionGroup.UserGroup.GetJsonPath(mission.Name);
                    string userDir = Path.GetDirectoryName(userJson);
                    if (!string.IsNullOrEmpty(userDir))
                    {
                        string candidate = Path.Combine(userDir, Path.GetFileNameWithoutExtension(userJson) + ".airspawns.json");
                        if (File.Exists(candidate))
                        {
                            return candidate;
                        }
                    }
                }
                catch { }

                // 3. Fallback to BepInEx/config/AirSpawnPlugin/
                string configCandidate = Path.Combine(Paths.ConfigPath, "AirSpawnPlugin", SanitizeFileName(mission.Name) + ".airspawns.json");
                if (File.Exists(configCandidate))
                {
                    return configCandidate;
                }
            }

            return null;
        }

        private static bool TryResolveSidecarWritePath(MissionKey key, string fallbackMissionName, out string sidecarPath)
        {
            sidecarPath = null;
            try
            {
                if (key.Group != null && key.Group.TryGetFilePath(key, out string missionPath) && !string.IsNullOrEmpty(missionPath))
                {
                    string dir = Path.GetDirectoryName(missionPath);
                    string stem = Path.GetFileNameWithoutExtension(missionPath);
                    if (!string.IsNullOrEmpty(dir) && !string.IsNullOrEmpty(stem))
                    {
                        sidecarPath = Path.Combine(dir, stem + ".airspawns.json");
                        return true;
                    }
                }
            }
            catch { }

            string name = !string.IsNullOrEmpty(key.Name) ? key.Name : fallbackMissionName;
            if (!string.IsNullOrEmpty(name))
            {
                string configDir = Path.Combine(Paths.ConfigPath, "AirSpawnPlugin");
                sidecarPath = Path.Combine(configDir, SanitizeFileName(name) + ".airspawns.json");
                return true;
            }
            return false;
        }

        private static void WriteSidecarFile(string path, string missionName, List<AirSpawnEntry> entries)
        {
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            var cfg = new AirSpawnSidecarConfig
            {
                missionName = missionName ?? "",
                airSpawns = entries ?? new List<AirSpawnEntry>()
            };
            string json = JsonConvert.SerializeObject(cfg, Formatting.Indented);
            File.WriteAllText(path, json, Encoding.UTF8);
        }

        private static string SanitizeFileName(string name)
        {
            if (string.IsNullOrEmpty(name)) return "mission";
            var sb = new StringBuilder(name.Length);
            char[] invalid = Path.GetInvalidFileNameChars();
            foreach (char c in name)
            {
                sb.Append(Array.IndexOf(invalid, c) >= 0 ? '_' : c);
            }
            return sb.ToString();
        }
    }

    // ============================================================
    // Harmony Patches
    // ============================================================

    [HarmonyPatch(typeof(MissionManager), nameof(MissionManager.SetMission))]
    internal static class MissionManagerSetMissionPatch
    {
        private static void Postfix(Mission mission)
        {
            try
            {
                AirSpawnPlugin.Instance?.OnMissionLoaded(mission);
            }
            catch (Exception ex)
            {
                AirSpawnPlugin.Log?.LogError($"Error in MissionManager.SetMission Postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(Mission), nameof(Mission.OnSceneLoaded))]
    internal static class MissionOnSceneLoadedPatch
    {
        private static void Postfix(Mission __instance)
        {
            try
            {
                AirSpawnPlugin.Instance?.OnMissionSceneLoadedServer(__instance);
            }
            catch (Exception ex)
            {
                AirSpawnPlugin.Log?.LogError($"Error in Mission.OnSceneLoaded Postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(Airbase), nameof(Airbase.TrySpawnAircraft))]
    internal static class AirbaseTrySpawnAircraftPatch
    {
        private static bool Prefix(
            Airbase __instance,
            Player player,
            AircraftDefinition definition,
            LiveryKey livery,
            Loadout loadout,
            Dictionary<VehicleDefinition, FactionHQ.RuntimeSupply> cargoSupply,
            float fuelLevel,
            ref Airbase.TrySpawnResult __result)
        {
            var plugin = AirSpawnPlugin.Instance;
            if (plugin == null)
            {
                return true;
            }

            if (!plugin.TryGetAirSpawnEntry(__instance, out var entry))
            {
                return true;
            }

            try
            {
                __result = plugin.ExecuteAirSpawn(__instance, entry, player, definition, livery, loadout, cargoSupply, fuelLevel);
                return false;
            }
            catch (Exception ex)
            {
                AirSpawnPlugin.Log?.LogError($"Error executing AirSpawn for '{__instance?.SavedAirbase?.UniqueName}': {ex}");
                __result = default;
                return false;
            }
        }
    }

    [HarmonyPatch(typeof(Airbase), nameof(Airbase.CanSpawnAircraft))]
    internal static class AirbaseCanSpawnAircraftPatch
    {
        private static bool Prefix(Airbase __instance, AircraftDefinition definition, ref bool __result)
        {
            var plugin = AirSpawnPlugin.Instance;
            if (plugin == null || __instance == null) return true;
            if (plugin.TryGetAirSpawnEntry(__instance, out var entry) && AirSpawnPlugin.IsCustomAircraftMode(entry))
            {
                if (!AirSpawnPlugin.IsAircraftAllowed(entry, definition))
                {
                    __result = false;
                    return false;
                }
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(Hangar))]
    internal static class HangarAircraftFilterPatch
    {
        private static readonly System.Reflection.FieldInfo AttachedUnitField = AccessTools.Field(typeof(Hangar), "attachedUnit");

        [HarmonyPatch(nameof(Hangar.GetAvailableAircraft))]
        [HarmonyPostfix]
        private static void GetAvailableAircraftPostfix(Hangar __instance, ref AircraftDefinition[] __result)
        {
            try
            {
                if (__result == null || __result.Length == 0 || AirSpawnPlugin.Instance == null) return;
                var attached = AttachedUnitField?.GetValue(__instance) as Unit;
                if (attached == null) return;

                if (AirSpawnPlugin.Instance.TryGetProxyEntry(attached, out var entry) &&
                    AirSpawnPlugin.IsCustomAircraftMode(entry))
                {
                    __result = __result.Where(d => AirSpawnPlugin.IsAircraftAllowed(entry, d)).ToArray();
                }
            }
            catch (Exception ex)
            {
                AirSpawnPlugin.Log?.LogError($"Error in Hangar.GetAvailableAircraft postfix: {ex}");
            }
        }

        [HarmonyPatch(nameof(Hangar.CanSpawnAircraft))]
        [HarmonyPrefix]
        private static bool CanSpawnAircraftPrefix(Hangar __instance, AircraftDefinition definition, ref bool __result)
        {
            try
            {
                if (AirSpawnPlugin.Instance == null) return true;
                var attached = AttachedUnitField?.GetValue(__instance) as Unit;
                if (attached == null) return true;

                if (AirSpawnPlugin.Instance.TryGetProxyEntry(attached, out var entry) &&
                    AirSpawnPlugin.IsCustomAircraftMode(entry) &&
                    !AirSpawnPlugin.IsAircraftAllowed(entry, definition))
                {
                    __result = false;
                    return false;
                }
            }
            catch (Exception ex)
            {
                AirSpawnPlugin.Log?.LogError($"Error in Hangar.CanSpawnAircraft prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(UnitPart), nameof(UnitPart.TakeDamage))]
    internal static class UnitPartTakeDamagePatch
    {
        private static bool Prefix(UnitPart __instance)
        {
            var plugin = AirSpawnPlugin.Instance;
            if (plugin != null && __instance != null && plugin.IsProxyBuilding(__instance.parentUnit))
            {
                return false;
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(UnitPart), nameof(UnitPart.ApplyDamage))]
    internal static class UnitPartApplyDamagePatch
    {
        private static bool Prefix(UnitPart __instance)
        {
            var plugin = AirSpawnPlugin.Instance;
            if (plugin != null && __instance != null && plugin.IsProxyBuilding(__instance.parentUnit))
            {
                return false;
            }
            return true;
        }
    }

    /// <summary>
    /// Guards vanilla AIPilotTakeoffState.FixedUpdateState against InvalidOperationException
    /// ("Nullable object must have a value") when an AI aircraft is spawned at a runway-less
    /// AirSpawn proxy airbase (runwayUsage == null) and aircraft.speed > 10f.
    /// </summary>
    [HarmonyPatch(typeof(AIPilotTakeoffState), nameof(AIPilotTakeoffState.FixedUpdateState))]
    internal static class AiPilotTakeoffStateFixedUpdatePatch
    {
        private static readonly System.Reflection.FieldInfo RunwayUsageField =
            AccessTools.Field(typeof(AIPilotTakeoffState), "runwayUsage");
        private static readonly System.Reflection.FieldInfo TakeoffQueueClearedField =
            AccessTools.Field(typeof(AIPilotTakeoffState), "takeoffQueueCleared");
        private static readonly System.Reflection.FieldInfo ControlInputsField =
            AccessTools.Field(typeof(PilotBaseState), "controlInputs");

        private static bool Prefix(AIPilotTakeoffState __instance, Pilot pilot)
        {
            try
            {
                if (__instance == null || RunwayUsageField == null)
                    return true;

                // Nullable<RunwayUsage> boxes to null when !HasValue
                if (RunwayUsageField.GetValue(__instance) != null)
                    return true;

                // Prevent vanilla from dereferencing runwayUsage.Value.Runway.AllowSimultaneousTakeoff
                TakeoffQueueClearedField?.SetValue(__instance, true);

                // If this aircraft is already airborne at flying speed (e.g. spawned at an AirSpawn),
                // transition straight out of takeoff state into combat flight state.
                if (pilot != null && pilot.aircraft != null && !pilot.aircraft.disabled &&
                    pilot.aircraft.radarAlt > 10f && pilot.aircraft.speed > 20f)
                {
                    if (pilot.AICombatState == null)
                    {
                        pilot.AICombatState = new AIPilotCombatModes(pilot.aircraft);
                    }
                    if (ControlInputsField?.GetValue(__instance) is ControlInputs inputs)
                    {
                        inputs.customAxis1 = 1f;
                    }
                    pilot.SwitchState(pilot.AICombatState);
                    return false;
                }
            }
            catch (Exception ex)
            {
                AirSpawnPlugin.Log?.LogError($"Error in AIPilotTakeoffState.FixedUpdateState guard: {ex}");
            }
            return true;
        }
    }
}
