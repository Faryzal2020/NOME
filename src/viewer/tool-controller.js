// src/viewer/tool-controller.js - Centralized 3D viewport toolbar state, mutual exclusion, and gizmo management
import { EntityNameService } from '../entity-name-service.js';

const EXCLUSIVE_TOOL_BUTTONS = ['select', 'move', 'rotate', 'extender', 'groupextender'];

/**
 * Synchronizes toolbar button `.active` classes with current mode flags.
 * Defaults to highlighting the Select button when no transform/extender tool is active.
 */
export function syncToolbarActiveStates() {
    let activeTool = 'select';
    if (window.moveMode) activeTool = 'move';
    else if (window.rotateMode) activeTool = 'rotate';
    else if (window.extenderMode) activeTool = 'extender';
    else if (window.groupExtenderMode) activeTool = 'groupextender';

    EXCLUSIVE_TOOL_BUTTONS.forEach(tool => {
        const btn = document.querySelector(`.tool-btn[data-tool="${tool}"]`);
        if (btn) {
            if (tool === activeTool) btn.classList.add('active');
            else btn.classList.remove('active');
        }
    });

    const gridBtn = document.querySelector('.tool-btn[data-tool="grid"]');
    if (gridBtn && window.gridHelper) {
        if (window.gridHelper.visible) gridBtn.classList.add('active');
        else gridBtn.classList.remove('active');
    }
}

/**
 * Sets one of the mutually exclusive 3D tool modes cleanly without redundant arrow/gizmo flicker.
 * @param {'select'|'move'|'rotate'|'extender'|'groupextender'} mode
 * @returns {boolean} True if mode was activated
 */
export function setActiveToolMode(mode) {
    // Exit placement mode whenever switching to any viewport tool
    if (window.placementMode && typeof window.exitPlacementMode === 'function') {
        window.exitPlacementMode();
    }

    if (mode === 'groupextender') {
        if (!window.selectedObject) {
            if (typeof window.showNotification === 'function') {
                window.showNotification('Select an object belonging to a group first to use Group Extender.', 'info');
            }
            return false;
        }
        const parsed = EntityNameService.parseGroupName(window.selectedObject.UniqueName);
        if (!parsed.groupName) {
            if (typeof window.showNotification === 'function') {
                window.showNotification(`"${window.selectedObject.UniqueName}" is not in a group. Use Change Group or regular Extender first.`, 'error');
            }
            return false;
        }
    }

    window.moveMode = (mode === 'move');
    window.rotateMode = (mode === 'rotate');
    window.extenderMode = (mode === 'extender');
    window.groupExtenderMode = (mode === 'groupextender');

    syncToolbarActiveStates();
    updateGizmos();
    return true;
}

/**
 * Updates active TransformControls gizmo (Rotate or Move) or Directional Arrows based on current state.
 */
export function updateGizmos() {
    if (!Array.isArray(window.selectedObjects)) {
        window.selectedObjects = window.selectedObject ? [window.selectedObject] : [];
    }

    const activeTransform = window.rotateMode
        ? window.rotationControls
        : (window.moveMode ? window.translationControls : null);
    const inactiveTransform = window.rotateMode
        ? window.translationControls
        : window.rotationControls;

    if (activeTransform) {
        if (typeof window.removeDirectionalArrows === 'function' && window.scene && window.directionArrows) {
            window.removeDirectionalArrows(window.scene, window.directionArrows);
        }

        if (inactiveTransform) {
            inactiveTransform.detach();
            inactiveTransform.visible = false;
            inactiveTransform.enabled = false;
        }

        if (window.selectedObjects.length > 0 && window.pivotObject) {
            let sumX = 0, sumY = 0, sumZ = 0;
            window.selectedObjects.forEach(o => {
                sumX += o.globalPosition.x;
                sumY += o.globalPosition.y;
                sumZ += o.globalPosition.z;
            });
            const avgX = sumX / window.selectedObjects.length;
            const avgY = sumY / window.selectedObjects.length;
            const avgZ = sumZ / window.selectedObjects.length;

            window.pivotObject.position.set(-avgX, avgY, avgZ);
            const primaryObj = window.selectedObjects[0];
            const primaryMesh = window.objectMeshes ? window.objectMeshes.get(primaryObj ? primaryObj.UniqueName : '') : null;
            if (primaryMesh) {
                window.pivotObject.quaternion.copy(primaryMesh.quaternion);
            } else {
                window.pivotObject.quaternion.set(0, 0, 0, 1);
            }

            activeTransform.setSpace('local');
            activeTransform.attach(window.pivotObject);
            activeTransform.visible = true;
            activeTransform.enabled = true;
        } else {
            activeTransform.detach();
            activeTransform.visible = false;
            activeTransform.enabled = false;
        }
    } else {
        if (window.rotationControls) {
            window.rotationControls.detach();
            window.rotationControls.visible = false;
            window.rotationControls.enabled = false;
        }
        if (window.translationControls) {
            window.translationControls.detach();
            window.translationControls.visible = false;
            window.translationControls.enabled = false;
        }

        if (typeof window.updateDirectionalArrows === 'function') {
            window.updateDirectionalArrows();
        }
    }
}

export function toggleRotateMode(enabled) {
    if (enabled) {
        setActiveToolMode('rotate');
    } else if (window.rotateMode) {
        setActiveToolMode('select');
    } else {
        syncToolbarActiveStates();
    }
}

export function toggleMoveMode(enabled) {
    if (enabled) {
        setActiveToolMode('move');
    } else if (window.moveMode) {
        setActiveToolMode('select');
    } else {
        syncToolbarActiveStates();
    }
}

let toolbarInitialized = false;

export function initToolbarHandlers() {
    if (toolbarInitialized) return;
    toolbarInitialized = true;

    document.querySelectorAll('.tool-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tool = btn.dataset.tool;
            switch (tool) {
                case 'select':
                    setActiveToolMode('select');
                    break;
                case 'move':
                    toggleMoveMode(!window.moveMode);
                    break;
                case 'rotate':
                    toggleRotateMode(!window.rotateMode);
                    break;
                case 'grid':
                    if (window.gridHelper) {
                        window.gridHelper.visible = !window.gridHelper.visible;
                        syncToolbarActiveStates();
                    }
                    break;
                case 'reset':
                    if (window.camera && window.controls) {
                        window.camera.position.set(1000, 500, 1000);
                        window.controls.target.set(0, 0, 0);
                        if (typeof window.stopCameraDrift === 'function') {
                            window.stopCameraDrift();
                        } else {
                            window.controls.update();
                        }
                    }
                    break;
                case 'export':
                    if (typeof window.saveMissionToServer === 'function') {
                        window.saveMissionToServer();
                    }
                    break;
            }
        });
    });

    syncToolbarActiveStates();
}

// Expose globally
window.syncToolbarActiveStates = syncToolbarActiveStates;
window.setActiveToolMode = setActiveToolMode;
window.updateGizmos = updateGizmos;
window.toggleRotateMode = toggleRotateMode;
window.toggleMoveMode = toggleMoveMode;
window.initToolbarHandlers = initToolbarHandlers;
