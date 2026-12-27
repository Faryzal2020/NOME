using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.CompilerServices;
using BepInEx;
using BepInEx.Configuration;
using BepInEx.Logging;
using HarmonyLib;
using UnityEngine;

namespace AiGroundAvoidanceNullifierPlugin
{
    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public class AiGroundAvoidanceNullifierPlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.aigroundavoidancenullifier";
        public const string PluginName = "AI Ground Avoidance Nullifier";
        public const string PluginVersion = "1.0.0";

        internal static ManualLogSource Log;
        internal static ConfigEntry<bool> Enabled;
        internal static ConfigEntry<float> GroundRadarAltThreshold;
        internal static ConfigEntry<bool> DebugLogging;

        private Harmony _harmony;

        private static readonly ConditionalWeakTable<Aircraft, LandingGear[]> GearCache =
            new ConditionalWeakTable<Aircraft, LandingGear[]>();

        private static readonly FieldInfo TerrainWarningBounceField =
            AccessTools.Field(typeof(TerrainWarningSystem), "bounceDirection");
        private static readonly FieldInfo TerrainWarningNormalField =
            AccessTools.Field(typeof(TerrainWarningSystem), "surfaceNormal");

        private static readonly FieldInfo AutopilotTerrainWarningField =
            AccessTools.Field(typeof(Autopilot), "terrainWarning");

        private static readonly FieldInfo PlaneFlyAroundFactorField =
            AccessTools.Field(typeof(AutopilotPlane), "flyingAroundTerrainFactor");
        private static readonly FieldInfo PlaneFlyAroundVectorField =
            AccessTools.Field(typeof(AutopilotPlane), "flyAroundVector");

        private static readonly FieldInfo HeloFlyAroundFactorField =
            AccessTools.Field(typeof(AutopilotHelo), "flyingAroundTerrainFactor");
        private static readonly FieldInfo HeloFlyAroundVectorField =
            AccessTools.Field(typeof(AutopilotHelo), "flyAroundVector");

        private static readonly FieldInfo ExclusionCheckerAircraftField =
            AccessTools.Field(typeof(Autopilot.ExclusionZoneChecker), "aircraft");

        private static readonly FieldInfo TakeoffTakenOffField =
            AccessTools.Field(typeof(AIPilotTakeoffState), "takenOff");
        private static readonly FieldInfo LandingModeField =
            AccessTools.Field(typeof(AIPilotLandingState), "landingMode");
        private static readonly FieldInfo ShortLandingTouchedDownField =
            AccessTools.Field(typeof(AIPilotShortLandingState), "touchedDown");
        private static readonly FieldInfo HeloLandingTouchedDownField =
            AccessTools.Field(typeof(AIHeloLandingState), "touchedDown");

        // AIPilotLandingState.LandingMode.Touched_Down == 4
        private const int LandingModeTouchedDown = 4;

        private static readonly Dictionary<int, float> LastDebugLogTime = new Dictionary<int, float>();
        private static int _nullifiedChecks;

        private void Awake()
        {
            Log = Logger;

            Enabled = Config.Bind(
                "General",
                "Enabled",
                true,
                "Nullify AI aircraft terrain/pillar/obstacle avoidance while the aircraft is not airborne.");

            GroundRadarAltThreshold = Config.Bind(
                "General",
                "GroundRadarAltThreshold",
                1.0f,
                "Maximum radar altitude (meters) below which an AI aircraft with gear deployed or in a ground/takeoff state is treated as not airborne.");

            DebugLogging = Config.Bind(
                "Debug",
                "DebugLogging",
                false,
                "Log throttled diagnostic messages whenever ground avoidance is suppressed for an AI aircraft.");

            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(TerrainWarningCheckPatch));
            _harmony.PatchAll(typeof(TerrainWarningGetVectorPatch));
            _harmony.PatchAll(typeof(AutopilotPlaneAutoAimPatch));
            _harmony.PatchAll(typeof(AutopilotHeloAutoAimPatch));
            _harmony.PatchAll(typeof(AutopilotTiltwingAutoAimPatch));
            _harmony.PatchAll(typeof(AutopilotTerrainWaypointPatch));
            _harmony.PatchAll(typeof(ExclusionZoneCheckerPatch));

