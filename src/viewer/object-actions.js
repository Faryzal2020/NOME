// src/viewer/object-actions.js - Confirm/Prompt dialog + Delete, Duplicate, Group/Ungroup, and Prefab actions
import { EntityNameService } from '../entity-name-service.js';
import { createObjectMesh } from './mesh-builder.js';
import { populateObjectList, selectObject } from './selection-manager.js';
import { updateGizmos } from './tool-controller.js';

const MODAL_HTML = `
<div id="modal-overlay" style="display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.5); z-index: 1000; justify-content: center; align-items: center;">
    <div id="modal-content" style="background: #2d2d2d; padding: 20px; border-radius: 8px; border: 1px solid #444; min-width: 300px; color: white; display: flex; flex-direction: column;">
        <h3 id="modal-title" style="margin-top: 0; color: #00d4ff;">Confirm</h3>
        <p id="modal-message" style="margin-bottom: 20px;">Are you sure?</p>
        <div id="modal-input-container" style="display: none; margin-bottom: 20px;">
            <input type="text" id="modal-input" style="width: 100%; padding: 5px; background: #1a1a1a; border: 1px solid #444; color: white;">
        </div>
        <div style="display: flex; justify-content: flex-end; gap: 10px;">
            <button onclick="closeModal(false)" style="padding: 5px 15px; background: #666; border: none; color: white; cursor: pointer; border-radius: 4px;">Cancel</button>
            <button onclick="closeModal(true)" style="padding: 5px 15px; background: #00d4ff; border: none; color: black; cursor: pointer; font-weight: bold; border-radius: 4px;">Confirm</button>
        </div>
    </div>
</div>`;

let activeModalCallback = null;
let dialogKeyListenerAttached = false;

export function ensureActionDialogDOM() {
    if (typeof document === 'undefined' || !document.body) return;
    if (!document.getElementById('modal-overlay')) {
        document.body.insertAdjacentHTML('beforeend', MODAL_HTML);
    }
    if (!dialogKeyListenerAttached) {
        dialogKeyListenerAttached = true;
        document.addEventListener('keydown', (e) => {
            const overlay = document.getElementById('modal-overlay');
            if (!overlay || overlay.style.display !== 'flex') return;
            if (e.key === 'Escape') {
                closeModal(false);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                closeModal(true);
            }
        });
    }
}

export function showConfirm(title, message, callback) {
    ensureActionDialogDOM();
    const modalOverlay = document.getElementById('modal-overlay');
    const modalTitle = document.getElementById('modal-title');
    const modalMessage = document.getElementById('modal-message');
    const modalInputContainer = document.getElementById('modal-input-container');

    modalTitle.textContent = title;
    modalMessage.textContent = message;
    modalInputContainer.style.display = 'none';
    activeModalCallback = callback;
    modalOverlay.style.display = 'flex';
}

export function showPrompt(title, message, callback) {
    ensureActionDialogDOM();
    const modalOverlay = document.getElementById('modal-overlay');
    const modalTitle = document.getElementById('modal-title');
    const modalMessage = document.getElementById('modal-message');
    const modalInputContainer = document.getElementById('modal-input-container');
    const modalInput = document.getElementById('modal-input');

    modalTitle.textContent = title;
    modalMessage.textContent = message;
    modalInputContainer.style.display = 'block';
    modalInput.value = '';
    activeModalCallback = callback;
    modalOverlay.style.display = 'flex';
    modalInput.focus();
}

export function closeModal(result) {
    const modalOverlay = document.getElementById('modal-overlay');
    const modalInput = document.getElementById('modal-input');
    const inputContainer = document.getElementById('modal-input-container');
    if (modalOverlay) modalOverlay.style.display = 'none';

    const cb = activeModalCallback;
    activeModalCallback = null;

    if (cb) {
        if (inputContainer && inputContainer.style.display !== 'none') {
            cb(result ? (modalInput ? modalInput.value : '') : null);
        } else {
            cb(result);
        }
    }
}

export function handleDeleteObject() {
    const targetObj = window.selectedObject;
    if (!targetObj) return;
    const deletedName = targetObj.UniqueName;

    showConfirm('Delete Object', `Are you sure you want to delete ${deletedName}?`, (confirmed) => {
        if (!confirmed) return;

        if (typeof window.deleteObject === 'function' &&
            window.deleteObject(targetObj, window.sceneryObjects, window.objectMeshes, window.scene)) {
            window.selectedObjects = [];
            window.selectedObject = null;

            const form = document.getElementById('properties-form');
            if (form) form.style.display = 'none';
            const noSel = document.getElementById('no-selection');
            if (noSel) noSel.style.display = 'block';

            updateGizmos();
            populateObjectList(window.sceneryObjects);

            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot('[3D] Deleted ' + deletedName);
            }
            if (typeof window.markDirty === 'function') window.markDirty();
            if (typeof window.showNotification === 'function') {
                window.showNotification(`Deleted "${deletedName}"`, 'success');
            }
        }
    });
}

