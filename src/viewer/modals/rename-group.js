// src/viewer/modals/rename-group.js - Rename Group modal (renames entire group(s) across mission with live validation)
import { EntityNameService } from '../../entity-name-service.js';
import { injectModalStyles, showNotification } from './modal-styles.js';

export function getGroupObjectCounts(allObjects) {
    return EntityNameService.getGroupObjectCounts(allObjects);
}

export function validateGroupNameFormat(groupName) {
    return EntityNameService.validateGroupName(groupName);
}

export function createRenameGroupModalHTML() {
    if (document.getElementById('rename-group-modal')) return;

    const modalHTML = `
        <div id="rename-group-modal" class="rename-modal">
            <div class="rename-modal-content">
                <div class="rename-modal-header">
                    <h3>Rename Group</h3>
                    <button class="rename-modal-close" onclick="window.closeRenameGroupModal()">×</button>
                </div>

                <div class="rename-modal-body">
                    <div id="rename-modal-explanation" style="font-size: 12px; color: #00d4ff; background: rgba(0,212,255,0.1); border: 1px solid #0f3460; padding: 10px 12px; border-radius: 6px; margin-bottom: 15px; line-height: 1.4;">
                        ℹ️ This operation renames the group prefix across all objects in the mission belonging to this group.
                    </div>

                    <div class="rename-current-group">
                        <label>Current Group & Impact:</label>
                        <div class="rename-current-value" style="display: flex; justify-content: space-between; align-items: center;">
                            <span>g-<span id="rename-modal-current-group">-</span></span>
                            <span id="rename-modal-object-count" style="font-size: 11px; color: #00ff88; background: rgba(0,255,136,0.15); padding: 3px 8px; border-radius: 12px; font-weight: normal;">📦 0 objects</span>
                        </div>
                    </div>

                    <div class="rename-input-section">
                        <label for="rename-group-input">New Group Name:</label>
                        <div class="rename-input-wrapper">
                            <span class="rename-prefix">g-</span>
                            <input
                                type="text"
                                id="rename-group-input"
                                placeholder="Enter new group name"
                                maxlength="50"
                                oninput="window.checkGroupNameAvailability()"
                            />
                        </div>
                        <div class="rename-hint">Only letters and numbers (no spaces or underscores in group name)</div>
                    </div>

                    <div id="rename-validation-message" class="rename-validation-message"></div>

                    <div class="rename-button-group">
                        <button id="rename-check-btn" class="rename-btn rename-check-btn" onclick="window.checkGroupNameAvailability()">
                            🔍 Check Availability
                        </button>
                        <button id="rename-save-btn" class="rename-btn rename-save-btn" onclick="window.saveGroupRename()" disabled>
                            ✅ Save Rename
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHTML);
    injectModalStyles();

    document.addEventListener('keydown', (e) => {
        const modal = document.getElementById('rename-group-modal');
        if (!modal || modal.style.display !== 'flex') return;
        if (e.key === 'Escape') {
            closeRenameGroupModal();
        } else if (e.key === 'Enter') {
            const saveBtn = document.getElementById('rename-save-btn');
            if (saveBtn && !saveBtn.disabled) {
                saveGroupRename();
            } else {
                checkGroupNameAvailability();
            }
        }
    });
}

export function showRenameGroupModal(selectedObject, allObjects, onSuccess) {
    if (!selectedObject) {
        showNotification('Please select an object first', 'error');
        return;
    }

    const parsed = EntityNameService.parseGroupName(selectedObject.UniqueName);
    if (!parsed.groupName) {
        showNotification('Selected object is not in a group', 'error');
        return;
    }

    const currentGroupName = parsed.groupName;
    const groupCounts = EntityNameService.getGroupObjectCounts(allObjects);
    const totalInGroup = groupCounts.get(currentGroupName) || 1;

    createRenameGroupModalHTML();

    const headerTitle = document.querySelector('#rename-group-modal .rename-modal-header h3');
    if (headerTitle) headerTitle.textContent = 'Rename Group';

    document.getElementById('rename-modal-current-group').textContent = currentGroupName;

    const badgeEl = document.getElementById('rename-modal-object-count');
    if (badgeEl) {
        badgeEl.textContent = `📦 ${totalInGroup} object${totalInGroup > 1 ? 's' : ''} in group will be affected`;
    }

    const explanationEl = document.getElementById('rename-modal-explanation');
    if (explanationEl) {
        explanationEl.textContent = `ℹ️ This operation renames group "g-${currentGroupName}" across ALL ${totalInGroup} object${totalInGroup > 1 ? 's' : ''} in the mission belonging to this group.`;
    }

    const input = document.getElementById('rename-group-input');
    input.value = '';
    input.classList.remove('valid', 'invalid');

    document.getElementById('rename-check-btn').disabled = false;
    document.getElementById('rename-save-btn').disabled = true;
    const msgEl = document.getElementById('rename-validation-message');
    if (msgEl) {
        msgEl.textContent = '';
        msgEl.className = 'rename-validation-message';
    }

    window.renameGroupContext = {
        isMulti: false,
        currentGroupName,
        detectedGroups: [currentGroupName],
        selectedObject,
        allObjects,
        onSuccess
    };

    document.getElementById('rename-group-modal').style.display = 'flex';
    input.focus();
}

export function showRenameGroupMultiModal(selectedObjects, allObjects, onSuccess) {
    if (!selectedObjects || selectedObjects.length === 0) {
        showNotification('Please select objects first', 'error');
        return;
    }

    const groupCounts = EntityNameService.getGroupObjectCounts(allObjects);
    const detectedGroupsSet = new Set();
    selectedObjects.forEach(obj => {
        if (obj && obj.UniqueName) {
            const parsed = EntityNameService.parseGroupName(obj.UniqueName);
            if (parsed.groupName) detectedGroupsSet.add(parsed.groupName);
        }
    });

    const detectedGroups = Array.from(detectedGroupsSet);
    if (detectedGroups.length === 0) {
        showNotification('None of the selected objects belong to a group. Use "Change Group" to assign a group.', 'info');
        return;
    }

    const primaryGroup = detectedGroups[0];
    let totalAffected = 0;
    detectedGroups.forEach(g => { totalAffected += (groupCounts.get(g) || 0); });

    createRenameGroupModalHTML();

    const headerTitle = document.querySelector('#rename-group-modal .rename-modal-header h3');
    if (headerTitle) headerTitle.textContent = `Rename Group (${detectedGroups.length} Group${detectedGroups.length > 1 ? 's' : ''})`;

    const currentGroupEl = document.getElementById('rename-modal-current-group');
    if (currentGroupEl) {
        currentGroupEl.textContent = detectedGroups.length === 1 ? primaryGroup : detectedGroups.join(', ');
    }

    const badgeEl = document.getElementById('rename-modal-object-count');
    if (badgeEl) {
        badgeEl.textContent = detectedGroups.length === 1
            ? `📦 ${totalAffected} object${totalAffected > 1 ? 's' : ''} in "g-${primaryGroup}" across mission`
            : `📦 ${detectedGroups.length} groups (${totalAffected} objects total in mission)`;
    }

    const explanationEl = document.getElementById('rename-modal-explanation');
    if (explanationEl) {
        explanationEl.textContent = `ℹ️ Renames the ENTIRE group across ALL ${totalAffected} object${totalAffected > 1 ? 's' : ''} in the mission belonging to the detected group(s). To move only selected objects, use "Change Group".`;
    }

    const input = document.getElementById('rename-group-input');
    input.value = '';
    input.classList.remove('valid', 'invalid');

    document.getElementById('rename-check-btn').disabled = false;
    document.getElementById('rename-save-btn').disabled = true;

    const msgEl = document.getElementById('rename-validation-message');
    if (msgEl) {
        msgEl.textContent = 'ℹ️ Enter a new group name to rename the entire group(s) across the mission.';
        msgEl.className = 'rename-validation-message';
    }

    window.renameGroupContext = {
        isMulti: true,
        currentGroupName: primaryGroup,
        detectedGroups,
        selectedObjects,
        allObjects,
        onSuccess
    };

    document.getElementById('rename-group-modal').style.display = 'flex';
    input.focus();
}

export function closeRenameGroupModal() {
    const modal = document.getElementById('rename-group-modal');
    if (modal) modal.style.display = 'none';
    window.renameGroupContext = null;
}

function validateRenameTarget(newGroupName, context) {
    const formatCheck = EntityNameService.validateGroupName(newGroupName);
    if (!formatCheck.valid) return formatCheck;

    const sourceGroups = new Set(context.detectedGroups || (context.currentGroupName ? [context.currentGroupName] : []));

    // Reject no-op rename when only 1 group is being renamed to its own name
    if (sourceGroups.size === 1 && sourceGroups.has(newGroupName)) {
        return { valid: false, message: 'New name must be different from current name' };
    }

    // Check if an UNRELATED existing group already uses this name
    const existingCounts = EntityNameService.getGroupObjectCounts(context.allObjects);
    if (existingCounts.has(newGroupName) && !sourceGroups.has(newGroupName)) {
        return {
            valid: false,
            message: `Group "g-${newGroupName}" already exists. Choose a different name (or use Change Group to move objects into it).`
        };
    }

    return { valid: true, message: '' };
}

export function checkGroupNameAvailability() {
    const input = document.getElementById('rename-group-input');
    const messageEl = document.getElementById('rename-validation-message');
    const saveBtn = document.getElementById('rename-save-btn');
    const context = window.renameGroupContext;
    if (!input || !messageEl || !saveBtn || !context) return false;

    const newGroupName = input.value.trim();
    const check = validateRenameTarget(newGroupName, context);

    if (!check.valid) {
        input.classList.remove('valid');
        input.classList.add('invalid');
        messageEl.textContent = '❌ ' + check.message;
        messageEl.className = 'rename-validation-message error';
        saveBtn.disabled = true;
        return false;
    }

    input.classList.remove('invalid');
    input.classList.add('valid');
    messageEl.textContent = `✅ Group name "g-${newGroupName}" is available!`;
    messageEl.className = 'rename-validation-message success';
    saveBtn.disabled = false;
    return true;
}

export function saveGroupRename() {
    const context = window.renameGroupContext;
    if (!context) return false;

    const input = document.getElementById('rename-group-input');
    const newGroupName = input ? input.value.trim() : '';

    // Always re-validate right before committing
    const check = validateRenameTarget(newGroupName, context);
    if (!check.valid) {
        checkGroupNameAvailability();
        showNotification(check.message, 'error');
        return false;
    }

    const sourceGroups = context.detectedGroups || [context.currentGroupName];
    const { renamedCount } = EntityNameService.renameGroupsInScene(
        sourceGroups,
        newGroupName,
        context.allObjects,
        typeof window !== 'undefined' ? window.objectMeshes : null
    );

    const oldLabel = sourceGroups.map(g => `g-${g}`).join(', ');
    showNotification(`Renamed ${renamedCount} object(s) from ${oldLabel} to "g-${newGroupName}"`, 'success');
    closeRenameGroupModal();

    if (context.onSuccess) context.onSuccess(newGroupName, renamedCount);

    if (typeof window.populateObjectList === 'function' && window.sceneryObjects) {
        window.populateObjectList(window.sceneryObjects);
    }
    if (!context.isMulti && window.selectedObject && typeof window.selectObject === 'function') {
        window.selectObject(window.selectedObject);
    } else if (context.isMulti && window.selectedObjects && typeof window.showMultiProperties === 'function') {
        window.showMultiProperties(window.selectedObjects);
    }

    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Renamed group ${oldLabel} to "g-${newGroupName}" (${renamedCount} objects)`);
    }
    if (typeof window.markDirty === 'function') window.markDirty();
    return true;
}

if (typeof window !== 'undefined') {
    window.getGroupObjectCounts = getGroupObjectCounts;
    window.validateGroupNameFormat = validateGroupNameFormat;
    window.createRenameGroupModalHTML = createRenameGroupModalHTML;
    window.showRenameGroupModal = showRenameGroupModal;
    window.showRenameGroupMultiModal = showRenameGroupMultiModal;
    window.closeRenameGroupModal = closeRenameGroupModal;
    window.checkGroupNameAvailability = checkGroupNameAvailability;
    window.saveGroupRename = saveGroupRename;
}
