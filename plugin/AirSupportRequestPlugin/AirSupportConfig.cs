using BepInEx.Configuration;
using UnityEngine;

namespace AirSupportRequestPlugin
{
    public enum FundingSource
    {
        FactionFunds = 0,
        PlayerAllocation = 1,
        Free = 2
    }

    public sealed class AirSupportConfig
    {
        // 1. Economy & Sourcing
        public ConfigEntry<FundingSource> FundingMode { get; }
        public ConfigEntry<float> ScrambleCostMultiplier { get; }
        public ConfigEntry<float> DivertCostMultiplier { get; }
        public ConfigEntry<bool> RespectRestrictedAircraft { get; }
        public ConfigEntry<bool> RespectAircraftSupply { get; }
        public ConfigEntry<bool> AllowAirSpawnFallback { get; }

        // 2. Limits & Cooldowns
        public ConfigEntry<int> MaxActiveRequestsPerPlayer { get; }
        public ConfigEntry<int> MaxActiveRequestsPerFaction { get; }
        public ConfigEntry<float> StandardCooldownSeconds { get; }
        public ConfigEntry<float> HeavyCooldownSeconds { get; }
        public ConfigEntry<float> LoiterDurationSeconds { get; }
        public ConfigEntry<bool> StrictTargetFocus { get; }

        // 3. UI, HUD & Hotkeys
        public ConfigEntry<bool> ShowHudMarkers { get; }
        public ConfigEntry<bool> PostRadioReports { get; }
        public ConfigEntry<KeyCode> QuickEscortKey { get; }
        public ConfigEntry<KeyCode> QuickStrikeKey { get; }
        public ConfigEntry<bool> RequireShiftForHotkeys { get; }

        public AirSupportConfig(ConfigFile config)
        {
            const string secEcon = "1. Economy & Sourcing";
            FundingMode = config.Bind(secEcon, "FundingMode", FundingSource.FactionFunds,
                "Where fresh scramble requisition costs are deducted from: FactionFunds (default), PlayerAllocation, or Free.");
            ScrambleCostMultiplier = config.Bind(secEcon, "ScrambleCostMultiplier", 1.0f,
                new ConfigDescription("Multiplier applied to aircraft value when scrambling a fresh AI sortie.", new AcceptableValueRange<float>(0f, 3f)));
            DivertCostMultiplier = config.Bind(secEcon, "DivertCostMultiplier", 0.0f,
                new ConfigDescription("Multiplier applied to aircraft value when diverting an already-airborne friendly AI.", new AcceptableValueRange<float>(0f, 1f)));
            RespectRestrictedAircraft = config.Bind(secEcon, "RespectRestrictedAircraft", true,
                "Respect FactionHQ.restrictedAircraft when choosing airframes for roles or specific requests.");
            RespectAircraftSupply = config.Bind(secEcon, "RespectAircraftSupply", false,
                "If true, fresh scrambles require FactionHQ.AircraftSupply > 0 when supply tracking is active for that aircraft.");
            AllowAirSpawnFallback = config.Bind(secEcon, "AllowAirSpawnFallback", false,
                "If true and all friendly hangars are busy/destroyed, allow spawning air support airborne near a friendly airbase.");

            const string secLimits = "2. Limits & Behavior";
            MaxActiveRequestsPerPlayer = config.Bind(secLimits, "MaxActiveRequestsPerPlayer", 3,
                new ConfigDescription("Maximum simultaneous active air support requests per player.", new AcceptableValueRange<int>(1, 10)));
            MaxActiveRequestsPerFaction = config.Bind(secLimits, "MaxActiveRequestsPerFaction", 8,
                new ConfigDescription("Maximum simultaneous active air support requests per faction.", new AcceptableValueRange<int>(1, 24)));
            StandardCooldownSeconds = config.Bind(secLimits, "StandardCooldownSeconds", 25f,
                new ConfigDescription("Per-role cooldown (seconds) for CAP, CAS, SEAD, and Logistics.", new AcceptableValueRange<float>(0f, 300f)));
            HeavyCooldownSeconds = config.Bind(secLimits, "HeavyCooldownSeconds", 50f,
                new ConfigDescription("Per-role cooldown (seconds) for Bomber, Anti-Ship, EW, and Specific Heavy requests.", new AcceptableValueRange<float>(0f, 600f)));
            LoiterDurationSeconds = config.Bind(secLimits, "LoiterDurationSeconds", 240f,
                new ConfigDescription("Default on-station duration (seconds) for CAP Area, Escort, EW Jam, and Recon tasks.", new AcceptableValueRange<float>(30f, 1200f)));
            StrictTargetFocus = config.Bind(secLimits, "StrictTargetFocus", true,
                "When a specific target or airbase is requested, prevent tasked AI from diverting missiles/bombs to unrelated nearby units.");

            const string secUi = "3. UI & Hotkeys";
            ShowHudMarkers = config.Bind(secUi, "ShowHudMarkers", true,
                "Draw subtle HUD tactical markers over aircraft currently assigned to your air support requests.");
            PostRadioReports = config.Bind(secUi, "PostRadioReports", true,
                "Post air support radio acknowledgements and status callouts to the cockpit AircraftActionsReport feed.");
            QuickEscortKey = config.Bind(secUi, "QuickEscortKey", KeyCode.Keypad4,
                "Emergency hotkey to request CAP Escort on your aircraft (paired with Shift by default: Shift+Numpad 4). Set None to disable.");
            QuickStrikeKey = config.Bind(secUi, "QuickStrikeKey", KeyCode.Keypad5,
                "Quick hotkey to request your currently selected offensive role/action on your locked target (default: Shift+Numpad 5). Set None to disable.");
            RequireShiftForHotkeys = config.Bind(secUi, "RequireShiftForHotkeys", true,
                "Require holding Shift when pressing QuickEscortKey or QuickStrikeKey.");
        }
    }
}
