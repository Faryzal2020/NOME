using System;
using System.Collections.Generic;
using UnityEngine;

namespace AirSupportRequestPlugin
{
    public enum SupportRole
    {
        CAP = 0,
        CAS = 1,
        SEAD = 2,
        EW = 3,
        Bomber = 4,
        AntiShip = 5,
        Logistics = 6,
        Specific = 7,
        Laser = 8
    }

    public enum SupportAction
    {
        Strike = 0,
        Sead = 1,
        Escort = 2,
        CapArea = 3,
        Intercept = 4,
        JamEw = 5,
        Recon = 6,
        LogisticsDeliver = 7,
        LaserDefense = 8
    }

    public enum TargetMode
    {
        Auto = 0,
        Locked = 1,
        SelfOrPosition = 2,
        FriendlyAirbase = 3,
        EnemyAirbase = 4
    }

    public enum SourceMode
    {
        Auto = 0,
        DivertOnly = 1,
        ScrambleOnly = 2
    }

    public enum LogisticsCargoType
    {
        Auto = 0,
        Rearm = 1,
        Repair = 2,
        Troops = 3,
        CombatVehicle = 4,
        Radar = 5,
        Drones = 6
    }

    public enum WeaponPreference
    {
        Auto = 0,
        Bombs = 1,
        GlideBombs = 2,
        CruiseMissiles = 3,
        Ballistic = 4,
        BunkerBuster = 5,
        ClusterBombs = 6,
        AGM = 7,
        Rockets = 8,
        Guns = 9,
        AntiShip = 10,
        AntiRadar = 11,
        Jammer = 12,
        RadarAAM = 13,
        IrAAM = 14,
        Nuclear = 15
    }

    public enum TicketState
    {
        Scrambling = 0,
        EnRoute = 1,
        OnStation = 2,
        Rtb = 3,
        Completed = 4,
        Failed = 5,
        Cancelled = 6
    }

    public enum WireCommandKind
    {
        SubmitRequest = 0,
        RetargetTicket = 1,
        CancelTicket = 2,
        SyncPull = 3
    }

    public enum WireServerKind
    {
        StateSnapshot = 0,
        RadioNotice = 1
    }

    [Serializable]
    public sealed class AirSupportRequestPayload
    {
        public SupportRole Role;
        public SupportAction Action;
        public TargetMode TargetMode;
        public SourceMode SourceMode;
        public LogisticsCargoType CargoType;
        public WeaponPreference WeaponPref;
        public string SpecificAircraftKey;
        public int FlightSize = 1;
        public List<uint> TargetUnitIds = new List<uint>();
        public string TargetAirbaseName;
        public float AnchorX;
        public float AnchorY;
        public float AnchorZ;
        public bool HasAnchorPos;
    }

    [Serializable]
    public sealed class AirSupportClientCommand
    {
        public WireCommandKind Kind;
        public int TicketId;
        public AirSupportRequestPayload Request;
        public List<uint> RetargetUnitIds;
        public string RetargetAirbaseName;
        public TargetMode RetargetMode;
        public float AnchorX;
        public float AnchorY;
        public float AnchorZ;
        public bool HasAnchorPos;
    }

    [Serializable]
    public sealed class AirSupportTicketSnapshot
    {
        public int TicketId;
        public int RequesterPlayerIndex;
        public string RequesterName;
        public string Callsign;
        public SupportRole Role;
        public SupportAction Action;
        public WeaponPreference WeaponPref;
        public TargetMode TargetMode;
        public TicketState State;
        public string AircraftSummary;
        public string WeaponSummary;
        public string TargetSummary;
        public string StatusNote;
        public int RequestedCount;
        public int AliveCount;
        public int PendingCount;
        public float DistanceMeters;
        public float EtaSeconds;
        public float CostPaid;
        public bool Diverted;
        public List<uint> AssignedAircraftIds = new List<uint>();
        public float AnchorX;
        public float AnchorY;
        public float AnchorZ;
    }

