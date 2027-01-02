using HarmonyLib;
using Rewired;
using UnityEngine;

namespace VariousUtilities
{
    /// <summary>
    /// Strictly client-side Harmony patches on PilotPlayerState, CameraCockpitState, Pilot.Fire, and Aircraft.FilterInputs.
    /// Never patches AI states, remote aircraft, or Mirage RPCs/SyncVars, ensuring full compatibility
    /// with unmodded hosts and dedicated servers.
    /// </summary>
    internal static class UtilitiesPatches
    {
        private static readonly AccessTools.FieldRef<PilotBaseState, Pilot> PilotRef =
            AccessTools.FieldRefAccess<PilotBaseState, Pilot>("pilot");
        private static readonly AccessTools.FieldRef<PilotBaseState, ControlInputs> ControlInputsRef =
            AccessTools.FieldRefAccess<PilotBaseState, ControlInputs>("controlInputs");
        private static readonly AccessTools.FieldRef<PilotPlayerState, float> PilotStrengthRef =
            AccessTools.FieldRefAccess<PilotPlayerState, float>("pilotStrength");
        private static readonly AccessTools.FieldRef<PilotPlayerState, Player> RewiredPlayerRef =
            AccessTools.FieldRefAccess<PilotPlayerState, Player>("player");

        private static readonly AccessTools.FieldRef<CameraCockpitState, float> CockpitPanRef =
            AccessTools.FieldRefAccess<CameraCockpitState, float>("panView");
        private static readonly AccessTools.FieldRef<CameraCockpitState, float> CockpitTiltRef =
            AccessTools.FieldRefAccess<CameraCockpitState, float>("tiltView");
        private static readonly AccessTools.FieldRef<CameraCockpitState, float> CockpitFovAdjRef =
            AccessTools.FieldRefAccess<CameraCockpitState, float>("FOVAdjustment");

        // Tracks an aircraft whose FilterInputs() was already executed by a utility tool (e.g. aircraft.autopilot)
        // during PlayerAxisControls, preventing PilotPlayerState.FixedUpdateState from double-filtering in the same tick.
        internal static Aircraft SuppressNextFilterInputsFor;

        [HarmonyPatch(typeof(PilotPlayerState), "PlayerAxisControls")]
        [HarmonyPriority(Priority.Last)]
        internal static class PlayerAxisControlsPatch
        {
            /// <summary>
            /// While ALT is held with the VariousUtilities UI open (IsCursorDetached == true),
            /// completely detach the mouse from virtual joystick / plane pitch-roll-yaw control.
            /// Keyboard / HOTAS Pitch/Roll/Yaw axes still work normally, and Postfix still runs Auto Landing.
            /// </summary>
            private static bool Prefix(PilotPlayerState __instance)
            {
                VariousUtilitiesPlugin plugin = VariousUtilitiesPlugin.Instance;
                if (plugin == null || !plugin.IsCursorDetached || __instance == null)
                    return true;

                Pilot pilot = PilotRef(__instance);
                if (pilot == null || pilot.aircraft == null || !GameManager.IsLocalAircraft(pilot.aircraft))
                    return true;

                if (pilot.aircraft.cockpit != null && pilot.aircraft.cockpit.IsDetached())
                    return false;

                ControlInputs inputs = ControlInputsRef(__instance) ?? pilot.aircraft.GetInputs();
                if (inputs == null)
                    return false;

                float strength = 1f;
                try { strength = PilotStrengthRef(__instance); } catch { }
                if (strength < 0.2f)
                {
                    inputs.pitch = 0f;
                    inputs.roll = 0f;
                    inputs.yaw = 0f;
                    return false;
                }

                // Freeze/center virtual joystick so mouse movement around the UI never steers the aircraft
                if (PlayerSettings.virtualJoystickEnabled)
                {
                    try
                    {
                        FlightHud hud = SceneSingleton<FlightHud>.i;
                        if (hud != null)
                        {
                            hud.SetVirtualJoystick(Vector3.zero);
                        }
                    }
                    catch { }
                }

                // Keep non-mouse keyboard/HOTAS pitch/roll/yaw responsive while mouse is detached
                float pitch = 0f;
                float roll = 0f;
                float yaw = 0f;
                try
                {
                    Player rewiredPlayer = RewiredPlayerRef(__instance);
                    if (rewiredPlayer != null)
                    {
                        pitch = rewiredPlayer.GetAxis("Pitch");
                        roll = rewiredPlayer.GetAxis("Roll");
                        yaw = rewiredPlayer.GetAxis("Yaw");
                    }
                }
                catch { }

                __instance.pitchInput = pitch;
                __instance.rollInput = roll;
                __instance.yawInput = yaw;
                inputs.pitch = Mathf.Clamp(pitch, -1f, 1f);
                inputs.roll = Mathf.Clamp(roll, -1f, 1f);
                inputs.yaw = Mathf.Clamp(yaw, -1f, 1f);

                // Skip vanilla PlayerAxisControls (mouse-to-virtual-joystick); Harmony still runs Postfix below!
                return false;
            }

