// tests/test-3d-viewer-tools.mjs
// Comprehensive tool-by-tool verification of the modular 3D Scenery Viewer
// Imports the REAL production modules from src/ and exercises every tool & bug fix.

import assert from 'node:assert/strict';

// ==================== Minimal DOM & Window Harness ====================
class FakeClassList {
    constructor() { this._set = new Set(); }
    add(...cls) { cls.forEach(c => this._set.add(c)); }
    remove(...cls) { cls.forEach(c => this._set.delete(c)); }
    toggle(c, force) {
        if (force === undefined) {
            if (this._set.has(c)) { this._set.delete(c); return false; }
            this._set.add(c); return true;
        }
        if (force) this._set.add(c); else this._set.delete(c);
        return !!force;
    }
    contains(c) { return this._set.has(c); }
}

class FakeElement {
    constructor(tag = 'div', id = '') {
        this.tagName = tag.toUpperCase();
        this.id = id;
        this.className = '';
        this.classList = new FakeClassList();
        this.style = {};
        this.dataset = {};
        this.children = [];
        this.options = [];
        this.value = '';
        this.checked = false;
        this.disabled = false;
        this.textContent = '';
        this._innerHTML = '';
        this._listeners = new Map();
        this.onclick = null;
        this.clientWidth = 1000;
        this.clientHeight = 700;
    }
    set innerHTML(html) {
        this._innerHTML = String(html);
        this.children = [];
        this.options = [];
    }
    get innerHTML() { return this._innerHTML; }
    appendChild(child) {
        this.children.push(child);
        if (child.tagName === 'OPTION') this.options.push(child);
        return child;
    }
    remove() {}
    focus() {}
    select() {}
    setAttribute(k, v) { this[k] = v; }
    getAttribute(k) { return this[k]; }
    addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(fn);
    }
    dispatchEvent(evt) {
        const list = this._listeners.get(evt.type) || [];
        list.forEach(fn => fn(evt));
    }
    querySelector(sel) {
        if (sel.includes('.rename-modal-header h3')) return getOrCreate('__header_' + this.id, 'h3');
        return null;
    }
    querySelectorAll() { return []; }
    insertAdjacentHTML(pos, html) {
        // Parse id="..." attributes and register fake elements so modals work
        const idMatches = html.matchAll(/id="([^"]+)"/g);
        for (const m of idMatches) {
            getOrCreate(m[1], html.includes(`type="checkbox" id="${m[1]}"`) ? 'input' : 'div');
        }
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, width: 1000, height: 700 };
    }
}

const domRegistry = new Map();
function getOrCreate(id, tag = 'div') {
    if (!domRegistry.has(id)) {
        domRegistry.set(id, new FakeElement(tag, id));
    }
    return domRegistry.get(id);
}

const toolButtons = ['select', 'move', 'rotate', 'extender', 'groupextender', 'circle-generator', 'grid', 'reset', 'export'].map(tool => {
    const btn = new FakeElement('button', `tool-btn-${tool}`);
    btn.dataset.tool = tool;
    if (tool === 'select' || tool === 'grid') btn.classList.add('active');
    return btn;
});

const docListeners = new Map();
globalThis.document = {
    readyState: 'complete',
    head: new FakeElement('head', 'head'),
    body: new FakeElement('body', 'body'),
    activeElement: null,
    getElementById: (id) => domRegistry.get(id) || null,
    createElement: (tag) => {
        if (tag === 'canvas') {
            return {
                width: 256,
                height: 128,
                getContext: () => ({
                    font: '', fillStyle: '', textAlign: '', textBaseline: '',
                    fillText: () => {}
                })
            };
        }
        return new FakeElement(tag);
    },
    querySelector: (sel) => {
        const toolMatch = sel.match(/data-tool="([^"]+)"/);
        if (toolMatch) return toolButtons.find(b => b.dataset.tool === toolMatch[1]) || null;
        if (sel.includes('#rename-group-modal')) return getOrCreate('__rename_h3', 'h3');
        if (sel.includes('#change-group-modal')) return getOrCreate('__change_h3', 'h3');
        return null;
    },
    querySelectorAll: (sel) => {
        if (sel === '.tool-btn') return toolButtons;
        if (sel === '.object-item') return getOrCreate('object-list').children;
        return [];
    },
    addEventListener: (type, fn) => {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
    }
};

const winListeners = new Map();
globalThis.window = globalThis;
globalThis.window.addEventListener = (type, fn) => {
    if (!winListeners.has(type)) winListeners.set(type, []);
    winListeners.get(type).push(fn);
};
globalThis.window.dispatchEvent = (evt) => {
    const list = winListeners.get(evt.type) || [];
    list.forEach(fn => fn(evt));
};
globalThis.CustomEvent = class CustomEvent {
    constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; }
};
globalThis.localStorage = {
    _map: new Map(),
    getItem(k) { return this._map.get(k) ?? null; },
    setItem(k, v) { this._map.set(k, String(v)); }
};
globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ prefabs: [], success: true })
});

