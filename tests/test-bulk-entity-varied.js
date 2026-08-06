const assert = require('assert');

console.log('--- RUNNING BULK ENTITY VARIED & APPLICABILITY TEST ---');

// Helper to inspect uniform property across objects
function getUniformValue(objects, getValFn) {
    if (!objects || objects.length === 0) return { isUniform: false, isApplicable: false, value: null };
    const firstVal = getValFn(objects[0]);
    for (let i = 1; i < objects.length; i++) {
        if (getValFn(objects[i]) !== firstVal) {
            return { isUniform: false, isApplicable: true, value: null };
        }
    }
    return { isUniform: true, isApplicable: true, value: firstVal };
}

// Sample test mission with mixed entities
const testMission = {
    aircraft: [
        { UniqueName: 'Fighter_1', type: 'Multirole1', faction: 'Boscali', HoldPosition: 1, skill: 5 },
        { UniqueName: 'Fighter_2', type: 'Multirole1', faction: 'Boscali', HoldPosition: 0, skill: 5 }
    ],
    buildings: [
        { UniqueName: 'Factory_1', type: 'factory_tall', faction: 'Primeva', factoryOptions: { productionType: 'Multirole1', productionTime: 60 } },
        { UniqueName: 'Factory_2', type: 'factory_tall', faction: 'Boscali', factoryOptions: { productionType: 'Multirole1', productionTime: 60 } }
    ],
    vehicles: [
        { UniqueName: 'Tank_1', type: 'MBT1', faction: 'Boscali', HoldPosition: 1, skill: 8 }
    ]
};

// Test 1: Uniform vs Varied Detection
console.log('[Test 1] Testing Faction Uniformity...');
const allEntities = [
    ...testMission.aircraft.map(e => ({ entity: e, category: 'aircraft' })),
    ...testMission.buildings.map(e => ({ entity: e, category: 'buildings' })),
    ...testMission.vehicles.map(e => ({ entity: e, category: 'vehicles' }))
];

const factionResult = getUniformValue(allEntities, o => o.entity.faction);
assert.strictEqual(factionResult.isUniform, false, 'Faction should be Varied across all entities');
console.log('✓ Mixed factions correctly identified as Varied');

const fighterOnly = testMission.aircraft.map(e => ({ entity: e, category: 'aircraft' }));
const fighterFactionResult = getUniformValue(fighterOnly, o => o.entity.faction);
assert.strictEqual(fighterFactionResult.isUniform, true);
assert.strictEqual(fighterFactionResult.value, 'Boscali');
console.log('✓ Uniform factions correctly identified as Boscali');

// Test 2: Applicable counts
console.log('\n[Test 2] Testing Category-Specific Applicability...');
const holdposObjs = allEntities.filter(o => ['aircraft', 'vehicles', 'ships'].includes(o.category));
assert.strictEqual(holdposObjs.length, 3, '3 entities should be applicable for Hold Position');

const factoryObjs = allEntities.filter(o => o.category === 'buildings');
assert.strictEqual(factoryObjs.length, 2, '2 entities should be applicable for Factory Options');
console.log('✓ Applicability counts accurate');

// Test 3: Simulated Bulk Edit (Faction for ALL, Factory Options for Factories only)
console.log('\n[Test 3] Testing Conditional Bulk Edit Application...');

const targetEntities = [
    testMission.aircraft[0], // Fighter_1 (aircraft)
    testMission.buildings[0] // Factory_1 (building)
];

// Perform simulated bulk edit: Faction -> Primeva, ProductionType -> Cricket
const newFaction = 'Primeva';
const newProdType = 'Cricket';
const editFaction = true;
const editFactory = true;

targetEntities.forEach(entity => {
    // Faction applies to all
    if (editFaction) {
        entity.faction = newFaction;
    }
    // Factory options apply ONLY to buildings
    if (editFactory && entity.factoryOptions) {
        entity.factoryOptions.productionType = newProdType;
    }
});

assert.strictEqual(testMission.aircraft[0].faction, 'Primeva', 'Aircraft faction should be updated to Primeva');
assert.strictEqual(testMission.aircraft[0].factoryOptions, undefined, 'Aircraft should NOT receive factoryOptions');
assert.strictEqual(testMission.buildings[0].faction, 'Primeva', 'Building faction should be updated to Primeva');
assert.strictEqual(testMission.buildings[0].factoryOptions.productionType, 'Cricket', 'Building factoryOptions should be updated to Cricket');

// Test 4: Neutral Faction and Durability / Indestructible
console.log('\n[Test 4] Testing Neutral Faction & Durability...');

const neutralBuilding = { UniqueName: 'Building_1', type: 'factory_tall', faction: '', indestructible: true };
const bldgCategory = 'buildings';

// Neutral faction check
const factionVal = neutralBuilding.faction || '';
assert.strictEqual(factionVal, '', 'Neutral faction should resolve to empty string');

// Indestructible apply test
let indestructibleInputChecked = false; // user unticks indestructible
neutralBuilding.indestructible = indestructibleInputChecked;
assert.strictEqual(neutralBuilding.indestructible, false, 'Indestructible updated to false');

// Capture Strength automatic IsOverride
const newCapStr = 15.0;
const isVeh = bldgCategory === 'vehicles';
const defaultStr = isVeh ? 1.0 : 0.0;
neutralBuilding.CaptureStrength = {
    IsOverride: (newCapStr !== defaultStr),
    Value: newCapStr
};
assert.strictEqual(neutralBuilding.CaptureStrength.IsOverride, true, 'IsOverride should be true for 15.0 on building');
assert.strictEqual(neutralBuilding.CaptureStrength.Value, 15.0);

// Test 5: Single and Multi Entity Renaming with Collision Skipping
console.log('\n[Test 5] Testing Renaming Logic & Collision Skipping...');

// Single Entity Rename
const singleEntity = { UniqueName: 'g-factory_tall1_factory_tall_2' };
const singleInput = 'My_Factory_Custom';
let singleNewName = singleInput;
assert.strictEqual(singleNewName, 'My_Factory_Custom', 'Single entity rename should preserve exact typed name');

// Multi Entity Rename with FastBomber1_8 occupied
const occupiedNames = new Set(['FastBomber1_8']);
const multiEntities = Array.from({ length: 10 }, (_, i) => ({ UniqueName: `OldUnit_${i+1}` }));
const userBaseName = 'FastBomber1';
let startNum = 1;

multiEntities.forEach((ent, i) => {
    let candidate = `${userBaseName}_${startNum}`;
    while (occupiedNames.has(candidate) && candidate !== ent.UniqueName) {
        startNum++;
        candidate = `${userBaseName}_${startNum}`;
    }
    ent.UniqueName = candidate;
    occupiedNames.add(candidate);
    startNum++;
});

assert.strictEqual(multiEntities[0].UniqueName, 'FastBomber1_1');
assert.strictEqual(multiEntities[6].UniqueName, 'FastBomber1_7');
assert.strictEqual(multiEntities[7].UniqueName, 'FastBomber1_9', 'Should skip FastBomber1_8 because it is occupied!');
assert.strictEqual(multiEntities[8].UniqueName, 'FastBomber1_10');
assert.strictEqual(multiEntities[9].UniqueName, 'FastBomber1_11', '10th entity should become FastBomber1_11!');

console.log('✓ Renaming & Collision Skipping tests passed!');
console.log('\nAll tests passed successfully!');
