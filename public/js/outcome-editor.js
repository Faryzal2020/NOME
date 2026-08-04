import { OUTCOME_TYPES } from './types.js';

/**
 * Outcome Editor Component - Split-screen editor for outcomes
 */
class OutcomeEditor {
  constructor() {
    this.currentOutcome = null;
    this.originalUniqueName = null; // Store original name for finding in mission
    this.editMode = false;
  }

  /**
   * Initialize the editor in split-screen mode
   */
  showEditor(outcome) {
    console.log('[OutcomeEditor] showEditor called with:', outcome.UniqueName);

    // Get the outcome directly from mission data to ensure we're editing the actual data
    const missionOutcome = appState.get('mission').objectives.Outcomes.find(o => o.UniqueName === outcome.UniqueName);
    if (!missionOutcome) {
      console.error('[OutcomeEditor] Could not find outcome in mission:', outcome.UniqueName);
      showNotification('Error: Outcome not found in mission', 'error');
      return;
    }

    this.currentOutcome = missionOutcome;
    this.originalUniqueName = outcome.UniqueName;
    this.editMode = true;
    console.log('[OutcomeEditor] Set originalUniqueName to:', this.originalUniqueName);

    // Create split-screen layout
    const container = document.getElementById('tab-outcomes');
    container.innerHTML = `
      <div class="flex h-full">
        <!-- Left: Outcomes List -->
        <div class="w-1/2 border-r border-gray-700 overflow-auto p-4">
          <div class="mb-4 flex items-center justify-between">
            <h2 class="text-xl font-bold">Outcomes</h2>
            <button id="btn-new-outcome-split" class="btn-primary">+ New</button>
          </div>
          <div id="outcomes-list-split"></div>
        </div>

        <!-- Right: Editor Panel -->
        <div class="w-1/2 overflow-auto p-4">
          <div class="flex items-center justify-between mb-4">
            <h2 class="text-xl font-bold">Edit Outcome</h2>
            <button id="btn-close-outcome-editor" class="btn-secondary">Close</button>
          </div>
          <div id="outcome-editor-content"></div>
        </div>
      </div>
    `;

    // Render outcomes list
    this.renderOutcomesList();

    // Render editor
    this.renderEditor();

    // Set up event listeners
    this.setupEditorEvents();
  }

  async renderOutcomesList() {
    try {
      const response = await api.getOutcomes();
      const container = document.getElementById('outcomes-list-split');

      if (response.outcomes.length === 0) {
        container.innerHTML = '<div class="text-text-secondary text-center py-8">No outcomes found</div>';
        return;
      }

      container.innerHTML = response.outcomes.map(out => {
        const isActive = this.currentOutcome && this.currentOutcome.UniqueName === out.UniqueName;
        return `
          <div class="outcome-list-item p-3 mb-2 rounded border border-gray-700 cursor-pointer ${isActive ? 'bg-state-selected' : ''}" 
               data-unique-name="${out.UniqueName}">
            <div class="font-bold text-entity-outcome">${out.DisplayName || out.UniqueName}</div>
            <div class="text-sm text-text-secondary">${out.TypeName} • ${out.Data ? out.Data.length : 0} entries</div>
          </div>
        `;
      }).join('');

      // Add click handlers
      document.querySelectorAll('.outcome-list-item').forEach(item => {
        item.addEventListener('click', async () => {
          const uniqueName = item.dataset.uniqueName;
          console.log('[OutcomeEditor] Selecting outcome:', uniqueName);

          // Get the outcome directly from mission data (not from API response copy)
          const missionOutcome = appState.get('mission').objectives.Outcomes.find(o => o.UniqueName === uniqueName);
          if (missionOutcome) {
            this.currentOutcome = missionOutcome;
            this.originalUniqueName = uniqueName;
            console.log('[OutcomeEditor] Loaded outcome from mission, Data entries:', missionOutcome.Data?.length || 0);
            this.renderOutcomesList();
            this.renderEditor();
          } else {
            console.error('[OutcomeEditor] Outcome not found in mission:', uniqueName);
          }
        });
      });
    } catch (err) {
      console.error('Failed to load outcomes:', err);
    }
  }

