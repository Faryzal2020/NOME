// platform-generator.js - Object & Prefab Circle Generator with Live Real-Time Preview & 6-DOF Offsets

/**
 * Helper: Convert degrees to radians
 */
function degToRad(deg) {
    return deg * Math.PI / 180.0;
}

/**
 * Helper: Convert radians to degrees
 */
function radToDeg(rad) {
    return rad * 180.0 / Math.PI;
}

/**
 * Helper: Normalize angle to [0, 360) range
 */
function normalizeAngle(deg) {
    let a = deg % 360;
    if (a < 0) a += 360;
    return a;
}

/**
 * Convert Euler angles to Quaternion (Unity ZXY intrinsic rotation order)
 */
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

/**
 * Rotate 3D vector by quaternion
 */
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

/**
 * Multiply two quaternions q1 * q2
 */
function multiplyQuaternions(q1, q2) {
    return {
        x: q1.w * q2.x + q1.x * q2.w + q1.y * q2.z - q1.z * q2.y,
        y: q1.w * q2.y - q1.x * q2.z + q1.y * q2.w + q1.z * q2.x,
        z: q1.w * q2.z + q1.x * q2.y - q1.y * q2.x + q1.z * q2.w,
        w: q1.w * q2.w - q1.x * q2.x - q1.y * q2.y - q1.z * q2.z
    };
}

/**
 * Calculates required radius for a ring of objects touching edge-to-edge
 */
function calculateCircleRadius(numPlatforms, objectWidth = 50) {
    if (numPlatforms < 3) return objectWidth;
    const anglePerPlatform = (2 * Math.PI) / numPlatforms;
    return objectWidth / anglePerPlatform;
}
if (typeof window !== 'undefined') window.calculateCircleRadius = calculateCircleRadius;

/**
 * Generates a unique group name in the format "g-[name][number]"
 */
function generateUniqueGroupName(arg1, arg2 = "CircleGroup") {
    let allObjects = [];
    let baseName = "CircleGroup";

    if (Array.isArray(arg1)) {
        allObjects = arg1;
        if (typeof arg2 === 'string' && arg2.trim() !== '') baseName = arg2;
    } else if (typeof arg1 === 'string' && arg1.trim() !== '') {
        baseName = arg1;
        if (Array.isArray(arg2)) allObjects = arg2;
    } else if (typeof window !== 'undefined' && Array.isArray(window.sceneryObjects)) {
        allObjects = window.sceneryObjects;
    }

    // Group names cannot contain underscores because group names are defined as the text between g- and the first underscore.
    // Sanitize baseName by removing g- prefix and any underscores.
    let sanitizedBase = baseName.replace(/^g-/, '').replace(/_/g, '');
    if (!sanitizedBase || sanitizedBase.trim() === '') {
        sanitizedBase = 'CircleGroup';
    }

    const usedGroupNames = new Set();
    const safeObjects = Array.isArray(allObjects) ? allObjects : [];

    safeObjects.forEach(obj => {
        if (obj && obj.UniqueName) {
            const pFunc = (typeof window !== 'undefined' && window.parseGroupName) ? window.parseGroupName : null;
            if (pFunc) {
                const parsed = pFunc(obj.UniqueName);
                if (parsed && parsed.groupName) {
                    usedGroupNames.add(parsed.groupName);
                }
            } else {
                const match = obj.UniqueName.match(/^g-([^_]+)_/);
                if (match) usedGroupNames.add(match[1]);
            }
        }
    });

    const numberMatch = sanitizedBase.match(/^(.+?)(\d+)$/);
    let actualBase = numberMatch ? numberMatch[1] : sanitizedBase;
    let counter = numberMatch ? parseInt(numberMatch[2], 10) + 1 : 1;

    let candidate = `${actualBase}${counter}`;
    while (usedGroupNames.has(candidate)) {
        counter++;
        candidate = `${actualBase}${counter}`;
    }

    return candidate;
}
if (typeof window !== 'undefined') window.generateUniqueGroupName = generateUniqueGroupName;

/**
 * Generates the array of objects / prefabs in a circular ring
 */
