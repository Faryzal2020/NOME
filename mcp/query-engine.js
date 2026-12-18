const { ENTITY_CATEGORIES } = require('./mission-bridge');

const SEGMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[(\*|\d+)\])?$/;

const OPERATOR_KEYS = new Set([
    '$eq', '$ne', '$in', '$nin',
    '$regex', '$notRegex',
    '$exists', '$null',
    '$gt', '$gte', '$lt', '$lte',
    '$within', '$withinAny'
]);

function deepClone(val) {
    return val === undefined ? undefined : JSON.parse(JSON.stringify(val));
}

function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a !== typeof b) return false;
    if (typeof a !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!deepEqual(a[i], b[i])) return false;
        }
        return true;
    }
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
        if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
        if (!deepEqual(a[k], b[k])) return false;
    }
    return true;
}

/**
 * Parse minimal dot/bracket path grammar:
 *   path    := segment ( "." segment )*
 *   segment := key | key"[*]" | key"["index"]"
 */
function parsePath(pathStr) {
    if (typeof pathStr !== 'string' || !pathStr.trim()) {
        throw new Error('Path must be a non-empty string.');
    }
    const trimmed = pathStr.trim();
    if (trimmed.includes('..') || trimmed.includes('**')) {
        throw new Error(`Invalid path "${pathStr}": recursive descent is not supported.`);
    }
    const parts = trimmed.split('.');
    const segments = [];
    for (const part of parts) {
        const m = SEGMENT_RE.exec(part);
        if (!m) {
            throw new Error(`Invalid path segment "${part}" in path "${pathStr}". Expected key, key[*], or key[index].`);
        }
        const key = m[1];
        const bracket = m[2];
        segments.push({
            key,
            wildcard: bracket === '*',
            index: bracket !== undefined && bracket !== '*' ? parseInt(bracket, 10) : null
        });
    }
    return segments;
}

/**
 * Get a nested field value via dot path (e.g., "globalPosition.x" or "formation.shape").
 */
function getFieldValue(obj, fieldPath) {
    if (obj === null || obj === undefined) return undefined;
    if (Object.prototype.hasOwnProperty.call(obj, fieldPath)) {
        return obj[fieldPath];
    }
    const parts = String(fieldPath).split('.');
    let cur = obj;
    for (const p of parts) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
        cur = cur[p];
    }
    return cur;
}

function hasField(obj, fieldPath) {
    if (obj === null || obj === undefined || typeof obj !== 'object') return false;
    if (Object.prototype.hasOwnProperty.call(obj, fieldPath)) {
        return obj[fieldPath] !== undefined;
    }
    const parts = String(fieldPath).split('.');
    let cur = obj;
    for (let i = 0; i < parts.length; i++) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return false;
        if (!Object.prototype.hasOwnProperty.call(cur, parts[i])) return false;
        cur = cur[parts[i]];
    }
    return cur !== undefined;
}

/**
 * Determine if a position value on a node is spatially valid.
 * Offline map-baked `<MAP_UNIT>++...` entries at (0,0,0) are marked positionKnown = false.
 */
function isPositionKnown(node, posVal, offlineMission = true) {
    if (!posVal || typeof posVal !== 'object') return false;
    const x = posVal.x;
    const z = posVal.z;
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof z !== 'number' || !Number.isFinite(z)) {
        return false;
    }
    if (offlineMission && node && typeof node === 'object') {
        const uName = node.UniqueName || node.uniqueName || '';
        if (typeof uName === 'string' && uName.startsWith('<MAP_UNIT>') && x === 0 && z === 0 && (posVal.y ?? 0) === 0) {
            return false;
        }
    }
    return true;
}

function distanceXZ(posA, posB) {
    const dx = posA.x - posB.x;
    const dz = posA.z - posB.z;
    return Math.hypot(dx, dz);
}

/**
 * Resolve a path against a root document into concrete node entries:
 *   { value, parent, propKey, path, rootKey, category }
 */
