using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using NuclearOption.MissionEditorScripts;
using NuclearOption.MissionEditorScripts.MultiSelect;
using NuclearOption.SavedMission;
using UnityEngine;

namespace WingGroupPlugin
{
    internal struct FormationControlOverride
    {
        public GlobalPosition destination;
        public float targetHeight;
        public bool followTerrain;
        public float aimEffort;
        public float throttle;
        public int fixedFrame;
    }

    [HarmonyPatch(typeof(MissionManager), nameof(MissionManager.SetMission))]
    internal static class MissionManagerSetMissionPatch
    {
        private static void Postfix(Mission mission)
        {
            try
            {
                AiPilotRunAttackModePatch.ClearOverrides();
                WingGroupPlugin.Instance?.OnMissionLoaded(mission);
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in MissionManager.SetMission postfix: {ex}");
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
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null || !(searcher is Aircraft aircraft)) return true;
                if (!aircraft.IsServer || aircraft.Player != null || aircraft.NetworkHQ == null) return true;

                if (plugin.Coordinator.TryComputeTacticalTarget(aircraft, stationList, out var wingResult))
                {
                    __result = wingResult;
                    return false;
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in ChooseHQTarget prefix: {ex}");
            }
            return true;
        }

        private static void Postfix(
            Unit searcher,
            ref CombatAI.TargetSearchResults __result)
        {
            try
            {
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null || !(searcher is Aircraft aircraft)) return;
                if (!aircraft.IsServer || aircraft.Player != null || aircraft.NetworkHQ == null) return;

                if (plugin.Coordinator.TryGetMembership(aircraft, out _, out int slotIndex) && slotIndex == 0)
                {
                    plugin.Coordinator.RecordLeaderTarget(aircraft, __result.target, __result.chosenWeaponStation);
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in ChooseHQTarget postfix: {ex}");
            }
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
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null || aircraft == null || !aircraft.IsServer || aircraft.Player != null)
                    return true;

                if (!plugin.Coordinator.TryGetMembership(aircraft, out var state, out int slotIndex))
                    return true;

                Unit assigned = (slotIndex == 0)
                    ? (currentTarget ?? plugin.Coordinator.GetAssignedTarget(aircraft))
                    : (plugin.Coordinator.GetAssignedTarget(aircraft) ?? currentTarget);

                outTargets.Clear();
                if (assigned == null || assigned.disabled || weaponStation == null || weaponStation.WeaponInfo == null)
                {
                    __result = 0;
                    return false;
                }

                float dist = FastMath.Distance(aircraft.GlobalPosition(), assigned.GlobalPosition());

                if (!plugin.Coordinator.CanFireMissileAtTarget(aircraft, assigned, weaponStation.WeaponInfo, dist))
                {
                    __result = 0;
                    return false;
                }

                if (state.definition.missileEconomyMode)
                {
                    outTargets.Add(assigned);
                    plugin.Coordinator.RecordWingMissileShot(aircraft, assigned);
                    __result = 1;
                    return false;
                }

                if (slotIndex > 0)
                {
                    int needed = Mathf.Max(Mathf.FloorToInt(weaponStation.WeaponInfo.CalcAttacksNeeded(assigned)), 1);
                    int maxSalvo = Mathf.Min(needed, Mathf.Min(Mathf.Max(weaponStation.Ammo, 1), 2));
                    for (int i = 0; i < maxSalvo; i++)
                    {
                        outTargets.Add(assigned);
                    }
                    plugin.Coordinator.RecordWingMissileShot(aircraft, assigned);
                    __result = outTargets.Count;
                    return false;
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in LookForMissileTargets prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "ChooseEvadeMode")]
    internal static class AiPilotChooseEvadeModePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo MissileReactTimeField = AccessTools.Field(typeof(AIPilotCombatModes), "missileReactTime");

