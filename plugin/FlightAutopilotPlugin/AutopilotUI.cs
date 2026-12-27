using System;
using System.Collections.Generic;
using System.Globalization;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;

namespace FlightAutopilotPlugin
{
    internal sealed class AutopilotUI
    {
        private const int PanelWindowId = 948511;
        private const int HudWindowId = 948512;
        private const CursorFlags AutopilotCursorFlag = (CursorFlags)0x200;

        private readonly AutopilotConfig _config;
        private readonly AutopilotController _controller;

        private bool _panelOpen;
        private bool _showTuning;
        private bool _cursorFlagApplied;
        private Rect _panelRect = new Rect(26f, 115f, 380f, 430f);
        private Rect _hudRect = new Rect(0f, 58f, 330f, 48f);
        private bool _hudInitialized;

        private string _altInputText = "";
        private string _hdgInputText = "";
        private bool _altInputSynced;
        private bool _hdgInputSynced;

        // Input backend fallback (avoid double-triggering between Update and OnGUI)
        private bool _legacyInputFailed;
        private readonly HashSet<KeyCode> _heldKeysGuiFallback = new HashSet<KeyCode>();

        // Transparent uGUI click-through blocker for the expanded F8 panel
        private GameObject _blockerCanvasObj;
        private RectTransform _panelBlockerRect;

        // Cached IMGUI styles & textures
        private bool _stylesInit;
        private Texture2D _bgDarkTex;
        private Texture2D _bgHudTex;
        private Texture2D _btnOffTex;
        private Texture2D _btnOnTex;
        private Texture2D _btnWarnTex;
        private Texture2D _btnDangerTex;
        private GUIStyle _hudBoxStyle;
        private GUIStyle _hudTextStyle;
        private GUIStyle _hudSubTextStyle;
        private GUIStyle _headerStyle;
        private GUIStyle _mutedStyle;
        private GUIStyle _warnStyle;
        private GUIStyle _btnOffStyle;
        private GUIStyle _btnOnStyle;
        private GUIStyle _btnWarnStyle;
        private GUIStyle _btnDangerStyle;

        public AutopilotUI(AutopilotConfig config, AutopilotController controller)
        {
            _config = config;
            _controller = controller;
        }

        public void Dispose()
        {
            SetCursorUnlocked(false);
            if (_blockerCanvasObj != null)
            {
                UnityEngine.Object.Destroy(_blockerCanvasObj);
                _blockerCanvasObj = null;
                _panelBlockerRect = null;
            }
            DestroyTexture(ref _bgDarkTex);
            DestroyTexture(ref _bgHudTex);
            DestroyTexture(ref _btnOffTex);
            DestroyTexture(ref _btnOnTex);
            DestroyTexture(ref _btnWarnTex);
            DestroyTexture(ref _btnDangerTex);
        }

        private static void DestroyTexture(ref Texture2D tex)
        {
            if (tex != null)
            {
                UnityEngine.Object.Destroy(tex);
                tex = null;
            }
        }

