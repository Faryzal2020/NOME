// test-platform-generator.js - Test Platform/Object Circle Generator options

const assert = require('assert');
const {
    calculateCircleRadius,
    generateCirclePlatforms,
    generateCircleObjects
} = require('../src/platform-generator.js');

console.log('=================================');
console.log('Testing Object & Prefab Circle Generator');
console.log('=================================\n');

// Test 1: Standard Circle (4 platforms)
console.log('--- TEST 1: Default Ring ---');
const platformsBase = generateCirclePlatforms({
    amount: 4,
    centerX: 0,
    centerY: 100,
    centerZ: 0,
    platformWidth: 50,
    distanceOffset: 0,
    ringRotation: 0
});
const baseRadius = calculateCircleRadius(4, 50);
console.log(`Base calculated radius for 4 platforms: ${baseRadius.toFixed(2)}m`);
console.log(`Platform 0 pos: (${platformsBase[0].globalPosition.x}, ${platformsBase[0].globalPosition.z})`);
assert.strictEqual(platformsBase.length, 4);

// Test 2: Distance / Radial Offset (+20m)
console.log('\n--- TEST 2: Radial Offset (+20m) ---');
const platformsFurther = generateCirclePlatforms({
    amount: 4,
    centerX: 0,
    centerY: 100,
    centerZ: 0,
    platformWidth: 50,
    distanceOffset: 20,
    ringRotation: 0
});
const dist0 = Math.hypot(platformsFurther[0].globalPosition.x, platformsFurther[0].globalPosition.z);
console.log(`Expected Radius: ${(baseRadius + 20).toFixed(2)}m | Actual Radius: ${dist0.toFixed(2)}m`);
assert.ok(Math.abs(dist0 - (baseRadius + 20)) < 0.001, 'Distance offset mismatch');
console.log('SUCCESS: Distance offset +20m verified!');

// Test 3: Ring Rotation (+90 degrees Clockwise)
console.log('\n--- TEST 3: Ring Rotation (+90° Clockwise) ---');
const platformsRotated = generateCirclePlatforms({
    amount: 4,
    centerX: 0,
    centerY: 100,
    centerZ: 0,
    platformWidth: 50,
    distanceOffset: 0,
    ringRotation: 90
});
console.log(`Default Pos [0]: (${platformsBase[0].globalPosition.x}, ${platformsBase[0].globalPosition.z})`);
console.log(`Rotated Pos [0]: (${platformsRotated[0].globalPosition.x}, ${platformsRotated[0].globalPosition.z})`);
assert.ok(Math.abs(platformsRotated[0].globalPosition.x - 0) < 0.01 && Math.abs(platformsRotated[0].globalPosition.z - (-baseRadius)) < 0.01, 'Ring rotation mismatch');
console.log('SUCCESS: Clockwise +90° rotation verified!');

// Test 4: Custom Object Type & Custom Object Width (200m)
console.log('\n--- TEST 4: Custom Base Object (Platform_large, width 200m) ---');
const largeCircle = generateCircleObjects({
    amount: 6,
    centerX: 0,
    centerY: 150,
    centerZ: 0,
    objectWidth: 200,
    itemCategory: 'base',
    itemData: 'Platform_large'
});
const expectedLargeRadius = calculateCircleRadius(6, 200);
const actualLargeRadius = Math.hypot(largeCircle[0].globalPosition.x, largeCircle[0].globalPosition.z);
console.log(`Expected Radius (200m width x 6): ${expectedLargeRadius.toFixed(2)}m | Actual: ${actualLargeRadius.toFixed(2)}m`);
assert.strictEqual(largeCircle[0].type, 'Platform_large');
assert.ok(Math.abs(actualLargeRadius - expectedLargeRadius) < 0.01);
console.log('SUCCESS: Custom base object & 200m width verified!');

// Test 5: Prefabs Placement
console.log('\n--- TEST 5: Prefab Circle Generation ---');
const mockPrefab = {
    name: 'RadarBattery',
    objects: [
        { type: 'ControlTower', globalPosition: { x: 0, y: 0, z: 0 } },
        { type: 'Cylinder2', globalPosition: { x: 10, y: 0, z: 0 } }
    ]
};
const prefabCircle = generateCircleObjects({
    amount: 3,
    centerX: 0,
    centerY: 100,
    centerZ: 0,
    objectWidth: 50,
    itemCategory: 'prefab',
    itemData: mockPrefab
});
console.log(`Generated ${prefabCircle.length} objects for 3 prefabs (2 objects each)`);
assert.strictEqual(prefabCircle.length, 6);
console.log('SUCCESS: Prefab circle generation verified!');

console.log('\n=================================');
console.log('All tests completed successfully!');
console.log('=================================\n');
