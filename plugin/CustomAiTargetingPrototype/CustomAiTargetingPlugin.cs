using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using Newtonsoft.Json;
using NuclearOption.MissionEditorScripts;
using NuclearOption.MissionEditorScripts.MultiSelect;
using NuclearOption.ModdingApi;
using NuclearOption.SavedMission;
using UnityEngine;

namespace CustomAiTargetingPrototype
{
    public class SidecarConfig
    {
        public string missionName;
        public List<TargetingDirective> directives = new List<TargetingDirective>();
    }

    public class TargetingDirective
    {
        public string id;
        public List<string> unitNames = new List<string>();
        public List<string> groupNames = new List<string>();
        public List<string> targets = new List<string>();
        public bool preBriefedIntel = true;
        public bool ignoreAlliedSaturation = true;
        public bool strictTargetsOnly = true;
        public bool ignoreThreatAvoidance = false;
        public bool ignoreAllThreats = false;
        public float minIngressAltitude = 0f;
        public float releaseDistance = 6000f;
        public bool fallbackToVanilla = true;
        public bool forceBombingAltitude = false;
        public float bombingAltitude = 3500f;
        public bool flyInFormation = false;
        public float formationSpacing = 150f;
        public string formationShape = "Vee";
        [JsonIgnore]
        public bool isRuntimeOverride = false;
    }

    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public class CustomAiTargetingPlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.custom_ai_targeting.prototype";
        public const string PluginName = "Custom AI Targeting Prototype";
        public const string PluginVersion = "0.1.0";

        internal static CustomAiTargetingPlugin Instance;
        internal static ManualLogSource Log;

        private Harmony _harmony;
        private bool _commandsRegistered;

        private readonly object _lock = new object();
        private readonly List<TargetingDirective> _sidecarDirectives = new List<TargetingDirective>();
        private readonly List<TargetingDirective> _runtimeDirectives = new List<TargetingDirective>();
        private string _loadedSidecarPath;
        private string _loadedMissionName;
        private bool _editorDirty;
        private EditorTargetingUI _editorUi;

        internal bool IsEditorDirty => _editorDirty;
        internal string GetLoadedSidecarPath() => _loadedSidecarPath;
        internal List<TargetingDirective> GetEditableDirectives() => _sidecarDirectives;
        internal void MarkEditorDirty() => _editorDirty = true;
        internal void SetSelectedEditorAircraft(IEnumerable<SavedUnit> units) => _editorUi?.SetSelectedAircraft(units);
        internal void ClearSelectedEditorAircraft() => _editorUi?.ClearSelectedAircraft();

        // Track last override telemetry per aircraft UniqueName for diagnostics
        private readonly Dictionary<string, OverrideTelemetry> _telemetry = new Dictionary<string, OverrideTelemetry>(StringComparer.OrdinalIgnoreCase);

        internal class OverrideTelemetry
        {
            public string directiveId;
            public string aircraftName;
            public string chosenTarget;
            public string chosenWeapon;
            public float opportunity;
            public string status;
            public float lastUpdatedTime;
        }

        private void Awake()
        {
            Instance = this;
            Log = Logger;
            Log.LogInfo($"{PluginName} v{PluginVersion} loaded.");

            _editorUi = new EditorTargetingUI(this);

            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(MissionManagerSetMissionPatch));
            _harmony.PatchAll(typeof(CombatAiChooseHqTargetPatch));
            _harmony.PatchAll(typeof(CombatAiLookForBombingTargetsPatch));
            _harmony.PatchAll(typeof(CombatAiLookForMissileTargetsPatch));
            _harmony.PatchAll(typeof(AiPilotManageAltitudePatch));
            _harmony.PatchAll(typeof(AiPilotRunAttackModePatch));
            _harmony.PatchAll(typeof(AiPilotThreatAvoidancePatch));
            _harmony.PatchAll(typeof(AiPilotIgnoreThreatsPatch));
            _harmony.PatchAll(typeof(AutopilotPlaneFormationBankPatch));
            _harmony.PatchAll(typeof(AircraftOptionsSelectionPatch));

            // NOTE: Do NOT rely on MissionManager.onMissionLoad — Nuclear Option calls onMissionLoad.Clear()
            // on every scene transition (Editor <-> Playtest <-> MainMenu). MissionManagerSetMissionPatch
            // hooks MissionManager.SetMission directly so it survives all scene transitions permanently.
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

        private void OnMissionSaved(MissionKey key)
        {
            try
            {
                List<TargetingDirective> snapshot;
                lock (_lock)
                {
                    snapshot = _sidecarDirectives.ToList();
                }

                // Only write a sidecar if there are directives or an existing sidecar file needs updating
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
                    Log.LogInfo($"Auto-saved {snapshot.Count} AI targeting directive(s) to {outPath}");
                    _editorUi?.ShowToast($"Auto-saved AI targets: {Path.GetFileName(outPath)}");
                }
            }
            catch (Exception ex)
            {
                Log.LogError($"Failed to auto-save sidecar on mission save: {ex}");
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
                    // Check if user mission folder exists for this mission name
                    string userJson = MissionGroup.UserGroup.GetJsonPath(missionName);
                    string userDir = Path.GetDirectoryName(userJson);
                    if (!string.IsNullOrEmpty(userDir) && Directory.Exists(userDir))
                    {
                        outPath = Path.Combine(userDir, Path.GetFileNameWithoutExtension(userJson) + ".aitargets.json");
                    }
                    else
                    {
                        string configDir = Path.Combine(Paths.ConfigPath, "CustomAITargeting");
                        outPath = Path.Combine(configDir, SanitizeFileName(missionName) + ".aitargets.json");
                    }
                }

                List<TargetingDirective> snapshot;
                lock (_lock)
                {
                    snapshot = _sidecarDirectives.ToList();
                }

                WriteSidecarFile(outPath, missionName, snapshot);

