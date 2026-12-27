// src/viewer/circle-generator/circle-panel.js - Right-sidebar Circle Generator UI & live 3D preview
import { THREE } from '../../three-globals.js';
import './circle-math.js';

if (typeof window !== 'undefined') {
    window.generatorPreviewGroup = null;
    window.lastSelectedGeneratorItem = { category: 'base', name: 'Platform_flat' };
}

function getCameraTargetGameCoords() {
    if (window.controls && window.controls.target) {
        // Three.js X is negated relative to Game X (-gameX = threeX)
        return {
            x: Math.round(-window.controls.target.x),
            y: Math.round(window.controls.target.y),
            z: Math.round(window.controls.target.z)
        };
    }
    return { x: 0, y: 150, z: 0 };
}

export function clearLivePreview() {
    if (window.generatorPreviewGroup && window.scene) {
        window.scene.remove(window.generatorPreviewGroup);
        while (window.generatorPreviewGroup.children.length > 0) {
            const child = window.generatorPreviewGroup.children[0];
            window.generatorPreviewGroup.remove(child);
            if (typeof window.disposeObjectMesh === 'function') {
                window.disposeObjectMesh(child);
            } else if (child.traverse) {
                child.traverse(c => {
                    if (c.geometry && c.geometry.dispose) c.geometry.dispose();
                    if (c.material) {
                        const mats = Array.isArray(c.material) ? c.material : [c.material];
                        mats.forEach(m => m && m.dispose && m.dispose());
                    }
                });
            }
        }
    }
    window.generatorPreviewGroup = null;
}

export function populateItemSelect() {
    const catSelect = document.getElementById('gen-category');
    const itemSelect = document.getElementById('gen-item-select');
    if (!catSelect || !itemSelect) return;

    const category = catSelect.value;
    itemSelect.innerHTML = '';

    if (category === 'base') {
        const types = (window.OBJECT_TYPES && Object.keys(window.OBJECT_TYPES).length > 0)
            ? Object.keys(window.OBJECT_TYPES).filter(t => t !== 'default')
            : [];
        types.forEach(t => {
            const opt = document.createElement('option');
            opt.value = t;
            opt.textContent = t;
            if (window.lastSelectedGeneratorItem && window.lastSelectedGeneratorItem.category === 'base' && window.lastSelectedGeneratorItem.name === t) {
                opt.selected = true;
            }
            itemSelect.appendChild(opt);
        });
        if (!itemSelect.value && types.length > 0) itemSelect.value = types[0];
    } else {
        const prefabs = window.libraryPrefabs || [];
        if (prefabs.length === 0) {
            const opt = document.createElement('option');
            opt.value = '';
            opt.textContent = '-- No Prefabs Loaded --';
            itemSelect.appendChild(opt);
        } else {
            prefabs.forEach(p => {
                const opt = document.createElement('option');
                opt.value = p.name;
                opt.textContent = `${p.name} (${p.count} objs)`;
                if (window.lastSelectedGeneratorItem && window.lastSelectedGeneratorItem.category === 'prefab' && window.lastSelectedGeneratorItem.name === p.name) {
                    opt.selected = true;
                }
                itemSelect.appendChild(opt);
            });
        }
    }
}

export function autoDetectObjectWidth() {
    const catSelect = document.getElementById('gen-category');
    const itemSelect = document.getElementById('gen-item-select');
    const widthInput = document.getElementById('gen-object-width');
    if (!catSelect || !itemSelect || !widthInput) return;

    const category = catSelect.value;
    const selectedName = itemSelect.value;
    if (!selectedName) return;

    window.lastSelectedGeneratorItem = { category, name: selectedName };

    let recommendedWidth = 50;
    if (category === 'base') {
        const dim = (typeof window.getObjectTypeDefinition === 'function')
            ? window.getObjectTypeDefinition(selectedName)
            : (window.OBJECT_TYPES ? window.OBJECT_TYPES[selectedName] : null);
        if (dim) recommendedWidth = dim.x || dim.z || 50;
    } else {
        const found = (window.libraryPrefabs || []).find(p => p.name === selectedName);
        if (found && Array.isArray(found.objects) && found.objects.length > 0) {
            let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
            found.objects.forEach(o => {
                if (o.globalPosition) {
                    minX = Math.min(minX, o.globalPosition.x);
                    maxX = Math.max(maxX, o.globalPosition.x);
                    minZ = Math.min(minZ, o.globalPosition.z);
                    maxZ = Math.max(maxZ, o.globalPosition.z);
                }
            });
            const dx = maxX >= minX ? maxX - minX : 0;
            const dz = maxZ >= minZ ? maxZ - minZ : 0;
            recommendedWidth = Math.max(50, Math.round(Math.max(dx, dz)));
        }
    }

    widthInput.value = recommendedWidth;
}

