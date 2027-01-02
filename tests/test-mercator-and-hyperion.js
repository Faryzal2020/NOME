const fs = require('fs');
const path = require('path');
const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17797;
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
    const angleOffsetRad = Math.atan2(-relCrossM, Math.max(relBehindM, 1));
    return normalizeHeading(airfieldHeadingDeg + (angleOffsetRad * 180) / Math.PI);
}

async function runSingleTelemetryTest(testConfig, timeScale = 3) {
    console.log('\n--------------------------------------------------------------------');
    console.log(`RUNNING TEST: ${testConfig.testId}`);
    console.log(`  Aircraft: ${testConfig.aircraftType} | Airfield: ${testConfig.airfield} (map hdg ${testConfig.airfieldHeadingDeg}°)`);
    console.log(`  Rel Pos:  behind=${testConfig.relBehindRunway}m, cross=${testConfig.relCrossRunway}m, alt=+${testConfig.altitudeAboveAirfield}m`);
    console.log(`  Rot/Spd:  hdg=${testConfig.headingDeg}°, pitch=${testConfig.pitchDeg}°, roll=${testConfig.rollDeg}°, spd=${testConfig.speedMps} m/s`);
    console.log(`  AutoLand: method=${testConfig.method}, delay=${testConfig.engageDelaySec}s, forceAirbase=${!!testConfig.forceAirbase}`);
    console.log('--------------------------------------------------------------------');

    await cmd('nome-set-timescale', [String(timeScale)]);

    const startPayload = {
        ...testConfig,
        outputDir: TELEMETRY_DIR
    };

    const started = await cmd('vu-autoland-test-start', [JSON.stringify(startPayload)]);
    console.log(`  Spawned ${started.aircraftUniqueName} (tailHook=${started.hasTailHook}) -> relEast=${started.parameters.relEastM}m, relNorth=${started.parameters.relNorthM}m, MSL=${started.parameters.spawnMslM}m`);

    let lastPhase = '';
    const wallDeadline = Date.now() + 110000;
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
    } else {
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
    const samples = report.samples || [];
    const revSamples = samples.filter((x) => x.rev).length;
    const revAirSamples = samples.filter((x) => x.rev && x.agl > 2).length;
    const revGroundSamples = samples.filter((x) => x.rev && x.agl <= 2).length;

    console.log(`\n  === TELEMETRY SUMMARY: ${p.testId} ===`);
    console.log(`  Aircraft:          ${p.aircraftName} (${p.aircraftType})`);
    console.log(`  Outcome:           ${s.outcome} (${s.outcomeDetail})`);
    console.log(`  Chosen Airfield:   ${s.chosenAirfield} | Runway: ${s.chosenRunway || '-'} (len=${p.selectedRunwayLengthM}m, hdg=${p.selectedRunwayHeadingDeg}°)`);
    console.log(`  Timings:           engage=${s.engageTimeSec}s | TD=${s.touchdownTimeSec ?? '-'}s | stop=${s.stopTimeSec ?? '-'}s | flight=${s.flightTimeAfterEngageSec ?? '-'}s | rollout=${s.rolloutTimeSec ?? '-'}s`);
    console.log(`  Touchdown Metrics: spd=${s.touchdownSpeedMps ?? '-'} m/s | sink=${s.touchdownSinkRateMps ?? '-'} m/s | pitch=${s.touchdownPitchDeg ?? '-'}° | roll=${s.touchdownRollDeg ?? '-'}°`);
    console.log(`  Touchdown Pos:     alongTrack=${s.touchdownAlongTrackM ?? '-'}m | crossTrack=${s.touchdownCrossTrackM ?? '-'}m | onRunway=${s.touchdownOnRunway}`);
    console.log(`  Stop Metrics:      rolloutDist=${s.rolloutDistanceM ?? '-'}m | stopAlong=${s.stopAlongTrackM ?? '-'}m | stopCross=${s.stopCrossTrackM ?? '-'}m | onRunway=${s.stopOnRunway}`);
    console.log(`  Flight Envelope:   maxG=${s.maxGForce}G | maxBank=${s.maxBankDeg}° | maxAoA=${s.maxAoADeg}° | minAirSpd=${s.minAirborneSpeedMps}m/s | goArounds=${s.goAroundCount} | dmgRatio=${s.detachedPartRatio}`);
    console.log(`  Reverse Thrust:    totalSamples=${revSamples} (inAir=${revAirSamples}, rollout=${revGroundSamples})`);
    console.log(`  Phase Transitions (${report.phaseTransitions.length}):`);
    for (const ev of report.phaseTransitions) {
        console.log(`    t=${ev.t.toFixed(2)}s: ${ev.from} -> ${ev.to} (dist=${ev.distToTd}m, along=${ev.alongTrack}m, cross=${ev.crossTrack}m, agl=${ev.agl}m, spd=${ev.speed}m/s, vs=${ev.vs}m/s)`);
    }

    const stride = Math.max(1, Math.floor(samples.length / 18));
    console.log(`  Trajectory Snapshot (${samples.length} total samples, file: ${jsonPath}):`);
    console.log('    t(s)   phase       along(m) cross(m) agl(m) gsErr  fpa/cmd   spd/tgt   vs    pitch roll  thr  brk rev');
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
            `${x.brk.toFixed(2).padStart(4)} ` +
            `${x.rev ? 'REV' : '   '}`
        );
    }

    // Zoom around final 4s before touchdown + 3s into rollout
    const tdIdx = samples.findIndex((x) => x.phase === 'Rollout');
    const flareIdx = samples.findIndex((x) => x.phase === 'Flare');
    const anchorIdx = flareIdx >= 0 ? flareIdx : (tdIdx >= 0 ? Math.max(0, tdIdx - 12) : -1);
    if (anchorIdx >= 0) {
        const fromIdx = Math.max(0, anchorIdx - 4);
        const toIdx = tdIdx >= 0 ? Math.min(samples.length - 1, tdIdx + 10) : Math.min(samples.length - 1, anchorIdx + 24);
        console.log(`  Final Approach / Flare -> Touchdown Zoom:`);
        console.log('    t(s)   phase       along(m) cross(m) agl(m)  fpa/cmd   spd    vs    pitch roll  thr  brk rev');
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
                `${x.brk.toFixed(2).padStart(4)} ` +
                `${x.rev ? 'REV' : '   '}`
            );
        }
    }
}

