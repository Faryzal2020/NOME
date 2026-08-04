import { THREE } from './three-globals.js';

// extender-actions.js - User actions: Delete, Group, Ungroup
/**
 * Deletes the specified object from the scene and data
 * @param {Object} objectToDelete - The object to delete
 * @param {Array} allObjects - The array of all scenery objects
 * @param {Map} objectMeshes - The map of meshes
 * @param {THREE.Scene} scene - The scene
 * @returns {boolean} True if deleted successfully
 */
function deleteObject(objectToDelete, allObjects, objectMeshes, scene) {
    if (!objectToDelete) return false;

    // Remove from array
    const index = allObjects.findIndex(obj => obj.UniqueName === objectToDelete.UniqueName);
    if (index !== -1) {
        allObjects.splice(index, 1);
    }

    // Remove from scene and memory
    const mesh = objectMeshes.get(objectToDelete.UniqueName);
    if (mesh) {
        scene.remove(mesh);
        if (mesh.geometry) mesh.geometry.dispose();
        if (mesh.material) mesh.material.dispose();
        objectMeshes.delete(objectToDelete.UniqueName);
    }

    // Also remove any extender arrows if this was the selected object
    if (window.selectedObject && window.selectedObject.UniqueName === objectToDelete.UniqueName) {
        if (window.removeDirectionalArrows && window.scene && window.directionArrows) {
            window.removeDirectionalArrows(window.scene, window.directionArrows);
        }
    }

    return true;
}
window.deleteObject = deleteObject;

/**
 * Adds an object to a new group (renaming it)
 * @param {Object} objectToGroup - The object to group
 * @param {string} newGroupName - The name of the group
 * @param {Array} allObjects - All objects for name checking
 * @param {Object} extenderUtils - Object containing utilities like generateDuplicateName
 * @returns {Object|null} The updated object or null if failed
 */
function addObjectToGroup(objectToGroup, newGroupName, allObjects, extenderUtils) {
    if (!objectToGroup || !newGroupName) return null;

    // Use global parseGroupName
    const pFunc = window.parseGroupName || parseGroupName;
    const parsed = pFunc(objectToGroup.UniqueName);
    const baseName = parsed.baseName;
    const number = parsed.number;

    let newNameBase = `g-${newGroupName}_${baseName}`;
    let newUniqueName = number !== null ? `${newNameBase}_${number}` : newNameBase;

    if (allObjects.some(obj => obj.UniqueName === newUniqueName)) {
        let counter = number || 1;
        while (allObjects.some(obj => obj.UniqueName === newUniqueName)) {
            counter++;
            newUniqueName = `${newNameBase}_${counter}`;
        }
    }

    return window.renameObject(objectToGroup, newUniqueName, allObjects);
}
window.addObjectToGroup = addObjectToGroup;

/**
 * Removes an object from its group
 * @param {Object} objectToUngroup 
 * @param {Array} allObjects 
 * @returns {Object|null} The updated object
 */
function removeObjectFromGroup(objectToUngroup, allObjects) {
    if (!objectToUngroup) return null;

    // Use global parseGroupName
    const pFunc = window.parseGroupName || parseGroupName;
    const parsed = pFunc(objectToUngroup.UniqueName);
    if (!parsed.groupName) return null; // Not in a group

    let newNameBase = parsed.baseName;
    let newUniqueName = parsed.number !== null ? `${newNameBase}_${parsed.number}` : newNameBase;

    if (allObjects.some(obj => obj.UniqueName === newUniqueName)) {
        let counter = parsed.number || 1;
        while (allObjects.some(obj => obj.UniqueName === newUniqueName)) {
            counter++;
            newUniqueName = `${newNameBase}_${counter}`;
        }
    }

    return window.renameObject(objectToUngroup, newUniqueName, allObjects);
}
window.removeObjectFromGroup = removeObjectFromGroup;

/**
 * Helper to rename object in place
 */
function renameObject(obj, newName, allObjects) {
    const oldName = obj.UniqueName;
    obj.UniqueName = newName;

    // Update Map
    if (window.objectMeshes && window.objectMeshes.has(oldName)) {
        const mesh = window.objectMeshes.get(oldName);
        window.objectMeshes.delete(oldName);
        window.objectMeshes.set(newName, mesh);
        if (mesh.userData && mesh.userData.objectData) {
            mesh.userData.objectData.UniqueName = newName;
        }
    }

    return obj;
}
window.renameObject = renameObject;

/**
 * Deletes all objects in the same group as the specified object
 * @param {Object} groupObject - An object from the group to delete
 * @param {Array} allObjects - The array of all scenery objects
 * @param {Map} objectMeshes - The map of meshes
 * @param {THREE.Scene} scene - The scene
 * @returns {number} Number of objects deleted
 */
function deleteGroup(groupObject, allObjects, objectMeshes, scene) {
    if (!groupObject) return 0;

    // Use global parseGroupName
    const pFunc = window.parseGroupName || parseGroupName;
    const parsed = pFunc(groupObject.UniqueName);
    if (!parsed.groupName) return 0; // Not in a group

    const groupPrefix = `g-${parsed.groupName}_`;
    const objectsToDelete = allObjects.filter(obj => obj.UniqueName.startsWith(groupPrefix));

    console.log(`[DeleteGroup] Deleting ${objectsToDelete.length} objects from group "${parsed.groupName}"`);

    let deletedCount = 0;
    objectsToDelete.forEach(obj => {
        if (window.deleteObject(obj, allObjects, objectMeshes, scene)) {
            deletedCount++;
        }
    });

    return deletedCount;
}
window.deleteGroup = deleteGroup;
