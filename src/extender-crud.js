// extender-crud.js - Object duplication and JSON manipulation

/**
 * Duplicates an object in the specified direction
 * @param {Object} sourceObject - Source object from mission data
 * @param {string} direction - Direction like "+X", "-Y", etc.
 * @param {Array} allObjects - All scenery objects array
 * @param {Object} dimensions - Object dimensions
 * @param {number} autoGroupCounter - Auto group counter
 * @returns {Object} { newObject, updatedSourceObject, updatedCounter }
 */
function duplicateObjectInDirection(sourceObject, direction, allObjects, dimensions, autoGroupCounter) {
    // Generate new name using global function
    const nameResult = window.generateDuplicateName(sourceObject, allObjects, autoGroupCounter);

    // Calculate new position using global function
    const newPosition = window.calculateDuplicatePosition(sourceObject, direction, dimensions);

    // Deep clone the source object
    const newObject = JSON.parse(JSON.stringify(sourceObject));

    // Update new object properties
    newObject.UniqueName = nameResult.newName;
    newObject.globalPosition = newPosition;
    // Rotation stays the same

    // Prepare updated source object if it needs renaming
    let updatedSourceObject = null;
    if (nameResult.renamedSourceName) {
        updatedSourceObject = { ...sourceObject };
        updatedSourceObject.UniqueName = nameResult.renamedSourceName;
    }

    return {
        newObject: newObject,
        updatedSourceObject: updatedSourceObject,
        updatedCounter: nameResult.updatedCounter
    };
}
window.duplicateObjectInDirection = duplicateObjectInDirection;

/**
 * Inserts a new object into the mission data array next to the source
 * @param {Array} objectsArray - The scenery objects array
 * @param {Object} sourceObject - The source object
 * @param {Object} newObject - The new object to insert
 * @param {Object} updatedSourceObject - Updated source object (if renamed), or null
 * @returns {number} Index where object was inserted
 */
function insertObjectIntoArray(objectsArray, sourceObject, newObject, updatedSourceObject) {
    // Find source object index
    const sourceIndex = objectsArray.findIndex(obj => obj.UniqueName === sourceObject.UniqueName);

    if (sourceIndex === -1) {
        // Source not found - add to end
        objectsArray.push(newObject);
        return objectsArray.length - 1;
    }

    // If source needs to be renamed, update it in-place
    if (updatedSourceObject) {
        objectsArray[sourceIndex] = updatedSourceObject;
    }

    // Insert new object right after source
    objectsArray.splice(sourceIndex + 1, 0, newObject);

    return sourceIndex + 1;
}
window.insertObjectIntoArray = insertObjectIntoArray;

/**
 * Updates an object's UniqueName in the mission data
 * @param {Array} objectsArray - The scenery objects array
 * @param {string} oldName - Old UniqueName
 * @param {string} newName - New UniqueName
 * @returns {boolean} True if successful
 */
function renameObjectInArray(objectsArray, oldName, newName) {
    const obj = objectsArray.find(o => o.UniqueName === oldName);
    if (obj) {
        obj.UniqueName = newName;
        return true;
    }
    return false;
}
window.renameObjectInArray = renameObjectInArray;

/**
 * Finds an object by UniqueName
 * @param {Array} objectsArray - The scenery objects array
 * @param {string} uniqueName - UniqueName to find
 * @returns {Object|null} The object or null if not found
 */
function findObjectByName(objectsArray, uniqueName) {
    return objectsArray.find(obj => obj.UniqueName === uniqueName) || null;
}
window.findObjectByName = findObjectByName;