// Register core viewer DOM elements
[
    'object-list', 'search-input', 'total-count', 'filtered-count', 'objects-loaded',
    'no-selection', 'properties-form', 'right-panel', 'container', 'tools-bar',
    'canvas-container', 'export-hint-popup', 'current-mission-name',
    'tab-scene', 'tab-library', 'tab-content-scene', 'tab-content-library',
    'subtab-objects', 'subtab-prefabs', 'library-list', 'library-search-input'
].forEach(id => getOrCreate(id));

// ==================== Import REAL Production Modules ====================
const { THREE } = await import('../src/three-globals.js');
await import('../src/geometry-utils.js');
const { EntityNameService } = await import('../src/entity-name-service.js');
await import('../src/extender-utils.js');
await import('../src/extender-geometry.js');
await import('../src/extender-crud.js');
await import('../src/extender-actions.js');
await import('../src/viewer/modals/modal-styles.js');
await import('../src/viewer/modals/rename-group.js');
await import('../src/viewer/modals/change-group.js');
await import('../src/viewer/modals/save-prefab.js');
await import('../src/viewer/circle-generator/circle-panel.js');
await import('../src/viewer/viewer-state.js');
await import('../src/viewer/mesh-builder.js');
await import('../src/viewer/tool-controller.js');
await import('../src/viewer/selection-manager.js');
await import('../src/viewer/properties-panel.js');
await import('../src/viewer/object-actions.js');
await import('../src/viewer/extend-tools.js');
await import('../src/viewer/library-placement.js');
const { initUndoRedoSync } = await import('../src/viewer/mission-io.js');
await import('../src/extender-main.js');

// Capture notifications & snapshots for verification
const notifications = [];
const snapshots = [];
window.showNotification = (msg, type = 'info') => {
    notifications.push({ msg, type });
};
window.takeSnapshot = (desc) => {
    snapshots.push(desc);
};

// Set up mock Three.js scene/controls for headless testing
function resetTestScene(objects = []) {
    notifications.length = 0;
    snapshots.length = 0;
    window.scene = new THREE.Scene();
    window.gridHelper = { visible: true };
    window.pivotObject = new THREE.Object3D();
    window.scene.add(window.pivotObject);

    const makeMockGizmo = () => ({
        attached: null,
        visible: false,
        enabled: false,
        space: 'local',
        setSpace(s) { this.space = s; },
        attach(o) { this.attached = o; },
        detach() { this.attached = null; }
    });
    window.rotationControls = makeMockGizmo();
    window.translationControls = makeMockGizmo();
    window.controls = {
        target: new THREE.Vector3(-400, 120, 300), // Game pos (400, 120, 300)
        update() {},
        enableDamping: true
    };
    window.camera = new THREE.PerspectiveCamera(60, 1.5, 1, 250000);
    window.camera.position.set(1000, 500, 1000);
    window.camera.lookAt(0, 0, 0);
    window.renderer = { domElement: new FakeElement('canvas') };

    window.objectMeshes = new Map();
    window.directionArrows = [];
    window.sceneryObjects = objects.map(o => JSON.parse(JSON.stringify(o)));
    window.missionData = { scenery: [], buildings: [], aircraft: [], vehicles: [], ships: [] };
    window.currentMission = window.missionData;
    window._missionLoadedIn3D = true;

    window.sceneryObjects.forEach(obj => {
        const mesh = window.createObjectMesh(obj);
        window.scene.add(mesh);
        window.objectMeshes.set(obj.UniqueName, mesh);
    });

    getOrCreate('search-input').value = '';
    window.selectObject(null);
    window.setActiveToolMode('select');
    window.populateObjectList(window.sceneryObjects);
}

let passed = 0;
function test(name, fn) {
    fn();
    passed++;
    console.log(`✅ [PASS] ${name}`);
}

console.log('=== RUNNING COMPREHENSIVE 3D SCENERY VIEWER TOOL-BY-TOOL TESTS ===\n');

// -------------------------------------------------------------------------
// 1. EntityNameService & Group Name Management
// -------------------------------------------------------------------------
test('1. EntityNameService: sanitize, validate, parse, deduplicate (no _1_1)', () => {
    assert.equal(EntityNameService.sanitizeGroupName('  g-My_Group 1  '), 'MyGroup1');
    assert.equal(EntityNameService.sanitizeUniqueName('  My Object 1 '), 'MyObject1');
    assert.equal(EntityNameService.validateGroupName('Alpha1').valid, true);
    assert.equal(EntityNameService.validateGroupName('Alpha_1').valid, false);
    assert.equal(EntityNameService.validateGroupName('Alpha 1').valid, false);

    // Ensure platform-generator did NOT clobber window.generateUniqueGroupName
    const cleanGrp = window.generateUniqueGroupName([], 'g-My Space_Name');
    assert.equal(cleanGrp, 'MySpaceName1', 'generateUniqueGroupName must strip spaces and underscores');

    // Deduplication avoids _1_1 double numbering
    const used = new Set(['g-Target_Platform_1', 'g-Target_Platform_2']);
    assert.equal(
        EntityNameService.deduplicateNameForGroup('Platform_1', 'Target', used),
        'g-Target_Platform_3'
    );
});

