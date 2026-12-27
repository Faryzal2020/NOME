// src/viewer/properties-panel.js - Single & multi-object properties UI, live gizmo syncing, and atomic saveChanges
import { THREE } from '../three-globals.js';
import { EntityNameService } from '../entity-name-service.js';
import {
    getEntityCategory,
    quaternionToEuler,
    eulerToQuaternion,
    normalizeAngle,
    getShortestAngleDelta
} from './viewer-state.js';
import { createObjectMesh, disposeObjectMesh } from './mesh-builder.js';
import { populateObjectList } from './selection-manager.js';
import { updateGizmos } from './tool-controller.js';

function renderCaptureSectionHTML(obj, category) {
    const isVehicle = category === 'vehicles' || category === 'vehicle';
    const defaultVal = isVehicle ? 1.0 : 0.0;

    const capStr = obj.CaptureStrength || { IsOverride: false, Value: defaultVal };
    const capDef = obj.CaptureDefense || { IsOverride: false, Value: defaultVal };

    return `
        <div class="property-group">
            <h3>Capture Strength & Defense</h3>
            <div class="space-y-2">
                <div class="flex items-center justify-between gap-2">
                    <label class="flex items-center gap-1 text-[10px] cursor-pointer">
                        <input type="checkbox" id="prop-cap-str-chk" ${capStr.IsOverride ? 'checked' : ''} onchange="document.getElementById('prop-cap-str-val').disabled = !this.checked">
                        <span>Str Override</span>
                    </label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs w-24" id="prop-cap-str-val"
                        value="${capStr.Value !== undefined ? capStr.Value : defaultVal}" ${!capStr.IsOverride ? 'disabled' : ''}>
                </div>
                <div class="flex items-center justify-between gap-2">
                    <label class="flex items-center gap-1 text-[10px] cursor-pointer">
                        <input type="checkbox" id="prop-cap-def-chk" ${capDef.IsOverride ? 'checked' : ''} onchange="document.getElementById('prop-cap-def-val').disabled = !this.checked">
                        <span>Def Override</span>
                    </label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs w-24" id="prop-cap-def-val"
                        value="${capDef.Value !== undefined ? capDef.Value : defaultVal}" ${!capDef.IsOverride ? 'disabled' : ''}>
                </div>
            </div>
        </div>
    `;
}

function renderCategorySectionHTML(obj, category) {
    const catalog = window.MISSION_CATALOG || {};

    if (category === 'aircraft') {
        const loadoutStr = typeof obj.savedLoadout === 'object' ? JSON.stringify(obj.savedLoadout) : (obj.savedLoadout || '');
        const knownLoadouts = (catalog.LOADOUTS && catalog.LOADOUTS[obj.type]) ? catalog.LOADOUTS[obj.type] : [];

        return `
            <div class="property-group">
                <h3>Aircraft Settings</h3>
                <div class="grid grid-cols-2 gap-2 mb-2">
                    <div class="property-field checkbox-field flex items-center gap-2 !mb-0">
                        <input type="checkbox" id="prop-playercontrolled" ${obj.playerControlled ? 'checked' : ''}>
                        <label class="property-label !mb-0">Player Ctrl</label>
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Priority</label>
                        <input type="number" class="property-input px-2 py-1 text-xs" id="prop-playerpriority" value="${obj.playerControlledPriority || 0}">
                    </div>
                </div>
                <div class="grid grid-cols-3 gap-2 mb-2">
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Skill (1-10)</label>
                        <input type="number" min="1" max="10" class="property-input px-2 py-1 text-xs" id="prop-skill" value="${obj.skill || 1}">
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Fuel (%)</label>
                        <input type="number" class="property-input px-2 py-1 text-xs" id="prop-fuel" value="${obj.fuel !== undefined ? obj.fuel : 100}">
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Livery ID</label>
                        <input type="text" class="property-input px-2 py-1 text-xs" id="prop-livery" value="${obj.livery || ''}">
                    </div>
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Loadout (Preset / JSON)</label>
                    ${knownLoadouts.length > 0 ? `
                        <select class="property-input px-2 py-1 text-[10px] mb-1" onchange="document.getElementById('prop-savedloadout').value = this.value">
                            <option value="">-- Select Preset --</option>
                            ${knownLoadouts.map((l, i) => `<option value="${l.replace(/"/g, '&quot;')}">Preset #${i + 1}</option>`).join('')}
                        </select>
                    ` : ''}
                    <input type="text" class="property-input px-2 py-1 text-xs font-mono" id="prop-savedloadout" value="${loadoutStr.replace(/"/g, '&quot;')}">
                </div>
            </div>
        `;
    }

    if (category === 'vehicles' || category === 'ships') {
        return `
            <div class="property-group">
                <h3>Unit AI & Movement</h3>
                <div class="grid grid-cols-2 gap-2">
                    <div class="property-field checkbox-field flex items-center gap-2 !mb-0">
                        <input type="checkbox" id="prop-holdposition" ${obj.holdPosition ? 'checked' : ''}>
                        <label class="property-label !mb-0">Hold Position</label>
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Skill (1-10)</label>
                        <input type="number" min="1" max="10" class="property-input px-2 py-1 text-xs" id="prop-skill" value="${obj.skill || 1}">
                    </div>
                </div>
            </div>
        `;
    }

    if (category === 'buildings') {
        const aircrafts = catalog.AIRCRAFTS || [];
        const vehicles = catalog.VEHICLES || [];
        const productionTypes = Array.from(new Set([...aircrafts, ...vehicles])).sort();
        const factOpt = obj.factoryOptions || {};

        return `
            <div class="property-group">
                <h3>Building Settings</h3>
                <div class="grid grid-cols-2 gap-2 mb-2">
                    <div class="property-field checkbox-field flex items-center gap-2 !mb-0">
                        <input type="checkbox" id="prop-capturable" ${obj.capturable ? 'checked' : ''}>
                        <label class="property-label !mb-0">Capturable</label>
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Airbase</label>
                        <input type="text" class="property-input px-2 py-1 text-xs" id="prop-airbase" value="${obj.Airbase || ''}" placeholder="e.g. Airbase Name">
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-2 mb-2">
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Production Type</label>
                        <input type="text" list="factory-type-list" class="property-input px-2 py-1 text-xs" id="prop-factory-type" value="${factOpt.productionType || ''}" placeholder="Aircraft/Vehicle or Custom...">
                        <datalist id="factory-type-list">
                            ${productionTypes.map(f => `<option value="${f}">`).join('')}
                        </datalist>
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Production Time (s)</label>
                        <input type="number" class="property-input px-2 py-1 text-xs" id="prop-factory-time" value="${factOpt.productionTime !== undefined ? factOpt.productionTime : 60}">
                    </div>
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Placement Offset</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-placementoffset" value="${obj.placementOffset || 0}">
                </div>
            </div>
        `;
    }

    if (category === 'missiles') {
        return `
            <div class="property-group">
                <h3>Missile Settings</h3>
                <div class="grid grid-cols-3 gap-2">
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Start Speed</label>
                        <input type="number" step="1" class="property-input px-2 py-1 text-xs" id="prop-startingspeed" value="${obj.startingSpeed || 0}">
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Target Unit</label>
                        <input type="text" class="property-input px-2 py-1 text-xs" id="prop-targetunit" value="${obj.targetUnitName || ''}">
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Guiding Unit</label>
                        <input type="text" class="property-input px-2 py-1 text-xs" id="prop-guidingunit" value="${obj.guidingUnit || ''}">
                    </div>
                </div>
            </div>
        `;
    }

    return '';
}

