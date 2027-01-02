using System;
using System.Collections.Generic;
using UnityEngine;

namespace VariousUtilities.Tools
{
    internal sealed class AirfieldCandidate
    {
        public Airbase Airbase;
        public string DisplayName;
        public float DistanceMeters;
        public float SignedBearingDeg;
        public float AbsBearingDeg;
        public bool IsInForwardView;
        public bool IsOnScreen;
        public bool IsCarrier;
        public bool IsFriendly;
        public bool HasSuitableRunway;
        public bool HasVerticalPad;
        public Airbase.Runway.RunwayUsage? BestRunway;
        public Airbase.VerticalLandingPoint BestVerticalPoint;

        public Vector3 GetAnchorLocalPosition()
        {
            if (BestVerticalPoint != null && BestVerticalPoint.point != null)
                return BestVerticalPoint.point.position;
            if (BestRunway.HasValue)
                return BestRunway.Value.GetTouchdownPoint().ToLocalPosition();
            if (Airbase != null && Airbase.center != null)
                return Airbase.center.position;
            return Airbase != null ? Airbase.transform.position : Vector3.zero;
        }
    }

    internal static class AirfieldSelector
    {
        private static readonly HashSet<Airbase> SeenAirbases = new HashSet<Airbase>();

        public static string GetAirbaseDisplayName(Airbase airbase)
        {
            if (airbase == null)
                return "Unknown Airfield";

            try
            {
                if (airbase.SavedAirbase != null)
                {
                    if (!string.IsNullOrEmpty(airbase.SavedAirbase.DisplayName))
                        return airbase.SavedAirbase.DisplayName;
                    if (!string.IsNullOrEmpty(airbase.SavedAirbase.UniqueName))
                        return airbase.SavedAirbase.UniqueName;
                }
            }
            catch { }

            if (airbase.TryGetAttachedUnit(out Unit attached) && attached != null)
            {
                if (!string.IsNullOrEmpty(attached.unitName))
                    return attached.unitName;
            }

            return !string.IsNullOrEmpty(airbase.name) ? airbase.name : "Airfield";
        }