function resolvePathEntries(root, pathStr, options = {}) {
    const segments = parsePath(pathStr);
    const entityCategories = options.entityCategories || ENTITY_CATEGORIES;
    const supportVirtualEntities = options.supportVirtualEntities !== false;

    let isCollection = segments.some((s) => s.wildcard);
    let current = [];

    // Step 0: handle virtual "entities" root spanning all 8 ENTITY_CATEGORIES
    const first = segments[0];
    let startIdx = 0;

    if (
        supportVirtualEntities &&
        first.key === 'entities' &&
        root &&
        typeof root === 'object' &&
        !Object.prototype.hasOwnProperty.call(root, 'entities')
    ) {
        startIdx = 1;
        if (first.wildcard || first.index === null) {
            isCollection = true;
            for (const cat of entityCategories) {
                const list = Array.isArray(root[cat]) ? root[cat] : [];
                for (let i = 0; i < list.length; i++) {
                    current.push({
                        value: list[i],
                        parent: list,
                        propKey: i,
                        path: `${cat}[${i}]`,
                        rootKey: cat,
                        category: cat
                    });
                }
            }
        } else {
            // entities[index]
            let seen = 0;
            let found = null;
            for (const cat of entityCategories) {
                const list = Array.isArray(root[cat]) ? root[cat] : [];
                if (first.index < seen + list.length) {
                    const localIdx = first.index - seen;
                    found = {
                        value: list[localIdx],
                        parent: list,
                        propKey: localIdx,
                        path: `${cat}[${localIdx}]`,
                        rootKey: cat,
                        category: cat
                    };
                    break;
                }
                seen += list.length;
            }
            if (found) current.push(found);
        }
    } else {
        current = [{
            value: root,
            parent: null,
            propKey: null,
            path: '',
            rootKey: first.key,
            category: entityCategories.includes(first.key) ? first.key : null
        }];
    }

    for (let sIdx = startIdx; sIdx < segments.length; sIdx++) {
        const seg = segments[sIdx];
        const next = [];
        for (const entry of current) {
            const curVal = entry.value;
            if (curVal === null || curVal === undefined || typeof curVal !== 'object') continue;
            if (!Object.prototype.hasOwnProperty.call(curVal, seg.key)) continue;

            const child = curVal[seg.key];
            const basePath = entry.path ? `${entry.path}.${seg.key}` : seg.key;
            const rootKey = sIdx === 0 ? seg.key : entry.rootKey;
            const category = sIdx === 0 && entityCategories.includes(seg.key) ? seg.key : entry.category;

            if (seg.wildcard) {
                if (Array.isArray(child)) {
                    for (let i = 0; i < child.length; i++) {
                        next.push({
                            value: child[i],
                            parent: child,
                            propKey: i,
                            path: `${basePath}[${i}]`,
                            rootKey,
                            category
                        });
                    }
                }
            } else if (seg.index !== null) {
                if (Array.isArray(child) && seg.index >= 0 && seg.index < child.length) {
                    next.push({
                        value: child[seg.index],
                        parent: child,
                        propKey: seg.index,
                        path: `${basePath}[${seg.index}]`,
                        rootKey,
                        category
                    });
                }
            } else {
                next.push({
                    value: child,
                    parent: curVal,
                    propKey: seg.key,
                    path: basePath,
                    rootKey,
                    category
                });
            }
        }
        current = next;
    }

    // If path had no wildcard but resolved to a single array (e.g. "buildings"), treat as collection item-by-item
    if (!isCollection && current.length === 1 && Array.isArray(current[0].value)) {
        const arrEntry = current[0];
        isCollection = true;
        current = arrEntry.value.map((val, i) => ({
            value: val,
            parent: arrEntry.value,
            propKey: i,
            path: `${arrEntry.path}[${i}]`,
            rootKey: arrEntry.rootKey,
            category: arrEntry.category
        }));
    }

    return { isCollection, entries: current, segments };
}

function isOperatorObject(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    const keys = Object.keys(obj);
    return keys.length > 0 && keys.every((k) => k.startsWith('$'));
}

