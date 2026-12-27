// src/viewer/modals/save-prefab.js - Save Selected Objects as Prefab modal (with live library refresh)
import { EntityNameService } from '../../entity-name-service.js';
import { injectModalStyles, showNotification } from './modal-styles.js';

export function createSavePrefabModalHTML() {
    if (document.getElementById('save-prefab-modal')) return;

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
    injectModalStyles();

    document.addEventListener('keydown', (e) => {
        const modal = document.getElementById('save-prefab-modal');
        if (!modal || modal.style.display !== 'flex') return;
        if (e.key === 'Escape') {
            closeSavePrefabModal();
        } else if (e.key === 'Enter') {
            confirmSavePrefab();
        }
    });
}

export function showSavePrefabModal(selectedObjects) {
    if (!selectedObjects || selectedObjects.length === 0) return;

    createSavePrefabModalHTML();

    const modal = document.getElementById('save-prefab-modal');
    const countEl = document.getElementById('prefab-modal-obj-count');
    const input = document.getElementById('save-prefab-input');
    const msgEl = document.getElementById('prefab-validation-message');

    if (countEl) countEl.textContent = `${selectedObjects.length} objects selected`;

    let suggestedName = '';
    for (const obj of selectedObjects) {
        if (obj && obj.UniqueName) {
            const parsed = EntityNameService.parseGroupName(obj.UniqueName);
            if (parsed.groupName) {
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

    window.savePrefabContext = { selectedObjects };
    modal.style.display = 'flex';
    if (input) input.focus();
}

export function closeSavePrefabModal() {
    const modal = document.getElementById('save-prefab-modal');
    if (modal) modal.style.display = 'none';
    window.savePrefabContext = null;
}

export async function confirmSavePrefab() {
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
            showNotification(`Saved prefab "${data.fileName}" with ${context.selectedObjects.length} objects`, 'success');
            closeSavePrefabModal();
            // Refresh prefab list so Library & Circle Generator see the new prefab immediately
            if (typeof window.fetchPrefabs === 'function') {
                await window.fetchPrefabs();
                if (typeof window.populateItemSelect === 'function') {
                    window.populateItemSelect();
                }
            }
        } else if (msgEl) {
            msgEl.textContent = `❌ Error: ${data.error || 'Failed to save'}`;
            msgEl.className = 'rename-validation-message error';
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

            showNotification(`Downloaded prefab file "${safeName}.json"`, 'success');
            closeSavePrefabModal();
        } catch (downloadErr) {
            if (msgEl) {
                msgEl.textContent = `❌ Error: ${err.message}`;
                msgEl.className = 'rename-validation-message error';
            }
        }
    }
}

if (typeof window !== 'undefined') {
    window.createSavePrefabModalHTML = createSavePrefabModalHTML;
    window.showSavePrefabModal = showSavePrefabModal;
    window.closeSavePrefabModal = closeSavePrefabModal;
    window.confirmSavePrefab = confirmSavePrefab;
}