export function handleDeleteSelectedObjects() {
    const targets = Array.isArray(window.selectedObjects) ? [...window.selectedObjects] : [];
    if (targets.length === 0) return;

    showConfirm('Delete Multiple Objects', `Are you sure you want to delete all ${targets.length} selected objects?`, (confirmed) => {
        if (!confirmed) return;

        targets.forEach(obj => {
            if (typeof window.deleteObject === 'function') {
                window.deleteObject(obj, window.sceneryObjects, window.objectMeshes, window.scene);
            }
        });

        window.selectedObjects = [];
        window.selectedObject = null;

        const form = document.getElementById('properties-form');
        if (form) form.style.display = 'none';
        const noSel = document.getElementById('no-selection');
        if (noSel) noSel.style.display = 'block';

        updateGizmos();
        populateObjectList(window.sceneryObjects);

        if (typeof window.takeSnapshot === 'function') {
            window.takeSnapshot('[3D] Deleted ' + targets.length + ' objects');
        }
        if (typeof window.markDirty === 'function') window.markDirty();
        if (typeof window.showNotification === 'function') {
            window.showNotification(`Deleted ${targets.length} objects`, 'success');
        }
    });
}

export function handleDeleteGroup() {
    const targetObj = window.selectedObject;
    if (!targetObj) return;

    const parsed = EntityNameService.parseGroupName(targetObj.UniqueName);
    if (!parsed.groupName) {
        if (typeof window.showNotification === 'function') {
            window.showNotification('Selected object is not in a group.', 'error');
        }
        return;
    }

    const groupName = parsed.groupName;
    const count = EntityNameService.getObjectsInGroup(groupName, window.sceneryObjects).length;

    showConfirm('Delete Entire Group', `Are you sure you want to delete ALL ${count} objects in group "${groupName}"?`, (confirmed) => {
        if (!confirmed) return;

        const deletedCount = typeof window.deleteGroup === 'function'
            ? window.deleteGroup(targetObj, window.sceneryObjects, window.objectMeshes, window.scene)
            : 0;

        if (deletedCount > 0) {
            window.selectedObjects = [];
            window.selectedObject = null;

            const form = document.getElementById('properties-form');
            if (form) form.style.display = 'none';
            const noSel = document.getElementById('no-selection');
            if (noSel) noSel.style.display = 'block';

            updateGizmos();
            populateObjectList(window.sceneryObjects);

            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot('[3D] Deleted group: ' + groupName);
            }
            if (typeof window.markDirty === 'function') window.markDirty();
            if (typeof window.showNotification === 'function') {
                window.showNotification(`Deleted ${deletedCount} objects from group "${groupName}".`, 'success');
            }
        }
    });
}

export function handleDuplicateSelectedObjects() {
    const sources = Array.isArray(window.selectedObjects) ? [...window.selectedObjects] : [];
    if (sources.length === 0) return;

    const newlyCreated = [];

    sources.forEach(srcObj => {
        const nameResult = window.generateDuplicateName(srcObj, window.sceneryObjects, window.autoGroupCounter);
        if (nameResult.updatedCounter) {
            window.autoGroupCounter = nameResult.updatedCounter;
        }

        if (nameResult.renamedSourceName) {
            EntityNameService.renameObjectInScene(srcObj, nameResult.renamedSourceName, window.sceneryObjects, window.objectMeshes);
        }

        const newObj = JSON.parse(JSON.stringify(srcObj));
        newObj.UniqueName = nameResult.newName;
        newObj.globalPosition = {
            x: srcObj.globalPosition.x,
            y: srcObj.globalPosition.y + 50,
            z: srcObj.globalPosition.z
        };

        window.insertObjectIntoArray(window.sceneryObjects, srcObj, newObj, null);

        const newMesh = createObjectMesh(newObj);
        if (newMesh && window.scene) {
            window.scene.add(newMesh);
            window.objectMeshes.set(newObj.UniqueName, newMesh);
        }

        newlyCreated.push(newObj);
    });

    selectObject(newlyCreated);
    populateObjectList(window.sceneryObjects);

    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot('[3D] Duplicated ' + sources.length + ' objects');
    }
    if (typeof window.markDirty === 'function') window.markDirty();
    if (typeof window.showNotification === 'function') {
        window.showNotification(`Duplicated ${newlyCreated.length} object(s) (+50m Y).`, 'success');
    }
}

