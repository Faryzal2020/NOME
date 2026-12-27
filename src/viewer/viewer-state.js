// src/viewer/viewer-state.js - Shared 3D viewer state, math helpers, object type registry, and mission sync
import { THREE } from '../three-globals.js';

// Global state (kept on window for cross-module & 2D editor interoperability)
window.missionData = null;
window.sceneryObjects = [];
window.selectedObjects = [];
window.selectedObject = null;
window.scene = null;
window.camera = null;
window.renderer = null;
window.controls = null;
window.objectMeshes = new Map();
window.gridHelper = null;
window.axesHelper = null;
window.raycaster = new THREE.Raycaster();
window.mouse = new THREE.Vector2();
window.canvasMouseDownPos = null;
window.isPointerDownOnCanvas = false;
window.isDraggingViewport = false;
window.wasDraggingViewport = false;
window.isUserInteractingWithCamera = false;
window.wasJustDraggingGizmo = false;
window._missionLoadedIn3D = false;

// Tool mode state
window.extenderMode = false;
window.groupExtenderMode = false;
window.rotateMode = false;
window.moveMode = false;
window.rotationControls = null;
window.translationControls = null;
window.pivotObject = null;
window.directionArrows = [];
window.autoGroupCounter = 1;

// Unsaved state tracking
window.hasUnsavedChanges = false;
window.cleanMissionName = '';

// Library & placement state
window.libraryPrefabs = [];
window.placementMode = false;
window.selectedLibraryItem = null;
window.ghostGroup = new THREE.Group();
window.placementPlane = new THREE.Plane();
window.directionalLabels = null;

// Load bundled object definitions from objects/*.json via Vite glob
let bundledTypes = {};
try {
    const objectFiles = import.meta.glob('../../objects/*.json', { eager: true });
    for (const path in objectFiles) {
        const content = objectFiles[path].default || objectFiles[path];
        Object.assign(bundledTypes, content);
    }
} catch (e) {
    console.warn('[ObjectTypes] Vite glob import warning:', e);
}

// Object type definitions (dimensions in meters: X × Z × Y)
export const OBJECT_TYPES = window.OBJECT_TYPES || Object.assign({
    'Platform_flat': { x: 50, z: 50, y: 2, shape: 'box', color: 0x808080 },
    'Cylinder2': { x: 25, z: 25, y: 50, shape: 'cylinder', color: 0x00ff88 },
    'Platform_large': { x: 200, z: 200, y: 20, shape: 'box', color: 0x6c8f6e },
    'default': { x: 10, z: 10, y: 10, shape: 'box', color: 0x888888 }
}, bundledTypes);
window.OBJECT_TYPES = OBJECT_TYPES;

export const MISSION_OBJECT_CATEGORIES = ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery'];

export function getObjectTypeDefinition(typeName) {
    if (!typeName) return OBJECT_TYPES['default'] || { x: 10, z: 10, y: 10, shape: 'box', color: 0x888888 };
    if (OBJECT_TYPES[typeName]) return OBJECT_TYPES[typeName];
    const lower = typeName.toLowerCase();
    for (const key of Object.keys(OBJECT_TYPES)) {
        if (key.toLowerCase() === lower) {
            return OBJECT_TYPES[key];
        }
    }
    return OBJECT_TYPES['default'] || { x: 10, z: 10, y: 10, shape: 'box', color: 0x888888 };
}

export function getEntityCategory(obj) {
    if (!obj) return 'scenery';
    if (obj._category) return obj._category;
    const mission = window.currentMission || window.missionData;
    if (mission) {
        for (const cat of ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'containers', 'missiles']) {
            if (Array.isArray(mission[cat]) && mission[cat].some(e => e.UniqueName === obj.UniqueName)) {
                return cat;
            }
        }
    }
    return 'scenery';
}

export function getAllMissionObjects(mission) {
    if (!mission) return [];
    const result = [];
    const seenNames = new Set();
    MISSION_OBJECT_CATEGORIES.forEach(cat => {
        if (Array.isArray(mission[cat])) {
            mission[cat].forEach(obj => {
                if (obj.UniqueName && seenNames.has(obj.UniqueName)) {
                    return;
                }
                if (obj.UniqueName) {
                    seenNames.add(obj.UniqueName);
                }
                const typeDef = getObjectTypeDefinition(obj.type);
                if (typeDef && typeDef.category && MISSION_OBJECT_CATEGORIES.includes(typeDef.category.toLowerCase())) {
                    obj._category = typeDef.category.toLowerCase();
                } else if (obj.factoryOptions !== undefined) {
                    obj._category = 'buildings';
                } else if (!obj._category) {
                    obj._category = cat;
                }
                if (!obj.globalPosition) {
                    obj.globalPosition = obj.position || obj.coordinate || { x: 0, y: 0, z: 0 };
                }
                if (!obj.rotation) {
                    obj.rotation = { x: 0, y: 0, z: 0, w: 1 };
                }
                result.push(obj);
            });
        }
    });
    return result;
}

