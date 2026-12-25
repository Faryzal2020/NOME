using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using Newtonsoft.Json;
using NuclearOption.ModdingApi;
using NuclearOption.SavedMission;
using UnityEngine;

namespace WingGroupPlugin
{
    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public class WingGroupPlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.wing_group";
        public const string PluginName = "Wing Group Host Mod";
        public const string PluginVersion = "0.1.0";
        private const string SidecarExt = ".winggroups.json";

        internal static WingGroupPlugin Instance;
        internal static ManualLogSource Log;

        private Harmony _harmony;
        private bool _commandsRegistered;

        private readonly object _lock = new object();
        private readonly List<WingGroupDefinition> _sidecarGroups = new List<WingGroupDefinition>();
        private readonly List<WingGroupDefinition> _runtimeGroups = new List<WingGroupDefinition>();
        private string _loadedSidecarPath;
        private string _loadedMissionName;
        private bool _editorDirty;

        internal WingGroupCoordinator Coordinator { get; private set; }
        private EditorWingGroupUI _editorUi;

        internal bool IsEditorDirty => _editorDirty;
        internal string GetLoadedSidecarPath() => _loadedSidecarPath;
        internal List<WingGroupDefinition> GetEditableGroups() => _sidecarGroups;
        internal void MarkEditorDirty() => _editorDirty = true;
        internal void SetSelectedEditorAircraft(IEnumerable<SavedUnit> units) => _editorUi?.SetSelectedAircraft(units);
        internal void ClearSelectedEditorAircraft() => _editorUi?.ClearSelectedAircraft();

        private void Awake()
        {
            Instance = this;
            Log = Logger;
            Log.LogInfo($"{PluginName} v{PluginVersion} loaded.");

            Coordinator = new WingGroupCoordinator(this);
            _editorUi = new EditorWingGroupUI(this);

            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(MissionManagerSetMissionPatch));
            _harmony.PatchAll(typeof(CombatAiChooseHqTargetPatch));
            _harmony.PatchAll(typeof(CombatAiLookForMissileTargetsPatch));
            _harmony.PatchAll(typeof(AiPilotChooseEvadeModePatch));
            _harmony.PatchAll(typeof(AiPilotManageAltitudePatch));
            _harmony.PatchAll(typeof(AiPilotNoTargetPatch));
            _harmony.PatchAll(typeof(AiPilotUseMissilesPatch));
            _harmony.PatchAll(typeof(AiPilotRunAttackModePatch));
            _harmony.PatchAll(typeof(AiPilotRunEvadeModePatch));
            _harmony.PatchAll(typeof(AutopilotPlaneFormationBankPatch));
            _harmony.PatchAll(typeof(AiPilotThreatAvoidancePatch));
            _harmony.PatchAll(typeof(AircraftOptionsSelectionPatch));

            // NOTE: Never rely on MissionManager.onMissionLoad (cleared on scene transitions).
            // MissionManagerSetMissionPatch handles all mission loads permanently.
            MissionSaveLoad.AfterSave.AddListener(this, OnMissionSaved);
            if (MissionManager.CurrentMission != null && MissionManager.CurrentMission != Mission.NullMission)
            {
                OnMissionLoaded(MissionManager.CurrentMission);
            }