function generateCircleObjects(config) {
    const {
        amount = 12,
        centerX = 0,
        centerY = 150,
        centerZ = 0,
        objectWidth = 50,
        itemCategory = 'base', // 'base' or 'prefab'
        itemData = 'Platform_flat', // type string for base, or prefab object { name, objects }
        ringRotation = 0,
        offsetX = 0,
        offsetY = 0,
        offsetZ = 0, // radial offset
        pitch = 0,
        yaw = 0,
        roll = 0,
        allObjects
    } = config;

    const numAmount = parseInt(amount, 10) || 12;
    const calcRadius = (typeof window !== 'undefined' && window.calculateCircleRadius) ? window.calculateCircleRadius : calculateCircleRadius;
    const baseRadius = calcRadius(numAmount, parseFloat(objectWidth) || 50);
    const radius = Math.max(0, baseRadius + (parseFloat(offsetZ) || 0));
    const angleStep = (2 * Math.PI) / numAmount;
    const rotationRad = ((parseFloat(ringRotation) || 0) * Math.PI) / 180;

    const safeObjects = Array.isArray(allObjects) ? allObjects : ((typeof window !== 'undefined' && Array.isArray(window.sceneryObjects)) ? window.sceneryObjects : []);
    const genFunc = (typeof window !== 'undefined' && window.generateUniqueGroupName) ? window.generateUniqueGroupName : generateUniqueGroupName;

    const baseGroupName = (itemCategory === 'prefab' && itemData && itemData.name) 
        ? itemData.name 
        : (typeof itemData === 'string' ? itemData : "CircleGroup");
    
    const groupName = genFunc(safeObjects, baseGroupName);
    const generatedList = [];

    const localOffX = parseFloat(offsetX) || 0;
    const localOffY = parseFloat(offsetY) || 0;
    const localPitch = parseFloat(pitch) || 0;
    const localYaw = parseFloat(yaw) || 0;
    const localRoll = parseFloat(roll) || 0;

    for (let i = 0; i < numAmount; i++) {
        // Angle in radians (clockwise positive)
        const angle = (i * angleStep) - rotationRad;
        const ringNodeX = centerX + radius * Math.cos(angle);
        const ringNodeZ = centerZ + radius * Math.sin(angle);
        const ringNodeY = centerY + localOffY;

        // Base facing heading towards ring center (270 - angle_in_deg)
        const baseFacingYaw = normalizeAngle(270 - (angle * 180 / Math.PI));
        const combinedYaw = normalizeAngle(baseFacingYaw + localYaw);

        const baseHeadingQuat = eulerToQuaternion(0, baseFacingYaw, 0);
        const nodeQuat = eulerToQuaternion(localPitch, combinedYaw, localRoll);

        // Apply local X offset (relative to base heading)
        const sideOffset = rotateVectorByQuaternion({ x: localOffX, y: 0, z: 0 }, baseHeadingQuat);
        const finalNodePos = {
            x: parseFloat((ringNodeX + sideOffset.x).toFixed(6)),
            y: parseFloat((ringNodeY + sideOffset.y).toFixed(6)),
            z: parseFloat((ringNodeZ + sideOffset.z).toFixed(6))
        };

        if (itemCategory === 'prefab' && itemData && Array.isArray(itemData.objects) && itemData.objects.length > 0) {
            // Calculate centroid of prefab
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

                const uniqueName = `g-${groupName}_${objDef.type || 'obj'}_n${i + 1}_i${objIdx + 1}`;

                const platform = {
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
                };

                generatedList.push(platform);
            });
        } else {
            // Base single object placement
            const baseType = (typeof itemData === 'string' && itemData.trim() !== '') ? itemData : 'Platform_flat';
            const uniqueName = `g-${groupName}_${baseType}_${i + 1}`;

            const platform = {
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
            };

            generatedList.push(platform);
        }
    }

    return generatedList;
}
if (typeof window !== 'undefined') window.generateCircleObjects = generateCircleObjects;

// Legacy alias wrapper for backwards compatibility
function generateCirclePlatforms(config) {
    return generateCircleObjects({
        ...config,
        itemCategory: 'base',
        itemData: 'Platform_flat',
        offsetZ: config.distanceOffset || 0
    });
}
if (typeof window !== 'undefined') window.generateCirclePlatforms = generateCirclePlatforms;


// =========================================================================
// UI Right Sidebar Panel & Live Real-Time Preview Handling
// =========================================================================

if (typeof window !== 'undefined') {
    window.generatorPreviewGroup = null;
    window.lastSelectedGeneratorItem = { category: 'base', name: 'Platform_flat' };
}

/**
 * Initialize Platform / Circle Generator UI
 */
