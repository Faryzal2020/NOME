using System;
using System.Collections.Generic;
using System.Linq;
using UnityEngine;

namespace WingGroupPlugin
{
    internal class WingThreatEntry
    {
        public Unit unit;
        public TrackingInfo trackingInfo;
        public int tier; // 1 = incoming missile, 2 = enemy aircraft, 3 = active AA/SAM
        public float minDistToGroup;
        public float priorityScore;
        public Aircraft threatenedMember;
        public Aircraft chasingWingmate;
        public bool headingTowardWing;
        public float closingSpeed;
        public bool insideEnemySamZone;
    }

    internal struct SamExclusionZone
    {
        public Unit unit;
        public GlobalPosition position;
        public float safeRadius;
    }

    internal class WingMemberTelemetry
    {
        public string aircraftName;
        public string groupId;
        public int slotIndex;
        public WingMemberAssignmentMode mode;
        public string targetName;
        public string weaponName;
        public float slotErrorMeters;
        public bool holdingFormation;
        public bool defending;
        public float lastUpdatedTime;
    }

    internal class WingGroupRuntimeState
    {
        public WingGroupDefinition definition;
        public readonly List<Aircraft> members = new List<Aircraft>();
        public Aircraft leader;
        public Aircraft tacticalAnchor;
        public string lastLeaderName;
        public bool leaderRtb;
        public float leaderThrottle = 0.78f;
        public float leaderTargetHeight = 3000f;
        public bool leaderManeuveringHard;

        // Explicit 2-state wing model: Formation vs Break (CQC only)
        public WingState wingState = WingState.Formation;
        public WingFormationTactic formationTactic = WingFormationTactic.None;
        public float lastCqcEnemySeenAt = -100f;
        public float nearestEnemyAircraftDist = float.MaxValue;
        public Aircraft nearestEnemyAircraft;
        public Aircraft primaryIncomingEnemy;
        public bool hasEnemyHeadingTowardWing;
        public int enemiesInMmrRange;
        public int hotEnemiesInMmrRange;
        public int activeIncomingMissilesCount;
        public float collectiveDefenseStartedAt = -100f;
        public float lastWingMissileLockAt = -100f;
        public readonly Dictionary<PersistentID, Aircraft> memberChasedBy = new Dictionary<PersistentID, Aircraft>();
        public string lastBreakReason = "";

        // Multi-wing pincer flank & overwhelmed disengage / energy reset
        public int wingLateralSign; // -1 = left flank, +1 = right flank, 0 = solo wing
        public bool overwhelmedDisengageActive;
        public bool overwhelmedClearToRejoin; // Phase A (false) = loose terrain escape in Break; Phase B (true) = rejoin Formation & sideclimb
        public float overwhelmedStartedAt = -100f;
        public float overwhelmedRejoinStartedAt = -100f;
        public float overwhelmedCooldownUntil = -100f;
        public string overwhelmedReason = "";
        public GlobalPosition enemyCentroidPos;
        public bool hasEnemyCentroid;
        public int enemiesInCqcCount;
        public int outsideEnemiesCount;
        public bool multiVectorReinforcements;
        public int overwhelmedDisengageEvents;
        public int cqcDragEvents;
        public int friendlyNotchSelections;
        public string lastNotchSupportName = "";
        public float maxBvrApproachAlt;

        // Collective leader-led missile defense (active when in Formation and ANY member is locked by a missile)
        public bool collectiveDefenseActive;
        public float collectiveDefenseUntil = -100f;
        public GlobalPosition wingIncomingMissilePos;
        public Missile wingIncomingMissile;
        public Aircraft wingThreatenedMember;
        public float wingIncomingMissileDist = float.MaxValue;
        public bool wingIncomingMissileIsIR;
        public int collectiveDefenseEvents;
        public int breakStateTransitions;

        // Scythe / Long-Range A2A Hit-and-Run state
        public bool inHitAndRunPump;
        public float pumpUntil = -100f;
        public float firstVolleyShotAt = -100f;
        public int shotsSinceLastPump;
        public int pumpTurnSign = 1;
        public int hitAndRunPumpEvents;

        // IRM / MMR Defensive-Pulse Close-In state
        public bool pulseIsPushIn;
        public float pulsePhaseStartedAt = -100f;
        public int pulseFlankSign = 1;
        public int pulseSwitchEvents;

        // Strategic & loadout classification
        public WingLoadoutProfile loadoutProfile = WingLoadoutProfile.Unknown;
        public WingStrategicState strategicState = WingStrategicState.AirHunt;
        public bool hasLongRangeA2A;
        public bool hasShortMidA2A;
        public float maxA2AMissileRange;
        public bool scimitarThreatPresent;
        public bool hasFriendlyCapAnchor;
        public GlobalPosition friendlyCapAnchor;
        public string friendlyCapAnchorName = "";
        public bool hasEnemyAirbaseSweepTarget;
        public GlobalPosition enemyAirbaseSweepPos;
        public string enemyAirbaseSweepName = "";
        public readonly List<SamExclusionZone> samZones = new List<SamExclusionZone>();

        public Unit leaderTarget;
        public float leaderTargetUpdatedAt;
        public readonly List<WingThreatEntry> threats = new List<WingThreatEntry>();
        public readonly Dictionary<PersistentID, int> groupAssignedAttacks = new Dictionary<PersistentID, int>();
        public readonly Dictionary<PersistentID, float> lastWingShotAtTarget = new Dictionary<PersistentID, float>();
        public readonly HashSet<PersistentID> defendingMembers = new HashSet<PersistentID>();
        public readonly Dictionary<PersistentID, GlobalPosition> earlyIncomingMissilePos = new Dictionary<PersistentID, GlobalPosition>();
        public readonly Dictionary<PersistentID, Missile> earlyIncomingMissileObj = new Dictionary<PersistentID, Missile>();
        public readonly Dictionary<PersistentID, WingMemberAssignmentMode> memberModes = new Dictionary<PersistentID, WingMemberAssignmentMode>();
        public readonly Dictionary<PersistentID, Unit> memberTargets = new Dictionary<PersistentID, Unit>();
        public readonly Dictionary<PersistentID, float> memberSlotErrors = new Dictionary<PersistentID, float>();
        public readonly Dictionary<PersistentID, bool> memberHoldingFormation = new Dictionary<PersistentID, bool>();
        public float maxWingmanLagDistance;
        public int totalMissilesFiredByWing;
        public float lastRefreshTime = -100f;
    }

    internal class WingGroupCoordinator
    {
        private readonly WingGroupPlugin _plugin;
        private readonly Dictionary<string, WingGroupRuntimeState> _states = new Dictionary<string, WingGroupRuntimeState>(StringComparer.OrdinalIgnoreCase);
        private readonly Dictionary<PersistentID, WingGroupRuntimeState> _aircraftToState = new Dictionary<PersistentID, WingGroupRuntimeState>();
        private readonly Dictionary<PersistentID, int> _aircraftToSlot = new Dictionary<PersistentID, int>();
        private readonly Dictionary<string, WingMemberTelemetry> _telemetry = new Dictionary<string, WingMemberTelemetry>(StringComparer.OrdinalIgnoreCase);

        private float _lastGlobalTick = -100f;
        private const float TickInterval = 0.25f;

        public WingGroupCoordinator(WingGroupPlugin plugin)
        {
            _plugin = plugin;
        }

        public void Reset()
        {
            _states.Clear();
            _aircraftToState.Clear();
            _aircraftToSlot.Clear();
            _telemetry.Clear();
            _lastGlobalTick = -100f;
        }

        public void TickIfNeeded(bool force = false)
        {
            float now = Time.timeSinceLevelLoad;
            if (!force && now - _lastGlobalTick < TickInterval)
            {
                return;
            }
            _lastGlobalTick = now;
            RefreshAllGroups(now);
        }

        private void RefreshAllGroups(float now)
        {
            _aircraftToState.Clear();
            _aircraftToSlot.Clear();

            var defs = _plugin.GetAllActiveDefinitionsSnapshot();
            if (defs == null || defs.Count == 0 || UnitRegistry.allAircraft == null)
            {
                _states.Clear();
                return;
            }

            var activeIds = new HashSet<string>(defs.Select(d => d.id ?? ""), StringComparer.OrdinalIgnoreCase);
            var staleKeys = _states.Keys.Where(k => !activeIds.Contains(k)).ToList();
            foreach (var k in staleKeys) _states.Remove(k);

            var matchedBuckets = new Dictionary<string, List<Aircraft>>(StringComparer.OrdinalIgnoreCase);
            foreach (var ac in UnitRegistry.allAircraft)
            {
                if (ac == null || ac.disabled || !ac.IsServer || ac.Player != null || ac.NetworkHQ == null)
                    continue;

                WingGroupDefinition def = _plugin.FindMatchingDefinition(ac);
                if (def == null || string.IsNullOrEmpty(def.id)) continue;

                if (!matchedBuckets.TryGetValue(def.id, out var list))
                {
                    list = new List<Aircraft>();
                    matchedBuckets[def.id] = list;
                }
                list.Add(ac);
            }

            foreach (var def in defs)
            {
                if (def == null || string.IsNullOrEmpty(def.id)) continue;

                if (!_states.TryGetValue(def.id, out var state))
                {
                    state = new WingGroupRuntimeState { definition = def };
                    _states[def.id] = state;
                }
                else
                {
                    state.definition = def;
                }

                state.members.Clear();
                state.defendingMembers.Clear();
                state.earlyIncomingMissilePos.Clear();
                state.earlyIncomingMissileObj.Clear();
                state.memberChasedBy.Clear();
                state.scimitarThreatPresent = false;
                state.nearestEnemyAircraftDist = float.MaxValue;
                state.nearestEnemyAircraft = null;
                state.primaryIncomingEnemy = null;
                state.hasEnemyHeadingTowardWing = false;
                state.enemiesInMmrRange = 0;
                state.hotEnemiesInMmrRange = 0;
                state.activeIncomingMissilesCount = 0;
                state.enemiesInCqcCount = 0;
                state.outsideEnemiesCount = 0;
                state.multiVectorReinforcements = false;
                state.hasEnemyCentroid = false;

                if (matchedBuckets.TryGetValue(def.id, out var bucket) && bucket.Count > 0)
                {
                    FactionHQ anchorHq = bucket[0].NetworkHQ;
                    foreach (var ac in bucket)
                    {
                        if (ac.NetworkHQ == anchorHq)
                        {
                            state.members.Add(ac);
                        }
                    }
                }

                if (state.members.Count == 0)
                {
                    state.leader = null;
                    state.tacticalAnchor = null;
                    state.leaderTarget = null;
                    state.leaderRtb = false;
                    state.collectiveDefenseActive = false;
                    state.wingThreatenedMember = null;
                    state.threats.Clear();
                    state.samZones.Clear();
                    continue;
                }

                state.members.Sort((a, b) => CompareSlotOrder(def, a, b));

                Aircraft newLeader = state.members[0];
                string newLeaderName = GetAircraftName(newLeader);
                if (!string.IsNullOrEmpty(state.lastLeaderName) &&
                    !string.Equals(state.lastLeaderName, newLeaderName, StringComparison.OrdinalIgnoreCase))
                {
                    WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] Leader succession: {state.lastLeaderName} -> {newLeaderName} ({state.members.Count} alive)");
                }

                // Strict formation: ALWAYS anchored on the wing leader
                state.leader = newLeader;
                state.tacticalAnchor = newLeader;
                state.lastLeaderName = newLeaderName;
                state.leaderRtb = IsAircraftRtb(newLeader);

                if (state.leaderTarget != null && state.leaderTarget.disabled)
                {
                    state.leaderTarget = null;
                }

                // Step 1: Map members & detect incoming missiles on ANY wing member
                for (int i = 0; i < state.members.Count; i++)
                {
                    Aircraft m = state.members[i];
                    _aircraftToState[m.persistentID] = state;
                    _aircraftToSlot[m.persistentID] = i;

                    if (HasActiveIncomingMissile(m))
                    {
                        state.defendingMembers.Add(m.persistentID);
                    }
                }

                // Step 1b: Close radar-tracked incoming missile backup (within 9.5km only; primary trigger is MWS lock!)
                if (def.scimitarPrecautionEnabled)
                {
                    DetectEarlyIncomingMissiles(state);
                }

                // Step 2: Classify wing loadout (Scythe/long-range A2A vs IRM/MMR short-mid A2A vs A2G)
                ClassifyWingLoadout(state);

                // Step 3: Build enemy Radar SAM & Warship exclusion zones
                RefreshSamAndShipZones(state);

                // Step 4: Refresh threats, nearest enemy aircraft, head-on incoming aircraft & MMR aggression counts
                RefreshThreatTable(state);

                // Step 4b: Multi-wing lateral flank sign & overwhelmed wing disengage/energy-reset check
                state.wingLateralSign = ComputeMultiWingFlankSign(state);
                UpdateOverwhelmedDisengage(state, now);

                // Step 5: Update 2-state WingState (Formation vs Break/CQC — proximity OR high aggression within MMR range!)
                UpdateWingState(state, now);

                // Step 6: Update collective leader-led missile defense (active when in Formation and ANY member locked)
                UpdateCollectiveMissileDefense(state, now);

                // Step 7: Resolve friendly CAP anchor & update strategic state + formation tactic
                if (def.enableStrategicRoutine)
                {
                    RefreshFriendlyCapAnchor(state);
                }
                bool sisterWingInBreak = HasNearbyFriendlyWingInBreak(state, 28000f);
                UpdateStrategicAndFormationTactic(state, now, sisterWingInBreak);

                // Step 8: Track formation lag relative to leader
                float maxLag = 0f;
                GlobalPosition leaderPos = state.leader.GlobalPosition();
                for (int i = 1; i < state.members.Count; i++)
                {
                    float dist = FastMath.Distance(state.members[i].GlobalPosition(), leaderPos);
                    if (dist > maxLag) maxLag = dist;
                }
                state.maxWingmanLagDistance = maxLag;
                state.lastRefreshTime = now;
            }
        }

