import { OBJECTIVE_TYPES, OUTCOME_TYPES, TYPES_WITH_COMPLETE_ORDER } from './types.js';

// Re-expose to window if needed by legacy scripts (like relationship-graph.js)
window.OBJECTIVE_TYPES = OBJECTIVE_TYPES;
window.OUTCOME_TYPES = OUTCOME_TYPES;


/**
 * Objective Editor Component
 */
class ObjectiveEditor {
  constructor() {
    this.currentObjective = null;
    this.originalUniqueName = null; // Store original name for finding in mission
    this.editMode = false;
  }

  /**
   * Initialize the editor in split-screen mode
   */
  showEditor(objective) {
    console.log('[ObjectiveEditor] showEditor called with:', objective.UniqueName);

    // Get the objective directly from mission data to ensure we're editing the actual data
    const missionObjective = appState.get('mission').objectives.Objectives.find(o => o.UniqueName === objective.UniqueName);
    if (!missionObjective) {
      console.error('[ObjectiveEditor] Could not find objective in mission:', objective.UniqueName);
      showNotification('Error: Objective not found in mission', 'error');
      return;
    }

    this.currentObjective = missionObjective;
    this.originalUniqueName = objective.UniqueName;
    this.editMode = true;
    console.log('[ObjectiveEditor] Set originalUniqueName to:', this.originalUniqueName);

    // Create split-screen layout
    const container = document.getElementById('tab-objectives');
    container.innerHTML = `
      <div class="flex h-full">
        <!-- Left: Objectives List -->
        <div class="w-1/2 border-r border-gray-700 overflow-auto p-4">
          <div class="mb-4 flex items-center justify-between">
            <h2 class="text-xl font-bold">Objectives</h2>
            <button id="btn-new-objective-split" class="btn-primary">+ New</button>
          </div>
          <div id="objectives-list-split"></div>
        </div>

        <!-- Right: Editor Panel -->
        <div class="w-1/2 overflow-auto p-4">
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-xl font-bold">Edit Objective</h2>
            <button id="btn-close-editor" class="btn-secondary">Close</button>
          </div>
          <div id="objective-editor-content"></div>
        </div>
      </div>
    `;

    // Render objectives list
    this.renderObjectivesList();

    // Render editor
    this.renderEditor();

    // Set up event listeners
    this.setupEditorEvents();

    // Attach save button listener (after renderEditor creates the button)
    this.attachSaveButtonListener();
  }

  async renderObjectivesList() {
    try {
      const response = await api.getObjectives();
      const container = document.getElementById('objectives-list-split');

      if (response.objectives.length === 0) {
        container.innerHTML = '<div class="text-text-secondary text-center py-8">No objectives found</div>';
        return;
      }

      container.innerHTML = response.objectives.map(obj => {
        const isActive = this.currentObjective && this.currentObjective.UniqueName === obj.UniqueName;
        return `
          <div class="objective-list-item p-3 mb-2 rounded border border-gray-700 cursor-pointer ${isActive ? 'bg-state-selected' : ''}" 
               data-unique-name="${obj.UniqueName}">
            <div class="font-bold text-entity-objective">${obj.DisplayName || obj.UniqueName}</div>
            <div class="text-sm text-text-secondary">${obj.TypeName} • ${obj.Data ? obj.Data.length : 0} targets</div>
          </div>
        `;
      }).join('');

      // Add click handlers
      document.querySelectorAll('.objective-list-item').forEach(item => {
        item.addEventListener('click', async () => {
          const uniqueName = item.dataset.uniqueName;
          console.log('[ObjectiveEditor] Selecting objective:', uniqueName);

          // Get the objective directly from mission data (not from API response copy)
          const missionObjective = appState.get('mission').objectives.Objectives.find(o => o.UniqueName === uniqueName);
          if (missionObjective) {
            this.currentObjective = missionObjective;
            this.originalUniqueName = uniqueName;
            console.log('[ObjectiveEditor] Loaded objective from mission, Data entries:', missionObjective.Data?.length || 0);
            this.renderObjectivesList();
            this.renderEditor();
          } else {
            console.error('[ObjectiveEditor] Objective not found in mission:', uniqueName);
          }
        });
      });
    } catch (err) {
      console.error('[ObjectiveEditor] Failed to load objectives:', err);
    }
  }

