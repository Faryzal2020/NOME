// Test to understand the coordinate system conversion issue
// Testing: Pitch=0, Yaw=20, Roll=10

function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

// Unity Euler to Quaternion (ZXY order)
function unityEulerToQuaternion(pitchDeg, yawDeg, rollDeg) {
    const x = degToRad(pitchDeg) / 2;
    const y = degToRad(yawDeg) / 2;
    const z = degToRad(rollDeg) / 2;

    const cx = Math.cos(x), sx = Math.sin(x);
    const cy = Math.cos(y), sy = Math.sin(y);
    const cz = Math.cos(z), sz = Math.sin(z);

    return {
        x: cy * sx * cz + sy * cx * sz,
        y: sy * cx * cz - cy * sx * sz,
        z: cy * cx * sz - sy * sx * cz,
        w: cy * cx * cz + sy * sx * sz
    };
}

console.log('=== Testing Pitch=0, Yaw=20, Roll=10 ===\n');

const euler = { pitch: 0, yaw: 20, roll: 10 };
const quat = unityEulerToQuaternion(euler.pitch, euler.yaw, euler.roll);

console.log('Unity Quaternion:');
console.log(`  x: ${quat.x.toFixed(6)}`);
console.log(`  y: ${quat.y.toFixed(6)}`);
console.log(`  z: ${quat.z.toFixed(6)}`);
console.log(`  w: ${quat.w.toFixed(6)}`);
console.log('');

// For Three.js (right-handed), we need to convert from Unity's left-handed system
// Option 1: Negate Y only (current implementation)
console.log('Option 1: Negate Y only');
console.log(`  x: ${quat.x.toFixed(6)}`);
console.log(`  y: ${(-quat.y).toFixed(6)}`);
console.log(`  z: ${quat.z.toFixed(6)}`);
console.log(`  w: ${quat.w.toFixed(6)}`);
console.log('');

// Option 2: Negate Z only
console.log('Option 2: Negate Z only');
console.log(`  x: ${quat.x.toFixed(6)}`);
console.log(`  y: ${quat.y.toFixed(6)}`);
console.log(`  z: ${(-quat.z).toFixed(6)}`);
console.log(`  w: ${quat.w.toFixed(6)}`);
console.log('');

// Option 3: Negate both Y and Z
console.log('Option 3: Negate Y and Z');
console.log(`  x: ${quat.x.toFixed(6)}`);
console.log(`  y: ${(-quat.y).toFixed(6)}`);
console.log(`  z: ${(-quat.z).toFixed(6)}`);
console.log(`  w: ${quat.w.toFixed(6)}`);
console.log('');

// Option 4: Conjugate (negate x, y, z)
console.log('Option 4: Conjugate (negate X, Y, Z)');
console.log(`  x: ${(-quat.x).toFixed(6)}`);
console.log(`  y: ${(-quat.y).toFixed(6)}`);
console.log(`  z: ${(-quat.z).toFixed(6)}`);
console.log(`  w: ${quat.w.toFixed(6)}`);
console.log('');

// The user says: 
// - Yaw 20 should rotate right (eastward) - we fixed this with -Y
// - Roll 10 should bank left (not right)
// - No pitch should be applied

console.log('Expected behavior:');
console.log('- Yaw 20°: Rotate right/eastward (clockwise from above)');
console.log('- Roll 10°: Bank left (aircraft tilts left wing down)');
console.log('- Pitch 0°: No up/down rotation');
