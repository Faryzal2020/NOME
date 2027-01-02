using UnityEngine;

namespace VariousUtilities.Tools
{
    internal struct SurfaceLandingPrediction
    {
        public bool Valid;
        public GlobalPosition TouchdownGlobal;
        public Vector3 LandingDirFlat;
        public float HorizontalDistanceMeters;
        public float GroundMsl;
        public float MaxSlopeDeg;
        public float VerifiedRolloutLength;
        public float RecommendedGlideSlope;
        public string SurfaceDescription;
        public string FailureReason;
    }

    /// <summary>
    /// Predicts the earliest safe touchdown point on any landable surface in front of the aircraft
    /// based on current altitude, speed, descent/braking envelope, and forward terrain geometry.
    /// Prioritizes dead-ahead flat surfaces first so flat terrain below in front is always locked reliably.
    /// </summary>
    internal static class SurfaceLandingPredictor
    {
        private static readonly float[] SearchAzimuthOffsetsDeg = { 0f, 8f, -8f, 16f, -16f };

        public static SurfaceLandingPrediction PredictEarliestSurfaceAhead(
            Aircraft aircraft,
            bool wantVertical,
            LandingMethod method,
            bool hasReverseThrust)
        {
            var result = new SurfaceLandingPrediction
            {
                Valid = false,
                FailureReason = "No landable surface ahead"
            };

            if (aircraft == null)
                return result;

            Transform xform = AircraftHelper.GetControlTransform(aircraft);
            Rigidbody rb = aircraft.CockpitRB() ?? aircraft.rb;
            if (xform == null || rb == null)
                return result;

            Vector3 acPos = xform.position;
            Vector3 vel = rb.linearVelocity;
            Vector3 velFlat = new Vector3(vel.x, 0f, vel.z);
            float horizSpeed = velFlat.magnitude;

            Vector3 baseFwdFlat = horizSpeed > 22f
                ? velFlat / horizSpeed
                : new Vector3(xform.forward.x, 0f, xform.forward.z).normalized;
            if (baseFwdFlat.sqrMagnitude < 0.0001f)
            {
                baseFwdFlat = Vector3.forward;
            }

            AircraftParameters parms = aircraft.GetAircraftParameters();
            float spawnOffsetY = aircraft.definition != null ? aircraft.definition.spawnOffset.y : 2f;
            float massRatio = AirfieldSelector.ComputeMassRatio(aircraft);
            float baseLandingSpeed = parms != null && parms.landingSpeed > 15f ? parms.landingSpeed : 50f;
            float adjustedLandingSpeed = Mathf.Sqrt(massRatio) * baseLandingSpeed;
            float baseShort = parms != null && parms.shortLandingSpeed > 10f ? parms.shortLandingSpeed : baseLandingSpeed * 0.80f;
            float adjustedShortSpeed = Mathf.Clamp(Mathf.Sqrt(massRatio) * baseShort, adjustedLandingSpeed * 0.72f, adjustedLandingSpeed * 0.92f);

            bool isFast = method == LandingMethod.Fast;
            float targetTdSpeed = isFast ? adjustedLandingSpeed * 1.08f : adjustedShortSpeed;
            float curSpeed = vel.magnitude;

            // Compute horizontal speed-bleed distance and max safe glideslope gradient
            float maxGlideSlope;
            float speedBleedDist;
            float flareMargin;
            float requiredRollout;
            float maxScanDist;
            float stepDist;

            if (wantVertical)
            {
                maxGlideSlope = isFast ? 0.65f : 0.45f; // steeper vertical descent allowed
                if (horizSpeed < 18f)
                {
                    speedBleedDist = Mathf.Max(horizSpeed * 1.1f, 0f);
                    flareMargin = 5f;
                }
                else
                {
                    float aVtol = isFast ? 3.2f : 1.9f;
                    speedBleedDist = (horizSpeed * horizSpeed) / (2f * aVtol);
                    flareMargin = 55f;
                }
                requiredRollout = 0f;
                maxScanDist = 8000f;
                stepDist = horizSpeed < 25f ? 20f : 40f;
            }
            else
            {
                maxGlideSlope = isFast ? 0.112f : 0.068f; // ~6.4 deg Fast, ~3.9 deg Short
                float aDecel = hasReverseThrust
                    ? (isFast ? 4.6f : 4.0f)
                    : (isFast ? 2.5f : 2.0f);
                speedBleedDist = curSpeed > targetTdSpeed
                    ? (curSpeed * curSpeed - targetTdSpeed * targetTdSpeed) / (2f * aDecel)
                    : 0f;

                // If already very low & slow, allow landing almost immediately ahead
                bool veryLowAndSlow = aircraft.radarAlt < 20f && curSpeed < adjustedLandingSpeed * 1.25f;
                flareMargin = veryLowAndSlow ? 90f : (isFast ? 170f : 260f);

                // Required clear flat rollout length after touchdown
                float baseRollout = (targetTdSpeed * targetTdSpeed) / (hasReverseThrust ? 18f : 11f);
                requiredRollout = isFast
                    ? Mathf.Clamp(baseRollout * 1.15f, 320f, 650f)
                    : Mathf.Clamp(baseRollout * 0.85f, 220f, 450f);

                maxScanDist = Mathf.Clamp(Mathf.Max(speedBleedDist, aircraft.radarAlt / Mathf.Max(maxGlideSlope, 0.05f)) + 6000f, 8000f, 24000f);
                stepDist = 80f;
            }

            // Pass 1: Strict flat surface check (dead ahead first, then slight fan offsets if blocked)
            float strictSlope = wantVertical ? 12f : 8f;
            if (TryScanPasses(
                acPos, baseFwdFlat, spawnOffsetY, wantVertical, maxGlideSlope, speedBleedDist,
                flareMargin, requiredRollout, maxScanDist, stepDist, strictSlope, "Flat Surface", out SurfaceLandingPrediction strictResult))
            {
                return strictResult;
            }

            // Pass 2: Slightly relaxed gentle-slope check if no dead-flat strip was found
            float relaxedSlope = wantVertical ? 18f : 13.5f;
            if (TryScanPasses(
                acPos, baseFwdFlat, spawnOffsetY, wantVertical, maxGlideSlope, speedBleedDist,
                flareMargin, requiredRollout * 0.75f, maxScanDist, stepDist, relaxedSlope, "Gentle Slope", out SurfaceLandingPrediction relaxedResult))
            {
                return relaxedResult;
            }

            result.FailureReason = "No clear dry land surface ahead (water or steep terrain)";
            return result;
        }