async function runMercatorTests() {
    console.log('\n====================================================================');
    console.log('PART 1: C-75 MERCATOR (CargoJet1) — 2 TESTS ON AGRAPOL AIRBASE');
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

        const afResp = await cmd('vu-list-airfields');
        const targetAf =
            afResp.airfields.find((a) => !a.isCarrier && /Agrapol/i.test(a.displayName)) ||
            afResp.airfields.find((a) => !a.isCarrier && (a.runways || []).some((r) => r.landing && r.lengthM >= 1500));

        const primaryRunway = targetAf.runways
            .filter((r) => r.landing)
            .sort((a, b) => b.lengthM - a.lengthM)[0];
        const mapHdg = primaryRunway.headingDeg;
        console.log(`Target Airfield: "${targetAf.displayName}" (${targetAf.faction}), ${primaryRunway.name}, len=${primaryRunway.lengthM}m, hdg=${mapHdg}°`);

        // Mercator Test 1: High straight-in, Fast Landing, 2s delay (tests heavy glideslope cap + reverse thrust!)
        const m1 = await runSingleTelemetryTest({
            testId: 'mercator_test1_fast_straightin',
            aircraftType: 'CargoJet1', // C-75 Mercator
            faction: targetAf.faction,
            airfield: targetAf.displayName,
            airfieldHeadingDeg: mapHdg,
            relBehindRunway: 9000,
            relCrossRunway: 450,
            headingDeg: headingFromRelBehindCross(mapHdg, 9000, 450),
            pitchDeg: 0,
            rollDeg: 0,
            speedMps: 175,
            altitudeAboveAirfield: 650,
            engageDelaySec: 2.0,
            method: 'Fast',
            landNow: false,
            forceAirbase: false,
            sampleIntervalSec: 0.25,
            maxDurationSec: 220
        }, 3);

        // Mercator Test 2: Oblique off-axis, Short Landing, 4s delay (tests heavy turn intercept + minimum touchdown speed + full reverse stop!)
        const m2 = await runSingleTelemetryTest({
            testId: 'mercator_test2_short_oblique',
            aircraftType: 'CargoJet1', // C-75 Mercator
            faction: targetAf.faction,
            airfield: targetAf.displayName,
            airfieldHeadingDeg: mapHdg,
            relBehindRunway: 7000,
            relCrossRunway: -2400,
            headingDeg: headingFromRelBehindCross(mapHdg, 7000, -2400),
            pitchDeg: -1,
            rollDeg: 6,
            speedMps: 140,
            altitudeAboveAirfield: 500,
            engageDelaySec: 4.0,
            method: 'Short',
            landNow: false,
            forceAirbase: false,
            sampleIntervalSec: 0.25,
            maxDurationSec: 240
        }, 3);

        const logs = await cmd('nome-get-logs');
        console.log(`Part 1 Unity lastException: ${logs.lastException ? logs.lastException.message : 'none'}`);
        return [m1, m2];
    } finally {
        await ctrl.stop();
    }
}

