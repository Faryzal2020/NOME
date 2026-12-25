const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17795;
const SOURCE_MISSION = 'Heartland Wing PVE as PALA';
const MISSION_NAME = 'WingGroup_Heartland_PVE_Test';
const TRIALS = parseInt(process.argv[2] || '3', 10);
const USER_MISSIONS_DIR = path.join(
    process.env.USERPROFILE || 'C:\\Users\\fary2',
    'AppData', 'LocalLow', 'Shockfront', 'NuclearOption', 'Missions'
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function generateHeartlandPveNoWaves() {
    const srcDir = path.join(USER_MISSIONS_DIR, SOURCE_MISSION);
    const dstDir = path.join(USER_MISSIONS_DIR, MISSION_NAME);
    fs.mkdirSync(dstDir, { recursive: true });

    const mission = JSON.parse(fs.readFileSync(path.join(srcDir, `${SOURCE_MISSION}.json`), 'utf8'));
    const sidecar = JSON.parse(fs.readFileSync(path.join(srcDir, `${SOURCE_MISSION}.winggroups.json`), 'utf8'));

    // Copy Heartland PVE setup EXCEPT wave mechanics:
    // Keep Wave 1's 2 BDF wings (BDF_NW_W1_* and BDF_SW_W1_*) immediately active, remove W2/W3 wave aircraft & wave objectives/outcomes.
    mission.aircraft = (mission.aircraft || []).filter(
        (ac) => ac.UniqueName && (ac.UniqueName.startsWith('BDF_NW_W1_') || ac.UniqueName.startsWith('BDF_SW_W1_'))
    );
    mission.objectives = [
        {
            Type: 'None',
            UniqueName: 'Mission Start',
            Faction: '',
            DisplayName: '',
            Hidden: true,
            Outcomes: []
        }
    ];
    mission.outcomes = [];
    mission.missionSettings.description =
        'Heartland Wing PVE setup (no wave mechanics): BDF_NW_W1 + BDF_SW_W1 vs Primeva AI';

    const outSidecar = {
        missionName: MISSION_NAME,
        wingGroups: (sidecar.wingGroups || []).filter(
            (g) => g.id === 'BDF_NW_W1_Wing' || g.id === 'BDF_SW_W1_Wing'
        )
    };

    const missionPath = path.join(dstDir, `${MISSION_NAME}.json`);
    const sidecarPath = path.join(dstDir, `${MISSION_NAME}.winggroups.json`);
    fs.writeFileSync(missionPath, JSON.stringify(mission, null, 2), 'utf8');
    fs.writeFileSync(sidecarPath, JSON.stringify(outSidecar, null, 2), 'utf8');

    // Also copy airspawns sidecar if present
    const srcAirspawns = path.join(srcDir, `${SOURCE_MISSION}.airspawns.json`);
    if (fs.existsSync(srcAirspawns)) {
        fs.copyFileSync(srcAirspawns, path.join(dstDir, `${MISSION_NAME}.airspawns.json`));
    }

    return { missionPath, sidecarPath, wingCount: outSidecar.wingGroups.length, bdfCount: mission.aircraft.length };
}

async function cmd(name, args = [], timeoutMs = 10000) {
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

async function runSingleTrial(trialNum) {
    console.log(`\n========================================================================`);
    console.log(`TRIAL ${trialNum}/${TRIALS}: HEARTLAND PVE SETUP (NO WAVES)`);
    console.log(`========================================================================`);

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: MISSION_NAME,
            missionGroup: 'User',
            enablePlugin: true
        });
        await waitForRunning();
        const st0 = await cmd('wing-status');
        assert.strictEqual(st0.sidecarGroupCount, 2, 'Expected 2 wing groups in sidecar');

        await cmd('nome-set-timescale', ['3']);

        const maxMissionTime = 240;
        const seenPalaIds = new Set();
        let lastPrintAt = -100;
        let maxBvrAltOverall = 0;
        let friendlyNotchTotal = 0;
        const notchTargetsSeen = new Set();

        while (true) {
            await sleep(2000);
            const p = await cmd('nome-ping');
            const st = await cmd('wing-status', ['all']);
            const allAc = st.allAircraft || [];

            const bdfAlive = allAc.filter(u => u.faction === 'Boscali');
            const bdfWingMembers = bdfAlive.filter(u => u.uniqueName && (u.uniqueName.startsWith('BDF_NW_W1_') || u.uniqueName.startsWith('BDF_SW_W1_')));
            const palaAlive = allAc.filter(u => u.faction === 'Primeva');
            for (const u of palaAlive) {
                const key = u.id || u.uniqueName || u.unitName;
                if (key) seenPalaIds.add(key);
            }
            const palaKilled = seenPalaIds.size - palaAlive.length;
            const wings = st.wingGroups || [];

            for (const w of wings) {
                if ((w.maxBvrApproachAlt || 0) > maxBvrAltOverall) maxBvrAltOverall = w.maxBvrApproachAlt;
                if (w.lastNotchSupportName) notchTargetsSeen.add(w.lastNotchSupportName);
            }
            friendlyNotchTotal = wings.reduce((s, w) => s + (w.friendlyNotchSelections || 0), 0);

            if (p.missionTime - lastPrintAt >= 20 || bdfWingMembers.length === 0 || p.missionTime >= maxMissionTime) {
                lastPrintAt = p.missionTime;
                const wSummary = wings.map(w =>
                    `${w.id.replace('_Wing', '')}[${w.members.length}/4 ${w.wingState}/${w.formationTactic} near=${w.nearestEnemyDist}m fired=${w.totalMissilesFiredByWing} maxBvrAlt=${w.maxBvrApproachAlt}m notch->${w.lastNotchSupportName || '-'} colDef=${w.collectiveDefenseEvents} ovw=${w.overwhelmedDisengageEvents} brk=${w.breakStateTransitions}]`
                ).join(' | ');
                console.log(`[t=${p.missionTime.toFixed(1)}s] BDF_Wings=${bdfWingMembers.length}/8 (allBDF=${bdfAlive.length}) | PALA alive=${palaAlive.length} spawned=${seenPalaIds.size} killed=${palaKilled} | ${wSummary}`);
            }

            if (bdfWingMembers.length === 0 || p.missionTime >= maxMissionTime) {
                const logs = await cmd('nome-get-logs');
                assert(!logs.lastException, `Unity exception in trial ${trialNum}: ${logs.lastException?.message}`);

                const result = {
                    trial: trialNum,
                    missionTime: Number(p.missionTime.toFixed(1)),
                    bdfWingSurvivors: bdfWingMembers.length,
                    palaSpawned: seenPalaIds.size,
                    palaAlive: palaAlive.length,
                    palaKilled,
                    totalFired: wings.reduce((s, w) => s + (w.totalMissilesFiredByWing || 0), 0),
                    maxBvrAlt: maxBvrAltOverall,
                    friendlyNotchSelections: friendlyNotchTotal,
                    notchTargets: Array.from(notchTargetsSeen).join(',') || '-',
                    colDefEvents: wings.reduce((s, w) => s + (w.collectiveDefenseEvents || 0), 0),
                    overwhelmedEvents: wings.reduce((s, w) => s + (w.overwhelmedDisengageEvents || 0), 0),
                    breakTransitions: wings.reduce((s, w) => s + (w.breakStateTransitions || 0), 0)
                };
                console.log(`--- TRIAL ${trialNum} SUMMARY: t=${result.missionTime}s | BDF_Wings=${result.bdfWingSurvivors}/8 | PALA killed=${result.palaKilled}/${result.palaSpawned} (alive=${result.palaAlive}) | maxBvrAlt=${result.maxBvrAlt}m | friendlyNotch=${result.friendlyNotchSelections} (${result.notchTargets}) | fired=${result.totalFired} ---`);
                return result;
            }
        }
    } finally {
        await ctrl.stop();
        await sleep(1500);
    }
}

