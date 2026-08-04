// rename-group-modal.js - Rename Group functionality with modal

/**
 * Creates and shows a rename group modal
 * @param {Object} selectedObject - The currently selected object  
 * @param {Array} allObjects - All scenery objects
 * @param {Function} onSuccess - Callback when rename is successful
 */
function showRenameGroupModal(selectedObject, allObjects, onSuccess) {
    if (!selectedObject) {
        window.showNotification('Please select an object first', 'error');
        return;
    }

    // Use global parseGroupName
    const pFunc = window.parseGroupName || parseGroupName;
    const parsed = pFunc(selectedObject.UniqueName);
    if (!parsed.groupName) {
        window.showNotification('Selected object is not in a group', 'error');
        return;
    }

    const currentGroupName = parsed.groupName;

    // Create modal HTML if it doesn't exist
    if (!document.getElementById('rename-group-modal')) {
        window.createRenameGroupModalHTML();
    }

    // Reset title to single object default
    const headerTitle = document.querySelector('#rename-group-modal .rename-modal-header h3');
    if (headerTitle) {
        headerTitle.textContent = 'Rename Group';
    }

    // Set current group name in the title
    document.getElementById('rename-modal-current-group').textContent = currentGroupName;

    // Clear the input
    const input = document.getElementById('rename-group-input');
    input.value = '';
    input.classList.remove('valid', 'invalid');

    // Reset buttons
    document.getElementById('rename-check-btn').disabled = false;
    document.getElementById('rename-save-btn').disabled = true;
    document.getElementById('rename-validation-message').textContent = '';

    // Show modal
    document.getElementById('rename-group-modal').style.display = 'flex';
    input.focus();

    // Store context for later use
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
    let detectedGroupName = '';
    for (const obj of selectedObjects) {
        if (obj && obj.UniqueName) {
            const parsed = pFunc(obj.UniqueName);
            if (parsed && parsed.groupName) {
                detectedGroupName = parsed.groupName;
                break; // Pick whichever group is found first
            }
        }
    }

    // Create modal HTML if it doesn't exist
    if (!document.getElementById('rename-group-modal')) {
        window.createRenameGroupModalHTML();
    }

    // Set header title for multi-selection
    const headerTitle = document.querySelector('#rename-group-modal .rename-modal-header h3');
    if (headerTitle) {
        headerTitle.textContent = `Rename Group (${selectedObjects.length} Objects)`;
    }

    // Set current group display
    const currentGroupEl = document.getElementById('rename-modal-current-group');
    if (currentGroupEl) {
        currentGroupEl.textContent = detectedGroupName || 'None/Mixed';
    }

    // Pre-fill input with detected group name if available
    const input = document.getElementById('rename-group-input');
    input.value = detectedGroupName || '';
    input.classList.remove('valid', 'invalid');

    // Reset buttons
    const checkBtn = document.getElementById('rename-check-btn');
    const saveBtn = document.getElementById('rename-save-btn');
    if (checkBtn) checkBtn.disabled = false;
    if (saveBtn) saveBtn.disabled = false; // Enabled for quick apply

    const validationMsg = document.getElementById('rename-validation-message');
    if (validationMsg) {
        if (detectedGroupName) {
            validationMsg.textContent = `ℹ️ Detected existing group "${detectedGroupName}". Change or confirm rename for all selected objects.`;
            validationMsg.className = 'rename-validation-message success';
        } else {
            validationMsg.textContent = `ℹ️ Enter new group name to apply to all ${selectedObjects.length} selected objects.`;
            validationMsg.className = 'rename-validation-message success';
        }
    }

    // Show modal
    document.getElementById('rename-group-modal').style.display = 'flex';
    input.focus();

    // Store context for later use
    window.renameGroupContext = {
        isMulti: true,
        detectedGroupName: detectedGroupName,
        selectedObjects: selectedObjects,
        allObjects: allObjects,
        onSuccess: onSuccess
    };
}
window.showRenameGroupMultiModal = showRenameGroupMultiModal;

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
                    <div class="rename-current-group">
                        <label>Current Group:</label>
                        <div class="rename-current-value">
                            g-<span id="rename-modal-current-group">-</span>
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

    // Add CSS styles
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
                width: 500px;
                max-width: 90vw;
                box-shadow: 0 10px 50px rgba(0, 212, 255, 0.3);
            }
            
            .rename-modal-header {
                display: flex;
                justify-content: space-between;
                align-items: center;
                padding: 20px 25px;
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
                padding: 25px;
            }
            
            .rename-current-group {
                margin-bottom: 25px;
            }
            
            .rename-current-group label {
                display: block;
                font-size: 12px;
                color: #6a8caf;
                margin-bottom: 8px;
                font-weight: 500;
            }
            
            .rename-current-value {
                padding: 12px 15px;
                background: rgba(0, 212, 255, 0.1);
                border: 1px solid #0f3460;
                border-radius: 6px;
                color: #00d4ff;
                font-family: 'Courier New', monospace;
                font-size: 16px;
                font-weight: 600;
            }
            
            .rename-input-section {
                margin-bottom: 20px;
            }
            
            .rename-input-section label {
                display: block;
                font-size: 13px;
                color: #6a8caf;
                margin-bottom: 10px;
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
            
            #rename-group-input {
                width: 100%;
                padding: 12px 12px 12px 35px;
                background: rgba(0, 212, 255, 0.1);
                border: 2px solid #0f3460;
                border-radius: 6px;
                color: #e0e0e0;
                font-size: 16px;
                font-family: 'Courier New', monospace;
                outline: none;
                transition: all 0.3s;
            }
            
            #rename-group-input:focus {
                border-color: #00d4ff;
                background: rgba(0, 212, 255, 0.15);
                box-shadow: 0 0 10px rgba(0, 212, 255, 0.2);
            }
            
            #rename-group-input.valid {
                border-color: #00ff88;
                background: rgba(0, 255, 136, 0.1);
            }
            
            #rename-group-input.invalid {
                border-color: #ff5555;
                background: rgba(255, 85, 85, 0.1);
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
                padding: 8px;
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

    // Close modal on Escape key
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && document.getElementById('rename-group-modal').style.display === 'flex') {
            window.closeRenameGroupModal();
        }
    });

    // Allow Enter key to submit
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && document.getElementById('rename-group-modal').style.display === 'flex') {
            const saveBtn = document.getElementById('rename-save-btn');
            if (!saveBtn.disabled) {
                window.saveGroupRename();
            } else {
                window.checkGroupNameAvailability();
            }
        }
    });
}
window.createRenameGroupModalHTML = createRenameGroupModalHTML;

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
 * Validates the group name format
 * @param {string} groupName - The group name to validate (without g- prefix)
 * @returns {Object} { valid: boolean, message: string }
 */