export function handleAddToGroup() {
    if (!window.selectedObject) return;
    showPrompt('Add to Group', 'Enter new group name (letters and numbers only):', (newGroup) => {
        if (!newGroup) return;
        const validation = EntityNameService.validateGroupName(newGroup);
        if (!validation.valid) {
            if (typeof window.showNotification === 'function') {
                window.showNotification(validation.message, 'error');
            }
            return;
        }
        const updatedObj = window.addObjectToGroup(window.selectedObject, newGroup.trim(), window.sceneryObjects);
        if (updatedObj) {
            selectObject(updatedObj);
            populateObjectList(window.sceneryObjects);
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot('[3D] Added to group: ' + newGroup.trim());
            }
            if (typeof window.markDirty === 'function') window.markDirty();
            if (typeof window.showNotification === 'function') {
                window.showNotification(`Added object to group "g-${newGroup.trim()}"`, 'success');
            }
        }
    });
}

export function handleRemoveFromGroup() {
    const target = window.selectedObject;
    if (!target) return;
    const parsed = EntityNameService.parseGroupName(target.UniqueName);
    if (!parsed.groupName) {
        if (typeof window.showNotification === 'function') {
            window.showNotification('Selected object is not in a group.', 'info');
        }
        return;
    }

    showConfirm('Ungroup Object', `Remove ${target.UniqueName} from group "g-${parsed.groupName}"?`, (confirmed) => {
        if (!confirmed) return;
        const updatedObj = window.removeObjectFromGroup(target, window.sceneryObjects);
        if (updatedObj) {
            selectObject(updatedObj);
            populateObjectList(window.sceneryObjects);
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot('[3D] Removed from group');
            }
            if (typeof window.markDirty === 'function') window.markDirty();
            if (typeof window.showNotification === 'function') {
                window.showNotification(`Ungrouped to "${updatedObj.UniqueName}"`, 'success');
            }
        }
    });
}

export function openRenameGroupFromUI() {
    if (!window.selectedObject) {
        if (typeof window.showNotification === 'function') window.showNotification('Please select an object first', 'error');
        return;
    }
    const parsed = EntityNameService.parseGroupName(window.selectedObject.UniqueName);
    if (!parsed.groupName) {
        if (typeof window.showNotification === 'function') window.showNotification('Selected object is not in a group', 'error');
        return;
    }
    if (typeof window.showRenameGroupModal === 'function') {
        window.showRenameGroupModal(window.selectedObject, window.sceneryObjects, () => {
            if (typeof window.showProperties === 'function' && window.selectedObject) {
                window.showProperties(window.selectedObject);
            }
        });
    }
}

export function openChangeGroupFromUI() {
    if (!window.selectedObject) {
        if (typeof window.showNotification === 'function') window.showNotification('Please select an object first', 'error');
        return;
    }
    if (typeof window.showChangeGroupModal === 'function') {
        window.showChangeGroupModal([window.selectedObject], window.sceneryObjects, () => {
            if (typeof window.showProperties === 'function' && window.selectedObject) {
                window.showProperties(window.selectedObject);
            }
        });
    }
}

export function handleRenameGroupMulti() {
    if (!window.selectedObjects || window.selectedObjects.length === 0) {
        if (typeof window.showNotification === 'function') window.showNotification('Please select objects first', 'error');
        return;
    }
    if (typeof window.showRenameGroupMultiModal === 'function') {
        window.showRenameGroupMultiModal(window.selectedObjects, window.sceneryObjects);
    }
}

export function handleChangeGroupMulti() {
    if (!window.selectedObjects || window.selectedObjects.length === 0) {
        if (typeof window.showNotification === 'function') window.showNotification('Please select objects first', 'error');
        return;
    }
    if (typeof window.showChangeGroupModal === 'function') {
        window.showChangeGroupModal(window.selectedObjects, window.sceneryObjects);
    }
}

export function handleSaveAsPrefabMulti() {
    if (!window.selectedObjects || window.selectedObjects.length === 0) {
        if (typeof window.showNotification === 'function') window.showNotification('Please select objects first', 'error');
        return;
    }
    if (typeof window.showSavePrefabModal === 'function') {
        window.showSavePrefabModal(window.selectedObjects);
    }
}

// Expose globally
window.showConfirm = showConfirm;
window.showPrompt = showPrompt;
window.closeModal = closeModal;
window.handleDeleteObject = handleDeleteObject;
window.handleDeleteSelectedObjects = handleDeleteSelectedObjects;
window.handleDeleteGroup = handleDeleteGroup;
window.handleDuplicateSelectedObjects = handleDuplicateSelectedObjects;
window.handleAddToGroup = handleAddToGroup;
window.handleRemoveFromGroup = handleRemoveFromGroup;
window.openRenameGroupFromUI = openRenameGroupFromUI;
window.openChangeGroupFromUI = openChangeGroupFromUI;
window.handleRenameGroupMulti = handleRenameGroupMulti;
window.handleChangeGroupMulti = handleChangeGroupMulti;
window.handleSaveAsPrefabMulti = handleSaveAsPrefabMulti;