        private int ComputeMultiWingFlankSign(WingGroupRuntimeState self)
        {
            if (self == null || self.leader == null || self.leader.disabled) return 0;
            FactionHQ myHq = self.leader.NetworkHQ;
            var sameFactionIds = new List<string>();
            foreach (var kv in _states)
            {
                var other = kv.Value;
                if (other == null || other.members.Count == 0 || other.leader == null || other.leader.disabled) continue;
                if (other.leader.NetworkHQ != myHq) continue;
                sameFactionIds.Add(other.definition.id ?? "");
            }
            if (sameFactionIds.Count < 2) return 0;
            sameFactionIds.Sort(StringComparer.OrdinalIgnoreCase);
            int idx = sameFactionIds.FindIndex(id => string.Equals(id, self.definition.id, StringComparison.OrdinalIgnoreCase));
            return (idx % 2 == 0) ? -1 : 1;
        }

        private void UpdateOverwhelmedDisengage(WingGroupRuntimeState state, float now)
        {
            WingGroupDefinition def = state.definition;
            if (!def.overwhelmedDisengageEnabled || state.members.Count == 0 || state.leader == null)
            {
                state.overwhelmedDisengageActive = false;
                state.overwhelmedClearToRejoin = false;
                return;
            }

            // Track active missile locks across the wing
            bool anyLocked = state.defendingMembers.Count > 0;
            if (!anyLocked)
            {
                for (int i = 0; i < state.members.Count; i++)
                {
                    if (HasActiveIncomingMissile(state.members[i]))
                    {
                        anyLocked = true;
                        break;
                    }
                }
            }
            if (anyLocked)
            {
                state.lastWingMissileLockAt = now;
            }

            // OverwhelmedDisengage is ONLY an option if another friendly wing can help!
            bool hasOtherAliveWing = false;
            bool otherWingDisengaging = false;
            FactionHQ myHq = state.leader.NetworkHQ;
            foreach (var kv in _states)
            {
                var other = kv.Value;
                if (other == null || other == state || other.members.Count == 0 || other.leader == null || other.leader.disabled) continue;
                if (other.leader.NetworkHQ != myHq) continue;
                hasOtherAliveWing = true;
                if (other.overwhelmedDisengageActive) otherWingDisengaging = true;
            }

            if (!hasOtherAliveWing)
            {
                state.overwhelmedDisengageActive = false;
                state.overwhelmedClearToRejoin = false;
                return;
            }

            if (state.overwhelmedDisengageActive)
            {
                float elapsed = now - state.overwhelmedStartedAt;
                bool lockCleared = (now - state.lastWingMissileLockAt) >= Mathf.Clamp(def.overwhelmedClearLockSeconds, 2f, 12f);

                // Phase A (Loose Terrain Escape in Break) -> Phase B (Rejoin Formation & Sideclimb) once clear of immediate threats!
                if (!state.overwhelmedClearToRejoin)
                {
                    bool clearOfCloseEnemies = state.nearestEnemyAircraft == null || state.nearestEnemyAircraftDist >= 10000f;
                    if ((lockCleared && clearOfCloseEnemies) || elapsed >= 14f)
                    {
                        state.overwhelmedClearToRejoin = true;
                        state.overwhelmedRejoinStartedAt = now;
                        WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] OverwhelmedDisengage Phase B: REJOIN & SIDECLIMB (near={state.nearestEnemyAircraftDist:F0}m, spd={state.leader.speed:F0})");
                    }
                }
                else
                {
                    float climbElapsed = now - state.overwhelmedRejoinStartedAt;
                    bool distSafe = state.nearestEnemyAircraft == null ||
                                    state.nearestEnemyAircraftDist >= Mathf.Clamp(def.overwhelmedRetryDist, 12000f, 30000f);
                    bool energyRecovered = (state.leader.speed >= 245f && state.leader.radarAlt >= 1600f) || climbElapsed >= 12f;

                    if ((lockCleared && distSafe && energyRecovered) || elapsed >= 30f)
                    {
                        state.overwhelmedDisengageActive = false;
                        state.overwhelmedClearToRejoin = false;
                        state.overwhelmedReason = "";
                        state.overwhelmedCooldownUntil = now + 12.0f;
                        WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] OverwhelmedDisengage OFF -> RETRY (elapsed={elapsed:F1}s, near={state.nearestEnemyAircraftDist:F0}m, spd={state.leader.speed:F0}, alt={state.leader.radarAlt:F0}m)");
                    }
                }
            }
            else if (state.wingState == WingState.Break && !otherWingDisengaging && now >= state.overwhelmedCooldownUntil)
            {
                // Evaluate the 3 true-disadvantage conditions ONLY during active CQC (Break):
                // 1. Multiple incoming enemies from different vectors while CQC with >= 2 targets is not done yet
                bool condMultiVector = state.enemiesInCqcCount >= 2 && state.multiVectorReinforcements;

                // 2. Multiple wing members defensive/chased AND missile count running low (avg <= 3 missiles/plane)
                int defensiveCount = 0;
                int lowEnergyCount = 0;
                int totalMissiles = 0;
                for (int i = 0; i < state.members.Count; i++)
                {
                    var m = state.members[i];
                    if (state.defendingMembers.Contains(m.persistentID) ||
                        state.memberChasedBy.ContainsKey(m.persistentID) ||
                        HasActiveIncomingMissile(m))
                    {
                        defensiveCount++;
                    }
                    if (m.speed < 210f && m.radarAlt < 1200f)
                    {
                        lowEnergyCount++;
                    }
                    if (m.weaponStations != null)
                    {
                        for (int s = 0; s < m.weaponStations.Count; s++)
                        {
                            var st = m.weaponStations[s];
                            if (st != null && !st.Cargo && st.WeaponInfo != null && st.WeaponInfo.missile)
                                totalMissiles += st.Ammo;
                        }
                    }
                }
                float avgMissiles = state.members.Count > 0 ? (float)totalMissiles / state.members.Count : 0f;
                int defThreshold = Math.Max(2, (state.members.Count + 1) / 2);
                bool condDefLowAmmo = defensiveCount >= defThreshold && avgMissiles <= 3.0f;

                // 3. Most wing members low energy with outside enemies waiting to bounce the turnfight
                bool condLowEnergyOutside = lowEnergyCount > state.members.Count / 2 && state.outsideEnemiesCount >= 2;

                if (condMultiVector || condDefLowAmmo || condLowEnergyOutside)
                {
                    state.overwhelmedDisengageActive = true;
                    state.overwhelmedClearToRejoin = false; // Start in Phase A: loose terrain escape (NOT forced tight formation!)
                    state.overwhelmedStartedAt = now;
                    state.overwhelmedDisengageEvents++;
                    state.overwhelmedReason = condMultiVector
                        ? $"MultiVector(cqc={state.enemiesInCqcCount},out={state.outsideEnemiesCount})"
                        : (condDefLowAmmo
                            ? $"DefLowAmmo(def={defensiveCount}/{state.members.Count},avgMsl={avgMissiles:F1})"
                            : $"LowEnergy(lowE={lowEnergyCount}/{state.members.Count},out={state.outsideEnemiesCount})");
                    WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] OverwhelmedDisengage ON -> Phase A Loose Escape ({state.overwhelmedReason})");
                }
            }
        }

        public bool TryFindFriendlyNotchSupportPosition(WingGroupRuntimeState self, out GlobalPosition supportPos, out string supportName)
        {
            supportPos = default;
            supportName = "";
            if (self == null || self.leader == null || self.leader.disabled || self.leader.NetworkHQ == null)
                return false;

            GlobalPosition myPos = self.leader.GlobalPosition();
            FactionHQ myHq = self.leader.NetworkHQ;

            // Priority 1: Nearest alive friendly wing (move closer to sister wing when notching!)
            float bestWingDist = float.MaxValue;
            foreach (var kv in _states)
            {
                var other = kv.Value;
                if (other == null || other == self || other.members.Count == 0 || other.leader == null || other.leader.disabled) continue;
                if (other.leader.NetworkHQ != myHq) continue;
                float d = FastMath.Distance(myPos, other.leader.GlobalPosition());
                if (d < bestWingDist)
                {
                    bestWingDist = d;
                    supportPos = other.leader.GlobalPosition();
                    supportName = other.definition.id ?? GetAircraftName(other.leader);
                }
            }
            if (bestWingDist < float.MaxValue)
            {
                return true;
            }

            // Priority 2: If no other friendly wing exists, look for nearest friendly AA-capable plane!
            if (UnitRegistry.allAircraft != null)
            {
                float bestPlaneDist = float.MaxValue;
                for (int i = 0; i < UnitRegistry.allAircraft.Count; i++)
                {
                    var ac = UnitRegistry.allAircraft[i];
                    if (ac == null || ac.disabled || ac.NetworkHQ != myHq) continue;
                    if (self.members.Contains(ac)) continue;
                    if (!HasAnyA2AMissile(ac)) continue;

                    float d = FastMath.Distance(myPos, ac.GlobalPosition());
                    if (d < bestPlaneDist)
                    {
                        bestPlaneDist = d;
                        supportPos = ac.GlobalPosition();
                        supportName = GetAircraftName(ac);
                    }
                }
                if (bestPlaneDist < float.MaxValue)
                {
                    return true;
                }
            }

            return false;
        }

        private static bool HasAnyA2AMissile(Aircraft ac)
        {
            if (ac == null || ac.weaponStations == null) return false;
            for (int i = 0; i < ac.weaponStations.Count; i++)
            {
                var st = ac.weaponStations[i];
                if (st == null || st.Ammo <= 0 || st.Cargo || st.WeaponInfo == null) continue;
                var wi = st.WeaponInfo;
                if (wi.missile && (wi.effectiveness.antiAir > 0.1f || wi.targetRequirements.maxAltitude > 1000f))
                    return true;
            }
            return false;
        }

        public bool TryFindNearestUnchasedWingmate(Aircraft chased, WingGroupRuntimeState state, out Aircraft helper)
        {
            helper = null;
            if (chased == null || state == null || state.members.Count < 2) return false;
            GlobalPosition myPos = chased.GlobalPosition();
            float bestDist = float.MaxValue;
            for (int i = 0; i < state.members.Count; i++)
            {
                var m = state.members[i];
                if (m == null || m.disabled || m == chased) continue;
                if (state.memberChasedBy.ContainsKey(m.persistentID) || HasActiveIncomingMissile(m)) continue;
                float d = FastMath.Distance(myPos, m.GlobalPosition());
                // Cap drag distance to 8km so CQC wingmates never drift 30km away from the furball
                if (d >= 1500f && d <= 8000f && d < bestDist)
                {
                    bestDist = d;
                    helper = m;
                }
            }
            return helper != null;
        }

        private static void UpdateWingState(WingGroupRuntimeState state, float now)
        {
            WingGroupDefinition def = state.definition;
            WingState prev = state.wingState;

            // During OverwhelmedDisengage:
            // - Phase A (!overwhelmedClearToRejoin): stay in Break so each member escapes low using terrain & evades missiles individually!
            // - Phase B (overwhelmedClearToRejoin): transition to Formation to rejoin & sideclimb!
            if (state.overwhelmedDisengageActive)
            {
                state.wingState = state.overwhelmedClearToRejoin ? WingState.Formation : WingState.Break;
                return;
            }

            float breakRadius = Mathf.Clamp(def.cqcBreakRadius, 2000f, 10000f);
            float mmrRadius = Mathf.Clamp(def.mmrCqcRadius, breakRadius + 2000f, 18000f);
            float rejoinRadius = Mathf.Max(def.cqcRejoinRadius, breakRadius + 2000f);
            float rejoinHold = Mathf.Clamp(def.cqcRejoinHoldSeconds, 1.5f, 15f);
            int aggressionHotThreshold = Mathf.Clamp(def.cqcAggressionEnemyCount, 1, 6);
            float aggressionDefSec = Mathf.Clamp(def.cqcAggressionDefenseSeconds, 1.5f, 12f);

            // Count distinct active incoming missiles targeting wing members (MWS + early radar-tracked)
            var uniqueMissiles = new HashSet<PersistentID>();
            for (int i = 0; i < state.members.Count; i++)
            {
                var m = state.members[i];
                var mws = m.GetMissileWarningSystem();
                if (mws == null || mws.knownMissiles == null) continue;
                for (int j = 0; j < mws.knownMissiles.Count; j++)
                {
                    var msl = mws.knownMissiles[j];
                    if (msl != null && !msl.disabled && msl.targetID == m.persistentID)
                        uniqueMissiles.Add(msl.persistentID);
                }
            }
            foreach (var kv in state.earlyIncomingMissileObj)
            {
                if (kv.Value != null && !kv.Value.disabled)
                    uniqueMissiles.Add(kv.Value.persistentID);
            }
            state.activeIncomingMissilesCount = uniqueMissiles.Count;

            float colDefDur = (state.collectiveDefenseActive && state.collectiveDefenseStartedAt > 0f)
                ? (now - state.collectiveDefenseStartedAt)
                : 0f;

            bool hardCloseCqc = state.nearestEnemyAircraft != null && state.nearestEnemyAircraftDist <= breakRadius;
            bool highAggressionInMmr = state.enemiesInMmrRange > 0 && (
                state.hotEnemiesInMmrRange >= aggressionHotThreshold ||
                state.enemiesInMmrRange >= aggressionHotThreshold + 1 ||
                state.activeIncomingMissilesCount >= 2 ||
                colDefDur >= aggressionDefSec
            );

            bool shouldBreak = hardCloseCqc || highAggressionInMmr;
            // Once in Break (CQC), finish the furball: don't prematurely rejoin Formation while enemies are still inside MMR range!
            bool stillInCqcPressure = (state.nearestEnemyAircraft != null && state.nearestEnemyAircraftDist <= Mathf.Max(rejoinRadius, mmrRadius)) ||
                                      state.activeIncomingMissilesCount >= 2;

            if (shouldBreak)
            {
                state.lastCqcEnemySeenAt = now;
                if (state.wingState != WingState.Break)
                {
                    state.wingState = WingState.Break;
                    state.breakStateTransitions++;
                    state.collectiveDefenseActive = false;
                    state.collectiveDefenseStartedAt = -100f;
                    state.inHitAndRunPump = false;
                    state.lastBreakReason = hardCloseCqc
                        ? $"CloseCQC({state.nearestEnemyAircraftDist:F0}m)"
                        : $"MMRAggression(inMMR={state.enemiesInMmrRange},hot={state.hotEnemiesInMmrRange},msl={state.activeIncomingMissilesCount},defDur={colDefDur:F1}s)";
                    WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] WingState: {prev} -> Break ({state.lastBreakReason}, nearest={state.nearestEnemyAircraftDist:F0}m)");
                }
            }
            else if (state.wingState == WingState.Break)
            {
                if (stillInCqcPressure)
                {
                    state.lastCqcEnemySeenAt = now;
                }
                else if (now - state.lastCqcEnemySeenAt >= rejoinHold)
                {
                    state.wingState = WingState.Formation;
                    state.lastBreakReason = "";
                    WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] WingState: Break -> Formation (nearest={state.nearestEnemyAircraftDist:F0}m, inMMR={state.enemiesInMmrRange}, hot={state.hotEnemiesInMmrRange})");
                }
            }
        }

        private static void UpdateCollectiveMissileDefense(WingGroupRuntimeState state, float now)
        {
            WingGroupDefinition def = state.definition;
            bool wasActive = state.collectiveDefenseActive;

            if (!def.collectiveMissileDefense || !def.evadeIncomingMissiles || state.wingState == WingState.Break)
            {
                state.collectiveDefenseActive = false;
                state.wingThreatenedMember = null;
                state.wingIncomingMissileDist = float.MaxValue;
                return;
            }

            float bestDist = float.MaxValue;
            GlobalPosition bestPos = default;
            Missile bestMissile = null;
            Aircraft bestMember = null;
            bool bestIsIR = false;

            // 1. Check active MWS knownMissiles on ALL wing members
            for (int i = 0; i < state.members.Count; i++)
            {
                Aircraft m = state.members[i];
                var mws = m.GetMissileWarningSystem();
                if (mws == null || mws.knownMissiles == null) continue;

                for (int j = 0; j < mws.knownMissiles.Count; j++)
                {
                    Missile msl = mws.knownMissiles[j];
                    if (msl == null || msl.disabled || msl.targetID != m.persistentID) continue;

                    float d = FastMath.Distance(m.GlobalPosition(), msl.GlobalPosition());
                    if (d < bestDist)
                    {
                        bestDist = d;
                        bestPos = msl.GlobalPosition();
                        bestMissile = msl;
                        bestMember = m;
                        bestIsIR = IsMissileIR(m, msl);
                    }
                }
            }

            // 2. Also check early radar-tracked incoming missiles targeting ANY member
            foreach (var kv in state.earlyIncomingMissilePos)
            {
                Aircraft m = state.members.FirstOrDefault(x => x.persistentID == kv.Key);
                if (m == null) continue;
                float d = FastMath.Distance(m.GlobalPosition(), kv.Value);
                if (d < bestDist)
                {
                    bestDist = d;
                    bestPos = kv.Value;
                    state.earlyIncomingMissileObj.TryGetValue(kv.Key, out bestMissile);
                    bestMember = m;
                    bestIsIR = bestMissile != null && IsMissileIR(m, bestMissile);
                }
            }

            if (bestMember != null)
            {
                state.collectiveDefenseActive = true;
                state.collectiveDefenseUntil = now + 1.5f;
                state.wingIncomingMissilePos = bestPos;
                state.wingIncomingMissile = bestMissile;
                state.wingThreatenedMember = bestMember;
                state.wingIncomingMissileDist = bestDist;
                state.wingIncomingMissileIsIR = bestIsIR;

                // Ensure threatened member activates appropriate countermeasures (jammer for radar, flares for IR) while holding formation!
                if (bestDist < 11000f && bestMissile != null && bestMember.countermeasureManager != null)
                {
                    try
                    {
                        bestMember.countermeasureManager.ChooseCountermeasure(bestMissile);
                        if (!bestMember.countermeasureTrigger)
                        {
                            bestMember.Countermeasures(active: true, bestMember.countermeasureManager.activeIndex);
                        }
                    }
                    catch { }
                }

                if (!wasActive)
                {
                    state.collectiveDefenseStartedAt = now;
                    state.collectiveDefenseEvents++;
                    WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] Collective Defense ON: leader {GetAircraftName(state.leader)} defending for {GetAircraftName(bestMember)} (mslDist={bestDist:F0}m, IR={bestIsIR})");
                }
            }
            else if (wasActive && now < state.collectiveDefenseUntil)
            {
                state.collectiveDefenseActive = true;
            }
            else
            {
                state.collectiveDefenseActive = false;
                state.collectiveDefenseStartedAt = -100f;
                state.wingIncomingMissile = null;
                state.wingThreatenedMember = null;
                state.wingIncomingMissileDist = float.MaxValue;
                if (wasActive)
                {
                    // Release countermeasures on all wing members once threat clears
                    for (int i = 0; i < state.members.Count; i++)
                    {
                        var m = state.members[i];
                        if (m != null && !m.disabled && m.countermeasureTrigger && m.countermeasureManager != null)
                        {
                            try { m.Countermeasures(active: false, m.countermeasureManager.activeIndex); } catch { }
                        }
                    }
                    WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] Collective Defense OFF: resuming formation tactic");
                }
            }
        }

        private static bool IsMissileIR(Aircraft ac, Missile msl)
        {
            try
            {
                if (ac != null && ac.countermeasureManager != null && msl != null)
                {
                    string cm = ac.countermeasureManager.ChooseCountermeasure(msl);
                    return string.Equals(cm, "IR", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch { }
            return false;
        }

        private static void ClassifyWingLoadout(WingGroupRuntimeState state)
        {
            bool hasA2A = false;
            bool hasA2G = false;
            bool hasLongRangeA2A = false;
            bool hasShortMidA2A = false;
            float maxA2ARange = 0f;
            float lrThreshold = Mathf.Max(state.definition.longRangeMissileThreshold, 16000f);

            foreach (var member in state.members)
            {
                if (member == null || member.weaponStations == null) continue;
                foreach (var st in member.weaponStations)
                {
                    if (st == null || st.Ammo <= 0 || st.Cargo || st.WeaponInfo == null) continue;
                    WeaponInfo wi = st.WeaponInfo;
                    if (wi.cargo || wi.troops || wi.rearmGround || wi.rearmShip || wi.sling || wi.jato || wi.gun)
                        continue;

                    bool isA2AMissile = wi.missile && (wi.effectiveness.antiAir > 0.1f || wi.targetRequirements.maxAltitude > 1000f);
                    bool isA2GWeapon = wi.bomb || wi.glideBomb || wi.laserGuided ||
                        (wi.missile && (wi.effectiveness.antiSurface > 0.1f || wi.effectiveness.antiRadar > 0.1f || wi.targetRequirements.maxAltitude <= 500f));

                    if (isA2AMissile)
                    {
                        hasA2A = true;
                        float r = wi.targetRequirements.maxRange;
                        if (r > maxA2ARange) maxA2ARange = r;

                        string wName = wi.weaponName ?? "";
                        bool isLongRangeByName = wName.IndexOf("Scythe", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                                 wName.IndexOf("Scimitar", StringComparison.OrdinalIgnoreCase) >= 0;

                        if (r >= lrThreshold || isLongRangeByName)
                            hasLongRangeA2A = true;
                        else
                            hasShortMidA2A = true;
                    }
                    if (isA2GWeapon)
                    {
                        hasA2G = true;
                    }
                }
            }

            state.hasLongRangeA2A = hasLongRangeA2A;
            state.hasShortMidA2A = hasShortMidA2A;
            state.maxA2AMissileRange = maxA2ARange;

            if (hasA2A && hasA2G) state.loadoutProfile = WingLoadoutProfile.Mixed;
            else if (hasA2A) state.loadoutProfile = WingLoadoutProfile.AAOnly;
            else if (hasA2G) state.loadoutProfile = WingLoadoutProfile.StrikeOnly;
            else state.loadoutProfile = WingLoadoutProfile.Unknown;
        }

        private bool HasNearbyFriendlyWingInBreak(WingGroupRuntimeState self, float maxDist)
        {
            if (self == null || self.leader == null || self.leader.disabled) return false;
            GlobalPosition myPos = self.leader.GlobalPosition();
            FactionHQ myHq = self.leader.NetworkHQ;
            foreach (var kv in _states)
            {
                var other = kv.Value;
                if (other == null || other == self || other.leader == null || other.leader.disabled) continue;
                if (other.leader.NetworkHQ != myHq) continue;
                if (other.wingState == WingState.Break && FastMath.Distance(myPos, other.leader.GlobalPosition()) <= maxDist)
                {
                    return true;
                }
            }
            return false;
        }

        private static void UpdateStrategicAndFormationTactic(WingGroupRuntimeState state, float now, bool sisterWingInBreak)
        {
            WingGroupDefinition def = state.definition;
            WingStrategicState prevStrat = state.strategicState;
            WingFormationTactic prevTactic = state.formationTactic;

            if (state.wingState == WingState.Break)
            {
                state.strategicState = WingStrategicState.AirIntercept;
                state.formationTactic = WingFormationTactic.None;
                return;
            }

            // Detect Scimitar/fighter presence across map
            if (state.leader != null && state.leader.NetworkHQ != null)
            {
                FactionHQ hq = state.leader.NetworkHQ;
                GlobalPosition leaderPos = state.leader.GlobalPosition();
                float scimRadius = Mathf.Max(def.scimitarThreatRadius, 25000f);
                foreach (var kv in hq.trackingDatabase)
                {
                    TrackingInfo ti = kv.Value;
                    if (ti == null || !ti.TryGetUnit(out Unit u) || u == null || u.disabled) continue;
                    if (u.NetworkHQ == null || u.NetworkHQ == hq || !(u is Aircraft)) continue;
                    float d = FastMath.Distance(leaderPos, ti.GetPosition());
                    if (def.scimitarPrecautionEnabled && d <= scimRadius)
                    {
                        string key = u.definition?.jsonKey ?? "";
                        if (key == "Multirole1" || key == "Fighter1" || key == "SmallFighter1" || u.speed > 180f)
                        {
                            state.scimitarThreatPresent = true;
                        }
                    }
                }
            }

            // Determine strategic state
            if (state.loadoutProfile == WingLoadoutProfile.StrikeOnly)
            {
                state.strategicState = WingStrategicState.GroundAttack;
            }
            else if (state.loadoutProfile == WingLoadoutProfile.Mixed)
            {
                if (state.nearestEnemyAircraft != null && state.nearestEnemyAircraftDist <= Mathf.Max(def.interceptReactionRadius, 22000f))
                    state.strategicState = WingStrategicState.AirIntercept;
                else
                    state.strategicState = WingStrategicState.GroundAttack;
            }
            else if (state.loadoutProfile == WingLoadoutProfile.AAOnly)
            {
                if (state.nearestEnemyAircraft != null)
                    state.strategicState = WingStrategicState.AirHunt;
                else
                    state.strategicState = WingStrategicState.FriendlyCapOrbit;
            }
            else
            {
                state.strategicState = state.nearestEnemyAircraft != null
                    ? WingStrategicState.AirHunt
                    : WingStrategicState.FriendlyCapOrbit;
            }

            // Determine Formation Tactic
            if (state.overwhelmedDisengageActive)
            {
                state.formationTactic = WingFormationTactic.OverwhelmedDisengage;
            }
            else if (state.collectiveDefenseActive)
            {
                state.formationTactic = WingFormationTactic.CollectiveDefense;
            }
            else if (state.strategicState == WingStrategicState.GroundAttack)
            {
                state.formationTactic = WingFormationTactic.GroundAttack;
            }
            else if (state.strategicState == WingStrategicState.FriendlyCapOrbit || state.nearestEnemyAircraft == null)
            {
                state.formationTactic = WingFormationTactic.CapOrbit;
            }
            else if (state.hasLongRangeA2A)
            {
                // SCYTHE / LONG-RANGE A2A: Hit-and-Run in Formation!
                float standoffMin = Mathf.Clamp(def.hitAndRunStandoffMin, 10000f, 30000f);
                float recommitDist = Mathf.Max(def.hitAndRunRecommitDist, standoffMin + 6000f);
                float pumpDur = Mathf.Clamp(def.hitAndRunPumpDuration, 6f, 30f);

                if (state.inHitAndRunPump)
                {
                    bool timerDone = now >= state.pumpUntil;
                    bool distSafe = state.nearestEnemyAircraftDist >= recommitDist;
                    bool hardTimeout = now >= state.pumpUntil + 8f;
                    if ((timerDone && (distSafe || state.nearestEnemyAircraftDist >= standoffMin + 3000f)) || hardTimeout)
                    {
                        state.inHitAndRunPump = false;
                        state.shotsSinceLastPump = 0;
                        state.firstVolleyShotAt = -100f;
                    }
                }
                else
                {
                    // Trigger cold pump after the full wing fires a coordinated volley OR if enemy closes inside standoff floor
                    bool volleyComplete = state.shotsSinceLastPump >= state.members.Count ||
                                          (state.shotsSinceLastPump >= 1 && state.firstVolleyShotAt > 0f && now - state.firstVolleyShotAt >= 4.5f);
                    bool enemyTooClose = state.nearestEnemyAircraftDist <= standoffMin;

                    if (volleyComplete || enemyTooClose)
                    {
                        state.inHitAndRunPump = true;
                        state.pumpUntil = now + pumpDur;
                        state.pumpTurnSign = -state.pumpTurnSign;
                        state.hitAndRunPumpEvents++;
                        WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] HitAndRun PUMP started (reason={(volleyComplete ? "volley" : "standoff")}, shots={state.shotsSinceLastPump}, enemyDist={state.nearestEnemyAircraftDist:F0}m)");
                    }
                }

                state.formationTactic = state.inHitAndRunPump
                    ? WingFormationTactic.HitAndRunPump
                    : WingFormationTactic.HitAndRunApproach;
            }
            else if (state.hasShortMidA2A)
            {
                // IRM / MMR ONLY: Defensive against aircraft heading towards them, while trying to get close in formation every few seconds!
                float defSec = Mathf.Clamp(def.defensivePulseSeconds, 3f, 15f);
                float pushSec = Mathf.Clamp(def.pushInPulseSeconds, 2.5f, 12f);

                if (!state.hasEnemyHeadingTowardWing || sisterWingInBreak)
                {
                    // No enemy nose-hot towards us OR a sister wing is already merged in CQC nearby -> push in cleanly in formation!
                    if (!state.pulseIsPushIn)
                    {
                        state.pulseIsPushIn = true;
                        state.pulsePhaseStartedAt = now;
                    }
                    state.formationTactic = WingFormationTactic.ShortRangePushIn;
                }
                else
                {
                    if (state.pulsePhaseStartedAt < 0f)
                    {
                        // Start defensively when first encountering head-on enemies
                        state.pulseIsPushIn = false;
                        state.pulsePhaseStartedAt = now;
                    }

                    float elapsed = now - state.pulsePhaseStartedAt;
                    if (state.pulseIsPushIn && elapsed >= pushSec)
                    {
                        state.pulseIsPushIn = false;
                        state.pulsePhaseStartedAt = now;
                        state.pulseFlankSign = -state.pulseFlankSign;
                        state.pulseSwitchEvents++;
                    }
                    else if (!state.pulseIsPushIn && elapsed >= defSec)
                    {
                        state.pulseIsPushIn = true;
                        state.pulsePhaseStartedAt = now;
                        state.pulseSwitchEvents++;
                    }

                    state.formationTactic = state.pulseIsPushIn
                        ? WingFormationTactic.ShortRangePushIn
                        : WingFormationTactic.ShortRangeDefensive;
                }
            }
            else
            {
                // Out of A2A missiles (guns only) -> close in formation until CQC break
                state.formationTactic = WingFormationTactic.ShortRangePushIn;
            }

            if (prevStrat != state.strategicState || prevTactic != state.formationTactic)
            {
                WingGroupPlugin.Log?.LogInfo($"[Wing:{def.id}] State={state.wingState} Tactic={state.formationTactic} (strat={state.strategicState}, longRange={state.hasLongRangeA2A}, shortMid={state.hasShortMidA2A}, nearestAir={state.nearestEnemyAircraftDist:F0}m, hot={state.hasEnemyHeadingTowardWing})");
            }
        }

        private static void RefreshSamAndShipZones(WingGroupRuntimeState state)
        {
            state.samZones.Clear();
            if (!state.definition.avoidEnemySamAndShips || state.leader == null || state.leader.NetworkHQ == null)
                return;

            FactionHQ hq = state.leader.NetworkHQ;
            float buffer = Mathf.Clamp(state.definition.samAvoidanceBuffer, 1.0f, 2.0f);

            foreach (var kv in hq.trackingDatabase)
            {
                TrackingInfo ti = kv.Value;
                if (ti == null || !ti.TryGetUnit(out Unit unit)) continue;
                if (unit == null || unit.disabled || unit.NetworkHQ == null || unit.NetworkHQ == hq) continue;
                if (unit is Aircraft || unit is Missile) continue;

                float aaRange = unit.GetMaxRangeAntiAir();
                bool isShip = unit is Ship;
                bool isRadarSam = (unit.HasRadarEmission() && unit.definition != null && unit.definition.roleIdentity.antiAir > 0.15f)
                    || aaRange >= 5000f;

                if (!isShip && !isRadarSam) continue;

                float baseRange = isShip ? Mathf.Max(aaRange, 9000f) : Mathf.Max(aaRange, 8000f);
                float safeRadius = Mathf.Clamp(baseRange * buffer, 7000f, 24000f);

                state.samZones.Add(new SamExclusionZone
                {
                    unit = unit,
                    position = ti.GetPosition(),
                    safeRadius = safeRadius
                });
            }
        }

        public static bool CanEngageFromOutsideSamZone(WingGroupRuntimeState state, GlobalPosition targetPos, float weaponMaxRange)
        {
            if (state == null || !state.definition.avoidEnemySamAndShips || state.samZones.Count == 0)
                return true;

            for (int i = 0; i < state.samZones.Count; i++)
            {
                var z = state.samZones[i];
                float distToSam = FastMath.Distance(targetPos, z.position);
                if (distToSam < z.safeRadius)
                {
                    float depthInside = z.safeRadius - distToSam;
                    if (weaponMaxRange * 0.92f < depthInside + 1000f)
                    {
                        return false;
                    }
                }
            }
            return true;
        }

        private static void DetectEarlyIncomingMissiles(WingGroupRuntimeState state)
        {
            if (state.leader == null || state.leader.NetworkHQ == null) return;
            FactionHQ hq = state.leader.NetworkHQ;
            // Detect closing radar-guided missiles within 14km so the wing has time to notch 90 deg + dive together
            float detectRadius = Mathf.Min(Mathf.Clamp(state.definition.earlyMissileDetectRadius, 8000f, 16000f), 14000f);

            foreach (var kv in hq.trackingDatabase)
            {
                TrackingInfo ti = kv.Value;
                if (ti == null || !ti.TryGetUnit(out Unit unit) || unit == null || unit.disabled) continue;
                if (unit.NetworkHQ == null || unit.NetworkHQ == hq) continue;
                if (!(unit is Missile msl)) continue;
                if (msl.rb == null) continue;

                Vector3 mslVel = msl.rb.linearVelocity;
                float mslSpeed = mslVel.magnitude;
                if (mslSpeed < 200f) continue;
                Vector3 mslDir = mslVel / mslSpeed;
                GlobalPosition mslPos = ti.GetPosition();

                Aircraft matchedMember = null;
                if (msl.targetID != PersistentID.None)
                {
                    foreach (var member in state.members)
                    {
                        if (msl.targetID == member.persistentID && FastMath.Distance(mslPos, member.GlobalPosition()) <= detectRadius)
                        {
                            matchedMember = member;
                            break;
                        }
                    }
                }
                else
                {
                    float bestDist = Mathf.Min(detectRadius, 14000f);
                    foreach (var member in state.members)
                    {
                        float dist = FastMath.Distance(mslPos, member.GlobalPosition());
                        if (dist > bestDist) continue;
                        Vector3 toMember = member.GlobalPosition() - mslPos;
                        if (toMember.sqrMagnitude > 1f && Vector3.Angle(mslDir, toMember) < 6f)
                        {
                            bestDist = dist;
                            matchedMember = member;
                        }
                    }
                }

                if (matchedMember != null)
                {
                    state.defendingMembers.Add(matchedMember.persistentID);
                    state.earlyIncomingMissilePos[matchedMember.persistentID] = mslPos;
                    state.earlyIncomingMissileObj[matchedMember.persistentID] = msl;
                }
            }
        }

        public static bool IsInsideSamZone(WingGroupRuntimeState state, GlobalPosition pos, float extraMargin = 0f)
        {
            if (state == null || state.samZones.Count == 0) return false;
            for (int i = 0; i < state.samZones.Count; i++)
            {
                var z = state.samZones[i];
                if (FastMath.InRange(pos, z.position, z.safeRadius + extraMargin))
                {
                    return true;
                }
            }
            return false;
        }

        public static bool TryComputeSamAvoidanceDirection(WingGroupRuntimeState state, GlobalPosition acPos, out Vector3 escapeDir)
        {
            escapeDir = Vector3.zero;
            if (state == null || !state.definition.avoidEnemySamAndShips || state.samZones.Count == 0)
                return false;

            Vector3 repel = Vector3.zero;
            bool triggered = false;
            for (int i = 0; i < state.samZones.Count; i++)
            {
                var z = state.samZones[i];
                Vector3 away = acPos - z.position;
                away.y = 0f;
                float dist = away.magnitude;
                if (dist < z.safeRadius && dist > 1f)
                {
                    float weight = (z.safeRadius - dist) / Mathf.Max(z.safeRadius, 1f) + 0.35f;
                    repel += (away / dist) * weight;
                    triggered = true;
                }
            }

            if (triggered && repel.sqrMagnitude > 0.001f)
            {
                escapeDir = repel.normalized;
                return true;
            }
            return false;
        }

        private static void RefreshFriendlyCapAnchor(WingGroupRuntimeState state)
        {
            state.hasFriendlyCapAnchor = false;
            state.friendlyCapAnchorName = "";
            state.hasEnemyAirbaseSweepTarget = false;
            state.enemyAirbaseSweepName = "";
            if (state.leader == null || state.leader.NetworkHQ == null) return;

            FactionHQ hq = state.leader.NetworkHQ;
            GlobalPosition leaderPos = state.leader.GlobalPosition();

            // Also find nearest enemy airbase for AA FighterSweep when no enemy aircraft are spotted yet
            float bestEnemyAbDist = float.MaxValue;
            if (FactionRegistry.airbaseLookup != null)
            {
                foreach (var kv in FactionRegistry.airbaseLookup)
                {
                    Airbase ab = kv.Value;
                    if (ab == null || ab.CurrentHQ == null || ab.CurrentHQ == hq || ab.center == null) continue;
                    GlobalPosition abPos = ab.center.GlobalPosition();
                    float d = FastMath.Distance(leaderPos, abPos);
                    if (d < bestEnemyAbDist)
                    {
                        bestEnemyAbDist = d;
                        state.enemyAirbaseSweepPos = abPos;
                        state.enemyAirbaseSweepName = ab.SavedAirbase?.UniqueName ?? ab.name ?? "EnemyAirbase";
                        state.hasEnemyAirbaseSweepTarget = true;
                    }
                }
            }

            GlobalPosition referencePos = state.nearestEnemyAircraft != null
                ? state.nearestEnemyAircraft.GlobalPosition()
                : leaderPos;

            float bestScore = float.MaxValue;
            GlobalPosition bestPos = leaderPos;
            string bestName = "";

            if (FactionRegistry.airbaseLookup != null)
            {
                foreach (var kv in FactionRegistry.airbaseLookup)
                {
                    Airbase ab = kv.Value;
                    if (ab == null || ab.CurrentHQ != hq || ab.center == null) continue;
                    GlobalPosition pos = ab.center.GlobalPosition();
                    if (IsInsideSamZone(state, pos)) continue;
                    float d = FastMath.Distance(referencePos, pos);
                    if (d < bestScore)
                    {
                        bestScore = d;
                        bestPos = pos;
                        bestName = ab.SavedAirbase?.UniqueName ?? ab.name ?? "FriendlyAirbase";
                        state.hasFriendlyCapAnchor = true;
                    }
                }
            }

            if (hq.factionUnits != null)
            {
                for (int i = 0; i < hq.factionUnits.Count; i++)
                {
                    if (!UnitRegistry.TryGetUnit(hq.factionUnits[i], out Unit u) || u == null || u.disabled)
                        continue;
                    if (u is Aircraft || u is Missile) continue;
                    bool valuableFriendly = (u is Ship) || u.HasRadarEmission() || (u.definition != null && u.definition.roleIdentity.antiAir > 0.1f);
                    if (!valuableFriendly) continue;

                    GlobalPosition pos = u.GlobalPosition();
                    if (IsInsideSamZone(state, pos)) continue;

                    float d = FastMath.Distance(referencePos, pos);
                    if (d < bestScore)
                    {
                        bestScore = d;
                        bestPos = pos;
                        bestName = !string.IsNullOrEmpty(u.UniqueName) ? u.UniqueName : u.unitName;
                        state.hasFriendlyCapAnchor = true;
                    }
                }
            }

            if (state.hasFriendlyCapAnchor)
            {
                state.friendlyCapAnchor = bestPos;
                state.friendlyCapAnchorName = bestName;
            }
            else
            {
                state.friendlyCapAnchor = leaderPos;
                state.friendlyCapAnchorName = "LocalCAP";
                state.hasFriendlyCapAnchor = true;
            }
        }

        public static bool HasActiveIncomingMissile(Aircraft ac)
        {
            if (ac == null || ac.disabled) return false;
            var mws = ac.GetMissileWarningSystem();
            if (mws == null || mws.knownMissiles == null || mws.knownMissiles.Count == 0) return false;
            for (int i = 0; i < mws.knownMissiles.Count; i++)
            {
                var m = mws.knownMissiles[i];
                if (m != null && !m.disabled && m.targetID == ac.persistentID)
                {
                    return true;
                }
            }
            return false;
        }

        private void RefreshThreatTable(WingGroupRuntimeState state)
        {
            state.threats.Clear();
            state.groupAssignedAttacks.Clear();

            if (state.members.Count == 0 || state.leader == null || state.leader.NetworkHQ == null)
                return;

            FactionHQ hq = state.leader.NetworkHQ;
            WingGroupDefinition def = state.definition;
            float coverRadius = Mathf.Max(def.coverRadius, state.maxA2AMissileRange * 1.15f, 35000f);
            float incomingRadius = Mathf.Clamp(def.incomingEnemyThreatRadius, 12000f, 45000f);
            float incomingAspect = Mathf.Clamp(def.incomingEnemyAspectDegrees, 20f, 70f);

            var seen = new HashSet<PersistentID>();
            var bestChaserDist = new Dictionary<PersistentID, float>();
            float bestIncomingDist = float.MaxValue;
            float mmrRadius = Mathf.Clamp(def.mmrCqcRadius, 6000f, 18000f);

            // Tier 1: Incoming missiles targeting any member of the wing group
            foreach (var member in state.members)
            {
                var mws = member.GetMissileWarningSystem();
                if (mws == null || mws.knownMissiles == null) continue;

                foreach (var missile in mws.knownMissiles)
                {
                    if (missile == null || missile.disabled) continue;
                    if (!seen.Add(missile.persistentID)) continue;

                    TrackingInfo ti = hq.GetTrackingData(missile.persistentID) ?? EnsureServerTracking(hq, missile);
                    if (ti == null) continue;

                    float dist = FastMath.Distance(missile.GlobalPosition(), member.GlobalPosition());
                    if (dist > coverRadius) continue;

                    state.threats.Add(new WingThreatEntry
                    {
                        unit = missile,
                        trackingInfo = ti,
                        tier = 1,
                        minDistToGroup = dist,
                        threatenedMember = member,
                        headingTowardWing = true,
                        closingSpeed = 400f,
                        insideEnemySamZone = false,
                        priorityScore = 100000f - dist
                    });
                }
            }

            // Tier 2 (Enemy Aircraft) & Tier 3 (Active AA / SAM)
            GlobalPosition leaderPos = state.leader.GlobalPosition();
            Vector3 enemyPosSumOffset = Vector3.zero;
            int enemyCentroidCount = 0;
            var incomingOutsideDirs = new List<Vector3>();

            foreach (var kv in hq.trackingDatabase)
            {
                TrackingInfo ti = kv.Value;
                if (ti == null || !ti.TryGetUnit(out Unit unit)) continue;
                if (unit == null || unit.disabled || unit.NetworkHQ == null || unit.NetworkHQ == hq) continue;
                if (!seen.Add(unit.persistentID)) continue;

                bool isAircraft = unit is Aircraft;
                bool isAntiAir = !isAircraft && ((unit.definition != null && unit.definition.roleIdentity.antiAir > 0.2f) || unit.HasRadarEmission());
                if (!isAircraft && !isAntiAir) continue;

                if (!isAircraft && state.loadoutProfile == WingLoadoutProfile.AAOnly) continue;

                GlobalPosition threatPos = ti.GetPosition();
                bool insideSam = isAircraft && IsInsideSamZone(state, threatPos);
                float minDist = float.MaxValue;
                Aircraft closestMember = null;

                foreach (var member in state.members)
                {
                    float d = FastMath.Distance(threatPos, member.GlobalPosition());
                    if (d < minDist)
                    {
                        minDist = d;
                        closestMember = member;
                    }
                }

                if (closestMember == null) continue;

                bool headingToward = false;
                float closing = 0f;
                Aircraft chasedMember = null;

                if (isAircraft)
                {
                    if (minDist < state.nearestEnemyAircraftDist)
                    {
                        state.nearestEnemyAircraftDist = minDist;
                        state.nearestEnemyAircraft = unit as Aircraft;
                    }

                    Vector3 enemyVelDir = (unit.rb != null && unit.rb.linearVelocity.sqrMagnitude > 100f)
                        ? unit.rb.linearVelocity.normalized
                        : unit.transform.forward;

                    Vector3 toWing = leaderPos - threatPos;
                    if (toWing.sqrMagnitude > 1f)
                    {
                        float aspect = Vector3.Angle(enemyVelDir, toWing);
                        closing = unit.rb != null ? Vector3.Dot(unit.rb.linearVelocity, toWing.normalized) : 0f;

                        if (minDist <= incomingRadius && aspect <= incomingAspect && closing > 35f)
                        {
                            headingToward = true;
                            state.hasEnemyHeadingTowardWing = true;
                            if (minDist < bestIncomingDist)
                            {
                                bestIncomingDist = minDist;
                                state.primaryIncomingEnemy = unit as Aircraft;
                            }
                        }
                    }

                    // Track MMR-range aggression, CQC count, outside reinforcements & enemy centroid
                    if (minDist <= 26000f)
                    {
                        enemyPosSumOffset += (threatPos - leaderPos);
                        enemyCentroidCount++;
                    }
                    if (minDist <= 7000f)
                    {
                        state.enemiesInCqcCount++;
                    }
                    else if (minDist <= 24000f)
                    {
                        state.outsideEnemiesCount++;
                        if (headingToward || closing > 30f)
                        {
                            Vector3 dirFromWing = threatPos - leaderPos;
                            dirFromWing.y = 0f;
                            if (dirFromWing.sqrMagnitude > 1f) incomingOutsideDirs.Add(dirFromWing.normalized);
                        }
                    }

                    if (minDist <= mmrRadius)
                    {
                        state.enemiesInMmrRange++;
                        if (headingToward || closing > 35f)
                        {
                            state.hotEnemiesInMmrRange++;
                        }
                    }

                    foreach (var member in state.members)
                    {
                        float md = FastMath.Distance(threatPos, member.GlobalPosition());
                        if (md > mmrRadius + 2000f) continue;
                        Vector3 toMember = member.GlobalPosition() - threatPos;
                        if (toMember.sqrMagnitude <= 1f) continue;
                        float mAspect = Vector3.Angle(enemyVelDir, toMember);
                        float mClosing = unit.rb != null ? Vector3.Dot(unit.rb.linearVelocity, toMember.normalized) : 0f;
                        if (mAspect < 40f && mClosing > 25f)
                        {
                            chasedMember = member;
                            if (!bestChaserDist.TryGetValue(member.persistentID, out float prevD) || md < prevD)
                            {
                                bestChaserDist[member.persistentID] = md;
                                state.memberChasedBy[member.persistentID] = unit as Aircraft;
                            }
                        }
                    }
                }

                if (minDist > coverRadius) continue;

                int tier = isAircraft ? 2 : 3;
                float score = (tier == 2 ? 50000f : 20000f) - minDist;
                if (chasedMember != null) score += 16000f;
                if (headingToward) score += 12000f;
                else if (isAircraft && closing < -40f) score -= 8000f;

                if (insideSam && !state.hasLongRangeA2A)
                {
                    score -= 25000f;
                }

                if (isAntiAir && unit.HasRadarEmission())
                {
                    score += 4000f;
                }

                if (ti.missileAttacks > 0)
                {
                    score -= 30000f;
                }

                state.threats.Add(new WingThreatEntry
                {
                    unit = unit,
                    trackingInfo = ti,
                    tier = tier,
                    minDistToGroup = minDist,
                    threatenedMember = closestMember,
                    chasingWingmate = chasedMember,
                    headingTowardWing = headingToward,
                    closingSpeed = closing,
                    insideEnemySamZone = insideSam,
                    priorityScore = score
                });
            }

            if (enemyCentroidCount > 0)
            {
                state.enemyCentroidPos = leaderPos + (enemyPosSumOffset / enemyCentroidCount);
                state.hasEnemyCentroid = true;
            }
            // Check if >= 2 outside incoming enemies are converging from different vectors (>= 35 deg angular spread)
            if (incomingOutsideDirs.Count >= 2)
            {
                for (int i = 0; i < incomingOutsideDirs.Count && !state.multiVectorReinforcements; i++)
                {
                    for (int j = i + 1; j < incomingOutsideDirs.Count; j++)
                    {
                        if (Vector3.Angle(incomingOutsideDirs[i], incomingOutsideDirs[j]) >= 35f)
                        {
                            state.multiVectorReinforcements = true;
                            break;
                        }
                    }
                }
            }

            state.threats.Sort((a, b) => b.priorityScore.CompareTo(a.priorityScore));
        }

        public bool TryGetMembership(Aircraft aircraft, out WingGroupRuntimeState state, out int slotIndex)
        {
            state = null;
            slotIndex = -1;
            if (aircraft == null) return false;

            TickIfNeeded();
            if (_aircraftToState.TryGetValue(aircraft.persistentID, out state) &&
                _aircraftToSlot.TryGetValue(aircraft.persistentID, out slotIndex))
            {
                return state != null && state.members.Count >= 1;
            }
            return false;
        }

        public bool IsMemberDefending(Aircraft aircraft)
        {
            if (aircraft == null) return false;
            if (TryGetMembership(aircraft, out var state, out _))
            {
                if (state.wingState == WingState.Formation)
                    return state.collectiveDefenseActive;
                return state.defendingMembers.Contains(aircraft.persistentID) || HasActiveIncomingMissile(aircraft);
            }
            return false;
        }

        public bool CanFireMissileAtTarget(Aircraft aircraft, Unit target, WeaponInfo weaponInfo, float targetDist)
        {
            if (aircraft == null || target == null || target.disabled || weaponInfo == null)
                return false;

            if (!TryGetMembership(aircraft, out var state, out int slotIndex))
                return true;

            WingGroupDefinition def = state.definition;
            float b = Mathf.Clamp01(def.boldness);

            if (state.wingState == WingState.Formation)
            {
                // During OverwhelmedDisengage, NEVER attack until threat clears and energy resets
                if (state.overwhelmedDisengageActive)
                {
                    return false;
                }

                // During urgent collective missile defense, hold fire only when missile is dangerously close
                if (state.collectiveDefenseActive && state.wingIncomingMissileDist < 4500f)
                {
                    return false;
                }

                // During Hit-and-Run cold pump, hold missiles while extending
                if (state.formationTactic == WingFormationTactic.HitAndRunPump)
                {
                    return false;
                }

                // In Formation, ensure target is roughly within weapon's forward arc so wingmen don't waste missiles
                if (slotIndex > 0)
                {
                    Vector3 toTgt = target.GlobalPosition() - aircraft.GlobalPosition();
                    float angle = Vector3.Angle(aircraft.transform.forward, toTgt);
                    if (angle > Mathf.Max(weaponInfo.targetRequirements.minAlignment * 1.35f, 55f))
                    {
                        return false;
                    }
                }
            }
            else
            {
                // During OverwhelmedDisengage Phase A (loose escape in Break), hold offensive missiles to conserve low ammo
                if (state.overwhelmedDisengageActive)
                {
                    return false;
                }

                // In Break (CQC), allow free rapid firing (only skip if missile impact is imminent < 1.5km)
                bool underMissileThreat = HasActiveIncomingMissile(aircraft);
                if (underMissileThreat && GetNearestIncomingMissileDist(aircraft, state) < 1500f)
                {
                    return false;
                }
            }

            // AA-only wings never spend missiles on ground/ship targets
            if (state.loadoutProfile == WingLoadoutProfile.AAOnly && !(target is Aircraft) && !(target is Missile))
            {
                return false;
            }

            if (!def.missileEconomyMode)
                return true;

            FactionHQ hq = aircraft.NetworkHQ;
            TrackingInfo ti = hq != null ? hq.GetTrackingData(target.persistentID) : null;

            if (state.wingState == WingState.Formation && ti != null && ti.missileAttacks > 0)
            {
                return false;
            }

            float now = Time.timeSinceLevelLoad;
            float baseCooldown = state.wingState == WingState.Break
                ? 2.0f
                : def.perTargetShotCooldown;
            float effectiveCooldown = state.wingState == WingState.Break
                ? 2.0f
                : Mathf.Lerp(baseCooldown * 1.15f, Mathf.Max(baseCooldown * 0.55f, 3.0f), b);
            if (state.lastWingShotAtTarget.TryGetValue(target.persistentID, out float lastShot) &&
                now - lastShot < effectiveCooldown)
            {
                return false;
            }

            bool isClose = targetDist <= def.cqcBreakRadius;
            float rangeFactor = state.hasLongRangeA2A
                ? Mathf.Clamp(def.missileMaxRangeFactor, 0.70f, 0.95f)
                : Mathf.Clamp(def.missileMaxRangeFactor, 0.60f, 0.92f);
            float maxQualityRange = weaponInfo.targetRequirements.maxRange * rangeFactor;
            if (!isClose && !(target is Missile) && targetDist > maxQualityRange)
            {
                return false;
            }

            return true;
        }

        public void RecordWingMissileShot(Aircraft shooter, Unit target)
        {
            if (shooter == null || target == null) return;
            if (TryGetMembership(shooter, out var state, out _))
            {
                float now = Time.timeSinceLevelLoad;
                state.lastWingShotAtTarget[target.persistentID] = now;
                state.totalMissilesFiredByWing++;

                // Track Scythe volley progress for Hit-and-Run pump trigger
                if (state.wingState == WingState.Formation &&
                    state.hasLongRangeA2A &&
                    !state.inHitAndRunPump &&
                    target is Aircraft)
                {
                    if (state.shotsSinceLastPump == 0)
                    {
                        state.firstVolleyShotAt = now;
                    }
                    state.shotsSinceLastPump++;
                }
            }
        }

        public void RecordLeaderTarget(Aircraft leader, Unit target, WeaponStation station)
        {
            if (!TryGetMembership(leader, out var state, out int slotIndex) || slotIndex != 0)
                return;

            state.leaderTarget = (target != null && !target.disabled) ? target : null;
            state.leaderTargetUpdatedAt = Time.timeSinceLevelLoad;
            var mode = state.wingState == WingState.Break
                ? WingMemberAssignmentMode.CqcBreak
                : (state.collectiveDefenseActive ? WingMemberAssignmentMode.DefendEvade : WingMemberAssignmentMode.Leader);
            state.memberModes[leader.persistentID] = mode;
            state.memberTargets[leader.persistentID] = state.leaderTarget;
            state.memberSlotErrors[leader.persistentID] = 0f;
            state.memberHoldingFormation[leader.persistentID] = (state.wingState == WingState.Formation);

            RecordTelemetry(leader, state, 0, mode, state.leaderTarget, station, 0f, state.wingState == WingState.Formation);
        }

        public bool TryComputeTacticalTarget(
            Aircraft aircraft,
            List<WeaponStation> stationList,
            out CombatAI.TargetSearchResults result)
        {
            result = default;
            if (!TryGetMembership(aircraft, out var state, out int slotIndex))
            {
                return false;
            }

            WingGroupDefinition def = state.definition;
            FactionHQ hq = aircraft.NetworkHQ;
            if (hq == null) return false;

            bool isLeader = (slotIndex == 0);

            // =========================================================================
            // STATE 1: BREAK (CQC) — Individual dogfight & self-defense (or Phase A loose OverwhelmedDisengage)
            // =========================================================================
            if (state.wingState == WingState.Break)
            {
                if (state.overwhelmedDisengageActive)
                {
                    state.memberModes[aircraft.persistentID] = WingMemberAssignmentMode.DefendEvade;
                    state.memberTargets[aircraft.persistentID] = null;
                    RecordTelemetry(aircraft, state, slotIndex, WingMemberAssignmentMode.DefendEvade, null, null, 0f, false);
                    result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: true);
                    return true;
                }

                if (TryFindCqcTarget(aircraft, state, hq, stationList, out Unit cqcTgt, out WeaponStation cqcSt, out float cqcOpp))
                {
                    if (isLeader)
                    {
                        state.leaderTarget = cqcTgt;
                        state.leaderTargetUpdatedAt = Time.timeSinceLevelLoad;
                    }
                    state.memberModes[aircraft.persistentID] = WingMemberAssignmentMode.CqcBreak;
                    state.memberTargets[aircraft.persistentID] = cqcTgt;
                    IncrementGroupAssignment(state, cqcTgt);
                    RecordTelemetry(aircraft, state, slotIndex, WingMemberAssignmentMode.CqcBreak, cqcTgt, cqcSt, GetSlotError(state, aircraft), false);
                    result = new CombatAI.TargetSearchResults(cqcTgt, cqcSt, cqcOpp, outOfAmmo: false, waitingForAlliedAttacks: false);
                    return true;
                }

                // Fallback to vanilla combat AI in CQC if no threat-table match
                return false;
            }

            // =========================================================================
            // STATE 2: FORMATION — Strict formation as one aircraft
            // =========================================================================

            // 2a. Leader RTB -> wingmen follow RTB
            if (!isLeader && state.leaderRtb)
            {
                state.memberModes[aircraft.persistentID] = WingMemberAssignmentMode.LeaderRtb;
                state.memberTargets[aircraft.persistentID] = null;
                RecordTelemetry(aircraft, state, slotIndex, WingMemberAssignmentMode.LeaderRtb, null, null, GetSlotError(state, aircraft), false);
                result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: true, waitingForAlliedAttacks: false);
                return true;
            }

            // 2b. OverwhelmedDisengage or Hit-and-Run Cold Pump -> NEVER attack, focus on defensive extension & energy reset
            if (state.overwhelmedDisengageActive || state.formationTactic == WingFormationTactic.HitAndRunPump)
            {
                var mode = state.overwhelmedDisengageActive
                    ? WingMemberAssignmentMode.DefendEvade
                    : (isLeader ? WingMemberAssignmentMode.Leader : WingMemberAssignmentMode.FormationFollow);
                state.memberModes[aircraft.persistentID] = mode;
                state.memberTargets[aircraft.persistentID] = null;
                RecordTelemetry(aircraft, state, slotIndex, mode, null, null, GetSlotError(state, aircraft), true);
                result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: true);
                return true;
            }

            // 2c. GroundAttack in Formation: leader uses vanilla / CustomAiTargetingPrototype, wingmen support in formation
            if (state.formationTactic == WingFormationTactic.GroundAttack)
            {
                if (isLeader)
                {
                    return false;
                }

                // Wingmen engage leader's target (or cover air threat) strictly from formation
                if (state.leaderTarget != null && !state.leaderTarget.disabled)
                {
                    TrackingInfo ltTi = hq.GetTrackingData(state.leaderTarget.persistentID) ?? EnsureServerTracking(hq, state.leaderTarget);
                    bool alreadyEngaged = def.missileEconomyMode && IsTargetRecentlyEngagedOrInFlight(state, state.leaderTarget, ltTi);
                    if (ltTi != null && !alreadyEngaged &&
                        TrySelectBestStationForTarget(aircraft, state.leaderTarget, ltTi, stationList, missilesOnly: true, bypassSaturation: !def.coordinateSalvos, out WeaponStation st, out float opp))
                    {
                        state.memberModes[aircraft.persistentID] = WingMemberAssignmentMode.LeaderTarget;
                        state.memberTargets[aircraft.persistentID] = state.leaderTarget;
                        IncrementGroupAssignment(state, state.leaderTarget);
                        RecordTelemetry(aircraft, state, slotIndex, WingMemberAssignmentMode.LeaderTarget, state.leaderTarget, st, GetSlotError(state, aircraft), true);
                        result = new CombatAI.TargetSearchResults(state.leaderTarget, st, opp, outOfAmmo: false, waitingForAlliedAttacks: false);
                        return true;
                    }
                }

                state.memberModes[aircraft.persistentID] = WingMemberAssignmentMode.FormationFollow;
                state.memberTargets[aircraft.persistentID] = null;
                RecordTelemetry(aircraft, state, slotIndex, WingMemberAssignmentMode.FormationFollow, null, null, GetSlotError(state, aircraft), true);
                result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: true);
                return true;
            }

            // 2d. Air-to-Air Formation Engagement (HitAndRunApproach, ShortRangeDefensive, ShortRangePushIn, CapOrbit)
            // Coordinate distinct air targets across the wing (1 missile per target) while holding strict formation!
            if (TryFindCoordinatedFormationAirTarget(aircraft, state, hq, stationList, isLeader, out Unit airTgt, out WeaponStation airSt, out float airOpp))
            {
                if (isLeader)
                {
                    state.leaderTarget = airTgt;
                    state.leaderTargetUpdatedAt = Time.timeSinceLevelLoad;
                }
                var mode = isLeader ? WingMemberAssignmentMode.Leader : WingMemberAssignmentMode.FormationFollow;
                state.memberModes[aircraft.persistentID] = mode;
                state.memberTargets[aircraft.persistentID] = airTgt;
                IncrementGroupAssignment(state, airTgt);
                RecordTelemetry(aircraft, state, slotIndex, mode, airTgt, airSt, GetSlotError(state, aircraft), true);
                result = new CombatAI.TargetSearchResults(airTgt, airSt, airOpp, outOfAmmo: false, waitingForAlliedAttacks: false);
                return true;
            }

            // No immediate firing target -> stay in formation without RTBing
            var holdMode = isLeader ? WingMemberAssignmentMode.Leader : WingMemberAssignmentMode.FormationFollow;
            state.memberModes[aircraft.persistentID] = holdMode;
            state.memberTargets[aircraft.persistentID] = null;
            RecordTelemetry(aircraft, state, slotIndex, holdMode, null, null, GetSlotError(state, aircraft), true);
            result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: true);
            return true;
        }

        private bool TryFindCoordinatedFormationAirTarget(
            Aircraft shooter,
            WingGroupRuntimeState state,
            FactionHQ hq,
            List<WeaponStation> stationList,
            bool isLeader,
            out Unit bestTarget,
            out WeaponStation bestStation,
            out float bestOpp)
        {
            bestTarget = null;
            bestStation = null;
            bestOpp = 0f;

            GlobalPosition myPos = shooter.GlobalPosition();
            float bestScore = float.MinValue;

            // Pass 0: Unassigned air targets (spread fire across enemies — 1 missile per target!)
            // Pass 1: Leader fallback to closest air target so leader always has a steering reference
            int maxPasses = isLeader ? 2 : 1;

            for (int pass = 0; pass < maxPasses; pass++)
            {
                foreach (var kv in hq.trackingDatabase)
                {
                    TrackingInfo ti = kv.Value;
                    if (ti == null || !ti.TryGetUnit(out Unit unit)) continue;
                    if (unit == null || unit.disabled || unit.NetworkHQ == null || unit.NetworkHQ == hq) continue;
                    if (!(unit is Aircraft) && !(unit is Missile)) continue;

                    if (pass == 0)
                    {
                        if (state.definition.missileEconomyMode && IsTargetRecentlyEngagedOrInFlight(state, unit, ti))
                            continue;
                        if (state.definition.coordinateSalvos &&
                            state.groupAssignedAttacks.TryGetValue(unit.persistentID, out int assigned) && assigned >= 1)
                            continue;
                    }

                    bool found = TrySelectBestStationForTarget(
                        shooter, unit, ti, stationList,
                        missilesOnly: true,
                        bypassSaturation: pass == 1 || !state.definition.missileEconomyMode,
                        out WeaponStation st, out float opp);

                    if (!found || st == null) continue;

                    GlobalPosition pos = ti.GetPosition();
                    float dist = FastMath.Distance(myPos, pos);
                    float wMaxRange = st.WeaponInfo.targetRequirements.maxRange;

                    // Wingmen only pick targets within missile engagement envelope (leader can pick farther to fly toward them)
                    if (!isLeader && dist > wMaxRange * 1.05f)
                        continue;

                    if (state.definition.avoidEnemySamAndShips &&
                        !CanEngageFromOutsideSamZone(state, pos, wMaxRange) &&
                        pass == 0)
                        continue;

                    float score = 50000f - dist + opp * 4000f;
                    if (unit is Missile) score += 20000f;
                    if (state.definition.missileEconomyMode && IsTargetRecentlyEngagedOrInFlight(state, unit, ti))
                        score -= 25000f;

                    if (score > bestScore)
                    {
                        bestScore = score;
                        bestTarget = unit;
                        bestStation = st;
                        bestOpp = Mathf.Max(opp, 0.5f);
                    }
                }

                if (bestTarget != null) break;
            }

            return bestTarget != null && bestStation != null;
        }

        private bool TryFindCqcTarget(
            Aircraft shooter,
            WingGroupRuntimeState state,
            FactionHQ hq,
            List<WeaponStation> stationList,
            out Unit bestTarget,
            out WeaponStation bestStation,
            out float bestOpp)
        {
            bestTarget = null;
            bestStation = null;
            bestOpp = 0f;

            GlobalPosition myPos = shooter.GlobalPosition();
            float bestScore = float.MinValue;
            float maxCqcSearchDist = Mathf.Max(state.definition.mmrCqcRadius + 3000f, 15000f);
            bool shooterIsChased = state.memberChasedBy.ContainsKey(shooter.persistentID);

            // Build quick lookup of enemies actively on a wingmate's tail
            var enemiesChasingOthers = new HashSet<PersistentID>();
            foreach (var kv in state.memberChasedBy)
            {
                if (kv.Key != shooter.persistentID && kv.Value != null && !kv.Value.disabled)
                {
                    enemiesChasingOthers.Add(kv.Value.persistentID);
                }
            }

            for (int pass = 0; pass < 2; pass++)
            {
                foreach (var kv in hq.trackingDatabase)
                {
                    TrackingInfo ti = kv.Value;
                    if (ti == null || !ti.TryGetUnit(out Unit unit)) continue;
                    if (unit == null || unit.disabled || unit.NetworkHQ == null || unit.NetworkHQ == hq) continue;
                    if (!(unit is Aircraft) && !(unit is Missile)) continue;

                    float dist = FastMath.Distance(myPos, ti.GetPosition());
                    if (dist > maxCqcSearchDist) continue;

                    if (pass == 0 && state.definition.missileEconomyMode && IsTargetRecentlyEngagedOrInFlight(state, unit, ti))
                        continue;

                    // Prefer missiles first, then guns in CQC!
                    bool found = TrySelectBestStationForTarget(shooter, unit, ti, stationList, missilesOnly: true, bypassSaturation: pass == 1, out WeaponStation st, out float opp);
                    if (!found)
                    {
                        found = TrySelectBestStationForTarget(shooter, unit, ti, stationList, missilesOnly: false, bypassSaturation: true, out st, out opp);
                    }
                    if (!found || st == null) continue;

                    float score = 50000f - dist + opp * 3000f;
                    if (unit is Missile) score += 25000f;

                    // Prefer enemies near the wing's leader/centroid so CQC wingmates stay within mutual-support range
                    if (state.leader != null && !state.leader.disabled)
                    {
                        float distToLeader = FastMath.Distance(state.leader.GlobalPosition(), ti.GetPosition());
                        if (distToLeader > 8000f) score -= (distToLeader - 8000f) * 0.8f;
                    }

                    // Tail-clearing priority:
                    // - Unchased wingmates heavily prioritize enemies chasing another wingmate's tail!
                    // - Even chased/defensive wingmates get a strong bonus to pick off an enemy on another wingmate's tail!
                    if (enemiesChasingOthers.Contains(unit.persistentID))
                    {
                        score += shooterIsChased ? 16000f : 28000f;
                    }

                    // Spread attention across multiple enemies so all 4 wingmen don't tunnel-vision 1 aircraft
                    if (state.groupAssignedAttacks.TryGetValue(unit.persistentID, out int assigned) && assigned > 0)
                        score -= 12000f * assigned;

                    if (score > bestScore)
                    {
                        bestScore = score;
                        bestTarget = unit;
                        bestStation = st;
                        bestOpp = Mathf.Max(opp, 0.5f);
                    }
                }

                if (bestTarget != null) break;
            }

            return bestTarget != null && bestStation != null;
        }

        private static float GetNearestIncomingMissileDist(Aircraft ac, WingGroupRuntimeState state)
        {
            float minDist = float.MaxValue;
            GlobalPosition myPos = ac.GlobalPosition();
            var mws = ac.GetMissileWarningSystem();
            if (mws != null && mws.knownMissiles != null)
            {
                for (int i = 0; i < mws.knownMissiles.Count; i++)
                {
                    var m = mws.knownMissiles[i];
                    if (m != null && !m.disabled && m.targetID == ac.persistentID)
                    {
                        float d = FastMath.Distance(myPos, m.GlobalPosition());
                        if (d < minDist) minDist = d;
                    }
                }
            }
            if (state != null && state.earlyIncomingMissilePos.TryGetValue(ac.persistentID, out GlobalPosition earlyPos))
            {
                float d = FastMath.Distance(myPos, earlyPos);
                if (d < minDist) minDist = d;
            }
            return minDist;
        }

        private static bool IsTargetRecentlyEngagedOrInFlight(WingGroupRuntimeState state, Unit target, TrackingInfo ti)
        {
            if (target == null) return true;
            if (ti != null && ti.missileAttacks > 0) return true;
            float now = Time.timeSinceLevelLoad;
            if (state.lastWingShotAtTarget.TryGetValue(target.persistentID, out float lastShot) &&
                now - lastShot < Mathf.Max(state.definition.perTargetShotCooldown, 2.5f))
            {
                return true;
            }
            return false;
        }

        public bool ShouldHoldFormation(
            Aircraft aircraft,
            WingGroupRuntimeState state,
            int slotIndex,
            Unit currentTarget,
            WeaponInfo currentWeaponInfo,
            int evadeModeInt)
        {
            if (aircraft == null || state == null) return false;
            if (slotIndex == 0 || aircraft == state.leader) return false;
            if (state.leaderRtb) return false;

            // STRICT 2-STATE RULE:
            // - WingState.Formation: ALL wingmen strictly hold formation following leader (including during attacks & collective missile defense!)
            // - WingState.Break (CQC): ALL wingmen are free to dogfight and self-defend
            return state.wingState == WingState.Formation;
        }

        public Unit GetAssignedTarget(Aircraft aircraft)
        {
            if (aircraft != null && TryGetMembership(aircraft, out var state, out int slot))
            {
                if (state.memberTargets.TryGetValue(aircraft.persistentID, out var t)) return t;
                if (slot == 0) return state.leaderTarget;
            }
            return null;
        }

        public void UpdateFormationMetrics(Aircraft aircraft, float slotError, bool holdingFormation)
        {
            if (aircraft == null) return;
            if (_aircraftToState.TryGetValue(aircraft.persistentID, out var state))
            {
                state.memberSlotErrors[aircraft.persistentID] = slotError;
                state.memberHoldingFormation[aircraft.persistentID] = holdingFormation;
            }
        }

        private static bool TrySelectBestStationForTarget(
            Aircraft aircraft,
            Unit target,
            TrackingInfo trackingInfo,
            List<WeaponStation> stationList,
            bool missilesOnly,
            bool bypassSaturation,
            out WeaponStation bestStation,
            out float bestOpp)
        {
            bestStation = null;
            bestOpp = 0f;

            if (stationList == null || target == null || trackingInfo == null)
                return false;

            float dist = FastMath.Distance(aircraft.GlobalPosition(), trackingInfo.GetPosition());

            foreach (var station in stationList)
            {
                if (station == null || station.Ammo <= 0 || station.Cargo || station.WeaponInfo == null)
                    continue;

                WeaponInfo wi = station.WeaponInfo;
                if (wi.cargo || wi.troops || wi.rearmGround || wi.rearmShip || wi.sling || wi.jato)
                    continue;

                if (missilesOnly && !wi.missile)
                    continue;

                var ot = CombatAI.AnalyzeTarget(station, aircraft, trackingInfo, out bool waitingAllied, 0f, dist, 1.5f);
                float opp = ot.opportunity;

                if (opp <= 0f && waitingAllied && bypassSaturation)
                {
                    opp = EvaluateDirectCompatibility(aircraft, station, target, dist);
                }

                if (opp > bestOpp)
                {
                    bestOpp = opp;
                    bestStation = station;
                }
            }

            return bestStation != null && bestOpp > 0f;
        }

        private static float EvaluateDirectCompatibility(Aircraft aircraft, WeaponStation station, Unit target, float dist)
        {
            WeaponInfo wi = station.WeaponInfo;
            TargetRequirements req = wi.targetRequirements;
            var ot = station.CalcOpportunityThreat(target.definition, aircraft);
            if (ot.opportunity <= 0f) return 0f;

            float minAlt = req.minAltitude * dist / Mathf.Max(req.maxRange, 1f);
            if (target.radarAlt < minAlt || target.radarAlt > req.maxAltitude) return 0f;
            if (target.speed > req.maxSpeed) return 0f;
            if (req.minIR > 0f && !target.HasIRSignature()) return 0f;
            if (req.minRadar > 0f && !target.HasRadarEmission()) return 0f;
            if (wi.armorTierEffectiveness < target.definition.armorTier) return 0f;

            return Mathf.Max(ot.opportunity, 0.25f);
        }

        private static void IncrementGroupAssignment(WingGroupRuntimeState state, Unit target)
        {
            if (state == null || target == null) return;
            state.groupAssignedAttacks.TryGetValue(target.persistentID, out int cur);
            state.groupAssignedAttacks[target.persistentID] = cur + 1;
        }

        private static TrackingInfo EnsureServerTracking(FactionHQ hq, Unit target)
        {
            if (hq == null || target == null || target.disabled) return null;
            if (hq.trackingDatabase.TryGetValue(target.persistentID, out var existing) && existing != null)
                return existing;

            try
            {
                var ti = new TrackingInfo(target);
                hq.trackingDatabase[target.persistentID] = ti;
                target.onDisableUnit += hq.DeregisterTrackedUnit;
                return ti;
            }
            catch
            {
                return null;
            }
        }

        private static bool IsAircraftRtb(Aircraft ac)
        {
            if (ac == null || ac.pilots == null || ac.pilots.Length == 0 || ac.pilots[0] == null)
                return false;
            string stateName = ac.pilots[0].GetCurrentState() ?? "";
            return stateName.IndexOf("Land", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static int CompareSlotOrder(WingGroupDefinition def, Aircraft a, Aircraft b)
        {
            string nameA = GetAircraftName(a);
            string nameB = GetAircraftName(b);

            if (!string.IsNullOrEmpty(def.preferredLeaderName))
            {
                bool aPref = string.Equals(nameA, def.preferredLeaderName, StringComparison.OrdinalIgnoreCase);
                bool bPref = string.Equals(nameB, def.preferredLeaderName, StringComparison.OrdinalIgnoreCase);
                if (aPref != bPref) return aPref ? -1 : 1;
            }

            int idxA = IndexInList(def.unitNames, nameA);
            int idxB = IndexInList(def.unitNames, nameB);
            if (idxA != idxB) return idxA.CompareTo(idxB);

            return string.Compare(nameA, nameB, StringComparison.OrdinalIgnoreCase);
        }

        private static int IndexInList(List<string> list, string value)
        {
            if (list == null || string.IsNullOrEmpty(value)) return int.MaxValue;
            for (int i = 0; i < list.Count; i++)
            {
                if (string.Equals(list[i], value, StringComparison.OrdinalIgnoreCase))
                    return i;
            }
            return int.MaxValue;
        }

        private static string GetAircraftName(Aircraft ac)
        {
            if (ac == null) return "";
            return !string.IsNullOrEmpty(ac.UniqueName) ? ac.UniqueName : (ac.unitName ?? "");
        }

        private static float GetSlotError(WingGroupRuntimeState state, Aircraft ac)
        {
            if (state != null && ac != null && state.memberSlotErrors.TryGetValue(ac.persistentID, out float err))
                return err;
            return 0f;
        }

        private void RecordTelemetry(
            Aircraft ac,
            WingGroupRuntimeState state,
            int slotIndex,
            WingMemberAssignmentMode mode,
            Unit target,
            WeaponStation station,
            float slotError,
            bool holdingFormation)
        {
            string acName = GetAircraftName(ac);
            if (string.IsNullOrEmpty(acName)) return;

            string tgtName = target != null ? (!string.IsNullOrEmpty(target.UniqueName) ? target.UniqueName : target.unitName) : "";
            string wpnName = station?.WeaponInfo?.weaponName ?? "";
            bool defending = state.collectiveDefenseActive || mode == WingMemberAssignmentMode.DefendEvade;

            bool changed = !_telemetry.TryGetValue(acName, out var prev) ||
                           prev.mode != mode ||
                           prev.targetName != tgtName;

            _telemetry[acName] = new WingMemberTelemetry
            {
                aircraftName = acName,
                groupId = state.definition.id,
                slotIndex = slotIndex,
                mode = mode,
                targetName = tgtName,
                weaponName = wpnName,
                slotErrorMeters = slotError,
                holdingFormation = holdingFormation,
                defending = defending,
                lastUpdatedTime = Time.timeSinceLevelLoad
            };

            if (changed)
            {
                WingGroupPlugin.Log?.LogInfo($"[Wing:{state.definition.id}] #{slotIndex} {acName} -> state={state.wingState}, tactic={state.formationTactic}, mode={mode}, target={tgtName}, wpn={wpnName}");
            }
        }

        public List<object> BuildStatusSnapshot()
        {
            TickIfNeeded(force: true);
            var list = new List<object>();

            foreach (var kv in _states)
            {
                var state = kv.Value;
                var memberList = new List<object>();
                for (int i = 0; i < state.members.Count; i++)
                {
                    Aircraft ac = state.members[i];
                    if (ac == null) continue;

                    bool defending = (state.wingState == WingState.Formation && state.collectiveDefenseActive) ||
                                     state.defendingMembers.Contains(ac.persistentID);
                    state.memberModes.TryGetValue(ac.persistentID, out var mode);
                    if (state.wingState == WingState.Break) mode = WingMemberAssignmentMode.CqcBreak;
                    else if (state.collectiveDefenseActive) mode = WingMemberAssignmentMode.DefendEvade;
                    else if (i == 0) mode = WingMemberAssignmentMode.Leader;
                    else if (mode == WingMemberAssignmentMode.Leader) mode = WingMemberAssignmentMode.FormationFollow;

                    state.memberSlotErrors.TryGetValue(ac.persistentID, out float slotErr);
                    state.memberHoldingFormation.TryGetValue(ac.persistentID, out bool holding);

                    string pilotState = (ac.pilots != null && ac.pilots.Length > 0 && ac.pilots[0] != null)
                        ? ac.pilots[0].GetCurrentState()
                        : "none";
                    var tList = ac.weaponManager != null ? ac.weaponManager.GetTargetList() : null;
                    string curTgt = (tList != null && tList.Count > 0 && tList[0] != null)
                        ? (!string.IsNullOrEmpty(tList[0].UniqueName) ? tList[0].UniqueName : tList[0].unitName)
                        : "";
                    string curWpn = ac.weaponManager?.currentWeaponStation?.WeaponInfo?.weaponName ?? "";
                    int totalAmmo = ac.weaponStations != null ? ac.weaponStations.Where(s => !s.Cargo).Sum(s => s.Ammo) : 0;
                    int missileAmmo = ac.weaponStations != null ? ac.weaponStations.Where(s => !s.Cargo && s.WeaponInfo != null && s.WeaponInfo.missile).Sum(s => s.Ammo) : 0;

                    memberList.Add(new
                    {
                        slotIndex = i,
                        uniqueName = ac.UniqueName,
                        unitName = ac.unitName,
                        type = ac.definition?.jsonKey,
                        radarAlt = Math.Round(ac.radarAlt, 1),
                        speed = Math.Round(ac.speed, 1),
                        pilotState,
                        wingMode = mode.ToString(),
                        defending,
                        holdingFormation = holding,
                        slotErrorMeters = Math.Round(slotErr, 1),
                        currentTarget = curTgt,
                        currentWeapon = curWpn,
                        totalAmmo,
                        missileAmmo
                    });
                }

                list.Add(new
                {
                    id = state.definition.id,
                    shape = state.definition.formationShape,
                    spacing = state.definition.formationSpacing,
                    wingState = state.wingState.ToString(),
                    formationTactic = state.formationTactic.ToString(),
                    loadoutProfile = state.loadoutProfile.ToString(),
                    strategicState = state.strategicState.ToString(),
                    hasLongRangeA2A = state.hasLongRangeA2A,
                    hasShortMidA2A = state.hasShortMidA2A,
                    collectiveDefenseActive = state.collectiveDefenseActive,
                    collectiveDefenseFor = GetAircraftName(state.wingThreatenedMember),
                    collectiveDefenseEvents = state.collectiveDefenseEvents,
                    breakStateTransitions = state.breakStateTransitions,
                    lastBreakReason = state.lastBreakReason,
                    overwhelmedDisengageActive = state.overwhelmedDisengageActive,
                    overwhelmedDisengageEvents = state.overwhelmedDisengageEvents,
                    cqcDragEvents = state.cqcDragEvents,
                    friendlyNotchSelections = state.friendlyNotchSelections,
                    lastNotchSupportName = state.lastNotchSupportName,
                    maxBvrApproachAlt = Math.Round(state.maxBvrApproachAlt, 0),
                    enemiesInMmrRange = state.enemiesInMmrRange,
                    hotEnemiesInMmrRange = state.hotEnemiesInMmrRange,
                    activeIncomingMissilesCount = state.activeIncomingMissilesCount,
                    hitAndRunPumpEvents = state.hitAndRunPumpEvents,
                    pulseSwitchEvents = state.pulseSwitchEvents,
                    nearestEnemyDist = state.nearestEnemyAircraft != null ? Math.Round(state.nearestEnemyAircraftDist, 0) : -1,
                    hasEnemyHeadingTowardWing = state.hasEnemyHeadingTowardWing,
                    samZoneCount = state.samZones.Count,
                    friendlyCapAnchor = state.friendlyCapAnchorName,
                    leader = GetAircraftName(state.leader),
                    leaderRtb = state.leaderRtb,
                    leaderTarget = state.leaderTarget != null ? (!string.IsNullOrEmpty(state.leaderTarget.UniqueName) ? state.leaderTarget.UniqueName : state.leaderTarget.unitName) : "",
                    vicinityThreatCount = state.threats.Count,
                    defendingCount = state.defendingMembers.Count,
                    totalMissilesFiredByWing = state.totalMissilesFiredByWing,
                    maxWingmanLagMeters = Math.Round(state.maxWingmanLagDistance, 1),
                    members = memberList
                });
            }

            return list;
        }
    }
}
