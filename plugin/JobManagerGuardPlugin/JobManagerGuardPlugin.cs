using System;
using BepInEx;
using BepInEx.Logging;
using HarmonyLib;
using UnityEngine;

namespace JobManagerGuardPlugin
{
    [BepInPlugin(PluginGuid, PluginName, PluginVersion)]
    public class JobManagerGuardPlugin : BaseUnityPlugin
    {
        public const string PluginGuid = "com.nome.jobmanagerguard";
        public const string PluginName = "Job Manager Guard Plugin";
        public const string PluginVersion = "0.1.0";

        internal static ManualLogSource Log;
        private Harmony _harmony;

        private static float _lastWarnTime = -999f;
        private static int _suppressedCount;

        private void Awake()
        {
            Log = Logger;
            _harmony = new Harmony(PluginGuid);
            _harmony.PatchAll(typeof(AeroPartCreateRBPatch));
            _harmony.PatchAll(typeof(AeroPartUpdateJobFieldsPatch));
            _harmony.PatchAll(typeof(AeroPartApplyJobFieldsPatch));
            Log.LogInfo($"{PluginName} v{PluginVersion} loaded (guarding AeroPart.CreateRB / UpdateJobFields / ApplyJobFields).");
        }

        private void OnDestroy()
        {
            _harmony?.UnpatchSelf();
        }

        internal static void LogThrottledWarning(string message)
        {
            float now = Time.realtimeSinceStartup;
            if (now - _lastWarnTime >= 5f)
            {
                if (_suppressedCount > 0)
                {
                    Log?.LogWarning($"{message} (+{_suppressedCount} suppressed in last 5s)");
                    _suppressedCount = 0;
                }
                else
                {
                    Log?.LogWarning(message);
                }
                _lastWarnTime = now;
            }
            else
            {
                _suppressedCount++;
            }
        }
    }

    /// <summary>
    /// Fixes vanilla AeroPart.CreateRB bug where a part switching from Simplified physics
    /// still has a Rigidbody component on its GameObject while AeroPart.rb points to parentUnit.rb.
    /// Vanilla's `rb != null &amp;&amp; rb.gameObject == gameObject` check evaluates to false, so it calls
    /// `rb = gameObject.AddComponent&lt;Rigidbody&gt;()`, which fails and returns null.
    /// Leaving AeroPart.rb == null causes JobManager.ScheduleJobs() to throw every FixedUpdate
    /// before waterJobs.Schedule_2(), disabling buoyancy and sinking every ship on the map.
    /// </summary>
    [HarmonyPatch(typeof(AeroPart), nameof(AeroPart.CreateRB))]
    internal static class AeroPartCreateRBPatch
    {
        private static void Prefix(AeroPart __instance)
        {
            if (__instance == null)
            {
                return;
            }

            if (__instance.rb == null || __instance.rb.gameObject != __instance.gameObject)
            {
                Rigidbody existing = __instance.GetComponent<Rigidbody>();
                if (existing != null)
                {
                    __instance.rb = existing;
                    JobManagerGuardPlugin.Log?.LogInfo(
                        $"[AeroPart.CreateRB] Reused existing Rigidbody on '{__instance.name}' " +
                        $"(parentUnit='{(__instance.parentUnit != null ? __instance.parentUnit.name : "null")}') " +
                        "to prevent AddComponent<Rigidbody>() returning null.");
                }
            }
        }

        private static Exception Finalizer(AeroPart __instance, Exception __exception)
        {
            if (__exception == null)
            {
                return null;
            }

            if (__instance != null && __instance.rb == null)
            {
                Rigidbody existing = __instance.GetComponent<Rigidbody>();
                if (existing != null)
                {
                    __instance.rb = existing;
                }
            }

            JobManagerGuardPlugin.LogThrottledWarning(
                $"[AeroPart.CreateRB] Guarded exception on '{(__instance != null ? __instance.name : "null")}': {__exception.GetType().Name}: {__exception.Message}");
            return null;
        }
    }

    /// <summary>
    /// Defense-in-depth: ensures a broken AeroPart can never throw inside
    /// AeroJobSettings.SetArgs_Update() / JobManager.ScheduleJobs() and abort
    /// waterJobs.Schedule_2() (ship buoyancy).
    /// </summary>
    [HarmonyPatch(typeof(AeroPart), nameof(AeroPart.UpdateJobFields))]
    internal static class AeroPartUpdateJobFieldsPatch
    {
        private static bool Prefix(AeroPart __instance)
        {
            if (__instance == null)
            {
                return false;
            }

            if (__instance.rb == null)
            {
                Rigidbody existing = __instance.GetComponent<Rigidbody>();
                if (existing != null)
                {
                    __instance.rb = existing;
                }
                else
                {
                    JobManagerGuardPlugin.LogThrottledWarning(
                        $"[AeroPart.UpdateJobFields] Skipped part '{__instance.name}' with null Rigidbody to protect JobManager/waterJobs.");
                    return false;
                }
            }

            return true;
        }

        private static Exception Finalizer(AeroPart __instance, Exception __exception)
        {
            if (__exception == null)
            {
                return null;
            }

            JobManagerGuardPlugin.LogThrottledWarning(
                $"[AeroPart.UpdateJobFields] Swallowed {__exception.GetType().Name} on '{(__instance != null ? __instance.name : "null")}' to protect JobManager/waterJobs: {__exception.Message}");
            return null;
        }
    }

    /// <summary>
    /// Defense-in-depth: prevents a broken AeroPart from throwing inside
    /// AeroJobSettings.FinishJob() and aborting ApplyJobFields() for remaining parts.
    /// </summary>
    [HarmonyPatch(typeof(AeroPart), nameof(AeroPart.ApplyJobFields))]
    internal static class AeroPartApplyJobFieldsPatch
    {
        private static bool Prefix(AeroPart __instance)
        {
            if (__instance == null)
            {
                return false;
            }

            if (__instance.rb == null)
            {
                Rigidbody existing = __instance.GetComponent<Rigidbody>();
                if (existing != null)
                {
                    __instance.rb = existing;
                }
                else
                {
                    JobManagerGuardPlugin.LogThrottledWarning(
                        $"[AeroPart.ApplyJobFields] Skipped part '{__instance.name}' with null Rigidbody.");
                    return false;
                }
            }

            return true;
        }

        private static Exception Finalizer(AeroPart __instance, Exception __exception)
        {
            if (__exception == null)
            {
                return null;
            }

            JobManagerGuardPlugin.LogThrottledWarning(
                $"[AeroPart.ApplyJobFields] Swallowed {__exception.GetType().Name} on '{(__instance != null ? __instance.name : "null")}': {__exception.Message}");
            return null;
        }
    }
}
