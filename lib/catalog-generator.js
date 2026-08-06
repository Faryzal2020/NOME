const fs = require('fs');
const path = require('path');

const DEFAULT_MISSIONS_DIR = 'c:\\Users\\fary2\\AppData\\LocalLow\\Shockfront\\NuclearOption\\Missions';

function generateCatalogData(missionsDir = DEFAULT_MISSIONS_DIR) {
    const aircraftTypes = new Set();
    const shipTypes = new Set();
    const vehicleTypes = new Set();
    const loadoutsByAircraft = {};

    function scanDir(dir) {
        if (!fs.existsSync(dir)) return;
        const files = fs.readdirSync(dir);
        for (const file of files) {
            const filePath = path.join(dir, file);
            try {
                const stat = fs.statSync(filePath);
                if (stat.isDirectory()) {
                    scanDir(filePath);
                } else if (file.endsWith('.json') && !file.startsWith('meta')) {
                    const content = fs.readFileSync(filePath, 'utf8');
                    const data = JSON.parse(content);

                    // Extract aircrafts & loadouts
                    if (Array.isArray(data.aircraft)) {
                        data.aircraft.forEach(ac => {
                            if (ac.type) {
                                aircraftTypes.add(ac.type);
                                if (!loadoutsByAircraft[ac.type]) loadoutsByAircraft[ac.type] = new Set();
                                
                                if (ac.savedLoadout) {
                                    const str = typeof ac.savedLoadout === 'object' ? JSON.stringify(ac.savedLoadout) : String(ac.savedLoadout);
                                    if (str) loadoutsByAircraft[ac.type].add(str);
                                }
                                if (ac.loadout) {
                                    const str = typeof ac.loadout === 'object' ? JSON.stringify(ac.loadout) : String(ac.loadout);
                                    if (str) loadoutsByAircraft[ac.type].add(str);
                                }
                            }
                        });
                    }

                    // Extract ships
                    if (Array.isArray(data.ships)) {
                        data.ships.forEach(sh => {
                            if (sh.type) shipTypes.add(sh.type);
                        });
                    }

                    // Extract vehicles
                    if (Array.isArray(data.vehicles)) {
                        data.vehicles.forEach(vh => {
                            if (vh.type) vehicleTypes.add(vh.type);
                        });
                    }
                }
            } catch (e) {
                // Ignore unparseable files
            }
        }
    }

    scanDir(missionsDir);

    const loadoutsFormatted = {};
    Object.keys(loadoutsByAircraft).forEach(ac => {
        loadoutsFormatted[ac] = Array.from(loadoutsByAircraft[ac]);
    });

    const catalog = {
        AIRCRAFTS: Array.from(aircraftTypes).sort(),
        SHIPS: Array.from(shipTypes).sort(),
        VEHICLES: Array.from(vehicleTypes).sort(),
        LOADOUTS: loadoutsFormatted
    };

    return catalog;
}

function writeCatalogFile(outputPath, catalog) {
    const jsContent = `/**
 * Auto-generated catalog data from existing Nuclear Option missions.
 * Generated at: ${new Date().toISOString()}
 */
window.MISSION_CATALOG = ${JSON.stringify(catalog, null, 2)};
if (typeof module !== 'undefined' && module.exports) {
    module.exports = window.MISSION_CATALOG;
}
`;
    fs.writeFileSync(outputPath, jsContent, 'utf8');
}

module.exports = { generateCatalogData, writeCatalogFile };
