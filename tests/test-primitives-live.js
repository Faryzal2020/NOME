const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { DEFAULT_SCHEMAS_DIR } = require('../mcp/schema-registry');
const { DEFAULT_MISSIONS_DIR } = require('../mcp/mission-bridge');
const { createMcpServer } = require('../mcp/server');

async function callJson(client, name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content?.[0]?.text || '';
    if (res.isError) throw new Error(`Tool "${name}" failed: ${text}`);
    return JSON.parse(text);
}

async function expectError(client, name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    assert.strictEqual(res.isError, true, `Expected "${name}" to error, got: ${res.content?.[0]?.text}`);
    return res.content?.[0]?.text || '';
}

async function main() {
    console.log('=== Phase 6 Live Acceptance: test-primitives-live.js (Plugin v0.3.0) ===');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nome-live-p6-'));
    const inst = createMcpServer({ includeAliases: false }); // Test canonical 49-tool surface live!
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await inst.server.connect(st);
    const client = new Client({ name: 'test-primitives-live', version: '3.0.0' }, { capabilities: {} });
    await client.connect(ct);

    const mapsJsonPath = path.join(DEFAULT_SCHEMAS_DIR, 'maps.json');
    let savedLogToClean = null;

    try {
        // Verify canonical surface has 49 tools
        const listRes = await client.listTools();
        assert.strictEqual(listRes.tools.length, 49, `Expected 49 canonical tools, got ${listRes.tools.length}`);
        console.log('1. PASS: Connected to canonical 49-tool MCP surface');

        // 2. Boot Escalation (Heartland, 1,100+ units)
        console.log('2. Starting headless Nuclear Option (BuiltIn / Escalation)...');
        const startRes = await callJson(client, 'no_start_instance', {
            missionName: 'Escalation',
            missionGroup: 'BuiltIn',
            remotePort: 17786
        });
        assert.strictEqual(startRes.ping.pluginVersion, '0.3.0', `Expected plugin v0.3.0, got ${startRes.ping.pluginVersion}`);
        assert.strictEqual(startRes.ping.isRunning, true);

        // Check world state diagnostics
        const state = await callJson(client, 'no_get_world_state');
        assert(['Complete', 'Running'].includes(state.missionStartStatus), `Unexpected missionStartStatus: ${state.missionStartStatus}`);
        assert.strictEqual(state.lastException, null, `Expected null lastException on Escalation, got ${JSON.stringify(state.lastException)}`);
        console.log(`2. PASS: Escalation live (v${startRes.ping.pluginVersion}, units=${state.unitCount}, missionStartStatus=${state.missionStartStatus})`);

        // 3. Test no_bridge_commands & no_call guards + map airbase export
        const cmds = await callJson(client, 'no_bridge_commands');
        assert.strictEqual(cmds.headlessRunning, true);
        assert.strictEqual(cmds.pluginVersion, '0.3.0');
        assert(Array.isArray(cmds.livePluginCommands) && cmds.livePluginCommands.length >= 24, `Expected >=24 plugin commands, got ${cmds.livePluginCommands?.length}`);

        // Read-only command works without allowMutate
        const mTime = await callJson(client, 'no_call', { command: 'get-mission-time' });
        assert.strictEqual(mTime.statusCode, 2000);

        // Mutating command blocked without allowMutate=true
        const mutErr = await expectError(client, 'no_call', { command: 'nome-set-timescale', args: ['2.0'] });
        assert(mutErr.includes('allowMutate=true'), `Expected allowMutate guard, got: ${mutErr}`);

        // Mutating command succeeds with allowMutate=true
        const tsOk = await callJson(client, 'no_call', { command: 'nome-set-timescale', args: ['2.0'], allowMutate: true });
        assert.strictEqual(tsOk.result.timeScale, 2);

        // Oversized > 2048-byte request rejected cleanly client-side
        const bigErr = await expectError(client, 'no_call', { command: 'nome-list-units', args: ['x'.repeat(2100)] });
        assert(bigErr.includes('2048-byte'), `Expected 2048-byte frame error, got: ${bigErr}`);

        // Export Heartland built-in airbases to schemas/maps.json
        const mapExport = await callJson(client, 'no_call', {
            command: 'nome-export-map-airbases',
            args: [mapsJsonPath],
            allowMutate: true
        });
        assert.strictEqual(mapExport.result.ok, true);
        assert(mapExport.result.airbaseCount >= 8, `Expected >=8 built-in Heartland airbases, got ${mapExport.result.airbaseCount}`);
        console.log(`3. PASS: no_bridge_commands (${cmds.livePluginCommands.length} plugin cmds), no_call guards & Heartland maps.json export (${mapExport.result.airbaseCount} airbases)`);

        // 4. Test no_logs
        const logsRes = await callJson(client, 'no_logs', { tail: 50, level: 'error' });
        assert(Array.isArray(logsRes.logs), 'Expected logs array');
        assert(Array.isArray(logsRes.fileTail), 'Expected fileTail array');
        console.log(`4. PASS: no_logs verified (captured=${logsRes.totalCaptured}, fileTailLines=${logsRes.fileTailLineCount})`);

        // 5. Test no_query (state, chunked >1000 units[*], airbases[*], objectives[*], events[*], maps[*]) & no_assert
        const qState = await callJson(client, 'no_query', { path: 'state' });
        assert.strictEqual(qState.item.isRunning, true);

        const qUnits = await callJson(client, 'no_query', { path: 'units[*]', limit: 5, project: ['uniqueName', 'category', 'faction'] });
        assert(qUnits.total > 1000, `Expected chunked no_query units[*] total > 1000 on Escalation, got ${qUnits.total}`);
        assert.strictEqual(qUnits.items.length, 5);

        const qAirbases = await callJson(client, 'no_query', {
            path: 'airbases[*]',
            project: {
                uniqueName: 1,
                faction: 1,
                buildingCount: { $count: { field: 'attachedBuildings' } },
                distFromOrigin: { $distanceXZ: { field: 'position', point: { x: 0, z: 0 } } }
            },
            sort: [{ field: 'distFromOrigin', direction: 'asc' }]
        });
        assert(qAirbases.total >= 10, 'Expected >=10 live airbases');
        assert(qAirbases.items[0].distFromOrigin <= qAirbases.items[1].distFromOrigin);

        const aLive = await callJson(client, 'no_assert', {
            query: { path: 'units[*]', where: { category: 'buildings' } },
            expect: { count: { $gt: 100 } }
        });
        assert.strictEqual(aLive.passed, true, `Expected live buildings count > 100: ${JSON.stringify(aLive)}`);
        console.log(`5. PASS: no_query (all ${qUnits.total} Escalation units paged cleanly!) & no_assert verified`);

        await callJson(client, 'no_stop_instance', {});

        // 6. End-to-End Inferno Recipe: nome_query -> nome_patch -> nome_save_mission(dryRun diff) -> save -> live no_assert
        const infernoSrc = path.join(DEFAULT_MISSIONS_DIR, 'Inferno Standoff as BDF', 'Inferno Standoff as BDF.json');
        if (fs.existsSync(infernoSrc)) {
            console.log('6. Running end-to-end Inferno airbase-assignment recipe on temp copy...');
            const infernoDir = path.join(tmpDir, 'Inferno_Recipe_Test');
            fs.mkdirSync(infernoDir, { recursive: true });
            const infernoTemp = path.join(infernoDir, 'Inferno_Recipe_Test.json');

            // Copy mission and clear Airbase on 3 non-map buildings near Airport2 so the recipe genuinely reassigns them
            const rawInferno = JSON.parse(fs.readFileSync(infernoSrc, 'utf8'));
            const airport2 = (rawInferno.airbases || []).find((a) => a.UniqueName === 'Airport2');
            assert(airport2 && airport2.Center, 'Expected Airport2 in Inferno mission');
            const candidateBlds = (rawInferno.buildings || [])
                .filter((b) => b && b.UniqueName && !b.UniqueName.startsWith('<MAP_UNIT>') && b.globalPosition)
                .filter((b) => Math.hypot(b.globalPosition.x - airport2.Center.x, b.globalPosition.z - airport2.Center.z) <= (airport2.CaptureRange || 2500))
                .slice(0, 3);
            assert(candidateBlds.length >= 2, 'Expected at least 2 non-map buildings within Airport2 radius');
            const targetNames = candidateBlds.map((b) => b.UniqueName);
            for (const b of candidateBlds) b.Airbase = null;
            fs.writeFileSync(infernoTemp, JSON.stringify(rawInferno, null, 2), 'utf8');

            // Execute the canonical Layer 1 recipe strictly through MCP primitives!
            await callJson(client, 'nome_load_mission', { missionPath: infernoTemp });
            const abQ = await callJson(client, 'nome_query', {
                path: 'airbases[*]',
                where: { UniqueName: 'Airport2' },
                project: ['UniqueName', 'CaptureRange', 'Center']
            });
            assert.strictEqual(abQ.total, 1);

            const bldQ = await callJson(client, 'nome_query', {
                path: 'buildings[*]',
                where: {
                    UniqueName: { $notRegex: '^<MAP_UNIT>' },
                    Airbase: { $null: true },
                    globalPosition: {
                        $within: { center: { x: abQ.items[0].Center.x, z: abQ.items[0].Center.z }, radius: abQ.items[0].CaptureRange }
                    }
                },
                project: ['UniqueName', 'Airbase']
            });
            const unassignedNames = bldQ.items.map((x) => x.UniqueName);
            for (const tn of targetNames) {
                assert(unassignedNames.includes(tn), `Expected "${tn}" in spatial query results`);
            }

            const patchRes = await callJson(client, 'nome_patch', {
                selector: { path: 'buildings[*]', where: { UniqueName: { $in: targetNames } } },
                patch: { Airbase: 'Airport2' }
            });
            assert.strictEqual(patchRes.applied, true);
            assert.strictEqual(patchRes.changedCount, targetNames.length);

            const drySave = await callJson(client, 'nome_save_mission', { dryRun: true });
            assert.strictEqual(drySave.diff.changed, targetNames.length);
            assert.deepStrictEqual(drySave.diff.roots, ['buildings']);
            assert(drySave.diff.nodes.every((n) => /^buildings\[\d+\]\.Airbase$/.test(n.path)), 'Diff must contain only buildings[*].Airbase changes');

            const realSave = await callJson(client, 'nome_save_mission', { targetPath: infernoTemp });
            assert.strictEqual(realSave.saved, true);

            // Boot temp Inferno mission live, export Terrain_inland1 airbases to maps.json, and verify attachedBuildings with no_assert!
            await callJson(client, 'no_start_instance', { missionPath: infernoTemp, remotePort: 17787 });
            const inlandExport = await callJson(client, 'no_call', {
                command: 'nome-export-map-airbases',
                args: [mapsJsonPath],
                allowMutate: true
            });
            assert.strictEqual(inlandExport.result.ok, true);

            const liveAssert = await callJson(client, 'no_assert', {
                query: {
                    path: 'airbases[*]',
                    where: { uniqueName: 'Airport2' },
                    project: ['uniqueName', 'attachedBuildings']
                },
                expect: {
                    count: 1,
                    containsAll: targetNames
                }
            });
            assert.strictEqual(liveAssert.passed, true, `Expected Airport2 attachedBuildings to contain ${targetNames.join(', ')}: ${JSON.stringify(liveAssert)}`);

            const stopRes = await callJson(client, 'no_stop_instance', { keepLogs: true });
            assert(stopRes.savedLogPath && fs.existsSync(stopRes.savedLogPath), 'keepLogs=true must persist server.log');
            savedLogToClean = stopRes.savedLogPath;
            console.log(`6. PASS: End-to-end Inferno recipe verified live (${targetNames.length} buildings confirmed in Airport2.attachedBuildings; Terrain_inland1 exported to maps.json)`);
        } else {
            console.log('6. SKIP: Inferno mission not found on disk');
        }

        console.log('ALL LIVE PHASE 6 PRIMITIVE TESTS PASSED!');
    } finally {
        try { await callJson(client, 'no_stop_instance', {}); } catch {}
        await client.close();
        await inst.cleanup();
        fs.rmSync(tmpDir, { recursive: true, force: true });
        if (savedLogToClean && fs.existsSync(savedLogToClean)) {
            try { fs.unlinkSync(savedLogToClean); } catch {}
        }
    }
}

main().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
