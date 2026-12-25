using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using NuclearOption.SavedMission;
using UnityEngine;
using UnityEngine.UI;

namespace WingGroupPlugin
{
    internal class EditorWingGroupUI
    {
        private readonly WingGroupPlugin _plugin;

        private bool _windowOpen;
        private Rect _windowRect = new Rect(24f, 120f, 500f, 540f);
        private const int WindowId = 948392;

        private int _selectedIdx = -1;
        private Vector2 _listScroll;
        private Vector2 _detailScroll;

        private string _statusToast = "";
        private float _statusToastUntil;
        private readonly List<SavedUnit> _selectedEditorAircraft = new List<SavedUnit>();

        private GameObject _blockerCanvasObj;
        private RectTransform _toggleBlockerRect;
        private RectTransform _windowBlockerRect;

        public EditorWingGroupUI(WingGroupPlugin plugin)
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

        public void ShowToast(string msg, float seconds = 4f)
        {
            _statusToast = msg ?? "";
            _statusToastUntil = Time.realtimeSinceStartup + seconds;
        }

        public void SetSelectedAircraft(IEnumerable<SavedUnit> units)
        {
            _selectedEditorAircraft.Clear();
            if (units != null)
            {
                foreach (var u in units)
                {
                    if (u != null && !string.IsNullOrEmpty(u.UniqueName))
                        _selectedEditorAircraft.Add(u);
                }
            }
        }

        public void ClearSelectedAircraft()
        {
            _selectedEditorAircraft.Clear();
        }

        private static bool IsInMissionEditor()
        {
            return GameManager.gameState == GameState.Editor;
        }

        public void OnUpdate()
        {
            if (!IsInMissionEditor())
            {
                UpdateBlocker(false, default, false, default);
                return;
            }

            try
            {
                if (Input.GetKeyDown(KeyCode.F7))
                {
                    _windowOpen = !_windowOpen;
                }
            }
            catch { }
        }

        public void OnGUI()
        {
            if (!IsInMissionEditor())
            {
                UpdateBlocker(false, default, false, default);
                return;
            }

            if (Event.current != null && Event.current.type == EventType.KeyDown && Event.current.keyCode == KeyCode.F7)
            {
                _windowOpen = !_windowOpen;
                Event.current.Use();
            }

            Rect toggleRect = new Rect(Screen.width - 310f, 10f, 140f, 28f);
            string dirtyMark = _plugin.IsEditorDirty ? "*" : "";
            if (GUI.Button(toggleRect, $"Wing Groups{dirtyMark} (F7)"))
            {
                _windowOpen = !_windowOpen;
            }

            if (_windowOpen)
            {
                _windowRect = GUI.Window(WindowId, _windowRect, DrawWindow, "Wing Groups (Host-Only)");
            }

            UpdateBlocker(true, toggleRect, _windowOpen, _windowRect);
        }