async function main() {
    const info = generateHeartlandPveNoWaves();
    console.log(`Generated ${MISSION_NAME}: ${info.bdfCount} BDF wing aircraft, ${info.wingCount} wing groups`);
    console.log(`Mission: ${info.missionPath}`);
    console.log(`Sidecar: ${info.sidecarPath}`);

    const results = [];
    for (let i = 1; i <= TRIALS; i++) {
        results.push(await runSingleTrial(i));
    }

    console.log('\n========================================================================');
    console.log(`HEARTLAND PVE (NO WAVES) AGGREGATE SUMMARY (${TRIALS} TRIALS)`);
    console.log('========================================================================');
    for (const r of results) {
        console.log(`Trial ${r.trial}: t=${String(r.missionTime).padStart(5)}s | BDF_Wings=${r.bdfWingSurvivors}/8 | PALA killed=${r.palaKilled}/${r.palaSpawned} (alive=${r.palaAlive}) | maxBvrAlt=${r.maxBvrAlt}m | notch=${r.friendlyNotchSelections}(${r.notchTargets}) | fired=${r.totalFired} | colDef=${r.colDefEvents} | ovw=${r.overwhelmedEvents} | brk=${r.breakTransitions}`);
    }
    const avgSurv = (results.reduce((s, r) => s + r.bdfWingSurvivors, 0) / results.length).toFixed(1);
    const avgKills = (results.reduce((s, r) => s + r.palaKilled, 0) / results.length).toFixed(1);
    console.log(`Avg BDF Wing Survivors: ${avgSurv}/8 | Avg PALA Killed: ${avgKills}`);
}

main().catch((err) => {
    console.error('BENCHMARK FAILED:', err);
    process.exit(1);
});
