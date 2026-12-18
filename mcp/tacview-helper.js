const fs = require('fs');
const zlib = require('zlib');

/**
 * Extract UTF-8 text from either a plain .acmi/.txt.acmi file or a .zip.acmi ZIP archive
 * using Node's built-in Buffer + zlib (zero external dependencies).
 */
function readAcmiText(filePath) {
    const buf = fs.readFileSync(filePath);
    if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
        // Parse ZIP End of Central Directory (EOCD) -> Central Directory entry -> Local File Header
        let eocdOffset = -1;
        const minSearch = Math.max(0, buf.length - 65557);
        for (let i = buf.length - 22; i >= minSearch; i--) {
            if (buf.readUInt32LE(i) === 0x06054b50) {
                eocdOffset = i;
                break;
            }
        }

        if (eocdOffset >= 0) {
            const cdSize = buf.readUInt32LE(eocdOffset + 12);
            const cdOffset = buf.readUInt32LE(eocdOffset + 16);
            if (cdOffset + cdSize <= buf.length && buf.readUInt32LE(cdOffset) === 0x02014b50) {
                const method = buf.readUInt16LE(cdOffset + 10);
                const compSize = buf.readUInt32LE(cdOffset + 20);
                const localHeaderOffset = buf.readUInt32LE(cdOffset + 42);
                const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
                const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
                const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
                const compData = buf.subarray(dataStart, dataStart + compSize);
                if (method === 0) return compData.toString('utf8');
                if (method === 8) return zlib.inflateRawSync(compData).toString('utf8');
                throw new Error(`Unsupported ZIP compression method ${method} in ${filePath}`);
            }
        }

        // Fallback: direct Local File Header read when sizes are non-streaming
        const method = buf.readUInt16LE(8);
        const compSize = buf.readUInt32LE(18);
        const nameLen = buf.readUInt16LE(26);
        const extraLen = buf.readUInt16LE(28);
        const dataStart = 30 + nameLen + extraLen;
        const compData = compSize > 0 ? buf.subarray(dataStart, dataStart + compSize) : buf.subarray(dataStart);
        if (method === 0) return compData.toString('utf8');
        if (method === 8) return zlib.inflateRawSync(compData).toString('utf8');
        throw new Error(`Unsupported ZIP compression method ${method} in ${filePath}`);
    }

    return buf.toString('utf8');
}

function classifyAcmiType(typeStr = '') {
    if (/\b(Weapon|Missile|Bomb|Projectile|Shell|Decoy|Flare|Chaff)\b/i.test(typeStr)) return 'Weapon';
    if (/\bBuilding\b/i.test(typeStr)) return 'Building';
    if (/\b(Ground|Vehicle|Tank|AntiAircraft|Infantry)\b/i.test(typeStr)) return 'Ground';
    if (/\b(Sea|Watercraft|Warship|Submarine)\b/i.test(typeStr)) return 'Sea';
    if (/\b(Air|FixedWing|Rotorcraft)\b/i.test(typeStr)) return 'Air';
    return 'Other';
}

/**
 * Parse a Tacview ACMI (.txt.acmi or .zip.acmi) recording and return a concise telemetry summary
 * for automated mission & AI behavior verification.
 */
