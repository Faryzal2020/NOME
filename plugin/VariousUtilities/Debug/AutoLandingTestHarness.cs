using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Newtonsoft.Json;
using NuclearOption.ModdingApi;
using UnityEngine;
using VariousUtilities.Tools;

namespace VariousUtilities.DebugTools
{
    internal sealed class AutoLandTestRequest
    {
        public string testId;
        public string aircraftType = "Multirole1";
        public string faction;
        public string airfield;
        public float? airfieldHeadingDeg;

        // Position relative to airfield (either map East/North OR runway-relative Behind/Cross)
        public float? relEast;
        public float? relNorth;
        public float? relBehindRunway;
        public float? relCrossRunway;

        // Aircraft rotation (aviation convention: headingDeg 0=N/90=E, pitchDeg +up, rollDeg +right bank)
        public float headingDeg;
        public float pitchDeg;
        public float rollDeg;

        // Initial flight state
        public float speedMps = 160f;
        public float? altitudeAboveAirfield;
        public float? altitudeMsl;

        // Auto-landing trigger & mode
        public float engageDelaySec = 3f;
        public string method = "Fast";
        public bool landNow;
        public string approachStyle = "Auto";
        public bool forceAirbase;
        public bool friendlyOnly = true;
        public bool equipTailHook;

        // Telemetry settings
        public float sampleIntervalSec = 0.25f;
        public float maxDurationSec = 180f;
        public string outputDir;
    }

    /// <summary>
    /// PilotBaseState used exclusively during headless debug telemetry tests.
    /// Flies level/steady for engageDelaySec after spawn, then engages the exact same AutoLandingTool
    /// flight controller used by players while recording high-rate flight telemetry.
    /// </summary>
    internal sealed class DebugAutoLandingPilotState : PilotBaseState
    {
        private readonly AutoLandingTestRun _run;

        public DebugAutoLandingPilotState(AutoLandingTestRun run)
        {
            _run = run;
        }

        public override void EnterState(Pilot pilot)
        {
            base.pilot = pilot;
            aircraft = pilot.aircraft;
            controlInputs = aircraft.GetInputs();
            stateDisplayName = "VU AutoLand Debug Test";
        }

        public override void UpdateState(Pilot pilot)
        {
        }

        public override void FixedUpdateState(Pilot pilot)
        {
            if (_run != null && pilot != null && pilot.aircraft != null)
            {
                _run.OnFixedUpdate(pilot.aircraft, pilot, Time.fixedDeltaTime);
            }
        }

        public override void LeaveState()
        {
        }
    }

    internal sealed class AutoLandingTestRun
    {
        public string TestId { get; }
        public Aircraft Aircraft { get; }
        public Pilot Pilot { get; }
        public AutoLandingTool Tool { get; }
        public FlightTelemetryRecorder Recorder { get; }
        public FlightTelemetryParams Parameters { get; }
        public string OutputDirectory { get; }

        public bool IsDone { get; private set; }
        public string CurrentPhaseName { get; private set; } = "PreDelay";
        public float ElapsedSec { get; private set; }
        public string Outcome { get; private set; } = "Running";
        public string OutcomeDetail { get; private set; } = "";

        private readonly bool _landNow;
        private readonly bool _forceAirbase;
        private readonly Airbase _targetAirbase;
        private readonly Vector3 _spawnHoldDirFlat;
        private readonly float _spawnHoldMsl;
        private readonly float _spawnHoldSpeed;
        private bool _engaged;

        public AutoLandingTestRun(
            string testId,
            Aircraft aircraft,
            Pilot pilot,
            AutoLandingTool tool,
            FlightTelemetryRecorder recorder,
            FlightTelemetryParams parameters,
            Airbase targetAirbase,
            bool landNow,
            bool forceAirbase,
            string outputDirectory)
        {
            TestId = testId;
            Aircraft = aircraft;
            Pilot = pilot;
            Tool = tool;
            Recorder = recorder;
            Parameters = parameters;
            _targetAirbase = targetAirbase;
            _landNow = landNow;
            _forceAirbase = forceAirbase;
            OutputDirectory = outputDirectory;
            _spawnHoldDirFlat = FlightTelemetryRecorder.DirFromHeading(parameters.spawnHeadingDeg);
            _spawnHoldMsl = parameters.spawnMslM;
            _spawnHoldSpeed = parameters.spawnSpeedMps;
        }

