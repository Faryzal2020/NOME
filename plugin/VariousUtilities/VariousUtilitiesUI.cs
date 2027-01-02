using System;
using System.Collections.Generic;
using TMPro;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.InputSystem;
using UnityEngine.InputSystem.Controls;
using UnityEngine.UI;

namespace VariousUtilities
{
    /// <summary>
    /// General-purpose left-side vertical scrollable utilities drawer.
    /// Houses any number of IUtilityTool modules in collapsible cards, with click-through
    /// protection and New Input System fallback.
    /// </summary>
    internal sealed class VariousUtilitiesUI
    {
        // Distinct CursorFlags bit (CameraControlUI=0x100, FlightAutopilotPlugin=0x200, VariousUtilities=0x400)
        private const CursorFlags UtilitiesCursorFlag = (CursorFlags)0x400;

        private readonly VariousUtilitiesConfig _config;
        private readonly List<IUtilityTool> _tools;
        private readonly UtilityUiSkin _skin = new UtilityUiSkin();

        private bool _drawerOpen;
        private bool _initializedForFlight;
        private bool _cursorFlagApplied;
        private bool _altHeldFallback;
        private Vector2 _scrollPos = Vector2.zero;

        // Input backend fallback (avoid double-triggering between Update and OnGUI)
        private bool _legacyInputFailed;
        private readonly HashSet<KeyCode> _heldKeysGuiFallback = new HashSet<KeyCode>();

        // Transparent uGUI click-through & scroll blocker
        private GameObject _blockerCanvasObj;
        private RectTransform _blockerRectTransform;

        public bool IsDrawerOpen => _drawerOpen;
        public bool IsCursorDetached => _cursorFlagApplied;

        public VariousUtilitiesUI(VariousUtilitiesConfig config, List<IUtilityTool> tools)
        {
            _config = config;
            _tools = tools;
        }

        public void Dispose()
        {
            SetCursorUnlocked(false);
            if (_blockerCanvasObj != null)
            {
                UnityEngine.Object.Destroy(_blockerCanvasObj);
                _blockerCanvasObj = null;
                _blockerRectTransform = null;
            }
            _skin.Dispose();
        }

        public void OnUpdate()
        {
            bool flying = AircraftHelper.TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot);
            if (!flying)
            {
                _initializedForFlight = false;
                _altHeldFallback = false;
                if (_drawerOpen)
                {
                    SetDrawerOpen(false);
                }
                SetCursorUnlocked(false);
                UpdateBlocker(false, default);
                return;
            }

            if (!_initializedForFlight)
            {
                _initializedForFlight = true;
                if (_config.StartExpanded.Value)
                {
                    SetDrawerOpen(true);
                }
            }

            // Show cursor and detach mouse from plane control ONLY while drawer is open AND ALT is held.
            bool altHeld = IsAltHeldNow();
            bool wantCursor = _drawerOpen && altHeld && !GameplayUI.GameIsPaused;
            SetCursorUnlocked(wantCursor);

            for (int i = 0; i < _tools.Count; i++)
            {
                _tools[i].OnUpdate(aircraft, pilot, _drawerOpen);
            }

            // Prefer Unity New Input System (reads hardware scan codes directly, so Shift+Numpad 1/2/3
            // always work reliably on Windows regardless of NumLock state).
            if (TryProcessNewInputSystemHotkeys(aircraft, pilot))
                return;

            if (_legacyInputFailed)
                return;

            try
            {
                if (!CanProcessHotkeys())
                    return;

                bool shift = Input.GetKey(KeyCode.LeftShift) || Input.GetKey(KeyCode.RightShift);
                bool ctrl = Input.GetKey(KeyCode.LeftControl) || Input.GetKey(KeyCode.RightControl);

                KeyCode toggleKey = _config.ToggleDrawerKey.Value;
                if (toggleKey != KeyCode.None && Input.GetKeyDown(toggleKey))
                {
                    SetDrawerOpen(!_drawerOpen);
                }

                CheckAndDispatchLegacyKey(_config.ToggleAutoLandKey.Value, shift, ctrl, aircraft, pilot);
                CheckAndDispatchLegacyKey(_config.CycleLandingMethodKey.Value, shift, ctrl, aircraft, pilot);
                CheckAndDispatchLegacyKey(_config.LandNowKey.Value, shift, ctrl, aircraft, pilot);
                PollExternalToolHotkeysLegacy(shift, ctrl, aircraft, pilot);
            }
            catch
            {
                _legacyInputFailed = true;
            }
        }

