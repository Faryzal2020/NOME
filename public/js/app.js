/**
 * Main Application Logic for Mission Editor
 */
import { TYPES_WITH_COMPLETE_ORDER } from './types.js';

// Expose core functions to global window object for cross-module access (e.g. validator.js)
window.loadMission = loadMission;
window.saveMission = saveMission;
window.showLoading = showLoading;
window.showNotification = showNotification;
window.refreshEntities = refreshEntities;
window.refreshObjectives = refreshObjectives;
window.refreshOutcomes = refreshOutcomes;

// ==================== Global State ====================
let currentMission = null;
let filteredEntities = [];
let allEntities = [];
const unsavedEntityNames = new Set();

function updateSaveButtonState() {
    const btnSave = document.getElementById('btn-save');
    if (!btnSave) return;
    const is3DDirty = typeof window.hasUnsavedChanges !== 'undefined' && window.hasUnsavedChanges;
    if (unsavedEntityNames.size > 0 || is3DDirty) {
        btnSave.innerHTML = '💾 Save <span class="inline-block w-2 h-2 rounded-full bg-amber-400 ml-1 animate-pulse" title="Unsaved changes"></span>';
        btnSave.classList.add('border-amber-400/80');
    } else {
        btnSave.innerHTML = '💾 Save';
        btnSave.classList.remove('border-amber-400/80');
    }
}
window.updateSaveButtonState = updateSaveButtonState;

// ==================== Unified History System ====================
window.takeSnapshot = (description) => {
    // Sync 3D Scenery if present before saving snapshot
    if (window.sceneryObjects && Array.isArray(window.sceneryObjects)) {
        if (typeof window.syncMissionDataCategories === 'function') {
            window.syncMissionDataCategories(currentMission);
        } else {
            currentMission.scenery = window.sceneryObjects;
        }
    }
    appState.set('mission', currentMission);
    appState.saveSnapshot(description);
    updateSaveButtonState();
};

window.addEventListener('load', () => {
    appState.addEventListener('undo-stack-changed', () => {
        const undoStack = appState.get('undoStack');
        const latestEl = document.getElementById('history-latest-action');
        const listUl = document.getElementById('history-list-ul');
        const btnUndo = document.getElementById('btn-undo');
        const btnRedo = document.getElementById('btn-redo');
        
        if (btnUndo) btnUndo.disabled = !appState.canUndo();
        if (btnRedo) btnRedo.disabled = !appState.canRedo();

        if (latestEl && listUl) {
            if (undoStack && undoStack.length > 0) {
                const latest = undoStack[undoStack.length - 1];
                latestEl.textContent = latest.description || 'Action';
                
                // Populate dropdown
                listUl.innerHTML = '';
                // Show in reverse chronological order (newest at top)
                [...undoStack].reverse().forEach(item => {
                    const li = document.createElement('li');
                    li.className = 'px-3 py-1.5 text-xs text-[var(--text-primary)] hover:bg-[var(--bg-input)] cursor-pointer truncate border-b border-[var(--border-dark)] last:border-0';
                    li.textContent = item.description || 'Action';
                    listUl.appendChild(li);
                });
            } else {
                latestEl.textContent = 'No recent changes';
                listUl.innerHTML = '<li class="px-3 py-1.5 text-xs text-gray-400">Empty</li>';
            }
        }
    });

    appState.addEventListener('state-restored', (e) => {
        if (e.detail && e.detail.mission) {
            currentMission = e.detail.mission;
            window.currentMission = currentMission;
            refreshEntities();
            refreshObjectives();
            refreshOutcomes();
        }
    });
});

// ==================== Initialization ====================

document.addEventListener('DOMContentLoaded', async () => {
    console.log('Mission Editor initializing...');

    // Load mission automatically
    await loadMission();

    // Set up event listeners
    setupEventListeners();

    // Set up keyboard shortcuts
    setupKeyboardShortcuts();
});

// ==================== Mission Loading ====================

async function loadMission() {
    showLoading(true);

    try {
        const response = await api.loadMission();
        currentMission = response.mission;
        window.currentMission = currentMission;
        unsavedEntityNames.clear();
        updateSaveButtonState();
        appState.setMission(response.mission, response.stats, response.path);

        // Update UI
        updateStats(response.stats);
        await populateMissionDropdown();
        await loadBackups();

        // Load entities
        await refreshEntities();

        // Check for ?select= or ?focus= parameter in URL
        const urlParams = new URLSearchParams(window.location.search);
        const selectName = urlParams.get('select') || urlParams.get('focus');
        if (selectName) {
            const matchedEntity = allEntities.find(e => e.UniqueName === selectName);
            if (matchedEntity) {
                appState.clearSelection();
                appState.toggleEntitySelection(matchedEntity.UniqueName);
                renderEntityList(filteredEntities);
                updateSelectionCount();
                setTimeout(() => {
                    const selectedElement = document.querySelector(`.entity-item[data-unique-name="${CSS.escape(selectName)}"]`);
                    if (selectedElement) {
                        selectedElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }
                }, 100);
            }
        }

        showNotification('Mission loaded successfully', 'success');
    } catch (err) {
        console.error('Failed to load mission:', err);
        showNotification('Failed to load mission: ' + err.message, 'error');
    } finally {
        showLoading(false);
    }
}

async function saveMission(options = {}) {
    try {
        showLoading(true);
        let description;
        if (options && options.description !== undefined) {
            description = options.description;
        } else {
            const userPrompt = prompt('Enter save description (optional):');
            if (userPrompt === null) {
                // User pressed Cancel on prompt
                showLoading(false);
                return false;
            }
            description = userPrompt || 'Manual save';
        }

        // Synchronize any 3D Scenery changes from the Scenery Viewer if it has been loaded
        if (window.sceneryObjects && Array.isArray(window.sceneryObjects)) {
            if (typeof window.syncMissionDataCategories === 'function') {
                window.syncMissionDataCategories(currentMission);
            } else {
                currentMission.scenery = window.sceneryObjects;
            }
        }

        await api.saveMission(currentMission, description);
        unsavedEntityNames.clear();
        if (typeof window.clearDirty === 'function') {
            window.clearDirty();
        } else {
            window.hasUnsavedChanges = false;
        }
        updateSaveButtonState();

        // Reload backups & update views
        await loadBackups();
        await refreshEntities();

        showNotification('Mission saved to disk successfully', 'success');
        return true;
    } catch (err) {
        console.error('Save failed:', err);
        showNotification('Failed to save: ' + err.message, 'error');
        return false;
    } finally {
        showLoading(false);
    }
}

// ==================== Entity Management ====================

async function refreshEntities(filters = {}) {
    try {
        if (!currentMission) {
            allEntities = [];
        } else {
            const categories = ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'missiles'];
            allEntities = [];
            categories.forEach(cat => {
                if (Array.isArray(currentMission[cat])) {
                    currentMission[cat].forEach(item => {
                        allEntities.push({
                            ...item,
                            category: cat
                        });
                    });
                }
            });
        }

        const searchInput = document.getElementById('entity-search');
        const catSelect = document.getElementById('filter-category');
        const facSelect = document.getElementById('filter-faction');

        const pattern = (filters.pattern !== undefined ? filters.pattern : (searchInput ? searchInput.value : '')) || '';
        const categoryFilter = filters.category || (catSelect ? catSelect.value : 'all');
        const factionFilter = filters.faction || (facSelect ? facSelect.value : 'all');

        const patLower = pattern.trim().toLowerCase();

        filteredEntities = allEntities.filter(entity => {
            if (categoryFilter && categoryFilter !== 'all' && entity.category !== categoryFilter) {
                return false;
            }
            if (factionFilter && factionFilter !== 'all' && (entity.faction || 'Neutral') !== factionFilter && entity.faction !== factionFilter) {
                return false;
            }
            if (patLower) {
                const uName = (entity.UniqueName || '').toLowerCase();
                const typeName = (entity.type || '').toLowerCase();
                if (!uName.includes(patLower) && !typeName.includes(patLower)) {
                    return false;
                }
            }
            return true;
        });

        renderEntityList(filteredEntities);
        updateEntityCount();
    } catch (err) {
        console.error('Failed to load entities:', err);
        showNotification('Failed to load entities: ' + err.message, 'error');
    }
}

function renderEntityList(entities) {
    const container = document.getElementById('entity-list-content');
    container.innerHTML = '';

    if (entities.length === 0) {
        container.innerHTML = '<div class="text-text-secondary text-center py-8">No entities found</div>';
        return;
    }

    // Render entities
    entities.forEach(entity => {
        const item = document.createElement('div');
        item.className = 'entity-item p-3 mb-2 rounded border border-gray-700 flex items-center justify-between';
        item.dataset.uniqueName = entity.UniqueName;

        const isSelected = appState.get('selectedEntities').has(entity.UniqueName);
        if (isSelected) {
            item.classList.add('selected');
        }

        const isUnsaved = unsavedEntityNames.has(entity.UniqueName);
        const unsavedMarker = isUnsaved 
            ? `<span class="inline-block w-2 h-2 rounded-full bg-amber-400 ml-1.5 shrink-0" title="Unsaved changes in memory">•</span>` 
            : '';

        const categoryColor = getCategoryColor(entity.category);

        item.innerHTML = `
            <div class="flex items-center gap-3 flex-1 truncate mr-2">
                <div class="w-1 h-8 rounded shrink-0" style="background-color: ${categoryColor}"></div>
                <div class="flex-1 truncate">
                    <div class="font-medium flex items-center">
                        <span class="truncate">${entity.UniqueName}</span>
                        ${unsavedMarker}
                    </div>
                    <div class="text-sm text-text-secondary truncate">
                        ${entity.type} • ${entity.category} • ${entity.faction || 'Neutral'}
                    </div>
                </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                <div class="text-text-secondary text-sm mr-2 hidden sm:block">
                    ${entity.globalPosition ? `(${Math.round(entity.globalPosition.x)}, ${Math.round(entity.globalPosition.z)})` : ''}
                </div>
                <button class="btn-view-3d flex items-center gap-1 px-2 py-1 bg-gradient-to-r from-cyan-700 to-teal-700 text-white rounded text-xs font-semibold hover:opacity-90 transition-opacity" title="View in 3D Scenery Viewer">
                    🌐 View in 3D
                </button>
            </div>
        `;

        // View in 3D click handler (SPA transition)
        item.querySelector('.btn-view-3d').addEventListener('click', (e) => {
            e.stopPropagation(); // Don't select the item in 2D list
            window.dispatchEvent(new CustomEvent('change-view', { detail: 'viewer' }));
            setTimeout(() => {
                if (typeof window.selectObjectByName === 'function') {
                    window.selectObjectByName(entity.UniqueName);
                }
            }, 100);
        });

        item.addEventListener('click', (e) => {
            if (e.ctrlKey || e.metaKey) {
                appState.toggleEntitySelection(entity.UniqueName);
                item.classList.toggle('selected');
            } else {
                appState.clearSelection();
                appState.toggleEntitySelection(entity.UniqueName);
                document.querySelectorAll('.entity-item').forEach(el => el.classList.remove('selected'));
                item.classList.add('selected');
            }
            updateSelectionCount();
        });

        container.appendChild(item);
    });
}

function getCategoryColor(category) {
    const colors = {
        'aircraft': '#ff9800',
        'vehicles': '#795548',
        'ships': '#00bcd4',
        'buildings': '#9e9e9e',
        'scenery': '#607d8b'
    };
    return colors[category] || '#666';
}

// ==================== Objectives/Outcomes Management ====================

async function refreshObjectives() {
    try {
        const response = await api.getObjectives();
        renderObjectivesList(response.objectives);
    } catch (err) {
        console.error('Failed to load objectives:', err);
    }
}

async function refreshOutcomes() {
    try {
        const response = await api.getOutcomes();
        renderOutcomesList(response.outcomes);
    } catch (err) {
        console.error('Failed to load outcomes:', err);
    }
}

