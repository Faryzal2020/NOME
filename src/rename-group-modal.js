// rename-group-modal.js - Rename Group & Change Group functionality with modal

/**
 * Calculates object counts for all groups in the mission
 * @param {Array} allObjects - All scenery objects
 * @returns {Map<string, number>} Map of groupName -> count
 */
function getGroupObjectCounts(allObjects) {
    const pFunc = window.parseGroupName || parseGroupName;
    const counts = new Map();
    (allObjects || []).forEach(obj => {
        if (!obj || !obj.UniqueName) return;
        const parsed = pFunc(obj.UniqueName);
        if (parsed && parsed.groupName) {
            counts.set(parsed.groupName, (counts.get(parsed.groupName) || 0) + 1);
        }
    });
    return counts;
}
window.getGroupObjectCounts = getGroupObjectCounts;

/**
 * Creates and shows a rename group modal for a single object
 * @param {Object} selectedObject - The currently selected object  
 * @param {Array} allObjects - All scenery objects
 * @param {Function} onSuccess - Callback when rename is successful
 */
function showRenameGroupModal(selectedObject, allObjects, onSuccess) {
    if (!selectedObject) {
        window.showNotification('Please select an object first', 'error');
        return;
    }

    const pFunc = window.parseGroupName || parseGroupName;
    const parsed = pFunc(selectedObject.UniqueName);
    if (!parsed.groupName) {
        window.showNotification('Selected object is not in a group', 'error');
        return;
    }

    const currentGroupName = parsed.groupName;
    const groupCounts = getGroupObjectCounts(allObjects);
    const totalInGroup = groupCounts.get(currentGroupName) || 1;

    if (!document.getElementById('rename-group-modal')) {
        window.createRenameGroupModalHTML();
    }

    const headerTitle = document.querySelector('#rename-group-modal .rename-modal-header h3');
    if (headerTitle) {
        headerTitle.textContent = 'Rename Group';
    }

    document.getElementById('rename-modal-current-group').textContent = currentGroupName;
    
    // Display total object count badge
    const badgeEl = document.getElementById('rename-modal-object-count');
    if (badgeEl) {
        badgeEl.textContent = `📦 ${totalInGroup} object${totalInGroup > 1 ? 's' : ''} in group will be affected`;
    }

    // Set explanation text
    const explanationEl = document.getElementById('rename-modal-explanation');
    if (explanationEl) {
        explanationEl.textContent = `ℹ️ This operation renames group "g-${currentGroupName}" across ALL ${totalInGroup} object${totalInGroup > 1 ? 's' : ''} in the mission belonging to this group.`;
    }

    const input = document.getElementById('rename-group-input');
    input.value = '';
    input.classList.remove('valid', 'invalid');

    document.getElementById('rename-check-btn').disabled = false;
    document.getElementById('rename-save-btn').disabled = true;
    document.getElementById('rename-validation-message').textContent = '';

    document.getElementById('rename-group-modal').style.display = 'flex';
    input.focus();

    window.renameGroupContext = {
        isMulti: false,
        currentGroupName: currentGroupName,
        selectedObject: selectedObject,
        allObjects: allObjects,
        onSuccess: onSuccess
    };
}
window.showRenameGroupModal = showRenameGroupModal;

/**
 * Creates and shows a rename group modal for multi-selection
 * @param {Array} selectedObjects - Array of selected objects
 * @param {Array} allObjects - All scenery objects
 * @param {Function} onSuccess - Callback when rename is successful
 */
