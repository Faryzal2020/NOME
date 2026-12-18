using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using BepInEx;
using HarmonyLib;
using Newtonsoft.Json;
using NuclearOption.ModdingApi;
using NuclearOption.SavedMission;
using NuclearOption.SceneLoading;
using RoadPathfinding;
using UnityEngine;

namespace NomeBridgePlugin
{
    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public class NomeBridgePlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.bridge";
        public const string PluginName = "NOME Bridge Plugin";
        public const string PluginVersion = "0.3.1";

        private Harmony _harmony;
        private bool _commandsRegistered;
        private bool _runnerHooked;
        private MissionRunner _hookedRunner;
        private volatile float _lastMissionTime;
        private readonly object _eventLock = new object();
        private readonly List<BridgeEvent> _events = new List<BridgeEvent>();
        private const int MaxEvents = 500;

        private readonly object _logLock = new object();
        private readonly List<LogEntry> _logs = new List<LogEntry>();
        private LogEntry _lastException;
        private const int MaxLogs = 500;
        private const int MaxStackTraceChars = 1200;
        private const int MaxLogsPayloadBytes = 105000;

        private readonly List<CommandMeta> _commandMetadata = new List<CommandMeta>();

        private class BridgeEvent
        {
            public string timestamp;
            public float missionTime;
            public string type;
            public string name;
            public string detail;
        }

        private class LogEntry
        {
            public string timestamp;
            public float missionTime;
            public string level;
            public string message;
            public string stackTrace;
        }

        private class CommandMeta
        {
            public string name;
            public bool readOnly;
            public string argsHint;
            public string description;
        }

