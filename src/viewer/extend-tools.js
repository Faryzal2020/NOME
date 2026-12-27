// src/viewer/extend-tools.js - Extend with Pitch (single & multi) and Batch Extend / Batch Group Extend modals & logic
import { EntityNameService } from '../entity-name-service.js';
import { getObjectTypeDefinition } from './viewer-state.js';
import { createObjectMesh } from './mesh-builder.js';
import { populateObjectList, selectObject } from './selection-manager.js';

const EXTEND_MODAL_HTML = `
<div id="extend-modal-overlay" style="display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.7); z-index: 1001; justify-content: center; align-items: center;">
    <div id="extend-modal-content" style="background: #2d2d2d; padding: 25px; border-radius: 8px; border: 1px solid #00d4ff; min-width: 350px; color: white; display: flex; flex-direction: column;">
        <h3 style="margin-top: 0; color: #00d4ff; margin-bottom: 20px;">Extend Platform with Angle</h3>

        <div style="margin-bottom: 15px;">
            <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Edge Direction:</label>
            <select id="extend-edge-direction" style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
                <option value="+z">North (+Z) - Forward</option>
                <option value="-z">South (-Z) - Backward</option>
                <option value="+x">East (+X) - Right</option>
                <option value="-x">West (-X) - Left</option>
            </select>
            <small style="color: #888; display: block; margin-top: 5px;">
                Z-axis edges: affects PITCH (rotation around X)<br>
                X-axis edges: affects ROLL (rotation around Z)
            </small>
        </div>

        <div style="margin-bottom: 15px;">
            <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Angle Offset (degrees):</label>
            <input type="number" id="extend-angle-offset" value="20" step="0.1"
                   style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
            <small style="color: #888; display: block; margin-top: 5px;">
                Positive = up/right, Negative = down/left
            </small>
        </div>

        <div style="margin-bottom: 20px;">
            <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Repeat for:</label>
            <input type="number" id="extend-repeat-count" value="0" min="0" max="1000" step="1"
                   style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
            <small style="color: #888; display: block; margin-top: 5px;">
                Each operation starts from the previously generated object (chained)
            </small>
        </div>

        <div style="margin-bottom: 20px; display: flex; align-items: center; gap: 10px;">
            <input type="checkbox" id="extend-create-new-group" style="width: 18px; height: 18px; cursor: pointer;">
            <label for="extend-create-new-group" style="color: #00d4ff; cursor: pointer; font-size: 14px; margin: 0;">
                Create new group for extended objects
            </label>
        </div>

        <div style="display: flex; justify-content: flex-end; gap: 10px;">
            <button onclick="closeExtendModal(false)" style="padding: 8px 20px; background: #666; border: none; color: white; cursor: pointer; border-radius: 4px;">Cancel</button>
            <button onclick="closeExtendModal(true)" style="padding: 8px 20px; background: #2196F3; border: none; color: white; cursor: pointer; font-weight: bold; border-radius: 4px;">Create Platform</button>
        </div>
    </div>
</div>`;

const BATCH_EXTEND_MODAL_HTML = `
<div id="batch-extend-modal-overlay" style="display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.7); z-index: 1002; justify-content: center; align-items: center;">
    <div id="batch-extend-modal-content" style="background: #2d2d2d; padding: 25px; border-radius: 8px; border: 1px solid #00d4ff; min-width: 350px; color: white; display: flex; flex-direction: column;">
        <h3 id="batch-extend-modal-title" style="margin-top: 0; color: #00d4ff; margin-bottom: 20px;">Batch Extend Object</h3>

        <div style="margin-bottom: 15px;">
            <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Direction:</label>
            <select id="batch-extend-direction" style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
                <option value="+X">+X (East / Right)</option>
                <option value="-X">-X (West / Left)</option>
                <option value="+Y">+Y (Up)</option>
                <option value="-Y">-Y (Down)</option>
                <option value="+Z">+Z (North / Forward)</option>
                <option value="-Z">-Z (South / Backward)</option>
            </select>
        </div>

        <div style="margin-bottom: 15px;">
            <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Number of Repetitions:</label>
            <input type="number" id="batch-extend-count" value="10" min="1" max="1000" step="1"
                   style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
            <small style="color: #888; display: block; margin-top: 5px;">
                Each operation starts from the previously generated object (chained)
            </small>
        </div>

        <div style="margin-bottom: 20px; display: flex; align-items: center; gap: 10px;">
            <input type="checkbox" id="batch-extend-create-new-group" style="width: 18px; height: 18px; cursor: pointer;">
            <label for="batch-extend-create-new-group" id="batch-extend-group-label" style="color: #00d4ff; cursor: pointer; font-size: 14px; margin: 0;">
                Create new group for extended objects
            </label>
        </div>

        <div style="display: flex; justify-content: flex-end; gap: 10px;">
            <button onclick="closeBatchExtendModal(false)" style="padding: 8px 20px; background: #666; border: none; color: white; cursor: pointer; border-radius: 4px;">Cancel</button>
            <button onclick="closeBatchExtendModal(true)" style="padding: 8px 20px; background: #00bcd4; border: none; color: white; cursor: pointer; font-weight: bold; border-radius: 4px;">Execute</button>
        </div>
    </div>
</div>`;

