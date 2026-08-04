// Test round-trip conversion: Euler → Quaternion → Euler

function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

// Current Euler to Quaternion (from viewer)
function eulerToQuaternionCurrent(pitch, yaw, roll) {
    const cy = Math.cos(yaw * 0.5);
    const sy = Math.sin(yaw * 0.5);
    const cp = Math.cos(pitch * 0.5);
    const sp = Math.sin(pitch * 0.5);
    const cr = Math.cos(roll * 0.5);
    const sr = Math.sin(roll * 0.5);

    return {
        w: cy * cp * cr + sy * sp * sr,
        x: cy * sp * cr - sy * cp * sr,
        y: sy * cp * cr + cy * sp * sr,
        z: cy * cp * sr - sy * sp * cr
    };
}

// Unity Quaternion to Euler (from viewer)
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

    return {
        pitch: x,
        yaw: y,
        roll: z
    };
}

function normalize(deg) {
    while (deg < 0) deg += 360;
    while (deg >= 360) deg -= 360;
    return deg;
}

console.log('=== TEST: Round-trip conversion (0, 203.7, 270) ===\n');

// Original Euler angles (in degrees)
const originalEuler = {
    pitch: 0,
    yaw: 203.7,
    roll: 270
};

console.log('Original Euler (degrees):');
console.log(`  Pitch: ${originalEuler.pitch}`);
console.log(`  Yaw: ${originalEuler.yaw}`);
console.log(`  Roll: ${originalEuler.roll}`);
console.log('');

// Convert to radians
const eulerRad = {
    pitch: degToRad(originalEuler.pitch),
    yaw: degToRad(originalEuler.yaw),
    roll: degToRad(originalEuler.roll)
};

// Convert to Quaternion
const quat = eulerToQuaternionCurrent(eulerRad.pitch, eulerRad.yaw, eulerRad.roll);
console.log('Converted to Quaternion:');
console.log(`  x: ${quat.x.toFixed(6)}`);
console.log(`  y: ${quat.y.toFixed(6)}`);
console.log(`  z: ${quat.z.toFixed(6)}`);
console.log(`  w: ${quat.w.toFixed(6)}`);
console.log('');

// Convert back to Euler
const resultEuler = quaternionToEulerUnity(quat);
console.log('Converted back to Euler (radians):');
console.log(`  Pitch: ${resultEuler.pitch}`);
console.log(`  Yaw: ${resultEuler.yaw}`);
console.log(`  Roll: ${resultEuler.roll}`);
console.log('');

const resultDeg = {
    pitch: normalize(radToDeg(resultEuler.pitch)),
    yaw: normalize(radToDeg(resultEuler.yaw)),
    roll: normalize(radToDeg(resultEuler.roll))
};

console.log('Converted back to Euler (degrees, normalized):');
console.log(`  Pitch: ${resultDeg.pitch.toFixed(2)}`);
console.log(`  Yaw: ${resultDeg.yaw.toFixed(2)}`);
console.log(`  Roll: ${resultDeg.roll.toFixed(2)}`);
console.log('');

console.log('=== COMPARISON ===');
console.log(`  Pitch: ${originalEuler.pitch} → ${resultDeg.pitch.toFixed(2)} (diff: ${Math.abs(originalEuler.pitch - resultDeg.pitch).toFixed(2)})`);
console.log(`  Yaw: ${originalEuler.yaw} → ${resultDeg.yaw.toFixed(2)} (diff: ${Math.abs(originalEuler.yaw - resultDeg.yaw).toFixed(2)})`);
console.log(`  Roll: ${originalEuler.roll} → ${resultDeg.roll.toFixed(2)} (diff: ${Math.abs(originalEuler.roll - resultDeg.roll).toFixed(2)})`);
console.log('');

// Now test changing roll from 270 to 250
console.log('=== TEST: Change Roll from 270 to 250 ===\n');
const modifiedEuler = {
    pitch: 0,
    yaw: 203.7,
    roll: 250
};

console.log('Modified Euler (degrees):');
console.log(`  Pitch: ${modifiedEuler.pitch}`);
console.log(`  Yaw: ${modifiedEuler.yaw}`);
console.log(`  Roll: ${modifiedEuler.roll}`);
console.log('');

const modifiedRad = {
    pitch: degToRad(modifiedEuler.pitch),
    yaw: degToRad(modifiedEuler.yaw),
    roll: degToRad(modifiedEuler.roll)
};

const quat2 = eulerToQuaternionCurrent(modifiedRad.pitch, modifiedRad.yaw, modifiedRad.roll);
const result2 = quaternionToEulerUnity(quat2);

const result2Deg = {
    pitch: normalize(radToDeg(result2.pitch)),
    yaw: normalize(radToDeg(result2.yaw)),
    roll: normalize(radToDeg(result2.roll))
};

console.log('After round-trip:');
console.log(`  Pitch: ${result2Deg.pitch.toFixed(2)}`);
console.log(`  Yaw: ${result2Deg.yaw.toFixed(2)}`);
console.log(`  Roll: ${result2Deg.roll.toFixed(2)}`);
