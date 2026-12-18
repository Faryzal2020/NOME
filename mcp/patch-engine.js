const fs = require('fs');
const path = require('path');
const { MissionBridge, ENTITY_CATEGORIES } = require('./mission-bridge');
const { CATEGORY_TO_SCHEMA_TYPE } = require('./schema-registry');
const {
    resolvePathEntries,
    matchesWhere,
    deepClone,
    deepEqual,
    inferRefKindFromRootKey
} = require('./query-engine');

const NAMED_ROOT_ARRAYS = new Set([
    ...ENTITY_CATEGORIES,
    'airbases',
    'unitGroups',
    'objectives',
    'outcomes',
    'factions'
]);

const ROOT_KEY_TO_SCHEMA_TYPE = {
    ...CATEGORY_TO_SCHEMA_TYPE,
    airbases: 'SavedAirbase',
    unitGroups: 'SavedUnitGroup',
    missionSettings: 'MissionSettings',
    environment: 'MissionEnvironment',
    factions: 'MissionFaction'
};

function getItemKey(rootKey, item, idx) {
    if (item && typeof item === 'object') {
        if (rootKey === 'factions' && item.factionName) return `factionName:${item.factionName}`;
        if (item.UniqueName) return `UniqueName:${item.UniqueName}`;
    }
    return `index:${idx}`;
}

function getDisplayKey(rootKey, item) {
    if (!item || typeof item !== 'object') return undefined;
    if (rootKey === 'factions') return item.factionName;
    return item.UniqueName;
}

/**
 * Deterministic field-level diff between two V6 mission documents.
 */
function computeMissionDiff(beforeDoc, afterDoc) {
    const before = beforeDoc || {};
    const after = afterDoc || {};
    const allRoots = Array.from(new Set([...Object.keys(before), ...Object.keys(after)]));

    let added = 0;
    let removed = 0;
    let changed = 0;
    const touchedRoots = new Set();
    const nodes = [];

    const diffObjects = (basePath, objA, objB, rootName, uniqueName) => {
        const keys = Array.from(new Set([...Object.keys(objA || {}), ...Object.keys(objB || {})])).sort();
        for (const k of keys) {
            const va = objA ? objA[k] : undefined;
            const vb = objB ? objB[k] : undefined;
            if (deepEqual(va, vb)) continue;
            touchedRoots.add(rootName);
            changed++;
            const entry = {
                path: `${basePath}.${k}`,
                from: va === undefined ? null : deepClone(va),
                to: vb === undefined ? null : deepClone(vb)
            };
            if (uniqueName) entry.uniqueName = uniqueName;
            nodes.push(entry);
        }
    };

    for (const rootKey of allRoots) {
        const valA = before[rootKey];
        const valB = after[rootKey];
        if (deepEqual(valA, valB)) continue;

        if (NAMED_ROOT_ARRAYS.has(rootKey) && (Array.isArray(valA) || Array.isArray(valB))) {
            const arrA = Array.isArray(valA) ? valA : [];
            const arrB = Array.isArray(valB) ? valB : [];

            const mapA = new Map();
            arrA.forEach((item, idx) => mapA.set(getItemKey(rootKey, item, idx), { item, idx }));
            const mapB = new Map();
            arrB.forEach((item, idx) => mapB.set(getItemKey(rootKey, item, idx), { item, idx }));

            // Removals
            for (const [key, { item, idx }] of mapA.entries()) {
                if (!mapB.has(key)) {
                    touchedRoots.add(rootKey);
                    removed++;
                    const entry = {
                        path: `${rootKey}[${idx}]`,
                        kind: 'removed',
                        from: deepClone(item),
                        to: null
                    };
                    const uName = getDisplayKey(rootKey, item);
                    if (uName) entry.uniqueName = uName;
                    nodes.push(entry);
                }
            }

            // Additions & modifications (ordered by after index for determinism)
            arrB.forEach((itemB, idxB) => {
                const key = getItemKey(rootKey, itemB, idxB);
                const matchA = mapA.get(key);
                const uName = getDisplayKey(rootKey, itemB);
                if (!matchA) {
                    touchedRoots.add(rootKey);
                    added++;
                    const entry = {
                        path: `${rootKey}[${idxB}]`,
                        kind: 'added',
                        from: null,
                        to: deepClone(itemB)
                    };
                    if (uName) entry.uniqueName = uName;
                    nodes.push(entry);
                } else if (!deepEqual(matchA.item, itemB)) {
                    if (matchA.item && itemB && typeof matchA.item === 'object' && typeof itemB === 'object') {
                        diffObjects(`${rootKey}[${idxB}]`, matchA.item, itemB, rootKey, uName);
                    } else {
                        touchedRoots.add(rootKey);
                        changed++;
                        nodes.push({
                            path: `${rootKey}[${idxB}]`,
                            from: deepClone(matchA.item),
                            to: deepClone(itemB)
                        });
                    }
                }
            });
        } else if (
            valA && valB &&
            typeof valA === 'object' && typeof valB === 'object' &&
            !Array.isArray(valA) && !Array.isArray(valB)
        ) {
            diffObjects(rootKey, valA, valB, rootKey, undefined);
        } else {
            touchedRoots.add(rootKey);
            changed++;
            nodes.push({
                path: rootKey,
                from: valA === undefined ? null : deepClone(valA),
                to: valB === undefined ? null : deepClone(valB)
            });
        }
    }

    return {
        added,
        removed,
        changed,
        totalChanges: added + removed + changed,
        roots: Array.from(touchedRoots),
        nodes
    };
}

