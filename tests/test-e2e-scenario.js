const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

async function callJson(client, name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content && res.content[0] ? res.content[0].text : '';
    if (res.isError) {
        throw new Error(`MCP tool "${name}" returned error: ${text}`);
    }
    return JSON.parse(text);
}

async function main() {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nome-e2e-missions-'));
    const missionName = 'NOME_E2E_Scenario';
    const missionPath = path.join(tmpRoot, missionName, `${missionName}.json`);

    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve(__dirname, '..', 'mcp', 'server.js')],
        stderr: 'pipe'
    });
    const client = new Client({ name: 'e2e-test-client', version: '1.0.0' }, { capabilities: {} });

    await client.connect(transport);
    try {
        console.log('1. Listing MCP tools...');
        const toolsRes = await client.listTools();
        console.log(`   Registered MCP tools: ${toolsRes.tools.length}`);
        assert(toolsRes.tools.length >= 36, `Expected >= 36 tools, got ${toolsRes.tools.length}`);

        console.log('2. Searching Encyclopedia for a vehicle jsonKey...');
        const enc = await callJson(client, 'no_search_encyclopedia', { category: 'vehicles', query: 'LightTruck', limit: 5 });
        assert(enc.total > 0, 'Expected LightTruck in Encyclopedia');
        const vehicleKey = enc.items[0].jsonKey;
        console.log(`   Selected vehicle: ${vehicleKey} (${enc.items[0].unitName})`);

        console.log('3. Authoring a brand-new V6 scenario through NOME MCP tools...');
        await callJson(client, 'nome_create_mission', {
            name: missionName,
            mapKey: { Type: 'GameWorldPrefab', Path: 'Heartland' },
            factions: ['Boscali', 'Primeva']
        });

        await callJson(client, 'nome_upsert_entity', {
            category: 'vehicles',
            entity: {
                UniqueName: 'E2E_Target_Truck',
                type: vehicleKey,
                faction: 'Primeva',
                globalPosition: { x: 0, y: 100, z: 0 },
                rotation: { x: 0, y: 0, z: 0, w: 1 },
                holdPosition: true,
                skill: 0.5,
                waypoints: []
            }
        });

        await callJson(client, 'nome_upsert_outcome', {
            outcome: {
                Type: 'ShowMessage',
                UniqueName: 'Out_TargetDestroyedMsg',
                Message: 'E2E Target Destroyed!',
                PlaySound: false,
                ObjectiveFactionOnly: false
            }
        });

        await callJson(client, 'nome_upsert_objective', {
            objective: {
                Type: 'DestroyUnits',
                UniqueName: 'Obj_DestroyTarget',
                Faction: 'Boscali',
                DisplayName: 'Destroy E2E Target Truck',
                Hidden: false,
                Outcomes: ['Out_TargetDestroyedMsg'],
                completeOrder: 'CompleteAll',
                targetUnits: ['E2E_Target_Truck']
            }
        });

        await callJson(client, 'nome_upsert_outcome', {
            outcome: {
                Type: 'StartObjective',
                UniqueName: 'Out_StartMission',
                objectivesToStart: ['Obj_DestroyTarget']
            }
        });

        await callJson(client, 'nome_upsert_outcome', {
            outcome: {
                Type: 'SpawnUnit',
                UniqueName: 'Out_SpawnTarget',
                UnitsToSpawn: ['E2E_Target_Truck'],
                GroupsToSpawn: []
            }
        });

        await callJson(client, 'nome_link_objective_outcome', {
            objectiveName: 'Mission Start',
            outcomeName: 'Out_SpawnTarget'
        });
        await callJson(client, 'nome_link_objective_outcome', {
            objectiveName: 'Mission Start',
            outcomeName: 'Out_StartMission'
        });

        const validation = await callJson(client, 'nome_validate_mission');
        console.log('   Validation:', validation.summary);
        assert.strictEqual(validation.valid, true, `Validation failed: ${JSON.stringify(validation.issues)}`);

        const saveRes = await callJson(client, 'nome_save_mission', {
            targetPath: missionPath,
            description: 'E2E scenario save'
        });
        assert.strictEqual(saveRes.saved, true, 'Mission save should succeed');
        console.log(`   Saved custom V6 mission to: ${missionPath}`);

        console.log('4. Running no_test_mission in headless Nuclear Option...');
        const testRes = await callJson(client, 'no_test_mission', {
            missionPath,
            remotePort: 17783,
            actions: [
                { type: 'wait_ms', ms: 2000 },
                { type: 'destroy_unit', uniqueName: 'E2E_Target_Truck' },
                { type: 'wait_ms', ms: 2000 }
            ]
        });

        console.log('   no_test_mission result summary:', {
            passed: testRes.passed,
            missionName: testRes.finalState?.missionName,
            loadErrors: testRes.finalState?.loadErrors?.errorAndExceptionsCount,
            actionResults: testRes.actionResults,
            events: testRes.events?.events
        });

        assert.strictEqual(testRes.passed, true, `Expected 0 LoadErrors, got: ${JSON.stringify(testRes.finalState?.loadErrors)}`);
        const destroyAction = testRes.actionResults.find((a) => a.step.type === 'destroy_unit');
        assert(destroyAction && destroyAction.ok, `Expected destroy_unit to succeed: ${JSON.stringify(destroyAction)}`);

        const evs = testRes.events?.events || [];
        assert(
            evs.some((e) => e.type === 'objective_completed' && e.name === 'Obj_DestroyTarget'),
            `Expected objective_completed for Obj_DestroyTarget in events: ${JSON.stringify(evs)}`
        );

        console.log('\nFULL END-TO-END MCP SCENARIO CREATION + HEADLESS TEST PASSED!');
    } finally {
        await client.close();
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error('\nE2E TEST FAILED:', err);
    process.exit(1);
});
