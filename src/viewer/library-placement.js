// src/viewer/library-placement.js - Left-panel Scene/Library tabs, Base Objects & Prefabs browser, and 3D ghost placement
import { THREE } from '../three-globals.js';
import { EntityNameService } from '../entity-name-service.js';
import { OBJECT_TYPES, getObjectTypeDefinition } from './viewer-state.js';
import { createObjectMesh, disposeObjectMesh } from './mesh-builder.js';
import { populateObjectList, selectObject } from './selection-manager.js';
import { setActiveToolMode, toggleMoveMode } from './tool-controller.js';

function clearGhostGroup() {
    if (!window.ghostGroup) return;
    while (window.ghostGroup.children.length > 0) {
        const child = window.ghostGroup.children[0];
        window.ghostGroup.remove(child);
        disposeObjectMesh(child);
    }
}

export function switchLeftTab(tabName) {
    const tabs = ['scene', 'library'];
    tabs.forEach(t => {
        const btn = document.getElementById(`tab-${t}`);
        const content = document.getElementById(`tab-content-${t}`);
        if (!btn || !content) return;
        if (t === tabName) {
            btn.classList.add('border-[var(--text-accent)]', 'bg-[var(--bg-input)]', 'text-[var(--text-primary)]');
            btn.classList.remove('border-transparent', 'text-[var(--text-muted)]');
            content.classList.remove('hidden');
        } else {
            btn.classList.remove('border-[var(--text-accent)]', 'bg-[var(--bg-input)]', 'text-[var(--text-primary)]');
            btn.classList.add('border-transparent', 'text-[var(--text-muted)]');
            content.classList.add('hidden');
        }
    });

    if (tabName === 'library') {
        if (!window.libraryPrefabs || window.libraryPrefabs.length === 0) {
            fetchPrefabs();
        }
        const prefabTabBtn = document.getElementById('subtab-prefabs');
        const isPrefabs = prefabTabBtn && prefabTabBtn.classList.contains('border-[var(--text-accent)]');
        switchLibrarySubTab(isPrefabs ? 'prefabs' : 'objects');
    }
    if (tabName === 'scene') {
        exitPlacementMode();
    }
}

export function switchLibrarySubTab(subTabName) {
    const tabs = ['objects', 'prefabs'];
    tabs.forEach(t => {
        const btn = document.getElementById(`subtab-${t}`);
        if (!btn) return;
        if (t === subTabName) {
            btn.classList.add('border-[var(--text-accent)]', 'text-[var(--text-primary)]');
            btn.classList.remove('border-transparent', 'text-[var(--text-muted)]');
        } else {
            btn.classList.remove('border-[var(--text-accent)]', 'text-[var(--text-primary)]');
            btn.classList.add('border-transparent', 'text-[var(--text-muted)]');
        }
    });
    renderLibraryItems(subTabName);
}

export async function fetchPrefabs() {
    try {
        const res = await fetch('/api/prefab/list');
        const data = await res.json();
        if (data.prefabs) {
            window.libraryPrefabs = data.prefabs;
        }
        const prefabTabBtn = document.getElementById('subtab-prefabs');
        if (prefabTabBtn && prefabTabBtn.classList.contains('border-[var(--text-accent)]')) {
            renderLibraryItems('prefabs');
        }
    } catch (e) {
        console.error('Failed to fetch prefabs', e);
    }
}

export function renderLibraryItems(subTabName) {
    const container = document.getElementById('library-list');
    if (!container) return;
    container.innerHTML = '';

    const searchInput = document.getElementById('library-search-input');
    const query = (searchInput ? searchInput.value : '').trim().toLowerCase();

    if (subTabName === 'objects') {
        const types = Object.keys(OBJECT_TYPES).filter(t => t !== 'default' && t.toLowerCase().includes(query));
        types.forEach(type => {
            const el = document.createElement('div');
            el.className = 'library-item bg-[var(--bg-input)] border border-[var(--border-dark)] p-2 rounded cursor-pointer hover:border-[var(--text-accent)]';
            el.innerHTML = `<div class="text-sm font-semibold text-[var(--text-primary)]">${type}</div><div class="text-[10px] text-[var(--text-muted)]">Base Object</div>`;
            el.onclick = () => enterPlacementMode({ type: 'base', data: type });
            container.appendChild(el);
        });
    } else {
        const prefabs = (window.libraryPrefabs || []).filter(p => p.name.toLowerCase().includes(query));
        if (prefabs.length === 0) {
            container.innerHTML = '<div class="text-xs text-[var(--text-muted)] text-center py-4">No prefabs found</div>';
            return;
        }
        prefabs.forEach(prefab => {
            const el = document.createElement('div');
            el.className = 'library-item bg-[var(--bg-input)] border border-[var(--border-dark)] p-2 rounded cursor-pointer hover:border-[var(--text-accent)]';
            el.innerHTML = `<div class="text-sm font-semibold text-[var(--text-primary)]">${prefab.name}</div><div class="text-[10px] text-[var(--text-muted)]">${prefab.count} Objects</div>`;
            el.onclick = () => enterPlacementMode({ type: 'prefab', data: prefab });
            container.appendChild(el);
        });
    }
}

