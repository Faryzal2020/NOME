// test-edge-verification.js - Comprehensive edge connection verification test

const {
    connectPlatformToEdge,
    eulerToQuaternion,
    quaternionToEuler,
    rotateVectorByQuaternion
} = require('../src/geometry-utils.js');

console.log('==========================================================');
console.log('COMPREHENSIVE EDGE CONNECTION VERIFICATION TEST');
console.log('==========================================================\n');

/**
 * Calculate the world position of a platform's edge
 * @param {Object} platform - Platform object
 * @param {string} edge - Edge identifier: '+z', '-z', '+x', '-x'
 * @returns {Object} World position {x, y, z}
 */
function calculateEdgePosition(platform, edge) {
    const PLATFORM_WIDTH = 50;  // X dimension
    const PLATFORM_DEPTH = 50;  // Z dimension

    // Edge offset in local space
    let localEdgeOffset = { x: 0, y: 0, z: 0 };

    switch (edge) {
        case '+z':
            localEdgeOffset.z = PLATFORM_DEPTH / 2;  // +25m (front edge)
            break;
        case '-z':
            localEdgeOffset.z = -PLATFORM_DEPTH / 2;  // -25m (back edge)
            break;
        case '+x':
            localEdgeOffset.x = PLATFORM_WIDTH / 2;  // +25m (right edge)
            break;
        case '-x':
            localEdgeOffset.x = -PLATFORM_WIDTH / 2;  // -25m (left edge)
            break;
    }

    // Rotate to world space
    const worldEdgeOffset = rotateVectorByQuaternion(localEdgeOffset, platform.rotation);

    // Add to platform center position
    return {
        x: platform.globalPosition.x + worldEdgeOffset.x,
        y: platform.globalPosition.y + worldEdgeOffset.y,
        z: platform.globalPosition.z + worldEdgeOffset.z
    };
}

/**
 * Calculate distance between two positions
 */
