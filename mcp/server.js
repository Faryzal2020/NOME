#!/usr/bin/env node
const path = require('path');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { z } = require('zod');
const { SchemaRegistry, DEFAULT_SCHEMAS_DIR } = require('./schema-registry');
const { MissionBridge, ENTITY_CATEGORIES } = require('./mission-bridge');
const { HeadlessServerController, upgradeMissionToV6 } = require('./remote-commands-client');
const { parseTacviewSummary } = require('./tacview-helper');
const { executeQuery, evaluateAssertion } = require('./query-engine');
const { applyPatch, applyOps, diffMission } = require('./patch-engine');
const {
    BRIDGE_COMMANDS,
    executeLiveQuery,
    callBridgeCommand,
    getLiveLogs
} = require('./live-query');

function resolveIncludeAliases(explicitOption, argv = process.argv, env = process.env) {
    if (typeof explicitOption === 'boolean') return explicitOption;
    if (Array.isArray(argv) && argv.includes('--no-aliases')) return false;
    const rawEnv = String(env?.NOME_MCP_ALIASES || '').trim().toLowerCase();
    if (rawEnv === 'off' || rawEnv === 'false' || rawEnv === '0' || rawEnv === 'canonical') {
        return false;
    }
    return true;
}

function createMcpServer(options = {}) {
const schemaRegistry = options.schemaRegistry || new SchemaRegistry();
const bridge = options.bridge || new MissionBridge({ schemaRegistry });
const includeAliases = resolveIncludeAliases(options.includeAliases);
const headlessRef = options.headlessRef || { current: null };

async function ensureHeadlessRunning() {
    if (!headlessRef.current || !headlessRef.current.proc) {
        throw new Error('No headless Nuclear Option instance is running. Call no_start_instance (or no_test_mission) first.');
    }
    return headlessRef.current;
}

function resolveMissionStartOptions({ missionPath, missionName, missionGroup }) {
    if (missionPath) {
        const resolved = path.resolve(missionPath);
        const fileName = path.basename(resolved, '.json');
        const parentDir = path.dirname(resolved);
        // Nuclear Option User missions live in <MissionDirectory>/<MissionName>/<MissionName>.json
        const missionDirectory = path.basename(parentDir).toLowerCase() === fileName.toLowerCase()
            ? path.dirname(parentDir)
            : parentDir;
        return {
            missionDirectory,
            missionGroup: missionGroup || 'User',
            missionName: missionName || fileName
        };
    }
    return {
        missionDirectory: undefined,
        missionGroup: missionGroup || 'BuiltIn',
        missionName: missionName || 'Escalation'
    };
}

async function waitForMissionRunning(ctrl, timeoutMs = 45000) {
    const deadline = Date.now() + timeoutMs;
    let lastPing = null;
    while (Date.now() < deadline) {
        try {
            lastPing = await ctrl.command('nome-ping', [], 3000);
            if (lastPing.ok && lastPing.body && lastPing.body.isRunning) {
                return lastPing.body;
            }
        } catch {
            // retry
        }
        await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`Timed out waiting for mission to reach isRunning=true. Last ping: ${JSON.stringify(lastPing)}`);
}

async function sampleLiveTerrainChunked(ctrl, points, chunkSize = 25) {
    const allSamples = [];
    let seaLevelY = 0;
    for (let i = 0; i < points.length; i += chunkSize) {
        const chunk = points.slice(i, i + chunkSize).map((p) => [
            Math.round(p.x * 100) / 100,
            Math.round(p.z * 100) / 100
        ]);
        const res = await ctrl.command('nome-sample-terrain', [JSON.stringify(chunk)], 10000);
        if (!res.ok) throw new Error(`nome-sample-terrain failed (${res.statusName}): ${res.rawBody}`);
        seaLevelY = res.body?.seaLevelY ?? seaLevelY;
        if (Array.isArray(res.body?.samples)) {
            allSamples.push(...res.body.samples);
        }
    }
    return { count: allSamples.length, seaLevelY, samples: allSamples };
}

const SERVER_INSTRUCTIONS = [
    'NOME Mission Authoring Discipline (Layer 3 Rules):',
    '1. Defensive ground units MUST always set holdPosition: true and waypoints: [].',
    '2. Ground units placed within an airfield range MUST be named <AirfieldName>_<GroundUnitName>_<Number> (e.g. KarstAirbase_RadarSAM1_1).',
    '3. Objective chains ("when A completes, enable B") MUST be wired as Objective A -> StartObjective outcome (plus ModifyAirbase outcome if changing capturable/faction) -> Objective B, with only Objective A started at Mission Start.',
    '4. Defensive ground units on an airfield should be placed in a line-abreast formation on an open natural-terrain dirt field, facing perpendicular to the airfield runway heading with ~40m side-by-side spacing, batch-verified with no_check_placement (requireNaturalTerrain: true, allowRunwayOrApron: false, allowRoads: false).',
    '5. Large buildings (e.g. factory_tall, factory_large) near airfields MUST be verified with no_check_placement using exact yawDeg, runwayClearance >= 45, and requireNaturalTerrain: true so no footprint corner/edge overlaps runways, taxiways, or aprons.',
    '6. Every building inside an airfield capture zone (including <MAP_UNIT>++ overrides) MUST have its Airbase field assigned to that airfield.'
].join('\n');

const server = new McpServer(
    {
        name: 'nome-mission-bridge',
        version: '3.0.0'
    },
    {
        instructions: SERVER_INSTRUCTIONS
    }
);

function ok(data) {
    return {
        content: [{ type: 'text', text: JSON.stringify(data, null, 2) }]
    };
}

function fail(err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
        isError: true,
        content: [{ type: 'text', text: `Error: ${message}` }]
    };
}

function wrap(fn) {
    return async (args) => {
        try {
            const result = await fn(args);
            return ok(result);
        } catch (err) {
            return fail(err);
        }
    };
}

function registerAlias(name, replacementHint, def, handler) {
    if (!includeAliases) return;
    server.registerTool(
        name,
        {
            ...def,
            description: `[DEPRECATED — prefer ${replacementHint}] ${def.description}`
        },
        handler
    );
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const MUTATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false };

// ==================== LAYER 1: OFFLINE DOCUMENT PRIMITIVES (PHASE 6) ====================

const QUERY_INPUT_SCHEMA = {
    path: z.string().describe('Dot/bracket path over mission JSON (e.g., "buildings[*]", "entities[*]", "airbases[*]", "objectives[*].Outcomes", "missionSettings", "factions[*].startingBalance")'),
    where: z.record(z.string(), z.any()).optional().describe('Predicate filter supporting bare equality, $eq/$ne, $in/$nin, $regex/$notRegex, $exists, $null, $gt/$gte/$lt/$lte, $and/$or/$not, and XZ spatial $within/$withinAny'),
    project: z.union([z.array(z.string()), z.record(z.string(), z.any())]).optional().describe('Optional projection: field array or object map with computed $distanceXZ/$count/$first/$concat. Omit for lossless full nodes.'),
    sort: z.array(z.union([z.string(), z.object({ field: z.string(), direction: z.enum(['asc', 'desc']).optional() })])).optional().describe('Multi-key sort specification (supports computed projected fields)'),
    limit: z.number().int().min(1).max(1000).optional().describe('Max items to return (default 100, max 1000)'),
    offset: z.number().int().min(0).optional().describe('Pagination offset (default 0)'),
    includeReferences: z.boolean().optional().describe('Attach incoming referencedBy links on matched objects (default false)')
};

server.registerTool(
    'nome_query',
    {
        title: 'Query Loaded Mission Document (Layer 1 Primitive)',
        description: 'Lossless generic query over any path in the loaded V6 mission document (including virtual entities[*] across all 8 categories) with operator filtering, XZ spatial predicates (excluding <MAP_UNIT> (0,0,0) with positionUnknown reporting), computed projections ($distanceXZ, $count, $first, $concat), multi-key sorting, and pagination.',
        inputSchema: QUERY_INPUT_SCHEMA,
        annotations: READ_ONLY
    },
    wrap((args) => {
        bridge._ensureLoaded();
        return executeQuery(bridge.mission, args, {
            offlineMission: true,
            supportVirtualEntities: true,
            findReferences: (kind, name) => bridge.findReferencesTo(kind, name)
        });
    })
);

server.registerTool(
    'nome_patch',
    {
        title: 'Patch Selected Mission Nodes (Layer 1 Primitive)',
        description: 'Apply a field merge, replace, or unset patch to every node matching a selector path + where predicate with dryRun diffs, maxChanges safety limit (default 100), V6 normalizers (yawDeg/SavedMount), schema validation, and reference integrity checks.',
        inputSchema: {
            selector: z.object({
                path: z.string().describe('Target path (e.g., "buildings[*]", "entities[*]", "airbases[*]", "missionSettings")'),
                where: z.record(z.string(), z.any()).optional().describe('Optional filter predicate')
            }).describe('Nodes to patch'),
            patch: z.record(z.string(), z.any()).describe('Field map to merge/replace/unset'),
            mode: z.enum(['merge', 'replace', 'unset']).optional().describe('Patch mode (default "merge")'),
            dryRun: z.boolean().optional().describe('Preview field-level diffs and validation without mutating the mission (default false)'),
            maxChanges: z.number().int().min(1).max(10000).optional().describe('Safety cap on modified nodes (default 100)'),
            allowBulk: z.boolean().optional().describe('Allow modifying more than maxChanges nodes (default false)'),
            allowInvalidRefs: z.boolean().optional().describe('Allow patches that introduce dangling references (default false)')
        },
        annotations: MUTATE
    },
    wrap((args) => applyPatch(bridge, args))
);

server.registerTool(
    'nome_ops',
    {
        title: 'Run Atomic Multi-Op Mission Transaction (Layer 1 Primitive)',
        description: 'Execute an ordered batch of patch, insert, delete (reference-guarded unless removeReferences=true), and rename (cascade=true) operations atomically on a deep clone with dryRun preview, maxChanges guard, and full rollback on any failure.',
        inputSchema: {
            ops: z.array(z.record(z.string(), z.any())).min(1).describe('Ordered array of { op: "patch"|"insert"|"delete"|"rename", ... } operations'),
            atomic: z.boolean().optional().describe('All-or-nothing rollback on any failure (default true)'),
            dryRun: z.boolean().optional().describe('Preview transaction diff and validation without mutating (default false)'),
            maxChanges: z.number().int().min(1).max(10000).optional().describe('Safety cap on total changed nodes (default 100)'),
            allowBulk: z.boolean().optional().describe('Allow exceeding maxChanges (default false)'),
            allowInvalidRefs: z.boolean().optional().describe('Allow dangling references (default false)')
        },
        annotations: MUTATE
    },
    wrap((args) => applyOps(bridge, args))
);