function evaluateFieldCondition(node, fieldValue, fieldPresent, cond, ctx) {
    if (isOperatorObject(cond)) {
        for (const [op, expected] of Object.entries(cond)) {
            if (!OPERATOR_KEYS.has(op)) {
                throw new Error(`Unsupported query operator "${op}".`);
            }
            switch (op) {
                case '$eq':
                    if (!deepEqual(fieldValue, expected)) return false;
                    break;
                case '$ne':
                    if (deepEqual(fieldValue, expected)) return false;
                    break;
                case '$in':
                    if (!Array.isArray(expected)) throw new Error('$in expects an array.');
                    if (!expected.some((e) => deepEqual(fieldValue, e))) return false;
                    break;
                case '$nin':
                    if (!Array.isArray(expected)) throw new Error('$nin expects an array.');
                    if (expected.some((e) => deepEqual(fieldValue, e))) return false;
                    break;
                case '$regex': {
                    if (typeof fieldValue !== 'string') return false;
                    const re = new RegExp(expected, 'i');
                    if (!re.test(fieldValue)) return false;
                    break;
                }
                case '$notRegex': {
                    if (typeof fieldValue !== 'string') break; // non-string does not match regex
                    const re = new RegExp(expected, 'i');
                    if (re.test(fieldValue)) return false;
                    break;
                }
                case '$exists':
                    if (Boolean(expected) !== Boolean(fieldPresent)) return false;
                    break;
                case '$null': {
                    const isNull = fieldValue === null || fieldValue === undefined;
                    if (Boolean(expected) !== isNull) return false;
                    break;
                }
                case '$gt':
                    if (typeof fieldValue !== 'number' || !Number.isFinite(fieldValue) || !(fieldValue > expected)) return false;
                    break;
                case '$gte':
                    if (typeof fieldValue !== 'number' || !Number.isFinite(fieldValue) || !(fieldValue >= expected)) return false;
                    break;
                case '$lt':
                    if (typeof fieldValue !== 'number' || !Number.isFinite(fieldValue) || !(fieldValue < expected)) return false;
                    break;
                case '$lte':
                    if (typeof fieldValue !== 'number' || !Number.isFinite(fieldValue) || !(fieldValue <= expected)) return false;
                    break;
                case '$within': {
                    if (!expected || !expected.center || typeof expected.radius !== 'number') {
                        throw new Error('$within expects { center: { x, z }, radius: number }.');
                    }
                    if (!isPositionKnown(node, fieldValue, ctx.offlineMission)) {
                        ctx.positionUnknownTriggered = true;
                        return false;
                    }
                    if (distanceXZ(fieldValue, expected.center) > expected.radius) return false;
                    break;
                }
                case '$withinAny': {
                    if (!Array.isArray(expected)) {
                        throw new Error('$withinAny expects an array of { center: { x, z }, radius }.');
                    }
                    if (!isPositionKnown(node, fieldValue, ctx.offlineMission)) {
                        ctx.positionUnknownTriggered = true;
                        return false;
                    }
                    const insideAny = expected.some(
                        (circle) => circle && circle.center && typeof circle.radius === 'number' &&
                            distanceXZ(fieldValue, circle.center) <= circle.radius
                    );
                    if (!insideAny) return false;
                    break;
                }
                default:
                    throw new Error(`Unsupported operator "${op}".`);
            }
        }
        return true;
    }

    // Nested field map (not deep equality)
    if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
        if (!fieldValue || typeof fieldValue !== 'object' || Array.isArray(fieldValue)) return false;
        return matchesWhere(fieldValue, cond, ctx, node);
    }

    // Bare scalar/null/array equality
    return deepEqual(fieldValue, cond);
}

/**
 * Evaluate a `where` predicate against an item.
 */
function matchesWhere(item, where, ctx = { offlineMission: true }, rootNode = null) {
    if (!where || typeof where !== 'object') return true;
    const nodeForMeta = rootNode || item;

    for (const [key, cond] of Object.entries(where)) {
        if (key === '$and') {
            if (!Array.isArray(cond)) throw new Error('$and expects an array of predicates.');
            for (const sub of cond) {
                if (!matchesWhere(item, sub, ctx, nodeForMeta)) return false;
            }
        } else if (key === '$or') {
            if (!Array.isArray(cond)) throw new Error('$or expects an array of predicates.');
            const anyOk = cond.some((sub) => matchesWhere(item, sub, ctx, nodeForMeta));
            if (!anyOk) return false;
        } else if (key === '$not') {
            if (matchesWhere(item, cond, ctx, nodeForMeta)) return false;
        } else {
            const val = getFieldValue(item, key);
            const present = hasField(item, key);
            if (!evaluateFieldCondition(nodeForMeta, val, present, cond, ctx)) {
                return false;
            }
        }
    }
    return true;
}

