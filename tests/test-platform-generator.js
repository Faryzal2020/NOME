// test-platform-generator.js - Test Platform Circle Generator options

const {
    calculateCircleRadius,
    generateCirclePlatforms
} = require('../src/platform-generator.js');

console.log('=================================');
console.log('Testing Platform Circle Generator');
console.log('=================================\n');

// Mock eulerToQuaternion if needed
global.window = {
    calculateCircleRadius,
    eulerToQuaternion: (pitch, yaw, roll) => ({ x: 0, y: yaw, z: 0, w: 1 })
};

// Test 1: Standard Circle (12 platforms)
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

// Test 2: Distance Offset (+20m)
console.log('\n--- TEST 2: Distance Offset (+20m) ---');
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
if (Math.abs(dist0 - (baseRadius + 20)) < 0.001) {
    console.log('SUCCESS: Distance offset +20m verified!');
} else {
    console.error('FAIL: Distance offset mismatch');
}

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
// 90 deg clockwise shifts angle 0 (X=R, Z=0) to angle -90 deg (X=0, Z=-R)
console.log(`Default Pos [0]: (${platformsBase[0].globalPosition.x}, ${platformsBase[0].globalPosition.z})`);
console.log(`Rotated Pos [0]: (${platformsRotated[0].globalPosition.x}, ${platformsRotated[0].globalPosition.z})`);
if (Math.abs(platformsRotated[0].globalPosition.x - 0) < 0.01 && Math.abs(platformsRotated[0].globalPosition.z - (-baseRadius)) < 0.01) {
    console.log('SUCCESS: Clockwise +90° rotation correctly shifted 3 o\'clock (R, 0) to 6 o\'clock (0, -R)!');
} else {
    console.error('FAIL: Ring rotation position mismatch');
}

console.log('\n=================================');
console.log('All tests completed!');
console.log('=================================\n');
