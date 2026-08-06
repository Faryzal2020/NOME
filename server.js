const express = require('express');
const fs = require('fs').promises;
const path = require('path');
const os = require('os');
const MissionDataManager = require('./lib/mission-data-manager');
const BackupManager = require('./lib/backup-manager');

const app = express();
const PORT = 3000;
const BACKUP_DIR = path.join(__dirname, 'backup');
const CONFIG_FILE = path.join(__dirname, 'config.json');

// Dynamic default directory based on current OS user home
const DEFAULT_MISSIONS_DIR = path.normalize(path.join(os.homedir(), 'AppData', 'LocalLow', 'Shockfront', 'NuclearOption', 'Missions'));

let MISSIONS_BASE_DIR = DEFAULT_MISSIONS_DIR;
let MISSION_FILE_PATH = '';

// Middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.static('public'));
app.use(express.static(path.join(__dirname, 'dist')));
app.use('/objects', express.static(path.join(__dirname, 'objects')));
app.use(express.static(__dirname));

/**
 * Auto-detect a default mission .json file if MISSION_FILE_PATH is unset or invalid
 */
async function autoDetectDefaultMission() {
    try {
        let exists = false;
        if (MISSION_FILE_PATH) {
            try {
                await fs.access(MISSION_FILE_PATH);
                exists = true;
            } catch (e) {
                exists = false;
            }
        }
        if (!exists) {
            const entries = await fs.readdir(MISSIONS_BASE_DIR, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.isDirectory()) {
                    const subDir = path.join(MISSIONS_BASE_DIR, entry.name);
                    try {
                        const subFiles = await fs.readdir(subDir);
                        const subJson = subFiles.find(f => f.toLowerCase().endsWith('.json') && f.toLowerCase() !== 'meta.json' && !f.toLowerCase().includes('backup'));
                        if (subJson) {
                            MISSION_FILE_PATH = path.join(subDir, subJson);
                            console.log(`[AutoDetect] Automatically selected default mission file: ${MISSION_FILE_PATH}`);
                            break;
                        }
                    } catch (e) {}
                }
            }
        }
    } catch (err) {
        console.warn('[AutoDetect] Could not auto-detect default mission file in base directory:', err.message);
    }
}

/**
 * Load configuration from config.json
 */
async function loadConfig() {
    try {
        const data = await fs.readFile(CONFIG_FILE, 'utf8');
        const config = JSON.parse(data);
        if (config.missionsBaseDir) {
            MISSIONS_BASE_DIR = path.normalize(config.missionsBaseDir);
            console.log(`[Config] Loaded missions base directory: ${MISSIONS_BASE_DIR}`);
        }
        if (config.lastMissionPath) {
            MISSION_FILE_PATH = path.normalize(config.lastMissionPath);
            console.log(`[Config] Loaded last mission path: ${MISSION_FILE_PATH}`);
        }
    } catch (err) {
        console.warn('[Config] Could not load config.json, using default mission base directory');
    }

    await autoDetectDefaultMission();
}

/**
 * Save configuration to config.json
 */
async function saveConfig() {
    try {
        const config = {
            missionsBaseDir: MISSIONS_BASE_DIR,
            lastMissionPath: MISSION_FILE_PATH
        };
        await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 4));
        console.log('[Config] Saved configuration to config.json');
    } catch (err) {
        console.error('[Config] Failed to save config.json:', err);
    }
}

// Global state
let currentMission = null;
let dataManager = null;
const backupManager = new BackupManager(BACKUP_DIR);

// ==================== Mission Management ====================

/**
 * GET /api/mission/info - Get mission metadata
 */
