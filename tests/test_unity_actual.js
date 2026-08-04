// Let's try to figure out Unity's actual convention by testing all permutations

const original = {
    x: 0.6920373439788818,
    y: -0.6920373439788818,
    z: -0.14520449936389923,
    w: 0.14520449936389923
};

function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

// Try ZXY with different sign conventions
function eulerToQuaternionZXY(x, y, z) {
    const xRad = degToRad(x);
    const yRad = degToRad(y);
    const zRad = degToRad(z);

    const c1 = Math.cos(yRad / 2);
    const c2 = Math.cos(xRad / 2);
    const c3 = Math.cos(zRad / 2);
    const s1 = Math.sin(yRad / 2);
    const s2 = Math.sin(xRad / 2);
    const s3 = Math.sin(zRad / 2);

    return {
        w: c1 * c2 * c3 + s1 * s2 * s3,
        x: c1 * s2 * c3 - s1 * c2 * s3,
        y: s1 * c2 * c3 + c1 * s2 * s3,
        z: c1 * c2 * s3 - s1 * s2 * c3
    };
}

// Nuclear Option might use left-handed coordinate system
// Let's try inverting various components

console.log('Testing permutations to find the right convention...\n');

// The quaternion we got: (0.692, -0.692, -0.145, 0.145)
// Note the pattern: x and y have same magnitude but opposite signs
// z and w have same magnitude but opposite signs

// Let's check the exact value from TEST 1
const test1 = {
    w: 0.1452045166828831,
    x: -0.6920373171548557,
    y: -0.6920373171548556,
    z: -0.14520451668288312
};

console.log('Original:', original);
console.log('TEST1   :', test1);
console.log('');

// If we negate x and invert w and z...
console.log('If we negate X from original:', {
    x: -original.x,
    y: original.y,
    z: original.z,
    w: original.w
});

// Wait, let me check if the issue is that the game stores it differently
// Maybe it uses (X,Y,Z,W) order but interprets them as (W,X,Y,Z)?

console.log('\n=== Trying component swaps ===');
console.log('Swap W,X,Y,Z to X,Y,Z,W:', {
    w: original.x,  // 0.692
    x: original.y,  // -0.692
    y: original.z,  // -0.145
    z: original.w   // 0.145
});

const swapped = eulerToQuaternionZXY(0, 203.7, 270);
console.log('Expected from (0, 203.7, 270):', swapped);

// Theory: Maybe the viewer is using the components in wrong positions?
// Let me extract  euler from our quaternion using Unity's actual formula

console.log('\n=== Actual Unity Quaternion to Euler (from docs) ===');

function unityQuatToEuler(q) {
    // From Unity documentation
    // Order: ZXY (Yaw, Pitch, Roll)

    const sqw = q.w * q.w;
    const sqx = q.x * q.x;
    const sqy = q.y * q.y;
    const sqz = q.z * q.z;
    const unit = sqx + sqy + sqz + sqw;
    const test = q.x * q.w - q.y * q.z;

    let x, y, z;

    if (test > 0.4999 * unit) {
        // Singularity at north pole
        y = 2 * Math.atan2(q.y, q.w);
        x = Math.PI / 2;
        z = 0;
    } else if (test < -0.4999 * unit) {
        // Singularity at south pole
        y = -2 * Math.atan2(q.y, q.w);
        x = -Math.PI / 2;
        z = 0;
    } else {
        y = Math.atan2(2 * q.w * q.y + 2 * q.z * q.x, 1 - 2 * (sqx + sqy));
        x = Math.asin(2 * (q.w * q.x - q.y * q.z));
        z = Math.atan2(2 * q.w * q.z + 2 * q.x * q.y, 1 - 2 * (sqz + sqx));
    }

    return {
        x: radToDeg(x),
        y: radToDeg(y),
        z: radToDeg(z)
    };
}

const result = unityQuatToEuler(original);
console.log('Unity Euler from original quaternion:');
console.log(`X (Pitch): ${result.x.toFixed(2)}`);
console.log(`Y (Yaw): ${result.y.toFixed(2)}`);
console.log(`Z (Roll): ${result.z.toFixed(2)}`);

// Normalize to 0-360
function normalize(deg) {
    while (deg < 0) deg += 360;
    while (deg >= 360) deg -= 360;
    return deg;
}

console.log('\nNormalized to 0-360:');
console.log(`X (Pitch): ${normalize(result.x).toFixed(2)}`);
console.log(`Y (Yaw): ${normalize(result.y).toFixed(2)}`);
console.log(`Z (Roll): ${normalize(result.z).toFixed(2)}`);
