using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using NuclearOption.SavedMission;
using UnityEngine;
using UnityEngine.UI;

namespace CustomAiTargetingPrototype
{
    internal class EditorTargetingUI
    {
        private readonly CustomAiTargetingPlugin _plugin;

        private bool _windowOpen;
        private Rect _windowRect = new Rect(960f, 86f, 540f, 620f);
        private bool _windowPositioned;
        private const int WindowId = 948271;

        private int _selectedDirectiveIdx = -1;
        private Vector2 _directiveListScroll;
        private Vector2 _detailScroll;
        private Vector2 _targetPickerScroll;
        private Vector2 _unitPickerScroll;

        private bool _showUnitPicker;
        private bool _showTargetPicker;
        private string _unitSearch = "";
        private string _targetSearch = "";
        private int _targetCategoryIdx; // 0=All, 1=Airbases, 2=Buildings, 3=Vehicles, 4=Ships, 5=Aircraft, 6=Groups
        private bool _onlyEnemyTargets = true;

        private string _statusToast = "";
        private float _statusToastUntil;

        private readonly List<SavedUnit> _selectedEditorAircraft = new List<SavedUnit>();

        private GUIStyle _headerStyle;
        private GUIStyle _boxStyle;
        private GUIStyle _chipStyle;
        private GUIStyle _mutedStyle;
        private bool _stylesInit;

        // Invisible uGUI raycast blocker so clicks/scrolls on the IMGUI window never pass through to editor UI or 3D map
        private GameObject _blockerCanvasObj;
        private RectTransform _toggleBlockerRect;
        private RectTransform _windowBlockerRect;

        private static readonly string[] TargetCategories = { "All", "Airbases", "Buildings", "Vehicles", "Ships", "Aircraft", "Groups" };
        private static readonly string[] FormationShapes = { "Vee", "EchelonRight", "EchelonLeft", "LineAbreast", "Trail" };

        public EditorTargetingUI(CustomAiTargetingPlugin plugin)
        {
            _plugin = plugin;
        }

        public void Dispose()
        {
            if (_blockerCanvasObj != null)
            {
                UnityEngine.Object.Destroy(_blockerCanvasObj);
                _blockerCanvasObj = null;
                _toggleBlockerRect = null;
                _windowBlockerRect = null;
            }
        }

        private void EnsureBlocker()
        {
            if (_blockerCanvasObj != null) return;
            _blockerCanvasObj = new GameObject("CustomAiTargeting_IMGUIClickBlocker");
            UnityEngine.Object.DontDestroyOnLoad(_blockerCanvasObj);

            var canvas = _blockerCanvasObj.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            canvas.sortingOrder = 32701;
            _blockerCanvasObj.AddComponent<GraphicRaycaster>();

            _toggleBlockerRect = CreateBlockerPanel(_blockerCanvasObj.transform, "ToggleBlocker");
            _windowBlockerRect = CreateBlockerPanel(_blockerCanvasObj.transform, "WindowBlocker");
        }

        private static RectTransform CreateBlockerPanel(Transform parent, string name)
        {
            var go = new GameObject(name);
            go.transform.SetParent(parent, false);
            var img = go.AddComponent<Image>();
            img.color = new Color(0f, 0f, 0f, 0f);
            img.raycastTarget = true;
            var rt = img.rectTransform;
            rt.anchorMin = Vector2.zero;
            rt.anchorMax = Vector2.zero;
            rt.pivot = new Vector2(0f, 1f);
            return rt;
        }

        private void UpdateBlocker(bool editorActive, Rect toggleRect, bool windowOpen, Rect windowRect)
        {
            if (!editorActive)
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

            ApplyRect(_toggleBlockerRect, toggleRect, true);
            ApplyRect(_windowBlockerRect, windowRect, windowOpen);
        }

        private static void ApplyRect(RectTransform rt, Rect imguiRect, bool visible)
        {
            if (rt == null) return;
            if (rt.gameObject.activeSelf != visible)
            {
                rt.gameObject.SetActive(visible);
            }
            if (visible)
            {
                rt.anchoredPosition = new Vector2(imguiRect.x, Screen.height - imguiRect.y);
                rt.sizeDelta = new Vector2(imguiRect.width, imguiRect.height);
            }
        }

