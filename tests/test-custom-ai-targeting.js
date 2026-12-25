const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17789;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmd(name, args = [], timeoutMs = 10000) {
    const res = await sendRemoteCommand({ port: PORT, name, args, timeoutMs });
    if (!res.ok) {
        throw new Error(`Command "${name}" failed (${res.statusName}): ${res.rawBody}`);
    }
    return res.body;
}

async function waitForRunning(timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const ping = await cmd('nome-ping');
            if (ping && ping.isRunning) return ping;
        } catch {}
        await sleep(500);
    }
    throw new Error('Timed out waiting for mission to run');
}

async function testCase1_UserMercators4v8() {
    console.log('\n====================================================================');
    console.log('TEST CASE 1: Confrontation Co-op as PALA (4 Mercators -> 8 buildings)');
    console.log('====================================================================');

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: 'Confrontation Co-op as PALA',
            missionGroup: 'User',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        console.log(`Mission running: ${ping.missionName} (units=${ping.unitCount})`);

        const status0 = await cmd('ai-target-status');
        console.log(`Sidecar loaded: ${status0.loadedSidecarPath} (${status0.sidecarDirectiveCount} directives)`);
        assert(status0.sidecarDirectiveCount >= 1, 'Expected sidecar directive to load for Confrontation Co-op as PALA');

        const designated = [
            'hwy1depot2', 'hwy1depot1', 'hwy1factory_4', 'hwy1factory_5',
            'hwy1factory_3', 'hwy1factory_2', 'hwy1factory_1', 'hwy1factory'
        ];

        // Snapshot initial buildings across ALL factions so we know exact faction and alive state
        const bldgsBefore = await cmd('nome-list-units', [JSON.stringify({ category: 'buildings', faction: '*', includeDisabled: false, limit: 500 })]);
        const designatedPos = {};
        let targetFaction = null;
        for (const u of (bldgsBefore.units || [])) {
            if (designated.includes(u.uniqueName)) {
                designatedPos[u.uniqueName] = u.position;
                targetFaction = u.faction;
            }
        }
        console.log(`Found ${Object.keys(designatedPos).length}/8 designated buildings alive at t=0 (faction=${targetFaction}).`);

        await cmd('nome-set-timescale', ['3']);

        // Poll until bombs impact (fall time from 8000m is ~40-50s mission time)
        let expendedAtMissionTime = null;
        const maxWallMs = 45000;
        const tStart = Date.now();
        while (Date.now() - tStart < maxWallMs) {
            await sleep(2500);
            const st = await cmd('ai-target-status');
            const p = await cmd('nome-ping');
            const tracked = st.trackedAircraft || [];

            const summary = tracked.map((a) =>
                `${a.uniqueName}[state=${a.pilotState}, alt=${a.radarAlt}m, spd=${a.speed}, tgt=${a.currentTarget || '-'}, wpn=${a.currentWeapon || '-'}, ammo=${a.totalAmmo}, tel=${a.telemetry?.status || '-'}]`
            ).join('\n    ');
            console.log(`[t=${p.missionTime.toFixed(1)}s] Tracked (${tracked.length}):\n    ${summary || '(none alive)'}`);

            const bldgsNow = await cmd('nome-list-units', [JSON.stringify({ category: 'buildings', faction: targetFaction || '*', includeDisabled: false, limit: 500 })]);
            const aliveSet = new Set((bldgsNow.units || []).map((u) => u.uniqueName));
            const destroyedDesignated = designated.filter((n) => !aliveSet.has(n));
            if (destroyedDesignated.length > 0) {
                console.log(`    -> Destroyed designated buildings (${destroyedDesignated.length}/8): ${destroyedDesignated.join(', ')}`);
            }

            if (expendedAtMissionTime === null && (tracked.length === 0 || tracked.every((a) => a.totalAmmo === 0))) {
                expendedAtMissionTime = p.missionTime;
                console.log(`    -> All Mercators expended ordnance (or disabled) at t=${expendedAtMissionTime.toFixed(1)}s. Waiting 55s mission time for 8000m bomb fall...`);
            }
            if (expendedAtMissionTime !== null && p.missionTime - expendedAtMissionTime >= 55) {
                break;
            }
        }

        const bldgsFinal = await cmd('nome-list-units', [JSON.stringify({ category: 'buildings', faction: targetFaction || '*', includeDisabled: false, limit: 500 })]);
        const aliveFinal = new Set((bldgsFinal.units || []).map((u) => u.uniqueName));
        const destroyedDesignated = designated.filter((n) => !aliveFinal.has(n));
        const destroyedOther = (bldgsBefore.units || [])
            .filter((u) => u.faction === targetFaction && !u.disabled && !designated.includes(u.uniqueName) && !aliveFinal.has(u.uniqueName))
            .map((u) => u.uniqueName);
        const events = await cmd('nome-get-events');
        const interestingEvents = (events.events || []).filter((e) =>
            (e.name && (e.name.startsWith('CargoJet1') || designated.includes(e.name)))
        );
        console.log(`  Key unit events (${interestingEvents.length}):`);
        for (const ev of interestingEvents.slice(0, 20)) {
            console.log(`    [t=${ev.missionTime.toFixed(1)}s] ${ev.type}: ${ev.name} (${ev.detail})`);
        }

        const logs = await cmd('nome-get-logs');
        console.log(`\nRESULT Case 1:`);
        console.log(`  Designated buildings destroyed: ${destroyedDesignated.length}/8 -> [${destroyedDesignated.join(', ')}]`);
        console.log(`  Non-designated buildings destroyed: ${destroyedOther.length} -> [${destroyedOther.join(', ')}]`);
        console.log(`  Unity lastException: ${logs.lastException ? logs.lastException.message : 'none'}`);
        return { destroyedDesignated, destroyedOther, lastException: logs.lastException };
    } finally {
        await ctrl.stop();
    }
}