        /// <summary>
        /// Scans all valid airfields and returns those strictly in view in front of the aircraft,
        /// ordered by closest distance first (NOT 360-degree radius).
        /// </summary>
        public static void FindCandidatesInFront(
            Aircraft aircraft,
            bool wantVertical,
            LandingMethod method,
            bool hasReverseThrust,
            float forwardViewHalfAngleDeg,
            float maxRangeMeters,
            bool friendlyOnly,
            List<AirfieldCandidate> outInFront,
            List<AirfieldCandidate> outAllSuitable = null)
        {
            outInFront.Clear();
            outAllSuitable?.Clear();

            if (aircraft == null)
                return;

            Transform xform = AircraftHelper.GetControlTransform(aircraft);
            if (xform == null)
                return;

            Vector3 acPos = xform.position;
            Vector3 fwdFlat = new Vector3(xform.forward.x, 0f, xform.forward.z);
            if (fwdFlat.sqrMagnitude < 0.0001f)
            {
                fwdFlat = Vector3.forward;
            }
            fwdFlat.Normalize();

            AircraftParameters parms = aircraft.GetAircraftParameters();
            float massRatio = ComputeMassRatio(aircraft);
            float baseLandingSpeed = parms != null && parms.landingSpeed > 10f ? parms.landingSpeed : 45f;
            float adjustedLandingSpeed = Mathf.Sqrt(massRatio) * baseLandingSpeed;
            float takeoffDist = parms != null && parms.takeoffDistance > 0f ? parms.takeoffDistance : 350f;
            bool hasTailHook = false;
            try
            {
                hasTailHook = aircraft.weaponManager != null && aircraft.weaponManager.HasTailHook();
            }
            catch { }

            // Short landing can safely accept slightly shorter strips (especially with reverse thrust)
            float minRunwayLength = wantVertical
                ? (aircraft.definition != null ? aircraft.definition.length : 25f)
                : (method == LandingMethod.Short
                    ? takeoffDist * (hasReverseThrust ? 0.65f : 0.78f)
                    : takeoffDist);

            RunwayQuery runwayQuery = new RunwayQuery
            {
                RunwayType = RunwayQueryType.Landing,
                MinSize = minRunwayLength,
                LandingSpeed = wantVertical ? 0f : adjustedLandingSpeed,
                TailHook = hasTailHook
            };

            RunwayQuery verticalQuery = new RunwayQuery
            {
                RunwayType = RunwayQueryType.Vertical,
                MinSize = Mathf.Max(aircraft.maxRadius * 0.85f, 8f)
            };

            SeenAirbases.Clear();
            if (aircraft.NetworkHQ != null)
            {
                try
                {
                    foreach (Airbase ab in aircraft.NetworkHQ.GetAirbases())
                    {
                        if (ab != null) SeenAirbases.Add(ab);
                    }
                }
                catch { }
            }

            foreach (Airbase ab in FactionRegistry.airbaseLookup.Values)
            {
                if (ab != null) SeenAirbases.Add(ab);
            }

            Camera mainCam = Camera.main;
            float minForwardDist = wantVertical ? 0f : 140f;

            foreach (Airbase ab in SeenAirbases)
            {
                if (ab == null || ab.disabled || ab.UnitDestroyed())
                    continue;

                bool isFriendly = aircraft.NetworkHQ == null || ab.CurrentHQ == null || ab.CurrentHQ == aircraft.NetworkHQ;
                if (friendlyOnly && !isFriendly)
                    continue;

                Airbase.Runway.RunwayUsage? bestRunway = SelectBestRunway(ab, aircraft, xform, runwayQuery, wantVertical, method);
                Airbase.VerticalLandingPoint bestVlp = wantVertical ? SelectBestVerticalPoint(ab, aircraft, xform, verticalQuery) : null;

                bool hasSuitableRunway = bestRunway.HasValue;
                bool hasVerticalPad = bestVlp != null;

                // Vertical-capable aircraft can land on either a VLP or a runway deck;
                // fixed-wing aircraft require a suitable runway.
                if (wantVertical)
                {
                    if (!hasVerticalPad && !hasSuitableRunway)
                        continue;
                }
                else
                {
                    if (!hasSuitableRunway)
                        continue;
                }

                Vector3 targetPos = GetRepresentativePosition(ab, bestRunway, bestVlp, wantVertical);
                Vector3 delta = targetPos - acPos;
                Vector3 deltaFlat = new Vector3(delta.x, 0f, delta.z);
                float horizDist = deltaFlat.magnitude;

                if (horizDist > maxRangeMeters)
                    continue;

                float signedBearing = 0f;
                if (horizDist > 1f)
                {
                    signedBearing = Vector3.SignedAngle(fwdFlat, deltaFlat / horizDist, Vector3.up);
                }
                float absBearing = Mathf.Abs(signedBearing);

                bool isOnScreen = false;
                if (mainCam != null)
                {
                    Vector3 vp = mainCam.WorldToViewportPoint(targetPos);
                    isOnScreen = vp.z > 0f && vp.x >= -0.05f && vp.x <= 1.05f && vp.y >= -0.05f && vp.y <= 1.05f;
                }

                // "Closest one not in radius but in view in front of aircraft":
                // Must lie within the forward view cone ahead of the aircraft nose (and beyond minForwardDist for fixed-wing).
                bool inForwardCone = absBearing <= forwardViewHalfAngleDeg && horizDist >= minForwardDist;

                var candidate = new AirfieldCandidate
                {
                    Airbase = ab,
                    DisplayName = GetAirbaseDisplayName(ab),
                    DistanceMeters = horizDist,
                    SignedBearingDeg = signedBearing,
                    AbsBearingDeg = absBearing,
                    IsInForwardView = inForwardCone,
                    IsOnScreen = isOnScreen,
                    IsCarrier = ab.AttachedAirbase,
                    IsFriendly = isFriendly,
                    HasSuitableRunway = hasSuitableRunway,
                    HasVerticalPad = hasVerticalPad,
                    BestRunway = bestRunway,
                    BestVerticalPoint = bestVlp
                };

                outAllSuitable?.Add(candidate);
                if (inForwardCone)
                {
                    outInFront.Add(candidate);
                }
            }

            // Closest first!
            outInFront.Sort((a, b) => a.DistanceMeters.CompareTo(b.DistanceMeters));
            outAllSuitable?.Sort((a, b) => a.DistanceMeters.CompareTo(b.DistanceMeters));
        }

