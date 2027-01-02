const fs = require('fs');
const path = require('path');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17796;
const TELEMETRY_DIR = path.resolve(__dirname, '..', 'logs', 'autolanding-telemetry');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmd(name, args = [], timeoutMs = 15000) {
    const res = await sendRemoteCommand({ port: PORT, name, args, timeoutMs });
    if (!res.ok) {
        throw new Error(`Command "${name}" failed (${res.statusName}): ${res.rawBody}`);
    }
    return res.body;
}

async function waitForRunning(timeoutMs = 45000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const ping = await cmd('nome-ping');
            if (ping && ping.isRunning) return ping;
        } catch {}
        await sleep(500);
    }
    throw new Error('Timed out waiting for headless Nuclear Option mission to run');
}

function normalizeHeading(deg) {
    let h = deg % 360;
    if (h < 0) h += 360;
    return Math.round(h * 10) / 10;
}

function headingFromRelBehindCross(airfieldHeadingDeg, relBehindM, relCrossM) {
    // Direction from aircraft at (-behind, +cross) toward threshold at (0, 0)
    // In runway frame: forward = +behind, right = -cross
    const angleOffsetRad = Math.atan2(-relCrossM, Math.max(relBehindM, 1));
    return normalizeHeading(airfieldHeadingDeg + (angleOffsetRad * 180) / Math.PI);
}

async function runSingleTelemetryTest(testConfig, timeScale = 3) {
    console.log('\n--------------------------------------------------------------------');
    console.log(`RUNNING TEST: ${testConfig.testId}`);
    console.log(`  Aircraft: ${testConfig.aircraftType} | Airfield: ${testConfig.airfield} (map hdg ${testConfig.airfieldHeadingDeg}°)`);
    console.log(`  Rel Pos:  behind=${testConfig.relBehindRunway}m, cross=${testConfig.relCrossRunway}m, alt=+${testConfig.altitudeAboveAirfield}m`);
    console.log(`  Rot/Spd:  hdg=${testConfig.headingDeg}°, pitch=${testConfig.pitchDeg}°, roll=${testConfig.rollDeg}°, spd=${testConfig.speedMps} m/s`);
    console.log(`  AutoLand: method=${testConfig.method}, delay=${testConfig.engageDelaySec}s, landNow=${!!testConfig.landNow}`);
    console.log('--------------------------------------------------------------------');

    await cmd('nome-set-timescale', [String(timeScale)]);

    const startPayload = {
        ...testConfig,
        outputDir: TELEMETRY_DIR
    };

    const started = await cmd('vu-autoland-test-start', [JSON.stringify(startPayload)]);
    console.log(`  Spawned ${started.aircraftUniqueName} -> relEast=${started.parameters.relEastM}m, relNorth=${started.parameters.relNorthM}m, MSL=${started.parameters.spawnMslM}m`);

    let lastPhase = '';
    const wallDeadline = Date.now() + 90000;
    let finalStatus = null;

    while (Date.now() < wallDeadline) {
        await sleep(600);
        const st = await cmd('vu-autoland-test-status');
        if (!st || !st.hasActiveRun) {
            throw new Error(`Active run vanished unexpectedly for ${testConfig.testId}`);
        }
        if (st.phase !== lastPhase) {
            lastPhase = st.phase;
            console.log(`  [t=${st.elapsedSec.toFixed(1)}s] PHASE -> ${st.phase} | dist=${st.distToTd}m agl=${st.agl}m spd=${st.speed}m/s vs=${st.vs}m/s (af=${st.chosenAirfield || '-'})`);
        }
        if (st.done) {
            finalStatus = st;
            break;
        }
    }

    if (!finalStatus) {
        console.log('  Wall-clock timeout reached; stopping test...');
        await cmd('vu-autoland-test-stop');
        finalStatus = await cmd('vu-autoland-test-status');
    } else {
        // Destroy test aircraft cleanly so next test gets an empty runway
        await cmd('vu-autoland-test-stop');
    }

    const jsonPath = path.join(TELEMETRY_DIR, `${testConfig.testId}.json`);
    if (!fs.existsSync(jsonPath)) {
        throw new Error(`Expected telemetry JSON file not found at ${jsonPath}`);
    }

    const report = JSON.parse(fs.readFileSync(jsonPath, 'utf8').replace(/^\uFEFF/, ''));
    printReportAnalysis(report, jsonPath);
    return { report, jsonPath };
}