let isMultiExtendMode = false;
let multiExtendSourceObjects = [];
let batchExtendMode = 'single';

export function ensureExtendModalsDOM() {
    if (typeof document === 'undefined' || !document.body) return;
    if (!document.getElementById('extend-modal-overlay')) {
        document.body.insertAdjacentHTML('beforeend', EXTEND_MODAL_HTML);
    }
    if (!document.getElementById('batch-extend-modal-overlay')) {
        document.body.insertAdjacentHTML('beforeend', BATCH_EXTEND_MODAL_HTML);
    }
}

function notify(msg, type = 'info') {
    if (typeof window.showNotification === 'function') {
        window.showNotification(msg, type);
    }
}

// ==================== Extend with Pitch ====================

export function handleExtendWithPitch() {
    ensureExtendModalsDOM();
    isMultiExtendMode = false;
    multiExtendSourceObjects = [];

    if (!window.selectedObject) {
        notify('Please select a platform first', 'error');
        return;
    }
    if (window.selectedObject.type !== 'Platform_flat') {
        notify("Selected object must be of type 'Platform_flat'", 'error');
        return;
    }

    const modalOverlay = document.getElementById('extend-modal-overlay');
    if (modalOverlay) modalOverlay.style.display = 'flex';
}

export function handleExtendWithPitchMulti() {
    ensureExtendModalsDOM();
    const selectedList = window.selectedObjects || [];
    const platformFlatObjects = selectedList.filter(o => o && o.type === 'Platform_flat');

    if (platformFlatObjects.length === 0) {
        notify("No 'Platform_flat' objects found in current multi-selection.", 'error');
        return;
    }

    isMultiExtendMode = true;
    multiExtendSourceObjects = platformFlatObjects;

    const modalOverlay = document.getElementById('extend-modal-overlay');
    if (modalOverlay) modalOverlay.style.display = 'flex';
}