// -------------------------------------------------------------------------
// 2. Select Tool, Search Filter Preservation, Stats, Jump, Select Group
// -------------------------------------------------------------------------
test('2. Select Tool & Selection Manager: stats, search filter, Shift+Jump, Select Group', () => {
    resetTestScene([
        { UniqueName: 'g-Base1_Platform_1', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'g-Base1_Platform_2', type: 'Platform_flat', globalPosition: { x: 50, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'SoloTower', type: 'Cylinder2', globalPosition: { x: 200, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    assert.equal(getOrCreate('total-count').textContent, 'Total: 3');
    assert.equal(getOrCreate('filtered-count').textContent, 'Shown: 3');
    assert.equal(getOrCreate('objects-loaded').textContent, 3);

    // Active search filter is preserved when populateObjectList(window.sceneryObjects) is called
    getOrCreate('search-input').value = 'Solo';
    window.populateObjectList(window.sceneryObjects);
    assert.equal(getOrCreate('filtered-count').textContent, 'Shown: 1');
    assert.equal(getOrCreate('total-count').textContent, 'Total: 3');
    getOrCreate('search-input').value = '';
    window.populateObjectList(window.sceneryObjects);

    // Select Group selects all members of Base1
    window.selectObject(window.sceneryObjects[0]);
    window.handleSelectGroup();
    assert.equal(window.selectedObjects.length, 2);

    // Shift+Jump adds to multi-selection instead of wiping it
    window.jumpToObject(window.sceneryObjects[2], true);
    assert.equal(window.selectedObjects.length, 3);
});

// -------------------------------------------------------------------------
// 3. Tool Controller: Mutual Exclusion, Default Active States, Group Extender Guard
// -------------------------------------------------------------------------
test('3. Tool Controller: mutual exclusion, default Select/Grid active, Group Extender guard', () => {
    resetTestScene([
        { UniqueName: 'g-Alpha_Plat_1', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'SoloPlat', type: 'Platform_flat', globalPosition: { x: 100, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    const btn = (t) => toolButtons.find(b => b.dataset.tool === t);
    assert.equal(btn('select').classList.contains('active'), true);
    assert.equal(btn('grid').classList.contains('active'), true);

    // Move tool activates and attaches translation gizmo
    window.selectObject(window.sceneryObjects[0]);
    window.toggleMoveMode(true);
    assert.equal(window.moveMode, true);
    assert.equal(btn('move').classList.contains('active'), true);
    assert.equal(btn('select').classList.contains('active'), false);
    assert.equal(window.translationControls.visible, true);
    assert.equal(window.rotationControls.visible, false);

    // Rotate tool disables Move tool
    window.toggleRotateMode(true);
    assert.equal(window.rotateMode, true);
    assert.equal(window.moveMode, false);
    assert.equal(btn('rotate').classList.contains('active'), true);
    assert.equal(btn('move').classList.contains('active'), false);
    assert.equal(window.rotationControls.visible, true);
    assert.equal(window.translationControls.visible, false);

    // Disabling Rotate returns active highlight to Select tool
    window.toggleRotateMode(false);
    assert.equal(window.rotateMode, false);
    assert.equal(btn('select').classList.contains('active'), true);

    // Group Extender rejects ungrouped object with notification
    window.selectObject(window.sceneryObjects[1]);
    notifications.length = 0;
    const ok = window.setActiveToolMode('groupextender');
    assert.equal(ok, false);
    assert.equal(window.groupExtenderMode, false);
    assert.ok(notifications.some(n => n.type === 'error' && n.msg.includes('not in a group')));

    // Group Extender works on grouped object, and auto-exits when selecting ungrouped object
    window.selectObject(window.sceneryObjects[0]);
    assert.equal(window.setActiveToolMode('groupextender'), true);
    assert.equal(window.groupExtenderMode, true);
    window.selectObject(window.sceneryObjects[1]);
    assert.equal(window.groupExtenderMode, false);
    assert.equal(btn('select').classList.contains('active'), true);
});

// -------------------------------------------------------------------------
// 4. Extender Geometry: Exact 6-Axis Alignment Across Identity, Yaw, Pitch, Roll
// -------------------------------------------------------------------------
test('4. Extender Geometry: +X/-X/+Y/-Y/+Z/-Z match visual Three.js arrows under all rotations', () => {
    const testRotations = [
        { label: 'Identity', pitch: 0, yaw: 0, roll: 0 },
        { label: 'Yaw 90', pitch: 0, yaw: 90, roll: 0 },
        { label: 'Pitch 20', pitch: 20, yaw: 0, roll: 0 },
        { label: 'Roll 25', pitch: 0, yaw: 0, roll: 25 },
        { label: 'Combined', pitch: 15, yaw: 135, roll: -20 }
    ];
    const dims = { x: 50, y: 2, z: 50 };

    testRotations.forEach(({ label, pitch, yaw, roll }) => {
        const quat = window.eulerToQuaternion(pitch, yaw, roll);
        const obj = {
            UniqueName: 'TestObj',
            type: 'Platform_flat',
            globalPosition: { x: 100, y: 50, z: 200 },
            rotation: quat
        };

        const arrows = window.createDirectionalArrows(obj, dims).filter(a => !a.userData.isArrowLabel);
        assert.equal(arrows.length, 6);

        arrows.forEach(arrow => {
            const dirTag = arrow.userData.direction;
            const axis = dirTag.slice(1).toLowerCase();
            const newPos = window.calculateDuplicatePosition(obj, dirTag, dims);

            // Convert duplicate displacement to Three.js world vector
            const dupVecThree = new THREE.Vector3(
                -(newPos.x - obj.globalPosition.x),
                newPos.y - obj.globalPosition.y,
                newPos.z - obj.globalPosition.z
            );

            // Expected direction from Three.js ArrowHelper: arrow.position - meshCenter
            const meshCenterThree = new THREE.Vector3(-obj.globalPosition.x, obj.globalPosition.y, obj.globalPosition.z);
            const arrowDirThree = arrow.position.clone().sub(meshCenterThree).normalize();
            const expectedDupVecThree = arrowDirThree.multiplyScalar(dims[axis]);

            assert.ok(
                dupVecThree.distanceTo(expectedDupVecThree) < 1e-4,
                `Mismatch for ${label} direction ${dirTag}: got ${JSON.stringify(dupVecThree)} vs arrow ${JSON.stringify(expectedDupVecThree)}`
            );
        });
    });
});

// -------------------------------------------------------------------------
// 5. Extender Naming: No Prefix Collision & No _1_2 Double Numbering
// -------------------------------------------------------------------------
test('5. Extender Naming: exact (groupName, baseName) matching & clean auto-group numbering', () => {
    const objs = [
        { UniqueName: 'g-Alpha_Wall_1', type: 'Platform_flat' },
        { UniqueName: 'g-Alpha_WallCorner_99', type: 'Platform_flat' },
        { UniqueName: 'SoloPlat_1', type: 'Platform_flat' }
    ];

    // Wall_1 should become Wall_2, NOT Wall_100!
    const res1 = window.generateDuplicateName(objs[0], objs, 1);
    assert.equal(res1.newName, 'g-Alpha_Wall_2');

    // SoloPlat_1 should auto-group to SoloPlat_1 + SoloPlat_2 (NOT SoloPlat_1_2!)
    const res2 = window.generateDuplicateName(objs[2], objs, 1);
    assert.equal(res2.renamedSourceName, 'g-AutoGroup1_SoloPlat_1');
    assert.equal(res2.newName, 'g-AutoGroup1_SoloPlat_2');
});

// -------------------------------------------------------------------------
// 6. Group Extender: Rigid-Body Bounding-Box Shift (Multi-Object & Rotated Heterogeneous Groups)
// -------------------------------------------------------------------------
test('6. Group Extender: 2-wide row tiles edge-to-edge without overlap & rotated heterogeneous group stays rigid', () => {
    // 2x1 row of 50m platforms along X (X=0, X=50) + a rotated Cylinder2 (25m) on top of Platform 1
    const q0 = { x: 0, y: 0, z: 0, w: 1 };
    const q90 = window.eulerToQuaternion(0, 90, 0);
    resetTestScene([
        { UniqueName: 'g-Deck_Platform_1', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: q0 },
        { UniqueName: 'g-Deck_Platform_2', type: 'Platform_flat', globalPosition: { x: 50, y: 0, z: 0 }, rotation: q0 },
        { UniqueName: 'g-Deck_Tower_1', type: 'Cylinder2', globalPosition: { x: 0, y: 26, z: 0 }, rotation: q90 }
    ]);

    window.selectObject(window.sceneryObjects[0]);
    window.setActiveToolMode('groupextender');

    // Click +X arrow -> group X span is 100m (-25 to +75) -> ALL 3 objects shift by (+100, 0, 0)!
    window.handleGroupExtenderArrowClick({ userData: { direction: '+X' } });

    assert.equal(window.sceneryObjects.length, 6);
    const newGroup = EntityNameService.getObjectsInGroup('Deck1', window.sceneryObjects);
    assert.equal(newGroup.length, 3);

    const newP1 = newGroup.find(o => o.UniqueName.includes('Platform_1'));
    const newP2 = newGroup.find(o => o.UniqueName.includes('Platform_2'));
    const newT1 = newGroup.find(o => o.UniqueName.includes('Tower_1'));

    assert.ok(Math.abs(newP1.globalPosition.x - 100) < 1e-4, `Expected newP1.x=100, got ${newP1.globalPosition.x}`);
    assert.ok(Math.abs(newP2.globalPosition.x - 150) < 1e-4, `Expected newP2.x=150, got ${newP2.globalPosition.x}`);
    assert.ok(Math.abs(newT1.globalPosition.x - 100) < 1e-4, `Tower must move rigidly with deck! Got x=${newT1.globalPosition.x}`);
    assert.ok(Math.abs(newT1.globalPosition.z - 0) < 1e-4, `Tower Z must stay 0! Got z=${newT1.globalPosition.z}`);

    // Contiguous insertion (new group placed after source group, not interleaved)
    assert.deepEqual(
        window.sceneryObjects.slice(0, 3).map(o => EntityNameService.parseGroupName(o.UniqueName).groupName),
        ['Deck', 'Deck', 'Deck']
    );
    assert.deepEqual(
        window.sceneryObjects.slice(3, 6).map(o => EntityNameService.parseGroupName(o.UniqueName).groupName),
        ['Deck1', 'Deck1', 'Deck1']
    );
});

// -------------------------------------------------------------------------
// 7. Batch Extend & Batch Group Extend (createNewGroup honors checkbox properly)
// -------------------------------------------------------------------------
test('7. Batch Extend & Batch Group Extend: createNewGroup leaves source untouched & merges group copies', () => {
    resetTestScene([
        { UniqueName: 'SoloPlat', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    window.selectObject(window.sceneryObjects[0]);
    window.executeBatchExtend('+X', 3, true);

    // Original source MUST NOT be renamed into an orphaned AutoGroup!
    assert.equal(window.sceneryObjects[0].UniqueName, 'SoloPlat');
    assert.equal(window.sceneryObjects.length, 4);
    const batchObjs = EntityNameService.getObjectsInGroup('BatchGroup1', window.sceneryObjects);
    assert.equal(batchObjs.length, 3);
    assert.deepEqual(batchObjs.map(o => o.globalPosition.x), [50, 100, 150]);

    // Now test Batch Group Extend with createNewGroup = true (merges 2 steps into 1 new group)
    window.selectObject(batchObjs[0]);
    window.executeBatchGroupExtend('+Z', 2, true);
    const mergedGroup = EntityNameService.getObjectsInGroup('BatchGroup2', window.sceneryObjects);
    assert.equal(mergedGroup.length, 6, '2 steps x 3 objects should merge into single BatchGroup2');
    assert.equal(new Set(window.sceneryObjects.map(o => o.UniqueName)).size, window.sceneryObjects.length, 'All UniqueNames must be unique');
});

// -------------------------------------------------------------------------
// 8. Properties Panel: Atomic UniqueName Rename, Duplicate Rejection, Conditional Ungroup
// -------------------------------------------------------------------------
test('8. Properties Panel saveChanges(): atomic mesh re-key, duplicate rejection, whitespace strip', () => {
    resetTestScene([
        { UniqueName: 'ObjA', type: 'Platform_flat', globalPosition: { x: 10, y: 20, z: 30 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'ObjB', type: 'Platform_flat', globalPosition: { x: 60, y: 20, z: 30 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    window.selectObject(window.sceneryObjects[0]);
    // Ungrouped object HTML must NOT show Ungroup button, and must NOT link to 404 mission-editor.html
    const formHtml = getOrCreate('properties-form').innerHTML;
    assert.equal(formHtml.includes('handleRemoveFromGroup'), false, 'Ungroup button should be hidden when not in a group');
    assert.equal(formHtml.includes('mission-editor.html'), false, 'Logic button must use SPA switch, not 404 href');

    // Simulate properties form inputs
    getOrCreate('prop-uniquename', 'input').value = 'ObjB'; // Collides with ObjB!
    getOrCreate('prop-type', 'input').value = 'Platform_flat';
    getOrCreate('prop-faction', 'input').value = '';
    getOrCreate('prop-pos-x', 'input').value = '15';
    getOrCreate('prop-pos-y', 'input').value = '20';
    getOrCreate('prop-pos-z', 'input').value = '30';
    getOrCreate('prop-rot-pitch', 'input').value = '0';
    getOrCreate('prop-rot-yaw', 'input').value = '0';
    getOrCreate('prop-rot-roll', 'input').value = '0';
    getOrCreate('prop-indestructible', 'input').checked = true;
    getOrCreate('prop-spawntiming', 'input').value = '';

    // Duplicate rename must be rejected
    assert.equal(window.saveChanges(true), false);
    assert.equal(window.sceneryObjects[0].UniqueName, 'ObjA');

    // Valid rename with whitespace gets sanitized and atomically re-keys objectMeshes!
    getOrCreate('prop-uniquename', 'input').value = '  Obj A Renamed  ';
    assert.equal(window.saveChanges(true), true);
    assert.equal(window.sceneryObjects[0].UniqueName, 'ObjARenamed');
    assert.equal(window.objectMeshes.has('ObjA'), false, 'Old mesh key must be removed');
    assert.equal(window.objectMeshes.has('ObjARenamed'), true, 'New mesh key must exist');
    assert.equal(window.objectMeshes.get('ObjARenamed').position.x, -15, 'Mesh position must update after rename');
});

// -------------------------------------------------------------------------
// 9. Delete Object & Delete Group: No Null Dereference Crash, Gizmos Cleared
// -------------------------------------------------------------------------
test('9. Delete Object & Delete Group: no crash, clears selectedObjects & gizmos, updates stats', () => {
    resetTestScene([
        { UniqueName: 'g-DelGrp_P_1', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'g-DelGrp_P_2', type: 'Platform_flat', globalPosition: { x: 50, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'KeepMe', type: 'Platform_flat', globalPosition: { x: 200, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    window.selectObject(window.sceneryObjects[2]);
    window.toggleMoveMode(true);
    assert.equal(window.translationControls.visible, true);

    // Trigger single delete and confirm modal -> previously threw TypeError on selectedObject.UniqueName!
    window.handleDeleteObject();
    window.closeModal(true);

    assert.equal(window.sceneryObjects.length, 2);
    assert.equal(window.selectedObject, null);
    assert.equal(window.selectedObjects.length, 0);
    assert.equal(window.translationControls.visible, false, 'Move gizmo must detach after delete');
    assert.equal(getOrCreate('total-count').textContent, 'Total: 2');
    assert.ok(snapshots.some(s => s.includes('Deleted KeepMe')));

    // Delete entire group
    window.selectObject(window.sceneryObjects[0]);
    window.toggleMoveMode(true);
    window.handleDeleteGroup();
    window.closeModal(true);

    assert.equal(window.sceneryObjects.length, 0);
    assert.equal(window.selectedObjects.length, 0);
    assert.equal(window.translationControls.visible, false);
    assert.equal(getOrCreate('total-count').textContent, 'Total: 0');

    // Syncing empty sceneryObjects after deleting all objects must clear missionData categories!
    window.missionData.scenery = [{ UniqueName: 'stale' }];
    window.syncMissionDataCategories(window.missionData);
    assert.equal(window.missionData.scenery.length, 0);
});

// -------------------------------------------------------------------------
// 10. Rename Group Modal & Change Group Modal: Full Group Rename & Collision Checks
// -------------------------------------------------------------------------
test('10. Rename Group & Change Group Modals: live validation, full-group multi-rename, duplicate block', () => {
    resetTestScene([
        { UniqueName: 'g-Alpha_P_1', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'g-Alpha_P_2', type: 'Platform_flat', globalPosition: { x: 50, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'g-Beta_P_1', type: 'Platform_flat', globalPosition: { x: 100, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'Solo_1', type: 'Platform_flat', globalPosition: { x: 150, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    // 10a. Single Rename Group rejects existing group "Beta" even if saveGroupRename called directly
    window.showRenameGroupModal(window.sceneryObjects[0], window.sceneryObjects);
    getOrCreate('rename-group-input').value = 'Beta';
    assert.equal(window.checkGroupNameAvailability(), false);
    assert.equal(getOrCreate('rename-save-btn').disabled, true);
    assert.equal(window.saveGroupRename(), false, 'Direct saveGroupRename must reject existing group');

    // Valid rename Alpha -> Gamma renames BOTH Alpha objects & re-keys meshes
    getOrCreate('rename-group-input').value = 'Gamma';
    assert.equal(window.checkGroupNameAvailability(), true);
    assert.equal(window.saveGroupRename(), true);
    assert.equal(EntityNameService.getObjectsInGroup('Gamma', window.sceneryObjects).length, 2);
    assert.equal(window.objectMeshes.has('g-Gamma_P_1'), true);
    assert.equal(window.objectMeshes.has('g-Gamma_P_2'), true);

    // 10b. Multi Rename Group with partial selection (1 of 2 objects in Gamma) renames ENTIRE Gamma group across mission!
    window.showRenameGroupMultiModal([window.sceneryObjects[0]], window.sceneryObjects);
    getOrCreate('rename-group-input').value = 'Delta';
    assert.equal(window.saveGroupRename(), true);
    assert.equal(EntityNameService.getObjectsInGroup('Delta', window.sceneryObjects).length, 2, 'Entire group Delta must be renamed across mission');
    assert.equal(EntityNameService.getObjectsInGroup('Gamma', window.sceneryObjects).length, 0);

    // 10c. Change Group "Create New Group" rejects existing group "Beta"
    window.showChangeGroupModal([window.sceneryObjects[0], window.sceneryObjects[3]], window.sceneryObjects);
    getOrCreate('change-target-radio-new').checked = true;
    getOrCreate('change-group-new-input').value = 'Beta';
    assert.equal(window.checkChangeGroupAvailability(), false, 'Create New Group must reject existing group name');

    // Switch to "Move to Existing Group" -> Beta moves ONLY the 2 selected objects & deduplicates cleanly
    getOrCreate('change-target-radio-new').checked = false;
    getOrCreate('change-target-radio-existing').checked = true;
    getOrCreate('change-group-existing-select').value = 'Beta';
    assert.equal(window.saveGroupChange(), true);
    assert.equal(EntityNameService.getObjectsInGroup('Delta', window.sceneryObjects).length, 1, 'Unselected member stays in Delta');
    assert.equal(EntityNameService.getObjectsInGroup('Beta', window.sceneryObjects).length, 3);
    assert.equal(window.sceneryObjects[0].UniqueName, 'g-Beta_P_2', 'Clean deduplication without _1_1');
    assert.equal(window.sceneryObjects[3].UniqueName, 'g-Beta_Solo_1');
});

// -------------------------------------------------------------------------
// 11. Library Placement Mode: No Duplicate Names on Repeated Base Object Placement
// -------------------------------------------------------------------------
test('11. Library Placement: repeated base placement creates unique names & exits conflicting tools', () => {
    resetTestScene([]);
    window.toggleRotateMode(true);
    assert.equal(window.rotateMode, true);

    window.enterPlacementMode({ type: 'base', data: 'Platform_flat' });
    assert.equal(window.placementMode, true);
    assert.equal(window.rotateMode, false, 'Entering placement mode must disable Rotate mode');

    const created1 = window.placeLibraryItem({ type: 'base', data: 'Platform_flat' }, new THREE.Vector3(-100, 10, 200));
    const created2 = window.placeLibraryItem({ type: 'base', data: 'Platform_flat' }, new THREE.Vector3(-200, 10, 200));

    assert.equal(created1[0].UniqueName, 'Platform_flat_1');
    assert.equal(created2[0].UniqueName, 'Platform_flat_2');
    assert.notEqual(created1[0].UniqueName, created2[0].UniqueName, 'Repeated placement MUST NOT collide');
    assert.equal(window.objectMeshes.size, 2, 'Both meshes must be tracked without overwriting');
    assert.equal(created1[0].globalPosition.x, 100);
    assert.equal(created2[0].globalPosition.x, 200);

    // Prefab placement creates unique group & unique names
    const prefab = {
        name: 'Outpost',
        objects: [
            { UniqueName: 'Platform_flat_1', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            { UniqueName: 'Cylinder2_1', type: 'Cylinder2', globalPosition: { x: 10, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
        ]
    };
    const pCreated = window.placeLibraryItem({ type: 'prefab', data: prefab }, new THREE.Vector3(0, 50, 0));
    assert.equal(pCreated.length, 2);
    assert.equal(EntityNameService.parseGroupName(pCreated[0].UniqueName).groupName, 'Outpost1');
    assert.equal(EntityNameService.parseGroupName(pCreated[1].UniqueName).groupName, 'Outpost1');
    assert.notEqual(pCreated[0].UniqueName, pCreated[1].UniqueName);
});

// -------------------------------------------------------------------------
// 12. Circle Generator Panel: Camera Target X-Negation & Live Preview Disposal
// -------------------------------------------------------------------------
test('12. Circle Generator: negates Three.js focus X to Game X & cleans up preview cleanly', () => {
    resetTestScene([]);
    window.initPlatformGenerator();

    // controls.target is (-400, 120, 300) in Three.js -> Game X must be +400!
    window.openGeneratorPanel();
    assert.equal(Number(getOrCreate('gen-x').value), 400, 'Camera focus X must be negated from Three.js -400 to Game +400');
    assert.equal(Number(getOrCreate('gen-y').value), 120);
    assert.equal(Number(getOrCreate('gen-z').value), 300);

    assert.ok(window.generatorPreviewGroup, 'Live preview group created');
    window.saveGeneratedCircle();
    assert.equal(window.generatorPreviewGroup, null, 'Live preview cleaned up after save');
    assert.equal(window.sceneryObjects.length, 12);
    assert.equal(getOrCreate('total-count').textContent, 'Total: 12');
});

// -------------------------------------------------------------------------
// 13. Extend with Pitch (Multi-Selection updates selection & 3D highlights properly)
// -------------------------------------------------------------------------
test('13. Extend with Pitch (Multi): selects newly created platforms via selectObject()', () => {
    resetTestScene([
        { UniqueName: 'g-Ramp_Platform_flat_1', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'g-Ramp_Platform_flat_2', type: 'Platform_flat', globalPosition: { x: 50, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    window.selectObject(window.sceneryObjects);
    window.handleExtendWithPitchMulti();
    getOrCreate('extend-edge-direction').value = '+z';
    getOrCreate('extend-angle-offset').value = '15';
    getOrCreate('extend-repeat-count').value = '1';
    getOrCreate('extend-create-new-group').checked = false;

    window.closeExtendModal(true);

    // 2 original + 2 sources * (1 + 1 repeat) = 6 total
    assert.equal(window.sceneryObjects.length, 6);
    assert.equal(window.selectedObjects.length, 4, 'All 4 newly created platforms must be selected');
    assert.equal(window.selectedObject.UniqueName, window.selectedObjects[0].UniqueName, 'Primary selectedObject must match first new platform');
    assert.equal(new Set(window.sceneryObjects.map(o => o.UniqueName)).size, 6);
});

// -------------------------------------------------------------------------
// 14. Multi-Selection Actions: Location, Rotation, Duplicate, Delete
// -------------------------------------------------------------------------
test('14. Multi-Selection Tools: location shift, group rotation, duplicate (+50Y), multi-delete', () => {
    resetTestScene([
        { UniqueName: 'g-M_P_1', type: 'Platform_flat', globalPosition: { x: 0, y: 10, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        { UniqueName: 'g-M_P_2', type: 'Platform_flat', globalPosition: { x: 100, y: 10, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    window.selectObject(window.sceneryObjects);

    // Multi-location shift average X from 50 -> 150 (+100 delta)
    const posX = getOrCreate('prop-pos-x', 'input');
    const posY = getOrCreate('prop-pos-y', 'input');
    const posZ = getOrCreate('prop-pos-z', 'input');
    posX.dataset.prevAvg = '50'; posX.value = '150';
    posY.dataset.prevAvg = '10'; posY.value = '10';
    posZ.dataset.prevAvg = '0';  posZ.value = '0';
    window.handleMultiLocationChange();

    assert.equal(window.sceneryObjects[0].globalPosition.x, 100);
    assert.equal(window.sceneryObjects[1].globalPosition.x, 200);

    // Multi-rotation yaw +90 around center (150, 10, 0)
    const rotR = getOrCreate('prop-rot-roll', 'input');
    const rotP = getOrCreate('prop-rot-pitch', 'input');
    const rotY = getOrCreate('prop-rot-yaw', 'input');
    rotR.dataset.prevVal = '0'; rotR.value = '0';
    rotP.dataset.prevVal = '0'; rotP.value = '0';
    rotY.dataset.prevVal = '0'; rotY.value = '90';
    window.handleMultiRotationChange();

    assert.ok(Math.abs(window.sceneryObjects[0].globalPosition.x - 150) < 0.01);
    assert.ok(Math.abs(window.sceneryObjects[1].globalPosition.x - 150) < 0.01);

    // Multi-duplicate creates 2 copies offset Y+50 and selects them
    window.handleDuplicateSelectedObjects();
    assert.equal(window.sceneryObjects.length, 4);
    assert.equal(window.selectedObjects.length, 2);
    assert.equal(window.selectedObjects[0].globalPosition.y, 60);

    // Multi-delete removes selected copies cleanly
    window.handleDeleteSelectedObjects();
    window.closeModal(true);
    assert.equal(window.sceneryObjects.length, 2);
    assert.equal(window.selectedObjects.length, 0);
});

// -------------------------------------------------------------------------
// 15. Undo/Redo state-restored syncs missionData & rebuilds meshes + stats
// -------------------------------------------------------------------------
test('15. Undo/Redo state-restored: updates window.missionData, rebuilds meshes & stats', () => {
    resetTestScene([
        { UniqueName: 'BeforeUndo', type: 'Platform_flat', globalPosition: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
    ]);

    const listeners = new Map();
    window.appState = {
        addEventListener(type, fn) { listeners.set(type, fn); }
    };
    initUndoRedoSync();

    const restoredMission = {
        scenery: [
            { UniqueName: 'AfterUndo_1', type: 'Platform_flat', globalPosition: { x: 10, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            { UniqueName: 'AfterUndo_2', type: 'Cylinder2', globalPosition: { x: 50, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }
        ]
    };

    listeners.get('state-restored')({ detail: { mission: restoredMission } });

    assert.equal(window.missionData, restoredMission, 'window.missionData must point to restored snapshot');
    assert.equal(window.sceneryObjects.length, 2);
    assert.equal(window.objectMeshes.has('BeforeUndo'), false);
    assert.equal(window.objectMeshes.has('AfterUndo_1'), true);
    assert.equal(window.objectMeshes.has('AfterUndo_2'), true);
    assert.equal(getOrCreate('total-count').textContent, 'Total: 2');
});

console.log(`\n🎉 ALL ${passed}/${passed} COMPREHENSIVE 3D SCENERY VIEWER TOOL TESTS PASSED!`);