/**
 * Evaluate a computed projection expression ($distanceXZ, $count, $first, $concat).
 */
function evaluateComputedExpr(item, expr, offlineMission) {
    if (!expr || typeof expr !== 'object') return expr;
    if (expr.$distanceXZ) {
        const { field = 'globalPosition', point } = expr.$distanceXZ;
        if (!point || typeof point.x !== 'number' || typeof point.z !== 'number') {
            throw new Error('$distanceXZ requires { field, point: { x, z } }.');
        }
        const pos = getFieldValue(item, field);
        if (!isPositionKnown(item, pos, offlineMission)) return null;
        return Math.round(distanceXZ(pos, point) * 100) / 100;
    }
    if (expr.$count) {
        const field = typeof expr.$count === 'string' ? expr.$count : expr.$count.field;
        const val = getFieldValue(item, field);
        if (Array.isArray(val)) return val.length;
        if (val && typeof val === 'object') return Object.keys(val).length;
        return 0;
    }
    if (expr.$first) {
        const field = typeof expr.$first === 'string' ? expr.$first : expr.$first.field;
        const val = getFieldValue(item, field);
        return Array.isArray(val) && val.length > 0 ? deepClone(val[0]) : null;
    }
    if (expr.$concat) {
        const values = Array.isArray(expr.$concat) ? expr.$concat : expr.$concat.values;
        if (!Array.isArray(values)) throw new Error('$concat expects { values: [...] }.');
        return values
            .map((v) => {
                if (v && typeof v === 'object' && v.$field) {
                    const fv = getFieldValue(item, v.$field);
                    return fv === null || fv === undefined ? '' : String(fv);
                }
                return v === null || v === undefined ? '' : String(v);
            })
            .join('');
    }
    throw new Error(`Unsupported computed projection expression: ${JSON.stringify(expr)}`);
}

function projectItem(item, project, { offlineMission = true, extraMeta = null } = {}) {
    if (!project) {
        const cloned = deepClone(item);
        if (cloned && typeof cloned === 'object' && !Array.isArray(cloned)) {
            if (extraMeta) Object.assign(cloned, extraMeta);
            if (offlineMission && cloned.globalPosition !== undefined && !isPositionKnown(cloned, cloned.globalPosition, true)) {
                cloned.positionKnown = false;
            }
        }
        return cloned;
    }

    const source = (item && typeof item === 'object' && !Array.isArray(item) && extraMeta)
        ? { ...item, ...extraMeta }
        : item;

    if (Array.isArray(project)) {
        const out = {};
        for (const field of project) {
            const val = getFieldValue(source, field);
            out[field] = val === undefined ? null : deepClone(val);
        }
        if (offlineMission && source && source.globalPosition !== undefined && !isPositionKnown(source, source.globalPosition, true)) {
            if (project.includes('globalPosition') || project.includes('positionKnown')) {
                out.positionKnown = false;
            }
        }
        return out;
    }

    if (typeof project === 'object') {
        const out = {};
        for (const [outKey, spec] of Object.entries(project)) {
            if (spec === 1 || spec === true) {
                const val = getFieldValue(source, outKey);
                out[outKey] = val === undefined ? null : deepClone(val);
            } else if (spec && typeof spec === 'object') {
                out[outKey] = evaluateComputedExpr(source, spec, offlineMission);
            }
        }
        return out;
    }

    throw new Error('project must be an array of field names or a projection object map.');
}

function compareValues(a, b, direction = 'asc') {
    const mult = direction === 'desc' ? -1 : 1;
    const aNil = a === null || a === undefined;
    const bNil = b === null || b === undefined;
    if (aNil && bNil) return 0;
    if (aNil) return 1; // nulls sort last
    if (bNil) return -1;
    if (typeof a === 'number' && typeof b === 'number') {
        return (a - b) * mult;
    }
    return String(a).localeCompare(String(b)) * mult;
}

/**
 * Execute a full Layer 1 query against a root document (mission JSON or live world snapshot).
 */
