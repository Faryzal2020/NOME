const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startHttpMcpServer } = require('../mcp/http-server');

async function callJson(client, name, args = {}) {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content?.[0]?.text || '';
    if (res.isError) throw new Error(`Tool "${name}" failed: ${text}`);
    return JSON.parse(text);
}

async function main() {
    console.log('=== Phase 6 Acceptance: test-cli.js (CLI Batch & Streamable HTTP) ===');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nome-cli-test-'));
    const cliPath = path.resolve(__dirname, '..', 'mcp', 'cli.js');

    try {
        // 1. CLI `tools` in compat vs canonical (--no-aliases) mode
        const compatRun = spawnSync(process.execPath, [cliPath, 'tools'], { encoding: 'utf8' });
        assert.strictEqual(compatRun.status, 0, `cli tools failed: ${compatRun.stderr}`);
        const compatTools = JSON.parse(compatRun.stdout);
        assert.strictEqual(compatTools.count, 81, `Expected 81 compat tools, got ${compatTools.count}`);

        const canonRun = spawnSync(process.execPath, [cliPath, 'tools', '--no-aliases'], { encoding: 'utf8' });
        assert.strictEqual(canonRun.status, 0, `cli tools --no-aliases failed: ${canonRun.stderr}`);
        const canonTools = JSON.parse(canonRun.stdout);
        assert.strictEqual(canonTools.count, 49, `Expected 49 canonical tools, got ${canonTools.count}`);
        console.log(`1. PASS: CLI tools verified (compat=${compatTools.count}, canonical --no-aliases=${canonTools.count})`);

        // 2. One-shot `call`
        const callRun = spawnSync(process.execPath, [cliPath, 'call', 'no_bridge_commands'], { encoding: 'utf8' });
        assert.strictEqual(callRun.status, 0, `cli call failed: ${callRun.stderr}`);
        const callOut = JSON.parse(callRun.stdout);
        assert.strictEqual(callOut.ok, true);
        assert(callOut.result.count >= 35, 'Expected >= 35 allowlisted bridge commands');
        console.log(`2. PASS: CLI one-shot call verified (${callOut.result.count} allowlisted commands)`);

        // 3. Stateful JSONL `script` chaining create -> ops -> patch -> save(dryRun) -> save -> assert
        const savedMissionPath = path.join(tmpDir, 'CliMission', 'CliMission.json');
        const opsFile = path.join(tmpDir, 'ops.jsonl');
        const scriptLines = [
            { tool: 'nome_create_mission', args: { name: 'CliMission', mapKey: { Type: 'GameWorldPrefab', Path: 'Heartland' } } },
            {
                tool: 'nome_ops',
                args: {
                    ops: [
                        { op: 'insert', path: 'airbases', value: { UniqueName: 'Base_A', faction: 'Boscali', CaptureRange: 2000, Center: { x: 0, y: 0, z: 0 } } },
                        { op: 'insert', path: 'buildings', value: { UniqueName: 'Factory_A', type: 'Factory1', faction: 'Boscali', Airbase: null, globalPosition: { x: 100, y: 5, z: 100 } } }
                    ]
                }
            },
            {
                tool: 'nome_patch',
                args: {
                    selector: { path: 'buildings[*]', where: { UniqueName: 'Factory_A' } },
                    patch: { Airbase: 'Base_A' }
                }
            },
            { tool: 'nome_save_mission', args: { targetPath: savedMissionPath, dryRun: true } },
            { tool: 'nome_save_mission', args: { targetPath: savedMissionPath } },
            {
                tool: 'nome_assert',
                args: {
                    query: { path: 'buildings[*]', where: { Airbase: 'Base_A' }, project: ['UniqueName'] },
                    expect: { count: 1, containsAll: ['Factory_A'] }
                }
            }
        ];
        fs.writeFileSync(opsFile, scriptLines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');

        const scriptRun = spawnSync(process.execPath, [cliPath, 'script', opsFile, '--no-aliases'], { encoding: 'utf8' });
        assert.strictEqual(scriptRun.status, 0, `cli script failed:\nSTDOUT:\n${scriptRun.stdout}\nSTDERR:\n${scriptRun.stderr}`);
        const outLines = scriptRun.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
        assert.strictEqual(outLines.length, scriptLines.length);
        assert(outLines.every((o) => o.ok === true), `Expected all script steps ok: ${JSON.stringify(outLines)}`);
        assert.strictEqual(outLines[5].result.passed, true);
        assert(fs.existsSync(savedMissionPath), 'CLI script must persist mission file to disk');
        console.log('3. PASS: Stateful CLI JSONL script executed end-to-end with --no-aliases');

        // 4. Streamable HTTP daemon round-trip & shared mission state across 2 sessions
        const httpSrv = await startHttpMcpServer({ port: 0, host: '127.0.0.1', includeAliases: false });
        try {
            // Check /health
            const healthRes = await fetch(httpSrv.healthUrl);
            assert.strictEqual(healthRes.status, 200);
            const healthBody = await healthRes.json();
            assert.strictEqual(healthBody.ok, true);
            assert.strictEqual(healthBody.includeAliases, false);

            // Session 1 loads the mission saved by CLI script
            const c1 = new Client({ name: 'http-client-1', version: '3.0.0' }, { capabilities: {} });
            const t1 = new StreamableHTTPClientTransport(new URL(httpSrv.url));
            await c1.connect(t1);
            const tools1 = await c1.listTools();
            assert.strictEqual(tools1.tools.length, 49, 'HTTP canonical server should expose 49 tools');
            await callJson(c1, 'nome_load_mission', { missionPath: savedMissionPath });
            await c1.close();

            // Session 2 queries the SAME mission already loaded in the daemon process!
            const c2 = new Client({ name: 'http-client-2', version: '3.0.0' }, { capabilities: {} });
            const t2 = new StreamableHTTPClientTransport(new URL(httpSrv.url));
            await c2.connect(t2);
            const q2 = await callJson(c2, 'nome_query', { path: 'buildings[*]', project: ['UniqueName', 'Airbase'] });
            assert.strictEqual(q2.total, 1);
            assert.strictEqual(q2.items[0].UniqueName, 'Factory_A');
            assert.strictEqual(q2.items[0].Airbase, 'Base_A');
            await c2.close();

            console.log(`4. PASS: Streamable HTTP daemon verified on ${httpSrv.url} (shared state across sessions)`);
        } finally {
            await httpSrv.close();
        }

        console.log('ALL CLI & STREAMABLE HTTP TESTS PASSED!');
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

main().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});