function renderWaypointsSectionHTML(obj, category) {
    if (category === 'scenery' || category === 'buildings' || category === 'containers') return '';

    const waypoints = Array.isArray(obj.waypoints) ? obj.waypoints : [];

    return `
        <div class="property-group">
            <div class="flex items-center justify-between mb-2">
                <h3 class="!mb-0">Waypoints (${waypoints.length})</h3>
                <button class="px-2 py-0.5 text-[10px] bg-green-600 hover:bg-green-500 text-white rounded" onclick="window.addWaypointToSelected()">+ Add</button>
            </div>
            <div id="waypoints-container" class="space-y-2 max-h-48 overflow-y-auto pr-1">
                ${waypoints.length === 0 ? '<div class="text-[10px] text-gray-400 italic">No waypoints set</div>' : ''}
                ${waypoints.map((wp, i) => `
                    <div class="waypoint-card p-2 bg-[#252526] border border-[#3c3c3c] rounded text-xs">
                        <div class="flex items-center justify-between mb-1">
                            <span class="font-bold text-[10px] text-blue-400">#${i + 1}</span>
                            <button class="text-red-400 hover:text-red-300 text-[10px]" onclick="window.removeWaypointFromSelected(${i})">🗑️ Delete</button>
                        </div>
                        <div class="grid grid-cols-4 gap-1">
                            <div>
                                <label class="text-[9px] text-gray-400">X</label>
                                <input type="number" step="1" class="wp-x property-input p-0.5 text-[10px]" value="${wp.x || 0}">
                            </div>
                            <div>
                                <label class="text-[9px] text-gray-400">Y</label>
                                <input type="number" step="1" class="wp-y property-input p-0.5 text-[10px]" value="${wp.y || 0}">
                            </div>
                            <div>
                                <label class="text-[9px] text-gray-400">Z</label>
                                <input type="number" step="1" class="wp-z property-input p-0.5 text-[10px]" value="${wp.z || 0}">
                            </div>
                            <div>
                                <label class="text-[9px] text-gray-400">Spd</label>
                                <input type="number" step="1" class="wp-speed property-input p-0.5 text-[10px]" value="${wp.speed || 0}">
                            </div>
                        </div>
                    </div>
                `).join('')}
            </div>
        </div>
    `;
}

export function openEntityIn2DEditor(uniqueName) {
    if (typeof window.syncMissionDataCategories === 'function') {
        window.syncMissionDataCategories(window.currentMission || window.missionData);
    }
    window.dispatchEvent(new CustomEvent('change-view', { detail: 'editor' }));
    setTimeout(() => {
        const searchInput = document.getElementById('entity-search');
        if (searchInput && uniqueName) {
            searchInput.value = uniqueName;
        }
        if (typeof window.refreshEntities === 'function') {
            window.refreshEntities({ pattern: uniqueName || '' });
        }
    }, 50);
}