export function filterLibrary() {
    const prefabTabBtn = document.getElementById('subtab-prefabs');
    const isPrefabs = prefabTabBtn && prefabTabBtn.classList.contains('border-[var(--text-accent)]');
    renderLibraryItems(isPrefabs ? 'prefabs' : 'objects');
}

export function enterPlacementMode(item) {
    // Disable conflicting transform / extender modes first
    setActiveToolMode('select');

    window.placementMode = true;
    window.selectedLibraryItem = item;

    clearGhostGroup();

    const ghostMaterial = new THREE.MeshPhongMaterial({
        color: 0x00d4ff,
        transparent: true,
        opacity: 0.6,
        emissive: 0x00d4ff,
        emissiveIntensity: 0.5
    });

    if (item.type === 'base') {
        const tempObj = { type: item.data, globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } };
        const mesh = createObjectMesh(tempObj);
        mesh.traverse(child => {
            if (child.isMesh) {
                if (child.material && child.material.dispose) child.material.dispose();
                child.material = ghostMaterial.clone();
            }
        });
        const wireframe = mesh.children.find(c => c.type === 'LineSegments');
        if (wireframe) mesh.remove(wireframe);
        window.ghostGroup.add(mesh);
    } else if (item.type === 'prefab' && Array.isArray(item.data.objects) && item.data.objects.length > 0) {
        let cx = 0, cy = 0, cz = 0;
        item.data.objects.forEach(obj => {
            cx += obj.globalPosition.x;
            cy += obj.globalPosition.y;
            cz += obj.globalPosition.z;
        });
        cx /= item.data.objects.length;
        cy /= item.data.objects.length;
        cz /= item.data.objects.length;

        item.data.objects.forEach(obj => {
            const tempObj = JSON.parse(JSON.stringify(obj));
            tempObj.globalPosition.x -= cx;
            tempObj.globalPosition.y -= cy;
            tempObj.globalPosition.z -= cz;

            const mesh = createObjectMesh(tempObj);
            mesh.traverse(child => {
                if (child.isMesh) {
                    if (child.material && child.material.dispose) child.material.dispose();
                    child.material = ghostMaterial.clone();
                }
            });
            const wireframe = mesh.children.find(c => c.type === 'LineSegments');
            if (wireframe) mesh.remove(wireframe);
            window.ghostGroup.add(mesh);
        });
    }
    ghostMaterial.dispose();

    if (window.scene) window.scene.add(window.ghostGroup);

    // Determine depth plane at selected object or camera target
    const targetPos = new THREE.Vector3();
    if (window.selectedObjects && window.selectedObjects.length > 0) {
        const selMesh = window.objectMeshes.get(window.selectedObjects[0].UniqueName);
        if (selMesh) targetPos.copy(selMesh.position);
    } else if (window.controls && window.controls.target) {
        targetPos.copy(window.controls.target);
    } else if (window.camera) {
        const camDir = new THREE.Vector3();
        window.camera.getWorldDirection(camDir);
        targetPos.copy(window.camera.position).add(camDir.multiplyScalar(1000));
    }

    if (window.camera) {
        const planeNormal = new THREE.Vector3();
        window.camera.getWorldDirection(planeNormal);
        planeNormal.negate();
        window.placementPlane.setFromNormalAndCoplanarPoint(planeNormal, targetPos);
    }

    window.ghostGroup.position.copy(targetPos);
    if (window.renderer && window.renderer.domElement) {
        window.renderer.domElement.style.cursor = 'crosshair';
    }

    if (typeof window.showNotification === 'function') {
        window.showNotification(`Placement Mode: Press Esc to cancel, Click to place ${item.type === 'prefab' ? 'prefab' : 'object'}.`, 'info');
    }
}

