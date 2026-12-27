// src/viewer/scene-viewport.js - Three.js scene setup, OrbitControls, TransformControls gizmos, pointer handling, and render loop
import { THREE, OrbitControls, TransformControls } from '../three-globals.js';
import { fetchObjectTypes } from './viewer-state.js';
import { addDirectionalLabels, updateDirectionalLabels } from './mesh-builder.js';
import { updateGizmos, syncToolbarActiveStates, initToolbarHandlers } from './tool-controller.js';

export function stopCameraDrift() {
    if (window.controls) {
        window.controls.enableDamping = false;
        window.controls.update();
        window.controls.enableDamping = true;
    }
}

export function onWindowResize() {
    const container = document.getElementById('canvas-container');
    if (!container || !window.camera || !window.renderer) return;
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    if (width === 0 || height === 0) return;
    window.camera.aspect = width / height;
    window.camera.updateProjectionMatrix();
    window.renderer.setSize(width, height);
}

export function animate() {
    requestAnimationFrame(animate);
    if (window.controls) window.controls.update();
    updateDirectionalLabels();
    if (window.renderer && window.scene && window.camera) {
        window.renderer.render(window.scene, window.camera);
    }
}

export function onCanvasMouseMove(event) {
    if (window.isPointerDownOnCanvas && window.canvasMouseDownPos) {
        const dx = event.clientX - window.canvasMouseDownPos.x;
        const dy = event.clientY - window.canvasMouseDownPos.y;
        if (Math.sqrt(dx * dx + dy * dy) > 4) {
            window.isDraggingViewport = true;
        }
    }

    const container = document.getElementById('canvas-container');
    if (!container || !window.camera || !window.renderer) return;
    const rect = container.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;

    window.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    window.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    window.raycaster.setFromCamera(window.mouse, window.camera);

    // Placement mode ghost preview
    if (window.placementMode && window.ghostGroup && window.placementPlane) {
        const intersectPoint = new THREE.Vector3();
        if (window.raycaster.ray.intersectPlane(window.placementPlane, intersectPoint)) {
            window.ghostGroup.position.copy(intersectPoint);
        }
        window.renderer.domElement.style.cursor = 'crosshair';
        return;
    }

    // Hovering clickable arrows in Extender / Group Extender mode
    if ((window.extenderMode || window.groupExtenderMode) && window.directionArrows && window.directionArrows.length > 0) {
        const arrowHits = window.raycaster.intersectObjects(window.directionArrows, true);
        if (arrowHits.length > 0) {
            window.renderer.domElement.style.cursor = 'pointer';
            return;
        }
    }

    const selectableMeshes = Array.from(window.objectMeshes.values());
    const intersects = window.raycaster.intersectObjects(selectableMeshes, true);
    window.renderer.domElement.style.cursor = intersects.length > 0 ? 'pointer' : 'default';
}

export function onCanvasClick(event) {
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

    const container = document.getElementById('canvas-container');
    if (!container || !window.camera) return;
    const rect = container.getBoundingClientRect();

    window.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    window.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    window.raycaster.setFromCamera(window.mouse, window.camera);

    const selectableMeshes = Array.from(window.objectMeshes.values());
    const intersects = window.raycaster.intersectObjects(selectableMeshes, true);

    if (intersects.length > 0) {
        let clickedMesh = intersects[0].object;
        while (clickedMesh.parent && !clickedMesh.userData.objectData) {
            clickedMesh = clickedMesh.parent;
        }
        if (clickedMesh.userData.objectData && typeof window.selectObject === 'function') {
            window.selectObject(clickedMesh.userData.objectData, event.shiftKey);
        }
    }
}

export function handlePlacementClick() {
    if (window.placementMode && window.selectedLibraryItem && window.ghostGroup && window.placementPlane) {
        const intersectPoint = new THREE.Vector3();
        const hit = window.raycaster.ray.intersectPlane(window.placementPlane, intersectPoint);
        if (hit && typeof window.placeLibraryItem === 'function') {
            window.placeLibraryItem(window.selectedLibraryItem, intersectPoint);
            return true;
        }
    }
    return false;
}

