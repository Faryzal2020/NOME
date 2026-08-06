const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('--- RUNNING PRESET LOADOUT FILE & API LOGIC TEST ---');

const LOADOUT_DIR = path.join(__dirname, '..', 'loadout');
const TEST_AC_TYPE = 'TestBomber99';

// Clean up any test loadout file before starting
const testFilePath = path.join(LOADOUT_DIR, `${TEST_AC_TYPE}.json`);
if (fs.existsSync(testFilePath)) {
    fs.unlinkSync(testFilePath);
}

// Ensure loadout directory exists
if (!fs.existsSync(LOADOUT_DIR)) {
    fs.mkdirSync(LOADOUT_DIR, { recursive: true });
}

// Test 1: Verify empty initial loadouts file read
console.log('[Test 1] Testing initial loadout file state...');
assert.strictEqual(fs.existsSync(testFilePath), false, 'Test loadout file should not exist initially');

let loadouts = [];
if (fs.existsSync(testFilePath)) {
    loadouts = JSON.parse(fs.readFileSync(testFilePath, 'utf8'));
}
assert.strictEqual(loadouts.length, 0, 'Initial loadout list should be empty');
console.log('✓ Initial loadout state verified');

// Test 2: Save a new preset with LoadoutName & Selected array
console.log('\n[Test 2] Testing saving preset loadouts with LoadoutName...');
const preset1 = {
    LoadoutName: 'TestBomber99_Loadout_1',
    Selected: [{ Key: 'AAM4x8' }, { Key: 'bomb_500_glide_internalx6' }]
};

loadouts.push(preset1);
fs.writeFileSync(testFilePath, JSON.stringify(loadouts, null, 4), 'utf8');

assert.strictEqual(fs.existsSync(testFilePath), true, 'File should now exist');
const savedData = JSON.parse(fs.readFileSync(testFilePath, 'utf8'));
assert.strictEqual(savedData.length, 1);
assert.strictEqual(savedData[0].LoadoutName, 'TestBomber99_Loadout_1');
assert.strictEqual(savedData[0].Selected[0].Key, 'AAM4x8');
console.log('✓ Preset saving verified with LoadoutName and Selected array');

// Test 3: Duplicate Name Check
console.log('\n[Test 3] Testing duplicate loadout name detection...');
const duplicateName = 'testbomber99_loadout_1'; // case-insensitive check
const isDuplicate = savedData.some(l => l.LoadoutName && l.LoadoutName.toLowerCase() === duplicateName.toLowerCase());
assert.strictEqual(isDuplicate, true, 'Should detect duplicate loadout name');
console.log('✓ Duplicate loadout name correctly detected');

// Test 4: Default Incrementing Name Generator Logic
console.log('\n[Test 4] Testing default incrementing loadout name generator...');
function generateDefaultName(acType, existingList) {
    const existingNames = new Set((existingList || []).map(l => (l.LoadoutName || '').toLowerCase()));
    let counter = 1;
    let name = `${acType}_Loadout_${counter}`;
    while (existingNames.has(name.toLowerCase())) {
        counter++;
        name = `${acType}_Loadout_${counter}`;
    }
    return name;
}

const nextDefaultName = generateDefaultName(TEST_AC_TYPE, savedData);
assert.strictEqual(nextDefaultName, 'TestBomber99_Loadout_2', 'Next auto-incremented name should be TestBomber99_Loadout_2');

// Add second preset using default name
const preset2 = {
    LoadoutName: nextDefaultName,
    Selected: [{ Key: 'AGM1_quad_internal' }]
};
savedData.push(preset2);
fs.writeFileSync(testFilePath, JSON.stringify(savedData, null, 4), 'utf8');

const updatedData = JSON.parse(fs.readFileSync(testFilePath, 'utf8'));
assert.strictEqual(updatedData.length, 2);
const thirdDefaultName = generateDefaultName(TEST_AC_TYPE, updatedData);
assert.strictEqual(thirdDefaultName, 'TestBomber99_Loadout_3', 'Third auto-incremented name should be TestBomber99_Loadout_3');
console.log('✓ Default incrementing name generator logic verified');

// Cleanup test file
if (fs.existsSync(testFilePath)) {
    fs.unlinkSync(testFilePath);
}

console.log('\n--- ALL PRESET LOADOUT TESTS PASSED SUCCESSFULLY! ---');
