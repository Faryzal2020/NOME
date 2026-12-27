# 3D Scenery Viewer — Modular Architecture Map

This directory contains the modularized 3D Scenery Viewer codebase so engineers and AI agents can locate and edit any specific tool or UI component without reading a monolithic file.

## Module Directory

### Core Naming & Extender Utilities (`src/`)
- `src/entity-name-service.js` — Single source of truth for group/entity naming rules (`g-<group>_<rest>`), sanitization, validation, deduplication, atomic rename (`renameObjectInScene`), full group rename (`renameGroupsInScene`), selective move (`moveObjectsToGroupInScene`), and ungroup (`removeObjectFromGroupInScene`).
- `src/extender-utils.js` — `generateDuplicateName` (auto-grouping ungrouped objects, exact `(groupName, baseName)` sequence numbering).
- `src/extender-geometry.js` — 6-axis directional arrows (`createDirectionalArrows`), single-object position offset (`calculateDuplicatePosition`), and rigid-body oriented bounding-box group offset (`calculateGroupDuplicateOffset`).
- `src/extender-crud.js` — Duplication & mission array insertion (`insertObjectIntoArray`, `insertObjectsAfterGroup`).
- `src/extender-actions.js` — Scene deletion (`deleteObject`, `deleteGroup`, `disposeMeshResources`) and group mutations delegating to `EntityNameService`.
- `src/extender-main.js` — Interactive Extender & Group Extender arrow clicks and canvas click dispatch (`onCanvasClickExtenderAware`).

### 3D Viewer Modules (`src/viewer/`)
- `src/viewer/index.js` — Bootstraps the 3D Scenery Viewer on `window.load`.
- `src/viewer/viewer-state.js` — Shared `window.*` state, object type registry (`OBJECT_TYPES`, `fetchObjectTypes`), mission category sync (`getAllMissionObjects`, `syncMissionDataCategories`), and Unity ZXY Euler/Quaternion math.
- `src/viewer/mesh-builder.js` — 3D primitives (`createPartGeometry`), compound/simple mesh creation (`createObjectMesh`), recursive GPU disposal (`disposeObjectMesh`), and dynamic compass labels.
- `src/viewer/tool-controller.js` — Centralized toolbar mode state machine (`setActiveToolMode`: Select / Move / Rotate / Extender / Group Extender), mutual exclusion, and TransformControls/arrow switching (`updateGizmos`).
- `src/viewer/scene-viewport.js` — Three.js scene/camera/renderer setup (`initThreeJS`), OrbitControls, Move & Rotate `TransformControls` listeners, pointer drag vs click detection, hover cursors, and render loop.
- `src/viewer/selection-manager.js` — Left-panel object list (`populateObjectList`), live stats (`updateSceneStats`), search filtering (`initSearchFilter`), single/multi selection (`selectObject`), camera jump (`jumpToObject`), and Select Group (`handleSelectGroup`).
- `src/viewer/properties-panel.js` — Single & multi-selection property forms (`showProperties`, `showMultiProperties`), live gizmo value syncing, atomic `saveChanges` (validates & re-keys `UniqueName` in `objectMeshes`), multi-location/rotation edits, waypoints, and SPA jump to 2D editor.
- `src/viewer/object-actions.js` — Confirm/Prompt dialog + Delete, Delete Group, Multi-Delete, Multi-Duplicate, Add/Remove Group handlers.
- `src/viewer/extend-tools.js` — Extend with Pitch (single & multi, chained repeats) and Batch Extend / Batch Group Extend modals & execution.
- `src/viewer/library-placement.js` — Scene/Library tab switching, Base Objects & Prefabs browser, 3D ghost preview, and collision-free placement (`placeLibraryItem`).
- `src/viewer/mission-io.js` — Mission loading (`loadMissionData`), server save (`saveMissionToServer`), JSON download fallback, dirty flag & export hint popup, and Undo/Redo `state-restored` scene rebuild.
- `src/viewer/settings-modal.js` — Mission file path, base folder path, and mission selector modal.

### Modals (`src/viewer/modals/`)
- `src/viewer/modals/modal-styles.js` — Shared modal CSS injection and non-blocking `showNotification` toast.
- `src/viewer/modals/rename-group.js` — Rename Group modal (renames entire group(s) across mission with live collision validation).
- `src/viewer/modals/change-group.js` — Change Group modal (moves only selected objects to a new or existing group with collision validation).
- `src/viewer/modals/save-prefab.js` — Save Selected Objects as Prefab modal (refreshes prefab library on save).

### Circle Generator (`src/viewer/circle-generator/`)
- `src/viewer/circle-generator/circle-math.js` — Pure circular ring geometry math (Node & Browser compatible; delegates naming to `EntityNameService`).
- `src/viewer/circle-generator/circle-panel.js` — Right-sidebar Circle Generator UI, live 3D preview with GPU disposal, and commit to scene.

## Coordinate Convention
- **Position**: `Three.js X = -Game X`, `Three.js Y = Game Y`, `Three.js Z = Game Z`.
- **Quaternion**: `Three.js Quat = (qx, -qy, -qz, qw)` for Unity left-handed ZXY quaternion `(qx, qy, qz, qw)`.
