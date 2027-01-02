using System;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using NuclearOption.Networking;
using NuclearOption.SavedMission;
using VariousUtilities;

namespace AirSupportRequestPlugin
{
    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    [BepInDependency(VariousUtilitiesPlugin.PluginGuid, BepInDependency.DependencyFlags.HardDependency)]
    public class AirSupportPlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.airsupportrequest";
        public const string PluginName = "Air Support Request";
        public const string PluginVersion = "0.1.0";

        internal static AirSupportPlugin Instance { get; private set; }
        internal static ManualLogSource Log { get; private set; }
        internal static AirSupportConfig PluginConfig { get; private set; }

        internal AirSupportDirector Director { get; private set; }
        internal AirSupportNetworkBridge NetworkBridge { get; private set; }
        internal AirSupportTool UiTool { get; private set; }

        private Harmony _harmony;
        private bool _commandsRegistered;

        private void Awake()
        {
            Instance = this;
            Log = Logger;
            PluginConfig = new AirSupportConfig(Config);

            Director = new AirSupportDirector(PluginConfig);
            NetworkBridge = new AirSupportNetworkBridge(Director);
            Director.AttachNetworkBridge(NetworkBridge);

            UiTool = new AirSupportTool(PluginConfig, Director, NetworkBridge);
            VariousUtilitiesPlugin.RegisterTool(UiTool);

            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(MissionManagerSetMissionPatch));
            _harmony.PatchAll(typeof(SpawnerSpawnAircraftPatch));
            _harmony.PatchAll(typeof(CombatAiChooseHqTargetPatch));
            _harmony.PatchAll(typeof(CombatAiLookForBombingTargetsPatch));
            _harmony.PatchAll(typeof(CombatAiLookForMissileTargetsPatch));
            _harmony.PatchAll(typeof(CombatAiLookForJammingTargetsPatch));
            _harmony.PatchAll(typeof(UnitJamTelemetryPatch));
            _harmony.PatchAll(typeof(TurretChooseTargetPatch));
            _harmony.PatchAll(typeof(AiPilotRunAttackModePatch));
            _harmony.PatchAll(typeof(AiPilotManageAltitudePatch));
            _harmony.PatchAll(typeof(AiHeloCombatAssessPatch));
            _harmony.PatchAll(typeof(AiHeloTransportChooseMissionPatch));
            _harmony.PatchAll(typeof(AiPilotTransportChooseMissionPatch));

            TryRegisterDedicatedCommands();

            Log.LogInfo($"{PluginName} v{PluginVersion} loaded (Funding={PluginConfig.FundingMode.Value}, " +
                        $"MaxPerPlayer={PluginConfig.MaxActiveRequestsPerPlayer.Value}, " +
                        $"Hotkeys={(PluginConfig.RequireShiftForHotkeys.Value ? "Shift+" : "")}{PluginConfig.QuickEscortKey.Value}/{PluginConfig.QuickStrikeKey.Value}).");
        }

        private void Update()
        {
            if (!_commandsRegistered)
            {
                TryRegisterDedicatedCommands();
            }

            if (!NetworkManagerNuclearOption.IsLoaded)
            {
                return;
            }

            NetworkBridge?.Tick();
            Director?.Tick();
        }

        private void OnDestroy()
        {
            VariousUtilitiesPlugin.UnregisterTool(AirSupportTool.ToolId);
            UiTool?.Dispose();
            NetworkBridge?.Dispose();
            Director?.Reset("Plugin unloaded");
            _harmony?.UnpatchSelf();
            if (Instance == this)
            {
                Instance = null;
            }
        }

        internal void OnMissionLoaded(Mission mission)
        {
            Director?.Reset("Mission changed");
            NetworkBridge?.ResetClientState();
        }

        private void TryRegisterDedicatedCommands()
        {
            try
            {
                if (_commandsRegistered) return;
                if (Director != null && Director.TryRegisterRemoteCommands())
                {
                    _commandsRegistered = true;
                }
            }
            catch { }
        }
    }
}
