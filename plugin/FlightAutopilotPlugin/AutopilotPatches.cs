using HarmonyLib;

namespace FlightAutopilotPlugin
{
    /// <summary>
    /// Client-side Harmony patches on PilotPlayerState ONLY.
    /// Never patches AI states, remote aircraft, or Mirage networking/RPCs, so this plugin works
    /// transparently as a client connected to any unmodded host or dedicated server.
    /// </summary>
    internal static class AutopilotPatches
    {
        private static readonly AccessTools.FieldRef<PilotBaseState, Pilot> PilotRef =
            AccessTools.FieldRefAccess<PilotBaseState, Pilot>("pilot");

        [HarmonyPatch(typeof(PilotPlayerState), "PlayerAxisControls")]
        internal static class PlayerAxisControlsPatch
        {
            private static void Postfix(PilotPlayerState __instance)
            {
                AutopilotController ctrl = FlightAutopilotPlugin.Controller;
                if (ctrl == null || __instance == null)
                    return;

                Pilot pilot = PilotRef(__instance);
                ctrl.ApplyFlightControl(__instance, pilot);
            }
        }

        [HarmonyPatch(typeof(PilotPlayerState), "PlayerThrottleAxis1Controls")]
        internal static class PlayerThrottleAxis1ControlsPatch
        {
            private static void Postfix(PilotPlayerState __instance)
            {
                AutopilotController ctrl = FlightAutopilotPlugin.Controller;
                if (ctrl == null || __instance == null || !ctrl.IsCollectiveAltActive)
                    return;

                Pilot pilot = PilotRef(__instance);
                ctrl.ApplyThrottleOverlay(__instance, pilot);
            }
        }

        [HarmonyPatch(typeof(PilotPlayerState), nameof(PilotPlayerState.LeaveState))]
        internal static class LeaveStatePatch
        {
            private static void Postfix(PilotPlayerState __instance)
            {
                FlightAutopilotPlugin.Controller?.OnLeavePlayerState(__instance);
            }
        }
    }
}