export function exitPlacementMode() {
    if (!window.placementMode) return;
    window.placementMode = false;
    window.selectedLibraryItem = null;
    if (window.scene && window.ghostGroup) {
        window.scene.remove(window.ghostGroup);
    }
    clearGhostGroup();
    if (window.renderer && window.renderer.domElement) {
        window.renderer.domElement.style.cursor = 'default';
    }
}

export function placeLibraryItem(item, targetPos) {
    if (!Array.isArray(window.sceneryObjects)) return [];
    const createdObjects = [];
    const usedNames = new Set(window.sceneryObjects.map(o => o.UniqueName));

    if (item.type === 'base') {
        const typeDef = getObjectTypeDefinition(item.data);
        const uniqueName = EntityNameService.generateUniqueEntityName(item.data, null, window.sceneryObjects, usedNames);
        usedNames.add(uniqueName);

        const newObj = {
            UniqueName: uniqueName,
            type: item.data,
            _category: (typeDef && typeDef.category) ? typeDef.category.toLowerCase() : 'scenery',
            globalPosition: { x: -targetPos.x, y: targetPos.y, z: targetPos.z },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
            faction: '',
            indestructible: true
        };
        window.sceneryObjects.push(newObj);
        createdObjects.push(newObj);

        const mesh = createObjectMesh(newObj);
        if (mesh && window.scene) {
            window.scene.add(mesh);
            window.objectMeshes.set(newObj.UniqueName, mesh);
        }
    } else if (item.type === 'prefab' && Array.isArray(item.data.objects) && item.data.objects.length > 0) {
        let cx = 0, cy = 0, cz = 0;
        item.data.objects.forEach(obj => {
            cx += obj.globalPosition.x;
            cy += obj.globalPosition.y;
            cz += obj.globalPosition.z;
        });
        cx /= item.data.objects.length;
        cy /= item.data.objects.length;
        cz /= item.data.objects.length;

        const groupName = EntityNameService.generateUniqueGroupName(window.sceneryObjects, item.data.name || 'Prefab');

        item.data.objects.forEach(obj => {
            const newObj = JSON.parse(JSON.stringify(obj));
            newObj.globalPosition = {
                x: -targetPos.x + (obj.globalPosition.x - cx),
                y: targetPos.y + (obj.globalPosition.y - cy),
                z: targetPos.z + (obj.globalPosition.z - cz)
            };

            const parsed = EntityNameService.parseGroupName(obj.UniqueName || obj.type || 'Object');
            const baseName = parsed.baseName || obj.type || 'Object';
            const uniqueName = EntityNameService.generateUniqueEntityName(baseName, groupName, window.sceneryObjects, usedNames);
            usedNames.add(uniqueName);
            newObj.UniqueName = uniqueName;

            window.sceneryObjects.push(newObj);
            createdObjects.push(newObj);

            const mesh = createObjectMesh(newObj);
            if (mesh && window.scene) {
                window.scene.add(mesh);
                window.objectMeshes.set(newObj.UniqueName, mesh);
            }
        });
    }

    populateObjectList(window.sceneryObjects);

    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Placed ${item.type === 'prefab' ? 'Prefab' : 'Object'}: ${item.type === 'base' ? item.data : item.data.name}`);
    }
    if (typeof window.markDirty === 'function') window.markDirty();

    exitPlacementMode();

    if (createdObjects.length > 0) {
        selectObject(createdObjects);
        toggleMoveMode(true);
    }

    return createdObjects;
}

if (typeof window !== 'undefined') {
    window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && window.placementMode) {
            exitPlacementMode();
        }
    });
}

// Expose globally
window.switchLeftTab = switchLeftTab;
window.switchLibrarySubTab = switchLibrarySubTab;
window.fetchPrefabs = fetchPrefabs;
window.renderLibraryItems = renderLibraryItems;
window.filterLibrary = filterLibrary;
window.enterPlacementMode = enterPlacementMode;
window.exitPlacementMode = exitPlacementMode;
window.placeLibraryItem = placeLibraryItem;
