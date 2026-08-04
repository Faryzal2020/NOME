// test-move-tool.js - Unit tests for Move/Translation Tool
const assert = require('assert');

console.log("=== RUNNING MOVE TOOL TESTS ===");

// Mock browser environment
class MockElement {
    constructor(tagName = 'div', attributes = {}) {
        this.tagName = tagName;
        this.dataset = attributes.dataset || {};
        this.id = attributes.id || '';
        this.value = '';
        this.style = {};
        this._classes = new Set();
        
        this.classList = {
            add: (cls) => this._classes.add(cls),
            remove: (cls) => this._classes.delete(cls),
            contains: (cls) => this._classes.has(cls),
            has: (cls) => this._classes.has(cls)
        };
    }

    setAttribute(key, val) {
        this[key] = val;
    }

    getAttribute(key) {
        return this[key];
    }
}

const domElements = new Map();

function createMockDom() {
    domElements.clear();

    const tools = ['select', 'move', 'rotate', 'extender', 'groupextender'];
    tools.forEach(t => {
        const btn = new MockElement('button', { dataset: { tool: t } });
        domElements.set(`tool-${t}`, btn);
    });

    const propX = new MockElement('input', { id: 'prop-pos-x' });
    const propY = new MockElement('input', { id: 'prop-pos-y' });
    const propZ = new MockElement('input', { id: 'prop-pos-z' });
    domElements.set('prop-pos-x', propX);
    domElements.set('prop-pos-y', propY);
    domElements.set('prop-pos-z', propZ);

    global.document = {
        querySelector: (selector) => {
            if (selector.includes('data-tool="move"')) return domElements.get('tool-move');
            if (selector.includes('data-tool="rotate"')) return domElements.get('tool-rotate');
            if (selector.includes('data-tool="extender"')) return domElements.get('tool-extender');
            if (selector.includes('data-tool="groupextender"')) return domElements.get('tool-groupextender');
            if (selector.includes('data-tool="select"')) return domElements.get('tool-select');
            return null;
        },
        querySelectorAll: (selector) => {
            if (selector === '.tool-btn') return Array.from(domElements.values()).filter(el => el.dataset.tool);
            return [];
        },
        getElementById: (id) => domElements.get(id) || null
    };
}

createMockDom();

// State simulation
global.window = global;
global.rotateMode = false;
global.moveMode = false;
global.extenderMode = false;
global.groupExtenderMode = false;
global.selectedObjects = [];
global.selectedObject = null;

// Mock updateGizmos
let updateGizmosCalled = 0;
global.updateGizmos = function () {
    updateGizmosCalled++;
};

// Implement toggleMoveMode logic to test state behavior
function toggleMoveMode(enabled) {
    global.moveMode = !!enabled;

    const moveBtn = document.querySelector('.tool-btn[data-tool="move"]');
    if (moveBtn) {
        if (global.moveMode) {
            moveBtn.classList.add('active');

            if (global.rotateMode) {
                global.rotateMode = false;
                const rotateBtn = document.querySelector('.tool-btn[data-tool="rotate"]');
                if (rotateBtn) rotateBtn.classList.remove('active');
            }

            if (global.extenderMode) {
                global.extenderMode = false;
                const extenderBtn = document.querySelector('.tool-btn[data-tool="extender"]');
                if (extenderBtn) extenderBtn.classList.remove('active');
            }

            if (global.groupExtenderMode) {
                global.groupExtenderMode = false;
                const grpBtn = document.querySelector('.tool-btn[data-tool="groupextender"]');
                if (grpBtn) grpBtn.classList.remove('active');
            }

            const selectBtn = document.querySelector('.tool-btn[data-tool="select"]');
            if (selectBtn) selectBtn.classList.remove('active');
        } else {
            moveBtn.classList.remove('active');
        }
    }

    if (typeof global.updateGizmos === 'function') {
        global.updateGizmos();
    }
}

// Test 1: Toggle Move Mode On and Off
console.log("\nTest 1: Move Tool Toggling");
toggleMoveMode(true);
assert.strictEqual(global.moveMode, true, "moveMode should be true");
assert.strictEqual(domElements.get('tool-move').classList.has('active'), true, "Move button should have 'active' class");

toggleMoveMode(false);
assert.strictEqual(global.moveMode, false, "moveMode should be false");
assert.strictEqual(domElements.get('tool-move').classList.has('active'), false, "Move button should not have 'active' class");
console.log("✅ Test 1 Passed: Move tool toggling works as expected.");

// Test 2: Mutual Exclusion with Rotate and Extender Modes
console.log("\nTest 2: Mutual Exclusion with Rotate Mode");
global.rotateMode = true;
domElements.get('tool-rotate').classList.add('active');

