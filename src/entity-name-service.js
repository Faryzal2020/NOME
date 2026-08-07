/**
 * entity-name-service.js
 * 
 * Standardized Entity & Group Naming Service for Nuclear Option Mission Editor.
 * 
 * SPECIFICATION RULES:
 * 1. GROUP DEFINITION:
 *    An entity belongs to a group if its UniqueName starts with the prefix "g-<groupName>_".
 *    Example: "g-Platform_1_Platform_1" -> groupName is "Platform", rest of name is "1_Platform_1".
 *    Renaming group "Platform" to "Platform1" transforms "g-Platform_1_Platform_1" into "g-Platform1_1_Platform_1".
 * 
 * 2. NAMING CONSTRAINTS:
 *    - UniqueName NEVER contains whitespace.
 *    - groupName NEVER contains underscores ('_') or 'g-' prefix. Group name is everything between 'g-' and the first underscore.
 *    - UniqueName MUST be strictly unique across all entities in a mission file.
 * 
 * 3. DEDUPLICATION:
 *    - All tools (Extend, Batch Extend, Duplication, Group Rename, Group Change) must use this service
 *      to ensure unique name deduplication by appending/incrementing trailing sequence numbers (_1, _2, _3...)
 *      until a collision-free UniqueName is established.
 */

/**
 * Parses a UniqueName into its group component, base/rest component, and sequence number.
 * @param {string} uniqueName - The entity's UniqueName (e.g. "g-Platform_1_Platform_1")
 * @returns {Object} { groupName: string|null, baseName: string, number: number|null }
 */
export function parseGroupName(uniqueName) {
    if (!uniqueName || typeof uniqueName !== 'string') {
        return { groupName: null, baseName: '', number: null };
    }

    // Strip whitespace just in case
    const cleanName = uniqueName.trim();

    // Match g-[groupName]_[restOfName] where groupName contains no underscores
    const groupMatch = cleanName.match(/^g-([^_]+)_(.+)$/);

    if (groupMatch) {
        const groupName = groupMatch[1];
        const restOfName = groupMatch[2];

        // Check if restOfName ends with _<number>
        const numberMatch = restOfName.match(/^(.+)_(\d+)$/);
        if (numberMatch) {
            return {
                groupName: groupName,
                baseName: numberMatch[1],
                number: parseInt(numberMatch[2], 10)
            };
        }

        return {
            groupName: groupName,
            baseName: restOfName,
            number: null
        };
    }

    // No group prefix - check if name ends with _<number>
    const numberMatch = cleanName.match(/^(.+)_(\d+)$/);
    if (numberMatch) {
        return {
            groupName: null,
            baseName: numberMatch[1],
            number: parseInt(numberMatch[2], 10)
        };
    }

    return {
        groupName: null,
        baseName: cleanName,
        number: null
    };
}

/**
 * Generates a sanitized, collision-free group name.
 * Group names are stripped of 'g-' prefix, underscores, and whitespace.
 * @param {Array} allObjects - Array of existing entities to check
 * @param {string} baseNameHint - Desired group name hint (default: "Group")
 * @returns {string} Clean, unique group name (e.g. "Group1", "PitchedExt1")
 */
export function generateUniqueGroupName(arg1, arg2 = "Group") {
    let allObjects = [];
    let baseNameHint = "Group";

    if (Array.isArray(arg1)) {
        allObjects = arg1;
        if (typeof arg2 === 'string' && arg2.trim() !== '') baseNameHint = arg2;
    } else if (typeof arg1 === 'string' && arg1.trim() !== '') {
        baseNameHint = arg1;
        if (Array.isArray(arg2)) allObjects = arg2;
    } else if (typeof window !== 'undefined' && Array.isArray(window.sceneryObjects)) {
        allObjects = window.sceneryObjects;
    }

    // Rule: groupName NEVER contains underscores or g- prefix or whitespace
    let sanitizedBase = baseNameHint.trim().replace(/^g-/, '').replace(/_/g, '').replace(/\s+/g, '');
    if (!sanitizedBase) {
        sanitizedBase = 'Group';
    }

    const usedGroupNames = new Set();
    const safeObjects = Array.isArray(allObjects) ? allObjects : [];

    safeObjects.forEach(obj => {
        if (obj && obj.UniqueName) {
            const parsed = parseGroupName(obj.UniqueName);
            if (parsed && parsed.groupName) {
                usedGroupNames.add(parsed.groupName);
            }
        }
    });

    // Check if sanitizedBase ends with a number (e.g. "Group1")
    const numberMatch = sanitizedBase.match(/^(.+?)(\d+)$/);
    let actualBase;
    let counter;

    if (numberMatch) {
        actualBase = numberMatch[1];
        counter = parseInt(numberMatch[2], 10) + 1;
    } else {
        actualBase = sanitizedBase;
        counter = 1;
    }

    let candidate = `${actualBase}${counter}`;
    while (usedGroupNames.has(candidate)) {
        counter++;
        candidate = `${actualBase}${counter}`;
    }

    return candidate;
}

