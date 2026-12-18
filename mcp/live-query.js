const { parsePath, executeQuery } = require('./query-engine');

/**
 * Canonical allowlist of Nuclear Option ServerRemoteCommands (built-in + NomeBridgePlugin v0.3.0).
 * Read-only commands are permitted by default via `no_call`; mutating commands require `allowMutate: true`.
 */
const BRIDGE_COMMANDS = [
    // Built-in Nuclear Option DefaultServerCommands (15)
    { name: 'get-server-id', source: 'builtin', readOnly: true, argsHint: '', description: 'Get dedicated server ID' },
    { name: 'get-mission', source: 'builtin', readOnly: true, argsHint: '', description: 'Get current loaded mission key' },
    { name: 'get-mission-time', source: 'builtin', readOnly: true, argsHint: '', description: 'Get current mission time and max time' },
    { name: 'set-time-remaining', source: 'builtin', readOnly: false, argsHint: '<seconds>', description: 'Set mission time remaining' },
    { name: 'set-next-mission', source: 'builtin', readOnly: false, argsHint: '<group> <name>', description: 'Queue next mission' },
    { name: 'get-mission-rotation', source: 'builtin', readOnly: true, argsHint: '', description: 'Get configured mission rotation' },
    { name: 'set-mission-rotation', source: 'builtin', readOnly: false, argsHint: '<json>', description: 'Replace mission rotation' },
    { name: 'clear-next-mission', source: 'builtin', readOnly: false, argsHint: '', description: 'Clear queued next mission' },
    { name: 'get-player-list', source: 'builtin', readOnly: true, argsHint: '', description: 'List connected players' },
    { name: 'send-chat-message', source: 'builtin', readOnly: false, argsHint: '<message>', description: 'Broadcast chat message to server' },
    { name: 'reload-config', source: 'builtin', readOnly: false, argsHint: '', description: 'Reload DedicatedServerConfig.json' },
    { name: 'get-tacview-status', source: 'builtin', readOnly: true, argsHint: '', description: 'Get Tacview recording status and output file path' },
    { name: 'start-tacview', source: 'builtin', readOnly: false, argsHint: '', description: 'Start Tacview ACMI recording' },
    { name: 'stop-tacview', source: 'builtin', readOnly: false, argsHint: '', description: 'Stop Tacview ACMI recording' },
    { name: 'update-ready', source: 'builtin', readOnly: true, argsHint: '', description: 'Check dedicated server update readiness' },

    // NomeBridgePlugin v0.3.0 custom commands (24)
    { name: 'nome-ping', source: 'plugin', readOnly: true, argsHint: '', description: 'Plugin/mission/unit/encyclopedia health & status' },
    { name: 'nome-export-encyclopedia', source: 'plugin', readOnly: false, argsHint: '<outputJsonPath>', description: 'Export live Encyclopedia catalog to JSON' },
    { name: 'nome-export-map-airbases', source: 'plugin', readOnly: false, argsHint: '<outputJsonPath>', description: 'Export built-in airbases of loaded map into schemas/maps.json' },
    { name: 'nome-get-state', source: 'plugin', readOnly: true, argsHint: '', description: 'Mission state, LoadErrors, missionStartStatus, lastException, objectives' },
    { name: 'nome-get-events', source: 'plugin', readOnly: true, argsHint: '[clear]', description: 'Chronological objective and unit runtime event log' },
    { name: 'nome-get-logs', source: 'plugin', readOnly: true, argsHint: '[jsonQuery]', description: 'Captured Unity Error/Exception/Assert ring buffer' },
    { name: 'nome-list-commands', source: 'plugin', readOnly: true, argsHint: '', description: 'List all registered NOME plugin commands' },
    { name: 'nome-list-units', source: 'plugin', readOnly: true, argsHint: '[jsonQuery]', description: 'Query live UnitRegistry units with filters and pagination' },
    { name: 'nome-spawn-unit', source: 'plugin', readOnly: false, argsHint: '<typeJsonKey> <faction> <x> <y> <z> [uniqueName]', description: 'Spawn live unit into running mission' },
    { name: 'nome-destroy-unit', source: 'plugin', readOnly: false, argsHint: '<uniqueName>', description: 'Disable/destroy live unit by UniqueName' },
    { name: 'nome-set-timescale', source: 'plugin', readOnly: false, argsHint: '<0.1..10.0>', description: 'Set Unity Time.timeScale' },
    { name: 'nome-trigger-objective', source: 'plugin', readOnly: false, argsHint: '<start|complete|stop> <uniqueName>', description: 'Force-start, complete, or stop a live objective' },
    { name: 'nome-trigger-outcome', source: 'plugin', readOnly: false, argsHint: '<uniqueName>', description: 'Manually trigger a live outcome' },
    { name: 'nome-start-mission', source: 'plugin', readOnly: false, argsHint: '', description: 'Invoke MissionManager.StartMission()' },
    { name: 'nome-restart-mission', source: 'plugin', readOnly: false, argsHint: '', description: 'Invoke MissionManager.RestartMission()' },
    { name: 'nome-list-airbases', source: 'plugin', readOnly: true, argsHint: '[faction|*]', description: 'List live Airbase instances including attachedBuildings' },
    { name: 'nome-get-airbase-layout', source: 'plugin', readOnly: true, argsHint: '[airbase|*]', description: 'Get live airbase runways, OBBs, taxiways, hangars, buildings' },
    { name: 'nome-list-maps', source: 'plugin', readOnly: true, argsHint: '', description: 'List valid MapKeys and loaded map bounds/seaLevel/road counts' },
    { name: 'nome-sample-terrain', source: 'plugin', readOnly: true, argsHint: '<jsonPairs>', description: 'Batch sample terrain elevation, slope, water, runway/road flags' },
    { name: 'nome-check-placement', source: 'plugin', readOnly: true, argsHint: '<jsonRequest>', description: 'Physics OverlapBox + flatness + exclusion clearance check' },
    { name: 'nome-find-clear-ground', source: 'plugin', readOnly: true, argsHint: '<jsonRequest>', description: 'Find verified collision-free ground placement coordinates' },
    { name: 'nome-list-roads', source: 'plugin', readOnly: true, argsHint: '[jsonQuery]', description: 'Query map roads or naval seaLanes' },
    { name: 'nome-find-nearest-road', source: 'plugin', readOnly: true, argsHint: '<x> <z> [seaLanes]', description: 'Project (x,z) onto nearest road with tangent heading' },
    { name: 'nome-find-road-path', source: 'plugin', readOnly: true, argsHint: '<jsonRequest>', description: 'Run RoadPathfinder for waypoints and convoy slots' }
];