export function closeExtendModal(confirmed) {
    const modalOverlay = document.getElementById('extend-modal-overlay');
    if (modalOverlay) modalOverlay.style.display = 'none';

    if (!confirmed) {
        isMultiExtendMode = false;
        multiExtendSourceObjects = [];
        return;
    }

    const edgeDirection = document.getElementById('extend-edge-direction').value;
    const angleOffset = parseFloat(document.getElementById('extend-angle-offset').value) || 0;
    let repeatCount = parseInt(document.getElementById('extend-repeat-count')?.value, 10) || 0;
    if (isNaN(repeatCount) || repeatCount < 0) repeatCount = 0;
    if (repeatCount > 1000) repeatCount = 1000;

    const createNewGroupCheckbox = document.getElementById('extend-create-new-group');
    const createNewGroup = createNewGroupCheckbox ? createNewGroupCheckbox.checked : false;
    if (createNewGroupCheckbox) createNewGroupCheckbox.checked = false;

    const connectFn = window.connectPlatformToEdge;
    if (typeof connectFn !== 'function') {
        notify('Error: connectPlatformToEdge geometry function is missing.', 'error');
        isMultiExtendMode = false;
        multiExtendSourceObjects = [];
        return;
    }

    const allObjects = window.sceneryObjects;
    const totalSteps = 1 + repeatCount;

    if (isMultiExtendMode && multiExtendSourceObjects.length > 0) {
        const createdPlatforms = [];
        const usedNames = new Set(allObjects.map(o => o.UniqueName));
        const multiDedicatedGroup = createNewGroup
            ? EntityNameService.generateUniqueGroupName(allObjects, 'PitchedGroup')
            : null;

        multiExtendSourceObjects.forEach(sourceObj => {
            if (!sourceObj || sourceObj.type !== 'Platform_flat') return;

            let groupName = multiDedicatedGroup;
            if (!groupName) {
                const parsed = EntityNameService.parseGroupName(sourceObj.UniqueName);
                groupName = parsed.groupName;
                if (!groupName) {
                    groupName = EntityNameService.generateUniqueGroupName(allObjects, 'Group');
                    const updatedOriginal = window.addObjectToGroup(sourceObj, groupName, allObjects);
                    if (updatedOriginal) {
                        usedNames.add(updatedOriginal.UniqueName);
                    }
                }
            }

            let currentSource = sourceObj;
            for (let step = 0; step < totalSteps; step++) {
                const newPlatform = connectFn(currentSource, { edgeDirection, angleOffset });
                if (!newPlatform) break;

                const srcParsed = EntityNameService.parseGroupName(currentSource.UniqueName);
                const newBaseName = srcParsed.baseName || 'Platform_flat';

                const candidateName = EntityNameService.generateUniqueEntityName(newBaseName, groupName, allObjects, usedNames);
                newPlatform.UniqueName = candidateName;
                usedNames.add(candidateName);

                allObjects.push(newPlatform);
                const mesh = createObjectMesh(newPlatform);
                if (mesh && window.scene) {
                    window.scene.add(mesh);
                    window.objectMeshes.set(newPlatform.UniqueName, mesh);
                }
                createdPlatforms.push(newPlatform);
                currentSource = newPlatform;
            }
        });

        populateObjectList(allObjects);
        if (createdPlatforms.length > 0) {
            // Properly select newly created platforms (updates 3D highlight, sidebar, properties, and gizmos)
            selectObject(createdPlatforms);
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot(`[3D] Multi Extended ${createdPlatforms.length} platforms`);
            }
            if (typeof window.markDirty === 'function') window.markDirty();
            notify(`Created ${createdPlatforms.length} extended platforms across ${multiExtendSourceObjects.length} sources.`, 'success');
        }

        isMultiExtendMode = false;
        multiExtendSourceObjects = [];
        return;
    }

    // Single-selection mode
    const selectedObject = window.selectedObject;
    if (!selectedObject || selectedObject.type !== 'Platform_flat') return;

    const parsed = EntityNameService.parseGroupName(selectedObject.UniqueName);
    let groupName = createNewGroup
        ? EntityNameService.generateUniqueGroupName(allObjects, 'PitchedGroup')
        : parsed.groupName;

    if (!groupName) {
        groupName = EntityNameService.generateUniqueGroupName(allObjects, 'Group');
        window.addObjectToGroup(selectedObject, groupName, allObjects);
    }

    const createdPlatforms = [];
    const usedNames = new Set(allObjects.map(o => o.UniqueName));
    let currentSource = selectedObject;

    for (let step = 0; step < totalSteps; step++) {
        const newPlatform = connectFn(currentSource, { edgeDirection, angleOffset });
        if (!newPlatform) {
            notify('Failed to create connected platform', 'error');
            break;
        }

        const srcParsed = EntityNameService.parseGroupName(currentSource.UniqueName);
        const newBaseName = srcParsed.baseName || 'Platform_flat';
        const candidateName = EntityNameService.generateUniqueEntityName(newBaseName, groupName, allObjects, usedNames);

        newPlatform.UniqueName = candidateName;
        usedNames.add(candidateName);

        allObjects.push(newPlatform);
        const mesh = createObjectMesh(newPlatform);
        if (mesh && window.scene) {
            window.scene.add(mesh);
            window.objectMeshes.set(newPlatform.UniqueName, mesh);
        }
        createdPlatforms.push(newPlatform);
        currentSource = newPlatform;
    }

    if (createdPlatforms.length > 0) {
        populateObjectList(allObjects);
        selectObject(currentSource);

        if (typeof window.takeSnapshot === 'function') {
            window.takeSnapshot(`[3D] Extended platform ${currentSource.UniqueName}${createdPlatforms.length > 1 ? ` (${createdPlatforms.length} platforms)` : ''}`);
        }
        if (typeof window.markDirty === 'function') window.markDirty();
        notify(
            createdPlatforms.length === 1
                ? `Created "${createdPlatforms[0].UniqueName}" in group "g-${groupName}"`
                : `Created ${createdPlatforms.length} platforms in group "g-${groupName}"`,
            'success'
        );
    }

    isMultiExtendMode = false;
    multiExtendSourceObjects = [];
}

// ==================== Batch Extend & Batch Group Extend ====================