        private bool TryProcessNewInputSystemHotkeys(Aircraft aircraft, Pilot pilot)
        {
            Keyboard kb;
            try
            {
                kb = Keyboard.current;
            }
            catch
            {
                return false;
            }

            if (kb == null)
                return false;

            if (!CanProcessHotkeys())
                return true;

            bool shift = (kb.leftShiftKey != null && kb.leftShiftKey.isPressed)
                         || (kb.rightShiftKey != null && kb.rightShiftKey.isPressed);
            bool ctrl = (kb.leftCtrlKey != null && kb.leftCtrlKey.isPressed)
                        || (kb.rightCtrlKey != null && kb.rightCtrlKey.isPressed);

            if (WasPressedNewInput(kb, _config.ToggleDrawerKey.Value))
            {
                SetDrawerOpen(!_drawerOpen);
            }

            if (WasPressedNewInput(kb, _config.ToggleAutoLandKey.Value))
            {
                DispatchHotkeyToTools(_config.ToggleAutoLandKey.Value, shift, ctrl, aircraft, pilot);
            }

            if (WasPressedNewInput(kb, _config.CycleLandingMethodKey.Value))
            {
                DispatchHotkeyToTools(_config.CycleLandingMethodKey.Value, shift, ctrl, aircraft, pilot);
            }

            if (WasPressedNewInput(kb, _config.LandNowKey.Value))
            {
                DispatchHotkeyToTools(_config.LandNowKey.Value, shift, ctrl, aircraft, pilot);
            }

            PollExternalToolHotkeysNewInput(kb, shift, ctrl, aircraft, pilot);

            return true;
        }

