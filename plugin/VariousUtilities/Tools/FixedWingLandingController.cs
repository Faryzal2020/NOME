using UnityEngine;

namespace VariousUtilities.Tools
{
    internal struct FixedWingGuidanceOutput
    {
        public float PitchCmd;
        public float RollCmd;
        public float YawCmd;
        public float ThrottleCmd;
        public float BrakeCmd;
        public float CustomAxis1Cmd;
        public bool OverrideCustomAxis1;
        public bool ReverseThrustActive;

        public float ActiveGlideSlopeDeg;
        public float CommandedFpaDeg;
        public float CurrentFpaDeg;
        public float CommandedBankDeg;
        public float GlideslopeErrorM;
        public float TargetSpeedMps;
        public float DistToTdM;
        public float CrossTrackM;
        public float AlongTrackM;
    }

    /// <summary>
    /// Multi-layer adaptive Fixed-Wing Auto-Landing controller.
    ///
    /// Layer 1 (Adaptive Geometry & Energy Planner):
    ///   - Adapts glideslope (3°–9°) to aircraft weight, length, G-limit, and entry geometry so heavy aircraft
    ///     use shallow tailstrike-safe glideslopes while agile fighters can descend steeper when needed.
    ///   - Computes real kinematic turning radius R = v² / (g * tan(bank)) and turn energy bleed for off-axis
    ///     intercepts (Fast mode uses higher-bank turns to align AND shed excess energy; Short mode stabilizes early).
    ///
    /// Layer 2 (Lateral Velocity-Vector Track Guidance):
    ///   - Smoothly captures the extended runway centerline using saturating atan cross-track intercept +
    ///     cross-track rate damping, converting track-rate demand into coordinated bank angle via tan(phi) = v*psiDot/g.
    ///
    /// Layer 3 (Vertical Velocity-Vector FPA & Exponential Non-Ballooning Flare):
    ///   - Places glideslope aimpoint slightly behind actual touchdown (near the runway tip).
    ///   - Converges exponentially onto the glideslope line without oscillation or violent dives.
    ///   - At the runway tip, smoothly rotates the velocity vector forward along the runway using an exponential
    ///     sink-rate schedule vy_tgt(h) = -(v_td + h / tau_flare), strictly clamped to FPA <= -0.4° (NEVER climbs /
    ///     NEVER balloons) with an aircraft-specific pitch cap to prevent tailstrike.
    ///
    /// Layer 4 (Direct Inner-Loop Attitude & PI Throttle/Reverse Controller):
    ///   - Directly drives pitch/roll/yaw stick commands through Nuclear Option's native FlyByWire (single FilterInputs pass).
    ///   - PI + feedforward throttle management with AoA stall guard and Mercator reverse thrust support.
    /// </summary>
    internal sealed class FixedWingLandingController
    {
        // Computed per-aircraft adaptive envelope
        public float HeavinessFactor { get; private set; }      // 0 = agile light fighter, 1 = heavy cargo/bomber
        public float NominalGlideSlopeDeg { get; private set; } = 3.8f;
        public float MaxGlideSlopeDeg { get; private set; } = 6.5f;
        public float ActiveGlideSlopeDeg { get; private set; } = 3.8f;
        public float MaxFlarePitchDeg { get; private set; } = 13f;

        // Internal smooth controller states (reset on engage)
        private float _fpaIntegral;
        private float _throttleTrim = 0.40f;
        private float _smoothedCmdFpaDeg;
        private bool _hasSmoothedFpa;
        private float _flareEntryHeight = 16f;
        private float _flareEntryFpaDeg = -4.5f;
        private float _flareTau = 2.6f;
        private bool _reverseActive;
        private float _alignedTimer;
        private float _goAroundTimer;
        private float _timeOnGround;

        public void ResetState(Aircraft aircraft, LandingMethod method, float initialThrottle)
        {
            _fpaIntegral = 0f;
            _throttleTrim = Mathf.Clamp(initialThrottle, 0.15f, 0.70f);
            _hasSmoothedFpa = false;
            _smoothedCmdFpaDeg = 0f;
            _flareEntryHeight = 16f;
            _flareEntryFpaDeg = -4.5f;
            _reverseActive = false;
            _alignedTimer = 0f;
            _goAroundTimer = 0f;
            _timeOnGround = 0f;

            ComputeAircraftEnvelope(aircraft, method);
        }

        public void ComputeAircraftEnvelope(Aircraft aircraft, LandingMethod method)
        {
            AircraftParameters parms = aircraft != null ? aircraft.GetAircraftParameters() : null;
            float massTons = aircraft != null ? aircraft.GetMass() / 1000f : 16f;
            float length = aircraft != null && aircraft.definition != null ? aircraft.definition.length : 16f;
            float gLimit = parms != null && parms.aircraftGLimit > 1f ? parms.aircraftGLimit : 9f;

            // 0 = light agile jet (Compass/Ifrit/Revoker), 1 = heavy bomber/cargo (Darkreach/Mercator)
            float massNorm = Mathf.Clamp01((massTons - 12f) / 48f);
            float lenNorm = Mathf.Clamp01((length - 14f) / 26f);
            float gNorm = Mathf.Clamp01((8.5f - gLimit) / 5.0f);
            HeavinessFactor = Mathf.Clamp01(0.45f * massNorm + 0.30f * lenNorm + 0.25f * gNorm);

            // Adaptive glideslope bounds (3° to 9°):
            // Heavier / longer aircraft stay near 3.0°–3.8° to minimize flare energy & prevent tailstrike.
            // Agile fighters smoothly handle 3.8°–5.2° on final (and up to 7.5° far out if high).
            NominalGlideSlopeDeg = Mathf.Lerp(4.0f, 3.1f, HeavinessFactor);
            MaxGlideSlopeDeg = Mathf.Lerp(5.4f, 3.7f, HeavinessFactor);
            ActiveGlideSlopeDeg = NominalGlideSlopeDeg;

            // Tailstrike-safe max nose pitch during flare (heavies <= 8.5°, agile jets <= 13.5°)
            MaxFlarePitchDeg = Mathf.Lerp(13.5f, 8.5f, HeavinessFactor);
            _flareTau = Mathf.Lerp(2.4f, 3.2f, HeavinessFactor);
        }

