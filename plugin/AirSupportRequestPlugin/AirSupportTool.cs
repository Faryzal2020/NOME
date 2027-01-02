using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using NuclearOption.Networking;
using UnityEngine;
using VariousUtilities;

namespace AirSupportRequestPlugin
{
    /// <summary>
    /// Left-side VariousUtilities drawer card + HUD overlay + emergency hotkeys
    /// for requesting allied AI air support (<Role> -> <Action> -> <Target | Auto>).
    /// </summary>
    internal sealed class AirSupportTool : IUtilityTool, IUtilityToolHotkeyProvider
    {
        public const string ToolId = "air_support_request";

        private static readonly FieldInfo CombatHudTargetListField =
            AccessTools.Field(typeof(CombatHUD), "targetList");

        private readonly AirSupportConfig _config;
        private readonly AirSupportDirector _director;
        private readonly AirSupportNetworkBridge _net;

        // UI state (persists across drawer open/close for quick follow-up requests)
        private SupportRole _selectedRole = SupportRole.CAP;
        private SupportAction _selectedAction = SupportAction.Escort;
        private TargetMode _selectedTargetMode = TargetMode.SelfOrPosition;
        private SourceMode _selectedSourceMode = SourceMode.Auto;
        private LogisticsCargoType _selectedCargo = LogisticsCargoType.Auto;
        private WeaponPreference _selectedWeapon = WeaponPreference.Auto;
        private readonly List<WeaponPreference> _availableWeapons = new List<WeaponPreference> { WeaponPreference.Auto };
        private int _flightSize = 1;
        private bool _specificMode;

        // Horizontal stepped aircraft slider (cheapest on left -> most expensive on right)
        private readonly List<AircraftDefinition> _sliderAircraft = new List<AircraftDefinition>();
        private int _sliderIndex;
        private string _sliderListKey = "";
        private bool _userPickedAircraftForList;
        private bool _draggingSlider;
        private Texture2D _sliderTrackTex;
        private Texture2D _sliderDotTex;

        // Airbase picker state
        private readonly List<Airbase> _friendlyAirbases = new List<Airbase>();
        private readonly List<Airbase> _enemyAirbases = new List<Airbase>();
        private int _selectedFriendlyBaseIdx;
        private int _selectedEnemyBaseIdx;

        private float _lastCatalogScan = -100f;

        // Live locked targets + optional Pin Lock snapshot
        private readonly List<Unit> _liveLockedUnits = new List<Unit>();
        private readonly List<uint> _pinnedUnitIds = new List<uint>();
        private string _pinnedSummary = "";
        private bool _isPinned;

        // Preview cache
        private string _previewLine = "";
        private float _previewCost;
        private bool _previewReady;
        private float _lastPreviewRefresh = -100f;

        // Track last offensive selection for QuickStrikeKey hotkey
        private SupportRole _lastOffensiveRole = SupportRole.SEAD;
        private SupportAction _lastOffensiveAction = SupportAction.Sead;
        private WeaponPreference _lastOffensiveWeapon = WeaponPreference.Auto;

        public string Id => ToolId;
        public string DisplayName => "Air Support";
        public bool IsExpanded { get; set; } = true;

        public bool IsActive
        {
            get
            {
                var snap = _net.LatestSnapshot;
                if (snap?.Tickets == null) return false;
                int localIdx = AirSupportDirector.TryGetLocalPlayer(out Player lp) ? lp.PlayerIndex : -1;
                for (int i = 0; i < snap.Tickets.Count; i++)
                {
                    var t = snap.Tickets[i];
                    if (t.State == TicketState.Scrambling || t.State == TicketState.EnRoute || t.State == TicketState.OnStation)
                    {
                        if (localIdx < 0 || t.RequesterPlayerIndex == localIdx)
                            return true;
                    }
                }
                return false;
            }
        }

        public string ShortBadge
        {
            get
            {
                int count = CountMyActiveTickets();
                return count > 0 ? $"{count} ACTIVE" : "READY";
            }
        }

        public AirSupportTool(AirSupportConfig config, AirSupportDirector director, AirSupportNetworkBridge net)
        {
            _config = config;
            _director = director;
            _net = net;
        }

        public IEnumerable<KeyCode> GetRegisteredHotkeys()
        {
            if (_config.QuickEscortKey.Value != KeyCode.None)
                yield return _config.QuickEscortKey.Value;
            if (_config.QuickStrikeKey.Value != KeyCode.None)
                yield return _config.QuickStrikeKey.Value;
        }

        public string GetCompactStatus()
        {
            var snap = _net.LatestSnapshot;
            if (snap?.Tickets == null || snap.Tickets.Count == 0)
                return null;

            int localIdx = AirSupportDirector.TryGetLocalPlayer(out Player lp) ? lp.PlayerIndex : -1;
            AirSupportTicketSnapshot best = null;
            for (int i = 0; i < snap.Tickets.Count; i++)
            {
                var t = snap.Tickets[i];
                if (t.State == TicketState.Completed || t.State == TicketState.Failed || t.State == TicketState.Cancelled)
                    continue;
                if (localIdx >= 0 && t.RequesterPlayerIndex == localIdx)
                {
                    best = t;
                    break;
                }
                if (best == null) best = t;
            }

            if (best == null) return null;
            string distPart = best.DistanceMeters > 10f ? $" {AirSupportCatalog.FormatDistance(best.DistanceMeters)}" : "";
            return $"AID: {best.Callsign} {AirSupportCatalog.GetActionLabel(best.Action).ToUpperInvariant()} [{AirSupportCatalog.GetStateLabel(best.State)}{distPart}]";
        }

        public void OnUpdate(Aircraft aircraft, Pilot pilot, bool uiDrawerOpen)
        {
            float now = Time.unscaledTime;
            RefreshLockedTargets(aircraft);

            if (now - _lastCatalogScan >= 1.5f)
            {
                _lastCatalogScan = now;
                RefreshAirbasesAndAircraft(aircraft);
            }

            if (uiDrawerOpen && (now - _lastPreviewRefresh) >= 0.6f)
            {
                _lastPreviewRefresh = now;
                RefreshRequestPreview(aircraft);
            }
        }

        public bool OnFixedFlightControl(PilotPlayerState playerState, Pilot pilot, bool uiDrawerOpen) => false;
        public void OnPostPlayerControls(PilotPlayerState playerState, Pilot pilot) { }
        public void OnLeavePlayerState(PilotPlayerState playerState) { }

        public void Reset(bool silent, string reason = null)
        {
            _isPinned = false;
            _pinnedUnitIds.Clear();
            _pinnedSummary = "";
            _draggingSlider = false;
            _sliderListKey = "";
            _userPickedAircraftForList = false;
        }