            Log.LogInfo(
                $"{PluginName} v{PluginVersion} loaded (Enabled={Enabled.Value}, GroundRadarAltThreshold={GroundRadarAltThreshold.Value:F2}m).");
        }

        private void OnDestroy()
        {
            _harmony?.UnpatchSelf();
            LastDebugLogTime.Clear();
        }

        /// <summary>
        /// Returns true when <paramref name="aircraft"/> is a server-authoritative AI aircraft
        /// that is currently on the ground / not airborne (taxiing, aligning/rolling on takeoff,
        /// post-touchdown rollout, or weight on wheels).
        /// Always returns false for player-controlled aircraft and remote clients.
        /// </summary>
        internal static bool IsGroundedAiAircraft(Aircraft aircraft)
        {
            if (Enabled == null || !Enabled.Value || aircraft == null)
            {
                return false;
            }

            // Host-authoritative AI guard (Rule #4: never touch player aircraft or remote clients)
            if (!aircraft.IsServer || aircraft.Player != null)
            {
                return false;
            }

            float threshold = GroundRadarAltThreshold != null ? Mathf.Max(GroundRadarAltThreshold.Value, 0.2f) : 1.0f;

            // 1. Vanilla not-airborne definition: Aircraft.CheckRadarAlt sets airborne = radarAlt > 0.2f
            if (aircraft.radarAlt <= 0.2f)
            {
                return true;
            }

            // 2. Active ground-phase pilot state (immune to transient radarAlt spikes over custom platform seams)
            Pilot primaryPilot = (aircraft.pilots != null && aircraft.pilots.Length > 0) ? aircraft.pilots[0] : null;
            PilotBaseState state = primaryPilot != null ? primaryPilot.currentState : null;

            if (state is AIPilotTaxiState || state is PilotParkedState)
            {
                return true;
            }

            if (state is AIPilotTakeoffState takeoffState)
            {
                bool takenOff = TakeoffTakenOffField != null && (bool)TakeoffTakenOffField.GetValue(takeoffState);
                if (!takenOff || aircraft.radarAlt <= threshold)
                {
                    return true;
                }
            }
            else if (state is AIPilotLandingState landingState)
            {
                if (LandingModeField != null && Convert.ToInt32(LandingModeField.GetValue(landingState)) == LandingModeTouchedDown)
                {
                    return true;
                }
            }
            else if (state is AIPilotShortLandingState shortLandingState)
            {
                if (ShortLandingTouchedDownField != null && (bool)ShortLandingTouchedDownField.GetValue(shortLandingState))
                {
                    return true;
                }
            }
            else if (state is AIHeloTakeoffState)
            {
                if (aircraft.radarAlt <= threshold)
                {
                    return true;
                }
            }
            else if (state is AIHeloLandingState heloLandingState)
            {
                if (HeloLandingTouchedDownField != null && (bool)HeloLandingTouchedDownField.GetValue(heloLandingState))
                {
                    return true;
                }
            }

            // 3. Gear deployed + either within ground radarAlt threshold or physical weight on any wheel
            if (aircraft.gearDeployed)
            {
                if (aircraft.radarAlt <= threshold)
                {
                    return true;
                }

                if (HasWeightOnWheels(aircraft))
                {
                    return true;
                }
            }

            return false;
        }

        private static bool HasWeightOnWheels(Aircraft aircraft)
        {
            if (!GearCache.TryGetValue(aircraft, out LandingGear[] gears))
            {
                gears = aircraft.GetComponentsInChildren<LandingGear>(true);
                GearCache.Add(aircraft, gears);
            }

            if (gears == null || gears.Length == 0)
            {
                return false;
            }

            for (int i = 0; i < gears.Length; i++)
            {
                LandingGear gear = gears[i];
                if (gear != null && gear.WeightOnWheel(0.05f))
                {
                    return true;
                }
            }

            return false;
        }

        internal static void ResetTerrainWarning(TerrainWarningSystem tws)
        {
            if (tws == null)
            {
                return;
            }

            tws.Urgency = 0f;
            TerrainWarningBounceField?.SetValue(tws, Vector3.zero);
            TerrainWarningNormalField?.SetValue(tws, Vector3.up);
        }

        internal static TerrainWarningSystem GetTerrainWarning(Autopilot autopilot)
        {
            if (autopilot == null || AutopilotTerrainWarningField == null)
            {
                return null;
            }

            return AutopilotTerrainWarningField.GetValue(autopilot) as TerrainWarningSystem;
        }

        internal static void ResetPlaneFlyAround(AutopilotPlane autopilot)
        {
            PlaneFlyAroundFactorField?.SetValue(autopilot, 0f);
            PlaneFlyAroundVectorField?.SetValue(autopilot, Vector3.zero);
        }

        internal static void ResetHeloFlyAround(AutopilotHelo autopilot)
        {
            HeloFlyAroundFactorField?.SetValue(autopilot, 0f);
            HeloFlyAroundVectorField?.SetValue(autopilot, Vector3.zero);
        }

        internal static Aircraft GetExclusionCheckerAircraft(Autopilot.ExclusionZoneChecker checker)
        {
            if (checker == null || ExclusionCheckerAircraftField == null)
            {
                return null;
            }

            return ExclusionCheckerAircraftField.GetValue(checker) as Aircraft;
        }

        internal static void LogDebugSuppressed(Aircraft aircraft, string hookName)
        {
            _nullifiedChecks++;
            if (DebugLogging == null || !DebugLogging.Value || aircraft == null)
            {
                return;
            }

            int id = aircraft.GetInstanceID();
            float now = Time.realtimeSinceStartup;
            if (!LastDebugLogTime.TryGetValue(id, out float last) || now - last >= 5f)
            {
                LastDebugLogTime[id] = now;
                Pilot pilot = (aircraft.pilots != null && aircraft.pilots.Length > 0) ? aircraft.pilots[0] : null;
                string stateName = pilot != null ? pilot.GetCurrentState() : "none";
                Log?.LogInfo(
                    $"[{hookName}] Suppressed ground avoidance for '{aircraft.name}' " +
                    $"(state='{stateName}', radarAlt={aircraft.radarAlt:F2}m, speed={aircraft.speed:F1}m/s, total={_nullifiedChecks}).");
            }
        }
    }

    /// <summary>
    /// Primary root-cause fix: TerrainWarningSystem.CheckTerrain casts from
    /// (aircraft.transform.position - transform.up * spawnOffset.y) forward >= 150m on StaticsMask.
    /// Under gear compression on thin custom platforms (Platform_flat), this ray originates at/below
    /// the deck and strikes support pillars (Cylinder2 / columns) underneath the platform, producing
    /// a strong horizontal bounceDirection and rapidly accumulating Urgency that steers the aircraft
    /// sideways off the taxiway/runway.
    /// </summary>
    [HarmonyPatch(typeof(TerrainWarningSystem), nameof(TerrainWarningSystem.CheckTerrain), new[] { typeof(Aircraft), typeof(float) })]
    internal static class TerrainWarningCheckPatch
    {
        private static bool Prefix(TerrainWarningSystem __instance, Aircraft aircraft)
        {
            if (!AiGroundAvoidanceNullifierPlugin.IsGroundedAiAircraft(aircraft))
            {
                return true;
            }

            AiGroundAvoidanceNullifierPlugin.ResetTerrainWarning(__instance);
            AiGroundAvoidanceNullifierPlugin.LogDebugSuppressed(aircraft, "TerrainWarning.CheckTerrain");
            return false;
        }
    }

    /// <summary>
    /// Defense-in-depth: ensures stale TerrainWarningSystem Urgency/bounceDirection from an earlier
    /// flight phase (e.g., landing approach) never leaks a lateral avoidance vector while grounded.
    /// </summary>
    [HarmonyPatch(typeof(TerrainWarningSystem), nameof(TerrainWarningSystem.GetAvoidanceVector), new[] { typeof(Aircraft) })]
    internal static class TerrainWarningGetVectorPatch
    {
        private static bool Prefix(TerrainWarningSystem __instance, Aircraft aircraft, ref Vector3 __result)
        {
            if (!AiGroundAvoidanceNullifierPlugin.IsGroundedAiAircraft(aircraft))
            {
                return true;
            }

            AiGroundAvoidanceNullifierPlugin.ResetTerrainWarning(__instance);
            __result = Vector3.zero;
            return false;
        }
    }

    /// <summary>
    /// Forces ignoreCollisions=true and followTerrain=false for grounded AI fixed-wing aircraft
    /// (covers AIPilotTakeoffState which passes ignoreCollisions=false during runway alignment/roll,
    /// and AIPilotShortLandingState which passes ignoreCollisions=false, followTerrain=true after touchdown).
    /// </summary>
    [HarmonyPatch(
        typeof(AutopilotPlane),
        nameof(AutopilotPlane.AutoAim),
        new[]
        {
            typeof(GlobalPosition),
            typeof(bool),
            typeof(bool),
            typeof(bool),
            typeof(float),
            typeof(float),
            typeof(bool),
            typeof(float),
            typeof(Vector3)
        })]
    internal static class AutopilotPlaneAutoAimPatch
    {
        private static void Prefix(
            AutopilotPlane __instance,
            ref bool ignoreCollisions,
            ref bool followTerrain)
        {
            if (__instance == null || !AiGroundAvoidanceNullifierPlugin.IsGroundedAiAircraft(__instance.aircraft))
            {
                return;
            }

            if (!ignoreCollisions || followTerrain)
            {
                AiGroundAvoidanceNullifierPlugin.LogDebugSuppressed(__instance.aircraft, "AutopilotPlane.AutoAim");
            }

            ignoreCollisions = true;
            followTerrain = false;
            AiGroundAvoidanceNullifierPlugin.ResetTerrainWarning(
                AiGroundAvoidanceNullifierPlugin.GetTerrainWarning(__instance));
            AiGroundAvoidanceNullifierPlugin.ResetPlaneFlyAround(__instance);
        }
    }

    /// <summary>
    /// Disables terrain-following avoidance for grounded AI helicopters.
    /// </summary>
    [HarmonyPatch(
        typeof(AutopilotHelo),
        nameof(AutopilotHelo.AutoAim),
        new[]
        {
            typeof(GlobalPosition),
            typeof(float),
            typeof(Vector3),
            typeof(Vector3),
            typeof(bool)
        })]
    internal static class AutopilotHeloAutoAimPatch
    {
        private static void Prefix(AutopilotHelo __instance, ref bool followTerrain)
        {
            if (__instance == null || !AiGroundAvoidanceNullifierPlugin.IsGroundedAiAircraft(__instance.aircraft))
            {
                return;
            }

            followTerrain = false;
            AiGroundAvoidanceNullifierPlugin.ResetTerrainWarning(
                AiGroundAvoidanceNullifierPlugin.GetTerrainWarning(__instance));
            AiGroundAvoidanceNullifierPlugin.ResetHeloFlyAround(__instance);
            AiGroundAvoidanceNullifierPlugin.LogDebugSuppressed(__instance.aircraft, "AutopilotHelo.AutoAim");
        }
    }

    /// <summary>
    /// Disables terrain-following avoidance for grounded AI tiltwings.
    /// </summary>
    [HarmonyPatch(
        typeof(AutopilotTiltwing),
        nameof(AutopilotTiltwing.AutoAim),
        new[]
        {
            typeof(GlobalPosition),
            typeof(float),
            typeof(Vector3),
            typeof(Vector3),
            typeof(bool)
        })]
    internal static class AutopilotTiltwingAutoAimPatch
    {
        private static void Prefix(AutopilotTiltwing __instance, ref bool followTerrain)
        {
            if (__instance == null || !AiGroundAvoidanceNullifierPlugin.IsGroundedAiAircraft(__instance.aircraft))
            {
                return;
            }

            followTerrain = false;
            AiGroundAvoidanceNullifierPlugin.ResetTerrainWarning(
                AiGroundAvoidanceNullifierPlugin.GetTerrainWarning(__instance));
            AiGroundAvoidanceNullifierPlugin.LogDebugSuppressed(__instance.aircraft, "AutopilotTiltwing.AutoAim");
        }
    }

    /// <summary>
    /// Prevents Autopilot.TerrainWaypoint from running StaticsMask/AutopilotAvoid linecasts
    /// against pillars/edges when an AI aircraft is grounded.
    /// </summary>
    [HarmonyPatch(
        typeof(Autopilot),
        nameof(Autopilot.TerrainWaypoint),
        new[]
        {
            typeof(Vector3),
            typeof(float),
            typeof(float),
            typeof(Vector3),
            typeof(float)
        },
        new[]
        {
            ArgumentType.Normal,
            ArgumentType.Normal,
            ArgumentType.Normal,
            ArgumentType.Out,
            ArgumentType.Out
        })]
    internal static class AutopilotTerrainWaypointPatch
    {
        private static bool Prefix(
            Autopilot __instance,
            Vector3 direction,
            float altitudeTarget,
            float lookAheadDistance,
            out Vector3 terrainNormal,
            out float altitudeChange,
            ref GlobalPosition __result)
        {
            terrainNormal = Vector3.up;
            altitudeChange = 0f;

            if (__instance == null || !AiGroundAvoidanceNullifierPlugin.IsGroundedAiAircraft(__instance.aircraft))
            {
                return true;
            }

            Vector3 flatDir = new Vector3(direction.x, 0f, direction.z);
            if (flatDir.sqrMagnitude < 0.0001f)
            {
                flatDir = new Vector3(__instance.aircraft.transform.forward.x, 0f, __instance.aircraft.transform.forward.z);
            }
            flatDir = flatDir.sqrMagnitude > 0.0001f ? flatDir.normalized : Vector3.forward;

            __result = __instance.aircraft.GlobalPosition() + flatDir * lookAheadDistance + Vector3.up * altitudeTarget;
            AiGroundAvoidanceNullifierPlugin.LogDebugSuppressed(__instance.aircraft, "Autopilot.TerrainWaypoint");
            return false;
        }
    }

    /// <summary>
    /// Prevents grounded AI aircraft (including tiltwings, which don't check radarAlt) from
    /// diverting toward exclusion-zone avoidance vectors while on the ground.
    /// </summary>
    [HarmonyPatch(
        typeof(Autopilot.ExclusionZoneChecker),
        nameof(Autopilot.ExclusionZoneChecker.TryGetWarning),
        new[] { typeof(Vector3) },
        new[] { ArgumentType.Out })]
    internal static class ExclusionZoneCheckerPatch
    {
        private static bool Prefix(
            Autopilot.ExclusionZoneChecker __instance,
            out Vector3 avoidanceVector,
            ref bool __result)
        {
            avoidanceVector = Vector3.zero;
            Aircraft aircraft = AiGroundAvoidanceNullifierPlugin.GetExclusionCheckerAircraft(__instance);
            if (!AiGroundAvoidanceNullifierPlugin.IsGroundedAiAircraft(aircraft))
            {
                return true;
            }

            __result = false;
            AiGroundAvoidanceNullifierPlugin.LogDebugSuppressed(aircraft, "ExclusionZoneChecker.TryGetWarning");
            return false;
        }
    }
}
