using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using NuclearOption.MissionEditorScripts;
using NuclearOption.SavedMission;
using UnityEngine;
using UnityEngine.UI;

namespace AirSpawnPlugin
{
    internal class EditorAirSpawnUI
    {
        private readonly AirSpawnPlugin _plugin;

        private bool _windowOpen;
        private Rect _windowRect = new Rect(410f, 86f, 520f, 600f);
        private bool _windowPositioned;
        private const int WindowId = 948312;

        private int _selectedIdx = -1;
        private Vector2 _listScroll;
        private Vector2 _detailScroll;
        private Vector2 _aircraftScroll;

        // Creation form defaults
        private string _newName = "Air Spawn";
        private int _newFactionIdx = 0;
        private float _newAltitude = 8000f;

        private string _statusToast = "";
        private float _statusToastUntil;
        private bool _legacyInputFailed;

        private GUIStyle _headerStyle;
        private GUIStyle _boxStyle;
        private GUIStyle _mutedStyle;
        private GUIStyle _warnStyle;
        private GUIStyle _okStyle;
        private bool _stylesInit;

        // Invisible uGUI raycast blocker so clicks/scrolls on the IMGUI window never pass through to editor UI or 3D map
        private GameObject _blockerCanvasObj;
        private RectTransform _toggleBlockerRect;
        private RectTransform _windowBlockerRect;

        public EditorAirSpawnUI(AirSpawnPlugin plugin)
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
            _blockerCanvasObj = new GameObject("AirSpawn_IMGUIClickBlocker");
            UnityEngine.Object.DontDestroyOnLoad(_blockerCanvasObj);

            var canvas = _blockerCanvasObj.AddComponent<Canvas>();
            canvas.renderMode = RenderMode.ScreenSpaceOverlay;
            canvas.sortingOrder = 32700;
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

        public void ShowToast(string message, float seconds = 4f)
        {
            _statusToast = message ?? "";
            _statusToastUntil = Time.realtimeSinceStartup + seconds;
        }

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
                if (Input.GetKeyDown(KeyCode.F7))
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

            if (Event.current != null && Event.current.type == EventType.KeyDown && Event.current.keyCode == KeyCode.F7)
            {
                _windowOpen = !_windowOpen;
                Event.current.Use();
            }

            InitStyles();

            var entries = _plugin.GetEditableEntries();
            string dirtyMark = _plugin.IsEditorDirty ? "*" : "";
            string toggleLabel = $"Air Spawns ({entries.Count}){dirtyMark} [F7]";

            // Placed below the Mission Editor's top navbar, cleanly to the left of CustomAiTargetingPrototype's [F8] button (180px + 12px margin + 8px gap)
            float btnW = 170f;
            float btnH = 26f;
            Rect toggleRect = new Rect(Screen.width - 180f - 12f - 8f - btnW, 52f, btnW, btnH);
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
                // Position to the left of the F8 window if screen is wide enough, otherwise offset neatly
                float preferredX = Screen.width - 540f - 12f - 12f - _windowRect.width;
                _windowRect.x = Mathf.Max(12f, preferredX);
                _windowRect.y = 86f;
            }

            _windowRect.x = Mathf.Clamp(_windowRect.x, 0f, Mathf.Max(0f, Screen.width - _windowRect.width));
            _windowRect.y = Mathf.Clamp(_windowRect.y, 0f, Mathf.Max(0f, Screen.height - _windowRect.height));

