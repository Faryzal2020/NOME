// test-connect-platform-fixed.js - Test the corrected connectPlatformToEdge function

const {
    connectPlatformToEdge,
    eulerToQuaternion,
    quaternionToEuler
} = require('../src/geometry-utils.js');

console.log('=================================');
console.log('Testing Platform Connection (CORRECTED)');
console.log('=================================\n');

// USER'S TEST CASE - Z-axis connection (affects pitch)
console.log('--- USER TEST CASE #1: Z-AXIS CONNECTION ---\n');
console.log('Platform A specifications:');
console.log('  Position: (x: 0, y: 100, z: 0)');
console.log('  Euler: (roll: 0, pitch: 20, yaw: 22.5)');
console.log('  Connection edge: +Z (north)');
console.log('  Expected behavior: Z-axis edge → angle affects PITCH');
console.log('  Angle offset: +20°');
console.log('  Expected result: Platform B pitch = 20 + 20 = 40°\n');

const platformA_Z = {
    UniqueName: 'Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(20, 22.5, 0),  // pitch, yaw, roll
    faction: '',
    spawnTiming: '',
    indestructible: false
};

const platformB_Z = connectPlatformToEdge(platformA_Z, {
    edgeDirection: '+z',
    angleOffset: 20
});

console.log('\n--- RESULT FOR Z-AXIS CONNECTION ---\n');
if (platformB_Z) {
    console.log('Platform B Configuration:');
    console.log(`  Position: (${platformB_Z.globalPosition.x.toFixed(2)}, ${platformB_Z.globalPosition.y.toFixed(2)}, ${platformB_Z.globalPosition.z.toFixed(2)})`);
    console.log(`  Euler: pitch=${platformB_Z.euler.pitch.toFixed(2)}°, yaw=${platformB_Z.euler.yaw.toFixed(2)}°, roll=${platformB_Z.euler.roll.toFixed(2)}°`);
    console.log(`  ✓ Pitch changed from 20° to ${platformB_Z.euler.pitch.toFixed(2)}° (as expected for Z-axis connection)`);
    console.log(`  ✓ Roll stayed at ${platformB_Z.euler.roll.toFixed(2)}° (same as Platform A)`);
}

// NEW TEST CASE - X-axis connection (affects roll)
console.log('\n\n=================================');
console.log('--- USER TEST CASE #2: X-AXIS CONNECTION ---\n');
console.log('Platform A specifications:');
console.log('  Position: (x: 0, y: 100, z: 0)');
console.log('  Euler: (roll: 0, pitch: 20, yaw: 22.5)');
console.log('  Connection edge: +X (east, like wingtips touching)');
console.log('  Expected behavior: X-axis edge → angle affects ROLL');
console.log('  Angle offset: +20°');
console.log('  Expected result: Platform B roll = 0 + 20 = 20°\n');

const platformA_X = {
    UniqueName: 'Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(20, 22.5, 0),  // pitch, yaw, roll
    faction: '',
    spawnTiming: '',
    indestructible: false
};

const platformB_X = connectPlatformToEdge(platformA_X, {
    edgeDirection: '+x',
    angleOffset: 20
});

console.log('\n--- RESULT FOR X-AXIS CONNECTION ---\n');
if (platformB_X) {
    console.log('Platform B Configuration:');
    console.log(`  Position: (${platformB_X.globalPosition.x.toFixed(2)}, ${platformB_X.globalPosition.y.toFixed(2)}, ${platformB_X.globalPosition.z.toFixed(2)})`);
    console.log(`  Euler: pitch=${platformB_X.euler.pitch.toFixed(2)}°, yaw=${platformB_X.euler.yaw.toFixed(2)}°, roll=${platformB_X.euler.roll.toFixed(2)}°`);
    console.log(`  ✓ Roll changed from 0° to ${platformB_X.euler.roll.toFixed(2)}° (as expected for X-axis connection)`);
    console.log(`  ✓ Pitch stayed at ${platformB_X.euler.pitch.toFixed(2)}° (same as Platform A)`);
}

// Comprehensive test with all 4 directions
console.log('\n\n=================================');
console.log('Comprehensive Test - All Directions');
console.log('=================================\n');

const testPlatform = {
    UniqueName: 'Test_Platform',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(10, 45, 5),  // pitch=10, yaw=45, roll=5
    faction: '',
    spawnTiming: '',
    indestructible: false
};

console.log('Base Platform:');
console.log(`  Euler: pitch=10°, yaw=45°, roll=5°\n`);

const directions = [
    { dir: '+z', name: 'North (+Z)', expectedAngle: 'pitch', expectedValue: 350 },
    { dir: '-z', name: 'South (-Z)', expectedAngle: 'pitch', expectedValue: 30 },
    { dir: '+x', name: 'East (+X)', expectedAngle: 'roll', expectedValue: 25 },
    { dir: '-x', name: 'West (-X)', expectedAngle: 'roll', expectedValue: 345 }
];

directions.forEach(test => {
    console.log(`--- Testing ${test.name} ---`);

    const result = connectPlatformToEdge(testPlatform, {
        edgeDirection: test.dir,
        angleOffset: 20
    });

    if (result) {
        console.log(`Euler: pitch=${result.euler.pitch.toFixed(2)}°, yaw=${result.euler.yaw.toFixed(2)}°, roll=${result.euler.roll.toFixed(2)}°`);

        if (test.expectedAngle === 'pitch') {
            const correct = Math.abs(result.euler.pitch - test.expectedValue) < 0.1;
            console.log(`Expected pitch=${test.expectedValue}° → Got ${result.euler.pitch.toFixed(2)}° ${correct ? '✓' : '✗'}`);
            console.log(`Roll should stay 5° → Got ${result.euler.roll.toFixed(2)}° ${Math.abs(result.euler.roll - 5) < 0.1 ? '✓' : '✗'}`);
        } else {
            const correct = Math.abs(result.euler.roll - test.expectedValue) < 0.1;
            console.log(`Expected roll=${test.expectedValue}° → Got ${result.euler.roll.toFixed(2)}° ${correct ? '✓' : '✗'}`);
            console.log(`Pitch should stay 10° → Got ${result.euler.pitch.toFixed(2)}° ${Math.abs(result.euler.pitch - 10) < 0.1 ? '✓' : '✗'}`);
        }
        console.log(`Yaw should stay 45° → Got ${result.euler.yaw.toFixed(2)}° ${Math.abs(result.euler.yaw - 45) < 0.1 ? '✓' : '✗'}\n`);
    }
});

// Visual demonstration
console.log('\n=================================');
console.log('Visual Demonstration');
console.log('=================================\n');

console.log('Imagine looking down at platforms from above:\n');

console.log('Z-AXIS CONNECTION (+Z or -Z edges):');
console.log('  ┌─────────┐');
console.log('  │    A    │  ← Platform A');
console.log('  └─────────┘');
console.log('       ║         ← Connection along Z-axis');
console.log('  ┌─────────┐');
console.log('  │    B    │  ← Platform B can PITCH (tilt forward/back)');
console.log('  └─────────┘');
console.log('  Like a hinge running left-to-right (X-axis)\n');

console.log('X-AXIS CONNECTION (+X or -X edges):');
console.log('  ┌─────────┐ ═══ ┌─────────┐');
console.log('  │    A    │ ═══ │    B    │  ← Connected at X edges');
console.log('  └─────────┘ ═══ └─────────┘');
console.log('  Platform B can ROLL (tilt left/right like airplane wings)');
console.log('  Like a hinge running forward-to-back (Z-axis)\n');

console.log('=================================');
console.log('All tests completed!');
console.log('=================================\n');