        public void OnUpdate()
        {
            bool flying = _controller.TryGetLocalControllableAircraft(out _, out _);
            if (!flying)
            {
                if (_panelOpen)
                {
                    SetPanelOpen(false);
                }
                UpdateBlocker(false, default);
                return;
            }

            if (_legacyInputFailed)
                return;

            try
            {
                if (!CanProcessHotkeys())
                    return;

                bool shift = Input.GetKey(KeyCode.LeftShift) || Input.GetKey(KeyCode.RightShift);
                bool ctrl = Input.GetKey(KeyCode.LeftControl) || Input.GetKey(KeyCode.RightControl);

                if (CheckKeyDownLegacy(_config.TogglePanelKey.Value))
                    SetPanelOpen(!_panelOpen);

                if (CheckKeyDownLegacy(_config.ToggleAltHoldKey.Value))
                    _controller.ToggleAltHold();

                if (CheckKeyDownLegacy(_config.ToggleLevelKey.Value))
                    _controller.ToggleLevel();

                if (CheckKeyDownLegacy(_config.ToggleHeadingHoldKey.Value))
                    _controller.ToggleHeadingHold();

                if (CheckKeyDownLegacy(_config.ToggleAltRefModeKey.Value))
                    _controller.ToggleAltReference();

                if (CheckKeyDownLegacy(_config.AltitudeUpKey.Value))
                    _controller.AdjustTargetAltitude(GetAltitudeStepMeters(shift, ctrl));

                if (CheckKeyDownLegacy(_config.AltitudeDownKey.Value))
                    _controller.AdjustTargetAltitude(-GetAltitudeStepMeters(shift, ctrl));

                if (CheckKeyDownLegacy(_config.MasterOffKey.Value))
                    _controller.ResetAll(silent: false, reason: "Master Off");
            }
            catch
            {
                _legacyInputFailed = true;
            }
        }

        public void OnGUI()
        {
            bool flying = _controller.TryGetLocalControllableAircraft(out _, out _);
            if (!flying)
            {
                UpdateBlocker(false, default);
                return;
            }

            // Fallback hotkey handling via Event.current ONLY when UnityEngine.Input threw (New Input System only builds)
            if (_legacyInputFailed && Event.current != null)
            {
                HandleGuiFallbackKeys(Event.current);
            }

            InitStyles();

            // 1. Compact HUD Status Pill
            bool showHud = _config.ShowHudIndicator.Value && (_controller.AnyModeActive || _config.ShowHudWhenOff.Value || _panelOpen);
            if (showHud)
            {
                DrawHudPill();
            }

            // 2. Expanded Control & Tuning Panel (F8)
            if (_panelOpen)
            {
                float panelHeight = _showTuning ? 640f : 430f;
                _panelRect.height = panelHeight;
                _panelRect.x = Mathf.Clamp(_panelRect.x, 4f, Mathf.Max(4f, Screen.width - _panelRect.width - 4f));
                _panelRect.y = Mathf.Clamp(_panelRect.y, 4f, Mathf.Max(4f, Screen.height - _panelRect.height - 4f));

                _panelRect = GUI.Window(PanelWindowId, _panelRect, DrawControlPanel, "Flight Autopilot (Client-Side)");
                UpdateBlocker(true, _panelRect);
            }
            else
            {
                UpdateBlocker(false, default);
            }
        }

        private void DrawHudPill()
        {
            if (!_hudInitialized)
            {
                float defaultX = _config.HudPosX.Value >= 0f
                    ? _config.HudPosX.Value
                    : (Screen.width - _hudRect.width) * 0.5f;
                _hudRect = new Rect(defaultX, _config.HudPosY.Value, 340f, 46f);
                _hudInitialized = true;
            }

            _hudRect.x = Mathf.Clamp(_hudRect.x, 4f, Mathf.Max(4f, Screen.width - _hudRect.width - 4f));
            _hudRect.y = Mathf.Clamp(_hudRect.y, 4f, Mathf.Max(4f, Screen.height - _hudRect.height - 4f));

            // Allow dragging the HUD pill when the F8 panel is open (cursor unlocked), otherwise passive non-intrusive box
            if (_panelOpen)
            {
                Rect prev = _hudRect;
                _hudRect = GUI.Window(HudWindowId, _hudRect, id =>
                {
                    DrawHudContents();
                    GUI.DragWindow(new Rect(0, 0, 10000, 10000));
                }, "", _hudBoxStyle);

                if (Mathf.Abs(_hudRect.x - prev.x) > 0.5f || Mathf.Abs(_hudRect.y - prev.y) > 0.5f)
                {
                    _config.HudPosX.Value = Mathf.Round(_hudRect.x);
                    _config.HudPosY.Value = Mathf.Round(_hudRect.y);
                }
            }
            else
            {
                GUILayout.BeginArea(_hudRect, _hudBoxStyle);
                DrawHudContents();
                GUILayout.EndArea();
            }
        }