    [Serializable]
    public sealed class AirSupportStateSnapshot
    {
        public bool HostHasMod = true;
        public string FactionName;
        public float FactionFunds;
        public int ActiveFactionTickets;
        public int MaxFactionTickets;
        public int MaxPlayerTickets;
        public FundingSource FundingMode;
        public float ScrambleCostMultiplier;
        public float DivertCostMultiplier;
        public Dictionary<int, float> RoleCooldownRemaining = new Dictionary<int, float>();
        public List<AirSupportTicketSnapshot> Tickets = new List<AirSupportTicketSnapshot>();
    }

    [Serializable]
    public sealed class AirSupportRadioNotice
    {
        public string Message;
        public bool IsError;
        public float Duration = 4.5f;
    }

    [Serializable]
    public sealed class AirSupportServerEnvelope
    {
        public WireServerKind Kind;
        public AirSupportStateSnapshot Snapshot;
        public AirSupportRadioNotice Notice;
    }

    public static class AirSupportCatalog
    {
        public static readonly SupportRole[] AllRoles =
        {
            SupportRole.CAP,
            SupportRole.CAS,
            SupportRole.SEAD,
            SupportRole.EW,
            SupportRole.Bomber,
            SupportRole.AntiShip,
            SupportRole.Logistics,
            SupportRole.Laser
        };

        private static readonly Dictionary<SupportRole, SupportAction[]> RoleActions =
            new Dictionary<SupportRole, SupportAction[]>
            {
                { SupportRole.CAP, new[] { SupportAction.Escort, SupportAction.CapArea, SupportAction.Intercept } },
                { SupportRole.CAS, new[] { SupportAction.Strike, SupportAction.Sead, SupportAction.Escort } },
                { SupportRole.SEAD, new[] { SupportAction.Sead, SupportAction.Strike } },
                { SupportRole.EW, new[] { SupportAction.JamEw, SupportAction.Recon, SupportAction.Escort, SupportAction.Sead } },
                { SupportRole.Bomber, new[] { SupportAction.Strike, SupportAction.Sead } },
                { SupportRole.AntiShip, new[] { SupportAction.Strike } },
                { SupportRole.Logistics, new[] { SupportAction.LogisticsDeliver } },
                { SupportRole.Laser, new[] { SupportAction.LaserDefense } },
                { SupportRole.Specific, new[] { SupportAction.Strike, SupportAction.Sead, SupportAction.Escort, SupportAction.CapArea, SupportAction.Intercept, SupportAction.JamEw, SupportAction.Recon, SupportAction.LogisticsDeliver, SupportAction.LaserDefense } }
            };

        // Ordered by role preference (best fit first, verified against schemas/encyclopedia.json)
        private static readonly Dictionary<SupportRole, string[]> RoleAircraftKeys =
            new Dictionary<SupportRole, string[]>
            {
                { SupportRole.CAP, new[] { "Fighter1", "SmallFighter1", "Multirole1", "VTOLTrainer1", "trainer" } },
                { SupportRole.CAS, new[] { "CAS1", "AttackHelo1", "trainer", "VTOLTrainer1", "COIN", "UCAV1", "Multirole1" } },
                { SupportRole.SEAD, new[] { "EW1", "Multirole1", "SmallFighter1", "CAS1", "FastBomber1", "VTOLTrainer1", "trainer" } },
                { SupportRole.EW, new[] { "EW1", "FastBomber1", "UCAV1", "trainer", "COIN" } },
                { SupportRole.Bomber, new[] { "Darkreach", "FastBomber1", "Multirole1", "CAS1" } },
                { SupportRole.AntiShip, new[] { "Darkreach", "FastBomber1", "Multirole1", "CAS1", "trainer" } },
                { SupportRole.Logistics, new[] { "UtilityHelo1", "QuadVTOL1", "CargoJet1" } },
                { SupportRole.Laser, new[] { "EW1", "CargoJet1" } }
            };

        public static readonly string[] Callsigns =
        {
            "Viper", "Reaper", "Hammer", "Raven", "Spectre", "Talon",
            "Gryphon", "Banshee", "Anvil", "Atlas", "Valkyrie", "Nomad"
        };

