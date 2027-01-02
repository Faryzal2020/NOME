using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Newtonsoft.Json;
using UnityEngine;
using VariousUtilities.Tools;

namespace VariousUtilities.DebugTools
{
    internal sealed class FlightTelemetryParams
    {
        public string testId;
        public string aircraftType;
        public string aircraftName;
        public string faction;
        public string airfieldUniqueName;
        public string airfieldDisplayName;
        public float airfieldHeadingDeg;
        public float airfieldElevationMsl;
        public string selectedRunwayName;
        public float selectedRunwayHeadingDeg;
        public float selectedRunwayLengthM;
        public float selectedRunwayWidthM;
        public float relEastM;
        public float relNorthM;
        public float relBehindRunwayM;
        public float relCrossRunwayM;
        public float spawnHeadingDeg;
        public float spawnPitchDeg;
        public float spawnRollDeg;
        public float spawnSpeedMps;
        public float spawnAltitudeAboveAirfieldM;
        public float spawnMslM;
        public float engageDelaySec;
        public string method;
        public bool landNow;
        public string approachStyle;
        public bool forceAirbase;
        public float sampleIntervalSec;
        public float maxDurationSec;
    }

    internal sealed class TelemetryPhaseEvent
    {
        public float t;
        public string from;
        public string to;
        public float distToTd;
        public float agl;
        public float speed;
        public float vs;
        public float alongTrack;
        public float crossTrack;
    }

    internal sealed class FlightTelemetrySample
    {
        public float t;
        public string phase;
        public float relEast;
        public float relNorth;
        public float relUp;
        public float alongTrack;
        public float crossTrack;
        public float msl;
        public float agl;
        public float speed;
        public float fwdSpeed;
        public float vs;
        public float hdg;
        public float pitch;
        public float roll;
        public float aoa;
        public float g;
        public float distToTd;
        public float tgtSpeed;
        public float gsErr;
        public float fpa;
        public float cmdFpa;
        public float activeGs;
        public float thr;
        public float brk;
        public float ax1;
        public bool rev;
        public string gear;
        public bool hover;
        public float pCmd;
        public float rCmd;
        public float yCmd;
    }

    internal sealed class FlightTelemetrySummary
    {
        public string outcome;
        public string outcomeDetail;
        public string chosenAirfield;
        public string chosenRunway;
        public bool usedVerticalLanding;
        public float totalDurationSec;
        public float engageTimeSec;
        public float? touchdownTimeSec;
        public float? stopTimeSec;
        public float? flightTimeAfterEngageSec;
        public float? rolloutTimeSec;
        public float? rolloutDistanceM;
        public float? touchdownSpeedMps;
        public float? touchdownSinkRateMps;
        public float? touchdownPitchDeg;
        public float? touchdownRollDeg;
        public float? touchdownAlongTrackM;
        public float? touchdownCrossTrackM;
        public bool? touchdownOnRunway;
        public float? stopAlongTrackM;
        public float? stopCrossTrackM;
        public bool? stopOnRunway;
        public float maxGForce;
        public float minAirborneSpeedMps;
        public float maxBankDeg;
        public float maxAoADeg;
        public float detachedPartRatio;
        public int goAroundCount;
        public int sampleCount;
    }

    internal sealed class FlightTelemetryReport
    {
        public string generatedUtc;
        public string missionName;
        public FlightTelemetryParams parameters;
        public FlightTelemetrySummary summary;
        public List<TelemetryPhaseEvent> phaseTransitions;
        public List<FlightTelemetrySample> samples;
    }

    /// <summary>
    /// High-rate flight telemetry recorder for analyzing Auto Landing flight paths on any aircraft.
    /// Captures position relative to airfield & runway, attitude, speeds, control outputs, phase transitions,
    /// touchdown metrics, and rollout stopping distance, and writes UTF-8 JSON without BOM.
    /// </summary>
    internal sealed class FlightTelemetryRecorder
    {
        private readonly FlightTelemetryParams _params;
        private readonly Airbase _referenceAirbase;
        private readonly Vector3 _referenceAnchorLocal;
        private readonly float _sampleInterval;

        private readonly List<TelemetryPhaseEvent> _phaseEvents = new List<TelemetryPhaseEvent>(16);
        private readonly List<FlightTelemetrySample> _samples = new List<FlightTelemetrySample>(1024);

        private string _lastPhase = "PreDelay";
        private float _lastSampleTime = -999f;
        private float _engageTimeSec = -1f;
        private bool _touchdownRecorded;
        private Vector3 _touchdownLocalPos;