function showRenameGroupMultiModal(selectedObjects, allObjects, onSuccess) {
    if (!selectedObjects || selectedObjects.length === 0) {
        window.showNotification('Please select objects first', 'error');
        return;
    }

    const pFunc = window.parseGroupName || parseGroupName;
    const groupCounts = getGroupObjectCounts(allObjects);
    
    // Find unique groups in selection
    const detectedGroups = new Set();
    selectedObjects.forEach(obj => {
        if (obj && obj.UniqueName) {
            const parsed = pFunc(obj.UniqueName);
            if (parsed && parsed.groupName) {
                detectedGroups.add(parsed.groupName);
            }
        }
    });

    const groupArray = Array.from(detectedGroups);
    const primaryGroup = groupArray.length > 0 ? groupArray[0] : '';
    const totalInPrimaryGroup = primaryGroup ? (groupCounts.get(primaryGroup) || 0) : 0;

    if (!document.getElementById('rename-group-modal')) {
        window.createRenameGroupModalHTML();
    }

    const headerTitle = document.querySelector('#rename-group-modal .rename-modal-header h3');
    if (headerTitle) {
        headerTitle.textContent = `Rename Group (${selectedObjects.length} Objects Selected)`;
    }

    const currentGroupEl = document.getElementById('rename-modal-current-group');
    if (currentGroupEl) {
        currentGroupEl.textContent = groupArray.length === 1 ? primaryGroup : (groupArray.length > 1 ? groupArray.join(', ') : 'None');
    }

    const badgeEl = document.getElementById('rename-modal-object-count');
    if (badgeEl) {
        if (groupArray.length === 1) {
            badgeEl.textContent = `📦 ${totalInPrimaryGroup} object${totalInPrimaryGroup > 1 ? 's' : ''} in group "g-${primaryGroup}" across mission`;
        } else if (groupArray.length > 1) {
            let totalAffected = 0;
            groupArray.forEach(g => totalAffected += (groupCounts.get(g) || 0));
            badgeEl.textContent = `📦 ${groupArray.length} groups (${totalAffected} objects total in mission)`;
        } else {
            badgeEl.textContent = `📦 No grouped objects selected`;
        }
    }

    const explanationEl = document.getElementById('rename-modal-explanation');
    if (explanationEl) {
        explanationEl.textContent = `ℹ️ This operation renames the ENTIRE group across ALL objects in the mission that belong to the affected group(s).`;
    }

    const input = document.getElementById('rename-group-input');
    input.value = primaryGroup || '';
    input.classList.remove('valid', 'invalid');

    const checkBtn = document.getElementById('rename-check-btn');
    const saveBtn = document.getElementById('rename-save-btn');
    if (checkBtn) checkBtn.disabled = false;
    if (saveBtn) saveBtn.disabled = false;

    const validationMsg = document.getElementById('rename-validation-message');
    if (validationMsg) {
        if (primaryGroup) {
            validationMsg.textContent = `ℹ️ Target group: "g-${primaryGroup}". Confirm new name to rename entire group.`;
            validationMsg.className = 'rename-validation-message success';
        } else {
            validationMsg.textContent = `ℹ️ Enter new group name to apply to selected objects.`;
            validationMsg.className = 'rename-validation-message success';
        }
    }

    document.getElementById('rename-group-modal').style.display = 'flex';
    input.focus();

    window.renameGroupContext = {
        isMulti: true,
        detectedGroupName: primaryGroup,
        selectedObjects: selectedObjects,
        allObjects: allObjects,
        onSuccess: onSuccess
    };
}
window.showRenameGroupMultiModal = showRenameGroupMultiModal;

/**
 * Creates and shows the Change Group modal (Move selected objects to new or existing group)
 * @param {Array|Object} selectedObjects - Selected object or array of objects
 * @param {Array} allObjects - All scenery objects
 * @param {Function} onSuccess - Callback when move is successful
 */
function showChangeGroupModal(selectedObjects, allObjects, onSuccess) {
    const objs = Array.isArray(selectedObjects) ? selectedObjects : (selectedObjects ? [selectedObjects] : []);
    if (objs.length === 0) {
        window.showNotification('Please select objects first', 'error');
        return;
    }

    if (!document.getElementById('change-group-modal')) {
        window.createChangeGroupModalHTML();
    }

    const headerTitle = document.querySelector('#change-group-modal .rename-modal-header h3');
    if (headerTitle) {
        headerTitle.textContent = `Change Group (${objs.length} Object${objs.length > 1 ? 's' : ''})`;
    }

    // Explanation banner
    const explanationEl = document.getElementById('change-modal-explanation');
    if (explanationEl) {
        explanationEl.textContent = `ℹ️ Changes group for ONLY the ${objs.length} selected object${objs.length > 1 ? 's' : ''}. Remaining objects in their original groups will not be changed.`;
    }

    // Selected Breakdown
    const pFunc = window.parseGroupName || parseGroupName;
    const groupCounts = getGroupObjectCounts(allObjects);
    const selectedGroupBreakdown = new Map();
    let ungroupedCount = 0;

    objs.forEach(o => {
        if (o && o.UniqueName) {
            const parsed = pFunc(o.UniqueName);
            if (parsed && parsed.groupName) {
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
    if (breakdownEl) {
        breakdownEl.innerHTML = breakdownItems.join(' • ');
    }

    // Populate existing groups dropdown
    const existingSelect = document.getElementById('change-group-existing-select');
    if (existingSelect) {
        existingSelect.innerHTML = '<option value="">-- Select Existing Group --</option>';
        groupCounts.forEach((count, gName) => {
            const opt = document.createElement('option');
            opt.value = gName;
            opt.textContent = `g-${gName} (${count} objects)`;
            existingSelect.appendChild(opt);
        });
    }

    // Reset inputs & radio toggles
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
        msgEl.className = 'rename-validation-message success';
    }

    document.getElementById('change-group-modal').style.display = 'flex';
    if (newInput) newInput.focus();

    window.changeGroupContext = {
        selectedObjects: objs,
        allObjects: allObjects,
        onSuccess: onSuccess
    };
}
window.showChangeGroupModal = showChangeGroupModal;

/**
 * Creates the rename group modal HTML and adds it to the page
 */
function createRenameGroupModalHTML() {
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
                            />
                        </div>
                        <div class="rename-hint">Only letters, numbers (no underscores in group name)</div>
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

    // Keydown listeners
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && document.getElementById('rename-group-modal')?.style.display === 'flex') {
            window.closeRenameGroupModal();
        }
        if (e.key === 'Enter' && document.getElementById('rename-group-modal')?.style.display === 'flex') {
            const saveBtn = document.getElementById('rename-save-btn');
            if (saveBtn && !saveBtn.disabled) {
                window.saveGroupRename();
            } else {
                window.checkGroupNameAvailability();
            }
        }
    });
}
window.createRenameGroupModalHTML = createRenameGroupModalHTML;

