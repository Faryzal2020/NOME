using UnityEngine;

namespace VariousUtilities
{
    /// <summary>
    /// Contract for any utility tool hosted inside the VariousUtilities left-side scrollable drawer.
    /// External BepInEx plugins can implement this interface and register via VariousUtilitiesPlugin.RegisterTool.
    /// </summary>
    public interface IUtilityTool
    {
        string Id { get; }
        string DisplayName { get; }
        string ShortBadge { get; }
        bool IsActive { get; }
        bool IsExpanded { get; set; }

        /// <summary>
        /// Compact status text shown when the left drawer is collapsed (return null/empty if nothing to display).
        /// </summary>
        string GetCompactStatus();

        /// <summary>
        /// Called every Unity Update when the local player is flying a controllable aircraft.
        /// </summary>
        void OnUpdate(Aircraft aircraft, Pilot pilot, bool uiDrawerOpen);

        /// <summary>
        /// Called from Harmony Postfix on PilotPlayerState.PlayerAxisControls (every FixedUpdate).
        /// Returns true if this tool already invoked aircraft.FilterInputs() (via aircraft.autopilot),
        /// so the duplicate FilterInputs() call in PilotPlayerState.FixedUpdateState is skipped.
        /// </summary>
        bool OnFixedFlightControl(PilotPlayerState playerState, Pilot pilot, bool uiDrawerOpen);

        /// <summary>
        /// Called from Harmony Postfix on PilotPlayerState.PlayerControls / PlayerThrottleAxis1Controls (Update).
        /// Allows active tools to maintain throttle, brake, and customAxis1 cleanly across Update frames.
        /// </summary>
        void OnPostPlayerControls(PilotPlayerState playerState, Pilot pilot);

        /// <summary>
        /// Called when leaving PilotPlayerState (eject, respawn, menu, death).
        /// </summary>
        void OnLeavePlayerState(PilotPlayerState playerState);

        /// <summary>
        /// Handle a key press routed from the plugin input manager. Returns true if consumed.
        /// </summary>
        bool HandleHotkey(KeyCode key, bool shift, bool ctrl, Aircraft aircraft, Pilot pilot);

        /// <summary>
        /// Render the tool's controls inside its collapsible card in the left-side scroll view.
        /// </summary>
        void DrawToolUI(UtilityUiSkin skin, Aircraft aircraft, Pilot pilot);

        /// <summary>
        /// Optional lightweight HUD overlay (e.g. target airfield bracket) rendered in OnGUI while flying.
        /// </summary>
        void DrawHudOverlay(UtilityUiSkin skin, Aircraft aircraft, Pilot pilot);

        /// <summary>
        /// Immediately disengage and clean up any active state.
        /// </summary>
        void Reset(bool silent, string reason = null);
    }

    /// <summary>
    /// Optional interface for IUtilityTool implementations that register custom hotkeys
    /// to be polled by VariousUtilitiesUI's unified New Input System + Legacy + IMGUI input router.
    /// </summary>
    public interface IUtilityToolHotkeyProvider
    {
        System.Collections.Generic.IEnumerable<KeyCode> GetRegisteredHotkeys();
    }

    public sealed class UtilityUiSkin
    {
        public GUIStyle WindowStyle;
        public GUIStyle CardStyle;
        public GUIStyle CardHeaderBtnStyle;
        public GUIStyle CardHeaderActiveBtnStyle;
        public GUIStyle TitleStyle;
        public GUIStyle SectionLabelStyle;
        public GUIStyle BodyStyle;
        public GUIStyle MutedStyle;
        public GUIStyle WarnStyle;
        public GUIStyle ActiveTagStyle;
        public GUIStyle BtnOffStyle;
        public GUIStyle BtnOnStyle;
        public GUIStyle BtnAccentStyle;
        public GUIStyle BtnWarnStyle;
        public GUIStyle BtnDangerStyle;
        public GUIStyle CollapsedTabStyle;
        public GUIStyle HudMarkerLabelStyle;

