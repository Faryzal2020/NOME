using BepInEx.Configuration;
using UnityEngine;

namespace VariousUtilities
{
    public enum LandingMethod
    {
        Fast = 0,
        Short = 1
    }

    public enum ApproachStylePreference
    {
        Auto = 0,
        Runway = 1,
        Vertical = 2
    }

    internal sealed class VariousUtilitiesConfig
    {
        // UI Drawer
        public ConfigEntry<KeyCode> ToggleDrawerKey { get; }
        public ConfigEntry<bool> StartExpanded { get; }
        public ConfigEntry<bool> ShowCollapsedTab { get; }
        public ConfigEntry<float> PanelWidth { get; }
        public ConfigEntry<float> PanelTopMargin { get; }
        public ConfigEntry<float> PanelBottomMargin { get; }
        public ConfigEntry<bool> PostActionReports { get; }

        // Auto Landing
        public ConfigEntry<KeyCode> ToggleAutoLandKey { get; }
        public ConfigEntry<bool> ToggleAutoLandRequireShift { get; }
        public ConfigEntry<KeyCode> CycleLandingMethodKey { get; }
        public ConfigEntry<bool> CycleLandingMethodRequireShift { get; }
        public ConfigEntry<KeyCode> LandNowKey { get; }
        public ConfigEntry<bool> LandNowRequireShift { get; }
        public ConfigEntry<LandingMethod> DefaultLandingMethod { get; }
        public ConfigEntry<ApproachStylePreference> DefaultApproachStyle { get; }
        public ConfigEntry<float> ForwardViewHalfAngleDeg { get; }
        public ConfigEntry<float> MaxSearchRangeMeters { get; }
        public ConfigEntry<bool> FriendlyAirbasesOnly { get; }
        public ConfigEntry<bool> ShowTargetHudMarker { get; }
        public ConfigEntry<bool> AbortOnManualStick { get; }
        public ConfigEntry<float> ManualAbortDeadzone { get; }
        public ConfigEntry<bool> UseReverseThrustInAir { get; }
        public ConfigEntry<bool> CenterVirtualJoystickOnEngage { get; }

        public VariousUtilitiesConfig(ConfigFile config)
        {
            const string secUi = "1. General UI";
            ToggleDrawerKey = config.Bind(secUi, "ToggleDrawerKey", KeyCode.F7,
                "Toggle the left-side VariousUtilities panel open/closed. Set to None to disable.");
            StartExpanded = config.Bind(secUi, "StartExpanded", false,
                "Open the left-side utilities panel automatically when entering an aircraft.");
            ShowCollapsedTab = config.Bind(secUi, "ShowCollapsedTab", true,
                "Show a compact status tab on the left edge when the panel is collapsed.");
            PanelWidth = config.Bind(secUi, "PanelWidth", 320f,
                new ConfigDescription("Width of the left-side utilities panel in pixels.", new AcceptableValueRange<float>(260f, 440f)));
            PanelTopMargin = config.Bind(secUi, "PanelTopMargin", 95f,
                new ConfigDescription("Top margin of the left-side utilities panel in pixels.", new AcceptableValueRange<float>(20f, 300f)));
            PanelBottomMargin = config.Bind(secUi, "PanelBottomMargin", 70f,
                new ConfigDescription("Bottom margin of the left-side utilities panel in pixels.", new AcceptableValueRange<float>(20f, 300f)));
            PostActionReports = config.Bind(secUi, "PostActionReports", true,
                "Post status messages to the cockpit AircraftActionsReport feed.");

            const string secAutoLand = "2. Auto Landing";
            ToggleAutoLandKey = config.Bind(secAutoLand, "ToggleAutoLandKey", KeyCode.Keypad1,
                "Key to engage or abort Auto Landing on the closest airfield in view ahead (paired with Shift by default: Shift+Numpad 1). Set to None to disable.");
            ToggleAutoLandRequireShift = config.Bind(secAutoLand, "ToggleAutoLandRequireShift", true,
                "Require holding Shift when pressing ToggleAutoLandKey (default: Shift+Numpad 1).");
            CycleLandingMethodKey = config.Bind(secAutoLand, "CycleLandingMethodKey", KeyCode.Keypad2,
                "Key to toggle between Fast Landing and Short Landing (paired with Shift by default: Shift+Numpad 2). Set to None to disable.");
            CycleLandingMethodRequireShift = config.Bind(secAutoLand, "CycleLandingMethodRequireShift", true,
                "Require holding Shift when pressing CycleLandingMethodKey (default: Shift+Numpad 2).");
            LandNowKey = config.Bind(secAutoLand, "LandNowKey", KeyCode.Keypad3,
                "Key to engage or abort Land Now on the earliest landable surface directly ahead (paired with Shift by default: Shift+Numpad 3). Set to None to disable.");
            LandNowRequireShift = config.Bind(secAutoLand, "LandNowRequireShift", true,
                "Require holding Shift when pressing LandNowKey (default: Shift+Numpad 3).");
            DefaultLandingMethod = config.Bind(secAutoLand, "DefaultLandingMethod", LandingMethod.Fast,
                "Default landing method: Fast (quickest approach & touchdown) or Short (minimum touchdown speed & earliest stop).");
            DefaultApproachStyle = config.Bind(secAutoLand, "DefaultApproachStyle", ApproachStylePreference.Auto,
                "Preferred landing style for VTOL-capable aircraft: Auto (vertical for Tarantula/Vagrant/Helos), Runway, or Vertical.");
            ForwardViewHalfAngleDeg = config.Bind(secAutoLand, "ForwardViewHalfAngleDeg", 50f,
                new ConfigDescription("Half-angle (degrees) of the forward view cone in front of the aircraft used to pick the closest airfield.", new AcceptableValueRange<float>(15f, 85f)));
            MaxSearchRangeMeters = config.Bind(secAutoLand, "MaxSearchRangeMeters", 45000f,
                new ConfigDescription("Maximum distance (meters) to scan for an airfield ahead.", new AcceptableValueRange<float>(5000f, 150000f)));
            FriendlyAirbasesOnly = config.Bind(secAutoLand, "FriendlyAirbasesOnly", true,
                "Only auto-select friendly (and neutral) airfields. Disable to allow landing at any airfield.");
            ShowTargetHudMarker = config.Bind(secAutoLand, "ShowTargetHudMarker", true,
                "Draw a subtle HUD diamond marker over the auto-selected airfield in view.");
            AbortOnManualStick = config.Bind(secAutoLand, "AbortOnManualStick", true,
                "Abort Auto Landing if manual pitch/roll stick deflection exceeds ManualAbortDeadzone.");
            ManualAbortDeadzone = config.Bind(secAutoLand, "ManualAbortDeadzone", 0.35f,
                new ConfigDescription("Stick magnitude required to abort Auto Landing.", new AcceptableValueRange<float>(0.15f, 0.85f)));
            UseReverseThrustInAir = config.Bind(secAutoLand, "UseReverseThrustInAir", true,
                "Allow Mercator (and other reverse-thrust jets) to use reverse thrust during approach to bleed speed quickly.");
            CenterVirtualJoystickOnEngage = config.Bind(secAutoLand, "CenterVirtualJoystickOnEngage", true,
                "Recenter the mouse virtual joystick when engaging Auto Landing.");
        }
    }
}
