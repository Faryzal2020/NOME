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

async function saveMission() {
    try {
        showLoading(true);
        const description = prompt('Enter save description (optional):') || 'Manual save';

        // Synchronize any 3D Scenery changes from the Scenery Viewer if it has been loaded
        if (window.sceneryObjects && Array.isArray(window.sceneryObjects)) {
            if (typeof window.syncMissionDataCategories === 'function') {
                window.syncMissionDataCategories(currentMission);
            } else {
                currentMission.scenery = window.sceneryObjects;
            }
        }

        await api.saveMission(currentMission, description);

        // Reload backups
        await loadBackups();

        showNotification('Mission saved successfully', 'success');
    } catch (err) {
        console.error('Save failed:', err);
        showNotification('Failed to save: ' + err.message, 'error');
    } finally {
        showLoading(false);
    }
}

// ==================== Entity Management ====================

async function refreshEntities(filters = {}) {
    try {
        const response = await api.getEntities(filters);
        allEntities = response.entities;
        filteredEntities = response.entities;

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

        const categoryColor = getCategoryColor(entity.category);

        item.innerHTML = `
            <div class="flex items-center gap-3 flex-1">
                <div class="w-1 h-8 rounded" style="background-color: ${categoryColor}"></div>
                <div class="flex-1">
                    <div class="font-medium">${entity.UniqueName}</div>
                    <div class="text-sm text-text-secondary">
                        ${entity.type} • ${entity.category} • ${entity.faction || 'Neutral'}
                    </div>
                </div>
            </div>
            <div class="flex items-center gap-2">
                <div class="text-text-secondary text-sm mr-2">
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

/**
 * Change to a different mission
 */
async function changeMission(newPath) {
    if (!newPath) return;

    try {
        showLoading(true);

        // Set the new mission path on the server
        await api.setMissionPath(newPath);

        // Reload the mission
        const response = await api.loadMission();
        currentMission = response.mission;
        appState.setMission(response.mission, response.stats, response.path);

        // Update UI
        updateStats(response.stats);
        await loadBackups();
        await refreshEntities();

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

function showEntityEditorModal() {
    const selectedCount = appState.getSelectionCount();
    if (selectedCount === 0) {
        showNotification('Please select entities first', 'error');
        return;
    }

    // Calculate how many entities support holdPosition (non-buildings)
    const selectedEntities = Array.from(appState.get('selectedEntities'));
    let holdPositionApplicable = 0;

    for (let entityName of selectedEntities) {
        for (let cat of ['aircraft', 'vehicles', 'ships']) {
            if (currentMission[cat] && currentMission[cat].find(e => e.UniqueName === entityName)) {
                holdPositionApplicable++;
                break;
            }
        }
    }

    document.getElementById('entity-edit-count').textContent = selectedCount;
    document.getElementById('holdposition-applicable-count').textContent = `(${holdPositionApplicable} applicable)`;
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
        // Special case for capture value override inside capture section
        if (section.id === 'entity-capture-section' && isChecked) {
            const capValInput = document.getElementById('entity-cap-value');
            const capValChk = document.getElementById('entity-cap-override-chk');
            if (capValInput && capValChk) {
                capValInput.disabled = !capValChk.checked;
            }
        }
    }

    // Reset values
    document.getElementById('entity-base-name').value = '';
    document.getElementById('entity-start-number').value = '1';
    document.getElementById('entity-rot-pitch').value = '0';
    document.getElementById('entity-rot-yaw').value = '0';
    document.getElementById('entity-rot-roll').value = '0';

    // Setup section checkbox listeners and default greyed-out states
    const sections = [
        { chkId: 'entity-edit-rename', secId: 'entity-rename-section' },
        { chkId: 'entity-edit-faction', secId: 'entity-faction-section' },
        { chkId: 'entity-edit-holdposition', secId: 'entity-holdposition-section' },
        { chkId: 'entity-edit-skill', secId: 'entity-skill-section' },
        { chkId: 'entity-edit-capture', secId: 'entity-capture-section' },
        { chkId: 'entity-edit-factory', secId: 'entity-factory-section' },
        { chkId: 'entity-edit-rotation', secId: 'entity-rotation-section' }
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

    // Cancel button (clone to avoid duplicate listeners)
    const cancelBtn = document.getElementById('btn-entity-edit-cancel');
    const newCancelBtn = cancelBtn.cloneNode(true);
    cancelBtn.parentNode.replaceChild(newCancelBtn, cancelBtn);
    newCancelBtn.addEventListener('click', () => {
        document.getElementById('entity-editor-modal').classList.remove('show');
    });

    // Apply button (clone to avoid duplicate listeners)
    const applyBtn = document.getElementById('btn-entity-edit-apply');
    const newApplyBtn = applyBtn.cloneNode(true);
    applyBtn.parentNode.replaceChild(newApplyBtn, applyBtn);
    newApplyBtn.addEventListener('click', applyEntityEdits);
}

async function applyEntityEdits() {
    const selectedEntities = Array.from(appState.get('selectedEntities'));
    const renameEnabled = document.getElementById('entity-edit-rename').checked;
    const factionEnabled = document.getElementById('entity-edit-faction').checked;
    const holdposEnabled = document.getElementById('entity-edit-holdposition').checked;
    const editFaction = document.getElementById('entity-edit-faction').checked;
    const newFaction = document.getElementById('entity-faction-value').value;
    const editHoldPosition = document.getElementById('entity-edit-holdposition').checked;
    const holdPositionValue = document.getElementById('entity-holdposition-value').checked ? 1 : 0;
    const editRotation = document.getElementById('entity-edit-rotation').checked;
    const editSkill = document.getElementById('entity-edit-skill').checked;
    const skillValue = parseFloat(document.getElementById('entity-skill-value').value) || 1;
    const editCapture = document.getElementById('entity-edit-capture').checked;
    const capOverrideEnabled = document.getElementById('entity-cap-override-chk').checked;
    const capValue = parseFloat(document.getElementById('entity-cap-value').value) || 0;
    const editFactory = document.getElementById('entity-edit-factory').checked;
    const factoryTypeVal = document.getElementById('entity-factory-type-value').value;
    const factoryTimeVal = parseFloat(document.getElementById('entity-factory-time-value').value) || 60;

    let quaternion = null;
    if (editRotation) {
        const pitch = parseFloat(document.getElementById('entity-rot-pitch').value) || 0;
        const yaw = parseFloat(document.getElementById('entity-rot-yaw').value) || 0;
        const roll = parseFloat(document.getElementById('entity-rot-roll').value) || 0;

        // Use geometry-utils (assuming they are globally available from script tag)
        if (typeof eulerToQuaternion === 'function') {
            quaternion = eulerToQuaternion(pitch, yaw, roll);
        } else {
            console.error('eulerToQuaternion not found! Check geometry-utils.js loading.');
            showNotification('Error: Geometry utilities not loaded', 'error');
            return;
        }
    }

    if (!renameEnabled && !editFaction && !editHoldPosition && !editRotation && !editSkill && !editCapture && !editFactory) {
        showNotification('Please select at least one action', 'error');
        return;
    }

    try {
        showLoading(true);

        // Get all existing entity names to avoid duplicates
        const allEntityNames = new Set();
        ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery'].forEach(category => {
            if (currentMission[category]) {
                currentMission[category].forEach(e => allEntityNames.add(e.UniqueName));
            }
        });

        let updatedCount = 0;
        let holdposSkipped = 0;

        for (let entityName of selectedEntities) {
            // Find entity in mission
            let entity = null;
            let category = null;

            for (let cat of ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery']) {
                if (currentMission[cat]) {
                    entity = currentMission[cat].find(e => e.UniqueName === entityName);
                    if (entity) {
                        category = cat;
                        break;
                    }
                }
            }

            if (!entity) continue;

            // Apply rename
            if (renameEnabled) {
                const baseName = document.getElementById('entity-base-name').value || 'Unit';
                const startNumber = parseInt(document.getElementById('entity-start-number').value) || 1;
                const currentIndex = selectedEntities.indexOf(entityName);
                const oldName = entity.UniqueName;

                let newName = `${baseName}_${startNumber + currentIndex}`;
                let counter = startNumber + currentIndex;

                // Ensure unique name
                while (allEntityNames.has(newName) && newName !== oldName) {
                    counter++;
                    newName = `${baseName}_${counter}`;
                }

                // Update references in objectives and outcomes BEFORE renaming
                if (currentMission.objectives) {
                    // Update references in Objectives Data arrays
                    if (currentMission.objectives.Objectives) {
                        currentMission.objectives.Objectives.forEach(obj => {
                            if (obj.Data && Array.isArray(obj.Data)) {
                                obj.Data.forEach(dataEntry => {
                                    // Match exact string only
                                    if (dataEntry.StringValue === oldName) {
                                        dataEntry.StringValue = newName;
                                        console.log(`[Rename] Updated objective "${obj.UniqueName}" Data reference: ${oldName} -> ${newName}`);
                                    }
                                });
                            }
                        });
                    }

                    // Update references in Outcomes Data arrays
                    if (currentMission.objectives.Outcomes) {
                        currentMission.objectives.Outcomes.forEach(out => {
                            if (out.Data && Array.isArray(out.Data)) {
                                out.Data.forEach(dataEntry => {
                                    // Match exact string only
                                    if (dataEntry.StringValue === oldName) {
                                        dataEntry.StringValue = newName;
                                        console.log(`[Rename] Updated outcome "${out.UniqueName}" Data reference: ${oldName} -> ${newName}`);
                                    }
                                });
                            }
                        });
                    }
                }

                entity.UniqueName = newName;
                allEntityNames.add(newName);
            }

            // Apply faction change
            if (editFaction) {
                entity.faction = newFaction;
                console.log(`[Faction] Changed ${entity.UniqueName} faction to ${newFaction}`);
            }

            // Apply holdPosition (only for non-buildings)
            if (editHoldPosition) {
                if (category !== 'buildings' && category !== 'scenery') {
                    if (['aircraft', 'vehicles', 'ships'].includes(category)) {
                        entity.HoldPosition = holdPositionValue;
                    }
                } else {
                    holdposSkipped++;
                }
            }

            if (editRotation) {
                entity.Rotation = [quaternion.x, quaternion.y, quaternion.z, quaternion.w];
            }

            if (editSkill) {
                entity.skill = skillValue;
            }

            if (editCapture) {
                entity.CaptureStrength = {
                    IsOverride: capOverrideEnabled,
                    Value: capValue
                };
            }

            if (editFactory && category === 'buildings') {
                entity.factoryOptions = {
                    productionType: factoryTypeVal,
                    productionTime: factoryTimeVal
                };
            }

            updatedCount++;
        }

        // Save mission
        const desc = `Bulk edit ${updatedCount} entities`;
        window.takeSnapshot('[2D] ' + desc);
        await api.saveMission(currentMission, desc);
        await loadMission();

        let message = `Successfully updated ${updatedCount} entities`;
        if (holdposSkipped > 0) {
            message += ` (holdPosition skipped for ${holdposSkipped} buildings/scenery)`;
        }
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