function setupTransformControls() {
    window.pivotObject = new THREE.Object3D();
    window.scene.add(window.pivotObject);

    if (!TransformControls) return;

    // 1. Rotation Gizmo
    const rotationControls = new TransformControls(window.camera, window.renderer.domElement);
    rotationControls.setMode('rotate');
    rotationControls.setSpace('local');
    rotationControls.setSize(1.2);
    rotationControls.visible = false;
    rotationControls.enabled = false;
    window.scene.add(rotationControls);
    window.rotationControls = rotationControls;

    rotationControls.addEventListener('dragging-changed', (event) => {
        if (window.controls) window.controls.enabled = !event.value;
    });

    let pivotStartPos = new THREE.Vector3();
    let pivotStartQuat = new THREE.Quaternion();
    let objectSnapshots = [];
    let didRotate = false;

    rotationControls.addEventListener('mouseDown', () => {
        window.wasJustDraggingGizmo = false;
        didRotate = false;
        if (!window.rotateMode || !window.selectedObjects || window.selectedObjects.length === 0) return;

        pivotStartPos.copy(window.pivotObject.position);
        pivotStartQuat.copy(window.pivotObject.quaternion);

        objectSnapshots = window.selectedObjects.map(obj => {
            const mesh = window.objectMeshes.get(obj.UniqueName);
            return {
                obj,
                mesh,
                startRelPos: mesh ? mesh.position.clone().sub(pivotStartPos) : new THREE.Vector3(),
                startQuatThree: mesh ? mesh.quaternion.clone() : new THREE.Quaternion()
            };
        });
    });

    rotationControls.addEventListener('objectChange', () => {
        if (!window.rotateMode || objectSnapshots.length === 0) return;
        const Q_delta = window.pivotObject.quaternion.clone().multiply(pivotStartQuat.clone().invert());
        if (Math.abs(Q_delta.x) > 1e-6 || Math.abs(Q_delta.y) > 1e-6 || Math.abs(Q_delta.z) > 1e-6) {
            didRotate = true;
        }

        objectSnapshots.forEach(snap => {
            if (!snap.mesh || !snap.obj) return;

            const newRelPos = snap.startRelPos.clone().applyQuaternion(Q_delta);
            const newMeshPos = pivotStartPos.clone().add(newRelPos);
            snap.mesh.position.copy(newMeshPos);

            const newMeshQuat = Q_delta.clone().multiply(snap.startQuatThree);
            snap.mesh.quaternion.copy(newMeshQuat);

            snap.obj.globalPosition.x = -newMeshPos.x;
            snap.obj.globalPosition.y = newMeshPos.y;
            snap.obj.globalPosition.z = newMeshPos.z;

            snap.obj.rotation = {
                x: newMeshQuat.x,
                y: -newMeshQuat.y,
                z: -newMeshQuat.z,
                w: newMeshQuat.w
            };
        });

        if (typeof window.updatePropertiesFormLive === 'function') {
            if (window.selectedObjects.length === 1) {
                window.updatePropertiesFormLive(window.selectedObjects[0]);
            } else if (window.selectedObjects.length > 1 && typeof window.updateMultiLocationInputsLive === 'function') {
                window.updateMultiLocationInputsLive(window.selectedObjects);
            }
        }
    });

    rotationControls.addEventListener('mouseUp', () => {
        const hadChanges = didRotate && objectSnapshots.length > 0;
        objectSnapshots = [];
        didRotate = false;
        window.wasJustDraggingGizmo = true;
        setTimeout(() => { window.wasJustDraggingGizmo = false; }, 200);

        if (!hadChanges) return;

        updateGizmos();
        if (typeof window.takeSnapshot === 'function') {
            window.takeSnapshot('[3D] Rotated ' + (window.selectedObjects.length === 1 ? window.selectedObjects[0].UniqueName : window.selectedObjects.length + ' objects'));
        }
        if (typeof window.markDirty === 'function') window.markDirty();
        if (typeof window.populateObjectList === 'function') window.populateObjectList(window.sceneryObjects);
        if (window.selectedObjects.length === 1 && typeof window.showProperties === 'function') {
            window.showProperties(window.selectedObjects[0]);
        } else if (window.selectedObjects.length > 1 && typeof window.showMultiProperties === 'function') {
            window.showMultiProperties(window.selectedObjects);
        }
    });

    // 2. Translation (Move) Gizmo
    const translationControls = new TransformControls(window.camera, window.renderer.domElement);
    translationControls.setMode('translate');
    translationControls.setSpace('local');
    translationControls.setSize(1.2);
    translationControls.visible = false;
    translationControls.enabled = false;
    window.scene.add(translationControls);
    window.translationControls = translationControls;

    translationControls.addEventListener('dragging-changed', (event) => {
        if (window.controls) window.controls.enabled = !event.value;
    });

    let movePivotStartPos = new THREE.Vector3();
    let moveSnapshots = [];
    let didMove = false;

    translationControls.addEventListener('mouseDown', () => {
        window.wasJustDraggingGizmo = false;
        didMove = false;
        if (!window.moveMode || !window.selectedObjects || window.selectedObjects.length === 0) return;
        movePivotStartPos.copy(window.pivotObject.position);

        moveSnapshots = window.selectedObjects.map(obj => {
            const mesh = window.objectMeshes.get(obj.UniqueName);
            return {
                obj,
                mesh,
                startMeshPos: mesh ? mesh.position.clone() : new THREE.Vector3()
            };
        });
    });

    translationControls.addEventListener('objectChange', () => {
        if (!window.moveMode || moveSnapshots.length === 0) return;

        const deltaPos = window.pivotObject.position.clone().sub(movePivotStartPos);
        if (deltaPos.lengthSq() > 1e-8) {
            didMove = true;
        }

        moveSnapshots.forEach(snap => {
            if (!snap.mesh || !snap.obj) return;
            const newMeshPos = snap.startMeshPos.clone().add(deltaPos);
            snap.mesh.position.copy(newMeshPos);

            snap.obj.globalPosition.x = -newMeshPos.x;
            snap.obj.globalPosition.y = newMeshPos.y;
            snap.obj.globalPosition.z = newMeshPos.z;
        });

        if (window.selectedObjects.length === 1 && typeof window.updatePropertiesFormLive === 'function') {
            window.updatePropertiesFormLive(window.selectedObjects[0]);
        } else if (window.selectedObjects.length > 1 && typeof window.updateMultiLocationInputsLive === 'function') {
            window.updateMultiLocationInputsLive(window.selectedObjects);
        }
    });

    translationControls.addEventListener('mouseUp', () => {
        const hadChanges = didMove && moveSnapshots.length > 0;
        moveSnapshots = [];
        didMove = false;
        window.wasJustDraggingGizmo = true;
        setTimeout(() => { window.wasJustDraggingGizmo = false; }, 200);

        if (!hadChanges) return;

        updateGizmos();
        if (typeof window.takeSnapshot === 'function') {
            window.takeSnapshot('[3D] Moved ' + (window.selectedObjects.length === 1 ? window.selectedObjects[0].UniqueName : window.selectedObjects.length + ' objects'));
        }
        if (typeof window.markDirty === 'function') window.markDirty();
        if (typeof window.populateObjectList === 'function') window.populateObjectList(window.sceneryObjects);
        if (window.selectedObjects.length === 1 && typeof window.showProperties === 'function') {
            window.showProperties(window.selectedObjects[0]);
        } else if (window.selectedObjects.length > 1 && typeof window.showMultiProperties === 'function') {
            window.showMultiProperties(window.selectedObjects);
        }
    });
}

