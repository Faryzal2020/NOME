const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const os = require('os');
const BackupManager = require('../lib/backup-manager');
const { SchemaRegistry } = require('./schema-registry');

const ENTITY_CATEGORIES = [
    'aircraft',
    'vehicles',
    'ships',
    'buildings',
    'scenery',
    'containers',
    'missiles',
    'pilots'
];

const DEFAULT_MISSIONS_DIR = path.join(
    os.homedir(),
    'AppData',
    'LocalLow',
    'Shockfront',
    'NuclearOption',
    'Missions'
);

const UNIT_LIST_OUTCOME_FIELDS = {
    SpawnUnit: 'UnitsToSpawn',
    RemoveUnit: 'UnitsToRemove',
    RevealUnit: 'UnitsToReveal',
    ModifyUnit: 'UnitsToModify',
    ModifyFactory: 'UnitsToModify'
};

const GROUP_LIST_OUTCOME_FIELDS = {
    SpawnUnit: 'GroupsToSpawn',
    ModifyUnit: 'GroupsToModify'
};

const UNIT_LIST_OBJECTIVE_FIELDS = {
    DestroyUnits: 'targetUnits',
    SpotUnit: 'targetUnits'
};

const VALID_FORMATION_SHAPES = ['None', 'Rings', 'Column', 'Box', 'Defensive', 'Offensive'];
const VALID_PLAYER_MODES = ['SingleAndMultiplayer', 'Singleplayer', 'Multiplayer'];

/**
 * Unity ZXY Euler angles (degrees: pitch=X, yaw=Y, roll=Z) -> Unity Quaternion { x, y, z, w }.
 */
function unityEulerToQuaternion(pitchDeg = 0, yawDeg = 0, rollDeg = 0) {
    const deg2rad = Math.PI / 180.0;
    const x = (pitchDeg * deg2rad) / 2;
    const y = (yawDeg * deg2rad) / 2;
    const z = (rollDeg * deg2rad) / 2;

    const cx = Math.cos(x);
    const sx = Math.sin(x);
    const cy = Math.cos(y);
    const sy = Math.sin(y);
    const cz = Math.cos(z);
    const sz = Math.sin(z);

    return {
        x: cy * sx * cz + sy * cx * sz,
        y: sy * cx * cz - cy * sx * sz,
        z: cy * cx * sz - sy * sx * cz,
        w: cy * cx * cz + sy * sx * sz
    };
}

function quaternionToUnityEuler(q = { x: 0, y: 0, z: 0, w: 1 }) {
    const sqw = q.w * q.w;
    const sqx = q.x * q.x;
    const sqy = q.y * q.y;
    const sqz = q.z * q.z;
    const unit = sqx + sqy + sqz + sqw || 1;
    const test = q.x * q.w - q.y * q.z;
    let x, y, z;
    if (test > 0.4999 * unit) {
        y = 2 * Math.atan2(q.y, q.w);
        x = Math.PI / 2;
        z = 0;
    } else if (test < -0.4999 * unit) {
        y = -2 * Math.atan2(q.y, q.w);
        x = -Math.PI / 2;
        z = 0;
    } else {
        y = Math.atan2(2 * q.w * q.y + 2 * q.z * q.x, 1 - 2 * (sqx + sqy));
        x = Math.asin(Math.max(-1, Math.min(1, 2 * (q.w * q.x - q.y * q.z))));
        z = Math.atan2(2 * q.w * q.z + 2 * q.x * q.y, 1 - 2 * (sqz + sqx));
    }
    const norm = (deg) => ((deg % 360) + 360) % 360;
    const rad2deg = 180.0 / Math.PI;
    return {
        pitchDeg: norm(x * rad2deg),
        yawDeg: norm(y * rad2deg),
        rollDeg: norm(z * rad2deg)
    };
}

function multiplyQuaternions(a, b) {
    return {
        x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
        y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
        z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
        w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
    };
}

function rotateXZByYawDeg(dx, dz, yawDeg) {
    const rad = (yawDeg * Math.PI) / 180.0;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return {
        x: dx * c + dz * s,
        z: -dx * s + dz * c
    };
}

class MissionBridge {
    constructor(options = {}) {
        this.schemaRegistry = options.schemaRegistry || new SchemaRegistry();
        this.backupDir = options.backupDir || path.resolve(__dirname, '..', 'backups');
        this.backupManager = options.backupManager || new BackupManager(this.backupDir);
        this.defaultMissionsDir = options.defaultMissionsDir || DEFAULT_MISSIONS_DIR;

        this.missionPath = null;
        this.missionName = null;
        this.mission = null;
        this.loadedSnapshot = null;
        this.dirty = false;
        this.indexes = null;
        this.prefabDir = options.prefabDir || path.resolve(__dirname, '..', 'prefab');
    }