        private void Awake()
        {
            Logger.LogInfo($"{PluginName} v{PluginVersion} loaded.");
            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(UnitFormationSetShapePatch));
            Application.logMessageReceivedThreaded += OnLogMessageReceivedThreaded;
            UnitRegistry.onUnitDisabled += OnUnitDisabled;
            TryRegisterCommands();
        }

        private void OnDestroy()
        {
            Application.logMessageReceivedThreaded -= OnLogMessageReceivedThreaded;
            UnitRegistry.onUnitDisabled -= OnUnitDisabled;
            _harmony?.UnpatchSelf();
            UnhookRunner();
        }

        private void OnLogMessageReceivedThreaded(string condition, string stackTrace, LogType type)
        {
            if (type != LogType.Error && type != LogType.Exception && type != LogType.Assert)
                return;

            string level = type == LogType.Exception ? "exception" : (type == LogType.Assert ? "assert" : "error");
            string trimmedStack = string.IsNullOrEmpty(stackTrace)
                ? ""
                : (stackTrace.Length > MaxStackTraceChars ? stackTrace.Substring(0, MaxStackTraceChars) + "...[truncated]" : stackTrace);

            var entry = new LogEntry
            {
                timestamp = DateTime.UtcNow.ToString("o"),
                missionTime = _lastMissionTime,
                level = level,
                message = condition ?? "",
                stackTrace = trimmedStack
            };

            lock (_logLock)
            {
                _logs.Add(entry);
                if (_logs.Count > MaxLogs)
                {
                    _logs.RemoveRange(0, _logs.Count - MaxLogs);
                }
                if (type == LogType.Exception || (condition != null && condition.IndexOf("Exception", StringComparison.OrdinalIgnoreCase) >= 0))
                {
                    _lastException = entry;
                }
            }
        }

        private static float SafeGetMissionTime()
        {
            if (!MissionManager.IsRunning || MissionManager.i == null) return 0f;
            try
            {
                return MissionManager.i.MissionTime;
            }
            catch
            {
                return 0f;
            }
        }

        private void Update()
        {
            _lastMissionTime = SafeGetMissionTime();
            if (!_commandsRegistered)
            {
                TryRegisterCommands();
            }

            var currentRunner = MissionManager.Runner;
            if (currentRunner != _hookedRunner)
            {
                UnhookRunner();
                if (currentRunner != null)
                {
                    _hookedRunner = currentRunner;
                    _hookedRunner.OnObjectiveStart += OnObjectiveStart;
                    _hookedRunner.OnObjectiveCompleted += OnObjectiveCompleted;
                    _runnerHooked = true;
                    AddEvent("runner_hooked", MissionManager.CurrentMission?.Name ?? "", "Attached to MissionRunner");
                }
            }
        }

        private void UnhookRunner()
        {
            if (_hookedRunner != null && _runnerHooked)
            {
                _hookedRunner.OnObjectiveStart -= OnObjectiveStart;
                _hookedRunner.OnObjectiveCompleted -= OnObjectiveCompleted;
            }
            _hookedRunner = null;
            _runnerHooked = false;
        }

        private void OnObjectiveStart(Objective obj)
        {
            if (obj == null) return;
            AddEvent("objective_started", obj.SavedObjective?.UniqueName ?? obj.ToString(), obj.SavedObjective?.ObjectiveTypeEnum.ToString() ?? "");
        }

        private void OnObjectiveCompleted(Objective obj)
        {
            if (obj == null) return;
            AddEvent("objective_completed", obj.SavedObjective?.UniqueName ?? obj.ToString(), obj.SavedObjective?.ObjectiveTypeEnum.ToString() ?? "");
        }

        private void OnUnitDisabled(Unit unit)
        {
            if (unit == null) return;
            AddEvent("unit_disabled", unit.UniqueName ?? unit.unitName ?? "", unit.definition?.jsonKey ?? "");
        }

        private void AddEvent(string type, string name, string detail)
        {
            float mTime = SafeGetMissionTime();
            lock (_eventLock)
            {
                _events.Add(new BridgeEvent
                {
                    timestamp = DateTime.UtcNow.ToString("o"),
                    missionTime = mTime,
                    type = type,
                    name = name,
                    detail = detail
                });
                if (_events.Count > MaxEvents)
                {
                    _events.RemoveRange(0, _events.Count - MaxEvents);
                }
            }
        }

        private void RegisterCmd(string name, ServerCommandCallback cb, bool readOnly, string argsHint, string description)
        {
            DedicatedServerCommands.Register(name, cb);
            _commandMetadata.Add(new CommandMeta
            {
                name = name,
                readOnly = readOnly,
                argsHint = argsHint,
                description = description
            });
        }

        private void TryRegisterCommands()
        {
            if (!DedicatedServerCommands.Register("nome-ping", HandlePing))
            {
                return;
            }

            _commandMetadata.Clear();
            _commandMetadata.Add(new CommandMeta
            {
                name = "nome-ping",
                readOnly = true,
                argsHint = "",
                description = "Plugin/mission/unit/encyclopedia health & status"
            });

            RegisterCmd("nome-export-encyclopedia", HandleExportEncyclopedia, false, "<outputJsonPath>", "Export live Encyclopedia catalog to JSON");
            RegisterCmd("nome-export-map-airbases", HandleExportMapAirbases, false, "<outputJsonPath>", "Export built-in airbases of loaded map into schemas/maps.json");
            RegisterCmd("nome-get-state", HandleGetState, true, "", "Mission state, LoadErrors, missionStartStatus, lastException, objectives");
            RegisterCmd("nome-get-events", HandleGetEvents, true, "[clear]", "Chronological objective and unit runtime event log");
            RegisterCmd("nome-get-logs", HandleGetLogs, true, "[jsonQuery]", "Captured Unity Error/Exception/Assert ring buffer");
            RegisterCmd("nome-list-commands", HandleListCommands, true, "", "List all registered NOME bridge commands and readOnly metadata");
            RegisterCmd("nome-list-units", HandleListUnits, true, "[jsonQuery]", "Query live UnitRegistry units with category/faction/spatial/paging filters");
            RegisterCmd("nome-spawn-unit", HandleSpawnUnit, false, "<typeJsonKey> <faction> <x> <y> <z> [uniqueName]", "Spawn live unit into running mission");
            RegisterCmd("nome-destroy-unit", HandleDestroyUnit, false, "<uniqueName>", "Disable/destroy live unit by UniqueName");
            RegisterCmd("nome-set-timescale", HandleSetTimescale, false, "<0.1..10.0>", "Set Unity Time.timeScale");
            RegisterCmd("nome-trigger-objective", HandleTriggerObjective, false, "<start|complete|stop> <uniqueName>", "Force-start, complete, or stop a live objective");
            RegisterCmd("nome-trigger-outcome", HandleTriggerOutcome, false, "<uniqueName>", "Manually trigger a live outcome");
            RegisterCmd("nome-start-mission", HandleStartMission, false, "", "Invoke MissionManager.StartMission()");
            RegisterCmd("nome-restart-mission", HandleRestartMission, false, "", "Invoke MissionManager.RestartMission()");
            RegisterCmd("nome-list-airbases", HandleListAirbases, true, "[faction|*]", "List live Airbase instances including attachedBuildings");
            RegisterCmd("nome-get-airbase-layout", HandleGetAirbaseLayout, true, "[airbase|*]", "Get live airbase runways, OBBs, taxiways, hangars, buildings");
            RegisterCmd("nome-list-maps", HandleListMaps, true, "", "List valid MapKeys and loaded map bounds/seaLevel/road counts");
            RegisterCmd("nome-sample-terrain", HandleSampleTerrain, true, "<jsonPairs>", "Batch sample terrain groundY, slope, water, runway/road flags");
            RegisterCmd("nome-check-placement", HandleCheckPlacement, true, "<jsonRequest>", "Physics OverlapBox + flatness + exclusion clearance check");
            RegisterCmd("nome-find-clear-ground", HandleFindClearGround, true, "<jsonRequest>", "Find verified collision-free ground placement coordinates");
            RegisterCmd("nome-list-roads", HandleListRoads, true, "[jsonQuery]", "Query map roads or naval seaLanes");
            RegisterCmd("nome-find-nearest-road", HandleFindNearestRoad, true, "<x> <z> [seaLanes]", "Project (x,z) onto nearest road with tangent heading");
            RegisterCmd("nome-find-road-path", HandleFindRoadPath, true, "<jsonRequest>", "Run RoadPathfinder for waypoints and convoy slots");

            _commandsRegistered = true;
            Logger.LogInfo($"Registered {_commandMetadata.Count} NOME bridge commands on ServerRemoteCommands.");
        }

        private static CommandResponse JsonOk(object payload)
        {
            return new CommandResponse
            {
                StatusCode = StatusCode.Success,
                Body = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(payload))
            };
        }

        private CommandResponse RunMain(Func<CommandResponse> action)
        {
            try
            {
                if (DedicatedServerCommands.TryRunOnMainThreadBlocking(action, out var result))
                {
                    return result;
                }
                return CommandResponse.Create(StatusCode.InternalServerError, "Failed to marshal command onto Unity main thread.");
            }
            catch (Exception ex)
            {
                return CommandResponse.Create(StatusCode.CommandError, ex.ToString());
            }
        }

        private CommandResponse HandlePing(IReadOnlyList<string> args) => RunMain(() =>
        {
            return JsonOk(new
            {
                ok = true,
                pluginVersion = PluginVersion,
                isRunning = MissionManager.IsRunning,
                missionName = MissionManager.CurrentMission?.Name,
                missionTime = SafeGetMissionTime(),
                timeScale = Time.timeScale,
                unitCount = UnitRegistry.allUnits != null ? UnitRegistry.allUnits.Count : 0,
                encyclopediaLoaded = Encyclopedia.i != null && Encyclopedia.Lookup != null && Encyclopedia.Lookup.Count > 0
            });
        });

        private CommandResponse HandleExportEncyclopedia(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || string.IsNullOrWhiteSpace(args[0]))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-export-encyclopedia <outputJsonPath>");
            }
            var enc = Encyclopedia.i;
            if (enc == null)
            {
                return CommandResponse.Create(StatusCode.CommandError, "Encyclopedia.i is not loaded yet.");
            }

            string outPath = args[0];
            string dir = Path.GetDirectoryName(outPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            object MapDef(UnitDefinition d) => new
            {
                jsonKey = d.jsonKey,
                unitName = d.unitName,
                code = d.code,
                description = d.description,
                length = d.length,
                width = d.width,
                height = d.height,
                value = d.value,
                mass = d.mass,
                manpower = d.manpower,
                armorTier = d.armorTier,
                damageTolerance = d.damageTolerance,
                captureCapacity = d.captureCapacity,
                captureStrength = d.captureStrength,
                captureDefense = d.captureDefense,
                canSlingLoad = d.CanSlingLoad
            };

            object MapAircraftDef(AircraftDefinition ad)
            {
                var info = ad.aircraftInfo;
                var p = ad.aircraftParameters;
                bool isRotorcraft = p != null && p.verticalLanding && p.takeoffDistance <= 5f;
                // Note: AircraftInfo.maxSpeed and AircraftInfo.stallSpeed are stored in km/h for UI cards,
                // whereas AircraftParameters.* and SavedAircraft.startingSpeed are in m/s!
                float levelMaxMs = info != null && info.maxSpeed > 0f ? Mathf.Round((info.maxSpeed / 3.6f) * 10f) / 10f : 0f;
                float structuralMaxMs = p != null && p.maxSpeed > 0f ? p.maxSpeed : levelMaxMs;
                float maxSpeed = levelMaxMs > 0f ? levelMaxMs : structuralMaxMs;
                float stallSpeed = isRotorcraft
                    ? 0f
                    : (info != null && info.stallSpeed > 0f
                        ? Mathf.Round((info.stallSpeed / 3.6f) * 10f) / 10f
                        : (p != null ? Mathf.Round(p.landingSpeed * 0.8f * 10f) / 10f : 0f));
                float cruiseSpeed = p != null
                    ? (p.cornerSpeed > 0f ? p.cornerSpeed : Mathf.Round(maxSpeed * 0.75f * 10f) / 10f)
                    : Mathf.Round(maxSpeed * 0.75f * 10f) / 10f;

                WeaponManager wm = null;
                if (ad.unitPrefab != null)
                {
                    var acComp = ad.unitPrefab.GetComponent<Aircraft>();
                    wm = acComp != null && acComp.weaponManager != null
                        ? acComp.weaponManager
                        : ad.unitPrefab.GetComponentInChildren<WeaponManager>(true);
                }

                var hardpointSets = new List<object>();
                if (wm != null && wm.hardpointSets != null)
                {
                    for (int i = 0; i < wm.hardpointSets.Length; i++)
                    {
                        var hs = wm.hardpointSets[i];
                        if (hs == null) continue;
                        bool allowsEmpty = hs.weaponOptions == null || hs.weaponOptions.Count == 0 || hs.weaponOptions.Any(w => w == null);
                        var legalMounts = hs.weaponOptions != null
                            ? hs.weaponOptions.Where(w => w != null && !string.IsNullOrEmpty(w.jsonKey)).Select(w => w.jsonKey).Distinct().ToList()
                            : new List<string>();
                        bool isInternalBay = hs.hardpoints != null && hs.hardpoints.Any(hp => hp != null && hp.bayDoors != null && hp.bayDoors.Length > 0);
                        var precluding = hs.precludingHardpointSets != null
                            ? hs.precludingHardpointSets.Select(b => (int)b).ToList()
                            : new List<int>();

                        hardpointSets.Add(new
                        {
                            slotIndex = i,
                            name = hs.name,
                            massLimit = hs.massLimit,
                            symmetryWithPrev = hs.SymmetryWithPrev,
                            precludingHardpointSets = precluding,
                            hardpointCount = hs.hardpoints != null ? hs.hardpoints.Count : 0,
                            isInternalBay,
                            allowsEmptyOption = allowsEmpty,
                            weaponOptions = legalMounts
                        });
                    }
                }

                var standardLoadouts = new List<object>();
                if (p != null && p.StandardLoadouts != null)
                {
                    foreach (var sl in p.StandardLoadouts)
                    {
                        if (sl == null || sl.loadout == null || sl.loadout.mounts == null) continue;
                        var selected = sl.loadout.mounts.Select(m =>
                        {
                            var sm = SavedMount.FromMount(m);
                            if (sm is SavedWeaponMount swm && !string.IsNullOrEmpty(swm.Key))
                                return (object)new { Type = "Weapon", Key = swm.Key };
                            if (sm is SavedCargoMount scm)
                                return (object)new { Type = "Cargo", Cargo = scm.Cargo ?? new List<string>() };
                            return (object)new { Type = "Empty" };
                        }).ToList();
                        standardLoadouts.Add(new
                        {
                            name = sl.Name,
                            disabled = sl.disabled,
                            fuelRatio = sl.FuelRatio,
                            selected
                        });
                    }
                }

                return new
                {
                    jsonKey = ad.jsonKey,
                    unitName = ad.unitName,
                    code = ad.code,
                    description = ad.description,
                    length = ad.length,
                    width = ad.width,
                    height = ad.height,
                    value = ad.value,
                    mass = ad.mass,
                    manpower = ad.manpower,
                    armorTier = ad.armorTier,
                    damageTolerance = ad.damageTolerance,
                    captureCapacity = ad.captureCapacity,
                    captureStrength = ad.captureStrength,
                    captureDefense = ad.captureDefense,
                    canSlingLoad = ad.CanSlingLoad,
                    slotCount = hardpointSets.Count,
                    flightEnvelope = new
                    {
                        speedUnits = "m/s",
                        maxSpeed,
                        maxStructuralSpeedMs = structuralMaxMs,
                        maxSpeedKmh = info != null ? info.maxSpeed : Mathf.Round(maxSpeed * 3.6f),
                        cruiseSpeed,
                        cornerSpeed = p != null ? p.cornerSpeed : 0f,
                        stallSpeed,
                        stallSpeedKmh = info != null ? info.stallSpeed : Mathf.Round(stallSpeed * 3.6f),
                        takeoffSpeed = p != null ? p.takeoffSpeed : 0f,
                        takeoffDistance = p != null ? p.takeoffDistance : 0f,
                        approachSpeed = p != null ? p.approachSpeed : 0f,
                        landingSpeed = p != null ? p.landingSpeed : 0f,
                        turningRadius = p != null ? p.turningRadius : 0f,
                        aircraftGLimit = p != null ? p.aircraftGLimit : 0f,
                        minimumRadarAlt = p != null ? p.minimumRadarAlt : 0f,
                        serviceCeiling = isRotorcraft ? 5500f : 15000f,
                        verticalLanding = p != null && p.verticalLanding,
                        isRotorcraft,
                        defaultFuelLevel = p != null ? p.DefaultFuelLevel : 1f,
                        emptyWeight = info != null ? info.emptyWeight : ad.mass,
                        maxWeight = info != null ? info.maxWeight : 0f,
                        maneuverability = info != null ? info.maneuverability : 0f,
                        rankRequired = p != null ? p.rankRequired : 0
                    },
                    hardpointSets,
                    standardLoadouts
                };
            }

            var payload = new
            {
                exportedAt = DateTime.UtcNow.ToString("o"),
                pluginVersion = PluginVersion,
                factions = enc.factions?.Where(f => f != null).Select(f => f.factionName).ToList() ?? new List<string>(),
                aircraft = enc.aircraft?.Where(d => d != null).Select(MapAircraftDef).ToList() ?? new List<object>(),
                vehicles = enc.vehicles?.Where(d => d != null).Select(MapDef).ToList() ?? new List<object>(),
                ships = enc.ships?.Where(d => d != null).Select(MapDef).ToList() ?? new List<object>(),
                buildings = enc.buildings?.Where(d => d != null).Select(MapDef).ToList() ?? new List<object>(),
                scenery = enc.scenery?.Where(d => d != null).Select(MapDef).ToList() ?? new List<object>(),
                missiles = enc.missiles?.Where(d => d != null).Select(MapDef).ToList() ?? new List<object>(),
                otherUnits = enc.otherUnits?.Where(d => d != null).Select(MapDef).ToList() ?? new List<object>(),
                weaponMounts = enc.weaponMounts?.Where(w => w != null).Select(w => new
                {
                    jsonKey = w.jsonKey,
                    mountName = w.mountName,
                    description = w.description,
                    ammo = w.ammo,
                    mass = w.mass,
                    emptyCost = w.emptyCost,
                    emptyMass = w.emptyMass,
                    turret = w.turret,
                    missileBay = w.missileBay,
                    radar = w.radar,
                    countermeasure = w.countermeasure,
                    cargo = w.Cargo,
                    troops = w.Troops
                }).ToList()
            };

            File.WriteAllText(outPath, JsonConvert.SerializeObject(payload, Formatting.Indented));

            return JsonOk(new
            {
                ok = true,
                outputPath = outPath,
                counts = new
                {
                    factions = payload.factions.Count,
                    aircraft = payload.aircraft.Count,
                    vehicles = payload.vehicles.Count,
                    ships = payload.ships.Count,
                    buildings = payload.buildings.Count,
                    scenery = payload.scenery.Count,
                    missiles = payload.missiles.Count,
                    otherUnits = payload.otherUnits.Count,
                    weaponMounts = payload.weaponMounts?.Count ?? 0
                }
            });
        });

        private CommandResponse HandleGetState(IReadOnlyList<string> args) => RunMain(() =>
        {
            var mission = MissionManager.CurrentMission;
            var runner = MissionManager.Runner;
            var objectives = MissionManager.Objectives;

            var activeNames = runner?.ActiveObjectives?
                .Where(o => o != null)
                .Select(o => o.SavedObjective?.UniqueName ?? o.ToString())
                .ToList() ?? new List<string>();

            var allObjectives = objectives?.AllObjectives?
                .Where(o => o != null)
                .Select(o => new
                {
                    uniqueName = o.SavedObjective?.UniqueName,
                    type = o.SavedObjective?.ObjectiveTypeEnum.ToString(),
                    status = o.Status.ToString(),
                    faction = o.SavedObjective?.Faction
                })
                .ToList();

            var loadErrors = mission?.LoadErrors;
            var missionStartObj = objectives?.AllObjectives?
                .FirstOrDefault(o => o != null && string.Equals(o.SavedObjective?.UniqueName, "Mission Start", StringComparison.Ordinal));
            string missionStartStatus = missionStartObj != null ? missionStartObj.Status.ToString() : "Missing";

            LogEntry lastEx;
            int errLogCount;
            lock (_logLock)
            {
                lastEx = _lastException;
                errLogCount = _logs.Count;
            }

            return JsonOk(new
            {
                isRunning = MissionManager.IsRunning,
                missionName = mission?.Name,
                jsonVersion = mission?.JsonVersion,
                missionTime = SafeGetMissionTime(),
                timeScale = Time.timeScale,
                unitCount = UnitRegistry.allUnits != null ? UnitRegistry.allUnits.Count : 0,
                missionStartStatus,
                errorLogCount = errLogCount,
                lastException = lastEx,
                loadErrors = loadErrors == null ? null : new
                {
                    errorAndExceptionsCount = loadErrors.ErrorAndExceptionsCount,
                    warnings = loadErrors.Warnings,
                    errors = loadErrors.Errors,
                    exceptions = loadErrors.Exceptions?.Select(e => e.ToString()).ToList()
                },
                activeObjectives = activeNames,
                allObjectives
            });
        });

        private class GetLogsQuery
        {
            public int? tail { get; set; }
            public string level { get; set; }
            public string pattern { get; set; }
            public float? sinceMissionTime { get; set; }
            public bool? clear { get; set; }
        }

        private CommandResponse HandleGetLogs(IReadOnlyList<string> args)
        {
            int tail = 200;
            string level = null;
            string pattern = null;
            float? sinceMissionTime = null;
            bool clear = false;

            if (args != null && args.Count == 1 && args[0] != null && args[0].TrimStart().StartsWith("{"))
            {
                var q = JsonConvert.DeserializeObject<GetLogsQuery>(args[0]);
                if (q != null)
                {
                    if (q.tail.HasValue) tail = Mathf.Clamp(q.tail.Value, 1, MaxLogs);
                    if (!string.IsNullOrEmpty(q.level) && q.level != "*" && !string.Equals(q.level, "all", StringComparison.OrdinalIgnoreCase))
                        level = q.level.ToLowerInvariant();
                    if (!string.IsNullOrEmpty(q.pattern)) pattern = q.pattern;
                    sinceMissionTime = q.sinceMissionTime;
                    if (q.clear.HasValue) clear = q.clear.Value;
                }
            }
            else if (args != null && args.Count > 0)
            {
                if (int.TryParse(args[0], out int parsedTail)) tail = Mathf.Clamp(parsedTail, 1, MaxLogs);
                if (args.Count > 1 && !string.IsNullOrEmpty(args[1]) && args[1] != "*") level = args[1].ToLowerInvariant();
                if (args.Count > 2 && !string.IsNullOrEmpty(args[2]) && args[2] != "*") pattern = args[2];
            }

            List<LogEntry> snapshot;
            LogEntry lastEx;
            int totalCaptured;
            lock (_logLock)
            {
                totalCaptured = _logs.Count;
                snapshot = new List<LogEntry>(_logs);
                lastEx = _lastException;
                if (clear)
                {
                    _logs.Clear();
                    _lastException = null;
                }
            }

            var filtered = new List<LogEntry>();
            foreach (var e in snapshot)
            {
                if (sinceMissionTime.HasValue && e.missionTime < sinceMissionTime.Value) continue;
                if (level != null)
                {
                    if (level == "error")
                    {
                        if (e.level != "error" && e.level != "exception" && e.level != "assert") continue;
                    }
                    else if (!string.Equals(e.level, level, StringComparison.OrdinalIgnoreCase))
                    {
                        continue;
                    }
                }
                if (pattern != null)
                {
                    bool hitMsg = e.message != null && e.message.IndexOf(pattern, StringComparison.OrdinalIgnoreCase) >= 0;
                    bool hitStack = e.stackTrace != null && e.stackTrace.IndexOf(pattern, StringComparison.OrdinalIgnoreCase) >= 0;
                    if (!hitMsg && !hitStack) continue;
                }
                filtered.Add(e);
            }

            if (filtered.Count > tail)
            {
                filtered = filtered.GetRange(filtered.Count - tail, tail);
            }

            // Cap serialized payload safely below ServerRemoteCommands' 131,027-byte TCP send buffer
            bool truncatedBySize = false;
            var packed = new List<LogEntry>(filtered);
            while (packed.Count > 1)
            {
                var probe = JsonConvert.SerializeObject(new
                {
                    totalCaptured,
                    returned = packed.Count,
                    truncatedBySize,
                    lastException = lastEx,
                    logs = packed
                });
                if (Encoding.UTF8.GetByteCount(probe) <= MaxLogsPayloadBytes)
                    break;
                packed.RemoveAt(0);
                truncatedBySize = true;
            }

            return JsonOk(new
            {
                totalCaptured,
                returned = packed.Count,
                truncatedBySize,
                lastException = lastEx,
                logs = packed
            });
        }

        private CommandResponse HandleListCommands(IReadOnlyList<string> args)
        {
            return JsonOk(new
            {
                pluginVersion = PluginVersion,
                count = _commandMetadata.Count,
                commands = _commandMetadata
            });
        }

        private CommandResponse HandleExportMapAirbases(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || string.IsNullOrWhiteSpace(args[0]))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-export-map-airbases <outputJsonPath>");
            }
            string outPath = args[0];
            string dir = Path.GetDirectoryName(outPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);

            var loader = MapLoader.i;
            var details = loader?.CurrentDetails;
            string mapKeyPath = details != null && !string.IsNullOrEmpty(details.JsonKey.Path)
                ? details.JsonKey.Path
                : (MissionManager.CurrentMission?.MapKey.Path ?? "UnknownMap");
            string mapName = details?.MapName ?? mapKeyPath;

            var allAirbases = CollectAllAirbases();
            var builtInOut = new List<object>();
            foreach (var ab in allAirbases)
            {
                if (ab == null || !ab.BuiltIn) continue;
                string uniqueName = GetAirbaseUniqueName(ab);
                string displayName = !string.IsNullOrEmpty(ab.SavedAirbase?.DisplayName) ? ab.SavedAirbase.DisplayName : ab.name;
                var center = GetAirbaseCenter(ab);
                float radius = ab.GetRadius();
                if (radius <= 0f && ab.SavedAirbase != null) radius = ab.SavedAirbase.CaptureRange;
                Building towerBld = ab.MapTower;
                builtInOut.Add(new
                {
                    uniqueName,
                    displayName,
                    builtIn = ab.BuiltIn,
                    captureRange = radius,
                    center = ToPosObj(center),
                    tower = towerBld != null ? towerBld.UniqueName : (ab.SavedAirbase?.Tower ?? ""),
                    runwayCount = ab.runways != null ? ab.runways.Length : 0
                });
            }

            Dictionary<string, object> rootObj = null;
            if (File.Exists(outPath))
            {
                try
                {
                    rootObj = JsonConvert.DeserializeObject<Dictionary<string, object>>(File.ReadAllText(outPath));
                }
                catch
                {
                    rootObj = null;
                }
            }
            var mapsDict = new Dictionary<string, object>();
            if (rootObj != null && rootObj.TryGetValue("maps", out var existingMapsObj) && existingMapsObj != null)
            {
                try
                {
                    var parsedMaps = JsonConvert.DeserializeObject<Dictionary<string, object>>(existingMapsObj.ToString());
                    if (parsedMaps != null) mapsDict = parsedMaps;
                }
                catch { }
            }

            mapsDict[mapKeyPath] = new
            {
                mapName,
                mapKey = details != null
                    ? new { Type = details.JsonKey.Type.ToString(), Path = details.JsonKey.Path }
                    : new { Type = "GameWorldPrefab", Path = mapKeyPath },
                alternativeKeys = details?.AlternativeJsonKey ?? Array.Empty<string>(),
                exportedAt = DateTime.UtcNow.ToString("o"),
                airbaseCount = builtInOut.Count,
                airbases = builtInOut
            };

            var catalog = new
            {
                exportedAt = DateTime.UtcNow.ToString("o"),
                pluginVersion = PluginVersion,
                maps = mapsDict
            };

            File.WriteAllText(outPath, JsonConvert.SerializeObject(catalog, Formatting.Indented));
            return JsonOk(new
            {
                ok = true,
                outputPath = outPath,
                mapKeyPath,
                mapName,
                airbaseCount = builtInOut.Count,
                totalMapsInCatalog = mapsDict.Count
            });
        });

        private CommandResponse HandleGetEvents(IReadOnlyList<string> args)
        {
            bool clear = args != null && args.Count > 0 && string.Equals(args[0], "clear", StringComparison.OrdinalIgnoreCase);
            List<BridgeEvent> snapshot;
            lock (_eventLock)
            {
                snapshot = new List<BridgeEvent>(_events);
                if (clear) _events.Clear();
            }
            return JsonOk(new { count = snapshot.Count, events = snapshot });
        }

        private class ListUnitsQuery
        {
            public string faction { get; set; }
            public string category { get; set; }
            public string pattern { get; set; }
            public int? limit { get; set; }
            public int? offset { get; set; }
            public bool? includeDisabled { get; set; }
            public float? nearX { get; set; }
            public float? nearY { get; set; }
            public float? nearZ { get; set; }
            public float? radius { get; set; }
        }

        private static string GetUnitCategory(Unit u)
        {
            if (u is Aircraft) return "aircraft";
            if (u is GroundVehicle) return "vehicles";
            if (u is Ship) return "ships";
            if (u is Building) return "buildings";
            if (u is Scenery) return "scenery";
            if (u is Container) return "containers";
            if (u is Missile) return "missiles";
            if (u is PilotDismounted) return "pilots";
            return "other";
        }

        private static object ToPosObj(GlobalPosition p) => new { x = p.x, y = p.y, z = p.z };

        private CommandResponse HandleListUnits(IReadOnlyList<string> args) => RunMain(() =>
        {
            string factionFilter = null;
            string categoryFilter = null;
            string pattern = null;
            int limit = 100;
            int offset = 0;
            bool includeDisabled = true;
            float? nearX = null;
            float? nearY = null;
            float? nearZ = null;
            float? radius = null;

            if (args != null && args.Count == 1 && args[0] != null && args[0].TrimStart().StartsWith("{"))
            {
                var q = JsonConvert.DeserializeObject<ListUnitsQuery>(args[0]);
                if (q != null)
                {
                    if (!string.IsNullOrEmpty(q.faction) && q.faction != "*") factionFilter = q.faction;
                    if (!string.IsNullOrEmpty(q.category) && q.category != "*") categoryFilter = q.category;
                    if (!string.IsNullOrEmpty(q.pattern) && q.pattern != "*") pattern = q.pattern;
                    if (q.limit.HasValue) limit = Mathf.Clamp(q.limit.Value, 1, 1000);
                    if (q.offset.HasValue) offset = Mathf.Max(0, q.offset.Value);
                    if (q.includeDisabled.HasValue) includeDisabled = q.includeDisabled.Value;
                    nearX = q.nearX;
                    nearY = q.nearY;
                    nearZ = q.nearZ;
                    radius = q.radius;
                }
            }
            else
            {
                factionFilter = args != null && args.Count > 0 && !string.IsNullOrEmpty(args[0]) && args[0] != "*" ? args[0] : null;
                pattern = args != null && args.Count > 1 && !string.IsNullOrEmpty(args[1]) && args[1] != "*" ? args[1] : null;
                if (args != null && args.Count > 2 && int.TryParse(args[2], out int parsedLimit))
                    limit = Mathf.Clamp(parsedLimit, 1, 1000);
                if (args != null && args.Count > 3 && int.TryParse(args[3], out int parsedOffset))
                    offset = Mathf.Max(0, parsedOffset);
                if (args != null && args.Count > 4 && !string.IsNullOrEmpty(args[4]) && args[4] != "*")
                    categoryFilter = args[4];
            }

            bool hasSpatial = radius.HasValue && radius.Value > 0f && nearX.HasValue && nearZ.HasValue;
            float radiusSq = hasSpatial ? radius.Value * radius.Value : 0f;

            var all = UnitRegistry.allUnits ?? new List<Unit>();
            var filtered = new List<object>();
            int totalMatched = 0;

            foreach (var u in all)
            {
                if (u == null) continue;
                if (!includeDisabled && u.disabled) continue;

                string cat = GetUnitCategory(u);
                if (categoryFilter != null && !string.Equals(cat, categoryFilter, StringComparison.OrdinalIgnoreCase)) continue;

                string fName = u.NetworkHQ != null && u.NetworkHQ.faction != null ? u.NetworkHQ.faction.factionName : "Neutral";
                if (factionFilter != null && !string.Equals(fName, factionFilter, StringComparison.OrdinalIgnoreCase)) continue;

                string uName = u.UniqueName ?? u.unitName ?? "";
                string typeKey = u.definition?.jsonKey ?? "";
                if (pattern != null
                    && uName.IndexOf(pattern, StringComparison.OrdinalIgnoreCase) < 0
                    && typeKey.IndexOf(pattern, StringComparison.OrdinalIgnoreCase) < 0)
                {
                    continue;
                }

                var pos = u.GlobalPosition();
                float dist = 0f;
                if (hasSpatial)
                {
                    float dx = pos.x - nearX.Value;
                    float dz = pos.z - nearZ.Value;
                    float dy = nearY.HasValue ? (pos.y - nearY.Value) : 0f;
                    float dSq = dx * dx + dy * dy + dz * dz;
                    if (dSq > radiusSq) continue;
                    dist = Mathf.Sqrt(dSq);
                }

                if (totalMatched >= offset && filtered.Count < limit)
                {
                    filtered.Add(new
                    {
                        uniqueName = u.UniqueName,
                        unitName = u.unitName,
                        category = cat,
                        type = u.definition?.jsonKey,
                        faction = fName,
                        disabled = u.disabled,
                        yawDeg = u.transform != null ? u.transform.eulerAngles.y : 0f,
                        distance = hasSpatial ? (float?)Mathf.Round(dist * 100f) / 100f : null,
                        position = ToPosObj(pos)
                    });
                }
                totalMatched++;
            }

            return JsonOk(new
            {
                totalUnits = all.Count,
                totalMatched,
                offset,
                limit,
                hasMore = offset + filtered.Count < totalMatched,
                returned = filtered.Count,
                units = filtered
            });
        });

        private CommandResponse HandleSpawnUnit(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 5)
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-spawn-unit <typeJsonKey> <faction> <x> <y> <z> [uniqueName]");
            }
            if (Spawner.i == null)
            {
                return CommandResponse.Create(StatusCode.CommandError, "Spawner.i is null (is a mission loaded?).");
            }
            if (Encyclopedia.Lookup == null || !Encyclopedia.Lookup.TryGetValue(args[0], out var def) || def == null)
            {
                return CommandResponse.Create(StatusCode.BadArguments, $"Unknown unit jsonKey: \"{args[0]}\".");
            }

            string factionName = args[1];
            FactionHQ hq = string.IsNullOrEmpty(factionName) || factionName == "Neutral" ? null : FactionRegistry.HqFromName(factionName);
            float x = float.Parse(args[2], CultureInfo.InvariantCulture);
            float y = float.Parse(args[3], CultureInfo.InvariantCulture);
            float z = float.Parse(args[4], CultureInfo.InvariantCulture);
            string uniqueName = args.Count > 5 && !string.IsNullOrWhiteSpace(args[5])
                ? args[5]
                : $"NOME_{def.jsonKey}_{DateTime.UtcNow.Ticks % 100000}";

            var pos = new GlobalPosition(x, y, z);
            var rot = Quaternion.identity;
            Unit spawned = null;

            if (def is VehicleDefinition)
            {
                spawned = Spawner.i.SpawnVehicle(def.unitPrefab, pos, rot, Vector3.zero, hq, uniqueName, 0.5f, true, null);
            }
            else if (def is ShipDefinition)
            {
                spawned = Spawner.i.SpawnShip(def.unitPrefab, pos, rot, hq, uniqueName, 0.5f, true);
            }
            else if (def is BuildingDefinition)
            {
                spawned = Spawner.i.SpawnBuilding(def.unitPrefab, pos, rot, hq, null, uniqueName, false, null);
            }
            else if (def is SceneryDefinition)
            {
                spawned = Spawner.i.SpawnScenery(def.unitPrefab, pos, rot, uniqueName);
            }
            else if (def is AircraftDefinition)
            {
                spawned = Spawner.i.SpawnAircraft(null, def.unitPrefab, null, 1f, default, pos, rot, Vector3.zero, null, hq, uniqueName, 0.5f, 0.5f);
            }
            else
            {
                return CommandResponse.Create(StatusCode.BadArguments, $"Unsupported UnitDefinition subclass: {def.GetType().Name}");
            }

            if (spawned == null)
            {
                return CommandResponse.Create(StatusCode.CommandError, $"Spawner returned null for {def.jsonKey}.");
            }

            if (string.IsNullOrEmpty(spawned.UniqueName)) spawned.UniqueName = uniqueName;
            if (!UnitRegistry.TryGetUnit(spawned.UniqueName, out _, true))
            {
                UnitRegistry.RegisterUniqueName(spawned.UniqueName, spawned);
            }

            AddEvent("unit_spawned", spawned.UniqueName, def.jsonKey);
            return JsonOk(new
            {
                spawned = true,
                uniqueName = spawned.UniqueName ?? uniqueName,
                type = def.jsonKey,
                faction = factionName,
                position = new { x, y, z }
            });
        });

        private CommandResponse HandleDestroyUnit(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || string.IsNullOrWhiteSpace(args[0]))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-destroy-unit <uniqueName>");
            }
            string uniqueName = args[0];
            Unit unit = null;
            if (!UnitRegistry.TryGetUnit(uniqueName, out unit, false) || unit == null)
            {
                unit = UnitRegistry.allUnits?.FirstOrDefault(u => u != null && !u.disabled && string.Equals(u.UniqueName, uniqueName, StringComparison.Ordinal));
            }
            if (unit == null)
            {
                return CommandResponse.Create(StatusCode.BadArguments, $"Active unit \"{uniqueName}\" not found.");
            }

            unit.DisableUnit();
            return JsonOk(new { destroyed = true, uniqueName });
        });

        private CommandResponse HandleSetTimescale(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || !float.TryParse(args[0], NumberStyles.Float, CultureInfo.InvariantCulture, out float scale))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-set-timescale <float 0.1..10.0>");
            }
            scale = Mathf.Clamp(scale, 0.1f, 10.0f);
            Time.timeScale = scale;
            return JsonOk(new { timeScale = Time.timeScale });
        });

        private CommandResponse HandleTriggerObjective(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 2)
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-trigger-objective <start|complete|stop> <uniqueName>");
            }
            var runner = MissionManager.Runner;
            var objectives = MissionManager.Objectives;
            if (runner == null || objectives == null)
            {
                return CommandResponse.Create(StatusCode.CommandError, "MissionRunner or MissionObjectives is not initialized.");
            }

            string action = args[0].ToLowerInvariant();
            string name = args[1];
            var obj = objectives.GetObjective(name);
            if (obj == null)
            {
                return CommandResponse.Create(StatusCode.BadArguments, $"Objective \"{name}\" not found.");
            }

            var bf = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
            switch (action)
            {
                case "start":
                    typeof(MissionRunner).GetMethod("StartObjective", bf)?.Invoke(runner, new object[] { obj, true });
                    break;
                case "complete":
                    typeof(MissionRunner).GetMethod("CompleteObjective", bf)?.Invoke(runner, new object[] { obj });
                    break;
                case "stop":
                    typeof(MissionRunner).GetMethod("StopObjective", bf)?.Invoke(runner, new object[] { obj });
                    break;
                default:
                    return CommandResponse.Create(StatusCode.BadArguments, "Action must be start, complete, or stop.");
            }

            return JsonOk(new { action, uniqueName = name, status = obj.Status.ToString() });
        });

        private CommandResponse HandleTriggerOutcome(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1)
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-trigger-outcome <uniqueName>");
            }
            var objectives = MissionManager.Objectives;
            if (objectives?.AllOutcomes == null)
            {
                return CommandResponse.Create(StatusCode.CommandError, "MissionObjectives is not initialized.");
            }

            string name = args[0];
            var outcome = objectives.AllOutcomes.FirstOrDefault(o => o != null && o.SavedOutcome?.UniqueName == name);
            if (outcome == null)
            {
                return CommandResponse.Create(StatusCode.BadArguments, $"Outcome \"{name}\" not found.");
            }

            outcome.Complete(null);
            AddEvent("outcome_triggered", name, outcome.SavedOutcome?.OutcomeTypeEnum.ToString() ?? "");
            return JsonOk(new { triggered = true, uniqueName = name });
        });

        private CommandResponse HandleStartMission(IReadOnlyList<string> args) => RunMain(() =>
        {
            MissionManager.StartMission();
            return JsonOk(new { started = true, isRunning = MissionManager.IsRunning });
        });

        private CommandResponse HandleRestartMission(IReadOnlyList<string> args) => RunMain(() =>
        {
            MissionManager.RestartMission();
            return JsonOk(new { restarting = true });
        });

        private static string GetAirbaseUniqueName(Airbase ab)
        {
            if (ab == null) return "";
            if (!string.IsNullOrEmpty(ab.SavedAirbase?.UniqueName))
                return ab.SavedAirbase.UniqueName;
            if (!string.IsNullOrEmpty(ab.NetworknetworkUniqueName))
                return ab.NetworknetworkUniqueName;
            if (FactionRegistry.airbaseLookup != null)
            {
                foreach (var kv in FactionRegistry.airbaseLookup)
                {
                    if (kv.Value == ab && !string.IsNullOrEmpty(kv.Key))
                        return kv.Key;
                }
            }
            return ab.name ?? "";
        }

        private static List<Airbase> CollectAllAirbases()
        {
            var set = new HashSet<Airbase>();
            var list = new List<Airbase>();
            if (FactionRegistry.airbaseLookup != null)
            {
                foreach (var ab in FactionRegistry.airbaseLookup.Values)
                {
                    if (ab != null && set.Add(ab)) list.Add(ab);
                }
            }
            var found = UnityEngine.Object.FindObjectsByType<Airbase>(FindObjectsSortMode.None);
            if (found != null)
            {
                foreach (var ab in found)
                {
                    if (ab != null && set.Add(ab)) list.Add(ab);
                }
            }
            return list.OrderBy(GetAirbaseUniqueName).ToList();
        }

        private static GlobalPosition GetAirbaseCenter(Airbase ab)
        {
            if (ab.center != null) return ab.center.GlobalPosition();
            if (ab.SavedAirbase != null) return ab.SavedAirbase.Center;
            return ab.transform.GlobalPosition();
        }

        private CommandResponse HandleListAirbases(IReadOnlyList<string> args) => RunMain(() =>
        {
            string factionFilter = args != null && args.Count > 0 && !string.IsNullOrEmpty(args[0]) && args[0] != "*" ? args[0] : null;
            var all = CollectAllAirbases();
            var items = new List<object>();

            foreach (var ab in all)
            {
                string uniqueName = GetAirbaseUniqueName(ab);
                string displayName = !string.IsNullOrEmpty(ab.SavedAirbase?.DisplayName) ? ab.SavedAirbase.DisplayName : ab.name;
                string faction = ab.CurrentHQ != null && ab.CurrentHQ.faction != null
                    ? ab.CurrentHQ.faction.factionName
                    : (!string.IsNullOrEmpty(ab.SavedAirbase?.faction) ? ab.SavedAirbase.faction : "Neutral");

                if (factionFilter != null && !string.Equals(faction, factionFilter, StringComparison.OrdinalIgnoreCase))
                    continue;

                var center = GetAirbaseCenter(ab);
                float radius = ab.GetRadius();
                if (radius <= 0f && ab.SavedAirbase != null) radius = ab.SavedAirbase.CaptureRange;

                Building towerBld = ab.MapTower;
                if (towerBld == null)
                {
                    var towerField = typeof(Airbase).GetField("tower", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
                    towerBld = towerField?.GetValue(ab) as Building;
                }

                Unit attached = null;
                ab.TryGetAttachedUnit(out attached);

                var buildingNames = ab.buildings != null
                    ? ab.buildings.Where(b => b != null && !string.IsNullOrEmpty(b.UniqueName)).Select(b => b.UniqueName).ToList()
                    : new List<string>();

                items.Add(new
                {
                    uniqueName,
                    displayName,
                    faction,
                    disabled = ab.disabled,
                    builtIn = ab.BuiltIn,
                    isCustom = ab.IsCustom,
                    attachedAirbase = ab.AttachedAirbase,
                    isOverride = ab.SavedAirbaseOverride,
                    capturable = ab.SavedAirbase != null ? ab.SavedAirbase.Capturable : true,
                    captureDefense = ab.SavedAirbase != null ? ab.SavedAirbase.CaptureDefense : 0f,
                    radius,
                    position = ToPosObj(center),
                    tower = towerBld != null ? towerBld.UniqueName : (ab.SavedAirbase?.Tower ?? ""),
                    attachedUnit = attached != null ? attached.UniqueName : null,
                    runwayCount = ab.runways != null ? ab.runways.Length : 0,
                    hangarCount = ab.hangars != null ? ab.hangars.Count : 0,
                    verticalLandingPointCount = ab.verticalLandingPoints != null ? ab.verticalLandingPoints.Length : 0,
                    buildingCount = buildingNames.Count,
                    attachedBuildings = buildingNames
                });
            }

            return JsonOk(new
            {
                count = items.Count,
                airbases = items
            });
        });

        private CommandResponse HandleGetAirbaseLayout(IReadOnlyList<string> args) => RunMain(() =>
        {
            string targetName = args != null && args.Count > 0 && !string.IsNullOrEmpty(args[0]) && args[0] != "*" ? args[0] : null;
            var all = CollectAllAirbases();
            var matched = targetName == null
                ? all
                : all.Where(a =>
                    string.Equals(GetAirbaseUniqueName(a), targetName, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a.name ?? "", targetName, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a.SavedAirbase?.DisplayName ?? "", targetName, StringComparison.OrdinalIgnoreCase)
                ).ToList();

            if (targetName != null && matched.Count == 0)
            {
                return CommandResponse.Create(StatusCode.BadArguments, $"Airbase \"{targetName}\" not found.");
            }

            var servicePointsField = typeof(Airbase).GetField("servicePoints", BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
            var layouts = new List<object>();

            foreach (var ab in matched)
            {
                string uniqueName = GetAirbaseUniqueName(ab);
                string displayName = !string.IsNullOrEmpty(ab.SavedAirbase?.DisplayName) ? ab.SavedAirbase.DisplayName : ab.name;
                string faction = ab.CurrentHQ != null && ab.CurrentHQ.faction != null
                    ? ab.CurrentHQ.faction.factionName
                    : (!string.IsNullOrEmpty(ab.SavedAirbase?.faction) ? ab.SavedAirbase.faction : "Neutral");

                var center = GetAirbaseCenter(ab);
                float radius = ab.GetRadius();
                if (radius <= 0f && ab.SavedAirbase != null) radius = ab.SavedAirbase.CaptureRange;

                var runwaysOut = new List<object>();
                if (ab.runways != null)
                {
                    foreach (var r in ab.runways)
                    {
                        if (r == null || r.Start == null || r.End == null) continue;
                        var sp = r.Start.GlobalPosition();
                        var ep = r.End.GlobalPosition();
                        float width = r.GetWidth();
                        float dx = ep.x - sp.x;
                        float dz = ep.z - sp.z;
                        float horizLen = Mathf.Sqrt(dx * dx + dz * dz);
                        float axisX = horizLen > 0.01f ? dx / horizLen : 0f;
                        float axisZ = horizLen > 0.01f ? dz / horizLen : 1f;
                        float headingDeg = (Mathf.Atan2(dx, dz) * Mathf.Rad2Deg + 360f) % 360f;

                        runwaysOut.Add(new
                        {
                            name = r.GetName(false),
                            start = ToPosObj(sp),
                            end = ToPosObj(ep),
                            width,
                            length = r.Length,
                            headingDeg,
                            reversable = r.Reversable,
                            takeoff = r.Takeoff,
                            landing = r.Landing,
                            arrestor = r.Arrestor,
                            skiJump = r.SkiJump,
                            obb = new
                            {
                                centerX = (sp.x + ep.x) * 0.5f,
                                centerZ = (sp.z + ep.z) * 0.5f,
                                halfWidth = width * 0.5f,
                                halfLength = horizLen * 0.5f,
                                axisX,
                                axisZ
                            },
                            entryPoints = r.entryPoints != null
                                ? r.entryPoints.Where(t => t != null).Select(t => ToPosObj(t.GlobalPosition())).ToList()
                                : new List<object>(),
                            exitPoints = r.exitPoints != null
                                ? r.exitPoints.Where(t => t != null).Select(t => ToPosObj(t.GlobalPosition())).ToList()
                                : new List<object>()
                        });
                    }
                }

                var taxiNet = ab.GetTaxiNetwork();
                var taxiwaysOut = new List<object>();
                float minApronX = float.PositiveInfinity, maxApronX = float.NegativeInfinity;
                float minApronZ = float.PositiveInfinity, maxApronZ = float.NegativeInfinity;
                bool hasApronPts = false;

                if (taxiNet != null && taxiNet.roads != null)
                {
                    for (int i = 0; i < taxiNet.roads.Count; i++)
                    {
                        var road = taxiNet.roads[i];
                        if (road == null || road.points == null || road.points.Count == 0) continue;
                        foreach (var pt in road.points)
                        {
                            if (pt.x < minApronX) minApronX = pt.x;
                            if (pt.x > maxApronX) maxApronX = pt.x;
                            if (pt.z < minApronZ) minApronZ = pt.z;
                            if (pt.z > maxApronZ) maxApronZ = pt.z;
                            hasApronPts = true;
                        }
                        taxiwaysOut.Add(new
                        {
                            index = i,
                            length = road.length,
                            estimatedWidth = 24f,
                            points = road.points.Select(ToPosObj).ToList()
                        });
                    }
                }

                var spawnPointsOut = new List<object>();
                if (ab.hangars != null)
                {
                    foreach (var h in ab.hangars)
                    {
                        if (h == null) continue;
                        var st = h.GetSpawnTransform();
                        var avail = h.GetAvailableAircraft();
                        spawnPointsOut.Add(new
                        {
                            buildingUniqueName = h.attachedUnit != null ? h.attachedUnit.UniqueName : null,
                            available = h.Available,
                            disabled = h.Disabled,
                            priority = h.GetPriority(),
                            position = st != null ? ToPosObj(st.GlobalPosition()) : null,
                            headingDeg = st != null ? st.eulerAngles.y : 0f,
                            availableAircraft = avail != null
                                ? avail.Where(a => a != null).Select(a => a.jsonKey).ToList()
                                : new List<string>()
                        });
                    }
                }

                var vlpOut = new List<object>();
                if (ab.verticalLandingPoints != null)
                {
                    foreach (var vlp in ab.verticalLandingPoints)
                    {
                        if (vlp == null || vlp.point == null) continue;
                        vlpOut.Add(new
                        {
                            position = ToPosObj(vlp.point.GlobalPosition()),
                            size = vlp.size,
                            approachAngleRange = vlp.approachAngleRange
                        });
                    }
                }

                var servicePts = new List<object>();
                if (servicePointsField?.GetValue(ab) is Transform[] spArr)
                {
                    foreach (var t in spArr)
                    {
                        if (t != null) servicePts.Add(ToPosObj(t.GlobalPosition()));
                    }
                }

                var buildingsOut = new List<object>();
                if (ab.buildings != null)
                {
                    foreach (var b in ab.buildings)
                    {
                        if (b == null) continue;
                        buildingsOut.Add(new
                        {
                            uniqueName = b.UniqueName,
                            unitName = b.unitName,
                            type = b.definition?.jsonKey,
                            disabled = b.disabled,
                            position = ToPosObj(b.GlobalPosition()),
                            yawDeg = b.transform != null ? b.transform.eulerAngles.y : 0f,
                            footprint = new
                            {
                                length = b.definition != null ? b.definition.length : 0f,
                                width = b.definition != null ? b.definition.width : 0f,
                                height = b.definition != null ? b.definition.height : 0f
                            }
                        });
                    }
                }

                layouts.Add(new
                {
                    uniqueName,
                    displayName,
                    faction,
                    disabled = ab.disabled,
                    position = ToPosObj(center),
                    radius,
                    apronBounds = hasApronPts
                        ? new { minX = minApronX - 15f, maxX = maxApronX + 15f, minZ = minApronZ - 15f, maxZ = maxApronZ + 15f }
                        : null,
                    runways = runwaysOut,
                    taxiways = taxiwaysOut,
                    aircraftSpawnPoints = spawnPointsOut,
                    verticalLandingPoints = vlpOut,
                    servicePoints = servicePts,
                    buildings = buildingsOut
                });
            }

            return JsonOk(targetName != null && layouts.Count == 1
                ? layouts[0]
                : (object)new { count = layouts.Count, airbases = layouts });
        });

        private CommandResponse HandleListMaps(IReadOnlyList<string> args) => RunMain(() =>
        {
            var loader = MapLoader.i;
            var mapsList = new List<object>();
            if (loader != null && loader.Maps != null)
            {
                foreach (var md in loader.Maps)
                {
                    if (md == null) continue;
                    mapsList.Add(new
                    {
                        mapName = md.MapName,
                        mapKey = new
                        {
                            Type = md.JsonKey.Type.ToString(),
                            Path = md.JsonKey.Path
                        },
                        alternativeKeys = md.AlternativeJsonKey ?? Array.Empty<string>(),
                        rootScene = md.RootScene,
                        additiveScene = md.AdditiveScene,
                        workshopTag = md.WorkshopTag
                    });
                }
            }

            var level = LevelInfo.i;
            var ms = level != null ? level.LoadedMapSettings : null;
            float sizeX = ms != null && ms.MapSize.x > 0f ? ms.MapSize.x : (level != null ? level.mapSize : 0f);
            float sizeZ = ms != null && ms.MapSize.y > 0f ? ms.MapSize.y : (level != null ? level.mapSize : 0f);

            return JsonOk(new
            {
                count = mapsList.Count,
                defaultMap = loader?.DefaultMap != null
                    ? new { mapName = loader.DefaultMap.MapName, Type = loader.DefaultMap.JsonKey.Type.ToString(), Path = loader.DefaultMap.JsonKey.Path }
                    : null,
                maps = mapsList,
                loadedMap = new
                {
                    currentMapName = loader?.CurrentDetails?.MapName,
                    currentMapKey = loader?.CurrentDetails != null
                        ? new { Type = loader.CurrentDetails.JsonKey.Type.ToString(), Path = loader.CurrentDetails.JsonKey.Path }
                        : null,
                    mapSize = new { x = sizeX, z = sizeZ },
                    bounds = new
                    {
                        minX = -sizeX * 0.5f,
                        maxX = sizeX * 0.5f,
                        minZ = -sizeZ * 0.5f,
                        maxZ = sizeZ * 0.5f
                    },
                    seaLevelY = Datum.SeaLevel.y,
                    localSeaY = Datum.LocalSeaY,
                    roadCount = level?.roadNetwork?.roads != null ? level.roadNetwork.roads.Count : 0,
                    seaLaneCount = level?.seaLanes?.roads != null ? level.seaLanes.roads.Count : 0
                }
            });
        });

        // ==================== PHASE 5.3: TERRAIN, PLACEMENT & ROADS ====================

        private struct GroundSample
        {
            public float x;
            public float z;
            public float groundY;
            public float seaLevelY;
            public bool hitTerrain;
            public bool isUnderwater;
            public float slopeDeg;
            public Vector3 normal;
            public bool onRunway;
            public bool onTaxiwayOrApron;
            public bool onRoad;
            public bool onBridge;
            public bool isTerrainCollider;
            public string surfaceCollider;
        }

        private static float PointToSegmentDistanceXZ(float px, float pz, float ax, float az, float bx, float bz, out float tOut)
        {
            float dx = bx - ax;
            float dz = bz - az;
            float lenSq = dx * dx + dz * dz;
            if (lenSq <= 0.0001f)
            {
                tOut = 0f;
                return Mathf.Sqrt((px - ax) * (px - ax) + (pz - az) * (pz - az));
            }
            float t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
            tOut = t;
            float clamped = Mathf.Clamp01(t);
            float cx = ax + clamped * dx;
            float cz = az + clamped * dz;
            return Mathf.Sqrt((px - cx) * (px - cx) + (pz - cz) * (pz - cz));
        }

        private static RoadNetwork GetActiveRoadNetwork(bool seaLanes = false)
        {
            var level = LevelInfo.i;
            if (level == null) return null;
            var net = seaLanes ? level.seaLanes : level.roadNetwork;
            if ((net == null || !net.Exists()) && level.LoadedMapSettings != null)
            {
                net = seaLanes
                    ? level.LoadedMapSettings.CreateSeaLanes()
                    : level.LoadedMapSettings.CreateRoadNetwork();
            }
            return net;
        }

        private static bool TryProjectOntoRoadNetwork(RoadNetwork net, float gx, float gz, out GlobalPosition nearestPt, out Vector3 tangent, out int roadIndex, out Road matchedRoad, out float bestDistXZ)
        {
            nearestPt = new GlobalPosition(gx, 0f, gz);
            tangent = Vector3.forward;
            roadIndex = -1;
            matchedRoad = null;
            bestDistXZ = float.PositiveInfinity;

            if (net == null || net.roads == null || net.roads.Count == 0) return false;

            for (int rIdx = 0; rIdx < net.roads.Count; rIdx++)
            {
                var road = net.roads[rIdx];
                if (road == null || road.points == null || road.points.Count < 2) continue;
                for (int i = 0; i < road.points.Count - 1; i++)
                {
                    var a = road.points[i];
                    var b = road.points[i + 1];
                    float dist = PointToSegmentDistanceXZ(gx, gz, a.x, a.z, b.x, b.z, out float rawT);
                    if (dist < bestDistXZ)
                    {
                        bestDistXZ = dist;
                        float t = Mathf.Clamp01(rawT);
                        nearestPt = new GlobalPosition(
                            Mathf.Lerp(a.x, b.x, t),
                            Mathf.Lerp(a.y, b.y, t),
                            Mathf.Lerp(a.z, b.z, t)
                        );
                        Vector3 dir = new Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
                        tangent = dir.sqrMagnitude > 0.0001f ? dir.normalized : Vector3.forward;
                        roadIndex = rIdx;
                        matchedRoad = road;
                    }
                }
            }

            return matchedRoad != null;
        }

        private static void ClassifyAirbaseAndRoadSurface(
            float gx,
            float gz,
            List<Airbase> airbases,
            RoadNetwork roadNet,
            out bool onRunway,
            out bool onTaxiwayOrApron,
            out bool onRoad,
            out bool onBridge,
            float runwayExtraMargin = 20f,
            float taxiwayMargin = 22f)
        {
            onRunway = false;
            onTaxiwayOrApron = false;
            onRoad = false;
            onBridge = false;

            if (airbases != null)
            {
                foreach (var ab in airbases)
                {
                    if (ab == null) continue;
                    var center = GetAirbaseCenter(ab);
                    float maxCheckR = Mathf.Max(ab.GetRadius(), 3500f);
                    float dCenterSq = (gx - center.x) * (gx - center.x) + (gz - center.z) * (gz - center.z);
                    if (dCenterSq > maxCheckR * maxCheckR) continue;

                    if (ab.runways != null)
                    {
                        foreach (var r in ab.runways)
                        {
                            if (r == null || r.Start == null || r.End == null) continue;
                            var sp = r.Start.GlobalPosition();
                            var ep = r.End.GlobalPosition();
                            float len = Mathf.Sqrt((ep.x - sp.x) * (ep.x - sp.x) + (ep.z - sp.z) * (ep.z - sp.z));
                            float dist = PointToSegmentDistanceXZ(gx, gz, sp.x, sp.z, ep.x, ep.z, out float rawT);
                            float endPad = Mathf.Max(35f, 35f + runwayExtraMargin);
                            float endMarginT = len > 1f ? endPad / len : 0.05f;
                            if (rawT >= -endMarginT && rawT <= 1f + endMarginT && dist <= r.GetWidth() * 0.5f + runwayExtraMargin)
                            {
                                onRunway = true;
                                break;
                            }
                        }
                    }

                    if (!onTaxiwayOrApron)
                    {
                        var taxi = ab.GetTaxiNetwork();
                        if (taxi != null && taxi.roads != null)
                        {
                            foreach (var tr in taxi.roads)
                            {
                                if (tr?.points == null || tr.points.Count < 2) continue;
                                for (int i = 0; i < tr.points.Count - 1; i++)
                                {
                                    var a = tr.points[i];
                                    var b = tr.points[i + 1];
                                    if (PointToSegmentDistanceXZ(gx, gz, a.x, a.z, b.x, b.z, out _) <= taxiwayMargin)
                                    {
                                        onTaxiwayOrApron = true;
                                        break;
                                    }
                                }
                                if (onTaxiwayOrApron) break;
                            }
                        }
                    }

                    if (!onTaxiwayOrApron && ab.hangars != null)
                    {
                        foreach (var h in ab.hangars)
                        {
                            var st = h != null ? h.GetSpawnTransform() : null;
                            if (st == null) continue;
                            var hp = st.GlobalPosition();
                            if ((gx - hp.x) * (gx - hp.x) + (gz - hp.z) * (gz - hp.z) <= 28f * 28f)
                            {
                                onTaxiwayOrApron = true;
                                break;
                            }
                        }
                    }

                    if (!onTaxiwayOrApron && ab.verticalLandingPoints != null)
                    {
                        foreach (var vlp in ab.verticalLandingPoints)
                        {
                            if (vlp?.point == null) continue;
                            var vp = vlp.point.GlobalPosition();
                            float rad = Mathf.Max(vlp.size, 15f) + 8f;
                            if ((gx - vp.x) * (gx - vp.x) + (gz - vp.z) * (gz - vp.z) <= rad * rad)
                            {
                                onTaxiwayOrApron = true;
                                break;
                            }
                        }
                    }
                }
            }

            if (roadNet != null && TryProjectOntoRoadNetwork(roadNet, gx, gz, out _, out _, out _, out var nearRoad, out float roadDist))
            {
                if (roadDist <= 9f)
                {
                    onRoad = true;
                    onBridge = nearRoad != null && nearRoad.IsBridge();
                }
            }
        }

        private static bool IsNaturalTerrainCollider(Collider col)
        {
            if (col == null) return false;
            if (col is TerrainCollider) return true;
            if (col.GetComponentInParent<Airbase>() != null) return false;
            if (col.GetComponentInParent<Unit>() != null) return false;
            string n = col.name ?? "";
            if (n.IndexOf("airbase", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("airport", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("runway", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("taxiway", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("apron", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("tarmac", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("road", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("decal", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("bridge", StringComparison.OrdinalIgnoreCase) >= 0 ||
                n.IndexOf("concrete", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                return false;
            }
            return true;
        }

        private static GroundSample SampleGroundPoint(
            float gx,
            float gz,
            List<Airbase> airbases,
            RoadNetwork roadNet,
            float runwayExtraMargin = 20f)
        {
            float seaY = Datum.SeaLevel.y;
            float groundY = seaY - 50f;
            Vector3 normal = Vector3.up;
            bool hitTerrain = false;
            bool isTerrainCollider = false;
            string surfaceName = null;

            // Primary: Nuclear Option's own PathfindingAgent.RaycastTerrain
            if (PathfindingAgent.RaycastTerrain(new GlobalPosition(gx, 10000f, gz), out RaycastHit nativeHit) && nativeHit.collider != null)
            {
                var parentUnit = nativeHit.collider.GetComponentInParent<Unit>();
                if (parentUnit == null || parentUnit is Scenery)
                {
                    groundY = nativeHit.point.ToGlobalPosition().y;
                    normal = nativeHit.normal.sqrMagnitude > 0.001f ? nativeHit.normal.normalized : Vector3.up;
                    hitTerrain = true;
                    isTerrainCollider = IsNaturalTerrainCollider(nativeHit.collider);
                    surfaceName = nativeHit.collider.name;
                }
            }

            if (!hitTerrain)
            {
                Vector3 rayStart = new GlobalPosition(gx, 12000f, gz).ToLocalPosition();
                int mask = PhysicsLayers.StaticsMask;
                if (mask == 0) mask = Physics.DefaultRaycastLayers;

                var hits = Physics.RaycastAll(rayStart, Vector3.down, 16000f, mask, QueryTriggerInteraction.Ignore);
                RaycastHit? bestGroundHit = null;
                RaycastHit? fallbackHit = null;

                if (hits != null && hits.Length > 0)
                {
                    Array.Sort(hits, (a, b) => a.distance.CompareTo(b.distance));
                    foreach (var h in hits)
                    {
                        if (h.collider == null) continue;
                        if (!fallbackHit.HasValue) fallbackHit = h;
                        var parentUnit = h.collider.GetComponentInParent<Unit>();
                        if (parentUnit == null || parentUnit is Scenery)
                        {
                            bestGroundHit = h;
                            break;
                        }
                    }
                }

                var chosen = bestGroundHit ?? fallbackHit;
                if (chosen.HasValue)
                {
                    var gp = chosen.Value.point.ToGlobalPosition();
                    groundY = gp.y;
                    normal = chosen.Value.normal.sqrMagnitude > 0.001f ? chosen.Value.normal.normalized : Vector3.up;
                    hitTerrain = true;
                    isTerrainCollider = IsNaturalTerrainCollider(chosen.Value.collider);
                    surfaceName = chosen.Value.collider.name;
                }
            }

            ClassifyAirbaseAndRoadSurface(gx, gz, airbases, roadNet, out bool onRunway, out bool onTaxiwayOrApron, out bool onRoad, out bool onBridge, runwayExtraMargin);
            float slopeDeg = Vector3.Angle(normal, Vector3.up);
            bool isUnderwater = !onBridge && (groundY < seaY + 0.05f);

            return new GroundSample
            {
                x = gx,
                z = gz,
                groundY = groundY,
                seaLevelY = seaY,
                hitTerrain = hitTerrain,
                isUnderwater = isUnderwater,
                slopeDeg = slopeDeg,
                normal = normal,
                onRunway = onRunway,
                onTaxiwayOrApron = onTaxiwayOrApron,
                onRoad = onRoad,
                onBridge = onBridge,
                isTerrainCollider = isTerrainCollider,
                surfaceCollider = surfaceName
            };
        }

        private class PointXZDto
        {
            public float x { get; set; }
            public float z { get; set; }
        }

        private class SampleTerrainRequest
        {
            public List<PointXZDto> points { get; set; }
            public List<float[]> pairs { get; set; }
        }

        private static List<Vector2> ParsePointsXZ(string json)
        {
            var list = new List<Vector2>();
            if (string.IsNullOrWhiteSpace(json)) return list;
            string trimmed = json.Trim();
            if (trimmed.StartsWith("["))
            {
                if (trimmed.Contains("{"))
                {
                    var pts = JsonConvert.DeserializeObject<List<PointXZDto>>(trimmed);
                    if (pts != null) foreach (var p in pts) list.Add(new Vector2(p.x, p.z));
                }
                else
                {
                    var pairs = JsonConvert.DeserializeObject<List<float[]>>(trimmed);
                    if (pairs != null)
                    {
                        foreach (var arr in pairs)
                        {
                            if (arr != null && arr.Length >= 2) list.Add(new Vector2(arr[0], arr[1]));
                        }
                    }
                }
            }
            else
            {
                var req = JsonConvert.DeserializeObject<SampleTerrainRequest>(trimmed);
                if (req?.points != null) foreach (var p in req.points) list.Add(new Vector2(p.x, p.z));
                if (req?.pairs != null)
                {
                    foreach (var arr in req.pairs)
                    {
                        if (arr != null && arr.Length >= 2) list.Add(new Vector2(arr[0], arr[1]));
                    }
                }
            }
            return list;
        }

        private CommandResponse HandleSampleTerrain(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || string.IsNullOrWhiteSpace(args[0]))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-sample-terrain <pointsJson>");
            }

            Physics.SyncTransforms();
            var coords = ParsePointsXZ(args[0]);
            var airbases = CollectAllAirbases();
            var roadNet = GetActiveRoadNetwork(false);
            var results = new List<object>(coords.Count);

            foreach (var pt in coords)
            {
                var s = SampleGroundPoint(pt.x, pt.y, airbases, roadNet);
                results.Add(new
                {
                    x = s.x,
                    z = s.z,
                    groundY = Mathf.Round(s.groundY * 100f) / 100f,
                    seaLevelY = s.seaLevelY,
                    hitTerrain = s.hitTerrain,
                    isUnderwater = s.isUnderwater,
                    slopeDeg = Mathf.Round(s.slopeDeg * 100f) / 100f,
                    normal = new
                    {
                        x = Mathf.Round(s.normal.x * 1000f) / 1000f,
                        y = Mathf.Round(s.normal.y * 1000f) / 1000f,
                        z = Mathf.Round(s.normal.z * 1000f) / 1000f
                    },
                    onRunway = s.onRunway,
                    onTaxiwayOrApron = s.onTaxiwayOrApron,
                    onRunwayOrApron = s.onRunway || s.onTaxiwayOrApron,
                    onRoad = s.onRoad,
                    onBridge = s.onBridge,
                    isTerrainCollider = s.isTerrainCollider,
                    surfaceCollider = s.surfaceCollider
                });
            }

            return JsonOk(new
            {
                count = results.Count,
                seaLevelY = Datum.SeaLevel.y,
                samples = results
            });
        });

        private class CheckPlacementRequest
        {
            public string typeJsonKey { get; set; }
            public float? radius { get; set; }
            public float? length { get; set; }
            public float? width { get; set; }
            public float? height { get; set; }
            public float? yawDeg { get; set; }
            public float? maxSlopeDeg { get; set; }
            public bool? allowWater { get; set; }
            public bool? allowRunwayOrApron { get; set; }
            public bool? allowRoads { get; set; }
            public float? runwayClearance { get; set; }
            public bool? requireNaturalTerrain { get; set; }
            public List<PointXZDto> points { get; set; }
            public List<float[]> pairs { get; set; }
        }

        private class SinglePlacementEval
        {
            public bool valid;
            public GroundSample ground;
            public float maxCornerDeltaY;
            public List<string> reasons;
            public List<object> blockingColliders;
        }

        private static SinglePlacementEval EvaluatePlacementAt(
            float gx,
            float gz,
            float halfW,
            float halfH,
            float halfL,
            float yawDeg,
            float maxSlopeDeg,
            bool isNavalUnit,
            bool allowWater,
            bool allowRunwayOrApron,
            bool allowRoads,
            List<Airbase> airbases,
            RoadNetwork roadNet,
            List<Unit> activeUnits,
            float runwayExtraMargin = 20f,
            bool requireNaturalTerrain = false)
        {
            var s = SampleGroundPoint(gx, gz, airbases, roadNet, runwayExtraMargin);
            var reasons = new List<string>();
            var blockers = new List<object>();

            if (!s.hitTerrain && !isNavalUnit)
            {
                reasons.Add("no_terrain_surface");
            }
            if (isNavalUnit)
            {
                if (!s.isUnderwater)
                    reasons.Add("ship_on_land");
            }
            else if (s.isUnderwater && !allowWater)
            {
                reasons.Add("underwater");
            }

            if (!isNavalUnit && s.slopeDeg > maxSlopeDeg)
            {
                reasons.Add($"slope_too_steep({s.slopeDeg:F1}deg>{maxSlopeDeg:F1}deg)");
            }

            if (!allowRunwayOrApron && (s.onRunway || s.onTaxiwayOrApron))
            {
                reasons.Add(s.onRunway ? "on_runway" : "on_taxiway_or_apron");
            }

            if (!allowRoads && s.onRoad)
            {
                reasons.Add("on_road");
            }

            if (!isNavalUnit && requireNaturalTerrain && !s.isTerrainCollider)
            {
                reasons.Add($"not_natural_terrain({s.surfaceCollider ?? "unknown"})");
            }

            // Full oriented footprint check (4 corners + 4 edge midpoints) for elevation flatness,
            // runway/taxiway/apron/road clearance, water, and natural terrain surface.
            float maxCornerDeltaY = 0f;
            bool footprintOnRunway = s.onRunway;
            bool footprintOnTaxiwayOrApron = s.onTaxiwayOrApron;
            bool footprintOnRoad = s.onRoad;
            bool footprintUnderwater = s.isUnderwater;
            bool footprintAllTerrain = s.isTerrainCollider;
            string nonTerrainCollider = s.isTerrainCollider ? null : s.surfaceCollider;

            if (!isNavalUnit && (halfW >= 1.5f || halfL >= 1.5f))
            {
                Quaternion rotY = Quaternion.Euler(0f, yawDeg, 0f);
                Vector3[] perimeter =
                {
                    rotY * new Vector3(-halfW, 0f, -halfL),
                    rotY * new Vector3(halfW, 0f, -halfL),
                    rotY * new Vector3(-halfW, 0f, halfL),
                    rotY * new Vector3(halfW, 0f, halfL),
                    rotY * new Vector3(0f, 0f, -halfL),
                    rotY * new Vector3(0f, 0f, halfL),
                    rotY * new Vector3(-halfW, 0f, 0f),
                    rotY * new Vector3(halfW, 0f, 0f)
                };
                foreach (var c in perimeter)
                {
                    var cs = SampleGroundPoint(gx + c.x, gz + c.z, airbases, roadNet, runwayExtraMargin);
                    float dy = Mathf.Abs(cs.groundY - s.groundY);
                    if (dy > maxCornerDeltaY) maxCornerDeltaY = dy;
                    if (cs.onRunway) footprintOnRunway = true;
                    if (cs.onTaxiwayOrApron) footprintOnTaxiwayOrApron = true;
                    if (cs.onRoad) footprintOnRoad = true;
                    if (cs.isUnderwater) footprintUnderwater = true;
                    if (!cs.isTerrainCollider)
                    {
                        footprintAllTerrain = false;
                        if (nonTerrainCollider == null) nonTerrainCollider = cs.surfaceCollider;
                    }
                }
                float maxAllowedDelta = Mathf.Max(2.5f, Mathf.Max(halfW, halfL) * 0.8f * Mathf.Tan(maxSlopeDeg * Mathf.Deg2Rad) + 1.5f);
                if (maxCornerDeltaY > maxAllowedDelta)
                {
                    reasons.Add($"uneven_ground_delta({maxCornerDeltaY:F1}m)");
                }
                if (!allowWater && footprintUnderwater && !s.isUnderwater)
                {
                    reasons.Add("footprint_over_water");
                }
                if (!allowRunwayOrApron && footprintOnRunway && !s.onRunway)
                {
                    reasons.Add("footprint_on_runway");
                }
                if (!allowRunwayOrApron && footprintOnTaxiwayOrApron && !s.onTaxiwayOrApron)
                {
                    reasons.Add("footprint_on_taxiway_or_apron");
                }
                if (!allowRoads && footprintOnRoad && !s.onRoad)
                {
                    reasons.Add("footprint_on_road");
                }
                if (requireNaturalTerrain && !footprintAllTerrain && s.isTerrainCollider)
                {
                    reasons.Add($"footprint_not_natural_terrain({nonTerrainCollider ?? "unknown"})");
                }
            }

            s.onRunway = footprintOnRunway;
            s.onTaxiwayOrApron = footprintOnTaxiwayOrApron;
            s.onRoad = footprintOnRoad;
            s.isTerrainCollider = footprintAllTerrain;

            // Physics OverlapBox clearance check (raised 0.75m above groundY to avoid ground surface false-hits)
            float baseElev = isNavalUnit ? Mathf.Max(s.seaLevelY, s.groundY) : s.groundY;
            Vector3 boxCenterLocal = new GlobalPosition(gx, baseElev + halfH + 0.75f, gz).ToLocalPosition();
            Vector3 halfExtents = new Vector3(Mathf.Max(0.5f, halfW), Mathf.Max(0.5f, halfH), Mathf.Max(0.5f, halfL));
            Quaternion boxRot = Quaternion.Euler(0f, yawDeg, 0f);

            int overlapMask = PhysicsLayers.AllTangible | PhysicsLayers.StaticsMask | PhysicsLayers.ExclusionZonesMask;
            if (overlapMask == 0) overlapMask = Physics.AllLayers;

            var cols = Physics.OverlapBox(boxCenterLocal, halfExtents, boxRot, overlapMask, QueryTriggerInteraction.Collide);
            var seenNames = new HashSet<string>();
            if (cols != null)
            {
                foreach (var col in cols)
                {
                    if (col == null) continue;
                    if (col is TerrainCollider) continue;
                    // Skip the ground mesh collider we landed on unless it's an exclusion zone or unit
                    var unit = col.GetComponentInParent<Unit>();
                    bool isExclusion = ((1 << col.gameObject.layer) & PhysicsLayers.ExclusionZonesMask) != 0;
                    if (unit == null && !isExclusion && col.name == s.surfaceCollider)
                        continue;
                    if (col.isTrigger && !isExclusion && unit == null)
                        continue;

                    string key = unit != null ? (unit.UniqueName ?? unit.name) : col.name;
                    if (!seenNames.Add(key)) continue;

                    blockers.Add(new
                    {
                        colliderName = col.name,
                        layer = LayerMask.LayerToName(col.gameObject.layer),
                        isExclusionZone = isExclusion,
                        unitUniqueName = unit?.UniqueName,
                        unitType = unit?.definition?.jsonKey
                    });
                }
            }

            // Also check active UnitRegistry footprint distances (guards against LOD-disabled colliders far from origin)
            if (activeUnits != null)
            {
                float myRad = Mathf.Sqrt(halfW * halfW + halfL * halfL);
                foreach (var u in activeUnits)
                {
                    if (u == null || u.disabled) continue;
                    var up = u.GlobalPosition();
                    float dx = up.x - gx;
                    float dz = up.z - gz;
                    float uHalfW = u.definition != null ? Mathf.Max(1.5f, u.definition.width * 0.5f) : 3f;
                    float uHalfL = u.definition != null ? Mathf.Max(1.5f, u.definition.length * 0.5f) : 3f;
                    float uRad = Mathf.Sqrt(uHalfW * uHalfW + uHalfL * uHalfL);
                    float minClear = myRad + uRad + 1.5f;
                    if (dx * dx + dz * dz < minClear * minClear)
                    {
                        // Ignore high-altitude airborne aircraft overhead
                        if (u is Aircraft && Mathf.Abs(up.y - baseElev) > halfH * 2f + 25f) continue;
                        string key = u.UniqueName ?? u.name;
                        if (seenNames.Add(key))
                        {
                            blockers.Add(new
                            {
                                colliderName = u.name,
                                layer = "UnitFootprint",
                                isExclusionZone = false,
                                unitUniqueName = u.UniqueName,
                                unitType = u.definition?.jsonKey
                            });
                        }
                    }
                }
            }

            if (blockers.Count > 0)
            {
                reasons.Add($"blocked_by_{blockers.Count}_object(s)");
            }

            return new SinglePlacementEval
            {
                valid = reasons.Count == 0,
                ground = s,
                maxCornerDeltaY = maxCornerDeltaY,
                reasons = reasons,
                blockingColliders = blockers
            };
        }

        private static void ResolveFootprint(
            string typeJsonKey,
            float? radius,
            float? width,
            float? length,
            float? height,
            out float halfW,
            out float halfH,
            out float halfL,
            out bool isNavalUnit)
        {
            isNavalUnit = false;
            UnitDefinition def = null;
            if (!string.IsNullOrEmpty(typeJsonKey) && Encyclopedia.Lookup != null)
            {
                Encyclopedia.Lookup.TryGetValue(typeJsonKey, out def);
            }
            if (def is ShipDefinition) isNavalUnit = true;

            float w = width ?? (def != null && def.width > 0f ? def.width : (radius.HasValue ? radius.Value * 2f : 6f));
            float l = length ?? (def != null && def.length > 0f ? def.length : (radius.HasValue ? radius.Value * 2f : 8f));
            float h = height ?? (def != null && def.height > 0f ? def.height : 4f);

            halfW = Mathf.Max(1f, w * 0.5f);
            halfL = Mathf.Max(1f, l * 0.5f);
            halfH = Mathf.Max(1f, h * 0.5f);
        }

        private CommandResponse HandleCheckPlacement(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || string.IsNullOrWhiteSpace(args[0]))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-check-placement <requestJson>");
            }

            var req = JsonConvert.DeserializeObject<CheckPlacementRequest>(args[0]);
            if (req == null)
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Invalid check-placement JSON payload.");
            }

            var coords = new List<Vector2>();
            if (req.points != null) foreach (var p in req.points) coords.Add(new Vector2(p.x, p.z));
            if (req.pairs != null)
            {
                foreach (var arr in req.pairs)
                {
                    if (arr != null && arr.Length >= 2) coords.Add(new Vector2(arr[0], arr[1]));
                }
            }

            ResolveFootprint(req.typeJsonKey, req.radius, req.width, req.length, req.height, out float halfW, out float halfH, out float halfL, out bool isNaval);
            float yawDeg = req.yawDeg ?? 0f;
            float maxSlopeDeg = req.maxSlopeDeg ?? 18f;
            bool allowWater = req.allowWater ?? isNaval;
            bool allowRunwayOrApron = req.allowRunwayOrApron ?? false;
            bool allowRoads = req.allowRoads ?? true;
            float runwayClearance = req.runwayClearance ?? 20f;
            bool requireNaturalTerrain = req.requireNaturalTerrain ?? false;

            Physics.SyncTransforms();
            var airbases = CollectAllAirbases();
            var roadNet = GetActiveRoadNetwork(false);
            var activeUnits = UnitRegistry.allUnits ?? new List<Unit>();

            var results = new List<object>(coords.Count);
            int validCount = 0;

            foreach (var pt in coords)
            {
                var ev = EvaluatePlacementAt(
                    pt.x, pt.y,
                    halfW, halfH, halfL,
                    yawDeg, maxSlopeDeg,
                    isNaval, allowWater, allowRunwayOrApron, allowRoads,
                    airbases, roadNet, activeUnits,
                    runwayClearance, requireNaturalTerrain
                );
                if (ev.valid) validCount++;
                results.Add(new
                {
                    x = pt.x,
                    z = pt.y,
                    valid = ev.valid,
                    groundY = Mathf.Round(ev.ground.groundY * 100f) / 100f,
                    spawnY = Mathf.Round((isNaval ? ev.ground.seaLevelY : ev.ground.groundY) * 100f) / 100f,
                    slopeDeg = Mathf.Round(ev.ground.slopeDeg * 100f) / 100f,
                    maxCornerDeltaY = Mathf.Round(ev.maxCornerDeltaY * 100f) / 100f,
                    isUnderwater = ev.ground.isUnderwater,
                    isTerrainCollider = ev.ground.isTerrainCollider,
                    surfaceCollider = ev.ground.surfaceCollider,
                    onRunwayOrApron = ev.ground.onRunway || ev.ground.onTaxiwayOrApron,
                    onRoad = ev.ground.onRoad,
                    reasons = ev.reasons,
                    blockingColliders = ev.blockingColliders
                });
            }

            return JsonOk(new
            {
                typeJsonKey = req.typeJsonKey,
                footprint = new { width = halfW * 2f, length = halfL * 2f, height = halfH * 2f, isNaval },
                checkedCount = results.Count,
                validCount,
                results
            });
        });

        private class FindClearGroundRequest
        {
            public string airbase { get; set; }
            public float? x { get; set; }
            public float? z { get; set; }
            public float? minRadius { get; set; }
            public float? maxRadius { get; set; }
            public int? count { get; set; }
            public float? minSpacing { get; set; }
            public float? maxSlopeDeg { get; set; }
            public bool? avoidRunways { get; set; }
            public bool? avoidRoads { get; set; }
            public string typeJsonKey { get; set; }
            public float? radius { get; set; }
            public float? yawDeg { get; set; }
            public float? runwayClearance { get; set; }
            public bool? requireNaturalTerrain { get; set; }
            public int? seed { get; set; }
        }

        private CommandResponse HandleFindClearGround(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || string.IsNullOrWhiteSpace(args[0]))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-find-clear-ground <requestJson>");
            }

            var req = JsonConvert.DeserializeObject<FindClearGroundRequest>(args[0]);
            if (req == null)
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Invalid find-clear-ground JSON payload.");
            }

            Physics.SyncTransforms();
            var airbases = CollectAllAirbases();
            var roadNet = GetActiveRoadNetwork(false);
            var activeUnits = UnitRegistry.allUnits ?? new List<Unit>();

            float centerX;
            float centerZ;
            string resolvedAirbaseName = null;

            if (!string.IsNullOrEmpty(req.airbase))
            {
                var ab = airbases.FirstOrDefault(a =>
                    string.Equals(GetAirbaseUniqueName(a), req.airbase, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a.name ?? "", req.airbase, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(a.SavedAirbase?.DisplayName ?? "", req.airbase, StringComparison.OrdinalIgnoreCase)
                );
                if (ab == null)
                {
                    return CommandResponse.Create(StatusCode.BadArguments, $"Airbase \"{req.airbase}\" not found.");
                }
                var c = GetAirbaseCenter(ab);
                centerX = c.x;
                centerZ = c.z;
                resolvedAirbaseName = GetAirbaseUniqueName(ab);
            }
            else if (req.x.HasValue && req.z.HasValue)
            {
                centerX = req.x.Value;
                centerZ = req.z.Value;
            }
            else
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Provide either \"airbase\" name or center \"x\" and \"z\" coordinates.");
            }

            int targetCount = Mathf.Clamp(req.count ?? 4, 1, 64);
            float minR = Mathf.Max(0f, req.minRadius ?? 180f);
            float maxR = Mathf.Max(minR + 20f, req.maxRadius ?? 1000f);
            float maxSlopeDeg = req.maxSlopeDeg ?? 15f;
            bool avoidRunways = req.avoidRunways ?? true;
            bool avoidRoads = req.avoidRoads ?? true;
            float yawDeg = req.yawDeg ?? 0f;
            float runwayClearance = req.runwayClearance ?? 20f;
            bool requireNaturalTerrain = req.requireNaturalTerrain ?? false;
            int seed = req.seed ?? 1337;

            ResolveFootprint(req.typeJsonKey, req.radius, null, null, null, out float halfW, out float halfH, out float halfL, out bool isNaval);
            float footprintDiameter = 2f * Mathf.Sqrt(halfW * halfW + halfL * halfL) + 4f;
            float minSpacing = Mathf.Max(Mathf.Max(5f, req.minSpacing ?? 45f), footprintDiameter);
            float minSpacingSq = minSpacing * minSpacing;

            var acceptedCoords = new List<Vector2>();
            var acceptedOut = new List<object>();
            int maxCandidates = Mathf.Max(240, targetCount * 60);
            const float goldenAngle = 2.39996323f; // radians (~137.508 deg)
            float phaseOffset = (seed % 360) * Mathf.Deg2Rad;
            int tested = 0;

            for (int i = 0; i < maxCandidates && acceptedOut.Count < targetCount; i++)
            {
                tested++;
                float frac = (i + 0.5f) / maxCandidates;
                float r = Mathf.Sqrt(Mathf.Lerp(minR * minR, maxR * maxR, frac));
                float theta = phaseOffset + i * goldenAngle;
                float candX = centerX + Mathf.Cos(theta) * r;
                float candZ = centerZ + Mathf.Sin(theta) * r;

                bool tooClose = false;
                foreach (var prev in acceptedCoords)
                {
                    float dx = candX - prev.x;
                    float dz = candZ - prev.y;
                    if (dx * dx + dz * dz < minSpacingSq)
                    {
                        tooClose = true;
                        break;
                    }
                }
                if (tooClose) continue;

                var ev = EvaluatePlacementAt(
                    candX, candZ,
                    halfW, halfH, halfL,
                    yawDeg, maxSlopeDeg,
                    isNaval, isNaval, !avoidRunways, !avoidRoads,
                    airbases, roadNet, activeUnits,
                    runwayClearance, requireNaturalTerrain
                );
                if (!ev.valid) continue;

                acceptedCoords.Add(new Vector2(candX, candZ));
                float spawnY = isNaval ? ev.ground.seaLevelY : ev.ground.groundY;
                float bearingDeg = (Mathf.Atan2(candX - centerX, candZ - centerZ) * Mathf.Rad2Deg + 360f) % 360f;
                acceptedOut.Add(new
                {
                    x = Mathf.Round(candX * 100f) / 100f,
                    y = Mathf.Round(spawnY * 100f) / 100f,
                    z = Mathf.Round(candZ * 100f) / 100f,
                    groundY = Mathf.Round(ev.ground.groundY * 100f) / 100f,
                    slopeDeg = Mathf.Round(ev.ground.slopeDeg * 100f) / 100f,
                    distanceFromCenter = Mathf.Round(r * 10f) / 10f,
                    bearingDeg = Mathf.Round(bearingDeg * 10f) / 10f
                });
            }

            return JsonOk(new
            {
                ok = acceptedOut.Count == targetCount,
                airbase = resolvedAirbaseName,
                center = new { x = centerX, z = centerZ },
                requested = targetCount,
                found = acceptedOut.Count,
                candidatesTested = tested,
                positions = acceptedOut
            });
        });

        private class ListRoadsRequest
        {
            public float? x { get; set; }
            public float? z { get; set; }
            public float? radius { get; set; }
            public float? minX { get; set; }
            public float? maxX { get; set; }
            public float? minZ { get; set; }
            public float? maxZ { get; set; }
            public int? limit { get; set; }
            public bool? seaLanes { get; set; }
            public bool? fullPoints { get; set; }
        }

        private CommandResponse HandleListRoads(IReadOnlyList<string> args) => RunMain(() =>
        {
            var req = (args != null && args.Count > 0 && !string.IsNullOrWhiteSpace(args[0]))
                ? JsonConvert.DeserializeObject<ListRoadsRequest>(args[0])
                : new ListRoadsRequest();
            req ??= new ListRoadsRequest();

            bool useSea = req.seaLanes ?? false;
            var net = GetActiveRoadNetwork(useSea);
            if (net == null || net.roads == null)
            {
                return JsonOk(new { exists = false, totalRoads = 0, matched = 0, roads = Array.Empty<object>() });
            }

            bool hasRadius = req.x.HasValue && req.z.HasValue && req.radius.HasValue && req.radius.Value > 0f;
            bool hasBBox = req.minX.HasValue && req.maxX.HasValue && req.minZ.HasValue && req.maxZ.HasValue;
            int limit = Mathf.Clamp(req.limit ?? 50, 1, 300);
            bool fullPoints = req.fullPoints ?? false;

            var matched = new List<(int idx, Road road, float minDist)>();

            for (int i = 0; i < net.roads.Count; i++)
            {
                var r = net.roads[i];
                if (r == null || r.points == null || r.points.Count < 2) continue;

                float minDist = 0f;
                if (hasRadius)
                {
                    minDist = float.PositiveInfinity;
                    for (int s = 0; s < r.points.Count - 1; s++)
                    {
                        float d = PointToSegmentDistanceXZ(req.x.Value, req.z.Value, r.points[s].x, r.points[s].z, r.points[s + 1].x, r.points[s + 1].z, out _);
                        if (d < minDist) minDist = d;
                    }
                    if (minDist > req.radius.Value) continue;
                }
                else if (hasBBox)
                {
                    bool anyIn = r.points.Any(p =>
                        p.x >= req.minX.Value && p.x <= req.maxX.Value &&
                        p.z >= req.minZ.Value && p.z <= req.maxZ.Value);
                    if (!anyIn) continue;
                }

                matched.Add((i, r, minDist));
            }

            if (hasRadius)
            {
                matched.Sort((a, b) => a.minDist.CompareTo(b.minDist));
            }

            var outList = new List<object>();
            foreach (var item in matched.Take(limit))
            {
                var pts = item.road.points;
                var first = pts[0];
                var second = pts[1];
                var last = pts[pts.Count - 1];
                float initHeading = (Mathf.Atan2(second.x - first.x, second.z - first.z) * Mathf.Rad2Deg + 360f) % 360f;

                List<object> serializedPts;
                if (fullPoints || pts.Count <= 24)
                {
                    serializedPts = pts.Select(ToPosObj).ToList();
                }
                else
                {
                    serializedPts = new List<object>();
                    int step = Mathf.Max(1, pts.Count / 20);
                    for (int k = 0; k < pts.Count - 1; k += step) serializedPts.Add(ToPosObj(pts[k]));
                    serializedPts.Add(ToPosObj(last));
                }

                outList.Add(new
                {
                    roadIndex = item.idx,
                    bridge = item.road.IsBridge(),
                    length = Mathf.Round(item.road.length * 10f) / 10f,
                    pointCount = pts.Count,
                    distanceXZ = hasRadius ? (float?)(Mathf.Round(item.minDist * 10f) / 10f) : null,
                    initialHeadingDeg = Mathf.Round(initHeading * 10f) / 10f,
                    start = ToPosObj(first),
                    end = ToPosObj(last),
                    points = serializedPts
                });
            }

            return JsonOk(new
            {
                exists = true,
                networkType = useSea ? "seaLanes" : "roads",
                totalRoads = net.roads.Count,
                totalMatched = matched.Count,
                returned = outList.Count,
                roads = outList
            });
        });

        private CommandResponse HandleFindNearestRoad(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 2 ||
                !float.TryParse(args[0], NumberStyles.Float, CultureInfo.InvariantCulture, out float gx) ||
                !float.TryParse(args[1], NumberStyles.Float, CultureInfo.InvariantCulture, out float gz))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-find-nearest-road <x> <z> [seaLanes]");
            }
            bool useSea = args.Count > 2 && string.Equals(args[2], "true", StringComparison.OrdinalIgnoreCase);
            var net = GetActiveRoadNetwork(useSea);
            if (net == null || net.roads == null || net.roads.Count == 0)
            {
                return JsonOk(new { found = false, message = "No road network loaded on current map." });
            }

            if (!TryProjectOntoRoadNetwork(net, gx, gz, out var nearestPt, out var tangent, out int roadIdx, out var road, out float distXZ))
            {
                return JsonOk(new { found = false });
            }

            // Refine Y using live terrain/bridge raycast if road point Y is 0
            var gs = SampleGroundPoint(nearestPt.x, nearestPt.z, null, null);
            float snappedY = road.IsBridge() && nearestPt.y > gs.seaLevelY ? Mathf.Max(nearestPt.y, gs.groundY) : (gs.hitTerrain ? gs.groundY : nearestPt.y);
            float headingDeg = (Mathf.Atan2(tangent.x, tangent.z) * Mathf.Rad2Deg + 360f) % 360f;
            float oppositeHeadingDeg = (headingDeg + 180f) % 360f;

            return JsonOk(new
            {
                found = true,
                roadIndex = roadIdx,
                bridge = road.IsBridge(),
                roadLength = Mathf.Round(road.length * 10f) / 10f,
                distanceXZ = Mathf.Round(distXZ * 100f) / 100f,
                point = new
                {
                    x = Mathf.Round(nearestPt.x * 100f) / 100f,
                    y = Mathf.Round(snappedY * 100f) / 100f,
                    z = Mathf.Round(nearestPt.z * 100f) / 100f
                },
                tangent = new
                {
                    x = Mathf.Round(tangent.x * 1000f) / 1000f,
                    y = Mathf.Round(tangent.y * 1000f) / 1000f,
                    z = Mathf.Round(tangent.z * 1000f) / 1000f
                },
                headingDeg = Mathf.Round(headingDeg * 10f) / 10f,
                oppositeHeadingDeg = Mathf.Round(oppositeHeadingDeg * 10f) / 10f
            });
        });

        private class FindRoadPathRequest
        {
            public float startX { get; set; }
            public float startZ { get; set; }
            public float endX { get; set; }
            public float endZ { get; set; }
            public int? convoyCount { get; set; }
            public float? spacing { get; set; }
            public float? waypointSpacing { get; set; }
            public bool? seaLanes { get; set; }
        }

        private static (GlobalPosition pos, float headingDeg) SampleAlongPolyline(List<GlobalPosition> poly, float targetDist)
        {
            if (poly == null || poly.Count == 0) return (new GlobalPosition(0, 0, 0), 0f);
            if (poly.Count == 1) return (poly[0], 0f);

            float acc = 0f;
            for (int i = 0; i < poly.Count - 1; i++)
            {
                var a = poly[i];
                var b = poly[i + 1];
                float dx = b.x - a.x;
                float dy = b.y - a.y;
                float dz = b.z - a.z;
                float segLen = Mathf.Sqrt(dx * dx + dy * dy + dz * dz);
                if (segLen < 0.001f) continue;

                float heading = (Mathf.Atan2(dx, dz) * Mathf.Rad2Deg + 360f) % 360f;
                if (acc + segLen >= targetDist || i == poly.Count - 2)
                {
                    float t = Mathf.Clamp01((targetDist - acc) / segLen);
                    var p = new GlobalPosition(
                        Mathf.Lerp(a.x, b.x, t),
                        Mathf.Lerp(a.y, b.y, t),
                        Mathf.Lerp(a.z, b.z, t)
                    );
                    return (p, heading);
                }
                acc += segLen;
            }

            var prev = poly[poly.Count - 2];
            var last = poly[poly.Count - 1];
            float endHeading = (Mathf.Atan2(last.x - prev.x, last.z - prev.z) * Mathf.Rad2Deg + 360f) % 360f;
            return (last, endHeading);
        }

        private CommandResponse HandleFindRoadPath(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || string.IsNullOrWhiteSpace(args[0]))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: nome-find-road-path <requestJson>");
            }

            var req = JsonConvert.DeserializeObject<FindRoadPathRequest>(args[0]);
            if (req == null)
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Invalid find-road-path JSON payload.");
            }

            bool useSea = req.seaLanes ?? false;
            var net = GetActiveRoadNetwork(useSea);
            if (net == null || !net.Exists())
            {
                return JsonOk(new { ok = false, pathfindResult = "NoNetwork", message = "No road network exists on current map." });
            }

            if (net.nodes == null || net.nodes.Count == 0)
            {
                net.RegenerateNetwork();
            }

            Physics.SyncTransforms();
            var startSample = SampleGroundPoint(req.startX, req.startZ, null, null);
            var endSample = SampleGroundPoint(req.endX, req.endZ, null, null);

            var startPos = new GlobalPosition(req.startX, startSample.groundY, req.startZ);
            var endPos = new GlobalPosition(req.endX, endSample.groundY, req.endZ);

            var nodeList = new List<Node>();
            RoadPathfinder.TryPathfind(net, startPos, endPos, nodeList, out var pfResult);

            if (pfResult != RoadPathfinder.PathfindResult.Success || nodeList.Count == 0)
            {
                return JsonOk(new
                {
                    ok = false,
                    pathfindResult = pfResult.ToString(),
                    nodeCount = nodeList.Count
                });
            }

            // Ensure nodeList runs start -> end
            if (nodeList.Count >= 2)
            {
                float dFirst = (nodeList[0].position.x - startPos.x) * (nodeList[0].position.x - startPos.x) +
                               (nodeList[0].position.z - startPos.z) * (nodeList[0].position.z - startPos.z);
                float dLast = (nodeList[nodeList.Count - 1].position.x - startPos.x) * (nodeList[nodeList.Count - 1].position.x - startPos.x) +
                              (nodeList[nodeList.Count - 1].position.z - startPos.z) * (nodeList[nodeList.Count - 1].position.z - startPos.z);
                if (dLast < dFirst)
                {
                    nodeList.Reverse();
                }
            }

            var rawPoints = new List<GlobalPosition>();
            try
            {
                var startInfo = RoadPathfinder.GetStartingRoadPoint(startPos, nodeList);
                if (startInfo.road != null)
                {
                    var leadPts = RoadPathfinder.GetWaypointsToStartNode(startInfo, nodeList, false, out _);
                    if (leadPts != null) rawPoints.AddRange(leadPts);
                }

                for (int i = 0; i < nodeList.Count - 1; i++)
                {
                    var segPts = RoadPathfinder.GetWaypointsBetweenNodes(nodeList[i], nodeList[i + 1], out _);
                    if (segPts != null && segPts.Count > 0)
                    {
                        foreach (var sp in segPts)
                        {
                            if (rawPoints.Count == 0 ||
                                (rawPoints[rawPoints.Count - 1].x - sp.x) * (rawPoints[rawPoints.Count - 1].x - sp.x) +
                                (rawPoints[rawPoints.Count - 1].z - sp.z) * (rawPoints[rawPoints.Count - 1].z - sp.z) > 0.25f)
                            {
                                rawPoints.Add(sp);
                            }
                        }
                    }
                    else
                    {
                        rawPoints.Add(nodeList[i + 1].position);
                    }
                }

                var endNode = nodeList[nodeList.Count - 1];
                var endInfo = RoadPathfinder.GetNearestRoadPoint(endPos, endNode);
                if (endInfo.road != null)
                {
                    var tailPts = RoadPathfinder.GetWaypointsFromEndNode(endInfo, nodeList);
                    if (tailPts != null)
                    {
                        foreach (var tp in tailPts)
                        {
                            if (rawPoints.Count == 0 ||
                                (rawPoints[rawPoints.Count - 1].x - tp.x) * (rawPoints[rawPoints.Count - 1].x - tp.x) +
                                (rawPoints[rawPoints.Count - 1].z - tp.z) * (rawPoints[rawPoints.Count - 1].z - tp.z) > 0.25f)
                            {
                                rawPoints.Add(tp);
                            }
                        }
                    }
                }
            }
            catch
            {
                // Fallback to node positions if road fragment helper throws
                rawPoints.Clear();
                foreach (var n in nodeList) rawPoints.Add(n.position);
            }

            if (rawPoints.Count < 2)
            {
                rawPoints.Clear();
                if (TryProjectOntoRoadNetwork(net, startPos.x, startPos.z, out var spProj, out _, out _, out _, out _))
                    rawPoints.Add(spProj);
                foreach (var n in nodeList) rawPoints.Add(n.position);
                if (TryProjectOntoRoadNetwork(net, endPos.x, endPos.z, out var epProj, out _, out _, out _, out _))
                    rawPoints.Add(epProj);
            }

            // Ensure every polyline point has accurate ground/bridge Y
            var snappedPoly = new List<GlobalPosition>(rawPoints.Count);
            for (int i = 0; i < rawPoints.Count; i++)
            {
                var p = rawPoints[i];
                var gs = SampleGroundPoint(p.x, p.z, null, null);
                float y = gs.hitTerrain ? Mathf.Max(p.y, gs.groundY) : p.y;
                snappedPoly.Add(new GlobalPosition(p.x, y, p.z));
            }

            float totalLength = 0f;
            for (int i = 0; i < snappedPoly.Count - 1; i++)
            {
                var a = snappedPoly[i];
                var b = snappedPoly[i + 1];
                float dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
                totalLength += Mathf.Sqrt(dx * dx + dy * dy + dz * dz);
            }

            // Generate clean spaced VehicleWaypoints along the road path
            float wpSpacing = Mathf.Max(25f, req.waypointSpacing ?? 250f);
            var vehicleWaypoints = new List<object>();
            for (float d = wpSpacing; d < totalLength - wpSpacing * 0.35f; d += wpSpacing)
            {
                var (wp, _) = SampleAlongPolyline(snappedPoly, d);
                vehicleWaypoints.Add(new
                {
                    position = new
                    {
                        x = Mathf.Round(wp.x * 100f) / 100f,
                        y = Mathf.Round(wp.y * 100f) / 100f,
                        z = Mathf.Round(wp.z * 100f) / 100f
                    },
                    objective = ""
                });
            }
            var dest = snappedPoly[snappedPoly.Count - 1];
            vehicleWaypoints.Add(new
            {
                position = new
                {
                    x = Mathf.Round(dest.x * 100f) / 100f,
                    y = Mathf.Round(dest.y * 100f) / 100f,
                    z = Mathf.Round(dest.z * 100f) / 100f
                },
                objective = ""
            });

            // Optional convoy formation spawn slots spaced along the start of the road path!
            // Slot 0 is the lead vehicle (furthest forward along the road start), followed by 1..convoyCount-1 behind it,
            // all facing forward along the road tangent!
            int convoyCount = Mathf.Clamp(req.convoyCount ?? 0, 0, 32);
            float unitSpacing = Mathf.Max(8f, req.spacing ?? 28f);
            var convoySlots = new List<object>();
            if (convoyCount > 0)
            {
                float leadOffset = Mathf.Min(totalLength * 0.5f, (convoyCount - 1) * unitSpacing);
                for (int idx = 0; idx < convoyCount; idx++)
                {
                    float distAlong = Mathf.Max(0f, leadOffset - idx * unitSpacing);
                    var (cp, headingDeg) = SampleAlongPolyline(snappedPoly, distAlong);
                    var cs = SampleGroundPoint(cp.x, cp.z, null, null);
                    float finalY = cs.hitTerrain ? Mathf.Max(cp.y, cs.groundY) : cp.y;
                    Quaternion q = Quaternion.Euler(0f, headingDeg, 0f);
                    convoySlots.Add(new
                    {
                        index = idx,
                        role = idx == 0 ? "leader" : "follower",
                        distanceFromStart = Mathf.Round(distAlong * 10f) / 10f,
                        yawDeg = Mathf.Round(headingDeg * 10f) / 10f,
                        position = new
                        {
                            x = Mathf.Round(cp.x * 100f) / 100f,
                            y = Mathf.Round(finalY * 100f) / 100f,
                            z = Mathf.Round(cp.z * 100f) / 100f
                        },
                        rotation = new { x = q.x, y = q.y, z = q.z, w = q.w }
                    });
                }
            }

            return JsonOk(new
            {
                ok = true,
                pathfindResult = pfResult.ToString(),
                totalLength = Mathf.Round(totalLength * 10f) / 10f,
                rawPointCount = snappedPoly.Count,
                waypointCount = vehicleWaypoints.Count,
                waypoints = vehicleWaypoints,
                convoySlots = convoyCount > 0 ? convoySlots : null
            });
        });
    }

    /// <summary>
    /// Nuclear Option ships a bug that aborts mission start whenever a saved mission defines a
    /// non-null <see cref="SavedFormation"/> on a <see cref="SavedUnitGroup"/>:
    /// MissionManager.StartMission -> Spawner.CreateUnitGroup -> UnitGroup.SetupFromSavedUnitGroup
    /// calls <see cref="UnitFormation.SetShape"/> BEFORE ServerObjectManager.Spawn, so the
    /// NetworkBehaviour IsServer guard is still false and the [Server] method throws
    /// MethodInvocationException. The exception escapes MissionRunner.OnMissionStart, so the
    /// "Mission Start" objective never starts and all outcome chains stall.
    ///
    /// This prefix applies the shape directly to the (not yet spawned) formation component when the
    /// vanilla method would throw. The values are SyncVars and will replicate as soon as the
    /// formation object is spawned, so behavior is identical to a normal SetShape call.
    /// </summary>
    [HarmonyPatch(typeof(UnitFormation), nameof(UnitFormation.SetShape))]
    internal static class UnitFormationSetShapePatch
    {
        private static bool Prefix(UnitFormation __instance, FormationShape shape, float spacing)
        {
            if (__instance == null || __instance.IsServer)
            {
                return true;
            }

            __instance.formationShape = shape;
            __instance.formationSpacing = spacing;
            __instance.SetFormationShape(shape);
            __instance.onUnitGroupShapeChanged?.Invoke();
            return false;
        }
    }
}
