/**
 * Mission Editor Type Definitions
 */

export const OBJECTIVE_TYPES = [
  { Type: 0, TypeName: 'None', description: 'Empty/placeholder objective' },
  { Type: 1, TypeName: 'DestroyUnits', description: 'Destroy specified units or buildings' },
  { Type: 4, TypeName: 'WaitSeconds', description: 'Wait for specified time' },
  { Type: 6, TypeName: 'CaptureAirbase', description: 'Capture a specific airbase' },
  { Type: 7, TypeName: 'SpotUnit', description: 'Spot/detect specific units' },
  { Type: 8, TypeName: 'CompleteOtherObjective', description: 'Complete when other objectives are completed' }
];

export const OUTCOME_TYPES = [
  { Type: 1, TypeName: 'StartObjective', description: 'Start/activate objectives' },
  { Type: 2, TypeName: 'StopOrCompleteObjective', description: 'Stop or mark objective as complete' },
  { Type: 3, TypeName: 'ShowMessage', description: 'Display message to players' },
  { Type: 5, TypeName: 'SpawnUnit', description: 'Spawn/activate units or buildings' },
  { Type: 6, TypeName: 'RemoveUnit', description: 'Remove/despawn units' },
  { Type: 8, TypeName: 'EndGame', description: 'End the mission with result' },
  { Type: 9, TypeName: 'ModifyAirbase', description: 'Modify airbase properties' },
  { Type: 10, TypeName: 'ModifyEnvironment', description: 'Modify environment settings' },
  { Type: 11, TypeName: 'ModifyFaction', description: 'Modify faction properties' }
];

/**
 * Objective types that support a Completion Order (ANY, ALL, IN ORDER)
 */
export const TYPES_WITH_COMPLETE_ORDER = [1, 7, 8];

/**
 * Creates default or overridden CaptureStrength / CaptureDefense config object.
 * Vehicle defaults: IsOverride = false, Value = 1.0
 * Non-vehicle defaults: IsOverride = false, Value = 0.0
 */
export function createCaptureConfig(category, isOverride = false, customValue = null) {
  const isVehicle = category === 'vehicles' || category === 'vehicle';
  const defaultValue = isVehicle ? 1.0 : 0.0;
  return {
    IsOverride: !!isOverride,
    Value: customValue !== null && !isNaN(customValue) ? parseFloat(customValue) : defaultValue
  };
}

if (typeof window !== 'undefined') {
  window.createCaptureConfig = createCaptureConfig;
}