function validateGroupNameFormat(groupName) {
    if (!groupName || groupName.trim() === '') {
        return { valid: false, message: 'Group name cannot be empty' };
    }

    // Check for underscores (not allowed in group names)
    if (groupName.includes('_')) {
        return { valid: false, message: 'Group names cannot contain underscores' };
    }

    // Check for valid characters (letters and numbers only)
    if (!/^[a-zA-Z0-9]+$/.test(groupName)) {
        return { valid: false, message: 'Group names can only contain letters and numbers' };
    }

    return { valid: true, message: '' };
}
window.validateGroupNameFormat = validateGroupNameFormat;

/**
 * Checks if the new group name is available
 */
function checkGroupNameAvailability() {
    const input = document.getElementById('rename-group-input');
    if (!input) return;
    const newGroupName = input.value.trim();
    const messageEl = document.getElementById('rename-validation-message');
    const saveBtn = document.getElementById('rename-save-btn');

    // Validate format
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
        // Check if same as current
        if (newGroupName === context.currentGroupName) {
            input.classList.remove('valid');
            input.classList.add('invalid');
            messageEl.textContent = '❌ New name must be different from current name';
            messageEl.className = 'rename-validation-message error';
            saveBtn.disabled = true;
            return;
        }

        // Check if group name already exists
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
        // Multi-selection check
        input.classList.remove('invalid');
        input.classList.add('valid');
        messageEl.textContent = `✅ Group name "g-${newGroupName}" ready to apply for ${context.selectedObjects.length} objects!`;
        messageEl.className = 'rename-validation-message success';
        saveBtn.disabled = false;
    }
}
window.checkGroupNameAvailability = checkGroupNameAvailability;