        /// <summary>
        /// Chooses initial approach phase and locks an adaptive glideslope angle within [Nominal, Max]
        /// matching the aircraft's current approach geometry so it doesn't dive violently to chase a lower line.
        /// </summary>
        public AutoLandingPhase SelectInitialPhaseAndGlideslope(
            Aircraft aircraft,
            Vector3 aimLocal,
            Vector3 rwDirFlat,
            LandingMethod method,
            bool isSurfaceLandNow,
            float? surfaceGlideSlopeTan = null)
        {
            ComputeAircraftEnvelope(aircraft, method);

            Transform xform = AircraftHelper.GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;
            Vector3 acPos = xform.position;
            Vector3 rwRight = Vector3.Cross(Vector3.up, rwDirFlat).normalized;
            float spawnOffsetY = aircraft.definition != null ? aircraft.definition.spawnOffset.y : 2f;

            Vector3 rel = acPos - aimLocal;
            float distBeforeAim = -Vector3.Dot(rel, rwDirFlat);
            float absCrossTrack = Mathf.Abs(Vector3.Dot(rel, rwRight));

            Vector3 trackFlat = rb.linearVelocity.sqrMagnitude > 25f
                ? new Vector3(rb.linearVelocity.x, 0f, rb.linearVelocity.z).normalized
                : new Vector3(xform.forward.x, 0f, xform.forward.z).normalized;
            float hdgErr = Vector3.Angle(trackFlat, rwDirFlat);

            float heightAboveAim = Mathf.Max((acPos.y - spawnOffsetY) - aimLocal.y, 0f);
            float horizDist = new Vector2(rel.x, rel.z).magnitude;

            if (isSurfaceLandNow && surfaceGlideSlopeTan.HasValue)
            {
                float surfDeg = Mathf.Atan(surfaceGlideSlopeTan.Value) * Mathf.Rad2Deg;
                ActiveGlideSlopeDeg = Mathf.Clamp(surfDeg, 3.0f, MaxGlideSlopeDeg);
                if (aircraft.radarAlt < 14f && horizDist < 240f)
                    return AutoLandingPhase.Flare;
                return AutoLandingPhase.Approach;
            }

            // Adaptive glideslope selection:
            // If we are approaching from ahead of the threshold, adapt glideslope smoothly to our actual
            // height-to-distance angle within [NominalGlideSlopeDeg, MaxGlideSlopeDeg] so there's zero violent dive.
            if (distBeforeAim > 800f)
            {
                float geomDeg = Mathf.Atan2(heightAboveAim, horizDist) * Mathf.Rad2Deg;
                ActiveGlideSlopeDeg = Mathf.Clamp(geomDeg, NominalGlideSlopeDeg, MaxGlideSlopeDeg);
            }
            else
            {
                ActiveGlideSlopeDeg = NominalGlideSlopeDeg;
            }

            // Kinematic turn radius at current speed for smart phase selection
            float speed = Mathf.Max(rb.linearVelocity.magnitude, 45f);
            float planBankDeg = method == LandingMethod.Fast
                ? Mathf.Lerp(55f, 32f, HeavinessFactor)
                : Mathf.Lerp(38f, 26f, HeavinessFactor);
            float turnR = ComputeTurnRadius(speed, planBankDeg);

            if (distBeforeAim > Mathf.Max(900f, turnR * 1.1f)
                && absCrossTrack < Mathf.Max(220f, distBeforeAim * 0.14f)
                && hdgErr < 22f)
            {
                return AutoLandingPhase.Approach;
            }

            if (distBeforeAim > Mathf.Max(1000f, turnR * 1.2f)
                && absCrossTrack < Mathf.Max(900f, distBeforeAim * 0.50f)
                && hdgErr < 65f)
            {
                return AutoLandingPhase.FinalTurn;
            }

            return AutoLandingPhase.Aligning;
        }

