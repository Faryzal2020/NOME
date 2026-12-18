const fs = require('fs');
const path = require('path');

const DEFAULT_SCHEMAS_DIR = path.resolve(__dirname, '..', 'schemas');

const CATEGORY_TO_SCHEMA_TYPE = {
    aircraft: 'SavedAircraft',
    vehicles: 'SavedVehicle',
    ships: 'SavedShip',
    buildings: 'SavedBuilding',
    scenery: 'SavedScenery',
    containers: 'SavedContainer',
    missiles: 'SavedMissile',
    pilots: 'SavedPilot'
};

class SchemaRegistry {
    constructor(schemasDir = DEFAULT_SCHEMAS_DIR) {
        this.schemasDir = schemasDir;
        this.metadata = null;
        this.missionSchema = null;
        this.objectivesSchema = null;
        this.outcomesSchema = null;
        this.encyclopedia = null;
        this.mapsCatalog = null;
        this.loaded = false;
    }

    load() {
        if (this.loaded) return this;
        const readJson = (name) => {
            const fullPath = path.join(this.schemasDir, name);
            if (!fs.existsSync(fullPath)) {
                throw new Error(
                    `Schema file missing: ${fullPath}. Run "powershell -ExecutionPolicy Bypass -File .\\tools\\extract-game-schema.ps1" to regenerate schemas.`
                );
            }
            return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        };

        this.metadata = readJson('metadata.json');
        this.missionSchema = readJson('mission-schema.json');
        this.objectivesSchema = readJson('objectives-schema.json');
        this.outcomesSchema = readJson('outcomes-schema.json');
        const encPath = path.join(this.schemasDir, 'encyclopedia.json');
        if (fs.existsSync(encPath)) {
            this.encyclopedia = JSON.parse(fs.readFileSync(encPath, 'utf8'));
        }
        const mapsPath = path.join(this.schemasDir, 'maps.json');
        if (fs.existsSync(mapsPath)) {
            try {
                this.mapsCatalog = JSON.parse(fs.readFileSync(mapsPath, 'utf8'));
            } catch {
                this.mapsCatalog = null;
            }
        }
        this.loaded = true;
        return this;
    }

    reloadEncyclopedia() {
        const encPath = path.join(this.schemasDir, 'encyclopedia.json');
        if (fs.existsSync(encPath)) {
            this.encyclopedia = JSON.parse(fs.readFileSync(encPath, 'utf8'));
        }
        return this.encyclopedia;
    }

    reloadMapsCatalog() {
        const mapsPath = path.join(this.schemasDir, 'maps.json');
        if (fs.existsSync(mapsPath)) {
            this.mapsCatalog = JSON.parse(fs.readFileSync(mapsPath, 'utf8'));
        } else {
            this.mapsCatalog = null;
        }
        return this.mapsCatalog;
    }

    /**
     * Return built-in map airbases from schemas/maps.json for a given MapKey.Path (or alternative key).
     * Returns null if maps.json has no entry for that map.
     */
    getMapAirbases(mapKeyPath) {
        this.load();
        if (!this.mapsCatalog || !mapKeyPath) return null;
        const maps = this.mapsCatalog.maps;
        if (!maps || typeof maps !== 'object') return null;
        if (maps[mapKeyPath] && Array.isArray(maps[mapKeyPath].airbases)) {
            return maps[mapKeyPath].airbases;
        }
        const lower = String(mapKeyPath).toLowerCase();
        for (const [key, entry] of Object.entries(maps)) {
            if (!entry || !Array.isArray(entry.airbases)) continue;
            if (key.toLowerCase() === lower) return entry.airbases;
            if (entry.mapName && entry.mapName.toLowerCase() === lower) return entry.airbases;
            if (Array.isArray(entry.alternativeKeys) && entry.alternativeKeys.some((k) => String(k).toLowerCase() === lower)) {
                return entry.airbases;
            }
        }
        return null;
    }