export function initThreeJS() {
    fetchObjectTypes();

    const container = document.getElementById('canvas-container');
    if (!container) return;

    const width = container.clientWidth || window.innerWidth || 800;
    const height = container.clientHeight || window.innerHeight || 600;

    // Scene
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a0a0a);
    scene.fog = new THREE.Fog(0x0a0a0a, 20000, 150000);
    window.scene = scene;

    // Camera
    const camera = new THREE.PerspectiveCamera(60, width / height, 1, 250000);
    camera.position.set(1000, 500, 1000);
    camera.lookAt(0, 0, 0);
    window.camera = camera;

    // Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(renderer.domElement);
    window.renderer = renderer;

    // OrbitControls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.05;
    controls.minDistance = 10;
    controls.maxDistance = 150000;
    window.controls = controls;

    controls.addEventListener('start', () => {
        window.isUserInteractingWithCamera = true;
        stopCameraDrift();
    });
    controls.addEventListener('end', () => {
        window.isUserInteractingWithCamera = false;
        if (window.isDraggingViewport) {
            window.wasDraggingViewport = true;
            setTimeout(() => {
                window.wasDraggingViewport = false;
                window.isDraggingViewport = false;
            }, 200);
        }
    });

    // Lighting
    scene.add(new THREE.AmbientLight(0x404040, 1.5));

    const dirLight1 = new THREE.DirectionalLight(0xffffff, 1.0);
    dirLight1.position.set(5000, 10000, 5000);
    scene.add(dirLight1);

    const dirLight2 = new THREE.DirectionalLight(0x6a8caf, 0.5);
    dirLight2.position.set(-5000, 5000, -5000);
    scene.add(dirLight2);

    // Grid & Axes & World Boundary
    const gridHelper = new THREE.GridHelper(100000, 100, 0x00d4ff, 0x0f3460);
    gridHelper.position.y = 0;
    scene.add(gridHelper);
    window.gridHelper = gridHelper;

    const axesHelper = new THREE.AxesHelper(5000);
    scene.add(axesHelper);
    window.axesHelper = axesHelper;

    const boundaryGeometry = new THREE.BoxGeometry(100000, 20000, 100000);
    const boundaryEdges = new THREE.EdgesGeometry(boundaryGeometry);
    boundaryGeometry.dispose();
    const boundaryLine = new THREE.LineSegments(
        boundaryEdges,
        new THREE.LineBasicMaterial({ color: 0x00d4ff, transparent: true, opacity: 0.2 })
    );
    boundaryLine.position.y = 10000;
    scene.add(boundaryLine);

    addDirectionalLabels();
    setupTransformControls();

    // Resize observers
    window.addEventListener('resize', onWindowResize);
    if (window.ResizeObserver) {
        const ro = new ResizeObserver(() => onWindowResize());
        ro.observe(container);
    }

    // Pointer drag vs click tracking
    const handleCanvasDown = (e) => {
        window.isPointerDownOnCanvas = true;
        window.canvasMouseDownPos = { x: e.clientX, y: e.clientY };
        window.isDraggingViewport = false;
        window.wasDraggingViewport = false;
        stopCameraDrift();
    };

    const handleCanvasUp = () => {
        window.isPointerDownOnCanvas = false;
    };

    const handleCanvasMove = (e) => {
        if (window.isPointerDownOnCanvas && window.canvasMouseDownPos) {
            const dx = e.clientX - window.canvasMouseDownPos.x;
            const dy = e.clientY - window.canvasMouseDownPos.y;
            if (Math.sqrt(dx * dx + dy * dy) > 4) {
                window.isDraggingViewport = true;
            }
        }
    };

    renderer.domElement.addEventListener('pointerdown', handleCanvasDown);
    renderer.domElement.addEventListener('pointermove', handleCanvasMove);
    window.addEventListener('pointerup', handleCanvasUp);

    renderer.domElement.addEventListener('click', (e) => {
        if (typeof window.onCanvasClickExtenderAware === 'function') {
            window.onCanvasClickExtenderAware(e);
        } else {
            onCanvasClick(e);
        }
    });
    renderer.domElement.addEventListener('mousemove', onCanvasMouseMove);

    // Initialize Toolbar, Extender, Platform Generator, and Export Hint
    initToolbarHandlers();
    syncToolbarActiveStates();

    if (typeof window.initializeExtenderTool === 'function') {
        window.initializeExtenderTool();
    }
    if (typeof window.initPlatformGenerator === 'function') {
        window.initPlatformGenerator();
    }
    if (typeof window.initExportHintPopup === 'function') {
        window.initExportHintPopup();
    }

    animate();
}

// Expose globally
window.initThreeJS = initThreeJS;
window.stopCameraDrift = stopCameraDrift;
window.onWindowResize = onWindowResize;
window.animate = animate;
window.onCanvasMouseMove = onCanvasMouseMove;
window.onCanvasClick = onCanvasClick;
window.handlePlacementClick = handlePlacementClick;