        public void Dispose()
        {
            if (_sliderTrackTex != null)
            {
                UnityEngine.Object.Destroy(_sliderTrackTex);
                _sliderTrackTex = null;
            }
            if (_sliderDotTex != null)
            {
                UnityEngine.Object.Destroy(_sliderDotTex);
                _sliderDotTex = null;
            }
        }

        public bool HandleHotkey(KeyCode key, bool shift, bool ctrl, Aircraft aircraft, Pilot pilot)
        {
            if (key == KeyCode.None || aircraft == null)
                return false;

            if (_config.RequireShiftForHotkeys.Value && !shift)
                return false;

            if (key == _config.QuickEscortKey.Value)
            {
                var pos = aircraft.GlobalPosition();
                _net.SubmitRequest(new AirSupportRequestPayload
                {
                    Role = SupportRole.CAP,
                    Action = SupportAction.Escort,
                    TargetMode = TargetMode.SelfOrPosition,
                    SourceMode = SourceMode.Auto,
                    FlightSize = _flightSize,
                    AnchorX = pos.x,
                    AnchorY = pos.y,
                    AnchorZ = pos.z,
                    HasAnchorPos = true
                });
                return true;
            }

            if (key == _config.QuickStrikeKey.Value)
            {
                RefreshLockedTargets(aircraft);
                var ids = GetActiveLockedIds();
                var pos = aircraft.GlobalPosition();
                var payload = new AirSupportRequestPayload
                {
                    Role = _lastOffensiveRole,
                    Action = _lastOffensiveAction,
                    WeaponPref = _lastOffensiveWeapon,
                    TargetMode = ids.Count > 0 ? TargetMode.Locked : TargetMode.Auto,
                    SourceMode = _selectedSourceMode,
                    FlightSize = _flightSize,
                    TargetUnitIds = ids,
                    AnchorX = pos.x,
                    AnchorY = pos.y,
                    AnchorZ = pos.z,
                    HasAnchorPos = true
                };
                _net.SubmitRequest(payload);
                return true;
            }

            return false;
        }

        // ====================================================================
        // DRAWER UI
        // ====================================================================

        public void DrawToolUI(UtilityUiSkin skin, Aircraft aircraft, Pilot pilot)
        {
            if (!_net.IsHostModConfirmed)
            {
                GUILayout.Label("Multiplayer host does not have AirSupportRequestPlugin installed.", skin.WarnStyle);
                GUILayout.Label("Air support requests require the host to run this mod.", skin.MutedStyle);
                return;
            }

            FactionHQ hq = aircraft?.NetworkHQ ?? (AirSupportDirector.TryGetLocalPlayer(out Player lp) ? lp.HQ : null);
            var snap = _net.LatestSnapshot;

            // Top resource bar: Faction Funds + Active Slots
            float funds = snap != null ? snap.FactionFunds : (hq != null ? hq.factionFunds : 0f);
            int myActive = CountMyActiveTickets();
            int maxMy = snap != null ? snap.MaxPlayerTickets : _config.MaxActiveRequestsPerPlayer.Value;
            int facActive = snap != null ? snap.ActiveFactionTickets : 0;
            int maxFac = snap != null ? snap.MaxFactionTickets : _config.MaxActiveRequestsPerFaction.Value;

            GUILayout.BeginHorizontal();
            GUILayout.Label($"Funds: {AirSupportCatalog.FormatFunds(funds)}", skin.ActiveTagStyle);
            GUILayout.FlexibleSpace();
            GUILayout.Label($"Active: {myActive}/{maxMy} (HQ {facActive}/{maxFac})", skin.MutedStyle);
            GUILayout.EndHorizontal();

            // 1. ROLE SELECTOR (+ Specific Unit override toggle)
            GUILayout.Space(3);
            GUILayout.BeginHorizontal();
            GUILayout.Label("1. ROLE", skin.SectionLabelStyle);
            GUILayout.FlexibleSpace();
            if (GUILayout.Button(_specificMode ? "All Units: ON" : "All Units: OFF",
                    _specificMode ? skin.BtnAccentStyle : skin.BtnOffStyle, GUILayout.Width(96), GUILayout.Height(19)))
            {
                _specificMode = !_specificMode;
                if (_specificMode)
                {
                    _selectedRole = SupportRole.Specific;
                }
                else if (_selectedRole == SupportRole.Specific)
                {
                    _selectedRole = SupportRole.CAP;
                }
                _userPickedAircraftForList = false;
                _sliderListKey = "";
                SyncActionToCurrentRole();
                _lastPreviewRefresh = -100f;
            }
            GUILayout.EndHorizontal();

            if (!_specificMode)
            {
                DrawRoleGrid(skin, snap);
            }

            // Horizontal stepped aircraft selector (cheapest on left -> most expensive on right)
            float scrambleMult = snap != null ? snap.ScrambleCostMultiplier : _config.ScrambleCostMultiplier.Value;
            bool isFree = (snap != null ? snap.FundingMode : _config.FundingMode.Value) == FundingSource.Free;
            RefreshSliderAircraft(hq, funds, scrambleMult, isFree);
            DrawAircraftPointSlider(skin, funds, scrambleMult, isFree);

            // 2. CONTEXTUAL ACTION SELECTOR
            GUILayout.Space(4);
            GUILayout.Label("2. ACTION", skin.SectionLabelStyle);
            DrawActionButtons(skin);

            // Logistics cargo sub-selector OR Weapon preference selector
            if (_selectedAction == SupportAction.LogisticsDeliver)
            {
                GUILayout.Space(3);
                GUILayout.Label("CARGO TYPE", skin.MutedStyle);
                DrawCargoButtons(skin);
            }
            else
            {
                RefreshAvailableWeapons(hq);
                if (_availableWeapons.Count > 1)
                {
                    GUILayout.Space(3);
                    GUILayout.Label("WEAPON", skin.MutedStyle);
                    DrawWeaponButtons(skin);
                }
            }

            // 3. TARGET SELECTOR
            GUILayout.Space(4);
            GUILayout.BeginHorizontal();
            GUILayout.Label("3. TARGET", skin.SectionLabelStyle);
            GUILayout.FlexibleSpace();
            string pinLabel = _isPinned ? "Unpin" : "Pin Lock";
            if (GUILayout.Button(pinLabel, _isPinned ? skin.BtnWarnStyle : skin.BtnOffStyle, GUILayout.Width(66), GUILayout.Height(19)))
            {
                TogglePinLock();
            }
            GUILayout.EndHorizontal();

            DrawTargetSelectors(skin, aircraft);

            // 4. FLIGHT SIZE & SOURCING
            GUILayout.Space(4);
            GUILayout.BeginHorizontal();
            GUILayout.Label("Flight:", skin.MutedStyle, GUILayout.Width(40));
            if (GUILayout.Button("1x", _flightSize == 1 ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Width(32), GUILayout.Height(20)))
            {
                _flightSize = 1;
                if (!_userPickedAircraftForList) _sliderListKey = "";
                _lastPreviewRefresh = -100f;
            }
            if (GUILayout.Button("2x", _flightSize == 2 ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Width(32), GUILayout.Height(20)))
            {
                _flightSize = 2;
                if (!_userPickedAircraftForList) _sliderListKey = "";
                _lastPreviewRefresh = -100f;
            }
            if (GUILayout.Button("4x", _flightSize == 4 ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Width(32), GUILayout.Height(20)))
            {
                _flightSize = 4;
                if (!_userPickedAircraftForList) _sliderListKey = "";
                _lastPreviewRefresh = -100f;
            }
            GUILayout.FlexibleSpace();
            string srcLabel = _selectedSourceMode == SourceMode.Auto
                ? "Src: Auto"
                : (_selectedSourceMode == SourceMode.DivertOnly ? "Src: Divert" : "Src: Scramble");
            if (GUILayout.Button(srcLabel, skin.BtnOffStyle, GUILayout.Width(96), GUILayout.Height(20)))
            {
                _selectedSourceMode = (SourceMode)(((int)_selectedSourceMode + 1) % 3);
                _lastPreviewRefresh = -100f;
            }
            GUILayout.EndHorizontal();

            // Live estimate / preview line
            GUILayout.Space(3);
            if (!string.IsNullOrEmpty(_previewLine))
            {
                string costStr = _previewCost > 0.01f ? $" • Cost {AirSupportCatalog.FormatFunds(_previewCost)}" : " • Free";
                GUILayout.Label($"{_previewLine}{costStr}", _previewReady ? skin.MutedStyle : skin.WarnStyle);
            }

            // Cooldown & Submit button
            float roleCd = GetRoleCooldownFromSnapshot(snap, _selectedRole);
            bool onCooldown = roleCd > 0.4f;
            bool insufficientFunds = _previewCost > 0.01f && _config.FundingMode.Value == FundingSource.FactionFunds && funds < _previewCost;
            bool lockedMissing = _selectedTargetMode == TargetMode.Locked && GetActiveLockedIds().Count == 0;

            string btnText = onCooldown
                ? $"COOLDOWN ({Mathf.CeilToInt(roleCd)}s)"
                : (lockedMissing ? "LOCK A TARGET FIRST" : (insufficientFunds ? "INSUFFICIENT FACTION FUNDS" : "REQUEST AIR SUPPORT"));

            GUIStyle submitStyle = (onCooldown || lockedMissing || insufficientFunds) ? skin.BtnOffStyle : skin.BtnOnStyle;
            GUILayout.Space(3);
            if (GUILayout.Button(btnText, submitStyle, GUILayout.Height(28)))
            {
                if (!onCooldown && !lockedMissing)
                {
                    DispatchCurrentSelection(aircraft);
                }
            }

            // Last radio feedback toast inside card
            if (!string.IsNullOrEmpty(_net.LastFeedbackMessage) && (Time.unscaledTime - _net.LastFeedbackTime) < 12f)
            {
                GUILayout.Space(2);
                GUILayout.Label(_net.LastFeedbackMessage, _net.LastFeedbackIsError ? skin.WarnStyle : skin.BodyStyle);
            }

            // Active requests list
            DrawActiveTicketsList(skin, aircraft, snap);

            // Compact hotkey hint
            string prefix = _config.RequireShiftForHotkeys.Value ? "Shift+" : "";
            GUILayout.Space(2);
            GUILayout.Label($"Hotkeys: {prefix}{_config.QuickEscortKey.Value} Escort • {prefix}{_config.QuickStrikeKey.Value} Strike", skin.MutedStyle);
        }