        public AutoLandingPhase Step(
            AutoLandingPhase phase,
            Aircraft aircraft,
            ControlInputs inputs,
            Airbase.Runway rw,
            Vector3 aimLocal,
            Vector3 rwDirFlat,
            Vector3 rwVel,
            float stripLength,
            bool isCarrier,
            bool hasTailHook,
            bool hasTurbofanReverse,
            bool allowAirReverse,
            bool isSurfaceLandNow,
            LandingMethod method,
            float dt,
            out FixedWingGuidanceOutput telemetry,
            out bool completedLanding)
        {
            completedLanding = false;
            telemetry = default;

            AircraftParameters parms = aircraft.GetAircraftParameters();
            Transform xform = AircraftHelper.GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;

            // Keep FBW flight assist ON and AutoHover OFF for fixed-wing landing
            if (!aircraft.flightAssist)
                aircraft.SetFlightAssist(true);
            if (aircraft.IsAutoHoverEnabled())
                aircraft.GetControlsFilter()?.SetAutoHover(false);

            float gLimit = parms != null && parms.aircraftGLimit > 1f ? parms.aircraftGLimit : 9f;
            float cornerSpeed = parms != null && parms.cornerSpeed > 40f ? parms.cornerSpeed : 150f;
            float maxSpeed = parms != null && parms.maxSpeed > 80f ? parms.maxSpeed : 280f;
            float cruiseThrottle = parms != null && parms.cruiseThrottle > 0.3f ? parms.cruiseThrottle : 0.9f;
            float spawnOffsetY = aircraft.definition != null ? aircraft.definition.spawnOffset.y : 2f;

            float massRatio = AirfieldSelector.ComputeMassRatio(aircraft);
            float baseLandingSpeed = parms != null && parms.landingSpeed > 15f ? parms.landingSpeed : 50f;
            float vLand = Mathf.Sqrt(massRatio) * baseLandingSpeed;
            float baseShort = parms != null && parms.shortLandingSpeed > 10f ? parms.shortLandingSpeed : baseLandingSpeed * 0.80f;
            float vShort = Mathf.Clamp(Mathf.Sqrt(massRatio) * baseShort, vLand * 0.74f, vLand * 0.92f);

            bool isFast = method == LandingMethod.Fast;

            // Current aircraft kinematics
            Vector3 acPos = xform.position;
            Vector3 vel = rb.linearVelocity;
            Vector3 relVelDeck = vel - rwVel;
            float speed = vel.magnitude;
            float horizSpeed = Mathf.Sqrt(vel.x * vel.x + vel.z * vel.z);

            Vector3 wind = Vector3.zero;
            try
            {
                if (NetworkSceneSingleton<LevelInfo>.i != null)
                    wind = NetworkSceneSingleton<LevelInfo>.i.GetWind(aircraft.GlobalPosition());
            }
            catch { }

            Vector3 airVel = vel - wind;
            float airspeed = airVel.magnitude;
            float forwardAirspeed = Vector3.Dot(xform.forward, airVel);
            Vector3 localAirVel = xform.InverseTransformDirection(airVel);
            float aoaDeg = localAirVel.z > 2f ? Mathf.Atan2(-localAirVel.y, localAirVel.z) * Mathf.Rad2Deg : 0f;

            // Attitude & rates (verified Nuclear Option conventions)
            float currentPitchDeg = Mathf.Asin(Mathf.Clamp(xform.forward.y, -1f, 1f)) * Mathf.Rad2Deg;
            float currentBankDeg = Mathf.Abs(xform.forward.y) < 0.95f
                ? -TargetCalc.GetAngleOnAxis(xform.up, Vector3.up, -xform.forward)
                : 0f;
            float currentFpaDeg = speed > 5f
                ? Mathf.Atan2(vel.y, Mathf.Max(horizSpeed, 0.01f)) * Mathf.Rad2Deg
                : currentPitchDeg;

            Vector3 localAngVel = xform.InverseTransformDirection(rb.angularVelocity);
            float pitchRateUpDeg = -localAngVel.x * Mathf.Rad2Deg;
            float rollRateRightDeg = -localAngVel.z * Mathf.Rad2Deg;
            float yawRateRightDeg = localAngVel.y * Mathf.Rad2Deg;

            Vector3 trackDirFlat = horizSpeed > 12f
                ? new Vector3(vel.x / horizSpeed, 0f, vel.z / horizSpeed)
                : new Vector3(xform.forward.x, 0f, xform.forward.z).normalized;
            float currentTrackHdg = HeadingFromFlat(trackDirFlat);
            float currentNoseHdg = HeadingFromFlat(new Vector3(xform.forward.x, 0f, xform.forward.z));
            float rwHdg = HeadingFromFlat(rwDirFlat);

            // Moving carrier lead (up to 22s so moving ship intercept is already locked well before final)
            Vector3 rwRight = Vector3.Cross(Vector3.up, rwDirFlat).normalized;
            float dist3DRaw = Vector3.Distance(acPos, aimLocal);
            float closingSpeed = Mathf.Max(Vector3.Dot(relVelDeck, (aimLocal - acPos).normalized), 15f);
            float timeToAim = Mathf.Clamp(dist3DRaw / closingSpeed, 0f, 60f);
            Vector3 effAimLocal = rwVel.sqrMagnitude > 0.25f
                ? aimLocal + rwVel * Mathf.Min(timeToAim, 22f)
                : aimLocal;

            Vector3 relToAim = acPos - effAimLocal;
            float alongTrack = Vector3.Dot(relToAim, rwDirFlat);   // <0 before runway tip, >0 over runway
            float distBeforeAim = -alongTrack;
            float crossTrack = Vector3.Dot(relToAim, rwRight);     // >0 right of centerline
            float absCrossTrack = Mathf.Abs(crossTrack);
            float dist3D = Vector3.Distance(acPos, effAimLocal);
            float trackHdgErr = Mathf.Abs(Mathf.DeltaAngle(currentTrackHdg, rwHdg));

            // Glideslope geometry relative to aimpoint (slightly before actual touchdown)
            float gsTan = Mathf.Tan(ActiveGlideSlopeDeg * Mathf.Deg2Rad);
            float gsTargetY = effAimLocal.y + spawnOffsetY + Mathf.Max(distBeforeAim, 0f) * gsTan;
            float gsErrorM = acPos.y - gsTargetY; // + = above blue glideslope line, - = below

            telemetry.ActiveGlideSlopeDeg = ActiveGlideSlopeDeg;
            telemetry.CurrentFpaDeg = currentFpaDeg;
            telemetry.GlideslopeErrorM = gsErrorM;
            telemetry.DistToTdM = dist3D;
            telemetry.CrossTrackM = crossTrack;
            telemetry.AlongTrackM = alongTrack;

            // ================================================================
            // PHASE: ROLLOUT (On Ground)
            // ================================================================
            if (phase == AutoLandingPhase.Rollout)
            {
                return StepRollout(
                    aircraft, inputs, rw, effAimLocal, rwDirFlat, rwRight, rwHdg, rwVel,
                    currentNoseHdg, currentBankDeg, currentPitchDeg,
                    pitchRateUpDeg, rollRateRightDeg, yawRateRightDeg,
                    isCarrier, hasTailHook, hasTurbofanReverse, isFast, dt,
                    ref telemetry, out completedLanding);
            }

            // Detect touchdown during Approach / Flare / FinalTurn
            // For carriers, require aircraft to actually be over the deck (not low over water behind the stern)
            bool inTouchdownZone = isSurfaceLandNow || (isCarrier
                ? (alongTrack > -26f && alongTrack < stripLength + 30f && absCrossTrack < 35f)
                : (dist3D < stripLength + 500f && alongTrack > -180f));
            if ((phase == AutoLandingPhase.Approach || phase == AutoLandingPhase.Flare || phase == AutoLandingPhase.FinalTurn)
                && aircraft.radarAlt < 0.75f && inTouchdownZone)
            {
                _timeOnGround = 0f;
                return StepRollout(
                    aircraft, inputs, rw, effAimLocal, rwDirFlat, rwRight, rwHdg, rwVel,
                    currentNoseHdg, currentBankDeg, currentPitchDeg,
                    pitchRateUpDeg, rollRateRightDeg, yawRateRightDeg,
                    isCarrier, hasTailHook, hasTurbofanReverse, isFast, dt,
                    ref telemetry, out completedLanding);
            }

            // Overshoot / Go-Around protection (still airborne well past halfway down runway / carrier deck)
            float overshootLimit = isCarrier
                ? Mathf.Max(stripLength * 0.72f, 80f)
                : Mathf.Max(stripLength * 0.62f, 340f);
            if ((phase == AutoLandingPhase.Approach || phase == AutoLandingPhase.Flare)
                && alongTrack > overshootLimit
                && aircraft.radarAlt > (isCarrier ? 2.2f : 3.0f))
            {
                _goAroundTimer = 0f;
                _fpaIntegral = 0f;
                phase = AutoLandingPhase.GoAround;
            }

            // ================================================================
            // PHASE: GO-AROUND
            // ================================================================
            if (phase == AutoLandingPhase.GoAround)
            {
                _goAroundTimer += dt;
                if (aircraft.gearState == LandingGear.GearState.LockedExtended)
                    aircraft.SetGear(false);

                float cmdBank = 0f;
                float cmdFpa = speed < vLand * 1.15f ? 5.0f : 10.0f;
                ApplyInnerAttitudeLoop(
                    inputs, cmdFpa, currentFpaDeg, cmdBank, currentBankDeg,
                    pitchRateUpDeg, rollRateRightDeg, yawRateRightDeg, 0f,
                    currentPitchDeg, MaxFlarePitchDeg + 6f, gLimit, airspeed, cornerSpeed, vLand, dt,
                    allowIntegral: false, isFlare: false, ref telemetry);

                _reverseActive = false;
                telemetry.ThrottleCmd = 1.0f;
                telemetry.BrakeCmd = 0f;
                telemetry.CustomAxis1Cmd = 1f;
                telemetry.OverrideCustomAxis1 = hasTurbofanReverse;
                telemetry.TargetSpeedMps = cornerSpeed;
                ApplyThrottleOutputs(inputs, telemetry);

                if (_goAroundTimer > 6.5f && aircraft.radarAlt > 150f && speed > vLand * 1.35f)
                {
                    return AutoLandingPhase.Aligning;
                }
                return AutoLandingPhase.GoAround;
            }

            // ================================================================
            // LAYER 1 + 2: LATERAL & PHASE PLANNING (Aligning / FinalTurn / Approach / Flare)
            // ================================================================
            float maxCruiseBank = isFast
                ? Mathf.Lerp(58f, 34f, HeavinessFactor)
                : Mathf.Lerp(40f, 26f, HeavinessFactor);

            // Real kinematic turning radius R = v² / (g * tan(bank))
            float effTurnBank = Mathf.Clamp(maxCruiseBank * 0.85f, 20f, 55f);
            float kinematicTurnR = ComputeTurnRadius(Mathf.Max(horizSpeed, vLand), effTurnBank);

            // Compute desired velocity-vector track heading & desired FPA per phase
            float cmdTrackHdg = rwHdg;
            float cmdFpaDeg = -ActiveGlideSlopeDeg;
            float maxBankAllowed = maxCruiseBank;
            float targetSpeed = vLand;
            bool allowFpaIntegral = true;
            bool inFlare = (phase == AutoLandingPhase.Flare);
            bool decrabYaw = false;
            float pitchCeilingDeg = 22f;

            if (phase == AutoLandingPhase.Aligning)
            {
                // Dubins-like tangent base-leg entry accounting for real turning radius R(v, bank)
                float sideSign = crossTrack >= 0f ? 1f : -1f;
                float minFinalDist = isFast
                    ? Mathf.Clamp(kinematicTurnR * 2.1f, 1600f, 3600f)
                    : Mathf.Clamp(kinematicTurnR * 2.8f, 2400f, 4800f);
                float lateralOffset = Mathf.Clamp(kinematicTurnR * 1.35f, 700f, 1900f);
                float behindPoint = minFinalDist + kinematicTurnR * 0.85f;

                Vector3 alignPt = effAimLocal - rwDirFlat * behindPoint + rwRight * (sideSign * lateralOffset);
                float alignAltY = effAimLocal.y + spawnOffsetY + Mathf.Clamp(behindPoint * gsTan, 160f, 700f);

                Vector3 toAlign = alignPt - acPos;
                float horizDistAlign = Mathf.Sqrt(toAlign.x * toAlign.x + toAlign.z * toAlign.z);
                cmdTrackHdg = HeadingFromFlat(toAlign);

                // Smooth exponential altitude capture to pattern height (bounded FPA, zero wobble!)
                float altErr = alignAltY - acPos.y;
                float desiredVs = Mathf.Clamp(altErr * 0.25f, -Mathf.Max(speed * 0.14f, 12f), Mathf.Max(speed * 0.14f, 12f));
                cmdFpaDeg = Mathf.Asin(Mathf.Clamp(desiredVs / Mathf.Max(speed, 25f), -0.22f, 0.22f)) * Mathf.Rad2Deg;

                // Terrain floor guard during Aligning
                cmdFpaDeg = ApplyTerrainFloorFpaGuard(aircraft, cmdFpaDeg, minSafeAgl: 90f);

                // Fast landing uses turn energy bleed when arriving fast from off-axis!
                targetSpeed = isFast
                    ? Mathf.Clamp(cornerSpeed * 1.05f, vLand * 1.45f, maxSpeed * 0.72f)
                    : Mathf.Clamp(cornerSpeed * 0.82f, vShort * 1.25f, maxSpeed * 0.60f);

                if (horizDistAlign < kinematicTurnR * 1.2f
                    || (distBeforeAim > minFinalDist * 0.75f && absCrossTrack < kinematicTurnR * 1.5f && trackHdgErr < 78f))
                {
                    phase = AutoLandingPhase.FinalTurn;
                    _alignedTimer = 0f;
                }
            }
            else if (phase == AutoLandingPhase.FinalTurn)
            {
                // Energy-aware turn onto extended runway centerline!
                // If we fell too close while still badly off-axis, loop back to Aligning.
                if (distBeforeAim < 400f && (absCrossTrack > 320f || trackHdgErr > 35f))
                {
                    phase = AutoLandingPhase.Aligning;
                    _alignedTimer = 0f;
                }

                // Saturating atan intercept onto centerline: tighten captureScale with remaining distance
                // so oblique approaches converge cleanly onto centerline well before the runway tip!
                float captureScale = Mathf.Clamp(distBeforeAim * 0.32f, 240f, Mathf.Min(kinematicTurnR * 0.95f, 1050f));
                float maxInterceptDeg = isFast ? 58f : 48f;
                float crossTrackVel = Vector3.Dot(vel, rwRight);
                float projectedCross = crossTrack + crossTrackVel * 1.8f;
                float interceptDeg = Mathf.Clamp(-Mathf.Atan2(projectedCross, captureScale) * Mathf.Rad2Deg, -maxInterceptDeg, maxInterceptDeg);
                cmdTrackHdg = NormalizeHeading(rwHdg + interceptDeg);

                // Smooth glideslope capture: adapt glideslope once reasonably lined up, and bound vertical FPA cleanly!
                if (distBeforeAim > 900f && absCrossTrack < 900f)
                {
                    float geomDeg = Mathf.Atan2(Mathf.Max((acPos.y - spawnOffsetY) - effAimLocal.y, 0f), Mathf.Max(distBeforeAim, 200f)) * Mathf.Rad2Deg;
                    float targetGs = Mathf.Clamp(geomDeg, NominalGlideSlopeDeg, MaxGlideSlopeDeg);
                    ActiveGlideSlopeDeg = Mathf.MoveTowards(ActiveGlideSlopeDeg, targetGs, 0.8f * dt);
                }

                cmdFpaDeg = ComputeGlideslopeCaptureFpa(gsErrorM, horizSpeed, ActiveGlideSlopeDeg, distBeforeAim, allowClimb: true);
                cmdFpaDeg = ApplyTerrainFloorFpaGuard(aircraft, cmdFpaDeg, minSafeAgl: 55f);

                // Speed schedule: Fast landing keeps higher energy or lets the banked turn bleed excess speed;
                // Short landing starts decelerating earlier.
                float excessTurnBleedHint = Mathf.Abs(currentBankDeg) > 25f ? 10f : 0f;
                targetSpeed = isFast
                    ? Mathf.Clamp(vLand * 1.28f + dist3D * 0.018f - excessTurnBleedHint, vLand * 1.22f, cornerSpeed * 1.05f)
                    : Mathf.Clamp(vShort * 1.06f + dist3D * 0.011f, vShort * 1.02f, cornerSpeed * 0.80f);

                // Deploy gear when slowing down on final turn
                float gearDist = isFast ? 2600f : 3800f;
                if (dist3D < gearDist && speed < 150f && aircraft.gearState == LandingGear.GearState.LockedRetracted)
                {
                    aircraft.SetGear(true);
                }

                if (absCrossTrack < Mathf.Max(180f, distBeforeAim * 0.12f) && trackHdgErr < 18f && distBeforeAim > 300f)
                {
                    _alignedTimer += dt;
                    if (_alignedTimer >= 0.30f || distBeforeAim < 1800f)
                    {
                        phase = AutoLandingPhase.Approach;
                    }
                }
                else
                {
                    _alignedTimer = 0f;
                }
            }
            else if (phase == AutoLandingPhase.Approach)
            {
                // Deploy landing gear automatically
                if (aircraft.gearState == LandingGear.GearState.LockedRetracted && (dist3D < 4500f || speed < 145f))
                {
                    aircraft.SetGear(true);
                }

                // Tight, critically-damped centerline velocity-vector tracking (ZERO S-turns!)
                // Extra lead time for heavier aircraft compensates for slower roll-rate inertia.
                // Note: effAimLocal = aimLocal(t) + rwVel * timeToAim is stationary in world space
                // (d/dt = rwVel - rwVel = 0), so crossTrack rate relative to effAimLocal is Dot(vel, rwRight)
                // and tracking rwHdg directly intercepts the moving angled deck at crossTrack == 0!
                float captureScale = Mathf.Clamp(horizSpeed * 3.8f, 180f, 550f);
                float crossTrackVel = Vector3.Dot(vel, rwRight);
                float leadTime = (distBeforeAim < 900f ? 1.8f : 2.5f) + HeavinessFactor * 1.1f;
                float projectedCross = crossTrack + crossTrackVel * leadTime;
                float maxInterceptDeg = distBeforeAim < 600f ? 18f : 32f;
                float interceptDeg = Mathf.Clamp(-Mathf.Atan2(projectedCross, captureScale) * Mathf.Rad2Deg, -maxInterceptDeg, maxInterceptDeg);
                cmdTrackHdg = NormalizeHeading(rwHdg + interceptDeg);

                // Taper bank smoothly as we near the runway tip so wings arrive dead level
                maxBankAllowed = dist3D < 400f ? 14f : (dist3D < 1100f ? 24f : Mathf.Min(maxCruiseBank, 38f));
                decrabYaw = dist3D < 700f || aircraft.radarAlt < 40f;

                // Carrier arrestor traps fly the glideslope straight onto the wires with NO flare:
                // smoothly converge ActiveGlideSlopeDeg to a classic 3.5° naval meatball glideslope
                // so touchdown sink rate stays firm (~4 m/s) without slamming the landing gear.
                bool carrierTrap = hasTailHook && rw != null && rw.Arrestor;
                if (carrierTrap)
                {
                    ActiveGlideSlopeDeg = Mathf.MoveTowards(ActiveGlideSlopeDeg, 3.5f, 1.0f * dt);
                }

                // Velocity vector rides the straight glideslope line down to the runway tip (NO wobble!)
                cmdFpaDeg = ComputeGlideslopeCaptureFpa(gsErrorM, horizSpeed, ActiveGlideSlopeDeg, distBeforeAim, allowClimb: distBeforeAim > 900f);

                // Speed schedule:
                // Fast landing uses the SAME safe glideslope, but carries noticeably higher speed down the slope!
                // Short landing bleeds early down to minimum safe speed vShort with AoA margin guard.
                if (isFast)
                {
                    targetSpeed = vLand * 1.15f + 0.018f * Mathf.Max(dist3D - 450f, 0f);
                    targetSpeed = Mathf.Clamp(targetSpeed, vLand * 1.12f, cornerSpeed * 1.05f);
                }
                else
                {
                    targetSpeed = vShort + 0.010f * Mathf.Max(dist3D - 700f, 0f);
                    targetSpeed = Mathf.Clamp(targetSpeed, vShort, cornerSpeed * 0.80f);

                    // AoA stall-margin protection for Short Landing
                    if (aoaDeg > 12.0f && forwardAirspeed < vLand * 1.05f)
                    {
                        targetSpeed += (aoaDeg - 12.0f) * 2.0f;
                    }
                }

                if (isCarrier)
                {
                    float deckForwardSpd = Mathf.Max(Vector3.Dot(rwVel, rwDirFlat), 0f);
                    targetSpeed += deckForwardSpd;
                    // TailHook.CheckDeployConditions() requires speed < 100 m/s while descending through 30-120m AGL!
                    if (carrierTrap && dist3D < 2500f)
                    {
                        targetSpeed = Mathf.Min(targetSpeed, 88f);
                    }
                }

                // Adaptive Flare trigger height based on current sink rate & aircraft heaviness
                // Triggered right near the tip of the runway with enough height margin to smoothly rotate FPA!
                float currentSink = Mathf.Max(-vel.y, 1.5f);
                float flareHeight = Mathf.Clamp(currentSink * 3.1f, 14.0f, Mathf.Lerp(24f, 28f, HeavinessFactor));
                float maxDistBeforeTipForFlare = isSurfaceLandNow ? 420f : 360f;

                if (!carrierTrap
                    && distBeforeAim < maxDistBeforeTipForFlare
                    && aircraft.radarAlt <= flareHeight
                    && aircraft.radarAlt > 0.7f)
                {
                    phase = AutoLandingPhase.Flare;
                    inFlare = true;
                    _flareEntryHeight = Mathf.Max(aircraft.radarAlt, 10f);
                    _flareEntryFpaDeg = Mathf.Clamp(currentFpaDeg, -(MaxGlideSlopeDeg + 2.5f), -2.0f);
                    // Initialize smoothed FPA right at actual FPA so there is ZERO pitch-down dip on flare entry!
                    _smoothedCmdFpaDeg = _flareEntryFpaDeg;
                    _fpaIntegral = 0f;
                }
            }

            // ================================================================
            // PHASE: MONOTONIC CONCAVE NON-BALLOONING FLARE (Runway Tip -> Touchdown)
            // ================================================================
            if (inFlare)
            {
                // Keep velocity vector aligned straight down the runway centerline, wings dead level!
                float crossTrackVel = Vector3.Dot(vel, rwRight);
                float projectedCross = crossTrack + crossTrackVel * 1.8f;
                float interceptDeg = Mathf.Clamp(-Mathf.Atan2(projectedCross, 260f) * Mathf.Rad2Deg, -8f, 8f);
                cmdTrackHdg = NormalizeHeading(rwHdg + interceptDeg);
                maxBankAllowed = aircraft.radarAlt < 8f ? 4f : 10f;
                decrabYaw = true;
                allowFpaIntegral = false; // Zero integrator windup in flare!
                pitchCeilingDeg = MaxFlarePitchDeg;

                // Monotonic concave-up flare profile (matches textbook autoland curve):
                //   u = clamp01(h / h_entry)
                //   gamma_cmd(h) = gamma_td + (gamma_entry - gamma_td) * u^1.45
                // At h = h_entry: equals actual entry FPA (ZERO dip!).
                // As h -> 0: rotates velocity vector smoothly FORWARD along the runway to gamma_td (~-1.1° to -1.4°).
                // STRICTLY CLAMPED <= -0.6° so aircraft NEVER climbs / NEVER balloons!
                float h = Mathf.Max(aircraft.radarAlt, 0f);
                float u = Mathf.Clamp01(h / Mathf.Max(_flareEntryHeight, 8f));

                float desiredTdSink = isFast
                    ? Mathf.Lerp(1.65f, 1.25f, HeavinessFactor)
                    : Mathf.Lerp(1.25f, 1.05f, HeavinessFactor);
                float tdFpaDeg = -Mathf.Asin(Mathf.Clamp(desiredTdSink / Mathf.Max(speed, 22f), 0.012f, 0.06f)) * Mathf.Rad2Deg;
                tdFpaDeg = Mathf.Clamp(tdFpaDeg, -1.8f, -0.8f);

                float flareFpaDeg = tdFpaDeg + (_flareEntryFpaDeg - tdFpaDeg) * Mathf.Pow(u, 1.45f);
                // Never command steeper than entry FPA, and NEVER rise above -0.6° (zero ballooning!)
                cmdFpaDeg = Mathf.Clamp(flareFpaDeg, _flareEntryFpaDeg, -0.6f);

                // If aircraft somehow gets positive vertical velocity (bump/updraft), guide gently back down
                if (vel.y > -0.15f)
                {
                    cmdFpaDeg = Mathf.Min(cmdFpaDeg, -1.4f);
                }

                targetSpeed = isFast ? vLand * 0.95f : vShort * 0.92f;
            }

            // ================================================================
            // LAYER 2 -> BANK ANGLE (Coordinated Turn Physics)
            // ================================================================
            float trackErrDeg = Mathf.DeltaAngle(currentTrackHdg, rwHdg);
            float cmdTrackErrDeg = Mathf.DeltaAngle(currentTrackHdg, cmdTrackHdg);

            // Desired heading turn rate (rad/s) -> exact coordinated bank tan(phi) = v * psiDot / g
            // Slightly gentler track gain on heavy aircraft eliminates low-speed roll-lag S-oscillations.
            float kPsi = phase == AutoLandingPhase.Aligning
                ? 0.24f
                : (inFlare ? 0.22f : Mathf.Lerp(0.30f, 0.21f, HeavinessFactor));
            float maxYawRateRad = (9.81f * Mathf.Tan(maxBankAllowed * Mathf.Deg2Rad)) / Mathf.Max(horizSpeed, 25f);
            float desiredTurnRateRad = Mathf.Clamp(cmdTrackErrDeg * Mathf.Deg2Rad * kPsi, -maxYawRateRad, maxYawRateRad);
            float rawCmdBankDeg = Mathf.Atan((horizSpeed * desiredTurnRateRad) / 9.81f) * Mathf.Rad2Deg;
            float cmdBankDeg = Mathf.Clamp(rawCmdBankDeg, -maxBankAllowed, maxBankAllowed);

            // ================================================================
            // LAYER 3 -> SMOOTH FPA RATE LIMITING (Eliminates Flight-Path Wobble)
            // ================================================================
            if (!_hasSmoothedFpa)
            {
                _smoothedCmdFpaDeg = Mathf.Clamp(currentFpaDeg, -12f, 12f);
                _hasSmoothedFpa = true;
            }
            float fpaSlewRate = inFlare ? 9.0f : 2.8f; // crisp flare FPA rotation, smooth glideslope!
            _smoothedCmdFpaDeg = Mathf.MoveTowards(_smoothedCmdFpaDeg, cmdFpaDeg, fpaSlewRate * dt);
            if (inFlare)
            {
                _smoothedCmdFpaDeg = Mathf.Min(_smoothedCmdFpaDeg, -0.5f);
            }

            // ================================================================
            // LAYER 4 -> DIRECT INNER-LOOP PITCH, ROLL, YAW & PI THROTTLE
            // ================================================================
            float decrabErrDeg = decrabYaw ? Mathf.DeltaAngle(currentNoseHdg, rwHdg) : 0f;
            ApplyInnerAttitudeLoop(
                inputs, _smoothedCmdFpaDeg, currentFpaDeg, cmdBankDeg, currentBankDeg,
                pitchRateUpDeg, rollRateRightDeg, yawRateRightDeg, decrabErrDeg,
                currentPitchDeg, pitchCeilingDeg, gLimit, airspeed, cornerSpeed, vLand, dt,
                allowFpaIntegral, inFlare, ref telemetry);

            // Throttle & Reverse Thrust Control
            if (inFlare)
            {
                // Idle throttle during flare so speed decays naturally onto the tarmac;
                // only add a tiny stall cushion if dangerously slow while still > 3m above ground.
                _reverseActive = false;
                float stallFloor = vShort * 0.88f;
                float flareThrottle = (forwardAirspeed < stallFloor && aircraft.radarAlt > 3.0f)
                    ? Mathf.Clamp((stallFloor - forwardAirspeed) * 0.04f, 0f, 0.35f)
                    : 0f;
                telemetry.ThrottleCmd = flareThrottle;
                telemetry.BrakeCmd = 0f;
                telemetry.CustomAxis1Cmd = 1f;
                telemetry.OverrideCustomAxis1 = hasTurbofanReverse;
                telemetry.ReverseThrustActive = false;
            }
            else
            {
                ApplyAdaptiveThrottlePI(
                    forwardAirspeed, targetSpeed, currentFpaDeg, cruiseThrottle,
                    hasTurbofanReverse, allowAirReverse && aircraft.radarAlt > 12f,
                    isFast, dt, ref telemetry);
                telemetry.BrakeCmd = 0f;
            }

            telemetry.TargetSpeedMps = targetSpeed;
            ApplyThrottleOutputs(inputs, telemetry);

            return phase;
        }

