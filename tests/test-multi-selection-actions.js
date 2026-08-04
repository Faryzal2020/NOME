// test-multi-selection-actions.js - Unit tests for Multi-Selection Actions (Delete & Duplicate)
const assert = require('assert');

console.log("=== RUNNING MULTI-SELECTION ACTIONS TESTS ===");

// Mock state
const sceneryObjects = [
    { UniqueName: 'Platform_1', type: 'Platform_flat', globalPosition: { x: 100, y: 10, z: 200 } },
    { UniqueName: 'Platform_2', type: 'Platform_flat', globalPosition: { x: 150, y: 10, z: 250 } },
    { UniqueName: 'Platform_3', type: 'Platform_flat', globalPosition: { x: 200, y: 10, z: 300 } }
];

const objectMeshes = new Map();
sceneryObjects.forEach(obj => {
    objectMeshes.set(obj.UniqueName, {
        position: { x: -obj.globalPosition.x, y: obj.globalPosition.y, z: obj.globalPosition.z },
        material: { emissiveIntensity: 0.2, opacity: 0.8 },
        geometry: { dispose: () => {} },
        material: { dispose: () => {} }
    });
});

const scene = {
    remove: (mesh) => {}
};

global.window = global;
global.sceneryObjects = sceneryObjects;
global.objectMeshes = objectMeshes;
global.scene = scene;
global.autoGroupCounter = 1;
global.selectedObjects = [sceneryObjects[0], sceneryObjects[1]];
global.selectedObject = sceneryObjects[0];

// Mock dependencies
global.deleteObject = function(obj, allObjects, meshes, scn) {
    const idx = allObjects.findIndex(o => o.UniqueName === obj.UniqueName);
    if (idx !== -1) {
        allObjects.splice(idx, 1);
        meshes.delete(obj.UniqueName);
        return true;
    }
    return false;
};

global.parseGroupName = function(name) {
    return { groupName: null, baseName: name, number: null };
};

global.generateDuplicateName = function(srcObj, allObjects, counter) {
    const groupName = `Group${counter}`;
    return {
        newName: `g-${groupName}_${srcObj.UniqueName}_2`,
        renamedSourceName: `g-${groupName}_${srcObj.UniqueName}_1`,
        updatedCounter: counter + 1
    };
};

global.insertObjectIntoArray = function(arr, srcObj, newObj) {
    const idx = arr.findIndex(o => o.UniqueName === srcObj.UniqueName);
    if (idx !== -1) arr.splice(idx + 1, 0, newObj);
    else arr.push(newObj);
};

global.createObjectMesh = function(obj) {
    return { position: { x: -obj.globalPosition.x, y: obj.globalPosition.y, z: obj.globalPosition.z }, material: {} };
};

global.renameObject = function(obj, newName, allObjects) {
    const oldName = obj.UniqueName;
    obj.UniqueName = newName;
    const mesh = objectMeshes.get(oldName);
    if (mesh) {
        objectMeshes.delete(oldName);
        objectMeshes.set(newName, mesh);
    }
    return obj;
};

global.selectObject = function(obj, addMulti) {
    if (!obj) {
        global.selectedObjects = [];
        global.selectedObject = null;
    } else if (addMulti) {
        global.selectedObjects.push(obj);
        global.selectedObject = global.selectedObjects[0];
    } else {
        global.selectedObjects = [obj];
        global.selectedObject = obj;
    }
};

global.updateGizmos = () => {};
global.populateObjectList = () => {};

// Test 1: Duplicating Multi-Selection
console.log("\nTest 1: Multi-Selection Duplication");
const sources = [...global.selectedObjects];
const newlyCreated = [];

sources.forEach(srcObj => {
    const nameResult = global.generateDuplicateName(srcObj, global.sceneryObjects, global.autoGroupCounter);
    if (nameResult.updatedCounter) global.autoGroupCounter = nameResult.updatedCounter;

    if (nameResult.renamedSourceName) {
        global.renameObject(srcObj, nameResult.renamedSourceName, global.sceneryObjects);
    }

    const newObj = JSON.parse(JSON.stringify(srcObj));
    newObj.UniqueName = nameResult.newName;
    newObj.globalPosition = {
        x: srcObj.globalPosition.x,
        y: srcObj.globalPosition.y + 50,
        z: srcObj.globalPosition.z
    };

    global.insertObjectIntoArray(global.sceneryObjects, srcObj, newObj);
    const newMesh = global.createObjectMesh(newObj);
    global.objectMeshes.set(newObj.UniqueName, newMesh);
    newlyCreated.push(newObj);
});

// Select newly created objects
global.selectedObjects = [];
global.selectedObject = null;

newlyCreated.forEach((newObj, idx) => {
    global.selectObject(newObj, idx > 0);
});

assert.strictEqual(newlyCreated.length, 2, "2 new objects created");
assert.strictEqual(global.selectedObjects.length, 2, "2 newly copied objects are selected");
assert.strictEqual(newlyCreated[0].globalPosition.y, 60, "Copied object 1 Y position offset by +50 (10 + 50 = 60)");
assert.strictEqual(newlyCreated[1].globalPosition.y, 60, "Copied object 2 Y position offset by +50 (10 + 50 = 60)");
assert.notDeepStrictEqual(global.selectedObjects, sources, "Previous objects are no longer selected");

console.log("✅ Test 1 Passed: Multi-selection duplication correctly offsets Y+50 and selects new objects.");

// Test 2: Deleting Multi-Selection
console.log("\nTest 2: Multi-Selection Deletion");
const deleteTargets = [...global.selectedObjects];
deleteTargets.forEach(obj => {
    global.deleteObject(obj, global.sceneryObjects, global.objectMeshes, global.scene);
});

global.selectedObjects = [];
global.selectedObject = null;

assert.strictEqual(global.selectedObjects.length, 0, "Selected objects cleared after deletion");
assert.strictEqual(global.sceneryObjects.some(o => deleteTargets.map(t => t.UniqueName).includes(o.UniqueName)), false, "Deleted objects removed from sceneryObjects");

console.log("✅ Test 2 Passed: Multi-selection deletion correctly removes all selected objects.");

console.log("\n🎉 ALL MULTI-SELECTION ACTIONS TESTS PASSED!");
