// Test quaternion to Euler conversion for Platform_flat_12
// Expected Unity values: (0, 203.7, 270) - which is (X=pitch, Y=yaw, Z=roll) in Unity inspector

const q = {
    x: 0.6920373439788818,
    y: -0.6920373439788818,
    z: -0.14520449936389923,
    w: 0.14520449936389923
};

console.log('Quaternion:', q);
console.log('');

// Current conversion method (from the viewer)
function quaternionToEulerCurrent(q) {
    const sinr_cosp = 2.0 * (q.w * q.x + q.y * q.z);
    const cosr_cosp = 1.0 - 2.0 * (q.x * q.x + q.y * q.y);
    const roll = Math.atan2(sinr_cosp, cosr_cosp);

    const sinp = 2.0 * (q.w * q.y - q.z * q.x);
    let pitch;
    if (Math.abs(sinp) >= 1) {
        pitch = (Math.PI / 2) * Math.sign(sinp);
    } else {
        pitch = Math.asin(sinp);
    }

    const siny_cosp = 2.0 * (q.w * q.z + q.x * q.y);
    const cosy_cosp = 1.0 - 2.0 * (q.y * q.y + q.z * q.z);
    const yaw = Math.atan2(siny_cosp, cosy_cosp);

    return { roll, pitch, yaw };
}

// Unity-style conversion (ZXY intrinsic order)
function quaternionToEulerUnity(q) {
    // Unity uses ZXY intrinsic rotation order
    // This converts to X, Y, Z Euler angles as Unity displays them

    const test = q.w * q.y - q.z * q.x;

    // Avoid gimbal lock
    if (test > 0.499) { // singularity at north pole
        const y = 2 * Math.atan2(q.x, q.w);
        const z = Math.PI / 2;
        const x = 0;
        return { x, y, z };
    }
    if (test < -0.499) { // singularity at south pole
        const y = -2 * Math.atan2(q.x, q.w);
        const z = -Math.PI / 2;
        const x = 0;
        return { x, y, z };
    }

    const sqx = q.x * q.x;
    const sqy = q.y * q.y;
    const sqz = q.z * q.z;

    const x = Math.asin(2 * test); // pitch
    const y = Math.atan2(2 * q.x * q.w + 2 * q.y * q.z, 1 - 2 * sqx - 2 * sqz); // yaw
    const z = Math.atan2(2 * q.x * q.y + 2 * q.z * q.w, 1 - 2 * sqy - 2 * sqz); // roll

    return { x, y, z };
}

function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

function normalizeAngle(deg) {
    let normalized = deg % 360;
    if (normalized < 0) normalized += 360;
    return normalized;
}

console.log('=== CURRENT METHOD ===');
const currentResult = quaternionToEulerCurrent(q);
console.log('Roll (radians):', currentResult.roll);
console.log('Pitch (radians):', currentResult.pitch);
console.log('Yaw (radians):', currentResult.yaw);
console.log('');
console.log('Roll (degrees):', radToDeg(currentResult.roll).toFixed(2));
console.log('Pitch (degrees):', radToDeg(currentResult.pitch).toFixed(2));
console.log('Yaw (degrees):', radToDeg(currentResult.yaw).toFixed(2));
console.log('');
console.log('Normalized (0-360):');
console.log('Roll:', normalizeAngle(radToDeg(currentResult.roll)).toFixed(2));
console.log('Pitch:', normalizeAngle(radToDeg(currentResult.pitch)).toFixed(2));
console.log('Yaw:', normalizeAngle(radToDeg(currentResult.yaw)).toFixed(2));
console.log('');

console.log('=== UNITY METHOD (ZXY) ===');
const unityResult = quaternionToEulerUnity(q);
console.log('X/Pitch (radians):', unityResult.x);
console.log('Y/Yaw (radians):', unityResult.y);
console.log('Z/Roll (radians):', unityResult.z);
console.log('');
console.log('X/Pitch (degrees):', radToDeg(unityResult.x).toFixed(2));
console.log('Y/Yaw (degrees):', radToDeg(unityResult.y).toFixed(2));
console.log('Z/Roll (degrees):', radToDeg(unityResult.z).toFixed(2));
console.log('');
console.log('Normalized (0-360):');
console.log('X/Pitch:', normalizeAngle(radToDeg(unityResult.x)).toFixed(2));
console.log('Y/Yaw:', normalizeAngle(radToDeg(unityResult.y)).toFixed(2));
console.log('Z/Roll:', normalizeAngle(radToDeg(unityResult.z)).toFixed(2));
console.log('');

console.log('=== EXPECTED (Unity Inspector) ===');
console.log('X (Pitch): 0');
console.log('Y (Yaw): 203.7');
console.log('Z (Roll): 270');