async function testCase2_EscalationAirbaseAndRuntimeClear() {
    console.log('\n====================================================================');
    console.log('TEST CASE 2: Escalation (Runtime ai-target-set -> airbase + clear)');
    console.log('====================================================================');

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: 'Escalation',
            missionGroup: 'BuiltIn',
            enablePlugin: true
        });
        await waitForRunning();

        // Set runtime override on COIN_2 -> airbase:Sandrift Airbase, minAlt=2500, ignoreThreat=1
        const setRes = await cmd('ai-target-set', ['COIN_2', 'airbase:Sandrift Airbase', '2500', '1', '0']);
        assert(setRes.ok, 'ai-target-set should succeed');

        await cmd('nome-set-timescale', ['5']);
        let lockedSandrift = false;
        let maxAlt = 0;
        for (let i = 0; i < 6; i++) {
            await sleep(2000);
            const st = await cmd('ai-target-status');
            const coin = (st.trackedAircraft || []).find((a) => a.uniqueName === 'COIN_2');
            if (coin) {
                maxAlt = Math.max(maxAlt, coin.radarAlt || 0);
                console.log(`  COIN_2: state=${coin.pilotState}, alt=${coin.radarAlt}m, tgt=${coin.currentTarget}, wpn=${coin.currentWeapon}, tel=${coin.telemetry?.chosenTarget}`);
                if (coin.telemetry && coin.telemetry.chosenTarget === '<MAP_UNIT>++controlTower1_3') {
                    lockedSandrift = true;
                }
            }
        }
        assert(lockedSandrift, 'Expected COIN_2 to lock onto Sandrift Airbase tower (<MAP_UNIT>++controlTower1_3)');

        // Clear runtime directive and verify removal
        const clr = await cmd('ai-target-clear', ['COIN_2']);
        assert(clr.ok && clr.removed === 1, 'Expected ai-target-clear to remove 1 directive');
        console.log(`RESULT Case 2: PASS (locked Sandrift tower, peak alt=${maxAlt}m, runtime clear OK)`);
    } finally {
        await ctrl.stop();
    }
}