/**
 * Creates the Change Group modal HTML and adds it to the page
 */
function createChangeGroupModalHTML() {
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

                    <!-- Target Group Selection Radios -->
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

    // Keydown listeners
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && document.getElementById('change-group-modal')?.style.display === 'flex') {
            window.closeChangeGroupModal();
        }
        if (e.key === 'Enter' && document.getElementById('change-group-modal')?.style.display === 'flex') {
            const saveBtn = document.getElementById('change-save-btn');
            if (saveBtn && !saveBtn.disabled) {
                window.saveGroupChange();
            } else {
                window.checkChangeGroupAvailability();
            }
        }
    });
}
window.createChangeGroupModalHTML = createChangeGroupModalHTML;

/**
 * Injects modal CSS styles if not already present
 */
function injectModalStyles() {
    if (!document.getElementById('rename-group-modal-styles')) {
        const styles = document.createElement('style');
        styles.id = 'rename-group-modal-styles';
        styles.textContent = `
            .rename-modal {
                display: none;
                position: fixed;
                top: 0;
                left: 0;
                width: 100vw;
                height: 100vh;
                background: rgba(0, 0, 0, 0.85);
                justify-content: center;
                align-items: center;
                z-index: 10000;
                backdrop-filter: blur(5px);
            }
            
            .rename-modal-content {
                background: linear-gradient(180deg, #1a1a2e 0%, #16213e 100%);
                border: 2px solid #00d4ff;
                border-radius: 12px;
                width: 520px;
                max-width: 92vw;
                box-shadow: 0 10px 50px rgba(0, 212, 255, 0.3);
            }
            
            .rename-modal-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 18px 24px;
                border-bottom: 2px solid #0f3460;
                background: linear-gradient(135deg, #0f3460 0%, #16213e 100%);
            }
            
            .rename-modal-header h3 {
                color: #00d4ff;
                font-size: 18px;
                margin: 0;
                text-transform: uppercase;
                letter-spacing: 1px;
            }
            
            .rename-modal-close {
                background: none;
                border: none;
                color: #00d4ff;
                font-size: 32px;
                cursor: pointer;
                padding: 0;
                width: 32px;
                height: 32px;
                display: flex;
                align-items: center;
                justify-content: center;
                transition: all 0.3s;
            }
            
            .rename-modal-close:hover {
                color: #ff5555;
                transform: rotate(90deg);
            }
            
            .rename-modal-body {
                padding: 22px 25px;
            }
            
            .rename-current-group {
                margin-bottom: 20px;
            }
            
            .rename-current-group label {
                display: block;
                font-size: 12px;
                color: #6a8caf;
                margin-bottom: 6px;
                font-weight: 500;
            }
            
            .rename-current-value {
                padding: 10px 14px;
                background: rgba(0, 212, 255, 0.1);
                border: 1px solid #0f3460;
                border-radius: 6px;
                color: #00d4ff;
                font-family: 'Courier New', monospace;
                font-size: 15px;
                font-weight: 600;
            }
            
            .rename-input-section {
                margin-bottom: 20px;
            }
            
            .rename-input-section label {
                display: block;
                font-size: 13px;
                color: #6a8caf;
                margin-bottom: 8px;
                font-weight: 500;
            }
            
            .rename-input-wrapper {
                position: relative;
                display: flex;
                align-items: center;
            }
            
            .rename-prefix {
                position: absolute;
                left: 12px;
                color: #00d4ff;
                font-family: 'Courier New', monospace;
                font-size: 16px;
                font-weight: 600;
                pointer-events: none;
            }
            
            #rename-group-input, #change-group-new-input {
                width: 100%;
                padding: 10px 12px 10px 35px;
                background: rgba(0, 212, 255, 0.1);
                border: 2px solid #0f3460;
                border-radius: 6px;
                color: #e0e0e0;
                font-size: 15px;
                font-family: 'Courier New', monospace;
                outline: none;
                transition: all 0.3s;
            }
            
            #rename-group-input:focus, #change-group-new-input:focus {
                border-color: #00d4ff;
                background: rgba(0, 212, 255, 0.15);
                box-shadow: 0 0 10px rgba(0, 212, 255, 0.2);
            }
            
            .rename-hint {
                font-size: 11px;
                color: #6a8caf;
                margin-top: 6px;
                font-style: italic;
            }
            
            .rename-validation-message {
                min-height: 24px;
                font-size: 13px;
                margin-bottom: 15px;
                padding: 8px 12px;
                border-radius: 4px;
                transition: all 0.3s;
            }
            
            .rename-validation-message.success {
                color: #00ff88;
                background: rgba(0, 255, 136, 0.1);
                border: 1px solid #00ff88;
            }
            
            .rename-validation-message.error {
                color: #ff5555;
                background: rgba(255, 85, 85, 0.1);
                border: 1px solid #ff5555;
            }
            
            .rename-button-group {
                display: flex;
                gap: 12px;
            }
            
            .rename-btn {
                flex: 1;
                padding: 12px 20px;
                border: none;
                border-radius: 6px;
                font-size: 14px;
                font-weight: 600;
                cursor: pointer;
                text-transform: uppercase;
                letter-spacing: 0.5px;
                transition: all 0.3s;
            }
            
            .rename-check-btn {
                background: linear-gradient(135deg, #6a8caf 0%, #4a6a8f 100%);
                color: #fff;
            }
            
            .rename-check-btn:hover:not(:disabled) {
                background: linear-gradient(135deg, #7a9cbf 0%, #5a7a9f 100%);
                transform: translateY(-2px);
                box-shadow: 0 5px 15px rgba(106, 140, 175, 0.4);
            }
            
            .rename-save-btn {
                background: linear-gradient(135deg, #00d4ff 0%, #0098c8 100%);
                color: #fff;
            }
            
            .rename-save-btn:hover:not(:disabled) {
                background: linear-gradient(135deg, #00e4ff 0%, #00a8d8 100%);
                transform: translateY(-2px);
                box-shadow: 0 5px 20px rgba(0, 212, 255, 0.4);
            }
            
            .rename-btn:disabled {
                opacity: 0.5;
                cursor: not-allowed;
            }
            
            .rename-btn:active:not(:disabled) {
                transform: translateY(0);
            }
        `;
        document.head.appendChild(styles);
    }
}

