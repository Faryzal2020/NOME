/**
 * State Manager - EventBus pattern for application state
 */
class StateManager extends EventTarget {
    constructor() {
        super();
        this.state = {
            mission: null,
            missionPath: '',
            stats: null,
            selectedEntities: new Set(),
            selectedObjective: null,
            selectedOutcome: null,
            filter: {
                category: null,
                faction: null,
                type: null,
                pattern: ''
            },
            undoStack: [],
            redoStack: []
        };
    }

    /**
     * Get current state or specific key
     */
    get(key) {
        return key ? this.state[key] : this.state;
    }

    /**
     * Set state and emit change event
     */
    set(key, value) {
        const oldValue = this.state[key];
        this.state[key] = value;

        this.dispatchEvent(new CustomEvent('statechange', {
            detail: { key, value, oldValue }
        }));
    }

    /**
     * Update nested state
     */
    update(updates) {
        Object.keys(updates).forEach(key => {
            this.set(key, updates[key]);
        });
    }


    /**
     * Load mission data
     */
    setMission(mission, stats = null, path = '', options = {}) {
        this.state.mission = mission;
        this.state.stats = stats;
        if (path) {
            this.state.missionPath = path;
        }
        if (options.clearHistory !== false) {
            this.state.undoStack = [];
            this.state.redoStack = [];
            this.dispatchEvent(new CustomEvent('undo-stack-changed'));
        }
        this.dispatchEvent(new CustomEvent('mission-loaded', {
            detail: { mission, stats, path }
        }));
    }

    /**
     * Clear undo and redo history
     */
    clearHistory() {
        this.state.undoStack = [];
        this.state.redoStack = [];
        this.dispatchEvent(new CustomEvent('undo-stack-changed'));
    }

    /**
     * Toggle entity selection
     */
    toggleEntitySelection(uniqueName) {
        if (this.state.selectedEntities.has(uniqueName)) {
            this.state.selectedEntities.delete(uniqueName);
        } else {
            this.state.selectedEntities.add(uniqueName);
        }

        this.dispatchEvent(new CustomEvent('selection-changed', {
            detail: {
                selectedEntities: Array.from(this.state.selectedEntities)
            }
        }));
    }

    /**
     * Select multiple entities
     */
    selectEntities(uniqueNames) {
        uniqueNames.forEach(name => this.state.selectedEntities.add(name));

        this.dispatchEvent(new CustomEvent('selection-changed', {
            detail: {
                selectedEntities: Array.from(this.state.selectedEntities)
            }
        }));
    }

    /**
     * Clear selection
     */
    clearSelection() {
        this.state.selectedEntities.clear();

        this.dispatchEvent(new CustomEvent('selection-changed', {
            detail: {
                selectedEntities: []
            }
        }));
    }

    /**
     * Get selected entities count
     */
    getSelectionCount() {
        return this.state.selectedEntities.size;
    }

    /**
     * Save state snapshot for undo
     */
    saveSnapshot(description) {
        if (!this.state.mission) return;

        this.state.undoStack.push({
            description,
            timestamp: Date.now(),
            mission: JSON.parse(JSON.stringify(this.state.mission))
        });

        // Limit stack size
        if (this.state.undoStack.length > 50) {
            this.state.undoStack.shift();
        }

        // Clear redo stack when new action is performed
        this.state.redoStack = [];

        this.dispatchEvent(new CustomEvent('undo-stack-changed'));
    }

    /**
     * Undo last action
     */
    undo() {
        if (this.state.undoStack.length === 0) return false;

        const snapshot = this.state.undoStack.pop();
        this.state.redoStack.push({
            description: 'Redo: ' + snapshot.description,
            timestamp: Date.now(),
            mission: JSON.parse(JSON.stringify(this.state.mission))
        });

        this.setMission(snapshot.mission, null, '', { clearHistory: false });
        this.dispatchEvent(new CustomEvent('undo-stack-changed'));
        this.dispatchEvent(new CustomEvent('state-restored', { detail: { mission: snapshot.mission } }));

        return true;
    }

    /**
     * Redo last undone action
     */
    redo() {
        if (this.state.redoStack.length === 0) return false;

        const snapshot = this.state.redoStack.pop();
        this.state.undoStack.push({
            description: snapshot.description.replace('Redo: ', ''),
            timestamp: Date.now(),
            mission: JSON.parse(JSON.stringify(this.state.mission))
        });

        this.setMission(snapshot.mission, null, '', { clearHistory: false });
        this.dispatchEvent(new CustomEvent('undo-stack-changed'));
        this.dispatchEvent(new CustomEvent('state-restored', { detail: { mission: snapshot.mission } }));

        return true;
    }

    /**
     * Can undo?
     */
    canUndo() {
        return this.state.undoStack.length > 0;
    }

    /**
     * Can redo?
     */
    canRedo() {
        return this.state.redoStack.length > 0;
    }
}

// Create global state instance
window.appState = new StateManager();
