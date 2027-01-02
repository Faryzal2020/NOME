const assert = require('assert');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17791;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmd(name, args = [], timeoutMs = 12000) {
    const res = await sendRemoteCommand({ port: PORT, name, args, timeoutMs });
    if (!res.ok) {
        throw new Error(`Command "${name}" failed (${res.statusName}): ${res.rawBody}`);
    }
    return res.body;
}

async function waitForRunning(timeoutMs = 35000) {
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

async function run() {
    console.log('=== Headless AirSupportRequestPlugin E2E Verification ===');
    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: 'Defend Heartland',
            missionGroup: 'User',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        console.log(`Mission running: ${ping.missionName} (units=${ping.unitCount})`);

        // 1. Check initial airsupport-status
        const st0 = await cmd('airsupport-status');
        assert(st0.ok === true, 'airsupport-status should return ok=true');
        assert(Array.isArray(st0.factions) && st0.factions.length > 0, 'Expected at least one faction HQ');
        console.log('Factions:', st0.factions.map((f) => `${f.name}=$${f.funds}M (bases=${f.airbaseCount}: ${JSON.stringify(f.airbases)})`).join('\n  '));

        // Pick a faction that has at least one airbase able to spawn CAP + positive funds
        const chosen = st0.factions.find((f) => f.funds > 50 && (f.airbases || []).some((b) => b.canCap))
            || st0.factions.slice().sort((a, b) => b.funds - a.funds)[0];
        const factionName = chosen.name;
        const fundsBefore = chosen.funds;
        console.log(`Testing with faction "${factionName}" (starting funds=$${fundsBefore}M)`);

        // 2. Request CAP CapArea with explicit RadarAAM preference (ScrambleOnly to guarantee factionFunds deduction + hangar spawn)
        const r1 = await cmd('airsupport-request', [factionName, 'CAP', 'CapArea', 'Auto', '1', 'ScrambleOnly', 'RadarAAM']);
        console.log('CAP Scramble (RadarAAM) result:', r1);
        assert(r1.ok === true, `CAP scramble failed: ${JSON.stringify(r1)}`);
        assert(r1.ticketId >= 1, 'Expected valid ticketId');
        assert(r1.factionFundsAfter < fundsBefore, `Expected factionFunds to decrease (${fundsBefore} -> ${r1.factionFundsAfter})`);

        // 3. Request SEAD Auto (Auto sourcing: divert or scramble)
        const r2 = await cmd('airsupport-request', [factionName, 'SEAD', 'Sead', 'Auto', '1', 'Auto', 'AntiRadar']);
        console.log('SEAD Auto (AntiRadar) result:', r2);
        assert(r2.ok === true, `SEAD request failed: ${JSON.stringify(r2)}`);

        // 4. Request CAS Strike with Rockets preference
        const r3 = await cmd('airsupport-request', [factionName, 'CAS', 'Strike', 'Auto', '1', 'ScrambleOnly', 'Rockets']);
        console.log('CAS Scramble (Rockets) result:', r3);
        assert(r3.ok === true, `CAS request failed: ${JSON.stringify(r3)}`);

        // 4b. Request Bomber Strike with Bombs vs GlideBombs if a bomber hangar & funds are available
        const hasBomberBase = (chosen.airbases || []).some((b) => b.canBomber);
        let rBomb1 = null;
        let rBomb2 = null;
        if (hasBomberBase && r3.factionFundsAfter > 500) {
            rBomb1 = await cmd('airsupport-request', [factionName, 'Bomber', 'Strike', 'Auto', '1', 'Auto', 'Bombs']);
            console.log('Bomber Strike (Bombs) result:', rBomb1);
            assert(rBomb1.ok === true, `Bomber Bombs request failed: ${JSON.stringify(rBomb1)}`);

            rBomb2 = await cmd('airsupport-request', [factionName, 'Bomber', 'Strike', 'Auto', '1', 'ScrambleOnly', 'GlideBombs']);
            console.log('Bomber Strike (GlideBombs) result:', rBomb2);
            assert(rBomb2.ok === true, `Bomber GlideBombs request failed: ${JSON.stringify(rBomb2)}`);
        }

        // 5. Request Logistics (expect success if airbase has helipad/large hangar, or clean refusal with 0 fund loss)
        const hasLogiPad = (chosen.airbases || []).some((b) => b.canLogi);
        const fundsBeforeLogi = (rBomb2 || r3).factionFundsAfter;
        const rLogi = await cmd('airsupport-request', [factionName, 'Logistics', 'LogisticsDeliver', 'Auto', '1', 'Auto', 'Troops']);
        console.log(`Logistics Troops result (hasLogiPad=${hasLogiPad}):`, rLogi);
        if (hasLogiPad) {
            assert(rLogi.ok === true, `Expected Logistics to succeed when helipad exists: ${JSON.stringify(rLogi)}`);
        } else {
            assert(rLogi.ok === false, 'Expected clean refusal when no helipad/large hangar exists');
            assert.strictEqual(rLogi.factionFundsAfter, fundsBeforeLogi, 'Expected 0 funds deducted on refused request');
        }

        // 6. Wait a few seconds at 2x speed so hangar spawns bind to tickets via Spawner.SpawnAircraft postfix
        await cmd('nome-set-timescale', ['2']);
        await sleep(6000);

        const st1 = await cmd('airsupport-status');
        const facAfter = st1.factions.find((f) => f.name === factionName);
        console.log(`After 6s: activeTickets=${facAfter.snapshot.ActiveFactionTickets}, funds=$${facAfter.funds}M`);
        for (const t of facAfter.snapshot.Tickets) {
            const det = (facAfter.ticketDetails || []).find((d) => d.ticketId === t.TicketId);
            console.log(`  Ticket #${t.TicketId} ${t.Callsign}: ${t.AircraftSummary} [${t.WeaponSummary || t.WeaponPref}] | state=${t.State} | alive=${t.AliveCount} pending=${t.PendingCount} | assigned=${JSON.stringify(det?.assigned || [])} | note=${t.StatusNote}`);
        }
        assert(facAfter.snapshot.Tickets.length >= 3, 'Expected all 3 combat tickets tracked');
        const boundTotal = facAfter.snapshot.Tickets.reduce((sum, t) => sum + t.AliveCount, 0);
        assert(boundTotal >= 2, `Expected at least 2 aircraft bound to tickets after launch (got ${boundTotal})`);

        // Verify weapon preferences actually equipped on spawned aircraft
        const detById = new Map((facAfter.ticketDetails || []).map((d) => [d.ticketId, d]));
        const capDet = detById.get(r1.ticketId);
        if (capDet && capDet.assigned && capDet.assigned.length > 0) {
            const wStr = capDet.assigned[0].weapons.join(',');
            assert(/Scythe|Scimitar|AAM/i.test(wStr), `Expected CAP RadarAAM to equip radar AAMs, got: ${wStr}`);
        }
        const casDet = detById.get(r3.ticketId);
        if (casDet && casDet.assigned && casDet.assigned.length > 0) {
            const wStr = casDet.assigned[0].weapons.join(',');
            assert(/Kingpin|Lynchpin|AGR|Rocket/i.test(wStr), `Expected CAS Rockets to equip rockets, got: ${wStr}`);
        }
        if (rBomb1) {
            const b1Det = detById.get(rBomb1.ticketId);
            if (b1Det && b1Det.assigned && b1Det.assigned.length > 0) {
                const ac = b1Det.assigned[0];
                assert(/Darkreach|FastBomber1/i.test(ac.key), `Expected Bomber ticket to assign a dedicated bomber (not Ifrit), got: ${ac.key} (${ac.name})`);
                const wStr = ac.weapons.join(',');
                assert(/PAB|GPO|Bomb/i.test(wStr) && !/ALM-C/i.test(wStr), `Expected Bomber(Bombs) to equip bombs without cruise missiles, got: ${wStr}`);
            }
        }
        if (rBomb2) {
            const b2Det = detById.get(rBomb2.ticketId);
            if (b2Det && b2Det.assigned && b2Det.assigned.length > 0) {
                const wStr = b2Det.assigned[0].weapons.join(',');
                assert(/LR|Glide|GPO|PAB/i.test(wStr) && !/ALM-C/i.test(wStr), `Expected Bomber(GlideBombs) to equip glide bombs, got: ${wStr}`);
            }
        }

        // 7. Cancel Ticket #1 and verify clean release
        const c1 = await cmd('airsupport-cancel', [String(r1.ticketId)]);
        console.log('Cancel result:', c1);
        assert(c1.ok === true, `Cancel failed: ${JSON.stringify(c1)}`);

        const st2 = await cmd('airsupport-status');
        const facAfterCancel = st2.factions.find((f) => f.name === factionName);
        const t1 = facAfterCancel.snapshot.Tickets.find((t) => t.TicketId === r1.ticketId);
        assert(t1 && t1.State === 6, `Expected Ticket #1 to be Cancelled (6), got ${t1?.State}`);

        console.log('\nPASS: All AirSupportRequestPlugin headless checks succeeded!');
    } finally {
        await ctrl.stop();
    }
}

run().catch((err) => {
    console.error('FAIL:', err);
    process.exit(1);
});
