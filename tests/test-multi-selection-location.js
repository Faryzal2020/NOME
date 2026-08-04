// test-multi-selection-location.js - Unit tests for Multi-Selection Average Location editing
const assert = require('assert');

console.log("=== RUNNING MULTI-SELECTION AVERAGE LOCATION TESTS ===");

// Mock DOM elements
class MockElement {
    constructor(tagName, attrs = {}) {
        this.tagName = tagName;
        this.id = attrs.id || '';
        this.value = attrs.value || '';
        this.dataset = attrs.dataset || {};
        this.attributes = new Map();
        if (attrs['data-prev-avg'] !== undefined) {
            this.dataset.prevAvg = String(attrs['data-prev-avg']);
            this.attributes.set('data-prev-avg', String(attrs['data-prev-avg']));
        }
    }
    getAttribute(name) {
        return this.attributes.get(name) || this.dataset[name.replace('data-', '')] || null;
    }
    setAttribute(name, val) {
        this.attributes.set(name, String(val));
    }
    focus() {}
    select() {}
}

const domElements = new Map();
global.document = {
    activeElement: null,
    getElementById: (id) => domElements.get(id) || null
};

// Mock state
const sceneryObjects = [
    { UniqueName: 'Platform_1', type: 'Platform_flat', globalPosition: { x: 100, y: 100, z: 200 } },
    { UniqueName: 'Platform_2', type: 'Platform_flat', globalPosition: { x: 200, y: 198.4, z: 300 } }
];

const objectMeshes = new Map();
sceneryObjects.forEach(obj => {
    objectMeshes.set(obj.UniqueName, {
        position: {
            x: -obj.globalPosition.x,
            y: obj.globalPosition.y,
            z: obj.globalPosition.z,
            set: function(x, y, z) {
                this.x = x;
                this.y = y;
                this.z = z;
            }
        }
    });
});

global.window = global;
global.sceneryObjects = sceneryObjects;
global.objectMeshes = objectMeshes;
global.selectedObjects = [...sceneryObjects];
global.updateGizmos = () => {};
global.populateObjectList = () => {};

// Mock showMultiProperties
global.showMultiProperties = function(objects) {
    let sumX = 0, sumY = 0, sumZ = 0;
    objects.forEach(obj => {
        sumX += obj.globalPosition.x;
        sumY += obj.globalPosition.y;
        sumZ += obj.globalPosition.z;
    });
    const rawAvgX = sumX / objects.length;
    const rawAvgY = sumY / objects.length;
    const rawAvgZ = sumZ / objects.length;

    domElements.set('prop-pos-x', new MockElement('input', { id: 'prop-pos-x', value: rawAvgX.toFixed(1), 'data-prev-avg': rawAvgX }));
    domElements.set('prop-pos-y', new MockElement('input', { id: 'prop-pos-y', value: rawAvgY.toFixed(1), 'data-prev-avg': rawAvgY }));
    domElements.set('prop-pos-z', new MockElement('input', { id: 'prop-pos-z', value: rawAvgZ.toFixed(1), 'data-prev-avg': rawAvgZ }));
};