        private static void Prefix(AIPilotCombatModes __instance)
        {
            try
            {
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                if (plugin.Coordinator.TryGetMembership(aircraft, out var state, out _) &&
                    state.definition.evadeIncomingMissiles)
                {
                    // Eliminate vanilla 1-4s hesitation so countermeasures & leader defense react immediately
                    if (WingGroupCoordinator.HasActiveIncomingMissile(aircraft) && MissileReactTimeField != null)
                    {
                        float react = (float)MissileReactTimeField.GetValue(__instance);
                        if (react <= 0f)
                        {
                            MissileReactTimeField.SetValue(__instance, 0.25f);
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in ChooseEvadeMode prefix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "ManageAltitude")]
    internal static class AiPilotManageAltitudePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo TargetHeightField = AccessTools.Field(typeof(AIPilotCombatModes), "targetHeight");
        private static readonly FieldInfo CurrentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
        private static readonly FieldInfo EvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");

        private static void Postfix(AIPilotCombatModes __instance)
        {
            try
            {
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                if (!plugin.Coordinator.TryGetMembership(aircraft, out var state, out _))
                    return;

                if (state.wingState == WingState.Break) return;

                object evadeObj = EvadeModeField?.GetValue(__instance);
                int evadeInt = evadeObj != null ? Convert.ToInt32(evadeObj) : 0;
                if (evadeInt != 0) return;

                var curTgt = CurrentTargetField?.GetValue(__instance) as Unit;
                float stableAlt = Mathf.Clamp(state.definition.friendlyCapAltitude, 1200f, 4500f);

                if (curTgt == null || curTgt.disabled || state.formationTactic == WingFormationTactic.CapOrbit)
                {
                    TargetHeightField?.SetValue(__instance, stableAlt);
                }
                else if (state.formationTactic == WingFormationTactic.GroundAttack)
                {
                    float curH = TargetHeightField != null ? (float)TargetHeightField.GetValue(__instance) : stableAlt;
                    TargetHeightField?.SetValue(__instance, Mathf.Min(curH, stableAlt));
                }
                else if (state.formationTactic == WingFormationTactic.HitAndRunApproach)
                {
                    // Allow high-altitude BVR lofting above target when preparing long-range AAM launch
                    float tgtAlt = (curTgt is Aircraft) ? Mathf.Clamp(curTgt.radarAlt + 1500f, 3800f, 6800f) : 4500f;
                    float curH = TargetHeightField != null ? (float)TargetHeightField.GetValue(__instance) : tgtAlt;
                    TargetHeightField?.SetValue(__instance, Mathf.Min(curH, tgtAlt));
                }
                else
                {
                    float tgtAlt = (curTgt is Aircraft) ? Mathf.Clamp(curTgt.radarAlt + 300f, stableAlt, 7000f) : stableAlt;
                    float curH = TargetHeightField != null ? (float)TargetHeightField.GetValue(__instance) : stableAlt;
                    TargetHeightField?.SetValue(__instance, Mathf.Min(curH, tgtAlt));
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in ManageAltitude postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "NoTarget")]
    internal static class AiPilotNoTargetPatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo TimeWithoutTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "timeWithoutTarget");

        private static void Prefix(AIPilotCombatModes __instance, bool enterMode, bool checkMode)
        {
            try
            {
                if (!checkMode) return;
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                if (plugin.Coordinator.TryGetMembership(aircraft, out var state, out int slotIndex) &&
                    !state.leaderRtb && state.leader != null && !state.leader.disabled)
                {
                    if (slotIndex > 0 ||
                        state.collectiveDefenseActive ||
                        state.formationTactic == WingFormationTactic.HitAndRunPump ||
                        state.formationTactic == WingFormationTactic.ShortRangeDefensive ||
                        state.formationTactic == WingFormationTactic.CapOrbit ||
                        state.loadoutProfile == WingLoadoutProfile.AAOnly)
                    {
                        TimeWithoutTargetField?.SetValue(__instance, 0f);
                    }
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in NoTarget prefix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "UseMissiles")]
    internal static class AiPilotUseMissilesPatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo AttackModeField = AccessTools.Field(typeof(AIPilotCombatModes), "attackMode");
        private static readonly FieldInfo EvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");
        private static readonly FieldInfo CurrentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
        private static readonly FieldInfo CurrentWeaponInfoField = AccessTools.Field(typeof(AIPilotCombatModes), "currentWeaponInfo");
        private static readonly FieldInfo TargetDistField = AccessTools.Field(typeof(AIPilotCombatModes), "targetDist");

        private const int ModeFlyingToTarget = 0;
        private const int ModeBreakOffAttack = 1;
        private const int ModeRetreatStandoff = 2;

        private static void Postfix(AIPilotCombatModes __instance, bool checkMode)
        {
            try
            {
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                if (!plugin.Coordinator.TryGetMembership(aircraft, out var state, out int slotIndex))
                    return;

                if (state.wingState != WingState.Formation || slotIndex == 0) return;

                object evadeObj = EvadeModeField?.GetValue(__instance);
                int evadeInt = evadeObj != null ? Convert.ToInt32(evadeObj) : 0;
                var target = CurrentTargetField?.GetValue(__instance) as Unit;
                var wInfo = CurrentWeaponInfoField?.GetValue(__instance) as WeaponInfo;

                if (!plugin.Coordinator.ShouldHoldFormation(aircraft, state, slotIndex, target, wInfo, evadeInt))
                    return;

                object modeObj = AttackModeField?.GetValue(__instance);
                if (modeObj == null) return;
                int mode = Convert.ToInt32(modeObj);
                if (mode == ModeBreakOffAttack || mode == ModeRetreatStandoff)
                {
                    float targetDist = TargetDistField != null ? (float)TargetDistField.GetValue(__instance) : 10000f;
                    float hardMin = wInfo != null ? wInfo.targetRequirements.minRange * 0.5f : 500f;
                    if (targetDist > hardMin)
                    {
                        AttackModeField?.SetValue(__instance, Enum.ToObject(AttackModeField.FieldType, ModeFlyingToTarget));
                    }
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in UseMissiles postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "RunAttackMode")]
    internal static class AiPilotRunAttackModePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo DestinationField = AccessTools.Field(typeof(PilotBaseState), "destination");
        private static readonly FieldInfo ControlInputsField = AccessTools.Field(typeof(PilotBaseState), "controlInputs");
        private static readonly FieldInfo TargetHeightField = AccessTools.Field(typeof(AIPilotCombatModes), "targetHeight");
        private static readonly FieldInfo FollowTerrainField = AccessTools.Field(typeof(AIPilotCombatModes), "followTerrain");
        private static readonly FieldInfo AimVelocityField = AccessTools.Field(typeof(AIPilotCombatModes), "aimVelocity");
        private static readonly FieldInfo AimEffortField = AccessTools.Field(typeof(AIPilotCombatModes), "aimEffort");
        private static readonly FieldInfo EvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");
        private static readonly FieldInfo CurrentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
        private static readonly FieldInfo CurrentWeaponInfoField = AccessTools.Field(typeof(AIPilotCombatModes), "currentWeaponInfo");

        internal static readonly Dictionary<PersistentID, FormationControlOverride> ActiveOverrides =
            new Dictionary<PersistentID, FormationControlOverride>();

        internal static void ClearOverrides()
        {
            ActiveOverrides.Clear();
        }

        private static float ComputeDampedClimbSlope(Aircraft aircraft, float altErrorMeters, float maxSlopeCap = 0.35f)
        {
            if (aircraft == null) return 0f;

            float vy = aircraft.rb != null ? aircraft.rb.linearVelocity.y : 0f;
            float speed = Mathf.Max(aircraft.speed, 80f);
            float mass = aircraft.rb != null ? aircraft.rb.mass : 15000f;
            float heaviness = Mathf.Clamp01((mass - 18000f) / 45000f);

            // Counteract AutopilotPlane.AutoAim's built-in upward lift bias (+Vector3.up / Max(angle, 5))
            float trimBias = -0.045f;
            if (Mathf.Abs(altErrorMeters) < 15f && Mathf.Abs(vy) < 2.0f)
            {
                return trimBias;
            }

            float kp = Mathf.Lerp(0.22f, 0.09f, heaviness);
            float maxVy = Mathf.Lerp(65f, 24f, heaviness);
            float desiredVy = Mathf.Clamp(altErrorMeters * kp, -maxVy, maxVy);

            float kd = Mathf.Lerp(0.65f, 1.10f, heaviness);
            float rawSlope = (desiredVy + kd * (desiredVy - vy)) / speed + trimBias;

            float effCap = Mathf.Max(maxSlopeCap, 0.32f);
            float heavySlopeCap = Mathf.Lerp(effCap, Mathf.Min(effCap, 0.22f), heaviness);
            float slope = Mathf.Clamp(rawSlope, -heavySlopeCap, heavySlopeCap);

            // Stall protection: never command nose-up climb at low airspeed
            float minSafeClimbSpeed = Mathf.Lerp(170f, 145f, heaviness);
            if (speed < minSafeClimbSpeed && slope > 0f)
            {
                slope = Mathf.Min(slope, -0.06f);
            }
            return slope;
        }

        private static float ComputeMslSafeError(Aircraft aircraft, float desiredAlt)
        {
            if (aircraft == null) return 0f;
            float terrainY = aircraft.GlobalPosition().y - aircraft.radarAlt;
            float targetY = Mathf.Max(desiredAlt, terrainY + 250f);
            return targetY - aircraft.GlobalPosition().y;
        }

        private static Vector3 ChooseBestNotchDirection(
            WingGroupPlugin plugin,
            WingGroupRuntimeState state,
            Aircraft leader,
            Vector3 toMissileHoriz)
        {
            Vector3 leftBeam = Vector3.Cross(Vector3.up, toMissileHoriz).normalized;
            Vector3 rightBeam = -leftBeam;

            // Prefer notching toward nearest friendly wing (or friendly AA-capable plane if no friendly wing exists)
            if (plugin != null && plugin.Coordinator.TryFindFriendlyNotchSupportPosition(state, out GlobalPosition supportPos, out string supportName))
            {
                Vector3 toSupport = supportPos - leader.GlobalPosition();
                toSupport.y = 0f;
                if (toSupport.sqrMagnitude > 1f)
                {
                    if (!string.Equals(state.lastNotchSupportName, supportName, StringComparison.OrdinalIgnoreCase))
                    {
                        state.lastNotchSupportName = supportName;
                        state.friendlyNotchSelections++;
                    }
                    return Vector3.Dot(toSupport, leftBeam) >= 0f ? leftBeam : rightBeam;
                }
            }

            // Fallback: pick beam side closer to current heading
            Vector3 myFwdH = HorizontalForward(leader);
            return Vector3.Dot(myFwdH, leftBeam) >= 0f ? leftBeam : rightBeam;
        }

        private static Vector3 HorizontalForward(Aircraft ac)
        {
            Vector3 v = (ac.rb != null && ac.rb.linearVelocity.sqrMagnitude > 100f)
                ? ac.rb.linearVelocity
                : ac.transform.forward;
            v.y = 0f;
            return v.sqrMagnitude > 0.001f ? v.normalized : Vector3.forward;
        }

        private static void ApplyLeaderSteering(
            AIPilotCombatModes instance,
            Aircraft aircraft,
            WingGroupRuntimeState state,
            ControlInputs inputs,
            GlobalPosition dest,
            float targetH,
            bool followTerrain,
            float effort,
            float throttle,
            bool overrideEvade)
        {
            DestinationField?.SetValue(instance, dest);
            TargetHeightField?.SetValue(instance, targetH);
            FollowTerrainField?.SetValue(instance, followTerrain);
            AimVelocityField?.SetValue(instance, true);
            AimEffortField?.SetValue(instance, effort);
            if (inputs != null && aircraft.radarAlt > 120f)
            {
                inputs.throttle = throttle;
            }
            state.leaderThrottle = inputs != null ? inputs.throttle : throttle;
            state.leaderTargetHeight = targetH;

            if (overrideEvade)
            {
                ActiveOverrides[aircraft.persistentID] = new FormationControlOverride
                {
                    destination = dest,
                    targetHeight = targetH,
                    followTerrain = followTerrain,
                    aimEffort = effort,
                    throttle = state.leaderThrottle,
                    fixedFrame = Time.frameCount
                };
            }
            else
            {
                ActiveOverrides.Remove(aircraft.persistentID);
            }

            WingGroupPlugin.Instance?.Coordinator.UpdateFormationMetrics(aircraft, 0f, true);
        }

        private static void Postfix(AIPilotCombatModes __instance)
        {
            try
            {
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                if (!plugin.Coordinator.TryGetMembership(aircraft, out var state, out int slotIndex))
                    return;

                // --- BREAK STATE (CQC): Phase A loose terrain escape OR defensive drag + lateral spread + tail-clearing ---
                if (state.wingState == WingState.Break)
                {
                    ActiveOverrides.Remove(aircraft.persistentID);
                    plugin.Coordinator.UpdateFormationMetrics(aircraft, 0f, false);

                    object evadeObj = EvadeModeField?.GetValue(__instance);
                    int evadeInt = evadeObj != null ? Convert.ToInt32(evadeObj) : 0;
                    if (evadeInt == 0 && !WingGroupCoordinator.HasActiveIncomingMissile(aircraft))
                    {
                        var cqcInputs = ControlInputsField?.GetValue(__instance) as ControlInputs;

                        // OVERWHELMED DISENGAGE PHASE A: Loose escape toward the same general direction (away from average enemy location),
                        // hugging terrain at full burner, WITHOUT forcing tight formation (each member keeps full individual missile evade!)
                        if (state.overwhelmedDisengageActive)
                        {
                            GlobalPosition myPos = aircraft.GlobalPosition();
                            Vector3 away;
                            if (state.hasEnemyCentroid)
                                away = myPos - state.enemyCentroidPos;
                            else if (state.nearestEnemyAircraft != null)
                                away = myPos - state.nearestEnemyAircraft.GlobalPosition();
                            else
                                away = HorizontalForward(aircraft);
                            away.y = 0f;
                            if (away.sqrMagnitude < 1f) away = HorizontalForward(aircraft);
                            else away.Normalize();

                            // Slight lateral split by slot so fleeing wingmates don't collide while heading the same general direction
                            float split = (slotIndex % 2 == 0) ? 10f : -10f;
                            Vector3 escapeDir = (Quaternion.Euler(0f, split, 0f) * away).normalized;
                            float deckAlt = 260f;
                            float slope = ComputeDampedClimbSlope(aircraft, deckAlt - aircraft.radarAlt, 0.25f);
                            DestinationField?.SetValue(__instance, myPos + (escapeDir + Vector3.up * slope) * 4000f);
                            TargetHeightField?.SetValue(__instance, deckAlt);
                            FollowTerrainField?.SetValue(__instance, true); // Use terrain masking!
                            AimVelocityField?.SetValue(__instance, true);
                            AimEffortField?.SetValue(__instance, 0.92f);
                            if (cqcInputs != null) cqcInputs.throttle = 1.0f;
                            return;
                        }

                        // #3 DEFENSIVE DRAG: if chased closely on our tail (<= 6.5km), drag pursuer toward an unchased wingmate (<= 8km)!
                        if (state.memberChasedBy.TryGetValue(aircraft.persistentID, out Aircraft chaser) &&
                            chaser != null && !chaser.disabled &&
                            plugin.Coordinator.TryFindNearestUnchasedWingmate(aircraft, state, out Aircraft helper))
                        {
                            GlobalPosition myPos = aircraft.GlobalPosition();
                            Vector3 toChaser = chaser.GlobalPosition() - myPos;
                            float chaserDist = toChaser.magnitude;
                            float chaserAngleOffNose = chaserDist > 1f ? Vector3.Angle(aircraft.transform.forward, toChaser) : 0f;
                            if (chaserDist <= 6500f && (chaserAngleOffNose > 95f || aircraft.speed < 235f))
                            {
                                Vector3 toHelper = helper.GlobalPosition() - myPos;
                                toHelper.y = 0f;
                                Vector3 dragDir = toHelper.sqrMagnitude > 1f ? toHelper.normalized : HorizontalForward(aircraft);
                                float slope = aircraft.speed < 250f ? -0.05f : 0.04f;
                                DestinationField?.SetValue(__instance, myPos + (dragDir + Vector3.up * slope) * 3000f);
                                TargetHeightField?.SetValue(__instance, Mathf.Clamp(helper.radarAlt + 120f, 350f, 4500f));
                                FollowTerrainField?.SetValue(__instance, aircraft.radarAlt < 260f);
                                AimVelocityField?.SetValue(__instance, true);
                                AimEffortField?.SetValue(__instance, 0.90f);
                                if (cqcInputs != null) cqcInputs.throttle = 1.0f;
                                state.cqcDragEvents++;
                                return;
                            }
                        }

                        // Spread laterally around enemies while closing through MMR range (5.5km..13.5km) to split adversary attention!
                        Unit cqcTgt = (CurrentTargetField?.GetValue(__instance) as Unit) ?? plugin.Coordinator.GetAssignedTarget(aircraft);
                        if (cqcTgt != null && !cqcTgt.disabled && cqcTgt is Aircraft)
                        {
                            GlobalPosition myPos = aircraft.GlobalPosition();
                            GlobalPosition tgtPos = cqcTgt.GlobalPosition();
                            float dist = FastMath.Distance(myPos, tgtPos);
                            if (dist > 5500f && dist < 13500f)
                            {
                                Vector3 toTgt = tgtPos - myPos;
                                toTgt.y = 0f;
                                if (toTgt.sqrMagnitude > 1f)
                                {
                                    toTgt.Normalize();
                                    Vector3 right = Vector3.Cross(Vector3.up, toTgt).normalized;
                                    float side = (slotIndex % 2 == 0) ? -1f : 1f;
                                    float lateral = (slotIndex >= 2) ? 2400f : 1600f;
                                    float altStagger = (slotIndex % 2 == 0) ? 280f : -220f;
                                    GlobalPosition flankDest = tgtPos + right * (side * lateral) + Vector3.up * altStagger;

                                    DestinationField?.SetValue(__instance, flankDest);
                                    TargetHeightField?.SetValue(__instance, Mathf.Clamp(cqcTgt.radarAlt + altStagger, 400f, 6500f));
                                    FollowTerrainField?.SetValue(__instance, aircraft.radarAlt < 240f);
                                    AimVelocityField?.SetValue(__instance, true);
                                    AimEffortField?.SetValue(__instance, 0.85f);
                                }
                            }
                            if (cqcInputs != null) cqcInputs.throttle = 1.0f;
                        }
                    }
                    return;
                }

                if (state.members.Count < 1) return;

                WingGroupDefinition def = state.definition;
                var inputs = ControlInputsField?.GetValue(__instance) as ControlInputs;

                // =====================================================================
                // LEADER STEERING IN FORMATION STATE
                // =====================================================================
                if (slotIndex == 0 || aircraft == state.leader)
                {
                    GlobalPosition acPos = aircraft.GlobalPosition();
                    state.leaderManeuveringHard = false;

                    // 0. OVERWHELMED DISENGAGE & ENERGY RESET (multi-wing: run defensive until lock-free, build speed+altitude energy, then retry!)
                    if (state.formationTactic == WingFormationTactic.OverwhelmedDisengage)
                    {
                        Vector3 evadeDir;
                        bool followTerrain;
                        float desiredAlt;
                        float slope;

                        if (state.collectiveDefenseActive)
                        {
                            // Still locked by a missile -> notch 90 deg perpendicular toward friendly wing / friendly AA plane
                            Aircraft threatened = state.wingThreatenedMember ?? aircraft;
                            Vector3 toMsl = state.wingIncomingMissilePos - threatened.GlobalPosition();
                            toMsl.y = 0f;
                            if (toMsl.sqrMagnitude < 1f) toMsl = HorizontalForward(aircraft);
                            else toMsl.Normalize();
                            evadeDir = ChooseBestNotchDirection(plugin, state, aircraft, toMsl);
                            desiredAlt = state.wingIncomingMissileIsIR ? Mathf.Clamp(aircraft.radarAlt, 350f, 3000f) : 260f;
                            followTerrain = !state.wingIncomingMissileIsIR || aircraft.radarAlt < 300f;
                            slope = ComputeDampedClimbSlope(aircraft, desiredAlt - aircraft.radarAlt, 0.28f);
                        }
                        else
                        {
                            // Phase B (Clear of immediate threats): Rejoin Formation & SIDECLIMB (~55 deg off away-from-enemy vector)
                            Vector3 away = state.hasEnemyCentroid
                                ? (acPos - state.enemyCentroidPos)
                                : (state.nearestEnemyAircraft != null
                                    ? (acPos - state.nearestEnemyAircraft.GlobalPosition())
                                    : HorizontalForward(aircraft));
                            away.y = 0f;
                            if (away.sqrMagnitude < 1f) away = HorizontalForward(aircraft);
                            else away.Normalize();

                            float sideclimbAngle = (state.wingLateralSign != 0 ? state.wingLateralSign : 1) * 55f;
                            evadeDir = (Quaternion.Euler(0f, sideclimbAngle, 0f) * away).normalized;

                            // Energy management: NEVER climb at low airspeed (< overwhelmedMinSpeedForClimb)!
                            // Build speed first, then climb smoothly to optimal energy band (~2600m AGL).
                            float minClimbSpd = Mathf.Clamp(def.overwhelmedMinSpeedForClimb, 220f, 320f);
                            float energyAlt = Mathf.Clamp(def.overwhelmedTargetAlt, 1500f, 3800f);
                            if (aircraft.speed < minClimbSpd)
                            {
                                desiredAlt = Mathf.Clamp(aircraft.radarAlt - 50f, 320f, energyAlt);
                                slope = Mathf.Min(ComputeDampedClimbSlope(aircraft, desiredAlt - aircraft.radarAlt, 0.16f), -0.02f);
                            }
                            else
                            {
                                desiredAlt = energyAlt;
                                // Gentle energy-preserving climb so speed stays high while gaining altitude
                                slope = ComputeDampedClimbSlope(aircraft, ComputeMslSafeError(aircraft, desiredAlt), 0.18f);
                            }
                            followTerrain = aircraft.radarAlt < 320f;
                        }

                        GlobalPosition dest = acPos + (evadeDir + Vector3.up * slope) * 4000f;
                        state.leaderManeuveringHard = true;
                        ApplyLeaderSteering(__instance, aircraft, state, inputs, dest, desiredAlt,
                            followTerrain, 0.92f, 0.90f, overrideEvade: true);
                        return;
                    }

                    // 1. COLLECTIVE MISSILE DEFENSE (leader maneuvers for ANY threatened wing member!)
                    if (state.formationTactic == WingFormationTactic.CollectiveDefense && state.collectiveDefenseActive)
                    {
                        Aircraft threatened = state.wingThreatenedMember ?? aircraft;
                        GlobalPosition refPos = threatened.GlobalPosition();
                        Vector3 toMsl = state.wingIncomingMissilePos - refPos;
                        toMsl.y = 0f;
                        if (toMsl.sqrMagnitude < 1f) toMsl = HorizontalForward(aircraft);
                        else toMsl.Normalize();

                        // Pure 90 deg perpendicular Doppler notch, choosing left vs right toward friendly wing / friendly AA plane!
                        Vector3 evadeDir = ChooseBestNotchDirection(plugin, state, aircraft, toMsl);

                        float desiredAlt;
                        float throttle;
                        bool followTerrain;
                        if (state.wingIncomingMissileIsIR)
                        {
                            // IR missile: hard 90 deg beam turn + throttle cut if close, otherwise high energy turn
                            desiredAlt = Mathf.Clamp(aircraft.radarAlt - 200f, 300f, 3500f);
                            throttle = (state.wingIncomingMissileDist < 3800f) ? 0.25f : 0.88f;
                            followTerrain = aircraft.radarAlt < 220f;
                        }
                        else
                        {
                            // Radar / ARH / Scythe / SAM: pure 90 deg Doppler notch + safe terrain-hugging clutter deck (~260m AGL)
                            desiredAlt = 260f;
                            throttle = 0.90f; // Leave 10% afterburner reserve so wingmen stay locked in formation!
                            followTerrain = true;
                        }

                        float altErr = (desiredAlt - aircraft.radarAlt);
                        float slope = ComputeDampedClimbSlope(aircraft, altErr, 0.28f);
                        GlobalPosition dest = acPos + (evadeDir + Vector3.up * slope) * 3500f;

                        state.leaderManeuveringHard = true;
                        ApplyLeaderSteering(__instance, aircraft, state, inputs, dest, desiredAlt,
                            followTerrain, 1.0f, throttle, overrideEvade: true);
                        return;
                    }

                    // 2. SAM / WARSHIP EXCLUSION ZONE GUARD (when not in GroundAttack)
                    if (def.enableStrategicRoutine && def.avoidEnemySamAndShips &&
                        state.formationTactic != WingFormationTactic.GroundAttack &&
                        WingGroupCoordinator.TryComputeSamAvoidanceDirection(state, acPos, out Vector3 escapeDir))
                    {
                        Vector3 steerDir = escapeDir;
                        var curTgt = CurrentTargetField?.GetValue(__instance) as Unit;
                        var curWpn = CurrentWeaponInfoField?.GetValue(__instance) as WeaponInfo;
                        if (curTgt != null && !curTgt.disabled && curWpn != null && curWpn.missile)
                        {
                            Vector3 toTgt = curTgt.GlobalPosition() - acPos;
                            toTgt.y = 0f;
                            if (toTgt.sqrMagnitude > 1f)
                            {
                                Vector3 tangent = Vector3.Cross(Vector3.up, escapeDir).normalized;
                                if (Vector3.Dot(tangent, toTgt) < 0f) tangent = -tangent;
                                steerDir = (escapeDir * 0.65f + tangent * 0.75f).normalized;
                            }
                        }

                        float safeAlt = Mathf.Clamp(def.friendlyCapAltitude, 1200f, 4000f);
                        float slope = ComputeDampedClimbSlope(aircraft, ComputeMslSafeError(aircraft, safeAlt), 0.20f);
                        GlobalPosition dest = acPos + (steerDir + Vector3.up * slope) * 3500f;

                        ApplyLeaderSteering(__instance, aircraft, state, inputs, dest, safeAlt,
                            aircraft.radarAlt < 250f, 0.60f, Mathf.Clamp(def.cruiseThrottleCap, 0.68f, 0.86f), overrideEvade: false);
                        return;
                    }

                    // 3. SCYTHE / LONG-RANGE A2A: HIT-AND-RUN COLD PUMP (extend away in formation after volley!)
                    if (state.formationTactic == WingFormationTactic.HitAndRunPump && state.nearestEnemyAircraft != null)
                    {
                        Vector3 away = acPos - state.nearestEnemyAircraft.GlobalPosition();
                        away.y = 0f;
                        if (away.sqrMagnitude < 1f) away = HorizontalForward(aircraft);
                        else away.Normalize();

                        Vector3 pumpDir = (Quaternion.Euler(0f, state.pumpTurnSign * 55f, 0f) * away).normalized;
                        float pumpAlt = Mathf.Clamp(def.friendlyCapAltitude * 0.55f, 1200f, 2200f);
                        float slope = ComputeDampedClimbSlope(aircraft, ComputeMslSafeError(aircraft, pumpAlt), 0.20f);
                        GlobalPosition dest = acPos + (pumpDir + Vector3.up * slope) * 4000f;

                        float thr = (state.maxWingmanLagDistance > 900f) ? 0.76f : 0.86f;
                        state.leaderManeuveringHard = true;
                        ApplyLeaderSteering(__instance, aircraft, state, inputs, dest, pumpAlt,
                            aircraft.radarAlt < 250f, 0.70f, thr, overrideEvade: false);
                        return;
                    }

                    // 4. SCYTHE / LONG-RANGE A2A: HIT-AND-RUN APPROACH (climb above target for BVR launch if energy is abundant!)
                    if (state.formationTactic == WingFormationTactic.HitAndRunApproach)
                    {
                        Unit tgt = (CurrentTargetField?.GetValue(__instance) as Unit) ?? state.leaderTarget ?? state.nearestEnemyAircraft;
                        if (tgt != null && !tgt.disabled)
                        {
                            Vector3 toTgt = tgt.GlobalPosition() - acPos;
                            toTgt.y = 0f;
                            Vector3 dir = toTgt.sqrMagnitude > 1f ? toTgt.normalized : HorizontalForward(aircraft);

                            if (aircraft.radarAlt > state.maxBvrApproachAlt)
                                state.maxBvrApproachAlt = aircraft.radarAlt;

                            // Climb higher than target (+1500m) when energy is abundant (>= 240 m/s); otherwise hold level to build speed first
                            bool abundantEnergy = aircraft.speed >= 240f;
                            float desiredBvrAlt = abundantEnergy
                                ? Mathf.Clamp(tgt.radarAlt + 1500f, Mathf.Max(def.friendlyCapAltitude, 3800f), 6800f)
                                : Mathf.Clamp(aircraft.radarAlt, Mathf.Max(def.friendlyCapAltitude, 2500f), 6800f);
                            float slope = abundantEnergy
                                ? ComputeDampedClimbSlope(aircraft, ComputeMslSafeError(aircraft, desiredBvrAlt), 0.22f)
                                : Mathf.Min(ComputeDampedClimbSlope(aircraft, ComputeMslSafeError(aircraft, desiredBvrAlt), 0.16f), 0.0f);
                            GlobalPosition dest = acPos + (dir + Vector3.up * slope) * 4000f;

                            bool climbingForBvr = abundantEnergy && (desiredBvrAlt - aircraft.radarAlt) > 250f;
                            float baseThr = climbingForBvr ? 0.88f : Mathf.Clamp(def.cruiseThrottleCap, 0.74f, 0.86f);
                            float thr = (state.maxWingmanLagDistance > 900f) ? Mathf.Min(baseThr, 0.74f) : baseThr;
                            ApplyLeaderSteering(__instance, aircraft, state, inputs, dest, desiredBvrAlt,
                                aircraft.radarAlt < 250f, 0.60f, thr, overrideEvade: false);
                            return;
                        }
                    }

                    // 5. IRM / MMR: DEFENSIVE PHASE AGAINST INCOMING AIRCRAFT (low-deck cranking offset so we stay in ground clutter AND keep closing!)
                    if (state.formationTactic == WingFormationTactic.ShortRangeDefensive)
                    {
                        Aircraft threat = state.primaryIncomingEnemy ?? state.nearestEnemyAircraft;
                        if (threat != null && !threat.disabled)
                        {
                            Vector3 toThreat = threat.GlobalPosition() - acPos;
                            toThreat.y = 0f;
                            if (toThreat.sqrMagnitude < 1f) toThreat = HorizontalForward(aircraft);
                            else toThreat.Normalize();

                            // Defensive ~62 deg crank offset: bleeds head-on radar/missile aspect while STILL closing distance into IR/MMR range!
                            Vector3 defDir = (Quaternion.Euler(0f, state.pulseFlankSign * 62f, 0f) * toThreat).normalized;
                            bool lowDeck = def.scimitarPrecautionEnabled && state.scimitarThreatPresent;
                            float defAlt = lowDeck ? 320f : Mathf.Clamp(def.scimitarDeckAltitude + 350f, 600f, 1600f);
                            float altErr = lowDeck ? (defAlt - aircraft.radarAlt) : ComputeMslSafeError(aircraft, defAlt);
                            float slope = ComputeDampedClimbSlope(aircraft, altErr, 0.25f);
                            GlobalPosition dest = acPos + (defDir + Vector3.up * slope) * 3500f;

                            float thr = (state.maxWingmanLagDistance > 900f) ? 0.78f : 0.88f;
                            state.leaderManeuveringHard = true;
                            ApplyLeaderSteering(__instance, aircraft, state, inputs, dest, defAlt,
                                lowDeck || aircraft.radarAlt < 380f, 0.80f, thr, overrideEvade: false);
                            return;
                        }
                    }

                    // 6. IRM / MMR: PUSH-IN PHASE (close distance in formation; multi-wing lateral pincer flank when > 12km!)
                    if (state.formationTactic == WingFormationTactic.ShortRangePushIn)
                    {
                        Unit tgt = (CurrentTargetField?.GetValue(__instance) as Unit) ?? state.leaderTarget ?? state.nearestEnemyAircraft;
                        if (tgt != null && !tgt.disabled)
                        {
                            GlobalPosition tgtPos = tgt.GlobalPosition();
                            Vector3 toTgt = tgtPos - acPos;
                            toTgt.y = 0f;
                            float distToTgt = toTgt.magnitude;
                            Vector3 dir = distToTgt > 1f ? (toTgt / distToTgt) : HorizontalForward(aircraft);

                            // #4 Multi-wing flank pincer offset when approaching from > 12km so the 2 wings hit from different bearings!
                            if (state.wingLateralSign != 0 && def.multiWingFlankOffset > 500f && distToTgt > 12000f)
                            {
                                float flankWeight = Mathf.Clamp01((distToTgt - 12000f) / 14000f);
                                Vector3 rightOfTgt = Vector3.Cross(Vector3.up, dir).normalized;
                                GlobalPosition flankPoint = tgtPos + rightOfTgt * (state.wingLateralSign * def.multiWingFlankOffset * flankWeight);
                                Vector3 toFlank = flankPoint - acPos;
                                toFlank.y = 0f;
                                if (toFlank.sqrMagnitude > 1f) dir = toFlank.normalized;
                            }

                            float pushAlt = Mathf.Clamp(tgt.radarAlt, 500f, 5000f);
                            float slope = ComputeDampedClimbSlope(aircraft, ComputeMslSafeError(aircraft, pushAlt), 0.22f);
                            GlobalPosition dest = acPos + (dir + Vector3.up * slope) * 3500f;

                            float thr = (state.maxWingmanLagDistance > 900f) ? 0.78f : 0.88f;
                            state.leaderManeuveringHard = true;
                            ApplyLeaderSteering(__instance, aircraft, state, inputs, dest, pushAlt,
                                aircraft.radarAlt < 260f, 0.75f, thr, overrideEvade: false);
                            return;
                        }
                    }

                    // 7. CAP ORBIT / FIGHTER SWEEP (sweep toward enemy airfields if AAOnly has no spotted aircraft yet!)
                    if (state.formationTactic == WingFormationTactic.CapOrbit)
                    {
                        float capAlt = Mathf.Clamp(def.friendlyCapAltitude, 1200f, 4000f);
                        float slope = ComputeDampedClimbSlope(aircraft, ComputeMslSafeError(aircraft, capAlt), 0.35f);
                        Vector3 steerDir;

                        if (state.loadoutProfile == WingLoadoutProfile.AAOnly && state.hasEnemyAirbaseSweepTarget)
                        {
                            Vector3 toEnemyAb = state.enemyAirbaseSweepPos - acPos;
                            toEnemyAb.y = 0f;
                            float distToAb = toEnemyAb.magnitude;
                            if (distToAb > 18000f)
                            {
                                steerDir = toEnemyAb / distToAb;
                            }
                            else
                            {
                                // Orbit at 18km standoff outside enemy airbase
                                Vector3 radial = (-toEnemyAb) / Mathf.Max(distToAb, 1f);
                                Vector3 tangent = Vector3.Cross(Vector3.up, radial).normalized;
                                float radialErr = Mathf.Clamp((18000f - distToAb) / 18000f, -0.5f, 0.5f);
                                steerDir = (tangent + radial * radialErr).normalized;
                            }
                        }
                        else if (state.hasFriendlyCapAnchor)
                        {
                            Vector3 fromCenter = acPos - state.friendlyCapAnchor;
                            fromCenter.y = 0f;
                            float distFromCenter = fromCenter.magnitude;
                            float orbitR = Mathf.Clamp(def.friendlyCapOrbitRadius, 3500f, 18000f);
                            if (distFromCenter < 1500f)
                            {
                                steerDir = HorizontalForward(aircraft);
                            }
                            else
                            {
                                Vector3 radial = fromCenter / distFromCenter;
                                Vector3 tangent = Vector3.Cross(Vector3.up, radial).normalized;
                                float radialErr = Mathf.Clamp((orbitR - distFromCenter) / Mathf.Max(orbitR, 1f), -0.65f, 0.65f);
                                steerDir = (tangent + radial * radialErr).normalized;
                            }
                        }
                        else
                        {
                            steerDir = HorizontalForward(aircraft);
                        }

                        GlobalPosition dest = acPos + (steerDir + Vector3.up * slope) * 3500f;
                        float dryCruise = Mathf.Min(def.cruiseThrottleCap, 0.78f);
                        float thr = aircraft.speed < 175f ? 0.88f : (aircraft.speed > 260f ? 0.65f : dryCruise);
                        ApplyLeaderSteering(__instance, aircraft, state, inputs, dest, capAlt,
                            aircraft.radarAlt < 250f, 0.55f, thr, overrideEvade: false);
                        return;
                    }

                    // 8. GROUND ATTACK / FALLBACK IN FORMATION
                    if (inputs != null && aircraft.radarAlt > 120f)
                    {
                        float cap = Mathf.Clamp(def.cruiseThrottleCap, 0.55f, 0.88f);
                        if (state.maxWingmanLagDistance > 900f && aircraft.speed > 140f)
                        {
                            cap = Mathf.Min(cap, 0.72f);
                        }
                        inputs.throttle = Mathf.Min(inputs.throttle, cap);
                    }
                    state.leaderThrottle = inputs != null ? inputs.throttle : def.cruiseThrottleCap;

                    if (aircraft.radarAlt > 250f)
                    {
                        GlobalPosition curDest = (GlobalPosition)DestinationField.GetValue(__instance);
                        Vector3 horiz = curDest - acPos;
                        horiz.y = 0f;
                        if (horiz.sqrMagnitude > 1f)
                        {
                            float targetH = TargetHeightField != null ? (float)TargetHeightField.GetValue(__instance) : aircraft.radarAlt;
                            float slope = ComputeDampedClimbSlope(aircraft, ComputeMslSafeError(aircraft, targetH), 0.20f);
                            DestinationField?.SetValue(__instance, acPos + (horiz.normalized + Vector3.up * slope) * 3500f);
                            FollowTerrainField?.SetValue(__instance, false);
                            AimVelocityField?.SetValue(__instance, true);
                        }
                    }

                    ActiveOverrides.Remove(aircraft.persistentID);
                    plugin.Coordinator.UpdateFormationMetrics(aircraft, 0f, true);
                    return;
                }

                // =====================================================================
                // WINGMAN STRICT FORMATION FOLLOWING (slotIndex > 0, WingState.Formation)
                // =====================================================================
                Aircraft leader = state.leader;
                if (leader == null || leader.disabled || leader.radarAlt < 60f)
                {
                    ActiveOverrides.Remove(aircraft.persistentID);
                    return;
                }

                bool holdFormation = plugin.Coordinator.ShouldHoldFormation(aircraft, state, slotIndex, null, null, 0);
                if (!holdFormation)
                {
                    ActiveOverrides.Remove(aircraft.persistentID);
                    plugin.Coordinator.UpdateFormationMetrics(aircraft, 0f, false);
                    return;
                }

                GlobalPosition leaderPos = leader.GlobalPosition();
                Vector3 leaderFwd = HorizontalForward(leader);
                Vector3 leaderRight = Vector3.Cross(Vector3.up, leaderFwd).normalized;
                float leaderVy = leader.rb != null ? leader.rb.linearVelocity.y : 0f;

                Vector3 localOffset = WingGroupDefinition.ComputeFormationSlotOffset(
                    def.formationShape, slotIndex, def.formationSpacing, def.verticalStep);

                GlobalPosition slotPos = leaderPos
                    + leaderRight * localOffset.x
                    + Vector3.up * localOffset.y
                    + leaderFwd * localOffset.z;

                GlobalPosition acPosW = aircraft.GlobalPosition();
                float slotErr = FastMath.Distance(acPosW, slotPos);
                plugin.Coordinator.UpdateFormationMetrics(aircraft, slotErr, true);

                bool hardManeuver = state.collectiveDefenseActive || state.leaderManeuveringHard;
                float lookahead = hardManeuver
                    ? Mathf.Clamp(aircraft.speed * 1.8f, 380f, 850f)
                    : Mathf.Clamp(aircraft.speed * 2.8f, 600f, 1150f);

                GlobalPosition aimPoint = slotPos + leaderFwd * lookahead;
                Vector3 toAim = aimPoint - acPosW;
                toAim.y = 0f;
                Vector3 aimDir = toAim.sqrMagnitude > 0.001f ? toAim.normalized : leaderFwd;

                // During collective defense deck-dive, match leader's commanded targetHeight immediately so all 4 dive as ONE aircraft!
                bool radarDeckDive = state.collectiveDefenseActive && !state.wingIncomingMissileIsIR;
                float desiredTargetHeight = radarDeckDive
                    ? Mathf.Clamp(state.leaderTargetHeight + localOffset.y, 240f, 8000f)
                    : Mathf.Clamp(leader.radarAlt + localOffset.y, 220f, 8000f);
                bool desiredFollowTerrain = radarDeckDive || aircraft.radarAlt < 380f;

                float desiredY = radarDeckDive
                    ? (acPosW.y - aircraft.radarAlt) + desiredTargetHeight
                    : (slotPos.y + leaderVy * (hardManeuver ? 1.1f : 0.6f));
                float yErr = desiredY - acPosW.y;
                float climbSlope = ComputeDampedClimbSlope(aircraft, yErr, hardManeuver ? 0.30f : 0.20f);
                GlobalPosition smoothDest = acPosW + (aimDir + Vector3.up * climbSlope) * 3500f;

                float massW = aircraft.rb != null ? aircraft.rb.mass : 15000f;
                float heavyW = Mathf.Clamp01((massW - 18000f) / 45000f);
                float desiredEffort = hardManeuver
                    ? Mathf.Lerp(0.92f, 0.65f, heavyW)
                    : (slotErr > 450f ? Mathf.Lerp(0.70f, 0.45f, heavyW) : Mathf.Lerp(0.45f, 0.30f, heavyW));

                // Velocity + along-track PD throttle matching so the wing flies like one aircraft
                float alongError = Vector3.Dot(slotPos - acPosW, leaderFwd);
                float speedDelta = (leader.speed - aircraft.speed) + Mathf.Clamp(alongError * 0.22f, -60f, 95f);
                float matchedThrottle = (slotErr > 750f && alongError > 0f)
                    ? 1.0f
                    : Mathf.Clamp(state.leaderThrottle + speedDelta * 0.016f, 0.20f, 1.0f);

                DestinationField?.SetValue(__instance, smoothDest);
                TargetHeightField?.SetValue(__instance, desiredTargetHeight);
                FollowTerrainField?.SetValue(__instance, desiredFollowTerrain);
                AimVelocityField?.SetValue(__instance, true);
                AimEffortField?.SetValue(__instance, desiredEffort);
                if (inputs != null)
                {
                    inputs.throttle = matchedThrottle;
                }

                // Store override so RunEvadeMode postfix keeps wingmen in strict formation (while still letting them pop countermeasures!)
                ActiveOverrides[aircraft.persistentID] = new FormationControlOverride
                {
                    destination = smoothDest,
                    targetHeight = desiredTargetHeight,
                    followTerrain = desiredFollowTerrain,
                    aimEffort = desiredEffort,
                    throttle = matchedThrottle,
                    fixedFrame = Time.frameCount
                };
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in RunAttackMode postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "RunEvadeMode")]
    internal static class AiPilotRunEvadeModePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");
        private static readonly FieldInfo ControlInputsField = AccessTools.Field(typeof(PilotBaseState), "controlInputs");
        private static readonly FieldInfo TargetHeightField = AccessTools.Field(typeof(AIPilotCombatModes), "targetHeight");
        private static readonly FieldInfo FollowTerrainField = AccessTools.Field(typeof(AIPilotCombatModes), "followTerrain");
        private static readonly FieldInfo AimVelocityField = AccessTools.Field(typeof(AIPilotCombatModes), "aimVelocity");
        private static readonly FieldInfo AimEffortField = AccessTools.Field(typeof(AIPilotCombatModes), "aimEffort");

        private static void Postfix(AIPilotCombatModes __instance, ref GlobalPosition evadeDestination)
        {
            try
            {
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;

                if (!AiPilotRunAttackModePatch.ActiveOverrides.TryGetValue(aircraft.persistentID, out var ov))
                    return;

                // Only apply if freshly computed in this physics step
                if (ov.fixedFrame != Time.frameCount)
                    return;

                // Vanilla RunEvadeMode already ran and triggered flares/jammer if needed.
                // Now override steering & throttle back to the strict formation / leader collective defense maneuver!
                evadeDestination = ov.destination;
                TargetHeightField?.SetValue(__instance, ov.targetHeight);
                FollowTerrainField?.SetValue(__instance, ov.followTerrain);
                AimVelocityField?.SetValue(__instance, true);
                AimEffortField?.SetValue(__instance, ov.aimEffort);

                var inputs = ControlInputsField?.GetValue(__instance) as ControlInputs;
                if (inputs != null)
                {
                    inputs.throttle = ov.throttle;
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in RunEvadeMode postfix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AutopilotPlane), nameof(AutopilotPlane.AutoAim))]
    internal static class AutopilotPlaneFormationBankPatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(Autopilot), "aircraft");

        private static void Prefix(AutopilotPlane __instance, ref float bankAllowed, ref float effort)
        {
            try
            {
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null || __instance == null) return;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return;
                if (aircraft.radarAlt <= 100f) return;

                if (plugin.Coordinator.TryGetMembership(aircraft, out var state, out int slotIndex) && state.members.Count >= 2)
                {
                    // Never limit bank/effort during CQC Break, collective missile defense, or hard tactical maneuvers!
                    if (state.wingState == WingState.Break ||
                        state.collectiveDefenseActive ||
                        state.leaderManeuveringHard)
                        return;

                    bool settledWingman = slotIndex > 0 &&
                        state.memberHoldingFormation.TryGetValue(aircraft.persistentID, out bool holding) && holding &&
                        (!state.memberSlotErrors.TryGetValue(aircraft.persistentID, out float err) || err < 500f);

                    if (slotIndex == 0 || settledWingman)
                    {
                        bool loitering = state.formationTactic == WingFormationTactic.CapOrbit;
                        float maxBank = loitering
                            ? Mathf.Min(state.definition.maxBankAngle, 28f)
                            : Mathf.Clamp(state.definition.maxBankAngle, 25f, 75f);
                        bankAllowed = Mathf.Min(bankAllowed, maxBank);
                        effort = Mathf.Min(effort, loitering ? 0.35f : 0.55f);
                    }
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in AutopilotPlane.AutoAim prefix: {ex}");
            }
        }
    }

    [HarmonyPatch(typeof(AIPilotCombatModes), "ApplyThreatAvoidance")]
    internal static class AiPilotThreatAvoidancePatch
    {
        private static readonly FieldInfo AircraftField = AccessTools.Field(typeof(PilotBaseState), "aircraft");

        private static bool Prefix(AIPilotCombatModes __instance)
        {
            try
            {
                var plugin = WingGroupPlugin.Instance;
                if (plugin == null) return true;

                var aircraft = AircraftField?.GetValue(__instance) as Aircraft;
                if (aircraft == null || !aircraft.IsServer || aircraft.Player != null) return true;

                if (plugin.Coordinator.TryGetMembership(aircraft, out var state, out int slotIndex) &&
                    state.wingState == WingState.Formation && slotIndex > 0)
                {
                    // Wingmen in Formation never swerve away on their own
                    return false;
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error in ApplyThreatAvoidance prefix: {ex}");
            }
            return true;
        }
    }

    [HarmonyPatch(typeof(AircraftOptions))]
    internal static class AircraftOptionsSelectionPatch
    {
        private static readonly FieldInfo TargetsField = AccessTools.Field(typeof(UnitPanelOptions), "targets");

        [HarmonyPatch("SetupInner")]
        [HarmonyPostfix]
        private static void SetupInnerPostfix(AircraftOptions __instance) => UpdateSelection(__instance);

        [HarmonyPatch("OnTargetsChanged")]
        [HarmonyPostfix]
        private static void OnTargetsChangedPostfix(AircraftOptions __instance) => UpdateSelection(__instance);

        [HarmonyPatch("Cleanup")]
        [HarmonyPostfix]
        private static void CleanupPostfix() => WingGroupPlugin.Instance?.ClearSelectedEditorAircraft();

        private static void UpdateSelection(AircraftOptions instance)
        {
            try
            {
                if (WingGroupPlugin.Instance == null || instance == null) return;
                var multi = TargetsField?.GetValue(instance) as MultiSelect<SavedUnit>;
                if (multi != null && multi.Targets != null)
                {
                    WingGroupPlugin.Instance.SetSelectedEditorAircraft(multi.Targets);
                }
                else
                {
                    WingGroupPlugin.Instance.ClearSelectedEditorAircraft();
                }
            }
            catch (Exception ex)
            {
                WingGroupPlugin.Log?.LogError($"Error reading AircraftOptions selection: {ex}");
            }
        }
    }
}
