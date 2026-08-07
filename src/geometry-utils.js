// geometry-utils.js - Geometry and spatial analysis utilities

/**
 * Calculates distance and direction between two objects
 * @param {Object} objectA - First object with globalPosition {x, y, z} and rotation {x, y, z, w}
 * @param {Object} objectB - Second object with globalPosition {x, y, z} and rotation {x, y, z, w}
 * @returns {Object} {distance: number, directionRelative: {yaw: number, pitch: number}}
 */
function calculateDistanceAndDirection(objectA, objectB) {
    console.log('[calculateDistanceAndDirection] Starting calculation');
    console.log('[calculateDistanceAndDirection] Object A:', objectA.UniqueName || 'Unnamed');
    console.log('[calculateDistanceAndDirection] Object B:', objectB.UniqueName || 'Unnamed');

    if (!objectA.globalPosition || !objectB.globalPosition) {
        console.error('[calculateDistanceAndDirection] Missing globalPosition on one or both objects');
        return null;
    }

    const posA = objectA.globalPosition;
    const posB = objectB.globalPosition;

    console.log(`[calculateDistanceAndDirection] Position A: (${posA.x}, ${posA.y}, ${posA.z})`);
    console.log(`[calculateDistanceAndDirection] Position B: (${posB.x}, ${posB.y}, ${posB.z})`);

    // Calculate distance (3D Euclidean distance)
    const dx = posB.x - posA.x;
    const dy = posB.y - posA.y;
    const dz = posB.z - posA.z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);

    console.log(`[calculateDistanceAndDirection] Delta: (${dx}, ${dy}, ${dz})`);
    console.log(`[calculateDistanceAndDirection] Distance: ${distance.toFixed(2)}m`);

    // Calculate direction from A to B in world space
    const worldYaw = Math.atan2(dx, dz) * (180 / Math.PI); // Unity: Z is forward, X is right
    const horizontalDistance = Math.sqrt(dx * dx + dz * dz);
    const worldPitch = Math.atan2(dy, horizontalDistance) * (180 / Math.PI);

    console.log(`[calculateDistanceAndDirection] World direction - Yaw: ${worldYaw.toFixed(2)}°, Pitch: ${worldPitch.toFixed(2)}°`);

    // Convert object A's rotation from quaternion to Euler angles (yaw only for simplicity)
    if (!objectA.rotation) {
        console.error('[calculateDistanceAndDirection] Missing rotation on object A');
        return { distance, directionRelative: { yaw: worldYaw, pitch: worldPitch } };
    }

    const rotA = objectA.rotation;
    const objectAYaw = quaternionToYaw(rotA);

    console.log(`[calculateDistanceAndDirection] Object A yaw: ${objectAYaw.toFixed(2)}°`);

    // Calculate relative direction (subtract object A's yaw from world yaw)
    let relativeYaw = worldYaw - objectAYaw;

    // Normalize to [-180, 180]
    while (relativeYaw > 180) relativeYaw -= 360;
    while (relativeYaw < -180) relativeYaw += 360;

    console.log(`[calculateDistanceAndDirection] Relative direction - Yaw: ${relativeYaw.toFixed(2)}°, Pitch: ${worldPitch.toFixed(2)}°`);
    console.log(`[calculateDistanceAndDirection] ✓ Calculation complete`);

    return {
        distance: distance,
        directionRelative: {
            yaw: relativeYaw,    // degrees: 0 = straight ahead, 90 = right, -90 = left, 180/-180 = behind
            pitch: worldPitch    // degrees: positive = up, negative = down
        }
    };
}

/**
 * Helper function to extract yaw from quaternion (Unity ZXY intrinsic rotation)
 * @param {Object} quat - Quaternion {x, y, z, w}
 * @returns {number} Yaw angle in degrees
 */