server.registerTool(
    'nome_diff',
    {
        title: 'Diff Loaded Mission Against Baseline (Layer 1 Primitive)',
        description: 'Compute a deterministic field-level diff of the loaded mission against the last loaded/saved snapshot ("loaded"), the file on disk ("file"), or an explicit baselinePath without writing anything.',
        inputSchema: {
            baselinePath: z.string().optional().describe('Optional explicit baseline mission JSON path'),
            diffAgainst: z.string().optional().describe('"loaded" (default), "file", or an explicit file path')
        },
        annotations: READ_ONLY
    },
    wrap((args) => diffMission(bridge, args))
);

server.registerTool(
    'nome_assert',
    {
        title: 'Evaluate Predicate Assertions Against Mission or Live Query (Layer 1 Primitive)',
        description: 'Run a generic query against the loaded mission (source="mission") or live headless runtime (source="live") and assert count, every, some, none, containsAll, or equals predicates.',
        inputSchema: {
            source: z.enum(['mission', 'live']).optional().describe('Query source: "mission" (default) or "live"'),
            query: z.object(QUERY_INPUT_SCHEMA).describe('Query selector to evaluate'),
            expect: z.object({
                count: z.union([z.number().int().min(0), z.record(z.string(), z.any())]).optional(),
                every: z.record(z.string(), z.any()).optional(),
                some: z.record(z.string(), z.any()).optional(),
                none: z.record(z.string(), z.any()).optional(),
                containsAll: z.array(z.any()).optional(),
                equals: z.any().optional()
            }).describe('Expected assertion predicates')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ source = 'mission', query, expect }) => {
        if (source === 'live') {
            const ctrl = await ensureHeadlessRunning();
            const qRes = await executeLiveQuery(ctrl, query);
            return evaluateAssertion(qRes, expect, { offlineMission: false });
        }
        bridge._ensureLoaded();
        const qRes = executeQuery(bridge.mission, query, {
            offlineMission: true,
            supportVirtualEntities: true,
            findReferences: (kind, name) => bridge.findReferencesTo(kind, name)
        });
        return evaluateAssertion(qRes, expect, { offlineMission: true });
    })
);

// ==================== LAYER 1: LIVE WORLD PRIMITIVES & DIAGNOSTICS (PHASE 6) ====================

server.registerTool(
    'no_query',
    {
        title: 'Query Live Headless World State (Layer 1 Primitive)',
        description: 'Apply the Layer 1 query grammar (where, project, $distanceXZ, sort, limit, offset) over live runtime paths: state, units[*] (auto-paged across 1000+ units), airbases[*], objectives[*], events[*], logs[*], maps[*], or roads[*].',
        inputSchema: {
            path: z.string().describe('Live path: state, units[*], airbases[*], objectives[*], events[*], logs[*], maps[*], roads[*]'),
            where: z.record(z.string(), z.any()).optional().describe('Predicate filter (spatial $within/$withinAny operate on position)'),
            project: z.union([z.array(z.string()), z.record(z.string(), z.any())]).optional().describe('Optional field array or computed object projection'),
            sort: z.array(z.union([z.string(), z.object({ field: z.string(), direction: z.enum(['asc', 'desc']).optional() })])).optional(),
            limit: z.number().int().min(1).max(1000).optional().describe('Max items (default 100, max 1000)'),
            offset: z.number().int().min(0).optional().describe('Pagination offset (default 0)')
        },
        annotations: READ_ONLY
    },
    wrap(async (args) => {
        const ctrl = await ensureHeadlessRunning();
        return executeLiveQuery(ctrl, args);
    })
);

server.registerTool(
    'no_assert',
    {
        title: 'Evaluate Predicate Assertions Against Live World (Layer 1 Primitive)',
        description: 'Run a live no_query selector and assert count, every, some, none, containsAll, or equals predicates (live counterpart to nome_assert).',
        inputSchema: {
            query: z.object({
                path: z.string(),
                where: z.record(z.string(), z.any()).optional(),
                project: z.union([z.array(z.string()), z.record(z.string(), z.any())]).optional(),
                sort: z.array(z.union([z.string(), z.object({ field: z.string(), direction: z.enum(['asc', 'desc']).optional() })])).optional(),
                limit: z.number().int().min(1).max(1000).optional(),
                offset: z.number().int().min(0).optional()
            }).describe('Live query selector'),
            expect: z.object({
                count: z.union([z.number().int().min(0), z.record(z.string(), z.any())]).optional(),
                every: z.record(z.string(), z.any()).optional(),
                some: z.record(z.string(), z.any()).optional(),
                none: z.record(z.string(), z.any()).optional(),
                containsAll: z.array(z.any()).optional(),
                equals: z.any().optional()
            }).describe('Expected assertion predicates')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ query, expect }) => {
        const ctrl = await ensureHeadlessRunning();
        const qRes = await executeLiveQuery(ctrl, query);
        return evaluateAssertion(qRes, expect, { offlineMission: false });
    })
);

server.registerTool(
    'no_bridge_commands',
    {
        title: 'List Available Bridge Remote Commands (Layer 1 Primitive)',
        description: 'List all allowlisted Nuclear Option ServerRemoteCommands (built-in + NomeBridgePlugin) with readOnly flags and argument hints; includes live plugin metadata when a headless instance is running.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(async () => {
        let liveCommands = null;
        let pluginVersion = null;
        if (headlessRef.current && headlessRef.current.proc) {
            try {
                const res = await headlessRef.current.command('nome-list-commands', [], 5000);
                if (res.ok && res.body) {
                    liveCommands = res.body.commands || null;
                    pluginVersion = res.body.pluginVersion || null;
                }
            } catch {
                // fallback to static allowlist
            }
        }
        return {
            count: BRIDGE_COMMANDS.length,
            headlessRunning: !!(headlessRef.current && headlessRef.current.proc),
            pluginVersion,
            commands: BRIDGE_COMMANDS,
            livePluginCommands: liveCommands
        };
    })
);

server.registerTool(
    'no_call',
    {
        title: 'Invoke Generic Allowlisted Bridge Command (Layer 1 Primitive)',
        description: 'Call any allowlisted Nuclear Option built-in or NomeBridgePlugin TCP command directly (e.g., nome-start-mission, nome-export-map-airbases, get-mission-time). Read-only commands are permitted by default; mutating commands require allowMutate=true. Enforces 2048-byte request frame limit.',
        inputSchema: {
            command: z.string().describe('Registered command name (see no_bridge_commands)'),
            args: z.array(z.any()).optional().describe('Command arguments array (objects are JSON-stringified)'),
            allowMutate: z.boolean().optional().describe('Required to execute mutating commands (default false)'),
            timeoutMs: z.number().int().min(500).max(60000).optional().describe('TCP timeout in ms (default 10000)')
        },
        annotations: MUTATE
    },
    wrap(async (args) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await callBridgeCommand(ctrl, args);
        if (args.command === 'nome-export-map-airbases') {
            schemaRegistry.reloadMapsCatalog();
        } else if (args.command === 'nome-export-encyclopedia') {
            schemaRegistry.reloadEncyclopedia();
        }
        return res;
    })
);

server.registerTool(
    'no_logs',
    {
        title: 'Get Live Unity Engine Error Logs & Headless Log Tail (Layer 1 Diagnostics)',
        description: 'Retrieve Error/Exception/Assert entries captured via Application.logMessageReceivedThreaded in NomeBridgePlugin v0.3.0 merged with the current headless server.log file tail.',
        inputSchema: {
            tail: z.number().int().min(1).max(500).optional().describe('Max entries/lines to return (default 200)'),
            level: z.enum(['error', 'exception', 'assert', 'all']).optional().describe('Minimum/target log level filter (default "error")'),
            pattern: z.string().optional().describe('Case-insensitive substring/regex pattern filter'),
            sinceMissionTime: z.number().optional().describe('Only include plugin entries at or after this missionTime (seconds)')
        },
        annotations: READ_ONLY
    },
    wrap(async (args) => {
        const ctrl = await ensureHeadlessRunning();
        return getLiveLogs(ctrl, args);
    })
);

// ==================== SCHEMA & CATALOG TOOLS ====================

server.registerTool(
    'no_list_objective_types',
    {
        title: 'List Nuclear Option Objective Types',
        description: 'List all 12 Nuclear Option V6 ObjectiveType values, discriminators, class names, and field names extracted from Assembly-CSharp.dll.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(() => ({
        metadata: schemaRegistry.getMetadata(),
        objectiveTypes: schemaRegistry.listObjectiveTypes()
    }))
);

server.registerTool(
    'no_get_objective_schema',
    {
        title: 'Get Objective Type Schema',
        description: 'Get the exact V6 JSON field schema, nested types, and enum values for a specific Nuclear Option ObjectiveType (e.g., DestroyUnits, ReachWaypoints, CaptureAirbase).',
        inputSchema: {
            typeName: z.string().describe('ObjectiveType discriminator name (e.g., DestroyUnits, WaitSeconds, ReachUnits)')
        },
        annotations: READ_ONLY
    },
    wrap(({ typeName }) => {
        const schema = schemaRegistry.getObjectiveSchema(typeName);
        if (!schema) {
            throw new Error(`Unknown objective type "${typeName}". Call no_list_objective_types to see valid types.`);
        }
        return schema;
    })
);

server.registerTool(
    'no_list_outcome_types',
    {
        title: 'List Nuclear Option Outcome Types',
        description: 'List all Nuclear Option V6 OutcomeType values, discriminators, class names, and field names extracted from Assembly-CSharp.dll.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(() => ({
        metadata: schemaRegistry.getMetadata(),
        outcomeTypes: schemaRegistry.listOutcomeTypes()
    }))
);

server.registerTool(
    'no_get_outcome_schema',
    {
        title: 'Get Outcome Type Schema',
        description: 'Get the exact V6 JSON field schema, nested types, and enum values for a specific Nuclear Option OutcomeType (e.g., SpawnUnit, StartObjective, ModifyUnit).',
        inputSchema: {
            typeName: z.string().describe('OutcomeType discriminator name (e.g., SpawnUnit, StartObjective, EndGame)')
        },
        annotations: READ_ONLY
    },
    wrap(({ typeName }) => {
        const schema = schemaRegistry.getOutcomeSchema(typeName);
        if (!schema) {
            throw new Error(`Unknown outcome type "${typeName}". Call no_list_outcome_types to see valid types.`);
        }
        return schema;
    })
);

