// test-geometry-utils.js - Test the geometry utility functions

const {
    calculateDistanceAndDirection,
    checkPlatformAlignment,
    quaternionToYaw
} = require('../src/geometry-utils.js');

console.log('=================================');
console.log('Testing Geometry Utility Functions');
console.log('=================================\n');

// Test 1: Calculate distance and direction between two objects
console.log('\n--- TEST 1: Distance and Direction ---\n');

const objectA = {
    UniqueName: 'TestPlatform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 } // Facing North (0° yaw)
};

const objectB = {
    UniqueName: 'TestPlatform_B',
    type: 'Platform_flat',
    globalPosition: { x: 100, y: 100, z: 100 },
    rotation: { x: 0, y: 0.7071068, z: 0, w: 0.7071068 } // Facing East (90° yaw)
};

const result1 = calculateDistanceAndDirection(objectA, objectB);

console.log('\n--- TEST 1 RESULT ---');
console.log(`Distance: ${result1.distance.toFixed(2)}m`);
console.log(`Direction from A to B relative to A's facing:`);
console.log(`  Yaw: ${result1.directionRelative.yaw.toFixed(2)}° (0=ahead, 90=right, -90=left, ±180=behind)`);
console.log(`  Pitch: ${result1.directionRelative.pitch.toFixed(2)}° (positive=up, negative=down)`);

// Test 2: Platform alignment - X-axis aligned, edges touching
console.log('\n\n--- TEST 2: Platform Alignment - X-axis aligned, edges touching ---\n');

const platformA1 = {
    UniqueName: 'Platform_1',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 } // No rotation
};

const platformB1 = {
    UniqueName: 'Platform_2',
    type: 'Platform_flat',
    globalPosition: { x: 50, y: 100, z: 0 }, // 50m apart on X (exactly touching)
    rotation: { x: 0, y: 0, z: 0, w: 1 } // Same rotation
};

const alignmentResult1 = checkPlatformAlignment(platformA1, platformB1);

console.log('\n--- TEST 2 RESULT ---');
console.log('Alignment Result:', JSON.stringify(alignmentResult1, null, 2));

// Test 3: Platform alignment - Z-axis aligned with gap
console.log('\n\n--- TEST 3: Platform Alignment - Z-axis aligned with 10m gap ---\n');

const platformA2 = {
    UniqueName: 'Platform_3',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 }
};

const platformB2 = {
    UniqueName: 'Platform_4',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 60 }, // 60m apart on Z (10m gap)
    rotation: { x: 0, y: 0, z: 0, w: 1 }
};

const alignmentResult2 = checkPlatformAlignment(platformA2, platformB2);

console.log('\n--- TEST 3 RESULT ---');
console.log('Alignment Result:', JSON.stringify(alignmentResult2, null, 2));
if (alignmentResult2.correction) {
    console.log(`\nTo fix the gap, move Platform B ${alignmentResult2.correction.amount.toFixed(2)}m on the ${alignmentResult2.correction.axis.toUpperCase()}-axis`);
}

// Test 4: Platform alignment - X-axis aligned with overlap
console.log('\n\n--- TEST 4: Platform Alignment - X-axis aligned with 5m overlap ---\n');

const platformA3 = {
    UniqueName: 'Platform_5',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 }
};

const platformB3 = {
    UniqueName: 'Platform_6',
    type: 'Platform_flat',
    globalPosition: { x: 45, y: 100, z: 0 }, // 45m apart on X (5m overlap)
    rotation: { x: 0, y: 0, z: 0, w: 1 }
};

const alignmentResult3 = checkPlatformAlignment(platformA3, platformB3);

console.log('\n--- TEST 4 RESULT ---');
console.log('Alignment Result:', JSON.stringify(alignmentResult3, null, 2));
if (alignmentResult3.correction) {
    console.log(`\nTo fix the overlap, move Platform B ${alignmentResult3.correction.amount.toFixed(2)}m on the ${alignmentResult3.correction.axis.toUpperCase()}-axis`);
}

// Test 5: Not aligned (diagonal)
console.log('\n\n--- TEST 5: No Alignment - Diagonal placement ---\n');

const platformA4 = {
    UniqueName: 'Platform_7',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: { x: 0, y: 0, z: 0, w: 1 }
};

const platformB4 = {
    UniqueName: 'Platform_8',
    type: 'Platform_flat',
    globalPosition: { x: 30, y: 100, z: 40 }, // Diagonal - not aligned on either axis
    rotation: { x: 0, y: 0, z: 0, w: 1 }
};

const alignmentResult4 = checkPlatformAlignment(platformA4, platformB4);

console.log('\n--- TEST 5 RESULT ---');
console.log('Alignment Result:', JSON.stringify(alignmentResult4, null, 2));

console.log('\n=================================');
console.log('All tests completed!');
console.log('=================================\n');