function renderObjectivesList(objectives) {
    const container = document.getElementById('objectives-list');

    // Container may not exist if in split-screen editor mode
    if (!container) {
        console.log('[App] objectives-list container not found (may be in editor mode)');
        return;
    }

    container.innerHTML = '';

    if (objectives.length === 0) {
        container.innerHTML = '<div class="text-text-secondary text-center py-8">No objectives found</div>';
        return;
    }

    objectives.forEach(obj => {
        const item = document.createElement('div');
        item.className = 'p-4 mb-3 rounded bg-bg-secondary border border-gray-700 cursor-pointer hover:bg-state-hover transition-colors';

        // Extract CompleteOrder from Data array
        let completeOrder = -1; // -1 = None/Not applicable
        const typesWithCompleteOrder = TYPES_WITH_COMPLETE_ORDER; // DestroyUnits, SpotUnit, CompleteOtherObjective
        if (typesWithCompleteOrder.includes(obj.Type) && obj.Data && obj.Data.length > 0 && obj.Data[0].StringValue === '') {
            completeOrder = obj.Data[0].FloatValue || 0;
        }

        const targetCount = obj.Data ? obj.Data.length : 0;
        const outcomeCount = obj.Outcomes ? obj.Outcomes.length : 0;

        item.innerHTML = `
            <div class="flex items-center justify-between mb-2">
                <div class="font-bold text-entity-objective">${obj.DisplayName || obj.UniqueName}</div>
                <div class="text-sm text-text-secondary">${obj.TypeName}</div>
            </div>
            <div class="text-sm text-text-secondary mb-2">
                Targets: ${targetCount} • Outcomes: ${outcomeCount} • Order: ${getCompleteOrderLabel(completeOrder)}
            </div>
            ${obj.Outcomes && obj.Outcomes.length > 0 ? `
                <div class="text-sm">
                    <div class="text-text-secondary mb-1">Triggers:</div>
                    <div class="flex flex-wrap gap-1">
                        ${obj.Outcomes.map(out => `<span class="px-2 py-1 bg-entity-outcome text-white text-xs rounded">${out}</span>`).join('')}
                    </div>
                </div>
            ` : ''}
        `;

        // Make objectives clickable - open in split-screen editor
        item.addEventListener('click', () => {
            objectiveEditor.showEditor(obj);
        });

        container.appendChild(item);
    });
}

// Modal assignment handlers
function setupAssignmentModals() {
    // Entity assignment modal
    const entityAssignConfirm = document.getElementById('btn-entity-assign-confirm');
    const entityAssignCancel = document.getElementById('btn-entity-assign-cancel');

    if (entityAssignConfirm) {
        entityAssignConfirm.addEventListener('click', () => {
            const selected = Array.from(document.querySelectorAll('.entity-assign-item.bg-state-selected'))
                .map(el => el.dataset.uniqueName);

            if (selected.length > 0 && objectiveEditor.currentObjective) {
                // Add to Data array
                if (!objectiveEditor.currentObjective.Data) {
                    objectiveEditor.currentObjective.Data = [];
                }

                // Check if first entry is CompleteOrder marker
                const hasCompleteOrder = objectiveEditor.currentObjective.Data.length > 0 &&
                    objectiveEditor.currentObjective.Data[0].StringValue === '';

                selected.forEach(entityName => {
                    objectiveEditor.currentObjective.Data.push({
                        StringValue: entityName,
                        FloatValue: 0,
                        VectorValue: { x: 0, y: 0, z: 0 }
                    });
                });

                objectiveEditor.renderEditor();
                objectiveEditor.attachSaveButtonListener(); // Re-attach save button listener
                document.getElementById('entity-assign-modal').classList.remove('show');
            }
        });
    }

    if (entityAssignCancel) {
        entityAssignCancel.addEventListener('click', () => {
            document.getElementById('entity-assign-modal').classList.remove('show');
        });
    }

    // Outcome assignment modal
    const outcomeAssignConfirm = document.getElementById('btn-outcome-assign-confirm');
    const outcomeAssignCancel = document.getElementById('btn-outcome-assign-cancel');

    if (outcomeAssignConfirm) {
        outcomeAssignConfirm.addEventListener('click', () => {
            const selected = Array.from(document.querySelectorAll('.outcome-assign-item.bg-state-selected'))
                .map(el => el.dataset.uniqueName);

            if (selected.length > 0 && objectiveEditor.currentObjective) {
                if (!objectiveEditor.currentObjective.Outcomes) {
                    objectiveEditor.currentObjective.Outcomes = [];
                }

                selected.forEach(outcomeName => {
                    if (!objectiveEditor.currentObjective.Outcomes.includes(outcomeName)) {
                        objectiveEditor.currentObjective.Outcomes.push(outcomeName);
                    }
                });

                objectiveEditor.renderEditor();
                objectiveEditor.attachSaveButtonListener(); // Re-attach save button listener
                document.getElementById('outcome-assign-modal').classList.remove('show');
            }
        });
    }

    if (outcomeAssignCancel) {
        outcomeAssignCancel.addEventListener('click', () => {
            document.getElementById('outcome-assign-modal').classList.remove('show');
        });
    }

    // Entity assign filters
    const entitySearchInput = document.getElementById('entity-assign-search');
    const entityCategoryFilter = document.getElementById('entity-assign-category');
    const entityFactionFilter = document.getElementById('entity-assign-faction');

    if (entitySearchInput) {
        entitySearchInput.addEventListener('input', debounce(async (e) => {
            await filterAndLoadEntitiesForAssignment();
        }, 300));
    }

    if (entityCategoryFilter) {
        entityCategoryFilter.addEventListener('change', async () => {
            await filterAndLoadEntitiesForAssignment();
        });
    }

    if (entityFactionFilter) {
        entityFactionFilter.addEventListener('change', async () => {
            await filterAndLoadEntitiesForAssignment();
        });
    }
}

async function filterAndLoadEntitiesForAssignment() {
    const pattern = document.getElementById('entity-assign-search')?.value || '';
    const category = document.getElementById('entity-assign-category')?.value || '';
    const faction = document.getElementById('entity-assign-faction')?.value || '';

    try {
        const response = await api.getEntities({ pattern, category, faction });
        const container = document.getElementById('entity-assign-list');

        container.innerHTML = response.entities.map(entity => `
            <div class="entity-assign-item p-2 mb-1 rounded border border-gray-700 cursor-pointer hover:bg-state-hover"
                 data-unique-name="${entity.UniqueName}">
                <div class="font-medium text-sm">${entity.UniqueName}</div>
                <div class="text-xs text-text-secondary">${entity.type} • ${entity.category}</div>
            </div>
        `).join('');

        // Add click handlers
        document.querySelectorAll('.entity-assign-item').forEach(item => {
            item.addEventListener('click', () => {
                item.classList.toggle('bg-state-selected');
            });
        });
    } catch (err) {
        console.error('Failed to filter entities:', err);
    }
}

function renderOutcomesList(outcomes) {
    const container = document.getElementById('outcomes-list');
    if (!container) return; // Container doesn't exist when editor is open

    container.innerHTML = '';

    if (outcomes.length === 0) {
        container.innerHTML = '<div class="text-text-secondary text-center py-8">No outcomes found</div>';
        return;
    }

    outcomes.forEach(out => {
        const item = document.createElement('div');
        item.className = 'p-4 mb-3 rounded bg-bg-secondary border border-gray-700 cursor-pointer hover:bg-state-hover transition-colors';

        const dataCount = out.Data ? out.Data.length : 0;

        item.innerHTML = `
            <div class="flex items-center justify-between mb-2">
                <div class="font-bold text-entity-outcome">${out.DisplayName || out.UniqueName}</div>
                <div class="text-sm text-text-secondary">${out.TypeName}</div>
            </div>
            <div class="text-sm text-text-secondary">
                Data entries: ${dataCount}
            </div>
        `;

        // Make outcomes clickable - open in split-screen editor
        item.addEventListener('click', () => {
            outcomeEditor.showEditor(out);
        });

        container.appendChild(item);
    });
}

function getCompleteOrderLabel(order) {
    const labels = { '-1': 'None', 0: 'ANY', 1: 'ALL', 2: 'IN ORDER' };
    return labels[order] || 'UNKNOWN';
}

// ==================== Bulk Assignment ====================

// Duplicates removed (replaced by newer versions below)

// ==================== UI Updates ====================

function updateStats(stats) {
    if (!stats) return;

    document.getElementById('stat-aircraft').textContent = stats.byCategory.aircraft;
    document.getElementById('stat-vehicles').textContent = stats.byCategory.vehicles;
    document.getElementById('stat-ships').textContent = stats.byCategory.ships;
    document.getElementById('stat-buildings').textContent = stats.byCategory.buildings;
    document.getElementById('stat-objectives').textContent = stats.objectives;
    document.getElementById('stat-outcomes').textContent = stats.outcomes;
}

// Store available missions globally
let availableMissions = [];

/**
 * Populate the mission dropdown with available missions
 */
async function populateMissionDropdown() {
    const select = document.getElementById('mission-select');
    if (!select) return;

    try {
        const response = await api.listMissions();
        availableMissions = response.missions;

        select.innerHTML = '';

        if (availableMissions.length === 0) {
            select.innerHTML = '<option value="">No missions found</option>';
            return;
        }

        availableMissions.forEach(mission => {
            const option = document.createElement('option');
            option.value = mission.path;
            option.textContent = mission.name;
            select.appendChild(option);
        });

        // Select the current mission
        updateMissionDropdownSelection();

    } catch (err) {
        console.error('Failed to load missions list:', err);
        select.innerHTML = '<option value="">Failed to load missions</option>';
    }
}

/**
 * Update the dropdown selection to match the current mission
 */
