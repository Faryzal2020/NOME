// src/viewer/selection-manager.js - Scene object list rendering, search filtering, stats counters, and selection state
import { EntityNameService } from '../entity-name-service.js';
import { updateGizmos, setActiveToolMode } from './tool-controller.js';

/**
 * Updates the left-panel and viewport object counters.
 * @param {number} [shownCount] - Number of currently displayed objects (defaults to total)
 */
export function updateSceneStats(shownCount) {
    const total = Array.isArray(window.sceneryObjects) ? window.sceneryObjects.length : 0;
    const shown = typeof shownCount === 'number' ? shownCount : total;

    const totalCountEl = document.getElementById('total-count');
    if (totalCountEl) totalCountEl.textContent = `Total: ${total}`;

    const filteredCountEl = document.getElementById('filtered-count');
    if (filteredCountEl) filteredCountEl.textContent = `Shown: ${shown}`;

    const objectsLoadedEl = document.getElementById('objects-loaded');
    if (objectsLoadedEl) objectsLoadedEl.textContent = total;
}

/**
 * Populates the left-panel object list.
 * Respects any active search query in #search-input when called with the full sceneryObjects array,
 * and keeps stats counters up to date.
 */
export function populateObjectList(objects, options = {}) {
    const listContainer = document.getElementById('object-list');
    const allObjs = Array.isArray(window.sceneryObjects) ? window.sceneryObjects : [];
    let displayObjects = Array.isArray(objects) ? objects : allObjs;

    // Respect active search query unless caller explicitly passed a pre-filtered list
    if (!options.preFiltered) {
        const searchInput = document.getElementById('search-input');
        const query = searchInput ? searchInput.value.trim().toLowerCase() : '';
        if (query && displayObjects === allObjs) {
            displayObjects = allObjs.filter(obj =>
                (obj.UniqueName || '').toLowerCase().includes(query) ||
                (obj.type || '').toLowerCase().includes(query)
            );
        }
    }

    updateSceneStats(displayObjects.length);

    if (!listContainer) return;
    listContainer.innerHTML = '';

    const selectedNames = new Set((window.selectedObjects || []).map(o => o.UniqueName));

    displayObjects.forEach(obj => {
        const item = document.createElement('div');
        item.className = 'object-item' + (selectedNames.has(obj.UniqueName) ? ' selected' : '');
        item.dataset.uniqueName = obj.UniqueName;

        const pos = obj.globalPosition || { x: 0, y: 0, z: 0 };
        item.innerHTML = `
            <div class="object-item-name">${obj.UniqueName}</div>
            <div class="object-item-type">Type: ${obj.type}</div>
            <div class="object-item-coords">
                (${pos.x.toFixed(1)}, ${pos.y.toFixed(1)}, ${pos.z.toFixed(1)})
            </div>
            <button class="jump-btn" data-uniquename="${obj.UniqueName}">Jump</button>
        `;

        item.addEventListener('click', (e) => {
            if (!e.target.classList.contains('jump-btn')) {
                selectObject(obj, e.shiftKey);
            }
        });

        const jumpBtn = item.querySelector('.jump-btn');
        if (jumpBtn) {
            jumpBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                jumpToObject(obj, e.shiftKey);
            });
        }

        listContainer.appendChild(item);
    });
}

/**
 * Selects one or more objects, updates 3D highlights, properties panel, and gizmos.
 */
