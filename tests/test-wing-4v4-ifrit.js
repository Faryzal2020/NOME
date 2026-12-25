const assert = require('assert');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17792;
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

async function run4v4Benchmark() {
    console.log('====================================================================');
    console.log('4v4 KR-67 IFRIT (MMR-S3 ONLY, 30KM HEAD-ON): BDF WING vs PALA SOLO');
    console.log('====================================================================');

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: 'WingGroup_4v4_Ifrit',
            missionGroup: 'User',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        console.log(`Mission running: ${ping.missionName} (units=${ping.unitCount})`);

        const st0 = await cmd('wing-status');
        console.log(`Sidecar loaded: ${st0.loadedSidecarPath} (${st0.sidecarGroupCount} wing group(s))`);
        assert(st0.sidecarGroupCount >= 1, 'Expected WingGroup_4v4_Ifrit.winggroups.json to load');

        // Use 4x timescale so a full 120s-160s BVR/WVR engagement completes in ~35s wall time
        await cmd('nome-set-timescale', ['4']);

        const initialMissilesPerSide = 24; // 4 aircraft x 6 MMR-S3
        let roleSwitchEvents = 0;
        let lastDefenderSet = '';
        let maxMissionTime = 150;

        while (true) {
            await sleep(2000);
            const p = await cmd('nome-ping');
            const st = await cmd('wing-status', ['all']);
            const allAc = st.allAircraft || [];

            const bdfAlive = allAc.filter(u => u.uniqueName && u.uniqueName.startsWith('BDF_Ifrit_'));
            const palaAlive = allAc.filter(u => u.uniqueName && u.uniqueName.startsWith('PALA_Ifrit_'));

            const wing = (st.wingGroups || []).find(g => g.id === 'BDF_Wing');
            const members = wing ? (wing.members || []) : [];
            const bdfMslLeft = bdfAlive.reduce((s, m) => s + (m.missileAmmo || 0), 0);
            const palaMslLeft = palaAlive.reduce((s, m) => s + (m.missileAmmo || 0), 0);
            const defNames = members.filter(m => m.defending).map(m => m.uniqueName).sort().join(',');
            if (defNames !== lastDefenderSet && defNames.length > 0) {
                roleSwitchEvents++;
                lastDefenderSet = defNames;
            }

            const bdfDetail = members.map(m =>
                `${m.uniqueName.replace('BDF_Ifrit_', 'B')}[${m.wingMode}${m.defending ? ':DEF' : ''},hold=${m.holdingFormation ? 'Y' : 'N'},err=${m.slotErrorMeters}m,tgt=${(m.currentTarget || '-').replace('PALA_Ifrit_', 'P')},msl=${m.missileAmmo}]`
            ).join(' | ');

            const palaDetail = palaAlive.map(u =>
                `${u.uniqueName.replace('PALA_Ifrit_', 'P')}[${u.pilotState},tgt=${(u.currentTarget || '-').replace('BDF_Ifrit_', 'B')},msl=${u.missileAmmo},flr=${u.flarePct}%]`
            ).join(' | ');

            console.log(`[t=${p.missionTime.toFixed(1)}s] BDF=${bdfAlive.length}/4 (mslLeft=${bdfMslLeft}, wingFired=${wing?.totalMissilesFiredByWing || 0}, profile=${wing?.loadoutProfile || '-'}, strat=${wing?.strategicState || '-'}, cap=${wing?.friendlyCapAnchor || '-'}, samZones=${wing?.samZoneCount || 0}) vs PALA=${palaAlive.length}/4 (mslLeft=${palaMslLeft})`);
            if (bdfDetail) console.log(`    BDF:  ${bdfDetail}`);
            if (palaDetail) console.log(`    PALA: ${palaDetail}`);

            if (bdfAlive.length === 0 || palaAlive.length === 0 || p.missionTime >= maxMissionTime) {
                console.log('\n====================================================================');
                console.log('FINAL 4v4 BENCHMARK SUMMARY');
                console.log('====================================================================');
                console.log(`Mission Time:        ${p.missionTime.toFixed(1)}s`);
                console.log(`BDF Wing Survivors:  ${bdfAlive.length}/4`);
                console.log(`PALA Solo Survivors: ${palaAlive.length}/4`);
                console.log(`BDF Missiles Left:   ${bdfMslLeft}/${initialMissilesPerSide} (wing logged fired: ${wing?.totalMissilesFiredByWing || 0})`);
                console.log(`PALA Missiles Left:  ${palaMslLeft}/${initialMissilesPerSide}`);
                console.log(`Role Switch Events:  ${roleSwitchEvents}`);
                break;
            }
        }

        const logs = await cmd('nome-get-logs');
        console.log(`Unity lastException: ${logs.lastException ? logs.lastException.message : 'none'}`);
        assert(!logs.lastException, `Expected zero Unity exceptions, got: ${logs.lastException?.message}`);
    } finally {
        await ctrl.stop();
    }
}

run4v4Benchmark().catch((err) => {
    console.error('BENCHMARK FAILED:', err);
    process.exit(1);
});