function updateMissionDropdownSelection() {
    const select = document.getElementById('mission-select');
    if (!select) return;

    const currentPath = appState.get('missionPath');
    if (currentPath) {
        // Normalize paths for comparison (Windows paths can have different separators)
        const normalizedCurrentPath = currentPath.replace(/\//g, '\\').toLowerCase();

        for (let i = 0; i < select.options.length; i++) {
            const optionPath = select.options[i].value.replace(/\//g, '\\').toLowerCase();
            if (optionPath === normalizedCurrentPath) {
                select.selectedIndex = i;
                break;
            }
        }
    }
}

function hasAnyUnsavedChanges() {
    const hasEntityUnsaved = typeof unsavedEntityNames !== 'undefined' && unsavedEntityNames.size > 0;
    const hasViewerUnsaved = typeof window.hasUnsavedChanges !== 'undefined' && window.hasUnsavedChanges === true;
    return hasEntityUnsaved || hasViewerUnsaved;
}

function showUnsavedChangesModal() {
    return new Promise((resolve) => {
        const modal = document.getElementById('unsaved-confirm-modal');
        if (!modal) {
            const save = confirm('You have unsaved changes. Click OK to Save & Load, or Cancel to discard and load.');
            resolve(save ? 'save' : 'dontsave');
            return;
        }

        modal.classList.add('active');

        const btnCancel = document.getElementById('btn-unsaved-cancel');
        const btnCancelX = document.getElementById('btn-unsaved-cancel-x');
        const btnDontSave = document.getElementById('btn-unsaved-dont-save');
        const btnSaveLoad = document.getElementById('btn-unsaved-save-load');

        function cleanup(choice) {
            modal.classList.remove('active');
            if (btnCancel) btnCancel.onclick = null;
            if (btnCancelX) btnCancelX.onclick = null;
            if (btnDontSave) btnDontSave.onclick = null;
            if (btnSaveLoad) btnSaveLoad.onclick = null;
            resolve(choice);
        }

        if (btnCancel) btnCancel.onclick = () => cleanup('cancel');
        if (btnCancelX) btnCancelX.onclick = () => cleanup('cancel');
        if (btnDontSave) btnDontSave.onclick = () => cleanup('dontsave');
        if (btnSaveLoad) btnSaveLoad.onclick = () => cleanup('save');
    });
}

/**
 * Change to a different mission
 */
async function changeMission(newPath) {
    if (!newPath) return;

    // Check if newPath is same as current mission path
    const currentPath = appState.get('missionPath');
    if (currentPath && newPath.replace(/\//g, '\\').toLowerCase() === currentPath.replace(/\//g, '\\').toLowerCase()) {
        return;
    }

    if (hasAnyUnsavedChanges()) {
        const userChoice = await showUnsavedChangesModal();
        if (userChoice === 'cancel') {
            updateMissionDropdownSelection();
            return;
        } else if (userChoice === 'save') {
            const saved = await saveMission({ description: 'Auto-save before changing mission' });
            if (!saved) {
                updateMissionDropdownSelection();
                return;
            }
        } else if (userChoice === 'dontsave') {
            unsavedEntityNames.clear();
            if (typeof window.clearDirty === 'function') window.clearDirty();
            else window.hasUnsavedChanges = false;
            updateSaveButtonState();
        }
    }

    try {
        showLoading(true);

        // Set the new mission path on the server
        await api.setMissionPath(newPath);

        // Reload the mission
        const response = await api.loadMission();
        currentMission = response.mission;
        window.currentMission = currentMission;
        unsavedEntityNames.clear();
        if (typeof window.clearDirty === 'function') window.clearDirty();
        else window.hasUnsavedChanges = false;
        updateSaveButtonState();
        appState.setMission(response.mission, response.stats, response.path);

        // Update UI
        updateStats(response.stats);
        await loadBackups();
        await refreshEntities();

        // Refresh 3D Scenery Viewer if 3D viewer is loaded
        if (typeof window.loadMissionData === 'function') {
            await window.loadMissionData();
        }

        showNotification('Mission loaded successfully', 'success');
    } catch (err) {
        console.error('Failed to change mission:', err);
        showNotification('Failed to change mission: ' + err.message, 'error');

        // Revert dropdown selection to current mission
        updateMissionDropdownSelection();
    } finally {
        showLoading(false);
    }
}
window.changeMission = changeMission;

function updateEntityCount() {
    document.getElementById('entity-count').textContent = `${filteredEntities.length} entities`;
}

function updateSelectionCount() {
    const count = appState.getSelectionCount();
    const el = document.getElementById('selected-count');
    const assignBtn = document.getElementById('btn-assign-to');
    const editBtn = document.getElementById('btn-edit-entities');

    if (count > 0) {
        el.textContent = `${count} selected`;
        assignBtn.disabled = false;
        editBtn.disabled = false;
    } else {
        el.textContent = '';
        assignBtn.disabled = true;
        editBtn.disabled = true;
    }
}

async function loadBackups() {
    try {
        const response = await api.listBackups();
        const container = document.getElementById('backup-list');

        if (response.backups.length === 0) {
            container.innerHTML = '<div class="text-xs">No backups yet</div>';
            return;
        }

        container.innerHTML = response.backups.slice(0, 10).map(backup => {
            const date = new Date(backup.modified);
            const timeAgo = getTimeAgo(date);
            return `
                <div class="mb-2 text-xs cursor-pointer hover:text-text-accent" 
                     onclick="restoreBackup('${backup.name}')" 
                     title="${backup.name}">
                    ${timeAgo}
                </div>
            `;
        }).join('');
    } catch (err) {
        console.error('Failed to load backups:', err);
    }
}

async function restoreBackup(filename) {
    if (!confirm(`Restore from backup: ${filename}?`)) return;

    try {
        showLoading(true);
        await api.restoreBackup(filename);
        await loadMission();
        showNotification('Backup restored successfully', 'success');
    } catch (err) {
        console.error('Restore failed:', err);
        showNotification('Failed to restore: ' + err.message, 'error');
    } finally {
        showLoading(false);
    }
}

// ==================== Event Listeners ====================

function setupEventListeners() {
    // Tab buttons
    document.querySelectorAll('.tab-button').forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            switchTab(tab);
        });
    });

    // Save button
    document.getElementById('btn-save').addEventListener('click', saveMission);

    // Mission select dropdown
    const missionSelect = document.getElementById('mission-select');
    if (missionSelect) {
        missionSelect.addEventListener('change', async (e) => {
            const newPath = e.target.value;
            if (newPath) {
                await changeMission(newPath);
            }
        });
    }

    // Undo/Redo
    document.getElementById('btn-undo').addEventListener('click', () => {
        if (appState.undo()) {
            currentMission = appState.get('mission');
            refreshEntities();
        }
    });

    document.getElementById('btn-redo').addEventListener('click', () => {
        if (appState.redo()) {
            currentMission = appState.get('mission');
            refreshEntities();
        }
    });

    // Entity search
    document.getElementById('entity-search').addEventListener('input', debounce(async (e) => {
        const pattern = e.target.value;
        const category = document.getElementById('filter-category').value;
        const faction = document.getElementById('filter-faction').value;

        await refreshEntities({ pattern, category, faction });
    }, 300));

    // Filters
    document.getElementById('filter-category').addEventListener('change', async (e) => {
        const pattern = document.getElementById('entity-search').value;
        const faction = document.getElementById('filter-faction').value;

        await refreshEntities({ pattern, category: e.target.value, faction });
    });

    document.getElementById('filter-faction').addEventListener('change', async (e) => {
        const pattern = document.getElementById('entity-search').value;
        const category = document.getElementById('filter-category').value;

        await refreshEntities({ pattern, category, faction: e.target.value });
    });

    // Clear search
    document.getElementById('btn-clear-search').addEventListener('click', () => {
        document.getElementById('entity-search').value = '';
        document.getElementById('filter-category').value = '';
        document.getElementById('filter-faction').value = '';
        refreshEntities();
    });

    // Selection buttons
    document.getElementById('btn-select-all').addEventListener('click', () => {
        filteredEntities.forEach(entity => {
            appState.selectEntities([entity.UniqueName]);
        });
        renderEntityList(filteredEntities);
        updateSelectionCount();
    });

    document.getElementById('btn-clear-selection').addEventListener('click', () => {
        appState.clearSelection();
        renderEntityList(filteredEntities);
        updateSelectionCount();
    });

    document.getElementById('btn-assign-to').addEventListener('click', showBulkAssignModal);

    // Entity edit button
    document.getElementById('btn-edit-entities').addEventListener('click', showEntityEditorModal);

    // Bulk assign modal
    document.getElementById('bulk-assign-type').addEventListener('change', updateBulkAssignTargets);
    document.getElementById('btn-bulk-assign-confirm').addEventListener('click', performBulkAssign);
    document.getElementById('btn-bulk-assign-cancel').addEventListener('click', () => {
        document.getElementById('bulk-assign-modal').classList.remove('show');
    });

    // Set up assignment modals for objective editor
    setupAssignmentModals();

    // Set up outcome editor modals
    setupOutcomeEditorModals();

    // Run Validation button
    const runValidationBtn = document.getElementById('btn-run-validation');
    if (runValidationBtn) {
        runValidationBtn.addEventListener('click', runValidation);
    }
}

function setupOutcomeEditorModals() {
    // Objective selection modal (for outcome editor)
    const objectiveSelectConfirm = document.getElementById('btn-objective-select-confirm');
    const objectiveSelectCancel = document.getElementById('btn-objective-select-cancel');

    if (objectiveSelectConfirm) {
        objectiveSelectConfirm.addEventListener('click', () => {
            const selected = Array.from(document.querySelectorAll('.objective-select-item.bg-state-selected'))
                .map(el => el.dataset.uniqueName);

            const mode = document.getElementById('objective-select-mode')?.value;

            if (selected.length > 0 && outcomeEditor.currentOutcome) {
                if (mode === 'single') {
                    // For StopOrCompleteObjective - set single objective
                    const targetInput = document.getElementById('outcome-target-objective');
                    if (targetInput) {
                        targetInput.value = selected[0];
                    }
                } else {
                    // For StartObjective - add multiple objectives
                    if (!outcomeEditor.currentOutcome.Data) {
                        outcomeEditor.currentOutcome.Data = [];
                    }

                    selected.forEach(objName => {
                        outcomeEditor.currentOutcome.Data.push({
                            StringValue: objName,
                            FloatValue: 0,
                            VectorValue: { x: 0, y: 0, z: 0 }
                        });
                    });

                    outcomeEditor.renderEditor();
                }

                document.getElementById('objective-select-modal').classList.remove('show');
            }
        });
    }

    if (objectiveSelectCancel) {
        objectiveSelectCancel.addEventListener('click', () => {
            document.getElementById('objective-select-modal').classList.remove('show');
        });
    }

    // Handle entity assignment for outcomes (reuse existing modal but check context)
    const originalEntityConfirm = document.getElementById('btn-entity-assign-confirm');
    if (originalEntityConfirm) {
        // Store original handler
        const originalHandler = originalEntityConfirm.onclick;

        // Replace with context-aware handler
        originalEntityConfirm.onclick = null;
        originalEntityConfirm.addEventListener('click', () => {
            const assignType = document.getElementById('entity-assign-type')?.value;

            if (assignType === 'outcome-units') {
                // Outcome editor context
                const selected = Array.from(document.querySelectorAll('.entity-assign-item.bg-state-selected'))
                    .map(el => el.dataset.uniqueName);

                if (selected.length > 0 && outcomeEditor.currentOutcome) {
                    if (!outcomeEditor.currentOutcome.Data) {
                        outcomeEditor.currentOutcome.Data = [];
                    }

                    // Get existing entity names to prevent duplicates
                    const existingNames = new Set(
                        outcomeEditor.currentOutcome.Data
                            .filter(d => d.StringValue)
                            .map(d => d.StringValue)
                    );

                    let addedCount = 0;
                    let skippedCount = 0;

                    selected.forEach(entityName => {
                        if (!existingNames.has(entityName)) {
                            outcomeEditor.currentOutcome.Data.push({
                                StringValue: entityName,
                                FloatValue: 0,
                                VectorValue: { x: 0, y: 0, z: 0 }
                            });
                            existingNames.add(entityName);
                            addedCount++;
                        } else {
                            skippedCount++;
                        }
                    });

                    if (skippedCount > 0) {
                        console.log(`[OutcomeEditor] Added ${addedCount} units, skipped ${skippedCount} duplicates`);
                        showNotification(`Added ${addedCount} units, skipped ${skippedCount} duplicates`, 'success');
                    } else {
                        console.log(`[OutcomeEditor] Added ${addedCount} units`);
                    }

                    outcomeEditor.renderEditor();
                    outcomeEditor.setupDataEntryHandlers(); // Re-attach button handlers including Delete All
                    document.getElementById('entity-assign-modal').classList.remove('show');
                }
            } else {
                // Objectiveeditor context - call original handler logic
                const selected = Array.from(document.querySelectorAll('.entity-assign-item.bg-state-selected'))
                    .map(el => el.dataset.uniqueName);

                if (selected.length > 0 && objectiveEditor.currentObjective) {
                    if (!objectiveEditor.currentObjective.Data) {
                        objectiveEditor.currentObjective.Data = [];
                    }

                    selected.forEach(entityName => {
                        objectiveEditor.currentObjective.Data.push({
                            StringValue: entityName,
                            FloatValue: 0,
                            VectorValue: { x: 0, y: 0, z: 0 }
                        });
                    });

                    objectiveEditor.renderEditor();
                    objectiveEditor.attachSaveButtonListener(); // Re-attach save button listener
                    document.getElementById('entity-assign-modal').classList.remove('show');
                }
            }
        });
    }

    // Select All button for entity assignment modal
    const selectAllBtn = document.getElementById('btn-entity-assign-select-all');
    if (selectAllBtn) {
        selectAllBtn.addEventListener('click', () => {
            document.querySelectorAll('.entity-assign-item').forEach(item => {
                item.classList.add('bg-state-selected');
                // Apply visible background color directly for selection feedback
                item.style.backgroundColor = '#007acc';
                item.style.borderColor = '#0098ff';
            });
        });
    }
}

function switchTab(tab) {
    // Update buttons
    document.querySelectorAll('.tab-button').forEach(btn => {
        btn.classList.remove('tab-active');
    });
    document.querySelector(`[data-tab="${tab}"]`).classList.add('tab-active');

    // Update content
    document.querySelectorAll('.tab-content').forEach(content => {
        content.classList.add('hidden');
    });
    document.getElementById(`tab-${tab}`).classList.remove('hidden');

    // Load data for tab
    if (tab === 'objectives') {
        refreshObjectives();
    } else if (tab === 'outcomes') {
        refreshOutcomes();
    } else if (tab === 'graph') {
        // Initialize relationship graph
        if (!relationshipGraph.svg) {
            relationshipGraph.initialize();
        } else {
            relationshipGraph.refresh();
        }
    } else if (tab === 'validator') {
        if (typeof window.runValidation === 'function') {
            window.runValidation();
        }
    }
}

function setupKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey) {
            if (e.key === 's') {
                e.preventDefault();
                saveMission();
            } else if (e.key === 'z') {
                e.preventDefault();
                document.getElementById('btn-undo').click();
            } else if (e.key === 'y') {
                e.preventDefault();
                document.getElementById('btn-redo').click();
            }
        }
    });
}

// ==================== Bulk Assignment ====================

function showBulkAssignModal() {
    const selectedCount = appState.getSelectionCount();
    if (selectedCount === 0) {
        showNotification('Please select entities first', 'error');
        return;
    }

    document.getElementById('bulk-assign-count').textContent = selectedCount;
    document.getElementById('bulk-assign-modal').classList.add('show');

    // Update targets based on type
    updateBulkAssignTargets();
}

async function updateBulkAssignTargets() {
    const type = document.getElementById('bulk-assign-type').value;
    const targetSelect = document.getElementById('bulk-assign-target');
    const completeOrderSection = document.getElementById('complete-order-section');

    try {
        if (type === 'objective') {
            const response = await api.getObjectives();
            targetSelect.innerHTML = response.objectives.map(obj =>
                `<option value="${obj.UniqueName}">${obj.DisplayName || obj.UniqueName}</option>`
            ).join('');
            completeOrderSection.style.display = 'block';
        } else {
            const response = await api.getOutcomes();
            targetSelect.innerHTML = response.outcomes.map(out =>
                `<option value="${out.UniqueName}">${out.UniqueName} (${out.TypeName})</option>`
            ).join('');
            completeOrderSection.style.display = 'none';
        }
    } catch (err) {
        console.error('Failed to load targets:', err);
    }
}

