const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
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

async function expectToolError(client, name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    assert.strictEqual(res.isError, true, `Expected tool "${name}" to fail, but it succeeded with: ${res.content?.[0]?.text}`);
    return res.content?.[0]?.text || '';
}

function buildMinimalZipBuffer(entryName, utf8Content) {
    const rawBuf = Buffer.from(utf8Content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);
    const nameBuf = Buffer.from(entryName, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt32LE(0, 14); // crc32 omitted for parser test
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const cdOffset = 30 + nameBuf.length + compBuf.length;
    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(8, 10);
    cdHeader.writeUInt32LE(compBuf.length, 20);
    cdHeader.writeUInt32LE(rawBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt32LE(0, 42); // local header offset

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdHeader.length + nameBuf.length, 12);
    eocd.writeUInt32LE(cdOffset, 16);

    return Buffer.concat([localHeader, nameBuf, compBuf, cdHeader, nameBuf, eocd]);
}

async function main() {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nome-phase5-suite-'));
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve(__dirname, '..', 'mcp', 'server.js')],
        stderr: 'pipe'
    });
    const client = new Client({ name: 'phase5-test-client', version: '2.0.0' }, { capabilities: {} });

    await client.connect(transport);
    try {
        console.log('=== PART A: SCHEMA, POLYMORPHIC SAVEDMOUNT, ENCYCLOPEDIA & OFFLINE TOOLS ===');

        const toolsRes = await client.listTools();
        console.log(`1. MCP tools registered: ${toolsRes.tools.length}`);
        assert(toolsRes.tools.length >= 70, `Expected >= 70 MCP tools, got ${toolsRes.tools.length}`);

        // Polymorphic SavedMount schema check
        const mountSchema = await callJson(client, 'no_get_mission_type_schema', { typeName: 'SavedMount' });
        assert.strictEqual(mountSchema.discriminatorField, 'Type');
        assert(Array.isArray(mountSchema.polymorphicSubtypes) && mountSchema.polymorphicSubtypes.length === 3, 'Expected 3 SavedMount subtypes');
        const subNames = mountSchema.polymorphicSubtypes.map((s) => s.name).sort();
        assert.deepStrictEqual(subNames, ['SavedCargoMount', 'SavedEmptyMount', 'SavedWeaponMount']);
        console.log('2. Polymorphic SavedMount subtypes verified:', subNames.join(', '));

        const loadoutSchema = await callJson(client, 'no_get_mission_type_schema', { typeName: 'SavedLoadout' });
        assert(loadoutSchema.referencedTypes?.SavedMount?.polymorphicSubtypes?.length === 3, 'SavedLoadout should include enriched SavedMount');

        // Pattern-filtered mission listing
        const filteredList = await callJson(client, 'nome_list_missions', { pattern: 'Alkyon', v6Only: true, limit: 5 });
        assert(filteredList.count <= 5, 'Expected limit <= 5 on nome_list_missions');
        console.log(`3. nome_list_missions(pattern="Alkyon", v6Only=true): ${filteredList.count} match(es)`);

        // Rich Encyclopedia aircraft check (Darkreach hardpoints + flightEnvelope + GPO-N nuclear mounts)
        const darkreachRes = await callJson(client, 'no_search_encyclopedia', { category: 'aircraft', query: 'Darkreach', limit: 5 });
        assert(darkreachRes.total >= 1, 'Expected Darkreach in Encyclopedia');
        const darkreach = darkreachRes.items.find((a) => a.jsonKey === 'Darkreach') || darkreachRes.items[0];
        assert(Array.isArray(darkreach.hardpointSets) && darkreach.hardpointSets.length > 0, 'Expected Darkreach hardpointSets in Encyclopedia');
        assert(darkreach.flightEnvelope && darkreach.flightEnvelope.maxSpeed > 150, 'Expected Darkreach flightEnvelope.maxSpeed > 150 m/s');
        assert(darkreach.flightEnvelope.stallSpeed > 0, 'Expected Darkreach flightEnvelope.stallSpeed > 0');
        console.log(`4. Darkreach Encyclopedia verified: ${darkreach.slotCount} hardpoint slots, maxSpeed=${darkreach.flightEnvelope.maxSpeed} m/s, stallSpeed=${darkreach.flightEnvelope.stallSpeed} m/s`);

        // Build a 100% legal nuclear loadout for Darkreach from its exported hardpointSets
        const precludingUsed = new Set();
        const nuclearSelected = darkreach.hardpointSets.map((slot, idx) => {
            if (precludingUsed.has(idx)) return { Type: 'Empty' };
            const opts = slot.weaponOptions || [];
            const nukeOpt = opts.find((k) => /nuclearBomb1/i.test(k));
            const chosen = nukeOpt || (!slot.allowsEmptyOption && opts.length > 0 ? opts[0] : null);
            if (chosen) {
                (slot.precludingHardpointSets || []).forEach((p) => precludingUsed.add(p));
                return { Type: 'Weapon', Key: chosen };
            }
            return { Type: 'Empty' };
        });
        assert(
            nuclearSelected.some((m) => m.Type === 'Weapon' && /nuclearBomb1/i.test(m.Key)),
            `Expected at least one nuclearBomb1 mount on Darkreach slots: ${JSON.stringify(darkreach.hardpointSets)}`
        );

        const validLoadoutRes = await callJson(client, 'nome_validate_loadout', {
            aircraftType: darkreach.jsonKey,
            selected: nuclearSelected
        });
        assert.strictEqual(validLoadoutRes.valid, true, `Expected nuclear loadout to validate cleanly: ${JSON.stringify(validLoadoutRes.issues)}`);

        const badLoadoutRes = await callJson(client, 'nome_validate_loadout', {
            aircraftType: darkreach.jsonKey,
            selected: ['NON_EXISTENT_MOUNT_XYZ']
        });
        assert.strictEqual(badLoadoutRes.valid, false, 'Expected invalid weapon mount to fail validation');
        console.log('5. nome_validate_loadout verified (legal GPO-N nuclear loadout accepted, illegal mount rejected)');

        // Tacview .zip.acmi parser verification
        const sampleAcmi = [
            'FileType=text/acmi/tacview',
            'FileVersion=2.2',
            '0,ReferenceTime=2026-12-18T06:00:00Z,Title=Phase5 Test Sortie',
            '#0.0',
            '101,T=1.0|2.0|10500.0,Name=SFB-81 Darkreach,Type=Air+FixedWing,Coalition=Boscali',
            '202,T=1.1|2.1|115.0,Name=SPAAG1,Type=Ground+AntiAircraft,Coalition=Primeva',
            '#14.5',
            '101,T=1.05|2.05|10480.0',
            '-202'
        ].join('\n');
        const acmiZipPath = path.join(tmpRoot, 'test-recording.zip.acmi');
        fs.writeFileSync(acmiZipPath, buildMinimalZipBuffer('test.txt.acmi', sampleAcmi));
        const tacSummaryRes = await callJson(client, 'no_stop_tacview', { filePath: acmiZipPath });
        assert.strictEqual(tacSummaryRes.summary.durationSeconds, 14.5);
        assert.strictEqual(tacSummaryRes.summary.countsByCategory.Air, 1);
        assert.strictEqual(tacSummaryRes.summary.countsByCategory.Ground, 1);
        assert.strictEqual(tacSummaryRes.summary.destroyedCount, 1);
        console.log('6. Tacview .zip.acmi telemetry summary parser verified');

        console.log('\n=== PART B: LIVE SPATIAL DISCOVERY (AIRBASES, TERRAIN, PLACEMENT, ROADS & TACVIEW) ===');
        const liveBoot = await callJson(client, 'no_start_instance', {
            missionGroup: 'BuiltIn',
            missionName: 'Escalation',
            remotePort: 17785,
            recordTacview: false
        });
        assert.strictEqual(liveBoot.ping.isRunning, true);
        console.log(`7. Live headless instance running (${liveBoot.ping.missionName}, units=${liveBoot.ping.unitCount})`);

        let targetAirbase;
        let airbaseLayout;
        let clearDefensePositions;
        let roadPath;
        try {
            // Re-export live Encyclopedia so schemas/encyclopedia.json reflects latest plugin v0.2.0 format
            const expRes = await callJson(client, 'no_export_encyclopedia');
            assert.strictEqual(expRes.ok, true);

            // Maps discovery
            const mapsRes = await callJson(client, 'no_list_maps');
            assert(mapsRes.count >= 2, `Expected >= 2 maps in MapLoader, got ${mapsRes.count}`);
            assert(mapsRes.loadedMap.roadCount > 0, 'Expected loadedMap.roadCount > 0');
            console.log(`8. no_list_maps verified: ${mapsRes.count} maps, seaLevelY=${mapsRes.loadedMap.seaLevelY}, roads=${mapsRes.loadedMap.roadCount}`);

            // Live airbases discovery
            const liveAbRes = await callJson(client, 'no_list_airbases');
            assert(liveAbRes.count >= 3, `Expected >= 3 live airbases, got ${liveAbRes.count}`);
            targetAirbase = liveAbRes.airbases.find((a) => !a.attachedAirbase && a.runwayCount > 0) || liveAbRes.airbases[0];
            console.log(`9. no_list_airbases verified: ${liveAbRes.count} live airbases (selected "${targetAirbase.uniqueName}" / "${targetAirbase.displayName}")`);

            // Live airbase exclusion layout
            airbaseLayout = await callJson(client, 'no_get_airbase_layout', { airbase: targetAirbase.uniqueName });
            assert(Array.isArray(airbaseLayout.runways) && airbaseLayout.runways.length > 0, 'Expected at least 1 runway on target airbase');
            console.log(`10. no_get_airbase_layout verified: ${airbaseLayout.runways.length} runway(s), ${airbaseLayout.taxiways.length} taxiway(s), ${airbaseLayout.buildings.length} building(s)`);

            // Live units category + spatial + offset pagination check (verifies <MAP_UNIT> real coordinates!)
            const bldPage1 = await callJson(client, 'no_list_live_units', {
                category: 'buildings',
                near: { x: targetAirbase.position.x, z: targetAirbase.position.z },
                radius: 2500,
                limit: 3,
                offset: 0
            });
            const bldPage2 = await callJson(client, 'no_list_live_units', {
                category: 'buildings',
                near: { x: targetAirbase.position.x, z: targetAirbase.position.z },
                radius: 2500,
                limit: 3,
                offset: 3
            });
            assert(bldPage1.totalMatched >= 1, 'Expected live buildings near airbase');
            assert(bldPage1.units.every((u) => u.category === 'buildings'), 'Expected category=buildings filter to hold');
            if (bldPage1.totalMatched > 3) {
                assert.notStrictEqual(bldPage1.units[0].uniqueName, bldPage2.units[0]?.uniqueName, 'Expected offset=3 to return distinct page');
            }
            console.log(`11. no_list_live_units category+near+offset verified: ${bldPage1.totalMatched} live buildings within 2.5km of ${targetAirbase.uniqueName}`);

            // Sample terrain & check placement right on runway midpoint (must reject!)
            const rw = airbaseLayout.runways[0];
            const rwMid = {
                x: (rw.start.x + rw.end.x) * 0.5,
                z: (rw.start.z + rw.end.z) * 0.5
            };
            const sampleRes = await callJson(client, 'no_sample_terrain', { points: [rwMid] });
            assert.strictEqual(sampleRes.samples[0].onRunway, true, `Expected runway midpoint to report onRunway=true: ${JSON.stringify(sampleRes.samples[0])}`);

            const runwayCheck = await callJson(client, 'no_check_placement', {
                typeJsonKey: 'LightTruck1_AA',
                points: [rwMid]
            });
            assert.strictEqual(runwayCheck.results[0].valid, false, 'Placement on active runway must be rejected');
            assert.strictEqual(runwayCheck.results[0].onRunwayOrApron, true);
            console.log('12. no_sample_terrain & no_check_placement verified (runway midpoint accurately flagged and rejected)');

            // Find 4 verified collision-free ground defense positions around the airbase
            const clearRes = await callJson(client, 'no_find_clear_ground', {
                airbase: targetAirbase.uniqueName,
                minRadius: 250,
                maxRadius: 1400,
                count: 4,
                minSpacing: 60,
                maxSlopeDeg: 15,
                avoidRunways: true,
                avoidRoads: true,
                typeJsonKey: 'LightTruck1_AA'
            });
            assert.strictEqual(clearRes.found, 4, `Expected 4 clear ground positions, got ${clearRes.found}`);
            clearDefensePositions = clearRes.positions;
            console.log(`13. no_find_clear_ground verified: found 4 collision-free ground defense slots (${clearRes.candidatesTested} candidates tested)`);

            // Query roads near airbase and run RoadPathfinder for a 4-vehicle convoy!
            const roadsRes = await callJson(client, 'no_list_roads', {
                x: targetAirbase.position.x,
                z: targetAirbase.position.z,
                radius: 8000,
                limit: 30
            });
            assert(roadsRes.returned >= 2, `Expected roads within 8km of airbase, got ${roadsRes.returned}`);

            const nearRoadSnap = await callJson(client, 'no_find_nearest_road', {
                x: targetAirbase.position.x + 300,
                z: targetAirbase.position.z + 300
            });
            assert.strictEqual(nearRoadSnap.found, true, 'Expected no_find_nearest_road to find a road');

            // Pick a road pair that produces a clean connected path >= 300m
            for (let i = 0; i < Math.min(roadsRes.roads.length, 10) && !roadPath; i++) {
                const rStart = roadsRes.roads[i].start;
                for (let j = roadsRes.roads.length - 1; j > i; j--) {
                    const rEnd = roadsRes.roads[j].end;
                    const distXZ = Math.hypot(rEnd.x - rStart.x, rEnd.z - rStart.z);
                    if (distXZ < 400) continue;
                    const cand = await callJson(client, 'no_find_road_path', {
                        startX: rStart.x,
                        startZ: rStart.z,
                        endX: rEnd.x,
                        endZ: rEnd.z,
                        convoyCount: 4,
                        spacing: 30,
                        waypointSpacing: 250
                    });
                    if (cand.ok && cand.totalLength >= 300 && cand.convoySlots?.length === 4) {
                        roadPath = cand;
                        break;
                    }
                }
            }
            // Fallback along single longest road if needed
            if (!roadPath) {
                const longest = [...roadsRes.roads].sort((a, b) => b.length - a.length)[0];
                roadPath = await callJson(client, 'no_find_road_path', {
                    startX: longest.start.x,
                    startZ: longest.start.z,
                    endX: longest.end.x,
                    endZ: longest.end.z,
                    convoyCount: 4,
                    spacing: 25,
                    waypointSpacing: 150
                });
            }
            assert.strictEqual(roadPath.ok, true, `Expected RoadPathfinder Success: ${JSON.stringify(roadPath)}`);
            assert.strictEqual(roadPath.convoySlots.length, 4);
            assert(roadPath.waypoints.length >= 1);
            console.log(`14. no_find_road_path verified: pathLength=${roadPath.totalLength}m, ${roadPath.convoySlots.length} convoy slots, ${roadPath.waypoints.length} waypoints`);

            // Live Tacview start/stop smoke check
            const tvStart = await callJson(client, 'no_start_tacview');
            assert.strictEqual(tvStart.startOk, true);
            await new Promise((r) => setTimeout(r, 1200));
            const tvStop = await callJson(client, 'no_stop_tacview', { parseSummary: true });
            console.log('15. Live no_start_tacview / no_stop_tacview verified:', { filePath: tvStop.filePath });
        } finally {
            await callJson(client, 'no_stop_instance');
        }

        console.log('\n=== PART C: AUTHOR COMPLETE MULTI-FACTION V6 SCENARIO & VERIFY IN HEADLESS GAME ===');
        const missionName = 'Phase5_NuclearStrike_E2E';
        const missionPath = path.join(tmpRoot, missionName, `${missionName}.json`);

        await callJson(client, 'nome_create_mission', {
            name: missionName,
            mapKey: { Type: 'GameWorldPrefab', Path: 'Heartland' },
            factions: ['Boscali', 'Primeva']
        });

        // Root settings, weather, and faction economy/nuclear reserves
        await callJson(client, 'nome_update_settings', {
            settings: {
                description: 'Phase 5 E2E Verification: 4-ship Darkreach GPO-N strike against defended airbase + road convoy.',
                playerMode: 'SingleAndMultiplayer',
                allowRespawn: true,
                nuclearEscalationThreshold: 0,
                strategicEscalationThreshold: 0
            }
        });
        await callJson(client, 'nome_update_environment', {
            environment: {
                timeOfDay: 15.25,
                weatherIntensity: 0.2,
                cloudAltitude: 3400,
                windSpeed: 5.5,
                windHeading: 215
            }
        });
        await callJson(client, 'nome_update_faction', {
            factionName: 'Boscali',
            settings: {
                startingBalance: 500,
                regularIncome: 25,
                AIAircraftLimit: 16,
                startingWarheads: 12,
                reserveWarheads: 24,
                reserveAirframes: 20
            }
        });
        await callJson(client, 'nome_update_faction', {
            factionName: 'Primeva',
            settings: {
                startingBalance: 500,
                regularIncome: 25,
                AIAircraftLimit: 16,
                startingWarheads: 8,
                reserveWarheads: 16,
                reserveVehicles: 40
            }
        });

        // Override target airbase to Primeva
        await callJson(client, 'nome_upsert_airbase', {
            airbase: {
                UniqueName: targetAirbase.uniqueName,
                DisplayName: targetAirbase.displayName,
                IsOverride: true,
                faction: 'Primeva',
                Disabled: false,
                Capturable: true,
                CaptureDefense: 15,
                CaptureRange: targetAirbase.radius || 1500,
                Center: targetAirbase.position,
                SelectionPosition: targetAirbase.position
            }
        });

        // Batch upsert 4 collision-free ground defenses around the airbase
        const defenseItems = clearDefensePositions.map((pos, idx) => ({
            category: 'vehicles',
            entity: {
                UniqueName: `PALA_AirDef_${idx + 1}`,
                type: 'LightTruck1_AA',
                faction: 'Primeva',
                globalPosition: { x: pos.x, y: pos.y, z: pos.z },
                yawDeg: pos.bearingDeg,
                holdPosition: true,
                skill: 0.8,
                waypoints: []
            }
        }));
        const defBatchRes = await callJson(client, 'nome_upsert_entities', { items: defenseItems });
        assert.strictEqual(defBatchRes.created, 4);

        // Clone 1 defense unit with offset & yaw rotation to test nome_clone_entities, and place a small composite prefab
        const cloneRes = await callJson(client, 'nome_clone_entities', {
            sourceNames: ['PALA_AirDef_1'],
            offset: { x: 35, y: 0, z: 35 },
            rotateYawDeg: 90,
            nameSuffix: '_HQGuard'
        });
        assert.strictEqual(cloneRes.clonedCount, 1);

        const encScenery = await callJson(client, 'no_search_encyclopedia', { category: 'scenery', limit: 2 });
        if (encScenery.items.length > 0) {
            const prefabPath = path.join(tmpRoot, 'TestOutpostPrefab.json');
            fs.writeFileSync(prefabPath, JSON.stringify({
                name: 'TestOutpostPrefab',
                objects: [
                    { UniqueName: 'Prop_A', type: encScenery.items[0].jsonKey, globalPosition: { x: 0, y: 0, z: 0 } },
                    { UniqueName: 'Prop_B', type: encScenery.items[0].jsonKey, globalPosition: { x: 12, y: 0, z: 0 } }
                ]
            }, null, 2));
            const prefRes = await callJson(client, 'nome_place_prefab', {
                prefabPath,
                position: {
                    x: clearDefensePositions[0].x + 20,
                    y: clearDefensePositions[0].y,
                    z: clearDefensePositions[0].z - 20
                },
                rotateYawDeg: 45,
                groupPrefix: 'Outpost1'
            });
            assert.strictEqual(prefRes.placedCount, 2);
        }

        // Batch upsert 4-ship Darkreach nuclear strike flight at >10,000m altitude & max speed!
        const strikeStartX = targetAirbase.position.x - 12000;
        const strikeStartZ = targetAirbase.position.z - 12000;
        const strikeHeadingDeg = (Math.atan2(targetAirbase.position.x - strikeStartX, targetAirbase.position.z - strikeStartZ) * 180 / Math.PI + 360) % 360;
        const maxSpeed = darkreach.flightEnvelope.maxSpeed;

        const bomberNames = ['BDF_Darkreach_1', 'BDF_Darkreach_2', 'BDF_Darkreach_3', 'BDF_Darkreach_4'];
        const bomberOffsets = [
            { x: 0, z: 0 },
            { x: -120, z: -120 },
            { x: 120, z: -120 },
            { x: 0, z: -240 }
        ];
        await callJson(client, 'nome_upsert_entities', {
            items: bomberNames.map((bName, i) => ({
                category: 'aircraft',
                entity: {
                    UniqueName: bName,
                    type: darkreach.jsonKey,
                    faction: 'Boscali',
                    globalPosition: {
                        x: strikeStartX + bomberOffsets[i].x,
                        y: 10800,
                        z: strikeStartZ + bomberOffsets[i].z
                    },
                    yawDeg: strikeHeadingDeg,
                    startingSpeed: maxSpeed,
                    fuel: 0.9,
                    skill: 0.9,
                    bravery: 0.9,
                    playerControlled: false
                }
            }))
        });

        for (const bName of bomberNames) {
            const loRes = await callJson(client, 'nome_set_aircraft_loadout', {
                uniqueName: bName,
                selected: nuclearSelected,
                fuel: 0.9,
                startingSpeed: maxSpeed
            });
            assert.strictEqual(loRes.warnings.length, 0, `Unexpected flight/loadout warnings: ${JSON.stringify(loRes.warnings)}`);
        }

        const groupRes = await callJson(client, 'nome_upsert_unit_group', {
            unitGroup: {
                UniqueName: 'BomberFlight_Alpha',
                DisplayName: 'Alpha Strategic Nuclear Flight',
                leaderUniqueName: bomberNames[0],
                formation: { shape: 'Box', spacing: 160 }
            },
            memberUniqueNames: bomberNames
        });
        assert.strictEqual(groupRes.members.length, 4);

        // Batch upsert 4-vehicle road-snapped convoy with RoadPathfinder VehicleWaypoints!
        const convoyNames = [];
        await callJson(client, 'nome_upsert_entities', {
            items: roadPath.convoySlots.map((slot, idx) => {
                const uName = `PALA_Convoy_${idx + 1}`;
                convoyNames.push(uName);
                return {
                    category: 'vehicles',
                    entity: {
                        UniqueName: uName,
                        type: 'LightTruck1_AA',
                        faction: 'Primeva',
                        globalPosition: slot.position,
                        rotation: slot.rotation,
                        holdPosition: false,
                        skill: 0.75,
                        waypoints: idx === 0 ? roadPath.waypoints : roadPath.waypoints
                    }
                };
            })
        });
        await callJson(client, 'nome_upsert_unit_group', {
            unitGroup: {
                UniqueName: 'Convoy_Bravo',
                DisplayName: 'Bravo Road Supply Convoy',
                leaderUniqueName: convoyNames[0],
                formation: { shape: 'Column', spacing: 30 }
            },
            memberUniqueNames: convoyNames
        });

        // Verify cascading rename on a unitGroup updates member groupUniqueName automatically
        const renameRes = await callJson(client, 'nome_rename_cascading', {
            kind: 'unitGroup',
            oldName: 'Convoy_Bravo',
            newName: 'Convoy_Bravo_Main'
        });
        assert.strictEqual(renameRes.updatedReferencesCount, 4, 'Expected cascading unitGroup rename to update all 4 member units');

        // Objectives & Outcomes DAG (with EndGame outcome so semantic lint has 0 warnings!)
        await callJson(client, 'nome_upsert_outcome', {
            outcome: {
                Type: 'ShowMessage',
                UniqueName: 'Out_VictoryMsg',
                Message: 'Primary Air Defense Eliminated!',
                PlaySound: false,
                ObjectiveFactionOnly: false
            }
        });
        await callJson(client, 'nome_upsert_outcome', {
            outcome: {
                Type: 'EndGame',
                UniqueName: 'Out_BoscaliVictory',
                endType: 'Victory',
                endDelay: 5
            }
        });
        await callJson(client, 'nome_upsert_objective', {
            objective: {
                Type: 'DestroyUnits',
                UniqueName: 'Obj_NeutralizeDefenseLead',
                Faction: 'Boscali',
                DisplayName: 'Destroy Airbase Lead AA Defense',
                Hidden: false,
                Outcomes: ['Out_VictoryMsg', 'Out_BoscaliVictory'],
                completeOrder: 'CompleteAll',
                targetUnits: ['PALA_AirDef_1']
            }
        });
        await callJson(client, 'nome_upsert_outcome', {
            outcome: {
                Type: 'StartObjective',
                UniqueName: 'Out_BeginStrike',
                objectivesToStart: ['Obj_NeutralizeDefenseLead']
            }
        });
        await callJson(client, 'nome_link_objective_outcome', {
            objectiveName: 'Mission Start',
            outcomeName: 'Out_BeginStrike'
        });

        // Validate mission (including semantic linting!)
        const valRes = await callJson(client, 'nome_validate_mission', { includeSemantic: true });
        console.log('16. Mission validation summary:', valRes.summary);
        assert.strictEqual(valRes.valid, true, `Validation errors: ${JSON.stringify(valRes.issues)}`);
        assert.strictEqual(valRes.summary.warnings, 0, `Expected 0 semantic warnings, got: ${JSON.stringify(valRes.issues)}`);

        // Render 2D tactical map SVG
        const svgPath = path.join(tmpRoot, 'tactical-overview.svg');
        const mapSvgRes = await callJson(client, 'nome_render_tactical_map', { outputPath: svgPath });
        assert(fs.existsSync(svgPath), 'Expected tactical map SVG file on disk');
        assert(mapSvgRes.svg.includes('<svg') && mapSvgRes.counts.renderedEntities >= 13);
        console.log(`17. nome_render_tactical_map verified (${mapSvgRes.counts.renderedEntities} units, ${mapSvgRes.counts.waypointRoutes} routes rendered to SVG)`);

        // Save mission and verify sibling meta.json & objective-graph.layout.json
        const saveRes = await callJson(client, 'nome_save_mission', {
            targetPath: missionPath,
            description: 'Phase 5 E2E scenario save'
        });
        assert.strictEqual(saveRes.saved, true);
        assert(fs.existsSync(saveRes.metaPath), 'Expected sibling meta.json');
        assert(fs.existsSync(saveRes.layoutPath), 'Expected sibling objective-graph.layout.json');
        const layoutJson = JSON.parse(fs.readFileSync(saveRes.layoutPath, 'utf8'));
        assert(layoutJson.nodes.some((n) => n.nodeId?.value === 'Objective_Mission Start'));
        assert(layoutJson.nodes.some((n) => n.nodeId?.value === 'Objective_Obj_NeutralizeDefenseLead'));
        console.log(`18. Saved V6 mission + meta.json + objective-graph.layout.json (${layoutJson.nodes.length} DAG nodes)`);

        // Boot headless Nuclear Option and run no_test_mission on the full multi-faction scenario!
        console.log('19. Running live headless no_test_mission on Phase5_NuclearStrike_E2E...');
        const testRes = await callJson(client, 'no_test_mission', {
            missionPath,
            remotePort: 17786,
            actions: [
                { type: 'wait_ms', ms: 2500 },
                { type: 'destroy_unit', uniqueName: 'PALA_AirDef_1' },
                { type: 'wait_ms', ms: 2000 }
            ]
        });

        console.log('20. Headless no_test_mission result:', {
            passed: testRes.passed,
            loadErrors: testRes.finalState?.loadErrors,
            unitCount: testRes.initialState?.unitCount,
            initialActiveObjectives: testRes.initialState?.activeObjectives,
            finalActiveObjectives: testRes.finalState?.activeObjectives,
            finalAllObjectives: testRes.finalState?.allObjectives,
            events: testRes.events?.events
        });
        assert.strictEqual(testRes.passed, true, `Expected 0 LoadErrors, got: ${JSON.stringify(testRes.finalState?.loadErrors)}`);
        const evs = testRes.events?.events || [];
        assert(
            evs.some((e) => e.type === 'objective_completed' && e.name === 'Obj_NeutralizeDefenseLead'),
            `Expected objective_completed for Obj_NeutralizeDefenseLead in events: ${JSON.stringify(evs)}`
        );

        // Part D: Verify no_upgrade_mission on a real legacy (<V6) mission if present on disk
        const allMissions = await callJson(client, 'nome_list_missions', { limit: 100 });
        const legacyMission = (allMissions.missions || []).find((m) => m.jsonVersion !== null && m.jsonVersion < 6)
            || (allMissions.missions || []).find((m) => !m.isV6);
        if (legacyMission) {
            const upgradedOut = path.join(tmpRoot, 'UpgradedLegacy', 'UpgradedLegacy.json');
            const upgRes = await callJson(client, 'no_upgrade_mission', {
                inputPath: legacyMission.path,
                outputPath: upgradedOut,
                loadIntoBridge: true
            });
            assert.strictEqual(upgRes.upgraded, true);
            assert.strictEqual(upgRes.newJsonVersion, 6);
            assert.strictEqual(upgRes.loadedMissionSummary.isV6, true);
            console.log(`21. no_upgrade_mission verified: upgraded "${legacyMission.name}" (V${upgRes.previousJsonVersion ?? 'legacy'}) -> V6!`);
        }

        console.log('\nALL PHASE 5 ACCEPTANCE & END-TO-END TESTS PASSED!');
    } finally {
        await client.close();
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
    }
}

main().catch((err) => {
    console.error('\nPHASE 5 TEST SUITE FAILED:', err);
    process.exit(1);
});