function initPlatformGenerator() {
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
        if (exportBtn) {
            toolsBar.insertBefore(btn, exportBtn);
        } else {
            toolsBar.appendChild(btn);
        }
    }

    btn.onclick = () => {
        if (document.getElementById('generator-panel')?.style.display === 'flex') {
            closeGeneratorPanel();
        } else {
            openGeneratorPanel();
        }
    };

    // Remove legacy modal if present
    const oldModal = document.getElementById('generator-modal');
    if (oldModal) oldModal.remove();

    if (!document.getElementById('generator-panel')) {
        createGeneratorPanelUI();
    }
}
if (typeof window !== 'undefined') window.initPlatformGenerator = initPlatformGenerator;

/**
 * Create the Right Sidebar Generator Panel in DOM
 */
function createGeneratorPanelUI() {
    const panelHTML = `
        <div id="generator-panel" style="display:none; width: 340px; min-width: 280px; flex-shrink: 0; height: 100%; background-color: var(--bg-panel); border-left: 1px solid var(--border-dark); box-shadow: var(--shadow-right-panel); flex-direction: column; z-index: 35;">
            <div id="panel-header" style="display: flex; justify-content: space-between; align-items: center; padding: 14px 18px; background-color: var(--bg-surface); border-bottom: 1px solid var(--border-dark);">
                <h2 style="font-size: 14px; font-weight: 700; color: var(--text-accent); text-transform: uppercase; letter-spacing: 0.5px; margin: 0;">Circle Generator</h2>
                <button id="gen-close-btn" class="modal-close" style="background:none; border:none; color:var(--text-muted); font-size:20px; cursor:pointer;" title="Close Generator">×</button>
            </div>

            <div style="flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 12px;">
                <!-- Object / Prefab Selection -->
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

                <!-- Ring Configuration -->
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

                <!-- Center Position -->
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

                <!-- 6-DOF Local Offsets -->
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

            <!-- Preview Info & Actions Footer -->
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
    if (container) {
        container.insertAdjacentHTML('beforeend', panelHTML);
    } else {
        document.body.insertAdjacentHTML('beforeend', panelHTML);
    }

    // Attach event listeners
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
        } else if (window.controls && window.controls.target) {
            document.getElementById('gen-x').value = Math.round(window.controls.target.x);
            document.getElementById('gen-y').value = Math.round(window.controls.target.y);
            document.getElementById('gen-z').value = Math.round(window.controls.target.z);
        }
        updateLivePreview();
    };
}
if (typeof window !== 'undefined') window.createGeneratorPanelUI = createGeneratorPanelUI;

/**
 * Populate item dropdown list based on selected category (Base Objects vs Prefabs)
 */
function populateItemSelect() {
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

/**
 * Auto-detect recommended Object Width based on OBJECT_TYPES dimensions or prefabs
 */
function autoDetectObjectWidth() {
    const catSelect = document.getElementById('gen-category');
    const itemSelect = document.getElementById('gen-item-select');
    const widthInput = document.getElementById('gen-object-width');
    if (!catSelect || !itemSelect || !widthInput) return;

    const category = catSelect.value;
    const selectedName = itemSelect.value;
    if (!selectedName) return;

    // Remember user's selection
    window.lastSelectedGeneratorItem = { category: category, name: selectedName };

    let recommendedWidth = 50;

    if (category === 'base') {
        const dim = (typeof window.getObjectTypeDefinition === 'function') ? window.getObjectTypeDefinition(selectedName) : (window.OBJECT_TYPES ? window.OBJECT_TYPES[selectedName] : null);
        if (dim) {
            recommendedWidth = dim.x || dim.z || 50;
        }
    } else {
        const prefabs = window.libraryPrefabs || [];
        const found = prefabs.find(p => p.name === selectedName);
        if (found && Array.isArray(found.objects) && found.objects.length > 0) {
            let minX = Infinity, maxX = -Infinity;
            let minZ = Infinity, maxZ = -Infinity;
            found.objects.forEach(o => {
                if (o.globalPosition) {
                    minX = Math.min(minX, o.globalPosition.x);
                    maxX = Math.max(maxX, o.globalPosition.x);
                    minZ = Math.min(minZ, o.globalPosition.z);
                    maxZ = Math.max(maxZ, o.globalPosition.z);
                }
            });
            const dx = (maxX >= minX) ? (maxX - minX) : 0;
            const dz = (maxZ >= minZ) ? (maxZ - minZ) : 0;
            recommendedWidth = Math.max(50, Math.round(Math.max(dx, dz)));
        }
    }

    widthInput.value = recommendedWidth;
}

/**
 * Open the Right Sidebar Generator Panel and activate Live Preview
 */
function openGeneratorPanel() {
    const panel = document.getElementById('generator-panel');
    const rightPanel = document.getElementById('right-panel');
    const toolBtn = document.querySelector('[data-tool="circle-generator"]');

    if (panel) {
        if (rightPanel) rightPanel.style.display = 'none';
        panel.style.display = 'flex';
        if (toolBtn) toolBtn.classList.add('active');

        // Pre-fill position from selection
        if (window.selectedObject && window.selectedObject.globalPosition) {
            document.getElementById('gen-x').value = window.selectedObject.globalPosition.x;
            document.getElementById('gen-y').value = window.selectedObject.globalPosition.y;
            document.getElementById('gen-z').value = window.selectedObject.globalPosition.z;
        } else if (window.controls && window.controls.target) {
            document.getElementById('gen-x').value = Math.round(window.controls.target.x);
            document.getElementById('gen-y').value = Math.round(window.controls.target.y);
            document.getElementById('gen-z').value = Math.round(window.controls.target.z);
        }

        // Fetch prefabs if not loaded yet
        if (typeof window.fetchPrefabs === 'function' && (!window.libraryPrefabs || window.libraryPrefabs.length === 0)) {
            window.fetchPrefabs().then(() => {
                populateItemSelect();
                updateLivePreview();
            });
        } else {
            populateItemSelect();
            updateLivePreview();
        }
    }
}
if (typeof window !== 'undefined') window.openGeneratorPanel = openGeneratorPanel;
if (typeof window !== 'undefined') window.openGeneratorModal = openGeneratorPanel; // Legacy alias

/**
 * Close the Right Sidebar Generator Panel and clear Live Preview
 */
function closeGeneratorPanel() {
    const panel = document.getElementById('generator-panel');
    const rightPanel = document.getElementById('right-panel');
    const toolBtn = document.querySelector('[data-tool="circle-generator"]');

    if (panel) panel.style.display = 'none';
    if (rightPanel) rightPanel.style.display = 'flex';
    if (toolBtn) toolBtn.classList.remove('active');

    clearLivePreview();
}
if (typeof window !== 'undefined') window.closeGeneratorPanel = closeGeneratorPanel;
if (typeof window !== 'undefined') window.closeGeneratorModal = closeGeneratorPanel; // Legacy alias

/**
 * Clear temporary preview objects from scene
 */
function clearLivePreview() {
    if (window.generatorPreviewGroup && window.scene) {
        window.scene.remove(window.generatorPreviewGroup);
        // Clear children
        while (window.generatorPreviewGroup.children.length > 0) {
            const child = window.generatorPreviewGroup.children[0];
            window.generatorPreviewGroup.remove(child);
            if (child.geometry) child.geometry.dispose();
        }
    }
    window.generatorPreviewGroup = null;
}
if (typeof window !== 'undefined') window.clearLivePreview = clearLivePreview;

/**
 * Live update 3D preview meshes as form input values change
 */
function updateLivePreview() {
    clearLivePreview();

    const category = document.getElementById('gen-category')?.value || 'base';
    const itemSelectVal = document.getElementById('gen-item-select')?.value;
    const amount = parseInt(document.getElementById('gen-amount')?.value, 10) || 12;
    const objectWidth = parseFloat(document.getElementById('gen-object-width')?.value) || 50;
    const ringRotation = parseFloat(document.getElementById('gen-ring-rotation')?.value) || 0;

    const x = parseFloat(document.getElementById('gen-x')?.value) || 0;
    const y = parseFloat(document.getElementById('gen-y')?.value) || 0;
    const z = parseFloat(document.getElementById('gen-z')?.value) || 0;

    const offsetX = parseFloat(document.getElementById('gen-offset-x')?.value) || 0;
    const offsetY = parseFloat(document.getElementById('gen-offset-y')?.value) || 0;
    const offsetZ = parseFloat(document.getElementById('gen-offset-z')?.value) || 0;

    const pitch = parseFloat(document.getElementById('gen-pitch')?.value) || 0;
    const yaw = parseFloat(document.getElementById('gen-yaw')?.value) || 0;
    const roll = parseFloat(document.getElementById('gen-roll')?.value) || 0;

    const infoEl = document.getElementById('gen-preview-info');
    const calcRadius = (typeof window !== 'undefined' && window.calculateCircleRadius) ? window.calculateCircleRadius : calculateCircleRadius;
    const baseRadius = calcRadius(amount, objectWidth);
    const totalRadius = Math.max(0, baseRadius + offsetZ);

    if (infoEl) {
        infoEl.textContent = `Previewing ${amount} ${category === 'prefab' ? 'prefabs' : 'objects'} | Radius: ${totalRadius.toFixed(2)}m`;
    }

    let itemDataPayload = itemSelectVal || 'Platform_flat';
    if (category === 'prefab') {
        const prefabs = window.libraryPrefabs || [];
        itemDataPayload = prefabs.find(p => p.name === itemSelectVal) || { name: itemSelectVal, objects: [] };
    }

    const tempObjects = generateCircleObjects({
        amount: amount,
        centerX: x,
        centerY: y,
        centerZ: z,
        objectWidth: objectWidth,
        itemCategory: category,
        itemData: itemDataPayload,
        ringRotation: ringRotation,
        offsetX: offsetX,
        offsetY: offsetY,
        offsetZ: offsetZ,
        pitch: pitch,
        yaw: yaw,
        roll: roll,
        allObjects: window.sceneryObjects || []
    });

    if (typeof THREE !== 'undefined' && window.scene) {
        window.generatorPreviewGroup = new THREE.Group();

        tempObjects.forEach(obj => {
            if (typeof window.createObjectMesh === 'function') {
                const mesh = window.createObjectMesh(obj);
                if (mesh) {
                    // Apply preview semi-transparent tint material override
                    mesh.traverse(child => {
                        if (child.isMesh) {
                            child.material = child.material.clone();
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
if (typeof window !== 'undefined') window.updateLivePreview = updateLivePreview;

/**
 * Save / Commit the generated circle objects into memory and scene
 */
function saveGeneratedCircle() {
    const category = document.getElementById('gen-category')?.value || 'base';
    const itemSelectVal = document.getElementById('gen-item-select')?.value;
    const amount = parseInt(document.getElementById('gen-amount')?.value, 10) || 12;
    const objectWidth = parseFloat(document.getElementById('gen-object-width')?.value) || 50;
    const ringRotation = parseFloat(document.getElementById('gen-ring-rotation')?.value) || 0;

    const x = parseFloat(document.getElementById('gen-x')?.value) || 0;
    const y = parseFloat(document.getElementById('gen-y')?.value) || 0;
    const z = parseFloat(document.getElementById('gen-z')?.value) || 0;

    const offsetX = parseFloat(document.getElementById('gen-offset-x')?.value) || 0;
    const offsetY = parseFloat(document.getElementById('gen-offset-y')?.value) || 0;
    const offsetZ = parseFloat(document.getElementById('gen-offset-z')?.value) || 0;

    const pitch = parseFloat(document.getElementById('gen-pitch')?.value) || 0;
    const yaw = parseFloat(document.getElementById('gen-yaw')?.value) || 0;
    const roll = parseFloat(document.getElementById('gen-roll')?.value) || 0;

    if (!Array.isArray(window.sceneryObjects)) {
        window.sceneryObjects = [];
    }

    let itemDataPayload = itemSelectVal || 'Platform_flat';
    if (category === 'prefab') {
        const prefabs = window.libraryPrefabs || [];
        itemDataPayload = prefabs.find(p => p.name === itemSelectVal) || { name: itemSelectVal, objects: [] };
    }

    const newObjects = generateCircleObjects({
        amount: amount,
        centerX: x,
        centerY: y,
        centerZ: z,
        objectWidth: objectWidth,
        itemCategory: category,
        itemData: itemDataPayload,
        ringRotation: ringRotation,
        offsetX: offsetX,
        offsetY: offsetY,
        offsetZ: offsetZ,
        pitch: pitch,
        yaw: yaw,
        roll: roll,
        allObjects: window.sceneryObjects
    });

    clearLivePreview();

    if (Array.isArray(newObjects) && newObjects.length > 0) {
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
            window.takeSnapshot(`[3D] Generated Circle: ${newObjects.length} objects (${newObjects[0]._generatedGroup})`);
        }

        if (typeof window.selectObject === 'function') {
            window.selectObject(newObjects[0]);
        }

        if (typeof window.markDirty === 'function') window.markDirty();
        console.log(`[Circle Generator] Saved ${newObjects.length} objects in group ${newObjects[0]._generatedGroup}`);
    }

    closeGeneratorPanel();
}
if (typeof window !== 'undefined') window.saveGeneratedCircle = saveGeneratedCircle;
if (typeof window !== 'undefined') window.handleGenerateSubmit = saveGeneratedCircle; // Legacy alias

if (typeof window !== 'undefined') {
    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', initPlatformGenerator);
    } else {
        setTimeout(initPlatformGenerator, 100);
    }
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
        generateUniqueGroupName,
        generateCircleObjects,
        generateCirclePlatforms
    };
}