async function performBulkAssign() {
    const selectedEntities = Array.from(appState.get('selectedEntities'));
    const type = document.getElementById('bulk-assign-type').value;
    const targetName = document.getElementById('bulk-assign-target').value;
    const completeOrder = parseInt(document.getElementById('bulk-assign-order').value);

    if (!targetName) {
        showNotification('Please select a target', 'error');
        return;
    }

    try {
        showLoading(true);

        if (type === 'objective') {
            // Find objective in mission
            const objective = currentMission.objectives.Objectives.find(obj => obj.UniqueName === targetName);
            if (!objective) {
                throw new Error('Objective not found');
            }

            // Initialize Data array if needed
            if (!objective.Data) {
                objective.Data = [];
            }

            // Check if we need to add/update CompleteOrder entry
            const typesWithCompleteOrder = TYPES_WITH_COMPLETE_ORDER; // DestroyUnits, SpotUnit, CompleteOtherObjective
            if (typesWithCompleteOrder.includes(objective.Type)) {
                // Check if first entry is CompleteOrder marker
                if (objective.Data.length > 0 && objective.Data[0].StringValue === '') {
                    objective.Data[0].FloatValue = completeOrder;
                } else {
                    // Insert CompleteOrder at beginning
                    objective.Data.unshift({
                        StringValue: '',
                        FloatValue: completeOrder,
                        VectorValue: { x: 0, y: 0, z: 0 }
                    });
                }
            }

            // Add selected entities to Data array
            selectedEntities.forEach(entityName => {
                // Avoid duplicates
                const exists = objective.Data.some(d => d.StringValue === entityName);
                if (!exists) {
                    objective.Data.push({
                        StringValue: entityName,
                        FloatValue: 0,
                        VectorValue: { x: 0, y: 0, z: 0 }
                    });
                }
            });

        } else {
            // Outcome assignment
            const outcome = currentMission.objectives.Outcomes.find(out => out.UniqueName === targetName);
            if (!outcome) {
                throw new Error('Outcome not found');
            }

            // Initialize Data array if needed
            if (!outcome.Data) {
                outcome.Data = [];
            }

            // Add selected entities to Data array
            selectedEntities.forEach(entityName => {
                // Avoid duplicates
                const exists = outcome.Data.some(d => d.StringValue === entityName);
                if (!exists) {
                    outcome.Data.push({
                        StringValue: entityName,
                        FloatValue: 0,
                        VectorValue: { x: 0, y: 0, z: 0 }
                    });
                }
            });
        }

        // Save mission
        const desc = `Bulk assign ${selectedEntities.length} entities to ${targetName}`;
        window.takeSnapshot('[2D] ' + desc);
        await api.saveMission(currentMission, desc);

        showNotification(`Successfully assigned ${selectedEntities.length} entities to ${targetName}`, 'success');
        document.getElementById('bulk-assign-modal').classList.remove('show');

        appState.clearSelection();
        updateSelectionCount();

    } catch (err) {
        console.error('Bulk assign failed:', err);
        showNotification('Failed to assign: ' + err.message, 'error');
    } finally {
        showLoading(false);
    }
}

// ==================== Entity Editing ====================

// ==================== Entity Editing ====================