/**
 * Handles radio button toggles in Change Group modal
 */
function onChangeGroupTargetModeChange() {
    const isNew = document.getElementById('change-target-radio-new')?.checked;
    const newInput = document.getElementById('change-group-new-input');
    const existingSelect = document.getElementById('change-group-existing-select');

    if (newInput) newInput.disabled = !isNew;
    if (existingSelect) existingSelect.disabled = isNew;

    checkChangeGroupAvailability();
}
window.onChangeGroupTargetModeChange = onChangeGroupTargetModeChange;

/**
 * Closes the rename group modal
 */
function closeRenameGroupModal() {
    const modal = document.getElementById('rename-group-modal');
    if (modal) modal.style.display = 'none';
    window.renameGroupContext = null;
}
window.closeRenameGroupModal = closeRenameGroupModal;

/**
 * Closes the change group modal
 */
function closeChangeGroupModal() {
    const modal = document.getElementById('change-group-modal');
    if (modal) modal.style.display = 'none';
    window.changeGroupContext = null;
}
window.closeChangeGroupModal = closeChangeGroupModal;

/**
 * Validates group name format (no underscores, alphanumeric only)
 */
function validateGroupNameFormat(groupName) {
    if (!groupName || groupName.trim() === '') {
        return { valid: false, message: 'Group name cannot be empty' };
    }
    if (groupName.includes('_')) {
        return { valid: false, message: 'Group names cannot contain underscores' };
    }
    if (!/^[a-zA-Z0-9]+$/.test(groupName)) {
        return { valid: false, message: 'Group names can only contain letters and numbers' };
    }
    return { valid: true, message: '' };
}
window.validateGroupNameFormat = validateGroupNameFormat;

/**
 * Checks if new group name is available for Rename Group
 */