        private void DrawRoleGrid(UtilityUiSkin skin, AirSupportStateSnapshot snap)
        {
            var roles = AirSupportCatalog.AllRoles;
            for (int i = 0; i < roles.Length; i += 4)
            {
                GUILayout.BeginHorizontal();
                for (int j = 0; j < 4 && (i + j) < roles.Length; j++)
                {
                    SupportRole r = roles[i + j];
                    float cd = GetRoleCooldownFromSnapshot(snap, r);
                    string label = cd > 0.5f
                        ? $"{AirSupportCatalog.GetRoleShortLabel(r)}({Mathf.CeilToInt(cd)})"
                        : AirSupportCatalog.GetRoleShortLabel(r);
                    GUIStyle style = _selectedRole == r ? skin.BtnOnStyle : skin.BtnOffStyle;
                    if (GUILayout.Button(label, style, GUILayout.Height(22)))
                    {
                        if (_selectedRole != r)
                        {
                            _selectedRole = r;
                            _userPickedAircraftForList = false;
                            _sliderListKey = "";
                            SyncActionToCurrentRole();
                            AutoSuggestTargetModeForRoleAction();
                            _lastPreviewRefresh = -100f;
                        }
                    }
                }
                GUILayout.EndHorizontal();
            }
        }

        private void EnsureSliderTextures()
        {
            if (_sliderTrackTex == null)
            {
                _sliderTrackTex = new Texture2D(1, 1, TextureFormat.RGBA32, false);
                _sliderTrackTex.SetPixel(0, 0, Color.white);
                _sliderTrackTex.Apply();
                _sliderTrackTex.hideFlags = HideFlags.HideAndDontSave;
            }

            if (_sliderDotTex == null)
            {
                const int sz = 16;
                _sliderDotTex = new Texture2D(sz, sz, TextureFormat.RGBA32, false);
                float half = (sz - 1) * 0.5f;
                float r = half - 0.5f;
                for (int y = 0; y < sz; y++)
                {
                    for (int x = 0; x < sz; x++)
                    {
                        float dx = x - half;
                        float dy = y - half;
                        float dist = Mathf.Sqrt(dx * dx + dy * dy);
                        float alpha = Mathf.Clamp01(r + 0.75f - dist);
                        _sliderDotTex.SetPixel(x, y, new Color(1f, 1f, 1f, alpha));
                    }
                }
                _sliderDotTex.Apply();
                _sliderDotTex.hideFlags = HideFlags.HideAndDontSave;
            }
        }

