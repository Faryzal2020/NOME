// Reverse test: Convert Unity's expected Euler to Quaternion and compare

function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

function eulerToQuaternionUnity(xDeg, yDeg, zDeg) {
    // Unity uses ZXY intrinsic order
    // Convert to radians
    const x = degToRad(xDeg);
    const y = degToRad(yDeg);
    const z = degToRad(zDeg);

    const c1 = Math.cos(y / 2);
    const c2 = Math.cos(x / 2);
    const c3 = Math.cos(z / 2);
    const s1 = Math.sin(y / 2);
    const s2 = Math.sin(x / 2);
    const s3 = Math.sin(z / 2);

    return {
        w: c1 * c2 * c3 + s1 * s2 * s3,
        x: c1 * s2 * c3 - s1 * c2 * s3,
        y: s1 * c2 * c3 + c1 * s2 * s3,
        z: c1 * c2 * s3 - s1 * s2 * c3
    };
}

console.log('=== ORIGINAL QUATERNION FROM FILE ===');
const original = {
    x: 0.6920373439788818,
    y: -0.6920373439788818,
    z: -0.14520449936389923,
    w: 0.14520449936389923
};
console.log(original);
console.log('');

console.log('=== TEST 1: Unity Expected (0, 203.7, 270) ===');
const q1 = eulerToQuaternionUnity(0, 203.7, 270);
console.log('Quaternion:', q1);
console.log('Match:',
    Math.abs(q1.x - original.x) < 0.01 &&
    Math.abs(q1.y - original.y) < 0.01 &&
    Math.abs(q1.z - original.z) < 0.01 &&
    Math.abs(q1.w - original.w) < 0.01
);
console.log('');

console.log('=== TEST 2: Try (0, 90, 270) ===');
const q2 = eulerToQuaternionUnity(0, 90, 270);
console.log('Quaternion:', q2);
console.log('Match:',
    Math.abs(q2.x - original.x) < 0.01 &&
    Math.abs(q2.y - original.y) < 0.01 &&
    Math.abs(q2.z - original.z) < 0.01 &&
    Math.abs(q2.w - original.w) < 0.01
);
console.log('');

console.log('=== TEST 3: Try different orders and combinations ===');

// Maybe it's using negative values
const q3 = eulerToQuaternionUnity(0, -156.3, 270);
console.log('(0, -156.3, 270):', q3);

const q4 = eulerToQuaternionUnity(0, 270, 203.7);
console.log('(0, 270, 203.7):', q4);

// Try YZX order instead
function eulerToQuaternionYZX(xDeg, yDeg, zDeg) {
    const x = degToRad(xDeg);
    const y = degToRad(yDeg);
    const z = degToRad(zDeg);

    const c1 = Math.cos(z / 2);
    const c2 = Math.cos(y / 2);
    const c3 = Math.cos(x / 2);
    const s1 = Math.sin(z / 2);
    const s2 = Math.sin(y / 2);
    const s3 = Math.sin(x / 2);

    return {
        w: c1 * c2 * c3 - s1 * s2 * s3,
        x: c1 * c2 * s3 + s1 * s2 * c3,
        y: s1 * c2 * c3 + c1 * s2 * s3,
        z: c1 * s2 * c3 - s1 * c2 * s3
    };
}

console.log('');
console.log('=== TEST 4: YZX order (0, 203.7, 270) ===');
const q5 = eulerToQuaternionYZX(0, 203.7, 270);
console.log('Quaternion:', q5);
console.log('Match:',
    Math.abs(q5.x - original.x) < 0.01 &&
    Math.abs(q5.y - original.y) < 0.01 &&
    Math.abs(q5.z - original.z) < 0.01 &&
    Math.abs(q5.w - original.w) < 0.01
);
