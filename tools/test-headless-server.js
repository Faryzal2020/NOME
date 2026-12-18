const assert = require('assert');
const { HeadlessServerController } = require('../mcp/remote-commands-client');

async function main() {
    const port = 17779; // Use non-default port so we never collide with a user server
    const ctrl = new HeadlessServerController({ remotePort: port });

    console.log(`Starting headless Nuclear Option dedicated server on remote port ${port}...`);
    try {
        const started = await ctrl.start({
            missionGroup: 'BuiltIn',
            missionName: 'Escalation',
            readyTimeoutMs: 60000
        });
        console.log('Server ready:', started);

        // Give the mission a couple seconds to finish loading
        await new Promise((r) => setTimeout(r, 4000));

        const missionRes = await ctrl.command('get-mission');
        console.log('get-mission:', missionRes);
        assert.strictEqual(missionRes.ok, true, 'get-mission should succeed');

        const timeRes = await ctrl.command('get-mission-time');
        console.log('get-mission-time:', timeRes);
        assert.strictEqual(timeRes.ok, true, 'get-mission-time should succeed');

        const rotRes = await ctrl.command('get-mission-rotation');
        console.log('get-mission-rotation:', rotRes);
        assert.strictEqual(rotRes.ok, true, 'get-mission-rotation should succeed');

        const playersRes = await ctrl.command('get-player-list');
        console.log('get-player-list:', playersRes);
        assert.strictEqual(playersRes.ok, true, 'get-player-list should succeed');

        const tacviewRes = await ctrl.command('get-tacview-status');
        console.log('get-tacview-status:', tacviewRes);
        assert.strictEqual(tacviewRes.ok, true, 'get-tacview-status should succeed');

        console.log('\nPHASE 2 HEADLESS SERVER SMOKE TEST PASSED!');
    } catch (err) {
        console.error('\nPHASE 2 SMOKE TEST FAILED:', err.message);
        const tail = ctrl.readLogTail(3000);
        if (tail) {
            console.error('\n--- Server Log Tail ---\n' + tail);
        }
        process.exitCode = 1;
    } finally {
        console.log('Stopping headless server...');
        await ctrl.stop({ cleanupTemp: true });
        console.log('Stopped cleanly.');
    }
}

main();