  renderEditor() {
    if (!this.currentOutcome) {
      document.getElementById('outcome-editor-content').innerHTML =
        '<div class="text-text-secondary text-center py-8">Select an outcome to edit</div>';
      return;
    }

    const out = this.currentOutcome;
    const typeInfo = OUTCOME_TYPES.find(t => t.Type === out.Type) || { TypeName: 'Unknown' };

    const editor = document.getElementById('outcome-editor-content');
    editor.innerHTML = `
      <div class="space-y-4">
        <!-- UniqueName -->
        <div>
          <label class="block mb-1 text-sm font-semibold">UniqueName</label>
          <input type="text" id="edit-outcome-uniquename" value="${out.UniqueName}" 
            class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
        </div>

        <!-- Type & TypeName -->
        <div>
          <label class="block mb-1 text-sm font-semibold">Type</label>
          <select id="edit-outcome-type" class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
            ${OUTCOME_TYPES.map(t => `
              <option value="${t.Type}" ${t.Type === out.Type ? 'selected' : ''}>
                ${t.TypeName} - ${t.description}
              </option>
            `).join('')}
          </select>
        </div>

        <!-- Type-specific sections -->
        <div id="outcome-type-specific-content">
          ${this.renderTypeSpecificContent(out)}
        </div>

        <!-- Save Button -->
        <div class="pt-4 border-t border-gray-700">
          <button id="btn-save-outcome" class="btn-primary w-full">Save Changes</button>
        </div>
      </div>
    `;

    this.setupDataEntryHandlers();
  }

  renderTypeSpecificContent(out) {
    const type = out.Type;

    // Type 1: StartObjective - List of objectives to start
    if (type === 1) {
      const objectives = out.Data ? out.Data.filter(d => d.StringValue) : [];
      return `
        <div class="border-t border-gray-700 pt-4">
          <div class="flex items-center justify-between mb-2">
            <h3 class="font-bold text-lg">Objectives to Start</h3>
            <button id="btn-assign-objectives-to-outcome" class="btn-primary text-sm">+ Assign Objectives</button>
          </div>
          <div id="outcome-objectives-list" class="space-y-2">
            ${objectives.length === 0 ? '<div class="text-text-secondary text-sm">No objectives assigned</div>' :
          objectives.map((obj, idx) => `
                <div class="flex items-center justify-between p-2 bg-bg-tertiary rounded hover:bg-state-hover cursor-pointer" data-objective-name="${obj.StringValue}">
                  <span class="text-sm">${obj.StringValue}</span>
                  <button class="btn-remove-data text-red-500 hover:text-red-400" data-index="${idx}">✕</button>
                </div>
              `).join('')}
          </div>
        </div>
      `;
    }

    // Type 5: SpawnUnit - List of units to spawn
    if (type === 5) {
      const units = out.Data ? out.Data.filter(d => d.StringValue) : [];
      // Fetch entity details for display
      const entityDetailsHtml = this.renderUnitsWithDetails(units, 'spawn');
      return `
        <div class="border-t border-gray-700 pt-4">
          <div class="flex items-center justify-between mb-2">
            <h3 class="font-bold text-lg">Units/Buildings to Spawn (${units.length})</h3>
            <div class="flex gap-2">
              <button id="btn-delete-all-units" class="btn-secondary text-sm text-red-400 hover:text-red-300">Delete All</button>
              <button id="btn-assign-units-to-outcome" class="btn-primary text-sm">+ Assign Units</button>
            </div>
          </div>
          <div id="outcome-units-list" class="space-y-2">
            ${entityDetailsHtml}
          </div>
        </div>
      `;
    }

    // Type 6: RemoveUnit - List of units to remove
    if (type === 6) {
      const units = out.Data ? out.Data.filter(d => d.StringValue) : [];
      const entityDetailsHtml = this.renderUnitsWithDetails(units, 'remove');
      return `
        <div class="border-t border-gray-700 pt-4">
          <div class="flex items-center justify-between mb-2">
            <h3 class="font-bold text-lg">Units/Buildings to Remove (${units.length})</h3>
            <div class="flex gap-2">
              <button id="btn-delete-all-units" class="btn-secondary text-sm text-red-400 hover:text-red-300">Delete All</button>
              <button id="btn-assign-units-to-outcome" class="btn-primary text-sm">+ Assign Units</button>
            </div>
          </div>
          <div id="outcome-units-list" class="space-y-2">
            ${entityDetailsHtml}
          </div>
        </div>
      `;
    }

    // Type 3: ShowMessage - Message configuration
    if (type === 3) {
      const message = out.Data && out.Data[0] ? out.Data[0].StringValue : '';
      const faction = out.Data && out.Data[1] ? out.Data[1].FloatValue : 0;
      return `
        <div class="border-t border-gray-700 pt-4 space-y-3">
          <div>
            <label class="block mb-1 text-sm font-semibold">Message Text</label>
            <textarea id="outcome-message-text" rows="3" 
              class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">${message}</textarea>
          </div>
          <div>
            <label class="block mb-1 text-sm font-semibold">Show to Faction</label>
            <select id="outcome-message-faction" class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
              <option value="0" ${faction === 0 ? 'selected' : ''}>Boscali (BDF)</option>
              <option value="1" ${faction === 1 ? 'selected' : ''}>Primeva (PALA)</option>
              <option value="2" ${faction === 2 ? 'selected' : ''}>Both Factions</option>
            </select>
          </div>
        </div>
      `;
    }

    // Type 2: StopOrCompleteObjective
    if (type === 2) {
      const action = out.Data && out.Data[0] ? out.Data[0].FloatValue : 0;
      const objective = out.Data && out.Data[1] ? out.Data[1].StringValue : '';
      return `
        <div class="border-t border-gray-700 pt-4 space-y-3">
          <div>
            <label class="block mb-1 text-sm font-semibold">Action</label>
            <select id="outcome-action" class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
              <option value="0" ${action === 0 ? 'selected' : ''}>Stop Objective</option>
              <option value="1" ${action === 1 ? 'selected' : ''}>Complete Objective</option>
            </select>
          </div>
          <div>
            <label class="block mb-1 text-sm font-semibold">Target Objective</label>
            <input type="text" id="outcome-target-objective" value="${objective}" 
              placeholder="Enter objective UniqueName"
              class="w-full px-3 py-2 bg-bg-tertiary border border-gray-600 rounded text-text-primary">
            <button id="btn-select-objective-from-list" class="btn-secondary text-sm mt-2">Select from List</button>
          </div>
        </div>
      `;
    }

    // Default: Show raw data entries
    return `
      <div class="border-t border-gray-700 pt-4">
        <h3 class="font-bold text-lg mb-2">Data Entries</h3>
        <div class="space-y-2">
          ${out.Data ? out.Data.map((data, idx) => `
            <div class="p-2 bg-bg-tertiary rounded text-sm">
              <div class="grid grid-cols-3 gap-2">
                <div><strong>String:</strong> ${data.StringValue || '(empty)'}</div>
                <div><strong>Float:</strong> ${data.FloatValue}</div>
                <div><strong>Vector:</strong> (${data.VectorValue.x}, ${data.VectorValue.y}, ${data.VectorValue.z})</div>
              </div>
              <button class="btn-remove-data text-red-500 hover:text-red-400 text-xs mt-1" data-index="${idx}">Remove</button>
            </div>
          `).join('') : '<div class="text-text-secondary text-sm">No data entries</div>'}
        </div>
      </div>
    `;
  }

