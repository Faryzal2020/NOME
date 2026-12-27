// src/viewer/circle-generator/circle-math.js - Pure math for Object & Prefab Circle Generator (Node & Browser compatible)

function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

function normalizeAngle(deg) {
    let a = deg % 360;
    if (a < 0) a += 360;
    return a;
}

function eulerToQuaternion(pitchDeg, yawDeg, rollDeg) {
    const x = degToRad(pitchDeg) / 2;
    const y = degToRad(yawDeg) / 2;
    const z = degToRad(rollDeg) / 2;

    const cx = Math.cos(x), sx = Math.sin(x);
    const cy = Math.cos(y), sy = Math.sin(y);
    const cz = Math.cos(z), sz = Math.sin(z);

    return {
        x: parseFloat((cy * sx * cz + sy * cx * sz).toFixed(10)),
        y: parseFloat((sy * cx * cz - cy * sx * sz).toFixed(10)),
        z: parseFloat((cy * cx * sz - sy * sx * cz).toFixed(10)),
        w: parseFloat((cy * cx * cz + sy * sx * sz).toFixed(10))
    };
}

function rotateVectorByQuaternion(vec, quat) {
    const qx = quat.x, qy = quat.y, qz = quat.z, qw = quat.w;
    const vx = vec.x, vy = vec.y, vz = vec.z;

    const ix = qw * vx + qy * vz - qz * vy;
    const iy = qw * vy + qz * vx - qx * vz;
    const iz = qw * vz + qx * vy - qy * vx;
    const iw = -qx * vx - qy * vy - qz * vz;

    return {
        x: ix * qw + iw * -qx + iy * -qz - iz * -qy,
        y: iy * qw + iw * -qy + iz * -qx - ix * -qz,
        z: iz * qw + iw * -qz + ix * -qy - iy * -qx
    };
}

function multiplyQuaternions(q1, q2) {
    return {
        x: q1.w * q2.x + q1.x * q2.w + q1.y * q2.z - q1.z * q2.y,
        y: q1.w * q2.y - q1.x * q2.z + q1.y * q2.w + q1.z * q2.x,
        z: q1.w * q2.z + q1.x * q2.y - q1.y * q2.x + q1.z * q2.w,
        w: q1.w * q2.w - q1.x * q2.x - q1.y * q2.y - q1.z * q2.z
    };
}

function calculateCircleRadius(numPlatforms, objectWidth = 50) {
    if (numPlatforms < 3) return objectWidth;
    const anglePerPlatform = (2 * Math.PI) / numPlatforms;
    return objectWidth / anglePerPlatform;
}

/**
 * Resolves a unique group name via EntityNameService when available,
 * with a clean whitespace/underscore-safe fallback for standalone Node usage.
 * NOTE: Does NOT clobber window.generateUniqueGroupName!
 */
function resolveUniqueGroupName(allObjects, baseName = 'CircleGroup') {
    if (typeof window !== 'undefined' && window.EntityNameService && typeof window.EntityNameService.generateUniqueGroupName === 'function') {
        return window.EntityNameService.generateUniqueGroupName(allObjects, baseName);
    }

    let sanitizedBase = String(baseName || 'CircleGroup').trim().replace(/^g-/, '').replace(/_/g, '').replace(/\s+/g, '');
    if (!sanitizedBase) sanitizedBase = 'CircleGroup';

    const usedGroupNames = new Set();
    (Array.isArray(allObjects) ? allObjects : []).forEach(obj => {
        if (obj && obj.UniqueName) {
            const match = obj.UniqueName.match(/^g-([^_]+)_/);
            if (match) usedGroupNames.add(match[1]);
        }
    });

    const numberMatch = sanitizedBase.match(/^(.+?)(\d+)$/);
    const actualBase = numberMatch ? numberMatch[1] : sanitizedBase;
    let counter = numberMatch ? parseInt(numberMatch[2], 10) + 1 : 1;

    let candidate = `${actualBase}${counter}`;
    while (usedGroupNames.has(candidate)) {
        counter++;
        candidate = `${actualBase}${counter}`;
    }
    return candidate;
}