        public void SetSelectedAircraft(IEnumerable<SavedUnit> units)
        {
            _selectedEditorAircraft.Clear();
            if (units == null) return;
            foreach (var u in units)
            {
                if (u is SavedAircraft)
                {
                    _selectedEditorAircraft.Add(u);
                }
            }
        }

        public void ClearSelectedAircraft()
        {
            _selectedEditorAircraft.Clear();
        }

        public void ShowToast(string message, float seconds = 4f)
        {
            _statusToast = message ?? "";
            _statusToastUntil = Time.realtimeSinceStartup + seconds;
        }

        private bool _legacyInputFailed;

        public void OnUpdate()
        {
            if (GameManager.gameState != GameState.Editor)
            {
                UpdateBlocker(false, default, false, default);
                return;
            }

            if (_legacyInputFailed)
            {
                return;
            }

            try
            {
                if (Input.GetKeyDown(KeyCode.F8))
                {
                    _windowOpen = !_windowOpen;
                }
            }
            catch
            {
                _legacyInputFailed = true;
            }
        }

        public void OnGUI()
        {
            if (GameManager.gameState != GameState.Editor)
            {
                return;
            }

            if (Event.current != null && Event.current.type == EventType.KeyDown && Event.current.keyCode == KeyCode.F8)
            {
                _windowOpen = !_windowOpen;
                Event.current.Use();
            }

            InitStyles();

            var directives = _plugin.GetEditableDirectives();
            string dirtyMark = _plugin.IsEditorDirty ? "*" : "";
            string toggleLabel = $"AI Targets ({directives.Count}){dirtyMark} [F8]";

            // Placed below the Mission Editor's top navbar, right-aligned (F7 sits cleanly to the left with an 8px gap)
            float btnW = 180f;
            float btnH = 26f;
            Rect toggleRect = new Rect(Screen.width - btnW - 12f, 52f, btnW, btnH);
            if (GUI.Button(toggleRect, toggleLabel))
            {
                _windowOpen = !_windowOpen;
            }

            if (!_windowOpen)
            {
                UpdateBlocker(true, toggleRect, false, default);
                return;
            }

            if (!_windowPositioned)
            {
                _windowPositioned = true;
                _windowRect.x = Mathf.Max(12f, Screen.width - _windowRect.width - 12f);
                _windowRect.y = 86f;
            }

            // Clamp window inside screen bounds
            _windowRect.x = Mathf.Clamp(_windowRect.x, 0f, Mathf.Max(0f, Screen.width - _windowRect.width));
            _windowRect.y = Mathf.Clamp(_windowRect.y, 0f, Mathf.Max(0f, Screen.height - _windowRect.height));

            _windowRect = GUI.Window(WindowId, _windowRect, DrawWindow, $"Custom AI Targeting Editor{dirtyMark}  (F8)");
            UpdateBlocker(true, toggleRect, true, _windowRect);
        }

        private void InitStyles()
        {
            if (_stylesInit) return;
            _stylesInit = true;

            _headerStyle = new GUIStyle(GUI.skin.label)
            {
                fontStyle = FontStyle.Bold,
                fontSize = 13
            };
            _boxStyle = new GUIStyle(GUI.skin.box)
            {
                padding = new RectOffset(8, 8, 6, 6)
            };
            _chipStyle = new GUIStyle(GUI.skin.button)
            {
                fontSize = 11,
                padding = new RectOffset(6, 6, 2, 2)
            };
            _mutedStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                wordWrap = true
            };
            _mutedStyle.normal.textColor = new Color(0.75f, 0.78f, 0.82f);
        }