        private void RefreshSliderAircraft(FactionHQ hq, float funds, float scrambleMult, bool isFree)
        {
            SupportRole role = _specificMode ? SupportRole.Specific : _selectedRole;
            bool isJam = _selectedAction == SupportAction.JamEw;
            string key = $"{(int)role}|{(isJam ? 1 : 0)}|{(int)_selectedCargo}|{(hq != null ? hq.name : "")}";

            // Re-fetch list if role/action/cargo/hq changed OR list is currently empty
            if (!string.Equals(key, _sliderListKey, StringComparison.Ordinal) || _sliderAircraft.Count == 0)
            {
                string prevAcKey = GetSelectedSliderAircraft()?.jsonKey;
                var fresh = _director.GetRoleAircraftSortedByCost(hq, role, _selectedAction, _selectedCargo);
                _sliderAircraft.Clear();
                _sliderAircraft.AddRange(fresh);
                _sliderListKey = key;

                if (_sliderAircraft.Count == 0)
                {
                    _sliderIndex = 0;
                    return;
                }

                // Preserve user's explicit selection if the same aircraft is still in the list;
                // otherwise place slider in the middle (or highest affordable aircraft if funds are tight).
                int preservedIdx = (_userPickedAircraftForList && !string.IsNullOrEmpty(prevAcKey))
                    ? _sliderAircraft.FindIndex(d => d != null && string.Equals(d.jsonKey, prevAcKey, StringComparison.OrdinalIgnoreCase))
                    : -1;

                if (preservedIdx >= 0)
                {
                    _sliderIndex = preservedIdx;
                }
                else
                {
                    _sliderIndex = ComputeDefaultSliderIndex(funds, scrambleMult, isFree);
                    _userPickedAircraftForList = false;
                }

                if (_specificMode)
                {
                    SyncActionToCurrentRole();
                }
            }
            else if (!_userPickedAircraftForList && _sliderAircraft.Count > 0)
            {
                _sliderIndex = Mathf.Clamp(_sliderIndex, 0, _sliderAircraft.Count - 1);
            }
        }

        private int ComputeDefaultSliderIndex(float funds, float scrambleMult, bool isFree)
        {
            int count = _sliderAircraft.Count;
            if (count <= 1) return 0;

            // Default to middle point (for 2 items pick index 0; for 3 -> 1, 4 -> 2, 5 -> 2, 7 -> 3)
            int mid = count <= 2 ? 0 : (count / 2);
            if (isFree) return mid;

            float mult = Mathf.Max(0f, scrambleMult) * Mathf.Max(1, _flightSize);
            if (mult <= 0.001f) return mid;

            // If faction can afford the middle aircraft, use it; otherwise step left to the best affordable option
            if (_sliderAircraft[mid].value * mult <= funds)
                return mid;

            for (int i = mid - 1; i >= 0; i--)
            {
                if (_sliderAircraft[i].value * mult <= funds)
                    return i;
            }
            return 0;
        }

        private void DrawAircraftPointSlider(UtilityUiSkin skin, float funds, float scrambleMult, bool isFree)
        {
            if (_sliderAircraft.Count == 0)
            {
                GUILayout.Label("No available aircraft for this role.", skin.MutedStyle);
                return;
            }

            _sliderIndex = Mathf.Clamp(_sliderIndex, 0, _sliderAircraft.Count - 1);
            AircraftDefinition cur = _sliderAircraft[_sliderIndex];
            float unitMult = isFree ? 0f : Mathf.Max(0f, scrambleMult) * Mathf.Max(1, _flightSize);
            bool curAffordable = isFree || (cur.value * unitMult <= funds);

            // Only show text name + price for the currently selected aircraft
            GUILayout.Space(2);
            GUILayout.BeginHorizontal();
            GUILayout.Label(cur.unitName, curAffordable ? skin.ActiveTagStyle : skin.WarnStyle);
            GUILayout.FlexibleSpace();
            GUILayout.Label(AirSupportCatalog.FormatFunds(cur.value), curAffordable ? skin.MutedStyle : skin.WarnStyle);
            GUILayout.EndHorizontal();

            EnsureSliderTextures();

            Rect trackRect = GUILayoutUtility.GetRect(0f, 22f, GUILayout.ExpandWidth(true));
            int count = _sliderAircraft.Count;
            const float pad = 10f;
            float usableW = Mathf.Max(1f, trackRect.width - pad * 2f);
            float centerY = trackRect.y + trackRect.height * 0.5f;

            // Handle mouse click / drag to snap to nearest aircraft point
            Event e = Event.current;
            if (e != null && count > 1)
            {
                if (e.type == EventType.MouseDown && e.button == 0 && trackRect.Contains(e.mousePosition))
                {
                    _draggingSlider = true;
                    SetSliderIndexFromMouseX(e.mousePosition.x, trackRect.x + pad, usableW, count);
                    e.Use();
                }
                else if (e.type == EventType.MouseDrag && _draggingSlider)
                {
                    SetSliderIndexFromMouseX(e.mousePosition.x, trackRect.x + pad, usableW, count);
                    e.Use();
                }
                else if ((e.type == EventType.MouseUp || e.rawType == EventType.MouseUp) && _draggingSlider)
                {
                    _draggingSlider = false;
                    e.Use();
                }
            }

            if (e == null || e.type == EventType.Repaint)
            {
                Color prevColor = GUI.color;

                // Track line
                GUI.color = new Color(0.24f, 0.34f, 0.30f, 0.92f);
                GUI.DrawTexture(new Rect(trackRect.x + pad, centerY - 1.5f, usableW, 3f), _sliderTrackTex);

                float selectedX = count == 1
                    ? (trackRect.x + trackRect.width * 0.5f)
                    : (trackRect.x + pad + (usableW * _sliderIndex) / (count - 1));

                // Filled track segment up to selected point
                if (count > 1 && _sliderIndex > 0)
                {
                    GUI.color = curAffordable
                        ? new Color(0.18f, 0.68f, 0.38f, 0.95f)
                        : new Color(0.82f, 0.52f, 0.14f, 0.95f);
                    GUI.DrawTexture(new Rect(trackRect.x + pad, centerY - 1.5f, selectedX - (trackRect.x + pad), 3f), _sliderTrackTex);
                }

                // Discrete points (cheapest left -> most expensive right)
                for (int i = 0; i < count; i++)
                {
                    float px = count == 1
                        ? (trackRect.x + trackRect.width * 0.5f)
                        : (trackRect.x + pad + (usableW * i) / (count - 1));

                    bool isSel = i == _sliderIndex;
                    bool ptAffordable = isFree || (_sliderAircraft[i].value * unitMult <= funds);

                    if (isSel)
                    {
                        GUI.color = ptAffordable
                            ? new Color(0.32f, 0.96f, 0.56f, 1.0f)
                            : new Color(1.0f, 0.68f, 0.20f, 1.0f);
                        GUI.DrawTexture(new Rect(px - 7f, centerY - 7f, 14f, 14f), _sliderDotTex);

                        GUI.color = new Color(0.06f, 0.12f, 0.09f, 1.0f);
                        GUI.DrawTexture(new Rect(px - 2.5f, centerY - 2.5f, 5f, 5f), _sliderDotTex);
                    }
                    else
                    {
                        float dotSz = ptAffordable ? 8f : 7f;
                        GUI.color = ptAffordable
                            ? new Color(0.56f, 0.74f, 0.66f, 0.95f)
                            : new Color(0.52f, 0.36f, 0.22f, 0.80f);
                        GUI.DrawTexture(new Rect(px - dotSz * 0.5f, centerY - dotSz * 0.5f, dotSz, dotSz), _sliderDotTex);
                    }
                }

                GUI.color = prevColor;
            }
        }