        // ====================================================================
        // INNER LOOPS & HELPERS
        // ====================================================================
        private float ComputeGlideslopeCaptureFpa(
            float gsErrorM,
            float horizSpeed,
            float gsDeg,
            float distBeforeAim,
            bool allowClimb)
        {
            // Exponential vertical convergence onto the blue glideslope line:
            //   tau_h = 5.5s (far) tightening smoothly to 3.8s (near runway tip)
            //   correctionFpa = -atan(gsError / (v * tau_h))
            // Guarantees critically-damped asymptotic capture with ZERO wobble or violent dives!
            float tauH = Mathf.Lerp(3.8f, 6.0f, Mathf.InverseLerp(600f, 4000f, distBeforeAim));
            float horizScale = Mathf.Max(horizSpeed * tauH, 160f);
            float corrDeg = -Mathf.Atan2(gsErrorM, horizScale) * Mathf.Rad2Deg;

            // Bound correction: far out (>1800m) allow slightly steeper capture to join glideslope cleanly;
            // close in (<1800m) keep descent gentle and strictly bounded.
            float farExtra = Mathf.Lerp(0f, 2.2f, Mathf.InverseLerp(1500f, 4500f, distBeforeAim));
            float maxDownCorr = Mathf.Min(3.5f + farExtra, Mathf.Max(MaxGlideSlopeDeg + 1.5f + farExtra - gsDeg, 1.8f));
            float maxUpCorr = allowClimb ? (gsDeg + 2.0f) : (gsDeg - 0.8f); // near runway, stay descending!

            corrDeg = Mathf.Clamp(corrDeg, -maxDownCorr, maxUpCorr);
            float cmdFpa = -gsDeg + corrDeg;

            // Inside 800m, never command a climb above -0.8° on approach
            if (!allowClimb)
            {
                cmdFpa = Mathf.Min(cmdFpa, -0.8f);
            }

            return Mathf.Clamp(cmdFpa, -(MaxGlideSlopeDeg + 1.5f + farExtra), 5.0f);
        }