function distance(pos1, pos2) {
    const dx = pos2.x - pos1.x;
    const dy = pos2.y - pos1.y;
    const dz = pos2.z - pos1.z;
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

/**
 * Test a single edge connection
 */
function testEdgeConnection(testName, platformA, edgeDirection, angleOffset) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`TEST: ${testName}`);
    console.log(`${'='.repeat(60)}`);

    const eulerA = quaternionToEuler(platformA.rotation);
    console.log(`\nPlatform A:`);
    console.log(`  Position: (${platformA.globalPosition.x.toFixed(2)}, ${platformA.globalPosition.y.toFixed(2)}, ${platformA.globalPosition.z.toFixed(2)})`);
    console.log(`  Euler: pitch=${eulerA.pitch.toFixed(2)}°, yaw=${eulerA.yaw.toFixed(2)}°, roll=${eulerA.roll.toFixed(2)}°`);
    console.log(`  Connection: ${edgeDirection} edge with angleOffset=${angleOffset}°`);

    // Determine which edges connect
    let platformAEdge, platformBEdge;
    switch (edgeDirection) {
        case '+z':
            platformAEdge = '+z';
            platformBEdge = '-z';
            break;
        case '-z':
            platformAEdge = '-z';
            platformBEdge = '+z';
            break;
        case '+x':
            platformAEdge = '+x';
            platformBEdge = '-x';
            break;
        case '-x':
            platformAEdge = '-x';
            platformBEdge = '+x';
            break;
    }

    console.log(`\nEdge Pairing:`);
    console.log(`  Platform A's ${platformAEdge} edge → Platform B's ${platformBEdge} edge`);

    // Create Platform B
    const platformB = connectPlatformToEdge(platformA, {
        edgeDirection: edgeDirection,
        angleOffset: angleOffset
    });

    if (!platformB) {
        console.error('✗ Failed to create Platform B');
        return false;
    }

    const eulerB = platformB.euler;
    console.log(`\nPlatform B:`);
    console.log(`  Position: (${platformB.globalPosition.x.toFixed(2)}, ${platformB.globalPosition.y.toFixed(2)}, ${platformB.globalPosition.z.toFixed(2)})`);
    console.log(`  Euler: pitch=${eulerB.pitch.toFixed(2)}°, yaw=${eulerB.yaw.toFixed(2)}°, roll=${eulerB.roll.toFixed(2)}°`);

    // Calculate actual edge positions in world space
    const edgePosA = calculateEdgePosition(platformA, platformAEdge);
    const edgePosB = calculateEdgePosition(platformB, platformBEdge);

    console.log(`\n--- EDGE POSITION VERIFICATION ---`);
    console.log(`Platform A ${platformAEdge} edge (world): (${edgePosA.x.toFixed(4)}, ${edgePosA.y.toFixed(4)}, ${edgePosA.z.toFixed(4)})`);
    console.log(`Platform B ${platformBEdge} edge (world): (${edgePosB.x.toFixed(4)}, ${edgePosB.y.toFixed(4)}, ${edgePosB.z.toFixed(4)})`);

    const edgeDistance = distance(edgePosA, edgePosB);
    console.log(`Distance between edges: ${edgeDistance.toFixed(6)}m`);

    const edgesTouching = edgeDistance < 0.01; // 1cm tolerance
    console.log(`Edges touching? ${edgesTouching ? '✅ YES' : '❌ NO'}`);

    // Verify angle application
    console.log(`\n--- ANGLE VERIFICATION ---`);
    const isZAxis = edgeDirection === '+z' || edgeDirection === '-z';

    if (isZAxis) {
        // Z-axis connection should affect pitch
        const expectedPitch = (eulerA.pitch + angleOffset) % 360;
        const actualPitch = eulerB.pitch;
        const pitchMatch = Math.abs(expectedPitch - actualPitch) < 0.01;

        console.log(`Expected pitch: ${expectedPitch.toFixed(2)}° (Platform A: ${eulerA.pitch.toFixed(2)}° + offset: ${angleOffset}°)`);
        console.log(`Actual pitch: ${actualPitch.toFixed(2)}°`);
        console.log(`Pitch correct? ${pitchMatch ? '✅ YES' : '❌ NO'}`);

        // Roll should stay the same
        const rollMatch = Math.abs(eulerA.roll - eulerB.roll) < 0.01;
        console.log(`Roll unchanged? ${rollMatch ? '✅ YES' : '❌ NO'} (A: ${eulerA.roll.toFixed(2)}°, B: ${eulerB.roll.toFixed(2)}°)`);

        console.log(`\n--- TEST RESULT ---`);
        const passed = edgesTouching && pitchMatch && rollMatch;
        console.log(passed ? '✅ PASSED' : '❌ FAILED');
        return passed;

    } else {
        // X-axis connection should affect roll
        const expectedRoll = (eulerA.roll + angleOffset) % 360;
        const actualRoll = eulerB.roll;
        const rollMatch = Math.abs(expectedRoll - actualRoll) < 0.01;

        console.log(`Expected roll: ${expectedRoll.toFixed(2)}° (Platform A: ${eulerA.roll.toFixed(2)}° + offset: ${angleOffset}°)`);
        console.log(`Actual roll: ${actualRoll.toFixed(2)}°`);
        console.log(`Roll correct? ${rollMatch ? '✅ YES' : '❌ NO'}`);

        // Pitch should stay the same
        const pitchMatch = Math.abs(eulerA.pitch - eulerB.pitch) < 0.01;
        console.log(`Pitch unchanged? ${pitchMatch ? '✅ YES' : '❌ NO'} (A: ${eulerA.pitch.toFixed(2)}°, B: ${eulerB.pitch.toFixed(2)}°)`);

        console.log(`\n--- TEST RESULT ---`);
        const passed = edgesTouching && rollMatch && pitchMatch;
        console.log(passed ? '✅ PASSED' : '❌ FAILED');
        return passed;
    }
}

// =============================================================================
// TEST SUITE
// =============================================================================

const testResults = [];

// Test 1: Simple case - no initial rotation, +Z direction, 5° pitch offset
console.log('\n\n');
const platform1 = {
    UniqueName: 'Test1_Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(0, 0, 0),  // No rotation
    indestructible: true
};
testResults.push({
    name: 'Simple +Z, 5° pitch',
    passed: testEdgeConnection('Simple +Z Connection (5° pitch)', platform1, '+z', 5)
});