function showEntityEditorModal() {
    const selectedCount = appState.getSelectionCount();
    if (selectedCount === 0) {
        showNotification('Please select entities first', 'error');
        return;
    }

    const selectedEntities = Array.from(appState.get('selectedEntities'));

    // Fetch full entity objects and categories
    const selectedObjects = [];
    selectedEntities.forEach(entityName => {
        for (let cat of ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'missiles']) {
            if (currentMission[cat]) {
                const found = currentMission[cat].find(e => e.UniqueName === entityName);
                if (found) {
                    selectedObjects.push({ entity: found, category: cat });
                    break;
                }
            }
        }
    });

    document.getElementById('entity-edit-count').textContent = selectedCount;
    document.getElementById('entity-editor-modal').classList.add('show');

    // Populate bulk factory datalist with AIRCRAFTS and VEHICLES
    const catalog = window.MISSION_CATALOG || {};
    const aircrafts = catalog.AIRCRAFTS || [];
    const vehicles = catalog.VEHICLES || [];
    const prodTypes = Array.from(new Set([...aircrafts, ...vehicles])).sort();
    const bulkDatalist = document.getElementById('bulk-factory-type-list');
    if (bulkDatalist) {
        bulkDatalist.innerHTML = prodTypes.map(t => `<option value="${t}">`).join('');
    }

    // Helper: Inspect uniform property across selected objects
    function getUniformValue(objects, getValFn) {
        if (!objects || objects.length === 0) return { isUniform: false, isApplicable: false, value: null };
        const firstVal = getValFn(objects[0]);
        for (let i = 1; i < objects.length; i++) {
            if (getValFn(objects[i]) !== firstVal) {
                return { isUniform: false, isApplicable: true, value: null };
            }
        }
        return { isUniform: true, isApplicable: true, value: firstVal };
    }

    // Helper to asynchronously refresh preset options for a specific aircraft type card
    async function refreshAircraftPresets(acType, selectedName = '') {
        const loadoutTypesContainer = document.getElementById('entity-loadout-types-container');
        if (!loadoutTypesContainer) return [];
        const selectEl = loadoutTypesContainer.querySelector(`.ac-preset-select[data-ac-type="${acType}"]`);
        if (!selectEl) return [];
        try {
            const res = await window.api.getAircraftLoadouts(acType);
            const loadouts = (res && res.loadouts && Array.isArray(res.loadouts)) ? res.loadouts : [];
            
            let optionsHTML = '<option value="">Select Preset...</option>';
            loadouts.forEach(ld => {
                const name = ld.LoadoutName || 'Unnamed Preset';
                const keys = (ld.Selected && Array.isArray(ld.Selected))
                    ? ld.Selected.map(s => s.Key).filter(Boolean)
                    : [];
                const keysStr = keys.slice(0, 3).join(', ') + (keys.length > 3 ? '...' : '');
                const displayLabel = keysStr ? `${name} (${keysStr})` : name;
                const isSelected = selectedName && name.toLowerCase() === selectedName.toLowerCase();
                const valStr = encodeURIComponent(JSON.stringify(ld));
                optionsHTML += `<option value="${valStr}" ${isSelected ? 'selected' : ''}>${displayLabel}</option>`;
            });
            selectEl.innerHTML = optionsHTML;
            return loadouts;
        } catch (err) {
            console.error(`Failed to load presets for ${acType}:`, err);
            selectEl.innerHTML = '<option value="">Select Preset...</option>';
            return [];
        }
    }

    // Helper to toggle section enabled state & visual greyed out status
    function setSectionState(checkbox, section) {
        const isChecked = checkbox.checked;
        section.classList.toggle('opacity-50', !isChecked);
        section.classList.toggle('pointer-events-none', !isChecked);
        section.querySelectorAll('input, select, button').forEach(el => {
            if (el !== checkbox) {
                el.disabled = !isChecked;
            }
        });
        if (section.id === 'entity-capture-section' && isChecked) {
            const capValInput = document.getElementById('entity-cap-value');
            const capValChk = document.getElementById('entity-cap-override-chk');
            if (capValInput && capValChk) {
                capValInput.disabled = !capValChk.checked;
            }
        }
    }

    // --- 1. Rename Section ---
    const baseNameInput = document.getElementById('entity-base-name');
    const startNumInput = document.getElementById('entity-start-number');
    const startNumContainer = document.getElementById('entity-start-num-container');

    if (selectedObjects.length === 1) {
        if (startNumContainer) startNumContainer.style.display = 'none';
        if (baseNameInput) {
            baseNameInput.value = selectedObjects[0].entity.UniqueName || '';
            baseNameInput.placeholder = 'e.g., Unit_1';
        }
    } else {
        if (startNumContainer) startNumContainer.style.display = 'block';
        if (baseNameInput) {
            baseNameInput.value = '';
            baseNameInput.placeholder = 'Varied';
        }
    }
    if (startNumInput) startNumInput.value = '1';

    // --- 2. Faction Section ---
    const factionSelect = document.getElementById('entity-faction-value');
    const factionUniform = getUniformValue(selectedObjects, o => o.entity.faction || '');
    if (factionSelect) {
        let variedOpt = factionSelect.querySelector('option[value="__VARIED__"]');
        if (!variedOpt) {
            variedOpt = document.createElement('option');
            variedOpt.value = '__VARIED__';
            variedOpt.textContent = 'Varied';
            variedOpt.disabled = true;
            variedOpt.hidden = true;
            factionSelect.prepend(variedOpt);
        }
        if (factionUniform.isUniform && factionUniform.value !== null) {
            factionSelect.value = factionUniform.value;
        } else {
            factionSelect.value = '__VARIED__';
        }
    }

    // --- 3. Hold Position Section ---
    const cardHoldpos = document.getElementById('card-holdposition');
    const holdposObjs = selectedObjects.filter(o => ['vehicles', 'ships'].includes(o.category));
    const holdposInput = document.getElementById('entity-holdposition-value');

    if (cardHoldpos) {
        if (holdposObjs.length === 0) {
            cardHoldpos.style.display = 'none';
        } else {
            cardHoldpos.style.display = 'flex';
            const countEl = document.getElementById('holdposition-applicable-count');
            if (countEl) countEl.textContent = selectedObjects.length > holdposObjs.length ? `(${holdposObjs.length} applicable)` : '';
        }
    }

    if (holdposInput && holdposObjs.length > 0) {
        holdposInput.indeterminate = false;
        const holdUniform = getUniformValue(holdposObjs, o => o.entity.HoldPosition === 1 || o.entity.HoldPosition === true ? 1 : 0);
        if (holdUniform.isUniform) {
            holdposInput.checked = holdUniform.value === 1;
        } else {
            holdposInput.checked = false;
            holdposInput.indeterminate = true;
        }
    }

    // --- 4. Skill Level Section (Non-aircraft mobile units) ---
    const cardSkill = document.getElementById('card-skill');
    const nonAircraftMobileObjs = selectedObjects.filter(o => ['vehicles', 'ships'].includes(o.category));
    const skillInput = document.getElementById('entity-skill-value');

    if (cardSkill) {
        if (nonAircraftMobileObjs.length === 0) {
            cardSkill.style.display = 'none';
        } else {
            cardSkill.style.display = 'flex';
            const countEl = document.getElementById('skill-applicable-count');
            if (countEl) countEl.textContent = selectedObjects.length > nonAircraftMobileObjs.length ? `(${nonAircraftMobileObjs.length} applicable)` : '';
        }
    }

    if (skillInput && nonAircraftMobileObjs.length > 0) {
        const skillUniform = getUniformValue(nonAircraftMobileObjs, o => o.entity.skill !== undefined ? o.entity.skill : 1.0);
        if (skillUniform.isUniform && skillUniform.value !== null) {
            skillInput.value = skillUniform.value;
            skillInput.placeholder = '1.0';
        } else {
            skillInput.value = '';
            skillInput.placeholder = 'Varied';
        }
    }

    // --- 5. Capture & Durability Section ---
    const capStrInput = document.getElementById('entity-cap-str-val');
    const capDefInput = document.getElementById('entity-cap-def-val');
    const indRow = document.getElementById('entity-indestructible-row');
    const indInput = document.getElementById('entity-indestructible-val');

    const capStrUniform = getUniformValue(selectedObjects, o => {
        if (o.entity.CaptureStrength && o.entity.CaptureStrength.Value !== undefined) {
            return o.entity.CaptureStrength.Value;
        }
        return o.category === 'vehicles' ? 1.0 : 0.0;
    });

    const capDefUniform = getUniformValue(selectedObjects, o => {
        if (o.entity.CaptureDefense && o.entity.CaptureDefense.Value !== undefined) {
            return o.entity.CaptureDefense.Value;
        }
        return o.category === 'vehicles' ? 1.0 : 0.0;
    });

    if (capStrInput) {
        if (capStrUniform.isUniform && capStrUniform.value !== null) {
            capStrInput.value = capStrUniform.value;
            capStrInput.placeholder = '0.0';
        } else {
            capStrInput.value = '';
            capStrInput.placeholder = 'Varied';
        }
    }

    if (capDefInput) {
        if (capDefUniform.isUniform && capDefUniform.value !== null) {
            capDefInput.value = capDefUniform.value;
            capDefInput.placeholder = '0.0';
        } else {
            capDefInput.value = '';
            capDefInput.placeholder = 'Varied';
        }
    }

    const indestructibleObjs = selectedObjects.filter(o => ['buildings', 'scenery'].includes(o.category));
    if (indRow) {
        if (indestructibleObjs.length === 0) {
            indRow.style.display = 'none';
        } else {
            indRow.style.display = 'flex';
            const indUniform = getUniformValue(indestructibleObjs, o => o.entity.indestructible === true);
            if (indInput) {
                indInput.indeterminate = false;
                if (indUniform.isUniform) {
                    indInput.checked = indUniform.value === true;
                } else {
                    indInput.checked = false;
                    indInput.indeterminate = true;
                }
            }
        }
    }

    // --- 6. Factory Options Section ---
    const cardFactory = document.getElementById('card-factory');
    const factoryObjs = selectedObjects.filter(o => o.category === 'buildings');
    const factoryTypeInput = document.getElementById('entity-factory-type-value');
    const factoryTimeInput = document.getElementById('entity-factory-time-value');

    if (cardFactory) {
        if (factoryObjs.length === 0) {
            cardFactory.style.display = 'none';
        } else {
            cardFactory.style.display = 'flex';
            const countEl = document.getElementById('factory-applicable-count');
            if (countEl) countEl.textContent = selectedObjects.length > factoryObjs.length ? `(${factoryObjs.length} applicable)` : '';
        }
    }

    if (factoryObjs.length > 0) {
        const factoryTypeUniform = getUniformValue(factoryObjs, o => o.entity.factoryOptions ? (o.entity.factoryOptions.productionType || '') : '');
        const factoryTimeUniform = getUniformValue(factoryObjs, o => o.entity.factoryOptions ? (o.entity.factoryOptions.productionTime !== undefined ? o.entity.factoryOptions.productionTime : 60) : 60);

        if (factoryTypeInput) {
            if (factoryTypeUniform.isUniform && factoryTypeUniform.value) {
                factoryTypeInput.value = factoryTypeUniform.value;
                factoryTypeInput.placeholder = 'e.g., Multirole1, Cricket...';
            } else {
                factoryTypeInput.value = '';
                factoryTypeInput.placeholder = 'Varied';
            }
        }
        if (factoryTimeInput) {
            if (factoryTimeUniform.isUniform && factoryTimeUniform.value !== null) {
                factoryTimeInput.value = factoryTimeUniform.value;
                factoryTimeInput.placeholder = '60';
            } else {
                factoryTimeInput.value = '';
                factoryTimeInput.placeholder = 'Varied';
            }
        }
    }

    // --- 8. Player Controlled Section (Aircraft) ---
    const cardPlayerCtrl = document.getElementById('card-player-controlled');
    const aircraftObjs = selectedObjects.filter(o => o.category === 'aircraft');
    const playerCtrlValInput = document.getElementById('entity-player-controlled-val');
    const playerPriorityValInput = document.getElementById('entity-player-priority-val');

    if (cardPlayerCtrl) {
        if (aircraftObjs.length === 0) {
            cardPlayerCtrl.style.display = 'none';
        } else {
            cardPlayerCtrl.style.display = 'flex';
            const countEl = document.getElementById('player-controlled-applicable-count');
            if (countEl) countEl.textContent = selectedObjects.length > aircraftObjs.length ? `(${aircraftObjs.length} applicable)` : '';
        }
    }

    if (aircraftObjs.length > 0) {
        const pcUniform = getUniformValue(aircraftObjs, o => o.entity.playerControlled === true);
        const prioUniform = getUniformValue(aircraftObjs, o => o.entity.playerControlledPriority !== undefined ? o.entity.playerControlledPriority : 0);

        if (playerCtrlValInput) {
            playerCtrlValInput.indeterminate = false;
            if (pcUniform.isUniform) {
                playerCtrlValInput.checked = pcUniform.value === true;
            } else {
                playerCtrlValInput.checked = false;
                playerCtrlValInput.indeterminate = true;
            }
        }
        if (playerPriorityValInput) {
            if (prioUniform.isUniform && prioUniform.value !== null) {
                playerPriorityValInput.value = prioUniform.value;
            } else {
                playerPriorityValInput.value = '';
                playerPriorityValInput.placeholder = 'Varied';
            }
        }
    }

    // --- 9. Aircraft Loadout Section ---
    const cardLoadout = document.getElementById('card-loadout');
    const loadoutTypesContainer = document.getElementById('entity-loadout-types-container');

    if (cardLoadout) {
        if (aircraftObjs.length === 0) {
            cardLoadout.style.display = 'none';
        } else {
            cardLoadout.style.display = 'flex';
            const countEl = document.getElementById('loadout-applicable-count');
            if (countEl) countEl.textContent = selectedObjects.length > aircraftObjs.length ? `(${aircraftObjs.length} applicable)` : '';
        }
    }

    if (aircraftObjs.length > 0 && loadoutTypesContainer) {
        const catalogHardpoints = (window.MISSION_CATALOG && window.MISSION_CATALOG.HARDPOINTS) ? window.MISSION_CATALOG.HARDPOINTS : {};

        // Group selected aircraft by type
        const aircraftsByType = {};
        aircraftObjs.forEach(o => {
            const acType = o.entity.type || 'Unknown';
            if (!aircraftsByType[acType]) aircraftsByType[acType] = [];
            aircraftsByType[acType].push(o.entity);
        });

        loadoutTypesContainer.innerHTML = '';

        Object.keys(aircraftsByType).sort().forEach(acType => {
            const units = aircraftsByType[acType];
            const hpCatalog = catalogHardpoints[acType];

            // Determine slot count
            let maxExistingSlots = 0;
            units.forEach(u => {
                if (u.savedLoadout && Array.isArray(u.savedLoadout.Selected)) {
                    if (u.savedLoadout.Selected.length > maxExistingSlots) {
                        maxExistingSlots = u.savedLoadout.Selected.length;
                    }
                }
            });

            const numSlots = (hpCatalog && hpCatalog.length > 0) ? hpCatalog.length : maxExistingSlots;

            const presetsHTML = `
                <div class="flex items-center gap-1.5">
                    <span class="text-[10px] text-text-secondary">Preset:</span>
                    <select class="ac-preset-select px-2 py-0.5 bg-bg-tertiary border border-gray-600 rounded text-[11px] text-text-primary max-w-[150px] truncate" data-ac-type="${acType}">
                        <option value="">Select Preset...</option>
                    </select>
                    <button type="button" class="btn-save-preset px-2 py-0.5 text-[10px] bg-blue-600 hover:bg-blue-500 text-white rounded font-medium transition-colors cursor-pointer" data-ac-type="${acType}">
                        Save Preset
                    </button>
                </div>
            `;

            // Build slots HTML
            let slotsHTML = '';
            if (numSlots === 0) {
                slotsHTML = `<div class="text-[11px] text-text-secondary italic col-span-2">No hardpoints configured for ${acType}</div>`;
            } else {
                for (let slotIdx = 0; slotIdx < numSlots; slotIdx++) {
                    const hpOptions = (hpCatalog && hpCatalog[slotIdx]) ? hpCatalog[slotIdx] : [];

                    // Collect existing keys across units of this type
                    const existingKeys = units.map(u => {
                        if (u.savedLoadout && Array.isArray(u.savedLoadout.Selected) && u.savedLoadout.Selected[slotIdx]) {
                            return u.savedLoadout.Selected[slotIdx].Key !== undefined ? u.savedLoadout.Selected[slotIdx].Key : '';
                        }
                        return '';
                    });

                    const firstVal = existingKeys[0] !== undefined ? existingKeys[0] : '';
                    const isUniform = existingKeys.every(v => v === firstVal);

                    // Combine hpOptions with any unique existing keys to ensure full dropdown options
                    const allOptionKeys = Array.from(new Set([...hpOptions, ...existingKeys])).sort();
                    const encodedOptions = encodeURIComponent(JSON.stringify(allOptionKeys));

                    slotsHTML += `
                        <div class="flex items-center gap-2 bg-bg-tertiary p-1.5 rounded border border-gray-700/80">
                            <span class="text-[10px] text-text-secondary font-bold w-12 shrink-0">Slot ${slotIdx + 1}</span>
                            <div class="flex-1 relative ac-combobox-wrapper" data-options="${encodedOptions}">
                                <div class="flex items-center">
                                    <input type="text" 
                                        class="ac-slot-input w-full px-2 py-1 bg-bg-secondary border border-gray-600 rounded-l text-xs text-text-primary focus:border-blue-500 focus:outline-none" 
                                        value="${isUniform ? firstVal : ''}" 
                                        placeholder="${isUniform ? 'Select or type weapon...' : 'Varied'}" 
                                        data-ac-type="${acType}" 
                                        data-slot-index="${slotIdx}"
                                        data-touched="false"
                                        autocomplete="off">
                                    <button type="button" class="ac-combobox-toggle px-2 py-1 bg-bg-tertiary border border-l-0 border-gray-600 rounded-r text-gray-400 hover:text-white hover:bg-gray-700 text-[10px] transition-colors cursor-pointer" tabindex="-1">
                                        ▼
                                    </button>
                                </div>
                                <div class="ac-combobox-dropdown hidden absolute left-0 right-0 top-full mt-1 bg-gray-900 border border-gray-700 rounded-md shadow-2xl max-h-48 overflow-y-auto z-50 text-xs py-1">
                                </div>
                            </div>
                        </div>
                    `;
                }
            }

            const cardHTML = `
                <div class="p-3 bg-bg-secondary border border-gray-700 rounded-lg space-y-2" data-ac-type="${acType}">
                    <div class="flex items-center justify-between border-b border-gray-700/70 pb-1.5">
                        <div class="flex items-center gap-2">
                            <span class="font-bold text-xs text-blue-400">✈️ ${acType}</span>
                            <span class="text-[10px] text-text-secondary bg-bg-tertiary px-1.5 py-0.5 rounded border border-gray-700">${units.length} unit${units.length > 1 ? 's' : ''}</span>
                        </div>
                        ${presetsHTML}
                    </div>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                        ${slotsHTML}
                    </div>
                </div>
            `;

            loadoutTypesContainer.insertAdjacentHTML('beforeend', cardHTML);

            // Populate presets asynchronously
            refreshAircraftPresets(acType);
        });

        // Initialize Custom Combobox handlers for all loadout slots
        loadoutTypesContainer.querySelectorAll('.ac-combobox-wrapper').forEach(wrapper => {
            let options = [];
            try {
                options = JSON.parse(decodeURIComponent(wrapper.dataset.options || '[]'));
            } catch(e) {}

            const input = wrapper.querySelector('.ac-slot-input');
            const toggleBtn = wrapper.querySelector('.ac-combobox-toggle');
            const dropdown = wrapper.querySelector('.ac-combobox-dropdown');
            if (!input || !dropdown) return;

            const renderDropdown = (filterQuery = '') => {
                const currentVal = input.value.trim();
                const query = filterQuery.toLowerCase();

                const filtered = options.filter(k => {
                    if (!query) return true;
                    const displayLabel = (k === '') ? '(empty / unmounted)' : k;
                    return displayLabel.toLowerCase().includes(query) || k.toLowerCase().includes(query);
                });

                if (filtered.length === 0) {
                    dropdown.innerHTML = `<div class="px-2.5 py-1.5 text-text-secondary italic text-[11px]">Custom value: "${filterQuery}"</div>`;
                    return;
                }

                dropdown.innerHTML = filtered.map(k => {
                    const isSelected = (k === currentVal);
                    const displayLabel = (k === '') ? '(Empty / Unmounted)' : k;
                    return `
                        <div class="ac-combobox-item px-2.5 py-1.5 hover:bg-blue-600 hover:text-white cursor-pointer transition-colors flex items-center justify-between text-[11px] ${isSelected ? 'bg-blue-900/60 text-blue-300 font-semibold' : 'text-text-primary'}" data-value="${k}">
                            <span class="truncate">${displayLabel}</span>
                            ${isSelected ? '<span class="text-[10px] text-blue-400 font-bold ml-2">✓</span>' : ''}
                        </div>
                    `;
                }).join('');
            };

            const openDropdown = (filterQuery = '') => {
                document.querySelectorAll('.ac-combobox-dropdown').forEach(d => {
                    if (d !== dropdown) d.classList.add('hidden');
                });
                renderDropdown(filterQuery);
                dropdown.classList.remove('hidden');
            };

            const closeDropdown = () => {
                dropdown.classList.add('hidden');
            };

            input.addEventListener('focus', () => {
                openDropdown('');
            });

            input.addEventListener('click', (e) => {
                e.stopPropagation();
                openDropdown('');
            });

            if (toggleBtn) {
                toggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (dropdown.classList.contains('hidden')) {
                        openDropdown('');
                    } else {
                        closeDropdown();
                    }
                });
            }

            input.addEventListener('input', (e) => {
                input.dataset.touched = "true";
                openDropdown(e.target.value);
            });

            dropdown.addEventListener('click', (e) => {
                const item = e.target.closest('.ac-combobox-item');
                if (item) {
                    e.stopPropagation();
                    const val = item.dataset.value;
                    input.value = val;
                    input.dataset.touched = "true";
                    closeDropdown();
                }
            });
        });

        // Add event listeners for preset selects
        loadoutTypesContainer.querySelectorAll('.ac-preset-select').forEach(sel => {
            sel.addEventListener('change', (e) => {
                const val = e.target.value;
                if (!val) return;
                const acType = e.target.dataset.acType;
                try {
                    const parsed = JSON.parse(decodeURIComponent(val));
                    if (parsed.Selected && Array.isArray(parsed.Selected)) {
                        const slotInputs = loadoutTypesContainer.querySelectorAll(`.ac-slot-input[data-ac-type="${acType}"]`);
                        slotInputs.forEach((inp, idx) => {
                            const key = parsed.Selected[idx] ? (parsed.Selected[idx].Key || '') : '';
                            inp.value = key;
                            inp.dataset.touched = "true";
                        });
                    }
                } catch(err) {
                    console.error('Failed to parse preset JSON:', err);
                }
            });
        });

        // Add event listeners for Save Preset buttons
        loadoutTypesContainer.querySelectorAll('.btn-save-preset').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const acType = e.currentTarget.dataset.acType;
                if (!acType) return;

                // Collect current loadout values for this acType
                const slotInputs = Array.from(loadoutTypesContainer.querySelectorAll(`.ac-slot-input[data-ac-type="${acType}"]`));
                const currentSelected = slotInputs.map(inp => ({ Key: inp.value.trim() }));

                // Fetch existing loadouts to determine incrementing default name
                let existingLoadouts = [];
                try {
                    const res = await window.api.getAircraftLoadouts(acType);
                    existingLoadouts = (res && res.loadouts && Array.isArray(res.loadouts)) ? res.loadouts : [];
                } catch(e) {}

                const existingNames = new Set(existingLoadouts.map(l => (l.LoadoutName || '').toLowerCase()));

                let counter = 1;
                let defaultName = `${acType}_Loadout_${counter}`;
                while (existingNames.has(defaultName.toLowerCase())) {
                    counter++;
                    defaultName = `${acType}_Loadout_${counter}`;
                }

                // Setup modal
                const modal = document.getElementById('save-preset-modal');
                const acTypeInput = document.getElementById('save-preset-actype');
                const acTypeLabel = document.getElementById('save-preset-actype-label');
                const nameInput = document.getElementById('preset-name-input');
                const errorEl = document.getElementById('save-preset-error');

                if (!modal) return;

                acTypeInput.value = acType;
                if (acTypeLabel) acTypeLabel.textContent = acType;
                if (nameInput) nameInput.value = defaultName;
                if (errorEl) {
                    errorEl.textContent = '';
                    errorEl.classList.add('hidden');
                }

                modal.dataset.selected = JSON.stringify(currentSelected);
                modal.classList.add('active');
                if (nameInput) {
                    nameInput.focus();
                    nameInput.select();
                }
            });
        });
    }

    // --- 10. Aircraft Livery Section ---
    const cardLivery = document.getElementById('card-livery');
    const liveryValInput = document.getElementById('entity-livery-val');
    const liveryTypeValInput = document.getElementById('entity-livery-type-val');
    const liveryNameValInput = document.getElementById('entity-livery-name-val');

    if (cardLivery) {
        if (aircraftObjs.length === 0) {
            cardLivery.style.display = 'none';
        } else {
            cardLivery.style.display = 'flex';
            const countEl = document.getElementById('livery-applicable-count');
            if (countEl) countEl.textContent = selectedObjects.length > aircraftObjs.length ? `(${aircraftObjs.length} applicable)` : '';
        }
    }

    if (aircraftObjs.length > 0) {
        const liveryUniform = getUniformValue(aircraftObjs, o => o.entity.livery !== undefined ? o.entity.livery : '1');
        const liveryTypeUniform = getUniformValue(aircraftObjs, o => o.entity.liveryType !== undefined ? o.entity.liveryType : 'N/A');
        const liveryNameUniform = getUniformValue(aircraftObjs, o => o.entity.liveryName !== undefined ? o.entity.liveryName : 'N/A');

        if (liveryValInput) {
            if (liveryUniform.isUniform && liveryUniform.value !== null) {
                liveryValInput.value = liveryUniform.value;
                liveryValInput.placeholder = '1';
            } else {
                liveryValInput.value = '';
                liveryValInput.placeholder = 'Varied';
            }
        }
        if (liveryTypeValInput) {
            liveryTypeValInput.value = (liveryTypeUniform.isUniform && liveryTypeUniform.value) ? liveryTypeUniform.value : 'N/A';
        }
        if (liveryNameValInput) {
            liveryNameValInput.value = (liveryNameUniform.isUniform && liveryNameUniform.value) ? liveryNameUniform.value : 'N/A';
        }
    }

    // --- 11. Entity Stats Section (Aircraft & Missiles) ---
    const cardStats = document.getElementById('card-stats');
    const missileObjs = selectedObjects.filter(o => o.category === 'missiles');
    const statsObjs = [...aircraftObjs, ...missileObjs];

    const rowStatsFuel = document.getElementById('row-stats-fuel');
    const rowStatsSkill = document.getElementById('row-stats-skill');
    const rowStatsBravery = document.getElementById('row-stats-bravery');
    const rowStatsStartingSpeed = document.getElementById('row-stats-starting-speed');
    const rowStatsTargetUnit = document.getElementById('row-stats-target-unit');
    const rowStatsGuidingUnit = document.getElementById('row-stats-guiding-unit');

    const fuelInput = document.getElementById('entity-fuel-val');
    const fuelDisplay = document.getElementById('entity-fuel-display');
    const skillSliderInput = document.getElementById('entity-skill-slider-val');
    const skillDisplay = document.getElementById('entity-skill-display');
    const braveryInput = document.getElementById('entity-bravery-val');
    const braveryDisplay = document.getElementById('entity-bravery-display');
    const startingSpeedInput = document.getElementById('entity-starting-speed-val');
    const targetUnitInput = document.getElementById('entity-target-unit-val');
    const guidingUnitInput = document.getElementById('entity-guiding-unit-val');

    if (cardStats) {
        if (statsObjs.length === 0) {
            cardStats.style.display = 'none';
        } else {
            cardStats.style.display = 'flex';
            const countEl = document.getElementById('stats-applicable-count');
            if (countEl) countEl.textContent = selectedObjects.length > statsObjs.length ? `(${statsObjs.length} applicable)` : '';
        }
    }

    if (rowStatsFuel) rowStatsFuel.style.display = aircraftObjs.length > 0 ? 'block' : 'none';
    if (rowStatsSkill) rowStatsSkill.style.display = aircraftObjs.length > 0 ? 'block' : 'none';
    if (rowStatsBravery) rowStatsBravery.style.display = aircraftObjs.length > 0 ? 'block' : 'none';
    if (rowStatsStartingSpeed) rowStatsStartingSpeed.style.display = statsObjs.length > 0 ? 'block' : 'none';

    if (fuelInput && fuelDisplay) {
        fuelInput.oninput = () => { fuelDisplay.textContent = fuelInput.value; };
    }
    if (skillSliderInput && skillDisplay) {
        skillSliderInput.oninput = () => { skillDisplay.textContent = skillSliderInput.value; };
    }
    if (braveryInput && braveryDisplay) {
        braveryInput.oninput = () => { braveryDisplay.textContent = braveryInput.value; };
    }

    if (aircraftObjs.length > 0) {
        const fuelUniform = getUniformValue(aircraftObjs, o => o.entity.fuel !== undefined ? o.entity.fuel : 1.0);
        const skillUniform = getUniformValue(aircraftObjs, o => o.entity.skill !== undefined ? o.entity.skill : 1.0);
        const braveryUniform = getUniformValue(aircraftObjs, o => o.entity.bravery !== undefined ? o.entity.bravery : 1.0);

        if (fuelInput) {
            fuelInput.value = fuelUniform.isUniform && fuelUniform.value !== null ? fuelUniform.value : 1.0;
            if (fuelDisplay) fuelDisplay.textContent = fuelInput.value;
        }
        if (skillSliderInput) {
            skillSliderInput.value = skillUniform.isUniform && skillUniform.value !== null ? skillUniform.value : 1.0;
            if (skillDisplay) skillDisplay.textContent = skillSliderInput.value;
        }
        if (braveryInput) {
            braveryInput.value = braveryUniform.isUniform && braveryUniform.value !== null ? braveryUniform.value : 1.0;
            if (braveryDisplay) braveryDisplay.textContent = braveryInput.value;
        }
    }

    if (statsObjs.length > 0) {
        const speedUniform = getUniformValue(statsObjs, o => o.entity.startingSpeed !== undefined ? o.entity.startingSpeed : 0);
        if (startingSpeedInput) {
            if (speedUniform.isUniform && speedUniform.value !== null) {
                startingSpeedInput.value = speedUniform.value;
            } else {
                startingSpeedInput.value = '';
                startingSpeedInput.placeholder = 'Varied';
            }
        }
    }

    const hasTargetUnit = missileObjs.some(o => o.entity.targetUnitName && o.entity.targetUnitName.trim() !== '');
    const hasGuidingUnit = missileObjs.some(o => o.entity.guidingUnit && o.entity.guidingUnit.trim() !== '');

    if (rowStatsTargetUnit) {
        rowStatsTargetUnit.style.display = (missileObjs.length > 0 && hasTargetUnit) ? 'block' : 'none';
        if (targetUnitInput && missileObjs.length > 0) {
            const tuUniform = getUniformValue(missileObjs, o => o.entity.targetUnitName || '');
            targetUnitInput.value = tuUniform.isUniform ? tuUniform.value : 'Varied';
        }
    }
    if (rowStatsGuidingUnit) {
        rowStatsGuidingUnit.style.display = (missileObjs.length > 0 && hasGuidingUnit) ? 'block' : 'none';
        if (guidingUnitInput && missileObjs.length > 0) {
            const guUniform = getUniformValue(missileObjs, o => o.entity.guidingUnit || '');
            guidingUnitInput.value = guUniform.isUniform ? guUniform.value : 'Varied';
        }
    }

    // --- 12. Waypoints Section (Ships & Vehicles) ---
    const cardWaypoints = document.getElementById('card-waypoints');
    const waypointObjs = selectedObjects.filter(o => ['vehicles', 'ships'].includes(o.category));
    const waypointsContainer = document.getElementById('entity-waypoints-container');
    const addModalWpBtn = document.getElementById('btn-add-modal-waypoint');

    if (cardWaypoints) {
        if (waypointObjs.length === 0) {
            cardWaypoints.style.display = 'none';
        } else {
            cardWaypoints.style.display = 'flex';
            const countEl = document.getElementById('waypoints-applicable-count');
            if (countEl) countEl.textContent = selectedObjects.length > waypointObjs.length ? `(${waypointObjs.length} applicable)` : '';
        }
    }

    let modalWaypoints = [];

    function renderModalWaypoints() {
        if (!waypointsContainer) return;
        if (modalWaypoints.length === 0) {
            waypointsContainer.innerHTML = `<div class="text-[11px] text-text-secondary italic">No waypoints set</div>`;
            return;
        }
        waypointsContainer.innerHTML = modalWaypoints.map((wp, i) => `
            <div class="p-2 bg-bg-secondary border border-gray-700 rounded text-xs">
                <div class="flex items-center justify-between mb-1">
                    <span class="font-bold text-[11px] text-blue-400">Waypoint #${i + 1}</span>
                    <button type="button" class="btn-remove-modal-wp text-red-400 hover:text-red-300 text-[10px]" data-index="${i}">🗑️ Delete</button>
                </div>
                <div class="grid grid-cols-4 gap-1.5">
                    <div>
                        <label class="text-[10px] text-text-secondary block">X</label>
                        <input type="number" step="1" class="wp-x-input px-1.5 py-0.5 bg-bg-tertiary border border-gray-600 rounded text-xs text-text-primary w-full" value="${wp.x || 0}" data-index="${i}">
                    </div>
                    <div>
                        <label class="text-[10px] text-text-secondary block">Y</label>
                        <input type="number" step="1" class="wp-y-input px-1.5 py-0.5 bg-bg-tertiary border border-gray-600 rounded text-xs text-text-primary w-full" value="${wp.y || 0}" data-index="${i}">
                    </div>
                    <div>
                        <label class="text-[10px] text-text-secondary block">Z</label>
                        <input type="number" step="1" class="wp-z-input px-1.5 py-0.5 bg-bg-tertiary border border-gray-600 rounded text-xs text-text-primary w-full" value="${wp.z || 0}" data-index="${i}">
                    </div>
                    <div>
                        <label class="text-[10px] text-text-secondary block">Speed</label>
                        <input type="number" step="1" class="wp-spd-input px-1.5 py-0.5 bg-bg-tertiary border border-gray-600 rounded text-xs text-text-primary w-full" value="${wp.speed || 0}" data-index="${i}">
                    </div>
                </div>
            </div>
        `).join('');

        waypointsContainer.querySelectorAll('.wp-x-input').forEach(inp => {
            inp.oninput = (e) => { modalWaypoints[parseInt(e.target.dataset.index)].x = parseFloat(e.target.value) || 0; };
        });
        waypointsContainer.querySelectorAll('.wp-y-input').forEach(inp => {
            inp.oninput = (e) => { modalWaypoints[parseInt(e.target.dataset.index)].y = parseFloat(e.target.value) || 0; };
        });
        waypointsContainer.querySelectorAll('.wp-z-input').forEach(inp => {
            inp.oninput = (e) => { modalWaypoints[parseInt(e.target.dataset.index)].z = parseFloat(e.target.value) || 0; };
        });
        waypointsContainer.querySelectorAll('.wp-spd-input').forEach(inp => {
            inp.oninput = (e) => { modalWaypoints[parseInt(e.target.dataset.index)].speed = parseFloat(e.target.value) || 0; };
        });
        waypointsContainer.querySelectorAll('.btn-remove-modal-wp').forEach(btn => {
            btn.onclick = (e) => {
                const idx = parseInt(e.target.dataset.index);
                modalWaypoints.splice(idx, 1);
                renderModalWaypoints();
            };
        });
    }

    if (waypointObjs.length > 0) {
        if (waypointObjs.length === 1 && Array.isArray(waypointObjs[0].entity.waypoints)) {
            modalWaypoints = JSON.parse(JSON.stringify(waypointObjs[0].entity.waypoints));
        } else {
            modalWaypoints = [];
        }
        renderModalWaypoints();

        if (addModalWpBtn) {
            addModalWpBtn.onclick = function() {
                modalWaypoints.push({ x: 0, y: 0, z: 0, speed: 0 });
                renderModalWaypoints();
            };
        }
    }

    // Attach waypoint arrays to app state for applyEntityEdits
    window._currentModalWaypoints = modalWaypoints;

    // --- 7. Rotation (Pitch, Yaw, Roll) ---
    const rotPitchInput = document.getElementById('entity-rot-pitch');
    const rotYawInput = document.getElementById('entity-rot-yaw');
    const rotRollInput = document.getElementById('entity-rot-roll');

    const eulers = selectedObjects.map(o => {
        if (typeof window.quaternionToEuler === 'function') {
            let rot = o.entity.Rotation || o.entity.rotation;
            if (Array.isArray(rot)) {
                rot = { x: rot[0], y: rot[1], z: rot[2], w: rot[3] };
            }
            if (rot) return window.quaternionToEuler(rot);
        }
        return { pitch: 0, yaw: 0, roll: 0 };
    });

    function getAngleUniform(angles) {
        if (!angles || angles.length === 0) return { isUniform: false, value: null };
        const first = Math.round((angles[0] || 0) * 10) / 10;
        for (let i = 1; i < angles.length; i++) {
            if (Math.round((angles[i] || 0) * 10) / 10 !== first) return { isUniform: false, value: null };
        }
        return { isUniform: true, value: first };
    }

    const pitchUniform = getAngleUniform(eulers.map(e => e.pitch));
    const yawUniform = getAngleUniform(eulers.map(e => e.yaw));
    const rollUniform = getAngleUniform(eulers.map(e => e.roll));

    if (rotPitchInput) {
        if (pitchUniform.isUniform && pitchUniform.value !== null) {
            rotPitchInput.value = pitchUniform.value;
            rotPitchInput.placeholder = '0';
        } else {
            rotPitchInput.value = '';
            rotPitchInput.placeholder = 'Varied';
        }
    }
    if (rotYawInput) {
        if (yawUniform.isUniform && yawUniform.value !== null) {
            rotYawInput.value = yawUniform.value;
            rotYawInput.placeholder = '0';
        } else {
            rotYawInput.value = '';
            rotYawInput.placeholder = 'Varied';
        }
    }
    if (rotRollInput) {
        if (rollUniform.isUniform && rollUniform.value !== null) {
            rotRollInput.value = rollUniform.value;
            rotRollInput.placeholder = '0';
        } else {
            rotRollInput.value = '';
            rotRollInput.placeholder = 'Varied';
        }
    }

    // Setup section checkbox listeners and default greyed-out states
    const sections = [
        { chkId: 'entity-edit-rename', secId: 'entity-rename-section' },
        { chkId: 'entity-edit-faction', secId: 'entity-faction-section' },
        { chkId: 'entity-edit-holdposition', secId: 'entity-holdposition-section' },
        { chkId: 'entity-edit-skill', secId: 'entity-skill-section' },
        { chkId: 'entity-edit-capture', secId: 'entity-capture-section' },
        { chkId: 'entity-edit-factory', secId: 'entity-factory-section' },
        { chkId: 'entity-edit-rotation', secId: 'entity-rotation-section' },
        { chkId: 'entity-edit-player-controlled', secId: 'entity-player-controlled-section' },
        { chkId: 'entity-edit-loadout', secId: 'entity-loadout-section' },
        { chkId: 'entity-edit-livery', secId: 'entity-livery-section' },
        { chkId: 'entity-edit-stats', secId: 'entity-stats-section' },
        { chkId: 'entity-edit-waypoints', secId: 'entity-waypoints-section' }
    ];

    sections.forEach(({ chkId, secId }) => {
        const oldChk = document.getElementById(chkId);
        const sec = document.getElementById(secId);
        if (!oldChk || !sec) return;

        oldChk.checked = false;
        const newChk = oldChk.cloneNode(true);
        oldChk.parentNode.replaceChild(newChk, oldChk);

        setSectionState(newChk, sec);
        newChk.addEventListener('change', () => setSectionState(newChk, sec));
    });

    // Cancel button
    const cancelBtn = document.getElementById('btn-entity-edit-cancel');
    const newCancelBtn = cancelBtn.cloneNode(true);
    cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);
    newCancelBtn.addEventListener('click', () => {
        document.getElementById('entity-editor-modal').classList.remove('show');
    });

    // Apply button
    const applyBtn = document.getElementById('btn-entity-edit-apply');
    const newApplyBtn = applyBtn.cloneNode(true);
    applyBtn.parentNode.replaceChild(newApplyBtn, applyBtn);
    newApplyBtn.addEventListener('click', applyEntityEdits);
}