        private void DrawHudContents()
        {
            string modeStr;
            if (!_controller.AnyModeActive)
            {
                modeStr = $"AP: OFF  [{_config.TogglePanelKey.Value} Panel]";
            }
            else
            {
                var parts = new List<string>(4);
                if (_controller.AltHoldEnabled)
                {
                    parts.Add($"ALT {AutopilotController.FormatAltitude(_controller.TargetAltitudeMeters)} {_controller.AltReference}");
                }
                if (_controller.HeadingHoldEnabled)
                {
                    parts.Add($"HDG {_controller.TargetHeadingDeg:F0}°");
                }
                else if (_controller.LevelEnabled)
                {
                    parts.Add("LVL");
                }
                if (_controller.CwsPitchActive || _controller.CwsRollActive)
                {
                    parts.Add("CWS");
                }
                modeStr = "AP: " + string.Join(" | ", parts);
            }

            GUIStyle primaryStyle = _hudTextStyle;
            if (_controller.TerrainFloorActive || _controller.StallGuardActive)
            {
                primaryStyle = _warnStyle;
                if (_controller.TerrainFloorActive) modeStr += " [TERRAIN]";
                if (_controller.StallGuardActive) modeStr += " [STALL]";
            }

            GUILayout.Label(modeStr, primaryStyle);

            float curAlt = _controller.AltReference == AltitudeReferenceMode.MSL
                ? _controller.CurrentMslMeters
                : _controller.CurrentAglMeters;
            string sub = $"CUR {AutopilotController.FormatAltitude(curAlt)} {_controller.AltReference}  " +
                         $"VS {AutopilotController.FormatClimbRate(_controller.CurrentVerticalSpeed)}  " +
                         $"BNK {_controller.CurrentBankDeg:+0;-0;0}°  " +
                         $"{(_controller.IsCollectiveMode ? "COL" : "FBW")}";
            GUILayout.Label(sub, _hudSubTextStyle);
        }

