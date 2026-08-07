// tests/test-rename-group-modal.js - Unit tests for Group Rename & Change logic
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// Read extender-utils.js content and eval parseGroupName
const extenderUtilsCode = fs.readFileSync(path.join(__dirname, '../src/extender-utils.js'), 'utf8');
eval(extenderUtilsCode);

// Mock objects for testing
const mockSceneryObjects = [
    { UniqueName: 'g-Alpha1_Platform_flat_1', type: 'Platform_flat' },
    { UniqueName: 'g-Alpha1_Platform_flat_2', type: 'Platform_flat' },
    { UniqueName: 'g-Alpha1_Building_01_1', type: 'Building_01' },
    { UniqueName: 'g-Beta1_Platform_flat_1', type: 'Platform_flat' },
    { UniqueName: 'g-Beta1_Platform_flat_2', type: 'Platform_flat' },
    { UniqueName: 'SoloPlatform', type: 'Platform_flat' }
];

console.log("=== Running Group Counting and Rename Unit Tests ===");

// 1. Helper function for object counting
function getGroupObjectCounts(allObjects) {
    const counts = new Map();
    allObjects.forEach(obj => {
        if (!obj || !obj.UniqueName) return;
        const parsed = parseGroupName(obj.UniqueName);
        if (parsed.groupName) {
            counts.set(parsed.groupName, (counts.get(parsed.groupName) || 0) + 1);
        }
    });
    return counts;
}

// Test 1: getGroupObjectCounts
const counts = getGroupObjectCounts(mockSceneryObjects);
console.log("Group Counts:", Object.fromEntries(counts));
assert.strictEqual(counts.get('Alpha1'), 3, "Alpha1 should have 3 objects");
assert.strictEqual(counts.get('Beta1'), 2, "Beta1 should have 2 objects");
assert.strictEqual(counts.has('SoloPlatform'), false, "Ungrouped objects should not be counted as a group");
console.log("✅ Test 1 Passed: Group object counting is correct");

// Test 2: Rename Group across mission
function executeGroupRename(oldGroupName, newGroupName, allObjects) {
    const oldPrefix = `g-${oldGroupName}_`;
    const newPrefix = `g-${newGroupName}_`;
    let renamedCount = 0;
    allObjects.forEach(obj => {
        if (obj.UniqueName.startsWith(oldPrefix)) {
            obj.UniqueName = obj.UniqueName.replace(oldPrefix, newPrefix);
            renamedCount++;
        }
    });
    return renamedCount;
}

const testObjects2 = JSON.parse(JSON.stringify(mockSceneryObjects));
const renamed = executeGroupRename('Alpha1', 'Gamma1', testObjects2);
assert.strictEqual(renamed, 3, "Should rename 3 objects in Alpha1");
assert.strictEqual(testObjects2[0].UniqueName, 'g-Gamma1_Platform_flat_1');
assert.strictEqual(testObjects2[1].UniqueName, 'g-Gamma1_Platform_flat_2');
assert.strictEqual(testObjects2[2].UniqueName, 'g-Gamma1_Building_01_1');
assert.strictEqual(testObjects2[3].UniqueName, 'g-Beta1_Platform_flat_1', "Beta1 should remain unchanged");
console.log("✅ Test 2 Passed: Full group rename worked correctly");

// Test 3: Change Group for selected objects (Move to Existing Group with append & deduplication)
function executeChangeGroup(selectedObjects, targetGroupName, allObjects) {
    const newGroupPrefix = `g-${targetGroupName}_`;
    const existingNames = new Set(allObjects.map(o => o.UniqueName));
    
    // Remove old names of selected objects temporarily
    selectedObjects.forEach(obj => existingNames.delete(obj.UniqueName));

    let updatedCount = 0;

    selectedObjects.forEach(obj => {
        const oldName = obj.UniqueName;
        const parsed = parseGroupName(oldName);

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

        // If candidate already exists in target group, append/increment counter
        while (existingNames.has(finalName)) {
            const baseWithoutNum = restOfName.replace(/_\d+$/, '');
            finalName = `${newGroupPrefix}${baseWithoutNum}_${counter}`;
            counter++;
        }

        existingNames.add(finalName);
        obj.UniqueName = finalName;
        updatedCount++;
    });

    return updatedCount;
}

const testObjects3 = JSON.parse(JSON.stringify(mockSceneryObjects));
// Move Alpha1_Platform_flat_1 and SoloPlatform into Beta1
const selected = [testObjects3[0], testObjects3[5]];
const moved = executeChangeGroup(selected, 'Beta1', testObjects3);

assert.strictEqual(moved, 2, "Should move 2 objects");
// g-Beta1_Platform_flat_1 already exists in target group, so Alpha1's platform should get deduplicated to g-Beta1_Platform_flat_3
assert.strictEqual(testObjects3[0].UniqueName, 'g-Beta1_Platform_flat_3');
assert.strictEqual(testObjects3[5].UniqueName, 'g-Beta1_SoloPlatform');
console.log("✅ Test 3 Passed: Move selected objects to existing group with deduplication worked!");

console.log("🎉 ALL TESTS PASSED SUCCESSFULLY!");