  renderUnitsWithDetails(units, action) {
    if (units.length === 0) {
      return '<div class="text-text-secondary text-sm">No units assigned</div>';
    }

    // Get entity details from mission
    const getEntityDetails = (uniqueName) => {
      if (!appState.get('mission')) return null;

      for (let category of ['aircraft', 'vehicles', 'ships', 'buildings']) {
        if (appState.get('mission')[category]) {
          const entity = appState.get('mission')[category].find(e => e.UniqueName === uniqueName);
          if (entity) {
            return {
              faction: entity.faction || 'Unknown',
              type: entity.type || category,
              category: category
            };
          }
        }
      }
      return null;
    };

    return units.map((unit, idx) => {
      const details = getEntityDetails(unit.StringValue);
      return `
        <div class="flex items-center justify-between p-2 bg-bg-tertiary rounded">
          <div class="flex-1">
            <div class="text-sm font-medium">${unit.StringValue}</div>
            ${details ? `
              <div class="text-xs text-text-secondary mt-1">
                <span class="inline-block px-1.5 py-0.5 bg-bg-primary rounded mr-1">${details.faction}</span>
                <span class="inline-block px-1.5 py-0.5 bg-bg-primary rounded mr-1">${details.category}</span>
                <span class="inline-block px-1.5 py-0.5 bg-bg-primary rounded">${details.type}</span>
              </div>
            ` : ''}
          </div>
          <button class="btn-remove-data text-red-500 hover:text-red-400" data-index="${idx}">✕</button>
        </div>
      `;
    }).join('');
  }