    /**
     * List available Nuclear Option mission JSON files in a base directory.
     * Supports listMissions(baseDirString) or listMissions({ baseDir, pattern, v6Only, limit }).
     */
    async listMissions(optionsOrBaseDir = this.defaultMissionsDir) {
        const opts = typeof optionsOrBaseDir === 'string'
            ? { baseDir: optionsOrBaseDir }
            : (optionsOrBaseDir || {});
        const baseDir = opts.baseDir || this.defaultMissionsDir;
        const regex = opts.pattern ? new RegExp(opts.pattern, 'i') : null;
        const v6Only = !!opts.v6Only;
        const limit = typeof opts.limit === 'number' && opts.limit > 0 ? opts.limit : null;

        const resolved = path.resolve(baseDir);
        if (!fsSync.existsSync(resolved)) {
            return { baseDir: resolved, exists: false, totalMatched: 0, count: 0, missions: [] };
        }

        const results = [];
        const walk = async (dir, depth = 0) => {
            if (depth > 3) return;
            const entries = await fs.readdir(dir, { withFileTypes: true });
            for (const entry of entries) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    await walk(full, depth + 1);
                } else if (
                    entry.isFile() &&
                    entry.name.toLowerCase().endsWith('.json') &&
                    entry.name.toLowerCase() !== 'meta.json' &&
                    entry.name.toLowerCase() !== 'objective-graph.layout.json'
                ) {
                    try {
                        const name = path.basename(entry.name, '.json');
                        if (regex && !regex.test(name) && !regex.test(full)) continue;
                        const stat = await fs.stat(full);
                        const raw = await fs.readFile(full, 'utf8');
                        const parsed = JSON.parse(raw);
                        const isV6 = parsed.JsonVersion === 6;
                        if (v6Only && !isV6) continue;
                        results.push({
                            name,
                            path: full,
                            jsonVersion: parsed.JsonVersion ?? null,
                            isV6,
                            mapKey: parsed.MapKey || null,
                            sizeBytes: stat.size,
                            modified: stat.mtime.toISOString()
                        });
                    } catch {
                        // Skip non-mission / invalid JSON files
                    }
                }
            }
        };

        await walk(resolved);
        results.sort((a, b) => a.name.localeCompare(b.name));
        const sliced = limit ? results.slice(0, limit) : results;
        return {
            baseDir: resolved,
            exists: true,
            totalMatched: results.length,
            count: sliced.length,
            missions: sliced
        };
    }

    /**
     * Load a mission file from disk and build in-memory indexes.
     */
    async loadMission(missionPath) {
        const resolved = path.resolve(missionPath);
        const raw = await fs.readFile(resolved, 'utf8');
        const parsed = JSON.parse(raw);

        this.missionPath = resolved;
        this.missionName = path.basename(resolved, '.json');
        this.mission = parsed;
        this.loadedSnapshot = JSON.parse(JSON.stringify(parsed));
        this.dirty = false;
        this._rebuildIndexes();

        return this.getMissionSummary();
    }

    /**
     * Create a fresh empty V6 mission in memory (call saveMission to persist).
     */
    createNewMission({ name = 'NewMission', mapKey = null, factions = ['Boscali', 'Primeva'] } = {}) {
        this.missionPath = null;
        this.missionName = name;
        const resolvedMapKey = typeof mapKey === 'string'
            ? { Type: 'GameWorldPrefab', Path: mapKey }
            : (mapKey || { Type: 'GameWorldPrefab', Path: 'Heartland' });
        this.mission = {
            JsonVersion: 6,
            MapKey: resolvedMapKey,
            missionSettings: {},
            environment: {},
            aircraft: [],
            vehicles: [],
            ships: [],
            buildings: [],
            scenery: [],
            containers: [],
            missiles: [],
            pilots: [],
            factions: factions.map((f) => ({ factionName: f })),
            airbases: [],
            unitGroups: [],
            objectives: [
                {
                    Type: 'None',
                    UniqueName: 'Mission Start',
                    Faction: '',
                    DisplayName: 'Mission Start',
                    Hidden: true,
                    Outcomes: []
                }
            ],
            outcomes: []
        };
        this.loadedSnapshot = JSON.parse(JSON.stringify(this.mission));
        this.dirty = true;
        this._rebuildIndexes();
        return { name, ...this.getMissionSummary() };
    }

    _ensureLoaded() {
        if (!this.mission) {
            throw new Error('No mission is currently loaded. Call nome_load_mission or nome_create_mission first.');
        }
    }

    _ensureV6Writable() {
        this._ensureLoaded();
        if (this.mission.JsonVersion !== 6) {
            throw new Error(
                `Loaded mission has JsonVersion=${this.mission.JsonVersion ?? 'legacy/V5'}. ` +
                `Mutations are restricted to V6 missions to prevent corrupting legacy mission files. ` +
                `Open and re-save the mission in Nuclear Option (or run -UpgradeMission) to upgrade it to V6 first.`
            );
        }
    }

    _getObjectivesArray() {
        if (!this.mission) return [];
        if (Array.isArray(this.mission.objectives)) return this.mission.objectives;
        if (this.mission.objectives && Array.isArray(this.mission.objectives.Objectives)) {
            return this.mission.objectives.Objectives;
        }
        return [];
    }

    _getOutcomesArray() {
        if (!this.mission) return [];
        if (Array.isArray(this.mission.outcomes)) return this.mission.outcomes;
        if (this.mission.objectives && Array.isArray(this.mission.objectives.Outcomes)) {
            return this.mission.objectives.Outcomes;
        }
        return [];
    }

    _rebuildIndexes() {
        const entitiesByName = new Map();
        const duplicateEntityNames = new Set();
        const countsByCategory = {};
        const countsByFaction = {};

        for (const category of ENTITY_CATEGORIES) {
            const list = Array.isArray(this.mission[category]) ? this.mission[category] : [];
            countsByCategory[category] = list.length;
            for (const entity of list) {
                const name = entity.UniqueName;
                if (name) {
                    if (entitiesByName.has(name)) duplicateEntityNames.add(name);
                    entitiesByName.set(name, { category, entity });
                }
                const faction = entity.faction || 'Neutral';
                countsByFaction[faction] = (countsByFaction[faction] || 0) + 1;
            }
        }

        const objectivesByName = new Map();
        const duplicateObjectiveNames = new Set();
        for (const obj of this._getObjectivesArray()) {
            if (obj.UniqueName) {
                if (objectivesByName.has(obj.UniqueName)) duplicateObjectiveNames.add(obj.UniqueName);
                objectivesByName.set(obj.UniqueName, obj);
            }
        }

        const outcomesByName = new Map();
        const duplicateOutcomeNames = new Set();
        for (const out of this._getOutcomesArray()) {
            if (out.UniqueName) {
                if (outcomesByName.has(out.UniqueName)) duplicateOutcomeNames.add(out.UniqueName);
                outcomesByName.set(out.UniqueName, out);
            }
        }

        const airbasesByName = new Map();
        const duplicateAirbaseNames = new Set();
        for (const ab of Array.isArray(this.mission.airbases) ? this.mission.airbases : []) {
            if (ab.UniqueName) {
                if (airbasesByName.has(ab.UniqueName)) duplicateAirbaseNames.add(ab.UniqueName);
                airbasesByName.set(ab.UniqueName, ab);
            }
        }

        const unitGroupsByName = new Map();
        const duplicateUnitGroupNames = new Set();
        for (const g of Array.isArray(this.mission.unitGroups) ? this.mission.unitGroups : []) {
            if (g.UniqueName) {
                if (unitGroupsByName.has(g.UniqueName)) duplicateUnitGroupNames.add(g.UniqueName);
                unitGroupsByName.set(g.UniqueName, g);
            }
        }

        this.indexes = {
            entitiesByName,
            duplicateEntityNames,
            countsByCategory,
            countsByFaction,
            objectivesByName,
            duplicateObjectiveNames,
            outcomesByName,
            duplicateOutcomeNames,
            airbasesByName,
            duplicateAirbaseNames,
            unitGroupsByName,
            duplicateUnitGroupNames
        };
    }

    getMissionSummary() {
        this._ensureLoaded();
        const validation = this.validateMission();
        return {
            missionPath: this.missionPath,
            jsonVersion: this.mission.JsonVersion ?? null,
            isV6: this.mission.JsonVersion === 6,
            dirty: this.dirty,
            mapKey: this.mission.MapKey || null,
            factions: (this.mission.factions || []).map((f) => f.factionName || f.Name || f),
            counts: {
                entities: this.indexes.entitiesByName.size,
                byCategory: this.indexes.countsByCategory,
                byFaction: this.indexes.countsByFaction,
                airbases: this.indexes.airbasesByName.size,
                unitGroups: this.indexes.unitGroupsByName.size,
                objectives: this._getObjectivesArray().length,
                outcomes: this._getOutcomesArray().length
            },
            validationSummary: validation.summary
        };
    }

    /**
     * Compact, filtered, paginated search across all entity categories.
     */
    searchEntities({ category, faction, type, pattern, near, radius, limit = 50, offset = 0 } = {}) {
        this._ensureLoaded();
        const categories = category ? [category] : ENTITY_CATEGORIES;
        let regex = null;
        if (pattern) {
            regex = new RegExp(pattern, 'i');
        }

        const matches = [];
        for (const cat of categories) {
            const list = Array.isArray(this.mission[cat]) ? this.mission[cat] : [];
            for (const entity of list) {
                if (faction !== undefined && (entity.faction || 'Neutral') !== faction) continue;
                if (type !== undefined && entity.type !== type) continue;
                if (regex && !regex.test(entity.UniqueName || '')) continue;
                if (near && typeof radius === 'number') {
                    const pos = entity.globalPosition;
                    if (!pos) continue;
                    const dx = (pos.x || 0) - (near.x || 0);
                    const dy = (pos.y || 0) - (near.y || 0);
                    const dz = (pos.z || 0) - (near.z || 0);
                    if (Math.sqrt(dx * dx + dy * dy + dz * dz) > radius) continue;
                }
                matches.push({
                    UniqueName: entity.UniqueName,
                    category: cat,
                    type: entity.type || null,
                    faction: entity.faction || 'Neutral',
                    globalPosition: entity.globalPosition || null
                });
            }
        }

        const total = matches.length;
        const page = matches.slice(offset, offset + limit);
        return {
            total,
            offset,
            limit,
            hasMore: offset + page.length < total,
            items: page
        };
    }

    /**
     * Retrieve full entity object + every incoming reference across objectives, outcomes, unitGroups, airbases.
     */
    getEntity(uniqueName) {
        this._ensureLoaded();
        const found = this.indexes.entitiesByName.get(uniqueName);
        if (!found) return null;
        return {
            category: found.category,
            entity: found.entity,
            referencedBy: this.findReferencesTo('entity', uniqueName)
        };
    }

    getObjective(uniqueName) {
        this._ensureLoaded();
        const obj = this.indexes.objectivesByName.get(uniqueName);
        if (!obj) return null;
        return {
            objective: obj,
            referencedBy: this.findReferencesTo('objective', uniqueName)
        };
    }

    getOutcome(uniqueName) {
        this._ensureLoaded();
        const out = this.indexes.outcomesByName.get(uniqueName);
        if (!out) return null;
        return {
            outcome: out,
            referencedBy: this.findReferencesTo('outcome', uniqueName)
        };
    }

    /**
     * Build compact objective <-> outcome relationship graph.
     */
    getObjectiveGraph() {
        this._ensureLoaded();
        const objectives = this._getObjectivesArray();
        const outcomes = this._getOutcomesArray();

        const assignedOutcomes = new Set();
        const startedObjectives = new Set();

        const objectiveNodes = objectives.map((obj) => {
            const outs = Array.isArray(obj.Outcomes) ? obj.Outcomes : [];
            outs.forEach((o) => assignedOutcomes.add(o));
            return {
                UniqueName: obj.UniqueName,
                Type: obj.Type ?? obj.TypeName,
                Faction: obj.Faction || '',
                DisplayName: obj.DisplayName || '',
                Hidden: !!obj.Hidden,
                Outcomes: outs
            };
        });

        const outcomeNodes = outcomes.map((out) => {
            const outType = out.Type ?? out.TypeName;
            const starts = Array.isArray(out.objectivesToStart) ? out.objectivesToStart : [];
            starts.forEach((o) => startedObjectives.add(o));
            const unitField = UNIT_LIST_OUTCOME_FIELDS[outType];
            const groupField = GROUP_LIST_OUTCOME_FIELDS[outType];
            return {
                UniqueName: out.UniqueName,
                Type: outType,
                objectivesToStart: starts.length ? starts : undefined,
                unitCount: unitField && Array.isArray(out[unitField]) ? out[unitField].length : undefined,
                groupCount: groupField && Array.isArray(out[groupField]) ? out[groupField].length : undefined
            };
        });

        const orphanedOutcomes = outcomes
            .filter((o) => !assignedOutcomes.has(o.UniqueName))
            .map((o) => o.UniqueName);

        const entryObjectives = objectives
            .filter((o) => !startedObjectives.has(o.UniqueName))
            .map((o) => o.UniqueName);

        return {
            objectiveCount: objectiveNodes.length,
            outcomeCount: outcomeNodes.length,
            entryObjectives,
            orphanedOutcomes,
            objectives: objectiveNodes,
            outcomes: outcomeNodes
        };
    }

    /**
     * Find all places referencing a given entity, objective, outcome, or unitGroup.
     */
    findReferencesTo(kind, uniqueName) {
        this._ensureLoaded();
        const refs = [];
        const objectives = this._getObjectivesArray();
        const outcomes = this._getOutcomesArray();

        if (kind === 'entity') {
            for (const obj of objectives) {
                const t = obj.Type;
                const uField = UNIT_LIST_OBJECTIVE_FIELDS[t];
                if (uField && Array.isArray(obj[uField]) && obj[uField].includes(uniqueName)) {
                    refs.push({ holderKind: 'objective', holderName: obj.UniqueName, field: uField });
                }
                if (t === 'ReachUnits' && Array.isArray(obj.targets)) {
                    if (obj.targets.some((x) => x && x.TargetUnit === uniqueName)) {
                        refs.push({ holderKind: 'objective', holderName: obj.UniqueName, field: 'targets[].TargetUnit' });
                    }
                }
            }
            for (const out of outcomes) {
                const t = out.Type;
                const uField = UNIT_LIST_OUTCOME_FIELDS[t];
                if (uField && Array.isArray(out[uField]) && out[uField].includes(uniqueName)) {
                    refs.push({ holderKind: 'outcome', holderName: out.UniqueName, field: uField });
                }
                if (t === 'ModifyUnitGroupSavedOutcome' && out.groupLeader && out.groupLeader.Value === uniqueName) {
                    refs.push({ holderKind: 'outcome', holderName: out.UniqueName, field: 'groupLeader.Value' });
                }
            }
            for (const g of Array.isArray(this.mission.unitGroups) ? this.mission.unitGroups : []) {
                if (g.leaderUniqueName === uniqueName) {
                    refs.push({ holderKind: 'unitGroup', holderName: g.UniqueName, field: 'leaderUniqueName' });
                }
            }
            for (const ab of Array.isArray(this.mission.airbases) ? this.mission.airbases : []) {
                if (ab.Tower === uniqueName) {
                    refs.push({ holderKind: 'airbase', holderName: ab.UniqueName, field: 'Tower' });
                }
            }
            for (const ms of Array.isArray(this.mission.missiles) ? this.mission.missiles : []) {
                if (ms.targetUnitName === uniqueName) {
                    refs.push({ holderKind: 'entity', category: 'missiles', holderName: ms.UniqueName, field: 'targetUnitName' });
                }
                if (ms.guidingUnit === uniqueName) {
                    refs.push({ holderKind: 'entity', category: 'missiles', holderName: ms.UniqueName, field: 'guidingUnit' });
                }
            }
        } else if (kind === 'objective') {
            for (const obj of objectives) {
                if (obj.Type === 'CompleteOtherObjective' && Array.isArray(obj.targetObjectives) && obj.targetObjectives.includes(uniqueName)) {
                    refs.push({ holderKind: 'objective', holderName: obj.UniqueName, field: 'targetObjectives' });
                }
            }
            for (const out of outcomes) {
                if ((out.Type === 'StartObjective' || out.Type === 'StopOrCompleteObjective') && Array.isArray(out.objectivesToStart) && out.objectivesToStart.includes(uniqueName)) {
                    refs.push({ holderKind: 'outcome', holderName: out.UniqueName, field: 'objectivesToStart' });
                }
            }
            for (const cat of ['vehicles', 'ships']) {
                for (const u of Array.isArray(this.mission[cat]) ? this.mission[cat] : []) {
                    if (Array.isArray(u.waypoints) && u.waypoints.some((wp) => wp && wp.objective === uniqueName)) {
                        refs.push({ holderKind: 'entity', category: cat, holderName: u.UniqueName, field: 'waypoints[].objective' });
                    }
                }
            }
        } else if (kind === 'outcome') {
            for (const obj of objectives) {
                if (Array.isArray(obj.Outcomes) && obj.Outcomes.includes(uniqueName)) {
                    refs.push({ holderKind: 'objective', holderName: obj.UniqueName, field: 'Outcomes' });
                }
            }
        } else if (kind === 'unitGroup') {
            for (const [eName, info] of this.indexes.entitiesByName.entries()) {
                if (info.entity.groupUniqueName === uniqueName) {
                    refs.push({ holderKind: 'entity', category: info.category, holderName: eName, field: 'groupUniqueName' });
                }
            }
            for (const out of outcomes) {
                const gField = GROUP_LIST_OUTCOME_FIELDS[out.Type];
                if (gField && Array.isArray(out[gField]) && out[gField].includes(uniqueName)) {
                    refs.push({ holderKind: 'outcome', holderName: out.UniqueName, field: gField });
                }
                if (out.Type === 'ModifyUnitGroupSavedOutcome' && out.groupName === uniqueName) {
                    refs.push({ holderKind: 'outcome', holderName: out.UniqueName, field: 'groupName' });
                }
                if (out.Type === 'ModifyUnit' && out.group && out.group.Value === uniqueName) {
                    refs.push({ holderKind: 'outcome', holderName: out.UniqueName, field: 'group.Value' });
                }
            }
        } else if (kind === 'airbase') {
            for (const obj of objectives) {
                if (obj.Type === 'CaptureAirbase' && Array.isArray(obj.targetAirbases) && obj.targetAirbases.includes(uniqueName)) {
                    refs.push({ holderKind: 'objective', holderName: obj.UniqueName, field: 'targetAirbases' });
                }
            }
            for (const out of outcomes) {
                if (out.Type === 'ModifyAirbase' && out.airbase === uniqueName) {
                    refs.push({ holderKind: 'outcome', holderName: out.UniqueName, field: 'airbase' });
                }
            }
            for (const bld of Array.isArray(this.mission.buildings) ? this.mission.buildings : []) {
                if (bld && bld.Airbase === uniqueName) {
                    refs.push({ holderKind: 'entity', category: 'buildings', holderName: bld.UniqueName, field: 'Airbase' });
                }
            }
        }
        return refs;
    }

    /**
     * Collect all valid airbase UniqueNames for the loaded mission:
     * mission.airbases[] union built-in map airbases from schemas/maps.json (when available).
     */
    _getKnownAirbaseSet() {
        const known = new Set(this.indexes?.airbasesByName ? this.indexes.airbasesByName.keys() : []);
        const mapPath = this.mission?.MapKey?.Path || null;
        const mapAirbases = mapPath ? this.schemaRegistry.getMapAirbases(mapPath) : null;
        if (Array.isArray(mapAirbases)) {
            for (const ab of mapAirbases) {
                if (ab && ab.uniqueName) known.add(ab.uniqueName);
                if (ab && ab.displayName) known.add(ab.displayName);
            }
        }
        return { known, hasMapCatalog: Array.isArray(mapAirbases) };
    }

    /**
     * Full schema + referential integrity + semantic & optional live-terrain validation.
     */
    validateMission({ includeSemantic = true, liveTerrainSamples = null } = {}) {
        this._ensureLoaded();
        const issues = [];

        if (this.mission.JsonVersion !== 6) {
            issues.push({
                severity: 'warning',
                category: 'version',
                message: `Mission JsonVersion is ${this.mission.JsonVersion ?? 'legacy/V5'} (current game format is V6). Schema validation is limited to V6 missions.`
            });
            return this._formatValidation(issues);
        }

        // 1. Duplicate UniqueNames
        for (const dup of this.indexes.duplicateEntityNames) {
            issues.push({ severity: 'critical', category: 'duplicate', message: `Duplicate entity UniqueName: "${dup}".` });
        }
        for (const dup of this.indexes.duplicateObjectiveNames) {
            issues.push({ severity: 'critical', category: 'duplicate', message: `Duplicate objective UniqueName: "${dup}".` });
        }
        for (const dup of this.indexes.duplicateOutcomeNames) {
            issues.push({ severity: 'critical', category: 'duplicate', message: `Duplicate outcome UniqueName: "${dup}".` });
        }
        for (const dup of this.indexes.duplicateAirbaseNames || []) {
            issues.push({ severity: 'critical', category: 'duplicate', message: `Duplicate airbase UniqueName: "${dup}".` });
        }
        for (const dup of this.indexes.duplicateUnitGroupNames || []) {
            issues.push({ severity: 'critical', category: 'duplicate', message: `Duplicate unitGroup UniqueName: "${dup}".` });
        }

        // 2. Validate every objective (schema + references)
        for (const obj of this._getObjectivesArray()) {
            const schemaIssues = this.schemaRegistry.validateObjective(obj);
            schemaIssues.forEach((i) => issues.push({ ...i, category: 'schema' }));

            // Outcomes references
            if (Array.isArray(obj.Outcomes)) {
                for (const outName of obj.Outcomes) {
                    if (!this.indexes.outcomesByName.has(outName)) {
                        issues.push({
                            severity: 'error',
                            category: 'reference',
                            message: `Objective "${obj.UniqueName}" references missing outcome "${outName}".`
                        });
                    }
                }
            }

            // Type-specific references
            const uField = UNIT_LIST_OBJECTIVE_FIELDS[obj.Type];
            if (uField && Array.isArray(obj[uField])) {
                for (const unitName of obj[uField]) {
                    if (!this.indexes.entitiesByName.has(unitName)) {
                        issues.push({
                            severity: 'error',
                            category: 'reference',
                            message: `Objective "${obj.UniqueName}" (${obj.Type}.${uField}) references missing unit "${unitName}".`
                        });
                    }
                }
            }
            if (obj.Type === 'ReachUnits' && Array.isArray(obj.targets)) {
                for (const item of obj.targets) {
                    if (item && item.TargetUnit && !this.indexes.entitiesByName.has(item.TargetUnit)) {
                        issues.push({
                            severity: 'error',
                            category: 'reference',
                            message: `Objective "${obj.UniqueName}" (ReachUnits.targets) references missing unit "${item.TargetUnit}".`
                        });
                    }
                }
            }
            if (obj.Type === 'CompleteOtherObjective' && Array.isArray(obj.targetObjectives)) {
                for (const targetObj of obj.targetObjectives) {
                    if (!this.indexes.objectivesByName.has(targetObj)) {
                        issues.push({
                            severity: 'error',
                            category: 'reference',
                            message: `Objective "${obj.UniqueName}" (CompleteOtherObjective) references missing objective "${targetObj}".`
                        });
                    }
                }
            }
            if (obj.Type === 'CaptureAirbase' && Array.isArray(obj.targetAirbases)) {
                const { known: knownAirbases } = this._getKnownAirbaseSet();
                for (const abName of obj.targetAirbases) {
                    if (abName && !knownAirbases.has(abName)) {
                        issues.push({
                            severity: 'error',
                            category: 'reference',
                            message: `Objective "${obj.UniqueName}" (CaptureAirbase.targetAirbases) references unknown airbase "${abName}".`
                        });
                    }
                }
            }
        }

        // 3. Validate every outcome (schema + references)
        for (const out of this._getOutcomesArray()) {
            const schemaIssues = this.schemaRegistry.validateOutcome(out);
            schemaIssues.forEach((i) => issues.push({ ...i, category: 'schema' }));

            if ((out.Type === 'StartObjective' || out.Type === 'StopOrCompleteObjective') && Array.isArray(out.objectivesToStart)) {
                for (const objName of out.objectivesToStart) {
                    if (!this.indexes.objectivesByName.has(objName)) {
                        issues.push({
                            severity: 'error',
                            category: 'reference',
                            message: `Outcome "${out.UniqueName}" (${out.Type}) references missing objective "${objName}".`
                        });
                    }
                }
            }

            const uField = UNIT_LIST_OUTCOME_FIELDS[out.Type];
            if (uField && Array.isArray(out[uField])) {
                for (const unitName of out[uField]) {
                    if (!this.indexes.entitiesByName.has(unitName)) {
                        issues.push({
                            severity: 'error',
                            category: 'reference',
                            message: `Outcome "${out.UniqueName}" (${out.Type}.${uField}) references missing unit "${unitName}".`
                        });
                    }
                }
            }

            const gField = GROUP_LIST_OUTCOME_FIELDS[out.Type];
            if (gField && Array.isArray(out[gField])) {
                for (const groupName of out[gField]) {
                    if (!this.indexes.unitGroupsByName.has(groupName)) {
                        issues.push({
                            severity: 'error',
                            category: 'reference',
                            message: `Outcome "${out.UniqueName}" (${out.Type}.${gField}) references missing unitGroup "${groupName}".`
                        });
                    }
                }
            }
            if (out.Type === 'ModifyAirbase' && out.airbase) {
                const { known: knownAirbases } = this._getKnownAirbaseSet();
                if (!knownAirbases.has(out.airbase)) {
                    issues.push({
                        severity: 'error',
                        category: 'reference',
                        message: `Outcome "${out.UniqueName}" (ModifyAirbase.airbase) references unknown airbase "${out.airbase}".`
                    });
                }
            }
            if (out.Type === 'ModifyUnitGroupSavedOutcome') {
                if (out.groupName && !this.indexes.unitGroupsByName.has(out.groupName)) {
                    issues.push({
                        severity: 'error',
                        category: 'reference',
                        message: `Outcome "${out.UniqueName}" (ModifyUnitGroupSavedOutcome.groupName) references missing unitGroup "${out.groupName}".`
                    });
                }
                if (out.groupLeader && out.groupLeader.Value && !this.indexes.entitiesByName.has(out.groupLeader.Value)) {
                    issues.push({
                        severity: 'error',
                        category: 'reference',
                        message: `Outcome "${out.UniqueName}" (ModifyUnitGroupSavedOutcome.groupLeader.Value) references missing unit "${out.groupLeader.Value}".`
                    });
                }
            }
            if (out.Type === 'ModifyUnit' && out.group && out.group.Value && !this.indexes.unitGroupsByName.has(out.group.Value)) {
                issues.push({
                    severity: 'error',
                    category: 'reference',
                    message: `Outcome "${out.UniqueName}" (ModifyUnit.group.Value) references missing unitGroup "${out.group.Value}".`
                });
            }
        }

        // 4. UnitGroup leader, member groupUniqueName, & Airbase tower checks
        for (const g of Array.isArray(this.mission.unitGroups) ? this.mission.unitGroups : []) {
            if (g.leaderUniqueName && !this.indexes.entitiesByName.has(g.leaderUniqueName)) {
                issues.push({
                    severity: 'error',
                    category: 'reference',
                    message: `UnitGroup "${g.UniqueName}" references missing leader unit "${g.leaderUniqueName}".`
                });
            }
        }
        for (const [eName, info] of this.indexes.entitiesByName.entries()) {
            const gName = info.entity.groupUniqueName;
            if (gName && !this.indexes.unitGroupsByName.has(gName)) {
                issues.push({
                    severity: 'error',
                    category: 'reference',
                    message: `Entity "${eName}" (${info.category}) references missing unitGroup "${gName}" in groupUniqueName.`
                });
            }
        }
        for (const ab of Array.isArray(this.mission.airbases) ? this.mission.airbases : []) {
            if (ab.Tower && !ab.Tower.startsWith('<MAP_UNIT>') && !this.indexes.entitiesByName.has(ab.Tower)) {
                issues.push({
                    severity: 'error',
                    category: 'reference',
                    message: `Airbase "${ab.UniqueName}" references missing custom Tower building "${ab.Tower}".`
                });
            }
        }
        const { known: knownAirbases } = this._getKnownAirbaseSet();
        for (const bld of Array.isArray(this.mission.buildings) ? this.mission.buildings : []) {
            if (bld && bld.Airbase && !knownAirbases.has(bld.Airbase)) {
                issues.push({
                    severity: 'error',
                    category: 'reference',
                    message: `Building "${bld.UniqueName}" references unknown Airbase "${bld.Airbase}".`
                });
            }
        }
        for (const ms of Array.isArray(this.mission.missiles) ? this.mission.missiles : []) {
            if (ms && ms.targetUnitName && !this.indexes.entitiesByName.has(ms.targetUnitName)) {
                issues.push({
                    severity: 'error',
                    category: 'reference',
                    message: `Missile "${ms.UniqueName}" references missing targetUnitName "${ms.targetUnitName}".`
                });
            }
            if (ms && ms.guidingUnit && !this.indexes.entitiesByName.has(ms.guidingUnit)) {
                issues.push({
                    severity: 'error',
                    category: 'reference',
                    message: `Missile "${ms.UniqueName}" references missing guidingUnit "${ms.guidingUnit}".`
                });
            }
        }
        for (const cat of ['vehicles', 'ships']) {
            for (const u of Array.isArray(this.mission[cat]) ? this.mission[cat] : []) {
                for (const wp of Array.isArray(u.waypoints) ? u.waypoints : []) {
                    if (wp && wp.objective && wp.objective !== 'Unit Spawn' && !this.indexes.objectivesByName.has(wp.objective)) {
                        issues.push({
                            severity: 'warning',
                            category: 'reference',
                            message: `Entity "${u.UniqueName}" (${cat}) waypoint references unknown objective "${wp.objective}".`
                        });
                    }
                }
            }
        }

        // 5. Phase 5.4 Deeper Semantic Linting
        if (includeSemantic) {
            this._runSemanticLint(issues, liveTerrainSamples);
        }

        return this._formatValidation(issues);
    }

    _runSemanticLint(issues, liveTerrainSamples) {
        const objectives = this._getObjectivesArray();
        const outcomes = this._getOutcomesArray();

        // 5a. Reachability from "Mission Start"
        const hasMissionStart = this.indexes.objectivesByName.has('Mission Start');
        if (objectives.length > 0 && !hasMissionStart) {
            issues.push({
                severity: 'warning',
                category: 'semantic',
                code: 'missing_mission_start',
                message: 'Mission has objectives but is missing the entry "Mission Start" objective.'
            });
        }

        const reachableObjectives = new Set();
        const reachableOutcomes = new Set();
        const linkedOutcomes = new Set();
        for (const obj of objectives) {
            for (const oName of obj.Outcomes || []) linkedOutcomes.add(oName);
        }

        if (hasMissionStart) {
            const queue = ['Mission Start'];
            reachableObjectives.add('Mission Start');
            while (queue.length > 0) {
                const curName = queue.shift();
                const curObj = this.indexes.objectivesByName.get(curName);
                if (!curObj) continue;
                for (const outName of curObj.Outcomes || []) {
                    reachableOutcomes.add(outName);
                    const out = this.indexes.outcomesByName.get(outName);
                    if (out && out.Type === 'StartObjective' && Array.isArray(out.objectivesToStart)) {
                        for (const nxtObj of out.objectivesToStart) {
                            if (this.indexes.objectivesByName.has(nxtObj) && !reachableObjectives.has(nxtObj)) {
                                reachableObjectives.add(nxtObj);
                                queue.push(nxtObj);
                            }
                        }
                    }
                }
            }

            for (const obj of objectives) {
                if (obj.UniqueName && !reachableObjectives.has(obj.UniqueName)) {
                    issues.push({
                        severity: 'warning',
                        category: 'semantic',
                        code: 'unreachable_objective',
                        message: `Objective "${obj.UniqueName}" (${obj.Type}) is not reachable from "Mission Start" via StartObjective outcomes.`
                    });
                }
            }
        }

        // 5b. Orphaned outcomes & missing EndGame outcome
        for (const out of outcomes) {
            if (out.UniqueName && !linkedOutcomes.has(out.UniqueName)) {
                issues.push({
                    severity: 'warning',
                    category: 'semantic',
                    code: 'orphaned_outcome',
                    message: `Outcome "${out.UniqueName}" (${out.Type}) is not linked to any objective.`
                });
            }
        }

        const activeGameplayObjectives = objectives.filter((o) => o.UniqueName !== 'Mission Start');
        if (activeGameplayObjectives.length > 0) {
            const hasReachableEndGame = outcomes.some(
                (o) => o.Type === 'EndGame' && (hasMissionStart ? reachableOutcomes.has(o.UniqueName) : linkedOutcomes.has(o.UniqueName))
            );
            if (!hasReachableEndGame) {
                issues.push({
                    severity: 'warning',
                    category: 'semantic',
                    code: 'missing_endgame_outcome',
                    message: 'Mission has gameplay objectives beyond "Mission Start" but no reachable EndGame outcome (scenario will not formally conclude).'
                });
            }
        }

        // 5c. Deferred units withheld by unreachable/orphaned SpawnUnit outcomes
        if (hasMissionStart) {
            const deferredUnitSpawners = new Map(); // unitName -> Set<outcomeName>
            for (const out of outcomes) {
                if (out.Type !== 'SpawnUnit') continue;
                for (const uName of out.UnitsToSpawn || []) {
                    if (!deferredUnitSpawners.has(uName)) deferredUnitSpawners.set(uName, new Set());
                    deferredUnitSpawners.get(uName).add(out.UniqueName);
                }
                for (const gName of out.GroupsToSpawn || []) {
                    for (const [eName, info] of this.indexes.entitiesByName.entries()) {
                        if (info.entity.groupUniqueName === gName) {
                            if (!deferredUnitSpawners.has(eName)) deferredUnitSpawners.set(eName, new Set());
                            deferredUnitSpawners.get(eName).add(out.UniqueName);
                        }
                    }
                }
            }
            for (const [uName, spawnerNames] of deferredUnitSpawners.entries()) {
                if (!this.indexes.entitiesByName.has(uName)) continue;
                const anyReachable = [...spawnerNames].some((s) => reachableOutcomes.has(s));
                if (!anyReachable) {
                    issues.push({
                        severity: 'warning',
                        category: 'semantic',
                        code: 'unspawned_deferred_unit',
                        message: `Unit "${uName}" is withheld by SpawnUnit outcome(s) [${[...spawnerNames].join(', ')}], none of which are reachable from "Mission Start" (unit will never spawn).`
                    });
                }
            }
        }

        // 5d. Empty unitGroups
        for (const g of Array.isArray(this.mission.unitGroups) ? this.mission.unitGroups : []) {
            let memberCount = 0;
            for (const [, info] of this.indexes.entitiesByName.entries()) {
                if (info.entity.groupUniqueName === g.UniqueName) memberCount++;
            }
            if (memberCount === 0 && !g.leaderUniqueName) {
                issues.push({
                    severity: 'warning',
                    category: 'semantic',
                    code: 'empty_unit_group',
                    message: `UnitGroup "${g.UniqueName}" has no leaderUniqueName and 0 member entities.`
                });
            }
        }

        // 5e. Aircraft flight envelope & loadout checks (using Encyclopedia when available)
        this.schemaRegistry.load();
        const enc = this.schemaRegistry.encyclopedia;
        if (enc && Array.isArray(enc.aircraft)) {
            const acByKey = new Map(enc.aircraft.map((a) => [a.jsonKey, a]));
            for (const ac of Array.isArray(this.mission.aircraft) ? this.mission.aircraft : []) {
                const def = acByKey.get(ac.type);
                if (!def) continue;

                if (Array.isArray(def.hardpointSets) && ac.savedLoadout && Array.isArray(ac.savedLoadout.Selected) && ac.savedLoadout.Selected.length > 0) {
                    try {
                        const lv = this.schemaRegistry.validateLoadout(ac.type, ac.savedLoadout.Selected);
                        for (const li of lv.issues) {
                            issues.push({
                                severity: 'warning',
                                category: 'semantic',
                                code: 'aircraft_loadout_issue',
                                message: `Aircraft "${ac.UniqueName}" (${ac.type}): ${li.message}`
                            });
                        }
                    } catch (err) {
                        issues.push({
                            severity: 'warning',
                            category: 'semantic',
                            code: 'aircraft_loadout_issue',
                            message: `Aircraft "${ac.UniqueName}" (${ac.type}) loadout check failed: ${err.message}`
                        });
                    }
                }

                const env = def.flightEnvelope;
                if (env) {
                    const altY = ac.globalPosition?.y ?? 0;
                    const speed = ac.startingSpeed ?? 0;
                    if (!env.isRotorcraft && altY > 800 && speed > 0 && env.stallSpeed > 0 && speed < env.stallSpeed * 0.85) {
                        issues.push({
                            severity: 'warning',
                            category: 'semantic',
                            code: 'aircraft_below_stall_speed',
                            message: `Airborne aircraft "${ac.UniqueName}" (${ac.type} at y=${altY}m) has startingSpeed=${speed} m/s below stallSpeed (${env.stallSpeed} m/s).`
                        });
                    }
                    const maxAllowed = Math.max(env.maxSpeed || 0, env.maxStructuralSpeedMs || 0);
                    if (maxAllowed > 0 && speed > maxAllowed * 1.15) {
                        issues.push({
                            severity: 'warning',
                            category: 'semantic',
                            code: 'aircraft_exceeds_max_speed',
                            message: `Aircraft "${ac.UniqueName}" (${ac.type}) has startingSpeed=${speed} m/s exceeding maxSpeed (${maxAllowed} m/s).`
                        });
                    }
                }
            }
        }

        // 5f. Optional live-assisted terrain/water/runway sanity checks
        if (liveTerrainSamples instanceof Map && liveTerrainSamples.size > 0) {
            for (const [eName, info] of this.indexes.entitiesByName.entries()) {
                if (eName.startsWith('<MAP_UNIT>')) continue;
                const sample = liveTerrainSamples.get(eName);
                if (!sample) continue;
                const pos = info.entity.globalPosition;
                if (!pos) continue;

                if (info.category === 'vehicles') {
                    if (sample.isUnderwater) {
                        issues.push({
                            severity: 'error',
                            category: 'live_placement',
                            code: 'vehicle_underwater',
                            message: `Vehicle "${eName}" at (${pos.x}, ${pos.z}) is underwater (groundY=${sample.groundY}m < seaLevel=${sample.seaLevelY}m).`
                        });
                    } else if (sample.onRunway) {
                        issues.push({
                            severity: 'warning',
                            category: 'live_placement',
                            code: 'vehicle_on_runway',
                            message: `Vehicle "${eName}" at (${pos.x}, ${pos.z}) is placed on an active runway.`
                        });
                    }
                } else if (info.category === 'ships') {
                    if (!sample.isUnderwater) {
                        issues.push({
                            severity: 'error',
                            category: 'live_placement',
                            code: 'ship_on_land',
                            message: `Ship "${eName}" at (${pos.x}, ${pos.z}) is on dry land (groundY=${sample.groundY}m >= seaLevel=${sample.seaLevelY}m).`
                        });
                    }
                } else if (info.category === 'aircraft') {
                    if ((pos.y ?? 0) < sample.groundY - 1.0) {
                        issues.push({
                            severity: 'error',
                            category: 'live_placement',
                            code: 'aircraft_below_terrain',
                            message: `Aircraft "${eName}" has y=${pos.y}m below terrain groundY=${sample.groundY}m at (${pos.x}, ${pos.z}).`
                        });
                    }
                } else if (info.category === 'buildings') {
                    if (sample.isUnderwater) {
                        issues.push({
                            severity: 'warning',
                            category: 'live_placement',
                            code: 'building_underwater',
                            message: `Building "${eName}" at (${pos.x}, ${pos.z}) is underwater (groundY=${sample.groundY}m).`
                        });
                    } else if (sample.onRunway) {
                        issues.push({
                            severity: 'warning',
                            category: 'live_placement',
                            code: 'building_on_runway',
                            message: `Building "${eName}" at (${pos.x}, ${pos.z}) obstructs an active runway.`
                        });
                    }
                }
            }
        }
    }

    _formatValidation(issues) {
        const critical = issues.filter((i) => i.severity === 'critical').length;
        const errors = issues.filter((i) => i.severity === 'error').length;
        const warnings = issues.filter((i) => i.severity === 'warning').length;
        return {
            valid: critical === 0 && errors === 0,
            summary: { critical, errors, warnings, total: issues.length },
            issues
        };
    }

    // ==================== MUTATIONS (V6 ONLY) ====================

    _normalizeEntityInput(entityData) {
        if (!entityData || typeof entityData !== 'object') return entityData;
        const copy = JSON.parse(JSON.stringify(entityData));
        const hasEuler = copy.yawDeg !== undefined || copy.pitchDeg !== undefined || copy.rollDeg !== undefined || copy.eulerAngles !== undefined;
        if (hasEuler) {
            const pitch = copy.eulerAngles?.pitchDeg ?? copy.eulerAngles?.x ?? copy.pitchDeg ?? 0;
            const yaw = copy.eulerAngles?.yawDeg ?? copy.eulerAngles?.y ?? copy.yawDeg ?? 0;
            const roll = copy.eulerAngles?.rollDeg ?? copy.eulerAngles?.z ?? copy.rollDeg ?? 0;
            copy.rotation = unityEulerToQuaternion(Number(pitch) || 0, Number(yaw) || 0, Number(roll) || 0);
            delete copy.yawDeg;
            delete copy.pitchDeg;
            delete copy.rollDeg;
            delete copy.eulerAngles;
        } else if (!copy.rotation) {
            copy.rotation = { x: 0, y: 0, z: 0, w: 1 };
        }
        if (copy.savedLoadout && Array.isArray(copy.savedLoadout.Selected)) {
            copy.savedLoadout.Selected = copy.savedLoadout.Selected.map((m) => this.schemaRegistry.normalizeSavedMount(m));
        }
        return copy;
    }

    _normalizeCameraOverride(overrideObj) {
        if (!overrideObj || typeof overrideObj !== 'object') return overrideObj;
        const copy = JSON.parse(JSON.stringify(overrideObj));
        if (copy.Value && typeof copy.Value === 'object') {
            const v = copy.Value;
            if (v.yawDeg !== undefined || v.pitchDeg !== undefined || v.rollDeg !== undefined) {
                v.Rotation = unityEulerToQuaternion(Number(v.pitchDeg) || 0, Number(v.yawDeg) || 0, Number(v.rollDeg) || 0);
                delete v.yawDeg;
                delete v.pitchDeg;
                delete v.rollDeg;
            }
        }
        return copy;
    }

    upsertEntity(category, entityData) {
        this._ensureV6Writable();
        if (!ENTITY_CATEGORIES.includes(category)) {
            throw new Error(`Invalid entity category "${category}". Valid categories: ${ENTITY_CATEGORIES.join(', ')}.`);
        }
        if (!entityData || !entityData.UniqueName || typeof entityData.UniqueName !== 'string') {
            throw new Error('Entity must have a non-empty string "UniqueName".');
        }

        const normalized = this._normalizeEntityInput(entityData);
        const existing = this.indexes.entitiesByName.get(normalized.UniqueName);
        if (existing && existing.category !== category) {
            throw new Error(
                `Entity "${normalized.UniqueName}" already exists in category "${existing.category}". ` +
                `Delete it or choose a different UniqueName.`
            );
        }

        if (!Array.isArray(this.mission[category])) this.mission[category] = [];
        const list = this.mission[category];
        const idx = list.findIndex((e) => e.UniqueName === normalized.UniqueName);

        let action;
        if (idx >= 0) {
            list[idx] = normalized;
            action = 'updated';
        } else {
            list.push(normalized);
            action = 'created';
        }

        this.dirty = true;
        this._rebuildIndexes();
        return { action, category, UniqueName: normalized.UniqueName, rotation: normalized.rotation };
    }

    /**
     * Batch upsert multiple entities across one or more categories in a single atomic call.
     */
    upsertEntities(items) {
        this._ensureV6Writable();
        if (!Array.isArray(items) || items.length === 0) {
            throw new Error('items must be a non-empty array of { category, entity } objects.');
        }

        // Pre-validate entire batch before mutating
        const batchCategoriesByName = new Map();
        const normalizedBatch = items.map((entry, idx) => {
            if (!entry || typeof entry !== 'object') {
                throw new Error(`Batch item [${idx}] must be an object { category, entity }.`);
            }
            const { category, entity } = entry;
            if (!ENTITY_CATEGORIES.includes(category)) {
                throw new Error(`Batch item [${idx}] has invalid category "${category}". Valid: ${ENTITY_CATEGORIES.join(', ')}.`);
            }
            if (!entity || !entity.UniqueName || typeof entity.UniqueName !== 'string') {
                throw new Error(`Batch item [${idx}] entity is missing non-empty string "UniqueName".`);
            }
            const prevBatchCat = batchCategoriesByName.get(entity.UniqueName);
            if (prevBatchCat && prevBatchCat !== category) {
                throw new Error(`Batch contains duplicate UniqueName "${entity.UniqueName}" in conflicting categories "${prevBatchCat}" and "${category}".`);
            }
            const existing = this.indexes.entitiesByName.get(entity.UniqueName);
            if (existing && existing.category !== category) {
                throw new Error(`Entity "${entity.UniqueName}" already exists in category "${existing.category}" (cannot upsert into "${category}").`);
            }
            batchCategoriesByName.set(entity.UniqueName, category);
            return { category, entity: this._normalizeEntityInput(entity) };
        });

        let created = 0;
        let updated = 0;
        const results = [];

        for (const { category, entity } of normalizedBatch) {
            if (!Array.isArray(this.mission[category])) this.mission[category] = [];
            const list = this.mission[category];
            const idx = list.findIndex((e) => e.UniqueName === entity.UniqueName);
            let action;
            if (idx >= 0) {
                list[idx] = entity;
                updated++;
                action = 'updated';
            } else {
                list.push(entity);
                created++;
                action = 'created';
            }
            results.push({ action, category, UniqueName: entity.UniqueName });
        }

        this.dirty = true;
        this._rebuildIndexes();
        return { count: results.length, created, updated, items: results };
    }

    _generateUniqueEntityName(baseName, reservedSet = new Set()) {
        const cleanBase = String(baseName || 'Entity').trim() || 'Entity';
        if (!this.indexes.entitiesByName.has(cleanBase) && !reservedSet.has(cleanBase)) {
            reservedSet.add(cleanBase);
            return cleanBase;
        }
        let counter = 1;
        while (true) {
            const candidate = `${cleanBase}_${counter}`;
            if (!this.indexes.entitiesByName.has(candidate) && !reservedSet.has(candidate)) {
                reservedSet.add(candidate);
                return candidate;
            }
            counter++;
        }
    }

    /**
     * Clone one or more existing entities around their shared XZ centroid with optional offset, yaw rotation, and faction override.
     */
    cloneEntities({
        sourceNames,
        offset = { x: 0, y: 0, z: 0 },
        rotateYawDeg = 0,
        namePrefix = '',
        nameSuffix = '_clone',
        targetFaction
    } = {}) {
        this._ensureV6Writable();
        if (!Array.isArray(sourceNames) || sourceNames.length === 0) {
            throw new Error('sourceNames must be a non-empty array of existing entity UniqueNames.');
        }

        const sources = sourceNames.map((n) => {
            const hit = this.indexes.entitiesByName.get(n);
            if (!hit) throw new Error(`Source entity "${n}" not found.`);
            return hit;
        });

        let cx = 0;
        let cz = 0;
        let posCount = 0;
        for (const { entity } of sources) {
            if (entity.globalPosition) {
                cx += entity.globalPosition.x || 0;
                cz += entity.globalPosition.z || 0;
                posCount++;
            }
        }
        if (posCount > 0) {
            cx /= posCount;
            cz /= posCount;
        }

        const yawQuat = unityEulerToQuaternion(0, Number(rotateYawDeg) || 0, 0);
        const reserved = new Set();
        const batch = [];

        for (const { category, entity } of sources) {
            const clone = JSON.parse(JSON.stringify(entity));
            const desiredName = `${namePrefix || ''}${entity.UniqueName}${nameSuffix || ''}`;
            clone.UniqueName = this._generateUniqueEntityName(desiredName, reserved);

            if (targetFaction !== undefined) {
                clone.faction = targetFaction;
            }
            // Clear groupUniqueName so cloned units don't corrupt an existing formation without explicit assignment
            if (clone.groupUniqueName) {
                clone.groupUniqueName = '';
            }

            if (clone.globalPosition) {
                const dx = (clone.globalPosition.x || 0) - cx;
                const dz = (clone.globalPosition.z || 0) - cz;
                const rotOffset = rotateXZByYawDeg(dx, dz, Number(rotateYawDeg) || 0);
                clone.globalPosition = {
                    x: cx + rotOffset.x + (offset.x || 0),
                    y: (clone.globalPosition.y || 0) + (offset.y || 0),
                    z: cz + rotOffset.z + (offset.z || 0)
                };
            }

            const baseRot = clone.rotation || { x: 0, y: 0, z: 0, w: 1 };
            clone.rotation = Number(rotateYawDeg)
                ? multiplyQuaternions(yawQuat, baseRot)
                : baseRot;

            if (Array.isArray(clone.waypoints)) {
                clone.waypoints = clone.waypoints.map((wp) => {
                    if (!wp || !wp.position) return wp;
                    const dx = (wp.position.x || 0) - cx;
                    const dz = (wp.position.z || 0) - cz;
                    const rotOffset = rotateXZByYawDeg(dx, dz, Number(rotateYawDeg) || 0);
                    return {
                        ...wp,
                        position: {
                            x: cx + rotOffset.x + (offset.x || 0),
                            y: (wp.position.y || 0) + (offset.y || 0),
                            z: cz + rotOffset.z + (offset.z || 0)
                        }
                    };
                });
            }

            batch.push({ category, entity: clone });
        }

        const res = this.upsertEntities(batch);
        return {
            clonedCount: res.count,
            centroid: { x: cx, z: cz },
            clones: batch.map((b, i) => ({
                sourceName: sourceNames[i],
                UniqueName: b.entity.UniqueName,
                category: b.category,
                globalPosition: b.entity.globalPosition
            }))
        };
    }

    /**
     * List available NOME composite prefabs from the prefab/ folder.
     */
    async listPrefabs(prefabDir = this.prefabDir) {
        const resolved = path.resolve(prefabDir);
        if (!fsSync.existsSync(resolved)) {
            return { prefabDir: resolved, exists: false, count: 0, prefabs: [] };
        }
        const entries = await fs.readdir(resolved, { withFileTypes: true });
        const prefabs = [];
        for (const e of entries) {
            if (e.isFile() && e.name.toLowerCase().endsWith('.json')) {
                const full = path.join(resolved, e.name);
                try {
                    const parsed = JSON.parse(await fs.readFile(full, 'utf8'));
                    prefabs.push({
                        name: parsed.name || path.basename(e.name, '.json'),
                        path: full,
                        objectCount: Array.isArray(parsed.objects) ? parsed.objects.length : 0,
                        createdAt: parsed.createdAt || null
                    });
                } catch {
                    // ignore malformed prefab files
                }
            }
        }
        return { prefabDir: resolved, exists: true, count: prefabs.length, prefabs };
    }

    /**
     * Place a NOME composite prefab JSON into the loaded V6 mission at a target position and yaw rotation.
     */
    async placePrefab({
        prefabName,
        prefabPath,
        prefabDir = this.prefabDir,
        position = { x: 0, y: 0, z: 0 },
        rotateYawDeg = 0,
        faction,
        groupPrefix
    } = {}) {
        this._ensureV6Writable();
        let fullPath = prefabPath ? path.resolve(prefabPath) : null;
        if (!fullPath) {
            if (!prefabName) throw new Error('Provide either prefabName or prefabPath.');
            const fileName = prefabName.endsWith('.json') ? prefabName : `${prefabName}.json`;
            fullPath = path.join(path.resolve(prefabDir), fileName);
        }
        if (!fsSync.existsSync(fullPath)) {
            throw new Error(`Prefab file not found: ${fullPath}`);
        }

        const parsed = JSON.parse(await fs.readFile(fullPath, 'utf8'));
        const objects = Array.isArray(parsed.objects) ? parsed.objects : [];
        if (objects.length === 0) {
            throw new Error(`Prefab "${fullPath}" has an empty objects array.`);
        }

        let cx = 0;
        let minY = Infinity;
        let cz = 0;
        for (const obj of objects) {
            const p = obj.globalPosition || { x: 0, y: 0, z: 0 };
            cx += p.x || 0;
            cz += p.z || 0;
            if ((p.y ?? 0) < minY) minY = p.y ?? 0;
        }
        cx /= objects.length;
        cz /= objects.length;
        if (!Number.isFinite(minY)) minY = 0;

        const yawQuat = unityEulerToQuaternion(0, Number(rotateYawDeg) || 0, 0);
        const cleanGroup = groupPrefix ? String(groupPrefix).replace(/[^a-zA-Z0-9]/g, '') : '';
        const reserved = new Set();
        const batch = [];

        for (const rawObj of objects) {
            const obj = JSON.parse(JSON.stringify(rawObj));
            const explicitCat = obj.category && ENTITY_CATEGORIES.includes(obj.category) ? obj.category : null;
            delete obj.category;
            const category = explicitCat || this.schemaRegistry.inferEntityCategory(obj.type) || 'scenery';

            const baseRaw = (obj.UniqueName || obj.type || 'PrefabObj').replace(/^g-[^_]+_/, '');
            const baseWithGroup = cleanGroup ? `g-${cleanGroup}_${baseRaw}` : baseRaw;
            obj.UniqueName = this._generateUniqueEntityName(baseWithGroup, reserved);

            if (faction !== undefined) {
                obj.faction = faction;
            }

            const p = obj.globalPosition || { x: 0, y: 0, z: 0 };
            const rotOffset = rotateXZByYawDeg((p.x || 0) - cx, (p.z || 0) - cz, Number(rotateYawDeg) || 0);
            obj.globalPosition = {
                x: (position.x || 0) + rotOffset.x,
                y: (position.y || 0) + ((p.y ?? 0) - minY),
                z: (position.z || 0) + rotOffset.z
            };

            const baseRot = obj.rotation || { x: 0, y: 0, z: 0, w: 1 };
            obj.rotation = Number(rotateYawDeg)
                ? multiplyQuaternions(yawQuat, baseRot)
                : baseRot;

            batch.push({ category, entity: obj });
        }

        const res = this.upsertEntities(batch);
        return {
            prefab: parsed.name || path.basename(fullPath, '.json'),
            placedCount: res.count,
            origin: position,
            rotateYawDeg: Number(rotateYawDeg) || 0,
            entities: res.items
        };
    }

    /**
     * Validate and assign a V6 SavedLoadout (plus optional fuel and startingSpeed) to a mission aircraft.
     */
    setAircraftLoadout({ uniqueName, selected, fuel, startingSpeed } = {}) {
        this._ensureV6Writable();
        const found = this.indexes.entitiesByName.get(uniqueName);
        if (!found) {
            throw new Error(`Aircraft entity "${uniqueName}" not found.`);
        }
        if (found.category !== 'aircraft') {
            throw new Error(`Entity "${uniqueName}" is in category "${found.category}", not "aircraft".`);
        }

        const validation = this.schemaRegistry.validateLoadout(found.entity.type, selected);
        if (!validation.valid) {
            const errs = validation.issues.filter((i) => i.severity === 'error').map((i) => i.message);
            throw new Error(`Invalid loadout for "${uniqueName}" (${found.entity.type}):\n- ${errs.join('\n- ')}`);
        }

        found.entity.savedLoadout = {
            Selected: validation.normalizedSelected
        };

        const warnings = validation.issues.filter((i) => i.severity === 'warning').map((i) => i.message);
        if (typeof fuel === 'number') {
            found.entity.fuel = Math.max(0, Math.min(1, fuel));
        }
        if (typeof startingSpeed === 'number') {
            found.entity.startingSpeed = startingSpeed;
            const env = validation.aircraft.flightEnvelope;
            if (env) {
                if (startingSpeed > 0 && env.stallSpeed && startingSpeed < env.stallSpeed) {
                    warnings.push(`startingSpeed (${startingSpeed} m/s) is below stallSpeed (${env.stallSpeed} m/s) for ${found.entity.type}.`);
                }
                const maxAllowed = Math.max(env.maxSpeed || 0, env.maxStructuralSpeedMs || 0);
                if (maxAllowed > 0 && startingSpeed > maxAllowed * 1.05) {
                    warnings.push(`startingSpeed (${startingSpeed} m/s) exceeds maxSpeed (${maxAllowed} m/s) for ${found.entity.type}.`);
                }
            }
        }

        this.dirty = true;
        return {
            UniqueName: uniqueName,
            aircraftType: found.entity.type,
            savedLoadout: found.entity.savedLoadout,
            fuel: found.entity.fuel,
            startingSpeed: found.entity.startingSpeed,
            weaponMass: validation.weaponMass,
            flightEnvelope: validation.aircraft.flightEnvelope,
            warnings
        };
    }

    // ==================== AIRBASES STATIC CRUD ====================

    listAirbases({ faction, pattern } = {}) {
        this._ensureLoaded();
        const regex = pattern ? new RegExp(pattern, 'i') : null;
        const list = Array.isArray(this.mission.airbases) ? this.mission.airbases : [];
        const items = [];
        for (const ab of list) {
            const f = ab.faction || 'Neutral';
            if (faction !== undefined && f !== faction) continue;
            if (regex && !regex.test(`${ab.UniqueName || ''} ${ab.DisplayName || ''}`)) continue;
            items.push({
                UniqueName: ab.UniqueName,
                DisplayName: ab.DisplayName || '',
                faction: f,
                IsOverride: !!ab.IsOverride,
                Disabled: !!ab.Disabled,
                Capturable: ab.Capturable !== undefined ? !!ab.Capturable : true,
                CaptureDefense: ab.CaptureDefense ?? 0,
                CaptureRange: ab.CaptureRange ?? 0,
                Center: ab.Center || null,
                Tower: ab.Tower || '',
                runwayCount: Array.isArray(ab.runways) ? ab.runways.length : 0,
                verticalLandingPointCount: Array.isArray(ab.VerticalLandingPoints) ? ab.VerticalLandingPoints.length : 0,
                referencedByCount: this.findReferencesTo('airbase', ab.UniqueName).length
            });
        }
        return { count: items.length, airbases: items };
    }

    getAirbase(uniqueName) {
        this._ensureLoaded();
        const ab = this.indexes.airbasesByName.get(uniqueName);
        if (!ab) return null;
        return {
            airbase: ab,
            referencedBy: this.findReferencesTo('airbase', uniqueName)
        };
    }

    upsertAirbase(airbaseData) {
        this._ensureV6Writable();
        if (!airbaseData || !airbaseData.UniqueName || typeof airbaseData.UniqueName !== 'string') {
            throw new Error('SavedAirbase must have a non-empty string "UniqueName".');
        }
        if (airbaseData.Tower && !airbaseData.Tower.startsWith('<MAP_UNIT>') && !this.indexes.entitiesByName.has(airbaseData.Tower)) {
            throw new Error(`Airbase "${airbaseData.UniqueName}" references non-existent custom Tower entity "${airbaseData.Tower}".`);
        }

        if (!Array.isArray(this.mission.airbases)) this.mission.airbases = [];
        const idx = this.mission.airbases.findIndex((a) => a.UniqueName === airbaseData.UniqueName);
        const existing = idx >= 0 ? this.mission.airbases[idx] : null;

        const merged = {
            IsOverride: true,
            faction: '',
            DisplayName: '',
            Disabled: false,
            Capturable: true,
            CaptureDefense: 10,
            CaptureRange: 1500,
            Center: { x: 0, y: 0, z: 0 },
            SelectionPosition: { x: 0, y: 0, z: 0 },
            Tower: '',
            VerticalLandingPoints: [],
            ServicePoints: [],
            roads: { roads: [] },
            runways: [],
            ...(existing || {}),
            ...JSON.parse(JSON.stringify(airbaseData))
        };

        let action;
        if (idx >= 0) {
            this.mission.airbases[idx] = merged;
            action = 'updated';
        } else {
            this.mission.airbases.push(merged);
            action = 'created';
        }

        this.dirty = true;
        this._rebuildIndexes();
        return { action, UniqueName: merged.UniqueName, faction: merged.faction, IsOverride: merged.IsOverride };
    }

    deleteAirbase(uniqueName, { removeReferences = false } = {}) {
        this._ensureV6Writable();
        if (!this.indexes.airbasesByName.has(uniqueName)) {
            throw new Error(`Airbase "${uniqueName}" not found in mission.airbases.`);
        }
        const refs = this.findReferencesTo('airbase', uniqueName);
        if (refs.length > 0 && !removeReferences) {
            return {
                deleted: false,
                blockedByReferences: true,
                message: `Airbase "${uniqueName}" is referenced in ${refs.length} place(s). Pass removeReferences=true to clean up references automatically.`,
                references: refs
            };
        }
        if (refs.length > 0 && removeReferences) {
            for (const obj of this.mission.objectives || []) {
                if (obj.Type === 'CaptureAirbase' && Array.isArray(obj.targetAirbases)) {
                    obj.targetAirbases = obj.targetAirbases.filter((n) => n !== uniqueName);
                }
            }
            for (const out of this.mission.outcomes || []) {
                if (out.Type === 'ModifyAirbase' && out.airbase === uniqueName) {
                    out.airbase = '';
                }
            }
            for (const bld of this.mission.buildings || []) {
                if (bld && bld.Airbase === uniqueName) {
                    bld.Airbase = null;
                }
            }
        }

        this.mission.airbases = this.mission.airbases.filter((a) => a.UniqueName !== uniqueName);
        this.dirty = true;
        this._rebuildIndexes();
        return { deleted: true, UniqueName: uniqueName, cleanedReferences: refs.length };
    }

    // ==================== UNIT GROUPS CRUD ====================

    listUnitGroups() {
        this._ensureLoaded();
        const groups = Array.isArray(this.mission.unitGroups) ? this.mission.unitGroups : [];
        const items = groups.map((g) => {
            const members = [];
            for (const [eName, info] of this.indexes.entitiesByName.entries()) {
                if (info.entity.groupUniqueName === g.UniqueName) members.push(eName);
            }
            return {
                UniqueName: g.UniqueName,
                DisplayName: g.DisplayName || '',
                leaderUniqueName: g.leaderUniqueName || '',
                formation: g.formation || null,
                memberCount: members.length,
                members
            };
        });
        return { count: items.length, unitGroups: items };
    }

    getUnitGroup(uniqueName) {
        this._ensureLoaded();
        const g = this.indexes.unitGroupsByName.get(uniqueName);
        if (!g) return null;
        const members = [];
        for (const [eName, info] of this.indexes.entitiesByName.entries()) {
            if (info.entity.groupUniqueName === uniqueName) {
                members.push({
                    UniqueName: eName,
                    category: info.category,
                    type: info.entity.type || null,
                    faction: info.entity.faction || 'Neutral'
                });
            }
        }
        return {
            unitGroup: g,
            members,
            referencedBy: this.findReferencesTo('unitGroup', uniqueName)
        };
    }

    upsertUnitGroup(groupData, { memberUniqueNames } = {}) {
        this._ensureV6Writable();
        if (!groupData || !groupData.UniqueName || typeof groupData.UniqueName !== 'string') {
            throw new Error('SavedUnitGroup must have a non-empty string "UniqueName".');
        }

        if (Array.isArray(memberUniqueNames)) {
            const missingMembers = memberUniqueNames.filter((m) => !this.indexes.entitiesByName.has(m));
            if (missingMembers.length > 0) {
                throw new Error(`UnitGroup "${groupData.UniqueName}" references non-existent member unit(s): ${missingMembers.join(', ')}.`);
            }
        }

        const effectiveLeader = groupData.leaderUniqueName || (Array.isArray(memberUniqueNames) && memberUniqueNames.length > 0 ? memberUniqueNames[0] : '');
        if (effectiveLeader && !this.indexes.entitiesByName.has(effectiveLeader)) {
            throw new Error(`UnitGroup "${groupData.UniqueName}" references non-existent leaderUniqueName "${effectiveLeader}".`);
        }

        if (groupData.formation && groupData.formation.shape !== undefined) {
            const s = groupData.formation.shape;
            if (typeof s === 'string' && !VALID_FORMATION_SHAPES.includes(s)) {
                throw new Error(`Invalid formation.shape "${s}". Valid shapes: ${VALID_FORMATION_SHAPES.join(', ')}.`);
            }
        }

        if (!Array.isArray(this.mission.unitGroups)) this.mission.unitGroups = [];
        const idx = this.mission.unitGroups.findIndex((g) => g.UniqueName === groupData.UniqueName);
        const existing = idx >= 0 ? this.mission.unitGroups[idx] : null;

        const merged = {
            UniqueName: groupData.UniqueName,
            DisplayName: groupData.DisplayName ?? existing?.DisplayName ?? groupData.UniqueName,
            leaderUniqueName: effectiveLeader || existing?.leaderUniqueName || '',
            formation: {
                shape: 'Box',
                spacing: 100,
                ...(existing?.formation || {}),
                ...(groupData.formation || {})
            }
        };

        let action;
        if (idx >= 0) {
            this.mission.unitGroups[idx] = merged;
            action = 'updated';
        } else {
            this.mission.unitGroups.push(merged);
            action = 'created';
        }

        if (Array.isArray(memberUniqueNames)) {
            const memberSet = new Set(memberUniqueNames);
            if (merged.leaderUniqueName) memberSet.add(merged.leaderUniqueName);
            for (const [, info] of this.indexes.entitiesByName.entries()) {
                if (info.entity.groupUniqueName === merged.UniqueName && !memberSet.has(info.entity.UniqueName)) {
                    info.entity.groupUniqueName = '';
                }
            }
            for (const mName of memberSet) {
                const hit = this.indexes.entitiesByName.get(mName);
                if (hit) hit.entity.groupUniqueName = merged.UniqueName;
            }
        } else if (merged.leaderUniqueName) {
            const leaderHit = this.indexes.entitiesByName.get(merged.leaderUniqueName);
            if (leaderHit && !leaderHit.entity.groupUniqueName) {
                leaderHit.entity.groupUniqueName = merged.UniqueName;
            }
        }

        this.dirty = true;
        this._rebuildIndexes();
        return {
            action,
            UniqueName: merged.UniqueName,
            leaderUniqueName: merged.leaderUniqueName,
            formation: merged.formation,
            members: this.getUnitGroup(merged.UniqueName).members.map((m) => m.UniqueName)
        };
    }

    deleteUnitGroup(uniqueName, { removeReferences = false } = {}) {
        this._ensureV6Writable();
        if (!this.indexes.unitGroupsByName.has(uniqueName)) {
            throw new Error(`UnitGroup "${uniqueName}" not found.`);
        }
        const refs = this.findReferencesTo('unitGroup', uniqueName);
        if (refs.length > 0 && !removeReferences) {
            return {
                deleted: false,
                blockedByReferences: true,
                message: `UnitGroup "${uniqueName}" is referenced in ${refs.length} place(s) (members/outcomes). Pass removeReferences=true to clean up references automatically.`,
                references: refs
            };
        }

        if (refs.length > 0 && removeReferences) {
            for (const [, info] of this.indexes.entitiesByName.entries()) {
                if (info.entity.groupUniqueName === uniqueName) {
                    info.entity.groupUniqueName = '';
                }
            }
            for (const out of this.mission.outcomes || []) {
                const gField = GROUP_LIST_OUTCOME_FIELDS[out.Type];
                if (gField && Array.isArray(out[gField])) {
                    out[gField] = out[gField].filter((n) => n !== uniqueName);
                }
                if (out.Type === 'ModifyUnitGroupSavedOutcome' && out.groupName === uniqueName) {
                    out.groupName = '';
                }
                if (out.Type === 'ModifyUnit' && out.group && out.group.Value === uniqueName) {
                    out.group.Value = '';
                }
            }
        }

        this.mission.unitGroups = this.mission.unitGroups.filter((g) => g.UniqueName !== uniqueName);
        this.dirty = true;
        this._rebuildIndexes();
        return { deleted: true, UniqueName: uniqueName, cleanedReferences: refs.length };
    }

    // ==================== ROOT MISSION CONFIGURATION CRUD ====================

    getSettings() {
        this._ensureLoaded();
        let meta = null;
        if (this.missionPath) {
            const metaPath = path.join(path.dirname(this.missionPath), 'meta.json');
            if (fsSync.existsSync(metaPath)) {
                try {
                    meta = JSON.parse(fsSync.readFileSync(metaPath, 'utf8'));
                } catch {
                    meta = null;
                }
            }
        }
        return {
            missionName: this.missionName || (meta && meta.FileName) || null,
            mapKey: this.mission.MapKey || null,
            missionSettings: this.mission.missionSettings || {},
            meta
        };
    }

    updateSettings(patch = {}) {
        this._ensureV6Writable();
        if (!patch || typeof patch !== 'object') {
            throw new Error('Settings patch must be an object.');
        }

        const copy = JSON.parse(JSON.stringify(patch));
        if (copy.missionName !== undefined) {
            this.missionName = String(copy.missionName);
            delete copy.missionName;
        }
        if (copy.mapKey !== undefined) {
            this.mission.MapKey = typeof copy.mapKey === 'string'
                ? { Type: 'GameWorldPrefab', Path: copy.mapKey }
                : copy.mapKey;
            delete copy.mapKey;
        }

        const settingsSchema = this.schemaRegistry.getMissionTypeSchema('MissionSettings');
        const validFields = new Set((settingsSchema?.fields || []).map((f) => f.name));
        for (const k of Object.keys(copy)) {
            if (validFields.size > 0 && !validFields.has(k)) {
                throw new Error(`Unknown MissionSettings field "${k}". Valid fields: ${[...validFields].join(', ')}.`);
            }
        }
        if (copy.playerMode !== undefined && typeof copy.playerMode === 'string' && !VALID_PLAYER_MODES.includes(copy.playerMode)) {
            throw new Error(`Invalid playerMode "${copy.playerMode}". Valid values: ${VALID_PLAYER_MODES.join(', ')}.`);
        }
        if (copy.cameraStartPosition) {
            copy.cameraStartPosition = this._normalizeCameraOverride(copy.cameraStartPosition);
        }

        this.mission.missionSettings = {
            ...(this.mission.missionSettings || {}),
            ...copy
        };
        this.dirty = true;
        return this.getSettings();
    }

    getEnvironment() {
        this._ensureLoaded();
        return {
            environment: this.mission.environment || {}
        };
    }

    updateEnvironment(patch = {}) {
        this._ensureV6Writable();
        if (!patch || typeof patch !== 'object') {
            throw new Error('Environment patch must be an object.');
        }

        const envSchema = this.schemaRegistry.getMissionTypeSchema('MissionEnvironment');
        const validFields = new Set((envSchema?.fields || []).map((f) => f.name));
        for (const [k, v] of Object.entries(patch)) {
            if (validFields.size > 0 && !validFields.has(k)) {
                throw new Error(`Unknown MissionEnvironment field "${k}". Valid fields: ${[...validFields].join(', ')}.`);
            }
            if (v !== null && v !== undefined && typeof v !== 'number') {
                throw new Error(`MissionEnvironment.${k} must be a number (got ${typeof v}).`);
            }
        }

        this.mission.environment = {
            ...(this.mission.environment || {}),
            ...patch
        };
        this.dirty = true;
        return this.getEnvironment();
    }

    listFactions() {
        this._ensureLoaded();
        const factions = Array.isArray(this.mission.factions) ? this.mission.factions : [];
        return {
            count: factions.length,
            factions
        };
    }

    updateFaction(factionName, patch = {}) {
        this._ensureV6Writable();
        if (!factionName || typeof factionName !== 'string') {
            throw new Error('factionName must be a non-empty string (e.g., "Boscali" or "Primeva").');
        }
        if (!patch || typeof patch !== 'object') {
            throw new Error('Faction patch must be an object.');
        }

        const factionSchema = this.schemaRegistry.getMissionTypeSchema('MissionFaction');
        const validFields = new Set((factionSchema?.fields || []).map((f) => f.name));
        const copy = JSON.parse(JSON.stringify(patch));
        delete copy.factionName;

        for (const k of Object.keys(copy)) {
            if (validFields.size > 0 && !validFields.has(k)) {
                throw new Error(`Unknown MissionFaction field "${k}". Valid fields: ${[...validFields].join(', ')}.`);
            }
        }
        if (copy.cameraStartPosition) {
            copy.cameraStartPosition = this._normalizeCameraOverride(copy.cameraStartPosition);
        }

        if (!Array.isArray(this.mission.factions)) this.mission.factions = [];
        const idx = this.mission.factions.findIndex((f) => f.factionName === factionName);
        let action;
        let updated;
        if (idx >= 0) {
            updated = {
                ...this.mission.factions[idx],
                ...copy,
                factionName
            };
            this.mission.factions[idx] = updated;
            action = 'updated';
        } else {
            updated = {
                factionName,
                ...copy
            };
            this.mission.factions.push(updated);
            action = 'created';
        }

        this.dirty = true;
        return { action, faction: updated };
    }

    // ==================== OBJECTIVE GRAPH EDITOR LAYOUT ====================

    /**
     * Generate clean left-to-right topological DAG coordinates for Nuclear Option's Objective Graph Editor
     * (GraphLayoutJson format saved at sibling objective-graph.layout.json).
     */
    async generateObjectiveLayout({
        saveToDisk = false,
        targetLayoutPath,
        startX = -600,
        layerSpacingX = 360,
        rowSpacingY = 170
    } = {}) {
        this._ensureLoaded();
        const objectives = this._getObjectivesArray();
        const outcomes = this._getOutcomesArray();

        const objKey = (name) => `Objective_${name}`;
        const outKey = (name) => `Outcome_${name}`;

        const allIds = [];
        const edges = new Map();
        const inDegree = new Map();

        const ensureNode = (id) => {
            if (!edges.has(id)) {
                edges.set(id, []);
                inDegree.set(id, 0);
                allIds.push(id);
            }
        };

        for (const obj of objectives) ensureNode(objKey(obj.UniqueName));
        for (const out of outcomes) ensureNode(outKey(out.UniqueName));

        const addEdge = (from, to) => {
            if (!edges.has(from) || !edges.has(to) || from === to) return;
            if (!edges.get(from).includes(to)) {
                edges.get(from).push(to);
                inDegree.set(to, (inDegree.get(to) || 0) + 1);
            }
        };

        for (const obj of objectives) {
            const u = objKey(obj.UniqueName);
            for (const oName of obj.Outcomes || []) {
                addEdge(u, outKey(oName));
            }
            if (obj.Type === 'CompleteOtherObjective' && Array.isArray(obj.targetObjectives)) {
                for (const prereq of obj.targetObjectives) {
                    addEdge(objKey(prereq), u);
                }
            }
        }
        for (const out of outcomes) {
            const u = outKey(out.UniqueName);
            if ((out.Type === 'StartObjective' || out.Type === 'StopOrCompleteObjective') && Array.isArray(out.objectivesToStart)) {
                for (const nextObj of out.objectivesToStart) {
                    addEdge(u, objKey(nextObj));
                }
            }
        }

        // BFS topological layering from entry nodes (Mission Start first)
        const layerOf = new Map();
        const queue = [];
        const missionStartId = objKey('Mission Start');
        if (edges.has(missionStartId)) {
            layerOf.set(missionStartId, 0);
            queue.push(missionStartId);
        }
        for (const id of allIds) {
            if (inDegree.get(id) === 0 && !layerOf.has(id)) {
                layerOf.set(id, 0);
                queue.push(id);
            }
        }

        while (queue.length > 0) {
            const cur = queue.shift();
            const curLayer = layerOf.get(cur) || 0;
            for (const nxt of edges.get(cur) || []) {
                const candidate = curLayer + 1;
                if (!layerOf.has(nxt) || ( candidate > layerOf.get(nxt) && candidate <= allIds.length )) {
                    // Guard against cycles inflating layer infinitely
                    if (!layerOf.has(nxt)) {
                        layerOf.set(nxt, candidate);
                        queue.push(nxt);
                    } else if (candidate > layerOf.get(nxt) && candidate < 25) {
                        layerOf.set(nxt, candidate);
                        queue.push(nxt);
                    }
                }
            }
        }

        const buckets = new Map();
        const orphans = [];
        for (const id of allIds) {
            if (!layerOf.has(id)) {
                orphans.push(id);
            } else {
                const l = layerOf.get(id);
                if (!buckets.has(l)) buckets.set(l, []);
                buckets.get(l).push(id);
            }
        }

        const nodes = [];
        let maxAbsY = 0;
        const sortedLayers = [...buckets.keys()].sort((a, b) => a - b);
        for (const l of sortedLayers) {
            const group = buckets.get(l);
            const x = startX + l * layerSpacingX;
            const half = (group.length - 1) / 2;
            group.forEach((id, idx) => {
                const y = (idx - half) * rowSpacingY;
                if (Math.abs(y) > maxAbsY) maxAbsY = Math.abs(y);
                nodes.push({
                    nodeId: { value: id },
                    position: { x, y }
                });
            });
        }

        if (orphans.length > 0) {
            const orphanY = maxAbsY + rowSpacingY * 2;
            orphans.forEach((id, idx) => {
                nodes.push({
                    nodeId: { value: id },
                    position: {
                        x: startX + idx * layerSpacingX,
                        y: orphanY
                    }
                });
            });
        }

        const layout = {
            panPosition: { x: 0.0, y: 0.0 },
            zoom: 0.85,
            nodes
        };

        let writtenPath = null;
        if (saveToDisk) {
            const outPath = targetLayoutPath
                ? path.resolve(targetLayoutPath)
                : (this.missionPath ? path.join(path.dirname(this.missionPath), 'objective-graph.layout.json') : null);
            if (!outPath) {
                throw new Error('Cannot save objective-graph.layout.json: provide targetLayoutPath or save/load a mission first.');
            }
            await fs.mkdir(path.dirname(outPath), { recursive: true });
            await fs.writeFile(outPath, JSON.stringify(layout, null, 4), 'utf8');
            writtenPath = outPath;
        }

        return {
            nodeCount: nodes.length,
            layerCount: sortedLayers.length,
            orphanCount: orphans.length,
            savedPath: writtenPath,
            layout
        };
    }

    deleteEntity(uniqueName, { removeReferences = false } = {}) {
        this._ensureV6Writable();
        const found = this.indexes.entitiesByName.get(uniqueName);
        if (!found) {
            throw new Error(`Entity "${uniqueName}" not found.`);
        }

        const refs = this.findReferencesTo('entity', uniqueName);
        if (refs.length > 0 && !removeReferences) {
            return {
                deleted: false,
                blockedByReferences: true,
                message: `Cannot delete entity "${uniqueName}" because it is referenced in ${refs.length} place(s). Pass removeReferences=true to clean up references automatically.`,
                references: refs
            };
        }

        if (refs.length > 0 && removeReferences) {
            this._removeEntityReferences(uniqueName);
        }

        this.mission[found.category] = this.mission[found.category].filter((e) => e.UniqueName !== uniqueName);
        this.dirty = true;
        this._rebuildIndexes();
        return { deleted: true, category: found.category, UniqueName: uniqueName, cleanedReferences: refs.length };
    }

    upsertObjective(objectiveData, { allowUnresolvedRefs = false } = {}) {
        this._ensureV6Writable();
        const schemaIssues = this.schemaRegistry.validateObjective(objectiveData);
        const hardErrors = schemaIssues.filter((i) => i.severity === 'error');
        if (hardErrors.length > 0) {
            throw new Error(`Objective schema validation failed:\n- ${hardErrors.map((e) => e.message).join('\n- ')}`);
        }

        if (!allowUnresolvedRefs) {
            const missing = [];
            for (const outName of objectiveData.Outcomes || []) {
                if (!this.indexes.outcomesByName.has(outName)) missing.push(`outcome "${outName}"`);
            }
            const uField = UNIT_LIST_OBJECTIVE_FIELDS[objectiveData.Type];
            if (uField && Array.isArray(objectiveData[uField])) {
                for (const u of objectiveData[uField]) {
                    if (!this.indexes.entitiesByName.has(u)) missing.push(`unit "${u}"`);
                }
            }
            if (objectiveData.Type === 'CompleteOtherObjective') {
                for (const o of objectiveData.targetObjectives || []) {
                    if (!this.indexes.objectivesByName.has(o) && o !== objectiveData.UniqueName) {
                        missing.push(`objective "${o}"`);
                    }
                }
            }
            if (missing.length > 0) {
                throw new Error(
                    `Objective "${objectiveData.UniqueName}" references non-existent target(s): ${missing.join(', ')}. ` +
                    `Create those targets first or pass allowUnresolvedRefs=true.`
                );
            }
        }

        if (!Array.isArray(this.mission.objectives)) this.mission.objectives = [];
        const idx = this.mission.objectives.findIndex((o) => o.UniqueName === objectiveData.UniqueName);
        let action;
        if (idx >= 0) {
            this.mission.objectives[idx] = objectiveData;
            action = 'updated';
        } else {
            this.mission.objectives.push(objectiveData);
            action = 'created';
        }

        this.dirty = true;
        this._rebuildIndexes();
        return { action, UniqueName: objectiveData.UniqueName, Type: objectiveData.Type };
    }

    upsertOutcome(outcomeData, { allowUnresolvedRefs = false } = {}) {
        this._ensureV6Writable();
        const schemaIssues = this.schemaRegistry.validateOutcome(outcomeData);
        const hardErrors = schemaIssues.filter((i) => i.severity === 'error');
        if (hardErrors.length > 0) {
            throw new Error(`Outcome schema validation failed:\n- ${hardErrors.map((e) => e.message).join('\n- ')}`);
        }

        if (!allowUnresolvedRefs) {
            const missing = [];
            if (outcomeData.Type === 'StartObjective' || outcomeData.Type === 'StopOrCompleteObjective') {
                for (const o of outcomeData.objectivesToStart || []) {
                    if (!this.indexes.objectivesByName.has(o)) missing.push(`objective "${o}"`);
                }
            }
            const uField = UNIT_LIST_OUTCOME_FIELDS[outcomeData.Type];
            if (uField && Array.isArray(outcomeData[uField])) {
                for (const u of outcomeData[uField]) {
                    if (!this.indexes.entitiesByName.has(u)) missing.push(`unit "${u}"`);
                }
            }
            const gField = GROUP_LIST_OUTCOME_FIELDS[outcomeData.Type];
            if (gField && Array.isArray(outcomeData[gField])) {
                for (const g of outcomeData[gField]) {
                    if (!this.indexes.unitGroupsByName.has(g)) missing.push(`unitGroup "${g}"`);
                }
            }
            if (missing.length > 0) {
                throw new Error(
                    `Outcome "${outcomeData.UniqueName}" references non-existent target(s): ${missing.join(', ')}. ` +
                    `Create those targets first or pass allowUnresolvedRefs=true.`
                );
            }
        }

        if (!Array.isArray(this.mission.outcomes)) this.mission.outcomes = [];
        const idx = this.mission.outcomes.findIndex((o) => o.UniqueName === outcomeData.UniqueName);
        let action;
        if (idx >= 0) {
            this.mission.outcomes[idx] = outcomeData;
            action = 'updated';
        } else {
            this.mission.outcomes.push(outcomeData);
            action = 'created';
        }

        this.dirty = true;
        this._rebuildIndexes();
        return { action, UniqueName: outcomeData.UniqueName, Type: outcomeData.Type };
    }

    deleteObjective(uniqueName, { removeReferences = false } = {}) {
        this._ensureV6Writable();
        if (!this.indexes.objectivesByName.has(uniqueName)) {
            throw new Error(`Objective "${uniqueName}" not found.`);
        }
        const refs = this.findReferencesTo('objective', uniqueName);
        if (refs.length > 0 && !removeReferences) {
            return {
                deleted: false,
                blockedByReferences: true,
                message: `Objective "${uniqueName}" is referenced in ${refs.length} place(s). Pass removeReferences=true to clean up references automatically.`,
                references: refs
            };
        }
        if (refs.length > 0 && removeReferences) {
            for (const obj of this.mission.objectives) {
                if (obj.Type === 'CompleteOtherObjective' && Array.isArray(obj.targetObjectives)) {
                    obj.targetObjectives = obj.targetObjectives.filter((n) => n !== uniqueName);
                }
            }
            for (const out of this.mission.outcomes) {
                if ((out.Type === 'StartObjective' || out.Type === 'StopOrCompleteObjective') && Array.isArray(out.objectivesToStart)) {
                    out.objectivesToStart = out.objectivesToStart.filter((n) => n !== uniqueName);
                }
            }
            for (const cat of ['vehicles', 'ships']) {
                for (const u of this.mission[cat] || []) {
                    for (const wp of u.waypoints || []) {
                        if (wp && wp.objective === uniqueName) wp.objective = '';
                    }
                }
            }
        }
        this.mission.objectives = this.mission.objectives.filter((o) => o.UniqueName !== uniqueName);
        this.dirty = true;
        this._rebuildIndexes();
        return { deleted: true, UniqueName: uniqueName, cleanedReferences: refs.length };
    }

    deleteOutcome(uniqueName, { removeReferences = false } = {}) {
        this._ensureV6Writable();
        if (!this.indexes.outcomesByName.has(uniqueName)) {
            throw new Error(`Outcome "${uniqueName}" not found.`);
        }
        const refs = this.findReferencesTo('outcome', uniqueName);
        if (refs.length > 0 && !removeReferences) {
            return {
                deleted: false,
                blockedByReferences: true,
                message: `Outcome "${uniqueName}" is referenced in ${refs.length} objective(s). Pass removeReferences=true to unlink automatically.`,
                references: refs
            };
        }
        if (refs.length > 0 && removeReferences) {
            for (const obj of this.mission.objectives) {
                if (Array.isArray(obj.Outcomes)) {
                    obj.Outcomes = obj.Outcomes.filter((n) => n !== uniqueName);
                }
            }
        }
        this.mission.outcomes = this.mission.outcomes.filter((o) => o.UniqueName !== uniqueName);
        this.dirty = true;
        this._rebuildIndexes();
        return { deleted: true, UniqueName: uniqueName, cleanedReferences: refs.length };
    }

    linkObjectiveOutcome(objectiveName, outcomeName, unlink = false) {
        this._ensureV6Writable();
        const obj = this.indexes.objectivesByName.get(objectiveName);
        if (!obj) throw new Error(`Objective "${objectiveName}" not found.`);
        if (!unlink && !this.indexes.outcomesByName.has(outcomeName)) {
            throw new Error(`Outcome "${outcomeName}" not found.`);
        }
        if (!Array.isArray(obj.Outcomes)) obj.Outcomes = [];

        if (unlink) {
            obj.Outcomes = obj.Outcomes.filter((n) => n !== outcomeName);
        } else if (!obj.Outcomes.includes(outcomeName)) {
            obj.Outcomes.push(outcomeName);
        }

        this.dirty = true;
        return { objectiveName, outcomeName, linked: !unlink, outcomes: obj.Outcomes };
    }

    assignUnits({ targetKind, targetName, unitNames, mode = 'add' }) {
        this._ensureV6Writable();
        if (!Array.isArray(unitNames)) throw new Error('unitNames must be an array of strings.');

        if (mode !== 'remove') {
            const missing = unitNames.filter((u) => !this.indexes.entitiesByName.has(u));
            if (missing.length > 0) {
                throw new Error(`Cannot assign non-existent unit(s): ${missing.join(', ')}.`);
            }
        }

        let holder;
        let field;
        if (targetKind === 'objective') {
            holder = this.indexes.objectivesByName.get(targetName);
            if (!holder) throw new Error(`Objective "${targetName}" not found.`);
            field = UNIT_LIST_OBJECTIVE_FIELDS[holder.Type];
            if (!field) {
                throw new Error(`Objective "${targetName}" (Type=${holder.Type}) does not have a unit list field.`);
            }
        } else if (targetKind === 'outcome') {
            holder = this.indexes.outcomesByName.get(targetName);
            if (!holder) throw new Error(`Outcome "${targetName}" not found.`);
            field = UNIT_LIST_OUTCOME_FIELDS[holder.Type];
            if (!field) {
                throw new Error(`Outcome "${targetName}" (Type=${holder.Type}) does not have a unit list field.`);
            }
        } else {
            throw new Error('targetKind must be "objective" or "outcome".');
        }

        const current = Array.isArray(holder[field]) ? [...holder[field]] : [];
        let next;
        if (mode === 'replace') {
            next = [...new Set(unitNames)];
        } else if (mode === 'remove') {
            const removeSet = new Set(unitNames);
            next = current.filter((u) => !removeSet.has(u));
        } else {
            next = [...new Set([...current, ...unitNames])];
        }

        holder[field] = next;
        this.dirty = true;
        return { targetKind, targetName, field, count: next.length, units: next };
    }

    /**
     * Cascading rename for entity, objective, outcome, or unitGroup.
     * Automatically updates every referencing field across the entire mission.
     */
    renameCascading(kind, oldName, newName) {
        this._ensureV6Writable();
        if (!newName || typeof newName !== 'string') throw new Error('newName must be a non-empty string.');
        if (oldName === newName) return { renamed: false, message: 'oldName and newName are identical.' };

        const updatedRefs = [];

        if (kind === 'entity') {
            const found = this.indexes.entitiesByName.get(oldName);
            if (!found) throw new Error(`Entity "${oldName}" not found.`);
            if (this.indexes.entitiesByName.has(newName)) throw new Error(`Entity "${newName}" already exists.`);
            found.entity.UniqueName = newName;

            for (const obj of this.mission.objectives || []) {
                const uField = UNIT_LIST_OBJECTIVE_FIELDS[obj.Type];
                if (uField && Array.isArray(obj[uField])) {
                    obj[uField] = obj[uField].map((n) => {
                        if (n === oldName) { updatedRefs.push(`objective:${obj.UniqueName}.${uField}`); return newName; }
                        return n;
                    });
                }
                if (obj.Type === 'ReachUnits' && Array.isArray(obj.targets)) {
                    for (const t of obj.targets) {
                        if (t && t.TargetUnit === oldName) {
                            t.TargetUnit = newName;
                            updatedRefs.push(`objective:${obj.UniqueName}.targets[].TargetUnit`);
                        }
                    }
                }
            }
            for (const out of this.mission.outcomes || []) {
                const uField = UNIT_LIST_OUTCOME_FIELDS[out.Type];
                if (uField && Array.isArray(out[uField])) {
                    out[uField] = out[uField].map((n) => {
                        if (n === oldName) { updatedRefs.push(`outcome:${out.UniqueName}.${uField}`); return newName; }
                        return n;
                    });
                }
                if (out.Type === 'ModifyUnitGroupSavedOutcome' && out.groupLeader && out.groupLeader.Value === oldName) {
                    out.groupLeader.Value = newName;
                    updatedRefs.push(`outcome:${out.UniqueName}.groupLeader.Value`);
                }
            }
            for (const g of this.mission.unitGroups || []) {
                if (g.leaderUniqueName === oldName) {
                    g.leaderUniqueName = newName;
                    updatedRefs.push(`unitGroup:${g.UniqueName}.leaderUniqueName`);
                }
            }
            for (const ab of this.mission.airbases || []) {
                if (ab.Tower === oldName) {
                    ab.Tower = newName;
                    updatedRefs.push(`airbase:${ab.UniqueName}.Tower`);
                }
            }
            for (const ms of this.mission.missiles || []) {
                if (ms.targetUnitName === oldName) {
                    ms.targetUnitName = newName;
                    updatedRefs.push(`entity:${ms.UniqueName}.targetUnitName`);
                }
                if (ms.guidingUnit === oldName) {
                    ms.guidingUnit = newName;
                    updatedRefs.push(`entity:${ms.UniqueName}.guidingUnit`);
                }
            }
        } else if (kind === 'objective') {
            const obj = this.indexes.objectivesByName.get(oldName);
            if (!obj) throw new Error(`Objective "${oldName}" not found.`);
            if (this.indexes.objectivesByName.has(newName)) throw new Error(`Objective "${newName}" already exists.`);
            obj.UniqueName = newName;

            for (const other of this.mission.objectives || []) {
                if (other.Type === 'CompleteOtherObjective' && Array.isArray(other.targetObjectives)) {
                    other.targetObjectives = other.targetObjectives.map((n) => {
                        if (n === oldName) { updatedRefs.push(`objective:${other.UniqueName}.targetObjectives`); return newName; }
                        return n;
                    });
                }
            }
            for (const out of this.mission.outcomes || []) {
                if ((out.Type === 'StartObjective' || out.Type === 'StopOrCompleteObjective') && Array.isArray(out.objectivesToStart)) {
                    out.objectivesToStart = out.objectivesToStart.map((n) => {
                        if (n === oldName) { updatedRefs.push(`outcome:${out.UniqueName}.objectivesToStart`); return newName; }
                        return n;
                    });
                }
            }
            for (const cat of ['vehicles', 'ships']) {
                for (const u of this.mission[cat] || []) {
                    for (const wp of u.waypoints || []) {
                        if (wp && wp.objective === oldName) {
                            wp.objective = newName;
                            updatedRefs.push(`entity:${u.UniqueName}.waypoints[].objective`);
                        }
                    }
                }
            }
        } else if (kind === 'outcome') {
            const out = this.indexes.outcomesByName.get(oldName);
            if (!out) throw new Error(`Outcome "${oldName}" not found.`);
            if (this.indexes.outcomesByName.has(newName)) throw new Error(`Outcome "${newName}" already exists.`);
            out.UniqueName = newName;

            for (const obj of this.mission.objectives || []) {
                if (Array.isArray(obj.Outcomes)) {
                    obj.Outcomes = obj.Outcomes.map((n) => {
                        if (n === oldName) { updatedRefs.push(`objective:${obj.UniqueName}.Outcomes`); return newName; }
                        return n;
                    });
                }
            }
        } else if (kind === 'unitGroup') {
            const g = this.indexes.unitGroupsByName.get(oldName);
            if (!g) throw new Error(`UnitGroup "${oldName}" not found.`);
            if (this.indexes.unitGroupsByName.has(newName)) throw new Error(`UnitGroup "${newName}" already exists.`);
            g.UniqueName = newName;

            for (const [eName, info] of this.indexes.entitiesByName.entries()) {
                if (info.entity.groupUniqueName === oldName) {
                    info.entity.groupUniqueName = newName;
                    updatedRefs.push(`entity:${eName}.groupUniqueName`);
                }
            }
            for (const out of this.mission.outcomes || []) {
                const gField = GROUP_LIST_OUTCOME_FIELDS[out.Type];
                if (gField && Array.isArray(out[gField])) {
                    out[gField] = out[gField].map((n) => {
                        if (n === oldName) { updatedRefs.push(`outcome:${out.UniqueName}.${gField}`); return newName; }
                        return n;
                    });
                }
                if (out.Type === 'ModifyUnitGroupSavedOutcome' && out.groupName === oldName) {
                    out.groupName = newName;
                    updatedRefs.push(`outcome:${out.UniqueName}.groupName`);
                }
                if (out.Type === 'ModifyUnit' && out.group && out.group.Value === oldName) {
                    out.group.Value = newName;
                    updatedRefs.push(`outcome:${out.UniqueName}.group.Value`);
                }
            }
        } else if (kind === 'airbase') {
            const ab = this.indexes.airbasesByName.get(oldName);
            if (!ab) throw new Error(`Airbase "${oldName}" not found.`);
            if (this.indexes.airbasesByName.has(newName)) throw new Error(`Airbase "${newName}" already exists.`);
            ab.UniqueName = newName;

            for (const obj of this.mission.objectives || []) {
                if (obj.Type === 'CaptureAirbase' && Array.isArray(obj.targetAirbases)) {
                    obj.targetAirbases = obj.targetAirbases.map((n) => {
                        if (n === oldName) { updatedRefs.push(`objective:${obj.UniqueName}.targetAirbases`); return newName; }
                        return n;
                    });
                }
            }
            for (const out of this.mission.outcomes || []) {
                if (out.Type === 'ModifyAirbase' && out.airbase === oldName) {
                    out.airbase = newName;
                    updatedRefs.push(`outcome:${out.UniqueName}.airbase`);
                }
            }
            for (const bld of this.mission.buildings || []) {
                if (bld && bld.Airbase === oldName) {
                    bld.Airbase = newName;
                    updatedRefs.push(`entity:${bld.UniqueName}.Airbase`);
                }
            }
        } else {
            throw new Error('kind must be one of: entity, objective, outcome, unitGroup, airbase.');
        }

        this.dirty = true;
        this._rebuildIndexes();
        return { renamed: true, kind, oldName, newName, updatedReferencesCount: updatedRefs.length, updatedReferences: updatedRefs };
    }

    /**
     * Validate, optionally preview diff (dryRun), backup existing file (if present),
     * atomically write the mission JSON to disk, and sync sibling meta.json + objective-graph.layout.json.
     */
    async saveMission({
        targetPath,
        description = 'Saved via NOME MCP Bridge',
        dryRun = false,
        maxChanges,
        allowBulk = false,
        diffAgainst = 'loaded',
        allowErrors = false,
        syncMeta = true,
        syncLayout = true,
        regenerateLayout = false
    } = {}) {
        this._ensureV6Writable();
        const destPath = targetPath ? path.resolve(targetPath) : this.missionPath;
        if (!destPath && !dryRun) {
            throw new Error('No targetPath provided and current mission has no missionPath. Provide targetPath.');
        }

        const { diffMission } = require('./patch-engine');
        const diffRes = diffMission(this, { diffAgainst });
        const validation = this.validateMission();

        const effectiveMaxChanges = maxChanges !== undefined ? maxChanges : (this.missionPath ? 100 : null);
        const totalNodeChanges = diffRes.diff.totalChanges;
        if (typeof effectiveMaxChanges === 'number' && effectiveMaxChanges > 0 && totalNodeChanges > effectiveMaxChanges && !allowBulk && !dryRun) {
            return {
                dryRun: false,
                saved: false,
                blockedByMaxChanges: true,
                message: `Refusing to save ${totalNodeChanges} change(s) exceeding maxChanges=${effectiveMaxChanges}. Review diff with dryRun=true or pass allowBulk=true.`,
                diff: diffRes.diff,
                validation: validation.summary
            };
        }

        if (dryRun) {
            return {
                dryRun: true,
                saved: false,
                path: destPath || null,
                baseline: diffRes.baseline,
                wouldBlockByValidation: !validation.valid && !allowErrors,
                wouldBlockByMaxChanges: typeof effectiveMaxChanges === 'number' && effectiveMaxChanges > 0 && totalNodeChanges > effectiveMaxChanges && !allowBulk,
                diff: diffRes.diff,
                validation: validation.summary,
                validationIssues: validation.issues
            };
        }

        if (!validation.valid && !allowErrors) {
            return {
                dryRun: false,
                saved: false,
                blockedByValidation: true,
                message: `Refusing to save mission with ${validation.summary.critical} critical and ${validation.summary.errors} error issue(s). Fix them first or pass allowErrors=true.`,
                diff: diffRes.diff,
                validation
            };
        }

        let backupResult = null;
        const destDir = path.dirname(destPath);
        if (fsSync.existsSync(destPath)) {
            backupResult = await this.backupManager.createBackup(destPath, description);
        } else {
            await fs.mkdir(destDir, { recursive: true });
        }

        const tempPath = `${destPath}.tmp.${Date.now()}`;
        await fs.writeFile(tempPath, JSON.stringify(this.mission, null, 2), 'utf8');
        await fs.rename(tempPath, destPath);

        this.missionPath = destPath;
        const fileBaseName = path.basename(destPath, '.json');
        this.missionName = fileBaseName;
        this.loadedSnapshot = JSON.parse(JSON.stringify(this.mission));
        this.dirty = false;

        let metaPath = null;
        if (syncMeta) {
            metaPath = path.join(destDir, 'meta.json');
            let existingMeta = {};
            if (fsSync.existsSync(metaPath)) {
                try { existingMeta = JSON.parse(await fs.readFile(metaPath, 'utf8')); } catch { existingMeta = {}; }
            }
            const nextMeta = { ...existingMeta, FileName: fileBaseName };
            await fs.writeFile(metaPath, JSON.stringify(nextMeta), 'utf8');
        }

        let layoutPath = null;
        if (syncLayout) {
            const candidateLayoutPath = path.join(destDir, 'objective-graph.layout.json');
            if (regenerateLayout || !fsSync.existsSync(candidateLayoutPath)) {
                const layoutRes = await this.generateObjectiveLayout({
                    saveToDisk: true,
                    targetLayoutPath: candidateLayoutPath
                });
                layoutPath = layoutRes.savedPath;
            } else {
                layoutPath = candidateLayoutPath;
            }
        }

        return {
            dryRun: false,
            saved: true,
            path: destPath,
            metaPath,
            layoutPath,
            backup: backupResult,
            diff: diffRes.diff,
            validation: validation.summary,
            validationSummary: validation.summary
        };
    }

    /**
     * Render a lightweight 2D tactical overview SVG of airbases, faction units, SAM/AAA coverage rings,
     * formations, roads, and waypoint/convoy routes.
     */
    async renderTacticalMap({
        outputPath,
        width = 1200,
        height = 900,
        paddingMeters = 2500,
        bounds = null,
        showSamRings = true,
        showWaypoints = true,
        showAirbases = true,
        showLabels = true,
        liveAirbases = null,
        liveRoads = null
    } = {}) {
        this._ensureLoaded();

        const esc = (str) => String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');

        const factionColor = (f) => {
            const low = String(f || '').toLowerCase();
            if (low.includes('boscali') || low === 'bdf') return '#38bdf8';
            if (low.includes('primeva') || low === 'pala') return '#f87171';
            return '#94a3b8';
        };

        const estimateSamRadiusMeters = (typeKey = '') => {
            const k = String(typeKey).toLowerCase();
            if (/radar|sam.*long|hlm|stratolance|s300|patriot/i.test(k)) return 15000;
            if (/sam|ashm|med|boltstrike|anvilsam/i.test(k)) return 7500;
            if (/spaag|aa\b|_aa|CIWS|airdefense/i.test(k)) return 3200;
            return 0;
        };

        const entities = [];
        for (const cat of ENTITY_CATEGORIES) {
            for (const e of Array.isArray(this.mission[cat]) ? this.mission[cat] : []) {
                if (!e || !e.globalPosition) continue;
                if ((e.UniqueName || '').startsWith('<MAP_UNIT>') && e.globalPosition.x === 0 && e.globalPosition.z === 0) {
                    continue;
                }
                entities.push({ category: cat, entity: e });
            }
        }

        const airbases = Array.isArray(liveAirbases) && liveAirbases.length > 0
            ? liveAirbases.map((ab) => ({
                name: ab.displayName || ab.uniqueName,
                uniqueName: ab.uniqueName,
                faction: ab.faction || 'Neutral',
                center: ab.position,
                radius: ab.radius || 1500,
                runways: ab.runways || []
            }))
            : (Array.isArray(this.mission.airbases) ? this.mission.airbases : [])
                .filter((ab) => ab && ab.Center && (ab.Center.x !== 0 || ab.Center.z !== 0))
                .map((ab) => ({
                    name: ab.DisplayName || ab.UniqueName,
                    uniqueName: ab.UniqueName,
                    faction: ab.faction || 'Neutral',
                    center: ab.Center,
                    radius: ab.CaptureRange || 1500,
                    runways: (ab.runways || []).map((r) => ({ start: r.Start, end: r.End, width: r.Width || 40 }))
                }));

        // Compute world XZ bounding box
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        const includePt = (x, z, r = 0) => {
            if (!Number.isFinite(x) || !Number.isFinite(z)) return;
            if (x - r < minX) minX = x - r;
            if (x + r > maxX) maxX = x + r;
            if (z - r < minZ) minZ = z - r;
            if (z + r > maxZ) maxZ = z + r;
        };

        if (bounds && Number.isFinite(bounds.minX) && Number.isFinite(bounds.maxX) && Number.isFinite(bounds.minZ) && Number.isFinite(bounds.maxZ)) {
            minX = bounds.minX;
            maxX = bounds.maxX;
            minZ = bounds.minZ;
            maxZ = bounds.maxZ;
        } else {
            for (const { entity } of entities) {
                includePt(entity.globalPosition.x || 0, entity.globalPosition.z || 0, 200);
                for (const wp of entity.waypoints || []) {
                    if (wp?.position) includePt(wp.position.x || 0, wp.position.z || 0, 100);
                }
            }
            if (showAirbases) {
                for (const ab of airbases) {
                    if (ab.center) includePt(ab.center.x || 0, ab.center.z || 0, ab.radius || 1000);
                }
            }
            if (!Number.isFinite(minX)) {
                minX = -10000; maxX = 10000; minZ = -10000; maxZ = 10000;
            } else {
                minX -= paddingMeters;
                maxX += paddingMeters;
                minZ -= paddingMeters;
                maxZ += paddingMeters;
            }
        }

        const spanX = Math.max(500, maxX - minX);
        const spanZ = Math.max(500, maxZ - minZ);
        const margin = 52;
        const drawW = width - margin * 2;
        const drawH = height - margin * 2;
        const scale = Math.min(drawW / spanX, drawH / spanZ);
        const offsetX = margin + (drawW - spanX * scale) * 0.5;
        const offsetY = margin + (drawH - spanZ * scale) * 0.5;

        // World (+X East, +Z North) -> SVG (+X right, +Y down)
        const toSvg = (wx, wz) => ({
            x: Math.round((offsetX + (wx - minX) * scale) * 10) / 10,
            y: Math.round((offsetY + (maxZ - wz) * scale) * 10) / 10
        });

        const parts = [];
        parts.push(`<?xml version="1.0" encoding="UTF-8"?>`);
        parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="background:#0b1220;font-family:Consolas,monospace;">`);
        parts.push(`<defs>
            <marker id="wp-arrow" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto">
                <polygon points="0 0, 7 3.5, 0 7" fill="#fbbf24" opacity="0.85"/>
            </marker>
        </defs>`);

        // Grid lines
        const rawStep = Math.max(spanX, spanZ) / 8;
        const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
        const gridStep = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= rawStep) || mag * 10;

        parts.push(`<g id="grid" stroke="#1e293b" stroke-width="1">`);
        for (let gx = Math.ceil(minX / gridStep) * gridStep; gx <= maxX; gx += gridStep) {
            const p1 = toSvg(gx, minZ);
            const p2 = toSvg(gx, maxZ);
            parts.push(`<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}"/>`);
            parts.push(`<text x="${p1.x + 3}" y="${height - 14}" fill="#475569" font-size="10" stroke="none">${(gx / 1000).toFixed(1)}km</text>`);
        }
        for (let gz = Math.ceil(minZ / gridStep) * gridStep; gz <= maxZ; gz += gridStep) {
            const p1 = toSvg(minX, gz);
            const p2 = toSvg(maxX, gz);
            parts.push(`<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}"/>`);
            parts.push(`<text x="8" y="${p1.y - 3}" fill="#475569" font-size="10" stroke="none">${(gz / 1000).toFixed(1)}km</text>`);
        }
        parts.push(`</g>`);

        // Roads (liveRoads or missionSettings.missionRoads)
        const roads = Array.isArray(liveRoads)
            ? liveRoads
            : (this.mission.missionSettings?.missionRoads?.roads || []);
        if (roads.length > 0) {
            parts.push(`<g id="roads" fill="none" stroke="#334155" stroke-width="1.4" opacity="0.75">`);
            for (const r of roads) {
                const pts = r.points || [];
                if (pts.length < 2) continue;
                const d = pts.map((pt, idx) => {
                    const sp = toSvg(pt.x || 0, pt.z || 0);
                    return `${idx === 0 ? 'M' : 'L'}${sp.x},${sp.y}`;
                }).join(' ');
                parts.push(`<path d="${d}"${r.bridge ? ' stroke="#64748b" stroke-dasharray="3,2"' : ''}/>`);
            }
            parts.push(`</g>`);
        }

        // Airbases & Runways
        if (showAirbases && airbases.length > 0) {
            parts.push(`<g id="airbases">`);
            for (const ab of airbases) {
                if (!ab.center) continue;
                const cp = toSvg(ab.center.x || 0, ab.center.z || 0);
                const rPx = Math.max(10, Math.round((ab.radius || 1500) * scale * 10) / 10);
                const col = factionColor(ab.faction);
                parts.push(`<circle cx="${cp.x}" cy="${cp.y}" r="${rPx}" fill="${col}" fill-opacity="0.07" stroke="${col}" stroke-width="1.4" stroke-dasharray="6,4"/>`);
                for (const rw of ab.runways || []) {
                    const s = rw.start || rw.Start;
                    const e = rw.end || rw.End;
                    if (!s || !e) continue;
                    const p1 = toSvg(s.x || 0, s.z || 0);
                    const p2 = toSvg(e.x || 0, e.z || 0);
                    parts.push(`<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="#e2e8f0" stroke-width="3.2" stroke-linecap="square"/>`);
                }
                parts.push(`<rect x="${cp.x - 4}" y="${cp.y - 4}" width="8" height="8" fill="none" stroke="${col}" stroke-width="1.8"/>`);
                if (showLabels) {
                    parts.push(`<text x="${cp.x + 8}" y="${cp.y - 6}" fill="${col}" font-size="11" font-weight="bold">[AB] ${esc(ab.name)}</text>`);
                }
            }
            parts.push(`</g>`);
        }

        // SAM / Air Defense Threat Rings
        let samRingCount = 0;
        if (showSamRings) {
            parts.push(`<g id="sam-rings">`);
            for (const { category, entity } of entities) {
                if (category === 'scenery') continue;
                const samR = estimateSamRadiusMeters(`${entity.type || ''} ${entity.UniqueName || ''}`);
                if (samR <= 0) continue;
                samRingCount++;
                const cp = toSvg(entity.globalPosition.x || 0, entity.globalPosition.z || 0);
                const rPx = Math.max(6, Math.round(samR * scale * 10) / 10);
                const col = factionColor(entity.faction);
                parts.push(`<circle cx="${cp.x}" cy="${cp.y}" r="${rPx}" fill="${col}" fill-opacity="0.05" stroke="${col}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="3,3"/>`);
            }
            parts.push(`</g>`);
        }

        // Waypoint / Convoy Routes
        let routeCount = 0;
        if (showWaypoints) {
            parts.push(`<g id="waypoint-routes" fill="none">`);
            for (const { entity } of entities) {
                if (!Array.isArray(entity.waypoints) || entity.waypoints.length === 0) continue;
                routeCount++;
                const pts = [entity.globalPosition, ...entity.waypoints.map((w) => w.position).filter(Boolean)];
                if (pts.length < 2) continue;
                const d = pts.map((pt, idx) => {
                    const sp = toSvg(pt.x || 0, pt.z || 0);
                    return `${idx === 0 ? 'M' : 'L'}${sp.x},${sp.y}`;
                }).join(' ');
                parts.push(`<path d="${d}" stroke="#fbbf24" stroke-width="1.6" stroke-dasharray="5,4" opacity="0.85" marker-end="url(#wp-arrow)"/>`);
            }
            parts.push(`</g>`);
        }

        // UnitGroup formation links (leader -> members)
        parts.push(`<g id="unit-groups" stroke="#a78bfa" stroke-width="1" stroke-dasharray="2,3" opacity="0.7">`);
        for (const g of Array.isArray(this.mission.unitGroups) ? this.mission.unitGroups : []) {
            const leader = this.indexes.entitiesByName.get(g.leaderUniqueName)?.entity;
            if (!leader?.globalPosition) continue;
            const lp = toSvg(leader.globalPosition.x || 0, leader.globalPosition.z || 0);
            for (const [, info] of this.indexes.entitiesByName.entries()) {
                if (info.entity.groupUniqueName === g.UniqueName && info.entity !== leader && info.entity.globalPosition) {
                    const mp = toSvg(info.entity.globalPosition.x || 0, info.entity.globalPosition.z || 0);
                    parts.push(`<line x1="${lp.x}" y1="${lp.y}" x2="${mp.x}" y2="${mp.y}"/>`);
                }
            }
        }
        parts.push(`</g>`);

        // Entity Markers
        parts.push(`<g id="entities">`);
        const labeledPositions = [];
        for (const { category, entity } of entities) {
            const p = toSvg(entity.globalPosition.x || 0, entity.globalPosition.z || 0);
            const col = factionColor(entity.faction);
            const euler = entity.rotation ? quaternionToUnityEuler(entity.rotation) : { yawDeg: 0 };
            const yaw = Math.round(euler.yawDeg || 0);

            if (category === 'aircraft') {
                parts.push(`<g transform="translate(${p.x},${p.y}) rotate(${yaw})"><polygon points="0,-7 5,6 0,3 -5,6" fill="${col}" stroke="#0f172a" stroke-width="1"/></g>`);
            } else if (category === 'ships') {
                parts.push(`<g transform="translate(${p.x},${p.y}) rotate(${yaw})"><polygon points="0,-7 5,0 0,7 -5,0" fill="${col}" stroke="#0f172a" stroke-width="1"/></g>`);
            } else if (category === 'vehicles') {
                parts.push(`<rect x="${p.x - 3.5}" y="${p.y - 3.5}" width="7" height="7" fill="${col}" stroke="#0f172a" stroke-width="0.8"/>`);
            } else if (category === 'buildings') {
                parts.push(`<rect x="${p.x - 4}" y="${p.y - 4}" width="8" height="8" fill="none" stroke="${col}" stroke-width="1.5"/>`);
            } else {
                parts.push(`<circle cx="${p.x}" cy="${p.y}" r="2.2" fill="${col}" opacity="0.65"/>`);
            }

            if (showLabels && category !== 'scenery') {
                const crowded = labeledPositions.some((lp) => Math.abs(lp.x - p.x) < 48 && Math.abs(lp.y - p.y) < 13);
                if (!crowded && labeledPositions.length < 75) {
                    labeledPositions.push(p);
                    parts.push(`<text x="${p.x + 6}" y="${p.y + 3}" fill="#cbd5e1" font-size="9.5">${esc(entity.UniqueName)}</text>`);
                }
            }
        }
        parts.push(`</g>`);

        // HUD Header & Legend
        const title = this.missionName || (this.missionPath ? path.basename(this.missionPath, '.json') : 'Unsaved V6 Mission');
        const mapName = this.mission.MapKey?.Path || 'UnknownMap';
        parts.push(`<g id="hud">
            <rect x="14" y="14" width="385" height="82" rx="6" fill="#0f172a" fill-opacity="0.88" stroke="#334155" stroke-width="1"/>
            <text x="26" y="34" fill="#f8fafc" font-size="13" font-weight="bold">${esc(title)} — Tactical Overview</text>
            <text x="26" y="52" fill="#94a3b8" font-size="11">Map: ${esc(mapName)} | Units: ${entities.length} | Airbases: ${airbases.length} | Routes: ${routeCount}</text>
            <circle cx="30" cy="72" r="5" fill="#38bdf8"/><text x="40" y="76" fill="#cbd5e1" font-size="10.5">Boscali</text>
            <circle cx="105" cy="72" r="5" fill="#f87171"/><text x="115" y="76" fill="#cbd5e1" font-size="10.5">Primeva</text>
            <circle cx="182" cy="72" r="5" fill="#94a3b8"/><text x="192" y="76" fill="#cbd5e1" font-size="10.5">Neutral</text>
            <line x1="252" y1="72" x2="274" y2="72" stroke="#fbbf24" stroke-width="1.8" stroke-dasharray="4,3"/><text x="280" y="76" fill="#cbd5e1" font-size="10.5">Convoy/WP</text>
            <g transform="translate(${width - 36}, 42)">
                <line x1="0" y1="16" x2="0" y2="-16" stroke="#e2e8f0" stroke-width="1.6"/>
                <polygon points="0,-20 -5,-10 5,-10" fill="#e2e8f0"/>
                <text x="-4" y="-24" fill="#e2e8f0" font-size="11" font-weight="bold">N</text>
            </g>
        </g>`);

        parts.push(`</svg>`);
        const svg = parts.join('\n');

        let savedPath = null;
        if (outputPath) {
            savedPath = path.resolve(outputPath);
            await fs.mkdir(path.dirname(savedPath), { recursive: true });
            await fs.writeFile(savedPath, svg, 'utf8');
        }

        return {
            title,
            mapName,
            width,
            height,
            bounds: { minX: Math.round(minX), maxX: Math.round(maxX), minZ: Math.round(minZ), maxZ: Math.round(maxZ), gridStepMeters: gridStep },
            counts: {
                renderedEntities: entities.length,
                airbases: airbases.length,
                samRings: samRingCount,
                waypointRoutes: routeCount
            },
            outputPath: savedPath,
            svg
        };
    }

    _removeEntityReferences(uniqueName) {
        for (const obj of this.mission.objectives || []) {
            const uField = UNIT_LIST_OBJECTIVE_FIELDS[obj.Type];
            if (uField && Array.isArray(obj[uField])) {
                obj[uField] = obj[uField].filter((n) => n !== uniqueName);
            }
            if (obj.Type === 'ReachUnits' && Array.isArray(obj.targets)) {
                obj.targets = obj.targets.filter((t) => !t || t.TargetUnit !== uniqueName);
            }
        }
        for (const out of this.mission.outcomes || []) {
            const uField = UNIT_LIST_OUTCOME_FIELDS[out.Type];
            if (uField && Array.isArray(out[uField])) {
                out[uField] = out[uField].filter((n) => n !== uniqueName);
            }
            if (out.Type === 'ModifyUnitGroupSavedOutcome' && out.groupLeader && out.groupLeader.Value === uniqueName) {
                out.groupLeader.Value = '';
            }
        }
        for (const g of this.mission.unitGroups || []) {
            if (g.leaderUniqueName === uniqueName) g.leaderUniqueName = '';
        }
        for (const ab of this.mission.airbases || []) {
            if (ab.Tower === uniqueName) ab.Tower = '';
        }
        for (const ms of this.mission.missiles || []) {
            if (ms.targetUnitName === uniqueName) ms.targetUnitName = '';
            if (ms.guidingUnit === uniqueName) ms.guidingUnit = '';
        }
    }
}

module.exports = {
    MissionBridge,
    ENTITY_CATEGORIES,
    DEFAULT_MISSIONS_DIR,
    unityEulerToQuaternion,
    quaternionToUnityEuler,
    multiplyQuaternions,
    rotateXZByYawDeg
};