export function syncMissionDataCategories(target) {
    const targetMission = target || window.missionData || window.currentMission;
    if (!targetMission) return;

    // Only skip if 3D viewer hasn't loaded a mission yet (allow syncing empty array if user deleted all objects)
    if (!window._missionLoadedIn3D && (!Array.isArray(window.sceneryObjects) || window.sceneryObjects.length === 0)) {
        return;
    }

    const objs = Array.isArray(window.sceneryObjects) ? window.sceneryObjects : [];

    MISSION_OBJECT_CATEGORIES.forEach(cat => {
        targetMission[cat] = [];
    });

    objs.forEach(obj => {
        let cat = obj._category;
        if (!cat || !MISSION_OBJECT_CATEGORIES.includes(cat)) {
            const typeDef = getObjectTypeDefinition(obj.type);
            if (typeDef && typeDef.category && MISSION_OBJECT_CATEGORIES.includes(typeDef.category.toLowerCase())) {
                cat = typeDef.category.toLowerCase();
            } else if (obj.factoryOptions !== undefined) {
                cat = 'buildings';
            } else {
                cat = 'scenery';
            }
            obj._category = cat;
        }
        if (!Array.isArray(targetMission[cat])) {
            targetMission[cat] = [];
        }
        targetMission[cat].push(obj);
    });
}

export async function fetchObjectTypes() {
    try {
        const response = await fetch('/api/object-types');
        if (response.ok) {
            const data = await response.json();
            if (data && Object.keys(data).length > 0) {
                Object.assign(OBJECT_TYPES, data);
                window.OBJECT_TYPES = OBJECT_TYPES;
                console.log(`[ObjectTypes] Loaded ${Object.keys(data).length} object types from server`);

                if (typeof window.populateItemSelect === 'function') {
                    window.populateItemSelect();
                }
                if (typeof window.renderLibraryItems === 'function') {
                    const prefabTabBtn = document.getElementById('subtab-prefabs');
                    const isPrefabs = prefabTabBtn && prefabTabBtn.classList.contains('border-[var(--text-accent)]');
                    window.renderLibraryItems(isPrefabs ? 'prefabs' : 'objects');
                }
                if (typeof window.refreshAllObjectMeshes === 'function') {
                    window.refreshAllObjectMeshes();
                }
            }
        }
    } catch (err) {
        console.warn('[ObjectTypes] Failed to fetch object types from server:', err.message);
    }
}

// ==================== Math & Angle Helpers ====================

export function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

export function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

export function normalizeAngle(deg) {
    let a = deg % 360;
    if (a < 0) a += 360;
    return a;
}

export function getShortestAngleDelta(targetDeg, currentDeg) {
    let delta = targetDeg - currentDeg;
    while (delta > 180) delta -= 360;
    while (delta < -180) delta += 360;
    return delta;
}

/**
 * Quaternion to Euler conversion (Unity ZXY intrinsic rotation order)
 * Returns { pitch, yaw, roll } in degrees [0, 360)
 */
export function quaternionToEuler(q) {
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
        x = Math.asin(Math.max(-1, Math.min(1, 2 * (q.w * q.x - q.y * q.z))));
        z = Math.atan2(2 * q.w * q.z + 2 * q.x * q.y, 1 - 2 * (sqz + sqx));
    }

    return {
        pitch: normalizeAngle(radToDeg(x)),
        yaw: normalizeAngle(radToDeg(y)),
        roll: normalizeAngle(radToDeg(z))
    };
}

/**
 * Euler to Quaternion conversion (Unity ZXY intrinsic rotation order)
 */
export function eulerToQuaternion(pitchDeg, yawDeg, rollDeg) {
    const x = degToRad(pitchDeg) / 2;
    const y = degToRad(yawDeg) / 2;
    const z = degToRad(rollDeg) / 2;

    const cx = Math.cos(x), sx = Math.sin(x);
    const cy = Math.cos(y), sy = Math.sin(y);
    const cz = Math.cos(z), sz = Math.sin(z);

    return {
        x: cy * sx * cz + sy * cx * sz,
        y: sy * cx * cz - cy * sx * sz,
        z: cy * cx * sz - sy * sx * cz,
        w: cy * cx * cz + sy * sx * sz
    };
}

// Expose globally
window.getObjectTypeDefinition = getObjectTypeDefinition;
window.getEntityCategory = getEntityCategory;
window.getAllMissionObjects = getAllMissionObjects;
window.syncMissionDataCategories = syncMissionDataCategories;
window.fetchObjectTypes = fetchObjectTypes;
window.radToDeg = radToDeg;
window.degToRad = degToRad;
window.normalizeAngle = normalizeAngle;
window.quaternionToEuler = quaternionToEuler;
window.eulerToQuaternion = eulerToQuaternion;