/**
 * Create a lightweight temporary MissionBridge wrapping a candidate cloned mission
 * for schema + reference validation and cascading helpers.
 */
function createCandidateBridge(sourceBridge, candidateMission) {
    const tmp = new MissionBridge({
        schemaRegistry: sourceBridge.schemaRegistry,
        backupDir: sourceBridge.backupDir,
        backupManager: sourceBridge.backupManager,
        defaultMissionsDir: sourceBridge.defaultMissionsDir,
        prefabDir: sourceBridge.prefabDir
    });
    tmp.missionPath = sourceBridge.missionPath;
    tmp.missionName = sourceBridge.missionName;
    tmp.mission = candidateMission;
    tmp.dirty = true;
    tmp._rebuildIndexes();
    return tmp;
}

/**
 * Apply V6 domain normalizers based on target collection/root key.
 */
function normalizePatchFragment(bridge, rootKey, fragment, { isFullNode = false } = {}) {
    if (!fragment || typeof fragment !== 'object' || Array.isArray(fragment)) return deepClone(fragment);
    const copy = deepClone(fragment);
    delete copy._category;

    if (ENTITY_CATEGORIES.includes(rootKey)) {
        const hasEuler = copy.yawDeg !== undefined || copy.pitchDeg !== undefined || copy.rollDeg !== undefined || copy.eulerAngles !== undefined;
        if (hasEuler || isFullNode) {
            return bridge._normalizeEntityInput(copy);
        }
        if (copy.savedLoadout && Array.isArray(copy.savedLoadout.Selected)) {
            copy.savedLoadout.Selected = copy.savedLoadout.Selected.map((m) =>
                bridge.schemaRegistry.normalizeSavedMount(m)
            );
        }
        return copy;
    }

    if (rootKey === 'airbases' && isFullNode) {
        return {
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
            ...copy
        };
    }

    if (rootKey === 'missionSettings' || rootKey === 'factions') {
        if (copy.cameraStartPosition) {
            copy.cameraStartPosition = bridge._normalizeCameraOverride(copy.cameraStartPosition);
        }
    }

    return copy;
}

/**
 * Validate a single touched/inserted node against its V6 schema.
 */
