// extender-main.js - Main integration for Extender tool

/**
 * Toggles the extender mode on/off
 * @param {boolean} enabled - Whether to enable extender mode
 */
function toggleExtenderMode(enabled) {
    window.extenderMode = enabled;
    console.log("[Extender] Extender mode is now " + (enabled ? "enabled" : "disabled"));
    // If enabling regular extender, disable group extender, rotate, and move modes
    if (enabled) {
        window.groupExtenderMode = false;
        const groupExtenderBtn = document.querySelector('[data-tool="groupextender"]');
        if (groupExtenderBtn) {
            groupExtenderBtn.classList.remove('active');
        }
        if (typeof window.toggleRotateMode === 'function') {
            window.toggleRotateMode(false);
        }
        if (typeof window.toggleMoveMode === 'function') {
            window.toggleMoveMode(false);
        }
    }

    // Update button visual state
    const extenderBtn = document.querySelector('[data-tool="extender"]');
    if (extenderBtn) {
        if (enabled) {
            extenderBtn.classList.add('active');
        } else {
            extenderBtn.classList.remove('active');
        }
    }

    // Update arrows visibility
    if (typeof window.updateDirectionalArrows === 'function') {
        window.updateDirectionalArrows();
    }
}
window.toggleExtenderMode = toggleExtenderMode;

/**
 * Toggles the group extender mode on/off
 * @param {boolean} enabled - Whether to enable group extender mode
 */
function toggleGroupExtenderMode(enabled) {
    // Check if selected object is in a group
    if (enabled && window.selectedObject) {
        const parsed = window.parseGroupName(window.selectedObject.UniqueName);
        if (!parsed.groupName) {
            console.log("[GroupExtender] Cannot enable: selected object is not in a group");
            return;
        }
    }

    window.groupExtenderMode = enabled;

    // If enabling group extender, disable regular extender, rotate, and move modes
    if (enabled) {
        window.extenderMode = false;
        const extenderBtn = document.querySelector('[data-tool="extender"]');
        if (extenderBtn) {
            extenderBtn.classList.remove('active');
        }
        if (typeof window.toggleRotateMode === 'function') {
            window.toggleRotateMode(false);
        }
        if (typeof window.toggleMoveMode === 'function') {
            window.toggleMoveMode(false);
        }
    }

    // Update button visual state
    const groupExtenderBtn = document.querySelector('[data-tool="groupextender"]');
    if (groupExtenderBtn) {
        if (enabled) {
            groupExtenderBtn.classList.add('active');
        } else {
            groupExtenderBtn.classList.remove('active');
        }
    }

    // Update arrows visibility
    if (typeof window.updateDirectionalArrows === 'function') {
        window.updateDirectionalArrows();
    }
}
window.toggleGroupExtenderMode = toggleGroupExtenderMode;

/**
 * Updates directional arrows based on current state
 * Shows arrows only when extender mode OR group extender mode is active AND an object is selected
 * For group extender, also checks if object is in a group
 */
function updateDirectionalArrows() {
    // Remove existing arrows
    if (typeof window.removeDirectionalArrows === 'function') {
        window.removeDirectionalArrows(window.scene, window.directionArrows);
    }

    // Hide extender arrows when rotation tool or move tool is active
    if (window.rotateMode || window.moveMode) {
        return;
    }

    // Determine if we should show arrows
    let shouldShowArrows = false;

    if (window.selectedObject) {
        shouldShowArrows = true;
    }

    if (!shouldShowArrows) {
        return;
    }

    // Get object type dimensions
    const objectType = (typeof window.getObjectTypeDefinition === 'function') ? window.getObjectTypeDefinition(window.selectedObject.type) : ((window.OBJECT_TYPES && window.OBJECT_TYPES[window.selectedObject.type]) || { x: 10, y: 10, z: 10 });

    // Create and add arrows
    if (typeof window.createDirectionalArrows === 'function') {
        const arrows = window.createDirectionalArrows(window.selectedObject, objectType);
        arrows.forEach(arrow => {
            window.scene.add(arrow);
        });
        window.directionArrows = arrows;
    }
}
window.updateDirectionalArrows = updateDirectionalArrows;

/**
 * Handles group extender arrow click
 * Duplicates all objects in the group in the same direction
 * @param {Object} clickedArrow - The arrow that was clicked
 */
