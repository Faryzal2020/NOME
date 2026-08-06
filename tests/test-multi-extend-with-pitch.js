// test-multi-extend-with-pitch.js
const assert = require('assert');
const { connectPlatformToEdge } = require('../src/geometry-utils.js');
const { parseGroupName, generateUniqueGroupName } = require('../src/extender-utils.js');

console.log("=== RUNNING MULTI-SELECTION EXTEND WITH PITCH TESTS ===");

// -------------------------------------------------------------
// Test 1: Group Name Underscore Sanitization & Definition
// -------------------------------------------------------------
console.log("\nTest 1: Verify group names do NOT contain underscores when generated");

const mockObjects = [
    { UniqueName: 'g-Alpha1_Platform_flat_1' },
    { UniqueName: 'g-Beta1_Platform_wedge_1' }
];

// Passing baseName with underscores e.g. "Platform_flat"
const newGroup1 = generateUniqueGroupName(mockObjects, "Platform_flat");
assert.strictEqual(newGroup1.includes('_'), false, `Group name "${newGroup1}" should not contain underscores!`);
assert.strictEqual(newGroup1, "Platformflat1", `Generated group name should be sanitized to "Platformflat1"`);

// Verify parsing of uniqueName created with this group
const testUniqueName = `g-${newGroup1}_Platform_flat_1`;
const parsedGroup = parseGroupName(testUniqueName);
assert.strictEqual(parsedGroup.groupName, "Platformflat1");
assert.strictEqual(parsedGroup.baseName, "Platform_flat");
assert.strictEqual(parsedGroup.number, 1);

console.log(`✅ Test 1 Passed: Group name "${newGroup1}" sanitized and parsed cleanly.`);

// -------------------------------------------------------------
// Test 2: Multi-Selection Extend With Pitch Execution
// -------------------------------------------------------------
console.log("\nTest 2: Multi-Selection Extend With Pitch & Name Deduplication");

const sceneryObjects = [
    {
        UniqueName: 'g-Alpha1_Platform_flat_1',
        type: 'Platform_flat',
        globalPosition: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        indestructible: true
    },
    {
        UniqueName: 'g-Beta1_Platform_flat_1',
        type: 'Platform_flat',
        globalPosition: { x: 100, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        indestructible: true
    },
    {
        UniqueName: 'SoloPlatform', // No group initially
        type: 'Platform_flat',
        globalPosition: { x: 200, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        indestructible: true
    }
];

const selectedForExtend = [...sceneryObjects];
const createdPlatforms = [];
const usedNames = new Set(sceneryObjects.map(o => o.UniqueName));

selectedForExtend.forEach(sourceObj => {
    let parsed = parseGroupName(sourceObj.UniqueName);
    let groupName = parsed.groupName;

    // If no group, assign one
    if (!groupName) {
        groupName = generateUniqueGroupName(sceneryObjects, 'Group');
        sourceObj.UniqueName = `g-${groupName}_${sourceObj.UniqueName}`;
        usedNames.add(sourceObj.UniqueName);
        parsed = parseGroupName(sourceObj.UniqueName);
    }

    // Connect platform to edge (+z direction, 5 deg pitch)
    const newPlatform = connectPlatformToEdge(sourceObj, { edgeDirection: '+z', angleOffset: 5 });

    const newBaseName = parsed.baseName || 'Platform_flat';
    let counter = 1;
    let candidateName = `g-${groupName}_${newBaseName}_${counter}`;

    while (usedNames.has(candidateName)) {
        counter++;
        candidateName = `g-${groupName}_${newBaseName}_${counter}`;
    }

    newPlatform.UniqueName = candidateName;
    usedNames.add(candidateName);
    createdPlatforms.push(newPlatform);
    sceneryObjects.push(newPlatform);
});

// Check results
assert.strictEqual(createdPlatforms.length, 3, "Should create 3 extended platforms");

// Platform 1 extended from g-Alpha1_Platform_flat_1
assert.strictEqual(createdPlatforms[0].UniqueName, "g-Alpha1_Platform_flat_2", "Should keep group 'Alpha1' and set number to 2");

// Platform 2 extended from g-Beta1_Platform_flat_1
assert.strictEqual(createdPlatforms[1].UniqueName, "g-Beta1_Platform_flat_2", "Should keep group 'Beta1' and set number to 2");

// Platform 3 extended from SoloPlatform (which got group e.g. Group1)
const p3Parsed = parseGroupName(createdPlatforms[2].UniqueName);
assert.strictEqual(p3Parsed.groupName !== null, true, "Solo platform extended child should have a group");
assert.strictEqual(createdPlatforms[2].UniqueName.includes(p3Parsed.groupName), true);

console.log("✅ Test 2 Passed: Extended platform names preserved group names and deduplicated numbers correctly.");
console.log(`   - Created: ${createdPlatforms.map(p => p.UniqueName).join(', ')}`);

console.log("\n🎉 ALL MULTI-SELECTION EXTEND WITH PITCH TESTS PASSED!");