        // Running extremes
        private float _maxGForce;
        private float _minAirborneSpeed = float.MaxValue;
        private float _maxBankDeg;
        private float _maxAoADeg;
        private int _goAroundCount;

        // Cached actual target used while AutoLandingTool was active
        // (since AutoLandingTool.Reset() clears TargetAirbase/TargetRunway right before completion)
        private string _lastChosenAirfieldName;
        private Airbase.Runway _lastChosenRunwayObj;
        private string _lastChosenRunwayName;
        private Vector3 _lastTdLocal;
        private Vector3 _lastApprDir;
        private bool _hasCachedActiveTarget;

        // Touchdown snapshot
        private float? _tdTimeSec;
        private float? _tdSpeed;
        private float? _tdSinkRate;
        private float? _tdPitch;
        private float? _tdRoll;
        private float? _tdAlongTrack;
        private float? _tdCrossTrack;
        private bool? _tdOnRunway;

        public int SampleCount => _samples.Count;
        public FlightTelemetrySummary FinalSummary { get; private set; }
        public string WrittenFilePath { get; private set; }

        public FlightTelemetryRecorder(
            FlightTelemetryParams parameters,
            Airbase referenceAirbase,
            Vector3 referenceAnchorLocal)
        {
            _params = parameters;
            _referenceAirbase = referenceAirbase;
            _referenceAnchorLocal = referenceAnchorLocal;
            _sampleInterval = Mathf.Clamp(parameters.sampleIntervalSec > 0f ? parameters.sampleIntervalSec : 0.25f, 0.05f, 2.0f);
        }

        public void RecordEngage(float elapsedSec, AutoLandingTool tool)
        {
            _engageTimeSec = elapsedSec;
            if (tool != null)
            {
                if (!string.IsNullOrEmpty(tool.TargetAirbaseName))
                    _lastChosenAirfieldName = tool.TargetAirbaseName;

                if (tool.TargetRunway.HasValue)
                {
                    Airbase.Runway.RunwayUsage rw = tool.TargetRunway.Value;
                    _lastChosenRunwayObj = rw.Runway;
                    _lastChosenRunwayName = rw.GetName();
                    _params.selectedRunwayName = _lastChosenRunwayName;
                    _params.selectedRunwayHeadingDeg = HeadingFromDir(rw.GetDirection());
                    _params.selectedRunwayLengthM = rw.Runway != null ? rw.Runway.Length : 0f;
                    _params.selectedRunwayWidthM = rw.Runway != null ? rw.Runway.GetWidth() : 0f;
                }

                if (tool.IsActive)
                {
                    _lastTdLocal = tool.GetActiveTouchdownLocalPosition();
                    _lastApprDir = tool.GetActiveApproachDirFlat();
                    _hasCachedActiveTarget = true;
                }
            }
        }