            TryRegisterCommands();
        }

        private void Update()
        {
            if (!_commandsRegistered)
            {
                TryRegisterCommands();
            }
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
            Instance = null;
        }

        internal void OnMissionLoaded(Mission mission)
        {
            Coordinator?.Reset();

            if (mission == null || mission == Mission.NullMission ||
                string.Equals(mission.Name, "NULL", StringComparison.OrdinalIgnoreCase))
            {
                // Transient NullMission during Editor <-> Playtest transition: do NOT wipe unsaved editor edits
                return;
            }

            lock (_lock)
            {
                if (_editorDirty && string.Equals(_loadedMissionName, mission.Name, StringComparison.OrdinalIgnoreCase))
                {
                    Log.LogInfo($"Carrying {_sidecarGroups.Count} unsaved Wing Group(s) into playtest for '{mission.Name}'.");
                    return;
                }
            }

            TryLoadSidecarForMission(mission);
        }

        private void OnMissionSaved(MissionKey key)
        {
            try
            {
                List<WingGroupDefinition> snapshot;
                lock (_lock)
                {
                    snapshot = _sidecarGroups.ToList();
                }

                if (snapshot.Count == 0 && (string.IsNullOrEmpty(_loadedSidecarPath) || !File.Exists(_loadedSidecarPath)))
                {
                    return;
                }

                string missionName = key.Name ?? MissionManager.CurrentMission?.Name;
                if (TryResolveSidecarWritePath(key, missionName, out string outPath))
                {
                    WriteSidecarFile(outPath, missionName, snapshot);
                    SyncToCanonicalUserFolder(missionName, outPath, snapshot, out string finalPath);

                    lock (_lock)
                    {
                        _loadedSidecarPath = finalPath;
                        _loadedMissionName = missionName;
                        _editorDirty = false;
                    }
                    Log.LogInfo($"Auto-saved {snapshot.Count} Wing Group(s) to {finalPath}");
                    _editorUi?.ShowToast($"Auto-saved Wing Groups: {Path.GetFileName(finalPath)}");
                }
            }
            catch (Exception ex)
            {
                Log.LogError($"Failed to auto-save Wing Group sidecar: {ex}");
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
                        outPath = Path.Combine(userDir, Path.GetFileNameWithoutExtension(userJson) + SidecarExt);
                    }
                    else
                    {
                        string configDir = Path.Combine(Paths.ConfigPath, "WingGroupPlugin");
                        outPath = Path.Combine(configDir, SanitizeFileName(missionName) + SidecarExt);
                    }
                }

                List<WingGroupDefinition> snapshot;
                lock (_lock)
                {
                    snapshot = _sidecarGroups.ToList();
                }

                WriteSidecarFile(outPath, missionName, snapshot);
                SyncToCanonicalUserFolder(missionName, outPath, snapshot, out string finalPath);

                lock (_lock)
                {
                    _loadedSidecarPath = finalPath;
                    _loadedMissionName = missionName;
                    _editorDirty = false;
                }
                savedPath = finalPath;
                Log.LogInfo($"Saved {snapshot.Count} Wing Group(s) to {finalPath}");
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                Log.LogError($"Failed to save Wing Group sidecar: {ex}");
                return false;
            }
        }

        private static void SyncToCanonicalUserFolder(string missionName, string currentPath, List<WingGroupDefinition> snapshot, out string finalPath)
        {
            finalPath = currentPath;
            try
            {
                string userJson = MissionGroup.UserGroup.GetJsonPath(missionName);
                string userDir = Path.GetDirectoryName(userJson);
                if (!string.IsNullOrEmpty(userDir) && Directory.Exists(userDir))
                {
                    string canonicalPath = Path.Combine(userDir, Path.GetFileNameWithoutExtension(userJson) + SidecarExt);
                    if (!string.Equals(canonicalPath, currentPath, StringComparison.OrdinalIgnoreCase))
                    {
                        WriteSidecarFile(canonicalPath, missionName, snapshot);
                        finalPath = canonicalPath;
                    }
                }
            }
            catch { }
        }

        private static bool TryResolveSidecarWritePath(MissionKey key, string missionName, out string outPath)
        {
            outPath = null;
            try
            {
                if (key.Group != null && key.Group.TryGetFilePath(key, out string jsonPath) && !string.IsNullOrEmpty(jsonPath))
                {
                    string dir = Path.GetDirectoryName(jsonPath);
                    if (!string.IsNullOrEmpty(dir))
                    {
                        outPath = Path.Combine(dir, Path.GetFileNameWithoutExtension(jsonPath) + SidecarExt);
                        return true;
                    }
                }
            }
            catch { }

            if (!string.IsNullOrWhiteSpace(missionName))
            {
                string configDir = Path.Combine(Paths.ConfigPath, "WingGroupPlugin");
                outPath = Path.Combine(configDir, SanitizeFileName(missionName) + SidecarExt);
                return true;
            }
            return false;
        }

        private static void WriteSidecarFile(string path, string missionName, List<WingGroupDefinition> groups)
        {
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            var payload = new WingGroupSidecar
            {
                missionName = missionName,
                wingGroups = groups ?? new List<WingGroupDefinition>()
            };
            string json = JsonConvert.SerializeObject(payload, Formatting.Indented);
            File.WriteAllText(path, json, new UTF8Encoding(false));
        }

        internal bool TryLoadSidecarForMission(Mission mission)
        {
            lock (_lock)
            {
                _sidecarGroups.Clear();
                _loadedSidecarPath = null;
                _loadedMissionName = mission?.Name;
                _editorDirty = false;
            }

            if (mission == null || string.IsNullOrWhiteSpace(mission.Name))
                return false;

            var candidates = new List<string>();
            if (mission.LoadKey.HasValue)
            {
                try
                {
                    var loadKey = mission.LoadKey.Value;
                    if (loadKey.Group != null && loadKey.Group.TryGetFilePath(loadKey, out string loadJson) && !string.IsNullOrEmpty(loadJson))
                    {
                        string dir = Path.GetDirectoryName(loadJson);
                        if (!string.IsNullOrEmpty(dir))
                        {
                            candidates.Add(Path.Combine(dir, Path.GetFileNameWithoutExtension(loadJson) + SidecarExt));
                        }
                    }
                }
                catch { }
            }

            try
            {
                string userJson = MissionGroup.UserGroup.GetJsonPath(mission.Name);
                string userDir = Path.GetDirectoryName(userJson);
                if (!string.IsNullOrEmpty(userDir))
                {
                    candidates.Add(Path.Combine(userDir, Path.GetFileNameWithoutExtension(userJson) + SidecarExt));
                }
            }
            catch { }

            candidates.Add(Path.Combine(Paths.ConfigPath, "WingGroupPlugin", SanitizeFileName(mission.Name) + SidecarExt));

            foreach (string path in candidates.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                if (!File.Exists(path)) continue;
                try
                {
                    string json = File.ReadAllText(path, Encoding.UTF8).TrimStart('\uFEFF');
                    var cfg = JsonConvert.DeserializeObject<WingGroupSidecar>(json);
                    if (cfg != null && cfg.wingGroups != null)
                    {
                        lock (_lock)
                        {
                            _sidecarGroups.Clear();
                            _sidecarGroups.AddRange(cfg.wingGroups);
                            _loadedSidecarPath = path;
                            _loadedMissionName = mission.Name;
                        }
                        Log.LogInfo($"Loaded {cfg.wingGroups.Count} Wing Group(s) from {path}");
                        return true;
                    }
                }
                catch (Exception ex)
                {
                    Log.LogError($"Failed to parse Wing Group sidecar '{path}': {ex}");
                }
            }

            return false;
        }

        private static string SanitizeFileName(string name)
        {
            char[] invalid = Path.GetInvalidFileNameChars();
            var sb = new StringBuilder(name.Length);
            foreach (char c in name)
            {
                sb.Append(Array.IndexOf(invalid, c) >= 0 ? '_' : c);
            }
            return sb.ToString();
        }

        internal List<WingGroupDefinition> GetAllActiveDefinitionsSnapshot()
        {
            lock (_lock)
            {
                var combined = new List<WingGroupDefinition>(_runtimeGroups.Count + _sidecarGroups.Count);
                combined.AddRange(_runtimeGroups);
                combined.AddRange(_sidecarGroups);
                return combined;
            }
        }

        internal WingGroupDefinition FindMatchingDefinition(Aircraft aircraft)
        {
            if (aircraft == null) return null;

            string unitName = aircraft.UniqueName;
            string groupName = null;
            if (aircraft.NetworkunitGroupId != PersistentID.None &&
                UnitGroupRegistry.unitGroupLookup.TryGetValue(aircraft.NetworkunitGroupId, out UnitGroup grp) &&
                grp != null)
            {
                groupName = grp.groupUniqueName;
            }

            lock (_lock)
            {
                foreach (var d in _runtimeGroups)
                {
                    if (Matches(d, unitName, groupName)) return d;
                }
                foreach (var d in _sidecarGroups)
                {
                    if (Matches(d, unitName, groupName)) return d;
                }
            }

            return null;
        }

        private static bool Matches(WingGroupDefinition d, string unitName, string groupName)
        {
            if (d == null) return false;
            if (!string.IsNullOrEmpty(unitName) && d.unitNames != null)
            {
                for (int i = 0; i < d.unitNames.Count; i++)
                {
                    if (string.Equals(d.unitNames[i], unitName, StringComparison.OrdinalIgnoreCase))
                        return true;
                }
            }
            if (!string.IsNullOrEmpty(groupName) && d.groupNames != null)
            {
                for (int i = 0; i < d.groupNames.Count; i++)
                {
                    if (string.Equals(d.groupNames[i], groupName, StringComparison.OrdinalIgnoreCase))
                        return true;
                }
            }
            return false;
        }

        // ---- DedicatedServerCommands for live inspection & automated headless testing ----

        private void TryRegisterCommands()
        {
            if (!DedicatedServerCommands.Register("wing-status", HandleStatus))
            {
                return;
            }
            DedicatedServerCommands.Register("wing-create", HandleCreate);
            DedicatedServerCommands.Register("wing-clear", HandleClear);
            DedicatedServerCommands.Register("wing-reload", HandleReload);
            _commandsRegistered = true;
            Log.LogInfo("Registered wing-* commands on DedicatedServerCommands.");
        }

        private CommandResponse RunMain(Func<CommandResponse> action)
        {
            try
            {
                if (DedicatedServerCommands.TryRunOnMainThreadBlocking(action, out var result))
                    return result;
                return CommandResponse.Create(StatusCode.InternalServerError, "Failed to marshal onto Unity main thread.");
            }
            catch (Exception ex)
            {
                return CommandResponse.Create(StatusCode.CommandError, ex.ToString());
            }
        }

        private static CommandResponse JsonOk(object payload)
        {
            return new CommandResponse
            {
                StatusCode = StatusCode.Success,
                Body = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(payload))
            };
        }

        private CommandResponse HandleStatus(IReadOnlyList<string> args) => RunMain(() =>
        {
            int sidecarCount;
            int runtimeCount;
            string sidecarPath;
            string missionName;
            lock (_lock)
            {
                sidecarCount = _sidecarGroups.Count;
                runtimeCount = _runtimeGroups.Count;
                sidecarPath = _loadedSidecarPath;
                missionName = _loadedMissionName ?? MissionManager.CurrentMission?.Name;
            }

            var allAircraftSummary = new List<object>();
            if (args != null && args.Count > 0 && string.Equals(args[0], "all", StringComparison.OrdinalIgnoreCase) && UnitRegistry.allAircraft != null)
            {
                foreach (var ac in UnitRegistry.allAircraft)
                {
                    if (ac == null || ac.disabled || ac.Player != null) continue;
                    int msl = ac.weaponStations != null ? ac.weaponStations.Where(s => !s.Cargo && s.WeaponInfo != null && s.WeaponInfo.missile).Sum(s => s.Ammo) : 0;
                    int flares = ac.countermeasureManager != null ? Mathf.RoundToInt(ac.countermeasureManager.GetFlareAmmoProportion() * 100f) : 0;
                    string stateStr = (ac.pilots != null && ac.pilots.Length > 0 && ac.pilots[0] != null) ? ac.pilots[0].GetCurrentState() : "none";
                    var tl = ac.weaponManager != null ? ac.weaponManager.GetTargetList() : null;
                    string tgt = (tl != null && tl.Count > 0 && tl[0] != null) ? (!string.IsNullOrEmpty(tl[0].UniqueName) ? tl[0].UniqueName : tl[0].unitName) : "";
                    allAircraftSummary.Add(new
                    {
                        id = ac.persistentID.ToString(),
                        uniqueName = ac.UniqueName,
                        unitName = ac.unitName,
                        type = ac.definition?.jsonKey,
                        faction = ac.NetworkHQ?.faction?.factionName,
                        radarAlt = Math.Round(ac.radarAlt, 1),
                        speed = Math.Round(ac.speed, 1),
                        pilotState = stateStr,
                        currentTarget = tgt,
                        missileAmmo = msl,
                        flarePct = flares
                    });
                }
            }

            return JsonOk(new
            {
                ok = true,
                pluginVersion = PluginVersion,
                missionName,
                loadedSidecarPath = sidecarPath,
                sidecarGroupCount = sidecarCount,
                runtimeGroupCount = runtimeCount,
                wingGroups = Coordinator.BuildStatusSnapshot(),
                allAircraft = allAircraftSummary
            });
        });

        // Usage: wing-create <id> <unit1,unit2,... | group:GroupName> [shape] [spacing] [coverRadius] [closeRadius]
        private CommandResponse HandleCreate(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 2)
            {
                return CommandResponse.Create(StatusCode.BadArguments,
                    "Usage: wing-create <id> <unit1,unit2,...|group:GroupName> [shape] [spacing] [coverRadius] [closeRadius]");
            }

            string id = args[0].Trim();
            string rawMembers = args[1].Trim();
            var unitNames = new List<string>();
            var groupNames = new List<string>();

            foreach (string token in rawMembers.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string t = token.Trim();
                if (t.StartsWith("group:", StringComparison.OrdinalIgnoreCase))
                {
                    groupNames.Add(t.Substring(6).Trim());
                }
                else
                {
                    unitNames.Add(t);
                }
            }

            var def = new WingGroupDefinition
            {
                id = id,
                unitNames = unitNames,
                groupNames = groupNames,
                formationShape = (args.Count >= 3 && !string.IsNullOrWhiteSpace(args[2])) ? args[2].Trim() : "FingerFour",
                isRuntimeOverride = true
            };

            if (args.Count >= 4 && float.TryParse(args[3], NumberStyles.Float, CultureInfo.InvariantCulture, out float spacing))
                def.formationSpacing = spacing;
            if (args.Count >= 5 && float.TryParse(args[4], NumberStyles.Float, CultureInfo.InvariantCulture, out float coverR))
                def.coverRadius = coverR;
            if (args.Count >= 6 && float.TryParse(args[5], NumberStyles.Float, CultureInfo.InvariantCulture, out float closeR))
                def.closeSelfDefenseRadius = closeR;

            lock (_lock)
            {
                _runtimeGroups.RemoveAll(g => string.Equals(g.id, id, StringComparison.OrdinalIgnoreCase));
                _runtimeGroups.Add(def);
            }

            Coordinator.TickIfNeeded(force: true);
            Log.LogInfo($"Created runtime Wing Group '{id}' (units=[{string.Join(",", unitNames)}], groups=[{string.Join(",", groupNames)}])");
            return JsonOk(new { ok = true, wingGroup = def });
        });

        private CommandResponse HandleClear(IReadOnlyList<string> args) => RunMain(() =>
        {
            int removed;
            lock (_lock)
            {
                if (args != null && args.Count >= 1 && !string.IsNullOrWhiteSpace(args[0]))
                {
                    string key = args[0].Trim();
                    removed = _runtimeGroups.RemoveAll(g => string.Equals(g.id, key, StringComparison.OrdinalIgnoreCase));
                }
                else
                {
                    removed = _runtimeGroups.Count;
                    _runtimeGroups.Clear();
                }
            }
            Coordinator.TickIfNeeded(force: true);
            return JsonOk(new { ok = true, removed });
        });

        private CommandResponse HandleReload(IReadOnlyList<string> args) => RunMain(() =>
        {
            bool loaded = TryLoadSidecarForMission(MissionManager.CurrentMission);
            Coordinator.TickIfNeeded(force: true);
            return JsonOk(new
            {
                ok = true,
                reloaded = loaded,
                loadedSidecarPath = _loadedSidecarPath,
                sidecarGroupCount = _sidecarGroups.Count
            });
        });
    }
}