export function updatePropertiesFormLive(obj) {
    if (!obj) return;
    const posX = document.getElementById('prop-pos-x');
    const posY = document.getElementById('prop-pos-y');
    const posZ = document.getElementById('prop-pos-z');
    if (posX) posX.value = obj.globalPosition.x.toFixed(1);
    if (posY) posY.value = obj.globalPosition.y.toFixed(1);
    if (posZ) posZ.value = obj.globalPosition.z.toFixed(1);

    const pitchEl = document.getElementById('prop-rot-pitch');
    const yawEl = document.getElementById('prop-rot-yaw');
    const rollEl = document.getElementById('prop-rot-roll');
    if (pitchEl && yawEl && rollEl) {
        const euler = quaternionToEuler(obj.rotation);
        pitchEl.value = normalizeAngle(euler.pitch).toFixed(2);
        yawEl.value = normalizeAngle(euler.yaw).toFixed(2);
        rollEl.value = normalizeAngle(euler.roll).toFixed(2);
    }
}

export function updateMultiLocationInputsLive(objects) {
    if (!Array.isArray(objects) || objects.length === 0) return;
    let sumX = 0, sumY = 0, sumZ = 0;
    objects.forEach(obj => {
        sumX += obj.globalPosition.x;
        sumY += obj.globalPosition.y;
        sumZ += obj.globalPosition.z;
    });
    const avgX = sumX / objects.length;
    const avgY = sumY / objects.length;
    const avgZ = sumZ / objects.length;

    const posX = document.getElementById('prop-pos-x');
    const posY = document.getElementById('prop-pos-y');
    const posZ = document.getElementById('prop-pos-z');
    if (posX) { posX.value = avgX.toFixed(1); posX.dataset.prevAvg = String(avgX); }
    if (posY) { posY.value = avgY.toFixed(1); posY.dataset.prevAvg = String(avgY); }
    if (posZ) { posZ.value = avgZ.toFixed(1); posZ.dataset.prevAvg = String(avgZ); }
}