async function runHyperionIfritTest() {
    console.log('\n====================================================================');
    console.log('PART 2: KR-67 IFRIT (Multirole1) ON HYPERION FLEET CARRIER');
    console.log('====================================================================');

    const ctrl = new HeadlessServerController({ remotePort: PORT });
    try {
        await ctrl.start({
            missionName: 'Alkyon Simulator',
            missionGroup: 'User',
            enablePlugin: true
        });
        const ping = await waitForRunning();
        console.log(`Mission running: ${ping.missionName} (units=${ping.unitCount})`);

        const afResp = await cmd('vu-list-airfields');
        const carriers = afResp.airfields.filter((a) => a.isCarrier);
        console.log(`Discovered ${carriers.length} carrier airbase(s):`);
        for (const c of carriers) {
            const rwDesc = (c.runways || [])
                .map((r) => `${r.name}(len=${r.lengthM}m, hdg=${r.headingDeg}°, landing=${r.landing}, arrestor=${r.arrestor})`)
                .join(', ');
            console.log(`  - ${c.displayName} [${c.uniqueName}] (${c.faction}, elev=${c.elevationMsl}m): ${rwDesc}`);
        }

        // Pick the Hyperion carrier whose astern approach point has NO closer friendly airfield in the forward cone!
        const hyperions = carriers.filter(
            (c) => /Hyperion|FleetCarrier/i.test(c.displayName + ' ' + c.uniqueName) && (c.runways || []).some((r) => r.landing && r.arrestor)
        );
        if (hyperions.length === 0) {
            throw new Error('No Hyperion / arrestor carrier found in Alkyon Simulator');
        }

        const relBehind = 4600;
        const relCross = 250;

        function evaluateHyperionClearance(carrier) {
            const rw = carrier.runways.find((r) => r.landing && r.arrestor);
            const hdgRad = (rw.headingDeg * Math.PI) / 180;
            const fwdX = Math.sin(hdgRad), fwdZ = Math.cos(hdgRad);
            const rightX = Math.cos(hdgRad), rightZ = -Math.sin(hdgRad);
            const spawnX = rw.start.x - fwdX * relBehind + rightX * relCross;
            const spawnZ = rw.start.z - fwdZ * relBehind + rightZ * relCross;
            const distToCarrier = Math.hypot(rw.start.x - spawnX, rw.start.z - spawnZ);

            // Check if any OTHER friendly airfield is closer in front of the aircraft
            let closestOtherDist = Infinity;
            let closestOtherName = 'none';
            for (const ab of afResp.airfields) {
                if (ab.uniqueName === carrier.uniqueName) continue;
                if (ab.faction && carrier.faction && ab.faction !== carrier.faction) continue;
                if (!(ab.runways || []).some((r) => r.landing)) continue;
                const refPt = (ab.runways && ab.runways[0] && ab.runways[0].start) || ab.center;
                if (!refPt) continue;
                const dx = refPt.x - spawnX;
                const dz = refPt.z - spawnZ;
                const d = Math.hypot(dx, dz);
                // Bearing relative to aircraft heading (~deck heading)
                const dot = (dx * fwdX + dz * fwdZ) / Math.max(d, 1);
                const bearingDeg = Math.acos(Math.max(-1, Math.min(1, dot))) * 180 / Math.PI;
                if (bearingDeg <= 50 && d < closestOtherDist) {
                    closestOtherDist = d;
                    closestOtherName = ab.displayName;
                }
            }
            return { carrier, rw, distToCarrier, closestOtherDist, closestOtherName, clear: closestOtherDist > distToCarrier };
        }

        const evals = hyperions.map(evaluateHyperionClearance);
        for (const e of evals) {
            console.log(`  Hyperion candidate [${e.carrier.uniqueName}] (${e.carrier.faction}, hdg=${e.rw.headingDeg}°): dist=${Math.round(e.distToCarrier)}m, closestOtherAhead="${e.closestOtherName}" (${Number.isFinite(e.closestOtherDist) ? Math.round(e.closestOtherDist) + 'm' : 'none'}) -> clear=${e.clear}`);
        }

        const chosenEval = evals.find((e) => e.clear) || evals.sort((a, b) => b.closestOtherDist - a.closestOtherDist)[0];
        const hyperion = chosenEval.carrier;
        const arrestorRunway = chosenEval.rw;
        const deckHdg = arrestorRunway.headingDeg;
        console.log(`Selected Hyperion: "${hyperion.displayName}" [${hyperion.uniqueName}] (${hyperion.faction}), ${arrestorRunway.name}, len=${arrestorRunway.lengthM}m, deckHdg=${deckHdg}°, arrestor=${arrestorRunway.arrestor}, forceAirbase=${!chosenEval.clear}`);

        // Ifrit Carrier Trap Approach: 4600m astern along angled deck heading, +250m slight cross-track, 380m alt, 155 m/s, Short Landing, 2s delay
        const h1 = await runSingleTelemetryTest({
            testId: 'ifrit_hyperion_carrier_trap',
            aircraftType: 'Multirole1', // KR-67 Ifrit
            faction: hyperion.faction,
            airfield: hyperion.uniqueName,
            airfieldHeadingDeg: deckHdg,
            relBehindRunway: relBehind,
            relCrossRunway: relCross,
            headingDeg: headingFromRelBehindCross(deckHdg, relBehind, relCross),
            pitchDeg: 0,
            rollDeg: 0,
            speedMps: 155,
            altitudeAboveAirfield: 380,
            engageDelaySec: 2.0,
            method: 'Short',
            landNow: false,
            forceAirbase: !chosenEval.clear,
            sampleIntervalSec: 0.25,
            maxDurationSec: 180
        }, 3);

        const logs = await cmd('nome-get-logs');
        console.log(`Part 2 Unity lastException: ${logs.lastException ? logs.lastException.message : 'none'}`);
        return h1;
    } finally {
        await ctrl.stop();
    }
}