function validateNodeSchema(schemaRegistry, rootKey, node) {
    if (!node || typeof node !== 'object') return [];
    if (rootKey === 'objectives') {
        return schemaRegistry.validateObjective(node).map((i) => ({ ...i, category: 'schema' }));
    }
    if (rootKey === 'outcomes') {
        return schemaRegistry.validateOutcome(node).map((i) => ({ ...i, category: 'schema' }));
    }
    if (ENTITY_CATEGORIES.includes(rootKey)) {
        return schemaRegistry.validateEntity(rootKey, node).map((i) => ({ ...i, category: 'schema' }));
    }
    const typeName = ROOT_KEY_TO_SCHEMA_TYPE[rootKey];
    if (typeName) {
        const label = node.UniqueName || node.factionName || rootKey;
        return schemaRegistry.validateMissionType(typeName, node, `${typeName} "${label}"`).map((i) => ({ ...i, category: 'schema' }));
    }
    return [];
}

function issueKey(issue) {
    return `${issue.severity}|${issue.category || ''}|${issue.message}`;
}

/**
 * Run post-mutation validation on a candidate mission and isolate blocking issues.
 * Blocks on any schema error on touched nodes, any duplicate UniqueName, or any
 * reference error (unless allowInvalidRefs=true). Pre-existing unrelated reference errors
 * from the baseline mission do not block unrelated edits.
 */
function validateCandidate(sourceBridge, candidateMission, touchedNodes, { allowInvalidRefs = false } = {}) {
    const baselineVal = sourceBridge.validateMission({ includeSemantic: false });
    const baselineErrorKeys = new Set(
        baselineVal.issues
            .filter((i) => i.severity === 'critical' || i.severity === 'error')
            .map(issueKey)
    );

    const candidateBridge = createCandidateBridge(sourceBridge, candidateMission);
    const fullVal = candidateBridge.validateMission({ includeSemantic: true });

    const blockingIssues = [];
    const schemaIssues = [];

    for (const { rootKey, node } of touchedNodes) {
        const sIssues = validateNodeSchema(sourceBridge.schemaRegistry, rootKey, node);
        for (const si of sIssues) {
            schemaIssues.push(si);
            if (si.severity === 'critical' || si.severity === 'error') {
                blockingIssues.push(si);
            }
        }
    }

    for (const iss of fullVal.issues) {
        if (iss.severity !== 'critical' && iss.severity !== 'error') continue;
        const isPreExisting = baselineErrorKeys.has(issueKey(iss));
        if (isPreExisting) continue;
        if (iss.category === 'reference' && allowInvalidRefs) continue;
        blockingIssues.push(iss);
    }

    // Deduplicate blocking issues
    const seen = new Set();
    const uniqueBlocking = [];
    for (const bi of blockingIssues) {
        const k = issueKey(bi);
        if (!seen.has(k)) {
            seen.add(k);
            uniqueBlocking.push(bi);
        }
    }

    return {
        candidateBridge,
        blockingIssues: uniqueBlocking,
        schemaIssues,
        validation: fullVal.summary,
        allIssues: fullVal.issues
    };
}

/**
 * Core single-patch executor operating on a mutable candidate mission object.
 */