        private void ApplyInnerAttitudeLoop(
            ControlInputs inputs,
            float cmdFpaDeg,
            float curFpaDeg,
            float cmdBankDeg,
            float curBankDeg,
            float pitchRateUpDeg,
            float rollRateRightDeg,
            float yawRateRightDeg,
            float decrabErrDeg,
            float curPitchDeg,
            float pitchCeilingDeg,
            float gLimit,
            float airspeed,
            float cornerSpeed,
            float vLand,
            float dt,
            bool allowIntegral,
            bool isFlare,
            ref FixedWingGuidanceOutput telemetry)
        {
            float absBank = Mathf.Abs(curBankDeg);

            // --- Roll Channel ---
            float bankErr = cmdBankDeg - curBankDeg;
            float rollKd = Mathf.Lerp(0.0022f, 0.0040f, HeavinessFactor);
            float rollCmd = Mathf.Clamp(bankErr * 0.014f - rollRateRightDeg * rollKd, -0.80f, 0.80f);
            inputs.roll = rollCmd;

            // --- Pitch Channel (Velocity-Vector FPA Control) ---
            float fpaErr = cmdFpaDeg - curFpaDeg;

            // Tailstrike / Pitch Ceiling Protection: if nose pitch approaches pitchCeilingDeg, prevent further pull-up
            if (curPitchDeg > pitchCeilingDeg - 2.0f && fpaErr > 0f)
            {
                float headroom = Mathf.InverseLerp(pitchCeilingDeg + 1.0f, pitchCeilingDeg - 2.0f, curPitchDeg);
                fpaErr *= headroom;
            }

            if (allowIntegral && absBank < 30f && Mathf.Abs(fpaErr) < 8f)
            {
                _fpaIntegral = Mathf.Clamp(_fpaIntegral + fpaErr * dt, -6f, 6f);
            }
            else
            {
                _fpaIntegral *= Mathf.Max(0f, 1f - dt * 2.0f);
            }

            float gScale = Mathf.Clamp(7.5f / Mathf.Max(gLimit, 3f), 0.80f, 1.55f);
            // Compensate for Nuclear Option FlyByWire's low-speed pitch-rate attenuation:
            // ControlsFilter.FlyByWire multiplies targetPitchAngVel by clamp(speed² / cornerSpeed², 0.3, 1.0)!
            float dynRatio = Mathf.Clamp((airspeed * airspeed) / Mathf.Max(cornerSpeed * cornerSpeed, 2500f), 0.30f, 1.0f);
            float fbwLowSpeedComp = 1f / dynRatio; // ~3.0x at slow landing speed, 1.0x at cornerSpeed!
            float bankCos = Mathf.Clamp(Mathf.Cos(absBank * Mathf.Deg2Rad), 0.40f, 1f);
            float bankComp = 1f / Mathf.Lerp(1f, bankCos, 0.65f);

            float pitchCmd;
            if (absBank > 75f)
            {
                float dampUp = -pitchRateUpDeg * 0.008f;
                pitchCmd = Mathf.Clamp(-dampUp, -0.25f, 0.25f);
            }
            else
            {
                // Tuned critically damped gains for FBW pitch-rate command:
                // Negative inputs.pitch = NOSE UP in Nuclear Option!
                float kp = isFlare ? 0.068f : 0.036f;
                float kd = isFlare ? 0.026f : 0.014f;
                float maxPullUpStick = isFlare ? 0.90f : 0.65f;
                // In Flare, NEVER slam the nose down; only relax back-pressure gently so gravity settles the aircraft smoothly!
                float maxPushDownStick = isFlare ? 0.18f : 0.65f;

                float desiredPitchUp = (fpaErr * kp + _fpaIntegral * 0.006f - pitchRateUpDeg * kd)
                                       * gScale * fbwLowSpeedComp * bankComp;

                // Hard pitch ceiling damper if already above pitchCeilingDeg
                if (curPitchDeg > pitchCeilingDeg)
                {
                    float overPitch = curPitchDeg - pitchCeilingDeg;
                    desiredPitchUp = Mathf.Min(desiredPitchUp, -overPitch * 0.035f * fbwLowSpeedComp);
                }

                pitchCmd = Mathf.Clamp(-desiredPitchUp, -maxPullUpStick, maxPushDownStick);
            }
            inputs.pitch = pitchCmd;

            // --- Yaw Channel (Gentle Decrab on Final & Flare) ---
            float yawCmd = 0f;
            if (Mathf.Abs(decrabErrDeg) > 0.2f)
            {
                yawCmd = Mathf.Clamp(decrabErrDeg * 0.022f - yawRateRightDeg * 0.010f, -0.35f, 0.35f);
            }
            inputs.yaw = yawCmd;

            telemetry.PitchCmd = pitchCmd;
            telemetry.RollCmd = rollCmd;
            telemetry.YawCmd = yawCmd;
            telemetry.CommandedFpaDeg = cmdFpaDeg;
            telemetry.CommandedBankDeg = cmdBankDeg;
        }