function executeQuery(root, {
    path: pathStr,
    where,
    project,
    sort,
    limit = 100,
    offset = 0,
    includeReferences = false
} = {}, options = {}) {
    const offlineMission = options.offlineMission !== false;
    const resolved = resolvePathEntries(root, pathStr, {
        entityCategories: options.entityCategories || ENTITY_CATEGORIES,
        supportVirtualEntities: options.supportVirtualEntities !== false
    });

    const isVirtualEntities = resolved.segments[0]?.key === 'entities' && !Object.prototype.hasOwnProperty.call(root || {}, 'entities');

    let positionUnknownCount = 0;
    const matched = [];

    for (const entry of resolved.entries) {
        const raw = entry.value;
        const viewObj = (isVirtualEntities && raw && typeof raw === 'object' && !Array.isArray(raw))
            ? { ...raw, _category: entry.category }
            : raw;

        const ctx = { offlineMission, positionUnknownTriggered: false };
        let ok = true;
        if (where) {
            if (viewObj !== null && typeof viewObj === 'object' && !Array.isArray(viewObj)) {
                ok = matchesWhere(viewObj, where, ctx);
            } else {
                // Scalar/array item: evaluate operator object directly or equality
                ok = evaluateFieldCondition(viewObj, viewObj, true, where, ctx);
            }
        }
        if (!ok) {
            if (ctx.positionUnknownTriggered) positionUnknownCount++;
            continue;
        }

        const extraMeta = isVirtualEntities ? { _category: entry.category } : null;
        const projected = projectItem(raw, project, { offlineMission, extraMeta });

        if (includeReferences && typeof options.findReferences === 'function' && raw && typeof raw === 'object' && raw.UniqueName) {
            const refKind = inferRefKindFromRootKey(entry.rootKey);
            if (refKind && projected && typeof projected === 'object' && !Array.isArray(projected)) {
                projected.referencedBy = options.findReferences(refKind, raw.UniqueName);
            }
        }

        matched.push({ raw: viewObj, projected });
    }

    // Sorting (supports raw fields or computed projected fields)
    if (Array.isArray(sort) && sort.length > 0) {
        matched.sort((a, b) => {
            for (const s of sort) {
                const field = typeof s === 'string' ? s : s.field;
                const dir = (typeof s === 'object' && s.direction) || 'asc';
                let va = a.projected && typeof a.projected === 'object' && Object.prototype.hasOwnProperty.call(a.projected, field)
                    ? a.projected[field]
                    : getFieldValue(a.raw, field);
                let vb = b.projected && typeof b.projected === 'object' && Object.prototype.hasOwnProperty.call(b.projected, field)
                    ? b.projected[field]
                    : getFieldValue(b.raw, field);
                const cmp = compareValues(va, vb, dir);
                if (cmp !== 0) return cmp;
            }
            return 0;
        });
    }

    if (!resolved.isCollection) {
        const single = matched.length > 0 ? matched[0].projected : null;
        return {
            total: matched.length,
            excluded: { positionUnknown: positionUnknownCount },
            item: single
        };
    }

    const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 100));
    const safeOffset = Math.max(0, Number(offset) || 0);
    const total = matched.length;
    const page = matched.slice(safeOffset, safeOffset + safeLimit).map((m) => m.projected);

    return {
        total,
        offset: safeOffset,
        limit: safeLimit,
        hasMore: safeOffset + page.length < total,
        excluded: { positionUnknown: positionUnknownCount },
        items: page
    };
}

function inferRefKindFromRootKey(rootKey) {
    if (ENTITY_CATEGORIES.includes(rootKey)) return 'entity';
    if (rootKey === 'objectives') return 'objective';
    if (rootKey === 'outcomes') return 'outcome';
    if (rootKey === 'airbases') return 'airbase';
    if (rootKey === 'unitGroups') return 'unitGroup';
    return null;
}

/**
 * Evaluate `expect` predicates (`count`, `every`, `some`, `none`, `containsAll`, `equals`)
 * against the result of `executeQuery`.
 */
