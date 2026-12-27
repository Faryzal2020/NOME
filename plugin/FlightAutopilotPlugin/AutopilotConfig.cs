using BepInEx.Configuration;
using UnityEngine;

namespace FlightAutopilotPlugin
{
    public enum AltitudeReferenceMode
    {
        MSL = 0,
        AGL = 1
    }

    public enum StickOverrideBehavior
    {
        Disengage = 0,
        CwsRecapture = 1,
        Ignore = 2
    }

    internal sealed class AutopilotConfig
    {
        // Keybinds
        public ConfigEntry<KeyCode> ToggleAltHoldKey { get; }
        public ConfigEntry<KeyCode> ToggleLevelKey { get; }
        public ConfigEntry<KeyCode> ToggleHeadingHoldKey { get; }
        public ConfigEntry<KeyCode> ToggleAltRefModeKey { get; }
        public ConfigEntry<KeyCode> AltitudeUpKey { get; }
        public ConfigEntry<KeyCode> AltitudeDownKey { get; }
        public ConfigEntry<KeyCode> MasterOffKey { get; }
        public ConfigEntry<KeyCode> TogglePanelKey { get; }

        // Behavior
        public ConfigEntry<bool> AutoLevelWithAltHold { get; }
        public ConfigEntry<StickOverrideBehavior> StickOverrideMode { get; }
        public ConfigEntry<float> StickDeadzone { get; }
        public ConfigEntry<bool> CenterVirtualJoystickOnEngage { get; }
        public ConfigEntry<bool> DisengageOnNativeAutoHover { get; }
        public ConfigEntry<bool> EnableAglLookahead { get; }
        public ConfigEntry<bool> ShowHudIndicator { get; }
        public ConfigEntry<bool> ShowHudWhenOff { get; }
        public ConfigEntry<bool> PostActionReportMessages { get; }

        // Altitude Steps & Safety
        public ConfigEntry<float> AltitudeStepMetric { get; }
        public ConfigEntry<float> AltitudeStepImperial { get; }
        public ConfigEntry<float> MinSafeAglPlane { get; }
        public ConfigEntry<float> MinSafeAglHelo { get; }

        // Envelope & Gains
        public ConfigEntry<float> MaxClimbAngleDeg { get; }
        public ConfigEntry<float> MaxDiveAngleDeg { get; }
        public ConfigEntry<float> MaxBankAngleDeg { get; }
        public ConfigEntry<float> PitchGainScale { get; }
        public ConfigEntry<float> RollGainScale { get; }
        public ConfigEntry<float> CollectiveGainScale { get; }
        public ConfigEntry<float> MaxPitchOutput { get; }
        public ConfigEntry<float> MaxRollOutput { get; }

        // UI Position
        public ConfigEntry<float> HudPosX { get; }
        public ConfigEntry<float> HudPosY { get; }

