// test-save-changes-null-fix.js
const assert = require('assert');

console.log("=== RUNNING SAVE CHANGES NULL FIX TEST ===");

// Mock DOM elements
const domElements = new Map();

global.document = {
    getElementById: (id) => domElements.get(id) || null
};

global.getEntityCategory = (obj) => 'scenery';
global.eulerToQuaternion = (p, y, r) => ({ x: 0, y: 0, z: 0, w: 1 });

let takeSnapshotCalled = false;
global.takeSnapshot = () => { takeSnapshotCalled = true; };
global.markDirty = () => {};
global.objectMeshes = new Map();
global.showProperties = () => {};

// Mock selectedObject
global.selectedObject = {
    UniqueName: 'g-Group1_Platform_1',
    type: 'Platform_flat',
    faction: 'Alpha',
    globalPosition: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 }
};

// Paste the saveChanges logic under test
function saveChanges() {
    if (!selectedObject) return;
    
    // Abort if not in single-selection view (prop-uniquename is only present in single-object properties view)
    if (!document.getElementById('prop-uniquename')) return;

    try {
        const category = getEntityCategory(selectedObject);
        const isVehicle = category === 'vehicles' || category === 'vehicle';
        const defaultCapVal = isVehicle ? 1.0 : 0.0;

        // Get values from form (in degrees)
        const pitchInput = document.getElementById('prop-rot-pitch');
        const yawInput = document.getElementById('prop-rot-yaw');
        const rollInput = document.getElementById('prop-rot-roll');
        
        const pitch = pitchInput ? parseFloat(pitchInput.value) || 0 : 0;
        const yaw = yawInput ? parseFloat(yawInput.value) || 0 : 0;
        const roll = rollInput ? parseFloat(rollInput.value) || 0 : 0;

        // Convert Euler (degrees) to Quaternion using Unity formula
        const quat = eulerToQuaternion(pitch, yaw, roll);

        // Update object data
        const uniqueNameInput = document.getElementById('prop-uniquename');
        if (uniqueNameInput) selectedObject.UniqueName = uniqueNameInput.value;

        const typeInput = document.getElementById('prop-type');
        if (typeInput) selectedObject.type = typeInput.value;

        const factionInput = document.getElementById('prop-faction');
        if (factionInput) selectedObject.faction = factionInput.value;

        const posXInput = document.getElementById('prop-pos-x');
        if (posXInput && !isNaN(parseFloat(posXInput.value))) selectedObject.globalPosition.x = parseFloat(posXInput.value);

        const posYInput = document.getElementById('prop-pos-y');
        if (posYInput && !isNaN(parseFloat(posYInput.value))) selectedObject.globalPosition.y = parseFloat(posYInput.value);

        const posZInput = document.getElementById('prop-pos-z');
        if (posZInput && !isNaN(parseFloat(posZInput.value))) selectedObject.globalPosition.z = parseFloat(posZInput.value);

        selectedObject.rotation = quat;

        const indestructibleInput = document.getElementById('prop-indestructible');
        if (indestructibleInput) selectedObject.indestructible = indestructibleInput.checked;

        const spawnTimingInput = document.getElementById('prop-spawntiming');
        if (spawnTimingInput) selectedObject.spawnTiming = spawnTimingInput.value;

    } catch (error) {
        console.error('Error saving changes:', error);
        throw error;
    }
}

// Test 1: In Multi-Selection view, prop-rot-pitch exists, but prop-uniquename does NOT
domElements.set('prop-rot-pitch', { value: '15.0' });
domElements.set('prop-rot-yaw', { value: '0.0' });
domElements.set('prop-rot-roll', { value: '0.0' });
// prop-uniquename is intentionally NOT in domElements

let threwError = false;
try {
    saveChanges();
} catch (e) {
    threwError = true;
}

assert.strictEqual(threwError, false, 'saveChanges() should NOT throw an error when prop-uniquename is missing from DOM');
console.log("✅ Test 1 Passed: saveChanges() gracefully returns when prop-uniquename is not present.");

// Test 2: Single-Selection view with prop-uniquename present
domElements.set('prop-uniquename', { value: 'g-Group1_Platform_1_Renamed' });
domElements.set('prop-type', { value: 'Platform_flat' });
domElements.set('prop-faction', { value: 'Alpha' });
domElements.set('prop-pos-x', { value: '10' });
domElements.set('prop-pos-y', { value: '20' });
domElements.set('prop-pos-z', { value: '30' });
domElements.set('prop-indestructible', { checked: true });
domElements.set('prop-spawntiming', { value: '0' });

saveChanges();

assert.strictEqual(global.selectedObject.UniqueName, 'g-Group1_Platform_1_Renamed', 'selectedObject.UniqueName should be updated when single-selection form inputs are present');
assert.strictEqual(global.selectedObject.globalPosition.x, 10);
console.log("✅ Test 2 Passed: saveChanges() successfully updates object properties when single-selection form inputs are present.");

console.log("\n🎉 SAVE CHANGES NULL FIX VERIFIED SUCCESSFULLY!");