function checkGroupNameAvailability() {
    const input = document.getElementById('rename-group-input');
    if (!input) return;
    const newGroupName = input.value.trim();
    const messageEl = document.getElementById('rename-validation-message');
    const saveBtn = document.getElementById('rename-save-btn');

    const formatCheck = window.validateGroupNameFormat(newGroupName);
    if (!formatCheck.valid) {
        input.classList.remove('valid');
        input.classList.add('invalid');
        messageEl.textContent = '❌ ' + formatCheck.message;
        messageEl.className = 'rename-validation-message error';
        saveBtn.disabled = true;
        return;
    }

    const context = window.renameGroupContext;
    if (!context) return;

    if (!context.isMulti) {
        if (newGroupName === context.currentGroupName) {
            input.classList.remove('valid');
            input.classList.add('invalid');
            messageEl.textContent = '❌ New name must be different from current name';
            messageEl.className = 'rename-validation-message error';
            saveBtn.disabled = true;
            return;
        }

        const groupPrefix = `g-${newGroupName}_`;
        const exists = context.allObjects.some(obj => obj.UniqueName.startsWith(groupPrefix));

        if (exists) {
            input.classList.remove('valid');
            input.classList.add('invalid');
            messageEl.textContent = `❌ Group "g-${newGroupName}" already exists. Choose a different name.`;
            messageEl.className = 'rename-validation-message error';
            saveBtn.disabled = true;
        } else {
            input.classList.remove('invalid');
            input.classList.add('valid');
            messageEl.textContent = `✅ Group name "g-${newGroupName}" is available!`;
            messageEl.className = 'rename-validation-message success';
            saveBtn.disabled = false;
        }
    } else {
        input.classList.remove('invalid');
        input.classList.add('valid');
        messageEl.textContent = `✅ Group name "g-${newGroupName}" ready to apply for ${context.selectedObjects.length} objects!`;
        messageEl.className = 'rename-validation-message success';
        saveBtn.disabled = false;
    }
}
window.checkGroupNameAvailability = checkGroupNameAvailability;

/**
 * Checks target group availability for Change Group modal
 */
function checkChangeGroupAvailability() {
    const context = window.changeGroupContext;
    if (!context) return;

    const isNew = document.getElementById('change-target-radio-new')?.checked;
    const messageEl = document.getElementById('change-validation-message');
    const saveBtn = document.getElementById('change-save-btn');
    if (!messageEl || !saveBtn) return;

    if (isNew) {
        const input = document.getElementById('change-group-new-input');
        const newGroupName = input ? input.value.trim() : '';

        const formatCheck = window.validateGroupNameFormat(newGroupName);
        if (!formatCheck.valid) {
            messageEl.textContent = '❌ ' + formatCheck.message;
            messageEl.className = 'rename-validation-message error';
            saveBtn.disabled = true;
            return;
        }

        messageEl.textContent = `✅ New group "g-${newGroupName}" ready for ${context.selectedObjects.length} object(s).`;
        messageEl.className = 'rename-validation-message success';
        saveBtn.disabled = false;
    } else {
        const existingSelect = document.getElementById('change-group-existing-select');
        const selectedGroup = existingSelect ? existingSelect.value : '';

        if (!selectedGroup) {
            messageEl.textContent = '❌ Please select an existing group from the dropdown.';
            messageEl.className = 'rename-validation-message error';
            saveBtn.disabled = true;
            return;
        }

        messageEl.textContent = `✅ Moving ${context.selectedObjects.length} object(s) into existing group "g-${selectedGroup}".`;
        messageEl.className = 'rename-validation-message success';
        saveBtn.disabled = false;
    }
}
window.checkChangeGroupAvailability = checkChangeGroupAvailability;

/**
 * Saves group rename across mission
 */
