using System;
using HarmonyLib;
using UnityEngine;

namespace FlightAutopilotPlugin
{
    internal sealed class AutopilotController
    {
        private readonly AutopilotConfig _config;

        // Cached fast field accessors for PilotPlayerState
        private static readonly AccessTools.FieldRef<PilotPlayerState, float> SimulatedThrottleRef =
            AccessTools.FieldRefAccess<PilotPlayerState, float>("simulatedThrottle");
        private static readonly AccessTools.FieldRef<PilotPlayerState, bool> CollectiveFlagRef =
            AccessTools.FieldRefAccess<PilotPlayerState, bool>("collective");
        private static readonly AccessTools.FieldRef<PilotPlayerState, float> PilotStrengthRef =
            AccessTools.FieldRefAccess<PilotPlayerState, float>("pilotStrength");

        // Tracked local aircraft
        private Aircraft _trackedAircraft;
        private PilotPlayerState _trackedPlayerState;

        // Autopilot modes
        public bool AltHoldEnabled { get; private set; }
        public bool LevelEnabled { get; private set; }
        public bool HeadingHoldEnabled { get; private set; }
        public AltitudeReferenceMode AltReference { get; private set; } = AltitudeReferenceMode.MSL;

        public bool AnyModeActive => AltHoldEnabled || LevelEnabled || HeadingHoldEnabled;

        // Targets
        public float TargetAltitudeMeters { get; private set; } = 500f;
        public float TargetHeadingDeg { get; private set; }

        // Live telemetry (for HUD & debugging)
        public bool IsUiPanelOpen { get; set; }
        public string ActiveAircraftName { get; private set; } = "";
        public float CurrentMslMeters { get; private set; }
        public float CurrentAglMeters { get; private set; }
        public float EffectiveGroundY { get; private set; }
        public float CurrentVerticalSpeed { get; private set; }
        public float CurrentSpeed { get; private set; }
        public float CurrentFpaDeg { get; private set; }
        public float CurrentBankDeg { get; private set; }
        public float CurrentPitchDeg { get; private set; }
        public float CurrentHeadingDeg { get; private set; }
        public float CommandedFpaDeg { get; private set; }
        public float CommandedBankDeg { get; private set; }
        public bool IsCollectiveMode { get; private set; }
        public bool IsCollectiveAltActive => AltHoldEnabled && IsCollectiveMode;
        public bool StallGuardActive { get; private set; }
        public bool TerrainFloorActive { get; private set; }
        public bool CwsPitchActive { get; private set; }
        public bool CwsRollActive { get; private set; }
        public float LastPitchCmd { get; private set; }
        public float LastRollCmd { get; private set; }
        public float LastYawCmd { get; private set; }
        public float LastCollectiveCmd { get; private set; }

        // Controller internal state
        private float _pitchIntegral;
        private float _collectiveTrim = 0.5f;
        private float _lastCollectiveOutput = 0.5f;
        private float _prevVerticalSpeed;
        private bool _hasPrevVs;
        private float _smoothedGroundY;
        private bool _hasSmoothedGroundY;
        private float _stickOverrideGraceUntil;
        private float _lastObservedPlayerThrottle = -1f;
        private float _lastThrottleEngageTime = -999f;

        public AutopilotController(AutopilotConfig config)
        {
            _config = config;
        }

        public bool TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot)
        {
            aircraft = null;
            pilot = null;
            if (!GameManager.gameState.IsSingleOrMultiplayer())
                return false;

            if (!GameManager.GetLocalAircraft(out Aircraft local) || local == null)
                return false;

            if (!local.LocalSim || local.remoteSim || local.disabled)
                return false;

            if (local.pilots == null || local.pilots.Length == 0)
                return false;

            Pilot primary = local.pilots[0];
            if (primary == null || primary.dead || primary.ejected)
                return false;

            if (local.cockpit != null && local.cockpit.IsDetached())
                return false;

            if (!(primary.currentState is PilotPlayerState))
                return false;

            aircraft = local;
            pilot = primary;
            return true;
        }

        public void ResetAll(bool silent = true, string reason = null)
        {
            bool wasActive = AnyModeActive;
            if (IsCollectiveAltActive && _trackedPlayerState != null)
            {
                SyncSimulatedThrottle(_trackedPlayerState, _lastCollectiveOutput);
            }

            AltHoldEnabled = false;
            LevelEnabled = false;
            HeadingHoldEnabled = false;
            StallGuardActive = false;
            TerrainFloorActive = false;
            CwsPitchActive = false;
            CwsRollActive = false;
            _pitchIntegral = 0f;
            _hasPrevVs = false;
            _hasSmoothedGroundY = false;
            _lastObservedPlayerThrottle = -1f;
            LastPitchCmd = 0f;
            LastRollCmd = 0f;
            LastYawCmd = 0f;

            if (wasActive && !silent)
            {
                string msg = string.IsNullOrEmpty(reason)
                    ? "Autopilot <b>Disengaged</b>"
                    : $"Autopilot <b>Disengaged</b> ({reason})";
                PostCockpitReport(msg);
            }
        }

        public void ToggleAltHold()
        {
            if (!TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot))
                return;

            EnsureTrackedAircraft(aircraft, pilot);

            if (AltHoldEnabled)
            {
                if (IsCollectiveAltActive && _trackedPlayerState != null)
                {
                    SyncSimulatedThrottle(_trackedPlayerState, _lastCollectiveOutput);
                }
                AltHoldEnabled = false;
                _pitchIntegral = 0f;
                CwsPitchActive = false;
                StallGuardActive = false;
                TerrainFloorActive = false;
                PostCockpitReport("Altitude Hold <b>OFF</b>");
                return;
            }

            if (!CanEngageAirborne(aircraft, out string denyReason))
            {
                PostCockpitReport($"Autopilot unavailable ({denyReason})");
                return;
            }