        private void DrawWindow(int id)
        {
            var directives = _plugin.GetEditableDirectives();
            var mission = MissionManager.CurrentMission;

            // --- Selected Aircraft Quick-Bar ---
            GUILayout.BeginVertical(_boxStyle);
            if (_selectedEditorAircraft.Count > 0)
            {
                string names = string.Join(", ", _selectedEditorAircraft.Select(a => a.UniqueName).Take(4));
                if (_selectedEditorAircraft.Count > 4) names += $" (+{_selectedEditorAircraft.Count - 4} more)";
                GUILayout.Label($"Editor Selection ({_selectedEditorAircraft.Count} aircraft): {names}", _headerStyle);

                GUILayout.BeginHorizontal();
                if (GUILayout.Button("+ Directive from Selection", GUILayout.Height(24)))
                {
                    var d = new TargetingDirective
                    {
                        id = $"directive-{directives.Count + 1}",
                        unitNames = _selectedEditorAircraft
                            .Select(a => a.UniqueName)
                            .Where(n => !string.IsNullOrEmpty(n))
                            .Distinct(StringComparer.OrdinalIgnoreCase)
                            .ToList(),
                        groupNames = new List<string>(),
                        targets = new List<string>()
                    };
                    directives.Add(d);
                    _selectedDirectiveIdx = directives.Count - 1;
                    _showTargetPicker = true;
                    _plugin.MarkEditorDirty();
                }

                // Offer group quick-create if selected aircraft belong to a UnitGroup
                string firstGroup = _selectedEditorAircraft
                    .Select(a => a.groupUniqueName)
                    .FirstOrDefault(g => !string.IsNullOrEmpty(g));
                if (!string.IsNullOrEmpty(firstGroup))
                {
                    if (GUILayout.Button($"+ Directive for Group ({firstGroup})", GUILayout.Height(24)))
                    {
                        var d = new TargetingDirective
                        {
                            id = $"group-{firstGroup}",
                            unitNames = new List<string>(),
                            groupNames = new List<string> { firstGroup },
                            targets = new List<string>()
                        };
                        directives.Add(d);
                        _selectedDirectiveIdx = directives.Count - 1;
                        _showTargetPicker = true;
                        _plugin.MarkEditorDirty();
                    }
                }
                GUILayout.EndHorizontal();
            }
            else
            {
                GUILayout.Label("Select an AI aircraft in the Mission Editor to quick-assign, or add a directive below.", _mutedStyle);
            }
            GUILayout.EndVertical();

            GUILayout.Space(4);

            // --- Directive List ---
            GUILayout.BeginHorizontal();
            GUILayout.Label($"Mission Directives ({directives.Count})", _headerStyle);
            GUILayout.FlexibleSpace();
            if (GUILayout.Button("+ New Blank", GUILayout.Width(95)))
            {
                directives.Add(new TargetingDirective
                {
                    id = $"directive-{directives.Count + 1}",
                    unitNames = new List<string>(),
                    groupNames = new List<string>(),
                    targets = new List<string>()
                });
                _selectedDirectiveIdx = directives.Count - 1;
                _plugin.MarkEditorDirty();
            }
            if (GUILayout.Button("Reload", GUILayout.Width(65)))
            {
                bool loaded = _plugin.TryLoadSidecarForMission(mission);
                _selectedDirectiveIdx = directives.Count > 0 ? 0 : -1;
                ShowToast(loaded ? "Reloaded sidecar from disk." : "No sidecar file found on disk.");
            }
            GUILayout.EndHorizontal();

            _directiveListScroll = GUILayout.BeginScrollView(_directiveListScroll, _boxStyle, GUILayout.Height(95));
            if (directives.Count == 0)
            {
                GUILayout.Label("No custom AI targeting directives configured for this mission.", _mutedStyle);
            }
            else
            {
                for (int i = 0; i < directives.Count; i++)
                {
                    var d = directives[i];
                    GUILayout.BeginHorizontal();
                    bool isSelected = i == _selectedDirectiveIdx;
                    string summary = $"{(isSelected ? "> " : "  ")}{(string.IsNullOrEmpty(d.id) ? $"Directive #{i + 1}" : d.id)}  " +
                                     $"[{d.unitNames.Count}u / {d.groupNames.Count}g -> {d.targets.Count} target(s)]";
                    if (GUILayout.Button(summary, isSelected ? _headerStyle : GUI.skin.button))
                    {
                        _selectedDirectiveIdx = i;
                    }
                    if (GUILayout.Button("X", GUILayout.Width(26)))
                    {
                        directives.RemoveAt(i);
                        if (_selectedDirectiveIdx >= directives.Count) _selectedDirectiveIdx = directives.Count - 1;
                        _plugin.MarkEditorDirty();
                        GUILayout.EndHorizontal();
                        break;
                    }
                    GUILayout.EndHorizontal();
                }
            }
            GUILayout.EndScrollView();

            GUILayout.Space(4);

            // --- Selected Directive Editor ---
            _detailScroll = GUILayout.BeginScrollView(_detailScroll, _boxStyle);
            if (_selectedDirectiveIdx >= 0 && _selectedDirectiveIdx < directives.Count)
            {
                DrawDirectiveDetails(directives[_selectedDirectiveIdx], mission);
            }
            else
            {
                GUILayout.Label("Click a directive above (or create one from your selection) to edit its units, targets, and flight profile.", _mutedStyle);
            }
            GUILayout.EndScrollView();

            GUILayout.Space(4);

            // --- Footer / Save Bar ---
            if (!string.IsNullOrEmpty(_statusToast) && Time.realtimeSinceStartup < _statusToastUntil)
            {
                GUILayout.Label(_statusToast, _headerStyle);
            }

            string sidecarPath = _plugin.GetLoadedSidecarPath();
            string pathLabel = !string.IsNullOrEmpty(sidecarPath)
                ? $"Sidecar: {sidecarPath}"
                : $"Sidecar: (auto-saves beside '{mission?.Name ?? "Mission"}.json' when you save)";
            GUILayout.Label(pathLabel, _mutedStyle);

            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Save Sidecar Now", GUILayout.Height(28)))
            {
                if (_plugin.SaveSidecarForCurrentMission(out string savedPath, out string error))
                {
                    ShowToast($"Saved: {savedPath}");
                }
                else
                {
                    ShowToast($"Save failed: {error}");
                }
            }
            if (GUILayout.Button("Close [F8]", GUILayout.Width(95), GUILayout.Height(28)))
            {
                _windowOpen = false;
            }
            GUILayout.EndHorizontal();

            GUI.DragWindow(new Rect(0, 0, 10000, 24));
        }