function parseTacviewSummary(filePath) {
    if (!filePath || !fs.existsSync(filePath)) {
        throw new Error(`Tacview recording file not found: ${filePath}`);
    }

    const stat = fs.statSync(filePath);
    const rawText = readAcmiText(filePath);
    const lines = rawText.split(/\r?\n/);

    const header = {};
    const objects = new Map();
    const destroyedTimeline = [];
    let currentTime = 0;
    let maxTime = 0;
    let frameCount = 0;

    for (let idx = 0; idx < lines.length; idx++) {
        let line = lines[idx];
        if (!line) continue;
        // Handle multi-line escaped continuations gracefully
        while (line.endsWith('\\') && idx + 1 < lines.length) {
            idx++;
            line = line.slice(0, -1) + '\n' + lines[idx];
        }

        if (line.startsWith('FileType=') || line.startsWith('FileVersion=')) {
            const eq = line.indexOf('=');
            header[line.slice(0, eq)] = line.slice(eq + 1);
            continue;
        }

        if (line.startsWith('#')) {
            const t = parseFloat(line.slice(1));
            if (!Number.isNaN(t)) {
                currentTime = t;
                if (t > maxTime) maxTime = t;
                frameCount++;
            }
            continue;
        }

        if (line.startsWith('-')) {
            const id = line.slice(1).trim().toLowerCase();
            const obj = objects.get(id);
            if (obj) {
                obj.destroyed = true;
                obj.destroyedAt = currentTime;
                destroyedTimeline.push({
                    timeSeconds: Math.round(currentTime * 100) / 100,
                    id,
                    name: obj.name || null,
                    pilot: obj.pilot || null,
                    category: obj.category,
                    type: obj.type || null,
                    coalition: obj.coalition || null
                });
            }
            continue;
        }

        const commaIdx = line.indexOf(',');
        if (commaIdx <= 0) continue;
        const id = line.slice(0, commaIdx).trim().toLowerCase();
        const rest = line.slice(commaIdx + 1);

        if (id === '0') {
            // Global property or event
            const parts = rest.split(',');
            for (const p of parts) {
                const eq = p.indexOf('=');
                if (eq > 0) {
                    const k = p.slice(0, eq).trim();
                    const v = p.slice(eq + 1).trim();
                    if (k !== 'Event') header[k] = v;
                }
            }
            continue;
        }

        let obj = objects.get(id);
        if (!obj) {
            obj = {
                id,
                name: null,
                pilot: null,
                type: null,
                category: 'Other',
                coalition: null,
                color: null,
                firstSeen: currentTime,
                lastSeen: currentTime,
                samples: 0,
                minAltM: Infinity,
                maxAltM: -Infinity,
                destroyed: false,
                destroyedAt: null
            };
            objects.set(id, obj);
        }
        obj.lastSeen = currentTime;
        obj.samples++;

        const fields = rest.split(',');
        for (const f of fields) {
            const eq = f.indexOf('=');
            if (eq <= 0) continue;
            const k = f.slice(0, eq);
            const v = f.slice(eq + 1);
            if (k === 'T') {
                // T=Lon|Lat|Alt|... or T=Lon|Lat|Alt|U|V|Heading
                const coords = v.split('|');
                if (coords.length >= 3 && coords[2] !== '') {
                    const alt = parseFloat(coords[2]);
                    if (!Number.isNaN(alt)) {
                        if (alt < obj.minAltM) obj.minAltM = alt;
                        if (alt > obj.maxAltM) obj.maxAltM = alt;
                    }
                }
            } else if (k === 'Name') {
                obj.name = v;
            } else if (k === 'Pilot') {
                obj.pilot = v;
            } else if (k === 'Type') {
                obj.type = v;
                obj.category = classifyAcmiType(v);
            } else if (k === 'Coalition') {
                obj.coalition = v;
            } else if (k === 'Color') {
                obj.color = v;
            }
        }
    }

    const countsByCategory = { Air: 0, Ground: 0, Sea: 0, Weapon: 0, Building: 0, Other: 0 };
    const countsByCoalition = {};
    const notableUnits = [];

    for (const obj of objects.values()) {
        countsByCategory[obj.category] = (countsByCategory[obj.category] || 0) + 1;
        const coal = obj.coalition || obj.color || 'Unknown';
        countsByCoalition[coal] = (countsByCoalition[coal] || 0) + 1;

        if (['Air', 'Ground', 'Sea'].includes(obj.category)) {
            notableUnits.push({
                id: obj.id,
                name: obj.name,
                pilot: obj.pilot,
                category: obj.category,
                coalition: obj.coalition || obj.color || null,
                firstSeen: Math.round(obj.firstSeen * 100) / 100,
                lastSeen: Math.round(obj.lastSeen * 100) / 100,
                samples: obj.samples,
                minAltM: Number.isFinite(obj.minAltM) ? Math.round(obj.minAltM * 10) / 10 : null,
                maxAltM: Number.isFinite(obj.maxAltM) ? Math.round(obj.maxAltM * 10) / 10 : null,
                destroyed: obj.destroyed,
                destroyedAt: obj.destroyedAt !== null ? Math.round(obj.destroyedAt * 100) / 100 : null
            });
        }
    }

    return {
        filePath,
        fileSizeBytes: stat.size,
        header,
        durationSeconds: Math.round(maxTime * 100) / 100,
        frameCount,
        totalTrackedObjects: objects.size,
        countsByCategory,
        countsByCoalition,
        destroyedCount: destroyedTimeline.length,
        destroyedTimeline: destroyedTimeline.slice(0, 60),
        notableUnits: notableUnits.slice(0, 80)
    };
}

module.exports = {
    readAcmiText,
    parseTacviewSummary
};