function saveGroupRename() {
    const context = window.renameGroupContext;
    if (!context) return;

    const input = document.getElementById('rename-group-input');
    const newGroupName = input.value.trim();

    const formatCheck = window.validateGroupNameFormat(newGroupName);
    if (!formatCheck.valid) {
        window.showNotification(formatCheck.message, 'error');
        return;
    }

    if (!context.isMulti) {
        const oldGroupPrefix = `g-${context.currentGroupName}_`;
        const newGroupPrefix = `g-${newGroupName}_`;

        const objectsToRename = context.allObjects.filter(obj =>
            obj.UniqueName.startsWith(oldGroupPrefix)
        );

        console.log(`[RenameGroup] Renaming ${objectsToRename.length} objects from "${oldGroupPrefix}" to "${newGroupPrefix}"`);

        let renamedCount = 0;
        objectsToRename.forEach(obj => {
            const oldName = obj.UniqueName;
            const newName = oldName.replace(oldGroupPrefix, newGroupPrefix);

            obj.UniqueName = newName;

            if (window.objectMeshes && window.objectMeshes.has(oldName)) {
                const mesh = window.objectMeshes.get(oldName);
                window.objectMeshes.delete(oldName);
                window.objectMeshes.set(newName, mesh);

                if (mesh.userData && mesh.userData.objectData) {
                    mesh.userData.objectData.UniqueName = newName;
                }
            }
            renamedCount++;
        });

        window.showNotification(`Successfully renamed ${renamedCount} objects from group "g-${context.currentGroupName}" to "g-${newGroupName}"`, 'success');
        window.closeRenameGroupModal();

        if (context.onSuccess) context.onSuccess(newGroupName, renamedCount);
        if (typeof window.populateObjectList === 'function' && window.sceneryObjects) {
            window.populateObjectList(window.sceneryObjects);
        }
        if (window.selectedObject && typeof window.selectObject === 'function') {
            window.selectObject(window.selectedObject);
        }
        if (typeof window.takeSnapshot === 'function') {
            window.takeSnapshot(`[3D] Renamed group "g-${context.currentGroupName}" to "g-${newGroupName}" (${renamedCount} objects)`);
        }
        if (typeof window.markDirty === 'function') window.markDirty();
    } else {
        const newGroupPrefix = `g-${newGroupName}_`;
        const selectedObjects = context.selectedObjects;
        const allObjects = context.allObjects;
        const pFunc = window.parseGroupName || parseGroupName;

        const existingNames = new Set(allObjects.map(o => o.UniqueName));
        selectedObjects.forEach(obj => existingNames.delete(obj.UniqueName));

        let renamedCount = 0;
        selectedObjects.forEach(obj => {
            const oldName = obj.UniqueName;
            const parsed = pFunc(oldName);

            let restOfName = '';
            if (parsed.groupName) {
                const oldGroupPrefix = `g-${parsed.groupName}_`;
                restOfName = oldName.startsWith(oldGroupPrefix)
                    ? oldName.substring(oldGroupPrefix.length)
                    : oldName.replace(/^g-[^_]+_/, '');
            } else {
                restOfName = oldName;
            }

            let candidateName = `${newGroupPrefix}${restOfName}`;
            let finalName = candidateName;
            let counter = 1;

            while (existingNames.has(finalName)) {
                finalName = `${candidateName}_${counter}`;
                counter++;
            }

            existingNames.add(finalName);
            obj.UniqueName = finalName;

            if (window.objectMeshes && window.objectMeshes.has(oldName)) {
                const mesh = window.objectMeshes.get(oldName);
                window.objectMeshes.delete(oldName);
                window.objectMeshes.set(finalName, mesh);

                if (mesh.userData && mesh.userData.objectData) {
                    mesh.userData.objectData.UniqueName = finalName;
                }
            }
            renamedCount++;
        });

        window.showNotification(`Successfully updated group to "g-${newGroupName}" for ${renamedCount} objects`, 'success');
        window.closeRenameGroupModal();

        if (context.onSuccess) context.onSuccess(newGroupName, renamedCount);
        if (typeof window.populateObjectList === 'function' && window.sceneryObjects) {
            window.populateObjectList(window.sceneryObjects);
        }
        if (typeof window.showMultiProperties === 'function' && window.selectedObjects) {
            window.showMultiProperties(window.selectedObjects);
        }
        if (typeof window.takeSnapshot === 'function') {
            window.takeSnapshot(`[3D] Renamed group of ${renamedCount} object(s) to g-${newGroupName}`);
        }
        if (typeof window.markDirty === 'function') window.markDirty();
    }
}
window.saveGroupRename = saveGroupRename;

/**
 * Saves group change for selected objects (Move to New or Existing Group)
 */