        private void DrawDirectiveDetails(TargetingDirective d, Mission mission)
        {
            // Directive ID
            GUILayout.BeginHorizontal();
            GUILayout.Label("ID:", GUILayout.Width(35));
            string newId = GUILayout.TextField(d.id ?? "");
            if (newId != d.id)
            {
                d.id = newId;
                _plugin.MarkEditorDirty();
            }
            GUILayout.EndHorizontal();

            GUILayout.Space(6);

            // --- Assigned Aircraft & Unit Groups ---
            GUILayout.BeginHorizontal();
            GUILayout.Label("Assigned Aircraft & Groups", _headerStyle);
            GUILayout.FlexibleSpace();
            if (_selectedEditorAircraft.Count > 0 && GUILayout.Button("+ Add Selected", _chipStyle))
            {
                foreach (var ac in _selectedEditorAircraft)
                {
                    if (!string.IsNullOrEmpty(ac.UniqueName) &&
                        !d.unitNames.Any(u => string.Equals(u, ac.UniqueName, StringComparison.OrdinalIgnoreCase)))
                    {
                        d.unitNames.Add(ac.UniqueName);
                        _plugin.MarkEditorDirty();
                    }
                }
            }
            if (GUILayout.Button(_showUnitPicker ? "Hide Picker" : "+ Pick Aircraft/Group", _chipStyle))
            {
                _showUnitPicker = !_showUnitPicker;
            }
            GUILayout.EndHorizontal();

            // Chips for assigned units
            if (d.unitNames.Count == 0 && d.groupNames.Count == 0)
            {
                GUILayout.Label("  (none assigned yet)", _mutedStyle);
            }
            else
            {
                for (int i = 0; i < d.unitNames.Count; i++)
                {
                    GUILayout.BeginHorizontal();
                    GUILayout.Label($"  Unit: {d.unitNames[i]}");
                    if (GUILayout.Button("x", _chipStyle, GUILayout.Width(22)))
                    {
                        d.unitNames.RemoveAt(i);
                        _plugin.MarkEditorDirty();
                        GUILayout.EndHorizontal();
                        break;
                    }
                    GUILayout.EndHorizontal();
                }
                for (int i = 0; i < d.groupNames.Count; i++)
                {
                    GUILayout.BeginHorizontal();
                    GUILayout.Label($"  Group: {d.groupNames[i]}");
                    if (GUILayout.Button("x", _chipStyle, GUILayout.Width(22)))
                    {
                        d.groupNames.RemoveAt(i);
                        _plugin.MarkEditorDirty();
                        GUILayout.EndHorizontal();
                        break;
                    }
                    GUILayout.EndHorizontal();
                }
            }

            if (_showUnitPicker && mission != null)
            {
                DrawUnitPicker(d, mission);
            }

            GUILayout.Space(8);

            // --- Ordered Target Priority List ---
            GUILayout.BeginHorizontal();
            GUILayout.Label("Priority Targets (1st alive target is engaged)", _headerStyle);
            GUILayout.FlexibleSpace();
            if (GUILayout.Button(_showTargetPicker ? "Hide Picker" : "+ Add Target", _chipStyle))
            {
                _showTargetPicker = !_showTargetPicker;
            }
            GUILayout.EndHorizontal();

            if (d.targets.Count == 0)
            {
                GUILayout.Label("  (no targets assigned yet)", _mutedStyle);
            }
            else
            {
                for (int i = 0; i < d.targets.Count; i++)
                {
                    GUILayout.BeginHorizontal();
                    GUILayout.Label($"  {i + 1}. {d.targets[i]}");
                    if (i > 0 && GUILayout.Button("^", _chipStyle, GUILayout.Width(22)))
                    {
                        string tmp = d.targets[i - 1];
                        d.targets[i - 1] = d.targets[i];
                        d.targets[i] = tmp;
                        _plugin.MarkEditorDirty();
                    }
                    if (i < d.targets.Count - 1 && GUILayout.Button("v", _chipStyle, GUILayout.Width(22)))
                    {
                        string tmp = d.targets[i + 1];
                        d.targets[i + 1] = d.targets[i];
                        d.targets[i] = tmp;
                        _plugin.MarkEditorDirty();
                    }
                    if (GUILayout.Button("x", _chipStyle, GUILayout.Width(22)))
                    {
                        d.targets.RemoveAt(i);
                        _plugin.MarkEditorDirty();
                        GUILayout.EndHorizontal();
                        break;
                    }
                    GUILayout.EndHorizontal();
                }
            }

            if (_showTargetPicker && mission != null)
            {
                DrawTargetPicker(d, mission);
            }

            GUILayout.Space(8);

            // --- Behavior & Flight Profile Options ---
            GUILayout.Label("Behavior & Flight Profile", _headerStyle);

            bool preBriefed = GUILayout.Toggle(d.preBriefedIntel, " Pre-Briefed Intel (track unspotted targets automatically)");
            if (preBriefed != d.preBriefedIntel) { d.preBriefedIntel = preBriefed; _plugin.MarkEditorDirty(); }

            bool ignoreSat = GUILayout.Toggle(d.ignoreAlliedSaturation, " Ignore Allied Saturation (multi-ship flights press same target)");
            if (ignoreSat != d.ignoreAlliedSaturation) { d.ignoreAlliedSaturation = ignoreSat; _plugin.MarkEditorDirty(); }

            bool strictOnly = GUILayout.Toggle(d.strictTargetsOnly, " Strict Targets Only (weapons only lock designated targets, no nearby AA/units)");
            if (strictOnly != d.strictTargetsOnly) { d.strictTargetsOnly = strictOnly; _plugin.MarkEditorDirty(); }

            bool ignoreThreat = GUILayout.Toggle(d.ignoreThreatAvoidance, " Ignore Threat Avoidance (do not veer off course around SAMs)");
            if (ignoreThreat != d.ignoreThreatAvoidance) { d.ignoreThreatAvoidance = ignoreThreat; _plugin.MarkEditorDirty(); }

            bool ignoreAllThreats = GUILayout.Toggle(d.ignoreAllThreats, " Ignore Threats (ignore incoming missiles & threats, blindly attack then RTB)");
            if (ignoreAllThreats != d.ignoreAllThreats) { d.ignoreAllThreats = ignoreAllThreats; _plugin.MarkEditorDirty(); }

            bool fallback = GUILayout.Toggle(d.fallbackToVanilla, " Fallback to Vanilla AI when targets destroyed / out of ammo");
            if (fallback != d.fallbackToVanilla) { d.fallbackToVanilla = fallback; _plugin.MarkEditorDirty(); }

            GUILayout.BeginHorizontal();
            bool forceBombAlt = GUILayout.Toggle(d.forceBombingAltitude, " Force Bombing Altitude (m AGL):", GUILayout.Width(235));
            if (forceBombAlt != d.forceBombingAltitude) { d.forceBombingAltitude = forceBombAlt; _plugin.MarkEditorDirty(); }
            string bombAltStr = GUILayout.TextField(d.bombingAltitude.ToString("0", CultureInfo.InvariantCulture), GUILayout.Width(70));
            if (float.TryParse(bombAltStr, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedBombAlt) &&
                Math.Abs(parsedBombAlt - d.bombingAltitude) > 0.01f)
            {
                d.bombingAltitude = Mathf.Clamp(parsedBombAlt, 100f, 8000f);
                _plugin.MarkEditorDirty();
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            bool flyForm = GUILayout.Toggle(d.flyInFormation, " Fly in Formation (spacing m):", GUILayout.Width(235));
            if (flyForm != d.flyInFormation) { d.flyInFormation = flyForm; _plugin.MarkEditorDirty(); }
            string spacingStr = GUILayout.TextField(d.formationSpacing.ToString("0", CultureInfo.InvariantCulture), GUILayout.Width(70));
            if (float.TryParse(spacingStr, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedSpacing) &&
                Math.Abs(parsedSpacing - d.formationSpacing) > 0.01f)
            {
                d.formationSpacing = Mathf.Clamp(parsedSpacing, 60f, 1500f);
                _plugin.MarkEditorDirty();
            }
            GUILayout.EndHorizontal();

            if (d.flyInFormation)
            {
                int curShapeIdx = Array.FindIndex(FormationShapes, s => string.Equals(s, d.formationShape ?? "Vee", StringComparison.OrdinalIgnoreCase));
                if (curShapeIdx < 0) curShapeIdx = 0;
                int newShapeIdx = GUILayout.SelectionGrid(curShapeIdx, FormationShapes, 5, _chipStyle);
                if (newShapeIdx != curShapeIdx)
                {
                    d.formationShape = FormationShapes[newShapeIdx];
                    _plugin.MarkEditorDirty();
                }
            }

            GUILayout.BeginHorizontal();
            GUILayout.Label("Min Ingress Alt (m, 0=vanilla):", GUILayout.Width(195));
            string altStr = GUILayout.TextField(d.minIngressAltitude.ToString("0", CultureInfo.InvariantCulture), GUILayout.Width(70));
            if (float.TryParse(altStr, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedAlt) &&
                Math.Abs(parsedAlt - d.minIngressAltitude) > 0.01f)
            {
                d.minIngressAltitude = Mathf.Clamp(parsedAlt, 0f, 8000f);
                _plugin.MarkEditorDirty();
            }

            GUILayout.Space(8);
            GUILayout.Label("Release Dist (m):", GUILayout.Width(105));
            string relStr = GUILayout.TextField(d.releaseDistance.ToString("0", CultureInfo.InvariantCulture), GUILayout.Width(70));
            if (float.TryParse(relStr, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedRel) &&
                Math.Abs(parsedRel - d.releaseDistance) > 0.01f)
            {
                d.releaseDistance = Mathf.Clamp(parsedRel, 500f, 50000f);
                _plugin.MarkEditorDirty();
            }
            GUILayout.EndHorizontal();
        }

        private void DrawUnitPicker(TargetingDirective d, Mission mission)
        {
            GUILayout.BeginVertical(_boxStyle);
            GUILayout.BeginHorizontal();
            GUILayout.Label("Filter:", GUILayout.Width(42));
            _unitSearch = GUILayout.TextField(_unitSearch ?? "");
            GUILayout.EndHorizontal();

            _unitPickerScroll = GUILayout.BeginScrollView(_unitPickerScroll, GUILayout.Height(110));
            string filter = (_unitSearch ?? "").Trim();

            if (mission.unitGroups != null)
            {
                foreach (var g in mission.unitGroups)
                {
                    if (g == null || string.IsNullOrEmpty(g.UniqueName)) continue;
                    if (!string.IsNullOrEmpty(filter) &&
                        g.UniqueName.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0 &&
                        (g.DisplayName == null || g.DisplayName.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0))
                        continue;

                    if (GUILayout.Button($"[Group] {g.UniqueName}" + (string.IsNullOrEmpty(g.DisplayName) ? "" : $" ({g.DisplayName})"), _chipStyle))
                    {
                        if (!d.groupNames.Any(x => string.Equals(x, g.UniqueName, StringComparison.OrdinalIgnoreCase)))
                        {
                            d.groupNames.Add(g.UniqueName);
                            _plugin.MarkEditorDirty();
                        }
                    }
                }
            }

            if (mission.aircraft != null)
            {
                foreach (var ac in mission.aircraft)
                {
                    if (ac == null || string.IsNullOrEmpty(ac.UniqueName)) continue;
                    if (!string.IsNullOrEmpty(filter) &&
                        ac.UniqueName.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0 &&
                        (ac.type == null || ac.type.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0) &&
                        (ac.faction == null || ac.faction.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0))
                        continue;

                    if (GUILayout.Button($"[Aircraft] {ac.UniqueName} ({ac.type}, {ac.faction})", _chipStyle))
                    {
                        if (!d.unitNames.Any(x => string.Equals(x, ac.UniqueName, StringComparison.OrdinalIgnoreCase)))
                        {
                            d.unitNames.Add(ac.UniqueName);
                            _plugin.MarkEditorDirty();
                        }
                    }
                }
            }

            GUILayout.EndScrollView();
            GUILayout.EndVertical();
        }

        private void DrawTargetPicker(TargetingDirective d, Mission mission)
        {
            GUILayout.BeginVertical(_boxStyle);

            // Determine attacker faction if possible so we can filter to enemy targets by default
            string attackerFaction = InferAttackerFaction(d, mission);

            GUILayout.BeginHorizontal();
            GUILayout.Label("Search:", GUILayout.Width(48));
            _targetSearch = GUILayout.TextField(_targetSearch ?? "");
            _onlyEnemyTargets = GUILayout.Toggle(_onlyEnemyTargets, string.IsNullOrEmpty(attackerFaction) ? " Enemy only" : $" != {attackerFaction}", GUILayout.Width(115));
            GUILayout.EndHorizontal();

            _targetCategoryIdx = GUILayout.SelectionGrid(_targetCategoryIdx, TargetCategories, 4, _chipStyle);

            _targetPickerScroll = GUILayout.BeginScrollView(_targetPickerScroll, GUILayout.Height(130));
            string filter = (_targetSearch ?? "").Trim();
            int shown = 0;
            const int maxShown = 80;

            bool wantAirbases = _targetCategoryIdx == 0 || _targetCategoryIdx == 1;
            bool wantBuildings = _targetCategoryIdx == 0 || _targetCategoryIdx == 2;
            bool wantVehicles = _targetCategoryIdx == 0 || _targetCategoryIdx == 3;
            bool wantShips = _targetCategoryIdx == 0 || _targetCategoryIdx == 4;
            bool wantAircraft = _targetCategoryIdx == 0 || _targetCategoryIdx == 5;
            bool wantGroups = _targetCategoryIdx == 0 || _targetCategoryIdx == 6;

            if (wantAirbases)
            {
                var seenAb = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var kv in FactionRegistry.airbaseLookup)
                {
                    if (shown >= maxShown) break;
                    string abName = kv.Key;
                    var ab = kv.Value;
                    if (string.IsNullOrEmpty(abName) || !seenAb.Add(abName)) continue;
                    string abFaction = ab?.CurrentHQ?.faction?.factionName ?? ab?.SavedAirbase?.faction ?? "Neutral";
                    if (_onlyEnemyTargets && !string.IsNullOrEmpty(attackerFaction) &&
                        string.Equals(abFaction, attackerFaction, StringComparison.OrdinalIgnoreCase))
                        continue;
                    if (!MatchesFilter(abName, abFaction, filter)) continue;

                    string spec = "airbase:" + abName;
                    if (GUILayout.Button($"[Airbase] {abName} ({abFaction})", _chipStyle))
                    {
                        AddTargetSpec(d, spec);
                    }
                    shown++;
                }
            }

            if (wantBuildings && mission.buildings != null)
            {
                shown += DrawUnitListButtons(d, mission.buildings, "Building", attackerFaction, filter, maxShown - shown);
            }
            if (wantVehicles && mission.vehicles != null)
            {
                shown += DrawUnitListButtons(d, mission.vehicles, "Vehicle", attackerFaction, filter, maxShown - shown);
            }
            if (wantShips && mission.ships != null)
            {
                shown += DrawUnitListButtons(d, mission.ships, "Ship", attackerFaction, filter, maxShown - shown);
            }
            if (wantAircraft && mission.aircraft != null)
            {
                shown += DrawUnitListButtons(d, mission.aircraft, "Aircraft", attackerFaction, filter, maxShown - shown);
            }
            if (wantGroups && mission.unitGroups != null)
            {
                foreach (var g in mission.unitGroups)
                {
                    if (shown >= maxShown) break;
                    if (g == null || string.IsNullOrEmpty(g.UniqueName)) continue;
                    if (!MatchesFilter(g.UniqueName, g.DisplayName, filter)) continue;
                    string spec = "group:" + g.UniqueName;
                    if (GUILayout.Button($"[Group] {g.UniqueName}", _chipStyle))
                    {
                        AddTargetSpec(d, spec);
                    }
                    shown++;
                }
            }

            if (shown == 0)
            {
                GUILayout.Label("No matching targets found.", _mutedStyle);
            }
            else if (shown >= maxShown)
            {
                GUILayout.Label($"Showing first {maxShown} matches — type in Search to narrow down.", _mutedStyle);
            }

            GUILayout.EndScrollView();
            GUILayout.EndVertical();
        }