            UpdateMeasurements(aircraft, pilot, 0.02f);
            TargetAltitudeMeters = CaptureCurrentAltitude(aircraft);
            AltHoldEnabled = true;
            _pitchIntegral = 0f;
            CwsPitchActive = false;

            if (IsCollectiveMode)
            {
                InitCollectiveHold(aircraft);
            }

            if (_config.AutoLevelWithAltHold.Value && !HeadingHoldEnabled && !LevelEnabled)
            {
                LevelEnabled = true;
                CwsRollActive = false;
            }

            OnEngagedCommon();
            PostCockpitReport($"Altitude Hold <b>ON</b> ({FormatAltitude(TargetAltitudeMeters)} {AltReference})");
        }

        public void ToggleLevel()
        {
            if (!TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot))
                return;

            EnsureTrackedAircraft(aircraft, pilot);

            if (LevelEnabled)
            {
                LevelEnabled = false;
                CwsRollActive = false;
                if (!AltHoldEnabled)
                {
                    _pitchIntegral = 0f;
                    CwsPitchActive = false;
                }
                PostCockpitReport("Auto-Level <b>OFF</b>");
                return;
            }

            if (!CanEngageAirborne(aircraft, out string denyReason))
            {
                PostCockpitReport($"Auto-Level unavailable ({denyReason})");
                return;
            }

            UpdateMeasurements(aircraft, pilot, 0.02f);
            HeadingHoldEnabled = false;
            LevelEnabled = true;
            CwsRollActive = false;
            if (!AltHoldEnabled)
            {
                _pitchIntegral = 0f;
                CwsPitchActive = false;
            }

            OnEngagedCommon();
            PostCockpitReport(AltHoldEnabled ? "Wings Level <b>ON</b>" : "Attitude Level <b>ON</b>");
        }

        public void ToggleHeadingHold()
        {
            if (!TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot))
                return;

            EnsureTrackedAircraft(aircraft, pilot);

            if (HeadingHoldEnabled)
            {
                HeadingHoldEnabled = false;
                CwsRollActive = false;
                PostCockpitReport("Heading Hold <b>OFF</b>");
                return;
            }

            if (!CanEngageAirborne(aircraft, out string denyReason))
            {
                PostCockpitReport($"Heading Hold unavailable ({denyReason})");
                return;
            }

            UpdateMeasurements(aircraft, pilot, 0.02f);
            TargetHeadingDeg = NormalizeHeading(Mathf.Round(CurrentHeadingDeg));
            LevelEnabled = false;
            HeadingHoldEnabled = true;
            CwsRollActive = false;

            OnEngagedCommon();
            PostCockpitReport($"Heading Hold <b>ON</b> ({TargetHeadingDeg:F0}°)");
        }

        public void ToggleAltReference()
        {
            AltitudeReferenceMode next = AltReference == AltitudeReferenceMode.MSL
                ? AltitudeReferenceMode.AGL
                : AltitudeReferenceMode.MSL;
            SetAltReference(next);
        }

        public void SetAltReference(AltitudeReferenceMode mode)
        {
            if (AltReference == mode)
                return;

            AltReference = mode;
            _hasSmoothedGroundY = false;

            if (TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot))
            {
                EnsureTrackedAircraft(aircraft, pilot);
                UpdateMeasurements(aircraft, pilot, 0.02f);
                if (AltHoldEnabled)
                {
                    // Seamless bumpless conversion so aircraft doesn't lurch when switching MSL <-> AGL
                    TargetAltitudeMeters = CaptureCurrentAltitude(aircraft);
                }
            }

            PostCockpitReport($"Altitude Ref: <b>{AltReference}</b>" +
                              (AltHoldEnabled ? $" ({FormatAltitude(TargetAltitudeMeters)})" : ""));
        }

        public void AdjustTargetAltitude(float deltaMeters)
        {
            if (!TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot))
                return;

            EnsureTrackedAircraft(aircraft, pilot);
            if (!AltHoldEnabled)
            {
                return;
            }

            float minAlt = GetMinTargetAltitudeMeters();
            TargetAltitudeMeters = Mathf.Clamp(TargetAltitudeMeters + deltaMeters, minAlt, 25000f);
            PostCockpitReport($"Target Alt: <b>{FormatAltitude(TargetAltitudeMeters)} {AltReference}</b>");
        }

        public void SetTargetAltitudeMeters(float meters, bool engageIfOff = false)
        {
            if (!TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot))
                return;

            EnsureTrackedAircraft(aircraft, pilot);
            float minAlt = GetMinTargetAltitudeMeters();
            TargetAltitudeMeters = Mathf.Clamp(meters, minAlt, 25000f);

            if (engageIfOff && !AltHoldEnabled)
            {
                if (!CanEngageAirborne(aircraft, out string denyReason))
                {
                    PostCockpitReport($"Autopilot unavailable ({denyReason})");
                    return;
                }

                UpdateMeasurements(aircraft, pilot, 0.02f);
                AltHoldEnabled = true;
                _pitchIntegral = 0f;
                CwsPitchActive = false;
                if (IsCollectiveMode)
                {
                    InitCollectiveHold(aircraft);
                }
                if (_config.AutoLevelWithAltHold.Value && !HeadingHoldEnabled && !LevelEnabled)
                {
                    LevelEnabled = true;
                    CwsRollActive = false;
                }
                OnEngagedCommon();
            }

            PostCockpitReport($"Target Alt: <b>{FormatAltitude(TargetAltitudeMeters)} {AltReference}</b>");
        }

        public void LockCurrentAltitude(bool engageIfOff = true)
        {
            if (!TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot))
                return;

            EnsureTrackedAircraft(aircraft, pilot);
            UpdateMeasurements(aircraft, pilot, 0.02f);
            SetTargetAltitudeMeters(CaptureCurrentAltitude(aircraft), engageIfOff);
        }

        public void AdjustTargetHeading(float deltaDeg)
        {
            TargetHeadingDeg = NormalizeHeading(TargetHeadingDeg + deltaDeg);
            if (HeadingHoldEnabled)
            {
                PostCockpitReport($"Target HDG: <b>{TargetHeadingDeg:F0}°</b>");
            }
        }

        public void LockCurrentHeading(bool engageIfOff = true)
        {
            if (!TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot))
                return;

            EnsureTrackedAircraft(aircraft, pilot);
            UpdateMeasurements(aircraft, pilot, 0.02f);
            TargetHeadingDeg = NormalizeHeading(Mathf.Round(CurrentHeadingDeg));
            if (engageIfOff && !HeadingHoldEnabled)
            {
                if (!CanEngageAirborne(aircraft, out string denyReason))
                {
                    PostCockpitReport($"Heading Hold unavailable ({denyReason})");
                    return;
                }
                LevelEnabled = false;
                HeadingHoldEnabled = true;
                CwsRollActive = false;
                OnEngagedCommon();
            }
            PostCockpitReport($"Target HDG: <b>{TargetHeadingDeg:F0}°</b>");
        }

        /// <summary>
        /// Called from Harmony Postfix on PilotPlayerState.PlayerAxisControls() (every FixedUpdate),
        /// immediately BEFORE pilot.aircraft.FilterInputs().
        /// Strictly client-side: only modifies local ControlInputs within valid [-1..1] / [0..1] bounds.
        /// </summary>
        public void ApplyFlightControl(PilotPlayerState playerState, Pilot pilot)
        {
            if (playerState == null || pilot == null || pilot.aircraft == null)
                return;

            Aircraft aircraft = pilot.aircraft;
            if (!aircraft.LocalSim || aircraft.remoteSim || !GameManager.IsLocalAircraft(aircraft))
                return;

            EnsureTrackedAircraft(aircraft, pilot);
            _trackedPlayerState = playerState;

            float dt = Time.fixedDeltaTime;
            if (dt <= 0.0001f)
                dt = 0.02f;

            UpdateMeasurements(aircraft, pilot, dt);

            if (!AnyModeActive)
                return;

            // Safety disengages
            if (aircraft.disabled || pilot.dead || pilot.ejected || (aircraft.cockpit != null && aircraft.cockpit.IsDetached()))
            {
                ResetAll(silent: true);
                return;
            }

            float pilotStrength = 1f;
            try
            {
                pilotStrength = PilotStrengthRef(playerState);
            }
            catch { }

            if (pilotStrength < 0.2f)
            {
                ResetAll(silent: false, reason: "G-LOC");
                return;
            }

            if (aircraft.IsLanded() || (aircraft.radarAlt < 1.2f && CurrentSpeed < 18f))
            {
                ResetAll(silent: false, reason: "Touchdown");
                return;
            }

            if (_config.DisengageOnNativeAutoHover.Value && aircraft.IsAutoHoverEnabled())
            {
                ResetAll(silent: false, reason: "Auto-Hover Active");
                return;
            }

            ControlInputs inputs = aircraft.GetInputs();
            if (inputs == null)
                return;

            // Read raw player stick inputs before autopilot modifies them
            float rawPitch = inputs.pitch;
            float rawRoll = inputs.roll;
            bool inGrace = Time.unscaledTime < _stickOverrideGraceUntil;
            // When the F8 panel is open and virtual joystick is enabled, moving the mouse to click panel buttons
            // should not accidentally trip stick override or yank the plane.
            bool suppressVirtualJoyOverride = IsUiPanelOpen && PlayerSettings.virtualJoystickEnabled;
            float deadzone = Mathf.Clamp(_config.StickDeadzone.Value, 0.05f, 0.6f);
            bool pitchDeflected = !inGrace && !suppressVirtualJoyOverride && Mathf.Abs(rawPitch) > deadzone;
            bool rollDeflected = !inGrace && !suppressVirtualJoyOverride && Mathf.Abs(rawRoll) > deadzone;

            // Determine which axes we currently control
            bool pitchControlledByAp = (!IsCollectiveMode && (AltHoldEnabled || LevelEnabled))
                                       || (IsCollectiveMode && LevelEnabled);
            bool rollControlledByAp = LevelEnabled || HeadingHoldEnabled;

            StickOverrideBehavior overrideMode = _config.StickOverrideMode.Value;

            // Handle manual pitch override
            if (pitchControlledByAp && overrideMode != StickOverrideBehavior.Ignore)
            {
                if (pitchDeflected)
                {
                    if (overrideMode == StickOverrideBehavior.Disengage)
                    {
                        if (!IsCollectiveMode && AltHoldEnabled)
                        {
                            AltHoldEnabled = false;
                            _pitchIntegral = 0f;
                            StallGuardActive = false;
                            TerrainFloorActive = false;
                            PostCockpitReport("Altitude Hold <b>OFF</b> (Manual Pitch)");
                        }
                        else if (LevelEnabled)
                        {
                            LevelEnabled = false;
                            _pitchIntegral = 0f;
                            PostCockpitReport("Auto-Level <b>OFF</b> (Manual Pitch)");
                        }
                        pitchControlledByAp = (!IsCollectiveMode && (AltHoldEnabled || LevelEnabled))
                                              || (IsCollectiveMode && LevelEnabled);
                    }
                    else if (overrideMode == StickOverrideBehavior.CwsRecapture)
                    {
                        CwsPitchActive = true;
                        _pitchIntegral = 0f;
                    }
                }
                else if (CwsPitchActive)
                {
                    CwsPitchActive = false;
                    if (AltHoldEnabled && !IsCollectiveMode)
                    {
                        TargetAltitudeMeters = CaptureCurrentAltitude(aircraft);
                        PostCockpitReport($"CWS Captured: <b>{FormatAltitude(TargetAltitudeMeters)} {AltReference}</b>");
                    }
                }
            }
            else
            {
                CwsPitchActive = false;
            }

            // Handle manual roll override
            if (rollControlledByAp && overrideMode != StickOverrideBehavior.Ignore)
            {
                if (rollDeflected)
                {
                    if (overrideMode == StickOverrideBehavior.Disengage)
                    {
                        if (HeadingHoldEnabled)
                        {
                            HeadingHoldEnabled = false;
                            PostCockpitReport("Heading Hold <b>OFF</b> (Manual Roll)");
                        }
                        if (LevelEnabled)
                        {
                            LevelEnabled = false;
                            PostCockpitReport("Wings Level <b>OFF</b> (Manual Roll)");
                        }
                        rollControlledByAp = false;
                    }
                    else if (overrideMode == StickOverrideBehavior.CwsRecapture)
                    {
                        CwsRollActive = true;
                    }
                }
                else if (CwsRollActive)
                {
                    CwsRollActive = false;
                    if (HeadingHoldEnabled)
                    {
                        TargetHeadingDeg = NormalizeHeading(Mathf.Round(CurrentHeadingDeg));
                        PostCockpitReport($"CWS Captured HDG: <b>{TargetHeadingDeg:F0}°</b>");
                    }
                }
            }
            else
            {
                CwsRollActive = false;
            }

            if (!AnyModeActive)
                return;

            // Dispatch to Fixed-Wing or Collective (Helo/VTOL Hover) controller
            if (IsCollectiveMode)
            {
                ApplyCollectiveControl(aircraft, inputs, dt,
                    controlPitch: pitchControlledByAp && !CwsPitchActive,
                    controlRoll: rollControlledByAp && !CwsRollActive);
            }
            else
            {
                ApplyFixedWingControl(aircraft, inputs, dt,
                    controlPitch: pitchControlledByAp && !CwsPitchActive,
                    controlRoll: rollControlledByAp && !CwsRollActive);
            }
        }

        /// <summary>
        /// Called from Harmony Postfix on PilotPlayerState.PlayerThrottleAxis1Controls() (runs in Update).
        /// Keeps helicopter/VTOL collective smooth between FixedUpdate ticks and detects intentional manual collective override.
        /// </summary>
        public void ApplyThrottleOverlay(PilotPlayerState playerState, Pilot pilot)
        {
            if (!IsCollectiveAltActive || playerState == null || pilot == null || pilot.aircraft == null)
                return;

            Aircraft aircraft = pilot.aircraft;
            if (!aircraft.LocalSim || aircraft.remoteSim || !GameManager.IsLocalAircraft(aircraft))
                return;

            ControlInputs inputs = aircraft.GetInputs();
            if (inputs == null)
                return;

            float playerThrottle = inputs.throttle;
            if (_lastObservedPlayerThrottle < 0f)
            {
                _lastObservedPlayerThrottle = playerThrottle;
            }
            else if (Time.unscaledTime > _lastThrottleEngageTime + 0.35f)
            {
                float delta = Mathf.Abs(playerThrottle - _lastObservedPlayerThrottle);
                if (delta > 0.10f)
                {
                    _lastObservedPlayerThrottle = playerThrottle;
                    if (_config.StickOverrideMode.Value == StickOverrideBehavior.Disengage)
                    {
                        AltHoldEnabled = false;
                        TerrainFloorActive = false;
                        PostCockpitReport("Altitude Hold <b>OFF</b> (Manual Collective)");
                        return;
                    }
                }
            }

            inputs.throttle = _lastCollectiveOutput;
        }

        public void OnLeavePlayerState(PilotPlayerState playerState)
        {
            if (_trackedPlayerState == playerState)
            {
                _trackedPlayerState = null;
            }
            ResetAll(silent: true);
        }

        // --------------------------------------------------------------------
        // Fixed-Wing Flight Control Law
        // --------------------------------------------------------------------
        private void ApplyFixedWingControl(Aircraft aircraft, ControlInputs inputs, float dt, bool controlPitch, bool controlRoll)
        {
            Transform xform = GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;
            Vector3 localAngVel = xform.InverseTransformDirection(rb.angularVelocity);

            // Verified Nuclear Option sign conventions:
            //   localAngVel.x > 0 => pitching NOSE DOWN; inputs.pitch < 0 => command NOSE UP
            //   localAngVel.z > 0 => rolling LEFT;       inputs.roll  > 0 => command ROLL RIGHT
            float pitchRateUpDeg = -localAngVel.x * Mathf.Rad2Deg;
            float rollRateRightDeg = -localAngVel.z * Mathf.Rad2Deg;

            AircraftParameters parms = aircraft.GetAircraftParameters();
            float landingSpeed = parms != null && parms.landingSpeed > 10f ? parms.landingSpeed : 45f;
            float gLimit = parms != null && parms.aircraftGLimit > 1f ? parms.aircraftGLimit : 9f;

            // Check if aircraft is nearly vertical (avoid gimbal singularity on bank)
            bool extremePitch = Mathf.Abs(xform.forward.y) > 0.92f;

            // --- 1. Roll Channel (LVL / HDG) ---
            if (controlRoll)
            {
                float targetBank = 0f;
                if (HeadingHoldEnabled)
                {
                    float hdgErr = Mathf.DeltaAngle(CurrentHeadingDeg, TargetHeadingDeg);
                    float maxBank = Mathf.Clamp(_config.MaxBankAngleDeg.Value, 10f, 60f);
                    // Reduce bank gently at low speed
                    float speedBankScale = Mathf.Clamp01((CurrentSpeed - landingSpeed * 0.8f) / 40f);
                    float effectiveMaxBank = Mathf.Lerp(15f, maxBank, speedBankScale);
                    targetBank = Mathf.Clamp(hdgErr * 1.4f, -effectiveMaxBank, effectiveMaxBank);
                }

                CommandedBankDeg = targetBank;
                float maxRollOut = Mathf.Clamp(_config.MaxRollOutput.Value, 0.2f, 1.0f);
                float rollGain = Mathf.Clamp(_config.RollGainScale.Value, 0.3f, 2.5f);

                float rollCmd;
                if (extremePitch)
                {
                    // Just damp roll rate while pitch recovers
                    rollCmd = -rollRateRightDeg * 0.004f * rollGain;
                }
                else
                {
                    float bankErr = targetBank - CurrentBankDeg;
                    // FlyByWire commands ~250-350 deg/s at full stick, so 0.011/deg gives crisp, smooth leveling
                    rollCmd = (bankErr * 0.011f - rollRateRightDeg * 0.0018f) * rollGain;
                }

                rollCmd = Mathf.Clamp(rollCmd, -maxRollOut, maxRollOut);
                inputs.roll = rollCmd;
                LastRollCmd = rollCmd;
            }
            else
            {
                CommandedBankDeg = CurrentBankDeg;
                LastRollCmd = 0f;
            }

            // --- 2. Pitch Channel (ALT Hold or Level Flight Path) ---
            StallGuardActive = false;
            TerrainFloorActive = false;

            if (controlPitch)
            {
                float maxClimb = Mathf.Clamp(_config.MaxClimbAngleDeg.Value, 5f, 45f);
                float maxDive = Mathf.Clamp(_config.MaxDiveAngleDeg.Value, 5f, 45f);
                float targetFpaDeg = 0f;

                if (AltHoldEnabled)
                {
                    float altError = ComputeAltitudeErrorMeters();
                    float maxClimbVs = Mathf.Max(CurrentSpeed * Mathf.Sin(maxClimb * Mathf.Deg2Rad), 5f);
                    float maxDiveVs = Mathf.Max(CurrentSpeed * Mathf.Sin(maxDive * Mathf.Deg2Rad), 5f);

                    // Critically damped proportional altitude -> vertical speed schedule (~0.32 s^-1)
                    float targetVs = Mathf.Clamp(altError * 0.32f, -maxDiveVs, maxClimbVs);
                    targetFpaDeg = Mathf.Asin(Mathf.Clamp(targetVs / Mathf.Max(CurrentSpeed, 25f), -0.75f, 0.75f)) * Mathf.Rad2Deg;
                    targetFpaDeg = Mathf.Clamp(targetFpaDeg, -maxDive, maxClimb);
                }
                else
                {
                    // Level mode without ALT: hold 0° flight path (level horizon)
                    targetFpaDeg = 0f;
                }

                // Terrain Floor Protection
                float minSafeAgl = Mathf.Clamp(_config.MinSafeAglPlane.Value, 5f, 200f);
                if (CurrentAglMeters < minSafeAgl)
                {
                    float recoveryClimb = Mathf.Clamp((minSafeAgl - CurrentAglMeters) * 0.55f, 0f, Mathf.Min(maxClimb, 15f));
                    if (targetFpaDeg < recoveryClimb)
                    {
                        targetFpaDeg = recoveryClimb;
                        TerrainFloorActive = true;
                    }
                }

                // Stall / Low-Airspeed Guard
                float stallCautionSpeed = landingSpeed * 1.35f;
                float stallHardSpeed = landingSpeed * 0.95f;
                if (CurrentSpeed < stallCautionSpeed)
                {
                    float margin = Mathf.InverseLerp(stallHardSpeed, stallCautionSpeed, CurrentSpeed);
                    float maxSafeClimb = Mathf.Lerp(-4f, maxClimb, margin);
                    if (targetFpaDeg > maxSafeClimb)
                    {
                        targetFpaDeg = maxSafeClimb;
                        StallGuardActive = true;
                    }
                }

                CommandedFpaDeg = targetFpaDeg;

                // Inverted / Knife-edge guard: never pull into the ground when rolled > 75°
                float absBank = Mathf.Abs(CurrentBankDeg);
                float maxPitchOut = Mathf.Clamp(_config.MaxPitchOutput.Value, 0.2f, 1.0f);
                float pitchGain = Mathf.Clamp(_config.PitchGainScale.Value, 0.3f, 2.5f);
                // Normalize slightly across agile 9G fighters vs heavier 4-6G bombers
                float gScale = Mathf.Clamp(7.5f / Mathf.Max(gLimit, 3f), 0.75f, 1.5f);

                float pitchInputCmd;
                if (absBank > 75f)
                {
                    // Wait for wings to roll upright; only damp pitch rate
                    _pitchIntegral *= Mathf.Max(0f, 1f - dt * 2f);
                    float dampUp = -pitchRateUpDeg * 0.008f;
                    pitchInputCmd = Mathf.Clamp(-dampUp, -0.25f, 0.25f);
                }
                else
                {
                    float fpaError = targetFpaDeg - CurrentFpaDeg;

                    // Anti-windup integral: only accumulate when bank is moderate & not stall-limited
                    if (absBank < 35f && !StallGuardActive && Mathf.Abs(fpaError) < 12f)
                    {
                        _pitchIntegral = Mathf.Clamp(_pitchIntegral + fpaError * dt, -10f, 10f);
                    }
                    else
                    {
                        _pitchIntegral *= Mathf.Max(0f, 1f - dt * 0.5f);
                    }

                    // Gentle bank lift compensation so altitude holds flat through 25-60° turns
                    float bankCos = Mathf.Clamp(Mathf.Cos(absBank * Mathf.Deg2Rad), 0.35f, 1f);
                    float bankComp = 1f / Mathf.Lerp(1f, bankCos, 0.65f);

                    float desiredPitchUp = (fpaError * 0.032f + _pitchIntegral * 0.008f - pitchRateUpDeg * 0.011f)
                                           * pitchGain * gScale * bankComp;

                    // Remember: NEGATIVE inputs.pitch = NOSE UP!
                    pitchInputCmd = Mathf.Clamp(-desiredPitchUp, -maxPitchOut, maxPitchOut);
                }

                inputs.pitch = pitchInputCmd;
                LastPitchCmd = pitchInputCmd;
            }
            else
            {
                CommandedFpaDeg = CurrentFpaDeg;
                LastPitchCmd = 0f;
            }

            LastYawCmd = 0f;
        }

        // --------------------------------------------------------------------
        // Helicopter & VTOL Hover Control Law
        // --------------------------------------------------------------------
        private void ApplyCollectiveControl(Aircraft aircraft, ControlInputs inputs, float dt, bool controlPitch, bool controlRoll)
        {
            Transform xform = GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;
            Vector3 localAngVel = xform.InverseTransformDirection(rb.angularVelocity);

            float pitchRateUpDeg = -localAngVel.x * Mathf.Rad2Deg;
            float rollRateRightDeg = -localAngVel.z * Mathf.Rad2Deg;
            float yawRateRightDeg = localAngVel.y * Mathf.Rad2Deg;
            float horizSpeed = new Vector2(rb.linearVelocity.x, rb.linearVelocity.z).magnitude;

            StallGuardActive = false;
            TerrainFloorActive = false;

            // --- 1. Collective Altitude Hold (throttle) ---
            if (AltHoldEnabled)
            {
                float altError = ComputeAltitudeErrorMeters();
                float minSafeAgl = Mathf.Clamp(_config.MinSafeAglHelo.Value, 2f, 100f);

                float targetVs = Mathf.Clamp(altError * 0.45f, -10f, 12f);
                if (CurrentAglMeters < minSafeAgl)
                {
                    float minClimb = Mathf.Clamp((minSafeAgl - CurrentAglMeters) * 0.6f, 0f, 6f);
                    if (targetVs < minClimb)
                    {
                        targetVs = minClimb;
                        TerrainFloorActive = true;
                    }
                }

                float vsError = targetVs - CurrentVerticalSpeed;
                float verticalAccel = _hasPrevVs ? (CurrentVerticalSpeed - _prevVerticalSpeed) / dt : 0f;
                float colGain = Mathf.Clamp(_config.CollectiveGainScale.Value, 0.3f, 2.5f);

                // Integrator learns exact hover/cruise collective trim for current mass & airspeed
                if (Mathf.Abs(vsError) < 12f)
                {
                    _collectiveTrim = Mathf.Clamp(_collectiveTrim + vsError * 0.045f * colGain * dt, 0.15f, 0.92f);
                }

                float rawCollective = _collectiveTrim
                                      + vsError * 0.065f * colGain
                                      - Mathf.Clamp(verticalAccel, -15f, 15f) * 0.012f * colGain;

                // Protect rotor RPM on helicopters if HeloControlsFilter has a RotorShaft
                if (aircraft.GetControlsFilter() is HeloControlsFilter heloFilter)
                {
                    RotorShaft rotor = heloFilter.GetRotorShaft();
                    if (rotor != null)
                    {
                        float maxRpm = rotor.GetMaxRPM();
                        if (maxRpm > 1f)
                        {
                            float rpmRatio = rotor.GetRPM() / maxRpm;
                            if (rpmRatio < 0.88f)
                            {
                                // Ease off collective slightly so engine recovers RPM
                                rawCollective = Mathf.Min(rawCollective, 0.72f);
                            }
                        }
                    }
                }

                rawCollective = Mathf.Clamp(rawCollective, 0.08f, 1.0f);
                // Rate limit collective so rotor RPM never droops violently
                _lastCollectiveOutput = Mathf.MoveTowards(_lastCollectiveOutput, rawCollective, 1.1f * dt);
                inputs.throttle = _lastCollectiveOutput;
                LastCollectiveCmd = _lastCollectiveOutput;
            }

            // --- 2. Roll & Yaw (LVL / HDG) ---
            float rollGain = Mathf.Clamp(_config.RollGainScale.Value, 0.3f, 2.5f);
            float maxRollOut = Mathf.Clamp(_config.MaxRollOutput.Value, 0.2f, 1.0f);

            if (controlRoll)
            {
                float targetBank = 0f;
                float yawCmd = 0f;

                if (HeadingHoldEnabled)
                {
                    float hdgErr = Mathf.DeltaAngle(CurrentHeadingDeg, TargetHeadingDeg);
                    if (horizSpeed < 25f)
                    {
                        // Low speed / hover: use anti-torque yaw to point nose at heading, keep wings level
                        targetBank = 0f;
                        yawCmd = Mathf.Clamp((hdgErr * 0.020f - yawRateRightDeg * 0.008f) * rollGain, -0.5f, 0.5f);
                        inputs.yaw = yawCmd;
                    }
                    else
                    {
                        // Forward cruise: bank gently to turn onto heading
                        float maxBank = Mathf.Clamp(_config.MaxBankAngleDeg.Value, 10f, 35f);
                        targetBank = Mathf.Clamp(hdgErr * 1.1f, -maxBank, maxBank);
                    }
                }

                CommandedBankDeg = targetBank;
                float bankErr = targetBank - CurrentBankDeg;
                float rollCmd = Mathf.Clamp((bankErr * 0.016f - rollRateRightDeg * 0.004f) * rollGain, -maxRollOut, maxRollOut);
                inputs.roll = rollCmd;
                LastRollCmd = rollCmd;
                LastYawCmd = yawCmd;
            }
            else
            {
                CommandedBankDeg = CurrentBankDeg;
                LastRollCmd = 0f;
                LastYawCmd = 0f;
            }

            // --- 3. Pitch Leveling (LVL on Helo/VTOL) ---
            if (controlPitch)
            {
                float pitchGain = Mathf.Clamp(_config.PitchGainScale.Value, 0.3f, 2.5f);
                float maxPitchOut = Mathf.Clamp(_config.MaxPitchOutput.Value, 0.2f, 0.7f);
                // Level nose pitch to 0°
                float pitchErrUp = 0f - CurrentPitchDeg;
                CommandedFpaDeg = 0f;
                float desiredPitchUp = (pitchErrUp * 0.018f - pitchRateUpDeg * 0.005f) * pitchGain;
                float pitchCmd = Mathf.Clamp(-desiredPitchUp, -maxPitchOut, maxPitchOut);
                inputs.pitch = pitchCmd;
                LastPitchCmd = pitchCmd;
            }
            else
            {
                LastPitchCmd = 0f;
            }
        }

        // --------------------------------------------------------------------
        // Measurements, Terrain Lookahead & Helpers
        // --------------------------------------------------------------------
        private void EnsureTrackedAircraft(Aircraft aircraft, Pilot pilot)
        {
            if (_trackedAircraft != aircraft)
            {
                ResetAll(silent: true);
                _trackedAircraft = aircraft;
                ActiveAircraftName = aircraft != null
                    ? (aircraft.definition != null ? aircraft.definition.unitName : aircraft.unitName)
                    : "";
                IsCollectiveMode = DetermineCollectiveMode(aircraft, pilot, currentlyCollective: false);
            }
        }

        private void UpdateMeasurements(Aircraft aircraft, Pilot pilot, float dt)
        {
            Transform xform = GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;
            Vector3 vel = rb != null ? rb.linearVelocity : Vector3.zero;

            CurrentSpeed = vel.magnitude;
            _prevVerticalSpeed = CurrentVerticalSpeed;
            CurrentVerticalSpeed = vel.y;
            _hasPrevVs = true;

            CurrentMslMeters = aircraft.GlobalPosition().y;
            float spawnOffsetY = aircraft.definition != null ? aircraft.definition.spawnOffset.y : 0f;

            // High-rate instantaneous terrain sample under aircraft (avoids 10Hz stair-stepping of aircraft.radarAlt)
            float instantGroundY = SampleGroundMslAt(xform.position, CurrentMslMeters);
            float instantAgl = Mathf.Max(0f, CurrentMslMeters - instantGroundY - spawnOffsetY);
            // Fall back smoothly to aircraft.radarAlt if needed
            CurrentAglMeters = float.IsFinite(instantAgl) ? instantAgl : aircraft.radarAlt;

            // Compute effective ground Y (with optional forward lookahead in AGL mode)
            float targetGroundY = instantGroundY;
            if (AltReference == AltitudeReferenceMode.AGL && _config.EnableAglLookahead.Value)
            {
                float lookaheadGroundY = SampleForwardTerrainMaxMsl(xform, vel, CurrentMslMeters, IsCollectiveMode);
                if (lookaheadGroundY > targetGroundY)
                {
                    targetGroundY = lookaheadGroundY;
                }
            }

            if (!_hasSmoothedGroundY)
            {
                _smoothedGroundY = targetGroundY;
                _hasSmoothedGroundY = true;
            }
            else
            {
                // Climb quickly for rising terrain, descend smoothly after clearing ridges
                float rate = targetGroundY > _smoothedGroundY ? 4.5f : 0.7f;
                _smoothedGroundY = Mathf.Lerp(_smoothedGroundY, targetGroundY, 1f - Mathf.Exp(-rate * dt));
            }
            EffectiveGroundY = _smoothedGroundY;

            // Attitude angles
            Vector3 forward = xform.forward;
            Vector3 up = xform.up;
            CurrentPitchDeg = Mathf.Asin(Mathf.Clamp(forward.y, -1f, 1f)) * Mathf.Rad2Deg;

            if (Mathf.Abs(forward.y) < 0.95f)
            {
                // Positive CurrentBankDeg = right wing down
                CurrentBankDeg = -TargetCalc.GetAngleOnAxis(up, Vector3.up, -forward);
            }

            float horizSpeed = Mathf.Sqrt(vel.x * vel.x + vel.z * vel.z);
            if (CurrentSpeed > 5f)
            {
                CurrentFpaDeg = Mathf.Atan2(vel.y, Mathf.Max(horizSpeed, 0.01f)) * Mathf.Rad2Deg;
            }
            else
            {
                CurrentFpaDeg = CurrentPitchDeg;
            }

            // Use velocity ground track heading when moving fast, nose heading when slow
            Vector3 hdgVec = horizSpeed > 25f ? new Vector3(vel.x, 0f, vel.z) : new Vector3(forward.x, 0f, forward.z);
            if (hdgVec.sqrMagnitude > 0.001f)
            {
                CurrentHeadingDeg = NormalizeHeading(Mathf.Atan2(hdgVec.x, hdgVec.z) * Mathf.Rad2Deg);
            }

            // Update collective vs fixed-wing mode (with speed hysteresis for tiltwings/VTOLs)
            bool nextCollective = DetermineCollectiveMode(aircraft, pilot, IsCollectiveMode);
            if (nextCollective != IsCollectiveMode)
            {
                IsCollectiveMode = nextCollective;
                _pitchIntegral = 0f;
                if (IsCollectiveMode && AltHoldEnabled)
                {
                    InitCollectiveHold(aircraft);
                }
                else if (!IsCollectiveMode && _trackedPlayerState != null)
                {
                    SyncSimulatedThrottle(_trackedPlayerState, _lastCollectiveOutput);
                }
            }
        }

        private float ComputeAltitudeErrorMeters()
        {
            if (AltReference == AltitudeReferenceMode.MSL)
            {
                return TargetAltitudeMeters - CurrentMslMeters;
            }

            float spawnOffsetY = _trackedAircraft != null && _trackedAircraft.definition != null
                ? _trackedAircraft.definition.spawnOffset.y
                : 0f;
            float desiredMsl = EffectiveGroundY + spawnOffsetY + TargetAltitudeMeters;
            return desiredMsl - CurrentMslMeters;
        }

        private float CaptureCurrentAltitude(Aircraft aircraft)
        {
            float raw = AltReference == AltitudeReferenceMode.MSL ? CurrentMslMeters : CurrentAglMeters;
            return Mathf.Max(raw, GetMinTargetAltitudeMeters());
        }

        private float GetMinTargetAltitudeMeters()
        {
            if (AltReference == AltitudeReferenceMode.AGL)
            {
                return IsCollectiveMode
                    ? Mathf.Clamp(_config.MinSafeAglHelo.Value, 2f, 100f)
                    : Mathf.Clamp(_config.MinSafeAglPlane.Value, 5f, 200f);
            }
            return 10f;
        }

        private bool CanEngageAirborne(Aircraft aircraft, out string reason)
        {
            if (aircraft.IsLanded() || aircraft.radarAlt < 2.5f)
            {
                reason = "Must be airborne";
                return false;
            }
            if (_config.DisengageOnNativeAutoHover.Value && aircraft.IsAutoHoverEnabled())
            {
                reason = "Disable Auto-Hover first";
                return false;
            }
            reason = null;
            return true;
        }

        private void OnEngagedCommon()
        {
            _stickOverrideGraceUntil = Time.unscaledTime + 0.25f;
            if (_config.CenterVirtualJoystickOnEngage.Value && PlayerSettings.virtualJoystickEnabled)
            {
                try
                {
                    FlightHud hud = SceneSingleton<FlightHud>.i;
                    if (hud != null)
                    {
                        hud.SetVirtualJoystick(Vector3.zero);
                    }
                }
                catch { }
            }
        }

        private void InitCollectiveHold(Aircraft aircraft)
        {
            ControlInputs inputs = aircraft.GetInputs();
            float currentThrottle = inputs != null ? Mathf.Clamp(inputs.throttle, 0.25f, 0.85f) : 0.5f;
            _collectiveTrim = currentThrottle;
            _lastCollectiveOutput = currentThrottle;
            _lastObservedPlayerThrottle = currentThrottle;
            _lastThrottleEngageTime = Time.unscaledTime;
        }

        private static bool DetermineCollectiveMode(Aircraft aircraft, Pilot pilot, bool currentlyCollective)
        {
            if (aircraft == null || pilot == null)
                return false;

            if (pilot.pilotType == Pilot.PilotType.Helo || aircraft.GetControlsFilter() is HeloControlsFilter)
                return true;

            AircraftParameters parms = aircraft.GetAircraftParameters();
            bool isTiltOrVtol = pilot.pilotType == Pilot.PilotType.Tiltwing
                                || pilot.pilotType == Pilot.PilotType.VTOL
                                || (parms != null && parms.verticalLanding);

            if (!isTiltOrVtol)
                return false;

            float speed = aircraft.speed;
            // Hysteresis prevents rapid switching around transition speed
            return currentlyCollective ? speed < 55f : speed < 42f;
        }

        private static void SyncSimulatedThrottle(PilotPlayerState playerState, float desiredThrottle)
        {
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

        private static float SampleGroundMslAt(Vector3 localPos, float fallbackMsl)
        {
            float seaY = Datum.LocalSeaY;
            Vector3 start = new Vector3(localPos.x, Mathf.Max(localPos.y + 50f, seaY + 200f), localPos.z);
            Vector3 end = new Vector3(localPos.x, seaY - 50f, localPos.z);

            if (Physics.Linecast(start, end, out RaycastHit hit, PhysicsLayers.RadarAltSources.value))
            {
                float hitMsl = hit.point.y - seaY;
                return Mathf.Max(hitMsl, 0f);
            }
            return 0f;
        }

        private static readonly float[] HeloLookaheadTimes = { 1.5f, 3.0f };
        private static readonly float[] PlaneLookaheadTimes = { 2.0f, 4.0f, 6.5f };

        private static float SampleForwardTerrainMaxMsl(Transform xform, Vector3 vel, float currentMsl, bool isCollective)
        {
            Vector3 horizDir = new Vector3(vel.x, 0f, vel.z);
            float horizSpeed = horizDir.magnitude;
            if (horizSpeed < 5f)
            {
                horizDir = new Vector3(xform.forward.x, 0f, xform.forward.z);
            }
            if (horizDir.sqrMagnitude < 0.001f)
                return 0f;

            horizDir.Normalize();
            float seaY = Datum.LocalSeaY;
            float maxGroundMsl = 0f;

            float minDist = isCollective ? 35f : 120f;
            float maxDist = isCollective ? 350f : 2200f;
            float[] times = isCollective ? HeloLookaheadTimes : PlaneLookaheadTimes;

            for (int i = 0; i < times.Length; i++)
            {
                float dist = Mathf.Clamp(Mathf.Max(horizSpeed, 25f) * times[i], minDist, maxDist);
                Vector3 samplePos = xform.position + horizDir * dist;
                Vector3 start = new Vector3(samplePos.x, Mathf.Max(xform.position.y, seaY) + 4500f, samplePos.z);
                Vector3 end = new Vector3(samplePos.x, seaY - 50f, samplePos.z);

                if (Physics.Linecast(start, end, out RaycastHit hit, PhysicsLayers.RadarAltSources.value))
                {
                    float hitMsl = Mathf.Max(hit.point.y - seaY, 0f);
                    if (hitMsl > maxGroundMsl)
                    {
                        maxGroundMsl = hitMsl;
                    }
                }
            }

            return maxGroundMsl;
        }

        private static Transform GetControlTransform(Aircraft aircraft)
        {
            if (aircraft.cockpit != null && aircraft.cockpit.xform != null)
                return aircraft.cockpit.xform;
            return aircraft.transform;
        }

        private static float NormalizeHeading(float deg)
        {
            deg %= 360f;
            if (deg < 0f) deg += 360f;
            return deg;
        }

        public static string FormatAltitude(float meters)
        {
            try
            {
                return UnitConverter.AltitudeReading(meters);
            }
            catch
            {
                return $"{meters:F0}m";
            }
        }

        public static string FormatClimbRate(float mps)
        {
            try
            {
                return UnitConverter.ClimbRateReading(mps);
            }
            catch
            {
                return $"{mps:+0.0;-0.0;0.0}m/s";
            }
        }

        private void PostCockpitReport(string message)
        {
            if (!_config.PostActionReportMessages.Value)
                return;

            try
            {
                AircraftActionsReport report = SceneSingleton<AircraftActionsReport>.i;
                if (report != null)
                {
                    report.ReportText(message, 3.5f);
                }
            }
            catch { }
        }
    }
}
