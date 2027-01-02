using System;
using System.Collections.Generic;
using HarmonyLib;
using UnityEngine;

namespace VariousUtilities.Tools
{
    public enum AutoLandingPhase
    {
        Idle,
        Aligning,
        FinalTurn,
        Approach,
        Flare,
        Rollout,
        GoAround,
        VtolTransit,
        VtolTransition,
        VtolHover,
        VtolTouchdown
    }

    internal sealed class AutoLandingTool : IUtilityTool
    {
        // Fast reflection accessors for game internals (verified against Assembly-CSharp.dll)
        private static readonly AccessTools.FieldRef<PilotPlayerState, float> SimulatedThrottleRef =
            AccessTools.FieldRefAccess<PilotPlayerState, float>("simulatedThrottle");
        private static readonly AccessTools.FieldRef<PilotPlayerState, bool> CollectiveFlagRef =
            AccessTools.FieldRefAccess<PilotPlayerState, bool>("collective");
        private static readonly AccessTools.FieldRef<PilotPlayerState, float> PilotStrengthRef =
            AccessTools.FieldRefAccess<PilotPlayerState, float>("pilotStrength");
        private static readonly AccessTools.FieldRef<Autopilot, GlobalPosition> AutopilotDestPrevRef =
            AccessTools.FieldRefAccess<Autopilot, GlobalPosition>("destinationPrev");

        // Optional reflection for DuctedThrustSystem.mode & SwivelDuctSystem.swivelDuctMode
        // so player VTOL jets (e.g. Vagrant / Vortex / Medusa) don't fight AutoLanding customAxis1 commands.
        private static readonly System.Reflection.FieldInfo DuctedModeField =
            AccessTools.Field(typeof(DuctedThrustSystem), "mode");
        private static readonly System.Reflection.FieldInfo SwivelModeField =
            AccessTools.Field(typeof(SwivelDuctSystem), "swivelDuctMode");

        private readonly VariousUtilitiesConfig _config;

        public string Id => "auto_landing";
        public string DisplayName => "Auto Landing";
        public string ShortBadge => IsActive ? Phase.ToString().ToUpperInvariant() : "OFF";
        public bool IsActive => Phase != AutoLandingPhase.Idle;
        public bool IsExpanded { get; set; } = true;

        public AutoLandingPhase Phase { get; private set; } = AutoLandingPhase.Idle;
        public LandingMethod Method { get; set; }
        public ApproachStylePreference ApproachPreference { get; set; }

        // Tracked local aircraft & capabilities
        private Aircraft _trackedAircraft;
        private PilotPlayerState _trackedPlayerState;
        private bool _isVerticalCapable;
        private bool _isPureHeloOrTiltwing;
        private bool _hasTurbofanReverse;
        private bool _hasTailHook;
        private bool _hasTiltWing;
        private DuctedThrustSystem _ductedThrust;
        private SwivelDuctSystem _swivelDuct;
        private bool _usingVerticalLanding;
        private string _capabilitySummary = "";

        // Airfield candidates
        private readonly List<AirfieldCandidate> _inFrontCandidates = new List<AirfieldCandidate>(8);
        private readonly List<AirfieldCandidate> _allCandidates = new List<AirfieldCandidate>(16);
        private float _lastScanTime = -999f;
        private Airbase _manualOverrideAirbase;

        // Active landing target (either Airfield OR synthetic Surface "Land Now")
        private bool _isSurfaceLandingNow;
        private SurfaceLandingPrediction _surfacePreview;
        private GlobalPosition _surfaceTdGlobal;
        private Vector3 _surfaceDirFlat = Vector3.forward;
        private float _surfaceGlideSlope = 0.08f;
        private float _surfaceRolloutLen = 450f;

        private Airbase _targetAirbase;
        private string _targetAirbaseName = "";
        private Airbase.Runway.RunwayUsage? _targetRunway;
        private Airbase.VerticalLandingPoint _targetVlp;
        private bool _targetIsCarrier;

        // Active control outputs (persisted across Update / PlayerControls)
        private readonly FixedWingLandingController _fwController = new FixedWingLandingController();
        private float _cmdThrottle;
        private float _cmdBrake;
        private float _cmdCustomAxis1 = 1f;
        private bool _overrideCustomAxis1;
        private bool _reverseThrustActiveNow;
        private float _liveActiveGsDeg = 3.8f;
        private float _liveCmdFpaDeg;
        private float _liveGsErrorM;

        // Internal flight dynamics timers & smoothing
        private float _engageTime;
        private float _timeOnGround;
        private float _hoverTargetHeight = 20f;
        private bool _hoverDestSeeded;

        // Live telemetry for UI & debug telemetry recorder
        private float _liveDistMeters;
        private float _liveTargetSpeed;
        private float _liveCurrentSpeed;
        private float _liveAgl;
        private float _liveVerticalSpeed;
        private float _liveCrossTrack;
        private string _lastStatusNote = "";
        private string _lastResetReason = "";

        // Read-only telemetry accessors for FlightTelemetryRecorder & AutoLandingTestHarness
        public Airbase TargetAirbase => _targetAirbase;
        public string TargetAirbaseName => _targetAirbaseName;
        public Airbase.Runway.RunwayUsage? TargetRunway => _targetRunway;
        public Airbase.VerticalLandingPoint TargetVlp => _targetVlp;
        public bool UsingVerticalLanding => _usingVerticalLanding;
        public bool IsSurfaceLandingNow => _isSurfaceLandingNow;
        public bool ReverseThrustActiveNow => _reverseThrustActiveNow;
        public float LiveDistMeters => _liveDistMeters;
        public float LiveTargetSpeed => _liveTargetSpeed;
        public float LiveCrossTrack => _liveCrossTrack;
        public float LiveActiveGlideSlopeDeg => _liveActiveGsDeg;
        public float LiveCommandedFpaDeg => _liveCmdFpaDeg;
        public float LiveGlideslopeErrorM => _liveGsErrorM;
        public float CmdThrottle => _cmdThrottle;
        public float CmdBrake => _cmdBrake;
        public float CmdCustomAxis1 => _cmdCustomAxis1;
        public string LastStatusNote => _lastStatusNote;
        public string LastResetReason => _lastResetReason;
        public string CapabilitySummary => _capabilitySummary;

        public void SetManualAirbaseOverride(Airbase airbase)
        {
            _manualOverrideAirbase = airbase;
            _lastScanTime = -999f;
        }

        public Vector3 GetActiveTouchdownLocalPosition()
        {
            if (_isSurfaceLandingNow)
                return _surfaceTdGlobal.ToLocalPosition();
            if (_usingVerticalLanding)
                return GetVerticalTargetLocalPosition();
            if (_targetRunway.HasValue)
                return GetFixedWingTouchdownPoint(_targetRunway.Value).ToLocalPosition();
            if (_targetAirbase != null && _targetAirbase.center != null)
                return _targetAirbase.center.position;
            return Vector3.zero;
        }

        public Vector3 GetActiveApproachDirFlat()
        {
            if (_isSurfaceLandingNow)
                return _surfaceDirFlat;
            if (_targetRunway.HasValue)
                return GetRunwayDirFlat(_targetRunway.Value);
            return GetVerticalDesiredHeading();
        }

        public AutoLandingTool(VariousUtilitiesConfig config)
        {
            _config = config;
            Method = config.DefaultLandingMethod.Value;
            ApproachPreference = config.DefaultApproachStyle.Value;
        }

        public string GetCompactStatus()
        {
            if (IsActive)
            {
                string kindTag = _isSurfaceLandingNow ? "NOW" : "LAND";
                string modeTag = Method == LandingMethod.Fast ? "FAST" : "SHORT";
                string revTag = _reverseThrustActiveNow ? " [REV]" : "";
                return $"{kindTag}({modeTag}): {FormatPhaseShort(Phase)} -> {_targetAirbaseName} ({FormatDistance(_liveDistMeters)}){revTag}";
            }

            AirfieldCandidate preview = GetPreviewCandidate();
            if (preview != null)
            {
                return $"LAND: {preview.DisplayName} ({FormatDistance(preview.DistanceMeters)})";
            }
            if (_surfacePreview.Valid)
            {
                return $"LAND NOW: {_surfacePreview.SurfaceDescription} ({FormatDistance(_surfacePreview.HorizontalDistanceMeters)})";
            }
            return null;
        }

        public void OnUpdate(Aircraft aircraft, Pilot pilot, bool uiDrawerOpen)
        {
            EnsureTrackedAircraft(aircraft, pilot);

            // Periodic airfield + earliest-surface forward scan (every 0.35s while idle, or 1.5s while active)
            float scanInterval = IsActive ? 1.5f : 0.35f;
            if (Time.unscaledTime - _lastScanTime >= scanInterval)
            {
                _lastScanTime = Time.unscaledTime;
                RefreshAirfieldScan(aircraft);
                if (!IsActive)
                {
                    _surfacePreview = SurfaceLandingPredictor.PredictEarliestSurfaceAhead(
                        aircraft,
                        wantVertical: ShouldUseVerticalLanding(),
                        method: Method,
                        hasReverseThrust: _hasTurbofanReverse);
                }
            }
        }