export function handleBatchExtend() {
    ensureExtendModalsDOM();
    if (!window.selectedObject) {
        notify('Please select an object first', 'error');
        return;
    }

    batchExtendMode = 'single';
    const titleEl = document.getElementById('batch-extend-modal-title');
    if (titleEl) titleEl.textContent = 'Batch Extend Object';
    const grpLabel = document.getElementById('batch-extend-group-label');
    if (grpLabel) grpLabel.textContent = 'Create new group for extended objects';

    const modalOverlay = document.getElementById('batch-extend-modal-overlay');
    if (modalOverlay) modalOverlay.style.display = 'flex';
}

export function handleBatchGroupExtend() {
    ensureExtendModalsDOM();
    if (!window.selectedObject) {
        notify('Please select an object first', 'error');
        return;
    }

    const parsed = EntityNameService.parseGroupName(window.selectedObject.UniqueName);
    if (!parsed.groupName) {
        notify('Selected object is not in a group', 'error');
        return;
    }

    batchExtendMode = 'group';
    const titleEl = document.getElementById('batch-extend-modal-title');
    if (titleEl) titleEl.textContent = `Batch Group Extend (g-${parsed.groupName})`;
    const grpLabel = document.getElementById('batch-extend-group-label');
    if (grpLabel) grpLabel.textContent = 'Merge all extended copies into one new group';

    const modalOverlay = document.getElementById('batch-extend-modal-overlay');
    if (modalOverlay) modalOverlay.style.display = 'flex';
}

export function closeBatchExtendModal(confirmed) {
    const modalOverlay = document.getElementById('batch-extend-modal-overlay');
    if (modalOverlay) modalOverlay.style.display = 'none';
    if (!confirmed) return;

    const direction = document.getElementById('batch-extend-direction').value;
    const count = parseInt(document.getElementById('batch-extend-count').value, 10);
    const chk = document.getElementById('batch-extend-create-new-group');
    const createNewGroup = chk ? chk.checked : false;
    if (chk) chk.checked = false;

    if (isNaN(count) || count < 1) {
        notify('Please enter a valid number of repetitions (min: 1)', 'error');
        return;
    }
    if (count > 1000) {
        notify('Maximum repetitions is 1000 for performance reasons', 'error');
        return;
    }

    if (batchExtendMode === 'group') {
        executeBatchGroupExtend(direction, count, createNewGroup);
    } else {
        executeBatchExtend(direction, count, createNewGroup);
    }
}

/**
 * Executes chained single-object batch extend.
 * When createNewGroup is true, leaves the source object untouched and places all extended copies
 * into a single newly generated group.
 */