  renderEditor() {
    if (!this.currentObjective) {
      document.getElementById('objective-editor-content').innerHTML =
        '<div class="text-text-secondary text-center py-8">Select an objective to edit</div>';
      return;
    }

    const obj = this.currentObjective;
    const typeInfo = OBJECTIVE_TYPES.find(t => t.Type === obj.Type) || { TypeName: 'Unknown' };

    // Extract CompleteOrder from first Data entry (for relevant types)
    let completeOrder = 0;
    if (obj.Data && obj.Data.length > 0 && obj.Data[0].StringValue === '') {
      completeOrder = obj.Data[0].FloatValue || 0;
    }

    // Extract targets (skip first entry if it's the CompleteOrder marker)
    const targets = obj.Data ? obj.Data.filter((d, i) => {
      if (i === 0 && d.StringValue === '') return false; // Skip CompleteOrder entry
      return d.StringValue !== ''; // Only include entries with StringValue
    }) : [];

    const editor = document.getElementById('objective-editor-content');
    editor.innerHTML = `
      <div class="space-y-4">
        <!-- UniqueName -->
        <div>
          <label class="block mb-1 text-sm font-semibold">UniqueName</label>
          <input type="text" id="edit-uniquename" value="${obj.UniqueName}" 
            class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
        </div>

        <!-- DisplayName -->
        <div>
          <label class="block mb-1 text-sm font-semibold">DisplayName</label>
          <input type="text" id="edit-displayname" value="${obj.DisplayName || ''}" 
            class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
        </div>

        <!-- Faction -->
        <div>
          <label class="block mb-1 text-sm font-semibold">Faction</label>
          <select id="edit-faction" class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
            <option value="Boscali" ${obj.faction === 'Boscali' ? 'selected' : ''}>Boscali (BDF)</option>
            <option value="Primeva" ${obj.faction === 'Primeva' ? 'selected' : ''}>Primeva (PALA)</option>
          </select>
        </div>

        <!-- Hidden -->
        <div class="flex items-center gap-2">
          <input type="checkbox" id="edit-hidden" ${obj.Hidden ? 'checked' : ''}
           class="w-4 h-4">
          <label for="edit-hidden" class="text-sm font-semibold">Hidden</label>
        </div>

        <!-- Type & TypeName -->
        <div>
          <label class="block mb-1 text-sm font-semibold">Type</label>
          <select id="edit-type" class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
            ${OBJECTIVE_TYPES.map(t => `
              <option value="${t.Type}" ${t.Type === obj.Type ? 'selected' : ''}>
                ${t.TypeName} - ${t.description}
              </option>
            `).join('')}
          </select>
        </div>

        <!-- Complete Order -->
        <div id="complete-order-section">
          <label class="block mb-1 text-sm font-semibold">Complete Order</label>
          <select id="edit-complete-order" class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
            <option value="0" ${completeOrder === 0 ? 'selected' : ''}>ANY - Complete at least one</option>
            <option value="1" ${completeOrder === 1 ? 'selected' : ''}>ALL - Complete all targets</option>
            <option value="2" ${completeOrder === 2 ? 'selected' : ''}>IN ORDER - Complete sequentially</option>
          </select>
        </div>

        <!-- Targets Section -->
        <div class="border-t border-gray-700 pt-4">
          <div class="flex items-center justify-between mb-2">
            <h3 class="font-bold text-lg">Targets</h3>
            <button id="btn-assign-targets" class="btn-primary text-sm">+ Assign Units</button>
          </div>
          <div id="targets-list" class="space-y-2">
            ${targets.length === 0 ? '<div class="text-text-secondary text-sm">No targets assigned</div>' :
        targets.map((target, idx) => `
                <div class="flex items-center justify-between p-2 bg-bg-tertiary rounded">
                  <span class="text-sm">${target.StringValue}</span>
                  <button class="btn-remove-target text-red-500 hover:text-red-400" data-index="${idx}">✕</button>
                </div>
              `).join('')}
          </div>
        </div>

        <!-- Triggers/Outcomes Section -->
        <div class="border-t border-gray-700 pt-4">
          <div class="flex items-center justify-between mb-2">
            <h3 class="font-bold text-lg">Triggers (Outcomes)</h3>
            <button id="btn-assign-outcomes" class="btn-primary text-sm">+ Assign Outcomes</button>
          </div>
          <div id="outcomes-list" class="space-y-2">
            ${!obj.Outcomes || obj.Outcomes.length === 0 ?
        '<div class="text-text-secondary text-sm">No outcomes assigned</div>' :
        obj.Outcomes.map((outcome, idx) => `
                <div class="flex items-center justify-between p-2 bg-bg-tertiary rounded hover:bg-state-hover cursor-pointer" data-outcome-name="${outcome}">
                  <span class="text-sm text-entity-outcome">${outcome}</span>
                  <button class="btn-remove-outcome text-red-500 hover:text-red-400" data-index="${idx}">✕</button>
                </div>
              `).join('')}
          </div>
        </div>

        <!-- Save Button -->
        <div class="pt-4 border-t border-gray-700">
          <button id="btn-save-objective" class="btn-primary w-full">Save Changes</button>
        </div>
      </div>
    `;

    // Set up remove buttons
    document.querySelectorAll('.btn-remove-target').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const index = parseInt(btn.dataset.index);
        this.removeTarget(index);
      });
    });

    document.querySelectorAll('.btn-remove-outcome').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation(); // Prevent triggering the row click
        const index = parseInt(btn.dataset.index);
        this.removeOutcome(index);
      });
    });

    // Make outcome rows clickable to navigate
    document.querySelectorAll('#outcomes-list [data-outcome-name]').forEach(row => {
      console.log(row);
      row.addEventListener('click', async (e) => {
        const outcomeName = row.dataset.outcomeName;
        // Get the outcome data
        const response = await api.getOutcomes();
        const outcome = response.outcomes.find(o => o.UniqueName === outcomeName);
        if (outcome) {
          // Switch to outcomes tab and open editor
          switchTab('outcomes');
          setTimeout(() => outcomeEditor.showEditor(outcome), 100);
        }
      });
    });

    // Update type-specific UI
    this.updateTypeSpecificUI();
  }

  updateTypeSpecificUI() {
    const typeSelect = document.getElementById('edit-type');
    if (!typeSelect) return;

    const selectedType = parseInt(typeSelect.value);
    const completeOrderSection = document.getElementById('complete-order-section');

    // Show CompleteOrder for types that use it (DestroyUnits, SpotUnit, CompleteOtherObjective)
    const typesWithCompleteOrder = TYPES_WITH_COMPLETE_ORDER;
    if (completeOrderSection) {
      completeOrderSection.style.display = typesWithCompleteOrder.includes(selectedType) ? 'block' : 'none';
    }
  }

  createNewObjective() {
    const mission = appState.get('mission');
    if (!mission || !mission.objectives) return;

    if (!Array.isArray(mission.objectives.Objectives)) {
      mission.objectives.Objectives = [];
    }

    const count = mission.objectives.Objectives.length + 1;
    const newUniqueName = `Objective_${Date.now().toString().slice(-4)}`;

    const newObj = {
      UniqueName: newUniqueName,
      DisplayName: `New Objective ${count}`,
      faction: 'Boscali',
      Hidden: false,
      Type: 1,
      TypeName: 'DestroyUnits',
      Data: [
        { StringValue: '', FloatValue: 0, VectorValue: { x: 0, y: 0, z: 0 } }
      ],
      Outcomes: []
    };

    mission.objectives.Objectives.push(newObj);
    if (typeof showNotification === 'function') {
      showNotification(`Created new objective: ${newUniqueName}`, 'success');
    }
    this.showEditor(newObj);
  }

  setupEditorEvents() {
    // Close button
    const closeBtn = document.getElementById('btn-close-editor');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        this.editMode = false;
        if (typeof refreshObjectives === 'function') {
          refreshObjectives();
        }
      });
    }

    const splitNewBtn = document.getElementById('btn-new-objective-split');
    if (splitNewBtn) {
      splitNewBtn.addEventListener('click', () => this.createNewObjective());
    }

    // Type change handler
    const typeSelect = document.getElementById('edit-type');
    if (typeSelect) {
      typeSelect.addEventListener('change', () => this.updateTypeSpecificUI());
    }

    // Assign targets button
    const assignTargetsBtn = document.getElementById('btn-assign-targets');
    if (assignTargetsBtn) {
      assignTargetsBtn.addEventListener('click', () => this.showAssignTargetsModal());
    }

    // Assign outcomes button
    const assignOutcomesBtn = document.getElementById('btn-assign-outcomes');
    if (assignOutcomesBtn) {
      assignOutcomesBtn.addEventListener('click', () => this.showAssignOutcomesModal());
    }
  }

  removeTarget(index) {
    console.log('[ObjectiveEditor] Removing target at index:', index);
    if (!this.currentObjective.Data) return;

    // Account for CompleteOrder entry at index 0
    const hasCompleteOrder = this.currentObjective.Data[0] && this.currentObjective.Data[0].StringValue === '';
    const actualIndex = hasCompleteOrder ? index + 1 : index;

    const removed = this.currentObjective.Data.splice(actualIndex, 1);
    console.log('[ObjectiveEditor] Removed target:', removed[0]?.StringValue, 'Remaining:', this.currentObjective.Data.length);
    this.renderEditor();

    // Re-attach save button listener since renderEditor recreates the button
    this.attachSaveButtonListener();
  }

  removeOutcome(index) {
    console.log('[ObjectiveEditor] Removing outcome at index:', index);
    if (!this.currentObjective.Outcomes) return;

    const removed = this.currentObjective.Outcomes.splice(index, 1);
    console.log('[ObjectiveEditor] Removed outcome:', removed[0], 'Remaining:', this.currentObjective.Outcomes.length);
    this.renderEditor();

    // Re-attach save button listener since renderEditor recreates the button
    this.attachSaveButtonListener();
  }

  attachSaveButtonListener() {
    const saveBtn = document.getElementById('btn-save-objective');
    if (saveBtn) {
      console.log('[ObjectiveEditor] Attaching save button listener');
      saveBtn.addEventListener('click', () => {
        console.log('[ObjectiveEditor] Save button clicked');
        this.saveObjective();
      });
    } else {
      console.warn('[ObjectiveEditor] Save button not found');
    }
  }

  async showAssignTargetsModal() {
    // Show entity assignment modal
    document.getElementById('entity-assign-modal').classList.add('show');
    document.getElementById('entity-assign-type').value = 'targets';
    await this.loadEntitiesForAssignment();
  }

  async showAssignOutcomesModal() {
    // Show outcome assignment modal
    document.getElementById('outcome-assign-modal').classList.add('show');
    await this.loadOutcomesForAssignment();
  }

  async loadEntitiesForAssignment() {
    try {
      const response = await api.getEntities({});
      const container = document.getElementById('entity-assign-list');

      container.innerHTML = response.entities.map(entity => `
        <div class="entity-assign-item p-2 mb-1 rounded border border-gray-700 cursor-pointer hover:bg-state-hover"
             data-unique-name="${entity.UniqueName}">
          <div class="font-medium text-sm">${entity.UniqueName}</div>
          <div class="text-xs text-text-secondary">${entity.type} • ${entity.category}</div>
        </div>
      `).join('');

      // Add click handlers for selection toggle with visible highlighting
      document.querySelectorAll('.entity-assign-item').forEach(item => {
        item.addEventListener('click', () => {
          const isSelected = item.classList.toggle('bg-state-selected');
          // Apply visible background color directly for selection feedback
          item.style.backgroundColor = isSelected ? '#007acc' : '';
          item.style.borderColor = isSelected ? '#0098ff' : '';
        });
      });
    } catch (err) {
      console.error('Failed to load entities:', err);
    }
  }

  async loadOutcomesForAssignment() {
    try {
      const response = await api.getOutcomes();
      const container = document.getElementById('outcome-assign-list');

      container.innerHTML = response.outcomes.map(outcome => `
        <div class="outcome-assign-item p-2 mb-1 rounded border border-gray-700 cursor-pointer hover:bg-state-hover"
             data-unique-name="${outcome.UniqueName}">
          <div class="font-medium text-sm">${outcome.UniqueName}</div>
          <div class="text-xs text-text-secondary">${outcome.TypeName}</div>
        </div>
      `).join('');

      // Add click handlers
      document.querySelectorAll('.outcome-assign-item').forEach(item => {
        item.addEventListener('click', () => {
          item.classList.toggle('bg-state-selected');
        });
      });
    } catch (err) {
      console.error('Failed to load outcomes:', err);
    }
  }

  async saveObjective() {
    try {
      // Get updated values
      const uniqueName = document.getElementById('edit-uniquename').value;
      const displayName = document.getElementById('edit-displayname').value;
      const faction = document.getElementById('edit-faction').value;
      const hidden = document.getElementById('edit-hidden').checked;
      const type = parseInt(document.getElementById('edit-type').value);
      const completeOrder = parseInt(document.getElementById('edit-complete-order').value);

      // Find matching TypeName
      const typeInfo = OBJECTIVE_TYPES.find(t => t.Type === type);

      // Update objective
      this.currentObjective.UniqueName = uniqueName;
      this.currentObjective.DisplayName = displayName;
      this.currentObjective.faction = faction;
      this.currentObjective.Hidden = hidden;
      this.currentObjective.Type = type;
      this.currentObjective.TypeName = typeInfo ? typeInfo.TypeName : 'Unknown';

      // Update CompleteOrder in Data array if applicable
      const typesWithCompleteOrder = TYPES_WITH_COMPLETE_ORDER;
      if (typesWithCompleteOrder.includes(type)) {
        if (this.currentObjective.Data && this.currentObjective.Data.length > 0) {
          // Check if first entry is CompleteOrder marker
          if (this.currentObjective.Data[0].StringValue === '') {
            this.currentObjective.Data[0].FloatValue = completeOrder;
          } else {
            // Insert CompleteOrder at beginning
            this.currentObjective.Data.unshift({
              StringValue: '',
              FloatValue: completeOrder,
              VectorValue: { x: 0, y: 0, z: 0 }
            });
          }
        }
      }

      // Find and update the objective in the mission using ORIGINAL name
      const objectiveIndex = appState.get('mission').objectives.Objectives.findIndex(o => o.UniqueName === this.originalUniqueName);
      console.log('[ObjectiveEditor] Finding objective with original name:', this.originalUniqueName, 'Found at index:', objectiveIndex);

      if (objectiveIndex !== -1) {
        appState.get('mission').objectives.Objectives[objectiveIndex] = this.currentObjective;
        console.log('[ObjectiveEditor] Updated mission objective, Data entries:', this.currentObjective.Data?.length || 0);
        // Update original name in case it was changed
        this.originalUniqueName = uniqueName;
      } else {
        console.error('[ObjectiveEditor] Could not find objective in mission!');
        showNotification('Error: Objective not found in mission', 'error');
        return;
      }

      // Save to server
      console.log('[ObjectiveEditor] Saving mission to server...');
      window.takeSnapshot('[2D] Edit objective: ' + uniqueName);
      await api.saveMission(appState.get('mission'), `Edit objective: ${uniqueName}`);
      console.log('[ObjectiveEditor] Mission saved successfully');

      showNotification('Objective saved successfully', 'success');

      // Refresh lists
      this.renderObjectivesList();
      this.renderEditor();
    } catch (err) {
      console.error('[ObjectiveEditor] Save failed:', err);
      showNotification('Failed to save: ' + err.message, 'error');
    }
  }
}

// Create global instance
window.objectiveEditor = new ObjectiveEditor();