        public bool HandleHotkey(KeyCode key, bool shift, bool ctrl, Aircraft aircraft, Pilot pilot)
        {
            if (key == KeyCode.None)
                return false;

            if (MatchesHotkey(key, shift, _config.ToggleAutoLandKey.Value, _config.ToggleAutoLandRequireShift.Value))
            {
                if (IsActive)
                {
                    Abort("Hotkey");
                }
                else
                {
                    TryEngage(aircraft, pilot);
                }
                return true;
            }

            if (MatchesHotkey(key, shift, _config.CycleLandingMethodKey.Value, _config.CycleLandingMethodRequireShift.Value))
            {
                Method = Method == LandingMethod.Fast ? LandingMethod.Short : LandingMethod.Fast;
                _config.DefaultLandingMethod.Value = Method;
                _lastScanTime = -999f;
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value,
                    $"Auto Landing Method: <b>{(Method == LandingMethod.Fast ? "Fast Landing" : "Short Landing")}</b>");
                return true;
            }

            if (MatchesHotkey(key, shift, _config.LandNowKey.Value, _config.LandNowRequireShift.Value))
            {
                if (IsActive)
                {
                    Abort("Hotkey");
                }
                else
                {
                    TryEngageLandNow(aircraft, pilot);
                }
                return true;
            }

            return false;
        }

        private static bool MatchesHotkey(KeyCode pressed, bool shiftHeld, KeyCode targetKey, bool requireShift)
        {
            if (targetKey == KeyCode.None || pressed != targetKey)
                return false;
            return !requireShift || shiftHeld;
        }

        public void OnLeavePlayerState(PilotPlayerState playerState)
        {
            if (_trackedPlayerState == playerState)
            {
                _trackedPlayerState = null;
            }
            Reset(silent: true);
        }

