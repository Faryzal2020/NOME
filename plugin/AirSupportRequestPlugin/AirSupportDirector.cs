using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text;
using HarmonyLib;
using Newtonsoft.Json;
using NuclearOption.ModdingApi;
using NuclearOption.Networking;
using NuclearOption.SavedMission;
using UnityEngine;

namespace AirSupportRequestPlugin
{
    internal sealed class PendingSpawnRecord
    {
        public int TicketId;
        public AirSupportTicket Ticket;
        public FactionHQ HQ;
        public string DefinitionKey;
        public string AircraftDisplayName;
        public string AirbaseName;
        public float CreatedAt;
    }

    internal sealed class AirSupportTicket
    {
        public int TicketId;
        public string Callsign;
        public FactionHQ HQ;
        public string FactionName;
        public int RequesterPlayerIndex;
        public string RequesterName;
        public uint RequesterAircraftId;

        public SupportRole Role;
        public SupportAction Action;
        public TargetMode TargetMode;
        public SourceMode SourceMode;
        public LogisticsCargoType CargoType;
        public WeaponPreference WeaponPref;
        public string SpecificAircraftKey;
        public int RequestedCount;

        public List<uint> TargetUnitIds = new List<uint>();
        public string TargetAirbaseName;
        public GlobalPosition AnchorPosition;
        public bool HasAnchorPosition;

        public List<Aircraft> AssignedAircraft = new List<Aircraft>();
        public int PendingSpawns;
        public string SpawnAirbaseName;
        public string ChosenAircraftName;
        public string ChosenDefinitionKey;
        public string ChosenWeaponSummary;

        public TicketState State = TicketState.Scrambling;
        public float CreatedAt;
        public float OnStationAt = -1f;
        public float LoiterDuration;
        public float CostPaid;
        public bool Diverted;
        public string StatusNote = "";

        public bool NotifiedOnStation;
        public bool NotifiedDone;
        public float OrbitAngleOffset;
        public float LastProgressTime;

        public int JamTicksDelivered;
        public float TotalJamAmount;
        public string LastJammedTargetName = "";
        public int JamOpportunitySamples;
        public int JamActiveSamples;
        public int JamPodSlotsUsedSum;
        public int JamPodSlotsPossibleSum;
        public Dictionary<string, int> JamIdleReasons = new Dictionary<string, int>(StringComparer.Ordinal);
        public Dictionary<string, int> JammedTargetCounts = new Dictionary<string, int>(StringComparer.Ordinal);
        public int LastInRangeJammableCount;
        public string LastJamIdleReason = "";

        public int LaserTargetLocks;
        public string LastLaserThreatName = "";
        public string LastLaserAllyTarget = "";

        public bool IsTerminal =>
            State == TicketState.Completed || State == TicketState.Failed || State == TicketState.Cancelled;
    }

    internal sealed class AirSupportDirector
    {
        private readonly AirSupportConfig _config;
        private AirSupportNetworkBridge _net;

        private readonly List<AirSupportTicket> _tickets = new List<AirSupportTicket>();
        private readonly Dictionary<uint, AirSupportTicket> _aircraftToTicket = new Dictionary<uint, AirSupportTicket>();
        private readonly List<PendingSpawnRecord> _pendingSpawns = new List<PendingSpawnRecord>();
        private readonly HashSet<uint> _knownAircraftIdsAtRequest = new HashSet<uint>();
        private readonly Dictionary<string, float> _cooldowns = new Dictionary<string, float>(StringComparer.OrdinalIgnoreCase);

        private int _nextTicketId = 1;
        private float _lastTickTime = -100f;
        private float _lastLaserTickTime = -100f;
        private float _lastBroadcastTime = -100f;
        private bool _dirtySnapshot;

        private const float TickInterval = 0.5f;
        private const float LaserTickInterval = 0.25f;
        private const float BroadcastInterval = 1.0f;

        // Cached reflection handles for Laser / Turret / Missile threat-triage (zero per-frame lookup cost)
        private static readonly FieldInfo TurretTargetField = AccessTools.Field(typeof(Turret), "target");
        private static readonly FieldInfo TurretWeaponStationsField = AccessTools.Field(typeof(Turret), "weaponStations");
        private static readonly FieldInfo TurretCurrentStationField = AccessTools.Field(typeof(Turret), "currentWeaponStation");
        private static readonly FieldInfo TurretElevTransformField = AccessTools.Field(typeof(Turret), "elevationTransform");
        private static readonly FieldInfo TurretTraverseRateField = AccessTools.Field(typeof(Turret), "traverseRate");
        private static readonly FieldInfo TurretElevRateField = AccessTools.Field(typeof(Turret), "elevationRate");
        private static readonly FieldInfo TurretMaxRangeField = AccessTools.Field(typeof(Turret), "maxRange");
        private static readonly FieldInfo TurretFiringConesField = AccessTools.Field(typeof(Turret), "firingCones");
        private static readonly FieldInfo TurretDisabledField = AccessTools.Field(typeof(Turret), "disabled");
        private static readonly FieldInfo TurretStowedField = AccessTools.Field(typeof(Turret), "stowed");
        private static readonly FieldInfo TurretManualField = AccessTools.Field(typeof(Turret), "manual");
        private static readonly FieldInfo TurretOnTargetField = AccessTools.Field(typeof(Turret), "onTarget");
        private static readonly FieldInfo TurretLastAssessField = AccessTools.Field(typeof(Turret), "lastTargetAssessment");
        private static readonly FieldInfo LaserDirTransformField = AccessTools.Field(typeof(Laser), "directionTransform");
        private static readonly FieldInfo LaserTrackingRateField = AccessTools.Field(typeof(Laser), "trackingRate");
        private static readonly FieldInfo LaserMaxAngleField = AccessTools.Field(typeof(Laser), "maxAngle");
        private static readonly FieldInfo WeaponCurrentTargetField = AccessTools.Field(typeof(Weapon), "currentTarget");
        private static readonly FieldInfo MissileTargetField = AccessTools.Field(typeof(Missile), "target");
        private sealed class JamTargetCache
        {
            public float LastRefresh;
            public List<Unit> Targets = new List<Unit>();
        }

        private readonly Dictionary<uint, JamTargetCache> _jamCaches = new Dictionary<uint, JamTargetCache>();
        private static readonly FieldInfo ArhMaxTrackingAngleField = AccessTools.Field(typeof(ARHSeeker), "maxTrackingAngle");
        private static readonly FieldInfo MissileAimPointField = AccessTools.Field(typeof(Missile), "aimPoint");

        public AirSupportDirector(AirSupportConfig config)
        {
            _config = config;
        }

        public void AttachNetworkBridge(AirSupportNetworkBridge net)
        {
            _net = net;
        }

        public bool IsServerAuthority()
        {
            try
            {
                if (!NetworkManagerNuclearOption.IsLoaded)
                    return false;
                var nm = NetworkManagerNuclearOption.i;
                if (nm != null && nm.Server != null && nm.Server.Active)
                    return true;
                if (nm != null && nm.Client != null && nm.Client.Active)
                    return false;
            }
            catch { }
            return true;
        }

        public void Reset(string reason = null)
        {
            _tickets.Clear();
            _aircraftToTicket.Clear();
            _pendingSpawns.Clear();
            _knownAircraftIdsAtRequest.Clear();
            _cooldowns.Clear();
            _jamCaches.Clear();
            _nextTicketId = 1;
            _dirtySnapshot = true;
            if (!string.IsNullOrEmpty(reason))
            {
                AirSupportPlugin.Log?.LogInfo($"AirSupportDirector reset ({reason}).");
            }
        }

        public bool TryGetTicketForAircraft(Aircraft aircraft, out AirSupportTicket ticket)
        {
            ticket = null;
            if (aircraft == null) return false;
            return _aircraftToTicket.TryGetValue(aircraft.persistentID.Id, out ticket) && ticket != null && !ticket.IsTerminal;
        }

        public IReadOnlyList<AirSupportTicket> GetTicketsSnapshot() => _tickets;

        // ====================================================================
        // MAIN TICK (Host/Server only)
        // ====================================================================

        public void Tick()
        {
            if (!IsServerAuthority())
                return;

            float now = Time.unscaledTime;
            if (now - _lastLaserTickTime >= LaserTickInterval)
            {
                _lastLaserTickTime = now;
                TickLaserDefenseTurrets();
                SampleJammingDiagnostics();
            }

            if (now - _lastTickTime < TickInterval)
                return;
            _lastTickTime = now;

            // Sweep UnitRegistry.allAircraft for any delayed hangar/carrier spawns matching pending records
            if (_pendingSpawns.Count > 0 && UnitRegistry.allAircraft != null)
            {
                foreach (var ac in UnitRegistry.allAircraft)
                {
                    if (ac == null || ac.disabled || ac.Player != null) continue;
                    if (_aircraftToTicket.ContainsKey(ac.persistentID.Id)) continue;
                    if (_knownAircraftIdsAtRequest.Contains(ac.persistentID.Id)) continue;
                    TryBindPendingSpawn(ac, ac.NetworkHQ);
                }
            }

            // Prune timed-out pending spawns (> 180s to allow slow multi-ship heavy hangar door sequences)
            for (int i = _pendingSpawns.Count - 1; i >= 0; i--)
            {
                if (now - _pendingSpawns[i].CreatedAt > 180f)
                {
                    var rec = _pendingSpawns[i];
                    _pendingSpawns.RemoveAt(i);
                    var t = FindTicketById(rec.TicketId);
                    if (t != null && t.PendingSpawns > 0)
                    {
                        t.PendingSpawns--;
                        _dirtySnapshot = true;
                    }
                }
            }

            // Update every active ticket
            for (int i = 0; i < _tickets.Count; i++)
            {
                var ticket = _tickets[i];
                if (ticket.IsTerminal) continue;
                UpdateTicketLifecycle(ticket, now);
            }

            // Prune old terminal tickets after 15s so UI stays tidy
            for (int i = _tickets.Count - 1; i >= 0; i--)
            {
                var t = _tickets[i];
                if (t.IsTerminal && (now - t.LastProgressTime) > 15f)
                {
                    ReleaseTicketAircraft(t);
                    _tickets.RemoveAt(i);
                    _dirtySnapshot = true;
                }
            }

            // Broadcast state snapshots to modded clients & local UI
            if (_dirtySnapshot || (now - _lastBroadcastTime) >= BroadcastInterval)
            {
                _dirtySnapshot = false;
                _lastBroadcastTime = now;
                _net?.BroadcastAllFactionSnapshots();
            }
        }

        private void UpdateTicketLifecycle(AirSupportTicket ticket, float now)
        {
            // Clean dead/null aircraft from ticket
            for (int i = ticket.AssignedAircraft.Count - 1; i >= 0; i--)
            {
                var ac = ticket.AssignedAircraft[i];
                if (ac == null || ac.disabled || ac.Player != null)
                {
                    if (ac != null) _aircraftToTicket.Remove(ac.persistentID.Id);
                    ticket.AssignedAircraft.RemoveAt(i);
                    _dirtySnapshot = true;
                }
            }

            // Keep requester aircraft anchor fresh if escorting player
            if (ticket.TargetMode == TargetMode.SelfOrPosition && ticket.Action == SupportAction.Escort)
            {
                if (TryGetUnitById(ticket.RequesterAircraftId, out Unit reqUnit) && reqUnit != null && !reqUnit.disabled)
                {
                    ticket.AnchorPosition = reqUnit.GlobalPosition();
                    ticket.HasAnchorPosition = true;
                }
                else
                {
                    // Try refreshing from Player object if respawned
                    Player p = FindPlayerByIndex(ticket.RequesterPlayerIndex);
                    if (p != null && p.Aircraft != null && !p.Aircraft.disabled)
                    {
                        ticket.RequesterAircraftId = p.Aircraft.persistentID.Id;
                        ticket.AnchorPosition = p.Aircraft.GlobalPosition();
                        ticket.HasAnchorPosition = true;
                    }
                }
            }

            // Check total loss
            if (ticket.AssignedAircraft.Count == 0 && ticket.PendingSpawns <= 0)
            {
                ticket.State = TicketState.Failed;
                ticket.StatusNote = "Flight lost / unable to launch";
                ticket.LastProgressTime = now;
                if (!ticket.NotifiedDone)
                {
                    ticket.NotifiedDone = true;
                    SendRadio(ticket, $"<b>{ticket.Callsign}</b> ({ticket.ChosenAircraftName}): Flight lost — support aborted.", isError: true);
                }
                _dirtySnapshot = true;
                return;
            }

            if (ticket.AssignedAircraft.Count == 0 && ticket.PendingSpawns > 0)
            {
                ticket.State = TicketState.Scrambling;
                ticket.StatusNote = $"Launching from {ticket.SpawnAirbaseName}";
                return;
            }

            // Check if all assigned aircraft have run out of mission-relevant weapons or fuel
            bool anyCombatCapable = false;
            bool anyAirborne = false;
            GlobalPosition anchor = ResolveTicketAnchorPosition(ticket);
            float minDist = float.MaxValue;

            for (int i = 0; i < ticket.AssignedAircraft.Count; i++)
            {
                var ac = ticket.AssignedAircraft[i];
                if (ac.radarAlt > 12f || ac.speed > 35f)
                    anyAirborne = true;

                if (HasUsefulOrdnanceForAction(ac, ticket.Action) && ac.GetFuelLevel() > 0.12f)
                    anyCombatCapable = true;

                float d = FastMath.Distance(ac.GlobalPosition(), anchor);
                if (d < minDist) minDist = d;
            }

            // Check completion for explicit target destruction
            if (IsExplicitKillMission(ticket))
            {
                var aliveTargets = ResolveExplicitTargets(ticket);
                if (aliveTargets.Count == 0)
                {
                    CompleteTicket(ticket, now, "Targets destroyed — releasing flight");
                    return;
                }
            }

            // Check completion for Logistics delivery (cargo deployed)
            if (ticket.Action == SupportAction.LogisticsDeliver && anyAirborne && (now - ticket.CreatedAt) > 15f)
            {
                bool anyHasCargo = false;
                for (int i = 0; i < ticket.AssignedAircraft.Count; i++)
                {
                    if (HasCargoRemaining(ticket.AssignedAircraft[i]))
                    {
                        anyHasCargo = true;
                        break;
                    }
                }
                if (!anyHasCargo)
                {
                    CompleteTicket(ticket, now, "Cargo delivered — returning to base");
                    return;
                }
            }

            // Check Winchester / Bingo fuel
            if (!anyCombatCapable && ticket.Action != SupportAction.Recon && ticket.Action != SupportAction.LogisticsDeliver && ticket.Action != SupportAction.LaserDefense)
            {
                CompleteTicket(ticket, now, "Winchester / Bingo — RTB");
                return;
            }

            // Check Loiter timeout for patrol/escort/EW/recon missions
            if (IsLoiterAction(ticket.Action) && ticket.OnStationAt > 0f)
            {
                float elapsed = now - ticket.OnStationAt;
                if (elapsed >= ticket.LoiterDuration)
                {
                    CompleteTicket(ticket, now, "Playtime complete — releasing flight");
                    return;
                }
            }

            // State progression: Scrambling -> EnRoute -> OnStation
            float onStationRadius = GetOnStationRadius(ticket.Action);
            string pendingSuffix = ticket.PendingSpawns > 0 ? $" • {ticket.PendingSpawns} scrambling" : "";
            if (!anyAirborne)
            {
                ticket.State = TicketState.Scrambling;
                ticket.StatusNote = $"Taking off ({ticket.SpawnAirbaseName}){pendingSuffix}";
            }
            else if (minDist <= onStationRadius)
            {
                if (ticket.State != TicketState.OnStation)
                {
                    ticket.State = TicketState.OnStation;
                    if (ticket.OnStationAt < 0f) ticket.OnStationAt = now;
                    ticket.LastProgressTime = now;
                    if (!ticket.NotifiedOnStation)
                    {
                        ticket.NotifiedOnStation = true;
                        SendRadio(ticket, $"<b>{ticket.Callsign}</b> ({BuildAircraftSummary(ticket)}): On station — {AirSupportCatalog.GetActionLabel(ticket.Action)} active.");
                    }
                    _dirtySnapshot = true;
                }

                if (IsLoiterAction(ticket.Action) && ticket.OnStationAt > 0f)
                {
                    float remain = Mathf.Max(0f, ticket.LoiterDuration - (now - ticket.OnStationAt));
                    ticket.StatusNote = $"On station ({AirSupportCatalog.FormatEta(remain)} left){pendingSuffix}";
                }
                else
                {
                    ticket.StatusNote = $"Engaging{pendingSuffix}";
                }
            }
            else
            {
                ticket.State = TicketState.EnRoute;
                ticket.StatusNote = $"Inbound ({AirSupportCatalog.FormatDistance(minDist)}){pendingSuffix}";
            }
        }

        private void CompleteTicket(AirSupportTicket ticket, float now, string note)
        {
            ticket.State = TicketState.Completed;
            ticket.StatusNote = note;
            ticket.LastProgressTime = now;
            ReleaseTicketAircraft(ticket);
            if (!ticket.NotifiedDone)
            {
                ticket.NotifiedDone = true;
                SendRadio(ticket, $"<b>{ticket.Callsign}</b> ({ticket.ChosenAircraftName}): {note}.");
            }
            _dirtySnapshot = true;
        }

        private void ReleaseTicketAircraft(AirSupportTicket ticket)
        {
            for (int i = 0; i < ticket.AssignedAircraft.Count; i++)
            {
                var ac = ticket.AssignedAircraft[i];
                if (ac != null)
                {
                    _aircraftToTicket.Remove(ac.persistentID.Id);
                }
            }
        }

        // ====================================================================
        // REQUEST SUBMISSION, RETARGET, CANCEL (Server Authoritative)
        // ====================================================================

        public bool SubmitRequest(Player requester, AirSupportRequestPayload req, out string feedbackMessage, out AirSupportTicket createdTicket)
        {
            feedbackMessage = null;
            createdTicket = null;

            if (!IsServerAuthority())
            {
                feedbackMessage = "Not server authority.";
                return false;
            }

            if (req == null)
            {
                feedbackMessage = "Invalid request payload.";
                return false;
            }

            FactionHQ hq = requester != null ? requester.HQ : null;
            if (hq == null)
            {
                feedbackMessage = "No active faction HQ.";
                return false;
            }

            int requesterIdx = requester != null ? requester.PlayerIndex : -1;
            string requesterName = requester != null ? GetPlayerDisplayName(requester) : "Host";
            uint requesterAcId = (requester != null && requester.Aircraft != null && !requester.Aircraft.disabled)
                ? requester.Aircraft.persistentID.Id
                : 0u;

            // Validate active ticket caps
            int activeByPlayer = 0;
            int activeByFaction = 0;
            for (int i = 0; i < _tickets.Count; i++)
            {
                var t = _tickets[i];
                if (t.IsTerminal) continue;
                if (t.HQ == hq) activeByFaction++;
                if (t.RequesterPlayerIndex == requesterIdx) activeByPlayer++;
            }

            if (activeByPlayer >= _config.MaxActiveRequestsPerPlayer.Value)
            {
                feedbackMessage = $"Active request limit reached ({activeByPlayer}/{_config.MaxActiveRequestsPerPlayer.Value}). Cancel one first.";
                return false;
            }

            if (activeByFaction >= _config.MaxActiveRequestsPerFaction.Value)
            {
                feedbackMessage = $"Faction air support cap reached ({activeByFaction}/{_config.MaxActiveRequestsPerFaction.Value}).";
                return false;
            }

            // Check per-role cooldown
            float cdRemain = GetCooldownRemaining(requesterIdx, req.Role);
            if (cdRemain > 0.5f)
            {
                feedbackMessage = $"{AirSupportCatalog.GetRoleShortLabel(req.Role)} request on cooldown ({Mathf.CeilToInt(cdRemain)}s remaining).";
                return false;
            }

            int flightSize = Mathf.Clamp(req.FlightSize, 1, 4);

            // Validate & normalize target inputs
            var targetUnitIds = new List<uint>();
            if (req.TargetMode == TargetMode.Locked && req.TargetUnitIds != null)
            {
                for (int i = 0; i < req.TargetUnitIds.Count; i++)
                {
                    if (TryGetUnitById(req.TargetUnitIds[i], out Unit u) && u != null && !u.disabled)
                    {
                        targetUnitIds.Add(req.TargetUnitIds[i]);
                    }
                }
                if (targetUnitIds.Count == 0)
                {
                    feedbackMessage = "No valid locked target found. Lock a unit or choose Auto.";
                    return false;
                }
            }

            GlobalPosition anchorPos = req.HasAnchorPos
                ? new GlobalPosition(req.AnchorX, req.AnchorY, req.AnchorZ)
                : (requester?.Aircraft != null ? requester.Aircraft.GlobalPosition() : default);
            bool hasAnchor = req.HasAnchorPos || (requester?.Aircraft != null);

            if (req.TargetMode == TargetMode.FriendlyAirbase || req.TargetMode == TargetMode.EnemyAirbase)
            {
                Airbase targetAb = FindAirbaseByName(req.TargetAirbaseName);
                if (targetAb == null)
                {
                    feedbackMessage = "Selected airbase not found.";
                    return false;
                }
                anchorPos = GetAirbasePosition(targetAb);
                hasAnchor = true;
            }
            else if (req.TargetMode == TargetMode.Locked && targetUnitIds.Count > 0)
            {
                if (TryGetUnitById(targetUnitIds[0], out Unit primary))
                {
                    anchorPos = primary.GlobalPosition();
                    hasAnchor = true;
                }
            }

            // Ensure valid action for role
            AircraftDefinition specificDef = !string.IsNullOrEmpty(req.SpecificAircraftKey)
                ? FindAircraftDefinition(req.SpecificAircraftKey)
                : null;
            SupportAction action = req.Action;
            if (!AirSupportCatalog.IsActionValidForRole(req.Role, action, req.Role == SupportRole.Specific ? specificDef : null))
            {
                action = AirSupportCatalog.GetValidActions(req.Role, req.Role == SupportRole.Specific ? specificDef : null)[0];
            }

            // Determine sourcing plan: Divert Existing AI first (unless ScrambleOnly), then Scramble remaining
            WeaponPreference weaponPref = (action == SupportAction.LogisticsDeliver || action == SupportAction.LaserDefense)
                ? WeaponPreference.Auto
                : req.WeaponPref;
            var diverted = new List<Aircraft>();
            if (req.SourceMode != SourceMode.ScrambleOnly)
            {
                diverted = FindDivertableAircraft(hq, req.Role, action, req.SpecificAircraftKey, req.CargoType, weaponPref, req.SourceMode, anchorPos, flightSize);
            }

            int needToScramble = (req.SourceMode == SourceMode.DivertOnly)
                ? 0
                : Math.Max(0, flightSize - diverted.Count);

            if (diverted.Count == 0 && needToScramble == 0)
            {
                string wTag = weaponPref != WeaponPreference.Auto ? $" with {AirSupportCatalog.GetWeaponLabel(weaponPref)}" : "";
                feedbackMessage = $"No idle airborne {AirSupportCatalog.GetRoleShortLabel(req.Role)} aircraft{wTag} available to divert.";
                return false;
            }

            // Resolve airframe + airbase + cost for scramble portion
            AircraftDefinition scrambleDef = null;
            Airbase scrambleAirbase = null;
            if (needToScramble > 0)
            {
                if (!TryFindScramblePlan(hq, req.Role, action, req.SpecificAircraftKey, req.CargoType, weaponPref, anchorPos,
                        out scrambleDef, out scrambleAirbase, out string planError))
                {
                    if (diverted.Count == 0)
                    {
                        feedbackMessage = planError;
                        return false;
                    }
                    // Partial fulfillment with diverted aircraft only
                    needToScramble = 0;
                }
            }

            // Calculate total cost
            float divertCost = 0f;
            for (int i = 0; i < diverted.Count; i++)
            {
                float val = diverted[i].definition != null ? diverted[i].definition.value : 30f;
                divertCost += val * _config.DivertCostMultiplier.Value;
            }
            float scrambleCost = needToScramble > 0 && scrambleDef != null
                ? scrambleDef.value * needToScramble * _config.ScrambleCostMultiplier.Value
                : 0f;
            float totalCost = _config.FundingMode.Value == FundingSource.Free ? 0f : (divertCost + scrambleCost);

            // Verify & deduct funding
            if (totalCost > 0.01f)
            {
                if (!TryDeductFunds(hq, requester, totalCost, out string fundError))
                {
                    // If scramble failed funds check but we can afford diverted aircraft alone, allow fallback?
                    // Better to be clear to the player why funds were insufficient!
                    feedbackMessage = fundError;
                    return false;
                }
            }

            // Pre-brief explicit hostile targets into FactionHQ.trackingDatabase so AI never drops to NoTarget
            if (targetUnitIds.Count > 0)
            {
                for (int i = 0; i < targetUnitIds.Count; i++)
                {
                    if (TryGetUnitById(targetUnitIds[i], out Unit tgt) && tgt != null && !tgt.disabled && tgt.NetworkHQ != hq)
                    {
                        EnsureTracked(hq, tgt);
                    }
                }
            }
            else if (req.TargetMode == TargetMode.EnemyAirbase)
            {
                Airbase enemyAb = FindAirbaseByName(req.TargetAirbaseName);
                if (enemyAb != null)
                {
                    EnsureAirbaseBuildingsTracked(hq, enemyAb);
                }
            }

            // Create ticket
            int ticketId = _nextTicketId++;
            string callsign = $"{AirSupportCatalog.Callsigns[(ticketId - 1) % AirSupportCatalog.Callsigns.Length]}-{((ticketId - 1) / AirSupportCatalog.Callsigns.Length) + 1}";

            var ticket = new AirSupportTicket
            {
                TicketId = ticketId,
                Callsign = callsign,
                HQ = hq,
                FactionName = hq.faction != null ? hq.faction.factionName : "",
                RequesterPlayerIndex = requesterIdx,
                RequesterName = requesterName,
                RequesterAircraftId = requesterAcId,
                Role = req.Role,
                Action = action,
                TargetMode = req.TargetMode,
                SourceMode = req.SourceMode,
                CargoType = req.CargoType,
                WeaponPref = weaponPref,
                SpecificAircraftKey = req.SpecificAircraftKey,
                RequestedCount = diverted.Count + needToScramble,
                TargetUnitIds = targetUnitIds,
                TargetAirbaseName = req.TargetAirbaseName,
                AnchorPosition = anchorPos,
                HasAnchorPosition = hasAnchor,
                CreatedAt = Time.unscaledTime,
                LastProgressTime = Time.unscaledTime,
                LoiterDuration = _config.LoiterDurationSeconds.Value,
                CostPaid = totalCost,
                Diverted = diverted.Count > 0 && needToScramble == 0,
                OrbitAngleOffset = (ticketId * 1.17f) % (Mathf.PI * 2f)
            };

            // Assign diverted aircraft immediately
            for (int i = 0; i < diverted.Count; i++)
            {
                AttachAircraftToTicket(ticket, diverted[i]);
            }

            // Execute scramble spawns (spreading across friendly airbases if primary hangars fill up)
            int launched = 0;
            if (needToScramble > 0 && scrambleDef != null && scrambleAirbase != null)
            {
                ticket.SpawnAirbaseName = GetAirbaseDisplayName(scrambleAirbase);
                ticket.ChosenDefinitionKey = scrambleDef.jsonKey;
                ticket.ChosenAircraftName = scrambleDef.unitName;

                Loadout roleLoadout = BuildRoleLoadout(hq, scrambleDef, req.Role, action, req.CargoType, weaponPref, out float fuelRatio, out string loadoutLabel);
                ticket.ChosenWeaponSummary = loadoutLabel;
                LiveryKey livery = PickFactionLivery(hq, scrambleDef);

                var candidateBases = GetFriendlyAirbasesSortedByDistance(hq, anchorPos);
                if (!candidateBases.Contains(scrambleAirbase))
                    candidateBases.Insert(0, scrambleAirbase);
                else
                {
                    candidateBases.Remove(scrambleAirbase);
                    candidateBases.Insert(0, scrambleAirbase);
                }

                for (int i = 0; i < needToScramble; i++)
                {
                    bool slotLaunched = false;
                    for (int b = 0; b < candidateBases.Count; b++)
                    {
                        var ab = candidateBases[b];
                        if (ab == null || ab.disabled || ab.UnitDestroyed()) continue;
                        if (b > 0)
                        {
                            try { if (!ab.CanSpawnAircraft(scrambleDef)) continue; }
                            catch { continue; }
                        }
                        if (TrySpawnSupportAircraft(ticket, ab, scrambleDef, livery, roleLoadout, fuelRatio, i, allowFallback: b == candidateBases.Count - 1))
                        {
                            slotLaunched = true;
                            launched++;
                            break;
                        }
                    }
                    if (!slotLaunched && TrySpawnSupportAircraft(ticket, scrambleAirbase, scrambleDef, livery, roleLoadout, fuelRatio, i, allowFallback: true))
                    {
                        launched++;
                    }
                }

                // Refund any slots that failed to launch
                int failedCount = needToScramble - launched;
                if (failedCount > 0 && totalCost > 0.01f)
                {
                    float refund = scrambleDef.value * failedCount * _config.ScrambleCostMultiplier.Value;
                    RefundFunds(hq, requester, refund);
                    ticket.CostPaid = Mathf.Max(0f, ticket.CostPaid - refund);
                }
            }

            if (ticket.AssignedAircraft.Count == 0 && ticket.PendingSpawns == 0)
            {
                if (ticket.CostPaid > 0.01f)
                {
                    RefundFunds(hq, requester, ticket.CostPaid);
                }
                feedbackMessage = "All hangars at friendly airbases are currently occupied. Try again shortly.";
                return false;
            }

            ticket.RequestedCount = ticket.AssignedAircraft.Count + ticket.PendingSpawns;
            if (string.IsNullOrEmpty(ticket.ChosenAircraftName) && ticket.AssignedAircraft.Count > 0)
            {
                ticket.ChosenAircraftName = ticket.AssignedAircraft[0].definition?.unitName ?? "Aircraft";
                ticket.ChosenDefinitionKey = ticket.AssignedAircraft[0].definition?.jsonKey ?? "";
            }
            if (string.IsNullOrEmpty(ticket.ChosenWeaponSummary) && weaponPref != WeaponPreference.Auto)
            {
                ticket.ChosenWeaponSummary = AirSupportCatalog.GetWeaponLabel(weaponPref);
            }

            ticket.State = ticket.AssignedAircraft.Count > 0 ? TicketState.EnRoute : TicketState.Scrambling;
            ticket.StatusNote = ticket.AssignedAircraft.Count > 0
                ? (ticket.PendingSpawns > 0 ? $"Diverting ({ticket.AssignedAircraft.Count} active, {ticket.PendingSpawns} scrambling)" : "Diverting to target")
                : $"Scrambling from {ticket.SpawnAirbaseName}";

            _tickets.Add(ticket);
            SetCooldown(requesterIdx, req.Role, req.SpecificAircraftKey);
            _dirtySnapshot = true;

            string sourceWord = ticket.Diverted ? "diverting" : (diverted.Count > 0 ? "diverting + scrambling" : $"scrambling from {ticket.SpawnAirbaseName}");
            string costTag = ticket.CostPaid > 0.01f ? $" ({AirSupportCatalog.FormatFunds(ticket.CostPaid)} faction funds)" : "";
            string weaponTag = !string.IsNullOrEmpty(ticket.ChosenWeaponSummary) ? $" [{ticket.ChosenWeaponSummary}]" : "";
            string aircraftSummary = BuildAircraftSummary(ticket);
            string targetSummary = DescribeTicketTarget(ticket);
            feedbackMessage = $"<b>{ticket.Callsign}</b> ({aircraftSummary}{weaponTag}): Copy {AirSupportCatalog.GetActionLabel(ticket.Action)} -> {targetSummary}, {sourceWord}{costTag}.";
            SendRadio(ticket, feedbackMessage);

            AirSupportPlugin.Log?.LogInfo($"[Ticket #{ticket.TicketId}] {requesterName} requested {aircraftSummary}{weaponTag} ({ticket.Role}/{ticket.Action}/{ticket.WeaponPref}) -> {targetSummary} [{sourceWord}, cost={ticket.CostPaid:F1}M]");

            createdTicket = ticket;
            _net?.BroadcastAllFactionSnapshots();
            return true;
        }