        /// <summary>
        /// Chooses the optimal runway and approach direction (Start->End or End->Start)
        /// that gives the most direct straight-in alignment from the aircraft's current position and heading.
        /// </summary>
        public static Airbase.Runway.RunwayUsage? SelectBestRunway(
            Airbase airbase,
            Aircraft aircraft,
            Transform aircraftXform,
            RunwayQuery query,
            bool allowAnyLevelForVertical,
            LandingMethod method)
        {
            if (airbase == null || airbase.runways == null || airbase.runways.Length == 0)
                return null;

            Vector3 acPos = aircraftXform.position;
            Vector3 fwdFlat = new Vector3(aircraftXform.forward.x, 0f, aircraftXform.forward.z);
            if (fwdFlat.sqrMagnitude < 0.0001f) fwdFlat = Vector3.forward;
            fwdFlat.Normalize();

            Vector3 wind = Vector3.zero;
            try
            {
                if (NetworkSceneSingleton<LevelInfo>.i != null)
                {
                    wind = NetworkSceneSingleton<LevelInfo>.i.GetWind(aircraft.GlobalPosition());
                    wind.y = 0f;
                }
            }
            catch { }

            Airbase.Runway bestRunway = null;
            bool bestReverse = false;
            float bestScore = float.MaxValue;

            for (int i = 0; i < airbase.runways.Length; i++)
            {
                Airbase.Runway rw = airbase.runways[i];
                if (rw == null || rw.Start == null || rw.End == null || !rw.Landing)
                    continue;

                bool suitable = rw.IsSuitable(query);
                if (!suitable)
                {
                    if (allowAnyLevelForVertical && rw.IsLevel() && rw.Length > 30f)
                    {
                        suitable = true;
                    }
                    else if (method == LandingMethod.Short && rw.IsLevel() && rw.Length >= Mathf.Max(query.MinSize * 0.85f, 200f))
                    {
                        suitable = true;
                    }
                }

                if (!suitable)
                    continue;

                int dirCount = rw.Reversable ? 2 : 1;
                for (int d = 0; d < dirCount; d++)
                {
                    bool reverse = d == 1;
                    Transform thresh = reverse ? rw.End : rw.Start;
                    Vector3 rwDir = rw.GetDirection(reverse);
                    rwDir.y = 0f;
                    if (rwDir.sqrMagnitude < 0.001f)
                        continue;
                    rwDir.Normalize();

                    Vector3 toThresh = thresh.position - acPos;
                    toThresh.y = 0f;
                    float distToThresh = toThresh.magnitude;
                    Vector3 toThreshDir = distToThresh > 1f ? toThresh / distToThresh : rwDir;

                    // Angle between line-of-sight to threshold and landing direction:
                    // 0 deg = straight-in behind threshold; 180 deg = on wrong side of threshold
                    float interceptAngle = Vector3.Angle(toThreshDir, rwDir);
                    float headingDiff = Vector3.Angle(fwdFlat, rwDir);

                    float score = interceptAngle * 1.35f + headingDiff * 0.45f;

                    // Prefer landing into headwind slightly
                    if (wind.sqrMagnitude > 1f)
                    {
                        float tailwindComponent = Vector3.Dot(wind.normalized, rwDir);
                        score += tailwindComponent * 8f;
                    }

                    // Slight preference for longer runways (especially in Fast mode)
                    float lengthWeight = method == LandingMethod.Fast ? 0.008f : 0.004f;
                    score -= Mathf.Min(rw.Length, 2500f) * lengthWeight;

                    // Slight preference for arrestor deck if aircraft has tailhook
                    if (query.TailHook && rw.Arrestor)
                    {
                        score -= 10f;
                    }

                    if (score < bestScore)
                    {
                        bestScore = score;
                        bestRunway = rw;
                        bestReverse = reverse;
                    }
                }
            }

            if (bestRunway != null)
            {
                return new Airbase.Runway.RunwayUsage(bestRunway, bestReverse);
            }
            return null;
        }

        public static Airbase.VerticalLandingPoint SelectBestVerticalPoint(
            Airbase airbase,
            Aircraft aircraft,
            Transform aircraftXform,
            RunwayQuery verticalQuery)
        {
            if (airbase == null || airbase.verticalLandingPoints == null || airbase.verticalLandingPoints.Length == 0)
                return null;

            Airbase.VerticalLandingPoint best = null;
            float bestScore = float.MaxValue;
            Vector3 acPos = aircraftXform.position;

            for (int i = 0; i < airbase.verticalLandingPoints.Length; i++)
            {
                Airbase.VerticalLandingPoint vlp = airbase.verticalLandingPoints[i];
                if (vlp == null || vlp.point == null || !vlp.IsAvailable())
                    continue;

                // Accept if suitable or reasonably large (>= 20m)
                bool suitable = vlp.IsSuitable(verticalQuery) || vlp.size >= 20f;
                if (!suitable)
                    continue;

                float dist = Vector3.Distance(acPos, vlp.point.position);
                float angle = vlp.GetAngle(aircraftXform);
                bool occupied = false;
                try
                {
                    occupied = vlp.IsOccupied(aircraft);
                }
                catch { }

                float score = dist * 0.02f + angle + (occupied ? 500f : 0f);
                if (score < bestScore)
                {
                    bestScore = score;
                    best = vlp;
                }
            }

            return best;
        }

        private static Vector3 GetRepresentativePosition(
            Airbase ab,
            Airbase.Runway.RunwayUsage? bestRunway,
            Airbase.VerticalLandingPoint bestVlp,
            bool wantVertical)
        {
            if (wantVertical && bestVlp != null && bestVlp.point != null)
                return bestVlp.point.position;
            if (bestRunway.HasValue)
                return bestRunway.Value.GetTouchdownPoint().ToLocalPosition();
            if (ab.center != null)
                return ab.center.position;
            return ab.transform.position;
        }

        public static float ComputeMassRatio(Aircraft aircraft)
        {
            if (aircraft == null)
                return 0.8f;

            try
            {
                float maxWeight = aircraft.definition != null && aircraft.definition.aircraftInfo != null
                    ? aircraft.definition.aircraftInfo.maxWeight
                    : 0f;
                if (maxWeight > 100f)
                {
                    return Mathf.Clamp(aircraft.GetMass() / maxWeight, 0.35f, 1.15f);
                }
            }
            catch { }

            return 0.8f;
        }
    }
}