server.registerTool(
    'no_get_mission_type_schema',
    {
        title: 'Get Mission or Saved Entity Schema',
        description: 'Get the exact V6 JSON field schema for the root Mission object or any Saved* type (e.g., Mission, SavedAircraft, SavedVehicle, SavedShip, SavedBuilding, SavedScenery, SavedAirbase, SavedUnitGroup, SavedLoadout).',
        inputSchema: {
            typeName: z.string().describe('Type name (e.g., Mission, SavedAircraft, SavedVehicle, SavedAirbase)')
        },
        annotations: READ_ONLY
    },
    wrap(({ typeName }) => {
        const schema = schemaRegistry.getMissionTypeSchema(typeName);
        if (!schema) {
            throw new Error(`Type "${typeName}" not found in mission-schema.json.`);
        }
        return schema;
    })
);

server.registerTool(
    'no_search_encyclopedia',
    {
        title: 'Search Nuclear Option Encyclopedia Catalog',
        description: 'Search exported live Nuclear Option unit, building, scenery, missile, weaponMount, and faction catalog (from schemas/encyclopedia.json) to get exact jsonKey IDs and stats before placing or spawning objects.',
        inputSchema: {
            category: z.enum(['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'missiles', 'otherUnits', 'weaponMounts', 'factions']).optional().describe('Optional catalog category'),
            query: z.string().optional().describe('Case-insensitive regex/substring matched against jsonKey, unitName, code, or description'),
            limit: z.number().int().min(1).max(200).optional().describe('Max results to return (default 30)')
        },
        annotations: READ_ONLY
    },
    wrap((args) => schemaRegistry.searchEncyclopedia(args))
);

// ==================== MISSION READ & INSPECTION TOOLS ====================

server.registerTool(
    'nome_list_missions',
    {
        title: 'List Nuclear Option Missions',
        description: 'List Nuclear Option mission JSON files in the default Nuclear Option Missions folder (or a custom directory) with optional regex pattern filter, V6-only filter, and result limit.',
        inputSchema: {
            baseDir: z.string().optional().describe('Optional directory path to scan (defaults to %USERPROFILE%\\AppData\\LocalLow\\Shockfront\\NuclearOption\\Missions)'),
            pattern: z.string().optional().describe('Optional case-insensitive regex/substring matched against mission name or path'),
            v6Only: z.boolean().optional().describe('Only return JsonVersion === 6 missions (default false)'),
            limit: z.number().int().min(1).max(500).optional().describe('Optional max missions to return')
        },
        annotations: READ_ONLY
    },
    wrap((args) => bridge.listMissions(args))
);

server.registerTool(
    'nome_load_mission',
    {
        title: 'Load Mission into Bridge',
        description: 'Load and index a Nuclear Option mission JSON file into the NOME bridge so it can be queried, validated, and safely edited without reading raw JSON.',
        inputSchema: {
            missionPath: z.string().describe('Absolute path to the mission .json file')
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    wrap(({ missionPath }) => bridge.loadMission(missionPath))
);

server.registerTool(
    'nome_create_mission',
    {
        title: 'Create New Empty V6 Mission',
        description: 'Initialize a fresh empty Nuclear Option V6 mission in memory with a default "Mission Start" objective. Use nome_save_mission to write it to disk.',
        inputSchema: {
            name: z.string().optional().describe('Optional mission name'),
            mapKey: z.object({
                Type: z.string().optional(),
                Path: z.string()
            }).optional().describe('MapKey object, e.g. { "Type": "GameWorldPrefab", "Path": "Heartland" } or "Terrain_naval"'),
            factions: z.array(z.string()).optional().describe('Faction names (defaults to ["Boscali", "Primeva"])')
        },
        annotations: MUTATE
    },
    wrap((args) => bridge.createNewMission(args))
);

server.registerTool(
    'nome_get_mission_summary',
    {
        title: 'Get Loaded Mission Summary',
        description: 'Get a compact overview of the currently loaded mission: JsonVersion, map, entity counts by category and faction, objective/outcome counts, dirty flag, and validation summary.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(() => bridge.getMissionSummary())
);

registerAlias(
    'nome_search_entities',
    'nome_query',
    {
        title: 'Search Mission Entities',
        description: 'Search and paginate entities across categories without dumping raw JSON. Supports filtering by category, faction, unit type, UniqueName regex, and 3D spatial radius.',
        inputSchema: {
            category: z.enum(ENTITY_CATEGORIES).optional().describe('Filter by entity category'),
            faction: z.string().optional().describe('Filter by faction name (use "Neutral" for unfactioned)'),
            type: z.string().optional().describe('Filter by unit/building/scenery prefab type'),
            pattern: z.string().optional().describe('Case-insensitive regex matched against UniqueName'),
            near: z.object({ x: z.number(), y: z.number(), z: z.number() }).optional().describe('3D center point for radius search'),
            radius: z.number().positive().optional().describe('Search radius in meters (used with near)'),
            limit: z.number().int().min(1).max(200).optional().describe('Max items to return (default 50)'),
            offset: z.number().int().min(0).optional().describe('Pagination offset (default 0)')
        },
        annotations: READ_ONLY
    },
    wrap((args) => bridge.searchEntities(args))
);

registerAlias(
    'nome_get_entity',
    'nome_query (with includeReferences=true)',
    {
        title: 'Get Entity Details & References',
        description: 'Retrieve the full JSON of a single entity by UniqueName, plus every objective, outcome, unitGroup, and airbase that references it.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the entity')
        },
        annotations: READ_ONLY
    },
    wrap(({ uniqueName }) => {
        const res = bridge.getEntity(uniqueName);
        if (!res) throw new Error(`Entity "${uniqueName}" not found.`);
        return res;
    })
);

registerAlias(
    'nome_get_objective_graph',
    'nome_query',
    {
        title: 'Get Objective-Outcome Graph',
        description: 'Get a compact summary of all objectives and outcomes, their wiring, entry objectives, and orphaned outcomes.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(() => bridge.getObjectiveGraph())
);

registerAlias(
    'nome_get_objective',
    'nome_query (path="objectives[*]", includeReferences=true)',
    {
        title: 'Get Objective Details',
        description: 'Get full JSON of one objective by UniqueName, plus every objective/outcome that references it.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the objective')
        },
        annotations: READ_ONLY
    },
    wrap(({ uniqueName }) => {
        const res = bridge.getObjective(uniqueName);
        if (!res) throw new Error(`Objective "${uniqueName}" not found.`);
        return res;
    })
);

registerAlias(
    'nome_get_outcome',
    'nome_query (path="outcomes[*]", includeReferences=true)',
    {
        title: 'Get Outcome Details',
        description: 'Get full JSON of one outcome by UniqueName, plus every objective that triggers it.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the outcome')
        },
        annotations: READ_ONLY
    },
    wrap(({ uniqueName }) => {
        const res = bridge.getOutcome(uniqueName);
        if (!res) throw new Error(`Outcome "${uniqueName}" not found.`);
        return res;
    })
);

server.registerTool(
    'nome_validate_mission',
    {
        title: 'Validate Loaded Mission (Schema, References, Semantic & Live Placement)',
        description: 'Run full V6 schema validation, duplicate UniqueName detection, referential integrity checks, semantic DAG/loadout/flight-envelope linting, and optional live terrain/water/runway placement sanity checks.',
        inputSchema: {
            includeSemantic: z.boolean().optional().describe('Include semantic linting: unreachable objectives, missing EndGame paths, unspawned deferred units, aircraft loadout/stall checks (default true)'),
            checkLivePlacement: z.boolean().optional().describe('When true and a headless instance is running, samples live terrain under all mission entities to flag vehicles underwater, ships on land, units on runways, or aircraft below terrain (default false)')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ includeSemantic = true, checkLivePlacement = false } = {}) => {
        let liveTerrainSamples = null;
        if (checkLivePlacement) {
            const ctrl = await ensureHeadlessRunning();
            bridge._ensureLoaded();
            const queryItems = [];
            for (const [eName, info] of bridge.indexes.entitiesByName.entries()) {
                if (eName.startsWith('<MAP_UNIT>')) continue;
                const pos = info.entity.globalPosition;
                if (pos && typeof pos.x === 'number' && typeof pos.z === 'number') {
                    queryItems.push({ name: eName, x: pos.x, z: pos.z });
                }
            }
            if (queryItems.length > 0) {
                const sampled = await sampleLiveTerrainChunked(ctrl, queryItems);
                liveTerrainSamples = new Map();
                sampled.samples.forEach((s, idx) => {
                    if (queryItems[idx]) liveTerrainSamples.set(queryItems[idx].name, s);
                });
            }
        }
        return bridge.validateMission({ includeSemantic, liveTerrainSamples });
    })
);

// ==================== SAFE MUTATION TOOLS (V6) ====================

registerAlias(
    'nome_upsert_entity',
    'nome_patch / nome_ops',
    {
        title: 'Create or Update Entity',
        description: 'Create or update an entity in a V6 mission category. Accepts optional yawDeg/pitchDeg/rollDeg helper fields (automatically converted to Unity Quaternion rotation) and normalizes savedLoadout.Selected entries.',
        inputSchema: {
            category: z.enum(ENTITY_CATEGORIES).describe('Entity category array in the mission'),
            entity: z.record(z.string(), z.any()).describe('Entity JSON object (must contain UniqueName; supports optional yawDeg/pitchDeg/rollDeg)')
        },
        annotations: MUTATE
    },
    wrap(({ category, entity }) => bridge.upsertEntity(category, entity))
);

registerAlias(
    'nome_delete_entity',
    'nome_ops (op="delete")',
    {
        title: 'Delete Entity Safely',
        description: 'Delete an entity by UniqueName. By default blocks deletion if any objective, outcome, unitGroup, or airbase references it; set removeReferences=true to clean them up automatically.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the entity to delete'),
            removeReferences: z.boolean().optional().describe('If true, automatically removes all references to this entity before deleting (default false)')
        },
        annotations: DESTRUCTIVE
    },
    wrap(({ uniqueName, removeReferences }) => bridge.deleteEntity(uniqueName, { removeReferences }))
);

registerAlias(
    'nome_upsert_objective',
    'nome_patch / nome_ops',
    {
        title: 'Create or Update Objective (Validated)',
        description: 'Create or update a V6 objective. Strictly validates Type discriminator, field names, types, enums against objectives-schema.json, and checks that referenced units/outcomes/objectives exist.',
        inputSchema: {
            objective: z.record(z.string(), z.any()).describe('V6 objective JSON object (must contain Type and UniqueName)'),
            allowUnresolvedRefs: z.boolean().optional().describe('Allow referencing outcomes/objectives not yet created (default false)')
        },
        annotations: MUTATE
    },
    wrap(({ objective, allowUnresolvedRefs }) => bridge.upsertObjective(objective, { allowUnresolvedRefs }))
);

