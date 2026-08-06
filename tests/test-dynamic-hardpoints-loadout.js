const assert = require('assert');

console.log('--- RUNNING DYNAMIC HARDPOINTS & MULTI-TYPE LOADOUT TEST ---');

// Mock HARDPOINTS catalog data
const MOCK_HARDPOINTS = {
    'AttackHelo1': [
        ['turret_30mmHE_750'],
        ['AGM1_quad_internal', 'AGM2_double', ''],
        ['AGM1_quad_internal', 'AGM2_double', ''],
        ['IRMS1_double', 'AAM3_double', ''],
        ['IRMS1_double', 'AAM3_double', '']
    ],
    'COIN': [
        ['gunpod_20mm', 'gunpod_127mm', ''],
        ['rocket_70mm', 'bomb_250', ''],
        ['rocket_70mm', 'bomb_250', ''],
        ['IRMS1_single', ''],
        ['IRMS1_single', ''],
        ['CargoHook', '']
    ]
};

// Mock mission entity array with multi-type selected aircraft
const selectedAircraft = [
    {
        UniqueName: 'Helo_1',
        type: 'AttackHelo1',
        savedLoadout: { Selected: [{ Key: 'turret_30mmHE_750' }, { Key: 'AGM1_quad_internal' }, { Key: 'AGM1_quad_internal' }, { Key: 'IRMS1_double' }, { Key: 'IRMS1_double' }] }
    },
    {
        UniqueName: 'Helo_2',
        type: 'AttackHelo1',
        savedLoadout: { Selected: [{ Key: 'turret_30mmHE_750' }, { Key: 'AGM2_double' }, { Key: 'AGM2_double' }, { Key: 'IRMS1_double' }, { Key: 'IRMS1_double' }] }
    },
    {
        UniqueName: 'Coin_1',
        type: 'COIN',
        savedLoadout: { Selected: [{ Key: 'gunpod_20mm' }, { Key: 'rocket_70mm' }, { Key: 'rocket_70mm' }, { Key: 'IRMS1_single' }, { Key: 'IRMS1_single' }, { Key: 'CargoHook' }] }
    }
];

// Test 1: Grouping by Aircraft Type & Slot Counts
console.log('[Test 1] Testing Aircraft Type Grouping & Dynamic Hardpoint Slot Counts...');
const byType = {};
selectedAircraft.forEach(ac => {
    if (!byType[ac.type]) byType[ac.type] = [];
    byType[ac.type].push(ac);
});

assert.strictEqual(Object.keys(byType).length, 2, 'Should group into 2 distinct aircraft types');
assert.strictEqual(byType['AttackHelo1'].length, 2);
assert.strictEqual(byType['COIN'].length, 1);

const heloSlots = MOCK_HARDPOINTS['AttackHelo1'].length;
const coinSlots = MOCK_HARDPOINTS['COIN'].length;
assert.strictEqual(heloSlots, 5, 'AttackHelo1 should dynamically populate 5 slots');
assert.strictEqual(coinSlots, 6, 'COIN should dynamically populate 6 slots');
console.log('✓ Grouping and dynamic slot counts verified');

// Test 2: Uniformity and Varied Detection per Slot
console.log('\n[Test 2] Testing Per-Type Slot Uniformity Detection...');
const slot1HeloKeys = byType['AttackHelo1'].map(u => u.savedLoadout.Selected[0].Key);
const slot2HeloKeys = byType['AttackHelo1'].map(u => u.savedLoadout.Selected[1].Key);

assert.strictEqual(slot1HeloKeys.every(k => k === 'turret_30mmHE_750'), true, 'Slot 1 for AttackHelo1 should be uniform');
assert.strictEqual(slot2HeloKeys.every(k => k === slot2HeloKeys[0]), false, 'Slot 2 for AttackHelo1 should be Varied');
console.log('✓ Slot uniformity vs Varied correctly identified per aircraft type');

// Test 3: Isolated Persistence (Only touched aircraft types & slots are updated)
console.log('\n[Test 3] Testing Isolated Per-Type Loadout Modifications...');

// Simulate user modifying ONLY COIN Slot 2 to 'bomb_250'
const loadoutState = {
    'AttackHelo1': { touched: false, slots: [] },
    'COIN': {
        touched: true,
        slots: [
            { touched: false, value: 'gunpod_20mm' },
            { touched: true, value: 'bomb_250' }, // changed!
            { touched: false, value: 'rocket_70mm' },
            { touched: false, value: 'IRMS1_single' },
            { touched: false, value: 'IRMS1_single' },
            { touched: false, value: 'CargoHook' }
        ]
    }
};

selectedAircraft.forEach(entity => {
    const state = loadoutState[entity.type];
    if (state && state.touched) {
        const existingSelected = entity.savedLoadout ? entity.savedLoadout.Selected : [];
        const newSelected = state.slots.map((s, idx) => {
            if (s.touched) {
                return { Key: s.value };
            } else {
                return { Key: existingSelected[idx] ? existingSelected[idx].Key : '' };
            }
        });
        entity.savedLoadout = { Selected: newSelected };
    }
});

// Verify AttackHelo1 loadouts remained untouched
assert.strictEqual(selectedAircraft[0].savedLoadout.Selected[1].Key, 'AGM1_quad_internal', 'Helo_1 loadout must NOT be changed');
assert.strictEqual(selectedAircraft[1].savedLoadout.Selected[1].Key, 'AGM2_double', 'Helo_2 loadout must NOT be changed');

// Verify COIN loadout was updated on slot 2, preserving untouched slots
assert.strictEqual(selectedAircraft[2].savedLoadout.Selected[1].Key, 'bomb_250', 'Coin_1 Slot 2 should be updated to bomb_250');
assert.strictEqual(selectedAircraft[2].savedLoadout.Selected[0].Key, 'gunpod_20mm', 'Coin_1 Slot 0 untouched slot preserved');

console.log('✓ Isolated per-type loadout saving verified!');
console.log('\n--- ALL DYNAMIC HARDPOINTS TESTS PASSED! ---');