function readGeneratorConfig() {
    const category = document.getElementById('gen-category')?.value || 'base';
    const itemSelectVal = document.getElementById('gen-item-select')?.value;
    let itemDataPayload = itemSelectVal || 'Platform_flat';
    if (category === 'prefab') {
        const prefabs = window.libraryPrefabs || [];
        itemDataPayload = prefabs.find(p => p.name === itemSelectVal) || { name: itemSelectVal, objects: [] };
    }

    return {
        amount: parseInt(document.getElementById('gen-amount')?.value, 10) || 12,
        objectWidth: parseFloat(document.getElementById('gen-object-width')?.value) || 50,
        ringRotation: parseFloat(document.getElementById('gen-ring-rotation')?.value) || 0,
        centerX: parseFloat(document.getElementById('gen-x')?.value) || 0,
        centerY: parseFloat(document.getElementById('gen-y')?.value) || 0,
        centerZ: parseFloat(document.getElementById('gen-z')?.value) || 0,
        offsetX: parseFloat(document.getElementById('gen-offset-x')?.value) || 0,
        offsetY: parseFloat(document.getElementById('gen-offset-y')?.value) || 0,
        offsetZ: parseFloat(document.getElementById('gen-offset-z')?.value) || 0,
        pitch: parseFloat(document.getElementById('gen-pitch')?.value) || 0,
        yaw: parseFloat(document.getElementById('gen-yaw')?.value) || 0,
        roll: parseFloat(document.getElementById('gen-roll')?.value) || 0,
        itemCategory: category,
        itemData: itemDataPayload,
        allObjects: window.sceneryObjects || []
    };
}

export function updateLivePreview() {
    clearLivePreview();
    const cfg = readGeneratorConfig();

    const baseRadius = window.calculateCircleRadius(cfg.amount, cfg.objectWidth);
    const totalRadius = Math.max(0, baseRadius + cfg.offsetZ);

    const infoEl = document.getElementById('gen-preview-info');
    if (infoEl) {
        infoEl.textContent = `Previewing ${cfg.amount} ${cfg.itemCategory === 'prefab' ? 'prefabs' : 'objects'} | Radius: ${totalRadius.toFixed(2)}m`;
    }

    const tempObjects = window.generateCircleObjects(cfg);

    if (THREE && window.scene) {
        window.generatorPreviewGroup = new THREE.Group();
        tempObjects.forEach(obj => {
            if (typeof window.createObjectMesh === 'function') {
                const mesh = window.createObjectMesh(obj);
                if (mesh) {
                    mesh.traverse(child => {
                        if (child.isMesh && child.material) {
                            const origMat = child.material;
                            child.material = origMat.clone();
                            origMat.dispose();
                            child.material.transparent = true;
                            child.material.opacity = 0.75;
                        }
                    });
                    window.generatorPreviewGroup.add(mesh);
                }
            }
        });
        window.scene.add(window.generatorPreviewGroup);
    }
}

export function openGeneratorPanel() {
    const panel = document.getElementById('generator-panel');
    const rightPanel = document.getElementById('right-panel');
    const toolBtn = document.querySelector('[data-tool="circle-generator"]');
    if (!panel) return;

    if (window.placementMode && typeof window.exitPlacementMode === 'function') {
        window.exitPlacementMode();
    }

    if (rightPanel) rightPanel.style.display = 'none';
    panel.style.display = 'flex';
    if (toolBtn) toolBtn.classList.add('active');

    if (window.selectedObject && window.selectedObject.globalPosition) {
        document.getElementById('gen-x').value = window.selectedObject.globalPosition.x;
        document.getElementById('gen-y').value = window.selectedObject.globalPosition.y;
        document.getElementById('gen-z').value = window.selectedObject.globalPosition.z;
    } else {
        const focusPos = getCameraTargetGameCoords();
        document.getElementById('gen-x').value = focusPos.x;
        document.getElementById('gen-y').value = focusPos.y;
        document.getElementById('gen-z').value = focusPos.z;
    }

    // Populate & show preview immediately for Base Objects, then refresh prefabs asynchronously if needed
    populateItemSelect();
    updateLivePreview();

    if (typeof window.fetchPrefabs === 'function' && (!window.libraryPrefabs || window.libraryPrefabs.length === 0)) {
        window.fetchPrefabs().then(() => {
            if (document.getElementById('gen-category')?.value === 'prefab') {
                populateItemSelect();
                updateLivePreview();
            }
        }).catch(() => {});
    }
}

export function closeGeneratorPanel() {
    const panel = document.getElementById('generator-panel');
    const rightPanel = document.getElementById('right-panel');
    const toolBtn = document.querySelector('[data-tool="circle-generator"]');

    if (panel) panel.style.display = 'none';
    if (rightPanel) rightPanel.style.display = 'flex';
    if (toolBtn) toolBtn.classList.remove('active');

    clearLivePreview();
}