function runPatchOnDoc(sourceBridge, candidateDoc, {
    selector,
    patch,
    mode = 'merge'
}) {
    if (!selector || typeof selector.path !== 'string') {
        throw new Error('selector must include a string "path".');
    }
    if (!['merge', 'replace', 'unset'].includes(mode)) {
        throw new Error(`Invalid patch mode "${mode}". Valid modes: merge, replace, unset.`);
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new Error('patch must be an object.');
    }

    const resolved = resolvePathEntries(candidateDoc, selector.path, {
        entityCategories: ENTITY_CATEGORIES,
        supportVirtualEntities: true
    });
    const isVirtualEntities = resolved.segments[0]?.key === 'entities' && !Object.prototype.hasOwnProperty.call(candidateDoc, 'entities');

    let matched = 0;
    let unchangedCount = 0;
    const changed = [];
    const touchedNodes = [];

    for (const entry of resolved.entries) {
        const raw = entry.value;
        const viewObj = (isVirtualEntities && raw && typeof raw === 'object' && !Array.isArray(raw))
            ? { ...raw, _category: entry.category }
            : raw;

        if (selector.where) {
            const ok = (viewObj && typeof viewObj === 'object' && !Array.isArray(viewObj))
                ? matchesWhere(viewObj, selector.where, { offlineMission: true })
                : false;
            if (!ok) continue;
        }

        matched++;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error(`Cannot apply object patch to non-object node at "${entry.path}".`);
        }

        const beforeNode = deepClone(raw);
        let afterNode;

        if (mode === 'replace') {
            afterNode = normalizePatchFragment(sourceBridge, entry.rootKey, patch, { isFullNode: true });
            entry.parent[entry.propKey] = afterNode;
        } else if (mode === 'unset') {
            afterNode = raw;
            for (const key of Object.keys(patch)) {
                delete afterNode[key];
            }
        } else {
            // merge
            const normalizedPatch = normalizePatchFragment(sourceBridge, entry.rootKey, patch, { isFullNode: false });
            afterNode = raw;
            for (const [k, v] of Object.entries(normalizedPatch)) {
                afterNode[k] = v;
            }
        }

        const fieldDiffs = {};
        const allKeys = Array.from(new Set([...Object.keys(beforeNode), ...Object.keys(afterNode)])).sort();
        for (const k of allKeys) {
            if (!deepEqual(beforeNode[k], afterNode[k])) {
                fieldDiffs[k] = {
                    from: beforeNode[k] === undefined ? null : beforeNode[k],
                    to: afterNode[k] === undefined ? null : deepClone(afterNode[k])
                };
            }
        }

        if (Object.keys(fieldDiffs).length === 0) {
            unchangedCount++;
        } else {
            const changeRecord = {
                path: entry.path,
                fields: fieldDiffs
            };
            const uName = getDisplayKey(entry.rootKey, afterNode) || getDisplayKey(entry.rootKey, beforeNode);
            if (uName) changeRecord.UniqueName = uName;
            changed.push(changeRecord);
            touchedNodes.push({ rootKey: entry.rootKey, node: afterNode, path: entry.path });
        }
    }

    return { matched, changed, unchangedCount, touchedNodes };
}

/**
 * Layer 1 `nome_patch`: patch all nodes matching `selector` with safety limits, validation, and dryRun.
 */
function applyPatch(bridge, {
    selector,
    patch,
    mode = 'merge',
    dryRun = false,
    maxChanges = 100,
    allowBulk = false,
    allowInvalidRefs = false
} = {}) {
    bridge._ensureV6Writable();
    const candidateDoc = deepClone(bridge.mission);
    const { matched, changed, unchangedCount, touchedNodes } = runPatchOnDoc(bridge, candidateDoc, { selector, patch, mode });

    if (changed.length > maxChanges && !allowBulk) {
        throw new Error(
            `Patch would modify ${changed.length} node(s), exceeding maxChanges=${maxChanges}. ` +
            `Pass allowBulk=true (or increase maxChanges) to proceed, or run with dryRun=true first.`
        );
    }

    const { blockingIssues, validation } = validateCandidate(bridge, candidateDoc, touchedNodes, { allowInvalidRefs });
    if (blockingIssues.length > 0) {
        if (dryRun) {
            return {
                dryRun: true,
                applied: false,
                matched,
                changedCount: changed.length,
                changed,
                unchangedCount,
                issues: blockingIssues,
                validation
            };
        }
        const details = blockingIssues.map((i) => `- [${i.severity}] ${i.message}`).join('\n');
        throw new Error(`Patch rejected by validation (${blockingIssues.length} issue(s)):\n${details}`);
    }

    if (!dryRun && changed.length > 0) {
        bridge.mission = candidateDoc;
        bridge.dirty = true;
        bridge._rebuildIndexes();
    }

    return {
        dryRun: !!dryRun,
        applied: !dryRun && changed.length > 0,
        matched,
        changedCount: changed.length,
        changed,
        unchangedCount,
        issues: [],
        validation
    };
}

/**
 * Layer 1 `nome_ops`: atomic transaction of patch / insert / delete / rename operations.
 */
