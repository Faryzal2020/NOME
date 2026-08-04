// test-unity-quat-conversion.js - Test quaternion conversion against known Unity values

const { quaternionToEuler, eulerToQuaternion } = require('../src/geometry-utils.js');

console.log('Testing Quaternion ↔ Euler Conversion');
console.log('======================================\n');

// Test case: Expected Unity Euler angles
const expectedEuler = {
    pitch: 5,
    yaw: 183.2,
    roll: 0
};

console.log('Expected Unity Euler Angles:');
console.log(`  Pitch: ${expectedEuler.pitch}°`);
console.log(`  Yaw: ${expectedEuler.yaw}°`);
console.log(`  Roll: ${expectedEuler.roll}°\n`);

// Convert to quaternion
const quat = eulerToQuaternion(expectedEuler.pitch, expectedEuler.yaw, expectedEuler.roll);
console.log('Converted to Quaternion:');
console.log(`  x: ${quat.x.toFixed(6)}`);
console.log(`  y: ${quat.y.toFixed(6)}`);
console.log(`  z: ${quat.z.toFixed(6)}`);
console.log(`  w: ${quat.w.toFixed(6)}\n`);

// Convert back to Euler
const resultEuler = quaternionToEuler(quat);
console.log('Converted back to Euler:');
console.log(`  Pitch: ${resultEuler.pitch.toFixed(2)}°`);
console.log(`  Yaw: ${resultEuler.yaw.toFixed(2)}°`);
console.log(`  Roll: ${resultEuler.roll.toFixed(2)}°\n`);

// Check if they match
const pitchMatch = Math.abs(resultEuler.pitch - expectedEuler.pitch) < 0.1;
const yawMatch = Math.abs(resultEuler.yaw - expectedEuler.yaw) < 0.1;
const rollMatch = Math.abs(resultEuler.roll - expectedEuler.roll) < 0.1;

console.log('Round-trip verification:');
console.log(`  Pitch: ${pitchMatch ? '✅ MATCH' : '❌ MISMATCH'} (expected: ${expectedEuler.pitch}°, got: ${resultEuler.pitch.toFixed(2)}°)`);
console.log(`  Yaw: ${yawMatch ? '✅ MATCH' : '❌ MISMATCH'} (expected: ${expectedEuler.yaw}°, got: ${resultEuler.yaw.toFixed(2)}°)`);
console.log(`  Roll: ${rollMatch ? '✅ MATCH' : '❌ MISMATCH'} (expected: ${expectedEuler.roll}°, got: ${resultEuler.roll.toFixed(2)}°)\n`);

if (pitchMatch && yawMatch && rollMatch) {
    console.log('✅ Round-trip conversion SUCCESSFUL!\n');
} else {
    console.log('❌ Round-trip conversion FAILED!\n');
}

// Now test if we can provide a quaternion and get expected Euler
console.log('\n======================================');
console.log('If you have the actual quaternion from the JSON file,');
console.log('paste it here to test the conversion:');
console.log('======================================\n');
