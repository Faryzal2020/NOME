// src/viewer/mission-io.js - Mission loading, saving, dirty state tracking, export hint popup, and Undo/Redo sync
import { getAllMissionObjects, syncMissionDataCategories } from './viewer-state.js';
import { createObjectMesh, disposeObjectMesh } from './mesh-builder.js';
import { populateObjectList, selectObject, updateSceneStats, jumpToObject } from './selection-manager.js';
import { updateGizmos } from './tool-controller.js';

function getMissionFolderPaths(fullPath) {
    if (!fullPath) return { missionFolder: '-', baseMissionsFolder: '' };
    const sep = fullPath.includes('/') ? '/' : '\\';
    const lastSepIndex = Math.max(fullPath.lastIndexOf('\\'), fullPath.lastIndexOf('/'));
    if (lastSepIndex === -1) {
        return { missionFolder: fullPath, baseMissionsFolder: '' };
    }
    const missionFolder = fullPath.substring(0, lastSepIndex);
    const parentSepIndex = Math.max(missionFolder.lastIndexOf('\\'), missionFolder.lastIndexOf('/'));
    const baseMissionsFolder = parentSepIndex !== -1
        ? missionFolder.substring(0, parentSepIndex + 1)
        : missionFolder + sep;
    return { missionFolder, baseMissionsFolder };
}

export function updateMissionTitleUI() {
    const el = document.getElementById('current-mission-name');
    if (!el) return;
    const name = window.cleanMissionName || 'Mission';
    el.textContent = window.hasUnsavedChanges ? `${name} (Unsaved)` : name;
}

export function showExportHintIfNeeded() {
    if (localStorage.getItem('scenery_disable_all_popups') === 'true' ||
        localStorage.getItem('scenery_disable_export_hint') === 'true') {
        return;
    }
    const popup = document.getElementById('export-hint-popup');
    if (popup && window.hasUnsavedChanges) {
        popup.style.display = 'block';
    }
}

export function hideExportHint() {
    const popup = document.getElementById('export-hint-popup');
    if (popup) popup.style.display = 'none';
}

export function markDirty() {
    if (!window.hasUnsavedChanges) {
        window.hasUnsavedChanges = true;
        updateMissionTitleUI();
    }
    if (typeof window.updateSaveButtonState === 'function') {
        window.updateSaveButtonState();
    }
    showExportHintIfNeeded();
}

export function clearDirty() {
    window.hasUnsavedChanges = false;
    updateMissionTitleUI();
    if (typeof window.updateSaveButtonState === 'function') {
        window.updateSaveButtonState();
    }
    hideExportHint();
}

export function initExportHintPopup() {
    const disableAllBtn = document.getElementById('btn-export-hint-disable-all');
    const iknowBtn = document.getElementById('btn-export-hint-iknow');
    const okBtn = document.getElementById('btn-export-hint-ok');

    if (disableAllBtn) {
        disableAllBtn.onclick = () => {
            localStorage.setItem('scenery_disable_all_popups', 'true');
            hideExportHint();
        };
    }
    if (iknowBtn) {
        iknowBtn.onclick = () => {
            localStorage.setItem('scenery_disable_export_hint', 'true');
            hideExportHint();
        };
    }
    if (okBtn) {
        okBtn.onclick = () => hideExportHint();
    }
}

export async function fetchMissions() {
    try {
        const response = await fetch('/api/missions/list');
        const data = await response.json();

        if (data.basePath) {
            const currentPathEl = document.getElementById('current-path');
            if (currentPathEl) currentPathEl.textContent = data.basePath;

            const missionPathInput = document.getElementById('mission-path');
            if (missionPathInput) missionPathInput.value = data.basePath;
        }

        const dropdowns = [
            document.getElementById('mission-dropdown'),
            document.getElementById('settings-mission-dropdown')
        ];

        dropdowns.forEach(dropdown => {
            if (!dropdown) return;
            const firstOption = dropdown.options[0];
            dropdown.innerHTML = '';
            if (firstOption) dropdown.appendChild(firstOption);

            if (Array.isArray(data.missions)) {
                data.missions.forEach(mission => {
                    const option = document.createElement('option');
                    option.value = mission.path;
                    option.textContent = mission.name;
                    dropdown.appendChild(option);
                });
            }
        });
    } catch (error) {
        console.error('Error fetching missions:', error);
    }
}

export async function loadSelectedMission(path) {
    if (!path) return;
    if (typeof window.changeMission === 'function') {
        await window.changeMission(path);
        return;
    }

    try {
        const response = await fetch('/api/mission/path', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path })
        });
        if (response.ok) {
            window.location.reload();
        } else {
            const err = await response.json();
            if (typeof window.showNotification === 'function') {
                window.showNotification(`Failed to change mission: ${err.error}`, 'error');
            }
        }
    } catch (error) {
        console.error('Error changing mission:', error);
        if (typeof window.showNotification === 'function') {
            window.showNotification('Connection error while changing mission.', 'error');
        }
    }
}

function clearSceneMeshes() {
    if (window.objectMeshes && window.scene) {
        Array.from(window.objectMeshes.values()).forEach(mesh => {
            window.scene.remove(mesh);
            disposeObjectMesh(mesh);
        });
        window.objectMeshes.clear();
    }
}