            private static void Postfix(PilotPlayerState __instance)
            {
                VariousUtilitiesPlugin plugin = VariousUtilitiesPlugin.Instance;
                if (plugin == null || __instance == null)
                    return;

                Pilot pilot = PilotRef(__instance);
                if (pilot == null || pilot.aircraft == null)
                    return;

                SuppressNextFilterInputsFor = null;
                bool alreadyFiltered = plugin.DispatchFixedFlightControl(__instance, pilot);
                if (alreadyFiltered)
                {
                    SuppressNextFilterInputsFor = pilot.aircraft;
                }
            }
        }

        /// <summary>
        /// Prevents mouse movement (even if Free Look is bound to Alt) and scroll wheel
        /// from panning or zooming the cockpit camera while ALT is held to interact with the UI.
        /// </summary>
        [HarmonyPatch(typeof(CameraCockpitState), nameof(CameraCockpitState.UpdateState))]
        internal static class CameraCockpitStateUpdatePatch
        {
            private static void Prefix(CameraCockpitState __instance, out Vector3 __state)
            {
                VariousUtilitiesPlugin plugin = VariousUtilitiesPlugin.Instance;
                if (plugin != null && plugin.IsCursorDetached && __instance != null)
                {
                    __state = new Vector3(
                        CockpitPanRef(__instance),
                        CockpitTiltRef(__instance),
                        CockpitFovAdjRef(__instance));
                }
                else
                {
                    __state = new Vector3(float.NaN, 0f, 0f);
                }
            }

            private static void Postfix(CameraCockpitState __instance, Vector3 __state)
            {
                if (__instance != null && !float.IsNaN(__state.x))
                {
                    CockpitPanRef(__instance) = __state.x;
                    CockpitTiltRef(__instance) = __state.y;
                    CockpitFovAdjRef(__instance) = __state.z;
                }
            }
        }

        /// <summary>
        /// Prevents left-clicking UI buttons while ALT is held from accidentally firing weapons
        /// even if menuWeaponSafety is turned off.
        /// </summary>
        [HarmonyPatch(typeof(Pilot), nameof(Pilot.Fire))]
        internal static class PilotFireGuardPatch
        {
            private static bool Prefix(Pilot __instance)
            {
                VariousUtilitiesPlugin plugin = VariousUtilitiesPlugin.Instance;
                if (plugin != null && plugin.IsCursorDetached && __instance != null && GameManager.IsLocalAircraft(__instance.aircraft))
                {
                    return false;
                }
                return true;
            }
        }

        [HarmonyPatch(typeof(Aircraft), nameof(Aircraft.FilterInputs))]
        internal static class FilterInputsGuardPatch
        {
            private static bool Prefix(Aircraft __instance)
            {
                if (SuppressNextFilterInputsFor != null && ReferenceEquals(SuppressNextFilterInputsFor, __instance))
                {
                    SuppressNextFilterInputsFor = null;
                    return false;
                }
                return true;
            }
        }

        [HarmonyPatch(typeof(PilotPlayerState), "PlayerControls")]
        internal static class PlayerControlsPatch
        {
            private static void Postfix(PilotPlayerState __instance)
            {
                VariousUtilitiesPlugin plugin = VariousUtilitiesPlugin.Instance;
                if (plugin == null || __instance == null)
                    return;

                Pilot pilot = PilotRef(__instance);
                if (pilot == null || pilot.aircraft == null)
                    return;

                plugin.DispatchPostPlayerControls(__instance, pilot);
            }
        }

        [HarmonyPatch(typeof(PilotPlayerState), "PlayerThrottleAxis1Controls")]
        [HarmonyPriority(Priority.Last)]
        internal static class PlayerThrottleAxis1ControlsPatch
        {
            private static void Postfix(PilotPlayerState __instance)
            {
                VariousUtilitiesPlugin plugin = VariousUtilitiesPlugin.Instance;
                if (plugin == null || __instance == null)
                    return;

                Pilot pilot = PilotRef(__instance);
                if (pilot == null || pilot.aircraft == null)
                    return;

                plugin.DispatchPostPlayerControls(__instance, pilot);
            }
        }

        [HarmonyPatch(typeof(PilotPlayerState), nameof(PilotPlayerState.LeaveState))]
        internal static class LeaveStatePatch
        {
            private static void Postfix(PilotPlayerState __instance)
            {
                SuppressNextFilterInputsFor = null;
                VariousUtilitiesPlugin.Instance?.DispatchLeavePlayerState(__instance);
            }
        }
    }
}