            _windowRect = GUI.Window(WindowId, _windowRect, DrawWindow, $"Air Spawn Editor{dirtyMark}  (F7)");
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
            _mutedStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                wordWrap = true
            };
            _mutedStyle.normal.textColor = new Color(0.75f, 0.78f, 0.82f);

            _warnStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                wordWrap = true
            };
            _warnStyle.normal.textColor = new Color(1f, 0.75f, 0.3f);

            _okStyle = new GUIStyle(GUI.skin.label)
            {
                fontSize = 11,
                wordWrap = true
            };
            _okStyle.normal.textColor = new Color(0.45f, 0.95f, 0.55f);
        }

        private void DrawWindow(int id)
        {
            var entries = _plugin.GetEditableEntries();
            var factions = GetMissionFactionNames();

            // Top action bar
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Save Air Spawns", GUILayout.Height(24f), GUILayout.Width(130f)))
            {
                if (_plugin.SaveSidecarForCurrentMission(out string savedPath, out string err))
                {
                    ShowToast($"Saved: {Path.GetFileName(savedPath)}");
                }
                else
                {
                    ShowToast($"Save failed: {err}");
                }
            }
            GUILayout.FlexibleSpace();
            if (GUILayout.Button("Close", GUILayout.Height(24f), GUILayout.Width(65f)))
            {
                _windowOpen = false;
            }
            GUILayout.EndHorizontal();

            if (!string.IsNullOrEmpty(_statusToast) && Time.realtimeSinceStartup < _statusToastUntil)
            {
                GUILayout.Label(_statusToast, _okStyle);
            }

            // Quick Create Box
            GUILayout.BeginVertical(_boxStyle);
            GUILayout.Label("Place New Air Spawn (Configurable Hangar Preset or Individual Aircraft)", _headerStyle);

            GUILayout.BeginHorizontal();
            GUILayout.Label("Name:", GUILayout.Width(48f));
            _newName = GUILayout.TextField(_newName ?? "", GUILayout.Width(150f));
            GUILayout.Label("Alt (m):", GUILayout.Width(52f));
            string altStr = GUILayout.TextField(_newAltitude.ToString("F0", CultureInfo.InvariantCulture), GUILayout.Width(65f));
            if (float.TryParse(altStr, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedAlt))
            {
                _newAltitude = Mathf.Clamp(parsedAlt, 0f, 25000f);
            }

            // Faction cycle button
            if (factions.Count > 0)
            {
                _newFactionIdx = Mathf.Clamp(_newFactionIdx, 0, factions.Count - 1);
                if (GUILayout.Button($"Faction: {factions[_newFactionIdx]}", GUILayout.MinWidth(120f)))
                {
                    _newFactionIdx = (_newFactionIdx + 1) % factions.Count;
                }
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            if (GUILayout.Button("+ Place Air Spawn at Camera", GUILayout.Height(26f)))
            {
                string faction = factions.Count > 0 ? factions[_newFactionIdx] : "";
                float camHeading = Camera.main != null ? Mathf.Repeat(Camera.main.transform.eulerAngles.y, 360f) : 0f;
                if (_plugin.CreateAirSpawnAtCamera(_newName, faction, _newAltitude, camHeading, out var created, out string err))
                {
                    _selectedIdx = entries.IndexOf(created);
                    ShowToast($"Placed '{created.airbaseUniqueName}' at {_newAltitude:F0}m (hdg {camHeading:F0}°).");
                }
                else
                {
                    ShowToast($"Error: {err}");
                }
            }

            // Convert existing custom airbase button
            var unconverted = GetUnconvertedCustomAirbases(entries);
            GUI.enabled = unconverted.Count > 0;
            if (GUILayout.Button($"Convert Custom Airbase ({unconverted.Count})", GUILayout.Height(26f), GUILayout.Width(185f)))
            {
                var ab = unconverted[0];
                var entry = new AirSpawnEntry
                {
                    airbaseUniqueName = ab.SavedAirbase.UniqueName,
                    altitude = Mathf.Max(ab.SavedAirbase.Center.y, _newAltitude),
                    heading = 0f,
                    speedOverride = 0f,
                    spawnSpreadRadius = 120f
                };
                ab.SavedAirbase.Capturable = false;
                if (!AirSpawnPlugin.HasSolidGroundUnder(ab.SavedAirbase.SelectionPosition))
                {
                    var safeSel = AirSpawnPlugin.FindSafeSelectionPosition(ab.SavedAirbase.Center, ab.SavedAirbase.faction);
                    ab.SavedAirbase.SelectionPosition = safeSel;
                    ab.SavedAirbase.SelectionPositionWrapper.SetValue(safeSel, this);
                    if (ab.aircraftSelectionTransform != null)
                    {
                        ab.aircraftSelectionTransform.position = safeSel.ToLocalPosition();
                    }
                }
                entries.Add(entry);
                _plugin.MarkEditorDirty();
                _selectedIdx = entries.Count - 1;
                ShowToast($"Converted '{entry.airbaseUniqueName}' to Air Spawn.");
            }
            GUI.enabled = true;
            GUILayout.EndHorizontal();
            GUILayout.EndVertical();

            GUILayout.Space(4f);

            // List of configured Air Spawns
            GUILayout.Label($"Configured Air Spawns ({entries.Count})", _headerStyle);
            _listScroll = GUILayout.BeginScrollView(_listScroll, _boxStyle, GUILayout.Height(115f));
            if (entries.Count == 0)
            {
                GUILayout.Label("No air spawns configured for this mission yet. Click '+ Place Air Spawn at Camera' above.", _mutedStyle);
            }
            else
            {
                for (int i = 0; i < entries.Count; i++)
                {
                    var e = entries[i];
                    FactionRegistry.airbaseLookup.TryGetValue(e.airbaseUniqueName, out var ab);
                    string disp = ab?.SavedAirbase?.DisplayName ?? e.airbaseUniqueName;
                    string fac = ab?.SavedAirbase?.faction ?? "?";
                    string missingTag = ab == null ? " [MISSING]" : "";
                    string rowLabel = $"{(i == _selectedIdx ? "> " : "  ")}{disp} [{fac}] — {e.altitude:F0}m, {e.heading:F0}°{missingTag}";

                    if (GUILayout.Button(rowLabel, GUILayout.Height(22f)))
                    {
                        _selectedIdx = i;
                    }
                }
            }
            GUILayout.EndScrollView();

            GUILayout.Space(4f);

            // Selected Air Spawn Details
            if (_selectedIdx >= 0 && _selectedIdx < entries.Count)
            {
                DrawSelectedDetails(entries, _selectedIdx, factions);
            }
            else
            {
                GUILayout.Label("Select an air spawn above to configure altitude, heading, speed, and preview position.", _mutedStyle);
            }

            GUI.DragWindow(new Rect(0f, 0f, 10000f, 22f));
        }

        private void DrawSelectedDetails(List<AirSpawnEntry> entries, int idx, List<string> factions)
        {
            var entry = entries[idx];
            FactionRegistry.airbaseLookup.TryGetValue(entry.airbaseUniqueName, out var airbase);
            SavedAirbase saved = airbase?.SavedAirbase;

            _detailScroll = GUILayout.BeginScrollView(_detailScroll, _boxStyle);
            GUILayout.Label($"Selected: {entry.airbaseUniqueName}", _headerStyle);

            if (saved != null)
            {
                // Display Name
                GUILayout.BeginHorizontal();
                GUILayout.Label("Display Name:", GUILayout.Width(100f));
                string newDisp = GUILayout.TextField(saved.DisplayName ?? "");
                if (newDisp != saved.DisplayName)
                {
                    saved.DisplayName = newDisp;
                }
                GUILayout.EndHorizontal();

                // Faction
                GUILayout.BeginHorizontal();
                GUILayout.Label("Faction:", GUILayout.Width(100f));
                if (factions.Count > 0)
                {
                    int curFacIdx = factions.FindIndex(f => string.Equals(f, saved.faction, StringComparison.OrdinalIgnoreCase));
                    if (curFacIdx < 0) curFacIdx = 0;
                    if (GUILayout.Button(string.IsNullOrEmpty(saved.faction) ? "(None)" : saved.faction, GUILayout.Width(160f)))
                    {
                        string nextFac = factions[(curFacIdx + 1) % factions.Count];
                        saved.faction = nextFac;
                        airbase.EditorSetFaction(nextFac, setAttachedAirbaseFaction: false);
                        MissionEditor.CreateFlagForAirbase(airbase);
                    }
                }
                if (GUILayout.Button("Focus Camera", GUILayout.Width(105f)))
                {
                    SceneSingleton<CameraStateManager>.i.FocusAirbase(airbase, allowMoveToDropFocus: true);
                }
                if (GUILayout.Button("Move X/Z to Cam", GUILayout.Width(115f)))
                {
                    if (Camera.main != null)
                    {
                        GlobalPosition camPos = Camera.main.transform.position.ToGlobalPosition();
                        GlobalPosition newCenter = new GlobalPosition(camPos.x, entry.altitude, camPos.z);
                        ApplyAirbaseCenter(airbase, saved, newCenter);
                        ShowToast($"Moved '{entry.airbaseUniqueName}' to ({newCenter.x:F0}, {newCenter.y:F0}, {newCenter.z:F0}).");
                    }
                }
                GUILayout.EndHorizontal();
            }
            else
            {
                GUILayout.Label("Warning: Custom Airbase not found in current scene.", _warnStyle);
            }

            // Altitude
            GUILayout.BeginHorizontal();
            GUILayout.Label("Altitude (m):", GUILayout.Width(100f));
            string altText = GUILayout.TextField(entry.altitude.ToString("F0", CultureInfo.InvariantCulture), GUILayout.Width(80f));
            if (float.TryParse(altText, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedAlt))
            {
                parsedAlt = Mathf.Clamp(parsedAlt, 0f, 25000f);
                if (!Mathf.Approximately(parsedAlt, entry.altitude))
                {
                    entry.altitude = parsedAlt;
                    _plugin.MarkEditorDirty();
                    if (airbase != null && saved != null)
                    {
                        ApplyAirbaseCenter(airbase, saved, new GlobalPosition(saved.Center.x, entry.altitude, saved.Center.z));
                    }
                }
            }
            foreach (float preset in new[] { 2000f, 5000f, 8000f, 10000f })
            {
                if (GUILayout.Button($"{preset:F0}", GUILayout.Width(48f)))
                {
                    entry.altitude = preset;
                    _plugin.MarkEditorDirty();
                    if (airbase != null && saved != null)
                    {
                        ApplyAirbaseCenter(airbase, saved, new GlobalPosition(saved.Center.x, entry.altitude, saved.Center.z));
                    }
                }
            }
            GUILayout.EndHorizontal();

            // Heading
            GUILayout.BeginHorizontal();
            GUILayout.Label("Heading (deg):", GUILayout.Width(100f));
            string hdgText = GUILayout.TextField(entry.heading.ToString("F0", CultureInfo.InvariantCulture), GUILayout.Width(80f));
            if (float.TryParse(hdgText, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedHdg))
            {
                parsedHdg = Mathf.Repeat(parsedHdg, 360f);
                if (!Mathf.Approximately(parsedHdg, entry.heading))
                {
                    entry.heading = parsedHdg;
                    _plugin.MarkEditorDirty();
                }
            }
            if (GUILayout.Button("Use Camera Heading", GUILayout.Width(145f)) && Camera.main != null)
            {
                entry.heading = Mathf.Repeat(Camera.main.transform.eulerAngles.y, 360f);
                _plugin.MarkEditorDirty();
                ShowToast($"Heading set to {entry.heading:F0}°.");
            }
            GUILayout.EndHorizontal();

            // Speed Override
            GUILayout.BeginHorizontal();
            GUILayout.Label("Speed (m/s):", GUILayout.Width(100f));
            string spdText = GUILayout.TextField(entry.speedOverride.ToString("F0", CultureInfo.InvariantCulture), GUILayout.Width(80f));
            if (float.TryParse(spdText, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedSpd))
            {
                parsedSpd = Mathf.Max(0f, parsedSpd);
                if (!Mathf.Approximately(parsedSpd, entry.speedOverride))
                {
                    entry.speedOverride = parsedSpd;
                    _plugin.MarkEditorDirty();
                }
            }
            GUILayout.Label("(0 = Auto Cruise)", _mutedStyle);
            GUILayout.EndHorizontal();

            // Spread Radius
            GUILayout.BeginHorizontal();
            GUILayout.Label("Spread (m):", GUILayout.Width(100f));
            string sprText = GUILayout.TextField(entry.spawnSpreadRadius.ToString("F0", CultureInfo.InvariantCulture), GUILayout.Width(80f));
            if (float.TryParse(sprText, NumberStyles.Float, CultureInfo.InvariantCulture, out float parsedSpr))
            {
                parsedSpr = Mathf.Clamp(parsedSpr, 0f, 1000f);
                if (!Mathf.Approximately(parsedSpr, entry.spawnSpreadRadius))
                {
                    entry.spawnSpreadRadius = parsedSpr;
                    _plugin.MarkEditorDirty();
                }
            }
            GUILayout.Label("(Multi-player stagger)", _mutedStyle);
            GUILayout.EndHorizontal();

            // Toggles
            bool newAllowAi = GUILayout.Toggle(entry.allowAiSpawn, " Allow AI Aircraft to Air-Spawn Here");
            if (newAllowAi != entry.allowAiSpawn)
            {
                entry.allowAiSpawn = newAllowAi;
                _plugin.MarkEditorDirty();
            }

            bool newWarhead = GUILayout.Toggle(entry.includeWarheadStorage, " Include Hidden Warhead Storage (Allow Nukes)");
            if (newWarhead != entry.includeWarheadStorage)
            {
                entry.includeWarheadStorage = newWarhead;
                _plugin.MarkEditorDirty();
            }

            // Allowed Aircraft: Hangar Preset or Custom Individual Crafts
            GUILayout.Space(6f);
            GUILayout.BeginVertical(_boxStyle);
            GUILayout.Label("Allowed Aircraft (Hangar Preset or Individual Crafts)", _headerStyle);

            string curPreset = string.IsNullOrWhiteSpace(entry.hangarPreset) ? "Large" : entry.hangarPreset;
            int presetIdx = Array.FindIndex(AirSpawnPlugin.PresetNames, p => string.Equals(p, curPreset, StringComparison.OrdinalIgnoreCase));
            if (presetIdx < 0) presetIdx = 0;

            int newPresetIdx = GUILayout.SelectionGrid(presetIdx, AirSpawnPlugin.PresetNames, 4);
            if (newPresetIdx != presetIdx)
            {
                string chosen = AirSpawnPlugin.PresetNames[newPresetIdx];
                if (string.Equals(chosen, "Custom", StringComparison.OrdinalIgnoreCase) &&
                    (entry.allowedAircraft == null || entry.allowedAircraft.Count == 0))
                {
                    entry.allowedAircraft = AirSpawnPlugin.GetPresetAircraft(curPreset)
                        .Select(a => a.jsonKey)
                        .Where(k => !string.IsNullOrEmpty(k))
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .ToList();
                }
                entry.hangarPreset = chosen;
                _plugin.MarkEditorDirty();
            }

            if (!AirSpawnPlugin.IsCustomAircraftMode(entry))
            {
                var presetCrafts = AirSpawnPlugin.GetPresetAircraft(entry.hangarPreset);
                string names = presetCrafts.Count > 0
                    ? string.Join(", ", presetCrafts.Select(a => !string.IsNullOrEmpty(a.unitName) ? a.unitName : a.jsonKey))
                    : "(Encyclopedia not loaded yet)";
                GUILayout.Label($"Spawns ({presetCrafts.Count}): {names}", _mutedStyle);

                if (GUILayout.Button("Customize Individual Crafts from this Preset", GUILayout.Height(22f)))
                {
                    entry.allowedAircraft = presetCrafts
                        .Select(a => a.jsonKey)
                        .Where(k => !string.IsNullOrEmpty(k))
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .ToList();
                    entry.hangarPreset = "Custom";
                    _plugin.MarkEditorDirty();
                }
            }
            else
            {
                if (entry.allowedAircraft == null) entry.allowedAircraft = new List<string>();
                var allCrafts = (Encyclopedia.i?.aircraft ?? new List<AircraftDefinition>())
                    .Where(a => a != null && !string.IsNullOrEmpty(a.jsonKey))
                    .OrderBy(a => a.unitName ?? a.jsonKey, StringComparer.OrdinalIgnoreCase)
                    .ToList();

                GUILayout.BeginHorizontal();
                GUILayout.Label($"Selected: {entry.allowedAircraft.Count}/{allCrafts.Count}", _mutedStyle, GUILayout.Width(100f));
                if (GUILayout.Button("All", GUILayout.Width(36f)))
                {
                    entry.allowedAircraft = allCrafts.Select(a => a.jsonKey).ToList();
                    _plugin.MarkEditorDirty();
                }
                if (GUILayout.Button("None", GUILayout.Width(44f)))
                {
                    entry.allowedAircraft.Clear();
                    _plugin.MarkEditorDirty();
                }
                foreach (string qPreset in new[] { "Large", "Medium", "Revetment", "Helipad" })
                {
                    if (GUILayout.Button(qPreset, GUILayout.Width(66f)))
                    {
                        entry.allowedAircraft = AirSpawnPlugin.GetPresetAircraft(qPreset)
                            .Select(a => a.jsonKey)
                            .Where(k => !string.IsNullOrEmpty(k))
                            .Distinct(StringComparer.OrdinalIgnoreCase)
                            .ToList();
                        _plugin.MarkEditorDirty();
                    }
                }
                GUILayout.EndHorizontal();

                _aircraftScroll = GUILayout.BeginScrollView(_aircraftScroll, GUILayout.Height(120f));
                for (int i = 0; i < allCrafts.Count; i += 2)
                {
                    GUILayout.BeginHorizontal();
                    DrawAircraftToggle(entry, allCrafts[i]);
                    if (i + 1 < allCrafts.Count)
                    {
                        DrawAircraftToggle(entry, allCrafts[i + 1]);
                    }
                    else
                    {
                        GUILayout.FlexibleSpace();
                    }
                    GUILayout.EndHorizontal();
                }
                GUILayout.EndScrollView();

                GUILayout.Label("Note: In Custom mode, host/modded clients see only checked crafts; unmodded MP clients see the proxy hangar list, and the server blocks disallowed spawns.", _mutedStyle);
            }
            GUILayout.EndVertical();

            // Selection Preview Ground Check
            if (saved != null)
            {
                bool groundOk = AirSpawnPlugin.HasSolidGroundUnder(saved.SelectionPosition);
                GUILayout.Label(
                    groundOk
                        ? $"Loadout Preview Ground: OK ({saved.SelectionPosition.x:F0}, {saved.SelectionPosition.y:F0}, {saved.SelectionPosition.z:F0})"
                        : "Loadout Preview Ground: NO SURFACE BELOW! Click 'Auto-Fix Ground Preview' so loadout menu works.",
                    groundOk ? _okStyle : _warnStyle);

                GUILayout.BeginHorizontal();
                if (GUILayout.Button("Auto-Fix Ground Preview", GUILayout.Width(165f)))
                {
                    var safeSel = AirSpawnPlugin.FindSafeSelectionPosition(saved.Center, saved.faction);
                    ApplySelectionPosition(airbase, saved, safeSel);
                    ShowToast($"Preview position set to ({safeSel.x:F0}, {safeSel.y:F0}, {safeSel.z:F0}).");
                }
                if (GUILayout.Button("Set Preview to Camera", GUILayout.Width(155f)) && Camera.main != null)
                {
                    var camPos = Camera.main.transform.position.ToGlobalPosition();
                    ApplySelectionPosition(airbase, saved, camPos);
                    ShowToast($"Preview position set to camera ({camPos.x:F0}, {camPos.y:F0}, {camPos.z:F0}).");
                }
                GUILayout.EndHorizontal();
            }

            GUILayout.Space(6f);

            // Delete actions
            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Remove Air Spawn Config", GUILayout.Width(175f)))
            {
                entries.RemoveAt(idx);
                _plugin.MarkEditorDirty();
                _selectedIdx = Mathf.Min(idx, entries.Count - 1);
                ShowToast("Removed Air Spawn config (airbase kept).");
            }
            if (airbase != null && !airbase.BuiltIn && !airbase.AttachedAirbase)
            {
                if (GUILayout.Button("Delete Airbase + Config", GUILayout.Width(175f)))
                {
                    string removedName = entry.airbaseUniqueName;
                    entries.RemoveAt(idx);
                    _plugin.MarkEditorDirty();
                    MissionEditor.RemoveAirbase(airbase);
                    _selectedIdx = Mathf.Min(idx, entries.Count - 1);
                    ShowToast($"Deleted Airbase & Air Spawn '{removedName}'.");
                }
            }
            GUILayout.EndHorizontal();

            GUILayout.EndScrollView();
        }

        private void DrawAircraftToggle(AirSpawnEntry entry, AircraftDefinition def)
        {
            if (def == null || string.IsNullOrEmpty(def.jsonKey)) return;
            bool isChecked = entry.allowedAircraft.Any(k => string.Equals(k, def.jsonKey, StringComparison.OrdinalIgnoreCase));
            string label = " " + (!string.IsNullOrEmpty(def.unitName) ? def.unitName : def.jsonKey);
            bool next = GUILayout.Toggle(isChecked, label, GUILayout.Width(220f));
            if (next != isChecked)
            {
                if (next)
                {
                    entry.allowedAircraft.Add(def.jsonKey);
                }
                else
                {
                    entry.allowedAircraft.RemoveAll(k => string.Equals(k, def.jsonKey, StringComparison.OrdinalIgnoreCase));
                }
                _plugin.MarkEditorDirty();
            }
        }

        private void ApplyAirbaseCenter(Airbase airbase, SavedAirbase saved, GlobalPosition newCenter)
        {
            saved.Center = newCenter;
            saved.CenterWrapper.SetValue(newCenter, this);
            airbase.transform.position = newCenter.ToLocalPosition();
            if (airbase.center != null)
            {
                airbase.center.localPosition = Vector3.zero;
            }
            // Keep SelectionPosition on solid ground
            if (!AirSpawnPlugin.HasSolidGroundUnder(saved.SelectionPosition))
            {
                var safeSel = AirSpawnPlugin.FindSafeSelectionPosition(newCenter, saved.faction);
                ApplySelectionPosition(airbase, saved, safeSel);
            }
        }

        private void ApplySelectionPosition(Airbase airbase, SavedAirbase saved, GlobalPosition newSel)
        {
            saved.SelectionPosition = newSel;
            saved.SelectionPositionWrapper.SetValue(newSel, this);
            if (airbase.aircraftSelectionTransform != null)
            {
                airbase.aircraftSelectionTransform.position = newSel.ToLocalPosition();
            }
        }

        private static List<string> GetMissionFactionNames()
        {
            var result = new List<string>();
            var mission = MissionManager.CurrentMission;
            if (mission?.factions != null)
            {
                foreach (var f in mission.factions)
                {
                    if (!string.IsNullOrEmpty(f?.factionName) && !result.Contains(f.factionName))
                    {
                        result.Add(f.factionName);
                    }
                }
            }
            if (result.Count == 0)
            {
                foreach (var kv in FactionRegistry.HQLookup)
                {
                    string fName = kv.Key?.factionName;
                    if (!string.IsNullOrEmpty(fName) && !result.Contains(fName))
                    {
                        result.Add(fName);
                    }
                }
            }
            return result;
        }

        private static List<Airbase> GetUnconvertedCustomAirbases(List<AirSpawnEntry> existingEntries)
        {
            var existing = new HashSet<string>(existingEntries.Select(e => e.airbaseUniqueName), StringComparer.OrdinalIgnoreCase);
            var result = new List<Airbase>();
            foreach (var ab in FactionRegistry.airbaseLookup.Values)
            {
                if (ab == null || ab.BuiltIn || ab.AttachedAirbase || ab.SavedAirbase == null) continue;
                if (string.IsNullOrEmpty(ab.SavedAirbase.UniqueName)) continue;
                if (!existing.Contains(ab.SavedAirbase.UniqueName))
                {
                    result.Add(ab);
                }
            }
            return result;
        }
    }
}