        public void Tick(float elapsedSec, string phaseName, Aircraft aircraft, AutoLandingTool tool, bool forceSample = false)
        {
            if (aircraft == null)
                return;

            bool phaseChanged = !string.Equals(phaseName, _lastPhase, StringComparison.Ordinal);
            bool dueByTime = (elapsedSec - _lastSampleTime) >= _sampleInterval;

            // Always track extremes and touchdown every physics tick so touchdown peak sink rate is exact!
            Transform xform = AircraftHelper.GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;
            if (xform == null || rb == null)
                return;

            Vector3 acPos = xform.position;
            Vector3 vel = rb.linearVelocity;
            float speed = vel.magnitude;
            float vs = vel.y;
            float agl = aircraft.radarAlt;

            Vector3 localVel = xform.InverseTransformDirection(vel);
            float aoaDeg = localVel.z > 2f ? Mathf.Atan2(-localVel.y, localVel.z) * Mathf.Rad2Deg : 0f;
            float bankDeg = Mathf.Abs(xform.forward.y) < 0.95f
                ? -TargetCalc.GetAngleOnAxis(xform.up, Vector3.up, -xform.forward)
                : 0f;
            float pitchDeg = Mathf.Asin(Mathf.Clamp(xform.forward.y, -1f, 1f)) * Mathf.Rad2Deg;

            float gAbs = Mathf.Abs(aircraft.gForce);
            if (gAbs > _maxGForce) _maxGForce = gAbs;
            if (Mathf.Abs(bankDeg) > _maxBankDeg) _maxBankDeg = Mathf.Abs(bankDeg);
            if (agl > 5f && Mathf.Abs(aoaDeg) > _maxAoADeg) _maxAoADeg = Mathf.Abs(aoaDeg);
            if (agl > 5f && speed > 1f && speed < _minAirborneSpeed) _minAirborneSpeed = speed;

            // Compute runway-relative coordinates (and cache live target for moving carriers / post-Reset summary)
            if (tool != null && tool.IsActive)
            {
                _lastTdLocal = tool.GetActiveTouchdownLocalPosition();
                _lastApprDir = tool.GetActiveApproachDirFlat();
                if (!string.IsNullOrEmpty(tool.TargetAirbaseName))
                    _lastChosenAirfieldName = tool.TargetAirbaseName;
                if (tool.TargetRunway.HasValue)
                {
                    _lastChosenRunwayObj = tool.TargetRunway.Value.Runway;
                    _lastChosenRunwayName = tool.TargetRunway.Value.GetName();
                }
                _hasCachedActiveTarget = true;
            }

            Vector3 tdLocal = _hasCachedActiveTarget
                ? _lastTdLocal
                : _referenceAnchorLocal;
            Vector3 apprDir = _hasCachedActiveTarget
                ? _lastApprDir
                : DirFromHeading(_params.airfieldHeadingDeg);
            Vector3 apprRight = Vector3.Cross(Vector3.up, apprDir).normalized;

            Vector3 relToTd = acPos - tdLocal;
            float alongTrack = Vector3.Dot(relToTd, apprDir);
            float crossTrack = Vector3.Dot(relToTd, apprRight);
            float distToTd = Vector3.Distance(acPos, tdLocal);

            // Detect first touchdown accurately (wheels hit ground after AutoLanding engaged)
            bool enteringTouchdown = !_touchdownRecorded
                && _engageTimeSec >= 0f
                && (agl < 0.85f || phaseName == "Rollout" || phaseName == "VtolTouchdown");

            if (enteringTouchdown)
            {
                _touchdownRecorded = true;
                _touchdownLocalPos = acPos;
                _tdTimeSec = elapsedSec;
                _tdSpeed = speed;
                _tdSinkRate = vs;
                _tdPitch = pitchDeg;
                _tdRoll = bankDeg;
                _tdAlongTrack = alongTrack;
                _tdCrossTrack = crossTrack;
                _tdOnRunway = CheckOnRunway(aircraft, tool);
                forceSample = true;
            }

            if (phaseChanged)
            {
                if (phaseName == "GoAround")
                {
                    _goAroundCount++;
                }

                _phaseEvents.Add(new TelemetryPhaseEvent
                {
                    t = Round2(elapsedSec),
                    from = _lastPhase,
                    to = phaseName,
                    distToTd = Round1(distToTd),
                    agl = Round1(agl),
                    speed = Round1(speed),
                    vs = Round2(vs),
                    alongTrack = Round1(alongTrack),
                    crossTrack = Round1(crossTrack)
                });
                _lastPhase = phaseName;
                forceSample = true;
            }

            if (!forceSample && !dueByTime)
                return;

            _lastSampleTime = elapsedSec;

            Vector3 relAirfield = acPos - _referenceAnchorLocal;
            Vector3 fwdFlat = new Vector3(xform.forward.x, 0f, xform.forward.z);
            float hdgDeg = fwdFlat.sqrMagnitude > 0.0001f ? HeadingFromDir(fwdFlat) : 0f;
            float fwdSpeed = Vector3.Dot(vel, xform.forward);

            float gsErr = tool != null && tool.IsActive && !tool.UsingVerticalLanding
                ? tool.LiveGlideslopeErrorM
                : 0f;
            float horizSpd = Mathf.Sqrt(vel.x * vel.x + vel.z * vel.z);
            float curFpa = speed > 5f ? Mathf.Atan2(vel.y, Mathf.Max(horizSpd, 0.01f)) * Mathf.Rad2Deg : pitchDeg;

            ControlInputs inputs = aircraft.GetInputs();

            _samples.Add(new FlightTelemetrySample
            {
                t = Round2(elapsedSec),
                phase = phaseName,
                relEast = Round1(relAirfield.x),
                relNorth = Round1(relAirfield.z),
                relUp = Round1(relAirfield.y),
                alongTrack = Round1(alongTrack),
                crossTrack = Round1(crossTrack),
                msl = Round1(aircraft.GlobalPosition().y),
                agl = Round1(agl),
                speed = Round1(speed),
                fwdSpeed = Round1(fwdSpeed),
                vs = Round2(vs),
                hdg = Round1(hdgDeg),
                pitch = Round1(pitchDeg),
                roll = Round1(bankDeg),
                aoa = Round1(aoaDeg),
                g = Round2(aircraft.gForce),
                distToTd = Round1(distToTd),
                tgtSpeed = Round1(tool != null ? tool.LiveTargetSpeed : 0f),
                gsErr = Round1(gsErr),
                fpa = Round2(curFpa),
                cmdFpa = Round2(tool != null ? tool.LiveCommandedFpaDeg : 0f),
                activeGs = Round2(tool != null ? tool.LiveActiveGlideSlopeDeg : 0f),
                thr = Round2(inputs != null ? inputs.throttle : 0f),
                brk = Round2(inputs != null ? inputs.brake : 0f),
                ax1 = Round2(inputs != null ? inputs.customAxis1 : 1f),
                rev = tool != null && tool.ReverseThrustActiveNow,
                gear = aircraft.gearState.ToString(),
                hover = aircraft.IsAutoHoverEnabled(),
                pCmd = Round2(inputs != null ? inputs.pitch : 0f),
                rCmd = Round2(inputs != null ? inputs.roll : 0f),
                yCmd = Round2(inputs != null ? inputs.yaw : 0f)
            });
        }