async function testCase3_FormationFlight4Mercators() {
    console.log('\n====================================================================');
    console.log('TEST CASE 3: 4 Mercators Vee Formation (spacing=180m, zero collisions)');
    console.log('====================================================================');

    const sidecarPath = path.join(
        os.homedir(), 'AppData', 'LocalLow', 'Shockfront', 'NuclearOption',
        'Missions', 'Confrontation Co-op as PALA', 'Confrontation Co-op as PALA.aitargets.json'
    );
    const originalSidecar = fs.readFileSync(sidecarPath, 'utf8');
    const parsed = JSON.parse(originalSidecar.replace(/^\uFEFF/, ''));
    parsed.directives[0].flyInFormation = true;
    parsed.directives[0].formationSpacing = 180;
    parsed.directives[0].formationShape = 'Vee';
    fs.writeFileSync(sidecarPath, JSON.stringify(parsed, null, 2), 'utf8');

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: 'Confrontation Co-op as PALA',
            missionGroup: 'User',
            enablePlugin: true
        });
        await waitForRunning();
        await cmd('nome-set-timescale', ['3']);

        let minPairDistOverall = Infinity;
        let maxPairDistOverall = 0;
        let allDroppedBombs = false;
        const tStart = Date.now();
        while (Date.now() - tStart < 28000) {
            await sleep(2000);
            const p = await cmd('nome-ping');
            const st = await cmd('ai-target-status');
            const acList = await cmd('nome-list-units', [JSON.stringify({ category: 'aircraft', pattern: 'CargoJet1', includeDisabled: false, limit: 20 })]);
            const units = acList.units || [];
            const tracked = st.trackedAircraft || [];

            let minD = Infinity;
            let maxD = 0;
            for (let i = 0; i < units.length; i++) {
                for (let j = i + 1; j < units.length; j++) {
                    const a = units[i].position;
                    const b = units[j].position;
                    const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
                    if (d < minD) minD = d;
                    if (d > maxD) maxD = d;
                }
            }
            if (units.length >= 2 && p.missionTime > 4.0) {
                minPairDistOverall = Math.min(minPairDistOverall, minD);
                maxPairDistOverall = Math.max(maxPairDistOverall, maxD);
            }

            const states = tracked.map((a) => `${a.uniqueName}(${a.pilotState},alt=${a.radarAlt},ammo=${a.totalAmmo})`).join(' | ');
            console.log(`[t=${p.missionTime.toFixed(1)}s] alive=${units.length}, pairDist=[${isFinite(minD) ? minD.toFixed(0) : '-'}..${maxD.toFixed(0)}]m :: ${states}`);

            if (tracked.length > 0 && tracked.every((a) => a.totalAmmo === 0)) {
                allDroppedBombs = true;
                break;
            }
            if (units.length === 0) break;
        }

        const logs = await cmd('nome-get-logs');
        assert(!logs.lastException, `Unexpected Unity exception: ${logs.lastException?.message}`);
        assert(minPairDistOverall > 50, `Expected safe formation separation > 50m (got ${minPairDistOverall.toFixed(1)}m)`);
        console.log(`RESULT Case 3: PASS (minPairDist=${minPairDistOverall.toFixed(1)}m, maxPairDist=${maxPairDistOverall.toFixed(1)}m, allDroppedBombs=${allDroppedBombs}, zero exceptions)`);
    } finally {
        await ctrl.stop();
        fs.writeFileSync(sidecarPath, originalSidecar, 'utf8');
    }
}

(async () => {
    try {
        await testCase1_UserMercators4v8();
        await testCase2_EscalationAirbaseAndRuntimeClear();
        await testCase3_FormationFlight4Mercators();
        console.log('\nAll test cases finished.');
    } catch (err) {
        console.error('\nTEST HARNESS ERROR:', err);
        process.exit(1);
    }
})();