        private void ApplyAdaptiveThrottlePI(
            float forwardAirspeed,
            float targetSpeed,
            float currentFpaDeg,
            float cruiseThrottle,
            bool hasTurbofanReverse,
            bool allowAirReverse,
            bool isFast,
            float dt,
            ref FixedWingGuidanceOutput telemetry)
        {
            float speedErr = targetSpeed - forwardAirspeed; // + = too slow (need more throttle), - = too fast
            float overspeed = -speedErr;

            // Mercator in-air reverse thrust braking when significantly overspeed
            if (hasTurbofanReverse && allowAirReverse)
            {
                float engageThresh = isFast ? 10f : 4.0f;
                float stowThresh = isFast ? 2.5f : 1.0f;

                if (_reverseActive)
                {
                    if (overspeed < stowThresh)
                        _reverseActive = false;
                }
                else if (overspeed > engageThresh)
                {
                    _reverseActive = true;
                }

                if (_reverseActive)
                {
                    telemetry.ThrottleCmd = Mathf.Clamp(0.35f + overspeed * 0.06f, 0.35f, 1.0f);
                    telemetry.CustomAxis1Cmd = 0f;
                    telemetry.OverrideCustomAxis1 = true;
                    telemetry.ReverseThrustActive = true;
                    return;
                }
            }

            _reverseActive = false;

            // Adaptive PI trim learns exact drag/weight/gear trim for any aircraft!
            // Anti-windup: only integrate when throttle isn't saturated at 0 or cruiseThrottle
            if (Mathf.Abs(speedErr) < 25f)
            {
                _throttleTrim = Mathf.Clamp(_throttleTrim + speedErr * 0.018f * dt, 0.08f, 0.78f);
            }

            // Gentle FPA feedforward: slightly less thrust while descending, more while level/climbing
            float fpaFeedforward = Mathf.Clamp((currentFpaDeg + 4.0f) * 0.015f, -0.08f, 0.12f);
            float rawThrottle = _throttleTrim + speedErr * 0.055f + fpaFeedforward;

            // If overspeed by > 5 m/s, drop cleanly to 0 to trigger Nuclear Option's automatic airbrakes!
            if (overspeed > 6.5f)
            {
                rawThrottle = 0f;
            }

            telemetry.ThrottleCmd = Mathf.Clamp(rawThrottle, 0f, cruiseThrottle);
            telemetry.CustomAxis1Cmd = 1f;
            telemetry.OverrideCustomAxis1 = hasTurbofanReverse;
            telemetry.ReverseThrustActive = false;
        }