function printReportAnalysis(report, jsonPath) {
    const p = report.parameters;
    const s = report.summary;
    console.log(`\n  === TELEMETRY SUMMARY: ${p.testId} ===`);
    console.log(`  Outcome:           ${s.outcome} (${s.outcomeDetail})`);
    console.log(`  Chosen Airfield:   ${s.chosenAirfield} | Runway: ${s.chosenRunway || '-'} (len=${p.selectedRunwayLengthM}m, hdg=${p.selectedRunwayHeadingDeg}°)`);
    console.log(`  Timings:           engage=${s.engageTimeSec}s | TD=${s.touchdownTimeSec ?? '-'}s | stop=${s.stopTimeSec ?? '-'}s | flight=${s.flightTimeAfterEngageSec ?? '-'}s | rollout=${s.rolloutTimeSec ?? '-'}s`);
    console.log(`  Touchdown Metrics: spd=${s.touchdownSpeedMps ?? '-'} m/s | sink=${s.touchdownSinkRateMps ?? '-'} m/s | pitch=${s.touchdownPitchDeg ?? '-'}° | roll=${s.touchdownRollDeg ?? '-'}°`);
    console.log(`  Touchdown Pos:     alongTrack=${s.touchdownAlongTrackM ?? '-'}m | crossTrack=${s.touchdownCrossTrackM ?? '-'}m | onRunway=${s.touchdownOnRunway}`);
    console.log(`  Stop Metrics:      rolloutDist=${s.rolloutDistanceM ?? '-'}m | stopAlong=${s.stopAlongTrackM ?? '-'}m | stopCross=${s.stopCrossTrackM ?? '-'}m | onRunway=${s.stopOnRunway}`);
    console.log(`  Flight Envelope:   maxG=${s.maxGForce}G | maxBank=${s.maxBankDeg}° | maxAoA=${s.maxAoADeg}° | minAirSpd=${s.minAirborneSpeedMps}m/s | goArounds=${s.goAroundCount} | dmgRatio=${s.detachedPartRatio}`);
    console.log(`  Phase Transitions (${report.phaseTransitions.length}):`);
    for (const ev of report.phaseTransitions) {
        console.log(`    t=${ev.t.toFixed(2)}s: ${ev.from} -> ${ev.to} (dist=${ev.distToTd}m, along=${ev.alongTrack}m, cross=${ev.crossTrack}m, agl=${ev.agl}m, spd=${ev.speed}m/s, vs=${ev.vs}m/s)`);
    }

    // Print decimated trajectory table (~18 key checkpoints)
    const samples = report.samples || [];
    const stride = Math.max(1, Math.floor(samples.length / 18));
    console.log(`  Trajectory Snapshot (${samples.length} total samples, file: ${jsonPath}):`);
    console.log('    t(s)   phase       along(m) cross(m) agl(m) gsErr  fpa/cmd   spd/tgt   vs    pitch roll  thr  brk');
    for (let i = 0; i < samples.length; i += stride) {
        const x = samples[i];
        console.log(
            `    ${String(x.t.toFixed(1)).padStart(5)}  ` +
            `${String(x.phase).padEnd(10)} ` +
            `${String(x.alongTrack.toFixed(0)).padStart(8)} ` +
            `${String(x.crossTrack.toFixed(0)).padStart(8)} ` +
            `${String(x.agl.toFixed(0)).padStart(6)} ` +
            `${String((x.gsErr ?? 0).toFixed(0)).padStart(5)} ` +
            `${((x.fpa ?? 0).toFixed(1) + '/' + (x.cmdFpa ?? 0).toFixed(1)).padStart(9)} ` +
            `${(x.speed.toFixed(0) + '/' + x.tgtSpeed.toFixed(0)).padStart(8)} ` +
            `${x.vs.toFixed(1).padStart(6)} ` +
            `${x.pitch.toFixed(1).padStart(6)} ` +
            `${x.roll.toFixed(1).padStart(5)} ` +
            `${x.thr.toFixed(2).padStart(5)} ` +
            `${x.brk.toFixed(2).padStart(4)}`
        );
    }

    // Print detailed Flare -> Touchdown zoom (every sample from 2s before Flare through 2s into Rollout)
    const flareStartIdx = samples.findIndex((x) => x.phase === 'Flare');
    if (flareStartIdx >= 0) {
        const fromIdx = Math.max(0, flareStartIdx - 4);
        const rolloutIdx = samples.findIndex((x, idx) => idx > flareStartIdx && x.phase === 'Rollout');
        const toIdx = rolloutIdx >= 0 ? Math.min(samples.length - 1, rolloutIdx + 4) : Math.min(samples.length - 1, flareStartIdx + 24);
        console.log(`  Flare -> Touchdown Zoom (every 0.25s sample):`);
        console.log('    t(s)   phase       along(m) cross(m) agl(m)  fpa/cmd   spd    vs    pitch roll  thr  pCmd');
        for (let i = fromIdx; i <= toIdx; i++) {
            const x = samples[i];
            console.log(
                `    ${String(x.t.toFixed(2)).padStart(5)}  ` +
                `${String(x.phase).padEnd(10)} ` +
                `${String(x.alongTrack.toFixed(0)).padStart(8)} ` +
                `${String(x.crossTrack.toFixed(1)).padStart(8)} ` +
                `${String(x.agl.toFixed(1)).padStart(6)} ` +
                `${((x.fpa ?? 0).toFixed(1) + '/' + (x.cmdFpa ?? 0).toFixed(1)).padStart(9)} ` +
                `${x.speed.toFixed(1).padStart(5)} ` +
                `${x.vs.toFixed(2).padStart(6)} ` +
                `${x.pitch.toFixed(1).padStart(6)} ` +
                `${x.roll.toFixed(1).padStart(5)} ` +
                `${x.thr.toFixed(2).padStart(5)} ` +
                `${x.pCmd.toFixed(2).padStart(5)}`
            );
        }
    }
}