function applyOps(bridge, {
    ops,
    atomic = true,
    dryRun = false,
    maxChanges = 100,
    allowBulk = false,
    allowInvalidRefs = false
} = {}) {
    bridge._ensureV6Writable();
    if (!Array.isArray(ops) || ops.length === 0) {
        throw new Error('ops must be a non-empty array of operations.');
    }

    const candidateDoc = deepClone(bridge.mission);
    const touchedNodes = [];
    const opResults = [];
    let totalChanged = 0;

    for (let i = 0; i < ops.length; i++) {
        const step = ops[i];
        if (!step || typeof step !== 'object' || !step.op) {
            throw new Error(`Op [${i}] must be an object with an "op" field (patch | insert | delete | rename).`);
        }

        if (step.op === 'patch') {
            const res = runPatchOnDoc(bridge, candidateDoc, {
                selector: step.selector,
                patch: step.patch,
                mode: step.mode || 'merge'
            });
            totalChanged += res.changed.length;
            touchedNodes.push(...res.touchedNodes);
            opResults.push({
                index: i,
                op: 'patch',
                matched: res.matched,
                changedCount: res.changed.length,
                changed: res.changed,
                unchangedCount: res.unchangedCount
            });
        } else if (step.op === 'insert') {
            const targetPath = String(step.path || '').replace(/\[\*\]$/, '');
            if (!targetPath || !NAMED_ROOT_ARRAYS.has(targetPath)) {
                throw new Error(`Op [${i}] insert path "${step.path}" must be a valid root collection (${[...NAMED_ROOT_ARRAYS].join(', ')}).`);
            }
            if (!step.value || typeof step.value !== 'object' || Array.isArray(step.value)) {
                throw new Error(`Op [${i}] insert requires an object "value".`);
            }
            const normalized = normalizePatchFragment(bridge, targetPath, step.value, { isFullNode: true });
            const sIssues = validateNodeSchema(bridge.schemaRegistry, targetPath, normalized);
            const hardSchemaErrs = sIssues.filter((x) => x.severity === 'critical' || x.severity === 'error');
            if (hardSchemaErrs.length > 0) {
                throw new Error(`Op [${i}] insert schema validation failed:\n- ${hardSchemaErrs.map((e) => e.message).join('\n- ')}`);
            }

            // Duplicate check on current candidate state
            const tmpBridge = createCandidateBridge(bridge, candidateDoc);
            if (ENTITY_CATEGORIES.includes(targetPath) && normalized.UniqueName && tmpBridge.indexes.entitiesByName.has(normalized.UniqueName)) {
                throw new Error(`Op [${i}] insert failed: entity "${normalized.UniqueName}" already exists.`);
            }
            if (targetPath === 'objectives' && tmpBridge.indexes.objectivesByName.has(normalized.UniqueName)) {
                throw new Error(`Op [${i}] insert failed: objective "${normalized.UniqueName}" already exists.`);
            }
            if (targetPath === 'outcomes' && tmpBridge.indexes.outcomesByName.has(normalized.UniqueName)) {
                throw new Error(`Op [${i}] insert failed: outcome "${normalized.UniqueName}" already exists.`);
            }
            if (targetPath === 'airbases' && tmpBridge.indexes.airbasesByName.has(normalized.UniqueName)) {
                throw new Error(`Op [${i}] insert failed: airbase "${normalized.UniqueName}" already exists.`);
            }
            if (targetPath === 'unitGroups' && tmpBridge.indexes.unitGroupsByName.has(normalized.UniqueName)) {
                throw new Error(`Op [${i}] insert failed: unitGroup "${normalized.UniqueName}" already exists.`);
            }
            if (targetPath === 'factions' && (candidateDoc.factions || []).some((f) => f.factionName === normalized.factionName)) {
                throw new Error(`Op [${i}] insert failed: faction "${normalized.factionName}" already exists.`);
            }

            if (!Array.isArray(candidateDoc[targetPath])) candidateDoc[targetPath] = [];
            candidateDoc[targetPath].push(normalized);
            totalChanged++;
            touchedNodes.push({ rootKey: targetPath, node: normalized, path: `${targetPath}[${candidateDoc[targetPath].length - 1}]` });
            opResults.push({
                index: i,
                op: 'insert',
                path: targetPath,
                UniqueName: getDisplayKey(targetPath, normalized)
            });
        } else if (step.op === 'delete') {
            if (!step.selector || typeof step.selector.path !== 'string') {
                throw new Error(`Op [${i}] delete requires selector.path.`);
            }
            const resolved = resolvePathEntries(candidateDoc, step.selector.path, {
                entityCategories: ENTITY_CATEGORIES,
                supportVirtualEntities: true
            });
            const isVirtualEntities = resolved.segments[0]?.key === 'entities' && !Object.prototype.hasOwnProperty.call(candidateDoc, 'entities');
            const toDelete = [];

            for (const entry of resolved.entries) {
                const raw = entry.value;
                const viewObj = (isVirtualEntities && raw && typeof raw === 'object') ? { ...raw, _category: entry.category } : raw;
                if (step.selector.where && !matchesWhere(viewObj, step.selector.where, { offlineMission: true })) {
                    continue;
                }
                toDelete.push(entry);
            }

            const tmpBridge = createCandidateBridge(bridge, candidateDoc);
            const deletedItems = [];
            for (const entry of toDelete) {
                const rootKey = entry.rootKey;
                const refKind = inferRefKindFromRootKey(rootKey);
                const uName = getDisplayKey(rootKey, entry.value);

                if (refKind && uName) {
                    const refs = tmpBridge.findReferencesTo(refKind, uName);
                    if (refs.length > 0 && !step.removeReferences) {
                        throw new Error(
                            `Op [${i}] delete blocked: ${refKind} "${uName}" is referenced in ${refs.length} place(s). ` +
                            `Set removeReferences=true on the delete op to clean references automatically.`
                        );
                    }
                    if (refKind === 'entity') tmpBridge.deleteEntity(uName, { removeReferences: !!step.removeReferences });
                    else if (refKind === 'objective') tmpBridge.deleteObjective(uName, { removeReferences: !!step.removeReferences });
                    else if (refKind === 'outcome') tmpBridge.deleteOutcome(uName, { removeReferences: !!step.removeReferences });
                    else if (refKind === 'airbase') tmpBridge.deleteAirbase(uName, { removeReferences: !!step.removeReferences });
                    else if (refKind === 'unitGroup') tmpBridge.deleteUnitGroup(uName, { removeReferences: !!step.removeReferences });
                } else if (Array.isArray(candidateDoc[rootKey])) {
                    const idx = candidateDoc[rootKey].indexOf(entry.value);
                    if (idx >= 0) candidateDoc[rootKey].splice(idx, 1);
                }
                deletedItems.push({ path: entry.path, UniqueName: uName });
            }

            totalChanged += deletedItems.length;
            opResults.push({
                index: i,
                op: 'delete',
                deletedCount: deletedItems.length,
                deleted: deletedItems
            });
        } else if (step.op === 'rename') {
            if (!step.selector || typeof step.selector.path !== 'string' || !step.to) {
                throw new Error(`Op [${i}] rename requires selector.path and "to".`);
            }
            const resolved = resolvePathEntries(candidateDoc, step.selector.path, {
                entityCategories: ENTITY_CATEGORIES,
                supportVirtualEntities: true
            });
            const isVirtualEntities = resolved.segments[0]?.key === 'entities' && !Object.prototype.hasOwnProperty.call(candidateDoc, 'entities');
            const nameRegexStr = step.selector.where?.UniqueName?.$regex || null;
            const nameRegex = nameRegexStr ? new RegExp(nameRegexStr, 'i') : null;

            const targets = [];
            for (const entry of resolved.entries) {
                const raw = entry.value;
                const viewObj = (isVirtualEntities && raw && typeof raw === 'object') ? { ...raw, _category: entry.category } : raw;
                if (step.selector.where && !matchesWhere(viewObj, step.selector.where, { offlineMission: true })) {
                    continue;
                }
                targets.push(entry);
            }

            const tmpBridge = createCandidateBridge(bridge, candidateDoc);
            const cascade = step.cascade !== false;
            const renamed = [];

            for (const entry of targets) {
                const oldName = entry.value?.UniqueName;
                if (!oldName) continue;
                const newName = (nameRegex && step.to.includes('$'))
                    ? oldName.replace(nameRegex, step.to)
                    : step.to;

                const refKind = inferRefKindFromRootKey(entry.rootKey);
                if (cascade && refKind) {
                    const r = tmpBridge.renameCascading(refKind, oldName, newName);
                    renamed.push({ oldName, newName, updatedReferencesCount: r.updatedReferencesCount || 0 });
                } else {
                    entry.value.UniqueName = newName;
                    renamed.push({ oldName, newName, updatedReferencesCount: 0 });
                }
                touchedNodes.push({ rootKey: entry.rootKey, node: entry.value, path: entry.path });
            }

            totalChanged += renamed.length;
            opResults.push({
                index: i,
                op: 'rename',
                renamedCount: renamed.length,
                renamed
            });
        } else {
            throw new Error(`Op [${i}] has unsupported op "${step.op}". Valid ops: patch, insert, delete, rename.`);
        }
    }

    if (totalChanged > maxChanges && !allowBulk) {
        throw new Error(
            `Ops transaction would modify ${totalChanged} node(s), exceeding maxChanges=${maxChanges}. ` +
            `Pass allowBulk=true (or increase maxChanges) to proceed.`
        );
    }

    const { blockingIssues, validation } = validateCandidate(bridge, candidateDoc, touchedNodes, { allowInvalidRefs });
    if (blockingIssues.length > 0) {
        if (dryRun) {
            return {
                dryRun: true,
                atomic: !!atomic,
                applied: false,
                changedCount: totalChanged,
                opResults,
                issues: blockingIssues,
                validation
            };
        }
        const details = blockingIssues.map((iss) => `- [${iss.severity}] ${iss.message}`).join('\n');
        throw new Error(`Ops transaction rejected by validation (${blockingIssues.length} issue(s)):\n${details}`);
    }

    const diff = computeMissionDiff(bridge.mission, candidateDoc);

    if (!dryRun && totalChanged > 0) {
        bridge.mission = candidateDoc;
        bridge.dirty = true;
        bridge._rebuildIndexes();
    }

    return {
        dryRun: !!dryRun,
        atomic: !!atomic,
        applied: !dryRun && totalChanged > 0,
        changedCount: totalChanged,
        opResults,
        diff,
        issues: [],
        validation
    };
}