  setupDataEntryHandlers() {
    // Save button (added here because button is created dynamically in renderEditor)
    const saveBtn = document.getElementById('btn-save-outcome');
    if (saveBtn) {
      console.log('[OutcomeEditor] Attaching save button listener');
      saveBtn.addEventListener('click', () => {
        console.log('[OutcomeEditor] Save button clicked');
        this.saveOutcome();
      });
    } else {
      console.warn('[OutcomeEditor] Save button not found in DOM');
    }

    // Remove data entry buttons
    document.querySelectorAll('.btn-remove-data').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation(); // Prevent row click from triggering
        const index = parseInt(btn.dataset.index);
        this.removeDataEntry(index);
      });
    });

    // Type-specific assign buttons
    const assignObjectivesBtn = document.getElementById('btn-assign-objectives-to-outcome');
    if (assignObjectivesBtn) {
      assignObjectivesBtn.addEventListener('click', () => this.showAssignObjectivesModal());
    }

    const assignUnitsBtn = document.getElementById('btn-assign-units-to-outcome');
    if (assignUnitsBtn) {
      assignUnitsBtn.addEventListener('click', () => this.showAssignUnitsModal());
    }

    // Delete All button handler
    const deleteAllBtn = document.getElementById('btn-delete-all-units');
    if (deleteAllBtn) {
      deleteAllBtn.addEventListener('click', () => {
        console.log('[OutcomeEditor] Delete All clicked');
        if (confirm('Are you sure you want to remove all units/buildings from this outcome?')) {
          this.currentOutcome.Data = [];
          console.log('[OutcomeEditor] Cleared all Data entries');
          this.renderEditor();
        }
      });
    }

    const selectObjectiveBtn = document.getElementById('btn-select-objective-from-list');
    if (selectObjectiveBtn) {
      selectObjectiveBtn.addEventListener('click', () => this.showSelectObjectiveModal());
    }

    // Make objective rows clickable to navigate (for StartObjective type)
    document.querySelectorAll('#outcome-objectives-list [data-objective-name]').forEach(row => {
      row.addEventListener('click', async (e) => {
        const objectiveName = row.dataset.objectiveName;
        const response = await api.getObjectives();
        const objective = response.objectives.find(o => o.UniqueName === objectiveName);
        if (objective) {
          switchTab('objectives');
          setTimeout(() => objectiveEditor.showEditor(objective), 100);
        }
      });
    });
  }

  createNewOutcome() {
    const mission = appState.get('mission');
    if (!mission || !mission.objectives) return;

    if (!Array.isArray(mission.objectives.Outcomes)) {
      mission.objectives.Outcomes = [];
    }

    const count = mission.objectives.Outcomes.length + 1;
    const newUniqueName = `Outcome_${Date.now().toString().slice(-4)}`;

    const newOutcome = {
      UniqueName: newUniqueName,
      Type: 1,
      TypeName: 'StartObjective',
      Data: [
        { StringValue: '', FloatValue: 0, VectorValue: { x: 0, y: 0, z: 0 } }
      ]
    };

    mission.objectives.Outcomes.push(newOutcome);
    if (typeof showNotification === 'function') {
      showNotification(`Created new outcome: ${newUniqueName}`, 'success');
    }
    this.showEditor(newOutcome);
  }

  setupEditorEvents() {
    // Close button  
    const closeBtn = document.getElementById('btn-close-outcome-editor');
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        this.editMode = false;
        if (typeof refreshOutcomes === 'function') {
          refreshOutcomes();
        }
      });
    }

    const splitNewBtn = document.getElementById('btn-new-outcome-split');
    if (splitNewBtn) {
      splitNewBtn.addEventListener('click', () => this.createNewOutcome());
    }

    // Type change handler
    const typeSelect = document.getElementById('edit-outcome-type');
    if (typeSelect) {
      typeSelect.addEventListener('change', () => {
        // Update type and re-render
        const newType = parseInt(typeSelect.value);
        const typeInfo = OUTCOME_TYPES.find(t => t.Type === newType);
        this.currentOutcome.Type = newType;
        this.currentOutcome.TypeName = typeInfo ? typeInfo.TypeName : 'Unknown';
        this.renderEditor();
      });
    }
  }

  removeDataEntry(index) {
    console.log('[OutcomeEditor] Removing data entry at index:', index);
    if (!this.currentOutcome.Data) {
      console.warn('[OutcomeEditor] No Data array to remove from');
      return;
    }
    const removed = this.currentOutcome.Data.splice(index, 1);
    console.log('[OutcomeEditor] Removed entry:', removed[0]?.StringValue, 'Remaining entries:', this.currentOutcome.Data.length);
    this.renderEditor();
  }

  async showAssignObjectivesModal() {
    document.getElementById('objective-select-modal').classList.add('show');
    await this.loadObjectivesForAssignment();
  }

  async showAssignUnitsModal() {
    document.getElementById('entity-assign-modal').classList.add('show');
    document.getElementById('entity-assign-type').value = 'outcome-units';
    await objectiveEditor.loadEntitiesForAssignment();
  }

  async showSelectObjectiveModal() {
    document.getElementById('objective-select-modal').classList.add('show');
    document.getElementById('objective-select-mode').value = 'single';
    await this.loadObjectivesForAssignment();
  }

  async loadObjectivesForAssignment() {
    try {
      const response = await api.getObjectives();
      const container = document.getElementById('objective-select-list');

      container.innerHTML = response.objectives.map(obj => `
        <div class="objective-select-item p-2 mb-1 rounded border border-gray-700 cursor-pointer hover:bg-state-hover"
             data-unique-name="${obj.UniqueName}">
          <div class="font-medium text-sm">${obj.DisplayName || obj.UniqueName}</div>
          <div class="text-xs text-text-secondary">${obj.TypeName}</div>
        </div>
      `).join('');

      // Add click handlers
      document.querySelectorAll('.objective-select-item').forEach(item => {
        item.addEventListener('click', () => {
          item.classList.toggle('bg-state-selected');
        });
      });
    } catch (err) {
      console.error('Failed to load objectives:', err);
    }
  }

  async saveOutcome() {
    console.log('[OutcomeEditor] saveOutcome called');
    try {
      // Get updated values
      const uniqueName = document.getElementById('edit-outcome-uniquename').value;
      const type = parseInt(document.getElementById('edit-outcome-type').value);
      console.log('[OutcomeEditor] Saving - UniqueName:', uniqueName, 'Type:', type);
      console.log('[OutcomeEditor] Current Data entries:', this.currentOutcome.Data?.length || 0);

      // Find matching TypeName
      const typeInfo = OUTCOME_TYPES.find(t => t.Type === type);

      // Update outcome (no DisplayName for outcomes)
      this.currentOutcome.UniqueName = uniqueName;
      this.currentOutcome.Type = type;
      this.currentOutcome.TypeName = typeInfo ? typeInfo.TypeName : 'Unknown';

      // Update type-specific data
      if (type === 3) { // ShowMessage
        const messageText = document.getElementById('outcome-message-text')?.value || '';
        const faction = parseInt(document.getElementById('outcome-message-faction')?.value || 0);
        this.currentOutcome.Data = [
          { StringValue: messageText, FloatValue: 0, VectorValue: { x: 0, y: 0, z: 0 } },
          { StringValue: '', FloatValue: faction, VectorValue: { x: 0, y: 0, z: 0 } },
          { StringValue: '', FloatValue: 0, VectorValue: { x: 0, y: 0, z: 0 } }
        ];
      } else if (type === 2) { // StopOrCompleteObjective
        const action = parseInt(document.getElementById('outcome-action')?.value || 0);
        const targetObjective = document.getElementById('outcome-target-objective')?.value || '';
        this.currentOutcome.Data = [
          { StringValue: '', FloatValue: action, VectorValue: { x: 0, y: 0, z: 0 } },
          { StringValue: targetObjective, FloatValue: 0, VectorValue: { x: 0, y: 0, z: 0 } }
        ];
      }
      // For SpawnUnit (5), RemoveUnit (6), and StartObjective (1), Data is already modified in-place

      // Find and update the outcome in the mission using ORIGINAL name
      const outcomeIndex = appState.get('mission').objectives.Outcomes.findIndex(o => o.UniqueName === this.originalUniqueName);
      console.log('[OutcomeEditor] Finding outcome with original name:', this.originalUniqueName, 'Found at index:', outcomeIndex);

      if (outcomeIndex !== -1) {
        appState.get('mission').objectives.Outcomes[outcomeIndex] = this.currentOutcome;
        console.log('[OutcomeEditor] Updated mission outcome, Data entries:', this.currentOutcome.Data?.length || 0);
        // Update original name in case it was changed
        this.originalUniqueName = uniqueName;
      } else {
        console.error('[OutcomeEditor] Could not find outcome in mission!');
        showNotification('Error: Outcome not found in mission', 'error');
        return;
      }

      // Save to server
      console.log('[OutcomeEditor] Saving mission to server...');
      window.takeSnapshot('[2D] Edit outcome: ' + uniqueName);
      await api.saveMission(appState.get('mission'), `Edit outcome: ${uniqueName}`);
      console.log('[OutcomeEditor] Mission saved successfully');

      showNotification('Outcome saved successfully', 'success');

      // Refresh lists
      this.renderOutcomesList();
      this.renderEditor();
    } catch (err) {
      console.error('[OutcomeEditor] Save failed:', err);
      showNotification('Failed to save: ' + err.message, 'error');
    }
  }
}

// Create global instance
window.outcomeEditor = new OutcomeEditor();