        private void DrawWindow(int id)
        {
            var groups = _plugin.GetEditableGroups();
            if (_selectedIdx >= groups.Count) _selectedIdx = groups.Count - 1;

            GUILayout.BeginHorizontal();
            if (GUILayout.Button("+ New Wing Group", GUILayout.Height(24)))
            {
                var def = new WingGroupDefinition
                {
                    id = $"Wing_{groups.Count + 1}"
                };
                if (_selectedEditorAircraft.Count > 0)
                {
                    def.unitNames.AddRange(_selectedEditorAircraft.Select(u => u.UniqueName).Distinct());
                }
                groups.Add(def);
                _selectedIdx = groups.Count - 1;
                _plugin.MarkEditorDirty();
            }

            if (GUILayout.Button("Save Sidecar", GUILayout.Height(24)))
            {
                if (_plugin.SaveSidecarForCurrentMission(out string savedPath, out string err))
                    ShowToast($"Saved: {System.IO.Path.GetFileName(savedPath)}");
                else
                    ShowToast($"Error: {err}", 6f);
            }

            if (GUILayout.Button("Close", GUILayout.Width(60), GUILayout.Height(24)))
            {
                _windowOpen = false;
            }
            GUILayout.EndHorizontal();

            if (!string.IsNullOrEmpty(_statusToast) && Time.realtimeSinceStartup < _statusToastUntil)
            {
                GUILayout.Label(_statusToast);
            }

            GUILayout.BeginHorizontal();

            // Left list
            GUILayout.BeginVertical(GUI.skin.box, GUILayout.Width(145));
            _listScroll = GUILayout.BeginScrollView(_listScroll);
            for (int i = 0; i < groups.Count; i++)
            {
                var g = groups[i];
                string label = string.IsNullOrEmpty(g.id) ? $"Wing {i + 1}" : g.id;
                bool sel = (i == _selectedIdx);
                if (GUILayout.Button(sel ? $"> {label}" : label))
                {
                    _selectedIdx = i;
                }
            }
            GUILayout.EndScrollView();
            GUILayout.EndVertical();

            // Right details
            GUILayout.BeginVertical(GUI.skin.box);
            if (_selectedIdx >= 0 && _selectedIdx < groups.Count)
            {
                DrawGroupEditor(groups, _selectedIdx);
            }
            else
            {
                GUILayout.Label("Select or create a Wing Group.\nTip: Select aircraft in the editor first, then click '+ New Wing Group'.");
            }
            GUILayout.EndVertical();

            GUILayout.EndHorizontal();
            GUI.DragWindow(new Rect(0f, 0f, 10000f, 22f));
        }

        private void DrawGroupEditor(List<WingGroupDefinition> groups, int idx)
        {
            var g = groups[idx];
            _detailScroll = GUILayout.BeginScrollView(_detailScroll);

            GUILayout.BeginHorizontal();
            GUILayout.Label("ID:", GUILayout.Width(80));
            string newId = GUILayout.TextField(g.id ?? "");
            if (newId != g.id) { g.id = newId; _plugin.MarkEditorDirty(); }
            if (GUILayout.Button("Delete", GUILayout.Width(60)))
            {
                groups.RemoveAt(idx);
                _selectedIdx = Math.Min(idx, groups.Count - 1);
                _plugin.MarkEditorDirty();
                GUILayout.EndHorizontal();
                GUILayout.EndScrollView();
                return;
            }
            GUILayout.EndHorizontal();

            // Units
            GUILayout.Label($"Units ({g.unitNames.Count}): {string.Join(", ", g.unitNames)}");
            if (_selectedEditorAircraft.Count > 0 && GUILayout.Button($"Add Selected Editor Aircraft ({_selectedEditorAircraft.Count})"))
            {
                foreach (var u in _selectedEditorAircraft)
                {
                    if (!g.unitNames.Any(n => string.Equals(n, u.UniqueName, StringComparison.OrdinalIgnoreCase)))
                        g.unitNames.Add(u.UniqueName);
                }
                _plugin.MarkEditorDirty();
            }

            // Group Names CSV
            GUILayout.BeginHorizontal();
            GUILayout.Label("UnitGroups:", GUILayout.Width(80));
            string grpCsv = string.Join(", ", g.groupNames);
            string newGrpCsv = GUILayout.TextField(grpCsv);
            if (newGrpCsv != grpCsv)
            {
                g.groupNames = newGrpCsv.Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries).Select(s => s.Trim()).ToList();
                _plugin.MarkEditorDirty();
            }
            GUILayout.EndHorizontal();

            // Formation Shape
            int shapeIdx = Array.FindIndex(WingGroupDefinition.ValidShapes, s => string.Equals(s, g.formationShape, StringComparison.OrdinalIgnoreCase));
            if (shapeIdx < 0) shapeIdx = 0;
            GUILayout.Label("Formation Shape:");
            int newShapeIdx = GUILayout.SelectionGrid(shapeIdx, WingGroupDefinition.ValidShapes, 3);
            if (newShapeIdx != shapeIdx)
            {
                g.formationShape = WingGroupDefinition.ValidShapes[newShapeIdx];
                _plugin.MarkEditorDirty();
            }

