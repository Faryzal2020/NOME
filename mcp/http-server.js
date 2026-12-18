#!/usr/bin/env node
const crypto = require('crypto');
const express = require('express');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { SchemaRegistry } = require('./schema-registry');
const { MissionBridge } = require('./mission-bridge');
const { createMcpServer, resolveIncludeAliases } = require('./server');

function parseCliOptions(argv = process.argv.slice(2)) {
    let port = Number(process.env.NOME_MCP_PORT) || 7780;
    let host = process.env.NOME_MCP_HOST || '127.0.0.1';
    for (let i = 0; i < argv.length; i++) {
        if ((argv[i] === '--port' || argv[i] === '-p') && argv[i + 1]) {
            port = Number(argv[i + 1]);
            i++;
        } else if (argv[i] === '--host' && argv[i + 1]) {
            host = argv[i + 1];
            i++;
        }
    }
    const includeAliases = resolveIncludeAliases(undefined, argv, process.env);
    return { port, host, includeAliases };
}

/**
 * Create and start a persistent Streamable HTTP MCP daemon backed by one shared
 * MissionBridge and HeadlessServerController reference per daemon process.
 */
async function startHttpMcpServer({
    port = 7780,
    host = '127.0.0.1',
    includeAliases = true,
    schemaRegistry = new SchemaRegistry(),
    bridge = null
} = {}) {
    const sharedBridge = bridge || new MissionBridge({ schemaRegistry });
    const headlessRef = { current: null };
    const sessions = new Map(); // sessionId -> { transport, instance }

    const app = express();
    app.use(express.json({ limit: '16mb' }));

    app.get('/health', (_req, res) => {
        res.json({
            ok: true,
            name: 'nome-mission-bridge',
            version: '3.0.0',
            transport: 'streamable-http',
            includeAliases,
            activeSessions: sessions.size,
            missionLoaded: Boolean(sharedBridge.mission),
            missionName: sharedBridge.missionName,
            missionPath: sharedBridge.missionPath,
            dirty: sharedBridge.dirty,
            headlessRunning: Boolean(headlessRef.current && headlessRef.current.proc)
        });
    });

    app.all('/mcp', async (req, res) => {
        try {
            const sessionId = req.headers['mcp-session-id'];
            if (sessionId && sessions.has(sessionId)) {
                const entry = sessions.get(sessionId);
                await entry.transport.handleRequest(req, res, req.body);
                return;
            }

            if (req.method === 'POST' && !sessionId) {
                const instance = createMcpServer({
                    schemaRegistry,
                    bridge: sharedBridge,
                    headlessRef,
                    includeAliases
                });
                const transport = new StreamableHTTPServerTransport({
                    sessionIdGenerator: () => crypto.randomUUID(),
                    onsessioninitialized: (sid) => {
                        sessions.set(sid, { transport, instance });
                    }
                });
                transport.onclose = () => {
                    if (transport.sessionId) {
                        sessions.delete(transport.sessionId);
                    }
                };
                await instance.server.connect(transport);
                await transport.handleRequest(req, res, req.body);
                return;
            }

            res.status(400).json({
                jsonrpc: '2.0',
                error: { code: -32000, message: 'Bad Request: missing or unknown mcp-session-id.' },
                id: null
            });
        } catch (err) {
            if (!res.headersSent) {
                res.status(500).json({
                    jsonrpc: '2.0',
                    error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
                    id: null
                });
            }
        }
    });

    const httpServer = await new Promise((resolve, reject) => {
        const srv = app.listen(port, host, () => resolve(srv));
        srv.once('error', reject);
    });

    const actualPort = httpServer.address().port;

    async function close() {
        for (const { transport } of sessions.values()) {
            try { await transport.close(); } catch {}
        }
        sessions.clear();
        if (headlessRef.current) {
            try { await headlessRef.current.stop({ cleanupTemp: true }); } catch {}
            headlessRef.current = null;
        }
        await new Promise((resolve) => httpServer.close(() => resolve()));
    }

    return {
        app,
        httpServer,
        port: actualPort,
        host,
        url: `http://${host}:${actualPort}/mcp`,
        healthUrl: `http://${host}:${actualPort}/health`,
        bridge: sharedBridge,
        schemaRegistry,
        headlessRef,
        close
    };
}

if (require.main === module) {
    const opts = parseCliOptions();
    startHttpMcpServer(opts)
        .then((srv) => {
            console.error(
                `NOME MCP Streamable HTTP Server listening on ${srv.url} ` +
                `(health: ${srv.healthUrl}, aliases=${opts.includeAliases ? 'compat' : 'off'})`
            );
            const shutdown = async () => {
                await srv.close();
                process.exit(0);
            };
            process.on('SIGINT', shutdown);
            process.on('SIGTERM', shutdown);
        })
        .catch((err) => {
            console.error('NOME MCP HTTP Server fatal error:', err);
            process.exit(1);
        });
}

module.exports = { startHttpMcpServer, parseCliOptions };
