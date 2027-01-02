using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using NuclearOption.SavedMission;
using UnityEngine;

namespace AirSupportRequestPlugin
{
    [HarmonyPatch(typeof(MissionManager), nameof(MissionManager.SetMission))]
    internal static class MissionManagerSetMissionPatch
    {
        private static void Postfix(Mission mission)
        {
            try
            {
                AirSupportPlugin.Instance?.OnMissionLoaded(mission);
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in MissionManager.SetMission postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(Spawner), nameof(Spawner.SpawnAircraft))]
    internal static class SpawnerSpawnAircraftPatch
    {
        private static void Postfix(Aircraft __result, FactionHQ HQ)
        {
            try
            {
                if (__result != null && __result.Player == null)
                {
                    AirSupportPlugin.Instance?.Director?.OnAircraftSpawnedServer(__result, HQ);
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in Spawner.SpawnAircraft postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(CombatAI), nameof(CombatAI.ChooseHQTarget))]
    internal static class CombatAiChooseHqTargetPatch
    {
        [HarmonyPriority(Priority.High)]
        private static bool Prefix(
            Unit searcher,
            float bravery,
            List<WeaponStation> stationList,
            ref CombatAI.TargetSearchResults __result)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null || !(searcher is Aircraft aircraft))
                    return true;
                if (!aircraft.IsServer || aircraft.Player != null || aircraft.NetworkHQ == null)
                    return true;

                if (director.TryComputeCombatTarget(aircraft, stationList, out var customResult))
                {
                    __result = customResult;
                    return false;
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in ChooseHQTarget prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(CombatAI), nameof(CombatAI.LookForBombingTargets))]
    internal static class CombatAiLookForBombingTargetsPatch
    {
        [HarmonyPriority(Priority.High)]
        private static bool Prefix(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            ref int __result)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null || aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return true;

                if (director.TryFilterStrictSalvoTargets(aircraft, currentTarget, weaponStation, outTargets, isBombing: true, out int count))
                {
                    __result = count;
                    return false;
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in LookForBombingTargets prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(CombatAI), nameof(CombatAI.LookForMissileTargets))]
    internal static class CombatAiLookForMissileTargetsPatch
    {
        [HarmonyPriority(Priority.High)]
        private static bool Prefix(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            ref int __result)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null || aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return true;

                if (director.TryFilterStrictSalvoTargets(aircraft, currentTarget, weaponStation, outTargets, isBombing: false, out int count))
                {
                    __result = count;
                    return false;
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in LookForMissileTargets prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(CombatAI), nameof(CombatAI.LookForJammingTargets))]
    internal static class CombatAiLookForJammingTargetsPatch
    {
        [HarmonyPriority(Priority.High)]
        private static bool Prefix(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            ref int __result)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null || aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return true;

                if (director.TryFilterJammingTargets(aircraft, currentTarget, weaponStation, outTargets, out int count))
                {
                    __result = count;
                    return false;
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in LookForJammingTargets prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(Unit), nameof(Unit.Jam))]
    internal static class UnitJamTelemetryPatch
    {
        private static void Postfix(Unit __instance, Unit.JamEventArgs args)
        {
            try
            {
                if (__instance != null && args.jammingUnit != null)
                {
                    AirSupportPlugin.Instance?.Director?.OnUnitJammedServer(__instance, args);
                }
            }
            catch { }
        }
    }

    [HarmonyPatch(typeof(Turret), "ChooseTarget")]
    internal static class TurretChooseTargetPatch
    {
        private static readonly FieldInfo AttachedUnitField = AccessTools.Field(typeof(Turret), "attachedUnit");

        [HarmonyPriority(Priority.High)]
        private static bool Prefix(Turret __instance)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null || __instance == null)
                    return true;

                var aircraft = AttachedUnitField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return true;

                // Take full control of turret targeting on LaserDefense aircraft so turrets NEVER target
                // vehicles/aircraft and always use our Threat-Triage Engine (missiles & bombs only).
                if (director.TryOverrideLaserTurretTarget(aircraft, __instance))
                {
                    return false;
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in Turret.ChooseTarget prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "RunAttackMode")]
    internal static class AiPilotRunAttackModePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo DestinationField = AccessTools.Field(typeof(PilotBaseState), "destination");
        private static readonly FieldInfo FollowTerrainField = AccessTools.Field(typeof(AIPilotCombatModes), "followTerrain");
        private static readonly FieldInfo CurrentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
        private static readonly FieldInfo TargetHeightField = AccessTools.Field(typeof(AIPilotCombatModes), "targetHeight");
        private static readonly FieldInfo EvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");
        private static readonly FieldInfo AttackModeField = AccessTools.Field(typeof(AIPilotCombatModes), "attackMode");
        private static readonly FieldInfo TimeWithoutTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "timeWithoutTarget");
        private static readonly FieldInfo ControlInputsField = AccessTools.Field(typeof(PilotBaseState), "controlInputs");
        private static readonly FieldInfo AimTargetVelField = AccessTools.Field(typeof(AIPilotCombatModes), "aimTargetVel");
        private static readonly FieldInfo AimVelocityField = AccessTools.Field(typeof(AIPilotCombatModes), "aimVelocity");

