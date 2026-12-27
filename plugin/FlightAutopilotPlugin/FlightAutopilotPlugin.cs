using BepInEx;
using BepInEx.Logging;
using HarmonyLib;

namespace FlightAutopilotPlugin
{
    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public class FlightAutopilotPlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.flightautopilot";
        public const string PluginName = "Flight Autopilot Plugin";
        public const string PluginVersion = "0.1.0";

        internal static ManualLogSource Log { get; private set; }
        internal static AutopilotConfig PluginConfig { get; private set; }
        internal static AutopilotController Controller { get; private set; }

        private AutopilotUI _ui;
        private Harmony _harmony;

        private void Awake()
        {
            Log = Logger;
            PluginConfig = new AutopilotConfig(Config);
            Controller = new AutopilotController(PluginConfig);
            _ui = new AutopilotUI(PluginConfig, Controller);

            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(AutopilotPatches.PlayerAxisControlsPatch));
            _harmony.PatchAll(typeof(AutopilotPatches.PlayerThrottleAxis1ControlsPatch));
            _harmony.PatchAll(typeof(AutopilotPatches.LeaveStatePatch));

            Log.LogInfo($"{PluginName} v{PluginVersion} loaded (client-side only; unmodded-host compatible). " +
                        $"Keys: ALT={PluginConfig.ToggleAltHoldKey.Value}, LVL={PluginConfig.ToggleLevelKey.Value}, " +
                        $"HDG={PluginConfig.ToggleHeadingHoldKey.Value}, MSL/AGL={PluginConfig.ToggleAltRefModeKey.Value}, " +
                        $"Panel={PluginConfig.TogglePanelKey.Value}, Off={PluginConfig.MasterOffKey.Value}");
        }

        private void Update()
        {
            _ui?.OnUpdate();
        }

        private void OnGUI()
        {
            _ui?.OnGUI();
        }

        private void OnDestroy()
        {
            Controller?.ResetAll(silent: true);
            _ui?.Dispose();
            _harmony?.UnpatchSelf();
        }
    }
}