async function main() {
    fs.mkdirSync(TELEMETRY_DIR, { recursive: true });

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        console.log('Starting headless Nuclear Option server (Escalation, plugins enabled)...');
        await ctrl.start({
            missionName: 'Escalation',
            missionGroup: 'BuiltIn',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        console.log(`Mission running: ${ping.missionName} (units=${ping.unitCount})`);

        // 1. Discover airfields and their exact map headings
        const afResp = await cmd('vu-list-airfields');
        console.log(`Discovered ${afResp.count} airfields on map:`);
        for (const af of afResp.airfields) {
            const rwDesc = (af.runways || [])
                .filter((r) => r.landing)
                .map((r) => `${r.name}(len=${r.lengthM}m, hdg=${r.headingDeg}°${r.reversable ? '/' + r.reverseHeadingDeg + '°' : ''})`)
                .join(', ');
            console.log(`  - ${af.displayName} [${af.uniqueName}] (${af.faction}, elev=${af.elevationMsl}m, carrier=${af.isCarrier}): ${rwDesc || 'no landing runways'}`);
        }

        // Pick a clean non-carrier land airfield with a long runway (prefer Boscali / Maris / first suitable)
        const targetAf =
            afResp.airfields.find((a) => !a.isCarrier && (a.runways || []).some((r) => r.landing && r.lengthM >= 1200) && /Maris|Boscali|Feldspar|Agrapol/i.test(a.displayName)) ||
            afResp.airfields.find((a) => !a.isCarrier && (a.runways || []).some((r) => r.landing && r.lengthM >= 900));

        if (!targetAf) {
            throw new Error('No suitable land airfield found on map');
        }

        const primaryRunway = targetAf.runways
            .filter((r) => r.landing)
            .sort((a, b) => b.lengthM - a.lengthM)[0];
        const mapAirfieldHeading = primaryRunway.headingDeg;

        console.log(`\nSelected common airfield for BOTH Ifrit tests: "${targetAf.displayName}" (${targetAf.faction})`);
        console.log(`  Primary Runway: ${primaryRunway.name} | Length=${primaryRunway.lengthM}m | Map Heading=${mapAirfieldHeading}°`);

        // Test 1: High & Fast near-straight-in approach (Fast Landing, 2s spawn delay)
        const test1 = {
            testId: 'ifrit_test1_fast_straightin',
            aircraftType: 'Multirole1', // KR-67 Ifrit
            faction: targetAf.faction,
            airfield: targetAf.displayName,
            airfieldHeadingDeg: mapAirfieldHeading,
            relBehindRunway: 7500,
            relCrossRunway: 500,
            headingDeg: headingFromRelBehindCross(mapAirfieldHeading, 7500, 500),
            pitchDeg: 0,
            rollDeg: 0,
            speedMps: 210,
            altitudeAboveAirfield: 850,
            engageDelaySec: 2.0,
            method: 'Fast',
            landNow: false,
            forceAirbase: false,
            sampleIntervalSec: 0.25,
            maxDurationSec: 180
        };

        // Test 2: Off-axis oblique base-leg approach, lower & slower (Short Landing, 4s spawn delay) -> SAME AIRFIELD
        const test2 = {
            testId: 'ifrit_test2_short_oblique',
            aircraftType: 'Multirole1', // KR-67 Ifrit
            faction: targetAf.faction,
            airfield: targetAf.displayName,
            airfieldHeadingDeg: mapAirfieldHeading,
            relBehindRunway: 5200,
            relCrossRunway: -2100,
            headingDeg: headingFromRelBehindCross(mapAirfieldHeading, 5200, -2100),
            pitchDeg: -2,
            rollDeg: 8,
            speedMps: 155,
            altitudeAboveAirfield: 520,
            engageDelaySec: 4.0,
            method: 'Short',
            landNow: false,
            forceAirbase: false,
            sampleIntervalSec: 0.25,
            maxDurationSec: 200
        };

        const r1 = await runSingleTelemetryTest(test1, 3);
        const r2 = await runSingleTelemetryTest(test2, 3);

        console.log('\n====================================================================');
        console.log('SIDE-BY-SIDE IFRIT AUTO-LANDING COMPARISON');
        console.log('====================================================================');
        for (const { report } of [r1, r2]) {
            const s = report.summary;
            const p = report.parameters;
            console.log(
                `${p.testId.padEnd(28)} | ${s.outcome.padEnd(9)} | ${p.method.padEnd(5)} | ` +
                `flight=${String(s.flightTimeAfterEngageSec ?? '-').padStart(5)}s | ` +
                `tdSpd=${String(s.touchdownSpeedMps ?? '-').padStart(5)}m/s | ` +
                `sink=${String(s.touchdownSinkRateMps ?? '-').padStart(6)}m/s | ` +
                `cross=${String(s.touchdownCrossTrackM ?? '-').padStart(6)}m | ` +
                `rollout=${String(s.rolloutDistanceM ?? '-').padStart(5)}m | ` +
                `onRw=${s.touchdownOnRunway}/${s.stopOnRunway} | dmg=${s.detachedPartRatio}`
            );
        }

        const logs = await cmd('nome-get-logs');
        console.log(`\nUnity lastException: ${logs.lastException ? logs.lastException.message : 'none'}`);
    } finally {
        await ctrl.stop();
    }
}

main().catch((err) => {
    console.error('TELEMETRY TEST FAILED:', err);
    process.exit(1);
});
