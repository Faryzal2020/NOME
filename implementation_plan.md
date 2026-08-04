# Unified Undo/Redo System

Implement a seamless Undo/Redo system that works across both the 2D Mission Editor and the 3D Scenery Viewer using the global `state-manager.js`.

## User Review Required

> [!IMPORTANT]
> Since both the 2D logic editor and the 3D scenery viewer share the same mission file, they will now share the same history stack. If you move a 3D object, then switch to the 2D editor and modify an objective, pressing Undo will first revert the objective, and pressing Undo again will revert the 3D object. The system will transparently handle cross-view undo actions.

## Proposed Changes

---

### `state-manager.js` (Core History Engine)

We'll expand the EventBus to broadcast changes to the UI buttons.

#### [MODIFY] [state-manager.js](file:///c:/Users/fary2/Documents/00_ExpressJS%20Projects/NuclearOption-MissionEditor/public/js/state-manager.js)
- Enhance `undo()` and `redo()` to emit a `state-restored` event whenever a snapshot is popped, distributing the rebuilt mission data payload to all subscribers.
- Create event listeners that watch the `undo-stack-changed` event to automatically enable/disable the "Undo" and "Redo" buttons on the top bar.

---

### `nav-bar.html` & UI Updates (History Dropdown)

We will introduce a history dropdown menu next to the Undo button to visually track all recorded changes.

#### [MODIFY] [nav-bar.html](file:///c:/Users/fary2/Documents/00_ExpressJS%20Projects/NuclearOption-MissionEditor/src/partials/nav-bar.html)
- Add a new UI element to the left of the Undo/Redo buttons. This element will act as a dropdown header displaying the most recent action (e.g. `[3D] Moved Object (150, 0, 50)`).
- Include a hidden dropdown list container that toggles visibility on click (or hover). It will list all actions from the `undoStack` in chronological order.

#### [MODIFY] [style.css](file:///c:/Users/fary2/Documents/00_ExpressJS%20Projects/NuclearOption-MissionEditor/src/style.css)
- Add styling for the history dropdown container, hover states, and the scrollable list of historical actions, matching the application's dark tactile theme.

---

### `app.js` (2D Editor Context)

We need to ensure that the 3D data is synced *before* a 2D action creates a snapshot, that the 2D UI updates when a 3D action triggers an undo, and that the history dropdown is populated.

#### [MODIFY] [app.js](file:///c:/Users/fary2/Documents/00_ExpressJS%20Projects/NuclearOption-MissionEditor/public/js/app.js)
- Implement `window.takeSnapshot = (description) => { ... }` which grabs `window.sceneryObjects` from the 3D viewer, attaches it to `currentMission`, and pushes it to `appState.saveSnapshot(description)`. This will be used by both 2D and 3D editors to record history.
- Refactor the 2D editor functions (e.g. `saveMission()`, `bulkAssign()`) to use this unified `takeSnapshot()` function.
- Subscribe to the `undo-stack-changed` event to update the History Dropdown UI with the contents of `appState.get('undoStack')`.
- Subscribe to the `state-restored` event emitted by `state-manager.js`. When fired, update `currentMission` and re-render the 2D entity/objective lists.

---

### `viewer-logic.js` (3D Editor Context)

The 3D engine needs to record its own changes and learn how to tear down and rebuild the scene when an undo occurs.

#### [MODIFY] [viewer-logic.js](file:///c:/Users/fary2/Documents/00_ExpressJS%20Projects/NuclearOption-MissionEditor/src/viewer-logic.js)
- Inject `window.takeSnapshot("Moved object")` inside key 3D manipulation functions, such as:
  - After drag-and-drop translations complete.
  - After rotations are applied.
  - After using the Platform Generator, Extender tools, deleting, or duplicating objects.
  - After values are changed in the right-hand property panel (`saveChanges`).
- Subscribe to the `state-manager.js`'s `state-restored` event. When an undo/redo is triggered:
  - Extract the reverted `.scenery` array from the payload.
  - Delete all current `objectMeshes` from the Three.js `scene`.
  - Re-instantiate the 3D meshes based on the reverted `sceneryObjects`.
  - Re-populate the left-hand Scenery list and right-hand properties panel to match the reverted state.

## Verification Plan

### Manual Verification
1. **Intra-view Test:** Open the 3D Viewer, create 3 platforms consecutively, and press `Ctrl+Z` (or the top bar Undo) three times. Verify they disappear one by one.
2. **Cross-view Test:** 
   - Move an object in 3D.
   - Switch to 2D Editor, rename an Objective.
   - Press Undo. Verify Objective name reverts.
   - Press Undo again. Verify the 3D object jumps back to its original position (even if you are currently in the 2D view, it should be updated in the background, visible upon switching).
3. **Redo Test:** Press `Ctrl+Y` to ensure the changes come back in the exact order.