export function saveGeneratedCircle() {
    if (!Array.isArray(window.sceneryObjects)) {
        window.sceneryObjects = [];
    }

    const cfg = readGeneratorConfig();
    const newObjects = window.generateCircleObjects(cfg);
    clearLivePreview();

    if (Array.isArray(newObjects) && newObjects.length > 0) {
        const groupName = newObjects[0]._generatedGroup;
        newObjects.forEach(p => {
            window.sceneryObjects.push(p);
            if (typeof window.createObjectMesh === 'function') {
                const mesh = window.createObjectMesh(p);
                if (mesh && window.scene) {
                    window.scene.add(mesh);
                    if (window.objectMeshes) {
                        window.objectMeshes.set(p.UniqueName, mesh);
                    }
                }
            }
        });

        if (typeof window.populateObjectList === 'function') {
            window.populateObjectList(window.sceneryObjects);
        }
        if (typeof window.takeSnapshot === 'function') {
            window.takeSnapshot(`[3D] Generated Circle: ${newObjects.length} objects (${groupName})`);
        }
        if (typeof window.selectObject === 'function') {
            window.selectObject(newObjects[0]);
        }
        if (typeof window.markDirty === 'function') window.markDirty();
        if (typeof window.showNotification === 'function') {
            window.showNotification(`Generated ${newObjects.length} objects in group "g-${groupName}"`, 'success');
        }
    }

    closeGeneratorPanel();
}

export function createGeneratorPanelUI() {
    if (document.getElementById('generator-panel')) return;

    const panelHTML = `
        <div id="generator-panel" style="display:none; width: 340px; min-width: 280px; flex-shrink: 0; height: 100%; background-color: var(--bg-panel); border-left: 1px solid var(--border-dark); box-shadow: var(--shadow-right-panel); flex-direction: column; z-index: 35;">
            <div id="generator-panel-header" style="display: flex; justify-content: space-between; align-items: center; padding: 14px 18px; background-color: var(--bg-surface); border-bottom: 1px solid var(--border-dark);">
                <h2 style="font-size: 14px; font-weight: 700; color: var(--text-accent); text-transform: uppercase; letter-spacing: 0.5px; margin: 0;">Circle Generator</h2>
                <button id="gen-close-btn" class="modal-close" style="background:none; border:none; color:var(--text-muted); font-size:20px; cursor:pointer;" title="Close Generator">×</button>
            </div>

            <div style="flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 12px;">
                <div class="property-group">
                    <h3>Object / Prefab Selection</h3>
                    <div class="property-field">
                        <label class="property-label">Category</label>
                        <select id="gen-category" class="property-input">
                            <option value="base" selected>Base Objects</option>
                            <option value="prefab">Prefabs</option>
                        </select>
                    </div>
                    <div class="property-field">
                        <label class="property-label">Item</label>
                        <select id="gen-item-select" class="property-input"></select>
                    </div>
                </div>

                <div class="property-group">
                    <h3>Ring Setup</h3>
                    <div class="property-field">
                        <label class="property-label">Number of Items</label>
                        <input type="number" id="gen-amount" class="property-input" value="12" min="3" max="100">
                    </div>
                    <div class="property-field">
                        <label class="property-label">Object Width (meters)</label>
                        <input type="number" id="gen-object-width" class="property-input" value="50" step="1" min="1">
                    </div>
                    <div class="property-field">
                        <label class="property-label">Ring Rotation (° Clockwise)</label>
                        <input type="number" id="gen-ring-rotation" class="property-input" value="0" step="5">
                    </div>
                </div>

                <div class="property-group">
                    <h3>Center Position</h3>
                    <div class="vector-inputs" style="display: flex; gap: 6px;">
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">X</span>
                            <input type="number" id="gen-x" class="property-input" value="0" step="50">
                        </div>
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">Y</span>
                            <input type="number" id="gen-y" class="property-input" value="150" step="10">
                        </div>
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">Z</span>
                            <input type="number" id="gen-z" class="property-input" value="0" step="50">
                        </div>
                    </div>
                    <button id="gen-use-selection" class="btn-secondary" style="margin-top: 8px; width: 100%; font-size: 11px; padding: 5px;">Use Selected / Focus Position</button>
                </div>

                <div class="property-group">
                    <h3>Local Transformation Offsets</h3>
                    <div style="display: flex; gap: 6px; margin-bottom: 8px;">
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">Offset X (Side)</span>
                            <input type="number" id="gen-offset-x" class="property-input" value="0" step="5">
                        </div>
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">Offset Y (Height)</span>
                            <input type="number" id="gen-offset-y" class="property-input" value="0" step="5">
                        </div>
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">Radial / Offset Z</span>
                            <input type="number" id="gen-offset-z" class="property-input" value="0" step="5">
                        </div>
                    </div>
                    <div style="display: flex; gap: 6px;">
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">Pitch (°)</span>
                            <input type="number" id="gen-pitch" class="property-input" value="0" step="5">
                        </div>
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">Yaw (°)</span>
                            <input type="number" id="gen-yaw" class="property-input" value="0" step="5">
                        </div>
                        <div style="flex: 1;">
                            <span class="property-label" style="font-size: 10px;">Roll (°)</span>
                            <input type="number" id="gen-roll" class="property-input" value="0" step="5">
                        </div>
                    </div>
                </div>
            </div>

            <div style="padding: 12px 14px; background-color: var(--bg-surface); border-top: 1px solid var(--border-dark); display: flex; flex-direction: column; gap: 8px;">
                <div id="gen-preview-info" style="font-size: 11px; color: #00d4ff; font-weight: 600; text-align: center;">
                    Previewing 12 objects | Radius: 95.49m
                </div>
                <div style="display: flex; gap: 8px;">
                    <button id="gen-cancel-btn" class="btn-secondary" style="flex: 1;">Cancel</button>
                    <button id="gen-save-btn" class="btn-primary" style="flex: 1;">Save Changes</button>
                </div>
            </div>
        </div>
    `;

    const container = document.getElementById('container');
    if (container) container.insertAdjacentHTML('beforeend', panelHTML);
    else document.body.insertAdjacentHTML('beforeend', panelHTML);

    document.getElementById('gen-close-btn').onclick = closeGeneratorPanel;
    document.getElementById('gen-cancel-btn').onclick = closeGeneratorPanel;
    document.getElementById('gen-save-btn').onclick = saveGeneratedCircle;

    document.getElementById('gen-category').addEventListener('change', () => {
        populateItemSelect();
        autoDetectObjectWidth();
        updateLivePreview();
    });

    document.getElementById('gen-item-select').addEventListener('change', () => {
        autoDetectObjectWidth();
        updateLivePreview();
    });

    const inputsToWatch = [
        'gen-amount', 'gen-object-width', 'gen-ring-rotation',
        'gen-x', 'gen-y', 'gen-z',
        'gen-offset-x', 'gen-offset-y', 'gen-offset-z',
        'gen-pitch', 'gen-yaw', 'gen-roll'
    ];
    inputsToWatch.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.addEventListener('input', updateLivePreview);
            el.addEventListener('change', updateLivePreview);
        }
    });

    document.getElementById('gen-use-selection').onclick = () => {
        if (window.selectedObject && window.selectedObject.globalPosition) {
            document.getElementById('gen-x').value = window.selectedObject.globalPosition.x;
            document.getElementById('gen-y').value = window.selectedObject.globalPosition.y;
            document.getElementById('gen-z').value = window.selectedObject.globalPosition.z;
        } else {
            const focusPos = getCameraTargetGameCoords();
            document.getElementById('gen-x').value = focusPos.x;
            document.getElementById('gen-y').value = focusPos.y;
            document.getElementById('gen-z').value = focusPos.z;
        }
        updateLivePreview();
    };
}

