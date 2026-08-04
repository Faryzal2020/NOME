// test-multi-selection-rotation.js - Unit tests for Multi-Selection Group Rotation editing
const assert = require('assert');
const THREE = require('three');

console.log("=== RUNNING MULTI-SELECTION GROUP ROTATION TESTS ===");

function radToDeg(rad) { return rad * 180.0 / Math.PI; }
function degToRad(deg) { return deg * Math.PI / 180.0; }

function normalizeAngle(deg) {
    while (deg < 0) deg += 360;
    while (deg >= 360) deg -= 360;
    return deg;
}

function quaternionToEuler(q) {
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

function eulerToQuaternion(pitchDeg, yawDeg, rollDeg) {
    const x = degToRad(pitchDeg) / 2;
    const y = degToRad(yawDeg) / 2;
    const z = degToRad(rollDeg) / 2;

    const cx = Math.cos(x);
    const sx = Math.sin(x);
    const cy = Math.cos(y);
    const sy = Math.sin(y);
    const cz = Math.cos(z);
    const sz = Math.sin(z);

    return {
        x: cy * sx * cz + sy * cx * sz,
        y: sy * cx * cz - cy * sx * sz,
        z: cy * cx * sz - sy * sx * cz,
        w: cy * cx * cz + sy * sx * sz
    };
}

function getShortestAngleDelta(targetDeg, currentDeg) {
    let delta = targetDeg - currentDeg;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    return delta;
}

// Test 1: Baseline 0° Group Rotation Delta
console.log("\nTest 1: Group Rotation starting from neutral 0° baseline");
const sceneryObjects = [
    { UniqueName: 'Obj1', globalPosition: { x: 10, y: 0, z: 0 }, rotation: eulerToQuaternion(0, 0, 0) },
    { UniqueName: 'Obj2', globalPosition: { x: -10, y: 0, z: 0 }, rotation: eulerToQuaternion(0, 45, 0) }
];

// Group center = (0, 0, 0)
// User inputs Yaw = 30° (deltaFrom0 = +30°)
const deltaYaw = getShortestAngleDelta(30, 0); // 30 - 0 = +30°
assert.strictEqual(deltaYaw, 30, "Delta from neutral 0° baseline is +30°");

const deltaQuatUnity = eulerToQuaternion(0, deltaYaw, 0);
const Q_pivot = new THREE.Quaternion(
    deltaQuatUnity.x,
    -deltaQuatUnity.y,
    -deltaQuatUnity.z,
    deltaQuatUnity.w
);

const pivotCenter = new THREE.Vector3(0, 0, 0);

sceneryObjects.forEach(obj => {
    const meshPos = new THREE.Vector3(-obj.globalPosition.x, obj.globalPosition.y, obj.globalPosition.z);
    const currentThreeQuat = new THREE.Quaternion(obj.rotation.x, -obj.rotation.y, -obj.rotation.z, obj.rotation.w);

    const relPos = meshPos.clone().sub(pivotCenter);
    const newRelPos = relPos.applyQuaternion(Q_pivot);
    const newMeshPos = pivotCenter.clone().add(newRelPos);

    const newThreeQuat = Q_pivot.clone().multiply(currentThreeQuat);

    obj.globalPosition.x = -newMeshPos.x;
    obj.globalPosition.y = newMeshPos.y;
    obj.globalPosition.z = newMeshPos.z;

    obj.rotation = {
        x: newThreeQuat.x,
        y: -newThreeQuat.y,
        z: -newThreeQuat.z,
        w: newThreeQuat.w
    };
});

const euler1 = quaternionToEuler(sceneryObjects[0].rotation);
const euler2 = quaternionToEuler(sceneryObjects[1].rotation);

console.log(`Obj1 updated Yaw: ${euler1.yaw.toFixed(2)}° (was 0°)`);
console.log(`Obj2 updated Yaw: ${euler2.yaw.toFixed(2)}° (was 45°)`);

assert.strictEqual(Math.round(euler1.yaw), 30, "Obj1 rotated from 0° to 30°");
assert.strictEqual(Math.round(euler2.yaw), 75, "Obj2 rotated from 45° to 75° (+30° relative)");

console.log("✅ Test 1 Passed: Group rotation pivots relative to group center starting at 0° baseline!");

console.log("\n🎉 ALL MULTI-SELECTION GROUP ROTATION TESTS PASSED!");