        public void OnFixedUpdate(Aircraft aircraft, Pilot pilot, float dt)
        {
            if (IsDone || aircraft == null || pilot == null)
                return;

            if (dt <= 0.0001f) dt = 0.02f;
            ElapsedSec += dt;

            // Check crash / water / destruction first
            if (aircraft.disabled || pilot.dead || pilot.ejected || (aircraft.cockpit != null && aircraft.cockpit.IsDetached()))
            {
                Finish("Crashed", $"Aircraft disabled/destroyed during {CurrentPhaseName}");
                return;
            }

            try
            {
                if (WaterManager.IsUnderWater(aircraft.transform.position))
                {
                    Finish("WaterImpact", $"Hit water during {CurrentPhaseName}");
                    return;
                }
            }
            catch { }

            if (ElapsedSec >= Parameters.maxDurationSec)
            {
                Finish("Timeout", $"Exceeded maxDurationSec ({Parameters.maxDurationSec:F0}s) in phase {CurrentPhaseName}");
                return;
            }

            // Phase 0: Pre-engagement delay after spawn (hold steady initial heading, altitude, and speed)
            if (!_engaged)
            {
                if (ElapsedSec < Parameters.engageDelaySec)
                {
                    CurrentPhaseName = "PreDelay";
                    HoldSteadyPreDelay(aircraft);
                    Recorder.Tick(ElapsedSec, CurrentPhaseName, aircraft, Tool);
                    return;
                }

                // Engage AutoLandingTool!
                _engaged = true;
                if (_forceAirbase && _targetAirbase != null)
                {
                    Tool.SetManualAirbaseOverride(_targetAirbase);
                }
                else
                {
                    Tool.SetManualAirbaseOverride(null);
                }

                bool ok = _landNow
                    ? Tool.TryEngageLandNow(aircraft, pilot)
                    : Tool.TryEngage(aircraft, pilot);

                if (!ok)
                {
                    string reason = !string.IsNullOrEmpty(Tool.LastStatusNote)
                        ? Tool.LastStatusNote
                        : "TryEngage returned false";
                    Finish("EngageFailed", reason);
                    return;
                }

                Recorder.RecordEngage(ElapsedSec, Tool);
                CurrentPhaseName = Tool.Phase.ToString();
                Recorder.Tick(ElapsedSec, CurrentPhaseName, aircraft, Tool, forceSample: true);
            }

            // Active Auto Landing control tick (exact same flight controller used by players!)
            bool filtered = Tool.StepHeadlessTestControl(aircraft, pilot, dt);
            if (!filtered && Tool.IsActive)
            {
                aircraft.FilterInputs();
            }

            if (!Tool.IsActive)
            {
                string resetReason = Tool.LastResetReason ?? "";
                if (resetReason.IndexOf("Complete", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    Finish("Completed", resetReason);
                }
                else if (aircraft.disabled || pilot.dead || pilot.ejected)
                {
                    Finish("Crashed", string.IsNullOrEmpty(resetReason) ? "Aircraft disabled" : resetReason);
                }
                else
                {
                    Finish("Aborted", string.IsNullOrEmpty(resetReason) ? "AutoLanding disengaged" : resetReason);
                }
                return;
            }

            CurrentPhaseName = Tool.Phase.ToString();
            Recorder.Tick(ElapsedSec, CurrentPhaseName, aircraft, Tool);
        }

        private void HoldSteadyPreDelay(Aircraft aircraft)
        {
            ControlInputs inputs = aircraft.GetInputs();
            if (inputs == null)
                return;

            float speedErr = aircraft.speed - _spawnHoldSpeed;
            inputs.throttle = Mathf.Clamp(0.65f - speedErr * 0.05f, 0.1f, 1.0f);
            inputs.brake = 0f;
            inputs.customAxis1 = 1f;

            if (aircraft.autopilot != null)
            {
                Vector3 aimLocal = aircraft.transform.position + _spawnHoldDirFlat * 2000f;
                aimLocal.y = Datum.LocalSeaY + _spawnHoldMsl;
                aircraft.autopilot.AutoAim(aimLocal.ToGlobalPosition(),
                    aimVelocity: true, ignoreCollisions: false, runwayAlign: false,
                    effort: 0.7f, bankAllowed: 20f, followTerrain: false, altitudeHold: 0f, Vector3.zero);
            }
            else
            {
                aircraft.FilterInputs();
            }
        }

        public void ForceStop(string reason)
        {
            if (!IsDone)
            {
                Finish("Stopped", reason);
            }
        }

        private void Finish(string outcome, string detail)
        {
            if (IsDone)
                return;

            IsDone = true;
            Outcome = outcome;
            OutcomeDetail = detail ?? "";
            CurrentPhaseName = outcome;

            Recorder.FinalizeAndWrite(ElapsedSec, outcome, OutcomeDetail, Aircraft, Tool, OutputDirectory);

            if (Tool != null && Tool.IsActive)
            {
                Tool.Reset(silent: true, reason: outcome);
            }

            VariousUtilitiesPlugin.Log?.LogInfo(
                $"[AutoLandTest] Finished '{TestId}': outcome={Outcome} ({OutcomeDetail}), " +
                $"t={ElapsedSec:F1}s, samples={Recorder.SampleCount}, file={Recorder.WrittenFilePath}");
        }
    }

