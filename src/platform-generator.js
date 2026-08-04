// platform-generator.js - Platform Circle Generator with polymorphic signature & array safety

/**
 * Calculates the required radius for a circle of platforms such that they touch edge-to-edge.
 * @param {number} numPlatforms - Number of platforms
 * @param {number} platformWidth - Width of a single platform (default 50)
 * @returns {number} Radius in meters
 */
function calculateCircleRadius(numPlatforms, platformWidth = 50) {
    if (numPlatforms < 3) return platformWidth; // Fallback
    const anglePerPlatform = (2 * Math.PI) / numPlatforms;
    return platformWidth / anglePerPlatform;
}
if (typeof window !== 'undefined') window.calculateCircleRadius = calculateCircleRadius;

/**
 * Generates a unique group name in the format "g-[name][number]"
 * Accepts either (allObjects, baseName) or (baseName, allObjects) polymorphically!
 * @param {Array|string} arg1 - Array of existing objects or base name string
 * @param {Array|string} [arg2="PlatformCircle"] - Base name string or array of objects
 * @returns {string} Unique group name (e.g., "PlatformCircle1")
 */
function generateUniqueGroupName(arg1, arg2 = "PlatformCircle") {
    let allObjects = [];
    let baseName = "PlatformCircle";

    if (Array.isArray(arg1)) {
        allObjects = arg1;
        if (typeof arg2 === 'string' && arg2.trim() !== '') baseName = arg2;
    } else if (typeof arg1 === 'string' && arg1.trim() !== '') {
        baseName = arg1;
        if (Array.isArray(arg2)) allObjects = arg2;
    } else if (Array.isArray(window.sceneryObjects)) {
        allObjects = window.sceneryObjects;
    }

    const usedGroupNames = new Set();
    const safeObjects = Array.isArray(allObjects) ? allObjects : [];

    safeObjects.forEach(obj => {
        if (obj && obj.UniqueName) {
            const pFunc = window.parseGroupName || (typeof parseGroupName === 'function' ? parseGroupName : null);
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

    const numberMatch = baseName.match(/^(.+?)(\d+)$/);
    let actualBase = numberMatch ? numberMatch[1] : baseName;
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
 * Generates the array of platform objects
 * @param {Object} config - Configuration object
 * @returns {Array} Array of new platform objects
 */
function generateCirclePlatforms(config) {
    const {
        amount,
        centerX,
        centerY,
        centerZ,
        platformWidth = 50,
        orientation = 'flat',
        distanceOffset = 0,
        ringRotation = 0,
        allObjects
    } = config;

    const platforms = [];
    const calcRadius = (typeof window !== 'undefined' && window.calculateCircleRadius) ? window.calculateCircleRadius : calculateCircleRadius;
    const baseRadius = calcRadius(amount, platformWidth);
    const radius = Math.max(0, baseRadius + (parseFloat(distanceOffset) || 0));
    const angleStep = (2 * Math.PI) / amount;
    const rotationRad = ((parseFloat(ringRotation) || 0) * Math.PI) / 180;

    const safeObjects = Array.isArray(allObjects) ? allObjects : ((typeof window !== 'undefined' && Array.isArray(window.sceneryObjects)) ? window.sceneryObjects : []);

    const genFunc = (typeof window !== 'undefined' && window.generateUniqueGroupName) ? window.generateUniqueGroupName : generateUniqueGroupName;
    const groupName = genFunc(safeObjects, "PlatformCircle");

    for (let i = 0; i < amount; i++) {
        // Subtract rotationRad so positive angle rotates clockwise
        const angle = (i * angleStep) - rotationRad;
        const x = centerX + radius * Math.cos(angle);
        const z = centerZ + radius * Math.sin(angle);
        const yawToCenter = 270 - (angle * 180 / Math.PI);

        const pitch = (orientation === 'wall') ? 90 : 0;
        const yaw = yawToCenter;
        const roll = 0;

        const rotation = (typeof window !== 'undefined' && typeof window.eulerToQuaternion === 'function') 
            ? window.eulerToQuaternion(pitch, yaw, roll) 
            : { x: 0, y: 0, z: 0, w: 1 };

        const uniqueName = `g-${groupName}_Platform_flat_${i + 1}`;

        const platform = {
            type: "Platform_flat",
            faction: "",
            UniqueName: uniqueName,
            globalPosition: {
                x: parseFloat(x.toFixed(6)),
                y: centerY,
                z: parseFloat(z.toFixed(6))
            },
            rotation: {
                x: parseFloat(rotation.x.toFixed(10)),
                y: parseFloat(rotation.y.toFixed(10)),
                z: parseFloat(rotation.z.toFixed(10)),
                w: parseFloat(rotation.w.toFixed(10))
            },
            CaptureStrength: { IsOverride: false, Value: 0.0 },
            CaptureDefense: { IsOverride: false, Value: 0.0 },
            unitCustomID: "",
            spawnTiming: "",
            indestructible: true,
            _generatedGroup: groupName
        };

        platforms.push(platform);
    }

    return platforms;
}
if (typeof window !== 'undefined') window.generateCirclePlatforms = generateCirclePlatforms;

// UI Handling

function initPlatformGenerator() {
    const toolsBar = document.getElementById('tools-bar');
    if (!toolsBar) return;

    let btn = document.querySelector('[data-tool="circle-generator"]');
    if (!btn) {
        btn = document.createElement('button');
        btn.className = 'tool-btn';
        btn.title = 'Platform Circle Generator';
        btn.dataset.tool = 'circle-generator';
        btn.innerHTML = '⭕';
        const exportBtn = document.querySelector('[data-tool="export"]');
        if (exportBtn) {
            toolsBar.insertBefore(btn, exportBtn);
        } else {
            toolsBar.appendChild(btn);
        }
    }
    btn.onclick = window.openGeneratorModal;

    if (!document.getElementById('generator-modal')) {
        window.createGeneratorModal();
    }
}
if (typeof window !== 'undefined') window.initPlatformGenerator = initPlatformGenerator;

function createGeneratorModal() {
    const modalHTML = `
        <div id="generator-modal" style="display:none; position:fixed; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.7); z-index:2000; align-items:center; justify-content:center;">
            <div style="background: linear-gradient(135deg, #16213e 0%, #1a1a2e 100%); border: 1px solid #00d4ff; padding: 25px; border-radius: 8px; width: 400px; box-shadow: 0 0 20px rgba(0, 212, 255, 0.2);">
                <h2 style="color:#00d4ff; margin-bottom: 20px; font-size: 18px; text-transform: uppercase;">Platform Circle Generator</h2>
                
                <div class="property-group" style="margin-bottom: 12px;">
                    <label class="property-label" style="display: block; font-size: 12px; color: #6a8caf; margin-bottom: 5px;">Number of Platforms</label>
                    <input type="number" id="gen-amount" class="property-input" value="12" min="3" max="100" style="width: 100%;">
                    <span id="gen-radius-estimate" style="display: block; font-size: 11px; color: #00d4ff; margin-top: 4px;">Estimated radius: 95.49m</span>
                </div>

                <div class="property-group" style="margin-bottom: 12px;">
                    <label class="property-label" style="display: block; font-size: 12px; color: #6a8caf; margin-bottom: 5px;">Orientation</label>
                    <select id="gen-orientation" class="property-input" style="background: rgba(0, 212, 255, 0.1); color: #fff; border: 1px solid #0f3460; padding: 6px; border-radius: 4px; width: 100%;">
                        <option value="flat" selected>Flat (Horizontal Ring)</option>
                        <option value="wall">Wall (Vertical Ring)</option>
                    </select>
                </div>

                <div class="property-group" style="margin-bottom: 12px;">
                    <label class="property-label" style="display: block; font-size: 12px; color: #6a8caf; margin-bottom: 5px;">Distance Offset from Center (meters)</label>
                    <input type="number" id="gen-distance-offset" class="property-input" value="0" step="5" style="width: 100%;" placeholder="Positive = further, Negative = closer">
                </div>

                <div class="property-group" style="margin-bottom: 12px;">
                    <label class="property-label" style="display: block; font-size: 12px; color: #6a8caf; margin-bottom: 5px;">Ring Rotation (° positive = clockwise)</label>
                    <input type="number" id="gen-ring-rotation" class="property-input" value="0" step="5" style="width: 100%;" placeholder="Angle in degrees (float)">
                </div>

                <div class="property-group" style="margin-bottom: 12px;">
                    <label class="property-label" style="display: block; font-size: 12px; color: #6a8caf; margin-bottom: 5px;">Center Position</label>
                    <div class="vector-inputs" style="display: flex; gap: 8px;">
                        <div class="vector-input-wrapper" style="flex: 1;">
                            <span class="vector-label">X</span>
                            <input type="number" id="gen-x" class="property-input" value="0" step="100" style="width: 100%;">
                        </div>
                        <div class="vector-input-wrapper" style="flex: 1;">
                            <span class="vector-label">Y</span>
                            <input type="number" id="gen-y" class="property-input" value="150" step="10" style="width: 100%;">
                        </div>
                        <div class="vector-input-wrapper" style="flex: 1;">
                            <span class="vector-label">Z</span>
                            <input type="number" id="gen-z" class="property-input" value="0" step="100" style="width: 100%;">
                        </div>
                    </div>
                    <button id="gen-use-selection" class="save-btn" style="margin-top: 8px; background: linear-gradient(135deg, #445566 0%, #334455 100%); font-size: 11px; padding: 8px; width: 100%;">Use Selected Object Position</button>
                </div>

                <div style="display: flex; gap: 10px; margin-top: 25px;">
                    <button id="gen-cancel" class="save-btn" style="background: #333; border: 1px solid #666; flex: 1;">Cancel</button>
                    <button id="gen-submit" class="save-btn" style="flex: 1;">Generate</button>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);

    const amountInput = document.getElementById('gen-amount');
    const radiusSpan = document.getElementById('gen-radius-estimate');

    function updateRadiusEstimate() {
        if (!amountInput || !radiusSpan) return;
        const amt = parseInt(amountInput.value, 10);
        if (!isNaN(amt) && amt >= 3) {
            const calc = (typeof window !== 'undefined' && window.calculateCircleRadius) ? window.calculateCircleRadius : calculateCircleRadius;
            const r = calc(amt, 50);
            radiusSpan.textContent = `Estimated radius: ${r.toFixed(2)}m`;
            radiusSpan.style.color = '#00d4ff';
        } else {
            radiusSpan.textContent = `Estimated radius: -- (min 3 platforms)`;
            radiusSpan.style.color = '#ff6b6b';
        }
    }

    if (amountInput) {
        amountInput.addEventListener('input', updateRadiusEstimate);
        amountInput.addEventListener('change', updateRadiusEstimate);
        updateRadiusEstimate();
    }

    document.getElementById('gen-cancel').onclick = window.closeGeneratorModal;
    document.getElementById('gen-submit').onclick = window.handleGenerateSubmit;
    document.getElementById('gen-use-selection').onclick = () => {
        if (window.selectedObject && window.selectedObject.globalPosition) {
            document.getElementById('gen-x').value = window.selectedObject.globalPosition.x;
            document.getElementById('gen-y').value = window.selectedObject.globalPosition.y;
            document.getElementById('gen-z').value = window.selectedObject.globalPosition.z;
        } else {
            alert("No object selected!");
        }
    };

    document.getElementById('generator-modal').addEventListener('click', (e) => {
        if (e.target.id === 'generator-modal') window.closeGeneratorModal();
    });
}
if (typeof window !== 'undefined') window.createGeneratorModal = createGeneratorModal;

function openGeneratorModal() {
    const modal = document.getElementById('generator-modal');
    if (modal) {
        modal.style.display = 'flex';
        if (window.selectedObject && window.selectedObject.globalPosition) {
            document.getElementById('gen-x').value = window.selectedObject.globalPosition.x;
            document.getElementById('gen-y').value = window.selectedObject.globalPosition.y;
            document.getElementById('gen-z').value = window.selectedObject.globalPosition.z;
        }
        const amountInput = document.getElementById('gen-amount');
        if (amountInput) {
            amountInput.dispatchEvent(new Event('input'));
        }
    }
}
if (typeof window !== 'undefined') window.openGeneratorModal = openGeneratorModal;

function closeGeneratorModal() {
    const modal = document.getElementById('generator-modal');
    if (modal) modal.style.display = 'none';
}
if (typeof window !== 'undefined') window.closeGeneratorModal = closeGeneratorModal;

function handleGenerateSubmit() {
    const amount = parseInt(document.getElementById('gen-amount').value);
    const orientation = document.getElementById('gen-orientation')?.value || 'flat';
    const x = parseFloat(document.getElementById('gen-x').value);
    const y = parseFloat(document.getElementById('gen-y').value);
    const z = parseFloat(document.getElementById('gen-z').value);
    const distanceOffset = parseFloat(document.getElementById('gen-distance-offset')?.value || '0');
    const ringRotation = parseFloat(document.getElementById('gen-ring-rotation')?.value || '0');

    if (isNaN(amount) || amount < 3) {
        alert("Please enter a valid amount (minimum 3)");
        return;
    }

    if (!Array.isArray(window.sceneryObjects)) {
        window.sceneryObjects = [];
    }

    const newPlatforms = window.generateCirclePlatforms({
        amount: amount,
        centerX: x,
        centerY: y,
        centerZ: z,
        orientation: orientation,
        distanceOffset: isNaN(distanceOffset) ? 0 : distanceOffset,
        ringRotation: isNaN(ringRotation) ? 0 : ringRotation,
        allObjects: window.sceneryObjects
    });

    if (Array.isArray(newPlatforms)) {
        newPlatforms.forEach(p => {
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
    }

    if (typeof window.populateObjectList === 'function') {
        window.populateObjectList(window.sceneryObjects);
    }

    if (Array.isArray(newPlatforms) && newPlatforms.length > 0) {
        if (typeof window.selectObject === 'function') {
            window.selectObject(newPlatforms[0]);
        }
        console.log(`Generated ${newPlatforms.length} platforms in group ${newPlatforms[0]._generatedGroup}`);
    }

    if (typeof window.markDirty === 'function') window.markDirty();

    window.closeGeneratorModal();
}
if (typeof window !== 'undefined') window.handleGenerateSubmit = handleGenerateSubmit;

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        calculateCircleRadius,
        generateUniqueGroupName,
        generateCirclePlatforms
    };
}

