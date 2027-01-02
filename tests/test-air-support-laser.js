const assert = require('assert');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17793;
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
    console.log('=== Headless AirSupportRequestPlugin LASER SUPPORT E2E Verification ===');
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
        const boscali = st0.factions.find((f) => f.name === 'Boscali') || st0.factions[0];
        const allyBase = boscali.airbases.find((b) => b.canMercator && b.canMedusa) || boscali.airbases[0];
        console.log(`Testing Laser Support with faction "${boscali.name}" guarding "${allyBase.name}" (funds=$${boscali.funds}M)`);

        // 1. Request Specific(EW1) / LaserDefense (EW-25 Medusa with 120kW Laser + Radome)
        const rMed = await cmd('airsupport-request', [boscali.name, 'Specific', 'LaserDefense', 'Auto', '1', 'ScrambleOnly', 'EW1']);
        console.log('1) Specific(EW1)/LaserDefense (Medusa) result:', rMed);
        assert(rMed.ok === true, `Medusa LaserDefense failed: ${JSON.stringify(rMed)}`);

        // 2. Request Specific(CargoJet1) / LaserDefense (C-75 Mercator with 1.1MW Laser + 2x Capacitors + Radar)
        const rMerc = await cmd('airsupport-request', [boscali.name, 'Specific', 'LaserDefense', 'Auto', '1', 'ScrambleOnly', 'CargoJet1']);
        console.log('2) Specific(CargoJet1)/LaserDefense (Mercator) result:', rMerc);
        assert(rMerc.ok === true, `Mercator LaserDefense failed: ${JSON.stringify(rMerc)}`);

        // 3. Non-laser aircraft (Fighter1 Revoker) MUST be rejected for LaserDefense
        const rReject = await cmd('airsupport-request', [boscali.name, 'Specific', 'LaserDefense', 'Auto', '1', 'ScrambleOnly', 'Fighter1']);
        console.log('3) Specific(Fighter1)/LaserDefense (expect reject) result:', rReject);
        assert(rReject.ok === false, `Expected Fighter1 LaserDefense to be rejected, got: ${JSON.stringify(rReject)}`);

        await cmd('nome-set-timescale', ['3']);

        let checkedLoadouts = false;
        let medMaxAlt = 0;
        let mercMaxAlt = 0;
        let mercEnteredCombatOrbit = false;
        let totalLaserLocks = 0;
        let spedUp = false;

        for (let step = 1; step <= 60; step++) {
            await sleep(2500);
            const st = await cmd('airsupport-status');
            const fac = st.factions.find((f) => f.name === boscali.name);
            const dets = fac.ticketDetails || [];
            const dMed = dets.find((d) => d.ticketId === rMed.ticketId);
            const dMerc = dets.find((d) => d.ticketId === rMerc.ticketId);

            if (!checkedLoadouts && dMed?.assigned?.length > 0 && dMerc?.assigned?.length > 0) {
                checkedLoadouts = true;
                const medAc = dMed.assigned[0];
                const mercAc = dMerc.assigned[0];
                console.log(`  LOADOUT Medusa:   ${medAc.key} lasers=${medAc.laserTotal} pwr=${medAc.powerCharge} weps=${JSON.stringify(medAc.weapons)}`);
                console.log(`  LOADOUT Mercator: ${mercAc.key} lasers=${mercAc.laserTotal} pwr=${mercAc.powerCharge} weps=${JSON.stringify(mercAc.weapons)}`);

                assert.strictEqual(medAc.key, 'EW1', `Expected EW1, got ${medAc.key}`);
                assert(medAc.laserTotal >= 1, `Expected Medusa to carry laser station, got ${medAc.laserTotal}`);
                assert.strictEqual(mercAc.key, 'CargoJet1', `Expected CargoJet1, got ${mercAc.key}`);
                assert(mercAc.laserTotal >= 1, `Expected Mercator to carry 1.1MW laser station, got ${mercAc.laserTotal}`);
                assert(!/UCAV|Bomb|Cargo|AGM|ARAD/i.test(mercAc.weapons.join(',')), `Expected pure Laser Defense loadout on Mercator, got: ${JSON.stringify(mercAc.weapons)}`);
            }

            if (!spedUp && dMerc?.assigned?.[0]?.alt > 100) {
                spedUp = true;
                await cmd('nome-set-timescale', ['4']);
                console.log('  C-75 Mercator airborne — accelerating to 4x');
            }

            const fmt = (d) => {
                if (!d) return 'none';
                const a = (d.assigned || [])[0];
                if (!a) return `dead/pending(locks=${d.laserTargetLocks})`;
                return `${a.key}(alt=${a.alt}m/${a.altMsl}msl spd=${a.spd} st=${a.pilotState} atk=${a.attackMode} tgt=${a.currentTarget || '-'} turTgt=${a.turretTarget || '-'} pwr=${a.powerCharge} locks=${d.laserTargetLocks} last=${d.lastLaserThreat || '-'}->${d.lastLaserAllyTarget || '-'})`;
            };

            console.log(`  [step ${step}] Med: ${fmt(dMed)} | Merc: ${fmt(dMerc)}`);

            // Verify NEVER targeting non-projectile units (no Aircraft/Vehicle/Building/Ship)
            for (const d of [dMed, dMerc]) {
                const a = d?.assigned?.[0];
                if (!a) continue;
                if (a.turretTarget) {
                    assert(a.turretTarget.startsWith('Missile:'), `Laser turret targeted non-missile unit: ${a.turretTarget}`);
                }
                if (a.currentTarget) {
                    assert(!/Ifrit|Revoker|Vortex|Cricket|Brawler|Compass|Vagrant|Darkreach|Alkyon|Medusa|Chicane|Ibis|Tarantula|Mercator|Boltstrike|Stratolance|Tank|AFV|Truck|Radar Station|Tower|Hangar|Cruiser|Corvette|Carrier/i.test(a.currentTarget),
                        `Laser aircraft targeted non-projectile unit: ${a.currentTarget}`);
                }
            }

            if (dMed?.assigned?.[0]) {
                medMaxAlt = Math.max(medMaxAlt, dMed.assigned[0].altMsl ?? dMed.assigned[0].alt);
                totalLaserLocks = Math.max(totalLaserLocks, (dMed.laserTargetLocks || 0) + (dMerc?.laserTargetLocks || 0));
            }
            if (dMerc?.assigned?.[0]) {
                const mAc = dMerc.assigned[0];
                mercMaxAlt = Math.max(mercMaxAlt, mAc.altMsl ?? mAc.alt);
                if (mAc.alt > 200 && !/Landing|Transport/i.test(mAc.pilotState)) {
                    mercEnteredCombatOrbit = true;
                }
                totalLaserLocks = Math.max(totalLaserLocks, (dMed?.laserTargetLocks || 0) + (dMerc.laserTargetLocks || 0));
            }

            if (checkedLoadouts && medMaxAlt >= 4000 && mercMaxAlt >= 2500 && mercEnteredCombatOrbit && totalLaserLocks > 0) {
                break;
            }
        }

        console.log(`Summary: checkedLoadouts=${checkedLoadouts} | medMaxAlt=${medMaxAlt}m | mercMaxAlt=${mercMaxAlt}m | mercCombatOrbit=${mercEnteredCombatOrbit} | laserLocks=${totalLaserLocks}`);
        assert(checkedLoadouts, 'Expected both Medusa and Mercator to spawn with verified laser loadouts');
        assert(medMaxAlt >= 3500, `Expected Medusa to climb to high altitude (>=3500m), reached ${medMaxAlt}m`);
        assert(mercEnteredCombatOrbit, 'Expected C-75 Mercator to enter high-altitude combat orbit (NOT land in AIPilotTransportState!)');
        assert(mercMaxAlt >= 2000, `Expected C-75 Mercator to climb to high altitude (>=2000m), reached ${mercMaxAlt}m`);
        assert(totalLaserLocks > 0, 'Expected at least one live missile threat lock via Threat-Triage Engine');

        console.log('\nPASS: Laser Support role (Medusa + C-75 Mercator) verified end-to-end!');
    } finally {
        await ctrl.stop();
    }
}

run().catch((err) => {
    console.error('FAIL:', err);
    process.exit(1);
});