        private Texture2D _windowBg;
        private Texture2D _cardBg;
        private Texture2D _headerBg;
        private Texture2D _headerActiveBg;
        private Texture2D _btnOffBg;
        private Texture2D _btnOnBg;
        private Texture2D _btnAccentBg;
        private Texture2D _btnWarnBg;
        private Texture2D _btnDangerBg;
        private Texture2D _tabBg;
        private bool _initialized;

        public void EnsureInitialized()
        {
            if (_initialized)
                return;

            _windowBg = MakeTex(new Color(0.05f, 0.08f, 0.07f, 0.92f));
            _cardBg = MakeTex(new Color(0.09f, 0.13f, 0.12f, 0.94f));
            _headerBg = MakeTex(new Color(0.13f, 0.18f, 0.17f, 0.98f));
            _headerActiveBg = MakeTex(new Color(0.11f, 0.34f, 0.22f, 0.98f));
            _btnOffBg = MakeTex(new Color(0.17f, 0.21f, 0.20f, 0.96f));
            _btnOnBg = MakeTex(new Color(0.13f, 0.46f, 0.25f, 0.98f));
            _btnAccentBg = MakeTex(new Color(0.14f, 0.34f, 0.50f, 0.98f));
            _btnWarnBg = MakeTex(new Color(0.56f, 0.36f, 0.08f, 0.98f));
            _btnDangerBg = MakeTex(new Color(0.60f, 0.15f, 0.15f, 0.98f));
            _tabBg = MakeTex(new Color(0.04f, 0.09f, 0.07f, 0.80f));

            WindowStyle = new GUIStyle(GUI.skin.box)
            {
                padding = new RectOffset(8, 8, 8, 8),
                margin = new RectOffset(0, 0, 0, 0)
            };
            WindowStyle.normal.background = _windowBg;

            CardStyle = new GUIStyle(GUI.skin.box)
            {
                padding = new RectOffset(7, 7, 6, 7),
                margin = new RectOffset(0, 0, 4, 4)
            };
            CardStyle.normal.background = _cardBg;

            CardHeaderBtnStyle = MakeButtonStyle(_headerBg, new Color(0.84f, 0.96f, 0.89f), TextAnchor.MiddleLeft, 12);
            CardHeaderBtnStyle.padding = new RectOffset(8, 8, 5, 5);

            CardHeaderActiveBtnStyle = MakeButtonStyle(_headerActiveBg, Color.white, TextAnchor.MiddleLeft, 12);
            CardHeaderActiveBtnStyle.padding = new RectOffset(8, 8, 5, 5);

            TitleStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 13,
                fontStyle = FontStyle.Bold,
                alignment = TextAnchor.MiddleLeft
            };
            TitleStyle.normal.textColor = new Color(0.56f, 0.98f, 0.72f);

            SectionLabelStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                fontStyle = FontStyle.Bold
            };
            SectionLabelStyle.normal.textColor = new Color(0.74f, 0.94f, 0.83f);

            BodyStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                wordWrap = true
            };
            BodyStyle.normal.textColor = new Color(0.88f, 0.93f, 0.90f);

            MutedStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 10,
                wordWrap = true
            };
            MutedStyle.normal.textColor = new Color(0.68f, 0.78f, 0.73f);

            WarnStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                fontStyle = FontStyle.Bold,
                wordWrap = true
            };
            WarnStyle.normal.textColor = new Color(1.0f, 0.74f, 0.28f);

            ActiveTagStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                fontStyle = FontStyle.Bold
            };
            ActiveTagStyle.normal.textColor = new Color(0.42f, 1.0f, 0.58f);

            BtnOffStyle = MakeButtonStyle(_btnOffBg, new Color(0.86f, 0.91f, 0.88f), TextAnchor.MiddleCenter, 11);
            BtnOnStyle = MakeButtonStyle(_btnOnBg, Color.white, TextAnchor.MiddleCenter, 11);
            BtnAccentStyle = MakeButtonStyle(_btnAccentBg, Color.white, TextAnchor.MiddleCenter, 11);
            BtnWarnStyle = MakeButtonStyle(_btnWarnBg, Color.white, TextAnchor.MiddleCenter, 11);
            BtnDangerStyle = MakeButtonStyle(_btnDangerBg, Color.white, TextAnchor.MiddleCenter, 11);

            CollapsedTabStyle = MakeButtonStyle(_tabBg, new Color(0.68f, 0.98f, 0.78f), TextAnchor.MiddleLeft, 11);
            CollapsedTabStyle.padding = new RectOffset(8, 8, 5, 5);

            HudMarkerLabelStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                fontStyle = FontStyle.Bold,
                alignment = TextAnchor.UpperCenter
            };
            HudMarkerLabelStyle.normal.textColor = new Color(0.45f, 1.0f, 0.65f, 0.92f);

            _initialized = true;
        }

        public void Dispose()
        {
            DestroyTex(ref _windowBg);
            DestroyTex(ref _cardBg);
            DestroyTex(ref _headerBg);
            DestroyTex(ref _headerActiveBg);
            DestroyTex(ref _btnOffBg);
            DestroyTex(ref _btnOnBg);
            DestroyTex(ref _btnAccentBg);
            DestroyTex(ref _btnWarnBg);
            DestroyTex(ref _btnDangerBg);
            DestroyTex(ref _tabBg);
            _initialized = false;
        }

        private static GUIStyle MakeButtonStyle(Texture2D bg, Color textColor, TextAnchor align, int fontSize)
        {
            var s = new GUIStyle(GUI.skin.button)
            {
                fontStyle = FontStyle.Bold,
                fontSize = fontSize,
                alignment = align
            };
            s.normal.background = bg;
            s.hover.background = bg;
            s.active.background = bg;
            s.normal.textColor = textColor;
            s.hover.textColor = Color.white;
            s.active.textColor = Color.white;
            return s;
        }

        private static Texture2D MakeTex(Color col)
        {
            var tex = new Texture2D(1, 1, TextureFormat.RGBA32, false);
            tex.SetPixel(0, 0, col);
            tex.Apply();
            return tex;
        }

        private static void DestroyTex(ref Texture2D tex)
        {
            if (tex != null)
            {
                Object.Destroy(tex);
                tex = null;
            }
        }
    }

    public static class AircraftHelper
    {
        public static bool TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot)
        {
            aircraft = null;
            pilot = null;
            if (!GameManager.gameState.IsSingleOrMultiplayer())
                return false;

            if (!GameManager.GetLocalAircraft(out Aircraft local) || local == null)
                return false;

            if (!local.LocalSim || local.remoteSim || local.disabled)
                return false;

            if (local.pilots == null || local.pilots.Length == 0)
                return false;

            Pilot primary = local.pilots[0];
            if (primary == null || primary.dead || primary.ejected)
                return false;

            if (local.cockpit != null && local.cockpit.IsDetached())
                return false;

            if (!(primary.currentState is PilotPlayerState))
                return false;

            aircraft = local;
            pilot = primary;
            return true;
        }

        public static Transform GetControlTransform(Aircraft aircraft)
        {
            if (aircraft != null && aircraft.cockpit != null && aircraft.cockpit.xform != null)
                return aircraft.cockpit.xform;
            return aircraft != null ? aircraft.transform : null;
        }

        public static string GetAircraftDisplayName(Aircraft aircraft)
        {
            if (aircraft == null)
                return "Unknown";
            if (aircraft.definition != null && !string.IsNullOrEmpty(aircraft.definition.unitName))
                return aircraft.definition.unitName;
            return !string.IsNullOrEmpty(aircraft.unitName) ? aircraft.unitName : aircraft.name;
        }

        public static void PostCockpitReport(bool enabled, string message, float duration = 3.5f)
        {
            if (!enabled || string.IsNullOrEmpty(message))
                return;
            try
            {
                AircraftActionsReport report = SceneSingleton<AircraftActionsReport>.i;
                if (report != null)
                {
                    report.ReportText(message, duration);
                }
            }
            catch { }
        }
    }
}