        public AutopilotConfig(ConfigFile config)
        {
            const string secKeys = "1. Keybinds";
            ToggleAltHoldKey = config.Bind(secKeys, "ToggleAltHoldKey", KeyCode.K,
                "Toggle Altitude Hold (captures current altitude). Set to None to disable.");
            ToggleLevelKey = config.Bind(secKeys, "ToggleLevelKey", KeyCode.J,
                "Toggle Auto-Level (wings level; also holds level flight path when ALT is off).");
            ToggleHeadingHoldKey = config.Bind(secKeys, "ToggleHeadingHoldKey", KeyCode.H,
                "Toggle Heading Hold (locks current heading and banks gently to maintain course).");
            ToggleAltRefModeKey = config.Bind(secKeys, "ToggleAltRefModeKey", KeyCode.Semicolon,
                "Switch altitude reference between MSL (Sea Level) and AGL (Radar / Terrain-Following).");
            AltitudeUpKey = config.Bind(secKeys, "AltitudeUpKey", KeyCode.PageUp,
                "Increase target altitude (hold Shift for 5x step, Ctrl for 0.25x fine step).");
            AltitudeDownKey = config.Bind(secKeys, "AltitudeDownKey", KeyCode.PageDown,
                "Decrease target altitude (hold Shift for 5x step, Ctrl for 0.25x fine step).");
            MasterOffKey = config.Bind(secKeys, "MasterOffKey", KeyCode.End,
                "Immediately disengage all autopilot modes.");
            TogglePanelKey = config.Bind(secKeys, "TogglePanelKey", KeyCode.F8,
                "Toggle the interactive Autopilot Control & Tuning panel.");

            const string secBehavior = "2. Behavior";
            AutoLevelWithAltHold = config.Bind(secBehavior, "AutoLevelWithAltHold", true,
                "When engaging Altitude Hold, automatically engage Wings Level if Heading Hold is not active.");
            StickOverrideMode = config.Bind(secBehavior, "StickOverrideMode", StickOverrideBehavior.Disengage,
                "How the autopilot reacts to manual stick deflection beyond StickDeadzone: Disengage turns off the overridden axis, CwsRecapture yields temporarily and captures new altitude/heading on release, Ignore keeps AP authority.");
            StickDeadzone = config.Bind(secBehavior, "StickDeadzone", 0.18f,
                new ConfigDescription("Stick input magnitude required to trigger manual override.", new AcceptableValueRange<float>(0.05f, 0.60f)));
            CenterVirtualJoystickOnEngage = config.Bind(secBehavior, "CenterVirtualJoystickOnEngage", true,
                "Recenter the mouse virtual joystick cursor when engaging autopilot so it does not immediately trip stick override.");
            DisengageOnNativeAutoHover = config.Bind(secBehavior, "DisengageOnNativeAutoHover", true,
                "Automatically disengage plugin autopilot when the aircraft's native Auto-Hover is enabled.");
            EnableAglLookahead = config.Bind(secBehavior, "EnableAglLookahead", true,
                "In AGL (radar) mode, scan terrain ahead along flight path so the aircraft climbs smoothly before ridges.");
            ShowHudIndicator = config.Bind(secBehavior, "ShowHudIndicator", true,
                "Show the compact autopilot HUD status pill while flying.");
            ShowHudWhenOff = config.Bind(secBehavior, "ShowHudWhenOff", false,
                "Keep the compact HUD pill visible even when all autopilot modes are disengaged.");
            PostActionReportMessages = config.Bind(secBehavior, "PostActionReportMessages", true,
                "Show autopilot mode changes in the native cockpit AircraftActionsReport feed.");

            const string secAlt = "3. Altitude & Safety";
            AltitudeStepMetric = config.Bind(secAlt, "AltitudeStepMetric", 100f,
                new ConfigDescription("Target altitude nudge step in meters when Metric units are selected.", new AcceptableValueRange<float>(10f, 1000f)));
            AltitudeStepImperial = config.Bind(secAlt, "AltitudeStepImperial", 500f,
                new ConfigDescription("Target altitude nudge step in feet when Imperial units are selected.", new AcceptableValueRange<float>(50f, 5000f)));
            MinSafeAglPlane = config.Bind(secAlt, "MinSafeAglPlane", 30f,
                new ConfigDescription("Minimum radar altitude (meters) floor for fixed-wing aircraft.", new AcceptableValueRange<float>(5f, 200f)));
            MinSafeAglHelo = config.Bind(secAlt, "MinSafeAglHelo", 8f,
                new ConfigDescription("Minimum radar altitude (meters) floor for helicopters / hover mode.", new AcceptableValueRange<float>(2f, 100f)));

            const string secTuning = "4. Flight Tuning";
            MaxClimbAngleDeg = config.Bind(secTuning, "MaxClimbAngleDeg", 18f,
                new ConfigDescription("Maximum flight path climb angle (degrees) commanded by fixed-wing ALT hold.", new AcceptableValueRange<float>(5f, 45f)));
            MaxDiveAngleDeg = config.Bind(secTuning, "MaxDiveAngleDeg", 15f,
                new ConfigDescription("Maximum flight path dive angle (degrees) commanded by fixed-wing ALT hold.", new AcceptableValueRange<float>(5f, 45f)));
            MaxBankAngleDeg = config.Bind(secTuning, "MaxBankAngleDeg", 28f,
                new ConfigDescription("Maximum bank angle (degrees) commanded by Heading Hold.", new AcceptableValueRange<float>(10f, 60f)));
            PitchGainScale = config.Bind(secTuning, "PitchGainScale", 1.0f,
                new ConfigDescription("Multiplier for pitch / altitude-hold responsiveness.", new AcceptableValueRange<float>(0.3f, 2.5f)));
            RollGainScale = config.Bind(secTuning, "RollGainScale", 1.0f,
                new ConfigDescription("Multiplier for roll / wing-level responsiveness.", new AcceptableValueRange<float>(0.3f, 2.5f)));
            CollectiveGainScale = config.Bind(secTuning, "CollectiveGainScale", 1.0f,
                new ConfigDescription("Multiplier for helicopter / VTOL collective altitude-hold responsiveness.", new AcceptableValueRange<float>(0.3f, 2.5f)));
            MaxPitchOutput = config.Bind(secTuning, "MaxPitchOutput", 0.65f,
                new ConfigDescription("Maximum normalized pitch stick command [-1..1] the autopilot may apply.", new AcceptableValueRange<float>(0.2f, 1.0f)));
            MaxRollOutput = config.Bind(secTuning, "MaxRollOutput", 0.75f,
                new ConfigDescription("Maximum normalized roll stick command [-1..1] the autopilot may apply.", new AcceptableValueRange<float>(0.2f, 1.0f)));

            const string secUi = "5. HUD Layout";
            HudPosX = config.Bind(secUi, "HudPosX", -1f,
                "HUD status pill X position (-1 = auto top-center).");
            HudPosY = config.Bind(secUi, "HudPosY", 58f,
                "HUD status pill Y position from top of screen.");
        }
    }
}