function saveGroupChange() {
    const context = window.changeGroupContext;
    if (!context || !context.selectedObjects || context.selectedObjects.length === 0) return;

    const isNew = document.getElementById('change-target-radio-new')?.checked;
    let targetGroupName = '';

    if (isNew) {
        const input = document.getElementById('change-group-new-input');
        targetGroupName = input ? input.value.trim() : '';
        const formatCheck = window.validateGroupNameFormat(targetGroupName);
        if (!formatCheck.valid) {
            window.showNotification(formatCheck.message, 'error');
            return;
        }
    } else {
        const existingSelect = document.getElementById('change-group-existing-select');
        targetGroupName = existingSelect ? existingSelect.value : '';
        if (!targetGroupName) {
            window.showNotification('Please select an existing group', 'error');
            return;
        }
    }

    const newGroupPrefix = `g-${targetGroupName}_`;
    const selectedObjects = context.selectedObjects;
    const allObjects = context.allObjects;
    const pFunc = window.parseGroupName || parseGroupName;

    const existingNames = new Set(allObjects.map(o => o.UniqueName));
    selectedObjects.forEach(obj => existingNames.delete(obj.UniqueName));

    let movedCount = 0;

    selectedObjects.forEach(obj => {
        const oldName = obj.UniqueName;
        const parsed = pFunc(oldName);

        let restOfName = '';
        if (parsed.groupName) {
            const oldGroupPrefix = `g-${parsed.groupName}_`;
            restOfName = oldName.startsWith(oldGroupPrefix)
                ? oldName.substring(oldGroupPrefix.length)
                : oldName.replace(/^g-[^_]+_/, '');
        } else {
            restOfName = oldName;
        }

        let candidateName = `${newGroupPrefix}${restOfName}`;
        let finalName = candidateName;
        let counter = 1;

        while (existingNames.has(finalName)) {
            const baseWithoutNum = restOfName.replace(/_\d+$/, '');
            finalName = `${newGroupPrefix}${baseWithoutNum}_${counter}`;
            counter++;
        }

        existingNames.add(finalName);
        obj.UniqueName = finalName;

        if (window.objectMeshes && window.objectMeshes.has(oldName)) {
            const mesh = window.objectMeshes.get(oldName);
            window.objectMeshes.delete(oldName);
            window.objectMeshes.set(finalName, mesh);

            if (mesh.userData && mesh.userData.objectData) {
                mesh.userData.objectData.UniqueName = finalName;
            }
        }
        movedCount++;
    });

    window.showNotification(`Successfully moved ${movedCount} object(s) into group "g-${targetGroupName}"`, 'success');
    window.closeChangeGroupModal();

    if (context.onSuccess) context.onSuccess(targetGroupName, movedCount);

    if (typeof window.populateObjectList === 'function' && window.sceneryObjects) {
        window.populateObjectList(window.sceneryObjects);
    }
    if (selectedObjects.length === 1 && typeof window.selectObject === 'function') {
        window.selectObject(selectedObjects[0]);
    } else if (typeof window.showMultiProperties === 'function' && window.selectedObjects) {
        window.showMultiProperties(window.selectedObjects);
    }

    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Changed group of ${movedCount} object(s) to g-${targetGroupName}`);
    }
    if (typeof window.markDirty === 'function') window.markDirty();
}
window.saveGroupChange = saveGroupChange;

/**
 * Shows a notification message
 * @param {string} message - The message to display
 * @param {string} type - 'success' or 'error'
 */
function showNotification(message, type = 'info') {
    let notification = document.getElementById('rename-notification');
    if (!notification) {
        notification = document.createElement('div');
        notification.id = 'rename-notification';
        notification.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            padding: 15px 25px;
            border-radius: 8px;
            font-size: 14px;
            font-weight: 500;
            z-index: 10001;
            box-shadow: 0 5px 20px rgba(0, 0, 0, 0.5);
            transition: all 0.3s;
            opacity: 0;
            transform: translateY(-20px);
            pointer-events: none;
            display: none;
        `;
        document.body.appendChild(notification);
    }

    if (type === 'success') {
        notification.style.background = 'linear-gradient(135deg, #00ff88 0%, #00c864 100%)';
        notification.style.color = '#000';
        notification.style.border = '2px solid #00ff88';
    } else if (type === 'error') {
        notification.style.background = 'linear-gradient(135deg, #ff5555 0%, #c83232 100%)';
        notification.style.color = '#fff';
        notification.style.border = '2px solid #ff5555';
    } else {
        notification.style.background = 'linear-gradient(135deg, #0f3460 0%, #16213e 100%)';
        notification.style.color = '#00d4ff';
        notification.style.border = '2px solid #00d4ff';
    }

    notification.textContent = message;
    notification.style.display = 'block';

    setTimeout(() => {
        notification.style.opacity = '1';
        notification.style.transform = 'translateY(0)';
    }, 10);

    if (notification._hideTimeout) clearTimeout(notification._hideTimeout);
    notification._hideTimeout = setTimeout(() => {
        notification.style.opacity = '0';
        notification.style.transform = 'translateY(-20px)';
        setTimeout(() => {
            if (notification.style.opacity === '0') {
                notification.style.display = 'none';
            }
        }, 300);
    }, 3000);
}
window.showNotification = showNotification;

// ==================== Save as Prefab Modal ====================

/**
 * Shows modal for saving selected objects as a prefab
 * @param {Array} selectedObjects - Objects to save
 */
function showSavePrefabModal(selectedObjects) {
    if (!selectedObjects || selectedObjects.length === 0) return;

    if (!document.getElementById('save-prefab-modal')) {
        window.createSavePrefabModalHTML();
    }

    const modal = document.getElementById('save-prefab-modal');
    const countEl = document.getElementById('prefab-modal-obj-count');
    const input = document.getElementById('save-prefab-input');
    const msgEl = document.getElementById('prefab-validation-message');

    if (countEl) countEl.textContent = `${selectedObjects.length} objects selected`;

    // Try to auto-suggest a name based on first detected group or default
    let suggestedName = '';
    const pFunc = window.parseGroupName || parseGroupName;
    for (const obj of selectedObjects) {
        if (obj && obj.UniqueName) {
            const parsed = pFunc(obj.UniqueName);
            if (parsed && parsed.groupName) {
                suggestedName = `${parsed.groupName}_Prefab`;
                break;
            }
        }
    }
    if (!suggestedName) suggestedName = 'NewPrefab';

    if (input) {
        input.value = suggestedName;
        input.classList.remove('valid', 'invalid');
    }
    if (msgEl) {
        msgEl.textContent = '';
        msgEl.className = 'rename-validation-message';
    }

    modal.style.display = 'flex';
    if (input) input.focus();

    window.savePrefabContext = {
        selectedObjects: selectedObjects
    };
}
window.showSavePrefabModal = showSavePrefabModal;

