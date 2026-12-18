#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createMcpServer, resolveIncludeAliases } = require('./server');

function printUsage() {
    console.error([
        'Usage:',
        '  node mcp/cli.js call <tool> [\'<jsonArgs>\'] [--no-aliases]',
        '  node mcp/cli.js script <ops.jsonl | -> [--continue-on-error] [--no-aliases]',
        '  node mcp/cli.js tools [--no-aliases]',
        '',
        'JSONL script line format:',
        '  {"tool":"nome_load_mission","args":{"missionPath":"..."}}',
        '  {"tool":"nome_query","args":{"path":"buildings[*]"}}'
    ].join('\n'));
}

async function createLocalClient({ includeAliases }) {
    const instance = createMcpServer({ includeAliases });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.server.connect(serverTransport);
    const client = new Client({ name: 'nome-mcp-cli', version: '3.0.0' }, { capabilities: {} });
    await client.connect(clientTransport);
    return {
        client,
        instance,
        async close() {
            try { await client.close(); } catch {}
            await instance.cleanup();
        }
    };
}

function parseToolResult(res) {
    const rawText = res?.content?.[0]?.text ?? '';
    if (res?.isError) {
        return { ok: false, error: rawText };
    }
    try {
        return { ok: true, result: JSON.parse(rawText) };
    } catch {
        return { ok: true, result: rawText };
    }
}

async function readAllStdin() {
    return new Promise((resolve, reject) => {
        const chunks = [];
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (c) => chunks.push(c));
        process.stdin.on('end', () => resolve(chunks.join('')));
        process.stdin.on('error', reject);
    });
}

async function runCli(argv = process.argv.slice(2)) {
    const flags = new Set(argv.filter((a) => a.startsWith('--')));
    const positional = argv.filter((a) => !a.startsWith('--'));
    const includeAliases = flags.has('--no-aliases')
        ? false
        : resolveIncludeAliases(undefined, argv, process.env);

    const mode = positional[0];
    if (!mode || mode === 'help' || flags.has('--help')) {
        printUsage();
        return mode === 'help' || flags.has('--help') ? 0 : 1;
    }

    const session = await createLocalClient({ includeAliases });
    try {
        if (mode === 'tools') {
            const list = await session.client.listTools();
            console.log(JSON.stringify({
                count: list.tools.length,
                includeAliases,
                tools: list.tools.map((t) => ({ name: t.name, title: t.title, description: t.description }))
            }, null, 2));
            return 0;
        }

        if (mode === 'call') {
            const toolName = positional[1];
            if (!toolName) {
                console.error('Error: missing <tool> name.');
                printUsage();
                return 1;
            }
            let args = {};
            if (positional[2]) {
                args = JSON.parse(positional[2]);
            }
            const rawRes = await session.client.callTool({ name: toolName, arguments: args });
            const parsed = parseToolResult(rawRes);
            console.log(JSON.stringify(parsed, null, 2));
            return parsed.ok ? 0 : 1;
        }

        if (mode === 'script') {
            const scriptTarget = positional[1];
            if (!scriptTarget) {
                console.error('Error: missing <ops.jsonl> file path (or "-" for stdin).');
                printUsage();
                return 1;
            }
            const continueOnErrorGlobal = flags.has('--continue-on-error');
            const content = scriptTarget === '-'
                ? await readAllStdin()
                : fs.readFileSync(path.resolve(scriptTarget), 'utf8');

            const lines = content
                .split(/\r?\n/)
                .map((l) => l.trim())
                .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('//'));

            let exitCode = 0;
            for (let i = 0; i < lines.length; i++) {
                let op;
                try {
                    op = JSON.parse(lines[i]);
                } catch (err) {
                    const out = { index: i, ok: false, error: `Invalid JSON on line ${i + 1}: ${err.message}` };
                    console.log(JSON.stringify(out));
                    exitCode = 1;
                    if (!continueOnErrorGlobal) break;
                    continue;
                }

                const tool = op.tool;
                const args = op.args || {};
                const continueOnError = continueOnErrorGlobal || Boolean(op.continueOnError);

                if (!tool || typeof tool !== 'string') {
                    const out = { index: i, ok: false, error: `Line ${i + 1} missing string "tool" field.` };
                    console.log(JSON.stringify(out));
                    exitCode = 1;
                    if (!continueOnError) break;
                    continue;
                }

                const rawRes = await session.client.callTool({ name: tool, arguments: args });
                const parsed = parseToolResult(rawRes);
                console.log(JSON.stringify({ index: i, tool, ...parsed }));
                if (!parsed.ok) {
                    exitCode = 1;
                    if (!continueOnError) break;
                }
            }
            return exitCode;
        }

        console.error(`Unknown subcommand "${mode}". Expected: call | script | tools.`);
        printUsage();
        return 1;
    } finally {
        await session.close();
    }
}

if (require.main === module) {
    runCli()
        .then((code) => process.exit(code))
        .catch((err) => {
            console.error(`CLI fatal error: ${err instanceof Error ? err.message : String(err)}`);
            process.exit(1);
        });
}

module.exports = { runCli, createLocalClient };