registerAlias(
    'nome_delete_objective',
    'nome_ops (op="delete")',
    {
        title: 'Delete Objective Safely',
        description: 'Delete an objective by UniqueName. Blocks if referenced by StartObjective/StopOrCompleteObjective/CompleteOtherObjective unless removeReferences=true.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the objective to delete'),
            removeReferences: z.boolean().optional().describe('Automatically clean up references before deleting (default false)')
        },
        annotations: DESTRUCTIVE
    },
    wrap(({ uniqueName, removeReferences }) => bridge.deleteObjective(uniqueName, { removeReferences }))
);

registerAlias(
    'nome_upsert_outcome',
    'nome_patch / nome_ops',
    {
        title: 'Create or Update Outcome (Validated)',
        description: 'Create or update a V6 outcome. Strictly validates Type discriminator, field names, types, enums against outcomes-schema.json, and checks that referenced units/groups/objectives exist.',
        inputSchema: {
            outcome: z.record(z.string(), z.any()).describe('V6 outcome JSON object (must contain Type and UniqueName)'),
            allowUnresolvedRefs: z.boolean().optional().describe('Allow referencing objectives/units not yet created (default false)')
        },
        annotations: MUTATE
    },
    wrap(({ outcome, allowUnresolvedRefs }) => bridge.upsertOutcome(outcome, { allowUnresolvedRefs }))
);

registerAlias(
    'nome_delete_outcome',
    'nome_ops (op="delete")',
    {
        title: 'Delete Outcome Safely',
        description: 'Delete an outcome by UniqueName. Blocks if assigned to any objective unless removeReferences=true.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the outcome to delete'),
            removeReferences: z.boolean().optional().describe('Automatically unlink from all objectives before deleting (default false)')
        },
        annotations: DESTRUCTIVE
    },
    wrap(({ uniqueName, removeReferences }) => bridge.deleteOutcome(uniqueName, { removeReferences }))
);

registerAlias(
    'nome_link_objective_outcome',
    'nome_patch / nome_ops',
    {
        title: 'Link or Unlink Objective and Outcome',
        description: 'Attach or detach an outcome UniqueName on an objective. Verifies both exist before linking.',
        inputSchema: {
            objectiveName: z.string().describe('UniqueName of the objective'),
            outcomeName: z.string().describe('UniqueName of the outcome'),
            unlink: z.boolean().optional().describe('Set true to remove the link instead of adding it (default false)')
        },
        annotations: MUTATE
    },
    wrap(({ objectiveName, outcomeName, unlink }) => bridge.linkObjectiveOutcome(objectiveName, outcomeName, unlink))
);

registerAlias(
    'nome_assign_units',
    'nome_patch / nome_ops',
    {
        title: 'Bulk Assign Units to Objective or Outcome',
        description: 'Add, remove, or replace unit UniqueNames on a DestroyUnits/SpotUnit objective or SpawnUnit/RemoveUnit/RevealUnit/ModifyUnit/ModifyFactory outcome. Verifies every unit exists.',
        inputSchema: {
            targetKind: z.enum(['objective', 'outcome']).describe('Whether the target is an objective or outcome'),
            targetName: z.string().describe('UniqueName of the objective or outcome'),
            unitNames: z.array(z.string()).describe('List of entity UniqueNames'),
            mode: z.enum(['add', 'remove', 'replace']).optional().describe('Assignment mode (default "add")')
        },
        annotations: MUTATE
    },
    wrap((args) => bridge.assignUnits(args))
);

registerAlias(
    'nome_rename_cascading',
    'nome_ops (op="rename", cascade=true)',
    {
        title: 'Cascading Rename (Zero Broken Links)',
        description: 'Rename an entity, objective, outcome, unitGroup, or airbase and automatically update EVERY reference to it across the entire mission.',
        inputSchema: {
            kind: z.enum(['entity', 'objective', 'outcome', 'unitGroup', 'airbase']).describe('Kind of object to rename'),
            oldName: z.string().describe('Current UniqueName'),
            newName: z.string().describe('New UniqueName (must not already exist)')
        },
        annotations: MUTATE
    },
    wrap(({ kind, oldName, newName }) => bridge.renameCascading(kind, oldName, newName))
);

server.registerTool(
    'nome_save_mission',
    {
        title: 'Validate, Diff, Backup, and Save Mission',
        description: 'Validates the mission (blocks saving if critical/error issues exist unless allowErrors=true), computes a deterministic field-level diff (supports dryRun=true preview and maxChanges guard), creates an automatic backup via BackupManager, atomically writes the JSON file, and syncs sibling meta.json + objective-graph.layout.json.',
        inputSchema: {
            targetPath: z.string().optional().describe('Optional path to save to (defaults to currently loaded missionPath)'),
            description: z.string().optional().describe('Backup transaction log description'),
            dryRun: z.boolean().optional().describe('Preview deterministic diff and validation without writing to disk (default false)'),
            maxChanges: z.number().int().min(1).max(10000).optional().describe('Safety cap on total diff changes for existing missions (default 100)'),
            allowBulk: z.boolean().optional().describe('Allow saving more than maxChanges changes (default false)'),
            diffAgainst: z.string().optional().describe('Diff baseline: "loaded" (default), "file", or explicit baseline file path'),
            allowErrors: z.boolean().optional().describe('Force save even if validation errors exist (default false)'),
            syncMeta: z.boolean().optional().describe('Automatically create/sync sibling meta.json (default true)'),
            syncLayout: z.boolean().optional().describe('Automatically create sibling objective-graph.layout.json if missing (default true)'),
            regenerateLayout: z.boolean().optional().describe('Force regenerate objective-graph.layout.json even if one already exists (default false)')
        },
        annotations: MUTATE
    },
    wrap((args) => bridge.saveMission(args))
);

// ==================== PHASE 5.1: COMPLETE MISSION AUTHORING TOOLS ====================

registerAlias(
    'nome_upsert_entities',
    'nome_patch / nome_ops',
    {
        title: 'Batch Create or Update Entities',
        description: 'Atomically create or update multiple entities across categories in one call. Supports yawDeg/pitchDeg/rollDeg orientation helpers and SavedMount normalization on every item.',
        inputSchema: {
            items: z.array(z.object({
                category: z.enum(ENTITY_CATEGORIES),
                entity: z.record(z.string(), z.any())
            })).min(1).describe('Array of { category, entity } objects to upsert')
        },
        annotations: MUTATE
    },
    wrap(({ items }) => bridge.upsertEntities(items))
);

server.registerTool(
    'nome_clone_entities',
    {
        title: 'Clone Entities with Offset & Yaw Rotation',
        description: 'Clone one or more existing entities around their shared XZ centroid with position offset, yaw rotation (also rotating waypoints and quaternions), collision-free UniqueNames, and optional faction override.',
        inputSchema: {
            sourceNames: z.array(z.string()).min(1).describe('Existing entity UniqueNames to clone'),
            offset: z.object({ x: z.number().optional(), y: z.number().optional(), z: z.number().optional() }).optional().describe('World offset { x, y, z } applied to clones'),
            rotateYawDeg: z.number().optional().describe('Clockwise yaw rotation in degrees around shared centroid (default 0)'),
            namePrefix: z.string().optional().describe('Optional prefix for generated UniqueNames'),
            nameSuffix: z.string().optional().describe('Optional suffix for generated UniqueNames (default "_clone")'),
            targetFaction: z.string().optional().describe('Optional faction override for cloned entities')
        },
        annotations: MUTATE
    },
    wrap((args) => bridge.cloneEntities(args))
);

server.registerTool(
    'nome_place_prefab',
    {
        title: 'List or Place NOME Composite Prefab',
        description: 'Place a NOME composite prefab JSON (from prefab/<name>.json or prefabPath) into the loaded V6 mission at a target position and yaw rotation, or set listOnly=true to list available prefabs.',
        inputSchema: {
            listOnly: z.boolean().optional().describe('If true, lists available prefabs in prefab/ without modifying the mission'),
            prefabName: z.string().optional().describe('Prefab name in prefab/ folder (without or with .json)'),
            prefabPath: z.string().optional().describe('Explicit absolute path to a prefab .json file'),
            position: z.object({ x: z.number(), y: z.number(), z: z.number() }).optional().describe('Target world position for prefab origin'),
            rotateYawDeg: z.number().optional().describe('Yaw rotation in degrees (default 0)'),
            faction: z.string().optional().describe('Optional faction override for placed objects'),
            groupPrefix: z.string().optional().describe('Optional NOME g-<groupPrefix>_ UniqueName prefix')
        },
        annotations: MUTATE
    },
    wrap(async (args) => {
        if (args.listOnly) return bridge.listPrefabs();
        return bridge.placePrefab(args);
    })
);

registerAlias(
    'nome_list_airbases',
    'nome_query (path="airbases[*]")',
    {
        title: 'List Mission-Configured Airbases (Static JSON)',
        description: 'List all SavedAirbase overrides/custom airbases configured in the loaded mission JSON (ID, DisplayName, faction, capture settings, Tower, runway counts).',
        inputSchema: {
            faction: z.string().optional().describe('Optional faction filter'),
            pattern: z.string().optional().describe('Optional regex filter on UniqueName or DisplayName')
        },
        annotations: READ_ONLY
    },
    wrap((args) => bridge.listAirbases(args))
);

registerAlias(
    'nome_get_airbase',
    'nome_query (path="airbases[*]", includeReferences=true)',
    {
        title: 'Get Mission Airbase Details',
        description: 'Get the full SavedAirbase JSON entry from mission.airbases by UniqueName plus any CaptureAirbase/ModifyAirbase references.',
        inputSchema: {
            uniqueName: z.string().describe('Airbase UniqueName (e.g., Airbase10 or CustomAirbase_1)')
        },
        annotations: READ_ONLY
    },
    wrap(({ uniqueName }) => {
        const res = bridge.getAirbase(uniqueName);
        if (!res) throw new Error(`Airbase "${uniqueName}" not found in mission.airbases.`);
        return res;
    })
);

registerAlias(
    'nome_upsert_airbase',
    'nome_patch / nome_ops',
    {
        title: 'Create or Override Mission Airbase',
        description: 'Create or update a SavedAirbase entry in mission.airbases (e.g., override a map airbase faction, Disabled, Capturable, CaptureDefense, CaptureRange, DisplayName, or custom Tower).',
        inputSchema: {
            airbase: z.record(z.string(), z.any()).describe('SavedAirbase JSON object (must contain UniqueName)')
        },
        annotations: MUTATE
    },
    wrap(({ airbase }) => bridge.upsertAirbase(airbase))
);