/**
 * Generates an array of objects / prefabs arranged in a circular ring.
 */
function generateCircleObjects(config) {
    const {
        amount = 12,
        centerX = 0,
        centerY = 150,
        centerZ = 0,
        objectWidth = 50,
        itemCategory = 'base',
        itemData = 'Platform_flat',
        ringRotation = 0,
        offsetX = 0,
        offsetY = 0,
        offsetZ = 0,
        pitch = 0,
        yaw = 0,
        roll = 0,
        allObjects
    } = config;

    const numAmount = Math.max(1, parseInt(amount, 10) || 12);
    const baseRadius = calculateCircleRadius(numAmount, parseFloat(objectWidth) || 50);
    const radius = Math.max(0, baseRadius + (parseFloat(offsetZ) || 0));
    const angleStep = (2 * Math.PI) / numAmount;
    const rotationRad = ((parseFloat(ringRotation) || 0) * Math.PI) / 180;

    const safeObjects = Array.isArray(allObjects)
        ? allObjects
        : ((typeof window !== 'undefined' && Array.isArray(window.sceneryObjects)) ? window.sceneryObjects : []);

    const baseGroupName = (itemCategory === 'prefab' && itemData && itemData.name)
        ? itemData.name
        : (typeof itemData === 'string' ? itemData : 'CircleGroup');

    const groupName = resolveUniqueGroupName(safeObjects, baseGroupName);
    const usedNames = new Set(safeObjects.map(o => o && o.UniqueName).filter(Boolean));
    const generatedList = [];

    const localOffX = parseFloat(offsetX) || 0;
    const localOffY = parseFloat(offsetY) || 0;
    const localPitch = parseFloat(pitch) || 0;
    const localYaw = parseFloat(yaw) || 0;
    const localRoll = parseFloat(roll) || 0;

    for (let i = 0; i < numAmount; i++) {
        const angle = (i * angleStep) - rotationRad;
        const ringNodeX = centerX + radius * Math.cos(angle);
        const ringNodeZ = centerZ + radius * Math.sin(angle);
        const ringNodeY = centerY + localOffY;

        const baseFacingYaw = normalizeAngle(270 - (angle * 180 / Math.PI));
        const combinedYaw = normalizeAngle(baseFacingYaw + localYaw);

        const baseHeadingQuat = eulerToQuaternion(0, baseFacingYaw, 0);
        const nodeQuat = eulerToQuaternion(localPitch, combinedYaw, localRoll);

        const sideOffset = rotateVectorByQuaternion({ x: localOffX, y: 0, z: 0 }, baseHeadingQuat);
        const finalNodePos = {
            x: parseFloat((ringNodeX + sideOffset.x).toFixed(6)),
            y: parseFloat((ringNodeY + sideOffset.y).toFixed(6)),
            z: parseFloat((ringNodeZ + sideOffset.z).toFixed(6))
        };

        if (itemCategory === 'prefab' && itemData && Array.isArray(itemData.objects) && itemData.objects.length > 0) {
            let cx = 0, cy = 0, cz = 0;
            itemData.objects.forEach(o => {
                cx += (o.globalPosition ? o.globalPosition.x : 0);
                cy += (o.globalPosition ? o.globalPosition.y : 0);
                cz += (o.globalPosition ? o.globalPosition.z : 0);
            });
            cx /= itemData.objects.length;
            cy /= itemData.objects.length;
            cz /= itemData.objects.length;

            itemData.objects.forEach((objDef, objIdx) => {
                const relPos = {
                    x: (objDef.globalPosition ? objDef.globalPosition.x : 0) - cx,
                    y: (objDef.globalPosition ? objDef.globalPosition.y : 0) - cy,
                    z: (objDef.globalPosition ? objDef.globalPosition.z : 0) - cz
                };

                const rotatedRel = rotateVectorByQuaternion(relPos, nodeQuat);
                const finalObjPos = {
                    x: parseFloat((finalNodePos.x + rotatedRel.x).toFixed(6)),
                    y: parseFloat((finalNodePos.y + rotatedRel.y).toFixed(6)),
                    z: parseFloat((finalNodePos.z + rotatedRel.z).toFixed(6))
                };

                const objOrigQuat = objDef.rotation || { x: 0, y: 0, z: 0, w: 1 };
                const finalQuat = multiplyQuaternions(nodeQuat, objOrigQuat);

                const cleanType = String(objDef.type || 'obj').replace(/\s+/g, '');
                let uniqueName = `g-${groupName}_${cleanType}_n${i + 1}_i${objIdx + 1}`;
                let dedup = 1;
                while (usedNames.has(uniqueName)) {
                    uniqueName = `g-${groupName}_${cleanType}_n${i + 1}_i${objIdx + 1}_${dedup++}`;
                }
                usedNames.add(uniqueName);

                generatedList.push({
                    type: objDef.type || 'Platform_flat',
                    faction: objDef.faction || '',
                    UniqueName: uniqueName,
                    globalPosition: finalObjPos,
                    rotation: {
                        x: parseFloat(finalQuat.x.toFixed(10)),
                        y: parseFloat(finalQuat.y.toFixed(10)),
                        z: parseFloat(finalQuat.z.toFixed(10)),
                        w: parseFloat(finalQuat.w.toFixed(10))
                    },
                    CaptureStrength: objDef.CaptureStrength || { IsOverride: false, Value: 0.0 },
                    CaptureDefense: objDef.CaptureDefense || { IsOverride: false, Value: 0.0 },
                    unitCustomID: objDef.unitCustomID || '',
                    spawnTiming: objDef.spawnTiming || '',
                    indestructible: objDef.indestructible !== undefined ? objDef.indestructible : true,
                    _generatedGroup: groupName
                });
            });
        } else {
            const baseType = (typeof itemData === 'string' && itemData.trim() !== '') ? itemData.trim() : 'Platform_flat';
            const cleanType = baseType.replace(/\s+/g, '');
            let uniqueName = `g-${groupName}_${cleanType}_${i + 1}`;
            let dedup = 1;
            while (usedNames.has(uniqueName)) {
                uniqueName = `g-${groupName}_${cleanType}_${i + 1 + dedup++}`;
            }
            usedNames.add(uniqueName);

            generatedList.push({
                type: baseType,
                faction: '',
                UniqueName: uniqueName,
                globalPosition: finalNodePos,
                rotation: {
                    x: parseFloat(nodeQuat.x.toFixed(10)),
                    y: parseFloat(nodeQuat.y.toFixed(10)),
                    z: parseFloat(nodeQuat.z.toFixed(10)),
                    w: parseFloat(nodeQuat.w.toFixed(10))
                },
                CaptureStrength: { IsOverride: false, Value: 0.0 },
                CaptureDefense: { IsOverride: false, Value: 0.0 },
                unitCustomID: '',
                spawnTiming: '',
                indestructible: true,
                _generatedGroup: groupName
            });
        }
    }

    return generatedList;
}

function generateCirclePlatforms(config) {
    return generateCircleObjects({
        ...config,
        itemCategory: 'base',
        itemData: 'Platform_flat',
        objectWidth: config.objectWidth || config.platformWidth || 50,
        offsetZ: config.offsetZ !== undefined ? config.offsetZ : (config.distanceOffset || 0)
    });
}

if (typeof window !== 'undefined') {
    window.calculateCircleRadius = calculateCircleRadius;
    window.generateCircleObjects = generateCircleObjects;
    window.generateCirclePlatforms = generateCirclePlatforms;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        degToRad,
        radToDeg,
        normalizeAngle,
        eulerToQuaternion,
        rotateVectorByQuaternion,
        multiplyQuaternions,
        calculateCircleRadius,
        generateUniqueGroupName: resolveUniqueGroupName,
        generateCircleObjects,
        generateCirclePlatforms
    };
}
