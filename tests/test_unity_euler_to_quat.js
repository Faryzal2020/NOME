// Find the correct Euler to Quaternion conversion for Unity ZXY order
// by testing against the known quaternion from the file

const knownQuat = {
    x: 0.6920373439788818,
    y: -0.6920373439788818,
    z: -0.14520449936389923,
    w: 0.14520449936389923
};

const expectedEuler = {
    pitch: 0,     // X in Unity
    yaw: 203.7,   // Y in Unity  
    roll: 270     // Z in Unity
};

function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

// Unity's Euler to Quaternion for ZXY order
// Based on Unity's Quaternion.Euler implementation
function unityEulerToQuaternion(xDeg, yDeg, zDeg) {
    // Convert to radians
    const x = degToRad(xDeg) / 2;
    const y = degToRad(yDeg) / 2;
    const z = degToRad(zDeg) / 2;

    const cx = Math.cos(x);
    const sx = Math.sin(x);
    const cy = Math.cos(y);
    const sy = Math.sin(y);
    const cz = Math.cos(z);
    const sz = Math.sin(z);

    // Unity uses ZXY order
    return {
        x: cy * sx * cz + sy * cx * sz,
        y: sy * cx * cz - cy * sx * sz,
        z: cy * cx * sz - sy * sx * cz,
        w: cy * cx * cz + sy * sx * sz
    };
}

console.log('=== Testing Unity Euler (X, Y, Z) to Quaternion ===\n');
console.log(`Expected Euler: (${expectedEuler.pitch}, ${expectedEuler.yaw}, ${expectedEuler.roll})`);
console.log('Expected Quaternion:', knownQuat);
console.log('');

const testQuat = unityEulerToQuaternion(expectedEuler.pitch, expectedEuler.yaw, expectedEuler.roll);
console.log('Our conversion result:', testQuat);
console.log('');

// Check if they match
const matches =
    Math.abs(testQuat.x - knownQuat.x) < 0.0001 &&
    Math.abs(testQuat.y - knownQuat.y) < 0.0001 &&
    Math.abs(testQuat.z - knownQuat.z) < 0.0001 &&
    Math.abs(testQuat.w - knownQuat.w) < 0.0001;

console.log(`Match: ${matches}`);
console.log('');

if (!matches) {
    console.log('Differences:');
    console.log(`  x: ${(testQuat.x - knownQuat.x).toFixed(6)}`);
    console.log(`  y: ${(testQuat.y - knownQuat.y).toFixed(6)}`);
    console.log(`  z: ${(testQuat.z - knownQuat.z).toFixed(6)}`);
    console.log(`  w: ${(testQuat.w - knownQuat.w).toFixed(6)}`);
}

// Now test the reverse
console.log('\n=== Testing Round-Trip ===\n');

function quaternionToEulerUnity(q) {
    const sqw = q.w * q.w;
    const sqx = q.x * q.x;
    const sqy = q.y * q.y;
    const sqz = q.z * q.z;
    const unit = sqx + sqy + sqz + sqw;
    const test = q.x * q.w - q.y * q.z;

    let x, y, z;

    if (test > 0.4999 * unit) {
        y = 2 * Math.atan2(q.y, q.w);
        x = Math.PI / 2;
        z = 0;
    } else if (test < -0.4999 * unit) {
        y = -2 * Math.atan2(q.y, q.w);
        x = -Math.PI / 2;
        z = 0;
    } else {
        y = Math.atan2(2 * q.w * q.y + 2 * q.z * q.x, 1 - 2 * (sqx + sqy));
        x = Math.asin(2 * (q.w * q.x - q.y * q.z));
        z = Math.atan2(2 * q.w * q.z + 2 * q.x * q.y, 1 - 2 * (sqz + sqx));
    }

    return { x, y, z };
}

function normalize(deg) {
    while (deg < 0) deg += 360;
    while (deg >= 360) deg -= 360;
    return deg;
}

const roundTripQuat = unityEulerToQuaternion(expectedEuler.pitch, expectedEuler.yaw, expectedEuler.roll);
const roundTripEuler = quaternionToEulerUnity(roundTripQuat);

console.log('Original Euler (degrees):', expectedEuler);
console.log('After Euler → Quat → Euler:');
console.log(`  X (Pitch): ${normalize(radToDeg(roundTripEuler.x)).toFixed(2)}`);
console.log(`  Y (Yaw): ${normalize(radToDeg(roundTripEuler.y)).toFixed(2)}`);
console.log(`  Z (Roll): ${normalize(radToDeg(roundTripEuler.z)).toFixed(2)}`);