        private static bool TryScanPasses(
            Vector3 acPos,
            Vector3 baseFwdFlat,
            float spawnOffsetY,
            bool wantVertical,
            float maxGlideSlope,
            float speedBleedDist,
            float flareMargin,
            float requiredRollout,
            float maxScanDist,
            float stepDist,
            float maxSlopeDeg,
            string descLabel,
            out SurfaceLandingPrediction best)
        {
            best = default;

            // Check azimuth offsets in priority order: 0 deg (straight ahead) FIRST!
            // If straight ahead has a valid flat point, take it immediately without deviating laterally.
            for (int a = 0; a < SearchAzimuthOffsetsDeg.Length; a++)
            {
                float azDeg = SearchAzimuthOffsetsDeg[a];
                Vector3 dir = azDeg == 0f
                    ? baseFwdFlat
                    : (Quaternion.AngleAxis(azDeg, Vector3.up) * baseFwdFlat).normalized;

                if (ScanRayForEarliestSurface(
                    acPos, dir, spawnOffsetY, wantVertical, maxGlideSlope, speedBleedDist,
                    flareMargin, requiredRollout, maxScanDist, stepDist, maxSlopeDeg, descLabel, out SurfaceLandingPrediction hit))
                {
                    best = hit;
                    return true;
                }
            }

            return false;
        }