    /// <summary>
    /// Exposes DedicatedServerCommands for automated flight-path telemetry gathering and testing
    /// of Auto Landing on any aircraft in headless Nuclear Option.
    /// </summary>
    internal sealed class AutoLandingTestHarness
    {
        private readonly VariousUtilitiesConfig _config;
        private bool _commandsRegistered;
        private AutoLandingTestRun _activeRun;

        public AutoLandingTestHarness(VariousUtilitiesConfig config)
        {
            _config = config;
        }

        public void TryRegisterCommands()
        {
            if (_commandsRegistered)
                return;

            if (!DedicatedServerCommands.Register("vu-list-airfields", HandleListAirfields))
                return;

            DedicatedServerCommands.Register("vu-autoland-test-start", HandleTestStart);
            DedicatedServerCommands.Register("vu-autoland-test-status", HandleTestStatus);
            DedicatedServerCommands.Register("vu-autoland-test-stop", HandleTestStop);
            _commandsRegistered = true;
            VariousUtilitiesPlugin.Log?.LogInfo("Registered vu-list-airfields / vu-autoland-test-* DedicatedServerCommands.");
        }

        public void Dispose()
        {
            CleanupActiveRun("Plugin unloaded");
        }

        private static CommandResponse RunMain(Func<CommandResponse> action)
        {
            try
            {
                if (DedicatedServerCommands.TryRunOnMainThreadBlocking(action, out CommandResponse res))
                    return res;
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

        private CommandResponse HandleListAirfields(IReadOnlyList<string> args) => RunMain(() =>
        {
            var list = new List<object>();
            var seen = new HashSet<Airbase>();

            foreach (Airbase ab in FactionRegistry.airbaseLookup.Values)
            {
                if (ab != null) seen.Add(ab);
            }

            foreach (FactionHQ hq in FactionRegistry.GetAllHQs())
            {
                if (hq == null) continue;
                try
                {
                    foreach (Airbase ab in hq.GetAirbases())
                    {
                        if (ab != null) seen.Add(ab);
                    }
                }
                catch { }
            }

            float seaY = Datum.LocalSeaY;
            foreach (Airbase ab in seen)
            {
                if (ab == null || ab.disabled || ab.UnitDestroyed())
                    continue;

                var runwaysOut = new List<object>();
                if (ab.runways != null)
                {
                    for (int i = 0; i < ab.runways.Length; i++)
                    {
                        Airbase.Runway rw = ab.runways[i];
                        if (rw == null || rw.Start == null || rw.End == null)
                            continue;

                        Vector3 fwdDir = rw.GetDirection(false);
                        Vector3 revDir = rw.GetDirection(true);
                        GlobalPosition sPos = rw.Start.GlobalPosition();
                        GlobalPosition ePos = rw.End.GlobalPosition();

                        runwaysOut.Add(new
                        {
                            index = i,
                            name = rw.GetName(false),
                            reverseName = rw.Reversable ? rw.GetName(true) : null,
                            headingDeg = Mathf.Round(FlightTelemetryRecorder.HeadingFromDir(fwdDir) * 10f) / 10f,
                            reverseHeadingDeg = rw.Reversable ? (float?)(Mathf.Round(FlightTelemetryRecorder.HeadingFromDir(revDir) * 10f) / 10f) : null,
                            lengthM = Mathf.Round(rw.Length),
                            widthM = Mathf.Round(rw.GetWidth()),
                            landing = rw.Landing,
                            reversable = rw.Reversable,
                            arrestor = rw.Arrestor,
                            start = new { x = Mathf.Round(sPos.x), y = Mathf.Round(sPos.y), z = Mathf.Round(sPos.z) },
                            end = new { x = Mathf.Round(ePos.x), y = Mathf.Round(ePos.y), z = Mathf.Round(ePos.z) }
                        });
                    }
                }

                Vector3 centerPos = ab.center != null ? ab.center.position : ab.transform.position;
                GlobalPosition centerGlobal = centerPos.ToGlobalPosition();
                list.Add(new
                {
                    uniqueName = ab.SavedAirbase != null ? ab.SavedAirbase.UniqueName : ab.name,
                    displayName = AirfieldSelector.GetAirbaseDisplayName(ab),
                    faction = ab.CurrentHQ != null && ab.CurrentHQ.faction != null ? ab.CurrentHQ.faction.factionName : "Neutral",
                    isCarrier = ab.AttachedAirbase,
                    elevationMsl = Mathf.Round((centerPos.y - seaY) * 10f) / 10f,
                    center = new { x = Mathf.Round(centerGlobal.x), y = Mathf.Round(centerGlobal.y), z = Mathf.Round(centerGlobal.z) },
                    verticalPadCount = ab.verticalLandingPoints != null ? ab.verticalLandingPoints.Length : 0,
                    runways = runwaysOut
                });
            }

            return JsonOk(new
            {
                missionName = MissionManager.CurrentMission != null ? MissionManager.CurrentMission.Name : "",
                count = list.Count,
                airfields = list
            });
        });

        private CommandResponse HandleTestStart(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (args == null || args.Count < 1 || string.IsNullOrWhiteSpace(args[0]))
            {
                return CommandResponse.Create(StatusCode.BadArguments, "Usage: vu-autoland-test-start <jsonPayload>");
            }

            AutoLandTestRequest req;
            try
            {
                req = JsonConvert.DeserializeObject<AutoLandTestRequest>(args[0]);
            }
            catch (Exception ex)
            {
                return CommandResponse.Create(StatusCode.JsonError, $"Invalid JSON payload: {ex.Message}");
            }

            if (req == null)
                return CommandResponse.Create(StatusCode.BadArguments, "Empty test request.");

            if (Spawner.i == null)
                return CommandResponse.Create(StatusCode.CommandError, "Spawner.i is null (mission not running).");

            // Clean up any previous test run first
            CleanupActiveRun("Replaced by new test");

            // Resolve aircraft definition
            string acType = string.IsNullOrWhiteSpace(req.aircraftType) ? "Multirole1" : req.aircraftType;
            if (Encyclopedia.Lookup == null || !Encyclopedia.Lookup.TryGetValue(acType, out UnitDefinition def) || !(def is AircraftDefinition acDef))
            {
                return CommandResponse.Create(StatusCode.BadArguments, $"Unknown AircraftDefinition JsonKey: '{acType}'");
            }

            // Resolve target airfield
            Airbase airbase = FindAirbase(req.airfield);
            if (airbase == null)
            {
                return CommandResponse.Create(StatusCode.BadArguments, $"Airfield not found: '{req.airfield}'");
            }

            // Determine airfield map heading & reference anchor (runway threshold if matching runway found, else center)
            Airbase.Runway refRunway = null;
            bool refReverse = false;
            float airfieldHdgDeg = 0f;
            ResolveAirfieldReference(airbase, req.airfieldHeadingDeg, out refRunway, out refReverse, out airfieldHdgDeg, out Vector3 anchorLocal);

            float seaY = Datum.LocalSeaY;
            float afElevMsl = anchorLocal.y - seaY;

            // Compute map-relative AND runway-relative coordinates
            Vector3 afDirFlat = FlightTelemetryRecorder.DirFromHeading(airfieldHdgDeg);
            Vector3 afRightFlat = Vector3.Cross(Vector3.up, afDirFlat).normalized;

            float relEast;
            float relNorth;
            float relBehindRunway;
            float relCrossRunway;

            if (req.relBehindRunway.HasValue || req.relCrossRunway.HasValue)
            {
                relBehindRunway = req.relBehindRunway ?? 0f;
                relCrossRunway = req.relCrossRunway ?? 0f;
                Vector3 offset = (-afDirFlat * relBehindRunway) + (afRightFlat * relCrossRunway);
                relEast = offset.x;
                relNorth = offset.z;
            }
            else
            {
                relEast = req.relEast ?? 0f;
                relNorth = req.relNorth ?? 0f;
                Vector3 offset = new Vector3(relEast, 0f, relNorth);
                relBehindRunway = -Vector3.Dot(offset, afDirFlat);
                relCrossRunway = Vector3.Dot(offset, afRightFlat);
            }

            float spawnMsl = req.altitudeMsl.HasValue
                ? req.altitudeMsl.Value
                : (afElevMsl + (req.altitudeAboveAirfield ?? 600f));
            float spawnAltAboveAf = spawnMsl - afElevMsl;

            Vector3 spawnLocal = new Vector3(anchorLocal.x + relEast, seaY + spawnMsl, anchorLocal.z + relNorth);
            GlobalPosition spawnGlobal = spawnLocal.ToGlobalPosition();

            // Aviation Euler -> Unity left-handed quaternion: +pitchDeg = nose UP (-X), +headingDeg = CW from North (+Y), +rollDeg = right bank (-Z)
            Quaternion spawnRot = Quaternion.Euler(-req.pitchDeg, req.headingDeg, -req.rollDeg);
            Vector3 startingVel = spawnRot * Vector3.forward * Mathf.Max(req.speedMps, 0f);

            // Resolve faction HQ (default to airfield's HQ so auto-landing sees it as friendly)
            FactionHQ hq = !string.IsNullOrWhiteSpace(req.faction)
                ? FactionRegistry.HqFromName(req.faction)
                : airbase.CurrentHQ;
            if (hq == null)
            {
                foreach (FactionHQ candidateHq in FactionRegistry.GetAllHQs())
                {
                    if (candidateHq != null)
                    {
                        hq = candidateHq;
                        break;
                    }
                }
            }

            string testId = string.IsNullOrWhiteSpace(req.testId)
                ? $"{acType}_{DateTime.UtcNow:yyyyMMdd_HHmmss}"
                : req.testId;
            string uniqueName = $"VU_TEST_{testId}";

            // Build loadout: if targeting an arrestor carrier (or explicitly requested), equip the aircraft's tailhook mount
            NuclearOption.SavedMission.Loadout spawnLoadout = null;
            bool airbaseHasArrestor = false;
            if (airbase.runways != null)
            {
                for (int i = 0; i < airbase.runways.Length; i++)
                {
                    if (airbase.runways[i] != null && airbase.runways[i].Arrestor)
                    {
                        airbaseHasArrestor = true;
                        break;
                    }
                }
            }
            if (req.equipTailHook || airbaseHasArrestor)
            {
                Aircraft prefabAc = acDef.unitPrefab != null ? acDef.unitPrefab.GetComponent<Aircraft>() : null;
                WeaponManager wm = prefabAc != null ? prefabAc.weaponManager : null;
                if (wm != null && wm.hardpointSets != null && wm.hardpointSets.Length > 0)
                {
                    var mounts = new List<NuclearOption.SavedMission.Loadout.Mount>(wm.hardpointSets.Length);
                    bool foundHook = false;
                    for (int i = 0; i < wm.hardpointSets.Length; i++)
                    {
                        HardpointSet hp = wm.hardpointSets[i];
                        WeaponMount hookOpt = null;
                        if (hp != null && hp.weaponOptions != null)
                        {
                            for (int j = 0; j < hp.weaponOptions.Count; j++)
                            {
                                WeaponMount opt = hp.weaponOptions[j];
                                if (opt != null && opt.tailHook)
                                {
                                    hookOpt = opt;
                                    foundHook = true;
                                    break;
                                }
                            }
                        }
                        mounts.Add(hookOpt != null
                            ? NuclearOption.SavedMission.Loadout.Mount.FromWeaponMountSafe(hookOpt)
                            : NuclearOption.SavedMission.Loadout.Mount.Empty);
                    }
                    if (foundHook)
                    {
                        spawnLoadout = new NuclearOption.SavedMission.Loadout(mounts);
                    }
                }
            }

            Aircraft spawned = Spawner.i.SpawnAircraft(
                null,
                acDef.unitPrefab,
                spawnLoadout,
                0.7f,
                default,
                spawnGlobal,
                spawnRot,
                startingVel,
                null,
                hq,
                uniqueName,
                0.5f,
                0.5f);

            if (spawned == null || spawned.pilots == null || spawned.pilots.Length == 0)
            {
                return CommandResponse.Create(StatusCode.CommandError, "SpawnAircraft returned null or aircraft has no pilot.");
            }

            // Ensure airborne spawn starts in clean cruise gear configuration
            if (spawnAltAboveAf > 20f && spawned.gearState == LandingGear.GearState.LockedExtended)
            {
                spawned.SetGear(false);
            }

            // Create isolated AutoLandingTool instance configured identically to player plugin
            var testTool = new AutoLandingTool(_config);
            testTool.Method = string.Equals(req.method, "Short", StringComparison.OrdinalIgnoreCase)
                ? LandingMethod.Short
                : LandingMethod.Fast;
            if (Enum.TryParse(req.approachStyle, ignoreCase: true, out ApproachStylePreference parsedStyle))
            {
                testTool.ApproachPreference = parsedStyle;
            }
            _config.FriendlyAirbasesOnly.Value = req.friendlyOnly;

            var telemetryParams = new FlightTelemetryParams
            {
                testId = testId,
                aircraftType = acType,
                aircraftName = AircraftHelper.GetAircraftDisplayName(spawned),
                faction = hq != null && hq.faction != null ? hq.faction.factionName : "Neutral",
                airfieldUniqueName = airbase.SavedAirbase != null ? airbase.SavedAirbase.UniqueName : airbase.name,
                airfieldDisplayName = AirfieldSelector.GetAirbaseDisplayName(airbase),
                airfieldHeadingDeg = Mathf.Round(airfieldHdgDeg * 10f) / 10f,
                airfieldElevationMsl = Mathf.Round(afElevMsl * 10f) / 10f,
                selectedRunwayName = refRunway != null ? refRunway.GetName(refReverse) : "",
                selectedRunwayHeadingDeg = Mathf.Round(airfieldHdgDeg * 10f) / 10f,
                selectedRunwayLengthM = refRunway != null ? Mathf.Round(refRunway.Length) : 0f,
                selectedRunwayWidthM = refRunway != null ? Mathf.Round(refRunway.GetWidth()) : 0f,
                relEastM = Mathf.Round(relEast * 10f) / 10f,
                relNorthM = Mathf.Round(relNorth * 10f) / 10f,
                relBehindRunwayM = Mathf.Round(relBehindRunway * 10f) / 10f,
                relCrossRunwayM = Mathf.Round(relCrossRunway * 10f) / 10f,
                spawnHeadingDeg = req.headingDeg,
                spawnPitchDeg = req.pitchDeg,
                spawnRollDeg = req.rollDeg,
                spawnSpeedMps = req.speedMps,
                spawnAltitudeAboveAirfieldM = Mathf.Round(spawnAltAboveAf * 10f) / 10f,
                spawnMslM = Mathf.Round(spawnMsl * 10f) / 10f,
                engageDelaySec = Mathf.Max(req.engageDelaySec, 0f),
                method = testTool.Method.ToString(),
                landNow = req.landNow,
                approachStyle = testTool.ApproachPreference.ToString(),
                forceAirbase = req.forceAirbase,
                sampleIntervalSec = req.sampleIntervalSec > 0f ? req.sampleIntervalSec : 0.25f,
                maxDurationSec = req.maxDurationSec > 10f ? req.maxDurationSec : 180f
            };

            string outputDir = !string.IsNullOrWhiteSpace(req.outputDir)
                ? req.outputDir
                : Path.Combine(BepInEx.Paths.BepInExRootPath, "VariousUtilities_Telemetry");

            var recorder = new FlightTelemetryRecorder(telemetryParams, airbase, anchorLocal);
            Pilot primaryPilot = spawned.pilots[0];

            var run = new AutoLandingTestRun(
                testId, spawned, primaryPilot, testTool, recorder, telemetryParams,
                airbase, req.landNow, req.forceAirbase, outputDir);

            // Immediately switch pilot from default AI combat state into our DebugAutoLandingPilotState
            primaryPilot.SwitchState(new DebugAutoLandingPilotState(run));
            _activeRun = run;

            VariousUtilitiesPlugin.Log?.LogInfo(
                $"[AutoLandTest] Started '{testId}': {acType} at rel(E={relEast:F0}, N={relNorth:F0}, alt=+{spawnAltAboveAf:F0}m), " +
                $"rot(hdg={req.headingDeg:F0}, p={req.pitchDeg:F0}, r={req.rollDeg:F0}), spd={req.speedMps:F0}m/s, " +
                $"af='{telemetryParams.airfieldDisplayName}' (hdg={airfieldHdgDeg:F0}°), delay={req.engageDelaySec:F1}s, method={testTool.Method}");

            bool spawnedHasTailHook = false;
            try { spawnedHasTailHook = spawned.weaponManager != null && spawned.weaponManager.HasTailHook(); }
            catch { }

            return JsonOk(new
            {
                ok = true,
                testId,
                aircraftUniqueName = uniqueName,
                hasTailHook = spawnedHasTailHook,
                parameters = telemetryParams
            });
        });

        private CommandResponse HandleTestStatus(IReadOnlyList<string> args) => RunMain(() =>
        {
            if (_activeRun == null)
            {
                return JsonOk(new { hasActiveRun = false });
            }

            Aircraft ac = _activeRun.Aircraft;
            return JsonOk(new
            {
                hasActiveRun = true,
                testId = _activeRun.TestId,
                done = _activeRun.IsDone,
                outcome = _activeRun.Outcome,
                outcomeDetail = _activeRun.OutcomeDetail,
                phase = _activeRun.CurrentPhaseName,
                elapsedSec = Mathf.Round(_activeRun.ElapsedSec * 100f) / 100f,
                sampleCount = _activeRun.Recorder.SampleCount,
                agl = ac != null ? Mathf.Round(ac.radarAlt * 10f) / 10f : 0f,
                speed = ac != null ? Mathf.Round(ac.speed * 10f) / 10f : 0f,
                vs = ac != null && ac.rb != null ? Mathf.Round(ac.rb.linearVelocity.y * 100f) / 100f : 0f,
                distToTd = Mathf.Round(_activeRun.Tool.LiveDistMeters * 10f) / 10f,
                chosenAirfield = _activeRun.Tool.TargetAirbaseName,
                outputPath = _activeRun.Recorder.WrittenFilePath,
                summary = _activeRun.Recorder.FinalSummary
            });
        });

        private CommandResponse HandleTestStop(IReadOnlyList<string> args) => RunMain(() =>
        {
            string prevId = _activeRun?.TestId;
            string outPath = _activeRun?.Recorder?.WrittenFilePath;
            FlightTelemetrySummary summary = null;

            if (_activeRun != null)
            {
                _activeRun.ForceStop("Stopped via command");
                outPath = _activeRun.Recorder.WrittenFilePath;
                summary = _activeRun.Recorder.FinalSummary;
                CleanupActiveRun("Stopped via command");
            }

            return JsonOk(new
            {
                ok = true,
                stoppedTestId = prevId,
                outputPath = outPath,
                summary
            });
        });

        private void CleanupActiveRun(string reason)
        {
            if (_activeRun == null)
                return;

            try
            {
                _activeRun.ForceStop(reason);
                if (_activeRun.Aircraft != null && !_activeRun.Aircraft.disabled)
                {
                    _activeRun.Aircraft.DisableUnit();
                }
                if (_activeRun.Aircraft != null && _activeRun.Aircraft.gameObject != null)
                {
                    UnityEngine.Object.Destroy(_activeRun.Aircraft.gameObject);
                }
            }
            catch { }

            _activeRun = null;
        }

        private static Airbase FindAirbase(string query)
        {
            if (string.IsNullOrWhiteSpace(query))
            {
                // Return first available non-carrier airbase with landing runway
                foreach (Airbase ab in FactionRegistry.airbaseLookup.Values)
                {
                    if (ab != null && !ab.disabled && !ab.UnitDestroyed() && !ab.AttachedAirbase && ab.runways != null && ab.runways.Length > 0)
                        return ab;
                }
                return null;
            }

            if (FactionRegistry.airbaseLookup.TryGetValue(query, out Airbase direct) && direct != null)
                return direct;

            foreach (Airbase ab in FactionRegistry.airbaseLookup.Values)
            {
                if (ab == null || ab.disabled || ab.UnitDestroyed())
                    continue;
                string disp = AirfieldSelector.GetAirbaseDisplayName(ab);
                string uniq = ab.SavedAirbase != null ? ab.SavedAirbase.UniqueName : ab.name;
                if (string.Equals(disp, query, StringComparison.OrdinalIgnoreCase)
                    || string.Equals(uniq, query, StringComparison.OrdinalIgnoreCase)
                    || disp.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    return ab;
                }
            }
            return null;
        }

        private static void ResolveAirfieldReference(
            Airbase airbase,
            float? requestedHeadingDeg,
            out Airbase.Runway bestRunway,
            out bool bestReverse,
            out float headingDeg,
            out Vector3 anchorLocal)
        {
            bestRunway = null;
            bestReverse = false;
            headingDeg = requestedHeadingDeg ?? 0f;
            anchorLocal = airbase.center != null ? airbase.center.position : airbase.transform.position;

            if (airbase.runways == null || airbase.runways.Length == 0)
                return;

            float bestDiff = float.MaxValue;
            float longestLen = -1f;

            for (int i = 0; i < airbase.runways.Length; i++)
            {
                Airbase.Runway rw = airbase.runways[i];
                if (rw == null || rw.Start == null || rw.End == null || !rw.Landing)
                    continue;

                if (requestedHeadingDeg.HasValue)
                {
                    int dirs = rw.Reversable ? 2 : 1;
                    for (int d = 0; d < dirs; d++)
                    {
                        bool rev = d == 1;
                        float h = FlightTelemetryRecorder.HeadingFromDir(rw.GetDirection(rev));
                        float diff = Mathf.Abs(Mathf.DeltaAngle(h, requestedHeadingDeg.Value));
                        if (diff < bestDiff)
                        {
                            bestDiff = diff;
                            bestRunway = rw;
                            bestReverse = rev;
                            headingDeg = h;
                        }
                    }
                }
                else if (rw.Length > longestLen)
                {
                    longestLen = rw.Length;
                    bestRunway = rw;
                    bestReverse = false;
                    headingDeg = FlightTelemetryRecorder.HeadingFromDir(rw.GetDirection(false));
                }
            }

            if (bestRunway != null)
            {
                Transform thresh = bestReverse ? bestRunway.End : bestRunway.Start;
                anchorLocal = thresh.position;
            }
        }
    }
}