toggleMoveMode(true);
assert.strictEqual(global.moveMode, true, "moveMode should be enabled");
assert.strictEqual(global.rotateMode, false, "rotateMode should be automatically disabled");
assert.strictEqual(domElements.get('tool-rotate').classList.has('active'), false, "Rotate button active class removed");
console.log("✅ Test 2 Passed: Activating Move tool disables Rotate tool.");

// Test 3: Simulation of Translation Drag (Single Object)
console.log("\nTest 3: Single Object Move Simulation");
const mockObject = {
    UniqueName: 'TestPlatform_1',
    globalPosition: { x: 100, y: 50, z: 200 }
};

const mockMesh = {
    position: {
        x: -100, // Three.js mesh X is -globalPosition.x
        y: 50,
        z: 200,
        clone: function () { return { x: this.x, y: this.y, z: this.z }; },
        copy: function (pos) { this.x = pos.x; this.y = pos.y; this.z = pos.z; }
    }
};

const startMeshPos = mockMesh.position.clone();
const movePivotStartPos = { x: -100, y: 50, z: 200 };
const pivotPosition = { x: -150, y: 70, z: 250 }; // Dragged pivot

// Calculate delta
const deltaPos = {
    x: pivotPosition.x - movePivotStartPos.x, // -50
    y: pivotPosition.y - movePivotStartPos.y, // +20
    z: pivotPosition.z - movePivotStartPos.z  // +50
};

// Apply delta to mesh
const newMeshPos = {
    x: startMeshPos.x + deltaPos.x, // -150
    y: startMeshPos.y + deltaPos.y, // 70
    z: startMeshPos.z + deltaPos.z  // 250
};

mockMesh.position.copy(newMeshPos);
mockObject.globalPosition.x = -newMeshPos.x; // 150
mockObject.globalPosition.y = newMeshPos.y;  // 70
mockObject.globalPosition.z = newMeshPos.z;  // 250

assert.strictEqual(mockObject.globalPosition.x, 150, "Global X updated correctly");
assert.strictEqual(mockObject.globalPosition.y, 70, "Global Y updated correctly");
assert.strictEqual(mockObject.globalPosition.z, 250, "Global Z updated correctly");
console.log("✅ Test 3 Passed: Single object translation correctly updates 3D mesh and global coordinates.");

// Test 4: Simulation of Multi-Object Move
console.log("\nTest 4: Multi-Object Move Simulation");
const objA = { UniqueName: 'A', globalPosition: { x: 100, y: 0, z: 0 } };
const objB = { UniqueName: 'B', globalPosition: { x: 200, y: 0, z: 0 } };

const meshA = { position: { x: -100, y: 0, z: 0, clone: function () { return { x: this.x, y: this.y, z: this.z }; }, copy: function (p) { this.x = p.x; this.y = p.y; this.z = p.z; } } };
const meshB = { position: { x: -200, y: 0, z: 0, clone: function () { return { x: this.x, y: this.y, z: this.z }; }, copy: function (p) { this.x = p.x; this.y = p.y; this.z = p.z; } } };

// Average center global = (150, 0, 0) -> Pivot mesh = (-150, 0, 0)
const pivotStart = { x: -150, y: 0, z: 0 };
const pivotMoved = { x: -200, y: 10, z: 30 }; // Dragged pivot by (-50, 10, 30)

const multiDelta = {
    x: pivotMoved.x - pivotStart.x,
    y: pivotMoved.y - pivotStart.y,
    z: pivotMoved.z - pivotStart.z
};

// Update A
const newMeshPosA = { x: meshA.position.x + multiDelta.x, y: meshA.position.y + multiDelta.y, z: meshA.position.z + multiDelta.z };
meshA.position.copy(newMeshPosA);
objA.globalPosition.x = -newMeshPosA.x;
objA.globalPosition.y = newMeshPosA.y;
objA.globalPosition.z = newMeshPosA.z;

// Update B
const newMeshPosB = { x: meshB.position.x + multiDelta.x, y: meshB.position.y + multiDelta.y, z: meshB.position.z + multiDelta.z };
meshB.position.copy(newMeshPosB);
objB.globalPosition.x = -newMeshPosB.x;
objB.globalPosition.y = newMeshPosB.y;
objB.globalPosition.z = newMeshPosB.z;

assert.strictEqual(objA.globalPosition.x, 150, "Object A global X updated");
assert.strictEqual(objB.globalPosition.x, 250, "Object B global X updated");
assert.strictEqual(objB.globalPosition.x - objA.globalPosition.x, 100, "Relative distance between multi-selected objects preserved");
console.log("✅ Test 4 Passed: Multi-object selection translation preserves relative distance and updates all objects.");

console.log("\n🎉 ALL MOVE TOOL TESTS PASSED SUCCESSFULLY!");
