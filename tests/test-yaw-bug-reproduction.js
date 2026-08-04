// test-yaw-bug-reproduction.js
// Reproduction and Verification Test for Yaw Angle Round-Trip in Scenery Viewer

const { eulerToQuaternion } = require('../src/geometry-utils.js');

// 1. Helper functions
function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

function normalizeAngle(deg) {
    while (deg < 0) deg += 360;
    while (deg >= 360) deg -= 360;
    return deg;
}

// 2. BUGGY quaternionToEuler (from viewer-logic.js before fix)
function buggyQuaternionToEuler(q) {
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
        roll: z,   // Bug: returns radians!
        pitch: x,
        yaw: y
    };
}

// 3. FIXED quaternionToEuler (matches geometry-utils.js)
function fixedQuaternionToEuler(q) {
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
        pitch: normalizeAngle(radToDeg(x)),
        yaw: normalizeAngle(radToDeg(y)),
        roll: normalizeAngle(radToDeg(z))
    };
}

// 4. Simulate UI showProperties + saveChanges cycle
function simulateUiCycle(initialQuat, quatToEulerFn, iterations = 3) {
    let currentQuat = { ...initialQuat };
    const history = [];

    for (let i = 0; i < iterations; i++) {
        // Step A: showProperties - convert quat to euler and format for input box
        const euler = quatToEulerFn(currentQuat);
        const pitchInput = euler.pitch.toFixed(2);
        const yawInput = euler.yaw.toFixed(2);
        const rollInput = euler.roll.toFixed(2);

        // Step B: saveChanges - read input values and convert back to quat
        const parsedPitch = parseFloat(pitchInput);
        const parsedYaw = parseFloat(yawInput);
        const parsedRoll = parseFloat(rollInput);

        currentQuat = eulerToQuaternion(parsedPitch, parsedYaw, parsedRoll);

        history.push({
            iteration: i + 1,
            uiYawInput: yawInput,
            quatY: currentQuat.y.toFixed(4),
            quatW: currentQuat.w.toFixed(4)
        });
    }

    return { finalQuat: currentQuat, history };
}

console.log('=== YAW BUG REPRODUCTION & VERIFICATION TEST ===\n');

// Initial Quaternion for Yaw = 90 degrees
const initialQuat90 = eulerToQuaternion(0, 90, 0);
console.log(`Initial Quaternion (Yaw 90°): x:${initialQuat90.x.toFixed(4)} y:${initialQuat90.y.toFixed(4)} z:${initialQuat90.z.toFixed(4)} w:${initialQuat90.w.toFixed(4)}\n`);

console.log('--- TEST 1: Buggy Logic (Before Fix) ---');
const buggyResult = simulateUiCycle(initialQuat90, buggyQuaternionToEuler, 3);
buggyResult.history.forEach(h => {
    console.log(`Iter ${h.iteration}: UI Yaw Input = ${h.uiYawInput}° -> Saved Quat (y:${h.quatY}, w:${h.quatW})`);
});

const buggyFailed = buggyResult.history[1].uiYawInput !== buggyResult.history[0].uiYawInput;
if (buggyFailed) {
    console.log(`❌ Bug Reproduced! Yaw shifted from ${buggyResult.history[0].uiYawInput}° to ${buggyResult.history[1].uiYawInput}° after saving.\n`);
} else {
    console.log(`⚠️ Bug not reproduced!\n`);
}

console.log('--- TEST 2: Fixed Logic (After Fix) ---');
const fixedResult = simulateUiCycle(initialQuat90, fixedQuaternionToEuler, 3);
fixedResult.history.forEach(h => {
    console.log(`Iter ${h.iteration}: UI Yaw Input = ${h.uiYawInput}° -> Saved Quat (y:${h.quatY}, w:${h.quatW})`);
});

const fixedPassed = (fixedResult.history[0].uiYawInput === "90.00") && 
                    (fixedResult.history[1].uiYawInput === "90.00") && 
                    (fixedResult.history[2].uiYawInput === "90.00");

if (fixedPassed) {
    console.log(`✅ Fix Verified! Yaw remained stable at 90.00° across all iterations.\n`);
} else {
    console.log(`❌ Fix Failed!\n`);
}

// Test multiple initial angles with fixed logic
console.log('--- TEST 3: Multi-Angle Stability Test ---');
const testAngles = [0, 45, 90, 135, 180, 270, 315, 1.57];
let allPassed = true;

testAngles.forEach(targetYaw => {
    const q = eulerToQuaternion(0, targetYaw, 0);
    const res = simulateUiCycle(q, fixedQuaternionToEuler, 3);
    const initialInput = res.history[0].uiYawInput;
    const finalInput = res.history[2].uiYawInput;
    const match = initialInput === finalInput;

    if (!match) allPassed = false;
    console.log(`Angle ${targetYaw}°: Iter 1=${initialInput}°, Iter 3=${finalInput}° -> ${match ? '✅ PASS' : '❌ FAIL'}`);
});

if (allPassed && fixedPassed && buggyFailed) {
    console.log('\n🎉 ALL TESTS PASSED SUCCESSFULLY!');
    process.exit(0);
} else {
    console.log('\n❌ SOME TESTS FAILED!');
    process.exit(1);
}