function quaternionToYaw(quat) {
    // Unity uses ZXY intrinsic rotation order
    // For yaw extraction from quaternion:
    const sinYaw = 2 * (quat.w * quat.y + quat.x * quat.z);
    const cosYaw = 1 - 2 * (quat.y * quat.y + quat.x * quat.x);
    const yaw = Math.atan2(sinYaw, cosYaw) * (180 / Math.PI);

    return yaw;
}

/**
 * Checks if two Platform_flat objects are aligned and calculates edge-to-edge corrections
 * @param {Object} platformA - First platform object (type: "Platform_flat")
 * @param {Object} platformB - Second platform object (type: "Platform_flat")
 * @param {Object} options - Options: { tolerance: number } - alignment tolerance in degrees (default: 1.0)
 * @returns {Object|null} {
 *   aligned: boolean,
 *   alignedAxis: string ("x" | "z" | null),
 *   edgesTouching: boolean,
 *   correction: {axis: string, amount: number} | null
 * }
 */
function checkPlatformAlignment(platformA, platformB, options = {}) {
    console.log('[checkPlatformAlignment] Starting platform alignment check');
    console.log('[checkPlatformAlignment] Platform A:', platformA.UniqueName || 'Unnamed');
    console.log('[checkPlatformAlignment] Platform B:', platformB.UniqueName || 'Unnamed');

    // Validate platform types
    if (platformA.type !== 'Platform_flat' || platformB.type !== 'Platform_flat') {
        console.error('[checkPlatformAlignment] ✗ One or both objects are not Platform_flat type');
        console.error(`[checkPlatformAlignment]   Platform A type: ${platformA.type}`);
        console.error(`[checkPlatformAlignment]   Platform B type: ${platformB.type}`);
        return null;
    }

    console.log('[checkPlatformAlignment] ✓ Both objects are Platform_flat type');

    // Platform dimensions (from README_VIEWER.md)
    const PLATFORM_WIDTH = 50;  // X dimension
    const PLATFORM_DEPTH = 50;  // Z dimension
    const PLATFORM_HEIGHT = 2;  // Y dimension

    const tolerance = options.tolerance || 1.0; // degrees
    console.log(`[checkPlatformAlignment] Using tolerance: ${tolerance}°`);

    const posA = platformA.globalPosition;
    const posB = platformB.globalPosition;

    console.log(`[checkPlatformAlignment] Position A: (${posA.x}, ${posA.y}, ${posA.z})`);
    console.log(`[checkPlatformAlignment] Position B: (${posB.x}, ${posB.y}, ${posB.z})`);

    // Check rotations - platforms should have same rotation for axis alignment
    const yawA = quaternionToYaw(platformA.rotation);
    const yawB = quaternionToYaw(platformB.rotation);

    console.log(`[checkPlatformAlignment] Yaw A: ${yawA.toFixed(2)}°`);
    console.log(`[checkPlatformAlignment] Yaw B: ${yawB.toFixed(2)}°`);

    let yawDiff = Math.abs(yawA - yawB);
    if (yawDiff > 180) yawDiff = 360 - yawDiff;

    console.log(`[checkPlatformAlignment] Yaw difference: ${yawDiff.toFixed(2)}°`);

    // Check if rotations are aligned (within tolerance)
    if (yawDiff > tolerance && Math.abs(yawDiff - 90) > tolerance &&
        Math.abs(yawDiff - 180) > tolerance && Math.abs(yawDiff - 270) > tolerance) {
        console.log('[checkPlatformAlignment] ✗ Platforms are not rotationally aligned');
        console.log('[checkPlatformAlignment] Returning early - no axis alignment possible');
        return {
            aligned: false,
            alignedAxis: null,
            edgesTouching: false,
            correction: null
        };
    }

    console.log('[checkPlatformAlignment] ✓ Platforms are rotationally aligned (same orientation or 90/180/270° apart)');

    // Calculate deltas
    const dx = Math.abs(posB.x - posA.x);
    const dz = Math.abs(posB.z - posA.z);

    console.log(`[checkPlatformAlignment] Absolute deltas - dx: ${dx.toFixed(2)}m, dz: ${dz.toFixed(2)}m`);

    // Check X-axis alignment (platforms parallel along X-axis, same Z coordinate)
    const isXAligned = dz < tolerance; // Within tolerance meters on Z
    console.log(`[checkPlatformAlignment] Checking X-axis alignment: dz (${dz.toFixed(2)}m) < tolerance (${tolerance}m)? ${isXAligned}`);

    // Check Z-axis alignment (platforms parallel along Z-axis, same X coordinate)
    const isZAligned = dx < tolerance; // Within tolerance meters on X
    console.log(`[checkPlatformAlignment] Checking Z-axis alignment: dx (${dx.toFixed(2)}m) < tolerance (${tolerance}m)? ${isZAligned}`);

    let alignedAxis = null;
    let edgesTouching = false;
    let correction = null;

    if (!isXAligned && !isZAligned) {
        console.log('[checkPlatformAlignment] ✗ No axis alignment detected');
        console.log('[checkPlatformAlignment] Returning early - platforms are not aligned on any axis');
        return {
            aligned: false,
            alignedAxis: null,
            edgesTouching: false,
            correction: null
        };
    }

    // Determine which axis is aligned
    if (isXAligned) {
        alignedAxis = 'x';
        console.log('[checkPlatformAlignment] ✓ Platforms are X-axis aligned (parallel along X)');

        // For X-aligned platforms (same Z, different X), check X-axis edge distance
        const expectedXDistance = PLATFORM_WIDTH; // 50m (edge to edge when touching)
        const actualXDistance = dx;
        const xGap = actualXDistance - expectedXDistance;

        console.log(`[checkPlatformAlignment] X-aligned edge check:`);
        console.log(`[checkPlatformAlignment]   Expected X distance (edge-to-edge): ${expectedXDistance}m`);
        console.log(`[checkPlatformAlignment]   Actual X distance: ${actualXDistance.toFixed(2)}m`);
        console.log(`[checkPlatformAlignment]   Gap/Overlap: ${xGap.toFixed(2)}m (positive = gap, negative = overlap)`);

        // Check if edges are touching (within small tolerance, e.g., 0.1m)
        const edgeTolerance = 0.1;
        edgesTouching = Math.abs(xGap) < edgeTolerance;

        console.log(`[checkPlatformAlignment]   Edges touching? ${edgesTouching} (within ${edgeTolerance}m tolerance)`);

        if (!edgesTouching) {
            // Calculate correction needed for platform B
            const correctionAmount = -xGap; // Negative gap to close the distance
            correction = {
                axis: 'x',
                amount: correctionAmount
            };

            const signB = posB.x > posA.x ? -1 : 1; // Move toward A
            console.log(`[checkPlatformAlignment]   Correction needed: ${correctionAmount.toFixed(2)}m on X-axis`);
            console.log(`[checkPlatformAlignment]   Platform B should move: ${(signB * correctionAmount).toFixed(2)}m on X-axis`);
            console.log(`[checkPlatformAlignment]   New Position B X: ${(posB.x + signB * correctionAmount).toFixed(2)}m`);
        } else {
            console.log(`[checkPlatformAlignment]   ✓ Edges are touching - no correction needed`);
        }
    }

    if (isZAligned) {
        alignedAxis = 'z';
        console.log('[checkPlatformAlignment] ✓ Platforms are Z-axis aligned (parallel along Z)');

        // For Z-aligned platforms (same X, different Z), check Z-axis edge distance
        const expectedZDistance = PLATFORM_DEPTH; // 50m (edge to edge when touching)
        const actualZDistance = dz;
        const zGap = actualZDistance - expectedZDistance;

        console.log(`[checkPlatformAlignment] Z-aligned edge check:`);
        console.log(`[checkPlatformAlignment]   Expected Z distance (edge-to-edge): ${expectedZDistance}m`);
        console.log(`[checkPlatformAlignment]   Actual Z distance: ${actualZDistance.toFixed(2)}m`);
        console.log(`[checkPlatformAlignment]   Gap/Overlap: ${zGap.toFixed(2)}m (positive = gap, negative = overlap)`);

        // Check if edges are touching (within small tolerance)
        const edgeTolerance = 0.1;
        edgesTouching = Math.abs(zGap) < edgeTolerance;

        console.log(`[checkPlatformAlignment]   Edges touching? ${edgesTouching} (within ${edgeTolerance}m tolerance)`);

        if (!edgesTouching) {
            // Calculate correction needed for platform B
            const correctionAmount = -zGap; // Negative gap to close the distance
            correction = {
                axis: 'z',
                amount: correctionAmount
            };

            const signB = posB.z > posA.z ? -1 : 1; // Move toward A
            console.log(`[checkPlatformAlignment]   Correction needed: ${correctionAmount.toFixed(2)}m on Z-axis`);
            console.log(`[checkPlatformAlignment]   Platform B should move: ${(signB * correctionAmount).toFixed(2)}m on Z-axis`);
            console.log(`[checkPlatformAlignment]   New Position B Z: ${(posB.z + signB * correctionAmount).toFixed(2)}m`);
        } else {
            console.log(`[checkPlatformAlignment]   ✓ Edges are touching - no correction needed`);
        }
    }

    console.log('[checkPlatformAlignment] ✓ Analysis complete');

    return {
        aligned: true,
        alignedAxis: alignedAxis,
        edgesTouching: edgesTouching,
        correction: correction
    };
}

