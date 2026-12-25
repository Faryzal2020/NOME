const assert = require('assert');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17791;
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

async function runTests() {
    console.log('====================================================================');
    console.log('WING GROUP PLUGIN — AUTOMATED HEADLESS VERIFICATION');
    console.log('====================================================================');

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: 'Escalation',
            missionGroup: 'BuiltIn',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        console.log(`Mission running: ${ping.missionName} (units=${ping.unitCount})`);

        // 1. Verify WingGroupPlugin loaded and wing-status works
        const st0 = await cmd('wing-status');
        assert(st0.ok === true, 'wing-status must return ok=true');
        console.log(`WingGroupPlugin v${st0.pluginVersion} loaded cleanly.`);

        // 2. Find live fixed-wing AI aircraft on the same faction to form a Wing Group
        await cmd('nome-set-timescale', ['5']);
        let candidates = [];
        for (let attempt = 0; attempt < 15; attempt++) {
            const unitsRes = await cmd('nome-list-units', [JSON.stringify({ category: 'aircraft', faction: '*', includeDisabled: false, limit: 100 })]);
            const byFaction = {};
            for (const u of (unitsRes.units || [])) {
                if (!u.uniqueName || u.disabled) continue;
                // Prefer fixed-wing aircraft over helicopters for Phase 1 AIPilotCombatModes test
                if (u.type && (u.type.includes('Helo') || u.type.includes('Quad'))) continue;
                const fac = u.faction || 'unknown';
                if (!byFaction[fac]) byFaction[fac] = [];
                byFaction[fac].push(u);
            }
            for (const [fac, list] of Object.entries(byFaction)) {
                if (list.length >= 2) {
                    candidates = list.slice(0, 4);
                    console.log(`Selected ${candidates.length} live fixed-wing aircraft on faction '${fac}': ${candidates.map(c => `${c.uniqueName}(${c.type})`).join(', ')}`);
                    break;
                }
            }
            if (candidates.length >= 2) break;
            await sleep(1500);
        }

        assert(candidates.length >= 2, 'Expected at least 2 live AI aircraft on the same faction in Escalation');
        const namesCsv = candidates.map(c => c.uniqueName).join(',');

        // 3. Create runtime Wing Group
        const createRes = await cmd('wing-create', ['TestWing1', namesCsv, 'FingerFour', '180', '15000', '5000']);
        assert(createRes.ok === true, 'wing-create should succeed');
        console.log('Created runtime Wing Group TestWing1.');

        // 4. Observe formation flight, leader-driven targeting, and zero exceptions over several ticks
        let sawWingmanMode = false;
        let sawHoldingFormation = false;
        let initialLeader = null;
        for (let i = 0; i < 12; i++) {
            await sleep(2500);
            const st = await cmd('wing-status');
            const p = await cmd('nome-ping');
            const grp = (st.wingGroups || []).find(g => g.id === 'TestWing1');
            assert(grp, 'TestWing1 must appear in wing-status');
            if (!initialLeader && grp.leader) initialLeader = grp.leader;

            const memberSummary = (grp.members || []).map(m =>
                `#${m.slotIndex} ${m.uniqueName}[mode=${m.wingMode}, hold=${m.holdingFormation}, err=${m.slotErrorMeters}m, alt=${m.radarAlt}m, state=${m.pilotState}, tgt=${m.currentTarget || '-'}, msl=${m.missileAmmo}]`
            ).join('\n    ');
            console.log(`[t=${p.missionTime.toFixed(1)}s] Leader=${grp.leader} (tgt=${grp.leaderTarget || '-'}, threats=${grp.vicinityThreatCount}):\n    ${memberSummary}`);

            for (const m of (grp.members || [])) {
                if (m.slotIndex > 0 && ['LeaderTarget', 'CoverThreat', 'CloseSelfDefense', 'EscortHold', 'LeaderRtb'].includes(m.wingMode)) {
                    sawWingmanMode = true;
                }
                if (m.slotIndex > 0 && m.holdingFormation) {
                    sawHoldingFormation = true;
                }
            }
            if (sawWingmanMode && sawHoldingFormation && i >= 6) break;
        }
        assert(sawWingmanMode, 'Expected wingman to enter a managed WingMemberAssignmentMode');
        console.log(`Observed wingman holding formation airborne: ${sawHoldingFormation}`);

        // 5. Verify Leader Succession by destroying current leader
        if (initialLeader) {
            const stBefore = await cmd('wing-status');
            const grpBefore = (stBefore.wingGroups || []).find(g => g.id === 'TestWing1');
            if (grpBefore && grpBefore.members && grpBefore.members.length >= 2) {
                const curLeader = grpBefore.leader;
                console.log(`\nTesting leader succession: destroying leader '${curLeader}'...`);
                await cmd('nome-destroy-unit', [curLeader]);
                await sleep(2000);
                const stAfter = await cmd('wing-status');
                const grpAfter = (stAfter.wingGroups || []).find(g => g.id === 'TestWing1');
                console.log(`New leader after destruction: ${grpAfter ? grpAfter.leader : '(none)'}`);
                assert(grpAfter && grpAfter.leader && grpAfter.leader !== curLeader,
                    `Expected a new leader to be promoted after '${curLeader}' was destroyed`);
            }
        }

        // 6. Verify wing-clear
        const clearRes = await cmd('wing-clear', ['TestWing1']);
        assert(clearRes.ok === true && clearRes.removed === 1, 'wing-clear should remove TestWing1');

        // 7. Verify zero Unity exceptions
        const logs = await cmd('nome-get-logs');
        console.log(`\nUnity lastException: ${logs.lastException ? logs.lastException.message : 'none'}`);
        assert(!logs.lastException, `Expected zero Unity exceptions, got: ${logs.lastException?.message}`);

        console.log('\nALL WING GROUP HEADLESS TESTS PASSED!');
    } finally {
        await ctrl.stop();
    }
}

runTests().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