async function applyEntityEdits() {
    const selectedEntities = Array.from(appState.get('selectedEntities'));
    const renameEnabled = document.getElementById('entity-edit-rename') ? document.getElementById('entity-edit-rename').checked : false;
    const editFaction = document.getElementById('entity-edit-faction') ? document.getElementById('entity-edit-faction').checked : false;
    const newFaction = document.getElementById('entity-faction-value') ? document.getElementById('entity-faction-value').value : '__VARIED__';
    const editHoldPosition = document.getElementById('entity-edit-holdposition') ? document.getElementById('entity-edit-holdposition').checked : false;
    const holdPositionValue = document.getElementById('entity-holdposition-value') && document.getElementById('entity-holdposition-value').checked ? 1 : 0;
    const editSkill = document.getElementById('entity-edit-skill') ? document.getElementById('entity-edit-skill').checked : false;
    const skillInputVal = document.getElementById('entity-skill-value') ? document.getElementById('entity-skill-value').value : '';
    const editCapture = document.getElementById('entity-edit-capture') ? document.getElementById('entity-edit-capture').checked : false;
    const capStrInputVal = document.getElementById('entity-cap-str-val') ? document.getElementById('entity-cap-str-val').value : '';
    const capDefInputVal = document.getElementById('entity-cap-def-val') ? document.getElementById('entity-cap-def-val').value : '';
    const indInput = document.getElementById('entity-indestructible-val');
    const indChecked = indInput ? indInput.checked : false;
    const indIndeterminate = indInput ? indInput.indeterminate : false;
    const editFactory = document.getElementById('entity-edit-factory') ? document.getElementById('entity-edit-factory').checked : false;
    const factoryTypeVal = document.getElementById('entity-factory-type-value') ? document.getElementById('entity-factory-type-value').value : '';
    const factoryTimeInputVal = document.getElementById('entity-factory-time-value') ? document.getElementById('entity-factory-time-value').value : '';
    const editRotation = document.getElementById('entity-edit-rotation') ? document.getElementById('entity-edit-rotation').checked : false;

    const editPlayerControlled = document.getElementById('entity-edit-player-controlled') ? document.getElementById('entity-edit-player-controlled').checked : false;
    const editLoadout = document.getElementById('entity-edit-loadout') ? document.getElementById('entity-edit-loadout').checked : false;
    const editLivery = document.getElementById('entity-edit-livery') ? document.getElementById('entity-edit-livery').checked : false;
    const editStats = document.getElementById('entity-edit-stats') ? document.getElementById('entity-edit-stats').checked : false;
    const editWaypoints = document.getElementById('entity-edit-waypoints') ? document.getElementById('entity-edit-waypoints').checked : false;

    if (!renameEnabled && !editFaction && !editHoldPosition && !editRotation && !editSkill && !editCapture && !editFactory && !editPlayerControlled && !editLoadout && !editLivery && !editStats && !editWaypoints) {
        showNotification('Please select at least one action', 'error');
        return;
    }

    try {
        showLoading(true);

        const rotPitchInputVal = document.getElementById('entity-rot-pitch') ? document.getElementById('entity-rot-pitch').value : '';
        const rotYawInputVal = document.getElementById('entity-rot-yaw') ? document.getElementById('entity-rot-yaw').value : '';
        const rotRollInputVal = document.getElementById('entity-rot-roll') ? document.getElementById('entity-rot-roll').value : '';

        const playerControlledVal = document.getElementById('entity-player-controlled-val') ? document.getElementById('entity-player-controlled-val').checked : false;
        const playerPriorityVal = document.getElementById('entity-player-priority-val') ? parseInt(document.getElementById('entity-player-priority-val').value) || 0 : 0;

        const liveryVal = document.getElementById('entity-livery-val') ? document.getElementById('entity-livery-val').value : '1';

        const fuelVal = document.getElementById('entity-fuel-val') ? parseFloat(document.getElementById('entity-fuel-val').value) : 1.0;
        const skillSliderVal = document.getElementById('entity-skill-slider-val') ? parseFloat(document.getElementById('entity-skill-slider-val').value) : 1.0;
        const braveryVal = document.getElementById('entity-bravery-val') ? parseFloat(document.getElementById('entity-bravery-val').value) : 1.0;
        const startingSpeedVal = document.getElementById('entity-starting-speed-val') ? parseInt(document.getElementById('entity-starting-speed-val').value) || 0 : 0;

        const modalWaypoints = window._currentModalWaypoints || [];

        let quaternion = null;
        if (editRotation && rotPitchInputVal !== '' && rotYawInputVal !== '' && rotRollInputVal !== '') {
            const pitch = parseFloat(rotPitchInputVal) || 0;
            const yaw = parseFloat(rotYawInputVal) || 0;
            const roll = parseFloat(rotRollInputVal) || 0;
            if (typeof window.eulerToQuaternion === 'function') {
                quaternion = window.eulerToQuaternion(pitch, yaw, roll);
            } else if (typeof eulerToQuaternion === 'function') {
                quaternion = eulerToQuaternion(pitch, yaw, roll);
            }
        }

        // Track all existing entity names to prevent naming collisions
        const allEntityNames = new Set();
        ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'missiles'].forEach(category => {
            if (currentMission[category]) {
                currentMission[category].forEach(e => allEntityNames.add(e.UniqueName));
            }
        });

        let updatedCount = 0;
        let multiRenameCounter = parseInt(document.getElementById('entity-start-number').value) || 1;
        const isSingleRename = (selectedEntities.length === 1);
        const userEnteredName = (document.getElementById('entity-base-name').value || '').trim();

        for (let entityName of selectedEntities) {
            let entity = null;
            let category = null;

            for (let cat of ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'missiles']) {
                if (currentMission[cat]) {
                    entity = currentMission[cat].find(e => e.UniqueName === entityName);
                    if (entity) {
                        category = cat;
                        break;
                    }
                }
            }

            if (!entity) continue;

            // 1. Rename (Applies to all selected entities)
            if (renameEnabled) {
                const oldName = entity.UniqueName;
                let newName = '';

                if (isSingleRename) {
                    // Single entity rename: Use exact user input or keep old name if empty
                    const targetBase = userEnteredName || oldName;
                    newName = targetBase;
                    let counter = 1;
                    while (allEntityNames.has(newName) && newName !== oldName) {
                        newName = `${targetBase}_${counter}`;
                        counter++;
                    }
                } else {
                    // Multi entity rename: Append incrementing number starting from Starting Number
                    const baseName = userEnteredName || 'Unit';
                    let candidateName = `${baseName}_${multiRenameCounter}`;

                    while (allEntityNames.has(candidateName) && candidateName !== oldName) {
                        multiRenameCounter++;
                        candidateName = `${baseName}_${multiRenameCounter}`;
                    }

                    newName = candidateName;
                    multiRenameCounter++;
                }

                // Update objective/outcome string references
                if (currentMission.objectives) {
                    if (currentMission.objectives.Objectives) {
                        currentMission.objectives.Objectives.forEach(obj => {
                            if (obj.Data && Array.isArray(obj.Data)) {
                                obj.Data.forEach(dataEntry => {
                                    if (dataEntry.StringValue === oldName) {
                                        dataEntry.StringValue = newName;
                                    }
                                });
                            }
                        });
                    }
                    if (currentMission.objectives.Outcomes) {
                        currentMission.objectives.Outcomes.forEach(out => {
                            if (out.Data && Array.isArray(out.Data)) {
                                out.Data.forEach(dataEntry => {
                                    if (dataEntry.StringValue === oldName) {
                                        dataEntry.StringValue = newName;
                                    }
                                });
                            }
                        });
                    }
                }

                entity.UniqueName = newName;
                allEntityNames.add(newName);
                unsavedEntityNames.delete(oldName);
                unsavedEntityNames.add(newName);
            } else {
                unsavedEntityNames.add(entity.UniqueName);
            }

            // 2. Faction change (Applies to all selected entities)
            if (editFaction && newFaction !== '__VARIED__') {
                entity.faction = newFaction;
            }

            // 3. Hold Position (Applies ONLY to vehicles & ships)
            if (editHoldPosition) {
                if (['vehicles', 'ships'].includes(category)) {
                    entity.HoldPosition = holdPositionValue;
                }
            }

            // 4. Skill Level (Applies ONLY to non-aircraft vehicles and ships)
            if (editSkill) {
                if (['vehicles', 'ships'].includes(category)) {
                    const skillNum = parseFloat(skillInputVal);
                    if (!isNaN(skillNum)) {
                        entity.skill = skillNum;
                    }
                }
            }

            // 5. Capture Strength, Capture Defense & Indestructible
            if (editCapture) {
                // Apply Capture Strength
                if (capStrInputVal !== '' && !isNaN(parseFloat(capStrInputVal))) {
                    const newStrVal = parseFloat(capStrInputVal);
                    const defaultStr = category === 'vehicles' ? 1.0 : 0.0;
                    entity.CaptureStrength = {
                        IsOverride: (newStrVal !== defaultStr),
                        Value: newStrVal
                    };
                }

                // Apply Capture Defense
                if (capDefInputVal !== '' && !isNaN(parseFloat(capDefInputVal))) {
                    const newDefVal = parseFloat(capDefInputVal);
                    const defaultDef = category === 'vehicles' ? 1.0 : 0.0;
                    entity.CaptureDefense = {
                        IsOverride: (newDefVal !== defaultDef),
                        Value: newDefVal
                    };
                }

                // Apply Indestructible (ONLY for buildings and scenery)
                if (['buildings', 'scenery'].includes(category)) {
                    if (!indIndeterminate) {
                        entity.indestructible = indChecked;
                    }
                }
            }

            // 6. Factory Options (Applies ONLY to buildings/factories)
            if (editFactory) {
                if (category === 'buildings') {
                    const prodTimeNum = parseFloat(factoryTimeInputVal);
                    entity.factoryOptions = {
                        productionType: factoryTypeVal !== undefined ? factoryTypeVal : '',
                        productionTime: !isNaN(prodTimeNum) ? prodTimeNum : 60
                    };
                }
            }

            // 7. Rotation (Applies to all selected entities)
            if (editRotation && quaternion) {
                entity.Rotation = [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
                if (entity.rotation && typeof entity.rotation === 'object') {
                    entity.rotation = { x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w };
                }
            }

            // 8. Player Controlled (Aircraft only)
            if (editPlayerControlled && category === 'aircraft') {
                entity.playerControlled = playerControlledVal;
                entity.playerControlledPriority = playerPriorityVal;
            }

            // 9. Aircraft Loadout (Aircraft only)
            if (editLoadout && category === 'aircraft') {
                const acType = entity.type || '';
                const slotInputs = Array.from(document.querySelectorAll(`.ac-slot-input[data-ac-type="${acType}"]`));

                if (slotInputs.length > 0) {
                    const existingSelected = (entity.savedLoadout && Array.isArray(entity.savedLoadout.Selected)) ? entity.savedLoadout.Selected : [];
                    const newSelected = slotInputs.map((inp, sIdx) => {
                        if (inp.dataset.touched === 'true' || inp.value !== '') {
                            return { Key: inp.value };
                        } else {
                            const existingKey = (existingSelected[sIdx] && existingSelected[sIdx].Key !== undefined) ? existingSelected[sIdx].Key : '';
                            return { Key: existingKey };
                        }
                    });
                    entity.savedLoadout = { Selected: newSelected };
                }
            }

            // 10. Aircraft Livery (Aircraft only)
            if (editLivery && category === 'aircraft') {
                entity.livery = liveryVal !== '' ? liveryVal : '1';
            }

            // 11. Entity Stats (Aircraft & Missiles)
            if (editStats) {
                if (category === 'aircraft') {
                    entity.fuel = fuelVal;
                    entity.skill = skillSliderVal;
                    entity.bravery = braveryVal;
                    entity.startingSpeed = startingSpeedVal;
                } else if (category === 'missiles') {
                    entity.startingSpeed = startingSpeedVal;
                }
            }

            // 12. Waypoints (Ships & Vehicles)
            if (editWaypoints && ['vehicles', 'ships'].includes(category)) {
                entity.waypoints = JSON.parse(JSON.stringify(modalWaypoints));
            }

            updatedCount++;
        }

        // Push to Undo/Redo history stack
        const desc = `Bulk edit ${updatedCount} entity(ies)`;
        window.takeSnapshot('[2D] ' + desc);

        // Refresh UI views directly from in-memory currentMission
        refreshEntities();
        refreshObjectives();
        refreshOutcomes();
        updateSaveButtonState();

        let message = `Applied changes to ${updatedCount} entity(ies) in memory. Click "Save" to write to file.`;
        showNotification(message, 'success');
        document.getElementById('entity-editor-modal').classList.remove('show');
        appState.clearSelection();
        updateSelectionCount();

    } catch (err) {
        console.error('Entity edit failed:', err);
        showNotification('Failed to edit entities: ' + err.message, 'error');
    } finally {
        showLoading(false);
    }
}