        private int DrawUnitListButtons<T>(TargetingDirective d, List<T> units, string tag, string attackerFaction, string filter, int remaining) where T : SavedUnit
        {
            int added = 0;
            foreach (var u in units)
            {
                if (added >= remaining) break;
                if (u == null || string.IsNullOrEmpty(u.UniqueName)) continue;
                if (_onlyEnemyTargets && !string.IsNullOrEmpty(attackerFaction) &&
                    (string.IsNullOrEmpty(u.faction) || string.Equals(u.faction, attackerFaction, StringComparison.OrdinalIgnoreCase)))
                    continue;
                if (!MatchesFilter(u.UniqueName, u.type + " " + u.faction, filter)) continue;

                if (GUILayout.Button($"[{tag}] {u.UniqueName} ({u.type}, {u.faction})", _chipStyle))
                {
                    AddTargetSpec(d, u.UniqueName);
                }
                added++;
            }
            return added;
        }

        private void AddTargetSpec(TargetingDirective d, string spec)
        {
            if (string.IsNullOrWhiteSpace(spec)) return;
            if (!d.targets.Any(t => string.Equals(t, spec, StringComparison.OrdinalIgnoreCase)))
            {
                d.targets.Add(spec);
                _plugin.MarkEditorDirty();
            }
        }