function handleGroupExtenderArrowClick(clickedArrow) {
    if (!window.selectedObject) return;

    const parsed = window.parseGroupName(window.selectedObject.UniqueName);
    if (!parsed.groupName) {
        console.log("[GroupExtender] Selected object is not in a group");
        return;
    }

    const direction = clickedArrow.userData.direction; // e.g., "+X", "-Y"
    console.log(`[GroupExtender] Duplicating group "${parsed.groupName}" in direction ${direction}`);

    // Find all objects in the same group
    const groupPrefix = `g-${parsed.groupName}_`;
    const groupObjects = window.sceneryObjects.filter(obj => obj.UniqueName.startsWith(groupPrefix));

    console.log(`[GroupExtender] Found ${groupObjects.length} objects in group`);

    // Generate a new unique group name for the duplicated objects
    // Base the new group name on the source group name
    const newGroupName = window.generateUniqueGroupName(window.sceneryObjects, parsed.groupName);
    console.log(`[GroupExtender] New group name: "${newGroupName}"`);

    // Track newly created objects
    const newObjects = [];

    // Duplicate each object in the group
    groupObjects.forEach(obj => {
        const objectType = (typeof window.getObjectTypeDefinition === 'function') ? window.getObjectTypeDefinition(obj.type) : ((window.OBJECT_TYPES && window.OBJECT_TYPES[obj.type]) || { x: 10, y: 10, z: 10 });
        const dimensions = { x: objectType.x, y: objectType.y, z: objectType.z };

        // Calculate new position
        const newPosition = window.calculateDuplicatePosition(obj, direction, dimensions);

        // Deep clone the source object
        const newObject = JSON.parse(JSON.stringify(obj));

        // Parse the source object's name to get base name and number
        const sourceParsed = window.parseGroupName(obj.UniqueName);

        // Construct new name with the new group: g-[NewGroupName]_[BaseName]_[Number]
        // But we need to ensure it's unique!
        let newUniqueName;
        const basePattern = `g-${newGroupName}_${sourceParsed.baseName}`;

        // Get all existing names for conflict checking
        const existingNames = new Set(window.sceneryObjects.map(o => o.UniqueName));

        // Also add names we've created in this batch
        newObjects.forEach(createdObj => existingNames.add(createdObj.UniqueName));

        // Try to use the same number as source, but if that conflicts, increment
        let counter = sourceParsed.number !== null ? sourceParsed.number : 1;

        do {
            newUniqueName = `${basePattern}_${counter}`;
            counter++;
        } while (existingNames.has(newUniqueName) && counter < 10000); // Safety limit

        console.log(`[GroupExtender] Object "${obj.UniqueName}" -> "${newUniqueName}"`);

        // Update new object properties
        newObject.UniqueName = newUniqueName;
        newObject.globalPosition = newPosition;
        // Rotation stays the same

        // Insert new object into array (no source object renaming for group extender)
        window.insertObjectIntoArray(window.sceneryObjects, obj, newObject, null);

        // Create mesh for new object
        const newMesh = window.createObjectMesh(newObject);
        if (newMesh) {
            window.scene.add(newMesh);
            window.objectMeshes.set(newObject.UniqueName, newMesh);
        }

        newObjects.push(newObject);
    });

    // Update the object list UI
    window.populateObjectList(window.sceneryObjects);

    // Stay on the currently selected object (don't change selection)
    window.updateDirectionalArrows();

    if (typeof window.markDirty === 'function') window.markDirty();
    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Extender: duplicated group "${newGroupName}" in direction ${direction}`);
    }

    console.log(`[GroupExtender] Created ${newObjects.length} new objects in group "${newGroupName}"`);
}
window.handleGroupExtenderArrowClick = handleGroupExtenderArrowClick;

/**
 * Handles extender arrow click
 * @param {Object} clickedArrow - The arrow that was clicked
 */
function handleExtenderArrowClick(clickedArrow) {
    if (!window.selectedObject) return;

    const direction = clickedArrow.userData.direction; // e.g., "+X", "-Y"

    // Get object dimensions
    const objectType = (typeof window.getObjectTypeDefinition === 'function') ? window.getObjectTypeDefinition(window.selectedObject.type) : ((window.OBJECT_TYPES && window.OBJECT_TYPES[window.selectedObject.type]) || { x: 10, y: 10, z: 10 });
    const dimensions = { x: objectType.x, y: objectType.y, z: objectType.z };

    // Duplicate the object
    const result = window.duplicateObjectInDirection(
        window.selectedObject,
        direction,
        window.sceneryObjects,
        dimensions,
        window.autoGroupCounter
    );

    // Update the auto group counter
    window.autoGroupCounter = result.updatedCounter;

    // Update source object if it was renamed (e.g. added to a group)
    if (result.updatedSourceObject) {
        // Find existing mesh using the OLD UniqueName (which is still in selectedObject)
        const sourceMesh = window.objectMeshes.get(window.selectedObject.UniqueName);

        // Update the array
        const sourceIndex = window.sceneryObjects.findIndex(obj => obj.UniqueName === window.selectedObject.UniqueName);
        if (sourceIndex !== -1) {
            window.sceneryObjects[sourceIndex] = result.updatedSourceObject;
        }

        // Update the mesh and map
        if (sourceMesh) {
            // Update internal data
            sourceMesh.userData.objectData = result.updatedSourceObject;

            // Move in map
            window.objectMeshes.delete(window.selectedObject.UniqueName);
            window.objectMeshes.set(result.updatedSourceObject.UniqueName, sourceMesh);
        }

        // Update selectedObject reference
        window.selectedObject = result.updatedSourceObject;
    }

    // Insert new object into array
    window.insertObjectIntoArray(window.sceneryObjects, window.selectedObject, result.newObject, result.updatedSourceObject);

    // Create mesh for new object
    const newMesh = window.createObjectMesh(result.newObject);
    if (newMesh) {
        window.scene.add(newMesh);
        window.objectMeshes.set(result.newObject.UniqueName, newMesh);
    }

    // Update the object list UI
    window.populateObjectList(window.sceneryObjects);

    // Select the newly created object
    window.selectObject(result.newObject);

    // Update arrows for new selection
    window.updateDirectionalArrows();

    if (typeof window.markDirty === 'function') window.markDirty();
    if (typeof window.takeSnapshot === 'function') {
        window.takeSnapshot(`[3D] Extender: duplicated ${result.newObject.UniqueName} in direction ${direction}`);
    }

    console.log(`Created ${result.newObject.UniqueName} in direction ${direction}`);
}
window.handleExtenderArrowClick = handleExtenderArrowClick;

/**
 * Enhanced click handler that checks for arrow clicks first
 */
function onCanvasClickExtenderAware(event) {
    const startX = window.canvasMouseDownPos ? window.canvasMouseDownPos.x : event.clientX;
    const startY = window.canvasMouseDownPos ? window.canvasMouseDownPos.y : event.clientY;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    const dragDistance = Math.sqrt(dx * dx + dy * dy);

    if (window.isDraggingViewport || window.wasDraggingViewport || dragDistance > 4) {
        window.isDraggingViewport = false;
        window.wasDraggingViewport = false;
        return;
    }

    if (window.wasJustDraggingGizmo || 
        (window.rotationControls && window.rotationControls.dragging) ||
        (window.translationControls && window.translationControls.dragging)) {
        window.wasJustDraggingGizmo = false;
        return;
    }

    // Calculate mouse position in normalized device coordinates
    const container = document.getElementById('canvas-container');
    const rect = container.getBoundingClientRect();

    window.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    window.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    // Update raycaster
    window.raycaster.setFromCamera(window.mouse, window.camera);

    // Handle placement mode click
    if (window.placementMode && window.selectedLibraryItem && window.ghostGroup && window.placementPlane) {
        if (typeof window.handlePlacementClick === 'function') {
            if (window.handlePlacementClick()) {
                return; // Handled
            }
        }
    }

    // Check arrows FIRST if extender mode or group extender mode is active
    if (window.directionArrows && window.directionArrows.length > 0 && !window.rotateMode && !window.moveMode) {
        const arrowIntersects = window.raycaster.intersectObjects(window.directionArrows, true);
        if (arrowIntersects.length > 0) {
            // Find the arrow object (might be arrow.line or arrow.cone)
            let arrow = arrowIntersects[0].object;
            while (arrow.parent && !arrow.userData.direction) {
                arrow = arrow.parent;
            }
            if (arrow.userData && arrow.userData.direction) {
                // ONLY allow clicks if in extender mode or group extender mode
                if (window.extenderMode || window.groupExtenderMode) {
                    // Route to appropriate handler
                    if (window.groupExtenderMode) {
                        handleGroupExtenderArrowClick(arrow);
                    } else {
                        handleExtenderArrowClick(arrow);
                    }
                    return; // Don't process object selection
                } else {
                    console.log("[Extender] Arrow clicked in indicator-only mode, ignoring.");
                }
            }
        }
    }

    // If no arrow clicked, proceed with normal object selection
    const selectableMeshes = Array.from(window.objectMeshes.values());
    const intersects = window.raycaster.intersectObjects(selectableMeshes, true);

    if (intersects.length > 0) {
        let clickedMesh = intersects[0].object;

        while (clickedMesh.parent && !clickedMesh.userData.objectData) {
            clickedMesh = clickedMesh.parent;
        }

        if (clickedMesh.userData.objectData) {
            window.selectObject(clickedMesh.userData.objectData, event.shiftKey);
        }
    } else {
        if (!event.shiftKey) {
            window.selectObject(null, false);
        }
    }
}
window.onCanvasClickExtenderAware = onCanvasClickExtenderAware;

// Initialize extender tool button handler
let extenderToolInitialized = false;
function initializeExtenderTool() {
    if (extenderToolInitialized) {
        console.log("[Extender] Already initialized, skipping duplicate initialization");
        return;
    }

    const extenderBtn = document.querySelector('.tool-btn[data-tool="extender"]');
    if (extenderBtn) {
        console.log("[Extender] Extender button found");
        extenderBtn.addEventListener('click', (e) => {
            console.log("[Extender] Extender button clicked");
            window.toggleExtenderMode(!window.extenderMode);
        });
    }

    const groupExtenderBtn = document.querySelector('.tool-btn[data-tool="groupextender"]');
    if (groupExtenderBtn) {
        groupExtenderBtn.addEventListener('click', (e) => {
            window.toggleGroupExtenderMode(!window.groupExtenderMode);
        });
    }

    extenderToolInitialized = true;
    console.log("[Extender] Initialization complete");
}
window.initializeExtenderTool = initializeExtenderTool;
