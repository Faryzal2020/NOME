const assert = require('assert');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer } = require('../mcp/server');

async function callJson(client, name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content?.[0]?.text || '';
    if (res.isError) throw new Error(`Tool "${name}" failed: ${text}`);
    return JSON.parse(text);
}

async function main() {
    console.log('=== Phase 6 Acceptance: test-primitives-query.js ===');
    const inst = createMcpServer({ includeAliases: true });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await inst.server.connect(st);
    const client = new Client({ name: 'test-primitives-query', version: '3.0.0' }, { capabilities: {} });
    await client.connect(ct);

    try {
        // Seed a rich V6 mission
        await callJson(client, 'nome_create_mission', { name: 'QueryTestMission', mapKey: { Type: 'GameWorldPrefab', Path: 'Heartland' } });
        await callJson(client, 'nome_update_settings', { settings: { description: 'Query parity test', playerMode: 'Singleplayer' } });
        await callJson(client, 'nome_update_environment', { environment: { timeOfDay: 14.5, weatherIntensity: 0.2 } });
        await callJson(client, 'nome_update_faction', { factionName: 'Boscali', settings: { startingBalance: 5000 } });
        await callJson(client, 'nome_update_faction', { factionName: 'Primeva', settings: { startingBalance: 8000 } });

        await callJson(client, 'nome_upsert_airbase', {
            airbase: {
                UniqueName: 'Airport2',
                DisplayName: 'North Airport',
                faction: 'Boscali',
                CaptureRange: 2500,
                Center: { x: 1000, y: 10, z: 2000 }
            }
        });

        await callJson(client, 'nome_upsert_entities', {
            items: [
                {
                    category: 'buildings',
                    entity: {
                        UniqueName: 'factory_large_1',
                        type: 'Factory1',
                        faction: 'Boscali',
                        Airbase: 'Airport2',
                        capturable: true,
                        factoryOptions: { productionType: 'LightTruck1', productionTime: 60 },
                        globalPosition: { x: 1200, y: 10, z: 2100 }
                    }
                },
                {
                    category: 'buildings',
                    entity: {
                        UniqueName: 'depot_far_1',
                        type: 'VehicleDepot1',
                        faction: 'Primeva',
                        Airbase: null,
                        capturable: false,
                        globalPosition: { x: 9000, y: 10, z: 9000 }
                    }
                },
                {
                    category: 'buildings',
                    entity: {
                        UniqueName: '<MAP_UNIT>++MapTower_01',
                        type: 'Tower1',
                        faction: 'Neutral',
                        globalPosition: { x: 0, y: 0, z: 0 }
                    }
                },
                {
                    category: 'buildings',
                    entity: {
                        UniqueName: 'origin_custom_bunker',
                        type: 'Bunker1',
                        faction: 'Boscali',
                        globalPosition: { x: 0, y: 0, z: 0 }
                    }
                },
                {
                    category: 'vehicles',
                    entity: {
                        UniqueName: 'SAM_North_1',
                        type: 'SAM_Radar1',
                        faction: 'Primeva',
                        globalPosition: { x: 1100, y: 12, z: 2050 }
                    }
                }
            ]
        });

        await callJson(client, 'nome_upsert_unit_group', {
            unitGroup: {
                UniqueName: 'Group_Alpha',
                DisplayName: 'Alpha SAM',
                leaderUniqueName: 'SAM_North_1',
                formation: { shape: 'Box', spacing: 120 }
            },
            memberUniqueNames: ['SAM_North_1']
        });

        await callJson(client, 'nome_upsert_outcome', {
            outcome: { Type: 'ShowMessage', UniqueName: 'Out_Msg1', Message: 'Hi', PlaySound: false, ObjectiveFactionOnly: false }
        });
        await callJson(client, 'nome_upsert_objective', {
            objective: {
                Type: 'DestroyUnits',
                UniqueName: 'Obj_DestroySAM',
                Faction: 'Boscali',
                DisplayName: 'Destroy SAM',
                Hidden: false,
                Outcomes: ['Out_Msg1'],
                completeOrder: 'CompleteAll',
                targetUnits: ['SAM_North_1']
            }
        });

        // 1. Lossless default read (must preserve Airbase & factoryOptions)
        const lossless = await callJson(client, 'nome_query', {
            path: 'buildings[*]',
            where: { UniqueName: 'factory_large_1' },
            limit: 1
        });
        assert.strictEqual(lossless.total, 1);
        assert.strictEqual(lossless.items[0].Airbase, 'Airport2');
        assert.strictEqual(lossless.items[0].factoryOptions.productionType, 'LightTruck1');
        console.log('1. PASS: Lossless read preserves Airbase & factoryOptions');

        // 2. Spatial $within / $withinAny + strict <MAP_UNIT> (0,0,0) exclusion vs real (0,0,0) entity
        const nearOrigin = await callJson(client, 'nome_query', {
            path: 'buildings[*]',
            where: {
                globalPosition: { $within: { center: { x: 0, z: 0 }, radius: 500 } }
            }
        });
        assert.strictEqual(nearOrigin.total, 1, 'Only custom origin_custom_bunker should match near (0,0), not <MAP_UNIT>');
        assert.strictEqual(nearOrigin.items[0].UniqueName, 'origin_custom_bunker');
        assert.strictEqual(nearOrigin.excluded.positionUnknown, 1, 'Expected <MAP_UNIT> at (0,0,0) counted in excluded.positionUnknown');

        const withinAny = await callJson(client, 'nome_query', {
            path: 'buildings[*]',
            where: {
                UniqueName: { $notRegex: '^<MAP_UNIT>' },
                globalPosition: {
                    $withinAny: [
                        { center: { x: 1000, z: 2000 }, radius: 500 },
                        { center: { x: 9000, z: 9000 }, radius: 500 }
                    ]
                }
            },
            sort: [{ field: 'UniqueName', direction: 'asc' }]
        });
        assert.deepStrictEqual(withinAny.items.map((i) => i.UniqueName), ['depot_far_1', 'factory_large_1']);
        console.log('2. PASS: Spatial $within/$withinAny & <MAP_UNIT> (0,0,0) exclusion verified');

        // 3. Computed projections ($distanceXZ, $count, $first, $concat) + sorting by computed field
        const computed = await callJson(client, 'nome_query', {
            path: 'buildings[*]',
            where: { UniqueName: { $notRegex: '^<MAP_UNIT>' } },
            project: {
                UniqueName: 1,
                label: { $concat: { values: [{ $field: 'faction' }, ':', { $field: 'UniqueName' }] } },
                distFromAirport2: { $distanceXZ: { field: 'globalPosition', point: { x: 1000, z: 2000 } } }
            },
            sort: [{ field: 'distFromAirport2', direction: 'asc' }]
        });
        assert.strictEqual(computed.items[0].UniqueName, 'factory_large_1');
        assert.strictEqual(computed.items[0].label, 'Boscali:factory_large_1');
        assert(computed.items[0].distFromAirport2 < computed.items[1].distFromAirport2);

        const objProj = await callJson(client, 'nome_query', {
            path: 'objectives[*]',
            where: { UniqueName: 'Obj_DestroySAM' },
            project: {
                UniqueName: 1,
                outcomeCount: { $count: { field: 'Outcomes' } },
                firstOutcome: { $first: { field: 'Outcomes' } }
            }
        });
        assert.strictEqual(objProj.items[0].outcomeCount, 1);
        assert.strictEqual(objProj.items[0].firstOutcome, 'Out_Msg1');
        console.log('3. PASS: Computed projections ($distanceXZ, $count, $first, $concat) & computed sort');

        // 4. Virtual entities[*] path + logical/operator filters + single-object paths
        const virtualAll = await callJson(client, 'nome_query', {
            path: 'entities[*]',
            where: {
                $and: [
                    { faction: { $in: ['Primeva'] } },
                    { UniqueName: { $regex: 'SAM|depot' } }
                ]
            },
            sort: [{ field: 'UniqueName', direction: 'asc' }]
        });
        assert.strictEqual(virtualAll.total, 2);
        assert.deepStrictEqual(virtualAll.items.map((i) => `${i._category}:${i.UniqueName}`), ['buildings:depot_far_1', 'vehicles:SAM_North_1']);

        const nestedGroup = await callJson(client, 'nome_query', {
            path: 'unitGroups[*]',
            where: { formation: { shape: 'Box', spacing: { $gte: 100 } } }
        });
        assert.strictEqual(nestedGroup.total, 1);
        assert.strictEqual(nestedGroup.items[0].UniqueName, 'Group_Alpha');

        const singleSettings = await callJson(client, 'nome_query', { path: 'missionSettings' });
        assert.strictEqual(singleSettings.item.description, 'Query parity test');

        const scalarPath = await callJson(client, 'nome_query', { path: 'factions[*].startingBalance' });
        assert.deepStrictEqual(scalarPath.items, [5000, 8000]);
        console.log('4. PASS: Virtual entities[*], nested field map, single-object & scalar paths');

        // 5. Parity check between absorbed read aliases and nome_query
        const aliasSearch = await callJson(client, 'nome_search_entities', { faction: 'Primeva' });
        const querySearch = await callJson(client, 'nome_query', { path: 'entities[*]', where: { faction: 'Primeva' }, project: ['UniqueName'] });
        assert.deepStrictEqual(
            aliasSearch.items.map((x) => x.UniqueName).sort(),
            querySearch.items.map((x) => x.UniqueName).sort()
        );

        const aliasEntity = await callJson(client, 'nome_get_entity', { uniqueName: 'SAM_North_1' });
        const queryEntity = await callJson(client, 'nome_query', {
            path: 'entities[*]',
            where: { UniqueName: 'SAM_North_1' },
            includeReferences: true
        });
        assert.strictEqual(aliasEntity.entity.UniqueName, queryEntity.items[0].UniqueName);
        assert.strictEqual(aliasEntity.referencedBy.length, queryEntity.items[0].referencedBy.length);

        const aliasAirbases = await callJson(client, 'nome_list_airbases');
        const queryAirbases = await callJson(client, 'nome_query', { path: 'airbases[*]' });
        assert.strictEqual(aliasAirbases.count, queryAirbases.total);
        assert.strictEqual(aliasAirbases.airbases[0].UniqueName, queryAirbases.items[0].UniqueName);

        const aliasEnv = await callJson(client, 'nome_get_environment');
        const queryEnv = await callJson(client, 'nome_query', { path: 'environment' });
        assert.deepStrictEqual(aliasEnv.environment, queryEnv.item);

        const aliasFactions = await callJson(client, 'nome_list_factions');
        const queryFactions = await callJson(client, 'nome_query', { path: 'factions[*]' });
        assert.strictEqual(aliasFactions.count, queryFactions.total);

        console.log('5. PASS: Query parity across absorbed read aliases verified');
        console.log('ALL QUERY PRIMITIVE TESTS PASSED!');
    } finally {
        await client.close();
        await inst.cleanup();
    }
}

main().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
