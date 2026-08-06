// extender-utils.js - Group naming and parsing utilities

/**
 * Parses a UniqueName into its components
 * @param {string} uniqueName - The object's UniqueName
 * @returns {Object} { groupName: string|null, baseName: string, number: number|null }
 * 
 * Examples:
 * "Platform_flat" -> { groupName: null, baseName: "Platform_flat", number: null }
 * "Platform_flat_15" -> { groupName: null, baseName: "Platform_flat", number: 15 }
 * "g-MyGroup_Platform_flat_15" -> { groupName: "MyGroup", baseName: "Platform_flat", number: 15 }
 */
function parseGroupName(uniqueName) {
    if (!uniqueName) {
        return { groupName: null, baseName: '', number: null };
    }

    // Check if it has group prefix g-[groupname]_
    const groupMatch = uniqueName.match(/^g-([^_]+)_(.+)$/);

    if (groupMatch) {
        // Has group: g-GroupName_RestOfName
        const groupName = groupMatch[1];
        const restOfName = groupMatch[2];

        // Check if rest of name ends with _number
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

    // No group - check if name ends with _number
    const numberMatch = uniqueName.match(/^(.+)_(\d+)$/);
    if (numberMatch) {
        return {
            groupName: null,
            baseName: numberMatch[1],
            number: parseInt(numberMatch[2], 10)
        };
    }

    return {
        groupName: null,
        baseName: uniqueName,
        number: null
    };
}

/**
 * Generates a new unique name for a duplicated object
 * @param {Object} sourceObject - The source object being duplicated
 * @param {Array} allObjects - All existing objects to check for naming conflicts
 * @param {number} autoGroupCounter - Counter for auto-generated group names
 * @returns {Object} { newName: string, renamedSourceName: string|null, updatedCounter: number }
 */
function generateDuplicateName(sourceObject, allObjects, autoGroupCounter) {
    const parsed = parseGroupName(sourceObject.UniqueName);
    const existingNames = new Set(allObjects.map(obj => obj.UniqueName));

    let newName = '';
    let renamedSourceName = null;
    let updatedCounter = autoGroupCounter;

    if (!parsed.groupName) {
        // Object not in a group - create new auto group
        // Use generateUniqueGroupName to avoid conflicts with existing groups
        const groupName = generateUniqueGroupName(allObjects, 'AutoGroup');
        // Note: updatedCounter is no longer used for group naming, but we still increment
        // it for backwards compatibility with any code that depends on it
        updatedCounter++;

        // Check if the generated names would conflict and find unique ones
        let baseSourceName = `g-${groupName}_${sourceObject.UniqueName}`;
        let baseCopyName = `g-${groupName}_${sourceObject.UniqueName}_2`;

        // Ensure source name is unique
        if (existingNames.has(baseSourceName)) {
            // Source name conflicts - append counter until unique
            let counter = 1;
            do {
                baseSourceName = `g-${groupName}_${sourceObject.UniqueName}_${counter}`;
                counter++;
            } while (existingNames.has(baseSourceName) && counter < 1000);
        }

        // Ensure copy name is unique  
        if (existingNames.has(baseCopyName)) {
            // Copy name conflicts - find next available number
            let counter = 2;
            do {
                baseCopyName = `g-${groupName}_${sourceObject.UniqueName}_${counter}`;
                counter++;
            } while (existingNames.has(baseCopyName) && counter < 1000);
        }

        // Also make sure source and copy names are different
        if (baseSourceName === baseCopyName) {
            let counter = 3;
            do {
                baseCopyName = `g-${groupName}_${sourceObject.UniqueName}_${counter}`;
                counter++;
            } while ((existingNames.has(baseCopyName) || baseCopyName === baseSourceName) && counter < 1000);
        }

        renamedSourceName = baseSourceName;
        newName = baseCopyName;
    } else {
        // Object already in a group - find next available number
        const groupPrefix = `g-${parsed.groupName}_${parsed.baseName}`;

        // Find all objects in the same group
        const groupNumbers = allObjects
            .filter(obj => obj.UniqueName.startsWith(groupPrefix))
            .map(obj => {
                const match = obj.UniqueName.match(/_(\d+)$/);
                return match ? parseInt(match[1], 10) : 0;
            });

        // Find the highest number
        const maxNumber = Math.max(parsed.number || 0, ...groupNumbers);

        // Try incrementing until we find an available name
        let candidateNumber = maxNumber + 1;
        do {
            if (parsed.number !== null) {
                newName = `${groupPrefix}_${candidateNumber}`;
            } else {
                newName = `${groupPrefix}_${candidateNumber}`;
            }
            candidateNumber++;
        } while (existingNames.has(newName) && candidateNumber < maxNumber + 100); // Safety limit
    }

    return {
        newName: newName,
        renamedSourceName: renamedSourceName,
        updatedCounter: updatedCounter
    };
}

/**
 * Checks if a name exists in the objects array
 * @param {string} name - Name to check
 * @param {Array} allObjects - All existing objects
 * @returns {boolean} True if name exists
 */
function nameExists(name, allObjects) {
    return allObjects.some(obj => obj.UniqueName === name);
}

/**
 * Checks existing objects for group names and generates a unique one
 * @param {Array} allObjects - All existing objects to check
 * @param {string} [baseName="Group"] - Base name for the group (default: "Group")
 * @returns {string} A unique group name (e.g. "Group1")
 */
function generateUniqueGroupName(arg1, arg2 = "Group") {
    let allObjects = [];
    let baseName = "Group";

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
        sanitizedBase = 'Group';
    }

    const usedGroupNames = new Set();
    const safeObjects = Array.isArray(allObjects) ? allObjects : [];

    // Collect all currently used group names
    safeObjects.forEach(obj => {
        if (obj && obj.UniqueName) {
            const parsed = parseGroupName(obj.UniqueName);
            if (parsed && parsed.groupName) {
                usedGroupNames.add(parsed.groupName);
            }
        }
    });

    // Parse the sanitizedBase to extract any trailing number
    // e.g., "PlatformCircle1" -> base: "PlatformCircle", startNumber: 1
    const numberMatch = sanitizedBase.match(/^(.+?)(\d+)$/);
    let actualBase;
    let counter;

    if (numberMatch) {
        // baseName has a trailing number
        actualBase = numberMatch[1];
        counter = parseInt(numberMatch[2], 10) + 1; // Start from the next number
    } else {
        // baseName has no trailing number
        actualBase = sanitizedBase;
        counter = 1;
    }

    // Group names cannot contain underscores due to parseGroupName regex /^g-([^_]+)_/
    let candidate = `${actualBase}${counter}`;

    while (usedGroupNames.has(candidate)) {
        counter++;
        candidate = `${actualBase}${counter}`;
    }

    return candidate;
}

if (typeof window !== 'undefined') {
    window.parseGroupName = parseGroupName;
    window.generateDuplicateName = generateDuplicateName;
    window.nameExists = nameExists;
    window.generateUniqueGroupName = generateUniqueGroupName;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        parseGroupName,
        generateDuplicateName,
        nameExists,
        generateUniqueGroupName
    };
}
