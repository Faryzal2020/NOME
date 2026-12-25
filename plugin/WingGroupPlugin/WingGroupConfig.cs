using System;
using System.Collections.Generic;
using Newtonsoft.Json;
using UnityEngine;

namespace WingGroupPlugin
{
    public class WingGroupSidecar
    {
        public string missionName;
        public List<WingGroupDefinition> wingGroups = new List<WingGroupDefinition>();
    }

    public class WingGroupDefinition
    {
        public string id = "Wing1";
        public List<string> groupNames = new List<string>();
        public List<string> unitNames = new List<string>();
        public string preferredLeaderName = "";

        // Formation geometry & flight control
        public string formationShape = "FingerFour";
        public float formationSpacing = 180f;
        public float verticalStep = 20f;
        public float cruiseThrottleCap = 0.78f;
        public float maxBankAngle = 40f;

        // Combat & mutual cover behavior
        public bool missileOnlyInFormation = true;
        public float coverRadius = 15000f;
        public float closeSelfDefenseRadius = 5000f;
        public bool allowBriefSnapTurnForCover = true;
        public bool evadeIncomingMissiles = true;
        public bool coordinateSalvos = true;

        // Tactical BVR/WVR role switching & missile economy
        public bool tacticalRoleSwitching = true;
        public bool missileEconomyMode = true;
        public float perTargetShotCooldown = 9.0f;
        public float missileMaxRangeFactor = 0.85f;

        // Close-combat spread, bracket & drag-and-bag (legacy fields kept for sidecar compatibility)
        public bool combatSpreadEnabled = false;
        public float combatSpreadTriggerRadius = 18000f;
        public float combatSpreadSpacing = 2200f;
        public float baitDetectRadius = 12000f;
        public float baitAspectDegrees = 32f;
        public float flankBehindOffset = 2200f;

        // Wing State (Formation vs Break/CQC) & Collective Leader-Led Defense
        public float cqcBreakRadius = 5500f;
        public float mmrCqcRadius = 14500f;
        public int cqcAggressionEnemyCount = 2;
        public float cqcAggressionDefenseSeconds = 3.0f;
        public float cqcRejoinRadius = 8500f;
        public float cqcRejoinHoldSeconds = 4.0f;
        public bool collectiveMissileDefense = true;

        // Scythe / Long-Range A2A Hit-and-Run in Formation
        public float hitAndRunStandoffMin = 16000f;
        public float hitAndRunRecommitDist = 26000f;
        public float hitAndRunPumpDuration = 14.0f;

        // IRM / MMR Defensive-Pulse Close-In in Formation
        public float defensivePulseSeconds = 4.0f;
        public float pushInPulseSeconds = 6.5f;
        public float incomingEnemyThreatRadius = 28000f;
        public float incomingEnemyAspectDegrees = 48f;

        // Multi-Wing Flank Offset & Overwhelmed Disengage / Energy-Reset
        public float multiWingFlankOffset = 6500f;
        public bool overwhelmedDisengageEnabled = true;
        public float overwhelmedClearLockSeconds = 4.0f;
        public float overwhelmedRetryDist = 16500f;
        public float overwhelmedTargetAlt = 2600f;
        public float overwhelmedMinSpeedForClimb = 255f;

        // Strategic out-of-WVR flight routine (AA-only CAP, SAM/ship avoidance, mixed-loadout dynamic decisions)
        public bool enableStrategicRoutine = true;
        public bool avoidEnemySamAndShips = true;
        public float samAvoidanceBuffer = 1.25f;
        public float longRangeMissileThreshold = 18000f;
        public float friendlyCapOrbitRadius = 6000f;
        public float friendlyCapAltitude = 3000f;
        public float interceptReactionRadius = 22000f;

        // Boldness (0.0 = very defensive/cautious, 0.5 = balanced, 1.0 = aggressive) & Scimitar/ARH precaution
        public float boldness = 0.60f;
        public bool scimitarPrecautionEnabled = true;
        public float scimitarThreatRadius = 52000f;
        public float scimitarDeckAltitude = 550f;
        public float earlyMissileDetectRadius = 22000f;

        [JsonIgnore]
        public bool isRuntimeOverride = false;

        public static readonly string[] ValidShapes =
        {
            "FingerFour",
            "Vee",
            "EchelonRight",
            "EchelonLeft",
            "LineAbreast",
            "Trail"
        };

        public static Vector3 ComputeFormationSlotOffset(string shape, int slotIndex, float spacing, float verticalStep)
        {
            if (slotIndex <= 0) return Vector3.zero;
            float s = Mathf.Clamp(spacing, 60f, 1500f);
            float vStep = Mathf.Clamp(verticalStep, 0f, 200f);
            string normalized = (shape ?? "FingerFour").Trim();

            if (normalized.Equals("FingerFour", StringComparison.OrdinalIgnoreCase))
            {
                // Classic Finger-Four (1=leader, 2=right echelon, 3=left echelon, 4=far right echelon; 5+ alternate)
                switch (slotIndex)
                {
                    case 1: return new Vector3(s, vStep, -s * 0.75f);
                    case 2: return new Vector3(-s, vStep, -s * 0.85f);
                    case 3: return new Vector3(2f * s, 2f * vStep, -1.5f * s);
                    default:
                        float fSide = (slotIndex % 2 == 1) ? 1f : -1f;
                        int fRank = (slotIndex + 1) / 2;
                        return new Vector3(fSide * fRank * s, fRank * vStep, -fRank * s * 0.85f);
                }
            }
            if (normalized.Equals("EchelonRight", StringComparison.OrdinalIgnoreCase))
            {
                return new Vector3(slotIndex * s, slotIndex * vStep, -slotIndex * s * 0.75f);
            }
            if (normalized.Equals("EchelonLeft", StringComparison.OrdinalIgnoreCase))
            {
                return new Vector3(-slotIndex * s, slotIndex * vStep, -slotIndex * s * 0.75f);
            }
            if (normalized.Equals("LineAbreast", StringComparison.OrdinalIgnoreCase))
            {
                float side = (slotIndex % 2 == 1) ? 1f : -1f;
                int rank = (slotIndex + 1) / 2;
                return new Vector3(side * rank * s, rank * vStep, 0f);
            }
            if (normalized.Equals("Trail", StringComparison.OrdinalIgnoreCase))
            {
                return new Vector3(0f, slotIndex * vStep, -slotIndex * s * 1.4f);
            }

            // Default: "Vee"
            float vSide = (slotIndex % 2 == 1) ? 1f : -1f;
            int vRank = (slotIndex + 1) / 2;
            return new Vector3(vSide * vRank * s, vRank * vStep, -vRank * s * 0.85f);
        }
    }

    public enum WingState
    {
        Formation,
        Break
    }

    public enum WingFormationTactic
    {
        None,
        CollectiveDefense,
        OverwhelmedDisengage,
        HitAndRunApproach,
        HitAndRunPump,
        ShortRangeDefensive,
        ShortRangePushIn,
        GroundAttack,
        CapOrbit
    }

    public enum WingLoadoutProfile
    {
        Unknown,
        AAOnly,
        Mixed,
        StrikeOnly
    }

    public enum WingStrategicState
    {
        FriendlyCapOrbit,
        AirHunt,
        AirIntercept,
        GroundAttack
    }

    public enum WingMemberAssignmentMode
    {
        Leader,
        LeaderTarget,
        CoverThreat,
        CloseSelfDefense,
        DefendEvade,
        DragBait,
        FlankAttack,
        EscortHold,
        LeaderRtb,
        FormationFollow,
        CqcBreak
    }
}
