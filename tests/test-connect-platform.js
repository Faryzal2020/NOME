// test-connect-platform.js - Test the connectPlatformToEdge function

const {
    connectPlatformToEdge,
    eulerToQuaternion,
    quaternionToEuler
} = require('../src/geometry-utils.js');

console.log('=================================');
console.log('Testing Platform Connection');
console.log('=================================\n');

// USER'S TEST CASE:
// Platform A: position (0, 100, 0), euler (roll: 0, pitch: 20, yaw: 22.5)
// Want Platform B connected to edge with pitch +20 of Platform A (so pitch: 40)

console.log('--- USER TEST CASE ---\n');
console.log('Platform A specifications:');
console.log('  Position: (x: 0, y: 100, z: 0)');
console.log('  Euler: (roll: 0, pitch: 20, yaw: 22.5)');
console.log('  Requirement: Connect Platform B with pitch = Platform A pitch + 20 = 40°');
console.log('  Default edge: +Z (north, relative to Platform A)\n');

// Create Platform A
const platformA = {
    UniqueName: 'Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(20, 22.5, 0),  // pitch, yaw, roll
    faction: '',
    spawnTiming: '',
    indestructible: false
};

console.log('Platform A quaternion:', platformA.rotation);
console.log('');

// Test with default edge (+Z) and pitch offset of 20
const platformB_default = connectPlatformToEdge(platformA, {
    edgeDirection: '+z',  // Default: connect to north edge
    pitchOffset: 20       // Platform B pitch = A pitch + 20
});

console.log('\n--- RESULT FOR USER TEST CASE ---\n');
if (platformB_default) {
    console.log('Platform B Configuration:');
    console.log(`  UniqueName: ${platformB_default.UniqueName}`);
    console.log(`  Type: ${platformB_default.type}`);
    console.log('');
    console.log('  Position:');
    console.log(`    x: ${platformB_default.globalPosition.x.toFixed(2)}`);
    console.log(`    y: ${platformB_default.globalPosition.y.toFixed(2)}`);
    console.log(`    z: ${platformB_default.globalPosition.z.toFixed(2)}`);
    console.log('');
    console.log('  Rotation (Quaternion):');
    console.log(`    x: ${platformB_default.rotation.x.toFixed(6)}`);
    console.log(`    y: ${platformB_default.rotation.y.toFixed(6)}`);
    console.log(`    z: ${platformB_default.rotation.z.toFixed(6)}`);
    console.log(`    w: ${platformB_default.rotation.w.toFixed(6)}`);
    console.log('');
    console.log('  Rotation (Euler):');
    console.log(`    pitch: ${platformB_default.euler.pitch.toFixed(2)}°`);
    console.log(`    yaw: ${platformB_default.euler.yaw.toFixed(2)}°`);
    console.log(`    roll: ${platformB_default.euler.roll.toFixed(2)}°`);
}

// Additional tests with different edge directions
console.log('\n\n=================================');
console.log('Additional Tests - Different Edges');
console.log('=================================\n');

const testDirections = [
    { dir: '+z', name: 'North (+Z)' },
    { dir: '+x', name: 'East (+X)' },
    { dir: '-z', name: 'South (-Z)' },
    { dir: '-x', name: 'West (-X)' }
];

testDirections.forEach(test => {
    console.log(`\n--- Testing ${test.name} Edge ---\n`);

    const platform = connectPlatformToEdge(platformA, {
        edgeDirection: test.dir,
        pitchOffset: 20
    });

    if (platform) {
        console.log(`Position: (${platform.globalPosition.x.toFixed(2)}, ${platform.globalPosition.y.toFixed(2)}, ${platform.globalPosition.z.toFixed(2)})`);
        console.log(`Euler: pitch=${platform.euler.pitch.toFixed(2)}°, yaw=${platform.euler.yaw.toFixed(2)}°, roll=${platform.euler.roll.toFixed(2)}°`);
    }
});

// Test with no rotation (simplified case)
console.log('\n\n=================================');
console.log('Simplified Test - No Rotation');
console.log('=================================\n');

const platformSimple = {
    UniqueName: 'Platform_Simple',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(0, 0, 0),  // No rotation
    faction: '',
    spawnTiming: '',
    indestructible: false
};

console.log('Platform Simple: All rotations = 0°\n');

const platformB_simple = connectPlatformToEdge(platformSimple, {
    edgeDirection: '+z',
    pitchOffset: 20
});

console.log('\n--- Simple Test Result ---\n');
if (platformB_simple) {
    console.log(`Position: (${platformB_simple.globalPosition.x.toFixed(2)}, ${platformB_simple.globalPosition.y.toFixed(2)}, ${platformB_simple.globalPosition.z.toFixed(2)})`);
    console.log(`Expected: (0.00, 100.00, 50.00) - Should be 50m north`);
    console.log('');
    console.log(`Euler: pitch=${platformB_simple.euler.pitch.toFixed(2)}°, yaw=${platformB_simple.euler.yaw.toFixed(2)}°, roll=${platformB_simple.euler.roll.toFixed(2)}°`);
    console.log(`Expected: pitch=20.00°, yaw=0.00°, roll=0.00°`);
}

console.log('\n\n=================================');
console.log('All tests completed!');
console.log('=================================\n');
