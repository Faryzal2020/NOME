const assert = require('assert');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17792;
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
    console.log('=== Headless AirSupportRequestPlugin JAMMING Reliability Test ===');
    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: 'Inferno Standoff as BDF',
            missionGroup: 'User',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        console.log(`Mission running: ${ping.missionName} (units=${ping.unitCount})`);

        const st0 = await cmd('airsupport-status');
        assert(st0.ok === true, 'airsupport-status should return ok=true');
        console.log('Factions:');
        for (const f of st0.factions) {
            console.log(`  ${f.name}=$${f.funds}M bases=${f.airbases.length} (canMedusa=${f.airbases.some(b => b.canMedusa)}, canAlkyon=${f.airbases.some(b => b.canAlkyon)})`);
        }

        // Test Boscali (has EW-25 Medusa + Alkyon AB-4) AND reject Cricket
        const boscali = st0.factions.find((f) => f.name === 'Boscali') || st0.factions[0];
        const primeva = st0.factions.find((f) => f.name === 'Primeva');
        const enemyBaseName = primeva?.airbases?.[0]?.name || 'Badlands Airbase';
        console.log(`Testing Boscali EW/JamEw (targeting EnemyAirbase='${enemyBaseName}' and Auto)`);

        // 1. Boscali EW -> JamEw -> Auto (Medusa)
        const rMedusa = await cmd('airsupport-request', [boscali.name, 'EW', 'JamEw', 'Auto', '1', 'ScrambleOnly', 'Jammer']);
        console.log('1) Boscali EW/JamEw/Jammer result:', rMedusa);
        assert(rMedusa.ok === true, `Boscali EW/JamEw/Jammer failed: ${JSON.stringify(rMedusa)}`);
        assert(/Medusa|Alkyon/i.test(rMedusa.message), `Expected Medusa or Alkyon, got: ${rMedusa.message}`);

        // 2. Boscali Specific(FastBomber1) -> JamEw -> EnemyAirbase (Alkyon AB-4)
        const rAlkyon = await cmd('airsupport-request', [boscali.name, 'Specific', 'JamEw', 'Auto', '1', 'ScrambleOnly', 'FastBomber1', 'Jammer']);
        console.log('2) Boscali Specific(FastBomber1)/JamEw/Jammer result:', rAlkyon);
        assert(rAlkyon.ok === true, `Alkyon JamEw failed: ${JSON.stringify(rAlkyon)}`);

        // 3. Specific(COIN) -> JamEw MUST BE REJECTED (Cricket only has ECMPod1, not JammingPod1)
        const rCricket = await cmd('airsupport-request', [boscali.name, 'Specific', 'JamEw', 'Auto', '1', 'ScrambleOnly', 'COIN']);
        console.log('3) Specific(COIN)/JamEw (expect reject) result:', rCricket);
        assert(rCricket.ok === false, `Expected Cricket JamEw to be rejected, got: ${JSON.stringify(rCricket)}`);

        // 4. Accelerate time (3x so runway taxiing doesn't collide) and monitor flight -> UseJammer -> live Unit.Jam ticks!
        await cmd('nome-set-timescale', ['3']);

        let medusaJammed = false;
        let alkyonJammed = false;
        let medusaEnteredUseJammer = false;
        let alkyonEnteredUseJammer = false;
        let checkedLoadouts = false;
        let spedUp = false;

        for (let step = 1; step <= 50; step++) {
            await sleep(2500);
            const st = await cmd('airsupport-status');
            const fac = st.factions.find((f) => f.name === boscali.name);
            const dets = fac.ticketDetails || [];
            const dMed = dets.find((d) => d.ticketId === rMedusa.ticketId);
            const dAlk = dets.find((d) => d.ticketId === rAlkyon.ticketId);

            const fmt = (d) => {
                if (!d) return 'none';
                const a = (d.assigned || [])[0];
                if (!a) return `dead/pending(jamTicks=${d.jamTicksDelivered})`;
                return `${a.key}(alt=${a.alt}m st=${a.pilotState} atk=${a.attackMode} tgt=${a.currentTarget || '-'} dist=${a.targetDist}m pods=${a.jamPodsActive}/${a.jamPodsTotal} jam=${d.jamTicksDelivered}/${d.totalJamAmount} last=${d.lastJammedTarget || '-'})`;
            };

            if (!checkedLoadouts && dMed?.assigned?.length > 0 && dAlk?.assigned?.length > 0) {
                checkedLoadouts = true;
                const medAc = dMed.assigned[0];
                const alkAc = dAlk.assigned[0];
                console.log(`  LOADOUT Medusa: ${medAc.key} pods=${medAc.jamPodsTotal} weps=${JSON.stringify(medAc.weapons)}`);
                console.log(`  LOADOUT Alkyon: ${alkAc.key} pods=${alkAc.jamPodsTotal} weps=${JSON.stringify(alkAc.weapons)}`);
                assert.strictEqual(medAc.key, 'EW1', `Expected Boscali EW/JamEw to spawn EW1 (Medusa), got ${medAc.key}`);
                assert.strictEqual(medAc.jamPodsTotal, 4, `Expected 4 JammingPods on EW-25 Medusa, got ${medAc.jamPodsTotal}`);
                assert.strictEqual(alkAc.key, 'FastBomber1', `Expected FastBomber1, got ${alkAc.key}`);
                assert(alkAc.jamPodsTotal >= 2, `Expected >=2 JammingPods on Alkyon AB-4, got ${alkAc.jamPodsTotal}`);
            }

            // Keep timescale <= 4x so flight/evasion physics remain stable
            if (!spedUp && dMed?.assigned?.[0]?.alt > 50 && dAlk?.assigned?.[0]?.alt > 50) {
                spedUp = true;
                await cmd('nome-set-timescale', ['4']);
                console.log('  Both EW aircraft airborne — accelerating timescale to 4x');
            }

            console.log(`  [step ${step}] Med: ${fmt(dMed)} | Alk: ${fmt(dAlk)}`);

            if (dMed) {
                const a = (dMed.assigned || [])[0];
                if (a && /Jammer/i.test(a.attackMode)) medusaEnteredUseJammer = true;
                if (dMed.jamTicksDelivered > 0) medusaJammed = true;
            }
            if (dAlk) {
                const a = (dAlk.assigned || [])[0];
                if (a && /Jammer/i.test(a.attackMode)) alkyonEnteredUseJammer = true;
                if (dAlk.jamTicksDelivered > 0) alkyonJammed = true;
            }

            const enoughSamples = (dMed?.jamOpportunitySamples || 0) >= 20 && (dAlk?.jamOpportunitySamples || 0) >= 20;
            if (medusaJammed && alkyonJammed && enoughSamples) {
                break;
            }
        }

        const stEnd = await cmd('airsupport-status');
        const facEnd = stEnd.factions.find((f) => f.name === boscali.name);
        const detEnd = facEnd.ticketDetails || [];
        const dMedEnd = detEnd.find((d) => d.ticketId === rMedusa.ticketId);
        const dAlkEnd = detEnd.find((d) => d.ticketId === rAlkyon.ticketId);

        console.log(`Summary: medusaUseJammer=${medusaEnteredUseJammer} medusaJammed=${medusaJammed} up=${dMedEnd?.jamUptimePct}% | alkyonUseJammer=${alkyonEnteredUseJammer} alkyonJammed=${alkyonJammed} up=${dAlkEnd?.jamUptimePct}%`);
        console.log('  Medusa idleReasons:', JSON.stringify(dMedEnd?.jamIdleReasons || {}), 'targets:', JSON.stringify(dMedEnd?.jammedTargetCounts || {}));
        console.log('  Alkyon idleReasons:', JSON.stringify(dAlkEnd?.jamIdleReasons || {}), 'targets:', JSON.stringify(dAlkEnd?.jammedTargetCounts || {}));
        assert(checkedLoadouts, 'Expected both Medusa and Alkyon to spawn with verified JammingPod loadouts');
        assert(medusaJammed, 'Expected EW-25 Medusa to deliver live Unit.Jam ticks to enemy radars!');
        assert(alkyonJammed, 'Expected Alkyon AB-4 to deliver live Unit.Jam ticks to enemy radars!');
        if (dMedEnd && dMedEnd.jamOpportunitySamples >= 10) {
            assert(dMedEnd.jamUptimePct >= 85, `Expected Medusa jamming uptime >=85%, got ${dMedEnd.jamUptimePct}% (idle=${JSON.stringify(dMedEnd.jamIdleReasons)})`);
        }
        if (dAlkEnd && dAlkEnd.jamOpportunitySamples >= 10) {
            assert(dAlkEnd.jamUptimePct >= 85, `Expected Alkyon jamming uptime >=85%, got ${dAlkEnd.jamUptimePct}% (idle=${JSON.stringify(dAlkEnd.jamIdleReasons)})`);
        }

        console.log('\nPASS: Both EW-25 Medusa (4x JammingPod) and Alkyon AB-4 (2x JammingPod) verified jamming live enemy radars with high uptime!');
    } finally {
        await ctrl.stop();
    }
}

run().catch((err) => {
    console.error('FAIL:', err);
    process.exit(1);
});