        private static bool ScanRayForEarliestSurface(
            Vector3 acPos,
            Vector3 dirFlat,
            float spawnOffsetY,
            bool wantVertical,
            float maxGlideSlope,
            float speedBleedDist,
            float flareMargin,
            float requiredRollout,
            float maxScanDist,
            float stepDist,
            float maxSlopeDeg,
            string descLabel,
            out SurfaceLandingPrediction prediction)
        {
            prediction = default;
            float seaY = Datum.LocalSeaY;
            int solidMask = PhysicsLayers.StaticsMask.value | PhysicsLayers.ShipsMask.value;

            // Start scanning close to the theoretical minimum speed-bleed distance so we don't waste raycasts
            float startDist = Mathf.Max(wantVertical ? 10f : 80f, speedBleedDist * 0.75f);
            Vector3 rightFlat = Vector3.Cross(Vector3.up, dirFlat).normalized;

            for (float d = startDist; d <= maxScanDist; d += stepDist)
            {
                Vector3 probeXZ = acPos + dirFlat * d;
                if (!TrySampleSolidDryGround(probeXZ, acPos.y, seaY, solidMask, out Vector3 groundPt, out Vector3 groundNormal))
                    continue;

                // Verify reachability from current altitude and speed
                float heightToLose = Mathf.Max((acPos.y - spawnOffsetY) - groundPt.y, 0f);
                float distForAlt = heightToLose / Mathf.Max(maxGlideSlope, 0.04f);
                float minReachDist = Mathf.Max(distForAlt, speedBleedDist) + flareMargin;
                if (d < minReachDist)
                    continue;

                float tdSlope = Vector3.Angle(groundNormal, Vector3.up);
                if (tdSlope > maxSlopeDeg)
                    continue;

                float maxObservedSlope = tdSlope;

                if (wantVertical)
                {
                    if (!VerifyVerticalPad(groundPt, dirFlat, rightFlat, acPos.y, seaY, solidMask, maxSlopeDeg, ref maxObservedSlope))
                        continue;
                }
                else
                {
                    float effectiveGs = Mathf.Clamp(heightToLose / Mathf.Max(d, 100f), 0.035f, maxGlideSlope);
                    if (!VerifyFixedWingStrip(groundPt, dirFlat, rightFlat, requiredRollout, effectiveGs, acPos.y, seaY, solidMask, maxSlopeDeg, ref maxObservedSlope))
                        continue;
                }

                float actualGlideSlope = Mathf.Clamp(heightToLose / Mathf.Max(d, 100f), 0.04f, maxGlideSlope);
                prediction = new SurfaceLandingPrediction
                {
                    Valid = true,
                    TouchdownGlobal = groundPt.ToGlobalPosition(),
                    LandingDirFlat = dirFlat,
                    HorizontalDistanceMeters = d,
                    GroundMsl = groundPt.y - seaY,
                    MaxSlopeDeg = maxObservedSlope,
                    VerifiedRolloutLength = requiredRollout,
                    RecommendedGlideSlope = actualGlideSlope,
                    SurfaceDescription = wantVertical ? "Flat VTOL Spot" : descLabel,
                    FailureReason = null
                };
                return true;
            }

            return false;
        }

        private static bool VerifyVerticalPad(
            Vector3 centerPt,
            Vector3 dirFlat,
            Vector3 rightFlat,
            float acY,
            float seaY,
            int solidMask,
            float maxSlopeDeg,
            ref float maxObservedSlope)
        {
            const float padRadius = 15f;
            Vector3[] offsets =
            {
                dirFlat * padRadius,
                -dirFlat * padRadius,
                rightFlat * padRadius,
                -rightFlat * padRadius
            };

            float minY = centerPt.y;
            float maxY = centerPt.y;

            for (int i = 0; i < offsets.Length; i++)
            {
                if (!TrySampleSolidDryGround(centerPt + offsets[i], acY, seaY, solidMask, out Vector3 pt, out Vector3 normal))
                    return false;

                float slope = Vector3.Angle(normal, Vector3.up);
                if (slope > maxSlopeDeg + 3f)
                    return false;

                if (slope > maxObservedSlope) maxObservedSlope = slope;
                if (pt.y < minY) minY = pt.y;
                if (pt.y > maxY) maxY = pt.y;
            }

            // Pad must not have a sudden cliff or obstacle edge (>2.4m height jump across 30m)
            return (maxY - minY) <= 2.4f;
        }

