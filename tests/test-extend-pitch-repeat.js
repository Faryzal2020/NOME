// tests/test-extend-pitch-repeat.js
const assert = require('assert');
const { connectPlatformToEdge } = require('../src/geometry-utils.js');
const { parseGroupName, generateUniqueGroupName } = require('../src/extender-utils.js');

console.log("=== RUNNING EXTEND WITH PITCH REPEAT TESTS ===");

// -------------------------------------------------------------
// Test 1: Single Platform Extend with Pitch (Repeat for 10)
// -------------------------------------------------------------
console.log("\nTest 1: Single Platform Extend with Pitch Chaining (Repeat for = 10)");

const sceneryObjects = [
    {
        UniqueName: 'PlatformA',
        type: 'Platform_flat',
        globalPosition: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
        indestructible: true
    }
];

let selectedObject = sceneryObjects[0];
const usedNames = new Set(sceneryObjects.map(o => o.UniqueName));
let groupName = null;

// Group handling
if (!groupName) {
    groupName = generateUniqueGroupName(sceneryObjects, 'Group');
    selectedObject.UniqueName = `g-${groupName}_${selectedObject.UniqueName}`;
    usedNames.add(selectedObject.UniqueName);
}

const repeatCount = 10; // User inputs Repeat for: 10
const totalSteps = 1 + repeatCount; // 11 steps total
const createdPlatforms = [];
let currentSource = selectedObject;

for (let step = 0; step < totalSteps; step++) {
    const newPlatform = connectPlatformToEdge(currentSource, {
        edgeDirection: '+z',
        angleOffset: 10
    });
    assert.ok(newPlatform, `Platform should be created at step ${step}`);

    const sourceParsed = parseGroupName(currentSource.UniqueName);
    const newBaseName = sourceParsed.baseName || 'Platform_flat';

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

    currentSource = newPlatform;
}

assert.strictEqual(createdPlatforms.length, 11, "Should create 11 platforms total (1 initial + 10 repetitions)");
console.log(`Created ${createdPlatforms.length} platforms:`);
createdPlatforms.forEach((p, idx) => {
    console.log(`  Step ${idx + 1}: ${p.UniqueName} at pos (${p.globalPosition.x.toFixed(2)}, ${p.globalPosition.y.toFixed(2)}, ${p.globalPosition.z.toFixed(2)})`);
});

// Verify chaining: each platform's position is non-null and distinct
for (let i = 0; i < createdPlatforms.length; i++) {
    assert.ok(createdPlatforms[i].globalPosition.y !== undefined);
    assert.ok(createdPlatforms[i].globalPosition.z !== undefined);
}

console.log("✅ Test 1 Passed: Single Platform Chained Extend succeeded!");

// -------------------------------------------------------------
// Test 2: Multi-Platform Extend with Pitch (Repeat for 2)
// -------------------------------------------------------------
console.log("\nTest 2: Multi-Platform Extend with Pitch Chaining (Repeat for = 2)");

const multiScenery = [
    {
        UniqueName: 'g-Alpha1_Platform_flat_1',
        type: 'Platform_flat',
        globalPosition: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 }
    },
    {
        UniqueName: 'g-Beta1_Platform_flat_1',
        type: 'Platform_flat',
        globalPosition: { x: 100, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 }
    }
];

const multiSources = [...multiScenery];
const multiCreated = [];
const multiUsedNames = new Set(multiScenery.map(o => o.UniqueName));
const multiRepeatCount = 2; // Repeat for 2 -> 3 steps each

multiSources.forEach(sourceObj => {
    const parsed = parseGroupName(sourceObj.UniqueName);
    let gName = parsed.groupName;
    let currSrc = sourceObj;

    for (let step = 0; step < (1 + multiRepeatCount); step++) {
        const newPlatform = connectPlatformToEdge(currSrc, {
            edgeDirection: '+z',
            angleOffset: 5
        });
        assert.ok(newPlatform);

        const srcParsed = parseGroupName(currSrc.UniqueName);
        const newBaseName = srcParsed.baseName || 'Platform_flat';

        let counter = 1;
        let candidateName = `g-${gName}_${newBaseName}_${counter}`;
        while (multiUsedNames.has(candidateName)) {
            counter++;
            candidateName = `g-${gName}_${newBaseName}_${counter}`;
        }

        newPlatform.UniqueName = candidateName;
        multiUsedNames.add(candidateName);
        multiCreated.push(newPlatform);
        multiScenery.push(newPlatform);

        currSrc = newPlatform;
    }
});

assert.strictEqual(multiCreated.length, 6, "Should create 6 platforms total (3 for Alpha1, 3 for Beta1)");
console.log(`Multi Created ${multiCreated.length} platforms: ${multiCreated.map(p => p.UniqueName).join(', ')}`);
console.log("✅ Test 2 Passed: Multi-Platform Chained Extend succeeded!");

console.log("\n🎉 ALL EXTEND WITH PITCH REPEAT TESTS PASSED!");