        public FlightTelemetrySummary FinalizeAndWrite(
            float elapsedSec,
            string outcome,
            string outcomeDetail,
            Aircraft aircraft,
            AutoLandingTool tool,
            string outputDirectory)
        {
            if (aircraft != null)
            {
                Tick(elapsedSec, outcome, aircraft, tool, forceSample: true);
            }

            float? stopAlong = null;
            float? stopCross = null;
            bool? stopOnRw = null;
            float? rolloutDist = null;
            float detachedRatio = 0f;

            if (aircraft != null)
            {
                try
                {
                    if (aircraft.partDamageTracker != null)
                        detachedRatio = aircraft.partDamageTracker.GetDetachedRatio();
                }
                catch { }

                Transform xform = AircraftHelper.GetControlTransform(aircraft);
                if (xform != null)
                {
                    Vector3 tdLocal = _hasCachedActiveTarget
                        ? _lastTdLocal
                        : _referenceAnchorLocal;
                    Vector3 apprDir = _hasCachedActiveTarget
                        ? _lastApprDir
                        : DirFromHeading(_params.airfieldHeadingDeg);
                    Vector3 apprRight = Vector3.Cross(Vector3.up, apprDir).normalized;
                    Vector3 rel = xform.position - tdLocal;
                    stopAlong = Round1(Vector3.Dot(rel, apprDir));
                    stopCross = Round1(Vector3.Dot(rel, apprRight));
                    stopOnRw = CheckOnRunway(aircraft, tool);

                    if (_touchdownRecorded)
                    {
                        Vector3 d = xform.position - _touchdownLocalPos;
                        d.y = 0f;
                        rolloutDist = Round1(d.magnitude);
                    }
                }
            }

            float? stopTime = outcome == "Completed" ? (float?)Round2(elapsedSec) : null;
            float? flightAfterEngage = (_engageTimeSec >= 0f && _tdTimeSec.HasValue)
                ? (float?)Round2(_tdTimeSec.Value - _engageTimeSec)
                : null;
            float? rolloutTime = (_tdTimeSec.HasValue && stopTime.HasValue)
                ? (float?)Round2(stopTime.Value - _tdTimeSec.Value)
                : null;

            string chosenAf = !string.IsNullOrEmpty(_lastChosenAirfieldName)
                ? _lastChosenAirfieldName
                : (!string.IsNullOrEmpty(tool?.TargetAirbaseName) ? tool.TargetAirbaseName : _params.airfieldDisplayName);
            string chosenRw = !string.IsNullOrEmpty(_lastChosenRunwayName)
                ? _lastChosenRunwayName
                : (!string.IsNullOrEmpty(_params.selectedRunwayName) ? _params.selectedRunwayName : "");

            FinalSummary = new FlightTelemetrySummary
            {
                outcome = outcome,
                outcomeDetail = outcomeDetail,
                chosenAirfield = chosenAf,
                chosenRunway = chosenRw,
                usedVerticalLanding = tool != null && tool.UsingVerticalLanding,
                totalDurationSec = Round2(elapsedSec),
                engageTimeSec = Round2(_engageTimeSec),
                touchdownTimeSec = _tdTimeSec.HasValue ? (float?)Round2(_tdTimeSec.Value) : null,
                stopTimeSec = stopTime,
                flightTimeAfterEngageSec = flightAfterEngage,
                rolloutTimeSec = rolloutTime,
                rolloutDistanceM = rolloutDist,
                touchdownSpeedMps = _tdSpeed.HasValue ? (float?)Round1(_tdSpeed.Value) : null,
                touchdownSinkRateMps = _tdSinkRate.HasValue ? (float?)Round2(_tdSinkRate.Value) : null,
                touchdownPitchDeg = _tdPitch.HasValue ? (float?)Round1(_tdPitch.Value) : null,
                touchdownRollDeg = _tdRoll.HasValue ? (float?)Round1(_tdRoll.Value) : null,
                touchdownAlongTrackM = _tdAlongTrack.HasValue ? (float?)Round1(_tdAlongTrack.Value) : null,
                touchdownCrossTrackM = _tdCrossTrack.HasValue ? (float?)Round1(_tdCrossTrack.Value) : null,
                touchdownOnRunway = _tdOnRunway,
                stopAlongTrackM = stopAlong,
                stopCrossTrackM = stopCross,
                stopOnRunway = stopOnRw,
                maxGForce = Round2(_maxGForce),
                minAirborneSpeedMps = _minAirborneSpeed < 1e6f ? Round1(_minAirborneSpeed) : 0f,
                maxBankDeg = Round1(_maxBankDeg),
                maxAoADeg = Round1(_maxAoADeg),
                detachedPartRatio = Round3(detachedRatio),
                goAroundCount = _goAroundCount,
                sampleCount = _samples.Count
            };

            var report = new FlightTelemetryReport
            {
                generatedUtc = DateTime.UtcNow.ToString("o"),
                missionName = MissionManager.CurrentMission != null ? MissionManager.CurrentMission.Name : "Unknown",
                parameters = _params,
                summary = FinalSummary,
                phaseTransitions = _phaseEvents,
                samples = _samples
            };

            try
            {
                Directory.CreateDirectory(outputDirectory);
                string safeId = SanitizeFilename(string.IsNullOrEmpty(_params.testId)
                    ? $"autoland_{DateTime.UtcNow:yyyyMMdd_HHmmss}"
                    : _params.testId);
                string filePath = Path.Combine(outputDirectory, safeId + ".json");
                string json = JsonConvert.SerializeObject(report, Formatting.Indented);
                File.WriteAllText(filePath, json, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
                WrittenFilePath = filePath;
            }
            catch (Exception ex)
            {
                VariousUtilitiesPlugin.Log?.LogError($"Failed to write telemetry JSON: {ex}");
            }

            return FinalSummary;
        }

        private bool? CheckOnRunway(Aircraft aircraft, AutoLandingTool tool)
        {
            if (aircraft == null)
                return null;

            Airbase.Runway rw = tool != null && tool.TargetRunway.HasValue
                ? tool.TargetRunway.Value.Runway
                : _lastChosenRunwayObj;
            if (rw != null)
            {
                try { return rw.AircraftOnRunway(aircraft); }
                catch { }
            }

            if (_referenceAirbase != null && _referenceAirbase.runways != null)
            {
                for (int i = 0; i < _referenceAirbase.runways.Length; i++)
                {
                    try
                    {
                        if (_referenceAirbase.runways[i] != null && _referenceAirbase.runways[i].AircraftOnRunway(aircraft))
                            return true;
                    }
                    catch { }
                }
                return false;
            }

            return null;
        }

        public static float HeadingFromDir(Vector3 dir)
        {
            float hdg = Mathf.Atan2(dir.x, dir.z) * Mathf.Rad2Deg;
            hdg %= 360f;
            if (hdg < 0f) hdg += 360f;
            return hdg;
        }

        public static Vector3 DirFromHeading(float headingDeg)
        {
            float rad = headingDeg * Mathf.Deg2Rad;
            return new Vector3(Mathf.Sin(rad), 0f, Mathf.Cos(rad)).normalized;
        }

        private static float Round1(float v) => float.IsFinite(v) ? Mathf.Round(v * 10f) / 10f : 0f;
        private static float Round2(float v) => float.IsFinite(v) ? Mathf.Round(v * 100f) / 100f : 0f;
        private static float Round3(float v) => float.IsFinite(v) ? Mathf.Round(v * 1000f) / 1000f : 0f;

        private static string SanitizeFilename(string name)
        {
            char[] invalid = Path.GetInvalidFileNameChars();
            var sb = new StringBuilder(name.Length);
            for (int i = 0; i < name.Length; i++)
            {
                char c = name[i];
                sb.Append(Array.IndexOf(invalid, c) >= 0 ? '_' : c);
            }
            return sb.ToString();
        }
    }
}
