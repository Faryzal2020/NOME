const { HeadlessServerController, sendRemoteCommand } = require('../mcp/remote-commands-client');

const PORT = 17794;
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
    console.log('=== Jamming Uptime & Idle-Reason Diagnostic Audit ===');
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
        const boscali = st0.factions.find((f) => f.name === 'Boscali') || st0.factions[0];
        const primeva = st0.factions.find((f) => f.name === 'Primeva');
        console.log('Primeva radar-equipped units:');
        for (const r of (primeva?.radarUnits || [])) {
            console.log(`  key=${r.key} name="${r.name}" type=${r.type} count=${r.count} emitting=${r.emitting} wsCount=${r.wsCount} maxAmmo=${r.maxAmmo}`);
        }

        const rMed = await cmd('airsupport-request', [boscali.name, 'EW', 'JamEw', 'Auto', '1', 'ScrambleOnly', 'Jammer']);
        const rAlk = await cmd('airsupport-request', [boscali.name, 'Specific', 'JamEw', 'Auto', '1', 'ScrambleOnly', 'FastBomber1', 'Jammer']);
        console.log('Medusa req:', rMed.message);
        console.log('Alkyon req:', rAlk.message);

        await cmd('nome-set-timescale', ['3']);
        let spedUp = false;

        for (let step = 1; step <= 48; step++) {
            await sleep(2500);
            const st = await cmd('airsupport-status');
            const fac = st.factions.find((f) => f.name === boscali.name);
            const dets = fac.ticketDetails || [];
            const dMed = dets.find((d) => d.ticketId === rMed.ticketId);
            const dAlk = dets.find((d) => d.ticketId === rAlk.ticketId);

            if (!spedUp && (dMed?.assigned?.[0]?.alt > 50 || dAlk?.assigned?.[0]?.alt > 50)) {
                spedUp = true;
                await cmd('nome-set-timescale', ['4']);
            }

            const fmt = (d) => {
                if (!d) return 'none';
                const a = (d.assigned || [])[0];
                const up = `${d.jamActiveSamples}/${d.jamOpportunitySamples}(${d.jamUptimePct}%,pod=${d.jamPodUtilPct}%)`;
                if (!a) return `dead up=${up} ticks=${d.jamTicksDelivered}`;
                return `${a.key}(alt=${a.alt}m atk=${a.attackMode} tgt=${a.currentTarget || '-'}@${a.targetDist}m inRng=${d.lastInRangeJammable} pods=${a.jamPodsActive}/${a.jamPodsTotal} up=${up} idle=${d.lastJamIdleReason || '-'} last=${d.lastJammedTarget || '-'})`;
            };

            console.log(`  [step ${step}] Med: ${fmt(dMed)} | Alk: ${fmt(dAlk)}`);
        }

        const stEnd = await cmd('airsupport-status');
        const facEnd = stEnd.factions.find((f) => f.name === boscali.name);
        for (const d of facEnd.ticketDetails || []) {
            console.log(`\n=== FINAL REPORT: ${d.callsign} (${d.aircraftSummary}) ===`);
            console.log(`  Uptime: ${d.jamActiveSamples}/${d.jamOpportunitySamples} samples (${d.jamUptimePct}%) | Pod Utilization: ${d.jamPodUtilPct}%`);
            console.log(`  Total Jam Ticks: ${d.jamTicksDelivered} | Total Jam Amount: ${d.totalJamAmount}`);
            console.log(`  Idle Reasons:`, JSON.stringify(d.jamIdleReasons, null, 2));
            console.log(`  Jammed Targets:`, JSON.stringify(d.jammedTargetCounts, null, 2));
        }
    } finally {
        await ctrl.stop();
    }
}

run().catch((err) => {
    console.error('FAIL:', err);
    process.exit(1);
});
