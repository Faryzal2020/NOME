// src/viewer/index.js - Orchestrator entry point for the 3D Scenery Viewer modules
import './viewer-state.js';
import './mesh-builder.js';
import './tool-controller.js';
import './selection-manager.js';
import './properties-panel.js';
import './object-actions.js';
import './extend-tools.js';
import './library-placement.js';
import './mission-io.js';
import './settings-modal.js';
import './scene-viewport.js';

import { fetchObjectTypes } from './viewer-state.js';
import { initThreeJS } from './scene-viewport.js';
import { initSearchFilter } from './selection-manager.js';
import { ensureActionDialogDOM } from './object-actions.js';
import { ensureExtendModalsDOM } from './extend-tools.js';
import { fetchMissions, loadMissionData, loadSelectedMission, initUndoRedoSync } from './mission-io.js';
import { initSettingsModal } from './settings-modal.js';

let viewerBootstrapped = false;

export async function bootstrapSceneryViewer() {
    if (viewerBootstrapped) return;
    viewerBootstrapped = true;

    ensureActionDialogDOM();
    ensureExtendModalsDOM();
    initSearchFilter();
    initSettingsModal();
    initUndoRedoSync();

    // Initialize 3D Engine
    initThreeJS();

    // Load object definitions from server first so meshes render with authored specs
    await fetchObjectTypes();
    fetchMissions();
    loadMissionData();

    const headerLoadBtn = document.getElementById('btn-change-mission-header');
    if (headerLoadBtn) {
        headerLoadBtn.addEventListener('click', () => {
            const dropdown = document.getElementById('mission-dropdown');
            if (dropdown) loadSelectedMission(dropdown.value);
        });
    }
}

if (typeof window !== 'undefined') {
    window.bootstrapSceneryViewer = bootstrapSceneryViewer;
    window.addEventListener('load', () => {
        bootstrapSceneryViewer();
    });
}