registerAlias(
    'nome_delete_airbase',
    'nome_ops (op="delete")',
    {
        title: 'Delete Mission Airbase Override',
        description: 'Delete a SavedAirbase entry from mission.airbases (guarded against CaptureAirbase/ModifyAirbase references unless removeReferences=true).',
        inputSchema: {
            uniqueName: z.string().describe('Airbase UniqueName to delete'),
            removeReferences: z.boolean().optional().describe('Clean up references automatically before deleting (default false)')
        },
        annotations: DESTRUCTIVE
    },
    wrap(({ uniqueName, removeReferences }) => bridge.deleteAirbase(uniqueName, { removeReferences }))
);

registerAlias(
    'nome_list_unit_groups',
    'nome_query (path="unitGroups[*]")',
    {
        title: 'List Mission Unit Groups (Formations)',
        description: 'List all SavedUnitGroup entries in the loaded mission along with their leaderUniqueName, formation { shape, spacing }, and member unit UniqueNames.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(() => bridge.listUnitGroups())
);

registerAlias(
    'nome_get_unit_group',
    'nome_query (path="unitGroups[*]", includeReferences=true)',
    {
        title: 'Get Unit Group Details & Members',
        description: 'Retrieve a SavedUnitGroup by UniqueName, all entities assigned via groupUniqueName, and referencing outcomes.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the unitGroup')
        },
        annotations: READ_ONLY
    },
    wrap(({ uniqueName }) => {
        const res = bridge.getUnitGroup(uniqueName);
        if (!res) throw new Error(`UnitGroup "${uniqueName}" not found.`);
        return res;
    })
);

registerAlias(
    'nome_upsert_unit_group',
    'nome_patch / nome_ops',
    {
        title: 'Create or Update Unit Group (Formation)',
        description: 'Create or update a SavedUnitGroup (e.g., 4-ship bomber formation with shape Box/Rings/Column/Defensive/Offensive) and optionally assign memberUniqueNames (automatically setting entity.groupUniqueName on members).',
        inputSchema: {
            unitGroup: z.object({
                UniqueName: z.string(),
                DisplayName: z.string().optional(),
                leaderUniqueName: z.string().optional(),
                formation: z.object({
                    shape: z.enum(['None', 'Rings', 'Column', 'Box', 'Defensive', 'Offensive']).optional(),
                    spacing: z.number().positive().optional()
                }).optional()
            }).describe('SavedUnitGroup definition'),
            memberUniqueNames: z.array(z.string()).optional().describe('Optional list of existing unit UniqueNames to assign into this formation')
        },
        annotations: MUTATE
    },
    wrap(({ unitGroup, memberUniqueNames }) => bridge.upsertUnitGroup(unitGroup, { memberUniqueNames }))
);

registerAlias(
    'nome_delete_unit_group',
    'nome_ops (op="delete")',
    {
        title: 'Delete Unit Group Safely',
        description: 'Delete a SavedUnitGroup by UniqueName. Blocks if member entities or outcomes reference it unless removeReferences=true.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the unitGroup'),
            removeReferences: z.boolean().optional().describe('Automatically clear member groupUniqueName and outcome references (default false)')
        },
        annotations: DESTRUCTIVE
    },
    wrap(({ uniqueName, removeReferences }) => bridge.deleteUnitGroup(uniqueName, { removeReferences }))
);