// Function under test: handleMultiLocationChange
function handleMultiLocationChange() {
    if (!Array.isArray(window.selectedObjects) || window.selectedObjects.length === 0) return;

    const inputX = document.getElementById('prop-pos-x');
    const inputY = document.getElementById('prop-pos-y');
    const inputZ = document.getElementById('prop-pos-z');

    if (!inputX || !inputY || !inputZ) return;

    const newX = parseFloat(inputX.value);
    const newY = parseFloat(inputY.value);
    const newZ = parseFloat(inputZ.value);

    const prevX = parseFloat(inputX.dataset ? inputX.dataset.prevAvg : inputX.getAttribute('data-prev-avg'));
    const prevY = parseFloat(inputY.dataset ? inputY.dataset.prevAvg : inputY.getAttribute('data-prev-avg'));
    const prevZ = parseFloat(inputZ.dataset ? inputZ.dataset.prevAvg : inputZ.getAttribute('data-prev-avg'));

    if (isNaN(newX) || isNaN(newY) || isNaN(newZ) || isNaN(prevX) || isNaN(prevY) || isNaN(prevZ)) return;

    const deltaX = newX - prevX;
    const deltaY = newY - prevY;
    const deltaZ = newZ - prevZ;

    if (Math.abs(deltaX) < 0.0001 && Math.abs(deltaY) < 0.0001 && Math.abs(deltaZ) < 0.0001) return;

    window.selectedObjects.forEach(obj => {
        obj.globalPosition.x += deltaX;
        obj.globalPosition.y += deltaY;
        obj.globalPosition.z += deltaZ;

        const mesh = window.objectMeshes ? window.objectMeshes.get(obj.UniqueName) : null;
        if (mesh) {
            mesh.position.set(
                -obj.globalPosition.x,
                obj.globalPosition.y,
                obj.globalPosition.z
            );
        }
    });

    if (typeof window.updateGizmos === 'function') {
        window.updateGizmos();
    }

    if (typeof window.populateObjectList === 'function' && Array.isArray(window.sceneryObjects)) {
        window.populateObjectList(window.sceneryObjects);
    }

    showMultiProperties(window.selectedObjects);
}

// Test 1: Initial Averages
console.log("\nTest 1: Initial Average Location Calculation");
showMultiProperties(global.selectedObjects);
const initialAvgY = parseFloat(domElements.get('prop-pos-y').value);
assert.strictEqual(initialAvgY, 149.2, "Initial Average Y is 149.2 ((100 + 198.4)/2)");

// Test 2: Changing Average Y from 149.2 to 160
console.log("\nTest 2: Modifying Average Y to 160");
domElements.get('prop-pos-y').value = '160';
handleMultiLocationChange();

// Check object 1 & 2 Y positions
const obj1 = sceneryObjects[0];
const obj2 = sceneryObjects[1];

console.log(`Obj1 Y: ${obj1.globalPosition.y.toFixed(2)}, Obj2 Y: ${obj2.globalPosition.y.toFixed(2)}`);
assert.strictEqual(Math.abs(obj1.globalPosition.y - 110.8) < 0.001, true, "Obj1 Y shifted from 100 to 110.8 (delta +10.8)");
assert.strictEqual(Math.abs(obj2.globalPosition.y - 209.2) < 0.001, true, "Obj2 Y shifted from 198.4 to 209.2 (delta +10.8)");

// Check mesh positions
const mesh1 = objectMeshes.get(obj1.UniqueName);
const mesh2 = objectMeshes.get(obj2.UniqueName);
assert.strictEqual(mesh1.position.y, obj1.globalPosition.y, "Mesh1 position.y matches obj1.globalPosition.y");
assert.strictEqual(mesh2.position.y, obj2.globalPosition.y, "Mesh2 position.y matches obj2.globalPosition.y");

// Check updated average Y in input
const newAvgYInput = parseFloat(domElements.get('prop-pos-y').value);
assert.strictEqual(newAvgYInput, 160, "Updated average Y input is now 160.0");

console.log("✅ Test 2 Passed: Changing average Y correctly subtracts previous average Y and offsets all selected objects!");

// Test 3: Modifying X and Z axes simultaneously
console.log("\nTest 3: Modifying X and Z axes simultaneously");
// Current average X = (100 + 200)/2 = 150. Current average Z = (200 + 300)/2 = 250.
domElements.get('prop-pos-x').value = '200'; // Delta X = +50
domElements.get('prop-pos-z').value = '200'; // Delta Z = -50
handleMultiLocationChange();

assert.strictEqual(obj1.globalPosition.x, 150, "Obj1 X shifted from 100 to 150 (+50)");
assert.strictEqual(obj2.globalPosition.x, 250, "Obj2 X shifted from 200 to 250 (+50)");
assert.strictEqual(obj1.globalPosition.z, 150, "Obj1 Z shifted from 200 to 150 (-50)");
assert.strictEqual(obj2.globalPosition.z, 250, "Obj2 Z shifted from 300 to 250 (-50)");

console.log("✅ Test 3 Passed: Multi-axis position modifications shift all objects correctly!");

console.log("\n🎉 ALL MULTI-SELECTION LOCATION TESTS PASSED!");