        public bool RetargetTicket(Player requester, int ticketId, TargetMode mode, List<uint> unitIds, string airbaseName, GlobalPosition anchor, bool hasAnchor, out string feedback)
        {
            feedback = null;
            var ticket = FindTicketById(ticketId);
            if (ticket == null || ticket.IsTerminal)
            {
                feedback = "Ticket is no longer active.";
                return false;
            }
            if (requester != null && ticket.HQ != requester.HQ)
            {
                feedback = "Cannot retarget another faction's support.";
                return false;
            }

            var validUnits = new List<uint>();
            if (mode == TargetMode.Locked && unitIds != null)
            {
                for (int i = 0; i < unitIds.Count; i++)
                {
                    if (TryGetUnitById(unitIds[i], out Unit u) && u != null && !u.disabled)
                    {
                        validUnits.Add(unitIds[i]);
                        if (u.NetworkHQ != ticket.HQ) EnsureTracked(ticket.HQ, u);
                    }
                }
                if (validUnits.Count == 0)
                {
                    feedback = "No valid locked target to retarget onto.";
                    return false;
                }
            }

            ticket.TargetMode = mode;
            ticket.TargetUnitIds = validUnits;
            ticket.TargetAirbaseName = airbaseName;
            if (mode == TargetMode.FriendlyAirbase || mode == TargetMode.EnemyAirbase)
            {
                var ab = FindAirbaseByName(airbaseName);
                if (ab != null)
                {
                    ticket.AnchorPosition = GetAirbasePosition(ab);
                    ticket.HasAnchorPosition = true;
                    if (mode == TargetMode.EnemyAirbase) EnsureAirbaseBuildingsTracked(ticket.HQ, ab);
                }
            }
            else if (mode == TargetMode.Locked && validUnits.Count > 0 && TryGetUnitById(validUnits[0], out Unit u0))
            {
                ticket.AnchorPosition = u0.GlobalPosition();
                ticket.HasAnchorPosition = true;
            }
            else if (hasAnchor)
            {
                ticket.AnchorPosition = anchor;
                ticket.HasAnchorPosition = true;
            }

            ticket.State = TicketState.EnRoute;
            ticket.NotifiedOnStation = false;
            ticket.LastProgressTime = Time.unscaledTime;
            _dirtySnapshot = true;

            feedback = $"<b>{ticket.Callsign}</b>: Retargeted -> {DescribeTicketTarget(ticket)}.";
            SendRadio(ticket, feedback);
            _net?.BroadcastAllFactionSnapshots();
            return true;
        }

        public bool CancelTicket(Player requester, int ticketId, out string feedback)
        {
            feedback = null;
            var ticket = FindTicketById(ticketId);
            if (ticket == null || ticket.IsTerminal)
            {
                feedback = "Ticket already finished.";
                return false;
            }
            if (requester != null && ticket.HQ != requester.HQ)
            {
                feedback = "Cannot cancel another faction's support.";
                return false;
            }

            ticket.State = TicketState.Cancelled;
            ticket.StatusNote = "Cancelled by player — released";
            ticket.LastProgressTime = Time.unscaledTime;
            ReleaseTicketAircraft(ticket);
            _pendingSpawns.RemoveAll(p => p.TicketId == ticketId);
            ticket.PendingSpawns = 0;
            _dirtySnapshot = true;

            feedback = $"<b>{ticket.Callsign}</b>: Support cancelled — returning to autonomous patrol.";
            SendRadio(ticket, feedback);
            _net?.BroadcastAllFactionSnapshots();
            return true;
        }

        // ====================================================================
        // SPAWN CAPTURE HOOK (Called from Spawner.SpawnAircraft Postfix)
        // ====================================================================

        internal void OnAircraftSpawnedServer(Aircraft aircraft, FactionHQ explicitHq = null)
        {
            if (aircraft == null || aircraft.Player != null)
                return;

            TryBindPendingSpawn(aircraft, explicitHq ?? aircraft.NetworkHQ);
        }

        private bool TryBindPendingSpawn(Aircraft aircraft, FactionHQ hq)
        {
            if (aircraft == null || _pendingSpawns.Count == 0)
                return false;

            string defKey = aircraft.definition?.jsonKey;
            if (string.IsNullOrEmpty(defKey))
                return false;

            for (int i = 0; i < _pendingSpawns.Count; i++)
            {
                var rec = _pendingSpawns[i];
                bool hqMatches = hq == null || rec.HQ == null || rec.HQ == hq;
                if (hqMatches &&
                    string.Equals(rec.DefinitionKey, defKey, StringComparison.OrdinalIgnoreCase))
                {
                    _pendingSpawns.RemoveAt(i);
                    var ticket = rec.Ticket ?? FindTicketById(rec.TicketId);
                    if (ticket != null && !ticket.IsTerminal)
                    {
                        ticket.PendingSpawns = Mathf.Max(0, ticket.PendingSpawns - 1);
                        AttachAircraftToTicket(ticket, aircraft);
                        ticket.LastProgressTime = Time.unscaledTime;
                        _dirtySnapshot = true;
                        AirSupportPlugin.Log?.LogInfo($"[Ticket #{ticket.TicketId}] Bound freshly spawned {aircraft.unitName} (ID={aircraft.persistentID.Id}) to {ticket.Callsign}.");
                    }
                    return true;
                }
            }
            return false;
        }

        private void AttachAircraftToTicket(AirSupportTicket ticket, Aircraft aircraft)
        {
            if (ticket == null || aircraft == null) return;
            if (!ticket.AssignedAircraft.Contains(aircraft))
            {
                ticket.AssignedAircraft.Add(aircraft);
            }
            _aircraftToTicket[aircraft.persistentID.Id] = ticket;
        }

        internal void OnUnitJammedServer(Unit victim, Unit.JamEventArgs args)
        {
            if (victim == null || !(args.jammingUnit is Aircraft jammerAc))
                return;
            if (!TryGetTicketForAircraft(jammerAc, out var ticket) || ticket == null || ticket.IsTerminal)
                return;

            ticket.JamTicksDelivered++;
            ticket.TotalJamAmount += args.jamAmount;
            string vName = victim.definition?.unitName ?? victim.unitName ?? "";
            ticket.LastJammedTargetName = vName;
            string vKey = $"{vName} [{victim.definition?.jsonKey ?? victim.GetType().Name}]";
            ticket.JammedTargetCounts[vKey] = ticket.JammedTargetCounts.TryGetValue(vKey, out int c) ? c + 1 : 1;
            ticket.LastProgressTime = Time.unscaledTime;
        }

        private static readonly FieldInfo DiagPilotStateField = AccessTools.Field(typeof(Pilot), "currentState");
        private static readonly FieldInfo DiagAttackModeField = AccessTools.Field(typeof(AIPilotCombatModes), "attackMode");
        private static readonly FieldInfo DiagEvadeModeField = AccessTools.Field(typeof(AIPilotCombatModes), "evadeMode");
        private static readonly FieldInfo DiagCurrentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
        private static readonly FieldInfo DiagTargetObscuredField = AccessTools.Field(typeof(AIPilotCombatModes), "targetObscured");
        private static readonly FieldInfo DiagTargetAccurateField = AccessTools.Field(typeof(AIPilotCombatModes), "targetAccurate");
        private static readonly FieldInfo DiagTargetDistField = AccessTools.Field(typeof(AIPilotCombatModes), "targetDist");

        private void SampleJammingDiagnostics()
        {
            var allUnits = UnitRegistry.allUnits;
            if (allUnits == null) return;

            for (int i = 0; i < _tickets.Count; i++)
            {
                var ticket = _tickets[i];
                if (ticket == null || ticket.IsTerminal || ticket.Action != SupportAction.JamEw)
                    continue;
                FactionHQ hq = ticket.HQ;
                if (hq == null) continue;

                for (int a = 0; a < ticket.AssignedAircraft.Count; a++)
                {
                    Aircraft ac = ticket.AssignedAircraft[a];
                    if (ac == null || ac.disabled || ac.radarAlt < 30f) continue;

                    float jamRange = GetAircraftJammerMaxRange(ac);
                    GlobalPosition myPos = ac.GlobalPosition();
                    Vector3 myWorldPos = ac.transform.position;

                    int totalPods = 0;
                    int activePods = 0;
                    if (ac.weaponStations != null)
                    {
                        for (int s = 0; s < ac.weaponStations.Count; s++)
                        {
                            var ws = ac.weaponStations[s];
                            if (ws != null && IsJammerStation(ws) && ws.Weapons != null)
                            {
                                for (int w = 0; w < ws.Weapons.Count; w++)
                                {
                                    if (ws.Weapons[w] is JammingPod jp)
                                    {
                                        totalPods++;
                                        if (jp.enabled) activePods++;
                                    }
                                }
                            }
                        }
                    }
                    if (totalPods <= 0) continue;

                    int inRangeJammable = 0;
                    GlobalPosition anchor = ResolveTicketAnchorPosition(ticket);
                    for (int u = 0; u < allUnits.Count; u++)
                    {
                        Unit enemy = allUnits[u];
                        if (TryEvaluateJammableTarget(enemy, ac, hq, anchor, jamRange, requireInRangeAndLoS: true, out _, out _))
                            inRangeJammable++;
                    }

                    ticket.LastInRangeJammableCount = inRangeJammable;
                    if (inRangeJammable <= 0)
                    {
                        ticket.LastJamIdleReason = "";
                        continue;
                    }

                    ticket.JamOpportunitySamples++;
                    ticket.JamPodSlotsPossibleSum += totalPods;
                    ticket.JamPodSlotsUsedSum += Mathf.Min(activePods, totalPods);

                    if (activePods > 0)
                    {
                        ticket.JamActiveSamples++;
                        ticket.LastJamIdleReason = "";
                    }
                    else
                    {
                        string reason = DiagnoseJamIdleReason(ac, hq, jamRange);
                        ticket.LastJamIdleReason = reason;
                        ticket.JamIdleReasons[reason] = ticket.JamIdleReasons.TryGetValue(reason, out int cnt) ? cnt + 1 : 1;
                    }
                }
            }
        }

        private static string DiagnoseJamIdleReason(Aircraft ac, FactionHQ hq, float jamRange)
        {
            try
            {
                var ps = ac.GetPowerSupply();
                if (ps != null && ps.GetCharge() <= 0.02f)
                    return "NoPower";

                var p = ac.pilots != null && ac.pilots.Length > 0 ? ac.pilots[0] : null;
                if (p == null) return "NoPilot";
                object stObj = DiagPilotStateField?.GetValue(p);
                if (!(stObj is AIPilotCombatModes cm))
                    return $"PilotState({p.GetCurrentState()})";

                object evadeObj = DiagEvadeModeField?.GetValue(cm);
                if (evadeObj != null && Convert.ToInt32(evadeObj) != 0)
                    return $"Evading({evadeObj})";

                string atkMode = DiagAttackModeField?.GetValue(cm)?.ToString() ?? "Unknown";
                Unit curTgt = DiagCurrentTargetField?.GetValue(cm) as Unit;
                bool obscured = DiagTargetObscuredField != null && (bool)DiagTargetObscuredField.GetValue(cm);
                bool accurate = DiagTargetAccurateField != null && (bool)DiagTargetAccurateField.GetValue(cm);
                float curDist = DiagTargetDistField != null ? Convert.ToSingle(DiagTargetDistField.GetValue(cm)) : -1f;

                if (!string.Equals(atkMode, "Jammer", StringComparison.OrdinalIgnoreCase))
                {
                    if (curTgt == null) return $"Mode:{atkMode}(NoTarget)";
                    if (curDist > jamRange) return $"Mode:{atkMode}(PrimaryOutOfRange:{Mathf.RoundToInt(curDist / 1000f)}km)";
                    if (obscured) return $"Mode:{atkMode}(PrimaryObscured)";
                    if (!accurate) return $"Mode:{atkMode}(PrimaryNotAccurate)";
                    if (!curTgt.HasRadarEmission()) return $"Mode:{atkMode}(PrimaryNoRadar)";
                    return $"Mode:{atkMode}";
                }

                var curWs = ac.weaponManager?.currentWeaponStation;
                if (curWs == null || !IsJammerStation(curWs))
                    return $"WrongStation({curWs?.WeaponInfo?.shortName ?? "null"})";
                if (obscured)
                    return "JammerMode:PrimaryObscured";
                if (!accurate)
                    return "JammerMode:PrimaryNotAccurate";
                var tList = ac.weaponManager?.GetTargetList();
                if (tList == null || tList.Count == 0)
                    return "JammerMode:EmptyTargetList";
                return "JammerMode:PodsNotFiring";
            }
            catch (Exception ex)
            {
                return $"DiagErr:{ex.GetType().Name}";
            }
        }

        internal bool IsLaserDefenseAircraft(Aircraft aircraft)
        {
            return TryGetTicketForAircraft(aircraft, out var ticket) && ticket.Action == SupportAction.LaserDefense;
        }

        internal bool IsActiveLoiterAircraft(Aircraft aircraft)
        {
            return TryGetTicketForAircraft(aircraft, out var ticket) && !ticket.IsTerminal && IsLoiterAction(ticket.Action);
        }

        // ====================================================================
        // LASER DEFENSE THREAT-TRIAGE ENGINE (Missiles & Bombs ONLY)
        // ====================================================================

        private enum ThreatTargetClass
        {
            UnknownArea = 0,
            TargetingAlly = 1,
            TargetingEscortee = 2,
            TargetingSelf = 3
        }

