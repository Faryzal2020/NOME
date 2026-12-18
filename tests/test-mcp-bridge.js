const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { SchemaRegistry } = require('../mcp/schema-registry');
const { MissionBridge } = require('../mcp/mission-bridge');

async function runBridgeTests() {
    console.log('--- 1. SchemaRegistry tests ---');
    const reg = new SchemaRegistry();
    const objTypes = reg.listObjectiveTypes();
    const outTypes = reg.listOutcomeTypes();
    assert.strictEqual(objTypes.length, 12, 'Expected 12 objective types');
    assert.strictEqual(outTypes.length, 16, 'Expected 16 outcome classes');

    const destroySchema = reg.getObjectiveSchema('DestroyUnits');
    assert(destroySchema, 'DestroyUnits schema should exist');
    assert(destroySchema.fields.some((f) => f.name === 'targetUnits'), 'DestroyUnits must have targetUnits');

    // Reject unknown field
    const badObjIssues = reg.validateObjective({ Type: 'DestroyUnits', UniqueName: 'Bad', bogusField: 123 });
    assert(badObjIssues.some((i) => i.severity === 'error' && i.message.includes('bogusField')), 'Should reject unknown field');

    // Reject bad enum value
    const badEnumIssues = reg.validateOutcome({ Type: 'EndGame', UniqueName: 'BadEnd', endType: 'NotAnEnum' });
    assert(badEnumIssues.some((i) => i.severity === 'error' && i.message.includes('NotAnEnum')), 'Should reject invalid enum');

    console.log('PASS: SchemaRegistry');

    console.log('--- 2. MissionBridge create/mutate/validate/rename/save tests ---');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nome-mcp-test-'));
    const backupDir = path.join(tmpDir, 'backups');
    const bridge = new MissionBridge({ schemaRegistry: reg, backupDir });

    bridge.createNewMission({ name: 'TestScenario' });
    bridge.upsertEntity('vehicles', {
        UniqueName: 'Tank_1',
        type: 'MBT',
        faction: 'Primeva',
        globalPosition: { x: 100, y: 10, z: 200 }
    });
    bridge.upsertEntity('vehicles', {
        UniqueName: 'Tank_2',
        type: 'MBT',
        faction: 'Primeva',
        globalPosition: { x: 150, y: 10, z: 210 }
    });

    // Should block referencing nonexistent unit
    assert.throws(() => {
        bridge.upsertObjective({
            Type: 'DestroyUnits',
            UniqueName: 'Obj_DestroyTanks',
            Faction: 'Boscali',
            DisplayName: 'Destroy Enemy Tanks',
            Hidden: false,
            Outcomes: [],
            completeOrder: 'CompleteAll',
            targetUnits: ['Tank_1', 'Tank_NONEXISTENT']
        });
    }, /non-existent target/);

    // Valid objective + outcome + link
    bridge.upsertObjective({
        Type: 'DestroyUnits',
        UniqueName: 'Obj_DestroyTanks',
        Faction: 'Boscali',
        DisplayName: 'Destroy Enemy Tanks',
        Hidden: false,
        Outcomes: [],
        completeOrder: 'CompleteAll',
        targetUnits: ['Tank_1', 'Tank_2']
    });
    bridge.upsertOutcome({
        Type: 'SpawnUnit',
        UniqueName: 'Out_SpawnTanks',
        UnitsToSpawn: ['Tank_1', 'Tank_2'],
        GroupsToSpawn: []
    });
    bridge.upsertOutcome({
        Type: 'EndGame',
        UniqueName: 'Out_Victory',
        endType: 'Victory',
        endDelay: 5
    });
    bridge.linkObjectiveOutcome('Mission Start', 'Out_SpawnTanks');
    bridge.linkObjectiveOutcome('Obj_DestroyTanks', 'Out_Victory');

    const val1 = bridge.validateMission();
    assert.strictEqual(val1.valid, true, `Expected valid mission, got: ${JSON.stringify(val1.issues)}`);

    // Safe delete should block while referenced
    const blockedDel = bridge.deleteEntity('Tank_1');
    assert.strictEqual(blockedDel.deleted, false);
    assert.strictEqual(blockedDel.blockedByReferences, true);
    assert.strictEqual(blockedDel.references.length, 2, 'Tank_1 is referenced by 1 objective and 1 outcome');

    // Cascading rename should update all references cleanly
    const renameRes = bridge.renameCascading('entity', 'Tank_1', 'MBT_Alpha');
    assert.strictEqual(renameRes.renamed, true);
    assert.strictEqual(renameRes.updatedReferencesCount, 2);
    assert.strictEqual(bridge.validateMission().valid, true, 'Mission must remain valid after cascading rename');
    assert(bridge.getObjective('Obj_DestroyTanks').objective.targetUnits.includes('MBT_Alpha'));
    assert(bridge.getOutcome('Out_SpawnTanks').outcome.UnitsToSpawn.includes('MBT_Alpha'));

    // Safe delete with removeReferences=true
    const cleanDel = bridge.deleteEntity('Tank_2', { removeReferences: true });
    assert.strictEqual(cleanDel.deleted, true);
    assert.strictEqual(cleanDel.cleanedReferences, 2);
    assert.strictEqual(bridge.validateMission().valid, true, 'Mission must remain valid after cleaned delete');

    // Spatial search
    const foundNear = bridge.searchEntities({ near: { x: 100, y: 10, z: 200 }, radius: 50 });
    assert.strictEqual(foundNear.total, 1);
    assert.strictEqual(foundNear.items[0].UniqueName, 'MBT_Alpha');

    // Atomic save + second save triggers backup
    const savePath = path.join(tmpDir, 'TestScenario.json');
    const save1 = await bridge.saveMission({ targetPath: savePath, description: 'Initial save' });
    assert.strictEqual(save1.saved, true);
    assert(fs.existsSync(savePath));

    const save2 = await bridge.saveMission({ targetPath: savePath, description: 'Second save' });
    assert.strictEqual(save2.saved, true);
    assert(save2.backup && save2.backup.success, 'Second save must create backup');

    // Cleanup temp dir
    fs.rmSync(tmpDir, { recursive: true, force: true });
    console.log('PASS: MissionBridge create/mutate/validate/rename/save');

    console.log('--- 3. Real V6 Mission read-only test ---');
    const realMission = path.join(
        os.homedir(),
        'AppData', 'LocalLow', 'Shockfront', 'NuclearOption', 'Missions',
        'Alkyon Simulator', 'Alkyon Simulator.json'
    );
    if (fs.existsSync(realMission)) {
        const realBridge = new MissionBridge({ schemaRegistry: reg });
        const summary = await realBridge.loadMission(realMission);
        assert.strictEqual(summary.isV6, true);
        assert(summary.counts.entities > 0, 'Real mission should have entities');
        const graph = realBridge.getObjectiveGraph();
        assert(graph.objectiveCount > 0, 'Real mission should have objectives');
        console.log(`PASS: Real V6 mission loaded (${summary.counts.entities} entities, ${graph.objectiveCount} objectives, ${graph.outcomeCount} outcomes)`);
    } else {
        console.log('SKIP: Real V6 mission not found on this machine');
    }
}