        private static bool MatchesFilter(string primary, string secondary, string filter)
        {
            if (string.IsNullOrEmpty(filter)) return true;
            if (!string.IsNullOrEmpty(primary) && primary.IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0) return true;
            if (!string.IsNullOrEmpty(secondary) && secondary.IndexOf(filter, StringComparison.OrdinalIgnoreCase) >= 0) return true;
            return false;
        }

        private static string InferAttackerFaction(TargetingDirective d, Mission mission)
        {
            if (mission?.aircraft == null || d == null) return null;
            if (d.unitNames != null && d.unitNames.Count > 0)
            {
                var first = mission.aircraft.FirstOrDefault(a =>
                    a != null && d.unitNames.Any(n => string.Equals(n, a.UniqueName, StringComparison.OrdinalIgnoreCase)));
                if (first != null && !string.IsNullOrEmpty(first.faction)) return first.faction;
            }
            if (d.groupNames != null && d.groupNames.Count > 0)
            {
                var first = mission.aircraft.FirstOrDefault(a =>
                    a != null && !string.IsNullOrEmpty(a.groupUniqueName) &&
                    d.groupNames.Any(g => string.Equals(g, a.groupUniqueName, StringComparison.OrdinalIgnoreCase)));
                if (first != null && !string.IsNullOrEmpty(first.faction)) return first.faction;
            }
            return null;
        }
    }
}