        private static bool VerifyFixedWingStrip(
            Vector3 tdPt,
            Vector3 dirFlat,
            Vector3 rightFlat,
            float requiredRollout,
            float glideSlope,
            float acY,
            float seaY,
            int solidMask,
            float maxSlopeDeg,
            ref float maxObservedSlope)
        {
            // 1. Verify forward rollout strip (5 segments) for dryness, flatness, and no cliffs/buildings
            const int segments = 5;
            float segLen = requiredRollout / segments;
            float prevY = tdPt.y;

            for (int i = 1; i <= segments; i++)
            {
                Vector3 samplePos = tdPt + dirFlat * (segLen * i);
                if (!TrySampleSolidDryGround(samplePos, acY, seaY, solidMask, out Vector3 pt, out Vector3 normal))
                    return false;

                float slope = Vector3.Angle(normal, Vector3.up);
                if (slope > maxSlopeDeg + 2.5f)
                    return false;
                if (slope > maxObservedSlope) maxObservedSlope = slope;

                // Reject sudden elevation steps (buildings, embankments, ditches, cliffs)
                float stepGrad = Mathf.Abs(pt.y - prevY) / Mathf.Max(segLen, 1f);
                if (stepGrad > 0.13f)
                    return false;

                prevY = pt.y;
            }

            // 2. Verify lateral wingspan clearance at touchdown and mid-rollout (±22m)
            const float halfWidth = 22f;
            for (int k = 0; k < 2; k++)
            {
                Vector3 basePt = tdPt + dirFlat * (k == 0 ? 0f : requiredRollout * 0.45f);
                if (!TrySampleSolidDryGround(basePt + rightFlat * halfWidth, acY, seaY, solidMask, out Vector3 ptR, out _))
                    return false;
                if (!TrySampleSolidDryGround(basePt - rightFlat * halfWidth, acY, seaY, solidMask, out Vector3 ptL, out _))
                    return false;

                if (Mathf.Abs(ptR.y - ptL.y) > 5.0f)
                    return false;
            }

            // 3. Verify final glideslope approach corridor immediately before touchdown is free of ridges/buildings
            Vector3 approachCheckStart = tdPt - dirFlat * 260f + Vector3.up * (260f * glideSlope + 14f);
            Vector3 approachCheckEnd = tdPt + Vector3.up * 7f;
            if (Physics.Linecast(approachCheckStart, approachCheckEnd, solidMask))
                return false;

            return true;
        }

        private static bool TrySampleSolidDryGround(
            Vector3 probeLocalPos,
            float refAcY,
            float seaY,
            int solidMask,
            out Vector3 hitPoint,
            out Vector3 hitNormal)
        {
            hitPoint = Vector3.zero;
            hitNormal = Vector3.up;

            float topY = Mathf.Max(refAcY, seaY) + 3500f;
            Vector3 start = new Vector3(probeLocalPos.x, topY, probeLocalPos.z);
            Vector3 end = new Vector3(probeLocalPos.x, seaY - 25f, probeLocalPos.z);

            if (!Physics.Linecast(start, end, out RaycastHit hit, solidMask))
                return false;

            // Reject ocean / sea-level water
            if (hit.point.y <= seaY + 0.4f)
                return false;

            // Reject inland lakes / water blocks
            try
            {
                if (WaterManager.IsUnderWater(hit.point + Vector3.up * 0.35f))
                    return false;
            }
            catch { }

            hitPoint = hit.point;
            hitNormal = hit.normal;
            return true;
        }
    }
}