export async function loadMissionData() {
    try {
        clearSceneMeshes();
        selectObject(null);

        if (window.currentMission) {
            window.missionData = window.currentMission;
        } else {
            const response = await fetch('/api/mission-file');
            if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
            window.missionData = await response.json();
            window.currentMission = window.missionData;
        }

        window.sceneryObjects = getAllMissionObjects(window.missionData);
        window._missionLoadedIn3D = true;

        const missionPath = window.missionData.path || 'Unknown';
        const missionName = missionPath.split(/[\\/]/).pop().replace('.json', '');
        window.cleanMissionName = missionName;
        clearDirty();

        const { baseMissionsFolder } = getMissionFolderPaths(missionPath);
        const currentPathEl = document.getElementById('current-path');
        if (currentPathEl && (!currentPathEl.textContent || currentPathEl.textContent === '-')) {
            currentPathEl.textContent = baseMissionsFolder;
        }
        const missionPathInput = document.getElementById('mission-path');
        if (missionPathInput && !missionPathInput.value) {
            missionPathInput.value = baseMissionsFolder;
        }

        console.log(`Loaded ${window.sceneryObjects.length} scenery objects`);

        populateObjectList(window.sceneryObjects);

        window.sceneryObjects.forEach(obj => {
            const mesh = createObjectMesh(obj);
            if (mesh && window.scene) {
                window.scene.add(mesh);
                window.objectMeshes.set(obj.UniqueName, mesh);
            }
        });

        const noSel = document.getElementById('no-selection');
        const propForm = document.getElementById('properties-form');
        if (noSel) noSel.style.display = 'block';
        if (propForm) propForm.style.display = 'none';

        updateGizmos();

        const loadingEl = document.getElementById('loading');
        if (loadingEl) loadingEl.style.display = 'none';

        // Deep-link support (?select= or ?focus=)
        const urlParams = new URLSearchParams(window.location.search);
        const focusName = urlParams.get('select') || urlParams.get('focus');
        if (focusName) {
            const obj = window.sceneryObjects.find(o => o.UniqueName === focusName);
            if (obj) setTimeout(() => jumpToObject(obj), 100);
        }
    } catch (error) {
        console.error('Error loading mission data:', error);
        const loadingEl = document.getElementById('loading');
        if (loadingEl) loadingEl.style.display = 'flex';
        const loadingTextEl = document.querySelector('.loading-text');
        if (loadingTextEl) {
            loadingTextEl.textContent = 'Error loading mission file. Use the dropdown to select a valid mission.';
            loadingTextEl.style.color = '#ff3232';
        }
        const missionNameEl = document.getElementById('current-mission-name');
        if (missionNameEl) {
            missionNameEl.textContent = 'Error';
            missionNameEl.style.color = '#ff3232';
        }
    }
}

export function exportMissionData() {
    syncMissionDataCategories();
    const dataStr = JSON.stringify(window.missionData, null, 4);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${window.cleanMissionName || 'mission'}_modified.json`;
    link.click();
    URL.revokeObjectURL(url);
}

export function saveMissionToServer() {
    // Commit open single-selection form edits silently before writing to server
    if (window.selectedObject &&
        document.getElementById('properties-form')?.style.display !== 'none' &&
        document.getElementById('prop-uniquename') &&
        typeof window.saveChanges === 'function') {
        const ok = window.saveChanges(true);
        if (ok === false) return; // Abort server save if form validation failed (e.g. duplicate UniqueName)
    }

    syncMissionDataCategories();

    fetch('/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(window.missionData, null, 4)
    })
        .then(response => response.json())
        .then(data => {
            if (data.success) {
                clearDirty();
                if (typeof window.showNotification === 'function') {
                    window.showNotification('Saved mission successfully to server disk!', 'success');
                }
            } else {
                if (typeof window.showNotification === 'function') {
                    window.showNotification('Error saving file: ' + (data.message || data.error), 'error');
                }
            }
        })
        .catch(error => {
            console.error('[Save] Network error:', error);
            if (typeof window.showConfirm === 'function') {
                window.showConfirm('Server Save Failed', 'Could not reach server. Download mission JSON file instead?', (yes) => {
                    if (yes) exportMissionData();
                });
            }
        });
}

export function initUndoRedoSync() {
    if (!window.appState) return;

    window.appState.addEventListener('state-restored', (e) => {
        if (!e.detail || !e.detail.mission) return;
        if (!window.scene || !window.objectMeshes) return;

        window.missionData = e.detail.mission;
        window.currentMission = e.detail.mission;
        window.sceneryObjects = getAllMissionObjects(e.detail.mission);

        clearSceneMeshes();
        window.selectedObjects = [];
        window.selectedObject = null;

        window.sceneryObjects.forEach(obj => {
            const mesh = createObjectMesh(obj);
            if (mesh) {
                window.scene.add(mesh);
                window.objectMeshes.set(obj.UniqueName, mesh);
            }
        });

        populateObjectList(window.sceneryObjects);
        updateSceneStats();

        const form = document.getElementById('properties-form');
        if (form) form.style.display = 'none';
        const noSel = document.getElementById('no-selection');
        if (noSel) noSel.style.display = 'block';

        updateGizmos();
    });
}

// Expose globally
window.updateMissionTitleUI = updateMissionTitleUI;
window.showExportHintIfNeeded = showExportHintIfNeeded;
window.hideExportHint = hideExportHint;
window.markDirty = markDirty;
window.clearDirty = clearDirty;
window.initExportHintPopup = initExportHintPopup;
window.fetchMissions = fetchMissions;
window.loadSelectedMission = loadSelectedMission;
window.loadSelectedMissionFromSettings = () => {
    const dropdown = document.getElementById('settings-mission-dropdown');
    if (dropdown && dropdown.value) {
        loadSelectedMission(dropdown.value);
    } else if (typeof window.showNotification === 'function') {
        window.showNotification('Please select a mission first.', 'error');
    }
};
window.loadMissionData = loadMissionData;
window.exportMissionData = exportMissionData;
window.saveMissionToServer = saveMissionToServer;