    inferEntityCategory(typeJsonKey) {
        this.load();
        if (!typeJsonKey || !this.encyclopedia) return null;
        const map = {
            aircraft: 'aircraft',
            vehicles: 'vehicles',
            ships: 'ships',
            buildings: 'buildings',
            scenery: 'scenery',
            missiles: 'missiles'
        };
        for (const [encCat, missionCat] of Object.entries(map)) {
            const list = this.encyclopedia[encCat];
            if (Array.isArray(list) && list.some((i) => i.jsonKey === typeJsonKey)) {
                return missionCat;
            }
        }
        if (Array.isArray(this.encyclopedia.otherUnits)) {
            const hit = this.encyclopedia.otherUnits.find((i) => i.jsonKey === typeJsonKey);
            if (hit) {
                if (/container/i.test(hit.jsonKey) || /container/i.test(hit.unitName || '')) return 'containers';
                if (/pilot/i.test(hit.jsonKey) || /pilot/i.test(hit.unitName || '')) return 'pilots';
            }
        }
        return null;
    }

    searchEncyclopedia({ category, query, limit = 30 } = {}) {
        this.load();
        if (!this.encyclopedia) {
            throw new Error(
                `Encyclopedia catalog not found at ${path.join(this.schemasDir, 'encyclopedia.json')}. ` +
                `Run "node tools/test-phase3-bridge.js" to export it from Nuclear Option.`
            );
        }
        const categories = ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'missiles', 'otherUnits', 'weaponMounts'];
        if (category === 'factions') {
            return {
                exportedAt: this.encyclopedia.exportedAt,
                category: 'factions',
                total: (this.encyclopedia.factions || []).length,
                items: this.encyclopedia.factions || []
            };
        }

        const targetCats = category ? [category] : categories;
        const regex = query ? new RegExp(query, 'i') : null;
        const matches = [];

        for (const cat of targetCats) {
            const list = this.encyclopedia[cat];
            if (!Array.isArray(list)) continue;
            for (const item of list) {
                if (regex) {
                    const hay = `${item.jsonKey || ''} ${item.unitName || item.mountName || ''} ${item.code || ''} ${item.description || ''}`;
                    if (!regex.test(hay)) continue;
                }
                matches.push({ category: cat, ...item });
            }
        }