        private static void Postfix(AIPilotCombatModes __instance)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return;

                // Keep active loiter / laser-defense flights on station instead of prematurely RTB'ing
                // after vanilla NoTarget's 15-second timeout (still allows RTB on bingo fuel!)
                if (aircraft.GetFuelLevel() > 0.16f && director.IsActiveLoiterAircraft(aircraft))
                {
                    TimeWithoutTargetField?.SetValue(__instance, 0f);
                }

                // Continuous omnidirectional JammingPod engagement for JamEw flights:
                // keeps pods jamming the highest-priority clear-LoS emitters across FlyingToTarget,
                // NoTarget, primary-target occlusion, 45s mode resets, AND missile evasion!
                director.TickContinuousJammingPods(aircraft);

                // Never override active missile evasion flight path
                object evadeObj = EvadeModeField?.GetValue(__instance);
                if (evadeObj != null && Convert.ToInt32(evadeObj) != 0)
                    return;

                object atkObj = AttackModeField?.GetValue(__instance);
                bool isUsingJammer = atkObj != null && string.Equals(atkObj.ToString(), "Jammer", StringComparison.OrdinalIgnoreCase);

                var curTarget = CurrentTargetField?.GetValue(__instance) as Unit;
                if (director.TryComputeFlightOrbitOverride(aircraft, curTarget, isUsingJammer, out GlobalPosition dest, out float targetHeight, out bool followTerrain))
                {
                    DestinationField?.SetValue(__instance, dest);
                    TargetHeightField?.SetValue(__instance, targetHeight);
                    FollowTerrainField?.SetValue(__instance, followTerrain);

                    // Give high-altitude Laser Defense & JamEw aircraft steady climb power and velocity-vector
                    // autopilot lift compensation (prevents sinking when tracking fast targets).
                    if (director.IsLaserDefenseAircraft(aircraft) || director.IsJamEwAircraft(aircraft))
                    {
                        AimTargetVelField?.SetValue(__instance, Vector3.zero);
                        AimVelocityField?.SetValue(__instance, true);
                        float climbCap = director.IsLaserDefenseAircraft(aircraft) ? 4800f : 4000f;
                        if (aircraft.radarAlt < climbCap && ControlInputsField?.GetValue(__instance) is ControlInputs inputs)
                        {
                            inputs.throttle = 1f;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in RunAttackMode postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "ManageAltitude")]
    internal static class AiPilotManageAltitudePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo CurrentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
        private static readonly FieldInfo TargetHeightField = AccessTools.Field(typeof(AIPilotCombatModes), "targetHeight");
        private static readonly FieldInfo EvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");
        private static readonly FieldInfo AttackModeField = AccessTools.Field(typeof(AIPilotCombatModes), "attackMode");

        private static void Postfix(AIPilotCombatModes __instance)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return;

                object evadeObj = EvadeModeField?.GetValue(__instance);
                if (evadeObj != null && Convert.ToInt32(evadeObj) != 0)
                    return;

                object atkObj = AttackModeField?.GetValue(__instance);
                bool isUsingJammer = atkObj != null && string.Equals(atkObj.ToString(), "Jammer", StringComparison.OrdinalIgnoreCase);

                var curTarget = CurrentTargetField?.GetValue(__instance) as Unit;
                if (director.TryComputeFlightOrbitOverride(aircraft, curTarget, isUsingJammer, out _, out float targetHeight, out _))
                {
                    TargetHeightField?.SetValue(__instance, targetHeight);
                }
                else if (isUsingJammer && TargetHeightField != null && director.IsJamEwAircraft(aircraft))
                {
                    // Maintain safe standoff altitude floor while vanilla UseJammer is active
                    float curH = Convert.ToSingle(TargetHeightField.GetValue(__instance));
                    if (curH < 2800f)
                    {
                        TargetHeightField.SetValue(__instance, 2800f);
                    }
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in ManageAltitude postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIHeloCombatState), "NoTarget")]
    internal static class AiHeloCombatAssessPatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo DestinationField = AccessTools.Field(typeof(PilotBaseState), "destination");
        private static readonly FieldInfo DesiredHeightField = AccessTools.Field(typeof(AIHeloCombatState), "desiredHeight");

        private static void Postfix(AIHeloCombatState __instance)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return;

                if (director.TryComputeFlightOrbitOverride(aircraft, null, false, out GlobalPosition dest, out float targetHeight, out _))
                {
                    DestinationField?.SetValue(__instance, dest);
                    DesiredHeightField?.SetValue(__instance, Mathf.Clamp(targetHeight, 80f, 900f));
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in AIHeloCombatState.NoTarget postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIHeloTransportState), "ChooseMission")]
    internal static class AiHeloTransportChooseMissionPatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo TransportPosField = AccessTools.Field(typeof(AIHeloTransportState), "transportPosition");
        private static readonly FieldInfo TransportModeField = AccessTools.Field(typeof(AIHeloTransportState), "transportMode");
        private static readonly FieldInfo CargoStationField = AccessTools.Field(typeof(AIHeloTransportState), "cargoWeaponStation");

        private static void Postfix(AIHeloTransportState __instance)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return;

                if (!director.TryOverrideTransportMission(aircraft, out GlobalPosition dest, out LogisticsCargoType cargo, out bool isNaval))
                    return;

                TransportPosField?.SetValue(__instance, dest);

                if (TransportModeField != null && cargo != LogisticsCargoType.Auto)
                {
                    Type enumType = TransportModeField.FieldType;
                    int modeInt = MapHeloTransportMode(cargo, isNaval);
                    TransportModeField.SetValue(__instance, Enum.ToObject(enumType, modeInt));
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in AIHeloTransportState.ChooseMission postfix: {ex}");
            }
        }

        private static int MapHeloTransportMode(LogisticsCargoType cargo, bool isNaval)
        {
            // AIHeloTransportState+TransportMode: CombatVehicle=0, RepairVehicle=1, Troops=2, LandSupply=3, NavalSupply=4, Radar=5
            switch (cargo)
            {
                case LogisticsCargoType.CombatVehicle: return 0;
                case LogisticsCargoType.Repair: return 1;
                case LogisticsCargoType.Troops: return 2;
                case LogisticsCargoType.Rearm: return isNaval ? 4 : 3;
                case LogisticsCargoType.Radar: return 5;
                default: return isNaval ? 4 : 3;
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotTransportState), "ChooseMission")]
    internal static class AiPilotTransportChooseMissionPatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo PilotField = AccessTools.Field(typeof(PilotBaseState), "pilot");
        private static readonly FieldInfo TransportPosField = AccessTools.Field(typeof(AIPilotTransportState), "transportPosition");
        private static readonly FieldInfo TransportModeField = AccessTools.Field(typeof(AIPilotTransportState), "transportMode");

        private static bool Prefix(AIPilotTransportState __instance)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null) return true;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return true;

                // C-75 Mercator on LaserDefense carries power capacitors + 1.1MW laser (no cargo).
                // Prevent AIPilotTransportState.ChooseMission from switching to AILandingState;
                // hand over directly to AICombatState so it orbits at high altitude!
                if (director.IsLaserDefenseAircraft(aircraft))
                {
                    var pilot = PilotField?.GetValue(__instance) as Pilot;
                    if (pilot != null && pilot.AICombatState != null)
                    {
                        pilot.SwitchState(pilot.AICombatState);
                        return false;
                    }
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in AIPilotTransportState.ChooseMission prefix: {ex}");
            }
            return true;
        }

        private static void Postfix(AIPilotTransportState __instance)
        {
            try
            {
                var director = AirSupportPlugin.Instance?.Director;
                if (director == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return;

                if (!director.TryOverrideTransportMission(aircraft, out GlobalPosition dest, out LogisticsCargoType cargo, out _))
                    return;

                TransportPosField?.SetValue(__instance, dest);

                if (TransportModeField != null && cargo != LogisticsCargoType.Auto)
                {
                    // AIPilotTransportState+TransportMode: AirdropCargo=0, AirdropDrones=1
                    int modeInt = cargo == LogisticsCargoType.Drones ? 1 : 0;
                    TransportModeField.SetValue(__instance, Enum.ToObject(TransportModeField.FieldType, modeInt));
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogError($"Error in AIPilotTransportState.ChooseMission postfix: {ex}");
            }
        }
    }
}