/**
 * Compute diff of currently loaded mission against `"loaded"` snapshot, `"file"` on disk,
 * or an explicit `baselinePath`.
 */
function diffMission(bridge, { baselinePath, diffAgainst = 'loaded' } = {}) {
    bridge._ensureLoaded();
    let baselineDoc = null;
    let source = diffAgainst;

    if (baselinePath) {
        const resolved = path.resolve(baselinePath);
        if (!fs.existsSync(resolved)) {
            throw new Error(`Baseline mission file not found: ${resolved}`);
        }
        baselineDoc = JSON.parse(fs.readFileSync(resolved, 'utf8'));
        source = resolved;
    } else if (diffAgainst === 'file') {
        if (!bridge.missionPath || !fs.existsSync(bridge.missionPath)) {
            throw new Error('Cannot diff against "file": no saved mission file exists on disk yet.');
        }
        baselineDoc = JSON.parse(fs.readFileSync(bridge.missionPath, 'utf8'));
        source = bridge.missionPath;
    } else if (diffAgainst === 'loaded') {
        baselineDoc = bridge.loadedSnapshot || {};
        source = 'loaded';
    } else {
        // Treat arbitrary path string in diffAgainst as explicit baseline path
        const resolved = path.resolve(diffAgainst);
        if (!fs.existsSync(resolved)) {
            throw new Error(`Baseline path not found: ${resolved}`);
        }
        baselineDoc = JSON.parse(fs.readFileSync(resolved, 'utf8'));
        source = resolved;
    }

    const diff = computeMissionDiff(baselineDoc, bridge.mission);
    const validation = bridge.validateMission();
    return {
        baseline: source,
        dirty: bridge.dirty,
        diff,
        validation: validation.summary
    };
}

module.exports = {
    computeMissionDiff,
    applyPatch,
    applyOps,
    diffMission,
    validateNodeSchema
};