/**
 * Saves the group rename
 */
function saveGroupRename() {
    const context = window.renameGroupContext;
    if (!context) return;

    const input = document.getElementById('rename-group-input');
    const newGroupName = input.value.trim();

    // Validate format
    const formatCheck = window.validateGroupNameFormat(newGroupName);
    if (!formatCheck.valid) {
        window.showNotification(formatCheck.message, 'error');
        return;
    }

    if (!context.isMulti) {
        const oldGroupPrefix = `g-${context.currentGroupName}_`;
        const newGroupPrefix = `g-${newGroupName}_`;

        // Find all objects in the group
        const objectsToRename = context.allObjects.filter(obj =>
            obj.UniqueName.startsWith(oldGroupPrefix)
        );

        console.log(`[RenameGroup] Renaming ${objectsToRename.length} objects from "${oldGroupPrefix}" to "${newGroupPrefix}"`);

        let renamedCount = 0;

        // Rename each object
        objectsToRename.forEach(obj => {
            const oldName = obj.UniqueName;
            const newName = oldName.replace(oldGroupPrefix, newGroupPrefix);

            // Update object
            obj.UniqueName = newName;

            // Update mesh map if it exists
            if (window.objectMeshes && window.objectMeshes.has(oldName)) {
                const mesh = window.objectMeshes.get(oldName);
                window.objectMeshes.delete(oldName);
                window.objectMeshes.set(newName, mesh);

                // Update mesh user data
                if (mesh.userData && mesh.userData.objectData) {
                    mesh.userData.objectData.UniqueName = newName;
                }
            }

            renamedCount++;
        });

        window.showNotification(`Successfully renamed ${renamedCount} objects from group "g-${context.currentGroupName}" to "g-${newGroupName}"`, 'success');

        // Close modal
        window.closeRenameGroupModal();

        // Call success callback if provided
        if (context.onSuccess) {
            context.onSuccess(newGroupName, renamedCount);
        }

        // Refresh UI if functions exist
        if (typeof window.populateObjectList === 'function' && window.sceneryObjects) {
            window.populateObjectList(window.sceneryObjects);
        }

        // Refresh display
        if (window.selectedObject && typeof window.selectObject === 'function') {
            window.selectObject(window.selectedObject);
        }
    } else {
        // Multi-selection rename logic
        const newGroupPrefix = `g-${newGroupName}_`;
        const selectedObjects = context.selectedObjects;
        const allObjects = context.allObjects;
        const pFunc = window.parseGroupName || parseGroupName;

        const existingNames = new Set(allObjects.map(o => o.UniqueName));
        // Remove old names of selected objects from existing set temporarily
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

            // Update mesh map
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

        if (context.onSuccess) {
            context.onSuccess(newGroupName, renamedCount);
        }

        if (typeof window.populateObjectList === 'function' && window.sceneryObjects) {
            window.populateObjectList(window.sceneryObjects);
        }

        if (typeof window.showMultiProperties === 'function' && window.selectedObjects) {
            window.showMultiProperties(window.selectedObjects);
        }

        if (typeof window.markDirty === 'function') window.markDirty();
    }
}
window.saveGroupRename = saveGroupRename;

/**
 * Shows a notification message
 * @param {string} message - The message to display
 * @param {string} type - 'success' or 'error'
 */
function showNotification(message, type = 'info') {
    // Create notification if it doesn't exist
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
        `;
        document.body.appendChild(notification);
    }

    // Set styles based on type
    if (type === 'success') {
        notification.style.background = 'linear-gradient(135deg, #00ff88 0%, #00c864 100%)';
        notification.style.color = '#000';
        notification.style.border = '2px solid #00ff88';
    } else if (type === 'error') {
        notification.style.background = 'linear-gradient(135deg, #ff5555 0%, #c83232 100%)';
        notification.style.color = '#fff';
        notification.style.border = '2px solid #ff5555';
    }

    notification.textContent = message;

    // Show notification
    setTimeout(() => {
        notification.style.opacity = '1';
        notification.style.transform = 'translateY(0)';
    }, 10);

    // Hide after 3 seconds
    setTimeout(() => {
        notification.style.opacity = '0';
        notification.style.transform = 'translateY(-20px)';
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