// ==================== Utility Functions ====================

function showLoading(show) {
    document.getElementById('loading-modal').classList.toggle('show', show);
}

function showNotification(message, type = 'success') {
    const notification = document.createElement('div');
    notification.className = `notification ${type === 'error' ? 'error' : ''}`;
    notification.textContent = message;
    document.body.appendChild(notification);

    setTimeout(() => {
        notification.remove();
    }, 3000);
}

function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}


function getTimeAgo(date) {
    const seconds = Math.floor((new Date() - date) / 1000);

    const intervals = {
        year: 31536000,
        month: 2592000,
        week: 604800,
        day: 86400,
        hour: 3600,
        minute: 60
    };

    for (const [key, value] of Object.entries(intervals)) {
        const interval = Math.floor(seconds / value);
        if (interval >= 1) {
            return `${interval} ${key}${interval > 1 ? 's' : ''} ago`;
        }
    }

    return 'just now';
}

// Delegated event listener for dynamic creation buttons
document.addEventListener('click', (e) => {
    const target = e.target.closest('#btn-new-objective, #btn-new-outcome');
    if (!target) return;

    if (target.id === 'btn-new-objective' && window.objectiveEditor) {
        window.objectiveEditor.createNewObjective();
    } else if (target.id === 'btn-new-outcome' && window.outcomeEditor) {
        window.outcomeEditor.createNewOutcome();
    }
});

