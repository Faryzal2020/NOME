// test-select-group.js - Unit tests for Select Group functionality
const assert = require('assert');

console.log("=== RUNNING SELECT GROUP TESTS ===");

function parseGroupName(uniqueName) {
    if (!uniqueName) return { groupName: null, baseName: uniqueName };
    const match = uniqueName.match(/^g-([^_]+)_(.+)$/);
    if (match) {
        return { groupName: match[1], baseName: match[2] };
    }
    return { groupName: null, baseName: uniqueName };
}

const sceneryObjects = [
    { UniqueName: 'g-BaseAlpha_Platform_1', type: 'Platform_flat' },
    { UniqueName: 'g-BaseAlpha_Platform_2', type: 'Platform_flat' },
    { UniqueName: 'g-BaseAlpha_Building_1', type: 'ControlTower' },
    { UniqueName: 'Platform_Solo', type: 'Platform_flat' }
];

let selectedObjects = [];
let selectedObject = null;

function selectObject(obj) {
    if (Array.isArray(obj)) {
        selectedObjects = [...obj];
        selectedObject = obj[0] || null;
    } else {
        selectedObjects = obj ? [obj] : [];
        selectedObject = obj || null;
    }
}

global.window = global;
global.parseGroupName = parseGroupName;
global.sceneryObjects = sceneryObjects;

function handleSelectGroup(currentObj) {
    const parseFn = global.parseGroupName;
    const parsed = parseFn(currentObj ? currentObj.UniqueName : '');
    if (!parsed || !parsed.groupName) return;

    const groupObjects = sceneryObjects.filter(o => {
        const p = parseFn(o.UniqueName);
        return p && p.groupName === parsed.groupName;
    });

    if (groupObjects.length > 0) {
        selectObject(groupObjects);
    }
}

// Test 1: Selecting a single grouped object
console.log("\nTest 1: Single Object Selection");
selectObject(sceneryObjects[0]); // g-BaseAlpha_Platform_1
assert.strictEqual(selectedObjects.length, 1, "Initially only 1 object selected");
assert.strictEqual(selectedObjects[0].UniqueName, 'g-BaseAlpha_Platform_1');
console.log("✅ Test 1 Passed!");

// Test 2: Triggering Select Group
console.log("\nTest 2: Triggering Select Group");
handleSelectGroup(selectedObject);
assert.strictEqual(selectedObjects.length, 3, "Select Group selected all 3 objects in BaseAlpha");
const groupNames = selectedObjects.map(o => o.UniqueName);
assert.deepStrictEqual(groupNames, [
    'g-BaseAlpha_Platform_1',
    'g-BaseAlpha_Platform_2',
    'g-BaseAlpha_Building_1'
], "All 3 objects in BaseAlpha are selected");
console.log("✅ Test 2 Passed!");

// Test 3: Object without group
console.log("\nTest 3: Object without group");
selectObject(sceneryObjects[3]); // Platform_Solo
const parsedSolo = parseGroupName(sceneryObjects[3].UniqueName);
assert.strictEqual(parsedSolo.groupName, null, "Solo platform has no group");
console.log("✅ Test 3 Passed!");

console.log("\n🎉 ALL SELECT GROUP TESTS PASSED SUCCESSFULLY!");