        private void DrawControlPanel(int id)
        {
            GUILayout.BeginHorizontal();
            GUILayout.Label($"{_controller.ActiveAircraftName}  ({(_controller.IsCollectiveMode ? "Collective / Hover" : "Fixed-Wing")})", _headerStyle);
            GUILayout.FlexibleSpace();
            if (GUILayout.Button("X", GUILayout.Width(24), GUILayout.Height(20)))
            {
                SetPanelOpen(false);
            }
            GUILayout.EndHorizontal();

            // Primary mode buttons
            GUILayout.Space(4);
            GUILayout.BeginHorizontal();
            if (GUILayout.Button(
                $"ALT HOLD [{_config.ToggleAltHoldKey.Value}]\n{(_controller.AltHoldEnabled ? "ON" : "OFF")}",
                _controller.AltHoldEnabled ? _btnOnStyle : _btnOffStyle,
                GUILayout.Height(40)))
            {
                _controller.ToggleAltHold();
                _altInputSynced = false;
            }

            if (GUILayout.Button(
                $"AUTO-LEVEL [{_config.ToggleLevelKey.Value}]\n{(_controller.LevelEnabled ? "ON" : "OFF")}",
                _controller.LevelEnabled ? _btnOnStyle : _btnOffStyle,
                GUILayout.Height(40)))
            {
                _controller.ToggleLevel();
            }

            if (GUILayout.Button(
                $"HDG HOLD [{_config.ToggleHeadingHoldKey.Value}]\n{(_controller.HeadingHoldEnabled ? $"{_controller.TargetHeadingDeg:F0}°" : "OFF")}",
                _controller.HeadingHoldEnabled ? _btnOnStyle : _btnOffStyle,
                GUILayout.Height(40)))
            {
                _controller.ToggleHeadingHold();
                _hdgInputSynced = false;
            }
            GUILayout.EndHorizontal();

            GUILayout.Space(4);
            GUILayout.BeginHorizontal();
            bool isAgl = _controller.AltReference == AltitudeReferenceMode.AGL;
            if (GUILayout.Button(
                $"ALT REF: {_controller.AltReference} [{_config.ToggleAltRefModeKey.Value}]",
                isAgl ? _btnWarnStyle : _btnOffStyle,
                GUILayout.Height(26)))
            {
                _controller.ToggleAltReference();
                _altInputSynced = false;
            }

            if (GUILayout.Button(
                $"MASTER OFF [{_config.MasterOffKey.Value}]",
                _controller.AnyModeActive ? _btnDangerStyle : _btnOffStyle,
                GUILayout.Height(26), GUILayout.Width(138)))
            {
                _controller.ResetAll(silent: false, reason: "Master Off");
            }
            GUILayout.EndHorizontal();

            // Target Altitude Section
            GUILayout.Space(8);
            bool imperial = PlayerSettings.unitSystem != PlayerSettings.UnitSystem.Metric;
            string unitLabel = imperial ? "ft" : "m";
            float displayTargetAlt = imperial ? _controller.TargetAltitudeMeters * 3.28084f : _controller.TargetAltitudeMeters;

            if (!_altInputSynced)
            {
                _altInputText = Mathf.RoundToInt(displayTargetAlt).ToString(CultureInfo.InvariantCulture);
                _altInputSynced = true;
            }

            GUILayout.Label($"Target Altitude ({_controller.AltReference}): {AutopilotController.FormatAltitude(_controller.TargetAltitudeMeters)}", _headerStyle);

            GUILayout.BeginHorizontal();
            float stepSmall = imperial ? 250f : 100f;
            float stepLarge = imperial ? 1000f : 500f;
            float toMeters = imperial ? (1f / 3.28084f) : 1f;

            if (GUILayout.Button($"-{stepLarge:F0}", GUILayout.Height(24)))
            {
                _controller.SetTargetAltitudeMeters(_controller.TargetAltitudeMeters - stepLarge * toMeters, engageIfOff: true);
                _altInputSynced = false;
            }
            if (GUILayout.Button($"-{stepSmall:F0}", GUILayout.Height(24)))
            {
                _controller.SetTargetAltitudeMeters(_controller.TargetAltitudeMeters - stepSmall * toMeters, engageIfOff: true);
                _altInputSynced = false;
            }
            if (GUILayout.Button("Lock Cur", GUILayout.Height(24), GUILayout.Width(72)))
            {
                _controller.LockCurrentAltitude(engageIfOff: true);
                _altInputSynced = false;
            }
            if (GUILayout.Button($"+{stepSmall:F0}", GUILayout.Height(24)))
            {
                _controller.SetTargetAltitudeMeters(_controller.TargetAltitudeMeters + stepSmall * toMeters, engageIfOff: true);
                _altInputSynced = false;
            }
            if (GUILayout.Button($"+{stepLarge:F0}", GUILayout.Height(24)))
            {
                _controller.SetTargetAltitudeMeters(_controller.TargetAltitudeMeters + stepLarge * toMeters, engageIfOff: true);
                _altInputSynced = false;
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            GUILayout.Label($"Set ({unitLabel}):", GUILayout.Width(58));
            _altInputText = GUILayout.TextField(_altInputText, GUILayout.Width(90));
            if (GUILayout.Button("Apply", GUILayout.Width(60), GUILayout.Height(22)))
            {
                if (float.TryParse(_altInputText, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsed))
                {
                    _controller.SetTargetAltitudeMeters(parsed * toMeters, engageIfOff: true);
                    _altInputSynced = false;
                }
            }
            GUILayout.FlexibleSpace();
            // Quick altitude presets
            float[] presets = imperial ? new[] { 500f, 2000f, 5000f, 15000f } : new[] { 150f, 500f, 1500f, 5000f };
            for (int i = 0; i < presets.Length; i++)
            {
                float p = presets[i];
                string lbl = p >= 1000f ? $"{p / 1000f:0.#}k" : $"{p:F0}";
                if (GUILayout.Button(lbl, GUILayout.Width(34), GUILayout.Height(22)))
                {
                    _controller.SetTargetAltitudeMeters(p * toMeters, engageIfOff: true);
                    _altInputSynced = false;
                }
            }
            GUILayout.EndHorizontal();

            // Target Heading Section
            GUILayout.Space(6);
            if (!_hdgInputSynced)
            {
                _hdgInputText = Mathf.RoundToInt(_controller.TargetHeadingDeg).ToString(CultureInfo.InvariantCulture);
                _hdgInputSynced = true;
            }
            GUILayout.BeginHorizontal();
            GUILayout.Label($"Heading: {_controller.TargetHeadingDeg:F0}°", GUILayout.Width(96));
            if (GUILayout.Button("-15°", GUILayout.Width(40), GUILayout.Height(22))) { _controller.AdjustTargetHeading(-15f); _hdgInputSynced = false; }
            if (GUILayout.Button("-5°", GUILayout.Width(36), GUILayout.Height(22))) { _controller.AdjustTargetHeading(-5f); _hdgInputSynced = false; }
            if (GUILayout.Button("Cur", GUILayout.Width(38), GUILayout.Height(22))) { _controller.LockCurrentHeading(engageIfOff: true); _hdgInputSynced = false; }
            if (GUILayout.Button("+5°", GUILayout.Width(36), GUILayout.Height(22))) { _controller.AdjustTargetHeading(5f); _hdgInputSynced = false; }
            if (GUILayout.Button("+15°", GUILayout.Width(40), GUILayout.Height(22))) { _controller.AdjustTargetHeading(15f); _hdgInputSynced = false; }
            GUILayout.EndHorizontal();

            // Stick Override Behavior
            GUILayout.Space(8);
            GUILayout.BeginHorizontal();
            GUILayout.Label("Stick Override:", GUILayout.Width(92));
            StickOverrideBehavior curOv = _config.StickOverrideMode.Value;
            if (GUILayout.Button("Disengage", curOv == StickOverrideBehavior.Disengage ? _btnOnStyle : _btnOffStyle, GUILayout.Height(22)))
                _config.StickOverrideMode.Value = StickOverrideBehavior.Disengage;
            if (GUILayout.Button("CWS", curOv == StickOverrideBehavior.CwsRecapture ? _btnOnStyle : _btnOffStyle, GUILayout.Height(22)))
                _config.StickOverrideMode.Value = StickOverrideBehavior.CwsRecapture;
            if (GUILayout.Button("Ignore", curOv == StickOverrideBehavior.Ignore ? _btnOnStyle : _btnOffStyle, GUILayout.Height(22)))
                _config.StickOverrideMode.Value = StickOverrideBehavior.Ignore;
            GUILayout.EndHorizontal();

            // Live Telemetry Box
            GUILayout.Space(8);
            GUILayout.BeginVertical(GUI.skin.box);
            GUILayout.Label(
                $"MSL: {AutopilotController.FormatAltitude(_controller.CurrentMslMeters)}   " +
                $"AGL: {AutopilotController.FormatAltitude(_controller.CurrentAglMeters)}   " +
                $"VS: {AutopilotController.FormatClimbRate(_controller.CurrentVerticalSpeed)}",
                _mutedStyle);
            GUILayout.Label(
                $"FPA: {_controller.CurrentFpaDeg:+0.0;-0.0;0.0}° (cmd {_controller.CommandedFpaDeg:+0.0;-0.0;0.0}°)   " +
                $"Bank: {_controller.CurrentBankDeg:+0.0;-0.0;0.0}°   HDG: {_controller.CurrentHeadingDeg:F0}°",
                _mutedStyle);
            GUILayout.Label(
                $"Out  P:{_controller.LastPitchCmd:+0.00;-0.00;0.00}  R:{_controller.LastRollCmd:+0.00;-0.00;0.00}  " +
                (_controller.IsCollectiveAltActive ? $"Col:{_controller.LastCollectiveCmd:0.00}" : $"Y:{_controller.LastYawCmd:+0.00;-0.00;0.00}"),
                _mutedStyle);
            if (_controller.StallGuardActive || _controller.TerrainFloorActive || _controller.CwsPitchActive || _controller.CwsRollActive)
            {
                string flags = "";
                if (_controller.StallGuardActive) flags += "[STALL GUARD] ";
                if (_controller.TerrainFloorActive) flags += "[TERRAIN FLOOR] ";
                if (_controller.CwsPitchActive) flags += "[CWS PITCH] ";
                if (_controller.CwsRollActive) flags += "[CWS ROLL] ";
                GUILayout.Label(flags.Trim(), _warnStyle);
            }
            GUILayout.EndVertical();

            // Tuning Drawer Toggle
            GUILayout.Space(4);
            if (GUILayout.Button(_showTuning ? "▲ Hide Tuning & Options" : "▼ Show Tuning & Options", GUILayout.Height(22)))
            {
                _showTuning = !_showTuning;
            }

            if (_showTuning)
            {
                GUILayout.Space(4);
                DrawSlider("Max Climb °", _config.MaxClimbAngleDeg, 5f, 40f, "F0");
                DrawSlider("Max Dive °", _config.MaxDiveAngleDeg, 5f, 40f, "F0");
                DrawSlider("Max Bank °", _config.MaxBankAngleDeg, 10f, 55f, "F0");
                DrawSlider("Pitch Gain", _config.PitchGainScale, 0.3f, 2.5f, "F2");
                DrawSlider("Roll Gain", _config.RollGainScale, 0.3f, 2.5f, "F2");
                DrawSlider("Col Gain", _config.CollectiveGainScale, 0.3f, 2.5f, "F2");
                DrawSlider("Deadzone", _config.StickDeadzone, 0.05f, 0.50f, "F2");

                GUILayout.BeginHorizontal();
                _config.AutoLevelWithAltHold.Value = GUILayout.Toggle(_config.AutoLevelWithAltHold.Value, "Auto-LVL w/ ALT");
                _config.EnableAglLookahead.Value = GUILayout.Toggle(_config.EnableAglLookahead.Value, "AGL Lookahead");
                GUILayout.EndHorizontal();

                GUILayout.BeginHorizontal();
                _config.ShowHudIndicator.Value = GUILayout.Toggle(_config.ShowHudIndicator.Value, "Show HUD Pill");
                _config.ShowHudWhenOff.Value = GUILayout.Toggle(_config.ShowHudWhenOff.Value, "HUD When OFF");
                GUILayout.EndHorizontal();
            }

            GUI.DragWindow(new Rect(0, 0, 10000, 26));
        }

        private static void DrawSlider(string label, BepInEx.Configuration.ConfigEntry<float> entry, float min, float max, string fmt)
        {
            GUILayout.BeginHorizontal();
            GUILayout.Label($"{label}: {entry.Value.ToString(fmt, CultureInfo.InvariantCulture)}", GUILayout.Width(112));
            float next = GUILayout.HorizontalSlider(entry.Value, min, max);
            if (Mathf.Abs(next - entry.Value) > 0.001f)
            {
                entry.Value = next;
            }
            GUILayout.EndHorizontal();
        }

        private void SetPanelOpen(bool open)
        {
            if (_panelOpen == open)
                return;

            _panelOpen = open;
            _controller.IsUiPanelOpen = open;
            if (open)
            {
                _altInputSynced = false;
                _hdgInputSynced = false;
            }
            else if (PlayerSettings.virtualJoystickEnabled)
            {
                try
                {
                    SceneSingleton<FlightHud>.i?.SetVirtualJoystick(Vector3.zero);
                }
                catch { }
            }
            SetCursorUnlocked(open);
        }

        private void SetCursorUnlocked(bool unlock)
        {
            if (_cursorFlagApplied == unlock)
                return;

            try
            {
                CursorManager.SetFlag(AutopilotCursorFlag, unlock);
                _cursorFlagApplied = unlock;
            }
            catch
            {
                _cursorFlagApplied = false;
            }
        }

        private bool CanProcessHotkeys()
        {
            if (!GameManager.flightControlsEnabled || GameplayUI.GameIsPaused)
                return false;

            if (GUIUtility.keyboardControl != 0)
                return false;

            EventSystem es = EventSystem.current;
            if (es != null && es.currentSelectedGameObject != null)
            {
                GameObject sel = es.currentSelectedGameObject;
                if (sel.GetComponent<TMP_InputField>() != null || sel.GetComponent<InputField>() != null)
                    return false;
            }

            return true;
        }

        private static bool CheckKeyDownLegacy(KeyCode key)
        {
            return key != KeyCode.None && Input.GetKeyDown(key);
        }

        private void HandleGuiFallbackKeys(Event ev)
        {
            if (ev.keyCode == KeyCode.None)
                return;

            if (ev.type == EventType.KeyUp)
            {
                _heldKeysGuiFallback.Remove(ev.keyCode);
                return;
            }

            if (ev.type != EventType.KeyDown)
                return;

            if (!CanProcessHotkeys())
                return;

            if (!_heldKeysGuiFallback.Add(ev.keyCode))
                return; // Suppress key repeat

            KeyCode kc = ev.keyCode;
            bool shift = ev.shift;
            bool ctrl = ev.control;
            bool handled = true;

            if (kc == _config.TogglePanelKey.Value)
                SetPanelOpen(!_panelOpen);
            else if (kc == _config.ToggleAltHoldKey.Value)
                _controller.ToggleAltHold();
            else if (kc == _config.ToggleLevelKey.Value)
                _controller.ToggleLevel();
            else if (kc == _config.ToggleHeadingHoldKey.Value)
                _controller.ToggleHeadingHold();
            else if (kc == _config.ToggleAltRefModeKey.Value)
                _controller.ToggleAltReference();
            else if (kc == _config.AltitudeUpKey.Value)
                _controller.AdjustTargetAltitude(GetAltitudeStepMeters(shift, ctrl));
            else if (kc == _config.AltitudeDownKey.Value)
                _controller.AdjustTargetAltitude(-GetAltitudeStepMeters(shift, ctrl));
            else if (kc == _config.MasterOffKey.Value)
                _controller.ResetAll(silent: false, reason: "Master Off");
            else
                handled = false;

            if (handled)
            {
                ev.Use();
            }
        }

        private float GetAltitudeStepMeters(bool shift, bool ctrl)
        {
            float baseMeters = PlayerSettings.unitSystem == PlayerSettings.UnitSystem.Metric
                ? _config.AltitudeStepMetric.Value
                : _config.AltitudeStepImperial.Value / 3.28084f;

            if (shift) return baseMeters * 5f;
            if (ctrl) return Mathf.Max(baseMeters * 0.25f, 5f);
            return baseMeters;
        }

        private void EnsureBlocker()
        {
            if (_blockerCanvasObj != null)
                return;

            _blockerCanvasObj = new GameObject("FlightAutopilot_IMGUIClickBlocker");
            UnityEngine.Object.DontDestroyOnLoad(_blockerCanvasObj);

            Canvas canvas = _blockerCanvasObj.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            canvas.sortingOrder = 32700;
            _blockerCanvasObj.AddComponent<GraphicRaycaster>();

            GameObject go = new GameObject("PanelBlocker");
            go.transform.SetParent(_blockerCanvasObj.transform, false);
            Image img = go.AddComponent<Image>();
            img.color = new Color(0f, 0f, 0f, 0f);
            img.raycastTarget = true;
            RectTransform rt = img.rectTransform;
            rt.anchorMin = Vector2.zero;
            rt.anchorMax = Vector2.zero;
            rt.pivot = new Vector2(0f, 1f);
            _panelBlockerRect = rt;
        }

        private void UpdateBlocker(bool active, Rect panelRect)
        {
            if (!active)
            {
                if (_blockerCanvasObj != null && _blockerCanvasObj.activeSelf)
                {
                    _blockerCanvasObj.SetActive(false);
                }
                return;
            }

            EnsureBlocker();
            if (!_blockerCanvasObj.activeSelf)
            {
                _blockerCanvasObj.SetActive(true);
            }

            if (_panelBlockerRect != null)
            {
                _panelBlockerRect.anchoredPosition = new Vector2(panelRect.x, Screen.height - panelRect.y);
                _panelBlockerRect.sizeDelta = new Vector2(panelRect.width, panelRect.height);
            }
        }

        private void InitStyles()
        {
            if (_stylesInit)
                return;

            _bgDarkTex = MakeTex(new Color(0.06f, 0.09f, 0.08f, 0.90f));
            _bgHudTex = MakeTex(new Color(0.03f, 0.08f, 0.05f, 0.68f));
            _btnOffTex = MakeTex(new Color(0.16f, 0.20f, 0.19f, 0.95f));
            _btnOnTex = MakeTex(new Color(0.12f, 0.45f, 0.24f, 0.98f));
            _btnWarnTex = MakeTex(new Color(0.55f, 0.36f, 0.08f, 0.98f));
            _btnDangerTex = MakeTex(new Color(0.58f, 0.14f, 0.14f, 0.98f));

            _hudBoxStyle = new GUIStyle(GUI.skin.box)
            {
                padding = new RectOffset(8, 8, 4, 4),
                margin = new RectOffset(0, 0, 0, 0)
            };
            _hudBoxStyle.normal.background = _bgHudTex;

            _hudTextStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 13,
                fontStyle = FontStyle.Bold,
                alignment = TextAnchor.MiddleCenter,
                padding = new RectOffset(0, 0, 0, 0),
                margin = new RectOffset(0, 0, 0, 0)
            };
            _hudTextStyle.normal.textColor = new Color(0.45f, 1.0f, 0.58f);

            _hudSubTextStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                alignment = TextAnchor.MiddleCenter,
                padding = new RectOffset(0, 0, 0, 0),
                margin = new RectOffset(0, 0, 0, 0)
            };
            _hudSubTextStyle.normal.textColor = new Color(0.75f, 0.92f, 0.80f);

            _headerStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 12,
                fontStyle = FontStyle.Bold
            };
            _headerStyle.normal.textColor = new Color(0.68f, 0.95f, 0.78f);

            _mutedStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11
            };
            _mutedStyle.normal.textColor = new Color(0.80f, 0.88f, 0.83f);

            _warnStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 12,
                fontStyle = FontStyle.Bold,
                alignment = TextAnchor.MiddleCenter
            };
            _warnStyle.normal.textColor = new Color(1.0f, 0.72f, 0.25f);

            _btnOffStyle = MakeButtonStyle(_btnOffTex, new Color(0.88f, 0.92f, 0.90f));
            _btnOnStyle = MakeButtonStyle(_btnOnTex, Color.white);
            _btnWarnStyle = MakeButtonStyle(_btnWarnTex, Color.white);
            _btnDangerStyle = MakeButtonStyle(_btnDangerTex, Color.white);

            _stylesInit = true;
        }

        private static GUIStyle MakeButtonStyle(Texture2D bg, Color textColor)
        {
            var s = new GUIStyle(GUI.skin.button)
            {
                fontStyle = FontStyle.Bold,
                fontSize = 11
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
    }
}