export function showProperties(obj) {
    const noSel = document.getElementById('no-selection');
    if (noSel) noSel.style.display = 'none';
    const form = document.getElementById('properties-form');
    if (!form || !obj) return;
    form.style.display = 'block';

    const category = getEntityCategory(obj);
    const euler = quaternionToEuler(obj.rotation);
    const eulerDeg = {
        roll: normalizeAngle(euler.roll),
        pitch: normalizeAngle(euler.pitch),
        yaw: normalizeAngle(euler.yaw)
    };

    const parsed = EntityNameService.parseGroupName(obj.UniqueName);
    const isInGroup = parsed.groupName !== null;
    const safeEscapedName = (obj.UniqueName || '').replace(/'/g, "\\'");

    form.innerHTML = `
        <div class="property-group">
            <h3>Basic Info</h3>
            <div class="property-field !mb-2">
                <label class="property-label text-[10px]">Unique Name ${isInGroup ? `<span class="text-[#00d4ff] ml-1">(Group: g-${parsed.groupName})</span>` : ''}</label>
                <input type="text" class="property-input px-2 py-1 text-xs" id="prop-uniquename" value="${obj.UniqueName}">
            </div>
            <div class="grid grid-cols-2 gap-2">
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Type</label>
                    <input type="text" class="property-input px-2 py-1 text-xs" id="prop-type" value="${obj.type}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Faction</label>
                    <input type="text" class="property-input px-2 py-1 text-xs" id="prop-faction" value="${obj.faction || ''}">
                </div>
            </div>
        </div>

        <div class="property-group">
            <h3>Position</h3>
            <div class="grid grid-cols-3 gap-2">
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">X</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-x" value="${obj.globalPosition.x}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Y</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-y" value="${obj.globalPosition.y}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Z</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-z" value="${obj.globalPosition.z}">
                </div>
            </div>
        </div>

        <div class="property-group">
            <h3>Rotation (Euler)</h3>
            <div class="grid grid-cols-3 gap-2 mb-2">
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Roll</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-roll" value="${eulerDeg.roll.toFixed(2)}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Pitch</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-pitch" value="${eulerDeg.pitch.toFixed(2)}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Yaw</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-yaw" value="${eulerDeg.yaw.toFixed(2)}">
                </div>
            </div>
            <div class="property-field !mb-0">
                <label class="property-label text-[10px]">Quaternion (Read-Only)</label>
                <input type="text" class="property-input px-2 py-1 text-[10px] font-mono text-[var(--text-muted)]" disabled
                    value="x:${obj.rotation.x.toFixed(4)} y:${obj.rotation.y.toFixed(4)} z:${obj.rotation.z.toFixed(4)} w:${obj.rotation.w.toFixed(4)}">
            </div>
        </div>

        <div class="property-group">
            <h3>Options</h3>
            <div class="grid grid-cols-2 gap-2">
                <div class="property-field checkbox-field flex items-center gap-2 !mb-0">
                    <input type="checkbox" id="prop-indestructible" ${obj.indestructible ? 'checked' : ''}>
                    <label class="property-label !mb-0" style="margin: 0;">Indestructible</label>
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Spawn Timing</label>
                    <input type="text" class="property-input px-2 py-1 text-xs" id="prop-spawntiming" value="${obj.spawnTiming || ''}">
                </div>
            </div>
        </div>

        ${renderCaptureSectionHTML(obj, category)}
        ${renderCategorySectionHTML(obj, category)}
        ${renderWaypointsSectionHTML(obj, category)}

        <div class="property-group">
            <h3>Actions</h3>
            <div class="grid grid-cols-2 gap-2 mb-2">
                <button class="save-btn text-[11px] py-1.5 px-2" style="background: #00bcd4;" onclick="handleBatchExtend()">🔁 Extend</button>
                ${isInGroup ? '<button class="save-btn text-[11px] py-1.5 px-2" style="background: #00acc1;" onclick="handleBatchGroupExtend()">🔁 Group Ext</button>' : ''}
                <button class="save-btn text-[11px] py-1.5 px-2 ${!isInGroup ? 'col-span-2' : ''}" style="background: #2196F3;" onclick="handleExtendWithPitch()">Extend with Pitch</button>
                <button class="save-btn text-[11px] py-1.5 px-2" style="background: #ff4444;" onclick="handleDeleteObject()">🗑️ Delete</button>
                ${isInGroup ? '<button class="save-btn text-[11px] py-1.5 px-2" style="background: #ff6600;" onclick="handleDeleteGroup()">🗑️ Group</button>' : ''}
                <button class="save-btn text-[11px] py-1.5 px-2" style="background: #44aa44;" onclick="openChangeGroupFromUI()">📁 ${isInGroup ? 'Change Group' : 'Add to Group'}</button>
                ${isInGroup ? '<button class="save-btn text-[11px] py-1.5 px-2" style="background: #e67e22;" onclick="handleRemoveFromGroup()">Ungroup</button>' : ''}
                ${isInGroup ? `<button class="save-btn text-[11px] py-1.5 px-2 font-bold truncate" style="background: #00d4ff; color: #000;" title="Select Group (${parsed.groupName})" onclick="handleSelectGroup()">🎯 Select Group</button>` : ''}
                ${isInGroup ? '<button class="save-btn text-[11px] py-1.5 px-2" style="background: #9b59b6;" onclick="openRenameGroupFromUI()">🏷️ Rename Group</button>' : ''}
            </div>
        </div>

        <div class="flex gap-2">
            <button type="button" class="btn-secondary text-xs py-1.5 px-2 text-center flex-1" onclick="window.openEntityIn2DEditor('${safeEscapedName}')" title="Jump to 2D Mission Logic Editor for this entity">📋 Logic</button>
            <button type="button" class="btn-primary text-xs py-1.5 px-2 flex-1" onclick="saveChanges()">Update Mem</button>
        </div>
    `;
}

export function showMultiProperties(objects) {
    const noSel = document.getElementById('no-selection');
    if (noSel) noSel.style.display = 'none';
    const form = document.getElementById('properties-form');
    if (!form) return;
    form.style.display = 'block';

    let sumX = 0, sumY = 0, sumZ = 0;
    objects.forEach(obj => {
        sumX += obj.globalPosition.x;
        sumY += obj.globalPosition.y;
        sumZ += obj.globalPosition.z;
    });
    const rawAvgX = sumX / objects.length;
    const rawAvgY = sumY / objects.length;
    const rawAvgZ = sumZ / objects.length;

    const avgX = rawAvgX.toFixed(1);
    const avgY = rawAvgY.toFixed(1);
    const avgZ = rawAvgZ.toFixed(1);

    const hasAnyGroup = objects.some(o => o && EntityNameService.parseGroupName(o.UniqueName).groupName !== null);

    form.innerHTML = `
        <div class="property-group">
            <div class="flex justify-between items-center mb-2">
                <h3 class="!mb-0">Multi-Selection</h3>
                <span class="text-[12px] text-[#00d4ff] font-bold">${objects.length} Objects</span>
            </div>
            <div class="text-[11px] text-[var(--text-muted)] leading-tight">
                Move & Rotate tools pivot around the average coordinate.
            </div>
        </div>

        <div class="property-group">
            <h3>Average Center Location</h3>
            <div class="grid grid-cols-3 gap-2">
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">X</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-x" value="${avgX}" data-prev-avg="${rawAvgX}" onchange="handleMultiLocationChange()" onkeydown="if(event.key==='Enter'){handleMultiLocationChange();this.blur();}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Y</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-y" value="${avgY}" data-prev-avg="${rawAvgY}" onchange="handleMultiLocationChange()" onkeydown="if(event.key==='Enter'){handleMultiLocationChange();this.blur();}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Z</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-z" value="${avgZ}" data-prev-avg="${rawAvgZ}" onchange="handleMultiLocationChange()" onkeydown="if(event.key==='Enter'){handleMultiLocationChange();this.blur();}">
                </div>
            </div>
            <button class="save-btn text-xs py-1.5 mt-2 w-full" style="background: #2196F3;" onclick="handleMultiLocationChange()">Update Location (Memory)</button>
        </div>

        <div class="property-group">
            <h3>Group Rotation (Euler)</h3>
            <div class="grid grid-cols-3 gap-2 mb-2">
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Roll</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-roll" value="0.0" data-prev-val="0" onchange="handleMultiRotationChange()" onkeydown="if(event.key==='Enter'){handleMultiRotationChange();this.blur();}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Pitch</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-pitch" value="0.0" data-prev-val="0" onchange="handleMultiRotationChange()" onkeydown="if(event.key==='Enter'){handleMultiRotationChange();this.blur();}">
                </div>
                <div class="property-field !mb-0">
                    <label class="property-label text-[10px]">Yaw</label>
                    <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-yaw" value="0.0" data-prev-val="0" onchange="handleMultiRotationChange()" onkeydown="if(event.key==='Enter'){handleMultiRotationChange();this.blur();}">
                </div>
            </div>
            <button class="save-btn text-xs py-1.5 w-full" style="background: #9b59b6;" onclick="handleMultiRotationChange()">Rotate Group (Memory)</button>
        </div>

        <div class="property-group">
            <h3>Selected Objects</h3>
            <div class="max-h-[100px] overflow-y-auto bg-[rgba(0,0,0,0.3)] border border-[#0f3460] rounded p-1 custom-scrollbar">
                ${objects.map(o => `<div class="text-[10px] py-[2px] px-1 text-[#00d4ff] truncate" title="${o.UniqueName}">• ${o.UniqueName} <span class="text-[var(--text-muted)]">(${o.type})</span></div>`).join('')}
            </div>
        </div>

        <div class="property-group">
            <h3>Actions</h3>
            <div class="grid grid-cols-2 gap-2 mb-2">
                <button class="save-btn text-[11px] py-1.5 px-2" style="background: #44aa44;" onclick="handleDuplicateSelectedObjects()">📋 Duplicate (${objects.length})</button>
                <button class="save-btn text-[11px] py-1.5 px-2" style="background: #ff4444;" onclick="handleDeleteSelectedObjects()">🗑️ Delete (${objects.length})</button>
                ${hasAnyGroup ? '<button class="save-btn text-[11px] py-1.5 px-2" style="background: #9b59b6;" onclick="handleRenameGroupMulti()">🏷️ Rename Group</button>' : ''}
                <button class="save-btn text-[11px] py-1.5 px-2" style="background: #8e44ad;" onclick="handleChangeGroupMulti()">📁 Change Group</button>
                <button class="save-btn text-[11px] py-1.5 px-2" style="background: #e67e22;" onclick="handleSaveAsPrefabMulti()">💾 Save as Prefab</button>
                <button class="save-btn text-[11px] py-1.5 px-2" style="background: #2196F3;" onclick="handleExtendWithPitchMulti()">📐 Extend Pitch (${objects.filter(o => o.type === 'Platform_flat').length})</button>
            </div>
            <button class="btn-secondary w-full text-xs py-1.5" onclick="window.selectObject(null, false)">Clear Selection</button>
        </div>
    `;
}

export function saveChanges(silent = false) {
    const selectedObject = window.selectedObject;
    if (!selectedObject) return false;

    // Guard: only valid in single-object properties view
    const uniqueNameInput = document.getElementById('prop-uniquename');
    if (!uniqueNameInput) return false;

    try {
        const category = getEntityCategory(selectedObject);
        const isVehicle = category === 'vehicles' || category === 'vehicle';
        const defaultCapVal = isVehicle ? 1.0 : 0.0;

        // 1. Validate & atomically rename UniqueName if changed
        const oldName = selectedObject.UniqueName;
        const proposedName = EntityNameService.sanitizeUniqueName(uniqueNameInput.value);
        if (!proposedName) {
            if (typeof window.showNotification === 'function') {
                window.showNotification('Unique Name cannot be empty.', 'error');
            }
            uniqueNameInput.value = oldName;
            return false;
        }

        if (proposedName !== oldName) {
            const allObjs = Array.isArray(window.sceneryObjects) ? window.sceneryObjects : [];
            const collision = allObjs.some(o => o !== selectedObject && o.UniqueName === proposedName);
            if (collision) {
                if (typeof window.showNotification === 'function') {
                    window.showNotification(`Unique Name "${proposedName}" already exists in mission.`, 'error');
                }
                uniqueNameInput.value = oldName;
                return false;
            }
            EntityNameService.renameObjectInScene(selectedObject, proposedName, allObjs, window.objectMeshes);
        }

        // 2. Rotation
        const pitchInput = document.getElementById('prop-rot-pitch');
        const yawInput = document.getElementById('prop-rot-yaw');
        const rollInput = document.getElementById('prop-rot-roll');

        const pitch = pitchInput ? parseFloat(pitchInput.value) || 0 : 0;
        const yaw = yawInput ? parseFloat(yawInput.value) || 0 : 0;
        const roll = rollInput ? parseFloat(rollInput.value) || 0 : 0;
        const quat = eulerToQuaternion(pitch, yaw, roll);
        selectedObject.rotation = quat;

        // 3. Basic & Position fields
        const oldType = selectedObject.type;
        const typeInput = document.getElementById('prop-type');
        if (typeInput && typeInput.value.trim()) selectedObject.type = typeInput.value.trim();

        const factionInput = document.getElementById('prop-faction');
        if (factionInput) selectedObject.faction = factionInput.value;

        const posXInput = document.getElementById('prop-pos-x');
        if (posXInput && !isNaN(parseFloat(posXInput.value))) selectedObject.globalPosition.x = parseFloat(posXInput.value);

        const posYInput = document.getElementById('prop-pos-y');
        if (posYInput && !isNaN(parseFloat(posYInput.value))) selectedObject.globalPosition.y = parseFloat(posYInput.value);

        const posZInput = document.getElementById('prop-pos-z');
        if (posZInput && !isNaN(parseFloat(posZInput.value))) selectedObject.globalPosition.z = parseFloat(posZInput.value);

        const indestructibleInput = document.getElementById('prop-indestructible');
        if (indestructibleInput) selectedObject.indestructible = indestructibleInput.checked;

        const spawnTimingInput = document.getElementById('prop-spawntiming');
        if (spawnTimingInput) selectedObject.spawnTiming = spawnTimingInput.value;

        // 4. Capture Overrides
        const capStrChk = document.getElementById('prop-cap-str-chk');
        if (capStrChk) {
            const strVal = parseFloat(document.getElementById('prop-cap-str-val')?.value);
            selectedObject.CaptureStrength = {
                IsOverride: capStrChk.checked,
                Value: !isNaN(strVal) ? strVal : defaultCapVal
            };
        }

        const capDefChk = document.getElementById('prop-cap-def-chk');
        if (capDefChk) {
            const defVal = parseFloat(document.getElementById('prop-cap-def-val')?.value);
            selectedObject.CaptureDefense = {
                IsOverride: capDefChk.checked,
                Value: !isNaN(defVal) ? defVal : defaultCapVal
            };
        }

        // 5. Category-specific properties
        if (category === 'aircraft') {
            selectedObject.playerControlled = document.getElementById('prop-playercontrolled')?.checked || false;
            selectedObject.playerControlledPriority = parseInt(document.getElementById('prop-playerpriority')?.value) || 0;
            selectedObject.skill = parseFloat(document.getElementById('prop-skill')?.value) || 1;
            const fuelEl = document.getElementById('prop-fuel');
            if (fuelEl) selectedObject.fuel = parseFloat(fuelEl.value);
            const liveryEl = document.getElementById('prop-livery');
            if (liveryEl) selectedObject.livery = liveryEl.value;
            const loadoutEl = document.getElementById('prop-savedloadout');
            if (loadoutEl) {
                try {
                    selectedObject.savedLoadout = JSON.parse(loadoutEl.value);
                } catch (e) {
                    selectedObject.savedLoadout = loadoutEl.value;
                }
            }
        } else if (category === 'vehicles' || category === 'ships') {
            selectedObject.holdPosition = document.getElementById('prop-holdposition')?.checked || false;
            selectedObject.skill = parseFloat(document.getElementById('prop-skill')?.value) || 1;
        } else if (category === 'buildings') {
            const capEl = document.getElementById('prop-capturable');
            if (capEl) selectedObject.capturable = capEl.checked;
            const abEl = document.getElementById('prop-airbase');
            if (abEl) selectedObject.Airbase = abEl.value;

            const prodType = document.getElementById('prop-factory-type')?.value;
            const prodTime = parseFloat(document.getElementById('prop-factory-time')?.value);
            if (prodType || !isNaN(prodTime)) {
                selectedObject.factoryOptions = {
                    productionType: prodType || '',
                    productionTime: !isNaN(prodTime) ? prodTime : 60
                };
            }
            const offsetEl = document.getElementById('prop-placementoffset');
            if (offsetEl) selectedObject.placementOffset = parseFloat(offsetEl.value) || 0;
        } else if (category === 'missiles') {
            const spdEl = document.getElementById('prop-startingspeed');
            if (spdEl) selectedObject.startingSpeed = parseFloat(spdEl.value) || 0;
            const tgtEl = document.getElementById('prop-targetunit');
            if (tgtEl) selectedObject.targetUnitName = tgtEl.value;
            const guideEl = document.getElementById('prop-guidingunit');
            if (guideEl) selectedObject.guidingUnit = guideEl.value;
        }

        // 6. Waypoints
        const wpCards = document.querySelectorAll('.waypoint-card');
        if (wpCards.length > 0) {
            const updatedWps = [];
            wpCards.forEach((card, idx) => {
                const x = parseFloat(card.querySelector('.wp-x')?.value) || 0;
                const y = parseFloat(card.querySelector('.wp-y')?.value) || 0;
                const z = parseFloat(card.querySelector('.wp-z')?.value) || 0;
                const speed = parseFloat(card.querySelector('.wp-speed')?.value) || 0;
                const orig = (selectedObject.waypoints && selectedObject.waypoints[idx]) ? selectedObject.waypoints[idx] : {};
                updatedWps.push({ ...orig, x, y, z, speed });
            });
            selectedObject.waypoints = updatedWps;
        }

        // 7. Update or rebuild 3D mesh
        if (window.objectMeshes) {
            let mesh = window.objectMeshes.get(selectedObject.UniqueName);
            if (selectedObject.type !== oldType && window.scene) {
                if (mesh) {
                    window.scene.remove(mesh);
                    disposeObjectMesh(mesh);
                }
                mesh = createObjectMesh(selectedObject);
                if (mesh) {
                    mesh.traverse(child => {
                        if (child.isMesh && child.material) {
                            child.material.emissiveIntensity = 0.8;
                            child.material.opacity = 1.0;
                        }
                    });
                    window.scene.add(mesh);
                    window.objectMeshes.set(selectedObject.UniqueName, mesh);
                }
            } else if (mesh) {
                mesh.position.set(
                    -selectedObject.globalPosition.x,
                    selectedObject.globalPosition.y,
                    selectedObject.globalPosition.z
                );
                mesh.quaternion.copy(new THREE.Quaternion(quat.x, -quat.y, -quat.z, quat.w));
            }
        }

        // 8. Refresh list, properties, gizmos, and history
        populateObjectList(window.sceneryObjects);
        showProperties(selectedObject);
        updateGizmos();

        if (typeof window.takeSnapshot === 'function') {
            window.takeSnapshot('[3D] Edited ' + selectedObject.UniqueName);
        }
        if (typeof window.markDirty === 'function') window.markDirty();

        if (!silent && typeof window.showNotification === 'function') {
            window.showNotification(`Updated "${selectedObject.UniqueName}" in memory. Click Save (💾) to write to disk.`, 'success');
        }
        return true;
    } catch (error) {
        console.error('Error saving changes:', error);
        if (typeof window.showNotification === 'function') {
            window.showNotification('Error saving changes: ' + error.message, 'error');
        }
        return false;
    }
}

export function handleMultiLocationChange() {
    if (!Array.isArray(window.selectedObjects) || window.selectedObjects.length === 0) return;

    const inputX = document.getElementById('prop-pos-x');
    const inputY = document.getElementById('prop-pos-y');
    const inputZ = document.getElementById('prop-pos-z');
    if (!inputX || !inputY || !inputZ) return;

    const newX = parseFloat(inputX.value);
    const newY = parseFloat(inputY.value);
    const newZ = parseFloat(inputZ.value);

    const prevX = parseFloat(inputX.dataset ? inputX.dataset.prevAvg : inputX.getAttribute('data-prev-avg'));
    const prevY = parseFloat(inputY.dataset ? inputY.dataset.prevAvg : inputY.getAttribute('data-prev-avg'));
    const prevZ = parseFloat(inputZ.dataset ? inputZ.dataset.prevAvg : inputZ.getAttribute('data-prev-avg'));

    if (isNaN(newX) || isNaN(newY) || isNaN(newZ) || isNaN(prevX) || isNaN(prevY) || isNaN(prevZ)) return;

    const deltaX = newX - prevX;
    const deltaY = newY - prevY;
    const deltaZ = newZ - prevZ;

    if (Math.abs(deltaX) < 0.0001 && Math.abs(deltaY) < 0.0001 && Math.abs(deltaZ) < 0.0001) return;

    window.selectedObjects.forEach(obj => {
        obj.globalPosition.x += deltaX;
        obj.globalPosition.y += deltaY;
        obj.globalPosition.z += deltaZ;

        const mesh = window.objectMeshes ? window.objectMeshes.get(obj.UniqueName) : null;
        if (mesh) {
            mesh.position.set(-obj.globalPosition.x, obj.globalPosition.y, obj.globalPosition.z);
        }
    });

    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Updated Location (${window.selectedObjects.length} objects)`);
    }
    updateGizmos();
    if (typeof window.markDirty === 'function') window.markDirty();
    populateObjectList(window.sceneryObjects);

    const activeId = document.activeElement ? document.activeElement.id : null;
    showMultiProperties(window.selectedObjects);

    if (activeId && ['prop-pos-x', 'prop-pos-y', 'prop-pos-z'].includes(activeId)) {
        const reFocused = document.getElementById(activeId);
        if (reFocused && typeof reFocused.focus === 'function') {
            reFocused.focus();
            if (typeof reFocused.select === 'function') reFocused.select();
        }
    }
}

export function handleMultiRotationChange() {
    if (!Array.isArray(window.selectedObjects) || window.selectedObjects.length === 0) return;

    const inputRoll = document.getElementById('prop-rot-roll');
    const inputPitch = document.getElementById('prop-rot-pitch');
    const inputYaw = document.getElementById('prop-rot-yaw');
    if (!inputRoll || !inputPitch || !inputYaw) return;

    const newRoll = parseFloat(inputRoll.value);
    const newPitch = parseFloat(inputPitch.value);
    const newYaw = parseFloat(inputYaw.value);

    const prevRoll = parseFloat(inputRoll.dataset ? inputRoll.dataset.prevVal : (inputRoll.getAttribute('data-prev-val') || '0'));
    const prevPitch = parseFloat(inputPitch.dataset ? inputPitch.dataset.prevVal : (inputPitch.getAttribute('data-prev-val') || '0'));
    const prevYaw = parseFloat(inputYaw.dataset ? inputYaw.dataset.prevVal : (inputYaw.getAttribute('data-prev-val') || '0'));

    if (isNaN(newRoll) || isNaN(newPitch) || isNaN(newYaw)) return;

    const deltaRoll = getShortestAngleDelta(newRoll, prevRoll);
    const deltaPitch = getShortestAngleDelta(newPitch, prevPitch);
    const deltaYaw = getShortestAngleDelta(newYaw, prevYaw);

    if (Math.abs(deltaRoll) < 0.0001 && Math.abs(deltaPitch) < 0.0001 && Math.abs(deltaYaw) < 0.0001) return;

    let sumX = 0, sumY = 0, sumZ = 0;
    window.selectedObjects.forEach(obj => {
        sumX += obj.globalPosition.x;
        sumY += obj.globalPosition.y;
        sumZ += obj.globalPosition.z;
    });
    const pivotCenter = new THREE.Vector3(
        -(sumX / window.selectedObjects.length),
        sumY / window.selectedObjects.length,
        sumZ / window.selectedObjects.length
    );

    const deltaQuatUnity = eulerToQuaternion(deltaPitch, deltaYaw, deltaRoll);
    const Q_pivot = new THREE.Quaternion(deltaQuatUnity.x, -deltaQuatUnity.y, -deltaQuatUnity.z, deltaQuatUnity.w);

    window.selectedObjects.forEach(obj => {
        const mesh = window.objectMeshes ? window.objectMeshes.get(obj.UniqueName) : null;
        const currentMeshPos = mesh ? mesh.position.clone() : new THREE.Vector3(-obj.globalPosition.x, obj.globalPosition.y, obj.globalPosition.z);
        const currentThreeQuat = mesh ? mesh.quaternion.clone() : new THREE.Quaternion(obj.rotation.x, -obj.rotation.y, -obj.rotation.z, obj.rotation.w);

        const newMeshPos = pivotCenter.clone().add(currentMeshPos.clone().sub(pivotCenter).applyQuaternion(Q_pivot));
        const newThreeQuat = Q_pivot.clone().multiply(currentThreeQuat);

        obj.globalPosition.x = -newMeshPos.x;
        obj.globalPosition.y = newMeshPos.y;
        obj.globalPosition.z = newMeshPos.z;
        obj.rotation = { x: newThreeQuat.x, y: -newThreeQuat.y, z: -newThreeQuat.z, w: newThreeQuat.w };

        if (mesh) {
            mesh.position.copy(newMeshPos);
            mesh.quaternion.copy(newThreeQuat);
        }
    });

    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Rotated ${window.selectedObjects.length} objects (Multi)`);
    }
    updateGizmos();
    if (typeof window.markDirty === 'function') window.markDirty();
    populateObjectList(window.sceneryObjects);

    const activeId = document.activeElement ? document.activeElement.id : null;
    showMultiProperties(window.selectedObjects);

    if (activeId && ['prop-rot-roll', 'prop-rot-pitch', 'prop-rot-yaw'].includes(activeId)) {
        const reFocused = document.getElementById(activeId);
        if (reFocused && typeof reFocused.focus === 'function') {
            reFocused.focus();
            if (typeof reFocused.select === 'function') reFocused.select();
        }
    }
}