registerAlias(
    'nome_get_settings',
    'nome_query (path="missionSettings")',
    {
        title: 'Get Root Mission Settings & Metadata',
        description: 'Read missionName, MapKey, missionSettings (description, Tags, playerMode, respawn, rank/escalation thresholds, cameraStartPosition), and sibling meta.json.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(() => bridge.getSettings())
);

registerAlias(
    'nome_update_settings',
    'nome_patch (path="missionSettings")',
    {
        title: 'Update Root Mission Settings',
        description: 'Merge updates into missionSettings (description, Tags, playerMode, allowRespawn, playerStartingRank, rankMultiplier, nuclearEscalationThreshold, strategicEscalationThreshold, cameraStartPosition, etc.), missionName, or mapKey.',
        inputSchema: {
            settings: z.record(z.string(), z.any()).describe('MissionSettings fields (plus optional missionName and mapKey) to merge')
        },
        annotations: MUTATE
    },
    wrap(({ settings }) => bridge.updateSettings(settings))
);

registerAlias(
    'nome_get_environment',
    'nome_query (path="environment")',
    {
        title: 'Get Mission Environment & Weather',
        description: 'Read mission.environment (timeOfDay, timeFactor, weatherIntensity, cloudAltitude, cloudRandom, windSpeed, windTurbulence, windHeading, windRandom, windRandomHeading, moonPhase).',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(() => bridge.getEnvironment())
);

registerAlias(
    'nome_update_environment',
    'nome_patch (path="environment")',
    {
        title: 'Update Mission Environment & Weather',
        description: 'Merge numeric updates into mission.environment (e.g., timeOfDay 0..24, weatherIntensity 0..1, cloudAltitude, windSpeed, windHeading, moonPhase).',
        inputSchema: {
            environment: z.record(z.string(), z.number()).describe('MissionEnvironment numeric fields to update')
        },
        annotations: MUTATE
    },
    wrap(({ environment }) => bridge.updateEnvironment(environment))
);

registerAlias(
    'nome_list_factions',
    'nome_query (path="factions[*]")',
    {
        title: 'List Mission Faction Configurations',
        description: 'Read all MissionFaction entries in mission.factions (funds, regularIncome, killReward, AIAircraftLimit, warheads, reserves, restrictions, supplies).',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(() => bridge.listFactions())
);

registerAlias(
    'nome_update_faction',
    'nome_patch (path="factions[*]")',
    {
        title: 'Create or Update Mission Faction Settings',
        description: 'Update economy, AI limits, nuclear warheads, airframe/vehicle reserves, aircraft/weapon restrictions, supplies, or cameraStartPosition for a faction (e.g., Boscali or Primeva).',
        inputSchema: {
            factionName: z.string().describe('Faction name (e.g., "Boscali" or "Primeva")'),
            settings: z.record(z.string(), z.any()).describe('MissionFaction fields to merge')
        },
        annotations: MUTATE
    },
    wrap(({ factionName, settings }) => bridge.updateFaction(factionName, settings))
);

server.registerTool(
    'nome_validate_loadout',
    {
        title: 'Validate Aircraft Hardpoint Loadout',
        description: 'Validate an ordered array of weaponMount keys or V6 SavedMount objects against an aircraft\'s exported hardpointSets, slot legality, and precluding bay/pylon rules, returning canonical V6 SavedLoadout.Selected entries and flight envelope stats.',
        inputSchema: {
            aircraftType: z.string().describe('Aircraft Encyclopedia jsonKey (e.g., Darkreach, Fighter1, Multirole1)'),
            selected: z.array(z.any()).describe('Array of weaponMount jsonKeys (or "" / null for empty, or V6 { Type, Key } / { Type, Cargo } objects) in hardpoint slot order')
        },
        annotations: READ_ONLY
    },
    wrap(({ aircraftType, selected }) => schemaRegistry.validateLoadout(aircraftType, selected))
);

server.registerTool(
    'nome_set_aircraft_loadout',
    {
        title: 'Validate and Set Mission Aircraft Loadout',
        description: 'Validate and assign a legal V6 SavedLoadout (plus optional fuel 0..1 and startingSpeed m/s checked against stall/max speed) onto an aircraft entity in the loaded mission.',
        inputSchema: {
            uniqueName: z.string().describe('UniqueName of the aircraft entity in the loaded mission'),
            selected: z.array(z.any()).describe('Ordered hardpoint mount array (weaponMount jsonKey strings, "" for Empty, or V6 SavedMount objects)'),
            fuel: z.number().min(0).max(1).optional().describe('Optional fuel ratio (0.0 to 1.0)'),
            startingSpeed: z.number().min(0).optional().describe('Optional startingSpeed in m/s')
        },
        annotations: MUTATE
    },
    wrap((args) => bridge.setAircraftLoadout(args))
);

server.registerTool(
    'nome_generate_objective_layout',
    {
        title: 'Generate Objective Graph Editor Layout',
        description: 'Compute clean left-to-right topological DAG coordinates for all objectives and outcomes (GraphLayoutJson format) and optionally save sibling objective-graph.layout.json.',
        inputSchema: {
            saveToDisk: z.boolean().optional().describe('Write objective-graph.layout.json next to the mission file (default false)'),
            targetLayoutPath: z.string().optional().describe('Optional explicit path for objective-graph.layout.json'),
            layerSpacingX: z.number().positive().optional().describe('Horizontal spacing between DAG columns (default 360)'),
            rowSpacingY: z.number().positive().optional().describe('Vertical spacing between sibling nodes (default 170)')
        },
        annotations: MUTATE
    },
    wrap((args) => bridge.generateObjectiveLayout(args))
);

server.registerTool(
    'nome_render_tactical_map',
    {
        title: 'Render 2D Tactical Overview Map (SVG)',
        description: 'Generate a 2D SVG tactical map of the loaded mission showing airbases, runways, roads, faction-colored directional unit icons, SAM/AAA range rings, formation links, and convoy/waypoint routes.',
        inputSchema: {
            outputPath: z.string().optional().describe('Optional file path to save the .svg tactical map'),
            width: z.number().int().min(400).max(4096).optional().describe('SVG width in pixels (default 1200)'),
            height: z.number().int().min(300).max(4096).optional().describe('SVG height in pixels (default 900)'),
            showSamRings: z.boolean().optional().describe('Render SAM/AAA threat rings (default true)'),
            showWaypoints: z.boolean().optional().describe('Render unit waypoint/convoy route vectors (default true)'),
            showAirbases: z.boolean().optional().describe('Render airbases and runways (default true)'),
            showLabels: z.boolean().optional().describe('Render unit and airbase labels (default true)'),
            useLiveContext: z.boolean().optional().describe('Automatically overlay live map airbases and nearby roads if a headless instance is running (default true)')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ useLiveContext = true, ...opts }) => {
        let liveAirbases = null;
        let liveRoads = null;
        if (useLiveContext && headlessRef.current && headlessRef.current.proc) {
            try {
                const abRes = await headlessRef.current.command('nome-get-airbase-layout', ['*'], 8000);
                if (abRes.ok && Array.isArray(abRes.body?.airbases)) {
                    liveAirbases = abRes.body.airbases;
                }
                const rdRes = await headlessRef.current.command('nome-list-roads', [JSON.stringify({ limit: 150 })], 8000);
                if (rdRes.ok && Array.isArray(rdRes.body?.roads)) {
                    liveRoads = rdRes.body.roads;
                }
            } catch {
                // Fallback cleanly to static mission data
            }
        }
        return bridge.renderTacticalMap({ ...opts, liveAirbases, liveRoads });
    })
);

// ==================== LIVE HEADLESS GAME BRIDGE TOOLS ====================

server.registerTool(
    'no_start_instance',
    {
        title: 'Start Headless Nuclear Option Test Instance',
        description: 'Launch headless Nuclear Option (-batchmode -nographics) with NomeBridgePlugin enabled (--doorstop-enabled true) on an isolated temp config, load either a custom missionPath or a built-in mission, and wait until the mission is running.',
        inputSchema: {
            missionPath: z.string().optional().describe('Absolute path to a custom V6 mission JSON file (expects <dir>/<MissionName>/<MissionName>.json)'),
            missionName: z.string().optional().describe('Mission name (defaults to "Escalation" if missionPath omitted)'),
            missionGroup: z.enum(['BuiltIn', 'User', 'Workshop', 'Tutorial', 'Free Flight', 'Default']).optional().describe('Mission group (auto-set to "User" when missionPath is provided, else "BuiltIn")'),
            remotePort: z.number().int().min(1024).max(65535).optional().describe('TCP port for ServerRemoteCommands (default 17781)'),
            recordTacview: z.boolean().optional().describe('Enable Tacview recording (default false)')
        },
        annotations: MUTATE
    },
    wrap(async ({ missionPath, missionName, missionGroup, remotePort = 17781, recordTacview = false }) => {
        if (headlessRef.current && headlessRef.current.proc) {
            throw new Error('A headless Nuclear Option instance is already running. Call no_stop_instance first.');
        }
        const opts = resolveMissionStartOptions({ missionPath, missionName, missionGroup });
        headlessRef.current = new HeadlessServerController({ remotePort });
        try {
            const started = await headlessRef.current.start({
                ...opts,
                enablePlugin: true,
                recordTacview,
                readyTimeoutMs: 60000
            });
            const ping = await waitForMissionRunning(headlessRef.current, 45000);
            return { started, ping };
        } catch (err) {
            const logTail = headlessRef.current.readLogTail(2500);
            await headlessRef.current.stop({ cleanupTemp: true });
            headlessRef.current = null;
            throw new Error(`${err.message}${logTail ? `\n--- Log Tail ---\n${logTail}` : ''}`);
        }
    })
);

server.registerTool(
    'no_stop_instance',
    {
        title: 'Stop Headless Nuclear Option Instance',
        description: 'Cleanly terminate the running headless Nuclear Option instance and remove its temporary config/log directory (set keepLogs=true to archive server.log into logs/headless-<timestamp>.log first).',
        inputSchema: {
            keepLogs: z.boolean().optional().describe('Copy headless server.log to logs/headless-<timestamp>.log before cleanup (default false)')
        },
        annotations: DESTRUCTIVE
    },
    wrap(async ({ keepLogs = false } = {}) => {
        if (!headlessRef.current) return { stopped: true, wasRunning: false, savedLogPath: null };
        const stopRes = await headlessRef.current.stop({ cleanupTemp: true, keepLogs });
        headlessRef.current = null;
        return { stopped: true, wasRunning: true, savedLogPath: stopRes?.savedLogPath || null };
    })
);

server.registerTool(
    'no_get_world_state',
    {
        title: 'Get Live Mission World State',
        description: 'Query the running headless Nuclear Option instance for isRunning, missionName, missionTime, timeScale, unitCount, missionStartStatus, lastException, errorLogCount, LoadErrors, activeObjectives, and allObjectives.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(async () => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-get-state');
        if (!res.ok) throw new Error(`nome-get-state failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

registerAlias(
    'no_get_objective_events',
    'no_query (path="events[*]")',
    {
        title: 'Get Live Objective & Unit Event Log',
        description: 'Retrieve chronological runtime events (runner_hooked, objective_started, objective_completed, unit_spawned, unit_disabled, outcome_triggered) from the running headless instance.',
        inputSchema: {
            clear: z.boolean().optional().describe('Clear the event buffer after reading (default false)')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ clear = false }) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-get-events', clear ? ['clear'] : []);
        if (!res.ok) throw new Error(`nome-get-events failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

registerAlias(
    'no_list_live_units',
    'no_query (path="units[*]")',
    {
        title: 'List Live Units in Running Mission',
        description: 'Query live units from UnitRegistry in the running headless Nuclear Option mission (including real runtime coordinates for <MAP_UNIT>++... buildings), with category, faction, pattern, 2D/3D spatial radius, and offset pagination.',
        inputSchema: {
            category: z.enum(['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'containers', 'missiles', 'pilots']).optional().describe('Optional runtime unit category filter'),
            faction: z.string().optional().describe('Faction filter (e.g. Boscali, Primeva, Neutral) or "*" for all'),
            pattern: z.string().optional().describe('Substring filter on UniqueName or unit type jsonKey'),
            near: z.object({
                x: z.number(),
                y: z.number().optional(),
                z: z.number()
            }).optional().describe('Center point for vicinity search (uses XZ distance if y is omitted, 3D distance if y is provided)'),
            radius: z.number().positive().optional().describe('Search radius in meters (used with near)'),
            includeDisabled: z.boolean().optional().describe('Include disabled/destroyed units (default true)'),
            offset: z.number().int().min(0).optional().describe('Pagination offset (default 0)'),
            limit: z.number().int().min(1).max(1000).optional().describe('Max units to return (default 100, max 1000)')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ category, faction, pattern, near, radius, includeDisabled = true, offset = 0, limit = 100 }) => {
        const ctrl = await ensureHeadlessRunning();
        const queryPayload = {
            category: category || null,
            faction: faction || null,
            pattern: pattern || null,
            includeDisabled,
            offset,
            limit,
            nearX: near ? near.x : null,
            nearY: near && typeof near.y === 'number' ? near.y : null,
            nearZ: near ? near.z : null,
            radius: near && typeof radius === 'number' ? radius : null
        };
        const res = await ctrl.command('nome-list-units', [JSON.stringify(queryPayload)], 10000);
        if (!res.ok) throw new Error(`nome-list-units failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_spawn_object',
    {
        title: 'Spawn Live Unit or Object',
        description: 'Dynamically spawn a vehicle, ship, building, scenery, or aircraft into the running headless Nuclear Option mission using an Encyclopedia jsonKey.',
        inputSchema: {
            typeJsonKey: z.string().describe('Exact Encyclopedia jsonKey (e.g., LightTruck1_AA, SPAAG1)'),
            faction: z.string().describe('Faction name (Boscali, Primeva, or Neutral)'),
            x: z.number().describe('GlobalPosition X'),
            y: z.number().describe('GlobalPosition Y (altitude/height)'),
            z: z.number().describe('GlobalPosition Z'),
            uniqueName: z.string().optional().describe('Optional UniqueName for the spawned unit')
        },
        annotations: MUTATE
    },
    wrap(async ({ typeJsonKey, faction, x, y, z: zCoord, uniqueName }) => {
        const ctrl = await ensureHeadlessRunning();
        const args = [typeJsonKey, faction, String(x), String(y), String(zCoord)];
        if (uniqueName) args.push(uniqueName);
        const res = await ctrl.command('nome-spawn-unit', args);
        if (!res.ok) throw new Error(`nome-spawn-unit failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_destroy_unit',
    {
        title: 'Destroy Live Unit',
        description: 'Disable/destroy a live unit by UniqueName in the running mission (triggers UnitRegistry.onUnitDisabled and DestroyUnits objectives).',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the live unit')
        },
        annotations: DESTRUCTIVE
    },
    wrap(async ({ uniqueName }) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-destroy-unit', [uniqueName]);
        if (!res.ok) throw new Error(`nome-destroy-unit failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_set_timescale',
    {
        title: 'Set Simulation Time Scale',
        description: 'Set Unity Time.timeScale (0.1 to 10.0) on the running headless server to fast-forward scenario testing.',
        inputSchema: {
            scale: z.number().min(0.1).max(10.0).describe('Time scale multiplier (0.1..10.0)')
        },
        annotations: MUTATE
    },
    wrap(async ({ scale }) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-set-timescale', [String(scale)]);
        if (!res.ok) throw new Error(`nome-set-timescale failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_trigger_objective',
    {
        title: 'Trigger Objective State',
        description: 'Force-start, complete, or stop a named objective in the running headless mission.',
        inputSchema: {
            action: z.enum(['start', 'complete', 'stop']).describe('Action to perform on the objective'),
            uniqueName: z.string().describe('Exact UniqueName of the objective')
        },
        annotations: MUTATE
    },
    wrap(async ({ action, uniqueName }) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-trigger-objective', [action, uniqueName]);
        if (!res.ok) throw new Error(`nome-trigger-objective failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_trigger_outcome',
    {
        title: 'Trigger Outcome Manually',
        description: 'Manually execute a named outcome in the running headless mission.',
        inputSchema: {
            uniqueName: z.string().describe('Exact UniqueName of the outcome')
        },
        annotations: MUTATE
    },
    wrap(async ({ uniqueName }) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-trigger-outcome', [uniqueName]);
        if (!res.ok) throw new Error(`nome-trigger-outcome failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_test_mission',
    {
        title: 'Run End-to-End Headless Mission Test',
        description: 'One-shot automated mission tester: boots headless Nuclear Option on a custom missionPath (or built-in mission), verifies LoadErrors + missionStartStatus + runtime exceptions, executes optional test actions, returns final state, event timeline, and captured engine logs/diagnostics, and shuts down cleanly.',
        inputSchema: {
            missionPath: z.string().optional().describe('Absolute path to a custom V6 mission JSON file'),
            missionName: z.string().optional().describe('Mission name (defaults to Escalation if missionPath omitted)'),
            missionGroup: z.enum(['BuiltIn', 'User', 'Workshop', 'Tutorial', 'Free Flight', 'Default']).optional(),
            remotePort: z.number().int().min(1024).max(65535).optional().describe('TCP port (default 17782)'),
            keepLogs: z.boolean().optional().describe('Persist server.log to logs/headless-<timestamp>.log after test (default false; auto-saved on failure)'),
            actions: z.array(z.object({
                type: z.enum(['wait_ms', 'set_timescale', 'spawn_unit', 'destroy_unit', 'trigger_objective', 'trigger_outcome']),
                ms: z.number().int().min(100).max(30000).optional(),
                scale: z.number().min(0.1).max(10.0).optional(),
                typeJsonKey: z.string().optional(),
                faction: z.string().optional(),
                x: z.number().optional(),
                y: z.number().optional(),
                z: z.number().optional(),
                uniqueName: z.string().optional(),
                action: z.enum(['start', 'complete', 'stop']).optional()
            })).optional().describe('Optional ordered list of runtime test actions to execute after mission loads')
        },
        annotations: MUTATE
    },
    wrap(async ({ missionPath, missionName, missionGroup, remotePort = 17782, keepLogs = false, actions = [] }) => {
        const opts = resolveMissionStartOptions({ missionPath, missionName, missionGroup });
        const ctrl = new HeadlessServerController({ remotePort });
        const actionResults = [];
        let testFailed = false;
        let savedLogPath = null;
        try {
            await ctrl.start({ ...opts, enablePlugin: true, readyTimeoutMs: 60000 });
            await waitForMissionRunning(ctrl, 45000);
            const initialState = (await ctrl.command('nome-get-state')).body;

            for (const step of actions) {
                if (step.type === 'wait_ms') {
                    await new Promise((r) => setTimeout(r, step.ms || 1000));
                    actionResults.push({ step, ok: true });
                } else if (step.type === 'set_timescale') {
                    const r = await ctrl.command('nome-set-timescale', [String(step.scale ?? 1.0)]);
                    actionResults.push({ step, ok: r.ok, body: r.body });
                } else if (step.type === 'spawn_unit') {
                    const a = [step.typeJsonKey, step.faction || 'Boscali', String(step.x ?? 0), String(step.y ?? 50), String(step.z ?? 0)];
                    if (step.uniqueName) a.push(step.uniqueName);
                    const r = await ctrl.command('nome-spawn-unit', a);
                    actionResults.push({ step, ok: r.ok, body: r.body });
                } else if (step.type === 'destroy_unit') {
                    const r = await ctrl.command('nome-destroy-unit', [step.uniqueName]);
                    actionResults.push({ step, ok: r.ok, body: r.body });
                } else if (step.type === 'trigger_objective') {
                    const r = await ctrl.command('nome-trigger-objective', [step.action || 'complete', step.uniqueName]);
                    actionResults.push({ step, ok: r.ok, body: r.body });
                } else if (step.type === 'trigger_outcome') {
                    const r = await ctrl.command('nome-trigger-outcome', [step.uniqueName]);
                    actionResults.push({ step, ok: r.ok, body: r.body });
                }
            }

            const finalState = (await ctrl.command('nome-get-state')).body;
            const events = (await ctrl.command('nome-get-events')).body;
            const logs = await getLiveLogs(ctrl, { tail: 200, level: 'error' });

            const loadErrCount = finalState?.loadErrors?.errorAndExceptionsCount ?? 0;
            const missionStartStatus = finalState?.missionStartStatus || 'Unknown';
            const lastException = finalState?.lastException || logs?.lastException || null;
            const diagnostics = [];
            if (loadErrCount > 0) {
                diagnostics.push(`Mission reported ${loadErrCount} LoadErrors.`);
            }
            if (missionStartStatus === 'NotStarted') {
                diagnostics.push('Mission Start objective remained NotStarted (an engine exception likely aborted MissionRunner.OnMissionStart).');
            }
            if (lastException) {
                diagnostics.push(`Runtime exception captured: ${lastException.message}`);
            }

            const passed = loadErrCount === 0 && missionStartStatus !== 'NotStarted' && !lastException;
            testFailed = !passed;

            const stopRes = await ctrl.stop({ cleanupTemp: true, keepLogs: keepLogs || testFailed });
            savedLogPath = stopRes?.savedLogPath || null;

            return {
                passed,
                missionStartStatus,
                lastException,
                diagnostics,
                savedLogPath,
                mission: opts,
                initialState,
                actionResults,
                finalState,
                events,
                logs
            };
        } catch (err) {
            await ctrl.stop({ cleanupTemp: true, keepLogs: true });
            throw err;
        }
    })
);

// ==================== PHASE 5.2, 5.3 & 5.4: LIVE SPATIAL, ROAD, TACVIEW & UPGRADE TOOLS ====================

server.registerTool(
    'no_export_encyclopedia',
    {
        title: 'Export Fresh Live Encyclopedia & Map Airbase Catalog',
        description: 'Export the full live Encyclopedia catalog (including per-aircraft hardpointSets, flightEnvelope stats, standardLoadouts, units, and weaponMounts) to schemas/encyclopedia.json and also sync built-in map airbases into schemas/maps.json, reloading SchemaRegistry.',
        inputSchema: {
            outputPath: z.string().optional().describe('Optional output path (defaults to schemas/encyclopedia.json)'),
            exportMapAirbases: z.boolean().optional().describe('Also export current map built-in airbases into schemas/maps.json (default true)')
        },
        annotations: MUTATE
    },
    wrap(async ({ outputPath, exportMapAirbases = true } = {}) => {
        const ctrl = await ensureHeadlessRunning();
        const dest = outputPath ? path.resolve(outputPath) : path.join(DEFAULT_SCHEMAS_DIR, 'encyclopedia.json');
        const res = await ctrl.command('nome-export-encyclopedia', [dest], 15000);
        if (!res.ok) throw new Error(`nome-export-encyclopedia failed (${res.statusName}): ${res.rawBody}`);
        schemaRegistry.reloadEncyclopedia();
        let mapAirbasesExport = null;
        if (exportMapAirbases) {
            try {
                const mapsDest = path.join(DEFAULT_SCHEMAS_DIR, 'maps.json');
                const mRes = await ctrl.command('nome-export-map-airbases', [mapsDest], 10000);
                if (mRes.ok) {
                    mapAirbasesExport = mRes.body;
                    schemaRegistry.reloadMapsCatalog();
                }
            } catch {
                // Non-fatal if running against older plugin
            }
        }
        return { ...res.body, mapAirbasesExport };
    })
);

registerAlias(
    'no_list_airbases',
    'no_query (path="airbases[*]")',
    {
        title: 'List All Live Airbases on Loaded Terrain',
        description: 'Query all live Airbase instances on the loaded terrain (including un-overridden Neutral map airbases and carrier airbases), returning uniqueName, displayName, faction, world position, capture radius, tower, and attached building UniqueNames.',
        inputSchema: {
            faction: z.string().optional().describe('Optional faction filter (e.g. Boscali, Primeva, Neutral)')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ faction = '*' } = {}) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-list-airbases', [faction || '*'], 8000);
        if (!res.ok) throw new Error(`nome-list-airbases failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_get_airbase_layout',
    {
        title: 'Get Live Airbase Runways, Taxiways, Hangars & Exclusion Layout',
        description: 'Return full exclusion and operational geometry for one (or all) live airbases: runway start/end/width/heading/OBB, taxiway polylines & apron bounds, aircraft hangar spawn transforms, vertical landing pads, service points, and attached building footprints.',
        inputSchema: {
            airbase: z.string().optional().describe('Airbase uniqueName or displayName (omit or pass "*" to retrieve all airbases on the map)')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ airbase = '*' } = {}) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-get-airbase-layout', [airbase || '*'], 10000);
        if (!res.ok) throw new Error(`nome-get-airbase-layout failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_list_maps',
    {
        title: 'List All Nuclear Option Maps & Loaded Terrain Bounds',
        description: 'List all valid Nuclear Option MapKey values (e.g., Heartland, Terrain_naval) from MapLoader plus bounds, sea level, and road/sea-lane counts for the currently loaded map.',
        inputSchema: {},
        annotations: READ_ONLY
    },
    wrap(async () => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-list-maps', [], 8000);
        if (!res.ok) throw new Error(`nome-list-maps failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_sample_terrain',
    {
        title: 'Batch Sample Live Terrain Elevation, Slope & Surface Type',
        description: 'Given a list of (x, z) coordinates on the loaded map, return groundY elevation, surface normal, slopeDeg, isUnderwater, isTerrainCollider, surfaceCollider, onRunway, onTaxiwayOrApron, onRoad, and onBridge.',
        inputSchema: {
            points: z.array(z.object({
                x: z.number(),
                z: z.number()
            })).min(1).max(500).describe('List of { x, z } world coordinates to sample')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ points }) => {
        const ctrl = await ensureHeadlessRunning();
        return sampleLiveTerrainChunked(ctrl, points, 25);
    })
);

server.registerTool(
    'no_check_placement',
    {
        title: 'Verify Unit Physics, Slope, Water & Runway Clearance',
        description: 'Run a live Unity OverlapBox + full oriented footprint (center, 4 corners, 4 edge midpoints) flatness, water, natural-terrain, road, and runway/taxiway/apron clearance check for candidate (x, z) points and a unit typeJsonKey (or custom footprint), returning valid, groundY, spawnY, slopeDeg, isTerrainCollider, reasons, and blockingColliders.',
        inputSchema: {
            points: z.array(z.object({
                x: z.number(),
                z: z.number()
            })).min(1).max(200).describe('Candidate { x, z } placement coordinates'),
            typeJsonKey: z.string().optional().describe('Unit Encyclopedia jsonKey (auto-resolves width/length/height and naval vs ground rules)'),
            radius: z.number().positive().optional().describe('Optional custom footprint radius in meters if typeJsonKey omitted'),
            yawDeg: z.number().optional().describe('Unit yaw heading in degrees (default 0)'),
            maxSlopeDeg: z.number().positive().optional().describe('Maximum allowed ground slope in degrees (default 18)'),
            allowWater: z.boolean().optional().describe('Allow water placement (default false for ground units, true for ships)'),
            allowRunwayOrApron: z.boolean().optional().describe('Allow placement on runways/taxiways/aprons (default false)'),
            allowRoads: z.boolean().optional().describe('Allow placement on map roads (default true)'),
            runwayClearance: z.number().min(0).optional().describe('Extra lateral clearance in meters beyond runway half-width (default 20; use 45-60 for tall buildings)'),
            requireNaturalTerrain: z.boolean().optional().describe('Require every footprint sample to sit on natural TerrainCollider rather than paved concrete apron meshes (default false)')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ points, ...opts }) => {
        const ctrl = await ensureHeadlessRunning();
        const chunkSize = 15;
        const allResults = [];
        let footprint = null;
        let validCount = 0;

        for (let i = 0; i < points.length; i += chunkSize) {
            const pairs = points.slice(i, i + chunkSize).map((p) => [
                Math.round(p.x * 100) / 100,
                Math.round(p.z * 100) / 100
            ]);
            const payload = JSON.stringify({ ...opts, pairs });
            const res = await ctrl.command('nome-check-placement', [payload], 12000);
            if (!res.ok) throw new Error(`nome-check-placement failed (${res.statusName}): ${res.rawBody}`);
            footprint = res.body?.footprint || footprint;
            validCount += res.body?.validCount || 0;
            if (Array.isArray(res.body?.results)) {
                allResults.push(...res.body.results);
            }
        }

        return {
            typeJsonKey: opts.typeJsonKey || null,
            footprint,
            checkedCount: allResults.length,
            validCount,
            results: allResults
        };
    })
);

server.registerTool(
    'no_find_clear_ground',
    {
        title: 'Find Verified Collision-Free Ground Positions',
        description: 'Automatically sample and physics-verify count collision-free, ground-snapped (x, y, z) positions around a named airbase or (x, z) center point, avoiding runways, taxiways, buildings, cliffs, and water.',
        inputSchema: {
            airbase: z.string().optional().describe('Live airbase uniqueName or displayName to place units around'),
            x: z.number().optional().describe('Center X coordinate (if airbase is not specified)'),
            z: z.number().optional().describe('Center Z coordinate (if airbase is not specified)'),
            minRadius: z.number().min(0).optional().describe('Inner ring radius from center in meters (default 180)'),
            maxRadius: z.number().positive().optional().describe('Outer ring radius from center in meters (default 1000)'),
            count: z.number().int().min(1).max(64).optional().describe('Number of clear positions to find (default 4)'),
            minSpacing: z.number().positive().optional().describe('Minimum spacing in meters between returned positions (default 45)'),
            maxSlopeDeg: z.number().positive().optional().describe('Max terrain slope in degrees (default 15)'),
            avoidRunways: z.boolean().optional().describe('Avoid runways, taxiways, aprons, and hangar spawns (default true)'),
            avoidRoads: z.boolean().optional().describe('Avoid road surfaces (default true)'),
            typeJsonKey: z.string().optional().describe('Unit Encyclopedia jsonKey for exact footprint clearance (e.g., SAM_Radar1, SPAAG1)'),
            yawDeg: z.number().optional().describe('Unit yaw heading in degrees for oriented footprint checks (default 0)'),
            runwayClearance: z.number().min(0).optional().describe('Extra lateral clearance in meters beyond runway half-width (default 20)'),
            requireNaturalTerrain: z.boolean().optional().describe('Require natural TerrainCollider surface, rejecting paved concrete aprons (default false)'),
            seed: z.number().int().optional().describe('Optional deterministic sampling seed')
        },
        annotations: READ_ONLY
    },
    wrap(async (args) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-find-clear-ground', [JSON.stringify(args)], 15000);
        if (!res.ok) throw new Error(`nome-find-clear-ground failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_list_roads',
    {
        title: 'Query Map Roads or Sea Lanes',
        description: 'Query map roads (or sea lanes) near an (x, z) radius or bounding box, returning road indices, lengths, bridge flags, initial headings, and polyline points.',
        inputSchema: {
            x: z.number().optional().describe('Center X for radius search'),
            z: z.number().optional().describe('Center Z for radius search'),
            radius: z.number().positive().optional().describe('Search radius in meters'),
            minX: z.number().optional(),
            maxX: z.number().optional(),
            minZ: z.number().optional(),
            maxZ: z.number().optional(),
            limit: z.number().int().min(1).max(300).optional().describe('Max roads to return (default 50)'),
            seaLanes: z.boolean().optional().describe('Query naval seaLanes network instead of ground roads (default false)'),
            fullPoints: z.boolean().optional().describe('Return every raw polyline vertex without downsampling (default false)')
        },
        annotations: READ_ONLY
    },
    wrap(async (args) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-list-roads', [JSON.stringify(args)], 10000);
        if (!res.ok) throw new Error(`nome-list-roads failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_find_nearest_road',
    {
        title: 'Snap Coordinate to Nearest Road & Tangent Heading',
        description: 'Project an (x, z) point onto the nearest map road (or sea lane), returning the exact ground-snapped road point (x, y, z), tangent vector, forward headingDeg, oppositeHeadingDeg, and bridge flag.',
        inputSchema: {
            x: z.number().describe('World X coordinate'),
            z: z.number().describe('World Z coordinate'),
            seaLanes: z.boolean().optional().describe('Snap to naval seaLanes instead of ground roads (default false)')
        },
        annotations: READ_ONLY
    },
    wrap(async ({ x, z: zCoord, seaLanes = false }) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-find-nearest-road', [String(x), String(zCoord), String(seaLanes)], 8000);
        if (!res.ok) throw new Error(`nome-find-nearest-road failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_find_road_path',
    {
        title: 'Compute Road Path, Convoy Spawn Slots & Vehicle Waypoints',
        description: 'Run Nuclear Option\'s RoadPathfinder between start and end coordinates to return spaced V6 VehicleWaypoints plus optional road-snapped, heading-aligned convoy spawn slots (positions, yawDeg, and Unity Quaternions).',
        inputSchema: {
            startX: z.number().describe('Start world X'),
            startZ: z.number().describe('Start world Z'),
            endX: z.number().describe('Destination world X'),
            endZ: z.number().describe('Destination world Z'),
            convoyCount: z.number().int().min(0).max(32).optional().describe('Optional number of convoy vehicles to generate road-aligned spawn slots for (default 0)'),
            spacing: z.number().positive().optional().describe('Spacing in meters between convoy vehicles along the road (default 28)'),
            waypointSpacing: z.number().positive().optional().describe('Spacing in meters between generated VehicleWaypoints (default 250)'),
            seaLanes: z.boolean().optional().describe('Pathfind over naval seaLanes instead of ground roads (default false)')
        },
        annotations: READ_ONLY
    },
    wrap(async (args) => {
        const ctrl = await ensureHeadlessRunning();
        const res = await ctrl.command('nome-find-road-path', [JSON.stringify(args)], 15000);
        if (!res.ok) throw new Error(`nome-find-road-path failed (${res.statusName}): ${res.rawBody}`);
        return res.body;
    })
);

server.registerTool(
    'no_start_tacview',
    {
        title: 'Start or Check Live Tacview Telemetry Recording',
        description: 'Start Tacview ACMI telemetry recording on the running headless Nuclear Option server (wrapping built-in start-tacview & get-tacview-status).',
        inputSchema: {},
        annotations: MUTATE
    },
    wrap(async () => {
        const ctrl = await ensureHeadlessRunning();
        const startRes = await ctrl.command('start-tacview', [], 8000);
        const statusRes = await ctrl.command('get-tacview-status', [], 8000);
        return {
            startOk: startRes.ok,
            startResponse: startRes.body ?? startRes.rawBody,
            status: statusRes.body
        };
    })
);

server.registerTool(
    'no_stop_tacview',
    {
        title: 'Stop Tacview Recording & Parse Telemetry Summary',
        description: 'Stop Tacview ACMI recording on the running headless server (or parse an existing .acmi / .zip.acmi file) and return a structured telemetry summary (duration, tracked units by category/coalition, altitude envelopes, and destruction timeline).',
        inputSchema: {
            filePath: z.string().optional().describe('Optional path to an existing .acmi / .zip.acmi file to parse without stopping live recording'),
            parseSummary: z.boolean().optional().describe('Parse the ACMI recording into a structured summary (default true)')
        },
        annotations: MUTATE
    },
    wrap(async ({ filePath, parseSummary = true } = {}) => {
        let targetFile = filePath ? path.resolve(filePath) : null;
        let stopResponse = null;
        let preStopStatus = null;

        if (!targetFile) {
            const ctrl = await ensureHeadlessRunning();
            preStopStatus = (await ctrl.command('get-tacview-status', [], 5000)).body;
            const stopRes = await ctrl.command('stop-tacview', [], 10000);
            stopResponse = stopRes.body ?? stopRes.rawBody;
            targetFile = (stopRes.body && stopRes.body.filePath) || (preStopStatus && preStopStatus.filePath) || null;
            // Allow writer task a moment to finalize .zip.acmi flush
            if (targetFile) {
                await new Promise((r) => setTimeout(r, 750));
            }
        }

        let summary = null;
        if (parseSummary && targetFile) {
            try {
                summary = parseTacviewSummary(targetFile);
            } catch (err) {
                summary = { parseError: err.message, filePath: targetFile };
            }
        }

        return {
            stopped: !filePath,
            filePath: targetFile,
            preStopStatus,
            stopResponse,
            summary
        };
    })
);

server.registerTool(
    'no_upgrade_mission',
    {
        title: 'Upgrade Legacy (V1-V5) Mission to V6',
        description: 'Safely upgrade a legacy V1..V5 Nuclear Option mission JSON file to V6 using headless NuclearOption.exe -upgradeMission, automatically creating a backup (if inPlace=true) and sibling meta.json.',
        inputSchema: {
            inputPath: z.string().describe('Absolute path to the legacy mission .json file'),
            outputPath: z.string().optional().describe('Optional destination .json path (defaults to <dir>/<Name>_V6/<Name>_V6.json unless inPlace=true)'),
            inPlace: z.boolean().optional().describe('Overwrite inputPath in place after creating a .bak.json backup (default false)'),
            loadIntoBridge: z.boolean().optional().describe('Automatically load the upgraded V6 mission into the NOME bridge (default false)')
        },
        annotations: MUTATE
    },
    wrap(async ({ inputPath, outputPath, inPlace = false, loadIntoBridge = false }) => {
        const res = await upgradeMissionToV6({ inputPath, outputPath, inPlace });
        let summary = null;
        if (loadIntoBridge && res.upgraded) {
            summary = await bridge.loadMission(res.outputPath);
        }
        return { ...res, loadedMissionSummary: summary };
    })
);

async function cleanup() {
    if (headlessRef.current) {
        try { await headlessRef.current.stop({ cleanupTemp: true }); } catch {}
        headlessRef.current = null;
    }
}

return {
    server,
    bridge,
    schemaRegistry,
    includeAliases,
    cleanup,
    getHeadlessCtrl: () => headlessRef.current
};
} // end createMcpServer

async function main() {
    const instance = createMcpServer();
    process.on('SIGINT', async () => { await instance.cleanup(); process.exit(0); });
    process.on('SIGTERM', async () => { await instance.cleanup(); process.exit(0); });
    const transport = new StdioServerTransport();
    await instance.server.connect(transport);
}

if (require.main === module) {
    main().catch((err) => {
        console.error('NOME MCP Server fatal error:', err);
        process.exit(1);
    });
}

module.exports = {
    createMcpServer,
    resolveIncludeAliases
};
