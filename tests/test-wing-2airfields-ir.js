const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17794;
const MISSION_NAME = 'WingGroup_2Airfields_IR_vs_PALA20';
const TRIALS = parseInt(process.argv[2] || '3', 10);
const USER_MISSIONS_DIR = path.join(
    process.env.USERPROFILE || 'C:\\Users\\fary2',
    'AppData', 'LocalLow', 'Shockfront', 'NuclearOption', 'Missions'
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function quatFromYawDeg(deg) {
    const rad = (deg * Math.PI) / 180;
    return { x: 0.0, y: Math.sin(rad / 2), z: 0.0, w: Math.cos(rad / 2) };
}

function makeIfrit(uniqueName, faction, x, y, z, yawDeg, loadoutKeys) {
    return {
        type: 'Multirole1',
        faction,
        UniqueName: uniqueName,
        globalPosition: { x, y, z },
        rotation: quatFromYawDeg(yawDeg),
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
        fuel: 0.95,
        skill: 1.0,
        bravery: 0.75,
        startingSpeed: 235.0
    };
}

function generateMissionAndSidecar() {
    const dir = path.join(USER_MISSIONS_DIR, MISSION_NAME);
    fs.mkdirSync(dir, { recursive: true });

    // BDF IR-only loadout: 6x MMR-S3 (AAM1) + 5x IRM-S2 (AAM3) = 11 IR missiles, ZERO radar missiles
    const irOnlyLoadout = [
        'autocannon_27mm_internal',
        'AAM1_internalx3',
        'AAM1_internalx3',
        'AAM3_single_internal',
        'AAM3_double',
        'AAM3_double',
        null
    ];

    // Rotate Finger-Four offsets for southeast heading (yaw = 145 deg)
    const yawDeg = 145;
    const rad = (yawDeg * Math.PI) / 180;
    const fwdX = Math.sin(rad), fwdZ = Math.cos(rad);
    const rightX = Math.cos(rad), rightZ = -Math.sin(rad);
    const f4 = [
        [0, 0, 0],
        [180, 20, -135],
        [-180, 20, -153],
        [360, 40, -270]
    ];

    const aircraft = [];
    const wing1Names = [];
    const wing2Names = [];

    // Push BDF wings far northwest (~58-65km from PALA airbases at Agrapol & Sandrift)
    // so PALA has ~2.5-3.5 minutes to take off from both airfields and climb!
    const w1Base = { x: -20000, y: 3500, z: 24000 };
    const w2Base = { x: -13000, y: 3500, z: 27000 };

    for (let i = 0; i < 4; i++) {
        const [rx, ry, fz] = f4[i];
        const n1 = `BDF_W1_${i + 1}`;
        wing1Names.push(n1);
        aircraft.push(makeIfrit(
            n1, 'Boscali',
            w1Base.x + rightX * rx + fwdX * fz,
            w1Base.y + ry,
            w1Base.z + rightZ * rx + fwdZ * fz,
            yawDeg, irOnlyLoadout
        ));

        const n2 = `BDF_W2_${i + 1}`;
        wing2Names.push(n2);
        aircraft.push(makeIfrit(
            n2, 'Boscali',
            w2Base.x + rightX * rx + fwdX * fz,
            w2Base.y + ry,
            w2Base.z + rightZ * rx + fwdZ * fz,
            yawDeg, irOnlyLoadout
        ));
    }

    // Clone valid Heartland_Wing_Analysis template for real Terrain1 airbases
    const templatePath = path.join(USER_MISSIONS_DIR, 'Heartland_Wing_Analysis', 'Heartland_Wing_Analysis.json');
    const mission = JSON.parse(fs.readFileSync(templatePath, 'utf8'));

    mission.missionSettings.description =
        '2 BDF IR-only Wings of 4 vs PALA taking off from 2 airfields (5 Ifrit, 5 Revoker, 10 Vortex with Scythe/Scimitar enabled)';
    mission.missionSettings.cameraStartPosition = {
        IsOverride: true,
        Value: {
            Position: { x: 0.0, y: 5500.0, z: 0.0 },
            Rotation: { x: 0.0, y: 0.0, z: 0.0, w: 1.0 }
        }
    };

    // Clear pre-placed units; only our 8 BDF aircraft start airborne
    mission.aircraft = aircraft;
    mission.vehicles = [];
    mission.buildings = [];
    mission.ships = [];
    mission.scenery = [];
    mission.containers = [];
    mission.missiles = [];
    mission.pilots = [];

    // Keep only real Terrain1 airbases:
    // - Boscali owns North Boscali Airbase (for friendly anchor only, no AI spawns)
    // - Primeva owns 2 airfields: Sandrift Airbase + Agrapol Airbase
    // - All other airbases neutral
    const keepRealAirbases = new Set([
        'North Boscali Airbase',
        'Sandrift Airbase',
        'Agrapol Airbase',
        'Maris Airport',
        'Dustbowl Highway Strip',
        'Vigil Cay Naval Airbase',
        'South Boscali General Aviation',
        'K92 Highway Strip'
    ]);
    mission.airbases = (mission.airbases || [])
        .filter((ab) => keepRealAirbases.has(ab.UniqueName))
        .map((ab) => {
            if (ab.UniqueName === 'Sandrift Airbase' || ab.UniqueName === 'Agrapol Airbase') {
                return { ...ab, faction: 'Primeva', Disabled: false };
            }
            if (ab.UniqueName === 'North Boscali Airbase') {
                return { ...ab, faction: 'Boscali', Disabled: false };
            }
            return { ...ab, faction: '', Disabled: false };
        });

    // Configure factions:
    // - Boscali: no extra AI spawns (only the 2 pre-placed wings of 4)
    // - Primeva: 5 Multirole1 (Ifrit), 5 Fighter1 (Revoker), 10 SmallFighter1 (Vortex), Scythe & Scimitar enabled!
    for (const f of mission.factions || []) {
        if (f.factionName === 'Boscali') {
            f.supplies = [];
            f.AIAircraftLimit = 0;
            f.reserveAirframes = 0;
            f.extraReservesPerPlayer = 0;
            f.startingBalance = 100.0;
            f.regularIncome = 0.0;
            f.restrictions = { aircraft: [], weapons: [] };
        } else if (f.factionName === 'Primeva') {
            f.supplies = [
                { UnitType: 'Multirole1', Count: 5 },
                { UnitType: 'Fighter1', Count: 5 },
                { UnitType: 'SmallFighter1', Count: 10 }
            ];
            f.AIAircraftLimit = 10;
            f.reserveAirframes = 0;
            f.extraReservesPerPlayer = 0;
            f.startingBalance = 2000.0;
            f.regularIncome = 0.0;
            f.airSkillMultiplier = 1.0;
            f.restrictions = { aircraft: [], weapons: [] }; // Scythe & Scimitar enabled!
        }
    }

    const wingCommon = {
        groupNames: [],
        formationShape: 'FingerFour',
        formationSpacing: 180.0,
        verticalStep: 20.0,
        cruiseThrottleCap: 0.80,
        maxBankAngle: 45.0,
        cqcBreakRadius: 5500.0,
        mmrCqcRadius: 14500.0,
        cqcAggressionEnemyCount: 2,
        cqcAggressionDefenseSeconds: 3.0,
        cqcRejoinRadius: 8500.0,
        cqcRejoinHoldSeconds: 4.0,
        collectiveMissileDefense: true,
        evadeIncomingMissiles: true,
        coordinateSalvos: true,
        missileEconomyMode: true,
        perTargetShotCooldown: 7.0,
        missileMaxRangeFactor: 0.88,
        defensivePulseSeconds: 4.0,
        pushInPulseSeconds: 6.5,
        incomingEnemyThreatRadius: 28000.0,
        incomingEnemyAspectDegrees: 48.0,
        enableStrategicRoutine: true,
        avoidEnemySamAndShips: true,
        scimitarPrecautionEnabled: true
    };

    const sidecar = {
        missionName: MISSION_NAME,
        wingGroups: [
            { ...wingCommon, id: 'BDF_Wing_1', unitNames: wing1Names, preferredLeaderName: 'BDF_W1_1' },
            { ...wingCommon, id: 'BDF_Wing_2', unitNames: wing2Names, preferredLeaderName: 'BDF_W2_1' }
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

async function runSingleTrial(trialNum) {
    console.log(`\n========================================================================`);
    console.log(`TRIAL ${trialNum}/${TRIALS}: 2 BDF IR-ONLY WINGS (8) vs PALA 2-AIRFIELD (20)`);
    console.log(`========================================================================`);

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: MISSION_NAME,
            missionGroup: 'User',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        const st0 = await cmd('wing-status');
        assert.strictEqual(st0.sidecarGroupCount, 2, 'Expected 2 wing groups in sidecar');

        // 3x timescale for clean runway takeoffs from both PALA airfields
        await cmd('nome-set-timescale', ['3']);

        const maxMissionTime = 240;
        const seenPalaIds = new Set();
        let lastBdfCount = 8;
        let zeroPalaStreak = 0;
        let lastPalaKillCount = 0;
        let idleAfterKillsAt = -1;
        let hadFirstPalaSpawn = false;
        const lossEvents = [];
        let lastPrintAt = -100;

        let finalResult = null;

        while (true) {
            await sleep(2000);
            const p = await cmd('nome-ping');
            const st = await cmd('wing-status', ['all']);
            const allAc = st.allAircraft || [];

            const bdfAlive = allAc.filter(u => u.faction === 'Boscali');
            const palaAlive = allAc.filter(u => u.faction === 'Primeva');
            for (const u of palaAlive) {
                const key = u.id || u.uniqueName || u.unitName;
                if (key) seenPalaIds.add(key);
            }
            if (seenPalaIds.size > 0) hadFirstPalaSpawn = true;

            const palaKilled = seenPalaIds.size - palaAlive.length;
            const wings = st.wingGroups || [];

            if (bdfAlive.length < lastBdfCount) {
                const wSnap = wings.map(w => `${w.id}:${w.wingState}/${w.formationTactic}(colDef=${w.collectiveDefenseActive},near=${w.nearestEnemyDist}m,inMMR=${w.enemiesInMmrRange},incMsl=${w.activeIncomingMissilesCount})`).join(' | ');
                const bdfDetail = bdfAlive.map(u => `${u.uniqueName}(st=${u.pilotState},alt=${u.radarAlt}m,spd=${u.speed})`).join(',');
                lossEvents.push(`t=${p.missionTime.toFixed(1)}s BDF ${lastBdfCount}->${bdfAlive.length} (PALA alive=${palaAlive.length}, spawned=${seenPalaIds.size}) [${wSnap}] alive=[${bdfDetail}]`);
                lastBdfCount = bdfAlive.length;
            }

            if (p.missionTime - lastPrintAt >= 15 || bdfAlive.length === 0 || (hadFirstPalaSpawn && palaAlive.length === 0)) {
                lastPrintAt = p.missionTime;
                const wSummary = wings.map(w =>
                    `${w.id}[${w.members.length}/4 ${w.wingState}/${w.formationTactic} near=${w.nearestEnemyDist}m fired=${w.totalMissilesFiredByWing} colDef=${w.collectiveDefenseEvents} ovw=${w.overwhelmedDisengageEvents || 0} brk=${w.breakStateTransitions} drag=${w.cqcDragEvents || 0} lag=${w.maxWingmanLagMeters}m]`
                ).join(' | ');
                console.log(`[t=${p.missionTime.toFixed(1)}s] BDF=${bdfAlive.length}/8 | PALA alive=${palaAlive.length} spawned=${seenPalaIds.size}/20 killed=${palaKilled} | ${wSummary}`);
                if (p.missionTime < 80) {
                    const bdfInfo = bdfAlive.map(u => `${u.uniqueName}[${u.pilotState},alt=${u.radarAlt},spd=${u.speed}]`).join(' ');
                    console.log(`    BDF: ${bdfInfo}`);
                }
            }

            if (palaKilled > lastPalaKillCount) {
                lastPalaKillCount = palaKilled;
                idleAfterKillsAt = p.missionTime;
            }
            if (hadFirstPalaSpawn && palaAlive.length === 0 && seenPalaIds.size >= 18) {
                zeroPalaStreak++;
            } else {
                zeroPalaStreak = 0;
            }

            const bdfAllDead = bdfAlive.length === 0;
            const palaExhausted = zeroPalaStreak >= 2 || (palaKilled >= 20 && palaAlive.length <= 1 && idleAfterKillsAt > 0 && p.missionTime - idleAfterKillsAt >= 30);
            const timedOut = p.missionTime >= maxMissionTime;

            if (bdfAllDead || palaExhausted || timedOut) {
                const logs = await cmd('nome-get-logs');
                assert(!logs.lastException, `Unity exception in trial ${trialNum}: ${logs.lastException?.message}`);

                const winner = palaExhausted ? 'BDF_WIN' : (bdfAllDead ? 'PALA_WIN' : 'TIMEOUT');
                finalResult = {
                    trial: trialNum,
                    winner,
                    missionTime: Number(p.missionTime.toFixed(1)),
                    bdfSurvivors: bdfAlive.length,
                    palaSpawned: seenPalaIds.size,
                    palaAlive: palaAlive.length,
                    palaKilled,
                    totalFired: wings.reduce((s, w) => s + (w.totalMissilesFiredByWing || 0), 0),
                    colDefEvents: wings.reduce((s, w) => s + (w.collectiveDefenseEvents || 0), 0),
                    overwhelmedEvents: wings.reduce((s, w) => s + (w.overwhelmedDisengageEvents || 0), 0),
                    dragEvents: wings.reduce((s, w) => s + (w.cqcDragEvents || 0), 0),
                    breakTransitions: wings.reduce((s, w) => s + (w.breakStateTransitions || 0), 0),
                    lossEvents
                };

                console.log(`\n--- TRIAL ${trialNum} RESULT: ${winner} (t=${finalResult.missionTime}s) ---`);
                console.log(`BDF Survivors: ${finalResult.bdfSurvivors}/8 | PALA Spawned: ${finalResult.palaSpawned}/20 | PALA Killed: ${finalResult.palaKilled} | PALA Alive: ${finalResult.palaAlive}`);
                console.log(`BDF Fired: ${finalResult.totalFired} | ColDef: ${finalResult.colDefEvents} | Breaks: ${finalResult.breakTransitions}`);
                if (lossEvents.length > 0) {
                    console.log('BDF Loss Timeline:');
                    for (const ev of lossEvents) console.log(`  - ${ev}`);
                }
                break;
            }
        }

        return finalResult;
    } finally {
        await ctrl.stop();
        await sleep(1500);
    }
}

async function main() {
    const { missionPath, sidecarPath } = generateMissionAndSidecar();
    console.log(`Mission: ${missionPath}`);
    console.log(`Sidecar: ${sidecarPath}`);

    const results = [];
    for (let i = 1; i <= TRIALS; i++) {
        results.push(await runSingleTrial(i));
    }

    console.log('\n========================================================================');
    console.log(`AGGREGATE SUMMARY (${TRIALS} TRIALS)`);
    console.log('========================================================================');
    for (const r of results) {
        console.log(`Trial ${r.trial}: ${r.winner.padEnd(8)} | t=${String(r.missionTime).padStart(5)}s | BDF=${r.bdfSurvivors}/8 | PALA killed=${r.palaKilled}/${r.palaSpawned} (alive=${r.palaAlive}) | fired=${r.totalFired} | colDef=${r.colDefEvents} | ovw=${r.overwhelmedEvents} | brk=${r.breakTransitions} | drag=${r.dragEvents}`);
    }
    const bdfWins = results.filter(r => r.winner === 'BDF_WIN').length;
    const avgKilled = (results.reduce((s, r) => s + r.palaKilled, 0) / results.length).toFixed(1);
    const avgSurv = (results.reduce((s, r) => s + r.bdfSurvivors, 0) / results.length).toFixed(1);
    console.log(`BDF Wins: ${bdfWins}/${TRIALS} | Avg BDF Survivors: ${avgSurv}/8 | Avg PALA Killed: ${avgKilled}`);
}

main().catch((err) => {
    console.error('BENCHMARK FAILED:', err);
    process.exit(1);
});