async function main() {
    fs.mkdirSync(TELEMETRY_DIR, { recursive: true });
    const hyperionOnly = process.argv.includes('--hyperion-only');
    const results = [];
    if (!hyperionOnly) {
        const [m1, m2] = await runMercatorTests();
        results.push(m1, m2);
    }
    const h1 = await runHyperionIfritTest();
    results.push(h1);

    console.log('\n====================================================================');
    console.log('SUMMARY: MERCATOR (x2) + IFRIT ON HYPERION');
    console.log('====================================================================');
    for (const { report } of results) {
        const s = report.summary;
        const p = report.parameters;
        const revCnt = (report.samples || []).filter((x) => x.rev).length;
        console.log(
            `${p.testId.padEnd(32)} | ${s.outcome.padEnd(9)} | ${p.method.padEnd(5)} | ` +
            `tdSpd=${String(s.touchdownSpeedMps ?? '-').padStart(5)}m/s | ` +
            `sink=${String(s.touchdownSinkRateMps ?? '-').padStart(6)}m/s | ` +
            `pitch=${String(s.touchdownPitchDeg ?? '-').padStart(5)}° | ` +
            `cross=${String(s.touchdownCrossTrackM ?? '-').padStart(6)}m | ` +
            `rollout=${String(s.rolloutDistanceM ?? '-').padStart(5)}m | ` +
            `onRw=${s.touchdownOnRunway}/${s.stopOnRunway} | rev=${revCnt} | dmg=${s.detachedPartRatio}`
        );
    }
}

main().catch((err) => {
    console.error('TEST SUITE FAILED:', err);
    process.exit(1);
});