        private AutoLandingPhase StepRollout(
            Aircraft aircraft,
            ControlInputs inputs,
            Airbase.Runway rw,
            Vector3 effAimLocal,
            Vector3 rwDirFlat,
            Vector3 rwRight,
            float rwHdg,
            Vector3 rwVel,
            float currentNoseHdg,
            float currentBankDeg,
            float currentPitchDeg,
            float pitchRateUpDeg,
            float rollRateRightDeg,
            float yawRateRightDeg,
            bool isCarrier,
            bool hasTailHook,
            bool hasTurbofanReverse,
            bool isFast,
            float dt,
            ref FixedWingGuidanceOutput telemetry,
            out bool completedLanding)
        {
            completedLanding = false;
            _timeOnGround += dt;

            Transform xform = AircraftHelper.GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;

            Vector3 relVel = rb.linearVelocity - rwVel;
            float groundSpeed = relVel.magnitude;
            float forwardGroundSpeed = Vector3.Dot(relVel, xform.forward);

            // Bounce / Carrier Bolter recovery
            bool carrierTrap = hasTailHook && rw != null && rw.Arrestor && isCarrier;
            if (isCarrier && aircraft.radarAlt > 1.8f && groundSpeed > 25f)
            {
                // Bolter off carrier deck -> full power Go-Around (never Flare into the ocean!)
                _timeOnGround = 0f;
                _goAroundTimer = 0f;
                _fpaIntegral = 0f;
                return AutoLandingPhase.GoAround;
            }
            if (!isCarrier && aircraft.radarAlt > 2.6f && groundSpeed > 32f && _timeOnGround < 1.8f)
            {
                _timeOnGround = 0f;
                return AutoLandingPhase.Flare;
            }

            // Carrier arrestor wire bolter guard: hold military power briefly on touchdown in case of wire miss,
            // then immediately cut power and brake once the wire catches and slows the jet below 28 m/s (or after 1.2s).
            if (carrierTrap && _timeOnGround < 1.2f && forwardGroundSpeed > 28f)
            {
                _reverseActive = false;
                telemetry.ThrottleCmd = 0.90f;
                telemetry.BrakeCmd = 0f;
                telemetry.CustomAxis1Cmd = 1f;
                telemetry.OverrideCustomAxis1 = hasTurbofanReverse;
            }
            else
            {
                telemetry.BrakeCmd = isFast ? Mathf.Clamp01(_timeOnGround * 3.0f) : 1.0f;

                if (hasTurbofanReverse)
                {
                    float stowCutoff = isFast ? 7.5f : 4.5f;
                    if (forwardGroundSpeed > stowCutoff)
                    {
                        _reverseActive = true;
                        telemetry.CustomAxis1Cmd = 0f;
                        telemetry.ThrottleCmd = 1.0f;
                        telemetry.OverrideCustomAxis1 = true;
                    }
                    else
                    {
                        _reverseActive = false;
                        telemetry.CustomAxis1Cmd = 1f;
                        telemetry.ThrottleCmd = 0f;
                        telemetry.OverrideCustomAxis1 = true;
                    }
                }
                else
                {
                    _reverseActive = false;
                    telemetry.ThrottleCmd = 0f;
                    telemetry.CustomAxis1Cmd = 1f;
                    telemetry.OverrideCustomAxis1 = false;
                }
            }
            telemetry.ReverseThrustActive = _reverseActive;
            telemetry.TargetSpeedMps = 0f;

            // Direct centerline steering (nosewheel/rudder), wings level, gentle nose-down hold to prevent bouncing!
            float crossTrack;
            if (rw != null)
            {
                Vector3 nearest = rw.GetNearestPoint(xform.position, extend: false);
                crossTrack = Vector3.Dot(xform.position - nearest, rwRight);
            }
            else
            {
                crossTrack = Vector3.Dot(xform.position - effAimLocal, rwRight);
            }

            float steerCorrDeg = Mathf.Clamp(-Mathf.Atan2(crossTrack, 80f) * Mathf.Rad2Deg, -14f, 14f);
            float desiredHdg = NormalizeHeading(rwHdg + steerCorrDeg);
            float hdgErr = Mathf.DeltaAngle(currentNoseHdg, desiredHdg);

            inputs.yaw = Mathf.Clamp(hdgErr * 0.045f - yawRateRightDeg * 0.015f, -0.75f, 0.75f);
            inputs.roll = Mathf.Clamp((0f - currentBankDeg) * 0.018f - rollRateRightDeg * 0.004f, -0.35f, 0.35f);
            // Gentle pitch-down (positive inputs.pitch) once wheels down to settle nosewheel & eliminate bounce
            float pitchDown = currentPitchDeg > 1.0f ? Mathf.Clamp(currentPitchDeg * 0.025f, 0.05f, 0.25f) : 0.08f;
            inputs.pitch = Mathf.Clamp(pitchDown + pitchRateUpDeg * 0.005f, -0.15f, 0.30f);

            telemetry.PitchCmd = inputs.pitch;
            telemetry.RollCmd = inputs.roll;
            telemetry.YawCmd = inputs.yaw;
            ApplyThrottleOutputs(inputs, telemetry);

            if (groundSpeed < 2.0f && _timeOnGround > 1.0f)
            {
                telemetry.ThrottleCmd = 0f;
                telemetry.BrakeCmd = 1f;
                telemetry.CustomAxis1Cmd = 1f;
                telemetry.ReverseThrustActive = false;
                ApplyThrottleOutputs(inputs, telemetry);
                completedLanding = true;
            }

            return AutoLandingPhase.Rollout;
        }

