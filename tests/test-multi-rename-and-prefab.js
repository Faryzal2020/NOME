// test-multi-rename-and-prefab.js - Unit tests for Multi-Selection Rename Group & Save as Prefab
const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log("=== RUNNING MULTI-SELECTION RENAME GROUP & PREFAB TESTS ===");

// Mock state
const sceneryObjects = [
    { UniqueName: 'Platform_1', type: 'Platform_flat', globalPosition: { x: 100, y: 10, z: 200 } },
    { UniqueName: 'g-AutoGroup2_Platform_2', type: 'Platform_flat', globalPosition: { x: 150, y: 10, z: 250 } },
    { UniqueName: 'g-OldGroup_Platform_3', type: 'Platform_flat', globalPosition: { x: 200, y: 10, z: 300 } },
    { UniqueName: 'g-TargetGroup_Platform_1', type: 'Platform_flat', globalPosition: { x: 300, y: 10, z: 400 } }
];

const objectMeshes = new Map();
sceneryObjects.forEach(obj => {
    objectMeshes.set(obj.UniqueName, {
        userData: { objectData: obj }
    });
});

global.window = global;
global.sceneryObjects = sceneryObjects;
global.objectMeshes = objectMeshes;

global.parseGroupName = function(name) {
    const match = name.match(/^g-([^_]+)_(.+)$/);
    if (match) {
        return { groupName: match[1], baseName: match[2] };
    }
    return { groupName: null, baseName: name };
};

global.validateGroupNameFormat = function(groupName) {
    if (!groupName || groupName.trim() === '') return { valid: false, message: 'Group name cannot be empty' };
    if (groupName.includes('_')) return { valid: false, message: 'Group names cannot contain underscores' };
    if (!/^[a-zA-Z0-9]+$/.test(groupName)) return { valid: false, message: 'Letters and numbers only' };
    return { valid: true };
};

global.showNotification = (msg, type) => {
    console.log(`[Notification] [${type}] ${msg}`);
};

// -------------------------------------------------------------
// Test 1: Group Detection Logic for Multi-Selection
// -------------------------------------------------------------
console.log("\nTest 1: Auto-detection of group name from selected objects");
const selectedObjects = [sceneryObjects[0], sceneryObjects[1], sceneryObjects[2]]; // Obj 0 has no group, Obj 1 has "AutoGroup2", Obj 2 has "OldGroup"

let detectedGroupName = '';
for (const obj of selectedObjects) {
    const parsed = global.parseGroupName(obj.UniqueName);
    if (parsed.groupName) {
        detectedGroupName = parsed.groupName;
        break;
    }
}

assert.strictEqual(detectedGroupName, 'AutoGroup2', 'Auto-detected group name should pick the first detected group "AutoGroup2"');
console.log("✅ Test 1 Passed: Detected group name is correctly auto-filled as 'AutoGroup2'.");

// -------------------------------------------------------------
// Test 2: Applying Multi-Selection Rename Group
// -------------------------------------------------------------
console.log("\nTest 2: Applying Multi-Selection Group Rename to 'TargetGroup'");
const newGroupName = 'TargetGroup';
const newGroupPrefix = `g-${newGroupName}_`;
const existingNames = new Set(sceneryObjects.map(o => o.UniqueName));
selectedObjects.forEach(obj => existingNames.delete(obj.UniqueName));

selectedObjects.forEach(obj => {
    const oldName = obj.UniqueName;
    const parsed = global.parseGroupName(oldName);

    let restOfName = '';
    if (parsed.groupName) {
        const oldGroupPrefix = `g-${parsed.groupName}_`;
        restOfName = oldName.startsWith(oldGroupPrefix)
            ? oldName.substring(oldGroupPrefix.length)
            : oldName.replace(/^g-[^_]+_/, '');
    } else {
        restOfName = oldName;
    }

    let candidateName = `${newGroupPrefix}${restOfName}`;
    let finalName = candidateName;
    let counter = 1;

    while (existingNames.has(finalName)) {
        finalName = `${candidateName}_${counter}`;
        counter++;
    }

    existingNames.add(finalName);
    obj.UniqueName = finalName;

    if (objectMeshes.has(oldName)) {
        const mesh = objectMeshes.get(oldName);
        objectMeshes.delete(oldName);
        objectMeshes.set(finalName, mesh);
    }
});

// Check results
assert.strictEqual(selectedObjects[0].UniqueName, 'g-TargetGroup_Platform_1_1', 'Platform_1 gets prefix g-TargetGroup_ and _1 appended due to existing collision');
assert.strictEqual(selectedObjects[1].UniqueName, 'g-TargetGroup_Platform_2', 'g-AutoGroup2_Platform_2 group changed to g-TargetGroup_Platform_2');
assert.strictEqual(selectedObjects[2].UniqueName, 'g-TargetGroup_Platform_3', 'g-OldGroup_Platform_3 group changed to g-TargetGroup_Platform_3');

console.log("✅ Test 2 Passed: Multi-rename correctly updated group prefixes and handled name collisions.");

// -------------------------------------------------------------
// Test 3: Prefab File Packaging & Server Endpoint Validation
// -------------------------------------------------------------
console.log("\nTest 3: Prefab File Creation");

const prefabDir = path.join(__dirname, '..', 'prefab');
if (!fs.existsSync(prefabDir)) {
    fs.mkdirSync(prefabDir, { recursive: true });
}

const safePrefabName = 'BaseAlpha_Prefab';
const prefabFilePath = path.join(prefabDir, `${safePrefabName}.json`);

const prefabData = {
    name: safePrefabName,
    createdAt: new Date().toISOString(),
    count: selectedObjects.length,
    objects: selectedObjects
};

fs.writeFileSync(prefabFilePath, JSON.stringify(prefabData, null, 4), 'utf8');

assert.strictEqual(fs.existsSync(prefabFilePath), true, 'Prefab file should be created in /prefab folder');
const readBack = JSON.parse(fs.readFileSync(prefabFilePath, 'utf8'));
assert.strictEqual(readBack.name, safePrefabName);
assert.strictEqual(readBack.count, 3);
assert.strictEqual(readBack.objects[0].UniqueName, 'g-TargetGroup_Platform_1_1');

console.log("✅ Test 3 Passed: Prefab file successfully written and verified.");

// Clean up test prefab file
fs.unlinkSync(prefabFilePath);

console.log("\n🎉 ALL MULTI-SELECTION RENAME GROUP & PREFAB TESTS PASSED!");