        public static SupportAction[] GetValidActions(SupportRole role, AircraftDefinition specificDef = null)
        {
            if (role == SupportRole.Specific && specificDef != null)
            {
                string key = specificDef.jsonKey ?? "";
                if (string.Equals(key, "CargoJet1", StringComparison.OrdinalIgnoreCase))
                    return new[] { SupportAction.LogisticsDeliver, SupportAction.LaserDefense, SupportAction.Strike, SupportAction.Escort };
                if (IsLogisticsKey(key))
                    return new[] { SupportAction.LogisticsDeliver, SupportAction.Strike, SupportAction.Escort };
                if (string.Equals(key, "EW1", StringComparison.OrdinalIgnoreCase))
                    return new[] { SupportAction.JamEw, SupportAction.LaserDefense, SupportAction.Sead, SupportAction.Recon, SupportAction.Escort };
                if (string.Equals(key, "Darkreach", StringComparison.OrdinalIgnoreCase))
                    return new[] { SupportAction.Strike, SupportAction.Sead };
                if (string.Equals(key, "FastBomber1", StringComparison.OrdinalIgnoreCase))
                    return new[] { SupportAction.Strike, SupportAction.Sead, SupportAction.JamEw };
                if (string.Equals(key, "Fighter1", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(key, "SmallFighter1", StringComparison.OrdinalIgnoreCase))
                    return new[] { SupportAction.Escort, SupportAction.CapArea, SupportAction.Intercept, SupportAction.Sead, SupportAction.Strike };
                if (string.Equals(key, "UCAV1", StringComparison.OrdinalIgnoreCase))
                    return new[] { SupportAction.Recon, SupportAction.Strike, SupportAction.Sead };
            }

            return RoleActions.TryGetValue(role, out var actions)
                ? actions
                : new[] { SupportAction.Strike };
        }

        public static bool IsActionValidForRole(SupportRole role, SupportAction action, AircraftDefinition specificDef = null)
        {
            var valid = GetValidActions(role, specificDef);
            for (int i = 0; i < valid.Length; i++)
            {
                if (valid[i] == action) return true;
            }
            return false;
        }

        public static string[] GetCandidateAircraftKeys(SupportRole role, LogisticsCargoType cargoType = LogisticsCargoType.Auto)
        {
            if (role == SupportRole.Logistics)
            {
                switch (cargoType)
                {
                    case LogisticsCargoType.Drones:
                        return new[] { "CargoJet1", "QuadVTOL1", "UtilityHelo1" };
                    case LogisticsCargoType.CombatVehicle:
                    case LogisticsCargoType.Radar:
                        return new[] { "QuadVTOL1", "CargoJet1", "UtilityHelo1" };
                    case LogisticsCargoType.Troops:
                    case LogisticsCargoType.Rearm:
                    case LogisticsCargoType.Repair:
                    default:
                        return new[] { "UtilityHelo1", "QuadVTOL1", "CargoJet1" };
                }
            }

            return RoleAircraftKeys.TryGetValue(role, out var keys)
                ? keys
                : Array.Empty<string>();
        }

        public static bool IsLogisticsKey(string jsonKey)
        {
            if (string.IsNullOrEmpty(jsonKey)) return false;
            return string.Equals(jsonKey, "UtilityHelo1", StringComparison.OrdinalIgnoreCase)
                || string.Equals(jsonKey, "QuadVTOL1", StringComparison.OrdinalIgnoreCase)
                || string.Equals(jsonKey, "CargoJet1", StringComparison.OrdinalIgnoreCase);
        }

        public static bool IsHeavyRole(SupportRole role, string specificKey = null)
        {
            if (role == SupportRole.Bomber || role == SupportRole.AntiShip || role == SupportRole.EW || role == SupportRole.Laser)
                return true;
            if (role == SupportRole.Specific && !string.IsNullOrEmpty(specificKey))
            {
                return string.Equals(specificKey, "Darkreach", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(specificKey, "FastBomber1", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(specificKey, "CargoJet1", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(specificKey, "EW1", StringComparison.OrdinalIgnoreCase);
            }
            return false;
        }

        public static bool IsDefensiveOrFriendlyAction(SupportAction action)
        {
            return action == SupportAction.Escort
                || action == SupportAction.CapArea
                || action == SupportAction.LogisticsDeliver
                || action == SupportAction.LaserDefense;
        }

        public static string GetRoleShortLabel(SupportRole role)
        {
            switch (role)
            {
                case SupportRole.CAP: return "CAP";
                case SupportRole.CAS: return "CAS";
                case SupportRole.SEAD: return "SEAD";
                case SupportRole.EW: return "EW";
                case SupportRole.Bomber: return "BOMB";
                case SupportRole.AntiShip: return "A-SHIP";
                case SupportRole.Logistics: return "LOGI";
                case SupportRole.Laser: return "LASER";
                case SupportRole.Specific: return "UNIT";
                default: return role.ToString();
            }
        }

        public static string GetActionLabel(SupportAction action)
        {
            switch (action)
            {
                case SupportAction.Strike: return "Strike";
                case SupportAction.Sead: return "SEAD";
                case SupportAction.Escort: return "Escort";
                case SupportAction.CapArea: return "CAP Area";
                case SupportAction.Intercept: return "Intercept";
                case SupportAction.JamEw: return "Jam EW";
                case SupportAction.Recon: return "Recon";
                case SupportAction.LogisticsDeliver: return "Deliver";
                case SupportAction.LaserDefense: return "Laser Def";
                default: return action.ToString();
            }
        }

        public static string GetCargoLabel(LogisticsCargoType cargo)
        {
            switch (cargo)
            {
                case LogisticsCargoType.Auto: return "Auto";
                case LogisticsCargoType.Rearm: return "Rearm";
                case LogisticsCargoType.Repair: return "Repair";
                case LogisticsCargoType.Troops: return "Troops";
                case LogisticsCargoType.CombatVehicle: return "AFV/Armor";
                case LogisticsCargoType.Radar: return "Radar";
                case LogisticsCargoType.Drones: return "UCAVs";
                default: return cargo.ToString();
            }
        }

        public static string GetWeaponLabel(WeaponPreference pref)
        {
            switch (pref)
            {
                case WeaponPreference.Auto: return "Auto";
                case WeaponPreference.Bombs: return "Bombs";
                case WeaponPreference.GlideBombs: return "Glide";
                case WeaponPreference.CruiseMissiles: return "Cruise";
                case WeaponPreference.Ballistic: return "Ballistic";
                case WeaponPreference.BunkerBuster: return "Bunker";
                case WeaponPreference.ClusterBombs: return "Cluster";
                case WeaponPreference.AGM: return "AGM";
                case WeaponPreference.Rockets: return "Rockets";
                case WeaponPreference.Guns: return "Guns";
                case WeaponPreference.AntiShip: return "AShM";
                case WeaponPreference.AntiRadar: return "ARAD";
                case WeaponPreference.Jammer: return "Jam/ECM";
                case WeaponPreference.RadarAAM: return "BVR/ARH";
                case WeaponPreference.IrAAM: return "IR AAM";
                case WeaponPreference.Nuclear: return "Nuclear";
                default: return pref.ToString();
            }
        }

        public static WeaponPreference[] GetCandidateWeaponsForRoleAction(SupportRole role, SupportAction action)
        {
            if (action == SupportAction.LogisticsDeliver || action == SupportAction.LaserDefense)
                return new[] { WeaponPreference.Auto };

            if (role == SupportRole.Specific)
            {
                switch (action)
                {
                    case SupportAction.Escort:
                    case SupportAction.CapArea:
                    case SupportAction.Intercept:
                        return new[] { WeaponPreference.Auto, WeaponPreference.RadarAAM, WeaponPreference.IrAAM, WeaponPreference.Guns };
                    case SupportAction.Sead:
                        return new[] { WeaponPreference.Auto, WeaponPreference.AntiRadar, WeaponPreference.GlideBombs, WeaponPreference.CruiseMissiles, WeaponPreference.AGM, WeaponPreference.Jammer };
                    case SupportAction.JamEw:
                    case SupportAction.Recon:
                        return new[] { WeaponPreference.Auto, WeaponPreference.Jammer, WeaponPreference.AntiRadar, WeaponPreference.RadarAAM };
                    default:
                        return new[]
                        {
                            WeaponPreference.Auto,
                            WeaponPreference.Bombs, WeaponPreference.GlideBombs, WeaponPreference.CruiseMissiles,
                            WeaponPreference.Ballistic, WeaponPreference.BunkerBuster, WeaponPreference.ClusterBombs,
                            WeaponPreference.AGM, WeaponPreference.Rockets, WeaponPreference.AntiShip,
                            WeaponPreference.AntiRadar, WeaponPreference.Guns, WeaponPreference.Nuclear
                        };
                }
            }

            switch (action)
            {
                case SupportAction.Escort:
                case SupportAction.CapArea:
                case SupportAction.Intercept:
                    return new[] { WeaponPreference.Auto, WeaponPreference.RadarAAM, WeaponPreference.IrAAM };

                case SupportAction.Sead:
                    if (role == SupportRole.Bomber)
                        return new[] { WeaponPreference.Auto, WeaponPreference.AntiRadar, WeaponPreference.CruiseMissiles, WeaponPreference.GlideBombs, WeaponPreference.Bombs };
                    if (role == SupportRole.CAS)
                        return new[] { WeaponPreference.Auto, WeaponPreference.AntiRadar, WeaponPreference.AGM, WeaponPreference.GlideBombs, WeaponPreference.Rockets };
                    return new[] { WeaponPreference.Auto, WeaponPreference.AntiRadar, WeaponPreference.Jammer, WeaponPreference.GlideBombs, WeaponPreference.CruiseMissiles };

                case SupportAction.JamEw:
                case SupportAction.Recon:
                    return new[] { WeaponPreference.Auto, WeaponPreference.Jammer, WeaponPreference.AntiRadar };

                case SupportAction.Strike:
                default:
                    if (role == SupportRole.Bomber)
                        return new[] { WeaponPreference.Auto, WeaponPreference.Bombs, WeaponPreference.GlideBombs, WeaponPreference.CruiseMissiles, WeaponPreference.Ballistic, WeaponPreference.BunkerBuster, WeaponPreference.Nuclear };
                    if (role == SupportRole.AntiShip)
                        return new[] { WeaponPreference.Auto, WeaponPreference.AntiShip, WeaponPreference.CruiseMissiles, WeaponPreference.Ballistic, WeaponPreference.GlideBombs, WeaponPreference.AGM };
                    if (role == SupportRole.SEAD)
                        return new[] { WeaponPreference.Auto, WeaponPreference.AntiRadar, WeaponPreference.GlideBombs, WeaponPreference.CruiseMissiles, WeaponPreference.Bombs };
                    // CAS
                    return new[] { WeaponPreference.Auto, WeaponPreference.AGM, WeaponPreference.Rockets, WeaponPreference.Bombs, WeaponPreference.GlideBombs, WeaponPreference.ClusterBombs, WeaponPreference.Guns };
            }
        }

        public static bool IsDedicatedBomberKey(string jsonKey)
        {
            if (string.IsNullOrEmpty(jsonKey)) return false;
            return string.Equals(jsonKey, "Darkreach", StringComparison.OrdinalIgnoreCase)
                || string.Equals(jsonKey, "FastBomber1", StringComparison.OrdinalIgnoreCase);
        }

        public static string GetStateLabel(TicketState state)
        {
            switch (state)
            {
                case TicketState.Scrambling: return "SCRAMBLING";
                case TicketState.EnRoute: return "EN ROUTE";
                case TicketState.OnStation: return "ON STATION";
                case TicketState.Rtb: return "RTB";
                case TicketState.Completed: return "COMPLETE";
                case TicketState.Failed: return "LOST";
                case TicketState.Cancelled: return "CANCELLED";
                default: return state.ToString().ToUpperInvariant();
            }
        }

        public static string FormatDistance(float meters)
        {
            if (meters <= 0f || float.IsNaN(meters) || float.IsInfinity(meters))
                return "--";
            if (meters >= 1000f)
                return $"{meters * 0.001f:F1}km";
            return $"{Mathf.RoundToInt(meters)}m";
        }

        public static string FormatEta(float seconds)
        {
            if (seconds <= 1f || float.IsNaN(seconds) || float.IsInfinity(seconds))
                return "now";
            if (seconds < 60f)
                return $"{Mathf.RoundToInt(seconds)}s";
            int mins = Mathf.FloorToInt(seconds / 60f);
            int secs = Mathf.RoundToInt(seconds % 60f);
            return $"{mins}m{secs:D2}s";
        }

        public static string FormatFunds(float funds)
        {
            if (Mathf.Abs(funds) >= 1000f)
                return $"${funds * 0.001f:F2}B";
            return $"${funds:F1}M";
        }
    }
}