const BRIDGE_COMMAND_MAP = new Map(BRIDGE_COMMANDS.map((c) => [c.name, c]));

const LIVE_QUERY_ROOTS = new Set(['state', 'units', 'airbases', 'objectives', 'events', 'logs', 'maps', 'roads']);

/**
 * Fetch all live units via chunked pagination so missions with 1,000+ units (e.g., Escalation)
 * stay safely below Nuclear Option's 131,027-byte TCP send buffer and 1,000-item clamp.
 */
async function fetchAllLiveUnitsPaged(ctrl, pageSize = 400) {
    const allUnits = [];
    let offset = 0;
    let guard = 0;
    while (guard < 50) {
        guard++;
        const payload = JSON.stringify({
            includeDisabled: true,
            offset,
            limit: pageSize
        });
        const res = await ctrl.command('nome-list-units', [payload], 10000);
        if (!res.ok) throw new Error(`nome-list-units failed (${res.statusName}): ${res.rawBody}`);
        const batch = Array.isArray(res.body?.units) ? res.body.units : [];
        allUnits.push(...batch);
        if (!res.body?.hasMore || batch.length === 0) break;
        offset += batch.length;
    }
    return allUnits;
}

/**
 * Fetch the live runtime dataset required by a `no_query` root segment.
 */
async function fetchLiveRoot(ctrl, rootKey) {
    if (!LIVE_QUERY_ROOTS.has(rootKey)) {
        throw new Error(`Unsupported live query root "${rootKey}". Valid roots: ${[...LIVE_QUERY_ROOTS].join(', ')}.`);
    }

    if (rootKey === 'state') {
        const res = await ctrl.command('nome-get-state', [], 8000);
        if (!res.ok) throw new Error(`nome-get-state failed (${res.statusName}): ${res.rawBody}`);
        return { state: res.body };
    }

    if (rootKey === 'units') {
        const units = await fetchAllLiveUnitsPaged(ctrl, 400);
        return { units };
    }

    if (rootKey === 'airbases') {
        const res = await ctrl.command('nome-list-airbases', ['*'], 10000);
        if (!res.ok) throw new Error(`nome-list-airbases failed (${res.statusName}): ${res.rawBody}`);
        return { airbases: Array.isArray(res.body?.airbases) ? res.body.airbases : [] };
    }

    if (rootKey === 'objectives') {
        const res = await ctrl.command('nome-get-state', [], 8000);
        if (!res.ok) throw new Error(`nome-get-state failed (${res.statusName}): ${res.rawBody}`);
        return { objectives: Array.isArray(res.body?.allObjectives) ? res.body.allObjectives : [] };
    }

    if (rootKey === 'events') {
        const res = await ctrl.command('nome-get-events', [], 8000);
        if (!res.ok) throw new Error(`nome-get-events failed (${res.statusName}): ${res.rawBody}`);
        return { events: Array.isArray(res.body?.events) ? res.body.events : [] };
    }

    if (rootKey === 'logs') {
        const res = await ctrl.command('nome-get-logs', [JSON.stringify({ tail: 500 })], 8000);
        if (!res.ok) throw new Error(`nome-get-logs failed (${res.statusName}): ${res.rawBody}`);
        return { logs: Array.isArray(res.body?.logs) ? res.body.logs : [] };
    }

    if (rootKey === 'maps') {
        const res = await ctrl.command('nome-list-maps', [], 8000);
        if (!res.ok) throw new Error(`nome-list-maps failed (${res.statusName}): ${res.rawBody}`);
        return { maps: Array.isArray(res.body?.maps) ? res.body.maps : [] };
    }

    if (rootKey === 'roads') {
        const res = await ctrl.command('nome-list-roads', [JSON.stringify({ limit: 300 })], 10000);
        if (!res.ok) throw new Error(`nome-list-roads failed (${res.statusName}): ${res.rawBody}`);
        return { roads: Array.isArray(res.body?.roads) ? res.body.roads : [] };
    }

    return {};
}