                // Also sync to the canonical User Missions folder if outPath was an AutoSave/Temp editor path,
                // so changes made after Test Play are never lost when hosting from the Main Menu.
                try
                {
                    string userJson = MissionGroup.UserGroup.GetJsonPath(missionName);
                    string userDir = Path.GetDirectoryName(userJson);
                    if (!string.IsNullOrEmpty(userDir) && Directory.Exists(userDir))
                    {
                        string canonicalPath = Path.Combine(userDir, Path.GetFileNameWithoutExtension(userJson) + ".aitargets.json");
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
                Log.LogInfo($"Saved {snapshot.Count} AI targeting directive(s) to {outPath}");
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                Log.LogError($"Failed to save sidecar: {ex}");
                return false;
            }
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
                        sidecarPath = Path.Combine(dir, stem + ".aitargets.json");
                        return true;
                    }
                }
            }
            catch
            {
                // Fall back to config folder below
            }

            string name = !string.IsNullOrEmpty(key.Name) ? key.Name : fallbackMissionName;
            if (!string.IsNullOrEmpty(name))
            {
                string configDir = Path.Combine(Paths.ConfigPath, "CustomAITargeting");
                sidecarPath = Path.Combine(configDir, SanitizeFileName(name) + ".aitargets.json");
                return true;
            }
            return false;
        }

        private static void WriteSidecarFile(string path, string missionName, List<TargetingDirective> directives)
        {
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir))
            {
                Directory.CreateDirectory(dir);
            }
            var cfg = new SidecarConfig
            {
                missionName = missionName ?? "",
                directives = directives ?? new List<TargetingDirective>()
            };
            string json = JsonConvert.SerializeObject(cfg, Formatting.Indented);
            File.WriteAllText(path, json, Encoding.UTF8);
        }

        internal void OnMissionLoaded(Mission mission)
        {
            bool isNullMission = mission == null || mission == Mission.NullMission ||
                                 string.Equals(mission.Name, "NULL", StringComparison.OrdinalIgnoreCase);

            if (isNullMission)
            {
                lock (_lock)
                {
                    _telemetry.Clear();
                    // Keep _loadedMissionName / _editorDirty / _sidecarDirectives if dirty so Play-from-Editor
                    // (which briefly sets CurrentMission = NullMission during scene transition) preserves unsaved edits.
                    if (!_editorDirty)
                    {
                        _sidecarDirectives.Clear();
                        _loadedSidecarPath = null;
                        _loadedMissionName = null;
                    }
                }
                return;
            }

            // Preserve unsaved in-editor directives when clicking "Play / Test Mission" on the same mission
            bool keepUnsavedEditorDirectives = false;
            lock (_lock)
            {
                if (_editorDirty &&
                    !string.IsNullOrEmpty(_loadedMissionName) &&
                    string.Equals(_loadedMissionName, mission.Name, StringComparison.OrdinalIgnoreCase) &&
                    _sidecarDirectives.Count > 0)
                {
                    keepUnsavedEditorDirectives = true;
                }

                _telemetry.Clear();
                if (!keepUnsavedEditorDirectives)
                {
                    _sidecarDirectives.Clear();
                    _loadedSidecarPath = null;
                    _editorDirty = false;
                }
                _loadedMissionName = mission.Name;
            }

            if (keepUnsavedEditorDirectives)
            {
                Log.LogInfo($"Carrying {_sidecarDirectives.Count} unsaved editor directive(s) into '{mission.Name}'.");
                return;
            }

            TryLoadSidecarForMission(mission);
        }

        internal bool TryLoadSidecarForMission(Mission mission)
        {
            if (mission == null) return false;

            var candidatePaths = new List<string>();

            // 1. Check alongside mission JSON on disk if available
            try
            {
                if (mission.LoadKey.HasValue && mission.LoadKey.Value.Group != null)
                {
                    if (mission.LoadKey.Value.Group.TryGetFilePath(mission.LoadKey.Value, out string missionPath) &&
                        !string.IsNullOrEmpty(missionPath))
                    {
                        string dir = Path.GetDirectoryName(missionPath);
                        string stem = Path.GetFileNameWithoutExtension(missionPath);
                        if (!string.IsNullOrEmpty(dir))
                        {
                            candidatePaths.Add(Path.Combine(dir, stem + ".aitargets.json"));
                            candidatePaths.Add(Path.Combine(dir, "aitargets.json"));
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log.LogWarning($"Could not resolve mission file path for sidecar lookup: {ex.Message}");
            }

            // 2. Check User Missions folder for matching mission name (handles "Test Mission" temp copies)
            if (!string.IsNullOrEmpty(mission.Name))
            {
                try
                {
                    string userJson = MissionGroup.UserGroup.GetJsonPath(mission.Name);
                    string userDir = Path.GetDirectoryName(userJson);
                    string userStem = Path.GetFileNameWithoutExtension(userJson);
                    if (!string.IsNullOrEmpty(userDir) && !string.IsNullOrEmpty(userStem))
                    {
                        candidatePaths.Add(Path.Combine(userDir, userStem + ".aitargets.json"));
                        candidatePaths.Add(Path.Combine(userDir, "aitargets.json"));
                    }
                }
                catch { }
            }

            // 3. Check BepInEx/config/CustomAITargeting/<MissionName>.aitargets.json
            string configDir = Path.Combine(Paths.ConfigPath, "CustomAITargeting");
            if (!string.IsNullOrEmpty(mission.Name))
            {
                string safeName = SanitizeFileName(mission.Name);
                candidatePaths.Add(Path.Combine(configDir, safeName + ".aitargets.json"));
            }

            foreach (string path in candidatePaths.Distinct(StringComparer.OrdinalIgnoreCase))
            {
                if (File.Exists(path))
                {
                    try
                    {
                        string json = File.ReadAllText(path, Encoding.UTF8);
                        var cfg = JsonConvert.DeserializeObject<SidecarConfig>(json);
                        if (cfg != null && cfg.directives != null)
                        {
                            lock (_lock)
                            {
                                _sidecarDirectives.Clear();
                                _sidecarDirectives.AddRange(cfg.directives);
                                _loadedSidecarPath = path;
                                _loadedMissionName = mission.Name;
                            }
                            Log.LogInfo($"Loaded {cfg.directives.Count} custom AI targeting directive(s) from {path}");
                            return true;
                        }
                    }
                    catch (Exception ex)
                    {
                        Log.LogError($"Failed to parse sidecar file '{path}': {ex}");
                    }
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

        internal TargetingDirective FindMatchingDirective(Aircraft aircraft)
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
                // Runtime overrides take precedence over sidecar rules
                foreach (var d in _runtimeDirectives)
                {
                    if (Matches(d, unitName, groupName)) return d;
                }
                foreach (var d in _sidecarDirectives)
                {
                    if (Matches(d, unitName, groupName)) return d;
                }
            }

            return null;
        }

        internal bool TryGetFormationRole(Aircraft aircraft, TargetingDirective directive, out Aircraft leader, out int slotIndex, out int totalMembers)
        {
            leader = null;
            slotIndex = -1;
            totalMembers = 0;

            if (aircraft == null || directive == null || !directive.flyInFormation || UnitRegistry.allAircraft == null)
            {
                return false;
            }

            var members = new List<Aircraft>();
            foreach (var ac in UnitRegistry.allAircraft)
            {
                if (ac == null || ac.disabled || ac.Player != null) continue;
                if (ac.NetworkHQ != aircraft.NetworkHQ) continue;
                if (FindMatchingDirective(ac) == directive)
                {
                    members.Add(ac);
                }
            }

            if (members.Count < 2)
            {
                return false;
            }

            // Deterministic ordering: unitNames list order first, then UniqueName alphabetically
            members.Sort((a, b) =>
            {
                int idxA = IndexInUnitNames(directive, a.UniqueName);
                int idxB = IndexInUnitNames(directive, b.UniqueName);
                if (idxA != idxB) return idxA.CompareTo(idxB);
                return string.Compare(a.UniqueName ?? a.unitName ?? "", b.UniqueName ?? b.unitName ?? "", StringComparison.OrdinalIgnoreCase);
            });

            totalMembers = members.Count;
            leader = members[0];
            slotIndex = members.IndexOf(aircraft);
            return slotIndex >= 0;
        }

        private static int IndexInUnitNames(TargetingDirective directive, string uniqueName)
        {
            if (directive?.unitNames == null || string.IsNullOrEmpty(uniqueName)) return int.MaxValue;
            for (int i = 0; i < directive.unitNames.Count; i++)
            {
                if (string.Equals(directive.unitNames[i], uniqueName, StringComparison.OrdinalIgnoreCase))
                    return i;
            }
            return int.MaxValue;
        }

        internal static Vector3 ComputeFormationSlotOffset(string shape, int slotIndex, float spacing)
        {
            if (slotIndex <= 0) return Vector3.zero;
            float s = Mathf.Clamp(spacing, 60f, 1500f);
            string normalized = (shape ?? "Vee").Trim();

            if (normalized.Equals("EchelonRight", StringComparison.OrdinalIgnoreCase))
            {
                return new Vector3(slotIndex * s, slotIndex * 12f, -slotIndex * s * 0.7f);
            }
            if (normalized.Equals("EchelonLeft", StringComparison.OrdinalIgnoreCase))
            {
                return new Vector3(-slotIndex * s, slotIndex * 12f, -slotIndex * s * 0.7f);
            }
            if (normalized.Equals("LineAbreast", StringComparison.OrdinalIgnoreCase))
            {
                float side = (slotIndex % 2 == 1) ? 1f : -1f;
                int rank = (slotIndex + 1) / 2;
                return new Vector3(side * rank * s, rank * 10f, 0f);
            }
            if (normalized.Equals("Trail", StringComparison.OrdinalIgnoreCase))
            {
                return new Vector3(0f, slotIndex * 20f, -slotIndex * s * 1.4f);
            }

            // Default: "Vee" (bomber V / finger-four with vertical step-up to prevent collisions)
            float vSide = (slotIndex % 2 == 1) ? 1f : -1f;
            int vRank = (slotIndex + 1) / 2;
            return new Vector3(vSide * vRank * s, vRank * 15f, -vRank * s * 0.85f);
        }

        private static bool Matches(TargetingDirective d, string unitName, string groupName)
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

        internal bool TryComputeCustomTarget(
            Aircraft aircraft,
            float bravery,
            List<WeaponStation> stationList,
            out CombatAI.TargetSearchResults customResult)
        {
            customResult = default;

            var directive = FindMatchingDirective(aircraft);
            if (directive == null || directive.targets == null || directive.targets.Count == 0)
            {
                return false;
            }

            string acKey = !string.IsNullOrEmpty(aircraft.UniqueName) ? aircraft.UniqueName : aircraft.unitName;

            // Resolve candidate live enemy units in priority order
            var candidateUnits = ResolveOrderedTargetUnits(aircraft, directive.targets);
            if (candidateUnits.Count == 0)
            {
                bool rtb = directive.ignoreAllThreats || !directive.fallbackToVanilla;
                RecordTelemetry(acKey, directive.id, null, null, 0f, rtb ? "all_targets_destroyed_rtb" : "all_targets_destroyed_fallback_vanilla");
                if (!rtb)
                {
                    return false;
                }
                customResult = new CombatAI.TargetSearchResults(null, null, 0f, true, false);
                return true;
            }

            // Check if any non-cargo weapon station has ammo
            bool anyAmmo = false;
            if (stationList != null)
            {
                foreach (var st in stationList)
                {
                    if (st != null && !st.Cargo && st.Ammo > 0)
                    {
                        if (!st.WeaponInfo.energy || aircraft.GetPowerSupply().GetCharge() >= 0.6f)
                        {
                            anyAmmo = true;
                            break;
                        }
                    }
                }
            }

            if (!anyAmmo)
            {
                bool rtb = directive.ignoreAllThreats || !directive.fallbackToVanilla;
                RecordTelemetry(acKey, directive.id, null, null, 0f, rtb ? "out_of_ammo_rtb" : "out_of_ammo_fallback_vanilla");
                if (!rtb)
                {
                    return false;
                }
                customResult = new CombatAI.TargetSearchResults(null, null, 0f, true, false);
                return true;
            }

            // Spread multi-ship formations deterministically across the target list when multiple targets exist
            int startOffset = GetAircraftTargetOffset(aircraft, directive, candidateUnits.Count);

            // Evaluate each target in priority order (rotated by startOffset); pick the first target with a compatible weapon
            for (int i = 0; i < candidateUnits.Count; i++)
            {
                Unit target = candidateUnits[(startOffset + i) % candidateUnits.Count];
                TrackingInfo tracking = EnsureTracking(aircraft.NetworkHQ, target, directive.preBriefedIntel);
                if (tracking == null)
                {
                    continue;
                }

                float dist = FastMath.Distance(tracking.GetPosition(), aircraft.GlobalPosition());
                WeaponStation bestStation = null;
                float bestScore = 0f;
                float bestOpp = 0f;
                bool waitingAllied = false;

                foreach (var station in stationList)
                {
                    if (station == null || station.Cargo || station.Ammo <= 0)
                        continue;
                    if (station.WeaponInfo.energy && aircraft.GetPowerSupply().GetCharge() < 0.6f)
                        continue;

                    var ot = CombatAI.AnalyzeTarget(station, aircraft, tracking, out bool waiting, 0f, dist, 100f);
                    float opp = ot.opportunity;
                    float threat = ot.threat;

                    // If vanilla rejected only because allied attacks are already in flight, allow override when configured
                    if (waiting && directive.ignoreAlliedSaturation)
                    {
                        opp = ComputeDirectOpportunity(station, aircraft, target, dist);
                    }
                    else if (waiting)
                    {
                        waitingAllied = true;
                    }

                    if (opp <= 0f)
                        continue;

                    float score = opp * (1f + Mathf.Max(threat, 0f));
                    if (dist > station.WeaponInfo.targetRequirements.maxRange * 1.2f)
                    {
                        score *= 0.5f;
                    }

                    if (score > bestScore)
                    {
                        bestScore = score;
                        bestOpp = opp;
                        bestStation = station;
                    }
                }

                if (bestStation != null)
                {
                    // Ensure opportunity is positive enough so ApplyThreatAvoidance doesn't divide by ~0
                    float reportedOpp = Mathf.Max(bestOpp, 1f);
                    customResult = new CombatAI.TargetSearchResults(target, bestStation, reportedOpp, false, waitingAllied);
                    RecordTelemetry(
                        acKey,
                        directive.id,
                        !string.IsNullOrEmpty(target.UniqueName) ? target.UniqueName : target.unitName,
                        bestStation.WeaponInfo?.weaponName,
                        reportedOpp,
                        "override_active");
                    return true;
                }
            }

            // No compatible weapon for any remaining assigned target
            bool rtbNoWeapon = directive.ignoreAllThreats || !directive.fallbackToVanilla;
            RecordTelemetry(acKey, directive.id, null, null, 0f, rtbNoWeapon ? "no_compatible_weapon_rtb" : "no_compatible_weapon_fallback_vanilla");
            if (!rtbNoWeapon)
            {
                return false;
            }
            customResult = new CombatAI.TargetSearchResults(null, null, 0f, true, false);
            return true;
        }

        private static int GetAircraftTargetOffset(Aircraft aircraft, TargetingDirective directive, int targetCount)
        {
            if (targetCount <= 1 || aircraft == null || directive == null) return 0;
            int unitCount = directive.unitNames != null ? directive.unitNames.Count : 0;
            int groupCount = directive.groupNames != null ? directive.groupNames.Count : 0;

            // Single-aircraft directive: strictly respect the user's priority order (index 0 first)
            if (unitCount <= 1 && groupCount == 0)
            {
                return 0;
            }

            string acName = aircraft.UniqueName;
            if (!string.IsNullOrEmpty(acName) && unitCount > 1)
            {
                for (int i = 0; i < directive.unitNames.Count; i++)
                {
                    if (string.Equals(directive.unitNames[i], acName, StringComparison.OrdinalIgnoreCase))
                    {
                        return i % targetCount;
                    }
                }
            }
            if (!string.IsNullOrEmpty(acName))
            {
                return Math.Abs(StringComparer.OrdinalIgnoreCase.GetHashCode(acName)) % targetCount;
            }
            return 0;
        }

        internal bool TryOverrideBombingTargets(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            out int targetCount)
        {
            targetCount = 0;
            var directive = FindMatchingDirective(aircraft);
            if (directive == null || !directive.strictTargetsOnly || directive.targets == null || directive.targets.Count == 0)
            {
                return false;
            }

            var candidateUnits = ResolveOrderedTargetUnits(aircraft, directive.targets);
            if (candidateUnits.Count == 0)
            {
                return false; // Fall back to vanilla if all designated targets are already dead
            }

            float range = 200f + aircraft.radarAlt;
            var selected = new List<(Unit unit, int attacks)>();

            // Always prioritize currentTarget first if it is one of our designated targets
            if (currentTarget != null && !currentTarget.disabled && candidateUnits.Contains(currentTarget))
            {
                EnsureTracking(aircraft.NetworkHQ, currentTarget, directive.preBriefedIntel);
                int attacks = Mathf.Max(Mathf.CeilToInt(weaponStation.WeaponInfo.CalcAttacksNeeded(currentTarget)), 1);
                selected.Add((currentTarget, attacks));
            }

            foreach (Unit item in candidateUnits)
            {
                if (item == null || item.disabled || item == currentTarget) continue;
                if (currentTarget != null && FastMath.OutOfRange(item.transform.position, currentTarget.transform.position, range))
                    continue;

                TrackingInfo tracking = EnsureTracking(aircraft.NetworkHQ, item, directive.preBriefedIntel);
                if (tracking == null) continue;

                float opp = CombatAI.AnalyzeTarget(weaponStation, aircraft, tracking, out bool waiting, 1000f, -1f, 100f).opportunity;
                if (opp <= 0f && !(waiting && directive.ignoreAlliedSaturation)) continue;

                int attacks = Mathf.Max(Mathf.CeilToInt(weaponStation.WeaponInfo.CalcAttacksNeeded(item)), 1);
                selected.Add((item, attacks));
            }

            if (selected.Count == 0 && currentTarget != null && !currentTarget.disabled)
            {
                EnsureTracking(aircraft.NetworkHQ, currentTarget, directive.preBriefedIntel);
                selected.Add((currentTarget, 1));
            }

            // Round-robin distribute bombs strictly across our designated targets (primary target first)
            int remainingTotal = selected.Sum(s => s.attacks);
            var counts = selected.Select(s => s.attacks).ToArray();
            while (remainingTotal > 0 && outTargets.Count < 128)
            {
                for (int i = 0; i < selected.Count && outTargets.Count < 128; i++)
                {
                    if (counts[i] > 0)
                    {
                        outTargets.Add(selected[i].unit);
                        counts[i]--;
                        remainingTotal--;
                    }
                }
            }

            targetCount = selected.Count;
            return true;
        }

        internal bool TryOverrideMissileTargets(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            out int targetCount)
        {
            targetCount = 0;
            var directive = FindMatchingDirective(aircraft);
            if (directive == null || !directive.strictTargetsOnly || directive.targets == null || directive.targets.Count == 0)
            {
                return false;
            }

            var candidateUnits = ResolveOrderedTargetUnits(aircraft, directive.targets);
            if (candidateUnits.Count == 0)
            {
                return false;
            }

            float minAlignment = weaponStation.WeaponInfo.targetRequirements.minAlignment;
            float maxRange = weaponStation.WeaponInfo.targetRequirements.maxRange;
            GlobalPosition acPos = aircraft.GlobalPosition();
            int maxTargets = weaponStation.WeaponInfo.laserGuided ? aircraft.GetLaserDesignator().GetMaxTargets() : 16;

            var selected = new List<(Unit unit, int attacks)>();

            if (currentTarget != null && !currentTarget.disabled && candidateUnits.Contains(currentTarget))
            {
                EnsureTracking(aircraft.NetworkHQ, currentTarget, directive.preBriefedIntel);
                int attacks = Mathf.Max(Mathf.FloorToInt(weaponStation.WeaponInfo.CalcAttacksNeeded(currentTarget)), 1);
                selected.Add((currentTarget, attacks));
            }

            foreach (Unit item in candidateUnits)
            {
                if (selected.Count >= maxTargets) break;
                if (item == null || item.disabled || item == currentTarget) continue;

                TrackingInfo tracking = EnsureTracking(aircraft.NetworkHQ, item, directive.preBriefedIntel);
                if (tracking == null) continue;

                if (Vector3.Angle(item.transform.position - aircraft.transform.position, aircraft.transform.forward) >= minAlignment)
                    continue;
                if (!FastMath.InRange(acPos, tracking.lastKnownPosition, maxRange))
                    continue;
                if (weaponStation.WeaponInfo.targetRequirements.lineOfSight && !item.LineOfSight(aircraft.transform.position, 1000f))
                    continue;

                float opp = CombatAI.AnalyzeTarget(weaponStation, aircraft, tracking, out bool waiting).opportunity;
                if (opp <= 0f && !(waiting && directive.ignoreAlliedSaturation)) continue;

                int attacks = Mathf.Max(Mathf.FloorToInt(weaponStation.WeaponInfo.CalcAttacksNeeded(item)), 1);
                if (!directive.ignoreAlliedSaturation)
                {
                    attacks -= tracking.missileAttacks;
                }
                if (attacks > 0)
                {
                    selected.Add((item, attacks));
                }
            }

            int remainingTotal = selected.Sum(s => s.attacks);
            var counts = selected.Select(s => s.attacks).ToArray();
            while (remainingTotal > 0 && outTargets.Count < 128)
            {
                for (int i = 0; i < selected.Count && outTargets.Count < 128; i++)
                {
                    if (counts[i] > 0)
                    {
                        outTargets.Add(selected[i].unit);
                        counts[i]--;
                        remainingTotal--;
                    }
                }
            }

            targetCount = selected.Count;
            return true;
        }

        private static float ComputeDirectOpportunity(WeaponStation station, Aircraft aircraft, Unit target, float dist)
        {
            var req = station.WeaponInfo.targetRequirements;
            var ot = station.CalcOpportunityThreat(target.definition, aircraft);
            float opp = ot.opportunity;
            if (opp <= 0f) return 0f;

            float minAlt = req.minAltitude * dist / Mathf.Max(req.maxRange, 1f);
            if (target.radarAlt < minAlt || target.radarAlt > req.maxAltitude) return 0f;
            if (target.speed > req.maxSpeed) return 0f;
            if (req.minIR > 0f && !target.HasIRSignature()) return 0f;
            if (req.minRadar > 0f && !target.HasRadarEmission()) return 0f;
            if (station.WeaponInfo.armorTierEffectiveness < target.definition.armorTier) return 0f;

            opp *= Mathf.Lerp(1f, 0f, dist / (req.maxRange * 100f));
            opp *= 1f + Mathf.Sqrt(target.definition.value) * 0.01f;
            return opp;
        }

        private static TrackingInfo EnsureTracking(FactionHQ hq, Unit target, bool preBriefedIntel)
        {
            if (hq == null || target == null || target.disabled) return null;

            if (hq.trackingDatabase.TryGetValue(target.persistentID, out TrackingInfo existing))
            {
                if (preBriefedIntel && !hq.IsTargetPositionAccurate(target, 100f))
                {
                    existing.UpdateInfo(target.GlobalPosition());
                }
                return existing;
            }

            if (!preBriefedIntel)
            {
                return null;
            }

            // Server-only tracking entry so AI can navigate and release weapons without requiring custom RPCs
            var info = new TrackingInfo(target);
            hq.trackingDatabase[target.persistentID] = info;
            target.onDisableUnit += hq.DeregisterTrackedUnit;
            return info;
        }

        private static List<Unit> ResolveOrderedTargetUnits(Aircraft aircraft, List<string> targetSpecs)
        {
            var results = new List<Unit>();
            var seen = new HashSet<PersistentID>();
            FactionHQ myHq = aircraft.NetworkHQ;
            GlobalPosition acPos = aircraft.GlobalPosition();

            foreach (string raw in targetSpecs)
            {
                if (string.IsNullOrWhiteSpace(raw)) continue;
                string spec = raw.Trim();

                if (spec.StartsWith("airbase:", StringComparison.OrdinalIgnoreCase))
                {
                    string abName = spec.Substring("airbase:".Length).Trim();
                    AddAirbaseTargets(abName, myHq, acPos, results, seen);
                    continue;
                }

                if (spec.StartsWith("group:", StringComparison.OrdinalIgnoreCase))
                {
                    string grpName = spec.Substring("group:".Length).Trim();
                    AddGroupTargets(grpName, myHq, results, seen);
                    continue;
                }

                // Try exact Unit UniqueName first
                if (UnitRegistry.TryGetUnit(spec, out Unit unit) && IsValidEnemy(unit, myHq))
                {
                    if (seen.Add(unit.persistentID))
                    {
                        results.Add(unit);
                    }
                    continue;
                }

                // Fallback: try Airbase UniqueName
                if (AddAirbaseTargets(spec, myHq, acPos, results, seen))
                {
                    continue;
                }

                // Fallback: try UnitGroup UniqueName
                AddGroupTargets(spec, myHq, results, seen);
            }

            return results;
        }

        private static bool AddAirbaseTargets(string airbaseName, FactionHQ myHq, GlobalPosition acPos, List<Unit> results, HashSet<PersistentID> seen)
        {
            if (string.IsNullOrEmpty(airbaseName)) return false;

            Airbase ab = null;
            if (!FactionRegistry.airbaseLookup.TryGetValue(airbaseName, out ab))
            {
                foreach (var kv in FactionRegistry.airbaseLookup)
                {
                    if (string.Equals(kv.Key, airbaseName, StringComparison.OrdinalIgnoreCase))
                    {
                        ab = kv.Value;
                        break;
                    }
                }
            }

            if (ab == null) return false;

            // Prioritize tower first if it is an enemy building, then remaining buildings by strategic value & proximity
            if (ab.MapTower != null && IsValidEnemy(ab.MapTower, myHq) && seen.Add(ab.MapTower.persistentID))
            {
                results.Add(ab.MapTower);
            }

            if (ab.buildings != null)
            {
                var liveBuildings = ab.buildings
                    .Where(b => IsValidEnemy(b, myHq) && !seen.Contains(b.persistentID))
                    .OrderByDescending(b => b.definition != null ? b.definition.value : 0f)
                    .ThenBy(b => FastMath.SquareDistance(b.GlobalPosition(), acPos));

                foreach (var b in liveBuildings)
                {
                    if (seen.Add(b.persistentID))
                    {
                        results.Add(b);
                    }
                }
            }

            return true;
        }

        private static bool AddGroupTargets(string groupName, FactionHQ myHq, List<Unit> results, HashSet<PersistentID> seen)
        {
            if (!UnitGroupRegistry.TryGetGroup(groupName, out UnitGroup grp) || grp == null)
                return false;

            foreach (var kv in grp.members)
            {
                Unit u = kv.Value.unit;
                if (IsValidEnemy(u, myHq) && seen.Add(u.persistentID))
                {
                    results.Add(u);
                }
            }
            return true;
        }

        private static bool IsValidEnemy(Unit unit, FactionHQ myHq)
        {
            return unit != null && !unit.disabled && unit.NetworkHQ != null && unit.NetworkHQ != myHq;
        }

        private void RecordTelemetry(string aircraftName, string directiveId, string target, string weapon, float opp, string status)
        {
            if (string.IsNullOrEmpty(aircraftName)) return;
            bool changed = false;
            lock (_lock)
            {
                if (!_telemetry.TryGetValue(aircraftName, out var prev) ||
                    prev.chosenTarget != (target ?? "") ||
                    prev.chosenWeapon != (weapon ?? "") ||
                    prev.status != (status ?? ""))
                {
                    changed = true;
                }
                _telemetry[aircraftName] = new OverrideTelemetry
                {
                    directiveId = directiveId ?? "",
                    aircraftName = aircraftName,
                    chosenTarget = target ?? "",
                    chosenWeapon = weapon ?? "",
                    opportunity = opp,
                    status = status ?? "",
                    lastUpdatedTime = Time.timeSinceLevelLoad
                };
            }
            if (changed)
            {
                Log?.LogInfo($"[Directive:{directiveId}] {aircraftName} -> status={status}, target={target ?? "(none)"}, weapon={weapon ?? "(none)"}, opp={opp:F2}");
            }
        }

        // ---- ModdingApi Commands for live testing & inspection ----

        private void TryRegisterCommands()
        {
            if (!DedicatedServerCommands.Register("ai-target-status", HandleStatus))
            {
                return;
            }
            DedicatedServerCommands.Register("ai-target-set", HandleSet);
            DedicatedServerCommands.Register("ai-target-clear", HandleClear);
            DedicatedServerCommands.Register("ai-target-reload", HandleReload);
            _commandsRegistered = true;
            Log.LogInfo("Registered ai-target-* test commands on DedicatedServerCommands.");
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
            List<TargetingDirective> sidecarCopy;
            List<TargetingDirective> runtimeCopy;
            Dictionary<string, OverrideTelemetry> telemetryCopy;
            string sidecarPath;
            string missionName;

            lock (_lock)
            {
                sidecarCopy = _sidecarDirectives.ToList();
                runtimeCopy = _runtimeDirectives.ToList();
                telemetryCopy = new Dictionary<string, OverrideTelemetry>(_telemetry, StringComparer.OrdinalIgnoreCase);
                sidecarPath = _loadedSidecarPath;
                missionName = _loadedMissionName ?? MissionManager.CurrentMission?.Name;
            }

            var liveAircraft = new List<object>();
            if (UnitRegistry.allAircraft != null)
            {
                foreach (var ac in UnitRegistry.allAircraft)
                {
                    if (ac == null || ac.disabled || ac.Player != null) continue;
                    var d = FindMatchingDirective(ac);
                    if (d == null && args.Count == 0) continue;

                    string pilotState = (ac.pilots != null && ac.pilots.Length > 0 && ac.pilots[0] != null)
                        ? ac.pilots[0].GetCurrentState()
                        : "none";
                    var targetList = ac.weaponManager != null ? ac.weaponManager.GetTargetList() : null;
                    string currentTargetName = (targetList != null && targetList.Count > 0 && targetList[0] != null)
                        ? (!string.IsNullOrEmpty(targetList[0].UniqueName) ? targetList[0].UniqueName : targetList[0].unitName)
                        : "";
                    string currentWeapon = ac.weaponManager?.currentWeaponStation?.WeaponInfo?.weaponName ?? "";
                    int totalAmmo = ac.weaponStations != null ? ac.weaponStations.Where(s => !s.Cargo).Sum(s => s.Ammo) : 0;

                    telemetryCopy.TryGetValue(ac.UniqueName ?? ac.unitName ?? "", out var tel);

                    liveAircraft.Add(new
                    {
                        uniqueName = ac.UniqueName,
                        unitName = ac.unitName,
                        type = ac.definition?.jsonKey,
                        faction = ac.NetworkHQ?.faction?.factionName,
                        radarAlt = Math.Round(ac.radarAlt, 1),
                        speed = Math.Round(ac.speed, 1),
                        pilotState,
                        currentTarget = currentTargetName,
                        currentWeapon,
                        totalAmmo,
                        matchedDirective = d?.id,
                        telemetry = tel
                    });
                }
            }

            return JsonOk(new
            {
                ok = true,
                pluginVersion = PluginVersion,
                missionName,
                loadedSidecarPath = sidecarPath,
                sidecarDirectiveCount = sidecarCopy.Count,
                runtimeDirectiveCount = runtimeCopy.Count,
                runtimeDirectives = runtimeCopy,
                trackedAircraft = liveAircraft
            });
        });

        // Usage: ai-target-set <unitOrGroupName> <target1,target2,...> [minAlt] [ignoreThreat(0|1)] [isGroup(0|1)]
        private CommandResponse HandleSet(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 2)
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: ai-target-set <unitOrGroup> <target1[,target2]> [minAlt] [ignoreThreat(0|1)] [isGroup(0|1)]");
            }

            string subject = args[0].Trim();
            var targets = args[1].Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries).Select(s => s.Trim()).ToList();
            float minAlt = 0f;
            if (args.Count >= 3) float.TryParse(args[2], NumberStyles.Float, CultureInfo.InvariantCulture, out minAlt);
            bool ignoreThreat = args.Count >= 4 && (args[3] == "1" || args[3].Equals("true", StringComparison.OrdinalIgnoreCase));
            bool isGroup = args.Count >= 5 && (args[4] == "1" || args[4].Equals("true", StringComparison.OrdinalIgnoreCase));

            var directive = new TargetingDirective
            {
                id = "runtime:" + subject,
                unitNames = isGroup ? new List<string>() : new List<string> { subject },
                groupNames = isGroup ? new List<string> { subject } : new List<string>(),
                targets = targets,
                preBriefedIntel = true,
                ignoreAlliedSaturation = true,
                ignoreThreatAvoidance = ignoreThreat,
                minIngressAltitude = minAlt,
                releaseDistance = 6000f,
                fallbackToVanilla = true,
                isRuntimeOverride = true
            };

            lock (_lock)
            {
                _runtimeDirectives.RemoveAll(d => string.Equals(d.id, directive.id, StringComparison.OrdinalIgnoreCase));
                _runtimeDirectives.Add(directive);
            }

            Log.LogInfo($"Set runtime AI targeting directive '{directive.id}' -> [{string.Join(", ", targets)}] (minAlt={minAlt}, ignoreThreat={ignoreThreat})");
            return JsonOk(new { ok = true, directive });
        });

        private CommandResponse HandleClear(IReadOnlyList<string> args) => RunMain(() =>
        {
            int removed;
            lock (_lock)
            {
                if (args != null && args.Count >= 1 && !string.IsNullOrWhiteSpace(args[0]))
                {
                    string key = args[0].Trim();
                    removed = _runtimeDirectives.RemoveAll(d =>
                        string.Equals(d.id, key, StringComparison.OrdinalIgnoreCase) ||
                        string.Equals(d.id, "runtime:" + key, StringComparison.OrdinalIgnoreCase));
                }
                else
                {
                    removed = _runtimeDirectives.Count;
                    _runtimeDirectives.Clear();
                }
            }
            return JsonOk(new { ok = true, removed });
        });

        private CommandResponse HandleReload(IReadOnlyList<string> args) => RunMain(() =>
        {
            bool loaded = TryLoadSidecarForMission(MissionManager.CurrentMission);
            return JsonOk(new
            {
                ok = true,
                reloaded = loaded,
                loadedSidecarPath = _loadedSidecarPath,
                sidecarDirectiveCount = _sidecarDirectives.Count
            });
        });
    }

    // ---- Harmony Patches ----

    [HarmonyPatch(typeof(MissionManager), nameof(MissionManager.SetMission))]
    internal static class MissionManagerSetMissionPatch
    {
        private static void Postfix(Mission mission)
        {
            try
            {
                CustomAiTargetingPlugin.Instance?.OnMissionLoaded(mission);
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in MissionManager.SetMission postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(CombatAI), nameof(CombatAI.ChooseHQTarget))]
    internal static class CombatAiChooseHqTargetPatch
    {
        private static bool Prefix(
            Unit searcher,
            float bravery,
            List<WeaponStation> stationList,
            ref CombatAI.TargetSearchResults __result)
        {
            try
            {
                if (CustomAiTargetingPlugin.Instance == null) return true;
                if (!(searcher is Aircraft aircraft)) return true;
                if (!aircraft.IsServer || aircraft.Player != null || aircraft.NetworkHQ == null) return true;

                if (CustomAiTargetingPlugin.Instance.TryComputeCustomTarget(aircraft, bravery, stationList, out var custom))
                {
                    __result = custom;
                    return false; // Skip vanilla ChooseHQTarget
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in ChooseHQTarget prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(CombatAI), nameof(CombatAI.LookForBombingTargets))]
    internal static class CombatAiLookForBombingTargetsPatch
    {
        private static bool Prefix(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            ref int __result)
        {
            try
            {
                if (CustomAiTargetingPlugin.Instance == null || aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return true;

                if (CustomAiTargetingPlugin.Instance.TryOverrideBombingTargets(aircraft, currentTarget, weaponStation, outTargets, out int count))
                {
                    __result = count;
                    return false;
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in LookForBombingTargets prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(CombatAI), nameof(CombatAI.LookForMissileTargets))]
    internal static class CombatAiLookForMissileTargetsPatch
    {
        private static bool Prefix(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            ref int __result)
        {
            try
            {
                if (CustomAiTargetingPlugin.Instance == null || aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return true;

                if (CustomAiTargetingPlugin.Instance.TryOverrideMissileTargets(aircraft, currentTarget, weaponStation, outTargets, out int count))
                {
                    __result = count;
                    return false;
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in LookForMissileTargets prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "ManageAltitude")]
    internal static class AiPilotManageAltitudePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo TargetHeightField = AccessTools.Field(typeof(AIPilotCombatModes), "targetHeight");
        private static readonly FieldInfo TargetDistField = AccessTools.Field(typeof(AIPilotCombatModes), "targetDist");
        private static readonly FieldInfo CurrentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
        private static readonly FieldInfo EvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");

        private static float ComputeDampedClimbSlope(Aircraft aircraft, float altErrorMeters, float maxSlopeCap = 0.20f)
        {
            if (aircraft == null) return 0f;

            float vy = aircraft.rb != null ? aircraft.rb.linearVelocity.y : 0f;
            float speed = Mathf.Max(aircraft.speed, 80f);
            float mass = aircraft.rb != null ? aircraft.rb.mass : 15000f;
            float heaviness = Mathf.Clamp01((mass - 18000f) / 45000f);

            if (Mathf.Abs(altErrorMeters) < 6f && Mathf.Abs(vy) < 1.5f)
            {
                return 0f;
            }

            float kp = Mathf.Lerp(0.14f, 0.065f, heaviness);
            float maxVy = Mathf.Lerp(45f, 18f, heaviness);
            float desiredVy = Mathf.Clamp(altErrorMeters * kp, -maxVy, maxVy);

            float kd = Mathf.Lerp(0.65f, 1.15f, heaviness);
            float rawSlope = (desiredVy + kd * (desiredVy - vy)) / speed;

            float heavySlopeCap = Mathf.Lerp(maxSlopeCap, Mathf.Min(maxSlopeCap, 0.13f), heaviness);
            return Mathf.Clamp(rawSlope, -heavySlopeCap, heavySlopeCap);
        }

        private static float ComputeMslSafeError(Aircraft aircraft, float desiredAlt)
        {
            if (aircraft == null) return 0f;
            float terrainY = aircraft.GlobalPosition().y - aircraft.radarAlt;
            float targetY = Mathf.Max(desiredAlt, terrainY + 250f);
            return targetY - aircraft.GlobalPosition().y;
        }

        private static void Postfix(AIPilotCombatModes __instance)
        {
            try
            {
                if (CustomAiTargetingPlugin.Instance == null) return;
                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                var directive = CustomAiTargetingPlugin.Instance.FindMatchingDirective(aircraft);
                if (directive == null) return;

                var currentTarget = CurrentTargetField?.GetValue(__instance) as Unit;
                if (currentTarget == null || currentTarget.disabled) return;

                // Do not override altitude if actively evading a missile (EvadeMode.None == 0), unless ignoreAllThreats is enabled
                if (!directive.ignoreAllThreats)
                {
                    object evadeVal = EvadeModeField?.GetValue(__instance);
                    if (evadeVal != null && Convert.ToInt32(evadeVal) != 0) return;
                }

                // If Force Bombing Altitude is enabled and carrying/using bombs, hold bombingAltitude through the whole attack
                var weaponInfo = aircraft.weaponManager?.currentWeaponStation?.WeaponInfo;
                if (directive.forceBombingAltitude && directive.bombingAltitude > 0f &&
                    weaponInfo != null && (weaponInfo.bomb || weaponInfo.glideBomb))
                {
                    TargetHeightField?.SetValue(__instance, Mathf.Clamp(directive.bombingAltitude, 100f, 8000f));
                    return;
                }

                if (directive.minIngressAltitude <= 0f) return;

                float targetDist = TargetDistField != null ? (float)TargetDistField.GetValue(__instance) : 0f;
                if (targetDist > directive.releaseDistance)
                {
                    float currentHeight = TargetHeightField != null ? (float)TargetHeightField.GetValue(__instance) : 0f;
                    if (currentHeight < directive.minIngressAltitude)
                    {
                        TargetHeightField?.SetValue(__instance, directive.minIngressAltitude);
                    }
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in ManageAltitude postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "RunAttackMode")]
    internal static class AiPilotRunAttackModePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo DestinationField = AccessTools.Field(typeof(PilotBaseState), "destination");
        private static readonly FieldInfo ControlInputsField = AccessTools.Field(typeof(PilotBaseState), "controlInputs");
        private static readonly FieldInfo AttackModeField = AccessTools.Field(typeof(AIPilotCombatModes), "attackMode");
        private static readonly FieldInfo EvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");
        private static readonly FieldInfo TargetHeightField = AccessTools.Field(typeof(AIPilotCombatModes), "targetHeight");
        private static readonly FieldInfo FollowTerrainField = AccessTools.Field(typeof(AIPilotCombatModes), "followTerrain");
        private static readonly FieldInfo AimVelocityField = AccessTools.Field(typeof(AIPilotCombatModes), "aimVelocity");
        private static readonly FieldInfo AimEffortField = AccessTools.Field(typeof(AIPilotCombatModes), "aimEffort");
        private static readonly FieldInfo CurrentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
        private static readonly FieldInfo CurrentWeaponInfoField = AccessTools.Field(typeof(AIPilotCombatModes), "currentWeaponInfo");

        // AIPilotCombatModes.AttackMode enum values:
        // 0 = FlyingToTarget, 3 = NoTarget, 4 = Bombing, 5 = GlideBombing
        private const int ModeFlyingToTarget = 0;
        private const int ModeNoTarget = 3;
        private const int ModeBombing = 4;
        private const int ModeGlideBombing = 5;

        private static float ComputeDampedClimbSlope(Aircraft aircraft, float altErrorMeters, float maxSlopeCap = 0.20f)
        {
            if (aircraft == null) return 0f;

            float vy = aircraft.rb != null ? aircraft.rb.linearVelocity.y : 0f;
            float speed = Mathf.Max(aircraft.speed, 80f);
            float mass = aircraft.rb != null ? aircraft.rb.mass : 15000f;
            float heaviness = Mathf.Clamp01((mass - 18000f) / 45000f);

            if (Mathf.Abs(altErrorMeters) < 6f && Mathf.Abs(vy) < 1.5f)
            {
                return 0f;
            }

            float kp = Mathf.Lerp(0.14f, 0.065f, heaviness);
            float maxVy = Mathf.Lerp(45f, 18f, heaviness);
            float desiredVy = Mathf.Clamp(altErrorMeters * kp, -maxVy, maxVy);

            float kd = Mathf.Lerp(0.65f, 1.15f, heaviness);
            float rawSlope = (desiredVy + kd * (desiredVy - vy)) / speed;

            float heavySlopeCap = Mathf.Lerp(maxSlopeCap, Mathf.Min(maxSlopeCap, 0.13f), heaviness);
            return Mathf.Clamp(rawSlope, -heavySlopeCap, heavySlopeCap);
        }

        private static float ComputeMslSafeError(Aircraft aircraft, float desiredAlt)
        {
            if (aircraft == null) return 0f;
            float terrainY = aircraft.GlobalPosition().y - aircraft.radarAlt;
            float targetY = Mathf.Max(desiredAlt, terrainY + 250f);
            return targetY - aircraft.GlobalPosition().y;
        }

        private static void Postfix(AIPilotCombatModes __instance)
        {
            try
            {
                if (CustomAiTargetingPlugin.Instance == null) return;
                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                var directive = CustomAiTargetingPlugin.Instance.FindMatchingDirective(aircraft);
                if (directive == null) return;

                // Respect active missile evasion unless ignoreAllThreats is enabled
                if (!directive.ignoreAllThreats)
                {
                    object evadeVal = EvadeModeField?.GetValue(__instance);
                    if (evadeVal != null && Convert.ToInt32(evadeVal) != 0) return;
                }

                object modeObj = AttackModeField?.GetValue(__instance);
                if (modeObj == null) return;
                int mode = Convert.ToInt32(modeObj);

                var currentTarget = CurrentTargetField?.GetValue(__instance) as Unit;
                var weaponInfo = CurrentWeaponInfoField?.GetValue(__instance) as WeaponInfo;
                bool usingBombs = weaponInfo != null && (weaponInfo.bomb || weaponInfo.glideBomb);

                // 1. Force Bombing Altitude (applies to leader and solo aircraft; wingmen inherit leader's altitude + vertical step)
                if (directive.forceBombingAltitude && directive.bombingAltitude > 0f &&
                    currentTarget != null && !currentTarget.disabled && usingBombs)
                {
                    float desiredAlt = Mathf.Clamp(directive.bombingAltitude, 100f, 8000f);

                    if (mode == ModeFlyingToTarget)
                    {
                        TargetHeightField?.SetValue(__instance, desiredAlt);
                    }
                    else if (mode == ModeBombing || mode == ModeGlideBombing)
                    {
                        GlobalPosition acPos = aircraft.GlobalPosition();
                        GlobalPosition curDest = (GlobalPosition)DestinationField.GetValue(__instance);
                        Vector3 horiz = curDest - acPos;
                        horiz.y = 0f;
                        if (horiz.sqrMagnitude < 1f)
                        {
                            horiz = currentTarget.GlobalPosition() - acPos;
                            horiz.y = 0f;
                        }
                        Vector3 horizDir = horiz.sqrMagnitude > 0.001f ? horiz.normalized : aircraft.transform.forward;
                        horizDir.y = 0f;
                        if (horizDir.sqrMagnitude > 0.001f) horizDir.Normalize();

                        float altError = ComputeMslSafeError(aircraft, desiredAlt);
                        float climbSlope = ComputeDampedClimbSlope(aircraft, altError, 0.18f);
                        GlobalPosition levelDest = acPos + (horizDir + Vector3.up * climbSlope) * 3500f;

                        DestinationField?.SetValue(__instance, levelDest);
                        TargetHeightField?.SetValue(__instance, desiredAlt);
                        AimVelocityField?.SetValue(__instance, true);
                        bool tooLow = aircraft.radarAlt < 120f;
                        FollowTerrainField?.SetValue(__instance, tooLow);
                    }
                }

                // 2. Formation Flight Controller (leader cruises at 0.85 throttle; wingmen hold smooth pure-pursuit slots)
                if (directive.flyInFormation &&
                    (mode == ModeFlyingToTarget || mode == ModeBombing || mode == ModeGlideBombing || mode == ModeNoTarget) &&
                    CustomAiTargetingPlugin.Instance.TryGetFormationRole(aircraft, directive, out Aircraft leader, out int slotIndex, out int _))
                {
                    var inputs = ControlInputsField?.GetValue(__instance) as ControlInputs;

                    if (slotIndex == 0)
                    {
                        // Leader leaves throttle headroom so wingmen can smoothly match speed without lagging behind
                        if (inputs != null && aircraft.radarAlt > 150f)
                        {
                            inputs.throttle = Mathf.Min(inputs.throttle, 0.78f);
                        }
                        // Disable TerrainWaypoint jinking when high enough so the leader flies a rock-steady heading
                        if (aircraft.radarAlt > 250f && mode == ModeFlyingToTarget)
                        {
                            GlobalPosition acPos = aircraft.GlobalPosition();
                            GlobalPosition curDest = (GlobalPosition)DestinationField.GetValue(__instance);
                            Vector3 horiz = curDest - acPos;
                            horiz.y = 0f;
                            if (horiz.sqrMagnitude > 1f)
                            {
                                float targetH = TargetHeightField != null ? (float)TargetHeightField.GetValue(__instance) : aircraft.radarAlt;
                                float altErr = ComputeMslSafeError(aircraft, targetH);
                                float slope = ComputeDampedClimbSlope(aircraft, altErr, 0.18f);
                                DestinationField?.SetValue(__instance, acPos + (horiz.normalized + Vector3.up * slope) * 3500f);
                                FollowTerrainField?.SetValue(__instance, false);
                                AimVelocityField?.SetValue(__instance, true);
                            }
                        }
                    }
                    else if (leader != null && !leader.disabled && leader.radarAlt > 80f)
                    {
                        // Wingman: check if we need to briefly break off for final off-axis bomb alignment
                        bool allowFormation = true;
                        if ((mode == ModeBombing || mode == ModeGlideBombing) && currentTarget != null && !currentTarget.disabled)
                        {
                            Vector3 toTgt = currentTarget.GlobalPosition() - aircraft.GlobalPosition();
                            toTgt.y = 0f;
                            float horizDist = toTgt.magnitude;
                            Vector3 leaderFwdCheck = leader.rb != null && leader.rb.linearVelocity.sqrMagnitude > 100f
                                ? leader.rb.linearVelocity : leader.transform.forward;
                            leaderFwdCheck.y = 0f;
                            if (horizDist < 3500f && leaderFwdCheck.sqrMagnitude > 0.1f &&
                                Vector3.Angle(leaderFwdCheck, toTgt) > 8f)
                            {
                                allowFormation = false;
                            }
                        }

                        if (allowFormation)
                        {
                            GlobalPosition leaderPos = leader.GlobalPosition();
                            Vector3 leaderFwd = (leader.rb != null && leader.rb.linearVelocity.sqrMagnitude > 100f)
                                ? leader.rb.linearVelocity
                                : leader.transform.forward;
                            leaderFwd.y = 0f;
                            if (leaderFwd.sqrMagnitude < 0.001f) leaderFwd = Vector3.forward;
                            leaderFwd.Normalize();

                            Vector3 leaderRight = Vector3.Cross(Vector3.up, leaderFwd).normalized;
                            Vector3 localOffset = CustomAiTargetingPlugin.ComputeFormationSlotOffset(
                                directive.formationShape, slotIndex, directive.formationSpacing);

                            GlobalPosition slotPos = leaderPos
                                + leaderRight * localOffset.x
                                + Vector3.up * localOffset.y
                                + leaderFwd * localOffset.z;

                            GlobalPosition acPos = aircraft.GlobalPosition();
                            // Pure-pursuit lookahead point: prevents lateral hunting and wingtip collisions
                            float lookahead = Mathf.Max(aircraft.speed * 4f, 800f);
                            GlobalPosition aimPoint = slotPos + leaderFwd * lookahead;

                            // Smooth altitude control matching slotPos.y (with terrain floor safety)
                            float desiredY = slotPos.y;
                            float currentY = acPos.y;
                            float yErr = desiredY - currentY;
                            Vector3 toAim = aimPoint - acPos;
                            toAim.y = 0f;
                            Vector3 aimDir = toAim.sqrMagnitude > 0.001f ? toAim.normalized : leaderFwd;
                            float slope = ComputeDampedClimbSlope(aircraft, yErr, 0.18f);
                            GlobalPosition smoothDest = acPos + (aimDir + Vector3.up * slope) * 3500f;

                            DestinationField?.SetValue(__instance, smoothDest);
                            TargetHeightField?.SetValue(__instance, Mathf.Clamp(leader.radarAlt + localOffset.y, 120f, 8000f));
                            FollowTerrainField?.SetValue(__instance, aircraft.radarAlt < 150f);
                            AimVelocityField?.SetValue(__instance, true);
                            float massW = aircraft.rb != null ? aircraft.rb.mass : 15000f;
                            float heavyW = Mathf.Clamp01((massW - 18000f) / 45000f);
                            AimEffortField?.SetValue(__instance, Mathf.Lerp(0.38f, 0.25f, heavyW));

                            // Smooth throttle matching based on along-track error relative to slot
                            // Keep a minimum 0.60 throttle floor so heavy bombers at high altitude never bleed energy and fall behind
                            if (inputs != null)
                            {
                                float alongError = Vector3.Dot(slotPos - acPos, leaderFwd);
                                float matchedThrottle = Mathf.Clamp(0.78f + alongError * 0.002f, 0.60f, 1f);
                                inputs.throttle = matchedThrottle;
                            }
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in RunAttackMode postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AutopilotPlane), nameof(AutopilotPlane.AutoAim))]
    internal static class AutopilotPlaneFormationBankPatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(Autopilot), "aircraft");

        private static void Prefix(AutopilotPlane __instance, ref float bankAllowed, ref float effort)
        {
            try
            {
                if (CustomAiTargetingPlugin.Instance == null || __instance == null) return;
                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                var directive = CustomAiTargetingPlugin.Instance.FindMatchingDirective(aircraft);
                if (directive != null && directive.flyInFormation && aircraft.radarAlt > 100f)
                {
                    // Cap bank angle to 35 deg so heavy bombers in formation never roll violently left/right
                    bankAllowed = Mathf.Min(bankAllowed, 35f);
                    effort = Mathf.Min(effort, 0.45f);
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in AutopilotPlane.AutoAim prefix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "ApplyThreatAvoidance")]
    internal static class AiPilotThreatAvoidancePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");

        private static bool Prefix(AIPilotCombatModes __instance)
        {
            try
            {
                if (CustomAiTargetingPlugin.Instance == null) return true;
                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return true;

                var directive = CustomAiTargetingPlugin.Instance.FindMatchingDirective(aircraft);
                if (directive != null && (directive.ignoreThreatAvoidance || directive.ignoreAllThreats))
                {
                    return false; // Skip threat veering during ingress
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in ApplyThreatAvoidance prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes))]
    internal static class AiPilotIgnoreThreatsPatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo EvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");

        [HarmonyPatch("ChooseEvadeMode")]
        [HarmonyPrefix]
        private static bool ChooseEvadeModePrefix(AIPilotCombatModes __instance)
        {
            try
            {
                if (ShouldIgnoreAllThreats(__instance))
                {
                    // Force EvadeMode.None (0) so the aircraft never cuts throttle or dives/veers for missiles
                    if (EvadeModeField != null)
                    {
                        EvadeModeField.SetValue(__instance, Enum.ToObject(EvadeModeField.FieldType, 0));
                    }
                    return false;
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in ChooseEvadeMode prefix: {ex}");
            }
            return true;
        }

        [HarmonyPatch("AICombat_OnRadarWarning")]
        [HarmonyPrefix]
        private static bool OnRadarWarningPrefix(AIPilotCombatModes __instance)
        {
            try
            {
                if (ShouldIgnoreAllThreats(__instance))
                {
                    return false; // Do not drop altitude when painted by radar
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error in AICombat_OnRadarWarning prefix: {ex}");
            }
            return true;
        }

        private static bool ShouldIgnoreAllThreats(AIPilotCombatModes instance)
        {
            if (CustomAiTargetingPlugin.Instance == null || instance == null) return false;
            var aircraft = AircraftField?.GetValue(instance) as Aircraft;
            if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return false;
            var directive = CustomAiTargetingPlugin.Instance.FindMatchingDirective(aircraft);
            return directive != null && directive.ignoreAllThreats;
        }
    }

    [HarmonyPatch(typeof(AircraftOptions))]
    internal static class AircraftOptionsSelectionPatch
    {
        private static readonly FieldInfo TargetsField = AccessTools.Field(typeof(UnitPanelOptions), "targets");

        [HarmonyPatch("SetupInner")]
        [HarmonyPostfix]
        private static void SetupInnerPostfix(AircraftOptions __instance)
        {
            UpdateSelection(__instance);
        }

        [HarmonyPatch("OnTargetsChanged")]
        [HarmonyPostfix]
        private static void OnTargetsChangedPostfix(AircraftOptions __instance)
        {
            UpdateSelection(__instance);
        }

        [HarmonyPatch("Cleanup")]
        [HarmonyPostfix]
        private static void CleanupPostfix()
        {
            CustomAiTargetingPlugin.Instance?.ClearSelectedEditorAircraft();
        }

        private static void UpdateSelection(AircraftOptions instance)
        {
            try
            {
                if (CustomAiTargetingPlugin.Instance == null || instance == null) return;
                var multi = TargetsField?.GetValue(instance) as MultiSelect<SavedUnit>;
                if (multi != null && multi.Targets != null)
                {
                    CustomAiTargetingPlugin.Instance.SetSelectedEditorAircraft(multi.Targets);
                }
                else
                {
                    CustomAiTargetingPlugin.Instance.ClearSelectedEditorAircraft();
                }
            }
            catch (Exception ex)
            {
                CustomAiTargetingPlugin.Log?.LogError($"Error reading AircraftOptions selection: {ex}");
            }
        }
    }
}