        private void SetSliderIndexFromMouseX(float mouseX, float trackStartX, float usableW, int count)
        {
            float t = Mathf.Clamp01((mouseX - trackStartX) / Mathf.Max(1f, usableW));
            int newIdx = Mathf.Clamp(Mathf.RoundToInt(t * (count - 1)), 0, count - 1);
            if (newIdx != _sliderIndex)
            {
                _sliderIndex = newIdx;
                _userPickedAircraftForList = true;
                if (_specificMode)
                {
                    SyncActionToCurrentRole();
                }
                _lastPreviewRefresh = -100f;
            }
            else
            {
                _userPickedAircraftForList = true;
            }
        }

        private void DrawActionButtons(UtilityUiSkin skin)
        {
            AircraftDefinition spec = _specificMode ? GetSelectedSliderAircraft() : null;
            var actions = AirSupportCatalog.GetValidActions(_selectedRole, spec);

            for (int i = 0; i < actions.Length; i += 3)
            {
                GUILayout.BeginHorizontal();
                for (int j = 0; j < 3 && (i + j) < actions.Length; j++)
                {
                    SupportAction a = actions[i + j];
                    GUIStyle style = _selectedAction == a ? skin.BtnAccentStyle : skin.BtnOffStyle;
                    if (GUILayout.Button(AirSupportCatalog.GetActionLabel(a), style, GUILayout.Height(22)))
                    {
                        _selectedAction = a;
                        AutoSuggestTargetModeForRoleAction();
                        if (!AirSupportCatalog.IsDefensiveOrFriendlyAction(a))
                        {
                            _lastOffensiveRole = _selectedRole == SupportRole.Specific ? SupportRole.CAS : _selectedRole;
                            _lastOffensiveAction = a;
                            _lastOffensiveWeapon = _selectedWeapon;
                        }
                        _lastPreviewRefresh = -100f;
                    }
                }
                GUILayout.EndHorizontal();
            }
        }

        private void DrawCargoButtons(UtilityUiSkin skin)
        {
            LogisticsCargoType[] cargos =
            {
                LogisticsCargoType.Auto, LogisticsCargoType.Rearm, LogisticsCargoType.Troops,
                LogisticsCargoType.Repair, LogisticsCargoType.CombatVehicle, LogisticsCargoType.Drones
            };

            for (int i = 0; i < cargos.Length; i += 3)
            {
                GUILayout.BeginHorizontal();
                for (int j = 0; j < 3 && (i + j) < cargos.Length; j++)
                {
                    var c = cargos[i + j];
                    if (GUILayout.Button(AirSupportCatalog.GetCargoLabel(c), _selectedCargo == c ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Height(20)))
                    {
                        _selectedCargo = c;
                        _lastPreviewRefresh = -100f;
                    }
                }
                GUILayout.EndHorizontal();
            }
        }

        private void DrawWeaponButtons(UtilityUiSkin skin)
        {
            for (int i = 0; i < _availableWeapons.Count; i += 3)
            {
                GUILayout.BeginHorizontal();
                for (int j = 0; j < 3 && (i + j) < _availableWeapons.Count; j++)
                {
                    WeaponPreference wp = _availableWeapons[i + j];
                    GUIStyle style = _selectedWeapon == wp
                        ? (wp == WeaponPreference.Nuclear ? skin.BtnWarnStyle : skin.BtnOnStyle)
                        : skin.BtnOffStyle;
                    if (GUILayout.Button(AirSupportCatalog.GetWeaponLabel(wp), style, GUILayout.Height(20)))
                    {
                        _selectedWeapon = wp;
                        if (!AirSupportCatalog.IsDefensiveOrFriendlyAction(_selectedAction))
                        {
                            _lastOffensiveWeapon = wp;
                        }
                        _lastPreviewRefresh = -100f;
                    }
                }
                GUILayout.EndHorizontal();
            }
        }

        private void RefreshAvailableWeapons(FactionHQ hq)
        {
            SupportRole role = _specificMode ? SupportRole.Specific : _selectedRole;
            string specKey = GetSelectedSliderAircraft()?.jsonKey;
            var list = _director.GetAvailableWeapons(hq, role, _selectedAction, specKey, _selectedCargo);
            _availableWeapons.Clear();
            _availableWeapons.AddRange(list);
            if (!_availableWeapons.Contains(_selectedWeapon))
            {
                _selectedWeapon = WeaponPreference.Auto;
            }
        }

