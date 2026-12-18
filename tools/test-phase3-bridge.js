const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { HeadlessServerController } = require('../mcp/remote-commands-client');

async function main() {
    const port = 17780;
    const encyclopediaOut = path.resolve(__dirname, '..', 'schemas', 'encyclopedia.json');
    const ctrl = new HeadlessServerController({ remotePort: port });

    console.log(`Starting headless Nuclear Option with NomeBridgePlugin on port ${port}...`);
    try {
        const started = await ctrl.start({
            missionGroup: 'BuiltIn',
            missionName: 'Escalation',
            enablePlugin: true,
            readyTimeoutMs: 60000
        });
        console.log('Server ready:', started);

        // Wait for plugin to register nome-* commands AND GameWorld mission to finish loading
        let pingRes = null;
        for (let i = 0; i < 40; i++) {
            pingRes = await ctrl.command('nome-ping');
            if (pingRes.ok && pingRes.body && pingRes.body.encyclopediaLoaded && pingRes.body.isRunning && pingRes.body.unitCount > 0) {
                break;
            }
            await new Promise((r) => setTimeout(r, 1500));
        }
        console.log('nome-ping:', pingRes);
        assert.strictEqual(pingRes.ok, true, `nome-ping failed: ${JSON.stringify(pingRes)}`);
        assert.strictEqual(pingRes.body.isRunning, true, `Mission did not reach isRunning=true: ${JSON.stringify(pingRes.body)}`);

        // 1. Export Encyclopedia
        const encRes = await ctrl.command('nome-export-encyclopedia', [encyclopediaOut], 15000);
        console.log('nome-export-encyclopedia:', encRes);
        assert.strictEqual(encRes.ok, true, 'Encyclopedia export should succeed');
        assert(fs.existsSync(encyclopediaOut), 'encyclopedia.json must exist');

        // 2. Get mission state & check LoadErrors
        const stateRes = await ctrl.command('nome-get-state');
        console.log('nome-get-state (summary):', {
            ok: stateRes.ok,
            isRunning: stateRes.body?.isRunning,
            missionName: stateRes.body?.missionName,
            unitCount: stateRes.body?.unitCount,
            activeObjectivesCount: stateRes.body?.activeObjectives?.length,
            allObjectivesCount: stateRes.body?.allObjectives?.length,
            loadErrors: stateRes.body?.loadErrors?.errorAndExceptionsCount
        });
        assert.strictEqual(stateRes.ok, true, 'nome-get-state should succeed');

        // 3. List units
        const unitsRes = await ctrl.command('nome-list-units', ['*', '*', '5']);
        console.log('nome-list-units:', {
            ok: unitsRes.ok,
            totalUnits: unitsRes.body?.totalUnits,
            returned: unitsRes.body?.returned,
            sample: unitsRes.body?.units?.slice(0, 2)
        });
        assert.strictEqual(unitsRes.ok, true, 'nome-list-units should succeed');

        // 4. Spawn a vehicle from exported Encyclopedia, verify, then destroy it!
        const encData = JSON.parse(fs.readFileSync(encyclopediaOut, 'utf8'));
        const sampleVehicle = encData.vehicles[0];
        assert(sampleVehicle && sampleVehicle.jsonKey, 'Expected at least 1 vehicle in Encyclopedia');
        const spawnName = 'NOME_TEST_UNIT_01';
        const spawnRes = await ctrl.command('nome-spawn-unit', [
            sampleVehicle.jsonKey, 'Boscali', '0', '200', '0', spawnName
        ]);
        console.log('nome-spawn-unit:', spawnRes);
        assert.strictEqual(spawnRes.ok, true, `nome-spawn-unit failed: ${JSON.stringify(spawnRes)}`);

        await new Promise((r) => setTimeout(r, 1000));

        const destroyRes = await ctrl.command('nome-destroy-unit', [spawnName]);
        console.log('nome-destroy-unit:', destroyRes);
        assert.strictEqual(destroyRes.ok, true, `nome-destroy-unit failed: ${JSON.stringify(destroyRes)}`);

        // 5. Check timescale
        const tsRes = await ctrl.command('nome-set-timescale', ['2.0']);
        console.log('nome-set-timescale:', tsRes);
        assert.strictEqual(tsRes.ok, true);
        assert.strictEqual(tsRes.body.timeScale, 2.0);

        // 6. Check event log (should have unit_spawned + unit_disabled!)
        const eventsRes = await ctrl.command('nome-get-events');
        console.log('nome-get-events:', {
            ok: eventsRes.ok,
            count: eventsRes.body?.count,
            recent: eventsRes.body?.events?.slice(-5)
        });
        assert.strictEqual(eventsRes.ok, true);
        assert(eventsRes.body.events.some((e) => e.type === 'unit_spawned' && e.name === spawnName), 'Expected unit_spawned event');
        assert(eventsRes.body.events.some((e) => e.type === 'unit_disabled' && e.name === spawnName), 'Expected unit_disabled event');

        console.log('\nPHASE 3 BRIDGE PLUGIN LIVE TEST PASSED!');
    } catch (err) {
        console.error('\nPHASE 3 LIVE TEST FAILED:', err.message);
        const tail = ctrl.readLogTail(3000);
        if (tail) console.error('\n--- Server Log Tail ---\n' + tail);
        process.exitCode = 1;
    } finally {
        console.log('Stopping headless server...');
        await ctrl.stop({ cleanupTemp: true });
        console.log('Stopped cleanly.');
    }
}

main();