            DrawFloatField("Spacing (m):", ref g.formationSpacing, 60f, 1500f);
            DrawFloatField("Vert Step (m):", ref g.verticalStep, 0f, 200f);
            DrawFloatField("CQC Break (m):", ref g.cqcBreakRadius, 2000f, 10000f);
            DrawFloatField("MMR CQC Aggro (m):", ref g.mmrCqcRadius, 6000f, 18000f);
            DrawFloatField("CQC Rejoin (m):", ref g.cqcRejoinRadius, 3000f, 15000f);
            DrawFloatField("Hit&Run Min (m):", ref g.hitAndRunStandoffMin, 10000f, 30000f);
            DrawFloatField("Def Pulse (s):", ref g.defensivePulseSeconds, 3f, 15f);
            DrawFloatField("Push Pulse (s):", ref g.pushInPulseSeconds, 2.5f, 12f);
            DrawFloatField("Leader Throttle Cap:", ref g.cruiseThrottleCap, 0.55f, 0.92f);
            DrawFloatField("Max Bank (deg):", ref g.maxBankAngle, 20f, 75f);

            DrawToggle("Collective leader missile defense", ref g.collectiveMissileDefense);
            DrawToggle("Evade incoming missiles", ref g.evadeIncomingMissiles);
            DrawToggle("Coordinate wing salvo budget", ref g.coordinateSalvos);
            DrawToggle("1-Missile Economy Mode", ref g.missileEconomyMode);
            DrawToggle("Strategic Routine (AA CAP / Mixed)", ref g.enableStrategicRoutine);
            DrawToggle("Avoid Enemy Radar SAMs & Ships", ref g.avoidEnemySamAndShips);
            DrawToggle("Scimitar Early Missile Warning", ref g.scimitarPrecautionEnabled);

            GUILayout.EndScrollView();
        }

        private void DrawFloatField(string label, ref float value, float min, float max)
        {
            GUILayout.BeginHorizontal();
            GUILayout.Label(label, GUILayout.Width(145));
            string text = value.ToString("0.##", CultureInfo.InvariantCulture);
            string next = GUILayout.TextField(text);
            if (next != text && float.TryParse(next, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsed))
            {
                value = Mathf.Clamp(parsed, min, max);
                _plugin.MarkEditorDirty();
            }
            GUILayout.EndHorizontal();
        }

        private void DrawToggle(string label, ref bool value)
        {
            bool next = GUILayout.Toggle(value, label);
            if (next != value)
            {
                value = next;
                _plugin.MarkEditorDirty();
            }
        }

        // ---- Invisible uGUI click-through shield ----

        private void EnsureBlocker()
        {
            if (_blockerCanvasObj != null) return;
            _blockerCanvasObj = new GameObject("WingGroupPlugin_IMGUIClickBlocker");
            UnityEngine.Object.DontDestroyOnLoad(_blockerCanvasObj);

            var canvas = _blockerCanvasObj.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            canvas.sortingOrder = 32702;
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
                    _blockerCanvasObj.SetActive(false);
                return;
            }

            EnsureBlocker();
            if (!_blockerCanvasObj.activeSelf)
                _blockerCanvasObj.SetActive(true);

            ApplyRect(_toggleBlockerRect, toggleRect, true);
            ApplyRect(_windowBlockerRect, windowRect, windowOpen);
        }

        private static void ApplyRect(RectTransform rt, Rect imguiRect, bool visible)
        {
            if (rt == null) return;
            if (rt.gameObject.activeSelf != visible)
                rt.gameObject.SetActive(visible);
            if (!visible) return;
            rt.anchoredPosition = new Vector2(imguiRect.x, Screen.height - imguiRect.y);
            rt.sizeDelta = new Vector2(imguiRect.width, imguiRect.height);
        }
    }
}