/**
 * Helper: Convert degrees to radians
 */
function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

/**
 * Helper: Convert radians to degrees
 */
function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

/**
 * Helper: Normalize angle to [0, 360) range
 */
function normalizeAngle(deg) {
    while (deg < 0) deg += 360;
    while (deg >= 360) deg -= 360;
    return deg;
}

/**
 * Convert Euler angles to Quaternion (Unity ZXY intrinsic rotation order)
 * @param {number} pitchDeg - X rotation in degrees
 * @param {number} yawDeg - Y rotation in degrees
 * @param {number} rollDeg - Z rotation in degrees
 * @returns {Object} Quaternion {x, y, z, w}
 */
function eulerToQuaternion(pitchDeg, yawDeg, rollDeg) {
    // Convert to radians and halve for quaternion calculation
    const x = degToRad(pitchDeg) / 2;
    const y = degToRad(yawDeg) / 2;
    const z = degToRad(rollDeg) / 2;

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

/**
 * Convert Quaternion to Euler angles (Unity ZXY intrinsic rotation order)
 * @param {Object} q - Quaternion {x, y, z, w}
 * @returns {Object} Euler angles {pitch, yaw, roll} in degrees
 */
function quaternionToEuler(q) {
    const sqw = q.w * q.w;
    const sqx = q.x * q.x;
    const sqy = q.y * q.y;
    const sqz = q.z * q.z;
    const unit = sqx + sqy + sqz + sqw;
    const test = q.x * q.w - q.y * q.z;

    let x, y, z;

    // Singularity at north pole
    if (test > 0.4999 * unit) {
        y = 2 * Math.atan2(q.y, q.w);
        x = Math.PI / 2;
        z = 0;
    }
    // Singularity at south pole
    else if (test < -0.4999 * unit) {
        y = -2 * Math.atan2(q.y, q.w);
        x = -Math.PI / 2;
        z = 0;
    }
    // Standard case
    else {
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

/**
 * Rotate a 3D vector by a quaternion
 * @param {Object} vec - Vector {x, y, z}
 * @param {Object} quat - Quaternion {x, y, z, w}
 * @returns {Object} Rotated vector {x, y, z}
 */
function rotateVectorByQuaternion(vec, quat) {
    // Formula: v' = q * v * q^(-1)
    // Optimized implementation
    const qx = quat.x, qy = quat.y, qz = quat.z, qw = quat.w;
    const vx = vec.x, vy = vec.y, vz = vec.z;

    // Calculate quat * vec
    const ix = qw * vx + qy * vz - qz * vy;
    const iy = qw * vy + qz * vx - qx * vz;
    const iz = qw * vz + qx * vy - qy * vx;
    const iw = -qx * vx - qy * vy - qz * vz;

    // Calculate result * conjugate of quat
    return {
        x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
        y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
        z: iz * qw + iw * -qz + ix * -qy - iy * -qx
    };
}

/**
 * Parse a UniqueName into its components (helper for geometry-utils)
 * @param {string} uniqueName - The object's UniqueName
 * @returns {Object} { groupName: string|null, baseName: string, number: number|null }
 * 
 * Examples:
 * "Platform_flat" -> { groupName: null, baseName: "Platform_flat", number: null }
 * "Platform_flat_15" -> { groupName: null, baseName: "Platform_flat", number: 15 }
 * "g-MyGroup_Platform_flat_15" -> { groupName: "MyGroup", baseName: "Platform_flat", number: 15 }
 */
function parseGroupName_geometryUtils(uniqueName) {
    if (!uniqueName) {
        return { groupName: null, baseName: '', number: null };
    }

    // Check if it has group prefix g-[groupname]_
    const groupMatch = uniqueName.match(/^g-([^_]+)_(.+)$/);

    if (groupMatch) {
        // Has group: g-GroupName_RestOfName
        const groupName = groupMatch[1];
        const restOfName = groupMatch[2];

        // Check if rest of name ends with _number
        const numberMatch = restOfName.match(/^(.+)_(\d+)$/);
        if (numberMatch) {
            return {
                groupName: groupName,
                baseName: numberMatch[1],
                number: parseInt(numberMatch[2], 10)
            };
        }

        return {
            groupName: groupName,
            baseName: restOfName,
            number: null
        };
    }

    // No group - check if name ends with _number
    const numberMatch = uniqueName.match(/^(.+)_(\d+)$/);
    if (numberMatch) {
        return {
            groupName: null,
            baseName: numberMatch[1],
            number: parseInt(numberMatch[2], 10)
        };
    }

    return {
        groupName: null,
        baseName: uniqueName,
        number: null
    };
}

/**
 * Connects a new platform to the edge of an existing platform
 * @param {Object} platformA - Source platform object with globalPosition, rotation, type
 * @param {Object} options - {
 *   edgeDirection: string - "north" | "+z" | "east" | "+x" | "south" | "-z" | "west" | "-x" (default: "+z"),
 *   angleOffset: number - Angle difference for platform B relative to A (default: 20)
 *                         For Z-axis edges (+z/-z): affects PITCH (rotation around X-axis, like a hinge)
 *                         For X-axis edges (+x/-x): affects ROLL (rotation around Z-axis, like wingtips touching)
 *   groupName: string - Optional group name for both platforms
 * }
 * @returns {Object} New platform configuration {globalPosition, rotation, euler, UniqueName, type, ...}
 */
function connectPlatformToEdge(platformA, options = {}) {
    console.log('[connectPlatformToEdge] Starting platform connection calculation');
    console.log('[connectPlatformToEdge] Platform A:', platformA.UniqueName || 'Unnamed');

    // Validate platform type
    if (platformA.type !== 'Platform_flat') {
        console.error('[connectPlatformToEdge] ✗ Platform A is not Platform_flat type');
        return null;
    }

    console.log('[connectPlatformToEdge] ✓ Platform A is Platform_flat type');

    // Platform dimensions
    const PLATFORM_WIDTH = 50;  // X dimension
    const PLATFORM_DEPTH = 50;  // Z dimension
    const PLATFORM_HEIGHT = 2;  // Y dimension

    // Parse options
    const edgeDirection = (options.edgeDirection || '+z').toLowerCase();
    const angleOffset = options.angleOffset !== undefined ? options.angleOffset : 20;
    const groupName = options.groupName || null;

    console.log(`[connectPlatformToEdge] Edge direction: ${edgeDirection}`);
    console.log(`[connectPlatformToEdge] Angle offset: ${angleOffset}°`);
    if (groupName) {
        console.log(`[connectPlatformToEdge] Group name: ${groupName}`);
    }

    // Get Platform A's position and rotation
    const posA = platformA.globalPosition;
    const quatA = platformA.rotation;

    console.log(`[connectPlatformToEdge] Platform A position: (${posA.x}, ${posA.y}, ${posA.z})`);
    console.log(`[connectPlatformToEdge] Platform A quaternion: (${quatA.x.toFixed(6)}, ${quatA.y.toFixed(6)}, ${quatA.z.toFixed(6)}, ${quatA.w.toFixed(6)})`);

    // Convert quaternion to Euler
    const eulerA = quaternionToEuler(quatA);
    console.log(`[connectPlatformToEdge] Platform A Euler: pitch=${eulerA.pitch.toFixed(2)}°, yaw=${eulerA.yaw.toFixed(2)}°, roll=${eulerA.roll.toFixed(2)}°`);

    // Determine the offset direction in local space and which angle to modify
    let localOffset = { x: 0, y: 0, z: 0 };
    let isZAxisEdge = false;  // Z-axis edges use pitch, X-axis edges use roll

    switch (edgeDirection) {
        case 'north':
        case '+z':
            localOffset.z = PLATFORM_DEPTH / 2;  // 25m in +Z direction (to Platform A's +Z edge)
            isZAxisEdge = true;
            console.log(`[connectPlatformToEdge] Local offset: +Z (north) = (0, 0, ${localOffset.z})`);
            console.log(`[connectPlatformToEdge] Connection type: Z-axis edge → angle affects PITCH (hinge around X-axis)`);
            break;
        case 'south':
        case '-z':
            localOffset.z = -PLATFORM_DEPTH / 2;  // -25m in -Z direction (to Platform A's -Z edge)
            isZAxisEdge = true;
            console.log(`[connectPlatformToEdge] Local offset: -Z (south) = (0, 0, ${localOffset.z})`);
            console.log(`[connectPlatformToEdge] Connection type: Z-axis edge → angle affects PITCH (hinge around X-axis)`);
            break;
        case 'east':
        case '+x':
            localOffset.x = PLATFORM_WIDTH / 2;  // 25m in +X direction (to Platform A's +X edge)
            isZAxisEdge = false;
            console.log(`[connectPlatformToEdge] Local offset: +X (east) = (${localOffset.x}, 0, 0)`);
            console.log(`[connectPlatformToEdge] Connection type: X-axis edge → angle affects ROLL (hinge around Z-axis)`);
            break;
        case 'west':
        case '-x':
            localOffset.x = -PLATFORM_WIDTH / 2;  // -25m in -X direction (to Platform A's -X edge)
            isZAxisEdge = false;
            console.log(`[connectPlatformToEdge] Local offset: -X (west) = (${localOffset.x}, 0, 0)`);
            console.log(`[connectPlatformToEdge] Connection type: X-axis edge → angle affects ROLL (hinge around Z-axis)`);
            break;
        default:
            console.error(`[connectPlatformToEdge] ✗ Invalid edge direction: ${edgeDirection}`);
            return null;
    }

    // Calculate Platform B's rotation FIRST (before position)
    // - Same yaw always (platforms stay parallel in horizontal plane)
    // - For Z-axis edges: modify pitch (rotation around X-axis)
    //   - North (+z): pitch = pitchA - angleOffset (positive angleOffset tilts outer +z edge UP)
    //   - South (-z): pitch = pitchA + angleOffset (positive angleOffset tilts outer -z edge UP)
    // - For X-axis edges: modify roll (rotation around Z-axis)
    //   - East (+x): roll = rollA + angleOffset (positive angleOffset tilts outer +x edge UP)
    //   - West (-x): roll = rollA - angleOffset (positive angleOffset tilts outer -x edge UP)
    let newPitch = eulerA.pitch;
    let newYaw = eulerA.yaw;
    let newRoll = eulerA.roll;

    switch (edgeDirection) {
        case 'north':
        case '+z':
            newPitch = normalizeAngle(eulerA.pitch - angleOffset);
            break;
        case 'south':
        case '-z':
            newPitch = normalizeAngle(eulerA.pitch + angleOffset);
            break;
        case 'east':
        case '+x':
            newRoll = normalizeAngle(eulerA.roll + angleOffset);
            break;
        case 'west':
        case '-x':
            newRoll = normalizeAngle(eulerA.roll - angleOffset);
            break;
    }

    const eulerB = {
        pitch: newPitch,
        yaw: newYaw,
        roll: newRoll
    };

    if (isZAxisEdge) {
        console.log(`[connectPlatformToEdge] Platform B Euler: pitch=${eulerB.pitch.toFixed(2)}°, yaw=${eulerB.yaw.toFixed(2)}° (same), roll=${eulerB.roll.toFixed(2)}° (same)`);
    } else {
        console.log(`[connectPlatformToEdge] Platform B Euler: pitch=${eulerB.pitch.toFixed(2)}° (same), yaw=${eulerB.yaw.toFixed(2)}° (same), roll=${eulerB.roll.toFixed(2)}°`);
    }

    // Convert Euler to quaternion
    const quatB = eulerToQuaternion(eulerB.pitch, eulerB.yaw, eulerB.roll);
    console.log(`[connectPlatformToEdge] Platform B quaternion: (${quatB.x.toFixed(6)}, ${quatB.y.toFixed(6)}, ${quatB.z.toFixed(6)}, ${quatB.w.toFixed(6)})`);

    // Now calculate position accounting for both rotations
    // Platform A's edge position in world space
    const worldOffsetA = rotateVectorByQuaternion(localOffset, quatA);
    const edgePositionA = {
        x: posA.x + worldOffsetA.x,
        y: posA.y + worldOffsetA.y,
        z: posA.z + worldOffsetA.z
    };
    console.log(`[connectPlatformToEdge] Platform A edge position: (${edgePositionA.x.toFixed(2)}, ${edgePositionA.y.toFixed(2)}, ${edgePositionA.z.toFixed(2)})`);

    // Platform B's connecting edge offset in its LOCAL space (opposite direction)
    // If connecting to Platform A's +Z edge, use Platform B's -Z edge
    let localEdgeOffsetB = { x: 0, y: 0, z: 0 };

    switch (edgeDirection) {
        case 'north':
        case '+z':
            localEdgeOffsetB.z = -PLATFORM_DEPTH / 2;  // -25m (back edge of Platform B)
            console.log(`[connectPlatformToEdge] Platform B connecting edge (local): -Z at (0, 0, ${localEdgeOffsetB.z})`);
            break;
        case 'south':
        case '-z':
            localEdgeOffsetB.z = PLATFORM_DEPTH / 2;  // +25m (front edge of Platform B)
            console.log(`[connectPlatformToEdge] Platform B connecting edge (local): +Z at (0, 0, ${localEdgeOffsetB.z})`);
            break;
        case 'east':
        case '+x':
            localEdgeOffsetB.x = -PLATFORM_WIDTH / 2;  // -25m (left edge of Platform B)
            console.log(`[connectPlatformToEdge] Platform B connecting edge (local): -X at (${localEdgeOffsetB.x}, 0, 0)`);
            break;
        case 'west':
        case '-x':
            localEdgeOffsetB.x = PLATFORM_WIDTH / 2;  // +25m (right edge of Platform B)
            console.log(`[connectPlatformToEdge] Platform B connecting edge (local): +X at (${localEdgeOffsetB.x}, 0, 0)`);
            break;
    }

    // Rotate Platform B's edge offset by Platform B's rotation
    const worldEdgeOffsetB = rotateVectorByQuaternion(localEdgeOffsetB, quatB);
    console.log(`[connectPlatformToEdge] Platform B edge offset (world): (${worldEdgeOffsetB.x.toFixed(2)}, ${worldEdgeOffsetB.y.toFixed(2)}, ${worldEdgeOffsetB.z.toFixed(2)})`);

    // Platform B's center position = Edge position A - Edge offset B (in world space)
    const posB = {
        x: edgePositionA.x - worldEdgeOffsetB.x,
        y: edgePositionA.y - worldEdgeOffsetB.y,
        z: edgePositionA.z - worldEdgeOffsetB.z
    };

    console.log(`[connectPlatformToEdge] Platform B center position: (${posB.x.toFixed(2)}, ${posB.y.toFixed(2)}, ${posB.z.toFixed(2)})`);

    // Generate a unique UniqueName for Platform B
    // Get all existing scenery objects if available (from global scope)
    let existingNames = new Set();
    if (typeof window !== 'undefined' && typeof window.sceneryObjects !== 'undefined' && window.sceneryObjects) {
        existingNames = new Set(window.sceneryObjects.map(obj => obj.UniqueName));
    }

    // Parse the source platform's name to extract group and base name
    const parsed = parseGroupName_geometryUtils(platformA.UniqueName || 'Platform_flat');

    // Generate a unique name by incrementing the number
    let newUniqueName;
    if (parsed.groupName) {
        // Has group: maintain group and increment number
        const basePattern = `g-${parsed.groupName}_${parsed.baseName}`;
        let counter = (parsed.number || 0) + 1;

        do {
            newUniqueName = `${basePattern}_${counter}`;
            counter++;
        } while (existingNames.has(newUniqueName) && counter < 10000); // Safety limit
    } else {
        // No group: just increment the base name
        let counter = (parsed.number || 0) + 1;

        do {
            newUniqueName = `${parsed.baseName}_${counter}`;
            counter++;
        } while (existingNames.has(newUniqueName) && counter < 10000); // Safety limit
    }

    console.log(`[connectPlatformToEdge] Generated unique name: ${newUniqueName}`);

    // Create the new platform object
    const platformB = {
        type: 'Platform_flat',
        UniqueName: newUniqueName,
        globalPosition: posB,
        rotation: quatB,
        euler: eulerB,  // Include Euler for convenience
        // Copy other properties from Platform A
        faction: platformA.faction || '',
        spawnTiming: platformA.spawnTiming || '',
        indestructible: platformA.indestructible || true,
        // Copy CaptureStrength and CaptureDefense if they exist
        CaptureStrength: platformA.CaptureStrength || { IsOverride: false, Value: 0 },
        CaptureDefense: platformA.CaptureDefense || { IsOverride: false, Value: 0 },
        unitCustomID: platformA.unitCustomID || ''
    };

    console.log('[connectPlatformToEdge] ✓ Platform B created successfully');
    console.log(`[connectPlatformToEdge] Platform B UniqueName: ${platformB.UniqueName}`);

    return platformB;
}

// Export functions for use in other scripts
if (typeof window !== 'undefined') {
    // Browser environment
    window.calculateDistanceAndDirection = calculateDistanceAndDirection;
    window.checkPlatformAlignment = checkPlatformAlignment;
    window.quaternionToYaw = quaternionToYaw;
    window.eulerToQuaternion = eulerToQuaternion;
    window.quaternionToEuler = quaternionToEuler;
    window.rotateVectorByQuaternion = rotateVectorByQuaternion;
    window.connectPlatformToEdge = connectPlatformToEdge;
    window.degToRad = degToRad;
    window.radToDeg = radToDeg;
    window.normalizeAngle = normalizeAngle;
}

if (typeof module !== 'undefined' && module.exports) {
    // Node.js environment
    module.exports = {
        calculateDistanceAndDirection,
        checkPlatformAlignment,
        quaternionToYaw,
        eulerToQuaternion,
        quaternionToEuler,
        rotateVectorByQuaternion,
        connectPlatformToEdge,
        degToRad,
        radToDeg,
        normalizeAngle
    };
}
