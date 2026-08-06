const assert = require('assert');
const { generateCatalogData } = require('../lib/catalog-generator');
const { createCaptureConfig } = require('../public/js/types');

console.log('--- RUNNING EXTENDED ENTITY ATTRIBUTES TEST ---');

// Test 1: createCaptureConfig logic
console.log('[Test 1] Testing Capture Config Defaults...');
const vehicleCap = createCaptureConfig('vehicles');
assert.strictEqual(vehicleCap.IsOverride, false);
assert.strictEqual(vehicleCap.Value, 1.0, 'Vehicles should default to 1.0');

const buildingCap = createCaptureConfig('buildings');
assert.strictEqual(buildingCap.IsOverride, false);
assert.strictEqual(buildingCap.Value, 0.0, 'Buildings should default to 0.0');

const customOverrideCap = createCaptureConfig('buildings', true, 75.5);
assert.strictEqual(customOverrideCap.IsOverride, true);
assert.strictEqual(customOverrideCap.Value, 75.5);

console.log('✓ Capture Config Defaults Passed!');

// Test 2: Master Catalog Data Generator
console.log('\n[Test 2] Testing Master Catalog Generation...');
const catalog = generateCatalogData();
assert(Array.isArray(catalog.AIRCRAFTS), 'AIRCRAFTS should be an array');
assert(catalog.AIRCRAFTS.length > 0, 'Should harvest aircraft types');
assert(Array.isArray(catalog.SHIPS), 'SHIPS should be an array');
assert(catalog.SHIPS.length > 0, 'Should harvest ship types');
assert(Array.isArray(catalog.VEHICLES), 'VEHICLES should be an array');
assert(catalog.VEHICLES.length > 0, 'Should harvest vehicle types');
assert(typeof catalog.HARDPOINTS === 'object', 'HARDPOINTS should be an object');
assert(Array.isArray(catalog.WEAPONKEYS), 'WEAPONKEYS should be an array');
assert(catalog.WEAPONKEYS.length > 0, 'Should harvest weapon keys');

console.log(`✓ Catalog Generator Passed! Found ${catalog.AIRCRAFTS.length} Aircrafts, ${catalog.SHIPS.length} Ships, ${catalog.VEHICLES.length} Vehicles, ${Object.keys(catalog.HARDPOINTS).length} Hardpoint Maps, ${catalog.WEAPONKEYS.length} Weapon Keys.`);

// Test 3: Entity Attribute Roundtrip Serialization
console.log('\n[Test 3] Testing Entity Attributes Serialization...');

const testMission = {
    aircraft: [
        {
            UniqueName: 'Test_Alpha',
            type: 'Multirole1',
            faction: 'Boscali',
            playerControlled: true,
            playerControlledPriority: 1,
            skill: 8,
            fuel: 95,
            livery: '2',
            savedLoadout: { Selected: [{ Key: 'gun_ammo_35mm_720' }, { Key: 'AAM3_double' }] },
            CaptureStrength: createCaptureConfig('aircraft', true, 10),
            CaptureDefense: createCaptureConfig('aircraft', false)
        }
    ],
    buildings: [
        {
            UniqueName: 'Test_Factory',
            type: 'Factory1',
            faction: 'Primeva',
            capturable: true,
            Airbase: 'City Airport',
            factoryOptions: { productionType: 'Multirole1', productionTime: 45 },
            placementOffset: 2.5,
            CaptureStrength: createCaptureConfig('buildings', true, 50.0),
            CaptureDefense: createCaptureConfig('buildings', false)
        }
    ],
    vehicles: [
        {
            UniqueName: 'Test_Tank',
            type: 'MBT1',
            faction: 'Boscali',
            holdPosition: true,
            skill: 5,
            CaptureStrength: createCaptureConfig('vehicles'),
            CaptureDefense: createCaptureConfig('vehicles'),
            waypoints: [
                { x: 100, y: 0, z: 200, speed: 30 },
                { x: 150, y: 0, z: 300, speed: 20 }
            ]
        }
    ],
    missiles: [
        {
            UniqueName: 'Test_Missile_1',
            type: 'bomb_125_1',
            faction: 'Boscali',
            startingSpeed: 120,
            targetUnitName: 'Target_Building_1',
            guidingUnit: 'Radar_Vehicle_2'
        }
    ]
};

const jsonStr = JSON.stringify(testMission, null, 2);
const parsedMission = JSON.parse(jsonStr);

// Verify Aircraft
assert.strictEqual(parsedMission.aircraft[0].playerControlled, true);
assert.strictEqual(parsedMission.aircraft[0].skill, 8);
assert.strictEqual(parsedMission.aircraft[0].savedLoadout.Selected[0].Key, 'gun_ammo_35mm_720');
assert.strictEqual(parsedMission.aircraft[0].CaptureStrength.IsOverride, true);
assert.strictEqual(parsedMission.aircraft[0].CaptureStrength.Value, 10);

// Verify Buildings
assert.strictEqual(parsedMission.buildings[0].factoryOptions.productionType, 'Multirole1');
assert.strictEqual(parsedMission.buildings[0].factoryOptions.productionTime, 45);
assert.strictEqual(parsedMission.buildings[0].Airbase, 'City Airport');

// Verify Vehicles & Waypoints
assert.strictEqual(parsedMission.vehicles[0].CaptureStrength.Value, 1.0);
assert.strictEqual(parsedMission.vehicles[0].waypoints.length, 2);
assert.strictEqual(parsedMission.vehicles[0].waypoints[1].speed, 20);

// Verify Missiles
assert.strictEqual(parsedMission.missiles[0].startingSpeed, 120);
assert.strictEqual(parsedMission.missiles[0].targetUnitName, 'Target_Building_1');
assert.strictEqual(parsedMission.missiles[0].guidingUnit, 'Radar_Vehicle_2');

console.log('✓ Entity Attribute Serialization Passed!');
console.log('\n--- ALL EXTENDED ENTITY ATTRIBUTE TESTS PASSED SUCCESSFULLY! ---');