/**
 * Creates the HTML for the Save as Prefab modal
 */
function createSavePrefabModalHTML() {
    const modalHTML = `
        <div id="save-prefab-modal" class="rename-modal">
            <div class="rename-modal-content">
                <div class="rename-modal-header">
                    <h3>Save Selected as Prefab</h3>
                    <button class="rename-modal-close" onclick="window.closeSavePrefabModal()">×</button>
                </div>
                <div class="rename-modal-body">
                    <div class="rename-current-group">
                        <label>Selected Objects:</label>
                        <div class="rename-current-value" id="prefab-modal-obj-count">
                            - objects selected
                        </div>
                    </div>
                    <div class="rename-input-section">
                        <label for="save-prefab-input">Prefab Name:</label>
                        <div class="rename-input-wrapper">
                            <input 
                                type="text" 
                                id="save-prefab-input" 
                                placeholder="Enter prefab name"
                                maxlength="60"
                                style="padding-left: 12px;"
                            />
                        </div>
                        <div class="rename-hint">File will be saved into the "prefab" folder as [Name].json</div>
                    </div>
                    <div id="prefab-validation-message" class="rename-validation-message"></div>
                    <div class="rename-button-group">
                        <button class="rename-btn rename-check-btn" onclick="window.closeSavePrefabModal()">
                            Cancel
                        </button>
                        <button id="save-prefab-confirm-btn" class="rename-btn rename-save-btn" onclick="window.confirmSavePrefab()">
                            💾 Save Prefab
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;
    document.body.insertAdjacentHTML('beforeend', modalHTML);

    // Ensure shared modal styles are injected
    if (!document.getElementById('rename-group-modal-styles') && typeof window.createRenameGroupModalHTML === 'function') {
        // Just calling it briefly to inject styles and its own HTML, but we keep it hidden.
        window.createRenameGroupModalHTML();
        // Since createRenameGroupModalHTML inserts HTML and styles, if it hasn't been called, we call it here.
        // It creates a hidden modal #rename-group-modal, which is fine.
    }

    // Escape key listener for prefab modal
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && document.getElementById('save-prefab-modal')?.style.display === 'flex') {
            window.closeSavePrefabModal();
        }
    });

    // Enter key listener
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && document.getElementById('save-prefab-modal')?.style.display === 'flex') {
            window.confirmSavePrefab();
        }
    });
}
window.createSavePrefabModalHTML = createSavePrefabModalHTML;

/**
 * Closes the Save as Prefab modal
 */
function closeSavePrefabModal() {
    const modal = document.getElementById('save-prefab-modal');
    if (modal) modal.style.display = 'none';
    window.savePrefabContext = null;
}
window.closeSavePrefabModal = closeSavePrefabModal;

/**
 * Confirms saving the prefab to the server or downloads file fallback
 */
async function confirmSavePrefab() {
    const context = window.savePrefabContext;
    if (!context || !context.selectedObjects || context.selectedObjects.length === 0) return;

    const input = document.getElementById('save-prefab-input');
    const msgEl = document.getElementById('prefab-validation-message');
    const prefabName = input ? input.value.trim() : '';

    if (!prefabName) {
        if (msgEl) {
            msgEl.textContent = '❌ Please enter a prefab name';
            msgEl.className = 'rename-validation-message error';
        }
        return;
    }

    const safeName = prefabName.replace(/[^a-zA-Z0-9_\-]/g, '_');

    try {
        const response = await fetch('/api/prefab/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: safeName,
                objects: context.selectedObjects
            })
        });

        const data = await response.json();
        if (data.success) {
            window.showNotification(`Saved prefab "${data.fileName}" with ${context.selectedObjects.length} objects`, 'success');
            window.closeSavePrefabModal();
        } else {
            if (msgEl) {
                msgEl.textContent = `❌ Error: ${data.error || 'Failed to save'}`;
                msgEl.className = 'rename-validation-message error';
            }
        }
    } catch (err) {
        console.error('Save prefab fetch error:', err);
        try {
            const fileData = {
                name: safeName,
                createdAt: new Date().toISOString(),
                count: context.selectedObjects.length,
                objects: context.selectedObjects
            };
            const blob = new Blob([JSON.stringify(fileData, null, 4)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${safeName}.json`;
            a.click();
            URL.revokeObjectURL(url);

            window.showNotification(`Downloaded prefab file "${safeName}.json"`, 'success');
            window.closeSavePrefabModal();
        } catch (downloadErr) {
            if (msgEl) {
                msgEl.textContent = `❌ Error: ${err.message}`;
                msgEl.className = 'rename-validation-message error';
            }
        }
    }
}
window.confirmSavePrefab = confirmSavePrefab;