/**
 * Formats a clean UniqueName given a groupName and restOfName.
 * Enforces no whitespace rule.
 * @param {string|null} groupName - Group name (without g- or underscores)
 * @param {string} restOfName - Object rest name
 * @param {number|null} number - Optional sequence number
 * @returns {string} Formatted UniqueName
 */
export function formatUniqueName(groupName, restOfName, number = null) {
    const cleanRest = (restOfName || 'Object').replace(/\s+/g, '');
    let cleanGroup = groupName ? groupName.replace(/^g-/, '').replace(/_/g, '').replace(/\s+/g, '') : null;

    if (cleanGroup) {
        const baseString = `g-${cleanGroup}_${cleanRest}`;
        return number !== null ? `${baseString}_${number}` : baseString;
    }

    return number !== null ? `${cleanRest}_${number}` : cleanRest;
}

/**
 * Generates a guaranteed unique entity name across all existing objects with deduplication.
 * @param {string} baseName - Base name of the object
 * @param {string|null} groupName - Optional group name
 * @param {Array} allObjects - Array of existing entities
 * @param {Set|null} existingNamesSet - Optional pre-built set of used names
 * @returns {string} Guaranteed unique name
 */
export function generateUniqueEntityName(baseName, groupName = null, allObjects = [], existingNamesSet = null) {
    const usedNames = existingNamesSet || new Set((allObjects || []).map(o => o.UniqueName));
    
    // Parse to clean up base name if it was already grouped or numbered
    const parsed = parseGroupName(baseName);
    const cleanBase = (parsed.baseName || baseName || 'Object').replace(/\s+/g, '');
    let cleanGroup = groupName ? groupName.replace(/^g-/, '').replace(/_/g, '').replace(/\s+/g, '') : null;

    let counter = 1;
    let candidate;

    do {
        if (cleanGroup) {
            candidate = `g-${cleanGroup}_${cleanBase}_${counter}`;
        } else {
            candidate = `${cleanBase}_${counter}`;
        }
        counter++;
    } while (usedNames.has(candidate) && counter < 10000);

    return candidate;
}

/**
 * Atomically renames an object in data and updates 3D scene mesh maps.
 * @param {Object} obj - The scenery object to rename
 * @param {string} newUniqueName - The new UniqueName to apply
 * @param {Array} allObjects - Array of existing entities
 * @param {Map} objectMeshesMap - Three.js mesh map (window.objectMeshes)
 * @returns {Object} The updated object
 */
export function renameObjectInScene(obj, newUniqueName, allObjects = [], objectMeshesMap = null) {
    if (!obj || !newUniqueName) return obj;

    const oldName = obj.UniqueName;
    const cleanNewName = newUniqueName.replace(/\s+/g, '');
    obj.UniqueName = cleanNewName;

    const meshes = objectMeshesMap || (typeof window !== 'undefined' ? window.objectMeshes : null);
    if (meshes && meshes.has(oldName)) {
        const mesh = meshes.get(oldName);
        meshes.delete(oldName);
        meshes.set(cleanNewName, mesh);
        if (mesh.userData && mesh.userData.objectData) {
            mesh.userData.objectData.UniqueName = cleanNewName;
        }
    }

    return obj;
}

/**
 * Assigns an array of objects to a target group with standardized naming and deduplication.
 * @param {Array} objectsToGroup - Objects to be grouped
 * @param {string} targetGroupName - Target group name
 * @param {Array} allObjects - Array of all objects in mission
 * @param {Map} objectMeshesMap - Three.js mesh map
 * @returns {Array} Updated objects
 */
export function assignObjectsToGroup(objectsToGroup, targetGroupName, allObjects = [], objectMeshesMap = null) {
    if (!Array.isArray(objectsToGroup) || objectsToGroup.length === 0 || !targetGroupName) return [];

    const cleanGroupName = targetGroupName.replace(/^g-/, '').replace(/_/g, '').replace(/\s+/g, '');
    const existingNames = new Set((allObjects || []).map(o => o.UniqueName));

    // Exclude current names of objects being moved so they don't self-conflict
    objectsToGroup.forEach(o => existingNames.delete(o.UniqueName));

    const updated = [];
    objectsToGroup.forEach(obj => {
        const parsed = parseGroupName(obj.UniqueName);
        const baseName = parsed.baseName || 'Object';

        let counter = 1;
        let candidateName;
        do {
            candidateName = `g-${cleanGroupName}_${baseName}_${counter}`;
            counter++;
        } while (existingNames.has(candidateName) && counter < 10000);

        existingNames.add(candidateName);
        renameObjectInScene(obj, candidateName, allObjects, objectMeshesMap);
        updated.push(obj);
    });

    return updated;
}

// Global & Module Export
export const EntityNameService = {
    parseGroupName,
    generateUniqueGroupName,
    formatUniqueName,
    generateUniqueEntityName,
    renameObjectInScene,
    assignObjectsToGroup
};

if (typeof window !== 'undefined') {
    window.EntityNameService = EntityNameService;
    window.parseGroupName = parseGroupName;
    window.generateUniqueGroupName = generateUniqueGroupName;
}