// Test 2: Platform with initial pitch, +Z direction, 10° pitch offset
console.log('\n\n');
const platform2 = {
    UniqueName: 'Test2_Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(15, 0, 0),  // 15° initial pitch
    indestructible: true
};
testResults.push({
    name: '+Z with initial 15° pitch, add 10°',
    passed: testEdgeConnection('+Z Connection (15° → 25° pitch)', platform2, '+z', 10)
});

// Test 3: Platform with rotation, +X direction, 20° roll offset
console.log('\n\n');
const platform3 = {
    UniqueName: 'Test3_Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(10, 45, 5),  // pitch=10°, yaw=45°, roll=5°
    indestructible: true
};
testResults.push({
    name: '+X with complex rotation, add 20° roll',
    passed: testEdgeConnection('+X Connection (5° → 25° roll)', platform3, '+x', 20)
});

// Test 4: -Z direction with yaw
console.log('\n\n');
const platform4 = {
    UniqueName: 'Test4_Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(0, 90, 0),  // 90° yaw (facing east)
    indestructible: true
};
testResults.push({
    name: '-Z with 90° yaw, add 15° pitch',
    passed: testEdgeConnection('-Z Connection (90° yaw, 15° pitch)', platform4, '-z', 15)
});

// Test 5: -X direction
console.log('\n\n');
const platform5 = {
    UniqueName: 'Test5_Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 100, y: 50, z: 200 },
    rotation: eulerToQuaternion(5, 180, 10),  // pitch=5°, yaw=180°, roll=10°
    indestructible: true
};
testResults.push({
    name: '-X with complex rotation, add 25° roll',
    passed: testEdgeConnection('-X Connection (10° → 35° roll)', platform5, '-x', 25)
});

// Test 6: High pitch angle
console.log('\n\n');
const platform6 = {
    UniqueName: 'Test6_Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(30, 0, 0),  // 30° initial pitch
    indestructible: true
};
testResults.push({
    name: '+Z with high pitch (30° → 60°)',
    passed: testEdgeConnection('+Z Connection (30° → 60° pitch)', platform6, '+z', 30)
});

// Test 7: Negative angle offset
console.log('\n\n');
const platform7 = {
    UniqueName: 'Test7_Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(20, 0, 0),  // 20° initial pitch
    indestructible: true
};
testResults.push({
    name: '+Z with negative offset (20° → 10°)',
    passed: testEdgeConnection('+Z Connection (20° → 10° pitch, downward)', platform7, '+z', -10)
});

// Test 8: Roll with negative offset
console.log('\n\n');
const platform8 = {
    UniqueName: 'Test8_Platform_A',
    type: 'Platform_flat',
    globalPosition: { x: 0, y: 100, z: 0 },
    rotation: eulerToQuaternion(0, 0, 15),  // 15° initial roll
    indestructible: true
};
testResults.push({
    name: '+X with negative offset (15° → 5°)',
    passed: testEdgeConnection('+X Connection (15° → 5° roll)', platform8, '+x', -10)
});

// =============================================================================
// SUMMARY
// =============================================================================

console.log('\n\n');
console.log('==========================================================');
console.log('TEST SUMMARY');
console.log('==========================================================\n');

let passCount = 0;
let failCount = 0;

testResults.forEach((result, index) => {
    const status = result.passed ? '✅ PASS' : '❌ FAIL';
    console.log(`${index + 1}. ${status} - ${result.name}`);
    if (result.passed) passCount++;
    else failCount++;
});

console.log('\n' + '='.repeat(60));
console.log(`Total: ${testResults.length} tests`);
console.log(`Passed: ${passCount} ✅`);
console.log(`Failed: ${failCount} ${failCount > 0 ? '❌' : ''}`);
console.log('='.repeat(60));

if (failCount === 0) {
    console.log('\n🎉 ALL TESTS PASSED! Edge connections are working perfectly! 🎉\n');
} else {
    console.log(`\n⚠️  ${failCount} test(s) failed. Please review the output above.\n`);
}