export function initPlatformGenerator() {
    const toolsBar = document.getElementById('tools-bar');
    if (!toolsBar) return;

    let btn = document.querySelector('[data-tool="circle-generator"]');
    if (!btn) {
        btn = document.createElement('button');
        btn.className = 'tool-btn';
        btn.title = 'Object & Prefab Circle Generator';
        btn.dataset.tool = 'circle-generator';
        btn.innerHTML = '⭕';
        const exportBtn = document.querySelector('[data-tool="export"]');
        if (exportBtn) toolsBar.insertBefore(btn, exportBtn);
        else toolsBar.appendChild(btn);
    }

    btn.onclick = () => {
        if (document.getElementById('generator-panel')?.style.display === 'flex') {
            closeGeneratorPanel();
        } else {
            openGeneratorPanel();
        }
    };

    const oldModal = document.getElementById('generator-modal');
    if (oldModal) oldModal.remove();

    createGeneratorPanelUI();
}

if (typeof window !== 'undefined') {
    window.initPlatformGenerator = initPlatformGenerator;
    window.createGeneratorPanelUI = createGeneratorPanelUI;
    window.populateItemSelect = populateItemSelect;
    window.openGeneratorPanel = openGeneratorPanel;
    window.openGeneratorModal = openGeneratorPanel;
    window.closeGeneratorPanel = closeGeneratorPanel;
    window.closeGeneratorModal = closeGeneratorPanel;
    window.clearLivePreview = clearLivePreview;
    window.updateLivePreview = updateLivePreview;
    window.saveGeneratedCircle = saveGeneratedCircle;
    window.handleGenerateSubmit = saveGeneratedCircle;
}