app.get('/api/mission/info', async (req, res) => {
    try {
        if (!currentMission) {
            return res.status(404).json({ error: 'No mission loaded' });
        }

        const stats = dataManager.getStats();
        res.json({
            path: MISSION_FILE_PATH,
            stats,
            loaded: true
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * GET /api/mission/path & /api/mission-path - Get current mission file path
 */
const getMissionPathHandler = (req, res) => {
    res.json({ success: true, path: MISSION_FILE_PATH });
};

app.get('/api/mission/path', getMissionPathHandler);
app.get('/api/mission-path', getMissionPathHandler);

/**
 * POST /api/mission/path & /api/mission-path - Set mission file path (supports file or folder path)
 */
const postMissionPathHandler = async (req, res) => {
    try {
        let { path: newPath } = req.body;
        if (!newPath) {
            return res.status(400).json({ error: 'Path is required', message: 'Path is required' });
        }

        newPath = path.normalize(newPath.trim());

        const stat = await fs.stat(newPath);
        if (stat.isDirectory()) {
            // Check if directory contains a mission .json file
            const files = await fs.readdir(newPath);
            const jsonFiles = files.filter(f => f.toLowerCase().endsWith('.json') && f.toLowerCase() !== 'meta.json');

            if (jsonFiles.length > 0) {
                const folderName = path.basename(newPath);
                let targetFile = jsonFiles.find(f => f.toLowerCase().includes(folderName.toLowerCase())) || jsonFiles[0];
                newPath = path.join(newPath, targetFile);
            } else {
                // Check subdirectories
                const entries = await fs.readdir(newPath, { withFileTypes: true });
                let foundFile = null;
                for (const entry of entries) {
                    if (entry.isDirectory()) {
                        const subDir = path.join(newPath, entry.name);
                        const subFiles = await fs.readdir(subDir);
                        const subJson = subFiles.find(f => f.toLowerCase().endsWith('.json') && f.toLowerCase() !== 'meta.json');
                        if (subJson) {
                            foundFile = path.join(subDir, subJson);
                            break;
                        }
                    }
                }
                if (foundFile) {
                    newPath = foundFile;
                } else {
                    return res.status(404).json({ success: false, error: 'No valid mission .json file found in folder', message: 'No valid mission .json file found in folder' });
                }
            }
        }

        // Validate final file exists
        await fs.access(newPath);

        MISSION_FILE_PATH = path.normalize(newPath);
        await saveConfig(); // Persist the new path
        res.json({ success: true, path: MISSION_FILE_PATH, message: 'Mission file path updated successfully' });
    } catch (err) {
        console.error('Error updating mission path:', err);
        res.status(404).json({ success: false, error: 'File or directory not found at specified path', message: 'File or directory not found at specified path' });
    }
};

app.post('/api/mission/path', postMissionPathHandler);
app.post('/api/mission-path', postMissionPathHandler);

/**
 * GET /api/missions/base-path - Get current missions base directory
 */
app.get('/api/missions/base-path', (req, res) => {
    res.json({ success: true, basePath: MISSIONS_BASE_DIR });
});

/**
 * POST /api/missions/base-path - Set missions base directory
 */
app.post('/api/missions/base-path', async (req, res) => {
    try {
        let { path: newBasePath } = req.body;
        if (!newBasePath) {
            return res.status(400).json({ success: false, error: 'Base path is required', message: 'Base path is required' });
        }
        newBasePath = path.normalize(newBasePath.trim());
        const stat = await fs.stat(newBasePath);
        if (!stat.isDirectory()) {
            return res.status(400).json({ success: false, error: 'Specified path is not a directory', message: 'Specified path is not a directory' });
        }

        MISSIONS_BASE_DIR = newBasePath;

        // Auto-detect a mission in the new base directory if current mission is not in it
        let currentValidInNewBase = false;
        if (MISSION_FILE_PATH && MISSION_FILE_PATH.toLowerCase().startsWith(MISSIONS_BASE_DIR.toLowerCase())) {
            try {
                await fs.access(MISSION_FILE_PATH);
                currentValidInNewBase = true;
            } catch (e) {}
        }

        if (!currentValidInNewBase) {
            MISSION_FILE_PATH = '';
            await autoDetectDefaultMission();
        }

        await saveConfig();
        res.json({ success: true, basePath: MISSIONS_BASE_DIR, currentPath: MISSION_FILE_PATH, message: 'Missions base directory updated successfully' });
    } catch (err) {
        console.error('Error updating missions base directory:', err);
        res.status(500).json({ success: false, error: err.message || 'Failed to update missions base directory', message: err.message || 'Failed to update missions base directory' });
    }
});

/**
 * GET /api/missions/list - List all available missions
 */
app.get('/api/missions/list', async (req, res) => {
    try {
        const missions = [];

        // Read all subdirectories in the Missions folder
        const entries = await fs.readdir(MISSIONS_BASE_DIR, { withFileTypes: true });

        for (const entry of entries) {
            if (entry.isDirectory()) {
                const missionDir = path.join(MISSIONS_BASE_DIR, entry.name);

                // Look for a .json file in this directory
                try {
                    const files = await fs.readdir(missionDir);
                    if (files.length > 0) {
                        // Filter for .json files, excluding meta.json
                        const jsonFiles = files.filter(f =>
                            f.toLowerCase().endsWith('.json') &&
                            f.toLowerCase() !== 'meta.json' &&
                            !f.toLowerCase().includes('backup')
                        );

                        // Primary choice: A file matching the directory name
                        let targetFile = jsonFiles.find(f =>
                            f.toLowerCase().includes(entry.name.toLowerCase())
                        );

                        // Secondary choice: The first mission-like JSON file
                        if (!targetFile) {
                            targetFile = jsonFiles[0];
                        }

                        if (targetFile) {
                            missions.push({
                                name: entry.name,
                                path: path.join(missionDir, targetFile),
                                fileName: targetFile
                            });
                        }
                    }
                } catch (dirErr) {
                    // Skip directories we can't read
                    console.warn(`Could not read mission directory: ${missionDir}`);
                }
            }
        }

        // Sort missions alphabetically
        missions.sort((a, b) => a.name.localeCompare(b.name));

        res.json({
            missions,
            basePath: MISSIONS_BASE_DIR,
            currentPath: MISSION_FILE_PATH
        });
    } catch (err) {
        console.error('Failed to list missions:', err);
        res.status(500).json({ error: 'Failed to list missions', details: err.message });
    }
});

/**
 * GET /api/mission/load - Load mission file
 */
app.get('/api/mission/load', async (req, res) => {
    try {
        const data = await fs.readFile(MISSION_FILE_PATH, 'utf8');
        currentMission = JSON.parse(data);
        dataManager = new MissionDataManager(currentMission);

        const stats = dataManager.getStats();
        res.json({
            success: true,
            mission: currentMission,
            stats,
            path: MISSION_FILE_PATH
        });
    } catch (err) {
        console.error('Failed to load mission:', err);
        res.status(500).json({ error: 'Failed to load mission file', details: err.message });
    }
});

/**
 * POST /api/mission/save - Save mission file
 */
app.post('/api/mission/save', async (req, res) => {
    try {
        const { mission, description } = req.body;

        // Create backup first
        const backup = await backupManager.createBackup(MISSION_FILE_PATH, description || 'Manual save');

        if (!backup.success) {
            return res.status(500).json({ error: 'Backup failed', details: backup.error });
        }

        // Save mission file
        await fs.writeFile(MISSION_FILE_PATH, JSON.stringify(mission, null, 4));

        // Update local state
        currentMission = mission;
        dataManager = new MissionDataManager(currentMission);

        res.json({
            success: true,
            backup: backup.backupPath
        });
    } catch (err) {
        console.error('Save failed:', err);
        res.status(500).json({ error: 'Failed to save mission', details: err.message });
    }
});

/**
 * GET /api/mission/backups - List all backups
 */
app.get('/api/mission/backups', async (req, res) => {
    try {
        const basename = path.basename(MISSION_FILE_PATH, path.extname(MISSION_FILE_PATH));
        const backups = await backupManager.listBackups(basename);
        res.json({ backups });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/mission/restore/:filename - Restore from backup
 */
app.post('/api/mission/restore/:filename', async (req, res) => {
    try {
        const backupPath = path.join(BACKUP_DIR, req.params.filename);
        const result = await backupManager.restore(backupPath, MISSION_FILE_PATH);

        if (result.success) {
            // Reload mission after restore
            const data = await fs.readFile(MISSION_FILE_PATH, 'utf8');
            currentMission = JSON.parse(data);
            dataManager = new MissionDataManager(currentMission);

            res.json({ success: true, mission: currentMission });
        } else {
            res.status(500).json({ error: result.error });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * GET /api/validate - Validate mission logic
 */
app.get('/api/validate', async (req, res) => {
    try {
        if (!dataManager) {
            return res.status(404).json({ error: 'Mission not loaded' });
        }
        const errors = dataManager.validate();
        res.json({ errors });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/fix-duplicates - Fix duplicate UniqueNames
 */
app.post('/api/fix-duplicates', async (req, res) => {
    try {
        if (!currentMission) {
            return res.status(404).json({ error: 'No mission loaded' });
        }

        // Functions from fix-duplicate-uniquenames.js
        function parseUniqueName(uniqueName) {
            const match = uniqueName.match(/^(g-[^_]+)_(.+)$/);
            if (!match) return { groupName: '', objectName: uniqueName, hasPattern: false };
            return { groupName: match[1], objectName: match[2], hasPattern: true };
        }
        function extractNumber(name) {
            const match = name.match(/_(\d+)$/);
            return match ? parseInt(match[1], 10) : null;
        }
        function incrementName(name) {
            const currentNum = extractNumber(name);
            if (currentNum === null) return name + '_1';
            return name.replace(/_\d+$/, `_${currentNum + 1}`);
        }
        function buildUniqueName(groupName, objectName) {
            if (!groupName) return objectName;
            return `${groupName}_${objectName}`;
        }
        function isNameTaken(name, existingNames) {
            return existingNames.has(name);
        }
        function generateUniqueName(baseName, groupName, existingNames) {
            let candidate = baseName;
            let fullName = buildUniqueName(groupName, candidate);
            while (isNameTaken(fullName, existingNames)) {
                candidate = incrementName(candidate);
                fullName = buildUniqueName(groupName, candidate);
            }
            return fullName;
        }

        const categories = ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery'];
        const existingNames = new Set();
        const nameIndices = new Map();

        // Track all existing names
        categories.forEach(cat => {
            if (currentMission[cat]) {
                currentMission[cat].forEach((obj, index) => {
                    const name = obj.UniqueName;
                    if (!nameIndices.has(name)) {
                        nameIndices.set(name, []);
                    }
                    nameIndices.get(name).push({ category: cat, index });
                    existingNames.add(name);
                });
            }
        });

        // Find duplicates
        const duplicates = [];
        nameIndices.forEach((instances, name) => {
            if (instances.length > 1) {
                duplicates.push({ name, instances });
            }
        });

        if (duplicates.length === 0) {
            return res.json({ success: true, fixedCount: 0 });
        }

        let totalFixed = 0;

        duplicates.forEach(dup => {
            const parsed = parseUniqueName(dup.name);
            const [firstInstance, ...duplicateInstances] = dup.instances;

            duplicateInstances.forEach(instance => {
                const { category, index } = instance;

                const newName = generateUniqueName(
                    parsed.objectName,
                    parsed.groupName,
                    existingNames
                );

                currentMission[category][index].UniqueName = newName;
                existingNames.add(newName);
                totalFixed++;
            });
        });

        // Create backup
        const backup = await backupManager.createBackup(MISSION_FILE_PATH, 'Auto-fixed duplicate names');

        // Save mission file
        await fs.writeFile(MISSION_FILE_PATH, JSON.stringify(currentMission, null, 4));

        // Rebuild indexes
        dataManager = new MissionDataManager(currentMission);

        res.json({
            success: true,
            fixedCount: totalFixed,
            backup: backup.success ? backup.backupPath : null
        });

    } catch (err) {
        console.error('Failed to fix duplicates:', err);
        res.status(500).json({ error: 'Failed to fix duplicates', details: err.message });
    }
});

// ==================== Entity Operations ====================

/**
 * GET /api/entities - Get all entities with optional filters
 */
app.get('/api/entities', (req, res) => {
    try {
        if (!dataManager) {
            return res.status(404).json({ error: 'No mission loaded' });
        }

        const filters = {
            category: req.query.category,
            faction: req.query.faction,
            type: req.query.type,
            pattern: req.query.pattern
        };

        const entities = dataManager.query(filters);
        res.json({
            entities,
            total: entities.length,
            filters
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * GET /api/entities/search - Search entities
 */
app.get('/api/entities/search', (req, res) => {
    try {
        if (!dataManager) {
            return res.status(404).json({ error: 'No mission loaded' });
        }

        const { q } = req.query;
        if (!q) {
            return res.status(400).json({ error: 'Query parameter "q" required' });
        }

        const entities = dataManager.query({ pattern: q });
        res.json({ results: entities, total: entities.length });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== Objective/Outcome Operations ====================

/**
 * GET /api/objectives - Get all objectives
 */
app.get('/api/objectives', (req, res) => {
    try {
        if (!currentMission || !currentMission.objectives) {
            return res.status(404).json({ error: 'No mission loaded' });
        }

        res.json({ objectives: currentMission.objectives.Objectives || [] });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * GET /api/outcomes - Get all outcomes
 */
app.get('/api/outcomes', (req, res) => {
    try {
        if (!currentMission || !currentMission.objectives) {
            return res.status(404).json({ error: 'No mission loaded' });
        }

        res.json({ outcomes: currentMission.objectives.Outcomes || [] });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

/**
 * GET /api/relationships - Get objective-outcome relationships
 */
app.get('/api/relationships', (req, res) => {
    try {
        if (!currentMission || !currentMission.objectives) {
            return res.status(404).json({ error: 'No mission loaded' });
        }

        const objectives = currentMission.objectives.Objectives || [];
        const outcomes = currentMission.objectives.Outcomes || [];
        const orphanedOutcomes = dataManager.getOrphanedOutcomes();

        res.json({
            objectives,
            outcomes,
            orphanedOutcomes
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== Bulk Operations ====================

/**
 * POST /api/bulk/assign - Bulk assign entities to objective/outcome
 */
app.post('/api/bulk/assign', async (req, res) => {
    try {
        const { entities, targetId, targetType, completeOrder } = req.body;

        if (!entities || !Array.isArray(entities)) {
            return res.status(400).json({ error: 'entities array required' });
        }

        if (!targetId || !targetType) {
            return res.status(400).json({ error: 'targetId and targetType required' });
        }

        let target;
        if (targetType === 'objective') {
            target = currentMission.objectives.Objectives.find(o => o.UniqueName === targetId);
        } else if (targetType === 'outcome') {
            target = currentMission.objectives.Outcomes.find(o => o.UniqueName === targetId);
        }

        if (!target) {
            return res.status(404).json({ error: `${targetType} not found: ${targetId}` });
        }

        // Add entities to Data array
        if (!target.Data) {
            target.Data = [];
        }

        let added = 0;
        entities.forEach(entityName => {
            // Check if already exists
            const exists = target.Data.some(d => d.StringValue === entityName);
            if (!exists) {
                target.Data.push({ StringValue: entityName });
                added++;
            }
        });

        // Set CompleteOrder for objectives if provided
        if (targetType === 'objective' && typeof completeOrder !== 'undefined') {
            target.CompleteOrder = completeOrder;
        }

        // Rebuild indexes
        dataManager = new MissionDataManager(currentMission);

        res.json({
            success: true,
            modified: {
                targetId,
                targetType,
                entitiesAdded: added,
                totalTargets: target.Data.length
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ==================== Legacy Endpoints (for scenery viewer) ====================

/**
 * GET /api/mission-file - Legacy endpoint for scenery viewer
 */
app.get('/api/mission-file', async (req, res) => {
    try {
        const data = await fs.readFile(MISSION_FILE_PATH, 'utf8');
        const mission = JSON.parse(data);
        mission.path = MISSION_FILE_PATH;
        res.json(mission);
    } catch (err) {
        res.status(500).json({ error: 'Failed to read mission file' });
    }
});

/**
 * POST /save - Legacy save endpoint for scenery viewer
 */
app.post('/save', async (req, res) => {
    try {
        const body = JSON.stringify(req.body, null, 4);

        // Create backup
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        await backupManager.createBackup(MISSION_FILE_PATH, 'Scenery viewer save');

        // Save file
        await fs.writeFile(MISSION_FILE_PATH, body);

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ==================== Aircraft Preset Loadout Operations ====================

const LOADOUT_DIR = path.join(__dirname, 'loadout');

/**
 * GET /api/loadout/:aircraftType - Get saved preset loadouts for an aircraft type
 */
app.get('/api/loadout/:aircraftType', async (req, res) => {
    try {
        const { aircraftType } = req.params;
        const safeType = aircraftType.replace(/[^a-zA-Z0-9_\-]/g, '');
        if (!safeType) {
            return res.status(400).json({ error: 'Invalid aircraft type' });
        }

        await fs.mkdir(LOADOUT_DIR, { recursive: true });

        const filePath = path.join(LOADOUT_DIR, `${safeType}.json`);
        try {
            const data = await fs.readFile(filePath, 'utf8');
            const loadouts = JSON.parse(data);
            return res.json({ success: true, loadouts: Array.isArray(loadouts) ? loadouts : [] });
        } catch (e) {
            return res.json({ success: true, loadouts: [] });
        }
    } catch (err) {
        console.error('[Loadout] GET error:', err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/loadout/:aircraftType - Save a new preset loadout for an aircraft type
 */
app.post('/api/loadout/:aircraftType', async (req, res) => {
    try {
        const { aircraftType } = req.params;
        const { LoadoutName, Selected } = req.body;

        const safeType = aircraftType.replace(/[^a-zA-Z0-9_\-]/g, '');
        if (!safeType) {
            return res.status(400).json({ error: 'Invalid aircraft type' });
        }
        if (!LoadoutName || typeof LoadoutName !== 'string' || !LoadoutName.trim()) {
            return res.status(400).json({ error: 'LoadoutName is required' });
        }
        if (!Selected || !Array.isArray(Selected)) {
            return res.status(400).json({ error: 'Selected array is required' });
        }

        await fs.mkdir(LOADOUT_DIR, { recursive: true });

        const filePath = path.join(LOADOUT_DIR, `${safeType}.json`);
        let loadouts = [];
        try {
            const data = await fs.readFile(filePath, 'utf8');
            loadouts = JSON.parse(data);
            if (!Array.isArray(loadouts)) loadouts = [];
        } catch (e) {
            loadouts = [];
        }

        const trimmedName = LoadoutName.trim();

        // Duplicate check
        const isDuplicate = loadouts.some(item => item.LoadoutName && item.LoadoutName.toLowerCase() === trimmedName.toLowerCase());
        if (isDuplicate) {
            return res.status(400).json({ error: `A loadout named "${trimmedName}" already exists for ${safeType}.` });
        }

        const newLoadout = {
            LoadoutName: trimmedName,
            Selected: Selected
        };

        loadouts.push(newLoadout);

        await fs.writeFile(filePath, JSON.stringify(loadouts, null, 4), 'utf8');
        res.json({ success: true, loadout: newLoadout, loadouts });
    } catch (err) {
        console.error('[Loadout] POST error:', err);
        res.status(500).json({ error: err.message });
    }
});

// ==================== Prefab Operations ====================

/**
 * GET /api/prefab/list - List all saved prefabs
 */
app.get('/api/prefab/list', async (req, res) => {
    try {
        const prefabDir = path.join(__dirname, 'prefab');
        
        // Ensure directory exists
        try {
            await fs.access(prefabDir);
        } catch {
            await fs.mkdir(prefabDir, { recursive: true });
            return res.json({ prefabs: [] });
        }

        const files = await fs.readdir(prefabDir);
        const prefabs = [];

        for (const file of files) {
            if (file.endsWith('.json')) {
                const filePath = path.join(prefabDir, file);
                try {
                    const fileData = await fs.readFile(filePath, 'utf8');
                    const parsed = JSON.parse(fileData);
                    prefabs.push(parsed);
                } catch (e) {
                    console.error(`[Prefab] Failed to parse ${file}`);
                }
            }
        }

        res.json({ prefabs });
    } catch (err) {
        console.error('[Prefab] List error:', err);
        res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/prefab/save - Save selected objects as a prefab file
 */
app.post('/api/prefab/save', async (req, res) => {
    try {
        const { name, objects } = req.body;

        if (!name || !objects || !Array.isArray(objects)) {
            return res.status(400).json({ error: 'Prefab name and objects array are required' });
        }

        // Sanitize filename
        const safeName = name.replace(/[^a-zA-Z0-9_\-]/g, '_');
        if (!safeName) {
            return res.status(400).json({ error: 'Invalid prefab name' });
        }

        const prefabDir = path.join(__dirname, 'prefab');
        await fs.mkdir(prefabDir, { recursive: true });

        const fileName = `${safeName}.json`;
        const filePath = path.join(prefabDir, fileName);

        const prefabData = {
            name: safeName,
            createdAt: new Date().toISOString(),
            count: objects.length,
            objects: objects
        };

        await fs.writeFile(filePath, JSON.stringify(prefabData, null, 4), 'utf8');

        console.log(`[Prefab] Saved ${objects.length} objects to ${filePath}`);
        res.json({
            success: true,
            fileName: fileName,
            path: filePath,
            count: objects.length
        });
    } catch (err) {
        console.error('[Prefab] Save error:', err);
        res.status(500).json({ error: err.message });
    }
});

// ==================== Object Types Operations ====================

/**
 * GET /api/object-types - Aggregate and return all object type definitions from objects/ folder
 */
app.get('/api/object-types', async (req, res) => {
    try {
        const objectsDir = path.join(__dirname, 'objects');
        let aggregatedTypes = {};

        try {
            await fs.access(objectsDir);
            const files = await fs.readdir(objectsDir);

            for (const file of files) {
                if (file.endsWith('.json')) {
                    const filePath = path.join(objectsDir, file);
                    try {
                        const fileData = await fs.readFile(filePath, 'utf8');
                        const parsed = JSON.parse(fileData);
                        Object.assign(aggregatedTypes, parsed);
                    } catch (err) {
                        console.error(`[ObjectTypes] Error parsing ${file}:`, err);
                    }
                }
            }
        } catch (dirErr) {
            console.warn('[ObjectTypes] objects directory not accessible:', dirErr.message);
        }

        res.json(aggregatedTypes);
    } catch (err) {
        console.error('[ObjectTypes] Failed to aggregate object types:', err);
        res.status(500).json({ error: err.message });
    }
});

// ==================== Static Files ====================

// Serve single page application (built by Vite or dev)
app.get('/', (req, res) => {
    const distIndex = path.join(__dirname, 'dist', 'index.html');
    fs.stat(distIndex).then(() => {
        res.sendFile(distIndex);
    }).catch(() => {
        res.sendFile(path.join(__dirname, 'index.html'));
    });
});

app.get('/editor', (req, res) => {
    res.redirect('/');
});

app.get('/viewer', (req, res) => {
    res.redirect('/');
});


// ==================== Start Server ====================

app.listen(PORT, async () => {
    await loadConfig(); // Load persistent config before starting
    console.log('═══════════════════════════════════════════════════════');
    console.log('  Nuclear Option - Mission Editor Server');
    console.log('═══════════════════════════════════════════════════════');
    console.log('');
    console.log(`  🌐 Server running at: http://localhost:${PORT}`);
    console.log('');
    console.log(`  📝 Mission Editor: http://localhost:${PORT}/editor`);
    console.log(`  🎨 Scenery Viewer: http://localhost:${PORT}/`);
    console.log('');
    console.log(`  📂 Mission file: ${MISSION_FILE_PATH}`);
    console.log(`  💾 Backup directory: ${BACKUP_DIR}`);
    console.log('');
    console.log('  Press Ctrl+C to stop the server');
    console.log('');
    console.log('═══════════════════════════════════════════════════════');
});