export function selectObject(obj, addMulti = false) {
    if (!Array.isArray(window.selectedObjects)) {
        window.selectedObjects = [];
    }

    if (!obj) {
        window.selectedObjects = [];
        window.selectedObject = null;
    } else if (Array.isArray(obj)) {
        window.selectedObjects = [...obj];
        window.selectedObject = obj[0] || null;
    } else if (addMulti) {
        const idx = window.selectedObjects.findIndex(o => o.UniqueName === obj.UniqueName);
        if (idx !== -1) {
            if (window.selectedObjects.length > 1) {
                window.selectedObjects.splice(idx, 1);
            }
        } else {
            window.selectedObjects.push(obj);
        }
        window.selectedObject = window.selectedObjects[0] || null;
    } else {
        window.selectedObjects = [obj];
        window.selectedObject = obj;
    }

    // If Group Extender mode is active, verify the new primary selection is still in a group
    if (window.groupExtenderMode) {
        const hasGroup = window.selectedObject && EntityNameService.parseGroupName(window.selectedObject.UniqueName).groupName !== null;
        if (!hasGroup) {
            setActiveToolMode('select');
            if (window.selectedObject && typeof window.showNotification === 'function') {
                window.showNotification('Exited Group Extender: selected object is not in a group.', 'info');
            }
        }
    }

    const selectedNames = new Set(window.selectedObjects.map(o => o.UniqueName));

    // Update UI list selection
    document.querySelectorAll('.object-item').forEach(item => {
        if (selectedNames.has(item.dataset.uniqueName)) {
            item.classList.add('selected');
        } else {
            item.classList.remove('selected');
        }
    });

    // Highlight in 3D
    if (window.objectMeshes) {
        window.objectMeshes.forEach((mesh, name) => {
            const isSelected = selectedNames.has(name);
            const intensity = isSelected ? 0.8 : 0.2;
            const opacity = isSelected ? 1.0 : 0.85;

            if (typeof mesh.traverse === 'function') {
                mesh.traverse(child => {
                    if (child.isMesh && child.material) {
                        child.material.emissiveIntensity = intensity;
                        child.material.opacity = opacity;
                    }
                });
            }
        });
    }

    // Update properties panel
    if (window.selectedObjects.length === 0) {
        const noSel = document.getElementById('no-selection');
        const propForm = document.getElementById('properties-form');
        if (noSel) noSel.style.display = 'block';
        if (propForm) propForm.style.display = 'none';
    } else if (window.selectedObjects.length === 1) {
        if (typeof window.showProperties === 'function') {
            window.showProperties(window.selectedObjects[0]);
        }
    } else {
        if (typeof window.showMultiProperties === 'function') {
            window.showMultiProperties(window.selectedObjects);
        }
    }

    updateGizmos();
}

export function jumpToObject(obj, addMulti = false) {
    if (!obj || !window.objectMeshes) return;
    const mesh = window.objectMeshes.get(obj.UniqueName);
    if (mesh && window.camera && window.controls) {
        const pos = mesh.position;
        const distance = 200;

        window.camera.position.set(pos.x + distance, pos.y + distance, pos.z + distance);
        window.controls.target.copy(pos);
        if (typeof window.stopCameraDrift === 'function') {
            window.stopCameraDrift();
        } else {
            window.controls.update();
        }
        selectObject(obj, addMulti);
    }
}

export function selectObjectByName(uniqueName) {
    const safeObjects = Array.isArray(window.sceneryObjects) ? window.sceneryObjects : [];
    const obj = safeObjects.find(o => o.UniqueName === uniqueName);
    if (obj) {
        selectObject(obj, false);
        jumpToObject(obj, false);
    }
}

export function handleSelectGroup() {
    if (!window.selectedObject) return;
    const parsed = EntityNameService.parseGroupName(window.selectedObject.UniqueName);
    if (!parsed || !parsed.groupName) return;

    const groupObjects = EntityNameService.getObjectsInGroup(parsed.groupName, window.sceneryObjects);
    if (groupObjects.length > 0) {
        selectObject(groupObjects);
        if (typeof window.showNotification === 'function') {
            window.showNotification(`Selected group "${parsed.groupName}" (${groupObjects.length} objects)`, 'info');
        }
    }
}

let searchInitialized = false;
export function initSearchFilter() {
    if (searchInitialized) return;
    const searchInput = document.getElementById('search-input');
    if (!searchInput) return;
    searchInitialized = true;

    searchInput.addEventListener('input', (e) => {
        const query = e.target.value.trim().toLowerCase();
        const allObjs = Array.isArray(window.sceneryObjects) ? window.sceneryObjects : [];
        const filtered = query
            ? allObjs.filter(obj =>
                (obj.UniqueName || '').toLowerCase().includes(query) ||
                (obj.type || '').toLowerCase().includes(query)
            )
            : allObjs;

        populateObjectList(filtered, { preFiltered: true });
    });
}

// Expose globally
window.updateSceneStats = updateSceneStats;
window.populateObjectList = populateObjectList;
window.selectObject = selectObject;
window.jumpToObject = jumpToObject;
window.selectObjectByName = selectObjectByName;
window.handleSelectGroup = handleSelectGroup;
window.initSearchFilter = initSearchFilter;