        private void PollExternalToolHotkeysNewInput(Keyboard kb, bool shift, bool ctrl, Aircraft aircraft, Pilot pilot)
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                if (_tools[i] is IUtilityToolHotkeyProvider provider)
                {
                    var keys = provider.GetRegisteredHotkeys();
                    if (keys == null) continue;
                    foreach (KeyCode key in keys)
                    {
                        if (key != KeyCode.None && WasPressedNewInput(kb, key))
                        {
                            if (_tools[i].HandleHotkey(key, shift, ctrl, aircraft, pilot))
                                return;
                        }
                    }
                }
            }
        }

        private void PollExternalToolHotkeysLegacy(bool shift, bool ctrl, Aircraft aircraft, Pilot pilot)
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                if (_tools[i] is IUtilityToolHotkeyProvider provider)
                {
                    var keys = provider.GetRegisteredHotkeys();
                    if (keys == null) continue;
                    foreach (KeyCode key in keys)
                    {
                        if (key != KeyCode.None && Input.GetKeyDown(key))
                        {
                            if (_tools[i].HandleHotkey(key, shift, ctrl, aircraft, pilot))
                                return;
                        }
                    }
                }
            }
        }

        private void CheckAndDispatchLegacyKey(KeyCode key, bool shift, bool ctrl, Aircraft aircraft, Pilot pilot)
        {
            if (key != KeyCode.None && Input.GetKeyDown(key))
            {
                DispatchHotkeyToTools(key, shift, ctrl, aircraft, pilot);
            }
        }

        private static bool WasPressedNewInput(Keyboard kb, KeyCode keyCode)
        {
            if (kb == null || keyCode == KeyCode.None)
                return false;

            if (!TryMapKeyCodeToInputSystemKey(keyCode, out Key mapped))
                return false;

            KeyControl ctrl = kb[mapped];
            return ctrl != null && ctrl.wasPressedThisFrame;
        }

        private static bool TryMapKeyCodeToInputSystemKey(KeyCode kc, out Key key)
        {
            if (kc >= KeyCode.A && kc <= KeyCode.Z)
            {
                key = (Key)((int)Key.A + (int)(kc - KeyCode.A));
                return true;
            }
            if (kc == KeyCode.Alpha0)
            {
                key = Key.Digit0;
                return true;
            }
            if (kc >= KeyCode.Alpha1 && kc <= KeyCode.Alpha9)
            {
                key = (Key)((int)Key.Digit1 + (int)(kc - KeyCode.Alpha1));
                return true;
            }
            if (kc >= KeyCode.Keypad0 && kc <= KeyCode.Keypad9)
            {
                key = (Key)((int)Key.Numpad0 + (int)(kc - KeyCode.Keypad0));
                return true;
            }
            if (kc >= KeyCode.F1 && kc <= KeyCode.F12)
            {
                key = (Key)((int)Key.F1 + (int)(kc - KeyCode.F1));
                return true;
            }

            switch (kc)
            {
                case KeyCode.KeypadPeriod: key = Key.NumpadPeriod; return true;
                case KeyCode.KeypadDivide: key = Key.NumpadDivide; return true;
                case KeyCode.KeypadMultiply: key = Key.NumpadMultiply; return true;
                case KeyCode.KeypadMinus: key = Key.NumpadMinus; return true;
                case KeyCode.KeypadPlus: key = Key.NumpadPlus; return true;
                case KeyCode.KeypadEnter: key = Key.NumpadEnter; return true;
                case KeyCode.Space: key = Key.Space; return true;
                case KeyCode.Return: key = Key.Enter; return true;
                case KeyCode.Tab: key = Key.Tab; return true;
                case KeyCode.Backspace: key = Key.Backspace; return true;
                case KeyCode.Delete: key = Key.Delete; return true;
                case KeyCode.Insert: key = Key.Insert; return true;
                case KeyCode.Home: key = Key.Home; return true;
                case KeyCode.End: key = Key.End; return true;
                case KeyCode.PageUp: key = Key.PageUp; return true;
                case KeyCode.PageDown: key = Key.PageDown; return true;
                case KeyCode.UpArrow: key = Key.UpArrow; return true;
                case KeyCode.DownArrow: key = Key.DownArrow; return true;
                case KeyCode.LeftArrow: key = Key.LeftArrow; return true;
                case KeyCode.RightArrow: key = Key.RightArrow; return true;
                case KeyCode.Semicolon: key = Key.Semicolon; return true;
                case KeyCode.Comma: key = Key.Comma; return true;
                case KeyCode.Period: key = Key.Period; return true;
                case KeyCode.Slash: key = Key.Slash; return true;
                case KeyCode.Backslash: key = Key.Backslash; return true;
                case KeyCode.LeftBracket: key = Key.LeftBracket; return true;
                case KeyCode.RightBracket: key = Key.RightBracket; return true;
                case KeyCode.Minus: key = Key.Minus; return true;
                case KeyCode.Equals: key = Key.Equals; return true;
                case KeyCode.BackQuote: key = Key.Backquote; return true;
                default:
                    key = Key.None;
                    return false;
            }
        }

        public void OnGUI()
        {
            bool flying = AircraftHelper.TryGetLocalControllableAircraft(out Aircraft aircraft, out Pilot pilot);
            if (!flying)
            {
                UpdateBlocker(false, default);
                return;
            }

            if (Event.current != null)
            {
                _altHeldFallback = Event.current.alt;
                if (_legacyInputFailed)
                {
                    HandleGuiFallbackKeys(Event.current, aircraft, pilot);
                }
            }

            _skin.EnsureInitialized();

            // 1. Lightweight HUD overlays (e.g. target airfield marker)
            if (!GameplayUI.GameIsPaused)
            {
                for (int i = 0; i < _tools.Count; i++)
                {
                    _tools[i].DrawHudOverlay(_skin, aircraft, pilot);
                }
            }

            // 2. Left-side vertical scrollable drawer OR compact collapsed status tab
            if (_drawerOpen)
            {
                Rect drawerRect = ComputeLeftDrawerRect();
                GUILayout.BeginArea(drawerRect, _skin.WindowStyle);
                DrawDrawerContents(aircraft, pilot);
                GUILayout.EndArea();
                // Only block mouse raycasts over the drawer when ALT is held (cursor unlocked & interacting)
                UpdateBlocker(_cursorFlagApplied, drawerRect);
            }
            else
            {
                bool anyActive = AnyToolActive();
                if (_config.ShowCollapsedTab.Value || anyActive)
                {
                    Rect tabRect = ComputeCollapsedTabRect(anyActive);
                    DrawCollapsedTab(tabRect, anyActive);
                    UpdateBlocker(Cursor.visible, tabRect);
                }
                else
                {
                    UpdateBlocker(false, default);
                }
            }
        }

        private Rect ComputeLeftDrawerRect()
        {
            float width = Mathf.Clamp(_config.PanelWidth.Value, 260f, Mathf.Min(440f, Screen.width * 0.45f));
            float top = Mathf.Clamp(_config.PanelTopMargin.Value, 12f, Mathf.Max(12f, Screen.height - 260f));
            float bottom = Mathf.Clamp(_config.PanelBottomMargin.Value, 12f, Mathf.Max(12f, Screen.height - top - 220f));
            float height = Mathf.Max(220f, Screen.height - top - bottom);
            return new Rect(12f, top, width, height);
        }

        private Rect ComputeCollapsedTabRect(bool anyActive)
        {
            float top = Mathf.Clamp(_config.PanelTopMargin.Value, 12f, Mathf.Max(12f, Screen.height - 80f));
            string statusLine = BuildCompactStatusLine();
            float height = string.IsNullOrEmpty(statusLine) ? 28f : 44f;
            float width = string.IsNullOrEmpty(statusLine) ? 164f : (anyActive ? 295f : 265f);
            return new Rect(12f, top, width, height);
        }

        private void DrawCollapsedTab(Rect tabRect, bool anyActive)
        {
            string statusLine = BuildCompactStatusLine();
            string label = string.IsNullOrEmpty(statusLine)
                ? $"▶ Utilities [{_config.ToggleDrawerKey.Value}]"
                : $"▶ Utilities [{_config.ToggleDrawerKey.Value}]\n{statusLine}";

            GUIStyle style = anyActive ? _skin.CardHeaderActiveBtnStyle : _skin.CollapsedTabStyle;
            if (GUI.Button(tabRect, label, style))
            {
                SetDrawerOpen(true);
            }
        }

        private void DrawDrawerContents(Aircraft aircraft, Pilot pilot)
        {
            // Header bar
            GUILayout.BeginHorizontal();
            GUILayout.Label("Various Utilities", _skin.TitleStyle);
            GUILayout.FlexibleSpace();
            if (GUILayout.Button($"− [{_config.ToggleDrawerKey.Value}]", _skin.BtnOffStyle, GUILayout.Width(58), GUILayout.Height(21)))
            {
                SetDrawerOpen(false);
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            GUILayout.Label($"Aircraft: {AircraftHelper.GetAircraftDisplayName(aircraft)}", _skin.MutedStyle);
            GUILayout.FlexibleSpace();
            GUILayout.Label(
                _cursorFlagApplied ? "[ALT] Cursor" : "Hold ALT to click",
                _cursorFlagApplied ? _skin.ActiveTagStyle : _skin.MutedStyle);
            GUILayout.EndHorizontal();
            GUILayout.Space(4);

            // Vertical scrollable area housing all registered tools
            _scrollPos = GUILayout.BeginScrollView(_scrollPos, alwaysShowHorizontal: false, alwaysShowVertical: true);

            for (int i = 0; i < _tools.Count; i++)
            {
                IUtilityTool tool = _tools[i];
                GUILayout.BeginVertical(_skin.CardStyle);

                string arrow = tool.IsExpanded ? "▼" : "▶";
                string headerText = $"{arrow} {tool.DisplayName}  [{tool.ShortBadge}]";
                GUIStyle headerStyle = tool.IsActive ? _skin.CardHeaderActiveBtnStyle : _skin.CardHeaderBtnStyle;

                if (GUILayout.Button(headerText, headerStyle, GUILayout.Height(26)))
                {
                    tool.IsExpanded = !tool.IsExpanded;
                }

                if (tool.IsExpanded)
                {
                    GUILayout.Space(4);
                    tool.DrawToolUI(_skin, aircraft, pilot);
                }

                GUILayout.EndVertical();
                GUILayout.Space(2);
            }

            // Extensibility footer only when no external tools have been registered yet
            if (_tools.Count <= 1)
            {
                GUILayout.Space(6);
                GUILayout.BeginVertical(_skin.CardStyle);
                GUILayout.Label("More Tools Upcoming", _skin.SectionLabelStyle);
                GUILayout.Label("Additional utilities registered with VariousUtilities will appear in this left dock.", _skin.MutedStyle);
                GUILayout.EndVertical();
            }

            GUILayout.EndScrollView();

            // Footer master off if any tool is active
            if (AnyToolActive())
            {
                GUILayout.Space(4);
                if (GUILayout.Button("STOP ALL ACTIVE UTILITIES", _skin.BtnDangerStyle, GUILayout.Height(26)))
                {
                    for (int i = 0; i < _tools.Count; i++)
                    {
                        _tools[i].Reset(silent: false, reason: "Stopped All");
                    }
                }
            }
        }

        private bool AnyToolActive()
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                if (_tools[i].IsActive)
                    return true;
            }
            return false;
        }

        private string BuildCompactStatusLine()
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                if (_tools[i].IsActive)
                {
                    string s = _tools[i].GetCompactStatus();
                    if (!string.IsNullOrEmpty(s))
                        return s;
                }
            }
            for (int i = 0; i < _tools.Count; i++)
            {
                string s = _tools[i].GetCompactStatus();
                if (!string.IsNullOrEmpty(s))
                    return s;
            }
            return null;
        }

        private void SetDrawerOpen(bool open)
        {
            if (_drawerOpen == open)
                return;

            _drawerOpen = open;
            if (!open)
            {
                SetCursorUnlocked(false);
            }
        }

        private bool IsAltHeldNow()
        {
            try
            {
                Keyboard kb = Keyboard.current;
                if (kb != null)
                {
                    return (kb.leftAltKey != null && kb.leftAltKey.isPressed)
                           || (kb.rightAltKey != null && kb.rightAltKey.isPressed);
                }
            }
            catch { }

            if (!_legacyInputFailed)
            {
                try
                {
                    return Input.GetKey(KeyCode.LeftAlt) || Input.GetKey(KeyCode.RightAlt);
                }
                catch
                {
                    _legacyInputFailed = true;
                }
            }

            return _altHeldFallback;
        }

        private void SetCursorUnlocked(bool unlock)
        {
            if (_cursorFlagApplied == unlock)
                return;

            try
            {
                // Recenter virtual joystick on both ALT press and ALT release so mouse never yanks the aircraft
                if (PlayerSettings.virtualJoystickEnabled)
                {
                    SceneSingleton<FlightHud>.i?.SetVirtualJoystick(Vector3.zero);
                }
            }
            catch { }

            try
            {
                CursorManager.SetFlag(UtilitiesCursorFlag, unlock);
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

        private void HandleGuiFallbackKeys(Event ev, Aircraft aircraft, Pilot pilot)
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
                return;

            KeyCode kc = ev.keyCode;
            bool handled = false;

            if (kc == _config.ToggleDrawerKey.Value)
            {
                SetDrawerOpen(!_drawerOpen);
                handled = true;
            }
            else
            {
                handled = DispatchHotkeyToTools(kc, ev.shift, ev.control, aircraft, pilot);
            }

            if (handled)
            {
                ev.Use();
            }
        }

        private bool DispatchHotkeyToTools(KeyCode key, bool shift, bool ctrl, Aircraft aircraft, Pilot pilot)
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                if (_tools[i].HandleHotkey(key, shift, ctrl, aircraft, pilot))
                    return true;
            }
            return false;
        }

        private void EnsureBlocker()
        {
            if (_blockerCanvasObj != null)
                return;

            _blockerCanvasObj = new GameObject("VariousUtilities_IMGUIClickBlocker");
            UnityEngine.Object.DontDestroyOnLoad(_blockerCanvasObj);

            Canvas canvas = _blockerCanvasObj.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            canvas.sortingOrder = 32705;
            _blockerCanvasObj.AddComponent<GraphicRaycaster>();

            GameObject go = new GameObject("DrawerBlocker");
            go.transform.SetParent(_blockerCanvasObj.transform, false);
            Image img = go.AddComponent<Image>();
            img.color = new Color(0f, 0f, 0f, 0f);
            img.raycastTarget = true;

            RectTransform rt = img.rectTransform;
            rt.anchorMin = Vector2.zero;
            rt.anchorMax = Vector2.zero;
            rt.pivot = new Vector2(0f, 1f);
            _blockerRectTransform = rt;
        }

        private void UpdateBlocker(bool active, Rect rect)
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

            if (_blockerRectTransform != null)
            {
                _blockerRectTransform.anchoredPosition = new Vector2(rect.x, Screen.height - rect.y);
                _blockerRectTransform.sizeDelta = new Vector2(rect.width, rect.height);
            }
        }
    }
}