        public void Reset(bool silent, string reason = null)
        {
            bool wasActive = IsActive;

            if (wasActive && _trackedAircraft != null)
            {
                RestoreAircraftSystemsOnExit(_trackedAircraft);
            }

            if (wasActive && _trackedPlayerState != null)
            {
                SyncSimulatedThrottle(_trackedPlayerState, _cmdThrottle);
            }

            Phase = AutoLandingPhase.Idle;
            _isSurfaceLandingNow = false;
            _targetAirbase = null;
            _targetAirbaseName = "";
            _targetRunway = null;
            _targetVlp = null;
            _targetIsCarrier = false;
            _reverseThrustActiveNow = false;
            _overrideCustomAxis1 = false;
            _hoverDestSeeded = false;
            _timeOnGround = 0f;
            _lastResetReason = reason ?? "";

            if (wasActive && !silent)
            {
                string msg = string.IsNullOrEmpty(reason)
                    ? "Auto Landing <b>Disengaged</b>"
                    : $"Auto Landing <b>{reason}</b>";
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value, msg);
            }
        }

        public void Abort(string reason)
        {
            _lastStatusNote = $"Aborted ({reason})";
            Reset(silent: false, reason: $"Aborted ({reason})");
        }

        public bool TryEngage(Aircraft aircraft, Pilot pilot)
        {
            if (aircraft == null || pilot == null)
                return false;

            EnsureTrackedAircraft(aircraft, pilot);

            if (aircraft.IsLanded() || (aircraft.radarAlt < 2.0f && aircraft.speed < 8f))
            {
                _lastStatusNote = "Already on the ground";
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value, "Auto Landing unavailable (already landed)");
                return false;
            }

            if (aircraft.autopilot == null)
            {
                _lastStatusNote = "Aircraft has no autopilot module";
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value, "Auto Landing unavailable (no autopilot component)");
                return false;
            }

            RefreshAirfieldScan(aircraft);

            AirfieldCandidate chosen = GetPreviewCandidate();
            if (chosen == null || chosen.Airbase == null)
            {
                _lastStatusNote = "No suitable airfield in view ahead";
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value,
                    "Auto Landing: <b>No suitable airfield in view ahead</b>");
                return false;
            }

            _isSurfaceLandingNow = false;
            _targetAirbase = chosen.Airbase;
            _targetAirbaseName = chosen.DisplayName;
            _targetRunway = chosen.BestRunway;
            _targetVlp = chosen.BestVerticalPoint;
            _targetIsCarrier = chosen.IsCarrier;
            _usingVerticalLanding = ShouldUseVerticalLanding();

            if (!_usingVerticalLanding && !_targetRunway.HasValue)
            {
                _lastStatusNote = $"No suitable runway at {_targetAirbaseName}";
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value,
                    $"Auto Landing: No suitable runway at <b>{_targetAirbaseName}</b>");
                return false;
            }

            if (_usingVerticalLanding && _targetVlp == null && !_targetRunway.HasValue)
            {
                _lastStatusNote = $"No landing pad or runway at {_targetAirbaseName}";
                return false;
            }

            // Initialize engagement state
            _engageTime = Time.unscaledTime;
            _timeOnGround = 0f;
            _hoverDestSeeded = false;
            _reverseThrustActiveNow = false;

            ControlInputs curInputs = aircraft.GetInputs();
            _cmdThrottle = curInputs != null ? Mathf.Clamp01(curInputs.throttle) : 0.5f;
            _cmdBrake = 0f;
            _cmdCustomAxis1 = curInputs != null ? Mathf.Clamp01(curInputs.customAxis1) : 1f;
            _overrideCustomAxis1 = _hasTurbofanReverse;

            // Recenter virtual joystick so mouse cursor doesn't trip manual abort
            if (_config.CenterVirtualJoystickOnEngage.Value && PlayerSettings.virtualJoystickEnabled)
            {
                try
                {
                    SceneSingleton<FlightHud>.i?.SetVirtualJoystick(Vector3.zero);
                }
                catch { }
            }

            // Choose initial flight phase automatically based on aircraft position & orientation
            if (_usingVerticalLanding)
            {
                Vector3 padPos = GetVerticalTargetLocalPosition();
                float hDist = HorizontalDistance(aircraft.transform.position, padPos);
                float captureDist = Method == LandingMethod.Fast ? 380f : 520f;
                if (hDist < captureDist && aircraft.speed < 55f)
                {
                    EnterVtolHover(aircraft, padPos);
                }
                else if (!_isPureHeloOrTiltwing && hDist < 1400f)
                {
                    Phase = AutoLandingPhase.VtolTransition;
                }
                else
                {
                    Phase = AutoLandingPhase.VtolTransit;
                }
            }
            else
            {
                _fwController.ResetState(aircraft, Method, _cmdThrottle);
                Vector3 aimLocal = GetFixedWingTouchdownPoint(_targetRunway.Value).ToLocalPosition();
                Vector3 rwDir = GetRunwayDirFlat(_targetRunway.Value);
                Phase = _fwController.SelectInitialPhaseAndGlideslope(aircraft, aimLocal, rwDir, Method, isSurfaceLandNow: false);
                _liveActiveGsDeg = _fwController.ActiveGlideSlopeDeg;
            }

            string methodLabel = Method == LandingMethod.Fast ? "Fast" : "Short";
            string styleLabel = _usingVerticalLanding ? "Vertical" : _targetRunway.Value.GetName();
            _lastStatusNote = $"{methodLabel} -> {_targetAirbaseName} ({styleLabel})";

            AircraftHelper.PostCockpitReport(_config.PostActionReports.Value,
                $"Auto Landing <b>ON</b> ({methodLabel}, {styleLabel}): <b>{_targetAirbaseName}</b>");
            return true;
        }

        /// <summary>
        /// Engages "Land Now": predicts the earliest landable surface directly ahead based on current
        /// altitude and speed, then immediately flies a direct descent, flare, and rollout (or VTOL touchdown).
        /// </summary>
        public bool TryEngageLandNow(Aircraft aircraft, Pilot pilot)
        {
            if (aircraft == null || pilot == null)
                return false;

            EnsureTrackedAircraft(aircraft, pilot);

            if (aircraft.IsLanded() || (aircraft.radarAlt < 2.0f && aircraft.speed < 8f))
            {
                _lastStatusNote = "Already on the ground";
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value, "Land Now unavailable (already landed)");
                return false;
            }

            if (aircraft.autopilot == null)
            {
                _lastStatusNote = "Aircraft has no autopilot module";
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value, "Land Now unavailable (no autopilot component)");
                return false;
            }

            bool wantVertical = ShouldUseVerticalLanding();
            SurfaceLandingPrediction pred = SurfaceLandingPredictor.PredictEarliestSurfaceAhead(
                aircraft,
                wantVertical: wantVertical,
                method: Method,
                hasReverseThrust: _hasTurbofanReverse);
            _surfacePreview = pred;

            if (!pred.Valid)
            {
                _lastStatusNote = pred.FailureReason ?? "No landable surface ahead";
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value,
                    $"Land Now: <b>{_lastStatusNote}</b>");
                return false;
            }

            _isSurfaceLandingNow = true;
            _targetAirbase = null;
            _targetRunway = null;
            _targetVlp = null;
            _targetIsCarrier = false;
            _usingVerticalLanding = wantVertical;

            _surfaceTdGlobal = pred.TouchdownGlobal;
            _surfaceDirFlat = pred.LandingDirFlat;
            _surfaceGlideSlope = Mathf.Clamp(pred.RecommendedGlideSlope, 0.045f, Method == LandingMethod.Fast ? 0.115f : 0.072f);
            _surfaceRolloutLen = Mathf.Max(pred.VerifiedRolloutLength, 320f);
            _targetAirbaseName = pred.SurfaceDescription;

            _engageTime = Time.unscaledTime;
            _timeOnGround = 0f;
            _hoverDestSeeded = false;
            _reverseThrustActiveNow = false;

            ControlInputs curInputs = aircraft.GetInputs();
            _cmdThrottle = curInputs != null ? Mathf.Clamp01(curInputs.throttle) : 0.5f;
            _cmdBrake = 0f;
            _cmdCustomAxis1 = curInputs != null ? Mathf.Clamp01(curInputs.customAxis1) : 1f;
            _overrideCustomAxis1 = _hasTurbofanReverse;

            if (_config.CenterVirtualJoystickOnEngage.Value && PlayerSettings.virtualJoystickEnabled)
            {
                try
                {
                    SceneSingleton<FlightHud>.i?.SetVirtualJoystick(Vector3.zero);
                }
                catch { }
            }

            if (_usingVerticalLanding)
            {
                Vector3 padLocal = _surfaceTdGlobal.ToLocalPosition();
                float hDist = HorizontalDistance(aircraft.transform.position, padLocal);
                float captureDist = Method == LandingMethod.Fast ? 380f : 520f;
                if (hDist < captureDist && aircraft.speed < 55f)
                {
                    EnterVtolHover(aircraft, padLocal);
                }
                else if (!_isPureHeloOrTiltwing && hDist < 1400f)
                {
                    Phase = AutoLandingPhase.VtolTransition;
                }
                else
                {
                    Phase = AutoLandingPhase.VtolTransit;
                }
            }
            else
            {
                _fwController.ResetState(aircraft, Method, _cmdThrottle);
                Phase = _fwController.SelectInitialPhaseAndGlideslope(
                    aircraft,
                    _surfaceTdGlobal.ToLocalPosition(),
                    _surfaceDirFlat,
                    Method,
                    isSurfaceLandNow: true,
                    surfaceGlideSlopeTan: _surfaceGlideSlope);
                _liveActiveGsDeg = _fwController.ActiveGlideSlopeDeg;
            }

            string methodLabel = Method == LandingMethod.Fast ? "Fast" : "Short";
            string styleLabel = _usingVerticalLanding ? "Vertical" : "Surface";
            _lastStatusNote = $"Land Now ({methodLabel}): {FormatDistance(pred.HorizontalDistanceMeters)} ahead ({pred.MaxSlopeDeg:F1}°)";
            AircraftHelper.PostCockpitReport(_config.PostActionReports.Value,
                $"Land Now <b>ON</b> ({methodLabel}, {styleLabel}): <b>{FormatDistance(pred.HorizontalDistanceMeters)}</b> ahead");
            return true;
        }

        /// <summary>
        /// Runs inside Harmony Postfix on PilotPlayerState.PlayerAxisControls() (every FixedUpdate).
        /// Returns true if aircraft.FilterInputs() was already called by aircraft.autopilot.
        /// </summary>
        public bool OnFixedFlightControl(PilotPlayerState playerState, Pilot pilot, bool uiDrawerOpen)
        {
            if (playerState == null || pilot == null || pilot.aircraft == null)
                return false;

            Aircraft aircraft = pilot.aircraft;
            if (!aircraft.LocalSim || aircraft.remoteSim || !GameManager.IsLocalAircraft(aircraft))
                return false;

            EnsureTrackedAircraft(aircraft, pilot);
            _trackedPlayerState = playerState;

            if (!IsActive)
                return false;

            // Safety checks
            if (aircraft.disabled || pilot.dead || pilot.ejected || (aircraft.cockpit != null && aircraft.cockpit.IsDetached()))
            {
                Reset(silent: true);
                return false;
            }

            if (!_isSurfaceLandingNow && (_targetAirbase == null || _targetAirbase.disabled || _targetAirbase.UnitDestroyed()))
            {
                Abort("Airfield Unavailable");
                return false;
            }

            float pilotStrength = 1f;
            try
            {
                pilotStrength = PilotStrengthRef(playerState);
            }
            catch { }

            if (pilotStrength < 0.2f)
            {
                Abort("G-LOC");
                return false;
            }

            ControlInputs inputs = aircraft.GetInputs();
            if (inputs == null)
                return false;

            // Manual stick override check (with grace period and UI virtual-joystick suppression)
            bool inGrace = (Time.unscaledTime - _engageTime) < 0.45f;
            bool suppressVJoy = uiDrawerOpen && PlayerSettings.virtualJoystickEnabled;
            if (_config.AbortOnManualStick.Value && !inGrace && !suppressVJoy)
            {
                float deadzone = Mathf.Clamp(_config.ManualAbortDeadzone.Value, 0.15f, 0.85f);
                if (Mathf.Abs(inputs.pitch) > deadzone || Mathf.Abs(inputs.roll) > deadzone)
                {
                    Abort("Manual Stick Override");
                    return false;
                }
            }

            float dt = Time.fixedDeltaTime > 0.0001f ? Time.fixedDeltaTime : 0.02f;
            _liveCurrentSpeed = aircraft.speed;
            _liveAgl = aircraft.radarAlt;
            _liveVerticalSpeed = aircraft.rb != null ? aircraft.rb.linearVelocity.y : 0f;

            if (_usingVerticalLanding)
            {
                return StepVerticalLanding(aircraft, pilot, inputs, dt);
            }
            else
            {
                return StepFixedWingLanding(aircraft, pilot, inputs, dt);
            }
        }

        /// <summary>
        /// Drives the exact same Auto Landing flight control loop for headless debug telemetry tests
        /// (where aircraft.Player is null and DebugAutoLandingPilotState owns FixedUpdateState).
        /// Returns true if aircraft.FilterInputs() was already called this physics tick.
        /// </summary>
        internal bool StepHeadlessTestControl(Aircraft aircraft, Pilot pilot, float dt)
        {
            if (aircraft == null || pilot == null)
                return false;

            EnsureTrackedAircraft(aircraft, pilot);

            if (!IsActive)
                return false;

            if (aircraft.disabled || pilot.dead || pilot.ejected || (aircraft.cockpit != null && aircraft.cockpit.IsDetached()))
            {
                Reset(silent: true, reason: "Aircraft Disabled/Destroyed");
                return false;
            }

            if (!_isSurfaceLandingNow && (_targetAirbase == null || _targetAirbase.disabled || _targetAirbase.UnitDestroyed()))
            {
                Abort("Airfield Unavailable");
                return false;
            }

            ControlInputs inputs = aircraft.GetInputs();
            if (inputs == null)
                return false;

            if (dt <= 0.0001f) dt = 0.02f;
            _liveCurrentSpeed = aircraft.speed;
            _liveAgl = aircraft.radarAlt;
            _liveVerticalSpeed = aircraft.rb != null ? aircraft.rb.linearVelocity.y : 0f;

            if (_usingVerticalLanding)
            {
                return StepVerticalLanding(aircraft, pilot, inputs, dt);
            }
            else
            {
                return StepFixedWingLanding(aircraft, pilot, inputs, dt);
            }
        }

        /// <summary>
        /// Runs after PilotPlayerState.PlayerControls() and PlayerThrottleAxis1Controls() in Update()
        /// so player throttle/brake/customAxis1 axes don't overwrite Auto Landing outputs between physics ticks.
        /// </summary>
        public void OnPostPlayerControls(PilotPlayerState playerState, Pilot pilot)
        {
            if (!IsActive || pilot == null || pilot.aircraft == null)
                return;

            Aircraft aircraft = pilot.aircraft;
            if (!aircraft.LocalSim || aircraft.remoteSim || !GameManager.IsLocalAircraft(aircraft))
                return;

            ControlInputs inputs = aircraft.GetInputs();
            if (inputs == null)
                return;

            inputs.throttle = Mathf.Clamp01(_cmdThrottle);
            inputs.brake = Mathf.Clamp01(_cmdBrake);
            if (_overrideCustomAxis1)
            {
                inputs.customAxis1 = Mathf.Clamp01(_cmdCustomAxis1);
            }
        }

        // ====================================================================
        // FIXED-WING LANDING CONTROLLER (Multi-Layer Adaptive Velocity-Vector)
        // ====================================================================
        private bool StepFixedWingLanding(Aircraft aircraft, Pilot pilot, ControlInputs inputs, float dt)
        {
            Airbase.Runway.RunwayUsage? rwUsageOpt = null;
            Airbase.Runway rw = null;

            if (!_isSurfaceLandingNow)
            {
                if (!_targetRunway.HasValue || _targetRunway.Value.Runway == null)
                {
                    Abort("Lost Runway");
                    return false;
                }
                rwUsageOpt = _targetRunway.Value;
                rw = rwUsageOpt.Value.Runway;
            }

            Vector3 rwDir = _isSurfaceLandingNow ? _surfaceDirFlat : GetRunwayDirFlat(rwUsageOpt.Value);
            Vector3 rwVel = rw != null ? rw.GetVelocity() : Vector3.zero;
            float stripLength = rw != null ? rw.Length : _surfaceRolloutLen;
            Vector3 aimLocal = (_isSurfaceLandingNow ? _surfaceTdGlobal : GetFixedWingTouchdownPoint(rwUsageOpt.Value)).ToLocalPosition();

            AutoLandingPhase prevPhase = Phase;
            AutoLandingPhase nextPhase = _fwController.Step(
                phase: Phase,
                aircraft: aircraft,
                inputs: inputs,
                rw: rw,
                aimLocal: aimLocal,
                rwDirFlat: rwDir,
                rwVel: rwVel,
                stripLength: stripLength,
                isCarrier: _targetIsCarrier,
                hasTailHook: _hasTailHook,
                hasTurbofanReverse: _hasTurbofanReverse,
                allowAirReverse: _config.UseReverseThrustInAir.Value,
                isSurfaceLandNow: _isSurfaceLandingNow,
                method: Method,
                dt: dt,
                out FixedWingGuidanceOutput gOut,
                out bool completedLanding);

            _cmdThrottle = gOut.ThrottleCmd;
            _cmdBrake = gOut.BrakeCmd;
            _cmdCustomAxis1 = gOut.CustomAxis1Cmd;
            _overrideCustomAxis1 = gOut.OverrideCustomAxis1;
            _reverseThrustActiveNow = gOut.ReverseThrustActive;
            _liveActiveGsDeg = gOut.ActiveGlideSlopeDeg;
            _liveCmdFpaDeg = gOut.CommandedFpaDeg;
            _liveGsErrorM = gOut.GlideslopeErrorM;
            _liveTargetSpeed = gOut.TargetSpeedMps;
            _liveDistMeters = gOut.DistToTdM;
            _liveCrossTrack = gOut.CrossTrackM;

            if (nextPhase == AutoLandingPhase.GoAround && prevPhase != AutoLandingPhase.GoAround)
            {
                AircraftHelper.PostCockpitReport(_config.PostActionReports.Value, "Auto Landing: <b>Go-Around</b> (Overshoot)");
            }

            // If a Surface "Land Now" finished a Go-Around, re-predict earliest flat surface ahead
            if (prevPhase == AutoLandingPhase.GoAround && nextPhase == AutoLandingPhase.Aligning && _isSurfaceLandingNow)
            {
                SurfaceLandingPrediction repred = SurfaceLandingPredictor.PredictEarliestSurfaceAhead(
                    aircraft, wantVertical: false, method: Method, hasReverseThrust: _hasTurbofanReverse);
                if (repred.Valid)
                {
                    _surfaceTdGlobal = repred.TouchdownGlobal;
                    _surfaceDirFlat = repred.LandingDirFlat;
                    _surfaceGlideSlope = Mathf.Clamp(repred.RecommendedGlideSlope, 0.045f, Method == LandingMethod.Fast ? 0.115f : 0.072f);
                    _surfaceRolloutLen = Mathf.Max(repred.VerifiedRolloutLength, 320f);
                    _targetAirbaseName = repred.SurfaceDescription;
                    nextPhase = _fwController.SelectInitialPhaseAndGlideslope(
                        aircraft, _surfaceTdGlobal.ToLocalPosition(), _surfaceDirFlat, Method, true, _surfaceGlideSlope);
                }
                else
                {
                    Abort("No surface ahead after go-around");
                    return false;
                }
            }

            Phase = nextPhase;

            if (completedLanding)
            {
                string doneLabel = _isSurfaceLandingNow ? "Land Now Complete" : $"Complete ({_targetAirbaseName})";
                _lastStatusNote = _isSurfaceLandingNow ? "Landed safely on surface!" : $"Landed at {_targetAirbaseName}!";
                Reset(silent: false, reason: doneLabel);
            }

            // Return false so PilotPlayerState.FixedUpdateState (or test harness) runs aircraft.FilterInputs() ONCE cleanly!
            return false;
        }

        private void ApplyPlaneAutoAim(
            Aircraft aircraft,
            ControlInputs inputs,
            GlobalPosition dest,
            bool aimVelocity,
            bool ignoreCollisions,
            bool runwayAlign,
            float effort,
            float bankAllowed,
            bool followTerrain,
            float altitudeHold,
            Vector3 targetVel)
        {
            inputs.throttle = Mathf.Clamp01(_cmdThrottle);
            inputs.brake = Mathf.Clamp01(_cmdBrake);
            if (_overrideCustomAxis1)
            {
                inputs.customAxis1 = Mathf.Clamp01(_cmdCustomAxis1);
            }
            aircraft.autopilot.AutoAim(dest, aimVelocity, ignoreCollisions, runwayAlign, effort, bankAllowed, followTerrain, altitudeHold, targetVel);
        }

        private GlobalPosition GetFixedWingTouchdownPoint(Airbase.Runway.RunwayUsage rwUsage)
        {
            Airbase.Runway rw = rwUsage.Runway;
            Transform thresh = rwUsage.GetStart();
            Vector3 rwDir = rwUsage.GetDirection().normalized;

            // Carrier arrestor deck: aim slightly forward of the stern ramp (into the arrestor wire box)
            // so the aircraft safely clears the ramp and drops its tailhook directly across wires 1-4.
            if (_hasTailHook && rw.Arrestor)
            {
                float wireInset = Mathf.Clamp(rw.Length * 0.16f, 16f, 26f);
                return thresh.GlobalPosition() + rwDir * wireInset;
            }

            // Place the glideslope aimpoint slightly behind actual touchdown (right near the runway tip),
            // so when the velocity vector rotates forward along the tarmac during Flare, actual touchdown
            // lands gently on the early part of the runway with zero bounce.
            float inset = Method == LandingMethod.Short
                ? Mathf.Clamp(rw.Length * 0.02f, 15f, 35f)
                : Mathf.Clamp(rw.Length * 0.035f, 25f, 55f);

            return thresh.GlobalPosition() + rwDir * inset;
        }

        // ====================================================================
        // VERTICAL LANDING CONTROLLER (Tarantula, Vagrant, Vortex, Helos)
        // ====================================================================
        private bool StepVerticalLanding(Aircraft aircraft, Pilot pilot, ControlInputs inputs, float dt)
        {
            Transform xform = AircraftHelper.GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;
            AircraftParameters parms = aircraft.GetAircraftParameters();

            Vector3 padLocal = GetVerticalTargetLocalPosition();
            GlobalPosition padGlobal = padLocal.ToGlobalPosition();
            Vector3 padVel = GetVerticalTargetVelocity();
            Vector3 desiredHeadingDir = GetVerticalDesiredHeading();

            Vector3 relToPad = padLocal - xform.position;
            float horizDist = new Vector2(relToPad.x, relToPad.z).magnitude;
            Vector3 relVel = rb.linearVelocity - padVel;
            float horizRelSpeed = new Vector2(relVel.x, relVel.z).magnitude;

            _liveDistMeters = horizDist;
            _liveCrossTrack = 0f;

            bool isFast = Method == LandingMethod.Fast;

            // Deploy landing gear once approaching within range
            if (horizDist < 1600f && aircraft.speed < 140f && aircraft.gearState == LandingGear.GearState.LockedRetracted)
            {
                aircraft.SetGear(true);
            }

            // --- Phase: VtolTouchdown (Wheels down, spool down & brake to stop) ---
            if (Phase == AutoLandingPhase.VtolTouchdown)
            {
                _timeOnGround += dt;
                if (aircraft.IsAutoHoverEnabled())
                {
                    aircraft.GetControlsFilter()?.SetAutoHover(false);
                }

                _cmdThrottle = 0f;
                _cmdBrake = 1.0f;
                _overrideCustomAxis1 = false;
                _reverseThrustActiveNow = false;
                _liveTargetSpeed = 0f;

                inputs.throttle = 0f;
                inputs.brake = 1.0f;
                inputs.pitch = 0f;
                inputs.roll = 0f;
                inputs.yaw = 0f;
                aircraft.FilterInputs();

                if (horizRelSpeed < 1.8f && aircraft.radarAlt < 1.2f && _timeOnGround > 0.8f)
                {
                    _lastStatusNote = $"Vertical landing complete at {_targetAirbaseName}!";
                    Reset(silent: false, reason: $"Vertical Complete ({_targetAirbaseName})");
                }
                return true;
            }

            // --- Phase: VtolHover (Precision station-keeping & vertical descent via AutoHover + Autopilot.Hover) ---
            if (Phase == AutoLandingPhase.VtolHover)
            {
                // Detect touchdown
                if (aircraft.radarAlt < 0.45f)
                {
                    Phase = AutoLandingPhase.VtolTouchdown;
                    _timeOnGround = 0f;
                    return StepVerticalLanding(aircraft, pilot, inputs, dt);
                }

                EnsureAutoHoverEnabledForVertical(aircraft);

                // Keep DuctedThrustSystem in Manual so AutoHover has clean control of customAxis1 (nozzles)
                if (_ductedThrust != null)
                {
                    SetDuctedThrustMode(_ductedThrust, 4); // Manual
                }

                // Hold safe clearance height while sliding horizontally over the pad,
                // then descend smoothly once centered over the pad.
                float centerRadius = isFast ? 20f : 10f;
                float maxLateralSpeedForDescent = isFast ? 12f : 5.5f;
                float cruiseClearance = isFast ? 20f : 16f;

                if (horizDist <= centerRadius && horizRelSpeed <= maxLateralSpeedForDescent)
                {
                    // Taper descent rate gently close to the ground for butter-smooth touchdown
                    float descentRate;
                    if (aircraft.radarAlt < 6f)
                    {
                        descentRate = isFast ? 1.8f : 1.1f;
                    }
                    else
                    {
                        descentRate = isFast ? 3.8f : 2.0f;
                    }
                    _hoverTargetHeight = Mathf.Max(_hoverTargetHeight - descentRate * dt, -1.5f);
                }
                else
                {
                    // Keep clearance until positioned over the pad
                    float targetClearance = Mathf.Max(cruiseClearance, Mathf.Min(aircraft.radarAlt, 35f));
                    _hoverTargetHeight = Mathf.MoveTowards(_hoverTargetHeight, targetClearance, 4f * dt);
                }

                _liveTargetSpeed = horizDist <= centerRadius ? 0f : Mathf.Clamp(Mathf.Sqrt(horizDist) * 1.5f, 3f, 25f);
                _cmdBrake = aircraft.radarAlt < 3f ? 1f : 0f;
                inputs.brake = _cmdBrake;

                // Pre-seed Autopilot.destinationPrev on first hover frame to eliminate 1-frame velocity spike
                if (!_hoverDestSeeded)
                {
                    TrySeedAutopilotDestPrev(aircraft.autopilot, padGlobal);
                    _hoverDestSeeded = true;
                }

                // Autopilot.Hover computes pitch/roll/yaw/throttle AND runs aircraft.FilterInputs() (which runs AutoHover!)
                aircraft.autopilot.Hover(padGlobal, _hoverTargetHeight, desiredHeadingDir);
                _cmdThrottle = inputs.throttle;
                _overrideCustomAxis1 = false; // AutoHover / TiltWingController / SwivelDuctSystem manages customAxis1
                return true;
            }

            // --- Phase: VtolTransit / VtolTransition ---
            // Branch A: Pure Helo or Tiltwing (VL-49 Tarantula, UH-90 Ibis, SAH-46 Chicane, or Tiltwing Vagrant)
            if (_isPureHeloOrTiltwing || aircraft.autopilot is AutopilotHelo || aircraft.autopilot is AutopilotTiltwing)
            {
                float hoverEngageDist = isFast ? 360f : 500f;
                if (horizDist < hoverEngageDist)
                {
                    EnterVtolHover(aircraft, padLocal);
                    return StepVerticalLanding(aircraft, pilot, inputs, dt);
                }

                // In Short mode, route through VLP approach point first if far away; in Fast mode go direct!
                GlobalPosition navTarget = padGlobal;
                if (!isFast && _targetVlp != null && horizDist > 650f)
                {
                    navTarget = _targetVlp.GetApproachPoint(aircraft);
                }

                float transitAlt = isFast
                    ? Mathf.Clamp(22f + horizDist * 0.025f, 22f, 90f)
                    : Mathf.Clamp(20f + horizDist * 0.020f, 20f, 75f);

                _liveTargetSpeed = Mathf.Sqrt(Mathf.Max(horizDist, 1f)) * (isFast ? 2.0f : 1.5f);
                _cmdBrake = 0f;
                inputs.brake = 0f;
                _overrideCustomAxis1 = false;

                // Both AutopilotHelo and AutopilotTiltwing implement AutoAim(dest, altHold, aimDir, targetVel, followTerrain)
                // and call aircraft.FilterInputs() internally.
                aircraft.autopilot.AutoAim(navTarget, transitAlt, desiredHeadingDir, padVel, followTerrain: horizDist > 500f);
                _cmdThrottle = inputs.throttle;
                return true;
            }

            // Branch B: VTOL Jet using AutopilotPlane (e.g. VT-7 Vagrant with DuctedThrustSystem, FS-20 Vortex with SwivelDuctSystem)
            return StepVtolJetApproach(aircraft, inputs, parms, xform, rb, padLocal, padVel, horizDist, horizRelSpeed, isFast, dt);
        }

        private bool StepVtolJetApproach(
            Aircraft aircraft,
            ControlInputs inputs,
            AircraftParameters parms,
            Transform xform,
            Rigidbody rb,
            Vector3 padLocal,
            Vector3 padVel,
            float horizDist,
            float horizRelSpeed,
            bool isFast,
            float dt)
        {
            float cruiseThrottle = parms != null && parms.cruiseThrottle > 0.3f ? parms.cruiseThrottle : 0.9f;
            float cornerSpeed = parms != null && parms.cornerSpeed > 40f ? parms.cornerSpeed : 150f;
            float takeoffSpeed = parms != null && parms.takeoffSpeed > 25f ? parms.takeoffSpeed : 55f;
            float spawnOffsetY = aircraft.definition != null ? aircraft.definition.spawnOffset.y : 2f;

            // Transition from Transit -> Transition when within deceleration envelope
            float transitionDist = isFast ? 1400f : 1900f;
            if (Phase == AutoLandingPhase.VtolTransit && horizDist < transitionDist)
            {
                Phase = AutoLandingPhase.VtolTransition;
            }

            // Transition into VtolHover once close and slow enough for AutoHover capture
            float hoverCaptureDist = isFast ? 480f : 620f;
            if ((horizDist < hoverCaptureDist && horizRelSpeed < 75f) || horizDist < 240f)
            {
                EnterVtolHover(aircraft, padLocal);
                return StepVerticalLanding(aircraft, aircraft.pilots[0], inputs, dt);
            }

            // Compute smooth deceleration profile toward the pad
            float decelRate = isFast ? 3.2f : 1.75f;
            float targetSpeed = Mathf.Sqrt(2f * decelRate * Mathf.Max(horizDist - 120f, 0f)) + padVel.magnitude;
            float maxTransitSpeed = isFast ? cornerSpeed * 1.1f : cornerSpeed * 0.85f;
            targetSpeed = Mathf.Clamp(targetSpeed, 24f, maxTransitSpeed);
            _liveTargetSpeed = targetSpeed;

            float speedErr = aircraft.speed - targetSpeed;

            // Aimpoint above pad with gentle approach altitude
            float approachAltAbovePad = isFast
                ? Mathf.Clamp(25f + horizDist * 0.055f, 25f, 180f)
                : Mathf.Clamp(22f + horizDist * 0.045f, 22f, 150f);

            Vector3 aimLocal = padLocal + padVel * Mathf.Clamp(horizDist / Mathf.Max(aircraft.speed, 20f), 0f, 10f);
            aimLocal.y = padLocal.y + spawnOffsetY + approachAltAbovePad;

            // Manage DuctedThrustSystem / SwivelDuctSystem nozzle swivel smoothly during deceleration!
            if (Phase == AutoLandingPhase.VtolTransition && aircraft.speed < 130f)
            {
                if (_ductedThrust != null)
                {
                    // Take manual nozzle control so DuctedThrustSystem doesn't fight us
                    SetDuctedThrustMode(_ductedThrust, 4); // Manual
                    // swivelLimit ~120 deg: 1.0 = 0 deg forward, 0.25 = 90 deg hover, 0.0 = 120 deg reverse brake!
                    if (speedErr > 8f)
                    {
                        // Active ducted reverse thrust braking!
                        _cmdCustomAxis1 = 0f;
                        _cmdThrottle = Mathf.Clamp(0.55f + speedErr * 0.04f, 0.55f, 1.0f);
                        _reverseThrustActiveNow = true;
                    }
                    else
                    {
                        _reverseThrustActiveNow = false;
                        // Blend nozzles smoothly from forward (1.0) toward hover (0.25) as speed drops below takeoffSpeed*1.6
                        float tHover = Mathf.InverseLerp(takeoffSpeed * 1.7f, 35f, aircraft.speed);
                        _cmdCustomAxis1 = Mathf.Lerp(0.85f, 0.25f, tHover);
                        float heightErr = (aimLocal.y - xform.position.y);
                        _cmdThrottle = Mathf.Clamp(0.65f - speedErr * 0.04f + heightErr * 0.015f, 0.25f, 1.0f);
                    }
                    _overrideCustomAxis1 = true;
                }
                else if (_swivelDuct != null)
                {
                    SetSwivelDuctMode(_swivelDuct, 4); // Manual
                    _reverseThrustActiveNow = false;
                    // SwivelDuctSystem: 1.0 = 0 deg forward, 0.0 = 90 deg hover (lift fan opens when < 1.0)
                    float tHover = Mathf.InverseLerp(takeoffSpeed * 1.7f, 30f, aircraft.speed);
                    _cmdCustomAxis1 = Mathf.Lerp(0.85f, 0.05f, tHover);
                    float heightErr = (aimLocal.y - xform.position.y);
                    _cmdThrottle = Mathf.Clamp(0.60f - speedErr * 0.05f + heightErr * 0.015f, 0.15f, 1.0f);
                    _overrideCustomAxis1 = true;
                }
                else
                {
                    // Generic VTOL plane fallback
                    _reverseThrustActiveNow = false;
                    float tHover = Mathf.InverseLerp(takeoffSpeed * 1.7f, 30f, aircraft.speed);
                    _cmdCustomAxis1 = Mathf.Lerp(0.85f, 0.20f, tHover);
                    _cmdThrottle = Mathf.Clamp(0.65f - speedErr * 0.05f, 0.20f, 1.0f);
                    _overrideCustomAxis1 = true;
                }
            }
            else
            {
                // High-speed transit: forward flight
                _reverseThrustActiveNow = false;
                _cmdCustomAxis1 = 1f;
                _overrideCustomAxis1 = true;
                _cmdThrottle = Mathf.Clamp(0.50f - speedErr * 0.09f, 0f, cruiseThrottle);
                if (_ductedThrust != null) SetDuctedThrustMode(_ductedThrust, 0); // Forward
                if (_swivelDuct != null) SetSwivelDuctMode(_swivelDuct, 0);     // Forward
            }

            _cmdBrake = 0f;
            float bankCap = horizDist < 900f ? 32f : (isFast ? 65f : 48f);
            ApplyPlaneAutoAim(aircraft, inputs, aimLocal.ToGlobalPosition(),
                aimVelocity: true, ignoreCollisions: horizDist < 600f, runwayAlign: false,
                effort: 1.0f, bankAllowed: bankCap, followTerrain: horizDist > 800f,
                altitudeHold: approachAltAbovePad, Vector3.zero);
            return true;
        }

        private void EnterVtolHover(Aircraft aircraft, Vector3 padLocal)
        {
            Phase = AutoLandingPhase.VtolHover;
            _hoverDestSeeded = false;
            _reverseThrustActiveNow = false;

            float currentAbovePad = Mathf.Max(aircraft.transform.position.y - padLocal.y, aircraft.radarAlt);
            _hoverTargetHeight = Mathf.Clamp(currentAbovePad, 16f, 45f);

            if (aircraft.gearState == LandingGear.GearState.LockedRetracted)
            {
                aircraft.SetGear(true);
            }

            EnsureAutoHoverEnabledForVertical(aircraft);
        }

        private void EnsureAutoHoverEnabledForVertical(Aircraft aircraft)
        {
            ControlsFilter cf = aircraft.GetControlsFilter();
            if (cf == null || !cf.HasAutoHover())
                return;

            if (!aircraft.IsAutoHoverEnabled() && aircraft.radarAlt >= 1.0f)
            {
                // ToggleAutoHover initializes throttleOverride cleanly & handles setFlightAssistOff
                cf.ToggleAutoHover();
            }
        }

        private Vector3 GetVerticalTargetLocalPosition()
        {
            if (_isSurfaceLandingNow)
                return _surfaceTdGlobal.ToLocalPosition();
            if (_targetVlp != null && _targetVlp.point != null)
                return _targetVlp.point.position;
            if (_targetRunway.HasValue && _targetRunway.Value.Runway != null)
            {
                Airbase.Runway rw = _targetRunway.Value.Runway;
                // Land near the start/mid of runway if no VLP exists
                Vector3 thresh = _targetRunway.Value.GetStart().position;
                Vector3 dir = _targetRunway.Value.GetDirection().normalized;
                float offset = Mathf.Clamp(rw.Length * 0.2f, 20f, 80f);
                return thresh + dir * offset;
            }
            if (_targetAirbase != null && _targetAirbase.center != null)
                return _targetAirbase.center.position;
            return _targetAirbase != null ? _targetAirbase.transform.position : Vector3.zero;
        }

        private Vector3 GetVerticalTargetVelocity()
        {
            if (_isSurfaceLandingNow)
                return Vector3.zero;
            if (_targetVlp != null)
                return _targetVlp.GetVelocity();
            if (_targetRunway.HasValue && _targetRunway.Value.Runway != null)
                return _targetRunway.Value.Runway.GetVelocity();
            if (_targetAirbase != null && _targetAirbase.TryGetAttachedUnit(out Unit attached) && attached != null && attached.rb != null)
                return attached.rb.linearVelocity;
            return Vector3.zero;
        }

        private Vector3 GetVerticalDesiredHeading()
        {
            if (_isSurfaceLandingNow)
                return _surfaceDirFlat;
            if (_targetAirbase != null && _targetAirbase.TryGetAttachedUnit(out Unit attached) && attached != null)
                return attached.transform.forward;
            if (_targetVlp != null && _targetVlp.point != null)
                return -_targetVlp.point.forward;
            if (_targetRunway.HasValue)
                return _targetRunway.Value.GetDirection().normalized;
            return Vector3.forward;
        }

        // ====================================================================
        // CAPABILITY DETECTION, SCANNING & UI RENDERING
        // ====================================================================
        private void EnsureTrackedAircraft(Aircraft aircraft, Pilot pilot)
        {
            if (_trackedAircraft == aircraft)
                return;

            bool switchedAircraft = _trackedAircraft != null;
            Reset(silent: true);
            _trackedAircraft = aircraft;
            if (switchedAircraft)
            {
                _manualOverrideAirbase = null;
            }
            _inFrontCandidates.Clear();
            _allCandidates.Clear();
            _lastScanTime = -999f;

            if (aircraft == null || pilot == null)
                return;

            AircraftParameters parms = aircraft.GetAircraftParameters();
            ControlsFilter cf = aircraft.GetControlsFilter();

            _ductedThrust = aircraft.GetComponentInChildren<DuctedThrustSystem>();
            _swivelDuct = aircraft.GetComponentInChildren<SwivelDuctSystem>();
            _hasTiltWing = aircraft.GetComponentInChildren<TiltWingController>() != null;

            _isPureHeloOrTiltwing = pilot.pilotType == Pilot.PilotType.Helo
                                    || pilot.pilotType == Pilot.PilotType.Tiltwing
                                    || aircraft.autopilot is AutopilotHelo
                                    || aircraft.autopilot is AutopilotTiltwing
                                    || _hasTiltWing;

            _isVerticalCapable = _isPureHeloOrTiltwing
                                 || pilot.pilotType == Pilot.PilotType.VTOL
                                 || (parms != null && parms.verticalLanding)
                                 || _ductedThrust != null
                                 || _swivelDuct != null;

            // Mercator & other fixed-wing reverse-thrust turbofan jets
            _hasTurbofanReverse = cf != null && cf.ReverseThrust && !_isVerticalCapable;

            _hasTailHook = false;
            try
            {
                _hasTailHook = aircraft.weaponManager != null && aircraft.weaponManager.HasTailHook();
            }
            catch { }

            var tags = new List<string>(4);
            if (_hasTiltWing) tags.Add("Tiltwing VTOL");
            else if (_ductedThrust != null) tags.Add("Ducted VTOL");
            else if (_swivelDuct != null) tags.Add("STOVL");
            else if (pilot.pilotType == Pilot.PilotType.Helo) tags.Add("Helo VTOL");
            else if (_isVerticalCapable) tags.Add("VTOL");
            else tags.Add("Fixed-Wing");

            if (_hasTurbofanReverse) tags.Add("Reverse Thrust");
            if (_hasTailHook) tags.Add("Tailhook");
            _capabilitySummary = string.Join(" | ", tags);
        }

        private bool ShouldUseVerticalLanding()
        {
            if (!_isVerticalCapable)
                return false;

            // Pure helicopters always land vertically
            if (_trackedAircraft != null && _trackedAircraft.autopilot is AutopilotHelo)
                return true;

            switch (ApproachPreference)
            {
                case ApproachStylePreference.Vertical:
                    return true;
                case ApproachStylePreference.Runway:
                    // Tiltwings/VTOL jets can land on runways if user explicitly asks for Runway
                    return false;
                default: // Auto: Tarantula, Vagrant, Vortex, Helos default to Vertical Landing!
                    return true;
            }
        }

        private void RefreshAirfieldScan(Aircraft aircraft)
        {
            if (aircraft == null)
                return;

            AirfieldSelector.FindCandidatesInFront(
                aircraft,
                wantVertical: ShouldUseVerticalLanding(),
                method: Method,
                hasReverseThrust: _hasTurbofanReverse,
                forwardViewHalfAngleDeg: _config.ForwardViewHalfAngleDeg.Value,
                maxRangeMeters: _config.MaxSearchRangeMeters.Value,
                friendlyOnly: _config.FriendlyAirbasesOnly.Value,
                outInFront: _inFrontCandidates,
                outAllSuitable: _allCandidates);

            // Clear manual override if that airbase is no longer valid
            if (_manualOverrideAirbase != null && (_manualOverrideAirbase.disabled || _manualOverrideAirbase.UnitDestroyed()))
            {
                _manualOverrideAirbase = null;
            }
        }

        private AirfieldCandidate GetPreviewCandidate()
        {
            if (_manualOverrideAirbase != null)
            {
                for (int i = 0; i < _allCandidates.Count; i++)
                {
                    if (_allCandidates[i].Airbase == _manualOverrideAirbase)
                        return _allCandidates[i];
                }
            }

            return _inFrontCandidates.Count > 0 ? _inFrontCandidates[0] : null;
        }

        public void DrawToolUI(UtilityUiSkin skin, Aircraft aircraft, Pilot pilot)
        {
            EnsureTrackedAircraft(aircraft, pilot);

            // Aircraft capability badge
            GUILayout.Label($"Type: {_capabilitySummary}", skin.MutedStyle);

            string autoLandKeyLabel = FormatHotkeyLabel(_config.ToggleAutoLandKey.Value, _config.ToggleAutoLandRequireShift.Value);
            string cycleModeKeyLabel = FormatHotkeyLabel(_config.CycleLandingMethodKey.Value, _config.CycleLandingMethodRequireShift.Value);
            string landNowKeyLabel = FormatHotkeyLabel(_config.LandNowKey.Value, _config.LandNowRequireShift.Value);

            // 1. Landing Method Selector (Fast Landing vs Short Landing)
            GUILayout.Space(4);
            GUILayout.Label($"Landing Method [{cycleModeKeyLabel}]:", skin.SectionLabelStyle);
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Fast Landing",
                Method == LandingMethod.Fast ? skin.BtnAccentStyle : skin.BtnOffStyle,
                GUILayout.Height(26)))
            {
                Method = LandingMethod.Fast;
                _config.DefaultLandingMethod.Value = Method;
                _lastScanTime = -999f;
            }
            if (GUILayout.Button("Short Landing",
                Method == LandingMethod.Short ? skin.BtnOnStyle : skin.BtnOffStyle,
                GUILayout.Height(26)))
            {
                Method = LandingMethod.Short;
                _config.DefaultLandingMethod.Value = Method;
                _lastScanTime = -999f;
            }
            GUILayout.EndHorizontal();

            GUILayout.Label(
                Method == LandingMethod.Fast
                    ? "Fast: steep direct approach, brisk touchdown."
                    : "Short: minimum safe touchdown speed, early stop.",
                skin.MutedStyle);

            // 2. Approach Style (shown for VTOL-capable aircraft: Tarantula, Vagrant, Vortex, Helo)
            if (_isVerticalCapable && !(aircraft.autopilot is AutopilotHelo))
            {
                GUILayout.Space(4);
                GUILayout.BeginHorizontal();
                GUILayout.Label("VTOL Mode:", skin.MutedStyle, GUILayout.Width(72));
                if (GUILayout.Button("Vertical",
                    ShouldUseVerticalLanding() ? skin.BtnOnStyle : skin.BtnOffStyle,
                    GUILayout.Height(21)))
                {
                    ApproachPreference = ApproachStylePreference.Vertical;
                    _config.DefaultApproachStyle.Value = ApproachPreference;
                    _lastScanTime = -999f;
                }
                if (GUILayout.Button("Runway",
                    !ShouldUseVerticalLanding() ? skin.BtnAccentStyle : skin.BtnOffStyle,
                    GUILayout.Height(21)))
                {
                    ApproachPreference = ApproachStylePreference.Runway;
                    _config.DefaultApproachStyle.Value = ApproachPreference;
                    _lastScanTime = -999f;
                }
                GUILayout.EndHorizontal();
            }

            // 3. Target Airfield (Auto In-View Ahead) & Land Now (Earliest Surface Ahead)
            GUILayout.Space(6);
            if (IsActive)
            {
                GUILayout.BeginVertical(GUI.skin.box);
                string activeHeader = _isSurfaceLandingNow
                    ? $"LAND NOW: {FormatPhaseLong(Phase)}"
                    : $"AUTO LAND: {FormatPhaseLong(Phase)}";
                GUILayout.Label(activeHeader, skin.ActiveTagStyle);
                string approachTag = _usingVerticalLanding
                    ? (_isSurfaceLandingNow ? "Vertical Surface" : (_targetVlp != null ? "Vertical Pad" : "Vertical Deck"))
                    : (_isSurfaceLandingNow ? "Flat Surface" : (_targetRunway.HasValue ? _targetRunway.Value.GetName() : "Runway"));
                GUILayout.Label($"Target: {_targetAirbaseName} ({approachTag})", skin.BodyStyle);
                GUILayout.Label(
                    $"Dist: {FormatDistance(_liveDistMeters)}   AGL: {FormatAlt(_liveAgl)}",
                    skin.MutedStyle);
                GUILayout.Label(
                    $"SPD: {FormatSpeed(_liveCurrentSpeed)} (tgt {FormatSpeed(_liveTargetSpeed)})   VS: {FormatVs(_liveVerticalSpeed)}",
                    skin.MutedStyle);
                if (_reverseThrustActiveNow)
                {
                    GUILayout.Label("[REVERSE THRUST ACTIVE]", skin.WarnStyle);
                }
                GUILayout.EndVertical();

                GUILayout.Space(4);
                string abortHint = _isSurfaceLandingNow ? landNowKeyLabel : autoLandKeyLabel;
                if (GUILayout.Button($"ABORT LANDING [{abortHint}]",
                    skin.BtnDangerStyle, GUILayout.Height(32)))
                {
                    Abort("User Cancelled");
                }
            }
            else
            {
                AirfieldCandidate preview = GetPreviewCandidate();
                GUILayout.BeginVertical(GUI.skin.box);
                if (preview != null)
                {
                    string modeLabel = _manualOverrideAirbase != null ? "Locked" : "In View Ahead";
                    string padInfo = ShouldUseVerticalLanding()
                        ? (preview.HasVerticalPad ? "VTOL Pad" : "Deck/Runway")
                        : (preview.BestRunway.HasValue ? preview.BestRunway.Value.GetName() : "Runway");
                    GUILayout.Label($"{modeLabel}: {preview.DisplayName}", skin.SectionLabelStyle);
                    GUILayout.Label(
                        $"Dist: {FormatDistance(preview.DistanceMeters)}   Rel BRG: {preview.SignedBearingDeg:+0;-0;0}°   {padInfo}",
                        skin.MutedStyle);
                    if (_inFrontCandidates.Count > 1)
                    {
                        GUILayout.Label($"({_inFrontCandidates.Count} airfields in view ahead)", skin.MutedStyle);
                    }
                }
                else
                {
                    GUILayout.Label("No suitable airfield in view ahead", skin.WarnStyle);
                    GUILayout.Label(
                        $"Point nose within ±{_config.ForwardViewHalfAngleDeg.Value:F0}° of an airfield (or use Land Now).",
                        skin.MutedStyle);
                }
                GUILayout.EndVertical();

                // Quick cycle / auto-reset row
                GUILayout.BeginHorizontal();
                if (GUILayout.Button("Auto Ahead",
                    _manualOverrideAirbase == null ? skin.BtnOnStyle : skin.BtnOffStyle,
                    GUILayout.Height(22)))
                {
                    _manualOverrideAirbase = null;
                    _lastScanTime = -999f;
                }
                if (GUILayout.Button("Cycle In-View", skin.BtnOffStyle, GUILayout.Height(22)))
                {
                    CycleCandidate(_inFrontCandidates.Count > 0 ? _inFrontCandidates : _allCandidates);
                }
                GUILayout.EndHorizontal();

                GUILayout.Space(4);
                bool canEngage = preview != null;
                GUI.enabled = canEngage;
                string btnLabel = canEngage
                    ? $"AUTO LAND AIRFIELD [{autoLandKeyLabel}]"
                    : "NO AIRFIELD IN VIEW AHEAD";
                if (GUILayout.Button(btnLabel, canEngage ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Height(30)))
                {
                    TryEngage(aircraft, pilot);
                }
                GUI.enabled = true;

                // Land Now (Earliest Surface Ahead) section
                GUILayout.Space(6);
                GUILayout.BeginVertical(GUI.skin.box);
                if (_surfacePreview.Valid)
                {
                    GUILayout.Label($"Land Now Spot: {_surfacePreview.SurfaceDescription}", skin.SectionLabelStyle);
                    GUILayout.Label(
                        $"Earliest: {FormatDistance(_surfacePreview.HorizontalDistanceMeters)} ahead   Slope: {_surfacePreview.MaxSlopeDeg:F1}°",
                        skin.MutedStyle);
                }
                else
                {
                    GUILayout.Label("Land Now: No flat dry surface ahead", skin.MutedStyle);
                }
                GUILayout.EndVertical();

                bool canLandNow = _surfacePreview.Valid;
                GUI.enabled = canLandNow;
                string landNowLabel = canLandNow
                    ? $"LAND NOW (SURFACE) [{landNowKeyLabel}]"
                    : "LAND NOW UNAVAILABLE (NO DRY SURFACE)";
                if (GUILayout.Button(landNowLabel, canLandNow ? skin.BtnWarnStyle : skin.BtnOffStyle, GUILayout.Height(30)))
                {
                    TryEngageLandNow(aircraft, pilot);
                }
                GUI.enabled = true;

                if (!string.IsNullOrEmpty(_lastStatusNote))
                {
                    GUILayout.Label(_lastStatusNote, skin.MutedStyle);
                }
            }

            // 4. Compact Options
            GUILayout.Space(6);
            GUILayout.BeginHorizontal();
            bool friendlyOnly = GUILayout.Toggle(_config.FriendlyAirbasesOnly.Value, "Friendly Only");
            if (friendlyOnly != _config.FriendlyAirbasesOnly.Value)
            {
                _config.FriendlyAirbasesOnly.Value = friendlyOnly;
                _lastScanTime = -999f;
            }
            bool showMarker = GUILayout.Toggle(_config.ShowTargetHudMarker.Value, "HUD Marker");
            if (showMarker != _config.ShowTargetHudMarker.Value)
            {
                _config.ShowTargetHudMarker.Value = showMarker;
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            bool stickAbort = GUILayout.Toggle(_config.AbortOnManualStick.Value, "Stick Abort");
            if (stickAbort != _config.AbortOnManualStick.Value)
            {
                _config.AbortOnManualStick.Value = stickAbort;
            }
            if (_hasTurbofanReverse)
            {
                bool airRev = GUILayout.Toggle(_config.UseReverseThrustInAir.Value, "In-Air Rev");
                if (airRev != _config.UseReverseThrustInAir.Value)
                {
                    _config.UseReverseThrustInAir.Value = airRev;
                }
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            GUILayout.Label($"View Cone: ±{_config.ForwardViewHalfAngleDeg.Value:F0}°", skin.MutedStyle, GUILayout.Width(96));
            float nextCone = GUILayout.HorizontalSlider(_config.ForwardViewHalfAngleDeg.Value, 15f, 85f);
            if (Mathf.Abs(nextCone - _config.ForwardViewHalfAngleDeg.Value) > 0.5f)
            {
                _config.ForwardViewHalfAngleDeg.Value = Mathf.Round(nextCone);
                _lastScanTime = -999f;
            }
            GUILayout.EndHorizontal();
        }

        public void DrawHudOverlay(UtilityUiSkin skin, Aircraft aircraft, Pilot pilot)
        {
            if (!_config.ShowTargetHudMarker.Value)
                return;

            Camera cam = Camera.main;
            if (cam == null)
                return;

            Vector3 worldPos;
            string label;
            Color markerColor;

            if (IsActive && _isSurfaceLandingNow)
            {
                worldPos = _surfaceTdGlobal.ToLocalPosition();
                label = $"[LAND NOW {FormatPhaseShort(Phase)}] {_targetAirbaseName}\n{FormatDistance(_liveDistMeters)}";
                markerColor = new Color(1.0f, 0.78f, 0.25f, 0.96f);
            }
            else if (IsActive && _targetAirbase != null)
            {
                worldPos = _usingVerticalLanding
                    ? GetVerticalTargetLocalPosition()
                    : (_targetRunway.HasValue
                        ? GetFixedWingTouchdownPoint(_targetRunway.Value).ToLocalPosition()
                        : (_targetAirbase.center != null ? _targetAirbase.center.position : _targetAirbase.transform.position));
                label = $"[LAND {FormatPhaseShort(Phase)}] {_targetAirbaseName}\n{FormatDistance(_liveDistMeters)}";
                markerColor = new Color(0.35f, 1.0f, 0.55f, 0.95f);
            }
            else
            {
                AirfieldCandidate preview = GetPreviewCandidate();
                if (preview == null || preview.Airbase == null)
                    return;

                worldPos = preview.GetAnchorLocalPosition();
                label = $"[AUTO-LAND] {preview.DisplayName}\n{FormatDistance(preview.DistanceMeters)}";
                markerColor = new Color(0.55f, 0.92f, 1.0f, 0.72f);
            }

            Vector3 sp = cam.WorldToScreenPoint(worldPos);
            if (sp.z <= 0f)
                return;

            float sx = sp.x;
            float sy = Screen.height - sp.y;
            if (sx < 20f || sx > Screen.width - 20f || sy < 20f || sy > Screen.height - 20f)
                return;

            Color prevCol = GUI.color;
            GUI.color = markerColor;
            // Subtle target bracket
            GUI.Box(new Rect(sx - 9f, sy - 9f, 18f, 18f), "");
            GUI.color = prevCol;

            Color prevText = skin.HudMarkerLabelStyle.normal.textColor;
            skin.HudMarkerLabelStyle.normal.textColor = markerColor;
            GUI.Label(new Rect(sx - 110f, sy + 11f, 220f, 34f), label, skin.HudMarkerLabelStyle);
            skin.HudMarkerLabelStyle.normal.textColor = prevText;
        }

        private void CycleCandidate(List<AirfieldCandidate> pool)
        {
            if (pool == null || pool.Count == 0)
                return;

            int idx = -1;
            if (_manualOverrideAirbase != null)
            {
                for (int i = 0; i < pool.Count; i++)
                {
                    if (pool[i].Airbase == _manualOverrideAirbase)
                    {
                        idx = i;
                        break;
                    }
                }
            }
            else
            {
                idx = 0;
            }

            int nextIdx = (idx + 1) % pool.Count;
            _manualOverrideAirbase = pool[nextIdx].Airbase;
        }

        // ====================================================================
        // HELPERS & ENGINE SAFETY
        // ====================================================================
        private void RestoreAircraftSystemsOnExit(Aircraft aircraft)
        {
            if (aircraft == null)
                return;

            ControlInputs inputs = aircraft.GetInputs();
            if (inputs != null)
            {
                if (_hasTurbofanReverse)
                {
                    inputs.customAxis1 = 1f;
                }
                inputs.brake = 0f;
            }

            // Restore VTOL nozzle system modes cleanly to Forward (0)
            if (_ductedThrust != null)
            {
                SetDuctedThrustMode(_ductedThrust, 0);
            }
            if (_swivelDuct != null)
            {
                SetSwivelDuctMode(_swivelDuct, 0);
            }

            // Disable AutoHover cleanly and restore flightAssist on tiltwings (e.g. Tarantula)
            try
            {
                ControlsFilter cf = aircraft.GetControlsFilter();
                if (cf != null && aircraft.IsAutoHoverEnabled())
                {
                    if (aircraft.radarAlt >= 1.0f)
                    {
                        cf.ToggleAutoHover();
                    }
                    else
                    {
                        cf.SetAutoHover(false);
                    }
                }
                if (_hasTiltWing && !aircraft.flightAssist)
                {
                    aircraft.SetFlightAssist(true);
                }
            }
            catch { }
        }

        private static void SetDuctedThrustMode(DuctedThrustSystem ducted, int modeInt)
        {
            if (ducted == null || DuctedModeField == null)
                return;
            try
            {
                object enumVal = Enum.ToObject(DuctedModeField.FieldType, modeInt);
                DuctedModeField.SetValue(ducted, enumVal);
            }
            catch { }
        }

        private static void SetSwivelDuctMode(SwivelDuctSystem swivel, int modeInt)
        {
            if (swivel == null || SwivelModeField == null)
                return;
            try
            {
                object enumVal = Enum.ToObject(SwivelModeField.FieldType, modeInt);
                SwivelModeField.SetValue(swivel, enumVal);
            }
            catch { }
        }

        private static void TrySeedAutopilotDestPrev(Autopilot autopilot, GlobalPosition pos)
        {
            if (autopilot == null)
                return;
            try
            {
                AutopilotDestPrevRef(autopilot) = pos;
            }
            catch { }
        }

        private static void SyncSimulatedThrottle(PilotPlayerState playerState, float desiredThrottle)
        {
            if (playerState == null)
                return;
            try
            {
                float t = Mathf.Clamp01(desiredThrottle);
                bool isCol = CollectiveFlagRef(playerState);
                if (isCol && PlayerSettings.invertCollective)
                {
                    t = 1f - t;
                }
                if (PlayerSettings.throttleUseNegative)
                {
                    t = t * 2f - 1f;
                }
                SimulatedThrottleRef(playerState) = Mathf.Clamp(t, -1f, 1f);
            }
            catch { }
        }

        private static Vector3 GetRunwayDirFlat(Airbase.Runway.RunwayUsage rwUsage)
        {
            Vector3 d = rwUsage.GetDirection();
            d.y = 0f;
            return d.sqrMagnitude > 0.0001f ? d.normalized : Vector3.forward;
        }

        private static float HorizontalDistance(Vector3 a, Vector3 b)
        {
            float dx = a.x - b.x;
            float dz = a.z - b.z;
            return Mathf.Sqrt(dx * dx + dz * dz);
        }

        private static string FormatPhaseShort(AutoLandingPhase p)
        {
            switch (p)
            {
                case AutoLandingPhase.Aligning: return "ALIGN";
                case AutoLandingPhase.FinalTurn: return "FINAL";
                case AutoLandingPhase.Approach: return "APPR";
                case AutoLandingPhase.Flare: return "FLARE";
                case AutoLandingPhase.Rollout: return "ROLLOUT";
                case AutoLandingPhase.GoAround: return "GO-ARND";
                case AutoLandingPhase.VtolTransit: return "V-TRNS";
                case AutoLandingPhase.VtolTransition: return "V-DECEL";
                case AutoLandingPhase.VtolHover: return "V-HOVER";
                case AutoLandingPhase.VtolTouchdown: return "V-DOWN";
                default: return "OFF";
            }
        }

        private static string FormatPhaseLong(AutoLandingPhase p)
        {
            switch (p)
            {
                case AutoLandingPhase.Aligning: return "Joining Approach Path";
                case AutoLandingPhase.FinalTurn: return "Intercepting Final";
                case AutoLandingPhase.Approach: return "Stabilized Glideslope";
                case AutoLandingPhase.Flare: return "Touchdown Flare";
                case AutoLandingPhase.Rollout: return "Rollout & Braking";
                case AutoLandingPhase.GoAround: return "Go-Around";
                case AutoLandingPhase.VtolTransit: return "VTOL Approach Transit";
                case AutoLandingPhase.VtolTransition: return "VTOL Hover Transition";
                case AutoLandingPhase.VtolHover: return "Vertical Hover & Descent";
                case AutoLandingPhase.VtolTouchdown: return "Vertical Touchdown";
                default: return "Idle";
            }
        }

        private static string FormatDistance(float meters)
        {
            try { return UnitConverter.DistanceReading(meters); }
            catch { return meters >= 1000f ? $"{meters * 0.001f:F1}km" : $"{meters:F0}m"; }
        }

        private static string FormatAlt(float meters)
        {
            try { return UnitConverter.AltitudeReading(meters); }
            catch { return $"{meters:F0}m"; }
        }

        private static string FormatSpeed(float mps)
        {
            try { return UnitConverter.SpeedReading(mps); }
            catch { return $"{mps * 3.6f:F0}km/h"; }
        }

        private static string FormatHotkeyLabel(KeyCode key, bool requireShift)
        {
            if (key == KeyCode.None)
                return "Unbound";

            string keyName = key.ToString();
            if (key >= KeyCode.Keypad0 && key <= KeyCode.Keypad9)
            {
                keyName = "Num" + (key - KeyCode.Keypad0);
            }
            return requireShift ? $"Shift+{keyName}" : keyName;
        }

        private static string FormatVs(float mps)
        {
            try { return UnitConverter.ClimbRateReading(mps); }
            catch { return $"{mps:+0.0;-0.0;0.0}m/s"; }
        }
    }
}
