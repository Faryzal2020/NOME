const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17793;
const WING_NO_SCYTHE = process.argv.includes('--wing-no-scythe');
const MISSION_NAME = 'WingGroup_2x4_vs_10';
const USER_MISSIONS_DIR = path.join(
    process.env.USERPROFILE || 'C:\\Users\\fary2',
    'AppData', 'LocalLow', 'Shockfront', 'NuclearOption', 'Missions'
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeIfrit(uniqueName, faction, x, y, z, facingSouth, loadoutKeys) {
    return {
        type: 'Multirole1',
        faction,
        UniqueName: uniqueName,
        globalPosition: { x, y, z },
        rotation: facingSouth
            ? { x: 0.0, y: 1.0, z: 0.0, w: 0.0 }
            : { x: 0.0, y: 0.0, z: 0.0, w: 1.0 },
        CaptureStrength: { IsOverride: false, Value: 0.0 },
        CaptureDefense: { IsOverride: false, Value: 0.0 },
        playerControlled: false,
        playerControlledPriority: 0,
        savedLoadout: {
            Selected: loadoutKeys.map((k) => k ? { Type: 'Weapon', Key: k } : { Type: 'Empty' })
        },
        livery: faction === 'Boscali' ? 0 : 1,
        liveryType: 'Builtin',
        liveryName: '',
        fuel: 0.9,
        skill: 1.0,
        bravery: 0.75,
        startingSpeed: 235.0
    };
}

function generateMissionAndSidecar() {
    const dir = path.join(USER_MISSIONS_DIR, MISSION_NAME);
    fs.mkdirSync(dir, { recursive: true });

    // In Nuclear Option: AAM1 = MMR-S3, AAM2 = Scythe (long-range ARH), AAM3 = IRM-S2 (short-range IR)
    // Identical mixed loadout (5x Scythe + 3x MMR-S3 + 3x IRM-S2 = 11 missiles)
    const mixedLoadout = [
        'autocannon_27mm_internal',
        'AAM1_internalx3',
        'AAM2_triple_internal',
        'AAM3_single_internal',
        'AAM2_double',
        'AAM3_double',
        null
    ];
    // No-Scythe loadout (6x MMR-S3 + 5x IRM-S2 = 11 missiles, ZERO Scythes)
    const noScytheLoadout = [
        'autocannon_27mm_internal',
        'AAM1_internalx3',
        'AAM1_internalx3',
        'AAM3_single_internal',
        'AAM3_double',
        'AAM3_double',
        null
    ];
    const wingLoadout = WING_NO_SCYTHE ? noScytheLoadout : mixedLoadout;

    // Finger-Four offsets (spacing = 180m, verticalStep = 20m)
    const f4 = [
        [0, 0, 0],
        [180, 20, -135],
        [-180, 20, -153],
        [360, 40, -270]
    ];

    const aircraft = [];

    // Wing 1 (BDF_Wing_1): 4x Ifrit on west flank
    const wing1Names = [];
    for (let i = 0; i < 4; i++) {
        const name = `BDF_W1_${i + 1}`;
        wing1Names.push(name);
        aircraft.push(makeIfrit(
            name, 'Boscali',
            -3500 + f4[i][0], 3500 + f4[i][1], -18000 + f4[i][2],
            false, wingLoadout
        ));
    }

    // Wing 2 (BDF_Wing_2): 4x Ifrit on east flank
    const wing2Names = [];
    for (let i = 0; i < 4; i++) {
        const name = `BDF_W2_${i + 1}`;
        wing2Names.push(name);
        aircraft.push(makeIfrit(
            name, 'Boscali',
            3500 + f4[i][0], 3500 + f4[i][1], -18000 + f4[i][2],
            false, wingLoadout
        ));
    }

    // 10 Independent PALA aircraft with mixed Scythe + MMR + IRM spread across north heading south
    for (let i = 0; i < 10; i++) {
        const name = `PALA_Solo_${i + 1}`;
        const x = -9000 + i * 2000;
        const z = 18000 + (i % 2) * 1800;
        const y = 3300 + (i % 3) * 250;
        aircraft.push(makeIfrit(name, 'Primeva', x, y, z, true, mixedLoadout));
    }

    const templatePath = path.join(USER_MISSIONS_DIR, 'WingGroup_4v4_Ifrit', 'WingGroup_4v4_Ifrit.json');
    const mission = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
    mission.missionSettings.description =
        '2 BDF Wings of 4 (Scythe Hit-and-Run + IRM/MMR Defensive-Pulse) vs 10 Independent PALA Ifrits';
    mission.missionSettings.cameraStartPosition = {
        IsOverride: true,
        Value: {
            Position: { x: 0.0, y: 4500.0, z: -22000.0 },
            Rotation: { x: 0.0, y: 0.0, z: 0.0, w: 1.0 }
        }
    };
    mission.aircraft = aircraft;

    const sidecar = {
        missionName: MISSION_NAME,
        wingGroups: [
            {
                id: 'BDF_Wing_1',
                groupNames: [],
                unitNames: wing1Names,
                preferredLeaderName: 'BDF_W1_1',
                formationShape: 'FingerFour',
                formationSpacing: 180.0,
                verticalStep: 20.0,
                cruiseThrottleCap: 0.80,
                maxBankAngle: 45.0,
                cqcBreakRadius: 5500.0,
                mmrCqcRadius: 12500.0,
                cqcAggressionEnemyCount: 2,
                cqcAggressionDefenseSeconds: 3.5,
                cqcRejoinRadius: 8000.0,
                cqcRejoinHoldSeconds: 4.0,
                collectiveMissileDefense: true,
                evadeIncomingMissiles: true,
                coordinateSalvos: true,
                missileEconomyMode: true,
                perTargetShotCooldown: 8.0,
                missileMaxRangeFactor: 0.85,
                hitAndRunStandoffMin: 16000.0,
                hitAndRunRecommitDist: 25000.0,
                hitAndRunPumpDuration: 13.0,
                defensivePulseSeconds: 6.0,
                pushInPulseSeconds: 5.0,
                incomingEnemyThreatRadius: 28000.0,
                incomingEnemyAspectDegrees: 48.0,
                enableStrategicRoutine: true,
                avoidEnemySamAndShips: true,
                scimitarPrecautionEnabled: true
            },
            {
                id: 'BDF_Wing_2',
                groupNames: [],
                unitNames: wing2Names,
                preferredLeaderName: 'BDF_W2_1',
                formationShape: 'FingerFour',
                formationSpacing: 180.0,
                verticalStep: 20.0,
                cruiseThrottleCap: 0.80,
                maxBankAngle: 45.0,
                cqcBreakRadius: 5500.0,
                mmrCqcRadius: 12500.0,
                cqcAggressionEnemyCount: 2,
                cqcAggressionDefenseSeconds: 3.5,
                cqcRejoinRadius: 8000.0,
                cqcRejoinHoldSeconds: 4.0,
                collectiveMissileDefense: true,
                evadeIncomingMissiles: true,
                coordinateSalvos: true,
                missileEconomyMode: true,
                perTargetShotCooldown: 8.0,
                missileMaxRangeFactor: 0.85,
                hitAndRunStandoffMin: 16000.0,
                hitAndRunRecommitDist: 25000.0,
                hitAndRunPumpDuration: 13.0,
                defensivePulseSeconds: 6.0,
                pushInPulseSeconds: 5.0,
                incomingEnemyThreatRadius: 28000.0,
                incomingEnemyAspectDegrees: 48.0,
                enableStrategicRoutine: true,
                avoidEnemySamAndShips: true,
                scimitarPrecautionEnabled: true
            }
        ]
    };

    const missionPath = path.join(dir, `${MISSION_NAME}.json`);
    const sidecarPath = path.join(dir, `${MISSION_NAME}.winggroups.json`);
    fs.writeFileSync(missionPath, JSON.stringify(mission, null, 2), 'utf8');
    fs.writeFileSync(sidecarPath, JSON.stringify(sidecar, null, 2), 'utf8');
    return { missionPath, sidecarPath };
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

async function runBenchmark() {
    const { missionPath, sidecarPath } = generateMissionAndSidecar();
    console.log('========================================================================');
    console.log(WING_NO_SCYTHE
        ? '2 WINGS OF 4 (MMR/IRM ONLY, NO SCYTHE) vs 10 INDEPENDENT (MIXED SCYTHE)'
        : '2 WINGS OF 4 (MIXED SCYTHE + MMR/IRM) vs 10 INDEPENDENT (MIXED SCYTHE)');
    console.log('========================================================================');
    console.log(`Mission: ${missionPath}`);
    console.log(`Sidecar: ${sidecarPath}`);

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: MISSION_NAME,
            missionGroup: 'User',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        console.log(`Mission running: ${ping.missionName} (units=${ping.unitCount})`);

        const st0 = await cmd('wing-status');
        console.log(`Sidecar loaded: ${st0.loadedSidecarPath} (${st0.sidecarGroupCount} wing group(s))`);
        assert.strictEqual(st0.sidecarGroupCount, 2, 'Expected 2 wing groups in sidecar');

        await cmd('nome-set-timescale', ['4']);

        const maxMissionTime = 180;
        const stats = {
            formationSamples: 0,
            formationSlotErrSum: 0,
            formationNonHoldingViolations: 0,
            collectiveDefSamples: 0,
            collectiveDefAllHeld: 0,
            scythePumpEvents: 0,
            mmrPulseEvents: 0,
            totalCollectiveDefEvents: 0,
            totalBreakTransitions: 0
        };

        while (true) {
            await sleep(2000);
            const p = await cmd('nome-ping');
            const st = await cmd('wing-status', ['all']);
            const allAc = st.allAircraft || [];

            const bdfAlive = allAc.filter(u => u.uniqueName && u.uniqueName.startsWith('BDF_'));
            const palaAlive = allAc.filter(u => u.uniqueName && u.uniqueName.startsWith('PALA_'));
            const wings = st.wingGroups || [];

            console.log(`\n[t=${p.missionTime.toFixed(1)}s] BDF=${bdfAlive.length}/8 vs PALA=${palaAlive.length}/10`);
            for (const w of wings) {
                const members = w.members || [];
                const wingmen = members.filter(m => m.slotIndex > 0);
                if (w.wingState === 'Formation' && wingmen.length > 0) {
                    for (const wm of wingmen) {
                        stats.formationSamples++;
                        stats.formationSlotErrSum += (wm.slotErrorMeters || 0);
                        if (!wm.holdingFormation) stats.formationNonHoldingViolations++;
                    }
                    if (w.collectiveDefenseActive) {
                        stats.collectiveDefSamples++;
                        if (wingmen.every(wm => wm.holdingFormation)) stats.collectiveDefAllHeld++;
                    }
                }
                if (w.hitAndRunPumpEvents > 0) stats.scythePumpEvents = Math.max(stats.scythePumpEvents, w.hitAndRunPumpEvents);
                if (w.pulseSwitchEvents > 0) stats.mmrPulseEvents = Math.max(stats.mmrPulseEvents, w.pulseSwitchEvents);

                const mStr = members.map(m =>
                    `${m.uniqueName.replace('BDF_', '')}[${m.wingMode},hold=${m.holdingFormation ? 'Y' : 'N'},err=${m.slotErrorMeters}m,alt=${m.radarAlt}m,msl=${m.missileAmmo},tgt=${(m.currentTarget || '-').replace('PALA_Solo_', 'P')}]`
                ).join(' | ');

                const brkInfo = w.lastBreakReason ? `,reason=${w.lastBreakReason}` : '';
                console.log(`  ${w.id}: state=${w.wingState} tactic=${w.formationTactic} (LR=${w.hasLongRangeA2A},SM=${w.hasShortMidA2A},colDef=${w.collectiveDefenseActive ? w.collectiveDefenseFor : 'no'},near=${w.nearestEnemyDist}m,inMMR=${w.enemiesInMmrRange}/hot=${w.hotEnemiesInMmrRange},incMsl=${w.activeIncomingMissilesCount},lag=${w.maxWingmanLagMeters}m,fired=${w.totalMissilesFiredByWing},pumps=${w.hitAndRunPumpEvents},breaks=${w.breakStateTransitions}${brkInfo})`);
                if (mStr) console.log(`    ${mStr}`);
            }

            if (bdfAlive.length === 0 || palaAlive.length === 0 || p.missionTime >= maxMissionTime) {
                stats.totalCollectiveDefEvents = wings.reduce((s, w) => s + (w.collectiveDefenseEvents || 0), 0);
                stats.totalBreakTransitions = wings.reduce((s, w) => s + (w.breakStateTransitions || 0), 0);
                const avgSlotErr = stats.formationSamples > 0
                    ? (stats.formationSlotErrSum / stats.formationSamples).toFixed(1)
                    : 'N/A';

                console.log('\n========================================================================');
                console.log('FINAL 2x4 vs 10 BENCHMARK SUMMARY');
                console.log('========================================================================');
                console.log(`Mission Time:                    ${p.missionTime.toFixed(1)}s`);
                console.log(`BDF Survivors (2 Wings of 4):    ${bdfAlive.length}/8`);
                console.log(`PALA Survivors (10 Solo):        ${palaAlive.length}/10`);
                console.log(`Avg Wingman Slot Error (Form.):  ${avgSlotErr}m (${stats.formationSamples} samples)`);
                console.log(`Formation Hold Violations:       ${stats.formationNonHoldingViolations}`);
                console.log(`Collective Defense Events:       ${stats.totalCollectiveDefEvents} (all wingmen held: ${stats.collectiveDefAllHeld}/${stats.collectiveDefSamples} samples)`);
                console.log(`Scythe Hit-and-Run Pump Events:  ${stats.scythePumpEvents}`);
                console.log(`MMR/IRM Def/Push Pulse Events:   ${stats.mmrPulseEvents}`);
                console.log(`CQC Break Transitions:           ${stats.totalBreakTransitions}`);
                break;
            }
        }

        const logs = await cmd('nome-get-logs');
        console.log(`Unity lastException: ${logs.lastException ? logs.lastException.message : 'none'}`);
        assert(!logs.lastException, `Expected zero Unity exceptions, got: ${logs.lastException?.message}`);
        assert.strictEqual(stats.formationNonHoldingViolations, 0, 'Wingmen should never drop holdingFormation during Formation state');
    } finally {
        await ctrl.stop();
    }
}

runBenchmark().catch((err) => {
    console.error('BENCHMARK FAILED:', err);
    process.exit(1);
});