/**
 * Execute a Layer 1 query against live headless runtime state.
 */
async function executeLiveQuery(ctrl, queryArgs = {}) {
    const segments = parsePath(queryArgs.path);
    const rootKey = segments[0].key;
    const liveDoc = await fetchLiveRoot(ctrl, rootKey);
    return executeQuery(liveDoc, queryArgs, {
        offlineMission: false,
        supportVirtualEntities: false
    });
}

/**
 * Execute an allowlisted remote command with mutation guard.
 */
async function callBridgeCommand(ctrl, { command, args = [], allowMutate = false, timeoutMs = 10000 } = {}) {
    if (!command || typeof command !== 'string') {
        throw new Error('command must be a non-empty string.');
    }
    const meta = BRIDGE_COMMAND_MAP.get(command);
    if (!meta) {
        throw new Error(
            `Command "${command}" is not in the no_call allowlist. Call no_bridge_commands to list supported commands.`
        );
    }
    // Special guard: `nome-get-events clear` mutates the event buffer
    const isEffectiveMutate = !meta.readOnly ||
        (command === 'nome-get-events' && Array.isArray(args) && args.some((a) => String(a).toLowerCase() === 'clear')) ||
        (command === 'nome-get-logs' && Array.isArray(args) && args.some((a) => /"clear"\s*:\s*true/i.test(String(a))));

    if (isEffectiveMutate && !allowMutate) {
        throw new Error(
            `Command "${command}" is mutating and blocked by default. Re-run with allowMutate=true to confirm.`
        );
    }

    const strArgs = Array.isArray(args) ? args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))) : [];
    const res = await ctrl.command(command, strArgs, timeoutMs);
    if (!res.ok) {
        throw new Error(`Bridge command "${command}" failed (${res.statusName}): ${res.rawBody}`);
    }
    return {
        command,
        readOnly: !isEffectiveMutate,
        statusCode: res.statusCode,
        statusName: res.statusName,
        result: res.body ?? res.rawBody
    };
}

/**
 * Retrieve captured Unity Error/Exception/Assert logs from plugin ring buffer
 * merged with the active headless server.log file tail.
 */
async function getLiveLogs(ctrl, { tail = 200, level = 'error', pattern, sinceMissionTime } = {}) {
    const queryPayload = {
        tail,
        level: level || null,
        pattern: pattern || null,
        sinceMissionTime: typeof sinceMissionTime === 'number' ? sinceMissionTime : null
    };
    let pluginLogs = { totalCaptured: 0, returned: 0, truncatedBySize: false, lastException: null, logs: [] };
    try {
        const res = await ctrl.command('nome-get-logs', [JSON.stringify(queryPayload)], 8000);
        if (res.ok && res.body) {
            pluginLogs = res.body;
        }
    } catch (err) {
        pluginLogs.pluginError = err.message;
    }

    const rawFileTail = ctrl.readLogTail(24000);
    let fileLines = rawFileTail ? rawFileTail.split(/\r?\n/).filter((l) => l.length > 0) : [];
    if (pattern) {
        const re = new RegExp(pattern, 'i');
        fileLines = fileLines.filter((l) => re.test(l));
    } else if (level && level !== '*' && level !== 'all') {
        const levelRe = level === 'exception'
            ? /Exception/i
            : (level === 'assert' ? /Assert/i : /Error|Exception|Assert|MethodInvocation/i);
        fileLines = fileLines.filter((l) => levelRe.test(l));
    }
    if (fileLines.length > tail) {
        fileLines = fileLines.slice(-tail);
    }

    return {
        ...pluginLogs,
        logPath: ctrl.logPath || null,
        fileTailLineCount: fileLines.length,
        fileTail: fileLines
    };
}

module.exports = {
    BRIDGE_COMMANDS,
    BRIDGE_COMMAND_MAP,
    LIVE_QUERY_ROOTS,
    fetchAllLiveUnitsPaged,
    fetchLiveRoot,
    executeLiveQuery,
    callBridgeCommand,
    getLiveLogs
};
