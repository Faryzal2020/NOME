const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { SchemaRegistry } = require('../mcp/schema-registry');
const { MissionBridge } = require('../mcp/mission-bridge');
const { createMcpServer } = require('../mcp/server');

async function callJson(client, name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content?.[0]?.text || '';
    if (res.isError) throw new Error(`Tool "${name}" failed: ${text}`);
    return JSON.parse(text);
}

async function expectError(client, name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    assert.strictEqual(res.isError, true, `Expected tool "${name}" to error, got: ${res.content?.[0]?.text}`);
    return res.content?.[0]?.text || '';
}

async function main() {
    console.log('=== Phase 6 Acceptance: test-primitives-patch.js ===');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nome-patch-test-'));

    // Create isolated schemas dir containing a mock maps.json to verify un-overridden map airbase support
    const fakeSchemasDir = path.join(tmpDir, 'schemas');
    fs.mkdirSync(fakeSchemasDir, { recursive: true });
    const realSchemasDir = path.resolve(__dirname, '..', 'schemas');
    for (const f of ['metadata.json', 'mission-schema.json', 'objectives-schema.json', 'outcomes-schema.json', 'encyclopedia.json']) {
        const src = path.join(realSchemasDir, f);
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(fakeSchemasDir, f));
    }
    fs.writeFileSync(path.join(fakeSchemasDir, 'maps.json'), JSON.stringify({
        exportedAt: new Date().toISOString(),
        pluginVersion: '0.3.0',
        maps: {
            Heartland: {
                mapName: 'Heartland',
                mapKey: { Type: 'GameWorldPrefab', Path: 'Heartland' },
                alternativeKeys: [],
                airbases: [
                    { uniqueName: 'South Boscali General Aviation', displayName: 'South Boscali GA', captureRange: 1500, center: { x: 0, y: 0, z: 0 } }
                ]
            }
        }
    }, null, 2));

    const schemaRegistry = new SchemaRegistry(fakeSchemasDir);
    const bridge = new MissionBridge({ schemaRegistry, backupDir: path.join(tmpDir, 'backups') });
    const inst = createMcpServer({ schemaRegistry, bridge, includeAliases: true });
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await inst.server.connect(st);
    const client = new Client({ name: 'test-primitives-patch', version: '3.0.0' }, { capabilities: {} });
    await client.connect(ct);

    try {
        await callJson(client, 'nome_create_mission', { name: 'PatchTest', mapKey: { Type: 'GameWorldPrefab', Path: 'Heartland' } });
        await callJson(client, 'nome_upsert_airbase', {
            airbase: { UniqueName: 'Airport2', DisplayName: 'Airport Two', faction: 'Boscali', CaptureRange: 2500, Center: { x: 500, y: 0, z: 500 } }
        });

        // Insert 21 buildings for bulk/safety tests
        const bulkItems = [];
        for (let i = 1; i <= 21; i++) {
            bulkItems.push({
                category: 'buildings',
                entity: {
                    UniqueName: `depot_${i}`,
                    type: 'VehicleDepot1',
                    faction: 'Boscali',
                    Airbase: null,
                    globalPosition: { x: 500 + i * 20, y: 10, z: 500 }
                }
            });
        }
        await callJson(client, 'nome_upsert_entities', { items: bulkItems });

        // Save initial baseline so loadedSnapshot is clean
        const missionFile = path.join(tmpDir, 'PatchTest', 'PatchTest.json');
        await callJson(client, 'nome_save_mission', { targetPath: missionFile });

        // 1. Patch safety: 21-node patch with maxChanges=10 must be rejected
        const bulkErr = await expectError(client, 'nome_patch', {
            selector: { path: 'buildings[*]', where: { UniqueName: { $regex: '^depot_' } } },
            patch: { Airbase: 'Airport2' },
            maxChanges: 10
        });
        assert(bulkErr.includes('maxChanges=10'), `Expected maxChanges error, got: ${bulkErr}`);

        // 2. Patch dryRun returns exact field diffs and changes NOTHING
        const beforeJson = JSON.stringify(bridge.mission);
        const dryRes = await callJson(client, 'nome_patch', {
            selector: { path: 'buildings[*]', where: { UniqueName: { $regex: '^depot_' } } },
            patch: { Airbase: 'Airport2' },
            dryRun: true,
            maxChanges: 50
        });
        assert.strictEqual(dryRes.dryRun, true);
        assert.strictEqual(dryRes.applied, false);
        assert.strictEqual(dryRes.changedCount, 21);
        assert.strictEqual(dryRes.changed[0].fields.Airbase.from, null);
        assert.strictEqual(dryRes.changed[0].fields.Airbase.to, 'Airport2');
        assert.strictEqual(JSON.stringify(bridge.mission), beforeJson, 'dryRun must not mutate mission');
        console.log('1-2. PASS: maxChanges rejection & lossless dryRun preview');

        // 3. Reference validation: Airbase="Nope" fails; valid un-overridden built-in map airbase passes!
        const badRefErr = await expectError(client, 'nome_patch', {
            selector: { path: 'buildings[*]', where: { UniqueName: 'depot_1' } },
            patch: { Airbase: 'Nope' }
        });
        assert(badRefErr.includes('Nope'), `Expected actionable Airbase="Nope" error, got: ${badRefErr}`);

        // Unknown schema field rejected
        const badFieldErr = await expectError(client, 'nome_patch', {
            selector: { path: 'buildings[*]', where: { UniqueName: 'depot_1' } },
            patch: { bogusFieldXYZ: 42 }
        });
        assert(badFieldErr.includes('bogusFieldXYZ'), `Expected schema unknown field error, got: ${badFieldErr}`);

        // Un-overridden built-in Heartland airbase from schemas/maps.json must succeed!
        const mapAbPatch = await callJson(client, 'nome_patch', {
            selector: { path: 'buildings[*]', where: { UniqueName: 'depot_1' } },
            patch: { Airbase: 'South Boscali General Aviation' }
        });
        assert.strictEqual(mapAbPatch.applied, true);
        assert.strictEqual(mapAbPatch.issues.length, 0);
        console.log('3. PASS: Reference validation rejects "Nope"/unknown fields & accepts built-in map airbase');

        // 4. Patch all 21 depots to Airport2 + test nome_save_mission(dryRun=true) deterministic diff
        const apply21 = await callJson(client, 'nome_patch', {
            selector: { path: 'buildings[*]', where: { UniqueName: { $regex: '^depot_' } } },
            patch: { Airbase: 'Airport2' },
            maxChanges: 50
        });
        assert.strictEqual(apply21.changedCount, 21);

        const saveDry = await callJson(client, 'nome_save_mission', { dryRun: true });
        assert.strictEqual(saveDry.dryRun, true);
        assert.strictEqual(saveDry.diff.changed, 21);
        assert.deepStrictEqual(saveDry.diff.roots, ['buildings']);
        assert(saveDry.diff.nodes.every((n) => /^buildings\[\d+\]\.Airbase$/.test(n.path)));
        console.log('4. PASS: nome_save_mission(dryRun=true) produces clean buildings[*].Airbase diff');

        // 5. V6 normalizers in nome_patch (yawDeg -> rotation) and unset mode
        const yawPatch = await callJson(client, 'nome_patch', {
            selector: { path: 'buildings[*]', where: { UniqueName: 'depot_1' } },
            patch: { yawDeg: 90, capturable: true }
        });
        assert.strictEqual(yawPatch.applied, true);
        const d1After = await callJson(client, 'nome_query', { path: 'buildings[*]', where: { UniqueName: 'depot_1' } });
        assert(Math.abs(d1After.items[0].rotation.y - Math.SQRT1_2) < 0.01, 'yawDeg=90 should convert to Unity Quaternion');
        assert.strictEqual(d1After.items[0].yawDeg, undefined);

        await callJson(client, 'nome_patch', {
            selector: { path: 'buildings[*]', where: { UniqueName: 'depot_1' } },
            patch: { capturable: true },
            mode: 'unset'
        });
        const d1Unset = await callJson(client, 'nome_query', { path: 'buildings[*]', where: { UniqueName: 'depot_1' } });
        assert.strictEqual(Object.prototype.hasOwnProperty.call(d1Unset.items[0], 'capturable'), false);
        console.log('5. PASS: V6 normalizer (yawDeg -> Quaternion) & unset mode verified');

        // 6. Atomic nome_ops rollback: failing insert leaves document byte-identical
        const preOpsSnapshot = JSON.stringify(bridge.mission);
        await expectError(client, 'nome_ops', {
            atomic: true,
            ops: [
                { op: 'patch', selector: { path: 'buildings[*]', where: { UniqueName: 'depot_2' } }, patch: { faction: 'Primeva' } },
                { op: 'insert', path: 'buildings', value: { UniqueName: 'BadBuilding', bogusBadField: 'boom' } }
            ]
        });
        assert.strictEqual(JSON.stringify(bridge.mission), preOpsSnapshot, 'Atomic rollback must leave mission byte-identical');

        // 7. Successful nome_ops: insert + cascading regex rename + guarded delete
        const opsRes = await callJson(client, 'nome_ops', {
            atomic: true,
            ops: [
                {
                    op: 'insert',
                    path: 'buildings',
                    value: { UniqueName: 'NewRadar_1', type: 'Radar1', faction: 'Boscali', Airbase: 'Airport2', globalPosition: { x: 600, y: 10, z: 600 } }
                },
                {
                    op: 'rename',
                    selector: { path: 'airbases[*]', where: { UniqueName: 'Airport2' } },
                    to: 'NorthHub_AB',
                    cascade: true
                },
                {
                    op: 'rename',
                    selector: { path: 'buildings[*]', where: { UniqueName: { $regex: '^depot_(21)$' } } },
                    to: 'supply_depot_$1',
                    cascade: true
                }
            ]
        });
        assert.strictEqual(opsRes.applied, true);

        // Verify cascading airbase rename updated all 22 buildings (21 depots + NewRadar_1)!
        const assertRes = await callJson(client, 'nome_assert', {
            source: 'mission',
            query: {
                path: 'buildings[*]',
                where: { Airbase: 'NorthHub_AB' },
                project: ['UniqueName']
            },
            expect: {
                count: 22,
                containsAll: ['depot_1', 'supply_depot_21', 'NewRadar_1']
            }
        });
        assert.strictEqual(assertRes.passed, true, `Expected assertion pass, failures: ${JSON.stringify(assertRes.failures)}`);

        // Verify delete op blocks on referenced airbase unless removeReferences=true
        await expectError(client, 'nome_ops', {
            ops: [{ op: 'delete', selector: { path: 'airbases[*]', where: { UniqueName: 'NorthHub_AB' } } }]
        });
        const delOk = await callJson(client, 'nome_ops', {
            ops: [{ op: 'delete', selector: { path: 'airbases[*]', where: { UniqueName: 'NorthHub_AB' } }, removeReferences: true }]
        });
        assert.strictEqual(delOk.applied, true);

        const assertCleared = await callJson(client, 'nome_assert', {
            query: { path: 'buildings[*]', where: { Airbase: 'NorthHub_AB' } },
            expect: { count: 0 }
        });
        assert.strictEqual(assertCleared.passed, true);

        // Verify failing assertion reports actionable failure
        const assertFail = await callJson(client, 'nome_assert', {
            query: { path: 'buildings[*]' },
            expect: { count: { $gte: 999 } }
        });
        assert.strictEqual(assertFail.passed, false);
        assert(assertFail.failures.length === 1);

        console.log('6-7. PASS: Atomic ops rollback, cascading airbase/regex rename, guarded delete & nome_assert verified');
        console.log('ALL PATCH & OPS PRIMITIVE TESTS PASSED!');
    } finally {
        await client.close();
        await inst.cleanup();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