async function runMcpStdioTest() {
    console.log('--- 4. MCP Server stdio end-to-end test ---');
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve(__dirname, '..', 'mcp', 'server.js')],
        stderr: 'pipe'
    });
    const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });

    await client.connect(transport);
    try {
        const toolsRes = await client.listTools();
        const names = toolsRes.tools.map((t) => t.name);
        assert(names.length >= 25, `Expected at least 25 MCP tools, got ${names.length}`);
        assert(names.includes('no_list_objective_types'));
        assert(names.includes('nome_rename_cascading'));
        assert(names.includes('nome_save_mission'));

        const listObjRes = await client.callTool({ name: 'no_list_objective_types', arguments: {} });
        assert(!listObjRes.isError, 'no_list_objective_types should succeed');
        const parsedObj = JSON.parse(listObjRes.content[0].text);
        assert.strictEqual(parsedObj.objectiveTypes.length, 12);

        const createRes = await client.callTool({ name: 'nome_create_mission', arguments: { name: 'MCP_Smoke' } });
        assert(!createRes.isError, 'nome_create_mission should succeed');
        const parsedSummary = JSON.parse(createRes.content[0].text);
        assert.strictEqual(parsedSummary.isV6, true);

        console.log(`PASS: MCP stdio server (${names.length} tools registered and verified)`);
    } finally {
        await client.close();
    }
}

(async () => {
    try {
        await runBridgeTests();
        await runMcpStdioTest();
        console.log('\nALL TESTS PASSED!');
    } catch (err) {
        console.error('\nTEST FAILED:', err);
        process.exit(1);
    }
})();