export function executeBatchExtend(direction, count, createNewGroup = false) {
    const allObjects = window.sceneryObjects;
    let currentObject = window.selectedObject;
    if (!currentObject) return;

    const createdObjects = [];

    if (createNewGroup) {
        const newBatchGroupName = EntityNameService.generateUniqueGroupName(allObjects, 'BatchGroup');
        const usedNames = new Set(allObjects.map(o => o.UniqueName));
        const parsedSource = EntityNameService.parseGroupName(currentObject.UniqueName);
        const baseName = parsedSource.baseName || 'Object';

        for (let i = 0; i < count; i++) {
            const objectType = getObjectTypeDefinition(currentObject.type);
            const dimensions = { x: objectType.x, y: objectType.y, z: objectType.z };
            const newPosition = window.calculateDuplicatePosition(currentObject, direction, dimensions);

            const newObj = JSON.parse(JSON.stringify(currentObject));
            newObj.globalPosition = newPosition;
            newObj.UniqueName = EntityNameService.generateUniqueEntityName(baseName, newBatchGroupName, allObjects, usedNames);
            usedNames.add(newObj.UniqueName);

            window.insertObjectIntoArray(allObjects, currentObject, newObj, null);

            const newMesh = createObjectMesh(newObj);
            if (newMesh && window.scene) {
                window.scene.add(newMesh);
                window.objectMeshes.set(newObj.UniqueName, newMesh);
            }

            createdObjects.push(newObj);
            currentObject = newObj;
        }
    } else {
        for (let i = 0; i < count; i++) {
            const objectType = getObjectTypeDefinition(currentObject.type);
            const dimensions = { x: objectType.x, y: objectType.y, z: objectType.z };

            const result = window.duplicateObjectInDirection(
                currentObject,
                direction,
                allObjects,
                dimensions,
                window.autoGroupCounter
            );
            window.autoGroupCounter = result.updatedCounter;

            if (result.updatedSourceObject) {
                EntityNameService.renameObjectInScene(currentObject, result.updatedSourceObject.UniqueName, allObjects, window.objectMeshes);
            }

            window.insertObjectIntoArray(allObjects, currentObject, result.newObject, null);

            const newMesh = createObjectMesh(result.newObject);
            if (newMesh && window.scene) {
                window.scene.add(newMesh);
                window.objectMeshes.set(result.newObject.UniqueName, newMesh);
            }

            createdObjects.push(result.newObject);
            currentObject = result.newObject;
        }
    }

    populateObjectList(allObjects);
    selectObject(currentObject);

    if (typeof window.markDirty === 'function') window.markDirty();
    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Batch Extended ${createdObjects.length} object(s) (${direction})`);
    }
    notify(`Created ${createdObjects.length} objects in direction ${direction}`, 'success');
}

/**
 * Executes rigid-body Batch Group Extend using oriented group bounding-box displacement so
 * multi-object and rotated groups tile edge-to-edge without overlapping or scrambling.
 */
export function executeBatchGroupExtend(direction, count, createNewGroup = false) {
    const selectedObject = window.selectedObject;
    if (!selectedObject) return;

    const allObjects = window.sceneryObjects;
    const parsed = EntityNameService.parseGroupName(selectedObject.UniqueName);
    if (!parsed.groupName) {
        notify('Selected object is not in a group', 'error');
        return;
    }

    const initialGroupObjects = EntityNameService.getObjectsInGroup(parsed.groupName, allObjects);
    if (initialGroupObjects.length === 0) return;

    // Rigid displacement vector per step in Game world coordinates
    const stepOffset = window.calculateGroupDuplicateOffset(
        selectedObject,
        initialGroupObjects,
        direction,
        getObjectTypeDefinition
    );

    const sharedNewGroupName = createNewGroup
        ? EntityNameService.generateUniqueGroupName(allObjects, parsed.groupName)
        : null;

    const usedNames = new Set(allObjects.map(o => o.UniqueName));
    let lastAnchorGroupObjects = initialGroupObjects;
    let totalObjectsCreated = 0;
    let lastGroupName = parsed.groupName;

    for (let step = 1; step <= count; step++) {
        const targetGroupName = sharedNewGroupName
            || EntityNameService.generateUniqueGroupName(allObjects, lastGroupName);

        const stepNewObjects = [];

        initialGroupObjects.forEach(obj => {
            const newObject = JSON.parse(JSON.stringify(obj));
            newObject.globalPosition = {
                x: obj.globalPosition.x + stepOffset.x * step,
                y: obj.globalPosition.y + stepOffset.y * step,
                z: obj.globalPosition.z + stepOffset.z * step
            };

            const restOfName = EntityNameService.extractRestOfName(obj.UniqueName) || 'Object';
            const newUniqueName = EntityNameService.deduplicateNameForGroup(restOfName, targetGroupName, usedNames);
            usedNames.add(newUniqueName);
            newObject.UniqueName = newUniqueName;

            stepNewObjects.push(newObject);
        });

        window.insertObjectsAfterGroup(allObjects, lastAnchorGroupObjects, stepNewObjects);

        stepNewObjects.forEach(newObj => {
            const newMesh = createObjectMesh(newObj);
            if (newMesh && window.scene) {
                window.scene.add(newMesh);
                window.objectMeshes.set(newObj.UniqueName, newMesh);
            }
        });

        lastAnchorGroupObjects = stepNewObjects;
        lastGroupName = targetGroupName;
        totalObjectsCreated += stepNewObjects.length;
    }

    populateObjectList(allObjects);
    selectObject(selectedObject);

    if (typeof window.markDirty === 'function') window.markDirty();
    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Batch Group Extended "${parsed.groupName}" (${count}x ${direction})`);
    }
    notify(`Created ${totalObjectsCreated} objects across ${count} group duplication(s) (${direction})`, 'success');
}

// Expose globally
window.handleExtendWithPitch = handleExtendWithPitch;
window.handleExtendWithPitchMulti = handleExtendWithPitchMulti;
window.closeExtendModal = closeExtendModal;
window.handleBatchExtend = handleBatchExtend;
window.handleBatchGroupExtend = handleBatchGroupExtend;
window.closeBatchExtendModal = closeBatchExtendModal;
window.executeBatchExtend = executeBatchExtend;
window.executeBatchGroupExtend = executeBatchGroupExtend;