function evaluateAssertion(queryResult, expect = {}, { offlineMission = true } = {}) {
    const failures = [];
    const isSingle = Object.prototype.hasOwnProperty.call(queryResult, 'item') && !Array.isArray(queryResult.items);
    const items = isSingle
        ? (queryResult.item !== null && queryResult.item !== undefined ? [queryResult.item] : [])
        : (Array.isArray(queryResult.items) ? queryResult.items : []);
    const totalCount = typeof queryResult.total === 'number' ? queryResult.total : items.length;

    const actual = { count: totalCount };

    if (expect.count !== undefined) {
        const cond = typeof expect.count === 'number' ? { $eq: expect.count } : expect.count;
        if (!evaluateFieldCondition(null, totalCount, true, cond, { offlineMission })) {
            failures.push(`Expected count matching ${JSON.stringify(expect.count)}, got ${totalCount}.`);
        }
    }

    if (expect.every !== undefined) {
        const failing = [];
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const ok = (it && typeof it === 'object' && !Array.isArray(it))
                ? matchesWhere(it, expect.every, { offlineMission })
                : evaluateFieldCondition(it, it, true, expect.every, { offlineMission });
            if (!ok) {
                failing.push(it?.UniqueName ?? it?.uniqueName ?? `index[${i}]`);
            }
        }
        if (failing.length > 0) {
            failures.push(`Expected every item to satisfy ${JSON.stringify(expect.every)}, failed for ${failing.length} item(s): ${failing.slice(0, 10).join(', ')}.`);
        }
    }

    if (expect.some !== undefined) {
        const anyOk = items.some((it) =>
            (it && typeof it === 'object' && !Array.isArray(it))
                ? matchesWhere(it, expect.some, { offlineMission })
                : evaluateFieldCondition(it, it, true, expect.some, { offlineMission })
        );
        if (!anyOk) {
            failures.push(`Expected at least one item to satisfy ${JSON.stringify(expect.some)}, but none matched (out of ${items.length}).`);
        }
    }

    if (expect.none !== undefined) {
        const violating = [];
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const hit = (it && typeof it === 'object' && !Array.isArray(it))
                ? matchesWhere(it, expect.none, { offlineMission })
                : evaluateFieldCondition(it, it, true, expect.none, { offlineMission });
            if (hit) {
                violating.push(it?.UniqueName ?? it?.uniqueName ?? `index[${i}]`);
            }
        }
        if (violating.length > 0) {
            failures.push(`Expected no item to satisfy ${JSON.stringify(expect.none)}, but ${violating.length} matched: ${violating.slice(0, 10).join(', ')}.`);
        }
    }

    if (expect.containsAll !== undefined) {
        if (!Array.isArray(expect.containsAll)) {
            throw new Error('expect.containsAll must be an array.');
        }
        // Extract comparable tokens from items (supports scalars, single-field projections, UniqueName/uniqueName, or nested arrays like attachedBuildings)
        const pool = [];
        for (const it of items) {
            if (Array.isArray(it)) {
                pool.push(...it);
            } else if (it && typeof it === 'object') {
                const keys = Object.keys(it);
                if (keys.length === 1) {
                    const v = it[keys[0]];
                    if (Array.isArray(v)) pool.push(...v);
                    else pool.push(v);
                } else {
                    if (it.UniqueName !== undefined) pool.push(it.UniqueName);
                    if (it.uniqueName !== undefined) pool.push(it.uniqueName);
                    if (Array.isArray(it.attachedBuildings)) pool.push(...it.attachedBuildings);
                }
            } else {
                pool.push(it);
            }
        }
        const missing = expect.containsAll.filter((req) => !pool.some((v) => deepEqual(v, req)));
        if (missing.length > 0) {
            actual.missing = missing;
            failures.push(`Expected result to contain all values; missing (${missing.length}): ${missing.slice(0, 15).join(', ')}.`);
        }
    }

    if (expect.equals !== undefined) {
        const target = isSingle ? queryResult.item : items;
        actual.value = target;
        if (!deepEqual(target, expect.equals)) {
            failures.push(`Expected strict equality with ${JSON.stringify(expect.equals)}, got ${JSON.stringify(target)}.`);
        }
    }

    return {
        passed: failures.length === 0,
        actual,
        failures
    };
}

module.exports = {
    parsePath,
    resolvePathEntries,
    matchesWhere,
    executeQuery,
    evaluateAssertion,
    isPositionKnown,
    getFieldValue,
    deepClone,
    deepEqual,
    inferRefKindFromRootKey
};