        private void TickLaserDefenseTurrets()
        {
            for (int i = 0; i < _tickets.Count; i++)
            {
                var ticket = _tickets[i];
                if (ticket == null || ticket.IsTerminal || ticket.Action != SupportAction.LaserDefense)
                    continue;

                for (int a = 0; a < ticket.AssignedAircraft.Count; a++)
                {
                    var ac = ticket.AssignedAircraft[a];
                    if (ac == null || ac.disabled || !ac.IsServer) continue;

                    // Ensure transport-class laser carriers (e.g. C-75 Mercator) stay in AICombatState once airborne
                    try
                    {
                        var pilot = ac.pilots != null && ac.pilots.Length > 0 ? ac.pilots[0] : null;
                        if (pilot != null && pilot.AITransportState != null && pilot.AICombatState != null)
                        {
                            string st = pilot.GetCurrentState() ?? "";
                            if (st.IndexOf("Transport", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                pilot.SwitchState(pilot.AICombatState);
                            }
                        }
                    }
                    catch { }

                    var turrets = ac.GetComponentsInChildren<Turret>(true);
                    if (turrets == null || turrets.Length == 0) continue;

                    for (int t = 0; t < turrets.Length; t++)
                    {
                        var tur = turrets[t];
                        if (tur == null) continue;
                        if (!IsLaserTurret(tur)) continue;
                        TryOverrideLaserTurretTarget(ac, tur);
                    }
                }
            }
        }

        internal bool TryOverrideLaserTurretTarget(Aircraft aircraft, Turret turret)
        {
            if (aircraft == null || turret == null)
                return false;
            if (!TryGetTicketForAircraft(aircraft, out var ticket) || ticket.Action != SupportAction.LaserDefense)
                return false;

            try
            {
                if (TurretDisabledField != null && Convert.ToBoolean(TurretDisabledField.GetValue(turret)))
                    return true;
                if (TurretManualField != null && Convert.ToBoolean(TurretManualField.GetValue(turret)))
                    return false;

                TurretLastAssessField?.SetValue(turret, Time.timeSinceLevelLoad);

                // Non-laser turrets on a LaserDefense aircraft must also NEVER attack vehicles/aircraft
                if (!IsLaserTurret(turret))
                {
                    Unit curNonLaser = TurretTargetField?.GetValue(turret) as Unit;
                    if (curNonLaser != null && !(curNonLaser is Missile))
                    {
                        turret.SetTargetFromController(null);
                    }
                    return true;
                }

                // Read current laser turret state: pointing vector, actual slew rates, maxRange, firing cones, current target
                Transform elevTr = TurretElevTransformField?.GetValue(turret) as Transform;
                Vector3 laserOrigin = elevTr != null ? elevTr.position : turret.transform.position;
                Vector3 currentAimDir = elevTr != null ? elevTr.forward : turret.transform.forward;
                float travRate = TurretTraverseRateField != null ? Convert.ToSingle(TurretTraverseRateField.GetValue(turret)) : 35f;
                float elevRate = TurretElevRateField != null ? Convert.ToSingle(TurretElevRateField.GetValue(turret)) : 35f;
                float slewDegPerSec = Mathf.Clamp(Mathf.Min(travRate > 1f ? travRate : 35f, elevRate > 1f ? elevRate : 35f), 10f, 180f);

                float maxRange = TurretMaxRangeField != null ? Convert.ToSingle(TurretMaxRangeField.GetValue(turret)) : 0f;
                var curStation = TurretCurrentStationField?.GetValue(turret) as WeaponStation;
                if (curStation == null && TurretWeaponStationsField?.GetValue(turret) is WeaponStation[] wsArr && wsArr.Length > 0)
                    curStation = wsArr[0];
                if (curStation?.WeaponInfo != null && curStation.WeaponInfo.targetRequirements.maxRange > maxRange)
                    maxRange = curStation.WeaponInfo.targetRequirements.maxRange;
                if (maxRange < 500f) maxRange = 12000f;

                var firingCones = TurretFiringConesField?.GetValue(turret) as FiringCone[];
                Unit curTarget = TurretTargetField?.GetValue(turret) as Unit;
                Missile curMissile = curTarget as Missile;

                Missile bestThreat = SelectBestLaserThreat(
                    aircraft,
                    ticket,
                    laserOrigin,
                    currentAimDir,
                    slewDegPerSec,
                    maxRange,
                    maxConeAngleDeg: 180f,
                    coneAxisDir: aircraft.transform.forward,
                    firingCones: firingCones,
                    currentTarget: curMissile,
                    out Unit bestAllyTarget,
                    out _);

                if (bestThreat != curTarget)
                {
                    if (bestThreat != null)
                    {
                        EnsureTracked(aircraft.NetworkHQ, bestThreat);
                        TurretStowedField?.SetValue(turret, false);
                        turret.enabled = true;
                        ticket.LaserTargetLocks++;
                        ticket.LastLaserThreatName = bestThreat.definition?.unitName ?? bestThreat.unitName ?? "Projectile";
                        ticket.LastLaserAllyTarget = bestAllyTarget != null
                            ? (bestAllyTarget == aircraft ? "Self" : (bestAllyTarget.definition?.unitName ?? bestAllyTarget.unitName ?? "Ally"))
                            : "Area";
                    }
                    turret.SetTargetFromController(bestThreat);
                }
                else if (bestThreat != null && !turret.enabled)
                {
                    TurretStowedField?.SetValue(turret, false);
                    turret.enabled = true;
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogWarning($"TryOverrideLaserTurretTarget error: {ex.Message}");
            }
            return true;
        }

        private Missile SelectBestLaserThreat(
            Aircraft self,
            AirSupportTicket ticket,
            Vector3 laserOrigin,
            Vector3 currentAimDir,
            float slewDegPerSec,
            float maxRange,
            float maxConeAngleDeg,
            Vector3 coneAxisDir,
            FiringCone[] firingCones,
            Missile currentTarget,
            out Unit bestAllyTarget,
            out float bestScore)
        {
            bestAllyTarget = null;
            bestScore = float.MinValue;
            Missile bestThreat = null;

            FactionHQ hq = self?.NetworkHQ;
            if (hq == null || UnitRegistry.allUnits == null)
                return null;

            Unit escortee = ResolveLaserEscorteeUnit(ticket);
            GlobalPosition escortPos = escortee != null && !escortee.disabled
                ? escortee.GlobalPosition()
                : ResolveTicketAnchorPosition(ticket);
            Airbase escortAirbase = ticket.TargetMode == TargetMode.FriendlyAirbase
                ? FindAirbaseByName(ticket.TargetAirbaseName)
                : null;

            GlobalPosition selfPos = self.GlobalPosition();
            Vector3 safeAimDir = currentAimDir.sqrMagnitude > 0.001f ? currentAimDir.normalized : self.transform.forward;
            Vector3 safeConeAxis = coneAxisDir.sqrMagnitude > 0.001f ? coneAxisDir.normalized : self.transform.forward;
            float effectiveSlew = Mathf.Max(slewDegPerSec, 10f);

            // Snapshot nearby friendly units (potential Ally Targets) once per triage pass
            var friendlies = new List<Unit>();
            var allUnits = UnitRegistry.allUnits;
            for (int i = 0; i < allUnits.Count; i++)
            {
                Unit u = allUnits[i];
                if (u == null || u.disabled || u.NetworkHQ != hq || u is Missile) continue;
                if (FastMath.InRange(u.GlobalPosition(), selfPos, maxRange + 25000f))
                {
                    friendlies.Add(u);
                }
            }

            // Evaluate ONLY enemy Missile units (covers ALL missiles & bombs in Nuclear Option; NEVER vehicles or aircraft!)
            for (int i = 0; i < allUnits.Count; i++)
            {
                if (!(allUnits[i] is Missile threat)) continue;
                if (threat == null || threat.disabled || threat.NetworkHQ == null || threat.NetworkHQ == hq)
                    continue;

                Vector3 threatWorld = threat.transform.position;
                Vector3 toThreat = threatWorld - laserOrigin;
                float distThreatToSelf = toThreat.magnitude;
                if (distThreatToSelf < 40f || distThreatToSelf > maxRange * 1.10f)
                    continue;

                Vector3 dirToThreat = toThreat / distThreatToSelf;

                // Respect turret firing cones or gimbal angle constraints
                if (firingCones != null && firingCones.Length > 0)
                {
                    try
                    {
                        if (!FiringConeChecker.VectorWithinFiringCones(firingCones, toThreat, out _))
                            continue;
                    }
                    catch { }
                }
                else if (maxConeAngleDeg < 175f)
                {
                    float coneErr = Vector3.Angle(safeConeAxis, dirToThreat);
                    if (coneErr > maxConeAngleDeg + 35f) // allow mild banking for nose-mounted lasers
                        continue;
                }

                // Check unobstructed line-of-sight from laser to threat
                if (Physics.Linecast(laserOrigin + dirToThreat * 15f, threatWorld, PhysicsLayers.StaticsMask))
                    continue;

                // 1. Determine or estimate which Ally Target this threat is heading toward
                Unit allyTarget = DetermineThreatAllyTarget(
                    threat,
                    self,
                    escortee,
                    escortPos,
                    escortAirbase,
                    friendlies,
                    out ThreatTargetClass targetClass,
                    out float distThreatToAlly);

                GlobalPosition threatPos = threat.GlobalPosition();
                float distThreatToEscortee = FastMath.Distance(threatPos, escortPos);

                Vector3 threatVel = threat.rb != null ? threat.rb.linearVelocity : (threat.transform.forward * Mathf.Max(threat.speed, 120f));
                float threatSpeed = Mathf.Max(threatVel.magnitude, 60f);

                // 2. Current laser slew angle & estimated slew time in seconds (e.g. ~2-3s per 90 deg)
                float slewAngleDeg = Vector3.Angle(safeAimDir, dirToThreat);
                float slewTimeSec = slewAngleDeg / effectiveSlew;
                float burnTimeSec = Mathf.Lerp(0.65f, 1.75f, Mathf.Clamp01(distThreatToSelf / maxRange));
                float totalInterceptTime = slewTimeSec + burnTimeSec;

                // Closing speed / Time-to-Impact (TTI) toward primary threatened object
                float distToPrimary = targetClass == ThreatTargetClass.TargetingSelf
                    ? distThreatToSelf
                    : (allyTarget != null ? distThreatToAlly : distThreatToEscortee);
                float ttiPrimary = distToPrimary / threatSpeed;
                float ttiSelf = distThreatToSelf / threatSpeed;
                float ttiEscortee = distThreatToEscortee / threatSpeed;

                // 3. Target-class priority multiplier (Self survival vs Escortee protection vs Ally protection)
                float classWeight;
                switch (targetClass)
                {
                    case ThreatTargetClass.TargetingSelf:
                        classWeight = (ttiSelf < 10f || distThreatToSelf < 4500f) ? 3.2f : 2.2f;
                        break;
                    case ThreatTargetClass.TargetingEscortee:
                        classWeight = 2.8f;
                        break;
                    case ThreatTargetClass.TargetingAlly:
                        // Defending friendly aircraft/ships/ground/buildings outranks defending a friendly missile
                        classWeight = (allyTarget is Missile) ? 0.45f : 1.35f;
                        break;
                    default:
                        // Unknown target: still prioritize threats flying near the Escortee
                        classWeight = distThreatToEscortee < 6000f ? 1.1f : 0.65f;
                        break;
                }

                // 4. Proximity urgency: threat -> ally target AND threat -> escortee
                float allyUrgency = 12000f / Mathf.Max(distToPrimary, 350f);
                float escortProximityBonus = 1f + (6000f / Mathf.Max(distThreatToEscortee, 800f)) * 0.45f;

                // Extra urgency for high-value / nuclear / ballistic / cruise threats
                float warheadMult = 1.0f;
                string tKey = (threat.definition?.jsonKey ?? "") + " " + (threat.definition?.unitName ?? "");
                if (tKey.IndexOf("Nuke", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    tKey.IndexOf("Nuclear", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    tKey.IndexOf("20kt", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    tKey.IndexOf("250kt", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    warheadMult = 2.2f;
                }
                else if (tKey.IndexOf("Cruise", StringComparison.OrdinalIgnoreCase) >= 0 ||
                         tKey.IndexOf("Ballistic", StringComparison.OrdinalIgnoreCase) >= 0 ||
                         tKey.IndexOf("Piledriver", StringComparison.OrdinalIgnoreCase) >= 0 ||
                         tKey.IndexOf("AShM", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    warheadMult = 1.45f;
                }

                // 5. Laser range effectiveness (closer to self = stronger beam damage)
                float rangeEffectiveness = Mathf.Clamp(1.15f - 0.55f * (distThreatToSelf / maxRange), 0.35f, 1.15f);

                // 6. Slew-time penalty (strongly favors threats already near the laser's current aim vector)
                float slewFactor = 1f / (1f + slewTimeSec * 0.55f);

                // 7. Feasibility guard: don't waste 3s slewing across the sky to a missile that impacts in 1s!
                float feasibilityFactor = 1.0f;
                if (ttiPrimary < slewTimeSec * 0.85f)
                {
                    feasibilityFactor = 0.12f;
                }
                else if (ttiPrimary < totalInterceptTime)
                {
                    feasibilityFactor = 0.65f;
                }

                // 8. Hysteresis bonus for finishing the threat we're already burning
                float lockBonus = (currentTarget != null && threat == currentTarget) ? 1.35f : 1.0f;

                float score = classWeight * allyUrgency * escortProximityBonus * warheadMult * rangeEffectiveness * slewFactor * feasibilityFactor * lockBonus;

                if (score > bestScore)
                {
                    bestScore = score;
                    bestThreat = threat;
                    bestAllyTarget = allyTarget;
                }
            }

            return bestThreat;
        }

        private Unit DetermineThreatAllyTarget(
            Missile threat,
            Aircraft self,
            Unit escortee,
            GlobalPosition escortPos,
            Airbase escortAirbase,
            List<Unit> friendlies,
            out ThreatTargetClass targetClass,
            out float distThreatToAlly)
        {
            targetClass = ThreatTargetClass.UnknownArea;
            distThreatToAlly = float.MaxValue;
            if (threat == null || self == null) return null;

            FactionHQ hq = self.NetworkHQ;
            GlobalPosition threatPos = threat.GlobalPosition();

            // A. Direct missile lock (AAM, SAM, AGM, AShM, ARAD, Cruise Missile)
            Unit locked = MissileTargetField?.GetValue(threat) as Unit;
            if (locked == null || locked.disabled)
            {
                try
                {
                    var tid = threat.targetID;
                    if (tid.Id != 0u && UnitRegistry.TryGetUnit(tid, out Unit resolved) && resolved != null && !resolved.disabled)
                        locked = resolved;
                }
                catch { }
            }

            if (locked != null && !locked.disabled && locked.NetworkHQ == hq)
            {
                distThreatToAlly = FastMath.Distance(threatPos, locked.GlobalPosition());
                targetClass = ClassifyAllyTarget(locked, self, escortee, escortPos, escortAirbase);
                return locked;
            }

            // B. Estimated target for unguided bombs / glide bombs / ballistic / GPS munitions
            Unit bestEst = null;
            float bestMissDist = float.MaxValue;

            // B1. Check Missile.aimPoint if set (GPS/glide/ballistic aimpoint)
            if (MissileAimPointField != null)
            {
                try
                {
                    GlobalPosition aimPt = (GlobalPosition)MissileAimPointField.GetValue(threat);
                    if (aimPt.x * aimPt.x + aimPt.z * aimPt.z > 1f)
                    {
                        for (int i = 0; i < friendlies.Count; i++)
                        {
                            Unit f = friendlies[i];
                            float d = FastMath.Distance(aimPt, f.GlobalPosition());
                            if (d < 1500f && d < bestMissDist)
                            {
                                bestMissDist = d;
                                bestEst = f;
                            }
                        }
                    }
                }
                catch { }
            }

            // B2. Velocity / ballistic ray closest-point-of-approach (CPA) against friendly units
            if (bestEst == null)
            {
                Vector3 v = threat.rb != null ? threat.rb.linearVelocity : (threat.transform.forward * Mathf.Max(threat.speed, 100f));
                float spdSq = v.sqrMagnitude;
                if (spdSq > 400f)
                {
                    for (int i = 0; i < friendlies.Count; i++)
                    {
                        Unit f = friendlies[i];
                        Vector3 rel = f.GlobalPosition() - threatPos;
                        float tCpa = Vector3.Dot(rel, v) / spdSq;
                        if (tCpa < 0f || tCpa > 30f) continue; // moving away or too far in time

                        Vector3 predictedThreat = v * tCpa;
                        // Include gravity drop approximation for slow/unpowered bombs moving below 220 m/s
                        if (spdSq < 48400f && threat.radarAlt > 50f)
                        {
                            predictedThreat.y -= 0.5f * 9.81f * tCpa * tCpa * 0.35f;
                        }

                        Vector3 relAtCpa = rel - predictedThreat;
                        float missDist = relAtCpa.magnitude;
                        float threshold = (f is Building) ? 900f : (f is Ship ? 650f : 480f);
                        if (missDist < threshold && missDist < bestMissDist)
                        {
                            bestMissDist = missDist;
                            bestEst = f;
                        }
                    }
                }
            }

            if (bestEst != null)
            {
                distThreatToAlly = FastMath.Distance(threatPos, bestEst.GlobalPosition());
                targetClass = ClassifyAllyTarget(bestEst, self, escortee, escortPos, escortAirbase);
                return bestEst;
            }

            // B3. Check if trajectory is heading directly toward the escorted airbase/anchor
            if (escortAirbase != null)
            {
                Vector3 toBase = escortPos - threatPos;
                Vector3 v = threat.rb != null ? threat.rb.linearVelocity : threat.transform.forward * 150f;
                if (v.sqrMagnitude > 100f && Vector3.Dot(toBase.normalized, v.normalized) > 0.72f && toBase.magnitude < 18000f)
                {
                    distThreatToAlly = toBase.magnitude;
                    targetClass = ThreatTargetClass.TargetingEscortee;
                    return escortAirbase.MapTower;
                }
            }

            distThreatToAlly = FastMath.Distance(threatPos, escortPos);
            return null;
        }

        private static ThreatTargetClass ClassifyAllyTarget(
            Unit allyTarget,
            Aircraft self,
            Unit escortee,
            GlobalPosition escortPos,
            Airbase escortAirbase)
        {
            if (allyTarget == self)
                return ThreatTargetClass.TargetingSelf;

            if (escortee != null && allyTarget == escortee)
                return ThreatTargetClass.TargetingEscortee;

            if (escortAirbase != null && FastMath.InRange(allyTarget.GlobalPosition(), escortPos, 2200f))
                return ThreatTargetClass.TargetingEscortee;

            if (escortee == null && escortAirbase == null && FastMath.InRange(allyTarget.GlobalPosition(), escortPos, 1800f))
                return ThreatTargetClass.TargetingEscortee;

            return ThreatTargetClass.TargetingAlly;
        }

        private Unit ResolveLaserEscorteeUnit(AirSupportTicket ticket)
        {
            if (ticket == null) return null;
            if (ticket.TargetMode == TargetMode.Locked && ticket.TargetUnitIds.Count > 0 &&
                TryGetUnitById(ticket.TargetUnitIds[0], out Unit locked) && locked != null && !locked.disabled)
            {
                return locked;
            }
            if (ticket.TargetMode == TargetMode.SelfOrPosition || ticket.TargetMode == TargetMode.Auto)
            {
                if (TryGetUnitById(ticket.RequesterAircraftId, out Unit reqAc) && reqAc != null && !reqAc.disabled)
                    return reqAc;
            }
            return null;
        }

        private static bool IsLaserTurret(Turret turret)
        {
            if (turret == null) return false;
            var cur = TurretCurrentStationField?.GetValue(turret) as WeaponStation;
            if (IsLaserStation(cur)) return true;
            if (TurretWeaponStationsField?.GetValue(turret) is WeaponStation[] arr)
            {
                for (int i = 0; i < arr.Length; i++)
                {
                    if (IsLaserStation(arr[i])) return true;
                }
            }
            return false;
        }

        private static bool HasLaserTurret(Aircraft ac)
        {
            if (ac == null) return false;
            var turrets = ac.GetComponentsInChildren<Turret>(true);
            if (turrets == null) return false;
            for (int i = 0; i < turrets.Length; i++)
            {
                if (IsLaserTurret(turrets[i])) return true;
            }
            return false;
        }

        private static bool IsHeavyAircraft(Aircraft ac)
        {
            if (ac == null) return false;
            if (ac.rb != null && ac.rb.mass >= 45000f) return true;
            string key = ac.definition?.jsonKey ?? "";
            return key.IndexOf("CargoJet", StringComparison.OrdinalIgnoreCase) >= 0
                || key.IndexOf("Darkreach", StringComparison.OrdinalIgnoreCase) >= 0
                || key.IndexOf("Bomber", StringComparison.OrdinalIgnoreCase) >= 0
                || key.IndexOf("Mothership", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        // ====================================================================
        // AI DIRECTIVES (Called from Harmony Patches)
        // ====================================================================

        internal bool TryComputeCombatTarget(
            Aircraft aircraft,
            List<WeaponStation> stationList,
            out CombatAI.TargetSearchResults result)
        {
            result = default;
            if (!TryGetTicketForAircraft(aircraft, out var ticket))
                return false;

            if (ticket.Action == SupportAction.LogisticsDeliver)
                return false; // Let transport state handle logistics

            FactionHQ hq = aircraft.NetworkHQ;
            if (hq == null) return false;

            // 0. Dedicated Laser Support: NEVER target vehicles, ships, buildings, or aircraft — ONLY incoming missiles & bombs!
            if (ticket.Action == SupportAction.LaserDefense)
            {
                // If this aircraft uses a Turret-mounted laser (e.g. C-75 Mercator), the Turret handles 360° missile
                // tracking independently via TurretChooseTargetPatch + TickLaserDefenseTurrets. Return no-target here
                // so AIPilotCombatModes maintains a smooth, steady high-altitude orbit over the Escortee!
                if (HasLaserTurret(aircraft))
                {
                    result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: false);
                    return true;
                }

                // Gimballed / fixed laser aircraft (e.g. EW-25 Medusa laser_EW1 or modded laser pod)
                WeaponStation laserStation = null;
                if (stationList != null)
                {
                    for (int s = 0; s < stationList.Count; s++)
                    {
                        if (IsLaserStation(stationList[s]))
                        {
                            laserStation = stationList[s];
                            break;
                        }
                    }
                }

                if (laserStation == null)
                {
                    result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: false);
                    return true;
                }

                Vector3 laserOrigin = aircraft.transform.position;
                Vector3 currentAimDir = aircraft.transform.forward;
                float slewRate = 45f;
                float maxAngle = 45f;
                Missile curMissile = null;
                if (laserStation.Weapons != null)
                {
                    for (int w = 0; w < laserStation.Weapons.Count; w++)
                    {
                        if (laserStation.Weapons[w] is Laser las)
                        {
                            var dt = LaserDirTransformField?.GetValue(las) as Transform;
                            if (dt != null)
                            {
                                laserOrigin = dt.position;
                                currentAimDir = dt.forward;
                            }
                            if (LaserTrackingRateField != null)
                            {
                                float tr = Convert.ToSingle(LaserTrackingRateField.GetValue(las));
                                if (tr > 5f) slewRate = tr;
                            }
                            if (LaserMaxAngleField != null)
                            {
                                float ma = Convert.ToSingle(LaserMaxAngleField.GetValue(las));
                                if (ma > 5f) maxAngle = ma;
                            }
                            curMissile = WeaponCurrentTargetField?.GetValue(las) as Missile;
                            break;
                        }
                    }
                }

                float maxRange = laserStation.WeaponInfo != null && laserStation.WeaponInfo.targetRequirements.maxRange > 500f
                    ? laserStation.WeaponInfo.targetRequirements.maxRange
                    : 8000f;

                Missile threat = SelectBestLaserThreat(
                    aircraft,
                    ticket,
                    laserOrigin,
                    currentAimDir,
                    slewRate,
                    maxRange,
                    maxAngle,
                    aircraft.transform.forward,
                    firingCones: null,
                    currentTarget: curMissile,
                    out Unit allyTarget,
                    out float score);

                if (threat != null)
                {
                    EnsureTracked(hq, threat);
                    if (threat != curMissile)
                    {
                        ticket.LaserTargetLocks++;
                        ticket.LastLaserThreatName = threat.definition?.unitName ?? threat.unitName ?? "Projectile";
                        ticket.LastLaserAllyTarget = allyTarget != null
                            ? (allyTarget == aircraft ? "Self" : (allyTarget.definition?.unitName ?? allyTarget.unitName ?? "Ally"))
                            : "Area";
                    }
                    result = new CombatAI.TargetSearchResults(threat, laserStation, Mathf.Max(score, 1f), outOfAmmo: false, waitingForAlliedAttacks: false);
                    return true;
                }

                result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: false);
                return true;
            }

            // 1. Explicit locked targets or enemy airbase buildings/radars
            if (IsExplicitKillMission(ticket) ||
                (ticket.Action == SupportAction.JamEw && (ticket.TargetMode == TargetMode.Locked || ticket.TargetMode == TargetMode.EnemyAirbase)))
            {
                var explicitTargets = ResolveExplicitTargets(ticket);
                if (explicitTargets.Count == 0)
                {
                    if (ticket.Action == SupportAction.JamEw)
                    {
                        // Fall through to auto radar search near anchor if explicit targets aren't available
                    }
                    else
                    {
                        return false;
                    }
                }
                else
                {
                    // Filter targets further for SEAD / JamEw / AntiShip if multiple units exist at an enemy airbase
                    List<Unit> prioritized = explicitTargets;
                    if (ticket.Action == SupportAction.JamEw)
                    {
                        GlobalPosition anchorPos = ResolveTicketAnchorPosition(ticket);
                        float jamRange = GetAircraftJammerMaxRange(aircraft);
                        var jammable = new List<(Unit u, int tier, float score)>();
                        for (int i = 0; i < explicitTargets.Count; i++)
                        {
                            var u = explicitTargets[i];
                            if (TryEvaluateJammableTarget(u, aircraft, hq, anchorPos, jamRange, requireInRangeAndLoS: false, out int tier, out float sc))
                                jammable.Add((u, tier, sc));
                        }
                        if (jammable.Count > 0)
                        {
                            jammable.Sort((a, b) => a.tier != b.tier ? a.tier.CompareTo(b.tier) : b.score.CompareTo(a.score));
                            prioritized = jammable.Select(x => x.u).ToList();
                        }
                        else
                        {
                            // No explicit target is emitting & capable of firing — fall through to auto priority search
                            prioritized = new List<Unit>();
                        }
                    }
                    else if (ticket.Action == SupportAction.Sead)
                    {
                        var radarOnly = explicitTargets.Where(IsRadarOrAirDefenseUnit).ToList();
                        if (radarOnly.Count > 0) prioritized = radarOnly;
                    }
                    else if (ticket.Role == SupportRole.AntiShip)
                    {
                        var shipsOnly = explicitTargets.Where(u => u is Ship).ToList();
                        if (shipsOnly.Count > 0) prioritized = shipsOnly;
                    }

                    int slotIdx = Mathf.Max(0, ticket.AssignedAircraft.IndexOf(aircraft));
                    if (TryPickBestTargetAndWeapon(aircraft, hq, prioritized, stationList, ticket.Action, ticket.WeaponPref, slotIdx, ignoreSaturation: true, out Unit bestTarget, out WeaponStation bestWeapon, out float bestOpp))
                    {
                        result = new CombatAI.TargetSearchResults(bestTarget, bestWeapon, bestOpp, outOfAmmo: false, waitingForAlliedAttacks: false);
                        return true;
                    }

                    if (ticket.Action != SupportAction.JamEw)
                        return false;
                }
            }

            // 2. Defensive / Patrol / EW / Recon / Auto-Target actions
            GlobalPosition anchor = ResolveTicketAnchorPosition(ticket);
            var candidates = CollectAutoTargets(hq, aircraft, ticket, anchor);
            if (candidates.Count == 0)
            {
                // Return no-target (still has ammo) so RunAttackMode holds our Escort/CAP/EW/Recon orbit!
                if (IsLoiterAction(ticket.Action))
                {
                    result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: false);
                    return true;
                }
                return false;
            }

            int idx = Mathf.Max(0, ticket.AssignedAircraft.IndexOf(aircraft));
            if (TryPickBestTargetAndWeapon(aircraft, hq, candidates, stationList, ticket.Action, ticket.WeaponPref, idx, ignoreSaturation: true, out Unit chosen, out WeaponStation weapon, out float opp))
            {
                result = new CombatAI.TargetSearchResults(chosen, weapon, opp, outOfAmmo: false, waitingForAlliedAttacks: false);
                return true;
            }

            if (IsLoiterAction(ticket.Action))
            {
                result = new CombatAI.TargetSearchResults(null, null, 0f, outOfAmmo: false, waitingForAlliedAttacks: false);
                return true;
            }
            return false;
        }

        internal bool TryFilterStrictSalvoTargets(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            bool isBombing,
            out int resultCount)
        {
            resultCount = 0;
            if (!_config.StrictTargetFocus.Value)
                return false;

            if (!TryGetTicketForAircraft(aircraft, out var ticket))
                return false;

            if (!IsExplicitKillMission(ticket))
                return false;

            var allowed = ResolveExplicitTargets(ticket);
            if (allowed.Count == 0)
                return false;

            outTargets.Clear();
            float range = isBombing ? (200f + aircraft.radarAlt) : 1200f;
            var picked = new List<Unit>();

            if (currentTarget != null && !currentTarget.disabled && allowed.Contains(currentTarget))
            {
                EnsureTracked(aircraft.NetworkHQ, currentTarget);
                picked.Add(currentTarget);
            }

            for (int i = 0; i < allowed.Count; i++)
            {
                Unit u = allowed[i];
                if (u == null || u.disabled || u == currentTarget) continue;
                if (currentTarget != null && FastMath.OutOfRange(u.transform.position, currentTarget.transform.position, range))
                    continue;
                EnsureTracked(aircraft.NetworkHQ, u);
                picked.Add(u);
            }

            if (picked.Count == 0 && currentTarget != null && !currentTarget.disabled)
            {
                picked.Add(currentTarget);
            }

            int maxAmmo = weaponStation != null ? Mathf.Clamp(weaponStation.Ammo, 1, 8) : 1;
            int idx = 0;
            while (outTargets.Count < maxAmmo && picked.Count > 0)
            {
                Unit u = picked[idx % picked.Count];
                outTargets.Add(u);
                idx++;
                if (!isBombing && outTargets.Count >= Mathf.Min(maxAmmo, 2 * picked.Count))
                    break;
            }

            resultCount = outTargets.Count;
            return true;
        }

        // ====================================================================
        // JAMMING PRIORITY, AMMO/CAPABILITY GUARD & CONTINUOUS MULTI-POD ENGINE
        // Priority Order:
        //   1. Radar truck / radar building (tower/station/container/fire control)
        //   2. Boltstrike (T9K41 Boltstrike / Boltstrike RAM45 Launcher)
        //   3. Dynamo / Hyperion (Dynamo Class Destroyer / Hyperion Class Carrier)
        //   4. Active ARH missiles (within seeker tracking cone)
        //   5. Others (armed, ammo-bearing radar emitters)
        // Never jam non-dedicated-radar units that have no ammo / cannot fire.
        // ====================================================================

        private static bool HasAnyOffensiveWeaponStation(Unit u)
        {
            if (u == null || u.weaponStations == null) return false;
            for (int i = 0; i < u.weaponStations.Count; i++)
            {
                var ws = u.weaponStations[i];
                if (ws == null || ws.Cargo || ws.WeaponInfo == null) continue;
                if (ws.WeaponInfo.troops || ws.WeaponInfo.sling || ws.WeaponInfo.cargo || ws.WeaponInfo.jato) continue;
                return true;
            }
            return false;
        }

        private static bool IsDedicatedRadarUnit(Unit u)
        {
            if (u == null || u.definition == null) return false;
            if (u is Missile || u is Aircraft || u is Ship) return false;

            string key = u.definition.jsonKey ?? "";
            string name = u.definition.unitName ?? u.unitName ?? "";

            // Exclude SAM launchers like Boltstrike even though their key contains "RadarSAM1"
            if (IsBoltstrikeUnit(u)) return false;

            if (u is Building)
            {
                if (u.radar != null || u.HasRadarEmission() ||
                    key.IndexOf("radar", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    name.IndexOf("radar", StringComparison.OrdinalIgnoreCase) >= 0)
                    return true;
            }

            if (key.Equals("HLT-R", StringComparison.OrdinalIgnoreCase) ||
                key.Equals("Truck2-R", StringComparison.OrdinalIgnoreCase) ||
                key.Equals("RadarContainer1", StringComparison.OrdinalIgnoreCase) ||
                key.Equals("Truck2-FC", StringComparison.OrdinalIgnoreCase) ||
                key.Equals("radarStation1", StringComparison.OrdinalIgnoreCase))
                return true;

            bool hasRadarKeyword =
                name.IndexOf("Radar", StringComparison.OrdinalIgnoreCase) >= 0 ||
                name.IndexOf("Fire Control", StringComparison.OrdinalIgnoreCase) >= 0 ||
                key.IndexOf("Radar", StringComparison.OrdinalIgnoreCase) >= 0 ||
                key.IndexOf("EWR", StringComparison.OrdinalIgnoreCase) >= 0;

            bool hasSamKeyword =
                name.IndexOf("SAM", StringComparison.OrdinalIgnoreCase) >= 0 ||
                name.IndexOf("Launcher", StringComparison.OrdinalIgnoreCase) >= 0 ||
                name.IndexOf("Air Defense", StringComparison.OrdinalIgnoreCase) >= 0 ||
                key.IndexOf("SAM", StringComparison.OrdinalIgnoreCase) >= 0;

            if (hasRadarKeyword && !hasSamKeyword && !HasAnyOffensiveWeaponStation(u))
                return true;

            // Any ground vehicle/building with an active radar and zero offensive weapon stations is a dedicated sensor
            if ((u is GroundVehicle || u is Building) && u.radar != null && !HasAnyOffensiveWeaponStation(u))
                return true;

            return false;
        }

        private static bool IsBoltstrikeUnit(Unit u)
        {
            if (u == null || u.definition == null) return false;
            string key = u.definition.jsonKey ?? "";
            string name = u.definition.unitName ?? u.unitName ?? "";
            return key.Equals("RadarSAM1", StringComparison.OrdinalIgnoreCase)
                || key.Equals("SAMTurret1", StringComparison.OrdinalIgnoreCase)
                || name.IndexOf("Boltstrike", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static bool IsDynamoOrHyperionUnit(Unit u)
        {
            if (u == null || u.definition == null) return false;
            string key = u.definition.jsonKey ?? "";
            string name = u.definition.unitName ?? u.unitName ?? "";
            return key.Equals("Destroyer1", StringComparison.OrdinalIgnoreCase)
                || key.Equals("FleetCarrier1", StringComparison.OrdinalIgnoreCase)
                || name.IndexOf("Dynamo", StringComparison.OrdinalIgnoreCase) >= 0
                || name.IndexOf("Hyperion", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static bool HasAttachedWeaponInStation(WeaponStation ws)
        {
            if (ws == null) return false;
            if (ws.Weapons == null || ws.Weapons.Count == 0)
                return ws.Ammo > 0;
            for (int i = 0; i < ws.Weapons.Count; i++)
            {
                var w = ws.Weapons[i];
                if (w != null && w.IsAttached())
                    return true;
            }
            return false;
        }

        private static bool CanUnitFireWeapons(Unit u)
        {
            if (u == null || u.disabled) return false;
            if (u.weaponStations == null || u.weaponStations.Count == 0) return false;

            for (int i = 0; i < u.weaponStations.Count; i++)
            {
                var ws = u.weaponStations[i];
                if (ws == null || ws.Cargo || ws.WeaponInfo == null) continue;
                if (ws.WeaponInfo.troops || ws.WeaponInfo.sling || ws.WeaponInfo.cargo || ws.WeaponInfo.jato) continue;

                if (IsLaserStation(ws) || IsJammerStation(ws))
                {
                    if (HasAttachedWeaponInStation(ws))
                        return true;
                    continue;
                }

                if (ws.Ammo > 0 && HasAttachedWeaponInStation(ws))
                    return true;
            }
            return false;
        }

        internal static bool TryEvaluateJammableTarget(
            Unit u,
            Aircraft jammerAc,
            FactionHQ hq,
            GlobalPosition anchor,
            float maxRange,
            bool requireInRangeAndLoS,
            out int priorityTier,
            out float score)
        {
            priorityTier = 99;
            score = 0f;

            if (u == null || u.disabled || u.NetworkHQ == null || u.NetworkHQ == hq || jammerAc == null)
                return false;

            GlobalPosition myPos = jammerAc.GlobalPosition();
            GlobalPosition uPos = u.GlobalPosition();
            float distSelf = FastMath.Distance(uPos, myPos);
            if (requireInRangeAndLoS && distSelf > maxRange)
                return false;

            // Tier 4: Active ARH Missiles (within the seeker's tracking angle cone)
            if (u is Missile m)
            {
                var arh = m.GetComponent<ARHSeeker>();
                if (arh == null) return false;
                if (m.seekerMode == Missile.SeekerMode.passive) return false;

                float maxAngle = 65f;
                try
                {
                    if (ArhMaxTrackingAngleField != null)
                        maxAngle = Mathf.Clamp(Convert.ToSingle(ArhMaxTrackingAngleField.GetValue(arh)), 15f, 180f);
                }
                catch { }

                Vector3 toJammer = myPos - uPos;
                if (Vector3.Angle(toJammer, m.transform.forward) > maxAngle)
                    return false;

                if (requireInRangeAndLoS &&
                    Physics.Linecast(jammerAc.transform.position, m.transform.position, PhysicsLayers.StaticsMask))
                    return false;

                priorityTier = 4;
                score = 100000f / Mathf.Max(distSelf, 400f);
                return true;
            }

            // Non-missile units must have their radar actively transmitting
            if (!u.HasRadarEmission())
                return false;

            bool isDedicatedRadar = IsDedicatedRadarUnit(u);

            // Never attempt jamming armed/non-radar-sensor targets that have no ammunition / cannot fire
            if (!isDedicatedRadar && !CanUnitFireWeapons(u))
                return false;

            if (requireInRangeAndLoS)
            {
                Transform scanPt = u.radar != null ? u.radar.GetScanPoint() : u.transform;
                if (Physics.Linecast(jammerAc.transform.position, scanPt.position, PhysicsLayers.StaticsMask))
                    return false;
            }

            if (isDedicatedRadar)
                priorityTier = 1;
            else if (IsBoltstrikeUnit(u))
                priorityTier = 2;
            else if (IsDynamoOrHyperionUnit(u))
                priorityTier = 3;
            else
                priorityTier = 5;

            float distAnchor = FastMath.Distance(uPos, anchor);
            float distFactor = 100000f / Mathf.Max(distSelf * 0.65f + distAnchor * 0.35f, 500f);
            if (priorityTier == 5)
            {
                // Gentle within-tier preference for SAMs/ships/AWACS over regular fighters
                if (u is Ship || (u.definition != null && u.definition.roleIdentity.antiAir > 0.25f))
                    distFactor *= 1.35f;
                else if (u is Aircraft && u.definition != null && string.Equals(u.definition.jsonKey, "EW1", StringComparison.OrdinalIgnoreCase))
                    distFactor *= 1.25f;
            }
            score = distFactor;
            return true;
        }

        private void BuildPrioritizedJamTargets(
            Aircraft aircraft,
            AirSupportTicket ticket,
            float maxRange,
            int maxPods,
            List<Unit> outTargets)
        {
            outTargets.Clear();
            FactionHQ hq = aircraft?.NetworkHQ;
            var allUnits = UnitRegistry.allUnits;
            if (hq == null || allUnits == null || maxPods <= 0) return;

            GlobalPosition anchor = ResolveTicketAnchorPosition(ticket);
            HashSet<uint> lockedIds = null;
            if (ticket.TargetMode == TargetMode.Locked && ticket.TargetUnitIds.Count > 0)
            {
                lockedIds = new HashSet<uint>(ticket.TargetUnitIds);
            }

            var candidates = new List<(Unit u, int tier, float score, bool isLocked)>();
            for (int i = 0; i < allUnits.Count; i++)
            {
                Unit u = allUnits[i];
                if (!TryEvaluateJammableTarget(u, aircraft, hq, anchor, maxRange, requireInRangeAndLoS: true, out int tier, out float sc))
                    continue;
                bool isLocked = lockedIds != null && lockedIds.Contains(u.persistentID.Id);
                candidates.Add((u, tier, sc, isLocked));
            }

            if (candidates.Count == 0) return;

            candidates.Sort((a, b) =>
            {
                if (a.isLocked != b.isLocked) return a.isLocked ? -1 : 1;
                if (a.tier != b.tier) return a.tier.CompareTo(b.tier);
                return b.score.CompareTo(a.score);
            });

            int take = Mathf.Min(maxPods, candidates.Count);
            for (int i = 0; i < take; i++)
            {
                Unit u = candidates[i].u;
                EnsureTracked(hq, u);
                outTargets.Add(u);
            }
        }

        private static WeaponStation FindJammerWeaponStation(Aircraft ac)
        {
            if (ac == null || ac.weaponStations == null) return null;
            for (int i = 0; i < ac.weaponStations.Count; i++)
            {
                var ws = ac.weaponStations[i];
                if (ws != null && IsJammerStation(ws) && ws.Weapons != null && ws.Weapons.Count > 0)
                    return ws;
            }
            return null;
        }

        internal void TickContinuousJammingPods(Aircraft aircraft)
        {
            if (aircraft == null || aircraft.disabled || aircraft.radarAlt < 20f) return;
            if (!TryGetTicketForAircraft(aircraft, out var ticket) || ticket.Action != SupportAction.JamEw)
                return;

            var jamStation = FindJammerWeaponStation(aircraft);
            if (jamStation == null || aircraft.weaponManager == null) return;

            var ps = aircraft.GetPowerSupply();
            if (ps != null && ps.GetCharge() <= 0.01f) return;

            float maxRange = GetAircraftJammerMaxRange(aircraft);
            int maxPods = Mathf.Max(1, jamStation.Weapons.Count);
            uint acId = aircraft.persistentID.Id;

            if (!_jamCaches.TryGetValue(acId, out var cache))
            {
                cache = new JamTargetCache { LastRefresh = -100f };
                _jamCaches[acId] = cache;
            }

            float now = Time.unscaledTime;
            bool needRefresh = (now - cache.LastRefresh >= 0.35f);
            if (!needRefresh && cache.Targets.Count > 0)
            {
                GlobalPosition anchor = ResolveTicketAnchorPosition(ticket);
                for (int i = 0; i < cache.Targets.Count; i++)
                {
                    if (!TryEvaluateJammableTarget(cache.Targets[i], aircraft, aircraft.NetworkHQ, anchor, maxRange, requireInRangeAndLoS: true, out _, out _))
                    {
                        needRefresh = true;
                        break;
                    }
                }
            }

            if (needRefresh)
            {
                cache.LastRefresh = now;
                BuildPrioritizedJamTargets(aircraft, ticket, maxRange, maxPods, cache.Targets);
            }

            if (cache.Targets.Count == 0)
                return;

            // Ensure the jammer station is active & its target list matches our prioritized targets
            if (aircraft.weaponManager.currentWeaponStation != jamStation)
            {
                aircraft.weaponManager.SetActiveStation(jamStation.Number);
            }

            var targetList = aircraft.weaponManager.GetTargetList();
            bool listChanged = targetList.Count != cache.Targets.Count;
            if (!listChanged)
            {
                for (int i = 0; i < cache.Targets.Count; i++)
                {
                    if (targetList[i] != cache.Targets[i])
                    {
                        listChanged = true;
                        break;
                    }
                }
            }
            if (listChanged)
            {
                targetList.Clear();
                for (int i = 0; i < cache.Targets.Count; i++)
                    targetList.Add(cache.Targets[i]);
                aircraft.weaponManager.TargetListChanged();
            }

            jamStation.Fire(aircraft, cache.Targets[0]);
        }

        internal bool TryFilterJammingTargets(
            Aircraft aircraft,
            Unit currentTarget,
            WeaponStation weaponStation,
            List<Unit> outTargets,
            out int resultCount)
        {
            resultCount = 0;
            if (!TryGetTicketForAircraft(aircraft, out var ticket))
                return false;
            if (ticket.Action != SupportAction.JamEw)
                return false;
            if (weaponStation == null || weaponStation.WeaponInfo == null || weaponStation.Weapons == null)
                return false;

            int maxPods = Mathf.Max(1, weaponStation.Weapons.Count);
            float maxRange = weaponStation.WeaponInfo.targetRequirements.maxRange;
            if (maxRange <= 100f) maxRange = 25000f;

            BuildPrioritizedJamTargets(aircraft, ticket, maxRange, maxPods, outTargets);
            resultCount = outTargets.Count;
            return true;
        }

        internal bool IsJamEwAircraft(Aircraft aircraft)
        {
            return TryGetTicketForAircraft(aircraft, out var ticket) && ticket.Action == SupportAction.JamEw;
        }

        internal bool TryComputeFlightOrbitOverride(
            Aircraft aircraft,
            Unit currentTarget,
            bool isActivelyJamming,
            out GlobalPosition destination,
            out float targetHeight,
            out bool followTerrain)
        {
            destination = default;
            targetHeight = 2500f;
            followTerrain = false;

            if (!TryGetTicketForAircraft(aircraft, out var ticket))
                return false;

            if (!IsLoiterAction(ticket.Action))
                return false;

            // If the aircraft has an active combat target within engagement posture, let vanilla combat AI fight it
            // EXCEPT for EW/Recon where we keep a safe standoff orbit while jamming/spotting!
            GlobalPosition anchor = ResolveTicketAnchorPosition(ticket);
            int slot = Mathf.Max(0, ticket.AssignedAircraft.IndexOf(aircraft));

            if (ticket.Action == SupportAction.Escort)
            {
                if (currentTarget != null && !currentTarget.disabled)
                {
                    float threatDist = FastMath.Distance(currentTarget.GlobalPosition(), anchor);
                    if (threatDist < 22000f)
                        return false; // Break to engage the threat!
                }

                // Fly loose escort around the escorted unit (e.g., player's aircraft)
                Unit escortee = ResolveEscorteeUnit(ticket);
                if (escortee != null && !escortee.disabled)
                {
                    Vector3 fwd = escortee.transform.forward;
                    Vector3 right = escortee.transform.right;
                    fwd.y = 0f;
                    if (fwd.sqrMagnitude < 0.01f) fwd = Vector3.forward;
                    fwd.Normalize();
                    right.y = 0f;
                    if (right.sqrMagnitude < 0.01f) right = Vector3.right;
                    right.Normalize();

                    float side = (slot % 2 == 0) ? 1f : -1f;
                    int rank = (slot / 2) + 1;
                    float lateral = side * (350f * rank);
                    float trail = -250f * rank;
                    float lookahead = Mathf.Max(escortee.speed * 4.5f, 900f);

                    Vector3 offset = right * lateral + fwd * (trail + lookahead);
                    GlobalPosition basePos = escortee.GlobalPosition();
                    destination = new GlobalPosition(basePos.x + offset.x, basePos.y + 180f + 120f * slot, basePos.z + offset.z);
                    targetHeight = Mathf.Clamp(escortee.radarAlt + 200f + 120f * slot, 350f, 6500f);
                    followTerrain = targetHeight < 500f;
                    return true;
                }
            }

            if (ticket.Action == SupportAction.CapArea)
            {
                if (currentTarget != null && !currentTarget.disabled)
                {
                    float threatDist = FastMath.Distance(currentTarget.GlobalPosition(), anchor);
                    if (threatDist < 32000f)
                        return false; // Intercept bandit inside CAP bubble!
                }

                destination = ComputeOrbitPoint(anchor, radius: 5500f, altMeters: 3600f + 250f * slot, speedRadPerSec: 0.045f, ticket.OrbitAngleOffset + slot * 1.57f);
                targetHeight = 3600f + 250f * slot;
                return true;
            }

            if (ticket.Action == SupportAction.JamEw)
            {
                // Maintain a high standoff altitude (4,400–5,200m, followTerrain=false) so mountains/hills never
                // obscure LoS to enemy radars, and orbit at optimal jamming standoff (~48% of max jammer range)
                // instead of yielding to vanilla UseJammer's low-altitude dip & nearestAirbase retreat.
                float cruiseAlt = 4500f + 250f * slot;
                float jamRange = GetAircraftJammerMaxRange(aircraft);
                float standoffRadius = Mathf.Clamp(jamRange * 0.48f, 12000f, 19500f);
                GlobalPosition acPos = aircraft.GlobalPosition();

                GlobalPosition horizTarget;
                if (currentTarget != null && !currentTarget.disabled)
                {
                    GlobalPosition tgtPos = currentTarget.GlobalPosition();
                    float distToTgt = FastMath.Distance(acPos, tgtPos);
                    if (distToTgt > standoffRadius * 1.15f)
                    {
                        horizTarget = tgtPos;
                    }
                    else
                    {
                        horizTarget = ComputeOrbitPoint(tgtPos, radius: standoffRadius, altMeters: cruiseAlt, speedRadPerSec: 0.025f, ticket.OrbitAngleOffset + slot * 1.57f);
                    }
                }
                else
                {
                    horizTarget = ComputeOrbitPoint(anchor, radius: 14000f, altMeters: cruiseAlt, speedRadPerSec: 0.026f, ticket.OrbitAngleOffset + slot * 1.57f);
                }

                float dx = horizTarget.x - acPos.x;
                float dz = horizTarget.z - acPos.z;
                float horizDist = Mathf.Max(1500f, Mathf.Sqrt(dx * dx + dz * dz));
                float climbSlope = Mathf.Lerp(0.28f, 0.55f, (aircraft.speed - 105f) * 0.008f);
                float desiredY = acPos.y < cruiseAlt
                    ? Mathf.Min(cruiseAlt, acPos.y + horizDist * climbSlope)
                    : cruiseAlt;

                destination = new GlobalPosition(horizTarget.x, desiredY, horizTarget.z);
                targetHeight = desiredY;
                followTerrain = false;
                return true;
            }

            if (ticket.Action == SupportAction.LaserDefense)
            {
                // Always operate at high altitude (5,500–6,250m, followTerrain=false) for panoramic anti-projectile coverage.
                float cruiseAlt = 5500f + 250f * slot;
                GlobalPosition acPos = aircraft.GlobalPosition();
                bool isClimbing = acPos.y < 4200f;
                bool isHeavy = IsHeavyAircraft(aircraft);

                // Pick horizontal destination first (umbrella orbit or agile threat-alignment)
                GlobalPosition horizTarget;
                if (!isClimbing && !isHeavy && !HasLaserTurret(aircraft) && currentTarget is Missile activeThreat && !activeThreat.disabled)
                {
                    horizTarget = activeThreat.GlobalPosition();
                }
                else
                {
                    Unit escortee = ResolveLaserEscorteeUnit(ticket);
                    GlobalPosition umbrellaCenter = (escortee != null && !escortee.disabled)
                        ? escortee.GlobalPosition()
                        : anchor;
                    float orbitRadius;
                    float orbitSpeed;
                    if (isHeavy)
                    {
                        orbitRadius = isClimbing ? 5500f : 4800f;
                        orbitSpeed = isClimbing ? 0.016f : 0.022f;
                    }
                    else
                    {
                        orbitRadius = isClimbing ? 4200f : ((escortee is Aircraft) ? 2400f : 2800f);
                        orbitSpeed = isClimbing ? 0.026f : 0.042f;
                    }
                    horizTarget = ComputeOrbitPoint(umbrellaCenter, radius: orbitRadius, altMeters: cruiseAlt, speedRadPerSec: orbitSpeed, ticket.OrbitAngleOffset + slot * 1.57f);
                }

                // AutopilotPlane (followTerrain=false) pitches strictly toward destination.y via atan2(dy, horizDist).
                // Scale destination.y with horizontal distance and airspeed so heavy platforms (e.g. C-75 Mercator)
                // maintain a steady 6–13° best-rate climb without bleeding speed into stall-recovery dips.
                float dx = horizTarget.x - acPos.x;
                float dz = horizTarget.z - acPos.z;
                float horizDist = Mathf.Max(1500f, Mathf.Sqrt(dx * dx + dz * dz));
                float climbSlope = isHeavy
                    ? Mathf.Lerp(0.08f, 0.22f, (aircraft.speed - 115f) * 0.015f)
                    : Mathf.Lerp(0.32f, 0.60f, (aircraft.speed - 105f) * 0.008f);
                float desiredY = acPos.y < cruiseAlt
                    ? Mathf.Min(cruiseAlt, acPos.y + horizDist * climbSlope)
                    : cruiseAlt;

                destination = new GlobalPosition(horizTarget.x, desiredY, horizTarget.z);
                targetHeight = desiredY;
                followTerrain = false;
                return true;
            }

            if (ticket.Action == SupportAction.Recon)
            {
                destination = ComputeOrbitPoint(anchor, radius: 11000f, altMeters: 5800f + 200f * slot, speedRadPerSec: 0.028f, ticket.OrbitAngleOffset + slot * 1.57f);
                targetHeight = 5800f + 200f * slot;
                followTerrain = false;
                return true;
            }

            return false;
        }

        internal bool TryOverrideTransportMission(
            Aircraft aircraft,
            out GlobalPosition transportPosition,
            out LogisticsCargoType cargoType,
            out bool isNavalTarget)
        {
            transportPosition = default;
            cargoType = LogisticsCargoType.Auto;
            isNavalTarget = false;

            if (!TryGetTicketForAircraft(aircraft, out var ticket))
                return false;

            if (ticket.Action != SupportAction.LogisticsDeliver)
                return false;

            transportPosition = ResolveTicketAnchorPosition(ticket);
            cargoType = ticket.CargoType;

            if (ticket.TargetMode == TargetMode.Locked && ticket.TargetUnitIds.Count > 0 &&
                TryGetUnitById(ticket.TargetUnitIds[0], out Unit tgt) && tgt is Ship)
            {
                isNavalTarget = true;
            }
            return true;
        }

        // ====================================================================
        // TARGET RESOLUTION & SCORING HELPERS
        // ====================================================================

        private List<Unit> ResolveExplicitTargets(AirSupportTicket ticket)
        {
            var result = new List<Unit>();
            if (ticket.TargetMode == TargetMode.Locked)
            {
                for (int i = 0; i < ticket.TargetUnitIds.Count; i++)
                {
                    if (TryGetUnitById(ticket.TargetUnitIds[i], out Unit u) && u != null && !u.disabled)
                    {
                        result.Add(u);
                    }
                }
            }
            else if (ticket.TargetMode == TargetMode.EnemyAirbase)
            {
                Airbase ab = FindAirbaseByName(ticket.TargetAirbaseName);
                if (ab != null && ab.CurrentHQ != ticket.HQ)
                {
                    var buildings = GetAirbaseUnits(ab);
                    for (int i = 0; i < buildings.Count; i++)
                    {
                        if (buildings[i] != null && !buildings[i].disabled)
                        {
                            result.Add(buildings[i]);
                        }
                    }

                    // Also include enemy vehicles/SAMs defending that airbase within 2.5km
                    GlobalPosition abPos = GetAirbasePosition(ab);
                    if (ticket.HQ != null && ticket.HQ.trackingDatabase != null)
                    {
                        foreach (var kvp in ticket.HQ.trackingDatabase)
                        {
                            if (kvp.Value == null || !kvp.Value.TryGetUnit(out Unit u)) continue;
                            if (u == null || u.disabled || u.NetworkHQ == ticket.HQ || u is Aircraft) continue;
                            if (FastMath.InRange(u.GlobalPosition(), abPos, 2500f) && !result.Contains(u))
                            {
                                result.Add(u);
                            }
                        }
                    }
                }
            }
            return result;
        }

        private List<Unit> CollectAutoTargets(FactionHQ hq, Aircraft searcher, AirSupportTicket ticket, GlobalPosition anchor)
        {
            var list = new List<(Unit unit, float score)>();
            if (hq == null || hq.trackingDatabase == null)
                return new List<Unit>();

            foreach (var kvp in hq.trackingDatabase)
            {
                TrackingInfo ti = kvp.Value;
                if (ti == null || !ti.TryGetUnit(out Unit u)) continue;
                if (u == null || u.disabled || u.NetworkHQ == null || u.NetworkHQ == hq)
                    continue;

                float distAnchor = FastMath.Distance(u.GlobalPosition(), anchor);
                float distSelf = FastMath.Distance(u.GlobalPosition(), searcher.GlobalPosition());

                switch (ticket.Action)
                {
                    case SupportAction.Escort:
                    {
                        if (!(u is Aircraft enemyAc)) continue;
                        if (distAnchor > 26000f) continue;
                        float score = 100000f / Mathf.Max(distAnchor, 500f);
                        // Huge bonus if enemy aircraft is closing on the escortee
                        Vector3 toAnchor = (anchor - enemyAc.GlobalPosition());
                        if (enemyAc.rb != null && Vector3.Dot(enemyAc.rb.linearVelocity, toAnchor) > 0f)
                            score *= 2.2f;
                        list.Add((u, score));
                        break;
                    }
                    case SupportAction.CapArea:
                    {
                        if (!(u is Aircraft)) continue;
                        if (distAnchor > 35000f) continue;
                        float score = 100000f / Mathf.Max(distAnchor, 500f);
                        list.Add((u, score));
                        break;
                    }
                    case SupportAction.Intercept:
                    {
                        if (!(u is Aircraft)) continue;
                        float valueBonus = u.definition != null ? Mathf.Max(1f, u.definition.value * 0.05f) : 1f;
                        float score = (100000f * valueBonus) / Mathf.Max(distAnchor * 0.6f + distSelf * 0.4f, 500f);
                        list.Add((u, score));
                        break;
                    }
                    case SupportAction.Sead:
                    {
                        if (u is Aircraft) continue;
                        if (!IsRadarOrAirDefenseUnit(u)) continue;
                        if (ticket.TargetMode == TargetMode.SelfOrPosition && distAnchor > 35000f) continue;
                        float radarBonus = u.definition != null && u.definition.roleIdentity.antiAir > 0.3f ? 2.0f : 1.0f;
                        float score = (100000f * radarBonus) / Mathf.Max(distAnchor, 800f);
                        list.Add((u, score));
                        break;
                    }
                    case SupportAction.JamEw:
                    {
                        if (u is Missile) continue; // Don't chase transient missiles for orbit navigation; pods jam active ARH missiles in range at Tier 4
                        if (ticket.TargetMode != TargetMode.Auto && distAnchor > 55000f) continue;
                        if (!TryEvaluateJammableTarget(u, searcher, hq, anchor, 999999f, requireInRangeAndLoS: false, out int tier, out float subScore))
                            continue;
                        // Strict tier ordering:
                        //   Tier 1: Radar truck / radar building (tower)
                        //   Tier 2: Boltstrike
                        //   Tier 3: Dynamo / Hyperion
                        //   Tier 4: ARH missiles
                        //   Tier 5: Others (armed & capable of firing)
                        float tierBase = (6 - tier) * 100000f;
                        list.Add((u, tierBase + Mathf.Min(subScore, 90000f)));
                        break;
                    }
                    case SupportAction.Recon:
                    {
                        // Spot anything near anchor, prefer high value ground/ship
                        if (u is Aircraft) continue;
                        if (distAnchor > 30000f) continue;
                        list.Add((u, 50000f / Mathf.Max(distAnchor, 1000f)));
                        break;
                    }
                    case SupportAction.Strike:
                    {
                        if (u is Aircraft) continue;
                        if (ticket.Role == SupportRole.AntiShip && !(u is Ship)) continue;
                        if (ticket.TargetMode == TargetMode.SelfOrPosition && distAnchor > 25000f) continue;
                        float val = u.definition != null ? Mathf.Max(5f, u.definition.value) : 10f;
                        float score = (val * 500f) / Mathf.Max(distAnchor * 0.7f + distSelf * 0.3f, 800f);
                        list.Add((u, score));
                        break;
                    }
                }
            }

            list.Sort((a, b) => b.score.CompareTo(a.score));
            return list.Take(8).Select(x => x.unit).ToList();
        }

        private bool TryPickBestTargetAndWeapon(
            Aircraft aircraft,
            FactionHQ hq,
            List<Unit> candidates,
            List<WeaponStation> stationList,
            SupportAction action,
            WeaponPreference weaponPref,
            int slotOffset,
            bool ignoreSaturation,
            out Unit bestTarget,
            out WeaponStation bestWeapon,
            out float bestOpportunity)
        {
            bestTarget = null;
            bestWeapon = null;
            bestOpportunity = float.MinValue;

            if (candidates == null || candidates.Count == 0 || stationList == null || stationList.Count == 0)
                return false;

            // Check if any non-empty station matches the player's explicit weapon preference
            bool hasPreferredAmmo = false;
            if (weaponPref != WeaponPreference.Auto)
            {
                for (int s = 0; s < stationList.Count; s++)
                {
                    var st = stationList[s];
                    if (st != null && !st.Cargo && st.Ammo > 0 && MatchesWeaponPreference(st, weaponPref))
                    {
                        hasPreferredAmmo = true;
                        break;
                    }
                }
            }

            int count = candidates.Count;
            int start = count > 1 ? (slotOffset % count) : 0;

            for (int n = 0; n < count; n++)
            {
                Unit tgt = candidates[(start + n) % count];
                if (tgt == null || tgt.disabled) continue;

                TrackingInfo tracking = EnsureTracked(hq, tgt);
                if (tracking == null) continue;

                for (int s = 0; s < stationList.Count; s++)
                {
                    WeaponStation st = stationList[s];
                    if (st == null || st.Cargo || st.WeaponInfo == null) continue;
                    bool isJamSt = IsJammerStation(st);
                    if (!isJamSt && st.Ammo <= 0) continue;

                    // Action-weapon affinity guard
                    if (action == SupportAction.JamEw && !isJamSt)
                        continue;

                    bool matchesPref = weaponPref != WeaponPreference.Auto && MatchesWeaponPreference(st, weaponPref);

                    float opp;
                    if (action == SupportAction.JamEw && isJamSt)
                    {
                        // Preserve our exact 5-tier jamming priority order (candidates are pre-sorted by tier & score)
                        // rather than letting CombatAI.AnalyzeTarget promote Boltstrike/Fighters above Radar Stations!
                        opp = 10f - 0.5f * n;
                    }
                    else
                    {
                        var analysis = CombatAI.AnalyzeTarget(st, aircraft, tracking, out bool waiting, 1000f, -1f, 100f);
                        opp = analysis.opportunity;

                        if (opp <= 0f && !(waiting && ignoreSaturation))
                        {
                            // If SEAD / explicit strike with valid weapon role, still allow approaching target even if AnalyzeTarget was conservative due to saturation
                            if (!ignoreSaturation) continue;
                            if (tgt is Aircraft && st.WeaponInfo.effectiveness.antiAir <= 0.05f) continue;
                            if (!(tgt is Aircraft) && st.WeaponInfo.effectiveness.antiSurface <= 0.05f && st.WeaponInfo.effectiveness.antiRadar <= 0.05f && !isJamSt)
                                continue;
                            opp = 0.25f;
                        }
                    }

                    // Strongly prefer the player's requested weapon station while it has ammo
                    if (hasPreferredAmmo)
                    {
                        opp *= matchesPref ? 4.0f : 0.25f;
                    }

                    // Bonus for anti-radar missiles on SEAD missions
                    if (action == SupportAction.Sead && st.WeaponInfo.effectiveness.antiRadar > 0.2f)
                    {
                        opp *= 2.5f;
                    }

                    // Slight preference for earlier target in the priority list
                    opp *= (1f - 0.05f * n);

                    if (opp > bestOpportunity)
                    {
                        bestOpportunity = opp;
                        bestTarget = tgt;
                        bestWeapon = st;
                    }
                }

                // If explicit single-target priority and we already found a strong weapon match on index 0, take it
                if (n == 0 && bestTarget != null && bestOpportunity > 0.2f)
                    break;
            }

            return bestTarget != null && bestWeapon != null;
        }

        // ====================================================================
        // SOURCING: DIVERT EXISTING AI OR SCRAMBLE NEW SORTIE
        // ====================================================================

        private bool HasDedicatedBomberAvailable(FactionHQ hq, WeaponPreference weaponPref, GlobalPosition anchor)
        {
            if (hq == null) return false;
            string[] dedicated = { "Darkreach", "FastBomber1" };
            var bases = GetFriendlyAirbasesSortedByDistance(hq, anchor);
            if (bases.Count == 0) return false;

            for (int i = 0; i < dedicated.Length; i++)
            {
                var def = FindAircraftDefinition(dedicated[i]);
                if (def == null || !IsAircraftAllowedByHQ(hq, def)) continue;
                if (weaponPref != WeaponPreference.Auto && !AircraftSupportsWeapon(hq, def, weaponPref)) continue;

                for (int b = 0; b < bases.Count; b++)
                {
                    var ab = bases[b];
                    if (ab == null || ab.disabled || ab.UnitDestroyed()) continue;
                    try
                    {
                        if (ab.CanSpawnAircraft(def))
                            return true;
                    }
                    catch { }
                }
            }
            return false;
        }

        private List<Aircraft> FindDivertableAircraft(
            FactionHQ hq,
            SupportRole role,
            SupportAction action,
            string specificKey,
            LogisticsCargoType cargo,
            WeaponPreference weaponPref,
            SourceMode sourceMode,
            GlobalPosition anchor,
            int maxCount)
        {
            var scored = new List<(Aircraft ac, float score)>();
            if (UnitRegistry.allAircraft == null) return new List<Aircraft>();

            string[] roleKeys = !string.IsNullOrEmpty(specificKey)
                ? new[] { specificKey }
                : AirSupportCatalog.GetCandidateAircraftKeys(role, cargo);

            // Prevent non-bomber multirole/CAS airframes (e.g. Ifrit) from hijacking a Bomber request
            // whenever a dedicated bomber (Darkreach / AB-4) can be scrambled for the faction
            // (unless the player explicitly selected a specific aircraft on the slider).
            bool requireDedicatedBomber = string.IsNullOrEmpty(specificKey)
                && role == SupportRole.Bomber
                && sourceMode != SourceMode.DivertOnly
                && HasDedicatedBomberAvailable(hq, weaponPref, anchor);

            foreach (var ac in UnitRegistry.allAircraft)
            {
                if (ac == null || ac.disabled || !ac.IsServer || ac.Player != null || ac.NetworkHQ != hq)
                    continue;

                // Skip already assigned to any active ticket
                if (_aircraftToTicket.ContainsKey(ac.persistentID.Id))
                    continue;

                // Must be airborne (or taxiing out, not parked/landing)
                if (ac.radarAlt < 15f && ac.speed < 35f)
                    continue;

                if (ac.GetFuelLevel() < 0.22f)
                    continue;

                string pilotState = (ac.pilots != null && ac.pilots.Length > 0 && ac.pilots[0] != null)
                    ? ac.pilots[0].GetCurrentState()
                    : "";
                if (!string.IsNullOrEmpty(pilotState) &&
                    (pilotState.IndexOf("Landing", StringComparison.OrdinalIgnoreCase) >= 0 ||
                     pilotState.IndexOf("Parked", StringComparison.OrdinalIgnoreCase) >= 0))
                    continue;

                string acKey = ac.definition?.jsonKey ?? "";
                if (requireDedicatedBomber && !AirSupportCatalog.IsDedicatedBomberKey(acKey))
                    continue;

                int keyRank;
                if (action == SupportAction.LaserDefense && string.IsNullOrEmpty(specificKey))
                {
                    if (!HasLaserStation(ac)) continue;
                    keyRank = 0;
                }
                else
                {
                    keyRank = Array.FindIndex(roleKeys, k => string.Equals(k, acKey, StringComparison.OrdinalIgnoreCase));
                    if (keyRank < 0)
                        continue;
                }

                if (action == SupportAction.LogisticsDeliver)
                {
                    if (!HasCargoRemaining(ac)) continue;
                }
                else if (action != SupportAction.Recon)
                {
                    if (!HasMatchingOrdnanceForDivert(ac, role, action, weaponPref)) continue;
                }

                float dist = FastMath.Distance(ac.GlobalPosition(), anchor);
                float rankBonus = (roleKeys.Length - keyRank) * 2000f;
                float score = rankBonus - dist;
                scored.Add((ac, score));
            }

            scored.Sort((a, b) => b.score.CompareTo(a.score));
            return scored.Take(maxCount).Select(x => x.ac).ToList();
        }

        internal bool TryPreviewRequest(
            FactionHQ hq,
            SupportRole role,
            SupportAction action,
            SourceMode sourceMode,
            LogisticsCargoType cargo,
            WeaponPreference weaponPref,
            string specificKey,
            int flightSize,
            GlobalPosition anchor,
            out string previewSummary,
            out float estimatedCost,
            out bool canDispatch)
        {
            previewSummary = "";
            estimatedCost = 0f;
            canDispatch = false;

            if (hq == null)
            {
                previewSummary = "No faction HQ";
                return false;
            }

            if (action == SupportAction.LogisticsDeliver)
                weaponPref = WeaponPreference.Auto;

            int divertCount = 0;
            string divertSummary = null;
            float divertDist = float.MaxValue;

            if (sourceMode != SourceMode.ScrambleOnly && UnitRegistry.allAircraft != null)
            {
                var candidates = FindDivertableAircraft(hq, role, action, specificKey, cargo, weaponPref, sourceMode, anchor, flightSize);
                divertCount = candidates.Count;
                if (divertCount > 0)
                {
                    divertSummary = SummarizeAircraftList(candidates);
                    divertDist = FastMath.Distance(candidates[0].GlobalPosition(), anchor);
                    for (int i = 0; i < candidates.Count; i++)
                    {
                        float val = candidates[i].definition != null ? candidates[i].definition.value : 30f;
                        estimatedCost += val * _config.DivertCostMultiplier.Value;
                    }
                }
            }

            string weaponTag = weaponPref != WeaponPreference.Auto ? $" [{AirSupportCatalog.GetWeaponLabel(weaponPref)}]" : "";
            int needScramble = sourceMode == SourceMode.DivertOnly ? 0 : Math.Max(0, flightSize - divertCount);
            if (needScramble > 0)
            {
                if (TryFindScramblePlan(hq, role, action, specificKey, cargo, weaponPref, anchor, out AircraftDefinition def, out Airbase ab, out string err))
                {
                    estimatedCost += def.value * needScramble * _config.ScrambleCostMultiplier.Value;
                    float abDist = FastMath.Distance(GetAirbasePosition(ab), anchor);
                    float cruise = def.aircraftParameters != null && def.aircraftParameters.cornerSpeed > 40f
                        ? def.aircraftParameters.cornerSpeed
                        : 140f;
                    float eta = 20f + (abDist / Mathf.Max(cruise, 60f));
                    string label = divertCount > 0
                        ? $"Divert {divertSummary} + Scramble {needScramble}x {def.code}{weaponTag}"
                        : $"Scramble {needScramble}x {def.code}{weaponTag} ({GetAirbaseDisplayName(ab)})";
                    previewSummary = $"{label} • ETA ~{AirSupportCatalog.FormatEta(eta)}";
                    canDispatch = true;
                }
                else if (divertCount > 0)
                {
                    float eta = divertDist / 160f;
                    previewSummary = $"Divert {divertSummary}{weaponTag} • ETA ~{AirSupportCatalog.FormatEta(eta)}";
                    canDispatch = true;
                }
                else
                {
                    previewSummary = err;
                    canDispatch = false;
                }
            }
            else if (divertCount > 0)
            {
                float eta = divertDist / 160f;
                previewSummary = $"Divert {divertSummary}{weaponTag} • ETA ~{AirSupportCatalog.FormatEta(eta)}";
                canDispatch = true;
            }
            else
            {
                previewSummary = weaponPref != WeaponPreference.Auto
                    ? $"No airborne AI with {AirSupportCatalog.GetWeaponLabel(weaponPref)} to divert"
                    : "No idle airborne AI to divert";
                canDispatch = false;
            }

            if (_config.FundingMode.Value == FundingSource.Free)
                estimatedCost = 0f;

            return canDispatch;
        }

        private bool TryFindScramblePlan(
            FactionHQ hq,
            SupportRole role,
            SupportAction action,
            string specificKey,
            LogisticsCargoType cargo,
            WeaponPreference weaponPref,
            GlobalPosition anchor,
            out AircraftDefinition chosenDef,
            out Airbase chosenAirbase,
            out string error)
        {
            chosenDef = null;
            chosenAirbase = null;
            error = "No friendly airbase can launch this role.";

            var candidateDefs = new List<AircraftDefinition>();
            if (!string.IsNullOrEmpty(specificKey))
            {
                var def = FindAircraftDefinition(specificKey);
                if (def == null)
                {
                    error = $"Aircraft '{specificKey}' not found.";
                    return false;
                }
                if (IsAircraftAllowedByHQ(hq, def))
                    candidateDefs.Add(def);
                else
                {
                    error = $"{def.unitName} is restricted or out of supply.";
                    return false;
                }
            }
            else if (role == SupportRole.Specific)
            {
                error = "No aircraft selected.";
                return false;
            }
            else
            {
                if (role == SupportRole.Laser || action == SupportAction.LaserDefense)
                {
                    candidateDefs = GetRoleAircraftSortedByCost(hq, SupportRole.Laser, SupportAction.LaserDefense, cargo);
                }
                else
                {
                    string[] keys = AirSupportCatalog.GetCandidateAircraftKeys(role, cargo);
                    for (int i = 0; i < keys.Length; i++)
                    {
                        var def = FindAircraftDefinition(keys[i]);
                        if (def != null && IsAircraftAllowedByHQ(hq, def))
                        {
                            candidateDefs.Add(def);
                        }
                    }
                }
            }

            if (candidateDefs.Count == 0)
            {
                error = action == SupportAction.LaserDefense
                    ? "No laser-equipped aircraft (Medusa / Mercator / modded laser) available."
                    : $"No unrestricted airframes available for {AirSupportCatalog.GetRoleShortLabel(role)}.";
                return false;
            }

            // For LaserDefense, strictly require an actual laser weapon mount
            if (action == SupportAction.LaserDefense)
            {
                var laserCapable = new List<AircraftDefinition>();
                for (int i = 0; i < candidateDefs.Count; i++)
                {
                    if (AircraftHasLaserWeapon(hq, candidateDefs[i]))
                        laserCapable.Add(candidateDefs[i]);
                }
                if (laserCapable.Count == 0)
                {
                    error = "Selected aircraft has no laser weapon available.";
                    return false;
                }
                candidateDefs = laserCapable;
            }
            // For JamEw, strictly require aircraft that actually have a real offensive JammingPod
            // (in vanilla: EW-25 Medusa and Alkyon AB-4 — NEVER CI-22 Cricket / Hammerhead / Compass!)
            else if (action == SupportAction.JamEw)
            {
                var jamCapable = new List<AircraftDefinition>();
                for (int i = 0; i < candidateDefs.Count; i++)
                {
                    if (AircraftSupportsWeapon(hq, candidateDefs[i], WeaponPreference.Jammer))
                        jamCapable.Add(candidateDefs[i]);
                }
                if (jamCapable.Count == 0)
                {
                    error = "No jammer-capable aircraft (Medusa / Alkyon) available.";
                    return false;
                }
                candidateDefs = jamCapable;
            }
            // When a specific weapon is requested, prioritize candidate airframes that can actually equip it
            else if (weaponPref != WeaponPreference.Auto && candidateDefs.Count > 1)
            {
                var matching = new List<AircraftDefinition>();
                for (int i = 0; i < candidateDefs.Count; i++)
                {
                    if (AircraftSupportsWeapon(hq, candidateDefs[i], weaponPref))
                        matching.Add(candidateDefs[i]);
                }
                if (matching.Count > 0)
                {
                    candidateDefs = matching;
                }
            }

            var friendlyBases = GetFriendlyAirbasesSortedByDistance(hq, anchor);
            if (friendlyBases.Count == 0)
            {
                error = "No active friendly airbases available.";
                return false;
            }

            // Pick best (preferred aircraft, nearest capable airbase)
            for (int d = 0; d < candidateDefs.Count; d++)
            {
                var def = candidateDefs[d];
                for (int b = 0; b < friendlyBases.Count; b++)
                {
                    var ab = friendlyBases[b];
                    if (ab == null || ab.disabled || ab.UnitDestroyed()) continue;
                    try
                    {
                        if (ab.CanSpawnAircraft(def))
                        {
                            chosenDef = def;
                            chosenAirbase = ab;
                            return true;
                        }
                    }
                    catch { }
                }
            }

            if (_config.AllowAirSpawnFallback.Value && friendlyBases.Count > 0)
            {
                chosenDef = candidateDefs[0];
                chosenAirbase = friendlyBases[0];
                return true;
            }

            error = $"No friendly hangar/pad ready for {candidateDefs[0].unitName}.";
            return false;
        }

        private bool TrySpawnSupportAircraft(
            AirSupportTicket ticket,
            Airbase airbase,
            AircraftDefinition def,
            LiveryKey livery,
            Loadout loadout,
            float fuelRatio,
            int slotIndex,
            bool allowFallback = true)
        {
            // Snapshot existing aircraft IDs so delayed hangar sweeps only bind truly new spawns
            if (UnitRegistry.allAircraft != null)
            {
                foreach (var existing in UnitRegistry.allAircraft)
                {
                    if (existing != null) _knownAircraftIdsAtRequest.Add(existing.persistentID.Id);
                }
            }

            var pendingRec = new PendingSpawnRecord
            {
                TicketId = ticket.TicketId,
                Ticket = ticket,
                HQ = ticket.HQ,
                DefinitionKey = def.jsonKey,
                AircraftDisplayName = def.code ?? def.unitName ?? def.jsonKey,
                AirbaseName = GetAirbaseDisplayName(airbase),
                CreatedAt = Time.unscaledTime
            };

            _pendingSpawns.Add(pendingRec);
            ticket.PendingSpawns++;

            try
            {
                Airbase.TrySpawnResult res = airbase.TrySpawnAircraft(
                    player: null,
                    definition: def,
                    livery: livery,
                    loadout: loadout,
                    cargoSupply: null,
                    fuelLevel: fuelRatio);

                AirSupportPlugin.Log?.LogInfo($"[Ticket #{ticket.TicketId}] Airbase.TrySpawnAircraft({def.jsonKey} @ {GetAirbaseDisplayName(airbase)}): Allowed={res.Allowed}, Delayed={res.DelayedSpawn}, Hangar={(res.Hangar != null ? res.Hangar.name : "null")}, CustomLoadout={(loadout != null)}");

                if (res.Allowed)
                {
                    // Immediately sweep UnitRegistry in case aircraft spawned synchronously
                    if (_pendingSpawns.Contains(pendingRec) && UnitRegistry.allAircraft != null)
                    {
                        foreach (var ac in UnitRegistry.allAircraft)
                        {
                            if (ac == null || ac.disabled || ac.Player != null) continue;
                            if (_knownAircraftIdsAtRequest.Contains(ac.persistentID.Id)) continue;
                            if (TryBindPendingSpawn(ac, ac.NetworkHQ ?? ticket.HQ))
                                break;
                        }
                    }
                    return true;
                }
            }
            catch (Exception ex)
            {
                AirSupportPlugin.Log?.LogWarning($"Airbase.TrySpawnAircraft threw for {def.unitName} at {GetAirbaseDisplayName(airbase)}: {ex.Message}");
            }

            // Failed hangar spawn: remove pending record unless AirSpawnFallback is enabled
            _pendingSpawns.Remove(pendingRec);
            ticket.PendingSpawns = Mathf.Max(0, ticket.PendingSpawns - 1);

            if (allowFallback && _config.AllowAirSpawnFallback.Value && NetworkSceneSingleton<Spawner>.i != null)
            {
                try
                {
                    GlobalPosition abPos = GetAirbasePosition(airbase);
                    GlobalPosition anchor = ResolveTicketAnchorPosition(ticket);
                    Vector3 dir = anchor - abPos;
                    dir.y = 0f;
                    if (dir.sqrMagnitude < 1f) dir = Vector3.forward;
                    dir.Normalize();
                    Vector3 right = Vector3.Cross(Vector3.up, dir).normalized;

                    float lateral = (slotIndex % 2 == 0 ? 1f : -1f) * 140f * ((slotIndex / 2) + 1);
                    GlobalPosition spawnPos = new GlobalPosition(abPos.x + right.x * lateral, Mathf.Max(abPos.y + 450f, 500f) + slotIndex * 40f, abPos.z + right.z * lateral);
                    float spd = def.aircraftParameters != null && def.aircraftParameters.cornerSpeed > 40f ? def.aircraftParameters.cornerSpeed : 150f;

                    Aircraft ac = NetworkSceneSingleton<Spawner>.i.SpawnAircraft(
                        null,
                        def.unitPrefab,
                        loadout,
                        fuelRatio,
                        livery,
                        spawnPos,
                        Quaternion.LookRotation(dir, Vector3.up),
                        dir * spd,
                        spawningHangar: null,
                        HQ: ticket.HQ,
                        uniqueName: null,
                        skill: 1f,
                        bravery: 0.7f);

                    if (ac != null)
                    {
                        if (loadout == null && ac.weaponManager != null)
                        {
                            ac.Networkloadout = ac.weaponManager.SelectAIAircraftWeapons(airbase);
                        }
                        AttachAircraftToTicket(ticket, ac);
                        return true;
                    }
                }
                catch (Exception ex)
                {
                    AirSupportPlugin.Log?.LogError($"AirSpawnFallback failed for {def.unitName}: {ex.Message}");
                }
            }

            return false;
        }

        // ====================================================================
        // ROLE-APPROPRIATE LOADOUT BUILDER & WEAPON CLASSIFICATION
        // ====================================================================

        internal List<AircraftDefinition> GetRoleAircraftSortedByCost(
            FactionHQ hq,
            SupportRole role,
            SupportAction action,
            LogisticsCargoType cargo)
        {
            var list = new List<AircraftDefinition>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            if (role == SupportRole.Specific)
            {
                if (Encyclopedia.i?.aircraft != null)
                {
                    for (int i = 0; i < Encyclopedia.i.aircraft.Count; i++)
                    {
                        var def = Encyclopedia.i.aircraft[i];
                        if (def == null || string.IsNullOrEmpty(def.jsonKey)) continue;
                        if (string.Equals(def.jsonKey, "UFO", StringComparison.OrdinalIgnoreCase)) continue;
                        if (!IsAircraftAllowedByHQ(hq, def, _config.RespectRestrictedAircraft.Value, false)) continue;
                        if (seen.Add(def.jsonKey)) list.Add(def);
                    }
                }
            }
            else if (role == SupportRole.Laser || action == SupportAction.LaserDefense)
            {
                // Dynamically discover ALL aircraft with laser weaponry (EW-25 Medusa, C-75 Mercator, and any modded laser aircraft!)
                if (Encyclopedia.i?.aircraft != null)
                {
                    for (int i = 0; i < Encyclopedia.i.aircraft.Count; i++)
                    {
                        var def = Encyclopedia.i.aircraft[i];
                        if (def == null || string.IsNullOrEmpty(def.jsonKey)) continue;
                        if (string.Equals(def.jsonKey, "UFO", StringComparison.OrdinalIgnoreCase)) continue;
                        if (!IsAircraftAllowedByHQ(hq, def, _config.RespectRestrictedAircraft.Value, false)) continue;
                        if (AircraftHasLaserWeapon(hq, def) && seen.Add(def.jsonKey))
                            list.Add(def);
                    }
                }
            }
            else
            {
                string[] keys = AirSupportCatalog.GetCandidateAircraftKeys(role, cargo);
                for (int i = 0; i < keys.Length; i++)
                {
                    var def = FindAircraftDefinition(keys[i]);
                    if (def == null || string.IsNullOrEmpty(def.jsonKey)) continue;
                    if (!IsAircraftAllowedByHQ(hq, def, _config.RespectRestrictedAircraft.Value, false)) continue;
                    if (action == SupportAction.JamEw && !AircraftSupportsWeapon(hq, def, WeaponPreference.Jammer)) continue;
                    if (seen.Add(def.jsonKey)) list.Add(def);
                }

                // Also include any modded Blueprinter aircraft carrying a real JammingPod when JamEw is active
                if (action == SupportAction.JamEw && Encyclopedia.i?.aircraft != null)
                {
                    for (int i = 0; i < Encyclopedia.i.aircraft.Count; i++)
                    {
                        var def = Encyclopedia.i.aircraft[i];
                        if (def == null || string.IsNullOrEmpty(def.jsonKey) || seen.Contains(def.jsonKey)) continue;
                        if (string.Equals(def.jsonKey, "UFO", StringComparison.OrdinalIgnoreCase)) continue;
                        if (!IsAircraftAllowedByHQ(hq, def, _config.RespectRestrictedAircraft.Value, false)) continue;
                        if (AircraftSupportsWeapon(hq, def, WeaponPreference.Jammer) && seen.Add(def.jsonKey))
                            list.Add(def);
                    }
                }
            }

            list.Sort((a, b) =>
            {
                int cmp = a.value.CompareTo(b.value);
                if (cmp != 0) return cmp;
                return string.Compare(a.unitName, b.unitName, StringComparison.OrdinalIgnoreCase);
            });
            return list;
        }

        internal List<WeaponPreference> GetAvailableWeapons(
            FactionHQ hq,
            SupportRole role,
            SupportAction action,
            string specificKey,
            LogisticsCargoType cargo)
        {
            var result = new List<WeaponPreference> { WeaponPreference.Auto };
            if (action == SupportAction.LogisticsDeliver)
                return result;

            var candidateDefs = new List<AircraftDefinition>();
            if (!string.IsNullOrEmpty(specificKey))
            {
                var def = FindAircraftDefinition(specificKey);
                if (def != null && IsAircraftAllowedByHQ(hq, def))
                    candidateDefs.Add(def);
            }
            else if (role != SupportRole.Specific)
            {
                string[] keys = AirSupportCatalog.GetCandidateAircraftKeys(role, cargo);
                for (int i = 0; i < keys.Length; i++)
                {
                    var def = FindAircraftDefinition(keys[i]);
                    if (def != null && IsAircraftAllowedByHQ(hq, def))
                        candidateDefs.Add(def);
                }
                if (role == SupportRole.Bomber)
                {
                    var dedicated = candidateDefs.Where(d => AirSupportCatalog.IsDedicatedBomberKey(d.jsonKey)).ToList();
                    if (dedicated.Count > 0)
                        candidateDefs = dedicated;
                }
                else if (action == SupportAction.JamEw)
                {
                    var jamCapable = candidateDefs.Where(d => AircraftSupportsWeapon(hq, d, WeaponPreference.Jammer)).ToList();
                    if (jamCapable.Count > 0)
                        candidateDefs = jamCapable;
                }
            }

            WeaponPreference[] candidates = AirSupportCatalog.GetCandidateWeaponsForRoleAction(role, action);
            for (int i = 0; i < candidates.Length; i++)
            {
                WeaponPreference pref = candidates[i];
                if (pref == WeaponPreference.Auto) continue;

                bool supported = false;
                for (int d = 0; d < candidateDefs.Count; d++)
                {
                    if (AircraftSupportsWeapon(hq, candidateDefs[d], pref))
                    {
                        supported = true;
                        break;
                    }
                }
                if (supported && !result.Contains(pref))
                {
                    result.Add(pref);
                }
            }

            return result;
        }

        private static bool IsMountRestrictedByHQ(FactionHQ hq, WeaponMount m)
        {
            if (hq == null || hq.restrictedWeapons == null || m == null) return false;
            if (!string.IsNullOrEmpty(m.jsonKey) && hq.restrictedWeapons.Contains(m.jsonKey)) return true;
            if (!string.IsNullOrEmpty(m.name) && hq.restrictedWeapons.Contains(m.name)) return true;
            return false;
        }

        private static WeaponManager GetPrefabWeaponManager(AircraftDefinition def)
        {
            if (def == null || def.unitPrefab == null) return null;
            var acComp = def.unitPrefab.GetComponent<Aircraft>();
            if (acComp != null && acComp.weaponManager != null)
                return acComp.weaponManager;
            return def.unitPrefab.GetComponentInChildren<WeaponManager>(true);
        }

        private static bool IsLaserMount(WeaponMount m)
        {
            if (m == null || m.Cargo || m.Troops || m.countermeasure) return false;
            if (m.info != null && m.info.jammer) return false;
            // Authoritative check: real laser weapons (vanilla or modded) contain a Nuclear Option `Laser` component!
            if (m.prefab != null)
            {
                try
                {
                    if (m.prefab.GetComponentInChildren<Laser>(true) != null)
                        return true;
                }
                catch { }
            }
            if (m.info != null && m.info.weaponPrefab != null)
            {
                try
                {
                    if (m.info.weaponPrefab.GetComponentInChildren<Laser>(true) != null)
                        return true;
                }
                catch { }
            }
            return false;
        }

        private static bool IsCapacitorMount(WeaponMount m)
        {
            if (m == null) return false;
            string s = (m.jsonKey ?? "") + " " + (m.mountName ?? "");
            return s.IndexOf("Capacitor", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("Power Module", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("PowerModule", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static bool IsLaserStation(WeaponStation st)
        {
            if (st == null || st.Cargo) return false;
            if (st.Weapons != null)
            {
                for (int i = 0; i < st.Weapons.Count; i++)
                {
                    if (st.Weapons[i] is Laser) return true;
                }
            }
            if (st.WeaponInfo != null && !st.WeaponInfo.jammer && st.WeaponInfo.weaponPrefab != null)
            {
                try
                {
                    if (st.WeaponInfo.weaponPrefab.GetComponentInChildren<Laser>(true) != null)
                        return true;
                }
                catch { }
            }
            return false;
        }

        private static bool HasLaserStation(Aircraft ac)
        {
            if (ac == null || ac.weaponStations == null) return false;
            for (int i = 0; i < ac.weaponStations.Count; i++)
            {
                if (IsLaserStation(ac.weaponStations[i])) return true;
            }
            return false;
        }

        internal static bool AircraftHasLaserWeapon(FactionHQ hq, AircraftDefinition def)
        {
            if (def == null || def.unitPrefab == null) return false;
            WeaponManager prefabWm = GetPrefabWeaponManager(def);
            if (prefabWm != null && prefabWm.hardpointSets != null)
            {
                for (int i = 0; i < prefabWm.hardpointSets.Length; i++)
                {
                    var hs = prefabWm.hardpointSets[i];
                    if (hs?.weaponOptions == null) continue;
                    for (int j = 0; j < hs.weaponOptions.Count; j++)
                    {
                        var m = hs.weaponOptions[j];
                        if (m == null || IsMountRestrictedByHQ(hq, m)) continue;
                        if (IsLaserMount(m)) return true;
                    }
                }
            }

            StandardLoadout[] standards = def.aircraftParameters?.StandardLoadouts;
            if (standards != null)
            {
                for (int i = 0; i < standards.Length; i++)
                {
                    var sl = standards[i];
                    if (sl == null || sl.disabled || sl.loadout?.mounts == null) continue;
                    if (prefabWm != null && !sl.loadout.AllowedByHQ(prefabWm, hq)) continue;
                    for (int mIdx = 0; mIdx < sl.loadout.mounts.Count; mIdx++)
                    {
                        var m = sl.loadout.mounts[mIdx].WeaponMount;
                        if (m != null && IsLaserMount(m)) return true;
                    }
                }
            }
            return false;
        }

        private static bool AircraftSupportsWeapon(FactionHQ hq, AircraftDefinition def, WeaponPreference pref)
        {
            if (pref == WeaponPreference.Auto) return true;
            if (def == null || def.unitPrefab == null) return false;

            WeaponManager prefabWm = GetPrefabWeaponManager(def);
            if (prefabWm != null && prefabWm.hardpointSets != null)
            {
                for (int i = 0; i < prefabWm.hardpointSets.Length; i++)
                {
                    var hs = prefabWm.hardpointSets[i];
                    if (hs?.weaponOptions == null) continue;
                    for (int j = 0; j < hs.weaponOptions.Count; j++)
                    {
                        var m = hs.weaponOptions[j];
                        if (m == null) continue;
                        if (IsMountRestrictedByHQ(hq, m)) continue;
                        if (MatchesWeaponPreference(m, pref))
                            return true;
                    }
                }
            }

            StandardLoadout[] standards = def.aircraftParameters?.StandardLoadouts;
            if (standards != null)
            {
                for (int i = 0; i < standards.Length; i++)
                {
                    var sl = standards[i];
                    if (sl == null || sl.disabled || sl.loadout?.mounts == null) continue;
                    if (prefabWm != null && !sl.loadout.AllowedByHQ(prefabWm, hq)) continue;
                    for (int mIdx = 0; mIdx < sl.loadout.mounts.Count; mIdx++)
                    {
                        var m = sl.loadout.mounts[mIdx].WeaponMount;
                        if (m != null && MatchesWeaponPreference(m, pref))
                            return true;
                    }
                }
            }

            return false;
        }

        private static bool IsNuclearMountOrInfo(string key, string name, WeaponInfo info)
        {
            if (info != null && info.nuclear) return true;
            string s = (key ?? "") + " " + (name ?? "");
            return s.IndexOf("nuclear", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("nuke", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("20kt", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("250kt", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("1.5kt", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("ALND", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("TuskoN", StringComparison.OrdinalIgnoreCase) >= 0
                || s.IndexOf("Genie", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static bool MatchesWeaponPreferenceCore(string key, string name, WeaponInfo info, bool isRadarMount, bool isGunAmmo, bool isCountermeasure, WeaponPreference pref)
        {
            if (pref == WeaponPreference.Auto) return true;
            string k = key ?? "";
            string n = name ?? "";
            string combined = k + " " + n;
            bool isNuclear = IsNuclearMountOrInfo(k, n, info);

            if (pref == WeaponPreference.Nuclear)
                return isNuclear;

            // Never match nuclear weapons to conventional weapon preferences
            if (isNuclear)
                return false;

            bool isCruise = combined.IndexOf("Cruise", StringComparison.OrdinalIgnoreCase) >= 0
                         || combined.IndexOf("ALM-C", StringComparison.OrdinalIgnoreCase) >= 0;
            bool isBallistic = combined.IndexOf("Ballistic", StringComparison.OrdinalIgnoreCase) >= 0
                            || combined.IndexOf("Piledriver", StringComparison.OrdinalIgnoreCase) >= 0
                            || combined.IndexOf("Hypersonic", StringComparison.OrdinalIgnoreCase) >= 0;
            bool isBunker = combined.IndexOf("penetrator", StringComparison.OrdinalIgnoreCase) >= 0
                         || combined.IndexOf("Auger", StringComparison.OrdinalIgnoreCase) >= 0
                         || combined.IndexOf("GPO-2P", StringComparison.OrdinalIgnoreCase) >= 0
                         || combined.IndexOf("demolition", StringComparison.OrdinalIgnoreCase) >= 0;
            bool isCluster = combined.IndexOf("cluster", StringComparison.OrdinalIgnoreCase) >= 0
                          || combined.IndexOf("bomblet", StringComparison.OrdinalIgnoreCase) >= 0
                          || combined.IndexOf("Submunition", StringComparison.OrdinalIgnoreCase) >= 0;
            bool isGlide = (info != null && info.glideBomb)
                        || combined.IndexOf("glide", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("PAB-80LR", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("PAB-250LR", StringComparison.OrdinalIgnoreCase) >= 0;
            bool isAntiShip = combined.IndexOf("AShM", StringComparison.OrdinalIgnoreCase) >= 0
                           || combined.IndexOf("AGM-99", StringComparison.OrdinalIgnoreCase) >= 0
                           || combined.IndexOf("Tusko", StringComparison.OrdinalIgnoreCase) >= 0;
            bool isArad = combined.IndexOf("ARAD", StringComparison.OrdinalIgnoreCase) >= 0
                       || combined.IndexOf("ARM1", StringComparison.OrdinalIgnoreCase) >= 0
                       || combined.IndexOf("ARM2", StringComparison.OrdinalIgnoreCase) >= 0
                       || combined.IndexOf("_ARM", StringComparison.OrdinalIgnoreCase) >= 0
                       || combined.IndexOf("HARM", StringComparison.OrdinalIgnoreCase) >= 0
                       || (info != null && info.effectiveness.antiRadar >= 0.5f && info.effectiveness.antiRadar >= info.effectiveness.antiSurface);
            // ONLY true offensive jamming pods (JammingPod1 / WeaponInfo.jammer == true),
            // explicitly excluding defensive ECMPod1 countermeasures and Radome1 AWACS radar!
            bool isJammer = !isCountermeasure && !isRadarMount && (
                            (info != null && info.jammer)
                         || combined.IndexOf("JammingPod", StringComparison.OrdinalIgnoreCase) >= 0
                         || combined.IndexOf("Jamming Pod", StringComparison.OrdinalIgnoreCase) >= 0);
            bool isRocket = combined.IndexOf("Rocket", StringComparison.OrdinalIgnoreCase) >= 0
                         || combined.IndexOf("Lynchpin", StringComparison.OrdinalIgnoreCase) >= 0
                         || combined.IndexOf("Kingpin", StringComparison.OrdinalIgnoreCase) >= 0
                         || combined.IndexOf("AGR-", StringComparison.OrdinalIgnoreCase) >= 0;

            switch (pref)
            {
                case WeaponPreference.Bombs:
                    if (isGlide || isCluster || isBunker || isCruise || isBallistic) return false;
                    return (info != null && info.bomb)
                        || combined.IndexOf("bomb_125", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("bomb_250", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("bomb_500", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("PAB-125", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("PAB-250", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("GPO-500", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("Bomb_125", StringComparison.OrdinalIgnoreCase) >= 0;

                case WeaponPreference.GlideBombs:
                    return isGlide;

                case WeaponPreference.CruiseMissiles:
                    return isCruise;

                case WeaponPreference.Ballistic:
                    return isBallistic;

                case WeaponPreference.BunkerBuster:
                    return isBunker;

                case WeaponPreference.ClusterBombs:
                    return isCluster;

                case WeaponPreference.AGM:
                    if (isAntiShip || isArad || isCruise || isBallistic) return false;
                    return combined.IndexOf("AGM", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("ATP-1", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("ATGM", StringComparison.OrdinalIgnoreCase) >= 0;

                case WeaponPreference.Rockets:
                    return isRocket;

                case WeaponPreference.Guns:
                    if (isRocket) return false;
                    return (info != null && info.gun)
                        || isGunAmmo
                        || combined.IndexOf("gun", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("cannon", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("30mm", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("57mm", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("76mm", StringComparison.OrdinalIgnoreCase) >= 0;

                case WeaponPreference.AntiShip:
                    return isAntiShip;

                case WeaponPreference.AntiRadar:
                    return isArad;

                case WeaponPreference.Jammer:
                    return isJammer;

                case WeaponPreference.RadarAAM:
                    if (combined.IndexOf("AAM2", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("AAM4", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("Scythe", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("Scimitar", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("ARH", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("SARH", StringComparison.OrdinalIgnoreCase) >= 0)
                        return true;
                    return false;

                case WeaponPreference.IrAAM:
                    if (combined.IndexOf("AAM1", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("AAM3", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("IRM", StringComparison.OrdinalIgnoreCase) >= 0
                        || combined.IndexOf("MMR", StringComparison.OrdinalIgnoreCase) >= 0)
                        return true;
                    return false;

                default:
                    return false;
            }
        }

        private static bool MatchesWeaponPreference(WeaponMount m, WeaponPreference pref)
        {
            if (m == null) return false;
            return MatchesWeaponPreferenceCore(m.jsonKey, m.mountName, m.info, m.radar, m.GunAmmo, m.countermeasure, pref);
        }

        private static bool MatchesWeaponPreference(WeaponStation st, WeaponPreference pref)
        {
            if (st == null || st.Cargo) return false;
            string wName = st.WeaponInfo != null
                ? ((st.WeaponInfo.weaponName ?? "") + " " + (st.WeaponInfo.shortName ?? ""))
                : "";
            string mountKey = st.WeaponInfo?.weaponPrefab != null ? st.WeaponInfo.weaponPrefab.name : "";
            return MatchesWeaponPreferenceCore(mountKey, wName, st.WeaponInfo, isRadarMount: false, isGunAmmo: st.WeaponInfo != null && st.WeaponInfo.gun, isCountermeasure: false, pref);
        }

        private static bool HasMatchingOrdnanceForDivert(Aircraft ac, SupportRole role, SupportAction action, WeaponPreference weaponPref)
        {
            if (ac == null || ac.weaponStations == null) return false;

            // For LaserDefense, ALWAYS require an actual laser weapon station
            if (action == SupportAction.LaserDefense)
            {
                return HasLaserStation(ac);
            }

            // For JamEw, ALWAYS require an actual offensive JammingPod station (even if weaponPref is Auto)
            if (action == SupportAction.JamEw)
            {
                for (int i = 0; i < ac.weaponStations.Count; i++)
                {
                    WeaponStation st = ac.weaponStations[i];
                    if (st != null && !st.Cargo && IsJammerStation(st))
                        return true;
                }
                return false;
            }

            // If user explicitly chose a weapon type, diverted aircraft MUST actually have ammo of that weapon type!
            if (weaponPref != WeaponPreference.Auto)
            {
                for (int i = 0; i < ac.weaponStations.Count; i++)
                {
                    WeaponStation st = ac.weaponStations[i];
                    if (st == null || st.Cargo) continue;
                    if (!IsJammerStation(st) && st.Ammo <= 0) continue;
                    if (MatchesWeaponPreference(st, weaponPref))
                        return true;
                }
                return false;
            }

            // Even on Auto, enforce real role-appropriate ordnance (e.g., never hijack a gun-only A2A Ifrit for a Bomber Strike!)
            for (int i = 0; i < ac.weaponStations.Count; i++)
            {
                WeaponStation st = ac.weaponStations[i];
                if (st == null || st.Cargo || st.Ammo <= 0 || st.WeaponInfo == null) continue;
                var info = st.WeaponInfo;

                switch (action)
                {
                    case SupportAction.Escort:
                    case SupportAction.CapArea:
                    case SupportAction.Intercept:
                        if (info.missile && info.effectiveness.antiAir > 0.2f) return true;
                        break;

                    case SupportAction.Sead:
                        if (MatchesWeaponPreference(st, WeaponPreference.AntiRadar) || IsJammerStation(st))
                            return true;
                        break;

                    case SupportAction.JamEw:
                        if (IsJammerStation(st)) return true;
                        break;

                    case SupportAction.Strike:
                        if (role == SupportRole.Bomber)
                        {
                            if (MatchesWeaponPreference(st, WeaponPreference.Bombs)
                                || MatchesWeaponPreference(st, WeaponPreference.GlideBombs)
                                || MatchesWeaponPreference(st, WeaponPreference.CruiseMissiles)
                                || MatchesWeaponPreference(st, WeaponPreference.Ballistic)
                                || MatchesWeaponPreference(st, WeaponPreference.BunkerBuster)
                                || MatchesWeaponPreference(st, WeaponPreference.ClusterBombs))
                                return true;
                        }
                        else if (role == SupportRole.AntiShip)
                        {
                            if (MatchesWeaponPreference(st, WeaponPreference.AntiShip)
                                || MatchesWeaponPreference(st, WeaponPreference.CruiseMissiles)
                                || MatchesWeaponPreference(st, WeaponPreference.Ballistic)
                                || MatchesWeaponPreference(st, WeaponPreference.AGM))
                                return true;
                        }
                        else
                        {
                            // CAS / Specific Strike: require real A2G ordnance (not just a light fighter 20mm/27mm gun)
                            if (info.bomb || info.glideBomb || info.overHorizon || (info.missile && info.effectiveness.antiSurface > 0.2f)
                                || MatchesWeaponPreference(st, WeaponPreference.Rockets)
                                || MatchesWeaponPreference(st, WeaponPreference.AGM))
                                return true;
                            if (info.gun && info.effectiveness.antiSurface > 0.25f)
                                return true;
                        }
                        break;

                    default:
                        return true;
                }
            }
            return action == SupportAction.Recon;
        }

        private Loadout BuildRoleLoadout(
            FactionHQ hq,
            AircraftDefinition def,
            SupportRole role,
            SupportAction action,
            LogisticsCargoType cargo,
            WeaponPreference weaponPref,
            out float fuelRatio,
            out string loadoutSummary)
        {
            fuelRatio = 0.75f;
            loadoutSummary = weaponPref != WeaponPreference.Auto ? AirSupportCatalog.GetWeaponLabel(weaponPref) : "";
            if (def == null || def.unitPrefab == null)
                return null;

            WeaponManager prefabWm = GetPrefabWeaponManager(def);
            StandardLoadout[] standards = def.aircraftParameters?.StandardLoadouts;

            // 1. Score built-in StandardLoadouts first (skip for LaserDefense so Mercator/Medusa/modded laser planes synthesize pure Laser + Capacitor + Radar loadouts!)
            if (action != SupportAction.LaserDefense && standards != null && standards.Length > 0)
            {
                StandardLoadout bestStd = null;
                float bestScore = float.MinValue;
                int bestPrefMatches = 0;
                WeaponPreference effectivePref = (action == SupportAction.JamEw && weaponPref == WeaponPreference.Auto)
                    ? WeaponPreference.Jammer
                    : weaponPref;

                for (int i = 0; i < standards.Length; i++)
                {
                    StandardLoadout sl = standards[i];
                    if (sl == null || sl.disabled || sl.loadout == null) continue;
                    if (prefabWm != null && !sl.loadout.AllowedByHQ(prefabWm, hq)) continue;

                    float score = ScoreLoadout(sl.Name ?? "", sl.loadout, role, action, cargo, effectivePref, out int prefMatches);
                    if (effectivePref != WeaponPreference.Auto && prefMatches <= 0)
                        continue;

                    if (score > bestScore)
                    {
                        bestScore = score;
                        bestStd = sl;
                        bestPrefMatches = prefMatches;
                    }
                }

                if (bestStd != null && bestScore > 0f && (effectivePref == WeaponPreference.Auto || bestPrefMatches > 0))
                {
                    fuelRatio = Mathf.Clamp(bestStd.FuelRatio > 0.15f ? bestStd.FuelRatio : fuelRatio, 0.35f, 1.0f);
                    loadoutSummary = !string.IsNullOrEmpty(bestStd.Name) ? bestStd.Name : loadoutSummary;
                    return bestStd.loadout.Clone();
                }
            }

            // 2. Synthesize from HardpointSets (handles aircraft without StandardLoadouts OR custom weapon choices like Darkreach Glide Bombs / Medusa 4x Jammer!)
            if (prefabWm != null && prefabWm.hardpointSets != null && prefabWm.hardpointSets.Length > 0)
            {
                var built = new Loadout();
                var mounts = built.mounts;
                var precluded = new HashSet<byte>();

                for (int i = 0; i < prefabWm.hardpointSets.Length; i++)
                {
                    HardpointSet hs = prefabWm.hardpointSets[i];
                    if (hs == null || precluded.Contains((byte)i))
                    {
                        mounts.Add(Loadout.Mount.Empty);
                        continue;
                    }

                    if (hs.SymmetryWithPrev && i > 0 && mounts.Count == i)
                    {
                        mounts.Add(mounts[i - 1]);
                        continue;
                    }

                    WeaponMount bestMount = PickBestMountForSlot(hq, hs, role, action, cargo, weaponPref);
                    mounts.Add(bestMount != null ? Loadout.Mount.FromWeaponMountSafe(bestMount) : Loadout.Mount.Empty);

                    if (bestMount != null && hs.precludingHardpointSets != null)
                    {
                        for (int p = 0; p < hs.precludingHardpointSets.Count; p++)
                        {
                            precluded.Add(hs.precludingHardpointSets[p]);
                        }
                    }
                }

                if (mounts.Any(m => m.WeaponMount != null))
                {
                    if (built.AllowedByHQ(prefabWm, hq))
                    {
                        if (string.IsNullOrEmpty(loadoutSummary))
                        {
                            var primary = mounts.FirstOrDefault(m => m.WeaponMount != null && !m.WeaponMount.GunAmmo && !m.WeaponMount.countermeasure && !m.WeaponMount.radar).WeaponMount
                                       ?? mounts.FirstOrDefault(m => m.WeaponMount != null && !m.WeaponMount.GunAmmo && !m.WeaponMount.countermeasure).WeaponMount;
                            if (primary != null) loadoutSummary = primary.mountName ?? primary.jsonKey;
                        }
                        return built;
                    }
                    else
                    {
                        string mountList = string.Join(",", mounts.Select(m => m.WeaponMount != null ? m.WeaponMount.jsonKey : "Empty"));
                        AirSupportPlugin.Log?.LogWarning($"BuildRoleLoadout: synthesized loadout for {def.jsonKey} ({action}/{weaponPref}) rejected by AllowedByHQ: [{mountList}]");
                    }
                }
            }

            // 3. Fallback to vanilla SelectAIAircraftWeapons
            return null;
        }

        private static float ScoreLoadout(
            string name,
            Loadout loadout,
            SupportRole role,
            SupportAction action,
            LogisticsCargoType cargo,
            WeaponPreference weaponPref,
            out int prefMatches)
        {
            prefMatches = 0;
            float score = 1f;
            string n = name ?? "";
            bool allowNuclear = weaponPref == WeaponPreference.Nuclear;

            bool nameIsNuclear = n.IndexOf("Nuclear", StringComparison.OrdinalIgnoreCase) >= 0
                              || n.IndexOf("Nuke", StringComparison.OrdinalIgnoreCase) >= 0;
            if (nameIsNuclear && !allowNuclear)
            {
                score -= 500f;
            }
            else if (nameIsNuclear && allowNuclear)
            {
                score += 120f;
            }

            if (loadout?.mounts != null)
            {
                for (int i = 0; i < loadout.mounts.Count; i++)
                {
                    WeaponMount m = loadout.mounts[i].WeaponMount;
                    if (m == null) continue;
                    bool mIsNuke = IsNuclearMountOrInfo(m.jsonKey, m.mountName, m.info);
                    if (mIsNuke && !allowNuclear) score -= 500f;
                    if (weaponPref != WeaponPreference.Auto && MatchesWeaponPreference(m, weaponPref))
                        prefMatches++;
                    score += ScoreWeaponMount(m, role, action, cargo, weaponPref);
                }
            }

            if (weaponPref != WeaponPreference.Auto)
            {
                if (prefMatches == 0) return -1000f;
                score += prefMatches * 140f;
                if (weaponPref == WeaponPreference.Bombs)
                {
                    if (n.IndexOf("Bomb", StringComparison.OrdinalIgnoreCase) >= 0 && n.IndexOf("Bunker", StringComparison.OrdinalIgnoreCase) < 0)
                        score += 80f;
                    if (n.IndexOf("Bunker", StringComparison.OrdinalIgnoreCase) >= 0)
                        score -= 60f;
                }
                else if (weaponPref == WeaponPreference.BunkerBuster)
                {
                    if (n.IndexOf("Bunker", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("Auger", StringComparison.OrdinalIgnoreCase) >= 0)
                        score += 80f;
                }
                else if (weaponPref == WeaponPreference.CruiseMissiles && n.IndexOf("Cruise", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    score += 80f;
                }
                else if (weaponPref == WeaponPreference.Ballistic && (n.IndexOf("Ballistic", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("Piledriver", StringComparison.OrdinalIgnoreCase) >= 0))
                {
                    score += 80f;
                }
                return score;
            }

            if (action == SupportAction.LogisticsDeliver)
            {
                if (cargo == LogisticsCargoType.Troops && n.IndexOf("Troop", StringComparison.OrdinalIgnoreCase) >= 0) score += 80f;
                if (cargo == LogisticsCargoType.Rearm && (n.IndexOf("Rearm", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("Supply", StringComparison.OrdinalIgnoreCase) >= 0)) score += 80f;
                if (cargo == LogisticsCargoType.Repair && n.IndexOf("Repair", StringComparison.OrdinalIgnoreCase) >= 0) score += 80f;
                if (cargo == LogisticsCargoType.Drones && n.IndexOf("UCAV", StringComparison.OrdinalIgnoreCase) >= 0) score += 90f;
                if (cargo == LogisticsCargoType.CombatVehicle && (n.IndexOf("AFV", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("LCV", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("UGV", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("Fortify", StringComparison.OrdinalIgnoreCase) >= 0)) score += 80f;
                if (n.IndexOf("Gunship", StringComparison.OrdinalIgnoreCase) >= 0) score -= 60f;
            }
            else if (role == SupportRole.AntiShip && n.IndexOf("Anti-Ship", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                score += 80f;
            }
            else if (action == SupportAction.Sead && n.IndexOf("SEAD", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                score += 80f;
            }
            else if (role == SupportRole.CAP && n.IndexOf("A2A", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                score += 60f;
            }
            else if (role == SupportRole.Bomber && (n.IndexOf("Glide", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("Cruise", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("Bomb", StringComparison.OrdinalIgnoreCase) >= 0 || n.IndexOf("Tusko", StringComparison.OrdinalIgnoreCase) >= 0))
            {
                score += 40f;
            }

            return score;
        }

        private static WeaponMount PickBestMountForSlot(
            FactionHQ hq,
            HardpointSet hs,
            SupportRole role,
            SupportAction action,
            LogisticsCargoType cargo,
            WeaponPreference weaponPref)
        {
            if (hs.weaponOptions == null || hs.weaponOptions.Count == 0)
                return null;

            bool allowNuclear = weaponPref == WeaponPreference.Nuclear;
            WeaponMount best = null;
            float bestScore = 0.01f;

            for (int i = 0; i < hs.weaponOptions.Count; i++)
            {
                WeaponMount m = hs.weaponOptions[i];
                if (m == null) continue;
                if (IsMountRestrictedByHQ(hq, m)) continue;
                if (!allowNuclear && IsNuclearMountOrInfo(m.jsonKey, m.mountName, m.info)) continue;

                float s = ScoreWeaponMount(m, role, action, cargo, weaponPref);
                if (s > bestScore)
                {
                    bestScore = s;
                    best = m;
                }
            }

            return best;
        }

        private static float ScoreWeaponMount(WeaponMount m, SupportRole role, SupportAction action, LogisticsCargoType cargo, WeaponPreference weaponPref)
        {
            if (m == null) return 0f;
            string key = m.jsonKey ?? "";
            string name = m.mountName ?? "";
            WeaponInfo info = m.info;
            float s = 0f;

            // Explicit weapon preference overrides generic scoring
            if (weaponPref != WeaponPreference.Auto)
            {
                if (MatchesWeaponPreference(m, weaponPref))
                {
                    // Prefer larger multi-packs (higher ammo) of the chosen weapon
                    s += 260f + Mathf.Min(m.ammo, 30) * 1.5f;
                    // For Guns preference, strongly favor heavy gunpods (30mm/57mm/76mm) over light MGs
                    if (weaponPref == WeaponPreference.Guns &&
                        (key.IndexOf("57mm", StringComparison.OrdinalIgnoreCase) >= 0 ||
                         key.IndexOf("76mm", StringComparison.OrdinalIgnoreCase) >= 0 ||
                         key.IndexOf("30mm", StringComparison.OrdinalIgnoreCase) >= 0 ||
                         key.IndexOf("35mm", StringComparison.OrdinalIgnoreCase) >= 0))
                    {
                        s += 40f;
                    }
                    return s;
                }

                // Allow keeping built-in defensive laser / radome / gun ammo / self-defense AAM on slots that CANNOT carry the preferred weapon,
                // while heavily penalizing conflicting primary ordnance (e.g. don't load Cruise Missiles when Bombs was selected!)
                if (m.Cargo || m.Troops) return -80f;
                if (m.radar) return (action == SupportAction.JamEw || action == SupportAction.Recon || action == SupportAction.Sead) ? 120f : 5f;
                if (info != null && info.energy) return 80f; // Keep Medusa's anti-missile defense laser!
                if (m.GunAmmo || (info != null && info.gun)) return 15f;
                if (info != null && info.jammer) return action == SupportAction.JamEw || action == SupportAction.Sead ? 60f : 5f;
                if (info != null && info.missile && info.effectiveness.antiAir > 0.3f)
                {
                    // For RadarAAM vs IrAAM, penalize the opposite AAM type so the slot prefers matching AAMs
                    if (weaponPref == WeaponPreference.RadarAAM || weaponPref == WeaponPreference.IrAAM)
                        return 8f;
                    return 20f; // light self-defense AAM on wingtips / internal bay
                }
                return -40f;
            }

            bool isOffensiveJammer = MatchesWeaponPreference(m, WeaponPreference.Jammer);
            bool isEcmPod = m.countermeasure || key.IndexOf("ECM", StringComparison.OrdinalIgnoreCase) >= 0;
            bool isArad = MatchesWeaponPreference(m, WeaponPreference.AntiRadar);

            switch (action)
            {
                case SupportAction.Escort:
                case SupportAction.CapArea:
                case SupportAction.Intercept:
                    if (info != null)
                    {
                        s += info.effectiveness.antiAir * 40f;
                        if (info.missile && info.effectiveness.antiAir > 0.2f) s += 20f;
                        if (info.gun && info.effectiveness.antiAir > 0.1f) s += 8f;
                        if (info.bomb || info.glideBomb) s -= 25f;
                    }
                    if (m.Cargo || m.Troops) s -= 30f;
                    break;

                case SupportAction.Sead:
                    if (isArad) s += 90f;
                    if (isOffensiveJammer) s += 65f;
                    if (m.radar) s += 60f;
                    if (isEcmPod) s += 20f;
                    if (info != null && info.energy) s += 50f;
                    if (info != null)
                    {
                        s += info.effectiveness.antiRadar * 60f;
                        s += info.effectiveness.antiSurface * 12f;
                        if (info.missile && info.effectiveness.antiAir > 0.3f) s += 6f; // self-defense AAM
                    }
                    break;

                case SupportAction.LaserDefense:
                    if (IsLaserMount(m)) s += 400f;
                    else if (IsCapacitorMount(m)) s += 260f; // GX-5 Power Modules for C-75 Mercator 1.1MW laser!
                    else if (m.radar) s += 180f; // Radar_CJ1 / Radome1 for early incoming projectile detection
                    else s -= 100f; // Leave offensive/cargo/jammer slots empty for maximum ceiling & capacitor reserve
                    break;

                case SupportAction.JamEw:
                    if (isOffensiveJammer) s += 300f;
                    if (m.radar) s += 150f; // Dorsal Radome1 for Medusa long-range tracking
                    if (info != null && info.energy) s += 80f; // Anti-missile laser on Medusa
                    if (info != null && info.missile && info.effectiveness.antiAir > 0.3f) s += 25f; // Self-defense IR AAM
                    if (isArad) s += 18f; // Secondary ARAD if slot has no jammer/AAM
                    if (isEcmPod) s += 10f;
                    break;

                case SupportAction.Recon:
                    if (m.radar) s += 150f;
                    if (isOffensiveJammer) s += 90f;
                    if (info != null && info.energy) s += 60f;
                    if (isEcmPod) s += 35f;
                    if (isArad) s += 25f;
                    if (info != null && info.effectiveness.antiAir > 0.3f) s += 15f;
                    break;

                case SupportAction.LogisticsDeliver:
                    if (cargo == LogisticsCargoType.Troops && m.Troops) s += 100f;
                    else if (m.Cargo) s += 60f;
                    else if (m.Troops) s += 40f;
                    if (cargo == LogisticsCargoType.Drones && key.IndexOf("UCAV", StringComparison.OrdinalIgnoreCase) >= 0) s += 120f;
                    if (cargo == LogisticsCargoType.Rearm && (key.IndexOf("Supply", StringComparison.OrdinalIgnoreCase) >= 0 || key.IndexOf("Munition", StringComparison.OrdinalIgnoreCase) >= 0 || name.IndexOf("Rearm", StringComparison.OrdinalIgnoreCase) >= 0)) s += 90f;
                    if (cargo == LogisticsCargoType.Repair && (key.IndexOf("Repair", StringComparison.OrdinalIgnoreCase) >= 0 || name.IndexOf("Repair", StringComparison.OrdinalIgnoreCase) >= 0)) s += 90f;
                    if (cargo == LogisticsCargoType.Radar && (key.IndexOf("Radar", StringComparison.OrdinalIgnoreCase) >= 0 || name.IndexOf("Radar", StringComparison.OrdinalIgnoreCase) >= 0)) s += 90f;
                    break;

                case SupportAction.Strike:
                default:
                    if (info != null)
                    {
                        s += info.effectiveness.antiSurface * 35f;
                        if (role == SupportRole.AntiShip)
                        {
                            if (info.overHorizon || key.IndexOf("AShM", StringComparison.OrdinalIgnoreCase) >= 0 || key.IndexOf("Cruise", StringComparison.OrdinalIgnoreCase) >= 0 || key.IndexOf("AGM_heavy", StringComparison.OrdinalIgnoreCase) >= 0)
                                s += 45f;
                        }
                        else if (role == SupportRole.Bomber)
                        {
                            if (info.glideBomb || info.bomb || info.overHorizon) s += 25f;
                        }
                        else
                        {
                            if (info.missile && info.effectiveness.antiSurface > 0.2f) s += 20f;
                            if (info.gun && info.effectiveness.antiSurface > 0.1f) s += 10f;
                        }
                        if (info.effectiveness.antiAir > 0.3f) s += 4f; // light self-defense
                    }
                    if (m.Cargo || m.Troops) s -= 40f;
                    break;
            }

            return s;
        }

        private static string SummarizeAircraftList(List<Aircraft> list)
        {
            if (list == null || list.Count == 0) return "";
            var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var order = new List<string>();
            for (int i = 0; i < list.Count; i++)
            {
                var ac = list[i];
                if (ac == null) continue;
                string label = ac.definition?.code ?? ac.definition?.unitName ?? "Aircraft";
                if (!counts.ContainsKey(label))
                {
                    counts[label] = 0;
                    order.Add(label);
                }
                counts[label]++;
            }
            return string.Join(" + ", order.Select(k => $"{counts[k]}x {k}"));
        }

        private string BuildAircraftSummary(AirSupportTicket ticket)
        {
            if (ticket == null) return "";
            if (ticket.IsTerminal)
            {
                return $"{ticket.RequestedCount}x {ticket.ChosenAircraftName}";
            }

            var counts = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var order = new List<string>();

            for (int i = 0; i < ticket.AssignedAircraft.Count; i++)
            {
                var ac = ticket.AssignedAircraft[i];
                if (ac == null || ac.disabled) continue;
                string label = ac.definition?.unitName ?? ac.definition?.code ?? "Aircraft";
                if (!counts.ContainsKey(label))
                {
                    counts[label] = 0;
                    order.Add(label);
                }
                counts[label]++;
            }

            int pendingAdded = 0;
            for (int i = 0; i < _pendingSpawns.Count; i++)
            {
                var rec = _pendingSpawns[i];
                if (rec.TicketId != ticket.TicketId) continue;
                string label = !string.IsNullOrEmpty(ticket.ChosenAircraftName) &&
                               string.Equals(rec.DefinitionKey, ticket.ChosenDefinitionKey, StringComparison.OrdinalIgnoreCase)
                    ? ticket.ChosenAircraftName
                    : (rec.AircraftDisplayName ?? rec.DefinitionKey ?? "Aircraft");
                if (!counts.ContainsKey(label))
                {
                    counts[label] = 0;
                    order.Add(label);
                }
                counts[label]++;
                pendingAdded++;
            }

            if (order.Count == 0)
            {
                return $"{ticket.RequestedCount}x {ticket.ChosenAircraftName}";
            }

            string baseStr = string.Join(" + ", order.Select(k => $"{counts[k]}x {k}"));
            if (pendingAdded > 0 && ticket.AssignedAircraft.Count > 0)
            {
                return $"{baseStr} ({ticket.AssignedAircraft.Count} active)";
            }
            return baseStr;
        }

        // ====================================================================
        // ECONOMY, COOLDOWNS & SNAPSHOTS
        // ====================================================================

        private bool TryDeductFunds(FactionHQ hq, Player requester, float cost, out string error)
        {
            error = null;
            if (_config.FundingMode.Value == FundingSource.Free || cost <= 0.01f)
                return true;

            if (_config.FundingMode.Value == FundingSource.PlayerAllocation)
            {
                if (requester == null)
                {
                    error = "No player allocation available.";
                    return false;
                }
                if (requester.Allocation < cost)
                {
                    error = $"Insufficient player funds ({AirSupportCatalog.FormatFunds(requester.Allocation)} / {AirSupportCatalog.FormatFunds(cost)}).";
                    return false;
                }
                requester.AddAllocation(-cost);
                return true;
            }

            // Default: Faction Funds
            if (hq.factionFunds < cost)
            {
                error = $"Insufficient faction funds ({AirSupportCatalog.FormatFunds(hq.factionFunds)} / {AirSupportCatalog.FormatFunds(cost)}).";
                return false;
            }
            hq.AddFunds(-cost);
            return true;
        }

        private void RefundFunds(FactionHQ hq, Player requester, float amount)
        {
            if (amount <= 0.01f || _config.FundingMode.Value == FundingSource.Free)
                return;

            try
            {
                if (_config.FundingMode.Value == FundingSource.PlayerAllocation && requester != null)
                {
                    requester.AddAllocation(amount);
                }
                else if (hq != null)
                {
                    hq.AddFunds(amount);
                }
            }
            catch { }
        }

        private float GetCooldownRemaining(int playerIdx, SupportRole role)
        {
            string key = $"{playerIdx}:{(int)role}";
            if (_cooldowns.TryGetValue(key, out float until))
            {
                return Mathf.Max(0f, until - Time.unscaledTime);
            }
            return 0f;
        }

        private void SetCooldown(int playerIdx, SupportRole role, string specificKey)
        {
            float cd = AirSupportCatalog.IsHeavyRole(role, specificKey)
                ? _config.HeavyCooldownSeconds.Value
                : _config.StandardCooldownSeconds.Value;
            if (cd <= 0.1f) return;
            _cooldowns[$"{playerIdx}:{(int)role}"] = Time.unscaledTime + cd;
        }

        public AirSupportStateSnapshot BuildSnapshotForPlayer(FactionHQ hq, int playerIndex)
        {
            var snap = new AirSupportStateSnapshot
            {
                HostHasMod = true,
                FactionName = hq?.faction?.factionName ?? "",
                FactionFunds = hq != null ? hq.factionFunds : 0f,
                MaxFactionTickets = _config.MaxActiveRequestsPerFaction.Value,
                MaxPlayerTickets = _config.MaxActiveRequestsPerPlayer.Value,
                FundingMode = _config.FundingMode.Value,
                ScrambleCostMultiplier = _config.ScrambleCostMultiplier.Value,
                DivertCostMultiplier = _config.DivertCostMultiplier.Value
            };

            foreach (SupportRole r in Enum.GetValues(typeof(SupportRole)))
            {
                float rem = GetCooldownRemaining(playerIndex, r);
                if (rem > 0.25f)
                {
                    snap.RoleCooldownRemaining[(int)r] = rem;
                }
            }

            int activeFaction = 0;
            for (int i = 0; i < _tickets.Count; i++)
            {
                var t = _tickets[i];
                if (hq != null && t.HQ != hq) continue;
                if (!t.IsTerminal) activeFaction++;

                GlobalPosition anchor = ResolveTicketAnchorPosition(t);
                float minDist = 0f;
                float eta = 0f;
                if (t.AssignedAircraft.Count > 0)
                {
                    minDist = float.MaxValue;
                    float bestSpd = 120f;
                    for (int a = 0; a < t.AssignedAircraft.Count; a++)
                    {
                        var ac = t.AssignedAircraft[a];
                        if (ac == null || ac.disabled) continue;
                        float d = FastMath.Distance(ac.GlobalPosition(), anchor);
                        if (d < minDist)
                        {
                            minDist = d;
                            bestSpd = Mathf.Max(ac.speed, 90f);
                        }
                    }
                    if (minDist == float.MaxValue) minDist = 0f;
                    eta = t.State == TicketState.OnStation ? 0f : (minDist / bestSpd);
                }

                var ts = new AirSupportTicketSnapshot
                {
                    TicketId = t.TicketId,
                    RequesterPlayerIndex = t.RequesterPlayerIndex,
                    RequesterName = t.RequesterName,
                    Callsign = t.Callsign,
                    Role = t.Role,
                    Action = t.Action,
                    WeaponPref = t.WeaponPref,
                    TargetMode = t.TargetMode,
                    State = t.State,
                    AircraftSummary = BuildAircraftSummary(t),
                    WeaponSummary = t.ChosenWeaponSummary ?? "",
                    TargetSummary = DescribeTicketTarget(t),
                    StatusNote = t.StatusNote,
                    RequestedCount = t.RequestedCount,
                    AliveCount = t.AssignedAircraft.Count,
                    PendingCount = t.PendingSpawns,
                    DistanceMeters = minDist,
                    EtaSeconds = eta,
                    CostPaid = t.CostPaid,
                    Diverted = t.Diverted,
                    AnchorX = anchor.x,
                    AnchorY = anchor.y,
                    AnchorZ = anchor.z
                };

                for (int a = 0; a < t.AssignedAircraft.Count; a++)
                {
                    if (t.AssignedAircraft[a] != null && !t.AssignedAircraft[a].disabled)
                        ts.AssignedAircraftIds.Add(t.AssignedAircraft[a].persistentID.Id);
                }

                snap.Tickets.Add(ts);
            }

            snap.ActiveFactionTickets = activeFaction;
            return snap;
        }

        private void SendRadio(AirSupportTicket ticket, string message, bool isError = false)
        {
            if (string.IsNullOrEmpty(message)) return;
            _net?.SendRadioNoticeToFaction(ticket.HQ, ticket.RequesterPlayerIndex, message, isError);
        }

        // ====================================================================
        // UTILITY & GAME LOOKUP HELPERS
        // ====================================================================

        private AirSupportTicket FindTicketById(int id)
        {
            for (int i = 0; i < _tickets.Count; i++)
            {
                if (_tickets[i].TicketId == id) return _tickets[i];
            }
            return null;
        }

        private static bool IsExplicitKillMission(AirSupportTicket ticket)
        {
            if (ticket == null) return false;
            if (ticket.Action != SupportAction.Strike && ticket.Action != SupportAction.Sead && ticket.Action != SupportAction.Intercept)
                return false;
            return ticket.TargetMode == TargetMode.Locked || ticket.TargetMode == TargetMode.EnemyAirbase;
        }

        private static bool IsLoiterAction(SupportAction action)
        {
            return action == SupportAction.Escort
                || action == SupportAction.CapArea
                || action == SupportAction.JamEw
                || action == SupportAction.Recon
                || action == SupportAction.LaserDefense;
        }

        private static float GetOnStationRadius(SupportAction action)
        {
            switch (action)
            {
                case SupportAction.Escort: return 3500f;
                case SupportAction.LaserDefense: return 5000f;
                case SupportAction.CapArea: return 10000f;
                case SupportAction.JamEw: return 22000f;
                case SupportAction.Recon: return 16000f;
                case SupportAction.LogisticsDeliver: return 1800f;
                default: return 8000f;
            }
        }

        private GlobalPosition ResolveTicketAnchorPosition(AirSupportTicket ticket)
        {
            if (ticket == null) return default;

            if (ticket.TargetMode == TargetMode.Locked && ticket.TargetUnitIds.Count > 0)
            {
                for (int i = 0; i < ticket.TargetUnitIds.Count; i++)
                {
                    if (TryGetUnitById(ticket.TargetUnitIds[i], out Unit u) && u != null && !u.disabled)
                    {
                        return u.GlobalPosition();
                    }
                }
            }

            if (ticket.TargetMode == TargetMode.FriendlyAirbase || ticket.TargetMode == TargetMode.EnemyAirbase)
            {
                Airbase ab = FindAirbaseByName(ticket.TargetAirbaseName);
                if (ab != null)
                    return GetAirbasePosition(ab);
            }

            if (ticket.TargetMode == TargetMode.SelfOrPosition && (ticket.Action == SupportAction.Escort || ticket.Action == SupportAction.LaserDefense))
            {
                Unit escortee = ResolveEscorteeUnit(ticket);
                if (escortee != null && !escortee.disabled)
                    return escortee.GlobalPosition();
            }

            return ticket.AnchorPosition;
        }

        private Unit ResolveEscorteeUnit(AirSupportTicket ticket)
        {
            if (ticket.TargetMode == TargetMode.Locked && ticket.TargetUnitIds.Count > 0 &&
                TryGetUnitById(ticket.TargetUnitIds[0], out Unit locked) && locked != null && !locked.disabled)
            {
                return locked;
            }

            if (TryGetUnitById(ticket.RequesterAircraftId, out Unit reqAc) && reqAc != null && !reqAc.disabled)
            {
                return reqAc;
            }

            return null;
        }

        private static GlobalPosition ComputeOrbitPoint(GlobalPosition center, float radius, float altMeters, float speedRadPerSec, float phaseOffset)
        {
            float angle = Time.unscaledTime * speedRadPerSec + phaseOffset;
            float x = center.x + Mathf.Cos(angle) * radius;
            float z = center.z + Mathf.Sin(angle) * radius;
            return new GlobalPosition(x, altMeters, z);
        }

        private string DescribeTicketTarget(AirSupportTicket ticket)
        {
            switch (ticket.TargetMode)
            {
                case TargetMode.Auto:
                    return ticket.Action == SupportAction.LaserDefense ? "Auto (Escort)" : "Auto (Any)";
                case TargetMode.SelfOrPosition:
                    return (ticket.Action == SupportAction.Escort || ticket.Action == SupportAction.LaserDefense) ? $"{ticket.RequesterName}" : "My Position";
                case TargetMode.FriendlyAirbase:
                case TargetMode.EnemyAirbase:
                {
                    var ab = FindAirbaseByName(ticket.TargetAirbaseName);
                    return ab != null ? GetAirbaseDisplayName(ab) : (ticket.TargetAirbaseName ?? "Airbase");
                }
                case TargetMode.Locked:
                {
                    if (ticket.TargetUnitIds.Count == 0) return "Locked Target";
                    if (TryGetUnitById(ticket.TargetUnitIds[0], out Unit u) && u != null)
                    {
                        string name = u.definition?.unitName ?? u.unitName ?? "Unit";
                        return ticket.TargetUnitIds.Count > 1 ? $"{name} +{ticket.TargetUnitIds.Count - 1}" : name;
                    }
                    return $"{ticket.TargetUnitIds.Count} Target(s)";
                }
                default:
                    return "Target";
            }
        }

        public static bool IsAircraftAllowedByHQ(FactionHQ hq, AircraftDefinition def, bool respectRestricted = true, bool respectSupply = false)
        {
            if (def == null || def.unitPrefab == null) return false;
            if (hq == null) return true;

            if (respectRestricted && hq.restrictedAircraft != null && hq.restrictedAircraft.Contains(def.jsonKey))
                return false;

            if (respectSupply && !hq.ignoreCargoSupply && hq.AircraftSupply != null && hq.AircraftSupply.TryGetValue(def, out FactionHQ.RuntimeSupply supply))
            {
                if (supply.Count <= 0) return false;
            }
            return true;
        }

        public static bool TryGetLocalPlayer(out Player localPlayer)
        {
            localPlayer = null;
            try
            {
                return GameManager.GetLocalPlayer(out localPlayer) && localPlayer != null;
            }
            catch
            {
                return false;
            }
        }

        public static string GetPlayerDisplayName(Player player)
        {
            if (player == null) return "Player";
            try
            {
                string dn = player.GetPlayerName().ToString();
                if (!string.IsNullOrEmpty(dn)) return dn;
            }
            catch { }
            return !string.IsNullOrEmpty(player.name) ? player.name : $"Player {player.PlayerIndex}";
        }

        private bool IsAircraftAllowedByHQ(FactionHQ hq, AircraftDefinition def)
        {
            return IsAircraftAllowedByHQ(hq, def, _config.RespectRestrictedAircraft.Value, _config.RespectAircraftSupply.Value);
        }

        public static AircraftDefinition FindAircraftDefinition(string jsonKey)
        {
            if (string.IsNullOrEmpty(jsonKey) || Encyclopedia.i == null || Encyclopedia.i.aircraft == null)
                return null;
            for (int i = 0; i < Encyclopedia.i.aircraft.Count; i++)
            {
                var d = Encyclopedia.i.aircraft[i];
                if (d != null && string.Equals(d.jsonKey, jsonKey, StringComparison.OrdinalIgnoreCase))
                    return d;
            }
            return null;
        }

        public static GlobalPosition GetAirbasePosition(Airbase ab)
        {
            if (ab == null) return default;
            if (ab.center != null) return ab.center.GlobalPosition();
            return ab.transform != null ? ab.transform.GlobalPosition() : default;
        }

        public static List<Airbase> GetFriendlyAirbasesSortedByDistance(FactionHQ hq, GlobalPosition fromPos)
        {
            var seen = new HashSet<Airbase>();
            var list = new List<(Airbase ab, float dist)>();
            if (hq == null) return new List<Airbase>();

            try
            {
                foreach (var ab in hq.GetAirbases())
                {
                    if (ab != null) seen.Add(ab);
                }
            }
            catch { }

            if (FactionRegistry.airbaseLookup != null)
            {
                foreach (var ab in FactionRegistry.airbaseLookup.Values)
                {
                    if (ab != null) seen.Add(ab);
                }
            }

            foreach (var ab in seen)
            {
                if (ab == null || ab.disabled || ab.UnitDestroyed() || ab.CurrentHQ != hq)
                    continue;
                float d = FastMath.Distance(GetAirbasePosition(ab), fromPos);
                list.Add((ab, d));
            }
            list.Sort((a, b) => a.dist.CompareTo(b.dist));
            return list.Select(x => x.ab).ToList();
        }

        public static Airbase FindAirbaseByName(string keyOrDisplay)
        {
            if (string.IsNullOrEmpty(keyOrDisplay) || FactionRegistry.airbaseLookup == null)
                return null;

            if (FactionRegistry.airbaseLookup.TryGetValue(keyOrDisplay, out Airbase exact) && exact != null)
                return exact;

            foreach (var ab in FactionRegistry.airbaseLookup.Values)
            {
                if (ab == null) continue;
                string unique = ab.SavedAirbase?.UniqueName;
                string disp = GetAirbaseDisplayName(ab);
                if (string.Equals(unique, keyOrDisplay, StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(disp, keyOrDisplay, StringComparison.OrdinalIgnoreCase))
                    return ab;
            }
            return null;
        }

        public static string GetAirbaseKey(Airbase ab)
        {
            if (ab == null) return "";
            if (ab.SavedAirbase != null && !string.IsNullOrEmpty(ab.SavedAirbase.UniqueName))
                return ab.SavedAirbase.UniqueName;
            return ab.name ?? "";
        }

        public static string GetAirbaseDisplayName(Airbase ab)
        {
            if (ab == null) return "Airbase";
            if (ab.SavedAirbase != null && !string.IsNullOrEmpty(ab.SavedAirbase.DisplayName))
                return ab.SavedAirbase.DisplayName;
            if (ab.SavedAirbase != null && !string.IsNullOrEmpty(ab.SavedAirbase.UniqueName))
                return ab.SavedAirbase.UniqueName;
            return ab.name ?? "Airbase";
        }

        public static bool TryGetUnitById(uint rawId, out Unit unit)
        {
            unit = null;
            if (rawId == 0u) return false;
            try
            {
                return UnitRegistry.TryGetUnit(new PersistentID { Id = rawId }, out unit);
            }
            catch
            {
                return false;
            }
        }

        public static Player FindPlayerByIndex(int playerIndex)
        {
            if (playerIndex < 0) return null;
            try
            {
                var nm = NetworkManagerNuclearOption.IsLoaded ? NetworkManagerNuclearOption.i : null;
                if (nm?.GamePlayers != null)
                {
                    for (int i = 0; i < nm.GamePlayers.Count; i++)
                    {
                        var p = nm.GamePlayers[i];
                        if (p != null && p.PlayerIndex == playerIndex)
                            return p;
                    }
                }
            }
            catch { }
            return null;
        }

        private static TrackingInfo EnsureTracked(FactionHQ hq, Unit target)
        {
            if (hq == null || target == null || target.disabled) return null;
            if (hq.trackingDatabase != null && hq.trackingDatabase.TryGetValue(target.persistentID, out TrackingInfo existing) && existing != null)
                return existing;

            try
            {
                var info = new TrackingInfo(target);
                hq.trackingDatabase[target.persistentID] = info;
                target.onDisableUnit -= hq.DeregisterTrackedUnit;
                target.onDisableUnit += hq.DeregisterTrackedUnit;
                return info;
            }
            catch
            {
                return null;
            }
        }

        private static void EnsureAirbaseBuildingsTracked(FactionHQ hq, Airbase ab)
        {
            var units = GetAirbaseUnits(ab);
            for (int i = 0; i < units.Count; i++)
            {
                EnsureTracked(hq, units[i]);
            }
        }

        private static List<Unit> GetAirbaseUnits(Airbase ab)
        {
            var units = new List<Unit>();
            if (ab == null) return units;
            try
            {
                if (ab.MapTower != null && !ab.MapTower.disabled)
                    units.Add(ab.MapTower);

                if (ab.buildings != null)
                {
                    for (int i = 0; i < ab.buildings.Count; i++)
                    {
                        var b = ab.buildings[i];
                        if (b != null && !b.disabled && !units.Contains(b))
                            units.Add(b);
                    }
                }
            }
            catch { }
            return units;
        }

        private static bool IsRadarOrAirDefenseUnit(Unit u)
        {
            if (u == null || u.definition == null) return false;
            if (u.definition.roleIdentity.antiAir > 0.25f) return true;
            if (u.radar != null) return true;
            string name = (u.definition.unitName ?? "") + " " + (u.definition.jsonKey ?? "");
            return name.IndexOf("Radar", StringComparison.OrdinalIgnoreCase) >= 0
                || name.IndexOf("SAM", StringComparison.OrdinalIgnoreCase) >= 0
                || name.IndexOf("AA", StringComparison.OrdinalIgnoreCase) >= 0
                || name.IndexOf("Stratolance", StringComparison.OrdinalIgnoreCase) >= 0
                || name.IndexOf("Boltstrike", StringComparison.OrdinalIgnoreCase) >= 0
                || name.IndexOf("SPAAG", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static bool IsJammerStation(WeaponStation st)
        {
            if (st?.WeaponInfo == null) return false;
            if (st.WeaponInfo.jammer) return true;
            string n = (st.WeaponInfo.weaponName ?? "") + " " + (st.WeaponInfo.shortName ?? "");
            return n.IndexOf("Jamming", StringComparison.OrdinalIgnoreCase) >= 0
                || n.IndexOf("JAMMER", StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static float GetAircraftJammerMaxRange(Aircraft ac)
        {
            if (ac?.weaponStations != null)
            {
                for (int i = 0; i < ac.weaponStations.Count; i++)
                {
                    var st = ac.weaponStations[i];
                    if (st != null && IsJammerStation(st) && st.WeaponInfo != null && st.WeaponInfo.targetRequirements.maxRange > 500f)
                        return st.WeaponInfo.targetRequirements.maxRange;
                }
            }
            return 25000f;
        }

        private static bool HasUsefulOrdnanceForAction(Aircraft ac, SupportAction action)
        {
            if (ac == null || ac.weaponStations == null) return false;
            for (int i = 0; i < ac.weaponStations.Count; i++)
            {
                WeaponStation st = ac.weaponStations[i];
                if (st == null || st.Cargo || st.WeaponInfo == null) continue;
                bool isJam = IsJammerStation(st);
                bool isLas = IsLaserStation(st);
                if (!isJam && !isLas && st.Ammo <= 0) continue;
                var eff = st.WeaponInfo.effectiveness;
                switch (action)
                {
                    case SupportAction.Escort:
                    case SupportAction.CapArea:
                    case SupportAction.Intercept:
                        if (eff.antiAir > 0.1f) return true;
                        break;
                    case SupportAction.Sead:
                        if (eff.antiRadar > 0.1f || eff.antiSurface > 0.15f) return true;
                        break;
                    case SupportAction.JamEw:
                        if (isJam) return true;
                        break;
                    case SupportAction.LaserDefense:
                        if (isLas) return true;
                        break;
                    case SupportAction.Strike:
                        if (eff.antiSurface > 0.1f || eff.antiRadar > 0.1f) return true;
                        break;
                    default:
                        return true;
                }
            }
            return action == SupportAction.Recon;
        }

        private static bool HasCargoRemaining(Aircraft ac)
        {
            if (ac == null || ac.weaponStations == null) return false;
            for (int i = 0; i < ac.weaponStations.Count; i++)
            {
                WeaponStation st = ac.weaponStations[i];
                if (st != null && st.Cargo && st.Ammo > 0)
                    return true;
            }
            return false;
        }

        private static LiveryKey PickFactionLivery(FactionHQ hq, AircraftDefinition def)
        {
            try
            {
                if (hq?.faction != null && def?.aircraftParameters != null)
                {
                    // Default livery key (index 0) is always safe and matches the aircraft's faction/default skin
                    return default;
                }
            }
            catch { }
            return default;
        }

        // ====================================================================
        // HEADLESS / DEDICATED SERVER TEST COMMANDS
        // ====================================================================

        internal bool TryRegisterRemoteCommands()
        {
            if (!DedicatedServerCommands.Register("airsupport-status", HandleRemoteStatus))
                return false;

            DedicatedServerCommands.Register("airsupport-request", HandleRemoteRequest);
            DedicatedServerCommands.Register("airsupport-cancel", HandleRemoteCancel);
            AirSupportPlugin.Log?.LogInfo("Registered airsupport-* DedicatedServerCommands.");
            return true;
        }

        private static CommandResponse RunOnMain(Func<CommandResponse> fn)
        {
            try
            {
                if (DedicatedServerCommands.TryRunOnMainThreadBlocking(fn, out var resp))
                    return resp;
                return CommandResponse.Create(StatusCode.InternalServerError, "Failed to marshal to main thread.");
            }
            catch (Exception ex)
            {
                return CommandResponse.Create(StatusCode.CommandError, ex.ToString());
            }
        }

        private static CommandResponse JsonOk(object obj)
        {
            return new CommandResponse
            {
                StatusCode = StatusCode.Success,
                Body = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(obj))
            };
        }

        private CommandResponse HandleRemoteStatus(IReadOnlyList<string> args) => RunOnMain(() =>
        {
            var factions = new List<object>();
            var allHqs = FactionRegistry.GetAllHQs();
            if (allHqs != null)
            {
                foreach (var hq in allHqs)
                {
                    if (hq == null) continue;
                    var bases = GetFriendlyAirbasesSortedByDistance(hq, default);
                    var capDef = FindAircraftDefinition("Fighter1");
                    var casDef = FindAircraftDefinition("CAS1");
                    var logiDef = FindAircraftDefinition("UtilityHelo1");
                    var bombDef = FindAircraftDefinition("Darkreach");
                    var ewDef = FindAircraftDefinition("EW1");
                    var ab4Def = FindAircraftDefinition("FastBomber1");
                    var mercDef = FindAircraftDefinition("CargoJet1");
                    var baseInfo = bases.Select(ab => new
                    {
                        name = GetAirbaseDisplayName(ab),
                        canCap = capDef != null && ab.CanSpawnAircraft(capDef),
                        canCas = casDef != null && ab.CanSpawnAircraft(casDef),
                        canLogi = logiDef != null && ab.CanSpawnAircraft(logiDef),
                        canBomber = bombDef != null && ab.CanSpawnAircraft(bombDef),
                        canMedusa = ewDef != null && ab.CanSpawnAircraft(ewDef),
                        canAlkyon = ab4Def != null && ab.CanSpawnAircraft(ab4Def),
                        canMercator = mercDef != null && ab.CanSpawnAircraft(mercDef)
                    }).ToList();

                    var attackModeField = AccessTools.Field(typeof(AIPilotCombatModes), "attackMode");
                    var currentTargetField = AccessTools.Field(typeof(AIPilotCombatModes), "currentTarget");
                    var targetDistField = AccessTools.Field(typeof(AIPilotCombatModes), "targetDist");
                    var pilotStateField = AccessTools.Field(typeof(Pilot), "currentState");

                    var ticketDetails = _tickets.Where(t => t.HQ == hq).Select(t => new
                    {
                        ticketId = t.TicketId,
                        callsign = t.Callsign,
                        weaponPref = t.WeaponPref.ToString(),
                        weaponSummary = t.ChosenWeaponSummary,
                        aircraftSummary = BuildAircraftSummary(t),
                        jamTicksDelivered = t.JamTicksDelivered,
                        totalJamAmount = Math.Round(t.TotalJamAmount, 2),
                        lastJammedTarget = t.LastJammedTargetName,
                        jamOpportunitySamples = t.JamOpportunitySamples,
                        jamActiveSamples = t.JamActiveSamples,
                        jamUptimePct = t.JamOpportunitySamples > 0 ? Math.Round(100.0 * t.JamActiveSamples / t.JamOpportunitySamples, 1) : -1.0,
                        jamPodUtilPct = t.JamPodSlotsPossibleSum > 0 ? Math.Round(100.0 * t.JamPodSlotsUsedSum / t.JamPodSlotsPossibleSum, 1) : -1.0,
                        lastInRangeJammable = t.LastInRangeJammableCount,
                        lastJamIdleReason = t.LastJamIdleReason,
                        jamIdleReasons = new Dictionary<string, int>(t.JamIdleReasons),
                        jammedTargetCounts = new Dictionary<string, int>(t.JammedTargetCounts),
                        laserTargetLocks = t.LaserTargetLocks,
                        lastLaserThreat = t.LastLaserThreatName,
                        lastLaserAllyTarget = t.LastLaserAllyTarget,
                        assigned = t.AssignedAircraft.Where(a => a != null && !a.disabled).Select(a =>
                        {
                            string pState = "";
                            string atkMode = "";
                            string curTgt = "";
                            float curDist = -1f;
                            try
                            {
                                var p = a.pilots != null && a.pilots.Length > 0 ? a.pilots[0] : null;
                                if (p != null)
                                {
                                    pState = p.GetCurrentState() ?? "";
                                    var stObj = pilotStateField?.GetValue(p);
                                    if (stObj is AIPilotCombatModes cm)
                                    {
                                        atkMode = attackModeField?.GetValue(cm)?.ToString() ?? "";
                                        var ct = currentTargetField?.GetValue(cm) as Unit;
                                        curTgt = ct != null ? (ct.definition?.unitName ?? ct.unitName ?? "") : "";
                                        if (targetDistField != null) curDist = Convert.ToSingle(targetDistField.GetValue(cm));
                                    }
                                }
                            }
                            catch { }

                            int jamPodsTotal = 0;
                            int jamPodsActive = 0;
                            int laserTotal = 0;
                            string turretTgt = "";
                            float powerCharge = -1f;
                            try
                            {
                                var ps = a.GetPowerSupply();
                                if (ps != null) powerCharge = ps.GetCharge();
                            }
                            catch { }

                            var turrets = a.GetComponentsInChildren<Turret>(true);
                            if (turrets != null)
                            {
                                for (int ti = 0; ti < turrets.Length; ti++)
                                {
                                    if (IsLaserTurret(turrets[ti]))
                                    {
                                        var tt = TurretTargetField?.GetValue(turrets[ti]) as Unit;
                                        if (tt != null && !tt.disabled)
                                            turretTgt = $"{tt.GetType().Name}:{tt.definition?.unitName ?? tt.unitName}";
                                    }
                                }
                            }

                            if (a.weaponStations != null)
                            {
                                for (int s = 0; s < a.weaponStations.Count; s++)
                                {
                                    var ws = a.weaponStations[s];
                                    if (ws != null && IsLaserStation(ws)) laserTotal++;
                                    if (ws != null && IsJammerStation(ws) && ws.Weapons != null)
                                    {
                                        for (int w = 0; w < ws.Weapons.Count; w++)
                                        {
                                            if (ws.Weapons[w] is JammingPod jp)
                                            {
                                                jamPodsTotal++;
                                                if (jp.enabled) jamPodsActive++;
                                            }
                                        }
                                    }
                                }
                            }

                            return new
                            {
                                id = a.persistentID.Id,
                                key = a.definition?.jsonKey,
                                name = a.definition?.unitName,
                                alt = Math.Round(a.radarAlt, 0),
                                altMsl = Math.Round(a.GlobalPosition().y, 0),
                                spd = Math.Round(a.speed, 0),
                                pilotState = pState,
                                attackMode = atkMode,
                                currentTarget = curTgt,
                                targetDist = Math.Round(curDist, 0),
                                jamPodsTotal,
                                jamPodsActive,
                                laserTotal,
                                turretTarget = turretTgt,
                                powerCharge = Math.Round(powerCharge, 2),
                                weapons = a.weaponStations != null
                                    ? a.weaponStations.Where(s => s != null && (s.Ammo > 0 || IsJammerStation(s) || IsLaserStation(s)) && s.WeaponInfo != null)
                                        .Select(s => $"{s.WeaponInfo.shortName ?? s.WeaponInfo.weaponName}x{s.Ammo}")
                                        .ToList()
                                    : new List<string>()
                            };
                        }).ToList()
                    }).ToList();

                    var radarSummary = new List<object>();
                    if (UnitRegistry.allUnits != null)
                    {
                        var grouped = UnitRegistry.allUnits
                            .Where(u => u != null && !u.disabled && u.NetworkHQ == hq && (u.radar != null || u.HasRadarEmission()))
                            .GroupBy(u => $"{u.definition?.jsonKey ?? "?"}|{u.definition?.unitName ?? u.unitName ?? "?"}|{u.GetType().Name}")
                            .Select(g =>
                            {
                                var sample = g.First();
                                int wsCount = sample.weaponStations != null ? sample.weaponStations.Count : 0;
                                int maxAmmo = g.Max(x => x.weaponStations != null ? x.weaponStations.Where(s => s != null && !s.Cargo).Sum(s => s.Ammo) : 0);
                                int emitting = g.Count(x => x.HasRadarEmission());
                                return (object)new { key = sample.definition?.jsonKey, name = sample.definition?.unitName, type = sample.GetType().Name, count = g.Count(), emitting, wsCount, maxAmmo };
                            }).ToList();
                        radarSummary.AddRange(grouped);
                    }

                    factions.Add(new
                    {
                        name = hq.faction?.factionName ?? hq.name,
                        funds = Math.Round(hq.factionFunds, 2),
                        airbaseCount = bases.Count,
                        airbases = baseInfo,
                        radarUnits = radarSummary,
                        ticketDetails,
                        snapshot = BuildSnapshotForPlayer(hq, -1)
                    });
                }
            }
            return JsonOk(new { ok = true, ticketCount = _tickets.Count, factions });
        });

        private CommandResponse HandleRemoteRequest(IReadOnlyList<string> args) => RunOnMain(() =>
        {
            // Usage: airsupport-request <factionName> <role> <action> [targetMode=Auto] [flightSize=1] [sourceMode=Auto] [specificKey]
            if (args.Count < 3)
                return JsonOk(new { ok = false, error = "Usage: airsupport-request <faction> <role> <action> [targetMode] [size] [sourceMode] [specificOrAirbase]" });

            string factionName = args[0];
            FactionHQ hq = FactionRegistry.HqFromName(factionName);
            if (hq == null)
                return JsonOk(new { ok = false, error = $"Faction '{factionName}' not found." });

            if (!Enum.TryParse(args[1], true, out SupportRole role))
                return JsonOk(new { ok = false, error = $"Unknown role '{args[1]}'." });
            if (!Enum.TryParse(args[2], true, out SupportAction action))
                return JsonOk(new { ok = false, error = $"Unknown action '{args[2]}'." });

            TargetMode targetMode = TargetMode.Auto;
            if (args.Count >= 4) Enum.TryParse(args[3], true, out targetMode);
            int size = 1;
            if (args.Count >= 5) int.TryParse(args[4], out size);
            SourceMode srcMode = SourceMode.Auto;
            if (args.Count >= 6) Enum.TryParse(args[5], true, out srcMode);

            var payload = new AirSupportRequestPayload
            {
                Role = role,
                Action = action,
                TargetMode = targetMode,
                FlightSize = Mathf.Clamp(size, 1, 4),
                SourceMode = srcMode
            };

            if (args.Count >= 7)
            {
                if (role == SupportRole.Specific)
                    payload.SpecificAircraftKey = args[6];
                else if (targetMode == TargetMode.FriendlyAirbase || targetMode == TargetMode.EnemyAirbase)
                    payload.TargetAirbaseName = args[6];
                else if (role == SupportRole.Logistics && Enum.TryParse(args[6], true, out LogisticsCargoType ct))
                    payload.CargoType = ct;
                else if (Enum.TryParse(args[6], true, out WeaponPreference wp6))
                    payload.WeaponPref = wp6;
            }
            if (args.Count >= 8 && Enum.TryParse(args[7], true, out WeaponPreference wp7))
            {
                payload.WeaponPref = wp7;
            }

            // Pick a reasonable anchor (first friendly airbase center) for headless commands
            var friendlyBases = GetFriendlyAirbasesSortedByDistance(hq, default);
            if (friendlyBases.Count > 0)
            {
                var p = GetAirbasePosition(friendlyBases[0]);
                payload.AnchorX = p.x;
                payload.AnchorY = p.y;
                payload.AnchorZ = p.z;
                payload.HasAnchorPos = true;
            }

            // Create a dummy headless submission path bound directly to hq
            bool ok = SubmitHeadlessRequest(hq, payload, out string msg, out var ticket);
            return JsonOk(new
            {
                ok,
                message = msg,
                factionFundsAfter = Math.Round(hq.factionFunds, 2),
                ticketId = ticket?.TicketId ?? 0,
                callsign = ticket?.Callsign,
                assignedCount = ticket?.AssignedAircraft.Count ?? 0,
                pendingSpawns = ticket?.PendingSpawns ?? 0
            });
        });

        private bool SubmitHeadlessRequest(FactionHQ hq, AirSupportRequestPayload req, out string msg, out AirSupportTicket ticket)
        {
            msg = null;
            ticket = null;
            if (hq == null) { msg = "Null HQ"; return false; }

            // Reuse exact same logic via temporary helper that doesn't require a Player instance
            var fakePlayers = hq.GetPlayers(false);
            if (fakePlayers != null && fakePlayers.Count > 0 && fakePlayers[0] != null)
            {
                return SubmitRequest(fakePlayers[0], req, out msg, out ticket);
            }

            // Headless mission with 0 connected players: execute directly against HQ
            int flightSize = Mathf.Clamp(req.FlightSize, 1, 4);
            GlobalPosition anchor = req.HasAnchorPos ? new GlobalPosition(req.AnchorX, req.AnchorY, req.AnchorZ) : default;
            if ((req.TargetMode == TargetMode.FriendlyAirbase || req.TargetMode == TargetMode.EnemyAirbase) && !string.IsNullOrEmpty(req.TargetAirbaseName))
            {
                var ab = FindAirbaseByName(req.TargetAirbaseName);
                if (ab != null) anchor = GetAirbasePosition(ab);
            }

            WeaponPreference weaponPref = req.Action == SupportAction.LogisticsDeliver ? WeaponPreference.Auto : req.WeaponPref;
            var diverted = req.SourceMode != SourceMode.ScrambleOnly
                ? FindDivertableAircraft(hq, req.Role, req.Action, req.SpecificAircraftKey, req.CargoType, weaponPref, req.SourceMode, anchor, flightSize)
                : new List<Aircraft>();
            int needScramble = req.SourceMode == SourceMode.DivertOnly ? 0 : Math.Max(0, flightSize - diverted.Count);

            AircraftDefinition def = null;
            Airbase launchBase = null;
            if (needScramble > 0 && !TryFindScramblePlan(hq, req.Role, req.Action, req.SpecificAircraftKey, req.CargoType, weaponPref, anchor, out def, out launchBase, out string err))
            {
                if (diverted.Count == 0) { msg = err; return false; }
                needScramble = 0;
            }

            float cost = 0f;
            if (_config.FundingMode.Value != FundingSource.Free)
            {
                foreach (var d in diverted) cost += (d.definition?.value ?? 30f) * _config.DivertCostMultiplier.Value;
                if (needScramble > 0 && def != null) cost += def.value * needScramble * _config.ScrambleCostMultiplier.Value;
            }

            if (cost > 0.01f && hq.factionFunds < cost)
            {
                msg = $"Insufficient faction funds ({hq.factionFunds:F1}M < {cost:F1}M).";
                return false;
            }
            if (cost > 0.01f) hq.AddFunds(-cost);

            int tid = _nextTicketId++;
            ticket = new AirSupportTicket
            {
                TicketId = tid,
                Callsign = $"{AirSupportCatalog.Callsigns[(tid - 1) % AirSupportCatalog.Callsigns.Length]}-{((tid - 1) / AirSupportCatalog.Callsigns.Length) + 1}",
                HQ = hq,
                FactionName = hq.faction?.factionName ?? "",
                RequesterPlayerIndex = -1,
                RequesterName = "HQ",
                Role = req.Role,
                Action = req.Action,
                TargetMode = req.TargetMode,
                SourceMode = req.SourceMode,
                CargoType = req.CargoType,
                WeaponPref = weaponPref,
                SpecificAircraftKey = req.SpecificAircraftKey,
                TargetAirbaseName = req.TargetAirbaseName,
                AnchorPosition = anchor,
                HasAnchorPosition = true,
                CreatedAt = Time.unscaledTime,
                LastProgressTime = Time.unscaledTime,
                LoiterDuration = _config.LoiterDurationSeconds.Value,
                CostPaid = cost,
                Diverted = diverted.Count > 0 && needScramble == 0
            };

            foreach (var d in diverted) AttachAircraftToTicket(ticket, d);

            if (needScramble > 0 && def != null && launchBase != null)
            {
                ticket.SpawnAirbaseName = GetAirbaseDisplayName(launchBase);
                ticket.ChosenAircraftName = def.unitName;
                ticket.ChosenDefinitionKey = def.jsonKey;
                Loadout lo = BuildRoleLoadout(hq, def, req.Role, req.Action, req.CargoType, weaponPref, out float fuel, out string loadoutLabel);
                ticket.ChosenWeaponSummary = loadoutLabel;
                var candidateBases = GetFriendlyAirbasesSortedByDistance(hq, anchor);
                candidateBases.Remove(launchBase);
                candidateBases.Insert(0, launchBase);
                for (int i = 0; i < needScramble; i++)
                {
                    bool launchedSlot = false;
                    for (int b = 0; b < candidateBases.Count; b++)
                    {
                        var ab = candidateBases[b];
                        if (ab == null || ab.disabled || ab.UnitDestroyed()) continue;
                        if (b > 0)
                        {
                            try { if (!ab.CanSpawnAircraft(def)) continue; } catch { continue; }
                        }
                        if (TrySpawnSupportAircraft(ticket, ab, def, default, lo, fuel, i, allowFallback: b == candidateBases.Count - 1))
                        {
                            launchedSlot = true;
                            break;
                        }
                    }
                    if (!launchedSlot)
                        TrySpawnSupportAircraft(ticket, launchBase, def, default, lo, fuel, i, allowFallback: true);
                }
            }
            else if (ticket.AssignedAircraft.Count > 0)
            {
                ticket.ChosenAircraftName = ticket.AssignedAircraft[0].definition?.unitName ?? "Aircraft";
            }

            ticket.RequestedCount = ticket.AssignedAircraft.Count + ticket.PendingSpawns;
            ticket.State = ticket.AssignedAircraft.Count > 0 ? TicketState.EnRoute : TicketState.Scrambling;
            _tickets.Add(ticket);
            msg = $"Dispatched {ticket.Callsign} ({BuildAircraftSummary(ticket)}{(string.IsNullOrEmpty(ticket.ChosenWeaponSummary) ? "" : $" [{ticket.ChosenWeaponSummary}]")}), cost={cost:F1}M";
            return true;
        }

        private CommandResponse HandleRemoteCancel(IReadOnlyList<string> args) => RunOnMain(() =>
        {
            if (args.Count < 1 || !int.TryParse(args[0], out int tid))
                return JsonOk(new { ok = false, error = "Usage: airsupport-cancel <ticketId>" });
            bool ok = CancelTicket(null, tid, out string msg);
            return JsonOk(new { ok, message = msg });
        });
    }
}
