// src/viewer/modals/change-group.js - Change Group modal (moves ONLY selected objects to a new or existing group)
import { EntityNameService } from '../../entity-name-service.js';
import { injectModalStyles, showNotification } from './modal-styles.js';

export function createChangeGroupModalHTML() {
    if (document.getElementById('change-group-modal')) return;

    const modalHTML = `
        <div id="change-group-modal" class="rename-modal">
            <div class="rename-modal-content">
                <div class="rename-modal-header">
                    <h3>Change Group</h3>
                    <button class="rename-modal-close" onclick="window.closeChangeGroupModal()">×</button>
                </div>

                <div class="rename-modal-body">
                    <div id="change-modal-explanation" style="font-size: 12px; color: #ffb74d; background: rgba(255,183,77,0.1); border: 1px solid #e67e22; padding: 10px 12px; border-radius: 6px; margin-bottom: 15px; line-height: 1.4;">
                        ℹ️ Changes group for ONLY the selected object(s). Remaining objects in their original groups will not be changed.
                    </div>

                    <div class="rename-current-group" style="margin-bottom: 15px;">
                        <label>Selected Breakdown:</label>
                        <div id="change-modal-breakdown" style="font-size: 12px; color: #00d4ff; background: rgba(0,212,255,0.08); border: 1px solid #0f3460; padding: 8px 12px; border-radius: 6px;">
                            -
                        </div>
                    </div>

                    <div style="margin-bottom: 15px;">
                        <label style="display: block; font-size: 12px; color: #6a8caf; margin-bottom: 8px;">Target Group Action:</label>

                        <div style="margin-bottom: 10px; display: flex; align-items: center; gap: 8px;">
                            <input type="radio" id="change-target-radio-new" name="changeTargetGroup" value="new" checked onchange="window.onChangeGroupTargetModeChange()">
                            <label for="change-target-radio-new" style="color: #e0e0e0; font-size: 13px; cursor: pointer;">Create New Group</label>
                        </div>

                        <div class="rename-input-wrapper" style="margin-bottom: 12px; margin-left: 24px;">
                            <span class="rename-prefix">g-</span>
                            <input
                                type="text"
                                id="change-group-new-input"
                                placeholder="Enter new group name"
                                maxlength="50"
                                oninput="window.checkChangeGroupAvailability()"
                            />
                        </div>

                        <div style="margin-bottom: 10px; display: flex; align-items: center; gap: 8px;">
                            <input type="radio" id="change-target-radio-existing" name="changeTargetGroup" value="existing" onchange="window.onChangeGroupTargetModeChange()">
                            <label for="change-target-radio-existing" style="color: #e0e0e0; font-size: 13px; cursor: pointer;">Move to Existing Group</label>
                        </div>

                        <div style="margin-left: 24px;">
                            <select id="change-group-existing-select" style="width: 100%; padding: 10px; background: rgba(0,212,255,0.1); border: 2px solid #0f3460; border-radius: 6px; color: #00d4ff; font-family: monospace; font-size: 14px; outline: none;" disabled onchange="window.checkChangeGroupAvailability()">
                                <option value="">-- Select Existing Group --</option>
                            </select>
                        </div>
                    </div>

                    <div id="change-validation-message" class="rename-validation-message"></div>

                    <div class="rename-button-group">
                        <button id="change-check-btn" class="rename-btn rename-check-btn" onclick="window.checkChangeGroupAvailability()">
                            🔍 Check Availability
                        </button>
                        <button id="change-save-btn" class="rename-btn rename-save-btn" onclick="window.saveGroupChange()" disabled>
                            ✅ Move Objects
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    injectModalStyles();

    document.addEventListener('keydown', (e) => {
        const modal = document.getElementById('change-group-modal');
        if (!modal || modal.style.display !== 'flex') return;
        if (e.key === 'Escape') {
            closeChangeGroupModal();
        } else if (e.key === 'Enter') {
            const saveBtn = document.getElementById('change-save-btn');
            if (saveBtn && !saveBtn.disabled) {
                saveGroupChange();
            } else {
                checkChangeGroupAvailability();
            }
        }
    });
}

export function showChangeGroupModal(selectedObjects, allObjects, onSuccess) {
    const objs = Array.isArray(selectedObjects) ? selectedObjects : (selectedObjects ? [selectedObjects] : []);
    if (objs.length === 0) {
        showNotification('Please select objects first', 'error');
        return;
    }

    createChangeGroupModalHTML();

    const headerTitle = document.querySelector('#change-group-modal .rename-modal-header h3');
    if (headerTitle) headerTitle.textContent = `Change Group (${objs.length} Object${objs.length > 1 ? 's' : ''})`;

    const explanationEl = document.getElementById('change-modal-explanation');
    if (explanationEl) {
        explanationEl.textContent = `ℹ️ Changes group for ONLY the ${objs.length} selected object${objs.length > 1 ? 's' : ''}. Remaining objects in their original groups will not be changed.`;
    }

    const groupCounts = EntityNameService.getGroupObjectCounts(allObjects);
    const selectedGroupBreakdown = new Map();
    let ungroupedCount = 0;

    objs.forEach(o => {
        if (o && o.UniqueName) {
            const parsed = EntityNameService.parseGroupName(o.UniqueName);
            if (parsed.groupName) {
                selectedGroupBreakdown.set(parsed.groupName, (selectedGroupBreakdown.get(parsed.groupName) || 0) + 1);
            } else {
                ungroupedCount++;
            }
        }
    });

    const breakdownItems = [];
    selectedGroupBreakdown.forEach((count, gName) => {
        const total = groupCounts.get(gName) || count;
        breakdownItems.push(`<b>g-${gName}</b> (${count}/${total} selected)`);
    });
    if (ungroupedCount > 0) {
        breakdownItems.push(`<b>Ungrouped</b> (${ungroupedCount})`);
    }

    const breakdownEl = document.getElementById('change-modal-breakdown');
    if (breakdownEl) breakdownEl.innerHTML = breakdownItems.join(' • ');

    // Populate existing groups dropdown sorted alphabetically
    const existingSelect = document.getElementById('change-group-existing-select');
    if (existingSelect) {
        existingSelect.innerHTML = '<option value="">-- Select Existing Group --</option>';
        Array.from(groupCounts.entries())
            .sort((a, b) => a[0].localeCompare(b[0]))
            .forEach(([gName, count]) => {
                const opt = document.createElement('option');
                opt.value = gName;
                opt.textContent = `g-${gName} (${count} objects)`;
                existingSelect.appendChild(opt);
            });
    }

    const radioNew = document.getElementById('change-target-radio-new');
    const radioExisting = document.getElementById('change-target-radio-existing');
    if (radioNew) radioNew.checked = true;
    if (radioExisting) radioExisting.checked = false;

    const newInput = document.getElementById('change-group-new-input');
    if (newInput) {
        newInput.value = '';
        newInput.disabled = false;
    }
    if (existingSelect) existingSelect.disabled = true;

    const saveBtn = document.getElementById('change-save-btn');
    if (saveBtn) saveBtn.disabled = true;

    const msgEl = document.getElementById('change-validation-message');
    if (msgEl) {
        msgEl.textContent = 'ℹ️ Select "Create New Group" or choose an "Existing Group".';
        msgEl.className = 'rename-validation-message';
    }

    window.changeGroupContext = {
        selectedObjects: objs,
        allObjects,
        onSuccess
    };

    document.getElementById('change-group-modal').style.display = 'flex';
    if (newInput) newInput.focus();
}

export function onChangeGroupTargetModeChange() {
    const isNew = document.getElementById('change-target-radio-new')?.checked;
    const newInput = document.getElementById('change-group-new-input');
    const existingSelect = document.getElementById('change-group-existing-select');

    if (newInput) newInput.disabled = !isNew;
    if (existingSelect) existingSelect.disabled = isNew;

    checkChangeGroupAvailability();
}

export function closeChangeGroupModal() {
    const modal = document.getElementById('change-group-modal');
    if (modal) modal.style.display = 'none';
    window.changeGroupContext = null;
}

export function checkChangeGroupAvailability() {
    const context = window.changeGroupContext;
    if (!context) return false;

    const isNew = document.getElementById('change-target-radio-new')?.checked;
    const messageEl = document.getElementById('change-validation-message');
    const saveBtn = document.getElementById('change-save-btn');
    if (!messageEl || !saveBtn) return false;

    if (isNew) {
        const input = document.getElementById('change-group-new-input');
        const newGroupName = input ? input.value.trim() : '';

        const formatCheck = EntityNameService.validateGroupName(newGroupName);
        if (!formatCheck.valid) {
            messageEl.textContent = '❌ ' + formatCheck.message;
            messageEl.className = 'rename-validation-message error';
            saveBtn.disabled = true;
            return false;
        }

        const existingCounts = EntityNameService.getGroupObjectCounts(context.allObjects);
        if (existingCounts.has(newGroupName)) {
            messageEl.textContent = `❌ Group "g-${newGroupName}" already exists. Choose a new name or switch to "Move to Existing Group".`;
            messageEl.className = 'rename-validation-message error';
            saveBtn.disabled = true;
            return false;
        }

        messageEl.textContent = `✅ New group "g-${newGroupName}" ready for ${context.selectedObjects.length} object(s).`;
        messageEl.className = 'rename-validation-message success';
        saveBtn.disabled = false;
        return true;
    } else {
        const existingSelect = document.getElementById('change-group-existing-select');
        const selectedGroup = existingSelect ? existingSelect.value : '';

        if (!selectedGroup) {
            messageEl.textContent = '❌ Please select an existing group from the dropdown.';
            messageEl.className = 'rename-validation-message error';
            saveBtn.disabled = true;
            return false;
        }

        messageEl.textContent = `✅ Moving ${context.selectedObjects.length} object(s) into existing group "g-${selectedGroup}".`;
        messageEl.className = 'rename-validation-message success';
        saveBtn.disabled = false;
        return true;
    }
}

export function saveGroupChange() {
    const context = window.changeGroupContext;
    if (!context || !context.selectedObjects || context.selectedObjects.length === 0) return false;

    if (!checkChangeGroupAvailability()) return false;

    const isNew = document.getElementById('change-target-radio-new')?.checked;
    const targetGroupName = isNew
        ? (document.getElementById('change-group-new-input')?.value.trim() || '')
        : (document.getElementById('change-group-existing-select')?.value || '');

    const updated = EntityNameService.moveObjectsToGroupInScene(
        context.selectedObjects,
        targetGroupName,
        context.allObjects,
        typeof window !== 'undefined' ? window.objectMeshes : null
    );

    showNotification(`Moved ${updated.length} object(s) into group "g-${targetGroupName}"`, 'success');
    closeChangeGroupModal();

    if (context.onSuccess) context.onSuccess(targetGroupName, updated.length);

    if (typeof window.populateObjectList === 'function' && window.sceneryObjects) {
        window.populateObjectList(window.sceneryObjects);
    }
    if (context.selectedObjects.length === 1 && typeof window.selectObject === 'function') {
        window.selectObject(context.selectedObjects[0]);
    } else if (typeof window.showMultiProperties === 'function' && window.selectedObjects) {
        window.showMultiProperties(window.selectedObjects);
    }

    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Changed group of ${updated.length} object(s) to g-${targetGroupName}`);
    }
    if (typeof window.markDirty === 'function') window.markDirty();
    return true;
}

if (typeof window !== 'undefined') {
    window.createChangeGroupModalHTML = createChangeGroupModalHTML;
    window.showChangeGroupModal = showChangeGroupModal;
    window.onChangeGroupTargetModeChange = onChangeGroupTargetModeChange;
    window.closeChangeGroupModal = closeChangeGroupModal;
    window.checkChangeGroupAvailability = checkChangeGroupAvailability;
    window.saveGroupChange = saveGroupChange;
}
