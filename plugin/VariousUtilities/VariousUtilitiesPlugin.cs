using System.Collections.Generic;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using VariousUtilities.DebugTools;
using VariousUtilities.Tools;

namespace VariousUtilities
{
    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public class VariousUtilitiesPlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.variousutilities";
        public const string PluginName = "VariousUtilities";
        public const string PluginVersion = "0.1.0";

        internal static VariousUtilitiesPlugin Instance { get; private set; }
        internal static ManualLogSource Log { get; private set; }
        internal static VariousUtilitiesConfig PluginConfig { get; private set; }

        internal bool IsCursorDetached => _ui != null && _ui.IsCursorDetached;
        public static bool IsDrawerOpen => Instance != null && Instance._ui != null && Instance._ui.IsDrawerOpen;
        public static bool IsCursorUnlocked => Instance != null && Instance.IsCursorDetached;

        private static readonly List<IUtilityTool> PendingRegistrations = new List<IUtilityTool>();
        private readonly List<IUtilityTool> _tools = new List<IUtilityTool>();
        private VariousUtilitiesUI _ui;
        private AutoLandingTestHarness _testHarness;
        private Harmony _harmony;

        /// <summary>
        /// Register a tool card into the VariousUtilities left-side scrollable drawer.
        /// Safe to call from external plugins in Awake() or Start().
        /// </summary>
        public static bool RegisterTool(IUtilityTool tool)
        {
            if (tool == null || string.IsNullOrWhiteSpace(tool.Id))
                return false;

            if (Instance == null)
            {
                PendingRegistrations.RemoveAll(t => t != null && string.Equals(t.Id, tool.Id, System.StringComparison.OrdinalIgnoreCase));
                PendingRegistrations.Add(tool);
                return true;
            }

            return Instance.RegisterToolInternal(tool);
        }

        /// <summary>
        /// Remove a previously registered tool from the drawer.
        /// </summary>
        public static bool UnregisterTool(string toolId)
        {
            if (string.IsNullOrWhiteSpace(toolId))
                return false;

            PendingRegistrations.RemoveAll(t => t != null && string.Equals(t.Id, toolId, System.StringComparison.OrdinalIgnoreCase));
            return Instance != null && Instance.UnregisterToolInternal(toolId);
        }

        private bool RegisterToolInternal(IUtilityTool tool)
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                if (string.Equals(_tools[i].Id, tool.Id, System.StringComparison.OrdinalIgnoreCase))
                {
                    _tools[i] = tool;
                    Log?.LogInfo($"Replaced registered utility tool '{tool.Id}' ({tool.DisplayName}).");
                    return true;
                }
            }

            _tools.Add(tool);
            Log?.LogInfo($"Registered utility tool '{tool.Id}' ({tool.DisplayName}). Total tools: {_tools.Count}");
            return true;
        }

        private bool UnregisterToolInternal(string toolId)
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                if (string.Equals(_tools[i].Id, toolId, System.StringComparison.OrdinalIgnoreCase))
                {
                    _tools[i].Reset(silent: true);
                    _tools.RemoveAt(i);
                    Log?.LogInfo($"Unregistered utility tool '{toolId}'. Total tools: {_tools.Count}");
                    return true;
                }
            }
            return false;
        }

        private void Awake()
        {
            Instance = this;
            Log = Logger;
            PluginConfig = new VariousUtilitiesConfig(Config);

            // Register built-in utility tools
            _tools.Add(new AutoLandingTool(PluginConfig));

            // Drain any external tools registered before Awake
            if (PendingRegistrations.Count > 0)
            {
                for (int i = 0; i < PendingRegistrations.Count; i++)
                {
                    RegisterToolInternal(PendingRegistrations[i]);
                }
                PendingRegistrations.Clear();
            }

            _ui = new VariousUtilitiesUI(PluginConfig, _tools);
            _testHarness = new AutoLandingTestHarness(PluginConfig);
            _testHarness.TryRegisterCommands();

            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(UtilitiesPatches.PlayerAxisControlsPatch));
            _harmony.PatchAll(typeof(UtilitiesPatches.CameraCockpitStateUpdatePatch));
            _harmony.PatchAll(typeof(UtilitiesPatches.PilotFireGuardPatch));
            _harmony.PatchAll(typeof(UtilitiesPatches.FilterInputsGuardPatch));
            _harmony.PatchAll(typeof(UtilitiesPatches.PlayerControlsPatch));
            _harmony.PatchAll(typeof(UtilitiesPatches.PlayerThrottleAxis1ControlsPatch));
            _harmony.PatchAll(typeof(UtilitiesPatches.LeaveStatePatch));

            Log.LogInfo($"{PluginName} v{PluginVersion} loaded (client-side only; unmodded-host compatible). " +
                        $"Drawer={PluginConfig.ToggleDrawerKey.Value}, " +
                        $"AutoLand={(PluginConfig.ToggleAutoLandRequireShift.Value ? "Shift+" : "")}{PluginConfig.ToggleAutoLandKey.Value}, " +
                        $"ModeToggle={(PluginConfig.CycleLandingMethodRequireShift.Value ? "Shift+" : "")}{PluginConfig.CycleLandingMethodKey.Value}, " +
                        $"LandNow={(PluginConfig.LandNowRequireShift.Value ? "Shift+" : "")}{PluginConfig.LandNowKey.Value}, " +
                        $"Tools={_tools.Count}");
        }

        private void Update()
        {
            _testHarness?.TryRegisterCommands();
            _ui?.OnUpdate();
        }

        private void OnGUI()
        {
            _ui?.OnGUI();
        }

        private void OnDestroy()
        {
            UtilitiesPatches.SuppressNextFilterInputsFor = null;
            _testHarness?.Dispose();
            for (int i = 0; i < _tools.Count; i++)
            {
                _tools[i].Reset(silent: true);
            }
            _ui?.Dispose();
            _harmony?.UnpatchSelf();
            if (Instance == this)
            {
                Instance = null;
            }
        }

        internal bool DispatchFixedFlightControl(PilotPlayerState playerState, Pilot pilot)
        {
            bool cursorDetached = IsCursorDetached;
            bool alreadyFiltered = false;
            for (int i = 0; i < _tools.Count; i++)
            {
                if (_tools[i].OnFixedFlightControl(playerState, pilot, cursorDetached))
                {
                    alreadyFiltered = true;
                }
            }
            return alreadyFiltered;
        }

        internal void DispatchPostPlayerControls(PilotPlayerState playerState, Pilot pilot)
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                _tools[i].OnPostPlayerControls(playerState, pilot);
            }
        }

        internal void DispatchLeavePlayerState(PilotPlayerState playerState)
        {
            for (int i = 0; i < _tools.Count; i++)
            {
                _tools[i].OnLeavePlayerState(playerState);
            }
        }
    }
}