export function addWaypointToSelected() {
    const selectedObject = window.selectedObject;
    if (!selectedObject) return;
    if (!Array.isArray(selectedObject.waypoints)) selectedObject.waypoints = [];
    selectedObject.waypoints.push({ x: 0, y: 0, z: 0, speed: 0 });
    showProperties(selectedObject);
    if (typeof window.markDirty === 'function') window.markDirty();
    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Added Waypoint to ${selectedObject.UniqueName}`);
    }
}

export function removeWaypointFromSelected(idx) {
    const selectedObject = window.selectedObject;
    if (!selectedObject || !Array.isArray(selectedObject.waypoints)) return;
    selectedObject.waypoints.splice(idx, 1);
    showProperties(selectedObject);
    if (typeof window.markDirty === 'function') window.markDirty();
    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Removed Waypoint from ${selectedObject.UniqueName}`);
    }
}

// Expose globally
window.showProperties = showProperties;
window.showMultiProperties = showMultiProperties;
window.updatePropertiesFormLive = updatePropertiesFormLive;
window.updateMultiLocationInputsLive = updateMultiLocationInputsLive;
window.saveChanges = saveChanges;
window.handleMultiLocationChange = handleMultiLocationChange;
window.handleMultiRotationChange = handleMultiRotationChange;
window.addWaypointToSelected = addWaypointToSelected;
window.removeWaypointFromSelected = removeWaypointFromSelected;
window.openEntityIn2DEditor = openEntityIn2DEditor;