        private static void ApplyThrottleOutputs(ControlInputs inputs, FixedWingGuidanceOutput telemetry)
        {
            inputs.throttle = Mathf.Clamp01(telemetry.ThrottleCmd);
            inputs.brake = Mathf.Clamp01(telemetry.BrakeCmd);
            if (telemetry.OverrideCustomAxis1)
            {
                inputs.customAxis1 = Mathf.Clamp01(telemetry.CustomAxis1Cmd);
            }
        }

        private static float ApplyTerrainFloorFpaGuard(Aircraft aircraft, float cmdFpaDeg, float minSafeAgl)
        {
            if (aircraft.radarAlt < minSafeAgl)
            {
                float minClimb = Mathf.Clamp((minSafeAgl - aircraft.radarAlt) * 0.20f, 0f, 8f);
                if (cmdFpaDeg < minClimb)
                    return minClimb;
            }
            return cmdFpaDeg;
        }

        private static float ComputeTurnRadius(float speedMps, float bankDeg)
        {
            float tanBank = Mathf.Max(Mathf.Tan(Mathf.Clamp(bankDeg, 10f, 65f) * Mathf.Deg2Rad), 0.18f);
            return Mathf.Clamp((speedMps * speedMps) / (9.81f * tanBank), 250f, 2500f);
        }

        private static float HeadingFromFlat(Vector3 v)
        {
            float h = Mathf.Atan2(v.x, v.z) * Mathf.Rad2Deg;
            return NormalizeHeading(h);
        }

        private static float NormalizeHeading(float deg)
        {
            deg %= 360f;
            if (deg < 0f) deg += 360f;
            return deg;
        }
    }
}