        private void DrawTargetSelectors(UtilityUiSkin skin, Aircraft aircraft)
        {
            int lockCount = GetActiveLockedIds().Count;
            string lockedLabel = _isPinned ? $"Pinned ({lockCount})" : $"Locked ({lockCount})";

            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Auto", _selectedTargetMode == TargetMode.Auto ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Height(21)))
            {
                _selectedTargetMode = TargetMode.Auto;
                _lastPreviewRefresh = -100f;
            }
            if (GUILayout.Button(lockedLabel, _selectedTargetMode == TargetMode.Locked ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Height(21)))
            {
                _selectedTargetMode = TargetMode.Locked;
                _lastPreviewRefresh = -100f;
            }
            if (GUILayout.Button((_selectedAction == SupportAction.Escort || _selectedAction == SupportAction.LaserDefense) ? "Me" : "Here",
                    _selectedTargetMode == TargetMode.SelfOrPosition ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Height(21)))
            {
                _selectedTargetMode = TargetMode.SelfOrPosition;
                _lastPreviewRefresh = -100f;
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            if (GUILayout.Button($"Ally Base ({_friendlyAirbases.Count})",
                    _selectedTargetMode == TargetMode.FriendlyAirbase ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Height(20)))
            {
                _selectedTargetMode = TargetMode.FriendlyAirbase;
                _lastPreviewRefresh = -100f;
            }
            if (GUILayout.Button($"Enemy Base ({_enemyAirbases.Count})",
                    _selectedTargetMode == TargetMode.EnemyAirbase ? skin.BtnOnStyle : skin.BtnOffStyle, GUILayout.Height(20)))
            {
                _selectedTargetMode = TargetMode.EnemyAirbase;
                _lastPreviewRefresh = -100f;
            }
            GUILayout.EndHorizontal();

            // Target preview / airbase cycler
            if (_selectedTargetMode == TargetMode.FriendlyAirbase)
            {
                DrawAirbaseCycler(skin, _friendlyAirbases, ref _selectedFriendlyBaseIdx, aircraft, "No friendly airbases");
            }
            else if (_selectedTargetMode == TargetMode.EnemyAirbase)
            {
                DrawAirbaseCycler(skin, _enemyAirbases, ref _selectedEnemyBaseIdx, aircraft, "No enemy airbases");
            }
            else if (_selectedTargetMode == TargetMode.Locked)
            {
                string lockDesc = DescribeActiveLockedTarget(aircraft);
                GUILayout.Label($"Target: {lockDesc}", lockCount > 0 ? skin.BodyStyle : skin.WarnStyle);
            }
            else if (_selectedTargetMode == TargetMode.SelfOrPosition)
            {
                string selfDesc = _selectedAction == SupportAction.LaserDefense
                    ? "Your aircraft (high-alt anti-missile umbrella)"
                    : (_selectedAction == SupportAction.Escort
                        ? "Your aircraft (dynamic escort)"
                        : "Current aircraft position");
                GUILayout.Label($"Target: {selfDesc}", skin.MutedStyle);
            }
            else
            {
                GUILayout.Label("Target: Automatic (highest priority match)", skin.MutedStyle);
            }
        }

        private void DrawAirbaseCycler(UtilityUiSkin skin, List<Airbase> list, ref int idx, Aircraft aircraft, string emptyMsg)
        {
            if (list.Count == 0)
            {
                GUILayout.Label(emptyMsg, skin.WarnStyle);
                return;
            }

            idx = Mathf.Clamp(idx, 0, list.Count - 1);
            Airbase ab = list[idx];
            string distStr = aircraft != null
                ? $" ({AirSupportCatalog.FormatDistance(FastMath.Distance(aircraft.GlobalPosition(), AirSupportDirector.GetAirbasePosition(ab)))})"
                : "";

            GUILayout.BeginHorizontal();
            if (GUILayout.Button("<", skin.BtnOffStyle, GUILayout.Width(24), GUILayout.Height(20)))
            {
                idx = (idx - 1 + list.Count) % list.Count;
                _lastPreviewRefresh = -100f;
            }
            GUILayout.Label($"{AirSupportDirector.GetAirbaseDisplayName(ab)}{distStr}", skin.BodyStyle);
            if (GUILayout.Button(">", skin.BtnOffStyle, GUILayout.Width(24), GUILayout.Height(20)))
            {
                idx = (idx + 1) % list.Count;
                _lastPreviewRefresh = -100f;
            }
            GUILayout.EndHorizontal();
        }

        private void DrawActiveTicketsList(UtilityUiSkin skin, Aircraft aircraft, AirSupportStateSnapshot snap)
        {
            if (snap?.Tickets == null || snap.Tickets.Count == 0)
                return;

            GUILayout.Space(5);
            GUILayout.Label($"ACTIVE SUPPORT ({snap.ActiveFactionTickets})", skin.SectionLabelStyle);

            int localIdx = AirSupportDirector.TryGetLocalPlayer(out Player lp) ? lp.PlayerIndex : -1;

            for (int i = 0; i < snap.Tickets.Count; i++)
            {
                var t = snap.Tickets[i];
                bool isTerminal = t.State == TicketState.Completed || t.State == TicketState.Failed || t.State == TicketState.Cancelled;
                bool isMine = localIdx < 0 || t.RequesterPlayerIndex == localIdx;

                GUILayout.BeginVertical(skin.CardStyle);
                GUILayout.BeginHorizontal();
                GUILayout.Label($"#{t.TicketId} {t.Callsign} ({AirSupportCatalog.GetActionLabel(t.Action)})", isTerminal ? skin.MutedStyle : skin.ActiveTagStyle);
                GUILayout.FlexibleSpace();
                GUILayout.Label(AirSupportCatalog.GetStateLabel(t.State), isTerminal ? skin.MutedStyle : skin.BodyStyle);
                GUILayout.EndHorizontal();

                string distEta = (!isTerminal && t.DistanceMeters > 10f)
                    ? $" • {AirSupportCatalog.FormatDistance(t.DistanceMeters)}" + (t.EtaSeconds > 3f ? $" ({AirSupportCatalog.FormatEta(t.EtaSeconds)})" : "")
                    : "";
                string weaponPart = !string.IsNullOrEmpty(t.WeaponSummary)
                    ? $" [{t.WeaponSummary}]"
                    : (t.WeaponPref != WeaponPreference.Auto ? $" [{AirSupportCatalog.GetWeaponLabel(t.WeaponPref)}]" : "");
                GUILayout.Label($"{t.AircraftSummary}{weaponPart} -> {t.TargetSummary}{distEta}", skin.BodyStyle);
                if (!string.IsNullOrEmpty(t.StatusNote))
                {
                    GUILayout.Label(t.StatusNote, skin.MutedStyle);
                }

                if (!isTerminal && isMine)
                {
                    GUILayout.BeginHorizontal();
                    if (GUILayout.Button("Retarget Lock", skin.BtnAccentStyle, GUILayout.Height(20)))
                    {
                        var ids = GetActiveLockedIds();
                        var pos = aircraft != null ? aircraft.GlobalPosition() : default;
                        if (ids.Count > 0)
                        {
                            _net.RetargetTicket(t.TicketId, TargetMode.Locked, ids, null, pos, true);
                        }
                        else
                        {
                            _net.RetargetTicket(t.TicketId, TargetMode.SelfOrPosition, null, null, pos, true);
                        }
                    }
                    if (GUILayout.Button("Cancel / Release", skin.BtnDangerStyle, GUILayout.Height(20)))
                    {
                        _net.CancelTicket(t.TicketId);
                    }
                    GUILayout.EndHorizontal();
                }

                GUILayout.EndVertical();
            }
        }

        // ====================================================================
        // HUD OVERLAY (Subtle diamond markers for your active support flights)
        // ====================================================================

        public void DrawHudOverlay(UtilityUiSkin skin, Aircraft aircraft, Pilot pilot)
        {
            if (!_config.ShowHudMarkers.Value || aircraft == null)
                return;

            var snap = _net.LatestSnapshot;
            if (snap?.Tickets == null || snap.Tickets.Count == 0)
                return;

            Camera cam = Camera.main;
            if (cam == null) return;

            int localIdx = AirSupportDirector.TryGetLocalPlayer(out Player lp) ? lp.PlayerIndex : -1;

            for (int i = 0; i < snap.Tickets.Count; i++)
            {
                var t = snap.Tickets[i];
                if (t.State == TicketState.Completed || t.State == TicketState.Failed || t.State == TicketState.Cancelled)
                    continue;
                if (localIdx >= 0 && t.RequesterPlayerIndex != localIdx)
                    continue;
                if (t.AssignedAircraftIds == null || t.AssignedAircraftIds.Count == 0)
                    continue;

                // Draw marker on lead assigned aircraft
                if (!AirSupportDirector.TryGetUnitById(t.AssignedAircraftIds[0], out Unit lead) || lead == null || lead.disabled)
                    continue;

                Vector3 worldPos = lead.transform.position;
                Vector3 sp = cam.WorldToScreenPoint(worldPos);
                if (sp.z <= 1f) continue;

                float guiX = sp.x;
                float guiY = Screen.height - sp.y;
                if (guiX < 20f || guiX > Screen.width - 20f || guiY < 20f || guiY > Screen.height - 20f)
                    continue;

                float dist = Vector3.Distance(aircraft.transform.position, worldPos);
                string tag = $"◆ {t.Callsign} [{AirSupportCatalog.GetActionLabel(t.Action)}]\n{AirSupportCatalog.FormatDistance(dist)}";
                GUI.Label(new Rect(guiX - 85f, guiY - 28f, 170f, 34f), tag, skin.HudMarkerLabelStyle);
            }
        }

        // ====================================================================
        // HELPERS
        // ====================================================================

        private void DispatchCurrentSelection(Aircraft aircraft)
        {
            var payload = new AirSupportRequestPayload
            {
                Role = _specificMode ? SupportRole.Specific : _selectedRole,
                Action = _selectedAction,
                TargetMode = _selectedTargetMode,
                SourceMode = _selectedSourceMode,
                CargoType = _selectedCargo,
                WeaponPref = _selectedAction == SupportAction.LogisticsDeliver ? WeaponPreference.Auto : _selectedWeapon,
                FlightSize = _flightSize,
                SpecificAircraftKey = GetSelectedSliderAircraft()?.jsonKey
            };

            if (aircraft != null)
            {
                GlobalPosition p = aircraft.GlobalPosition();
                payload.AnchorX = p.x;
                payload.AnchorY = p.y;
                payload.AnchorZ = p.z;
                payload.HasAnchorPos = true;
            }

            if (_selectedTargetMode == TargetMode.Locked)
            {
                payload.TargetUnitIds = GetActiveLockedIds();
            }
            else if (_selectedTargetMode == TargetMode.FriendlyAirbase && _friendlyAirbases.Count > 0)
            {
                var ab = _friendlyAirbases[Mathf.Clamp(_selectedFriendlyBaseIdx, 0, _friendlyAirbases.Count - 1)];
                payload.TargetAirbaseName = AirSupportDirector.GetAirbaseKey(ab);
            }
            else if (_selectedTargetMode == TargetMode.EnemyAirbase && _enemyAirbases.Count > 0)
            {
                var ab = _enemyAirbases[Mathf.Clamp(_selectedEnemyBaseIdx, 0, _enemyAirbases.Count - 1)];
                payload.TargetAirbaseName = AirSupportDirector.GetAirbaseKey(ab);
            }

            _net.SubmitRequest(payload);
            _lastPreviewRefresh = -100f;
        }

        private void RefreshLockedTargets(Aircraft aircraft)
        {
            _liveLockedUnits.Clear();
            try
            {
                CombatHUD hud = SceneSingleton<CombatHUD>.i;
                if (hud != null && CombatHudTargetListField != null)
                {
                    if (CombatHudTargetListField.GetValue(hud) is List<Unit> list && list.Count > 0)
                    {
                        for (int i = 0; i < list.Count; i++)
                        {
                            if (list[i] != null && !list[i].disabled)
                                _liveLockedUnits.Add(list[i]);
                        }
                        return;
                    }
                }
            }
            catch { }

            try
            {
                if (aircraft?.weaponManager != null)
                {
                    var wl = aircraft.weaponManager.GetTargetList();
                    if (wl != null)
                    {
                        for (int i = 0; i < wl.Count; i++)
                        {
                            if (wl[i] != null && !wl[i].disabled)
                                _liveLockedUnits.Add(wl[i]);
                        }
                    }
                }
            }
            catch { }
        }

        private List<uint> GetActiveLockedIds()
        {
            var ids = new List<uint>();
            if (_isPinned)
            {
                for (int i = 0; i < _pinnedUnitIds.Count; i++)
                {
                    if (AirSupportDirector.TryGetUnitById(_pinnedUnitIds[i], out Unit u) && u != null && !u.disabled)
                        ids.Add(_pinnedUnitIds[i]);
                }
                return ids;
            }

            for (int i = 0; i < _liveLockedUnits.Count; i++)
            {
                if (_liveLockedUnits[i] != null && !_liveLockedUnits[i].disabled)
                    ids.Add(_liveLockedUnits[i].persistentID.Id);
            }
            return ids;
        }

        private void TogglePinLock()
        {
            if (_isPinned)
            {
                _isPinned = false;
                _pinnedUnitIds.Clear();
                _pinnedSummary = "";
                return;
            }

            _pinnedUnitIds.Clear();
            for (int i = 0; i < _liveLockedUnits.Count; i++)
            {
                if (_liveLockedUnits[i] != null && !_liveLockedUnits[i].disabled)
                    _pinnedUnitIds.Add(_liveLockedUnits[i].persistentID.Id);
            }

            if (_pinnedUnitIds.Count > 0)
            {
                _isPinned = true;
                string first = _liveLockedUnits[0].definition?.unitName ?? _liveLockedUnits[0].unitName ?? "Unit";
                _pinnedSummary = _pinnedUnitIds.Count > 1 ? $"{first} +{_pinnedUnitIds.Count - 1}" : first;
                _selectedTargetMode = TargetMode.Locked;
            }
        }

        private string DescribeActiveLockedTarget(Aircraft aircraft)
        {
            var ids = GetActiveLockedIds();
            if (ids.Count == 0)
                return "None (select target on HUD or Map)";

            if (AirSupportDirector.TryGetUnitById(ids[0], out Unit first) && first != null)
            {
                string name = first.definition?.unitName ?? first.unitName ?? "Unit";
                string extra = ids.Count > 1 ? $" +{ids.Count - 1}" : "";
                string dist = aircraft != null
                    ? $" ({AirSupportCatalog.FormatDistance(FastMath.Distance(aircraft.GlobalPosition(), first.GlobalPosition()))})"
                    : "";
                return $"{(_isPinned ? "[PIN] " : "")}{name}{extra}{dist}";
            }

            return _isPinned && !string.IsNullOrEmpty(_pinnedSummary) ? $"[PIN] {_pinnedSummary}" : $"{ids.Count} locked";
        }

        private void RefreshAirbasesAndAircraft(Aircraft aircraft)
        {
            _friendlyAirbases.Clear();
            _enemyAirbases.Clear();
            FactionHQ myHq = aircraft?.NetworkHQ ?? (AirSupportDirector.TryGetLocalPlayer(out Player lp) ? lp.HQ : null);
            GlobalPosition myPos = aircraft != null ? aircraft.GlobalPosition() : default;

            var seenBases = new HashSet<Airbase>();
            if (myHq != null)
            {
                try
                {
                    foreach (var ab in myHq.GetAirbases())
                    {
                        if (ab != null) seenBases.Add(ab);
                    }
                }
                catch { }
            }
            if (FactionRegistry.airbaseLookup != null)
            {
                foreach (var ab in FactionRegistry.airbaseLookup.Values)
                {
                    if (ab != null) seenBases.Add(ab);
                }
            }

            foreach (var ab in seenBases)
            {
                if (ab == null || ab.disabled || ab.UnitDestroyed())
                    continue;
                if (myHq != null && ab.CurrentHQ == myHq)
                    _friendlyAirbases.Add(ab);
                else
                    _enemyAirbases.Add(ab);
            }

            _friendlyAirbases.Sort((a, b) =>
                FastMath.Distance(AirSupportDirector.GetAirbasePosition(a), myPos).CompareTo(FastMath.Distance(AirSupportDirector.GetAirbasePosition(b), myPos)));
            _enemyAirbases.Sort((a, b) =>
                FastMath.Distance(AirSupportDirector.GetAirbasePosition(a), myPos).CompareTo(FastMath.Distance(AirSupportDirector.GetAirbasePosition(b), myPos)));
        }

        private void RefreshRequestPreview(Aircraft aircraft)
        {
            FactionHQ hq = aircraft?.NetworkHQ ?? (AirSupportDirector.TryGetLocalPlayer(out Player lp) ? lp.HQ : null);
            if (hq == null)
            {
                _previewLine = "";
                _previewCost = 0f;
                _previewReady = false;
                return;
            }

            GlobalPosition anchor = aircraft != null ? aircraft.GlobalPosition() : default;
            if (_selectedTargetMode == TargetMode.FriendlyAirbase && _friendlyAirbases.Count > 0)
            {
                var ab = _friendlyAirbases[Mathf.Clamp(_selectedFriendlyBaseIdx, 0, _friendlyAirbases.Count - 1)];
                if (ab != null) anchor = AirSupportDirector.GetAirbasePosition(ab);
            }
            else if (_selectedTargetMode == TargetMode.EnemyAirbase && _enemyAirbases.Count > 0)
            {
                var ab = _enemyAirbases[Mathf.Clamp(_selectedEnemyBaseIdx, 0, _enemyAirbases.Count - 1)];
                if (ab != null) anchor = AirSupportDirector.GetAirbasePosition(ab);
            }
            else if (_selectedTargetMode == TargetMode.Locked)
            {
                var ids = GetActiveLockedIds();
                if (ids.Count > 0 && AirSupportDirector.TryGetUnitById(ids[0], out Unit u) && u != null)
                    anchor = u.GlobalPosition();
            }

            SupportRole role = _specificMode ? SupportRole.Specific : _selectedRole;
            string specKey = GetSelectedSliderAircraft()?.jsonKey;
            WeaponPreference wPref = _selectedAction == SupportAction.LogisticsDeliver ? WeaponPreference.Auto : _selectedWeapon;

            if (!_net.IsRemoteClient)
            {
                _previewReady = _director.TryPreviewRequest(hq, role, _selectedAction, _selectedSourceMode, _selectedCargo, wPref, specKey, _flightSize, anchor,
                    out _previewLine, out _previewCost, out _);
            }
            else
            {
                // Client-side lightweight estimate using snapshot multipliers
                var snap = _net.LatestSnapshot;
                float mult = snap != null ? snap.ScrambleCostMultiplier : _config.ScrambleCostMultiplier.Value;
                AircraftDefinition estDef = GetSelectedSliderAircraft()
                    ?? FindFirstAllowedRoleDef(hq, role, _selectedCargo);
                _previewCost = (estDef != null && (snap == null || snap.FundingMode != FundingSource.Free))
                    ? estDef.value * _flightSize * mult
                    : 0f;
                string name = estDef != null ? estDef.code : AirSupportCatalog.GetRoleShortLabel(role);
                string wTag = wPref != WeaponPreference.Auto ? $" [{AirSupportCatalog.GetWeaponLabel(wPref)}]" : "";
                _previewLine = $"Est: {_flightSize}x {name}{wTag} ({_selectedSourceMode})";
                _previewReady = true;
            }
        }

        private AircraftDefinition FindFirstAllowedRoleDef(FactionHQ hq, SupportRole role, LogisticsCargoType cargo)
        {
            string[] keys = AirSupportCatalog.GetCandidateAircraftKeys(role, cargo);
            for (int i = 0; i < keys.Length; i++)
            {
                var def = AirSupportDirector.FindAircraftDefinition(keys[i]);
                if (def != null && AirSupportDirector.IsAircraftAllowedByHQ(hq, def, _config.RespectRestrictedAircraft.Value, false))
                    return def;
            }
            return null;
        }

        private AircraftDefinition GetSelectedSliderAircraft()
        {
            if (_sliderAircraft.Count == 0)
                return null;
            return _sliderAircraft[Mathf.Clamp(_sliderIndex, 0, _sliderAircraft.Count - 1)];
        }

        private void SyncActionToCurrentRole()
        {
            var spec = _specificMode ? GetSelectedSliderAircraft() : null;
            if (!AirSupportCatalog.IsActionValidForRole(_selectedRole, _selectedAction, spec))
            {
                _selectedAction = AirSupportCatalog.GetValidActions(_selectedRole, spec)[0];
            }
        }

        private void AutoSuggestTargetModeForRoleAction()
        {
            if (_selectedAction == SupportAction.Escort || _selectedAction == SupportAction.LaserDefense)
            {
                _selectedTargetMode = TargetMode.SelfOrPosition;
            }
            else if (_selectedAction == SupportAction.LogisticsDeliver)
            {
                _selectedTargetMode = _friendlyAirbases.Count > 0 ? TargetMode.FriendlyAirbase : TargetMode.SelfOrPosition;
            }
            else if (_selectedAction == SupportAction.Strike || _selectedAction == SupportAction.Sead || _selectedAction == SupportAction.Intercept)
            {
                if (GetActiveLockedIds().Count > 0)
                    _selectedTargetMode = TargetMode.Locked;
                else if (_selectedTargetMode == TargetMode.SelfOrPosition || _selectedTargetMode == TargetMode.FriendlyAirbase)
                    _selectedTargetMode = TargetMode.Auto;
            }
        }

        private int CountMyActiveTickets()
        {
            var snap = _net.LatestSnapshot;
            if (snap?.Tickets == null) return 0;
            int localIdx = AirSupportDirector.TryGetLocalPlayer(out Player lp) ? lp.PlayerIndex : -1;
            int c = 0;
            for (int i = 0; i < snap.Tickets.Count; i++)
            {
                var t = snap.Tickets[i];
                if (t.State == TicketState.Completed || t.State == TicketState.Failed || t.State == TicketState.Cancelled)
                    continue;
                if (localIdx < 0 || t.RequesterPlayerIndex == localIdx)
                    c++;
            }
            return c;
        }

        private static float GetRoleCooldownFromSnapshot(AirSupportStateSnapshot snap, SupportRole role)
        {
            if (snap?.RoleCooldownRemaining == null) return 0f;
            return snap.RoleCooldownRemaining.TryGetValue((int)role, out float rem) ? rem : 0f;
        }
    }
}