// Save Preset Modal event handlers
document.addEventListener('DOMContentLoaded', () => {
    const savePresetModal = document.getElementById('save-preset-modal');
    const btnSavePresetCancel = document.getElementById('btn-save-preset-cancel');
    const btnSavePresetConfirm = document.getElementById('btn-save-preset-confirm');
    const presetNameInput = document.getElementById('preset-name-input');
    const savePresetError = document.getElementById('save-preset-error');

    if (btnSavePresetCancel && savePresetModal) {
        btnSavePresetCancel.addEventListener('click', () => {
            savePresetModal.classList.remove('active');
        });
    }

    if (btnSavePresetConfirm && savePresetModal) {
        btnSavePresetConfirm.addEventListener('click', async () => {
            const acType = document.getElementById('save-preset-actype').value;
            const name = presetNameInput ? presetNameInput.value.trim() : '';
            const selectedStr = savePresetModal ? savePresetModal.dataset.selected : '[]';
            let selected = [];
            try {
                selected = JSON.parse(selectedStr || '[]');
            } catch(e) {}

            if (!name) {
                if (savePresetError) {
                    savePresetError.textContent = 'Please enter a preset name.';
                    savePresetError.classList.remove('hidden');
                }
                return;
            }

            // Duplicate check client-side first
            try {
                const existingRes = await window.api.getAircraftLoadouts(acType);
                const existingList = (existingRes && existingRes.loadouts && Array.isArray(existingRes.loadouts)) ? existingRes.loadouts : [];
                const isDup = existingList.some(item => item.LoadoutName && item.LoadoutName.toLowerCase() === name.toLowerCase());

                if (isDup) {
                    if (savePresetError) {
                        savePresetError.textContent = `A loadout named "${name}" already exists for ${acType}.`;
                        savePresetError.classList.remove('hidden');
                    }
                    return;
                }

                // Save via API
                const saveRes = await window.api.saveAircraftLoadout(acType, name, selected);
                if (saveRes && saveRes.success) {
                    savePresetModal.classList.remove('active');
                    // Refresh preset select for this aircraft type and auto-select the new loadout
                    const loadoutTypesContainer = document.getElementById('entity-loadout-types-container');
                    if (loadoutTypesContainer) {
                        const selectEl = loadoutTypesContainer.querySelector(`.ac-preset-select[data-ac-type="${acType}"]`);
                        if (selectEl) {
                            let optionsHTML = '<option value="">Select Preset...</option>';
                            (saveRes.loadouts || []).forEach(ld => {
                                const ldName = ld.LoadoutName || 'Unnamed Preset';
                                const keys = (ld.Selected && Array.isArray(ld.Selected))
                                    ? ld.Selected.map(s => s.Key).filter(Boolean)
                                    : [];
                                const keysStr = keys.slice(0, 3).join(', ') + (keys.length > 3 ? '...' : '');
                                const displayLabel = keysStr ? `${ldName} (${keysStr})` : ldName;
                                const isSelected = ldName.toLowerCase() === name.toLowerCase();
                                const valStr = encodeURIComponent(JSON.stringify(ld));
                                optionsHTML += `<option value="${valStr}" ${isSelected ? 'selected' : ''}>${displayLabel}</option>`;
                            });
                            selectEl.innerHTML = optionsHTML;
                        }
                    }
                    if (typeof showNotification === 'function') {
                        showNotification(`Preset "${name}" saved successfully!`);
                    }
                } else {
                    if (savePresetError) {
                        savePresetError.textContent = (saveRes && saveRes.error) ? saveRes.error : 'Failed to save preset.';
                        savePresetError.classList.remove('hidden');
                    }
                }
            } catch (err) {
                console.error('Error saving loadout preset:', err);
                if (savePresetError) {
                    savePresetError.textContent = err.message || 'Failed to save preset.';
                    savePresetError.classList.remove('hidden');
                }
            }
        });
    }
});

// Close all active combobox dropdowns when clicking outside
document.addEventListener('click', (e) => {
    if (!e.target.closest('.ac-combobox-wrapper')) {
        document.querySelectorAll('.ac-combobox-dropdown').forEach(d => d.classList.add('hidden'));
    }
});
