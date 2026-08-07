// extender-utils.js - Group naming and parsing utilities (Delegates to EntityNameService)

let EntityNameServiceRef = typeof window !== 'undefined' ? window.EntityNameService : null;
if (!EntityNameServiceRef && typeof require !== 'undefined') {
    try {
        EntityNameServiceRef = require('./entity-name-service.js');
    } catch (e) {}
}

function parseGroupName(uniqueName) {
    if (EntityNameServiceRef && typeof EntityNameServiceRef.parseGroupName === 'function') {
        return EntityNameServiceRef.parseGroupName(uniqueName);
    }
    if (!uniqueName) return { groupName: null, baseName: '', number: null };
    const groupMatch = String(uniqueName).trim().match(/^g-([^_]+)_(.+)$/);
    if (groupMatch) {
        const groupName = groupMatch[1];
        const restOfName = groupMatch[2];
        const numberMatch = restOfName.match(/^(.+)_(\d+)$/);
        if (numberMatch) {
            return { groupName: groupName, baseName: numberMatch[1], number: parseInt(numberMatch[2], 10) };
        }
        return { groupName: groupName, baseName: restOfName, number: null };
    }
    const numberMatch = String(uniqueName).trim().match(/^(.+)_(\d+)$/);
    if (numberMatch) {
        return { groupName: null, baseName: numberMatch[1], number: parseInt(numberMatch[2], 10) };
    }
    return { groupName: null, baseName: String(uniqueName).trim(), number: null };
}

function generateUniqueGroupName(arg1, arg2 = "Group") {
    if (EntityNameServiceRef && typeof EntityNameServiceRef.generateUniqueGroupName === 'function') {
        return EntityNameServiceRef.generateUniqueGroupName(arg1, arg2);
    }
    let allObjects = Array.isArray(arg1) ? arg1 : [];
    let baseName = typeof arg1 === 'string' ? arg1 : (typeof arg2 === 'string' ? arg2 : "Group");
    let sanitizedBase = baseName.trim().replace(/^g-/, '').replace(/_/g, '');
    if (!sanitizedBase) sanitizedBase = 'Group';
    const used = new Set();
    allObjects.forEach(obj => {
        if (obj && obj.UniqueName) {
            const p = parseGroupName(obj.UniqueName);
            if (p && p.groupName) used.add(p.groupName);
        }
    });
    let counter = 1;
    let candidate = `${sanitizedBase}${counter}`;
    while (used.has(candidate)) {
        counter++;
        candidate = `${sanitizedBase}${counter}`;
    }
    return candidate;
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
        const groupName = generateUniqueGroupName(allObjects, 'AutoGroup');
        updatedCounter++;

        let baseSourceName = `g-${groupName}_${sourceObject.UniqueName}`;
        let baseCopyName = `g-${groupName}_${sourceObject.UniqueName}_2`;

        if (existingNames.has(baseSourceName)) {
            let counter = 1;
            do {
                baseSourceName = `g-${groupName}_${sourceObject.UniqueName}_${counter}`;
                counter++;
            } while (existingNames.has(baseSourceName) && counter < 1000);
        }

        if (existingNames.has(baseCopyName)) {
            let counter = 2;
            do {
                baseCopyName = `g-${groupName}_${sourceObject.UniqueName}_${counter}`;
                counter++;
            } while (existingNames.has(baseCopyName) && counter < 1000);
        }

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

        const groupNumbers = allObjects
            .filter(obj => obj.UniqueName.startsWith(groupPrefix))
            .map(obj => {
                const match = obj.UniqueName.match(/_(\d+)$/);
                return match ? parseInt(match[1], 10) : 0;
            });

        const maxNumber = Math.max(parsed.number || 0, ...groupNumbers);

        let candidateNumber = maxNumber + 1;
        do {
            newName = `${groupPrefix}_${candidateNumber}`;
            candidateNumber++;
        } while (existingNames.has(newName) && candidateNumber < maxNumber + 100);
    }

    return {
        newName: newName,
        renamedSourceName: renamedSourceName,
        updatedCounter: updatedCounter
    };
}

/**
 * Checks if a name exists in the objects array
 */
function nameExists(name, allObjects) {
    return allObjects.some(obj => obj.UniqueName === name);
}

if (typeof window !== 'undefined') {
    if (EntityNameServiceRef) window.EntityNameService = EntityNameServiceRef;
    window.parseGroupName = parseGroupName;
    window.generateDuplicateName = generateDuplicateName;
    window.nameExists = nameExists;
    window.generateUniqueGroupName = generateUniqueGroupName;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        EntityNameService: EntityNameServiceRef,
        parseGroupName,
        generateDuplicateName,
        nameExists,
        generateUniqueGroupName
    };
}