        return {
            exportedAt: this.encyclopedia.exportedAt,
            total: matches.length,
            returned: Math.min(matches.length, limit),
            items: matches.slice(0, limit)
        };
    }

    getMetadata() {
        this.load();
        return this.metadata;
    }

    listObjectiveTypes() {
        this.load();
        return Object.entries(this.objectivesSchema.objectives).map(([key, def]) => ({
            type: key,
            discriminator: def.discriminator,
            enumValue: def.enumValue,
            className: def.className,
            fieldNames: def.fields.map((f) => f.name)
        }));
    }

    getObjectiveSchema(typeName) {
        this.load();
        const def = this.objectivesSchema.objectives[typeName];
        if (!def) return null;
        return {
            discriminatorField: this.objectivesSchema.discriminatorField,
            ...def,
            referencedEnums: this._collectReferencedEnums(def.fields, this.objectivesSchema.referencedEnums),
            referencedTypes: this._collectReferencedTypes(def.fields, this.objectivesSchema.referencedTypes)
        };
    }

    listOutcomeTypes() {
        this.load();
        return Object.entries(this.outcomesSchema.outcomes).map(([key, def]) => ({
            type: key,
            discriminator: def.discriminator,
            enumValue: def.enumValue,
            inOutcomeTypeEnum: def.inOutcomeTypeEnum,
            className: def.className,
            fieldNames: def.fields.map((f) => f.name)
        }));
    }

    getOutcomeSchema(typeName) {
        this.load();
        const def = this.outcomesSchema.outcomes[typeName];
        if (!def) return null;
        return {
            discriminatorField: this.outcomesSchema.discriminatorField,
            ...def,
            referencedEnums: this._collectReferencedEnums(def.fields, this.outcomesSchema.referencedEnums),
            referencedTypes: this._collectReferencedTypes(def.fields, this.outcomesSchema.referencedTypes)
        };
    }

    getMissionTypeSchema(typeName) {
        this.load();
        if (typeName === 'Mission') {
            return {
                name: 'Mission',
                fullName: this.missionSchema.rootType,
                jsonVersion: this.missionSchema.jsonVersion,
                fields: this.missionSchema.rootFields,
                referencedEnums: this._collectReferencedEnums(this.missionSchema.rootFields, this.missionSchema.referencedEnums)
            };
        }
        const entry = Object.values(this.missionSchema.referencedTypes).find(
            (t) => t.name === typeName || t.fullName === typeName
        );
        if (!entry) return null;

        const enriched = this._enrichPolymorphicMissionType(entry);
        const referencedEnums = this._collectReferencedEnums(entry.fields || [], this.missionSchema.referencedEnums);
        const rawReferencedTypes = this._collectReferencedTypes(entry.fields || [], this.missionSchema.referencedTypes);
        const referencedTypes = {};
        for (const [k, v] of Object.entries(rawReferencedTypes)) {
            referencedTypes[k] = this._enrichPolymorphicMissionType(v);
        }

        return {
            ...enriched,
            referencedEnums: Object.keys(referencedEnums).length ? referencedEnums : undefined,
            referencedTypes: Object.keys(referencedTypes).length ? referencedTypes : undefined
        };
    }

    _enrichPolymorphicMissionType(typeEntry) {
        if (!typeEntry) return typeEntry;
        const subtypes = Object.values(this.missionSchema.referencedTypes).filter(
            (t) => t.baseType === typeEntry.fullName
        );
        if (typeEntry.fullName === 'NuclearOption.SavedMission.SavedMount') {
            const mountDiscriminatorMap = {
                SavedEmptyMount: {
                    discriminator: 'Empty',
                    enumValue: 0,
                    v6JsonFormat: { Type: 'Empty' },
                    legacyAcceptedFormats: [{ Key: '' }]
                },
                SavedWeaponMount: {
                    discriminator: 'Weapon',
                    enumValue: 1,
                    v6JsonFormat: { Type: 'Weapon', Key: '<weaponMount.jsonKey>' },
                    legacyAcceptedFormats: [{ Key: '<weaponMount.jsonKey>' }]
                },
                SavedCargoMount: {
                    discriminator: 'Cargo',
                    enumValue: 2,
                    v6JsonFormat: { Type: 'Cargo', Cargo: ['<unit.jsonKey>'] }
                }
            };
            return {
                ...typeEntry,
                discriminatorField: 'Type',
                converter: 'NuclearOption.SavedMission.NewtonsoftHelper+SavedMountJsonConverter',
                mountTypeEnum: { Empty: 0, Weapon: 1, Cargo: 2 },
                polymorphicSubtypes: subtypes.map((st) => ({
                    ...(mountDiscriminatorMap[st.name] || {}),
                    ...st
                }))
            };
        }
        if (subtypes.length > 0) {
            return {
                ...typeEntry,
                polymorphicSubtypes: subtypes
            };
        }
        return typeEntry;
    }

    /**
     * Normalize shorthand or legacy SavedMount entries into canonical V6 JSON objects:
     *   - null / "" / "Empty" / { Type: "Empty" } / { Key: "" } -> { Type: "Empty" }
     *   - "weaponKey" / { Key: "weaponKey" } / { Type: "Weapon", Key: "weaponKey" } -> { Type: "Weapon", Key: "weaponKey" }
     *   - { Cargo: [...] } / { Type: "Cargo", Cargo: [...] } -> { Type: "Cargo", Cargo: [...] }
     */
    normalizeSavedMount(item) {
        if (item === null || item === undefined || item === '' || item === 'Empty') {
            return { Type: 'Empty' };
        }
        if (typeof item === 'string') {
            return { Type: 'Weapon', Key: item };
        }
        if (typeof item === 'object' && !Array.isArray(item)) {
            if (item.Type === 'Empty') {
                return { Type: 'Empty' };
            }
            if (item.Type === 'Cargo' || Array.isArray(item.Cargo)) {
                return { Type: 'Cargo', Cargo: Array.isArray(item.Cargo) ? [...item.Cargo] : [] };
            }
            if (item.Type === 'Weapon' || typeof item.Key === 'string') {
                if (!item.Key) return { Type: 'Empty' };
                return { Type: 'Weapon', Key: item.Key };
            }
            if (Object.keys(item).length === 0) {
                return { Type: 'Empty' };
            }
        }
        throw new Error(`Invalid SavedMount item: ${JSON.stringify(item)}`);
    }

    /**
     * Validate and normalize an aircraft loadout against Encyclopedia hardpointSets & weaponMounts.
     */
    validateLoadout(aircraftJsonKey, selectedMounts = []) {
        this.load();
        if (!this.encyclopedia) {
            throw new Error('Encyclopedia catalog is not loaded.');
        }
        const ac = (this.encyclopedia.aircraft || []).find((a) => a.jsonKey === aircraftJsonKey);
        if (!ac) {
            throw new Error(
                `Unknown aircraft jsonKey "${aircraftJsonKey}". Valid aircraft: ${(this.encyclopedia.aircraft || []).map((a) => a.jsonKey).join(', ')}`
            );
        }

        const mountMap = new Map((this.encyclopedia.weaponMounts || []).map((m) => [m.jsonKey, m]));
        const issues = [];
        const normalizedSelected = [];

        if (!Array.isArray(selectedMounts)) {
            throw new Error('selectedMounts must be an array matching the aircraft hardpoint slot order.');
        }

        for (let i = 0; i < selectedMounts.length; i++) {
            try {
                normalizedSelected.push(this.normalizeSavedMount(selectedMounts[i]));
            } catch (err) {
                issues.push({ severity: 'error', slotIndex: i, message: err.message });
                normalizedSelected.push({ Type: 'Empty' });
            }
        }

        const slots = Array.isArray(ac.hardpointSets) ? ac.hardpointSets : null;
        if (slots) {
            while (normalizedSelected.length < slots.length) {
                normalizedSelected.push({ Type: 'Empty' });
            }
            if (selectedMounts.length > slots.length) {
                issues.push({
                    severity: 'error',
                    message: `Aircraft "${aircraftJsonKey}" has ${slots.length} hardpoint slot(s), but ${selectedMounts.length} mounts were provided.`
                });
            }

            for (let i = 0; i < Math.min(normalizedSelected.length, slots.length); i++) {
                const slot = slots[i];
                const mount = normalizedSelected[i];
                if (mount.Type === 'Weapon') {
                    const legalKeys = Array.isArray(slot.weaponOptions) ? slot.weaponOptions : [];
                    if (!legalKeys.includes(mount.Key)) {
                        issues.push({
                            severity: 'error',
                            slotIndex: i,
                            slotName: slot.name,
                            message: `WeaponMount "${mount.Key}" is not legal on slot [${i}] "${slot.name}" of "${aircraftJsonKey}". Legal options: ${legalKeys.join(', ') || '(none)'}.`
                        });
                    }
                    // Check precludingHardpointSets mutual exclusion
                    if (Array.isArray(slot.precludingHardpointSets)) {
                        for (const precludedIdx of slot.precludingHardpointSets) {
                            const other = normalizedSelected[precludedIdx];
                            if (other && other.Type !== 'Empty') {
                                issues.push({
                                    severity: 'error',
                                    slotIndex: i,
                                    slotName: slot.name,
                                    message: `Slot [${i}] "${slot.name}" precludes slot [${precludedIdx}] "${slots[precludedIdx]?.name || precludedIdx}", so both cannot carry weapons simultaneously.`
                                });
                            }
                        }
                    }
                } else if (mount.Type === 'Cargo') {
                    for (const cargoKey of mount.Cargo) {
                        if (!this.inferEntityCategory(cargoKey)) {
                            issues.push({
                                severity: 'warning',
                                slotIndex: i,
                                slotName: slot.name,
                                message: `Cargo unit key "${cargoKey}" on slot [${i}] was not found in Encyclopedia.`
                            });
                        }
                    }
                }
            }
        } else {
            // Fallback when hardpointSets haven't been exported yet: check weaponMount existence
            normalizedSelected.forEach((mount, i) => {
                if (mount.Type === 'Weapon' && !mountMap.has(mount.Key)) {
                    issues.push({
                        severity: 'error',
                        slotIndex: i,
                        message: `Unknown WeaponMount jsonKey "${mount.Key}".`
                    });
                }
            });
            issues.push({
                severity: 'warning',
                message: `Per-aircraft hardpointSets are not present in schemas/encyclopedia.json yet; slot-level legality was not verified.`
            });
        }

        let weaponMass = 0;
        for (const m of normalizedSelected) {
            if (m.Type === 'Weapon' && mountMap.has(m.Key)) {
                weaponMass += mountMap.get(m.Key).mass || 0;
            }
        }

        return {
            valid: issues.filter((x) => x.severity === 'error').length === 0,
            aircraft: {
                jsonKey: ac.jsonKey,
                unitName: ac.unitName,
                code: ac.code,
                slotCount: slots ? slots.length : null,
                flightEnvelope: ac.flightEnvelope || null
            },
            weaponMass,
            normalizedSelected: slots ? normalizedSelected.slice(0, slots.length) : normalizedSelected,
            issues
        };
    }

    /**
     * Validate a V6 Saved* mission object (SavedAircraft, SavedBuilding, SavedAirbase, SavedUnitGroup,
     * MissionSettings, MissionEnvironment, MissionFaction, etc.) against mission-schema.json.
     */
    validateMissionType(typeName, obj, label = null) {
        this.load();
        const issues = [];
        const tag = label || typeName;
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
            return [{ severity: 'error', message: `${tag} must be an object.` }];
        }
        const schema = this.getMissionTypeSchema(typeName);
        if (!schema || !Array.isArray(schema.fields)) {
            return [{ severity: 'error', message: `Unknown mission schema type "${typeName}".` }];
        }

        const fieldMap = new Map(schema.fields.map((f) => [f.name, f]));
        const enumsDict = this.missionSchema.referencedEnums || {};
        for (const key of Object.keys(obj)) {
            if (!fieldMap.has(key)) {
                if (key.startsWith('_')) {
                    issues.push({
                        severity: 'warning',
                        message: `${tag} (${typeName}) has editor metadata field "${key}" (ignored by game deserializer).`
                    });
                } else {
                    issues.push({
                        severity: 'error',
                        message: `${tag} (${typeName}) has unknown field "${key}". Valid fields: ${schema.fields.map((f) => f.name).join(', ')}.`
                    });
                }
                continue;
            }
            const fieldDef = fieldMap.get(key);
            this._validateFieldValue(obj[key], fieldDef.typeInfo, `${tag}.${key}`, enumsDict, issues);
        }
        return issues;
    }

    /**
     * Validate a V6 entity object belonging to one of the 8 ENTITY_CATEGORIES.
     */
    validateEntity(category, entity) {
        const typeName = CATEGORY_TO_SCHEMA_TYPE[category];
        if (!typeName) {
            return [{ severity: 'error', message: `Unknown entity category "${category}".` }];
        }
        const label = `Entity "${entity?.UniqueName || '(unnamed)'}" (${category})`;
        const issues = this.validateMissionType(typeName, entity, label);
        if (!entity || !entity.UniqueName || typeof entity.UniqueName !== 'string') {
            issues.unshift({
                severity: 'error',
                message: `${label} is missing a non-empty string "UniqueName".`
            });
        }
        return issues;
    }

    /**
     * Validate a V6 objective object against objectives-schema.json
     */
    validateObjective(obj) {
        this.load();
        const issues = [];
        if (!obj || typeof obj !== 'object') {
            return [{ severity: 'error', message: 'Objective must be an object.' }];
        }
        const typeName = obj.Type;
        if (!typeName || typeof typeName !== 'string') {
            issues.push({
                severity: 'error',
                message: `Objective "${obj.UniqueName || '(unnamed)'}" is missing string discriminator "Type".`
            });
            return issues;
        }
        const def = this.objectivesSchema.objectives[typeName];
        if (!def) {
            issues.push({
                severity: 'error',
                message: `Objective "${obj.UniqueName || '(unnamed)'}" has unknown Type "${typeName}". Valid types: ${Object.keys(this.objectivesSchema.objectives).join(', ')}.`
            });
            return issues;
        }
        if (!obj.UniqueName || typeof obj.UniqueName !== 'string') {
            issues.push({ severity: 'error', message: `Objective of Type "${typeName}" is missing a non-empty string "UniqueName".` });
        }

        const fieldMap = new Map(def.fields.map((f) => [f.name, f]));
        for (const key of Object.keys(obj)) {
            if (key === 'Type') continue;
            if (!fieldMap.has(key)) {
                issues.push({
                    severity: 'error',
                    message: `Objective "${obj.UniqueName}" (${typeName}) has unknown field "${key}". Valid fields: ${def.fields.map((f) => f.name).join(', ')}.`
                });
                continue;
            }
            const fieldDef = fieldMap.get(key);
            this._validateFieldValue(obj[key], fieldDef.typeInfo, `Objective "${obj.UniqueName}".${key}`, this.objectivesSchema.referencedEnums, issues);
        }
        return issues;
    }

    /**
     * Validate a V6 outcome object against outcomes-schema.json
     */
    validateOutcome(out) {
        this.load();
        const issues = [];
        if (!out || typeof out !== 'object') {
            return [{ severity: 'error', message: 'Outcome must be an object.' }];
        }
        const typeName = out.Type;
        if (!typeName || typeof typeName !== 'string') {
            issues.push({
                severity: 'error',
                message: `Outcome "${out.UniqueName || '(unnamed)'}" is missing string discriminator "Type".`
            });
            return issues;
        }
        const def = this.outcomesSchema.outcomes[typeName];
        if (!def) {
            issues.push({
                severity: 'error',
                message: `Outcome "${out.UniqueName || '(unnamed)'}" has unknown Type "${typeName}". Valid types: ${Object.keys(this.outcomesSchema.outcomes).join(', ')}.`
            });
            return issues;
        }
        if (!def.inOutcomeTypeEnum) {
            issues.push({
                severity: 'warning',
                message: `Outcome "${out.UniqueName}" uses "${typeName}" which is not present in OutcomeType enum and may not deserialize in-game.`
            });
        }
        if (!out.UniqueName || typeof out.UniqueName !== 'string') {
            issues.push({ severity: 'error', message: `Outcome of Type "${typeName}" is missing a non-empty string "UniqueName".` });
        }

        const fieldMap = new Map(def.fields.map((f) => [f.name, f]));
        for (const key of Object.keys(out)) {
            if (key === 'Type') continue;
            if (!fieldMap.has(key)) {
                issues.push({
                    severity: 'error',
                    message: `Outcome "${out.UniqueName}" (${typeName}) has unknown field "${key}". Valid fields: ${def.fields.map((f) => f.name).join(', ')}.`
                });
                continue;
            }
            const fieldDef = fieldMap.get(key);
            this._validateFieldValue(out[key], fieldDef.typeInfo, `Outcome "${out.UniqueName}".${key}`, this.outcomesSchema.referencedEnums, issues);
        }
        return issues;
    }

    _validateFieldValue(value, typeInfo, pathLabel, enumsDict, issues) {
        if (value === null || value === undefined) return;
        if (!typeInfo) return;

        switch (typeInfo.kind) {
            case 'primitive': {
                const t = typeInfo.type;
                if (t === 'String' && typeof value !== 'string') {
                    issues.push({ severity: 'error', message: `${pathLabel} must be a string (got ${typeof value}).` });
                } else if (t === 'Boolean' && typeof value !== 'boolean') {
                    issues.push({ severity: 'error', message: `${pathLabel} must be a boolean (got ${typeof value}).` });
                } else if (['Int32', 'Int64', 'UInt32', 'Single', 'Double', 'Byte'].includes(t) && typeof value !== 'number') {
                    issues.push({ severity: 'error', message: `${pathLabel} must be a number (got ${typeof value}).` });
                }
                break;
            }
            case 'array': {
                if (!Array.isArray(value)) {
                    issues.push({ severity: 'error', message: `${pathLabel} must be an array.` });
                } else if (typeInfo.item) {
                    value.forEach((item, idx) => {
                        this._validateFieldValue(item, typeInfo.item, `${pathLabel}[${idx}]`, enumsDict, issues);
                    });
                }
                break;
            }
            case 'enum': {
                const enumDef = enumsDict && enumsDict[typeInfo.ref];
                if (enumDef && enumDef.values) {
                    const validNames = Object.keys(enumDef.values);
                    const validNums = Object.values(enumDef.values);
                    if (typeof value === 'string' && !validNames.includes(value)) {
                        issues.push({
                            severity: 'error',
                            message: `${pathLabel} has invalid enum value "${value}". Valid values: ${validNames.join(', ')}.`
                        });
                    } else if (typeof value === 'number' && !validNums.includes(value)) {
                        issues.push({
                            severity: 'error',
                            message: `${pathLabel} has invalid numeric enum value ${value}. Valid values: ${validNums.join(', ')}.`
                        });
                    } else if (typeof value !== 'string' && typeof value !== 'number') {
                        issues.push({ severity: 'error', message: `${pathLabel} must be an enum string or number.` });
                    }
                }
                break;
            }
            case 'override': {
                if (typeof value !== 'object' || Array.isArray(value)) {
                    issues.push({ severity: 'error', message: `${pathLabel} must be an Override object { IsOverride, Value }.` });
                } else {
                    if (value.IsOverride !== undefined && typeof value.IsOverride !== 'boolean') {
                        issues.push({ severity: 'error', message: `${pathLabel}.IsOverride must be a boolean.` });
                    }
                    if (value.Value !== undefined && typeInfo.fields && typeInfo.fields.Value) {
                        this._validateFieldValue(value.Value, typeInfo.fields.Value, `${pathLabel}.Value`, enumsDict, issues);
                    }
                }
                break;
            }
            case 'object':
            case 'unity_struct': {
                if (typeof value !== 'object' || Array.isArray(value)) {
                    issues.push({ severity: 'error', message: `${pathLabel} must be an object (${typeInfo.type}).` });
                }
                break;
            }
            default:
                break;
        }
    }

    _collectReferencedEnums(fields, allEnums) {
        const result = {};
        const visit = (ti) => {
            if (!ti) return;
            if (ti.kind === 'enum' && ti.ref && allEnums[ti.ref]) {
                result[ti.type] = allEnums[ti.ref].values;
            } else if (ti.kind === 'array' && ti.item) {
                visit(ti.item);
            } else if (ti.kind === 'override' && ti.fields && ti.fields.Value) {
                visit(ti.fields.Value);
            }
        };
        for (const f of fields) visit(f.typeInfo);
        return result;
    }

    _collectReferencedTypes(fields, allTypes) {
        const result = {};
        const visit = (ti) => {
            if (!ti) return;
            if (ti.kind === 'object' && ti.ref && allTypes[ti.ref] && !result[ti.type]) {
                result[ti.type] = allTypes[ti.ref];
                for (const nested of allTypes[ti.ref].fields || []) {
                    visit(nested.typeInfo);
                }
            } else if (ti.kind === 'array' && ti.item) {
                visit(ti.item);
            } else if (ti.kind === 'override' && ti.fields && ti.fields.Value) {
                visit(ti.fields.Value);
            }
        };
        for (const f of fields) visit(f.typeInfo);
        return result;
    }
}

module.exports = { SchemaRegistry, DEFAULT_SCHEMAS_DIR, CATEGORY_TO_SCHEMA_TYPE };
