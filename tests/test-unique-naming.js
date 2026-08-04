// test-unique-naming.js - Test the unique naming fixes

const fs = require('fs');

// Load the mission file
const missionPath = './Confrontation Co-op as PALA Expanded.json';
console.log('Loading mission file...');
const mission = JSON.parse(fs.readFileSync(missionPath, 'utf8'));

console.log(`Total scenery objects: ${mission.scenery.length}\n`);

// Test 1: Check for any existing duplicates
console.log('=== TEST 1: Checking for Duplicate UniqueNames ===');
const nameCount = new Map();
mission.scenery.forEach((obj, index) => {
    const name = obj.UniqueName;
    if (!nameCount.has(name)) {
        nameCount.set(name, []);
    }
    nameCount.get(name).push(index);
});

const duplicates = [];
nameCount.forEach((indices, name) => {
    if (indices.length > 1) {
        duplicates.push({ name, indices, count: indices.length });
    }
});

if (duplicates.length === 0) {
    console.log('✅ No duplicate UniqueNames found!');
} else {
    console.log(`❌ Found ${duplicates.length} duplicate UniqueNames:`);
    duplicates.forEach(dup => {
        console.log(`  "${dup.name}" appears ${dup.count} times at indices: ${dup.indices.join(', ')}`);
    });
}

// Test 2: Test the parseGroupName function
console.log('\n=== TEST 2: Testing Group Name Parsing ===');

// Copy the parse function from extender-utils.js for testing
function parseGroupName(uniqueName) {
    if (!uniqueName) {
        return { groupName: null, baseName: '', number: null };
    }

    const groupMatch = uniqueName.match(/^g-([^_]+)_(.+)$/);

    if (groupMatch) {
        const groupName = groupMatch[1];
        const restOfName = groupMatch[2];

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

const testCases = [
    'Platform_flat',
    'Platform_flat_5',
    'g-Group1_Platform_flat_5',
    'g-PlatformCircle1.1111111111111111e+52_Platform_flat_3',
    'g-AutoGroup1_Platform_flat_2'
];

testCases.forEach(testName => {
    const parsed = parseGroupName(testName);
    console.log(`Input: "${testName}"`);
    console.log(`  Group: ${parsed.groupName || 'null'}, Base: ${parsed.baseName}, Number: ${parsed.number || 'null'}`);
});

// Test 3: Simulate unique name generation
console.log('\n=== TEST 3: Simulating Unique Name Generation ===');

function generateUniqueName(baseName, groupName, existingNames) {
    let newUniqueName;
    const parsed = parseGroupName(baseName);

    if (groupName) {
        const basePattern = `g-${groupName}_${parsed.baseName}`;
        let counter = (parsed.number || 0) + 1;

        do {
            newUniqueName = `${basePattern}_${counter}`;
            counter++;
        } while (existingNames.has(newUniqueName) && counter < 10000);
    } else {
        let counter = (parsed.number || 0) + 1;

        do {
            newUniqueName = `${parsed.baseName}_${counter}`;
            counter++;
        } while (existingNames.has(newUniqueName) && counter < 10000);
    }

    return newUniqueName;
}

// Create a set of existing names
const existingNames = new Set([
    'Platform_flat_1',
    'Platform_flat_2',
    'Platform_flat_3',
    'g-Group1_Platform_flat_1',
    'g-Group1_Platform_flat_2',
    'g-Group1_Platform_flat_3',
    'g-Group2_Platform_flat_1'
]);

const namesToTest = [
    { base: 'Platform_flat_3', group: null },
    { base: 'g-Group1_Platform_flat_3', group: 'Group1' },
    { base: 'g-Group1_Platform_flat_1', group: 'Group2' },
    { base: 'Platform_flat', group: 'Group3' }
];

namesToTest.forEach(({ base, group }) => {
    const result = generateUniqueName(base, group, existingNames);
    console.log(`Base: "${base}", Group: ${group || 'null'} → Result: "${result}"`);

    // Verify it doesn't exist
    if (existingNames.has(result)) {
        console.log(`  ❌ ERROR: Generated name already exists!`);
    } else {
        console.log(`  ✅ Unique name generated successfully`);
    }
});

console.log('\n=== TEST 4: Finding Objects with Similar Group Names ===');

// Find all objects with group names starting with "PlatformCircle"
const platformCircleObjects = mission.scenery.filter(obj => {
    const match = obj.UniqueName.match(/^g-PlatformCircle/);
    return match !== null;
});

console.log(`Found ${platformCircleObjects.length} objects with names starting with "g-PlatformCircle"`);

// Get unique group names
const uniqueGroupNames = new Set();
platformCircleObjects.forEach(obj => {
    const parsed = parseGroupName(obj.UniqueName);
    if (parsed.groupName) {
        uniqueGroupNames.add(parsed.groupName);
    }
});

console.log(`Unique group names: ${uniqueGroupNames.size}`);
console.log('Sample group names:');
Array.from(uniqueGroupNames).slice(0, 5).forEach(name => {
    console.log(`  - ${name}`);
});

console.log('\n✅ All tests completed!');
