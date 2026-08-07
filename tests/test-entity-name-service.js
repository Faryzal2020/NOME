// tests/test-entity-name-service.js
const fs = require('fs');
const path = require('path');
const code = fs.readFileSync(path.join(__dirname, '../src/entity-name-service.js'), 'utf8');
const cleanCode = code.replace(/export\s+/g, '');
eval(cleanCode);

// Functions parseGroupName, generateUniqueGroupName, formatUniqueName, generateUniqueEntityName, assignObjectsToGroup are evaluated into scope above.

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
    totalTests++;
    if (condition) {
        console.log(`[PASS] ${message}`);
        passedTests++;
    } else {
        console.error(`[FAIL] ${message}`);
    }
}

console.log("=== Running EntityNameService Unit Tests ===");

// 1. Parsing group name with nested underscores in rest of name
const p1 = parseGroupName("g-Platform_1_Platform_1");
assert(p1.groupName === "Platform", "Extracts groupName 'Platform' from 'g-Platform_1_Platform_1'");
assert(p1.baseName === "1_Platform", "Extracts baseName '1_Platform' from 'g-Platform_1_Platform_1'");
assert(p1.number === 1, "Extracts number 1 from 'g-Platform_1_Platform_1'");

// 2. Parsing simple group name
const p2 = parseGroupName("g-Airfield_hangar_5");
assert(p2.groupName === "Airfield", "Extracts groupName 'Airfield'");
assert(p2.baseName === "hangar", "Extracts baseName 'hangar'");
assert(p2.number === 5, "Extracts number 5");

// 3. Parsing non-grouped object
const p3 = parseGroupName("Platform_flat_15");
assert(p3.groupName === null, "Non-grouped object has groupName null");
assert(p3.baseName === "Platform_flat", "Extracts baseName 'Platform_flat'");
assert(p3.number === 15, "Extracts number 15");

// 4. Generating unique group name
const mockObjects = [
    { UniqueName: "g-Group1_Platform_1" },
    { UniqueName: "g-Group2_Building_1" }
];
const newGroup = generateUniqueGroupName(mockObjects, "Group");
assert(newGroup === "Group3", "Generates next unique group name 'Group3'");

// 5. Sanitization of input group name hint (removes g-, underscores, spaces)
const sanitizedGroup = generateUniqueGroupName(mockObjects, "g-My_Invalid_Group");
assert(sanitizedGroup === "MyInvalidGroup1", "Sanitizes group name hint to 'MyInvalidGroup1'");

// 6. Formatting UniqueName
const formatted = formatUniqueName("MyGroup", "Platform_flat", 3);
assert(formatted === "g-MyGroup_Platform_flat_3", "Formats unique name correctly to 'g-MyGroup_Platform_flat_3'");

// 7. Assigning objects to group with deduplication
const objsToGroup = [
    { UniqueName: "Platform_flat_1" },
    { UniqueName: "Platform_flat_2" }
];
const existingObjects = [
    { UniqueName: "g-TargetGroup_Platform_flat_1" }
];
assignObjectsToGroup(objsToGroup, "TargetGroup", existingObjects, null);
assert(objsToGroup[0].UniqueName === "g-TargetGroup_Platform_flat_2", "First assigned object deduplicated to 'g-TargetGroup_Platform_flat_2'");
assert(objsToGroup[1].UniqueName === "g-TargetGroup_Platform_flat_3", "Second assigned object deduplicated to 'g-TargetGroup_Platform_flat_3'");

console.log(`\nTest Summary: ${passedTests}/${totalTests} tests passed.`);

if (passedTests !== totalTests) {
    process.exit(1);
}
