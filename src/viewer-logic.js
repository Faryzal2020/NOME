import { THREE, OrbitControls, TransformControls } from './three-globals.js';

        // Global state
        window.missionData = null;
        window.sceneryObjects = [];
        window.selectedObjects = [];
        window.selectedObject = null;
        window.scene = null;
        window.camera = null;
        window.renderer = null;
        window.controls = null;
        window.objectMeshes = new Map();
        window.gridHelper = null;
        window.axesHelper = null;
        window.raycaster = new THREE.Raycaster();  // For click detection
        window.mouse = new THREE.Vector2();        // For mouse coordinates
        window.canvasMouseDownPos = { x: 0, y: 0 };
        window.isDraggingViewport = false;
        window.isUserInteractingWithCamera = false;

        // Extender, Rotation & Move tool state
        window.extenderMode = false;               // Whether extender is active
        window.groupExtenderMode = false;          // Whether group extender is active
        window.rotateMode = false;                 // Whether rotation tool is active
        window.moveMode = false;                   // Whether move tool is active
        window.rotationControls = null;            // TransformControls for rotation
        window.translationControls = null;         // TransformControls for translation/move
        window.pivotObject = null;                 // Pivot object for multi-selection rotation/translation
        window.directionArrows = [];               // Array of arrow helper objects
        window.autoGroupCounter = 1;                // Counter for auto-generated group names

        // Expose functions globally as well
        window.quaternionToEuler = quaternionToEuler;
        window.eulerToQuaternion = eulerToQuaternion;
        window.radToDeg = radToDeg;
        window.degToRad = degToRad;
        window.createTextSprite = createTextSprite;
        window.addDirectionalLabels = addDirectionalLabels;
        window.initThreeJS = initThreeJS;
        window.onCanvasMouseMove = onCanvasMouseMove;
        window.onCanvasClick = onCanvasClick;
        window.onWindowResize = onWindowResize;
        window.animate = animate;
        window.createObjectMesh = createObjectMesh;
        window.fetchMissions = fetchMissions;
        window.loadSelectedMission = loadSelectedMission;
        window.loadMissionData = loadMissionData;
        window.populateObjectList = populateObjectList;
        window.selectObject = selectObject;
        window.jumpToObject = jumpToObject;
        window.showProperties = showProperties;
        window.showMultiProperties = showMultiProperties;
        window.toggleRotateMode = toggleRotateMode;
        window.toggleMoveMode = toggleMoveMode;
        window.updateGizmos = updateGizmos;
        window.updatePropertiesFormLive = updatePropertiesFormLive;
        window.handleDeleteSelectedObjects = handleDeleteSelectedObjects;
        window.handleDuplicateSelectedObjects = handleDuplicateSelectedObjects;
        window.handleMultiLocationChange = handleMultiLocationChange;
        window.handleMultiRotationChange = handleMultiRotationChange;
        window.saveChanges = saveChanges;
        window.saveMissionToServer = saveMissionToServer;
        window.fetchObjectTypes = fetchObjectTypes;

        // Load bundled object definitions from objects/*.json via Vite glob
        let bundledTypes = {};
        try {
            const objectFiles = import.meta.glob('../objects/*.json', { eager: true });
            for (const path in objectFiles) {
                const content = objectFiles[path].default || objectFiles[path];
                Object.assign(bundledTypes, content);
            }
        } catch (e) {
            console.warn('[ObjectTypes] Vite glob import warning:', e);
        }

        // Object type definitions (dimensions in meters: X × Z × Y)
        const OBJECT_TYPES = window.OBJECT_TYPES || Object.assign({
            'Platform_flat': { x: 50, z: 50, y: 2, shape: 'box', color: 0x808080 },
            'Cylinder2': { x: 25, z: 25, y: 50, shape: 'cylinder', color: 0x00ff88 },
            'Platform_large': { x: 200, z: 200, y: 20, shape: 'box', color: 0x6c8f6e },
            // Default for undefined types (fallback to square box default)
            'default': { x: 10, z: 10, y: 10, shape: 'box', color: 0x888888 }
        }, bundledTypes);
        window.OBJECT_TYPES = OBJECT_TYPES;

        function getAllMissionObjects(mission) {
            if (!mission) return [];
            const categories = ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery'];
            const result = [];
            const seenNames = new Set();
            categories.forEach(cat => {
                if (Array.isArray(mission[cat])) {
                    mission[cat].forEach(obj => {
                        if (obj.UniqueName && seenNames.has(obj.UniqueName)) {
                            // Skip duplicate entry already processed from an earlier category
                            return;
                        }
                        if (obj.UniqueName) {
                            seenNames.add(obj.UniqueName);
                        }
                        const typeDef = getObjectTypeDefinition(obj.type);
                        if (typeDef && typeDef.category && categories.includes(typeDef.category.toLowerCase())) {
                            obj._category = typeDef.category.toLowerCase();
                        } else if (obj.factoryOptions !== undefined) {
                            obj._category = 'buildings';
                        } else if (!obj._category) {
                            obj._category = cat;
                        }
                        if (!obj.globalPosition) {
                            obj.globalPosition = obj.position || obj.coordinate || { x: 0, y: 0, z: 0 };
                        }
                        if (!obj.rotation) {
                            obj.rotation = { x: 0, y: 0, z: 0, w: 1 };
                        }
                        result.push(obj);
                    });
                }
            });
            return result;
        }
        window.getAllMissionObjects = getAllMissionObjects;

        function syncMissionDataCategories(target) {
            const targetMission = target || missionData || window.currentMission;
            if (!targetMission) return;

            const objs = Array.isArray(window.sceneryObjects) ? window.sceneryObjects : (Array.isArray(sceneryObjects) ? sceneryObjects : []);
            if (objs.length === 0) return;

            const categories = ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery'];
            categories.forEach(cat => {
                targetMission[cat] = [];
            });

            objs.forEach(obj => {
                let cat = obj._category;
                if (!cat || !categories.includes(cat)) {
                    const typeDef = getObjectTypeDefinition(obj.type);
                    if (typeDef && typeDef.category && categories.includes(typeDef.category.toLowerCase())) {
                        cat = typeDef.category.toLowerCase();
                    } else if (obj.factoryOptions !== undefined) {
                        cat = 'buildings';
                    } else {
                        cat = 'scenery';
                    }
                    obj._category = cat;
                }
                if (!Array.isArray(targetMission[cat])) {
                    targetMission[cat] = [];
                }
                targetMission[cat].push(obj);
            });
        }
        window.syncMissionDataCategories = syncMissionDataCategories;

        function getObjectTypeDefinition(typeName) {
            if (!typeName) return OBJECT_TYPES['default'] || { x: 10, z: 10, y: 10, shape: 'sphere', color: 0xff00ff };
            if (OBJECT_TYPES[typeName]) return OBJECT_TYPES[typeName];
            const lower = typeName.toLowerCase();
            for (const key of Object.keys(OBJECT_TYPES)) {
                if (key.toLowerCase() === lower) {
                    return OBJECT_TYPES[key];
                }
            }
            return OBJECT_TYPES['default'] || { x: 10, z: 10, y: 10, shape: 'sphere', color: 0xff00ff };
        }
        window.getObjectTypeDefinition = getObjectTypeDefinition;

        function refreshAllObjectMeshes() {
            if (!Array.isArray(sceneryObjects) || sceneryObjects.length === 0) return;
            console.log(`[ObjectTypes] Refreshing 3D meshes for ${sceneryObjects.length} objects...`);
            sceneryObjects.forEach(obj => {
                const oldMesh = objectMeshes.get(obj.UniqueName);
                if (oldMesh) {
                    scene.remove(oldMesh);
                    if (oldMesh.geometry) oldMesh.geometry.dispose();
                }
                const newMesh = createObjectMesh(obj);
                scene.add(newMesh);
                objectMeshes.set(obj.UniqueName, newMesh);
            });
        }
        window.refreshAllObjectMeshes = refreshAllObjectMeshes;

        async function fetchObjectTypes() {
            try {
                const response = await fetch('/api/object-types');
                if (response.ok) {
                    const data = await response.json();
                    if (data && Object.keys(data).length > 0) {
                        Object.assign(OBJECT_TYPES, data);
                        window.OBJECT_TYPES = OBJECT_TYPES;
                        console.log(`[ObjectTypes] Loaded ${Object.keys(data).length} object types from server`);

                        if (typeof window.populateItemSelect === 'function') {
                            window.populateItemSelect();
                        }
                        if (typeof window.renderLibraryItems === 'function') {
                            const subTab = document.querySelector('.library-sub-tab.active');
                            const subTabName = subTab ? subTab.dataset.subtab : 'objects';
                            window.renderLibraryItems(subTabName);
                        }
                        refreshAllObjectMeshes();
                    }
                }
            } catch (err) {
                console.warn('[ObjectTypes] Failed to fetch object types from server:', err.message);
            }
        }

        function normalizeAngle(deg) {
            while (deg < 0) deg += 360;
            while (deg >= 360) deg -= 360;
            return deg;
        }

        // Quaternion to Euler conversion (Unity ZXY order)
        function quaternionToEuler(q) {
            // Unity uses ZXY intrinsic rotation order
            // Returns {pitch, yaw, roll} in degrees to match Unity inspector display

            const sqw = q.w * q.w;
            const sqx = q.x * q.x;
            const sqy = q.y * q.y;
            const sqz = q.z * q.z;
            const unit = sqx + sqy + sqz + sqw;
            const test = q.x * q.w - q.y * q.z;

            let x, y, z;

            if (test > 0.4999 * unit) {
                // Singularity at north pole
                y = 2 * Math.atan2(q.y, q.w);
                x = Math.PI / 2;
                z = 0;
            } else if (test < -0.4999 * unit) {
                // Singularity at south pole
                y = -2 * Math.atan2(q.y, q.w);
                x = -Math.PI / 2;
                z = 0;
            } else {
                y = Math.atan2(2 * q.w * q.y + 2 * q.z * q.x, 1 - 2 * (sqx + sqy));
                x = Math.asin(2 * (q.w * q.x - q.y * q.z));
                z = Math.atan2(2 * q.w * q.z + 2 * q.x * q.y, 1 - 2 * (sqz + sqx));
            }

            return {
                pitch: normalizeAngle(radToDeg(x)),
                yaw: normalizeAngle(radToDeg(y)),
                roll: normalizeAngle(radToDeg(z))
            };
        }

        // Euler to Quaternion conversion (Unity ZXY order)
        function eulerToQuaternion(pitchDeg, yawDeg, rollDeg) {
            // Unity ZXY order: X=pitch, Y=yaw, Z=roll
            // Convert to radians and divide by 2
            const x = degToRad(pitchDeg) / 2;
            const y = degToRad(yawDeg) / 2;
            const z = degToRad(rollDeg) / 2;

            const cx = Math.cos(x);
            const sx = Math.sin(x);
            const cy = Math.cos(y);
            const sy = Math.sin(y);
            const cz = Math.cos(z);
            const sz = Math.sin(z);

            // Unity ZXY order formula
            return {
                x: cy * sx * cz + sy * cx * sz,
                y: sy * cx * cz - cy * sx * sz,
                z: cy * cx * sz - sy * sx * cz,
                w: cy * cx * cz + sy * sx * sz
            };
        }

        // Rad to Deg
        function radToDeg(rad) {
            return rad * 180.0 / Math.PI;
        }

        // Deg to Rad
        function degToRad(deg) {
            return deg * Math.PI / 180.0;
        }

        // Create text sprite for directional labels
        function createTextSprite(text) {
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            canvas.width = 512;
            canvas.height = 256;

            // Set font
            context.font = 'Bold 120px Arial';
            context.fillStyle = 'rgba(0, 212, 255, 0.3)'; // 30% opacity cyan
            context.textAlign = 'center';
            context.textBaseline = 'middle';

            // Draw text
            context.fillText(text, canvas.width / 2, canvas.height / 2);

            // Create texture from canvas
            const texture = new THREE.Texture(canvas);
            texture.needsUpdate = true;

            // Create sprite material
            const spriteMaterial = new THREE.SpriteMaterial({
                map: texture,
                transparent: true,
                opacity: 1.0,
                depthTest: false
            });

            // Create sprite
            const sprite = new THREE.Sprite(spriteMaterial);
            sprite.scale.set(5000, 2500, 1); // Width, height

            return sprite;
        }

        // Add directional labels
        window.directionalLabels = null;

        function addDirectionalLabels() {
            window.directionalLabels = {
                north: createTextSprite('NORTH'),
                south: createTextSprite('SOUTH'),
                east: createTextSprite('EAST'),
                west: createTextSprite('WEST')
            };

            scene.add(window.directionalLabels.north);
            scene.add(window.directionalLabels.south);
            scene.add(window.directionalLabels.east);
            scene.add(window.directionalLabels.west);

            updateDirectionalLabels();
        }

        function updateDirectionalLabels() {
            if (!window.directionalLabels || !camera) return;

            const target = controls ? controls.target : new THREE.Vector3(0, 0, 0);
            const camDist = camera.position.distanceTo(target);

            // Dynamic distance around the camera target (scales with zoom)
            const labelRadius = Math.max(800, Math.min(25000, camDist * 0.8));
            const labelScale = labelRadius * 0.4;
            const labelHeight = Math.max(10, target.y + labelRadius * 0.05);

            // Update positions relative to camera focus/target
            // NORTH (positive Z), SOUTH (negative Z), WEST (positive X), EAST (negative X)
            window.directionalLabels.north.position.set(target.x, labelHeight, target.z + labelRadius);
            window.directionalLabels.south.position.set(target.x, labelHeight, target.z - labelRadius);
            window.directionalLabels.west.position.set(target.x + labelRadius, labelHeight, target.z);
            window.directionalLabels.east.position.set(target.x - labelRadius, labelHeight, target.z);

            // Dynamic scaling to maintain clear visibility at any distance
            const scaleX = labelScale;
            const scaleY = labelScale * 0.5;
            window.directionalLabels.north.scale.set(scaleX, scaleY, 1);
            window.directionalLabels.south.scale.set(scaleX, scaleY, 1);
            window.directionalLabels.west.scale.set(scaleX, scaleY, 1);
            window.directionalLabels.east.scale.set(scaleX, scaleY, 1);
        }

        // Initialize Three.js scene
        function initThreeJS() {
            // Fetch modular object definitions from server
            fetchObjectTypes();

            const container = document.getElementById('canvas-container');

            // Scene
            scene = new THREE.Scene();
            scene.background = new THREE.Color(0x0a0a0a);
            // Extended fog end distance from 50,000m to 150,000m so grid edges don't fade to black
            scene.fog = new THREE.Fog(0x0a0a0a, 20000, 150000);

            // Camera
            camera = new THREE.PerspectiveCamera(
                60,
                container.clientWidth / container.clientHeight,
                1,
                250000
            );
            camera.position.set(1000, 500, 1000);
            camera.lookAt(0, 0, 0);

            // Renderer
            renderer = new THREE.WebGLRenderer({ antialias: true });
            renderer.setSize(container.clientWidth, container.clientHeight);
            renderer.setPixelRatio(window.devicePixelRatio);
            container.appendChild(renderer.domElement);

            // Controls
            controls = new OrbitControls(camera, renderer.domElement);
            controls.enableDamping = true;
            controls.dampingFactor = 0.05;
            controls.minDistance = 10;
            controls.maxDistance = 150000;

            // Track orbit control activity to differentiate view rotation from clicks
            let isOrbiting = false;
            controls.addEventListener('start', () => {
                isOrbiting = true;
                window.isUserInteractingWithCamera = true;
                stopCameraDrift();
            });
            controls.addEventListener('change', () => {
                // Viewport dragging is determined by mouse movement (>4px) in handleCanvasMove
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
                isOrbiting = false;
            });

            // Lighting
            const ambientLight = new THREE.AmbientLight(0x404040, 1.5);
            scene.add(ambientLight);

            const directionalLight = new THREE.DirectionalLight(0xffffff, 1.0);
            directionalLight.position.set(5000, 10000, 5000);
            scene.add(directionalLight);

            const directionalLight2 = new THREE.DirectionalLight(0x6a8caf, 0.5);
            directionalLight2.position.set(-5000, 5000, -5000);
            scene.add(directionalLight2);

            // Grid (100km x 100km, divided into 1km squares)
            gridHelper = new THREE.GridHelper(100000, 100, 0x00d4ff, 0x0f3460);
            gridHelper.position.y = 0;
            scene.add(gridHelper);

            // Axes helper
            axesHelper = new THREE.AxesHelper(5000);
            scene.add(axesHelper);

            // World boundary box
            const boundaryGeometry = new THREE.BoxGeometry(100000, 20000, 100000);
            const boundaryEdges = new THREE.EdgesGeometry(boundaryGeometry);
            const boundaryLine = new THREE.LineSegments(
                boundaryEdges,
                new THREE.LineBasicMaterial({ color: 0x00d4ff, transparent: true, opacity: 0.2 })
            );
            boundaryLine.position.y = 10000;
            scene.add(boundaryLine);

            // Add directional labels
            addDirectionalLabels();

            // Setup Pivot Object and TransformControls for live rotation tool
            pivotObject = new THREE.Object3D();
            scene.add(pivotObject);

            const TransformControlsClass = TransformControls;
            if (TransformControlsClass) {
                rotationControls = new TransformControlsClass(camera, renderer.domElement);
                rotationControls.setMode('rotate');
                rotationControls.setSpace('local');
                rotationControls.setSize(1.2);
                scene.add(rotationControls);

                rotationControls.addEventListener('dragging-changed', function (event) {
                    controls.enabled = !event.value;
                });

                let pivotStartPos = new THREE.Vector3();
                let pivotStartQuat = new THREE.Quaternion();
                let objectSnapshots = [];

                rotationControls.addEventListener('mouseDown', function () {
                    window.wasJustDraggingGizmo = false;
                    if (!window.rotateMode || !window.selectedObjects || window.selectedObjects.length === 0) return;
                    pivotStartPos.copy(pivotObject.position);
                    pivotStartQuat.copy(pivotObject.quaternion);

                    objectSnapshots = window.selectedObjects.map(obj => {
                        const mesh = objectMeshes.get(obj.UniqueName);
                        return {
                            obj: obj,
                            mesh: mesh,
                            startMeshPos: mesh ? mesh.position.clone() : new THREE.Vector3(),
                            startRelPos: mesh ? mesh.position.clone().sub(pivotStartPos) : new THREE.Vector3(),
                            startQuatThree: mesh ? mesh.quaternion.clone() : new THREE.Quaternion()
                        };
                    });
                });

                rotationControls.addEventListener('objectChange', function () {
                    if (!window.rotateMode || !objectSnapshots || objectSnapshots.length === 0) return;
                    const Q_delta = pivotObject.quaternion.clone().multiply(pivotStartQuat.clone().invert());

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

                    if (window.selectedObjects.length === 1) {
                        updatePropertiesFormLive(window.selectedObjects[0]);
                    }
                });

                rotationControls.addEventListener('mouseUp', function () {
                    objectSnapshots = [];
                    window.wasJustDraggingGizmo = true;
                    setTimeout(() => {
                        window.wasJustDraggingGizmo = false;
                    }, 200);
                    updateGizmos();
                    if (typeof window.takeSnapshot === 'function') {
                        window.takeSnapshot('[3D] Rotated ' + (window.selectedObjects.length === 1 ? window.selectedObjects[0].UniqueName : window.selectedObjects.length + ' objects'));
                    }
                    markDirty();
                    if (window.selectedObjects.length === 1) {
                        showProperties(window.selectedObjects[0]);
                    } else if (window.selectedObjects.length > 1) {
                        showMultiProperties(window.selectedObjects);
                    }
                });

                // Setup TransformControls for translation/move tool
                translationControls = new TransformControlsClass(camera, renderer.domElement);
                translationControls.setMode('translate');
                translationControls.setSpace('local');
                translationControls.setSize(1.2);
                scene.add(translationControls);

                translationControls.addEventListener('dragging-changed', function (event) {
                    controls.enabled = !event.value;
                });

                let movePivotStartPos = new THREE.Vector3();
                let moveSnapshots = [];

                translationControls.addEventListener('mouseDown', function () {
                    window.wasJustDraggingGizmo = false;
                    if (!window.moveMode || !window.selectedObjects || window.selectedObjects.length === 0) return;
                    movePivotStartPos.copy(pivotObject.position);

                    moveSnapshots = window.selectedObjects.map(obj => {
                        const mesh = objectMeshes.get(obj.UniqueName);
                        return {
                            obj: obj,
                            mesh: mesh,
                            startMeshPos: mesh ? mesh.position.clone() : new THREE.Vector3()
                        };
                    });
                });

                translationControls.addEventListener('objectChange', function () {
                    if (!window.moveMode || !moveSnapshots || moveSnapshots.length === 0) return;

                    const deltaPos = pivotObject.position.clone().sub(movePivotStartPos);

                    moveSnapshots.forEach(snap => {
                        if (!snap.mesh || !snap.obj) return;

                        const newMeshPos = snap.startMeshPos.clone().add(deltaPos);
                        snap.mesh.position.copy(newMeshPos);

                        snap.obj.globalPosition.x = -newMeshPos.x;
                        snap.obj.globalPosition.y = newMeshPos.y;
                        snap.obj.globalPosition.z = newMeshPos.z;
                    });

                    if (window.selectedObjects.length === 1) {
                        updatePropertiesFormLive(window.selectedObjects[0]);
                    }
                });

                translationControls.addEventListener('mouseUp', function () {
                    moveSnapshots = [];
                    window.wasJustDraggingGizmo = true;
                    setTimeout(() => {
                        window.wasJustDraggingGizmo = false;
                    }, 200);
                    updateGizmos();
                    if (typeof window.takeSnapshot === 'function') {
                        window.takeSnapshot('[3D] Moved ' + (window.selectedObjects.length === 1 ? window.selectedObjects[0].UniqueName : window.selectedObjects.length + ' objects'));
                    }
                    markDirty();
                    if (window.selectedObjects.length === 1) {
                        showProperties(window.selectedObjects[0]);
                    } else if (window.selectedObjects.length > 1) {
                        showMultiProperties(window.selectedObjects);
                    }
                });
            }

            // Handle window resize & container visibility changes
            window.addEventListener('resize', onWindowResize);
            if (window.ResizeObserver && container) {
                const ro = new ResizeObserver(() => onWindowResize());
                ro.observe(container);
            }

            function stopCameraDrift() {
                if (controls) {
                    controls.enableDamping = false;
                    controls.update();
                    controls.enableDamping = true;
                }
            }
            window.stopCameraDrift = stopCameraDrift;

            // Handle viewport drag detection (prevent unselecting/clicking when orbiting view)
            const handleCanvasDown = (e) => {
                window.canvasMouseDownPos = { x: e.clientX, y: e.clientY };
                window.isDraggingViewport = false;
                window.wasDraggingViewport = false;
                stopCameraDrift();
            };

            const handleCanvasMove = (e) => {
                if (window.canvasMouseDownPos) {
                    const dx = e.clientX - window.canvasMouseDownPos.x;
                    const dy = e.clientY - window.canvasMouseDownPos.y;
                    if (Math.sqrt(dx * dx + dy * dy) > 4) {
                        window.isDraggingViewport = true;
                    }
                }
            };

            renderer.domElement.addEventListener('mousedown', handleCanvasDown);
            renderer.domElement.addEventListener('pointerdown', handleCanvasDown);
            renderer.domElement.addEventListener('mousemove', handleCanvasMove);
            renderer.domElement.addEventListener('pointermove', handleCanvasMove);

            // Handle click on 3D objects
            renderer.domElement.addEventListener('click', onCanvasClickExtenderAware);

            // Handle hover for cursor change
            renderer.domElement.addEventListener('mousemove', onCanvasMouseMove);

            // Initialize Extender Tool
            initializeExtenderTool();

            // Initialize Platform Generator Tool
            if (typeof initPlatformGenerator === 'function') {
                initPlatformGenerator();
            }

            // Initialize Export Hint Popup
            initExportHintPopup();

            // Start animation loop
            animate();
        }

        function onCanvasMouseMove(event) {
            // Track drag distance to differentiate viewport panning/orbiting from clicking
            if (window.canvasMouseDownPos) {
                const dx = event.clientX - window.canvasMouseDownPos.x;
                const dy = event.clientY - window.canvasMouseDownPos.y;
                if (Math.sqrt(dx * dx + dy * dy) > 4) {
                    window.isDraggingViewport = true;
                }
            }

            // Calculate mouse position
            const container = document.getElementById('canvas-container');
            const rect = container.getBoundingClientRect();

            mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

            // Update raycaster
            raycaster.setFromCamera(mouse, camera);

            // Handle placement mode ghost movement
            if (window.placementMode && window.ghostGroup && window.placementPlane) {
                const intersectPoint = new THREE.Vector3();
                raycaster.ray.intersectPlane(window.placementPlane, intersectPoint);
                if (intersectPoint) {
                    window.ghostGroup.position.copy(intersectPoint);
                }
                return;
            }

            const selectableMeshes = Array.from(objectMeshes.values());
            const intersects = raycaster.intersectObjects(selectableMeshes, true);

            // Change cursor if hovering over an object
            if (intersects.length > 0) {
                renderer.domElement.style.cursor = 'pointer';
            } else {
                renderer.domElement.style.cursor = 'default';
            }
        }

        function onCanvasClick(event) {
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
            // Calculate mouse position in normalized device coordinates (-1 to +1)
            const container = document.getElementById('canvas-container');
            const rect = container.getBoundingClientRect();

            mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

            // Update raycaster with camera and mouse position
            raycaster.setFromCamera(mouse, camera);

            // Get all object meshes (exclude grid, axes, etc.)
            const selectableMeshes = Array.from(objectMeshes.values());

            // Check for intersections
            const intersects = raycaster.intersectObjects(selectableMeshes, true);

            if (intersects.length > 0) {
                // Get the first intersected object (closest to camera)
                let clickedMesh = intersects[0].object;

                // If we clicked on wireframe/edges, get the parent mesh
                while (clickedMesh.parent && !clickedMesh.userData.objectData) {
                    clickedMesh = clickedMesh.parent;
                }

                // Select the object if it has data
                if (clickedMesh.userData.objectData) {
                    selectObject(clickedMesh.userData.objectData);
                }
            }
        }

        window.handlePlacementClick = function() {
            if (window.placementMode && window.selectedLibraryItem && window.ghostGroup && window.placementPlane) {
                const intersectPoint = new THREE.Vector3();
                const hit = raycaster.ray.intersectPlane(window.placementPlane, intersectPoint);
                if (hit) {
                    window.placeLibraryItem(window.selectedLibraryItem, intersectPoint);
                    return true;
                }
            }
            return false;
        };

        function onWindowResize() {
            const container = document.getElementById('canvas-container');
            if (!container || !camera || !renderer) return;
            const width = container.clientWidth || window.innerWidth;
            const height = container.clientHeight || window.innerHeight;
            if (width === 0 || height === 0) return;
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
            renderer.setSize(width, height);
        }
        window.onWindowResize = onWindowResize;

        let prevCameraPosition = null;
        let prevCameraQuaternion = null;
        let driftStartTime = null;
        let isDrifting = false;

        function animate() {
            requestAnimationFrame(animate);
            controls.update();

            if (camera && controls) {
                if (!prevCameraPosition) {
                    prevCameraPosition = camera.position.clone();
                    prevCameraQuaternion = camera.quaternion.clone();
                } else {
                    const isControlledByMouse = window.isUserInteractingWithCamera || (controls.state !== undefined && controls.state !== -1);

                    if (isControlledByMouse) {
                        // Reset drift timing state when mouse controls the camera
                        driftStartTime = null;
                        isDrifting = false;
                    } else {
                        const posSpeed = camera.position.distanceTo(prevCameraPosition);
                        const rotSpeedRad = camera.quaternion.angleTo(prevCameraQuaternion);
                        const rotSpeedDeg = radToDeg(rotSpeedRad);

                        const epsilon = 0.0001;
                        const isMoving = posSpeed > epsilon || rotSpeedRad > epsilon;

                        if (isMoving) {
                            if (!driftStartTime) {
                                driftStartTime = performance.now();
                                isDrifting = true;
                            }
                            const elapsedSec = (performance.now() - driftStartTime) / 1000;
                            console.log(`[Camera Drift] Elapsed: ${elapsedSec.toFixed(3)}s | Pos Speed: ${posSpeed.toFixed(4)} u/f | Rot Speed: ${rotSpeedDeg.toFixed(4)}°/f`);
                        } else if (isDrifting) {
                            // Camera reached complete stop after drifting
                            const totalElapsedSec = (performance.now() - driftStartTime) / 1000;
                            console.log(`[Camera Stopped] Complete stop reached. Total deceleration time: ${totalElapsedSec.toFixed(3)}s (${(totalElapsedSec * 1000).toFixed(0)}ms)`);
                            isDrifting = false;
                            driftStartTime = null;
                        }
                    }

                    prevCameraPosition.copy(camera.position);
                    prevCameraQuaternion.copy(camera.quaternion);
                }
            }

            updateDirectionalLabels();
            renderer.render(scene, camera);
        }

        // Helper function to build buffer geometry for various shape primitives
        function createPartGeometry(partDef, defaultDims) {
            const defaults = defaultDims || { x: 10, y: 10, z: 10 };
            
            // Extract dimensions (size array [sx, sy, sz] or explicit x, y, z)
            let sx, sy, sz;
            if (Array.isArray(partDef.size)) {
                sx = partDef.size[0];
                sy = partDef.size[1];
                sz = partDef.size[2];
            } else {
                sx = partDef.x !== undefined ? partDef.x : defaults.x;
                sy = partDef.y !== undefined ? partDef.y : defaults.y;
                sz = partDef.z !== undefined ? partDef.z : defaults.z;
            }

            const shape = partDef.shape || 'box';
            let geometry;

            if (shape === 'box') {
                geometry = new THREE.BoxGeometry(sx, sy, sz);
            } else if (shape === 'cylinder') {
                const radiusTop = partDef.radiusTop !== undefined ? partDef.radiusTop : (partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2);
                const radiusBottom = partDef.radiusBottom !== undefined ? partDef.radiusBottom : (partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2);
                geometry = new THREE.CylinderGeometry(radiusTop, radiusBottom, sy, partDef.segments || 32);
            } else if (shape === 'cone') {
                const radius = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2;
                geometry = new THREE.CylinderGeometry(0, radius, sy, partDef.segments || 32);
            } else if (shape === 'sphere') {
                const radius = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sy, sz) / 2;
                geometry = new THREE.SphereGeometry(radius, 16, 16);
            } else if (shape === 'torus') {
                const radius = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2;
                const tubeRadius = partDef.tubeRadius || partDef.thickness || radius * 0.2;
                geometry = new THREE.TorusGeometry(radius, tubeRadius, 16, 32);
            } else if (shape === 'tube') {
                const outerR = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2;
                const thickness = partDef.thickness !== undefined ? partDef.thickness : (partDef.innerRadius !== undefined ? outerR - partDef.innerRadius : outerR * 0.2);
                const innerR = Math.max(0.1, outerR - thickness);
                
                const shape2D = new THREE.Shape();
                shape2D.absarc(0, 0, outerR, 0, Math.PI * 2, false);
                const holePath = new THREE.Path();
                holePath.absarc(0, 0, innerR, 0, Math.PI * 2, true);
                shape2D.holes.push(holePath);

                const extrudeSettings = { steps: 1, depth: sy, bevelEnabled: false };
                geometry = new THREE.ExtrudeGeometry(shape2D, extrudeSettings);
                geometry.rotateX(-Math.PI / 2);
                geometry.center();
            } else if (shape === 'wedge' || shape === 'ramp') {
                const shape2D = new THREE.Shape();
                shape2D.moveTo(-sx / 2, -sy / 2);
                shape2D.lineTo(sx / 2, -sy / 2);
                shape2D.lineTo(-sx / 2, sy / 2);
                shape2D.closePath();

                const extrudeSettings = { steps: 1, depth: sz, bevelEnabled: false };
                geometry = new THREE.ExtrudeGeometry(shape2D, extrudeSettings);
                geometry.center();
            } else if (shape === 'prism' || (shape === 'extrude' && partDef.sides)) {
                const sides = partDef.sides || 3;
                const radius = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2;
                const shape2D = new THREE.Shape();
                for (let i = 0; i < sides; i++) {
                    const angle = (i / sides) * Math.PI * 2 - Math.PI / 2;
                    const px = Math.cos(angle) * radius;
                    const py = Math.sin(angle) * radius;
                    if (i === 0) shape2D.moveTo(px, py);
                    else shape2D.lineTo(px, py);
                }
                shape2D.closePath();

                const extrudeSettings = { steps: 1, depth: sy, bevelEnabled: false };
                geometry = new THREE.ExtrudeGeometry(shape2D, extrudeSettings);
                geometry.rotateX(-Math.PI / 2);
                geometry.center();
            } else if (shape === 'extrude' && Array.isArray(partDef.profile) && partDef.profile.length > 0) {
                const shape2D = new THREE.Shape();
                partDef.profile.forEach((pt, idx) => {
                    const px = pt[0] * sx;
                    const py = pt[1] * sy;
                    if (idx === 0) shape2D.moveTo(px, py);
                    else shape2D.lineTo(px, py);
                });
                shape2D.closePath();

                const extrudeSettings = { steps: 1, depth: sz, bevelEnabled: false };
                geometry = new THREE.ExtrudeGeometry(shape2D, extrudeSettings);
                geometry.center();
            } else {
                // Default box
                geometry = new THREE.BoxGeometry(sx, sy, sz);
            }

            return geometry;
        }

        // Create mesh or group for object
        function createObjectMesh(obj) {
            const typeDef = getObjectTypeDefinition(obj.type);
            let rootMeshOrGroup;

            if (typeDef.shape === 'compound' && Array.isArray(typeDef.parts) && typeDef.parts.length > 0) {
                const group = new THREE.Group();
                const parentColor = new THREE.Color(typeDef.color !== undefined ? typeDef.color : 0x808080);

                typeDef.parts.forEach(part => {
                    const partGeo = createPartGeometry(part, typeDef);
                    const partColor = new THREE.Color(part.color !== undefined ? part.color : parentColor);
                    const partMat = new THREE.MeshPhongMaterial({
                        color: partColor,
                        transparent: true,
                        opacity: part.opacity !== undefined ? part.opacity : 0.85,
                        emissive: partColor,
                        emissiveIntensity: 0.2
                    });
                    const partMesh = new THREE.Mesh(partGeo, partMat);

                    if (Array.isArray(part.offset)) {
                        partMesh.position.set(part.offset[0], part.offset[1], part.offset[2]);
                    }
                    if (Array.isArray(part.rotation)) {
                        partMesh.rotation.set(
                            THREE.MathUtils.degToRad(part.rotation[0] || 0),
                            THREE.MathUtils.degToRad(part.rotation[1] || 0),
                            THREE.MathUtils.degToRad(part.rotation[2] || 0)
                        );
                    }

                    const partEdges = new THREE.EdgesGeometry(partGeo);
                    const partLineMat = new THREE.LineBasicMaterial({ color: 0x00d4ff, linewidth: 1.5 });
                    const partWireframe = new THREE.LineSegments(partEdges, partLineMat);
                    partMesh.add(partWireframe);

                    group.add(partMesh);
                });

                // Add bounding box wireframe representing top-level authored AABB
                const bboxGeo = new THREE.BoxGeometry(typeDef.x, typeDef.y, typeDef.z);
                const bboxEdges = new THREE.EdgesGeometry(bboxGeo);
                const bboxLineMat = new THREE.LineBasicMaterial({ color: 0xffaa00, linewidth: 1, transparent: true, opacity: 0.3 });
                const bboxWireframe = new THREE.LineSegments(bboxEdges, bboxLineMat);
                group.add(bboxWireframe);

                rootMeshOrGroup = group;
            } else {
                const geometry = createPartGeometry(typeDef, typeDef);
                const objColor = new THREE.Color(typeDef.color !== undefined ? typeDef.color : 0xff00ff);

                const material = new THREE.MeshPhongMaterial({
                    color: objColor,
                    transparent: true,
                    opacity: 0.8,
                    emissive: objColor,
                    emissiveIntensity: 0.2
                });

                const mesh = new THREE.Mesh(geometry, material);
                const edges = new THREE.EdgesGeometry(geometry);
                const lineMaterial = new THREE.LineBasicMaterial({
                    color: 0x00d4ff,
                    linewidth: 2
                });
                const wireframe = new THREE.LineSegments(edges, lineMaterial);
                mesh.add(wireframe);

                rootMeshOrGroup = mesh;
            }

            // Position (negate X: positive X = East, negative X = West)
            rootMeshOrGroup.position.set(
                -obj.globalPosition.x,
                obj.globalPosition.y,
                obj.globalPosition.z
            );

            // Rotation: Apply quaternion to mesh
            const quat = new THREE.Quaternion(
                obj.rotation.x,
                -obj.rotation.y,  // Negate Y
                -obj.rotation.z,  // Negate Z
                obj.rotation.w
            );
            rootMeshOrGroup.quaternion.copy(quat);

            // Store reference to object data
            rootMeshOrGroup.userData.objectData = obj;

            return rootMeshOrGroup;
        }

        // Fetch and populate missions list
        async function fetchMissions() {
            try {
                const response = await fetch('/api/missions/list');
                const data = await response.json();

                if (data.basePath) {
                    const currentPathEl = document.getElementById('current-path');
                    if (currentPathEl) currentPathEl.textContent = data.basePath;

                    const missionPathInput = document.getElementById('mission-path');
                    if (missionPathInput) missionPathInput.value = data.basePath;
                }

                const dropdowns = [
                    document.getElementById('mission-dropdown'),
                    document.getElementById('settings-mission-dropdown')
                ];

                dropdowns.forEach(dropdown => {
                    if (!dropdown) return;

                    // Keep the first placeholder option
                    const firstOption = dropdown.options[0];
                    dropdown.innerHTML = '';
                    dropdown.appendChild(firstOption);

                    if (data.missions && Array.isArray(data.missions)) {
                        data.missions.forEach(mission => {
                            const option = document.createElement('option');
                            option.value = mission.path;
                            option.textContent = mission.name;
                            dropdown.appendChild(option);
                        });
                    }
                });
            } catch (error) {
                console.error('Error fetching missions:', error);
            }
        }

        // Handle mission change from header
        async function loadSelectedMission(path) {
            if (!path) return;

            if (typeof window.changeMission === 'function') {
                await window.changeMission(path);
            } else {
                try {
                    const response = await fetch('/api/mission/path', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ path })
                    });

                    if (response.ok) {
                        window.location.reload();
                    } else {
                        const err = await response.json();
                        alert(`Failed to change mission: ${err.error}`);
                    }
                } catch (error) {
                    console.error('Error changing mission:', error);
                    alert('Connection error while changing mission.');
                }
            }
        }

        // Settings modal function
        window.loadSelectedMissionFromSettings = function () {
            const dropdown = document.getElementById('settings-mission-dropdown');
            if (dropdown && dropdown.value) {
                loadSelectedMission(dropdown.value);
            } else {
                alert('Please select a mission first.');
            }
        };

        // Unsaved changes state tracking
        window.hasUnsavedChanges = false;
        window.cleanMissionName = '';

        function updateMissionTitleUI() {
            const el = document.getElementById('current-mission-name');
            if (!el) return;
            const name = window.cleanMissionName || 'Mission';
            if (window.hasUnsavedChanges) {
                el.textContent = name + ' (Unsaved)';
            } else {
                el.textContent = name;
            }
        }
        window.updateMissionTitleUI = updateMissionTitleUI;

        function markDirty() {
            if (!window.hasUnsavedChanges) {
                window.hasUnsavedChanges = true;
                updateMissionTitleUI();
            }
            if (typeof window.updateSaveButtonState === 'function') {
                window.updateSaveButtonState();
            }
            showExportHintIfNeeded();
        }
        window.markDirty = markDirty;

        function clearDirty() {
            window.hasUnsavedChanges = false;
            updateMissionTitleUI();
            if (typeof window.updateSaveButtonState === 'function') {
                window.updateSaveButtonState();
            }
            hideExportHint();
        }
        window.clearDirty = clearDirty;

        function showExportHintIfNeeded() {
            if (localStorage.getItem('scenery_disable_all_popups') === 'true' || 
                localStorage.getItem('scenery_disable_export_hint') === 'true') {
                return;
            }
            const popup = document.getElementById('export-hint-popup');
            if (popup && window.hasUnsavedChanges) {
                popup.style.display = 'block';
            }
        }
        window.showExportHintIfNeeded = showExportHintIfNeeded;

        function hideExportHint() {
            const popup = document.getElementById('export-hint-popup');
            if (popup) {
                popup.style.display = 'none';
            }
        }
        window.hideExportHint = hideExportHint;

        function initExportHintPopup() {
            const disableAllBtn = document.getElementById('btn-export-hint-disable-all');
            const iknowBtn = document.getElementById('btn-export-hint-iknow');
            const okBtn = document.getElementById('btn-export-hint-ok');

            if (disableAllBtn) {
                disableAllBtn.onclick = () => {
                    localStorage.setItem('scenery_disable_all_popups', 'true');
                    hideExportHint();
                };
            }
            if (iknowBtn) {
                iknowBtn.onclick = () => {
                    localStorage.setItem('scenery_disable_export_hint', 'true');
                    hideExportHint();
                };
            }
            if (okBtn) {
                okBtn.onclick = () => {
                    hideExportHint();
                };
            }
        }
        window.initExportHintPopup = initExportHintPopup;

        function getMissionFolderPaths(fullPath) {
            if (!fullPath) return { missionFolder: '-', baseMissionsFolder: '' };
            const sep = fullPath.includes('/') ? '/' : '\\';
            const lastSepIndex = Math.max(fullPath.lastIndexOf('\\'), fullPath.lastIndexOf('/'));
            if (lastSepIndex === -1) {
                return { missionFolder: fullPath, baseMissionsFolder: '' };
            }
            const missionFolder = fullPath.substring(0, lastSepIndex);
            const parentSepIndex = Math.max(missionFolder.lastIndexOf('\\'), missionFolder.lastIndexOf('/'));
            let baseMissionsFolder = '';
            if (parentSepIndex !== -1) {
                baseMissionsFolder = missionFolder.substring(0, parentSepIndex + 1);
            } else {
                baseMissionsFolder = missionFolder + sep;
            }
            return { missionFolder, baseMissionsFolder };
        }

        // Load mission data
        async function loadMissionData() {
            try {
                // Clear any existing 3D meshes and selections before loading new mission data
                if (typeof objectMeshes !== 'undefined' && objectMeshes && typeof scene !== 'undefined' && scene) {
                    Array.from(objectMeshes.values()).forEach(mesh => {
                        scene.remove(mesh);
                    });
                    objectMeshes.clear();
                }

                window.selectedObjects = [];
                window.selectedObject = null;
                if (typeof selectObject === 'function') {
                    selectObject(null);
                }

                if (window.currentMission) {
                    missionData = window.currentMission;
                } else {
                    const response = await fetch('/api/mission-file');
                    if (!response.ok) {
                        throw new Error(`HTTP error! status: ${response.status}`);
                    }
                    missionData = await response.json();
                    window.currentMission = missionData;
                }
                sceneryObjects = getAllMissionObjects(missionData);
                window.sceneryObjects = sceneryObjects;

                // Update header info
                const missionPath = missionData.path || 'Unknown';
                const missionName = missionPath.split(/[\\/]/).pop().replace('.json', '');
                window.cleanMissionName = missionName;
                clearDirty();

                const { baseMissionsFolder } = getMissionFolderPaths(missionPath);
                const currentPathEl = document.getElementById('current-path');
                if (currentPathEl && (!currentPathEl.textContent || currentPathEl.textContent === '-')) {
                    currentPathEl.textContent = baseMissionsFolder;
                }

                const missionPathInput = document.getElementById('mission-path');
                if (missionPathInput && !missionPathInput.value) {
                    missionPathInput.value = baseMissionsFolder;
                }

                console.log(`Loaded ${sceneryObjects.length} scenery objects`);

                // Update UI
                const totalCountEl = document.getElementById('total-count');
                if (totalCountEl) totalCountEl.textContent = `Total: ${sceneryObjects.length}`;
                const filteredCountEl = document.getElementById('filtered-count');
                if (filteredCountEl) filteredCountEl.textContent = `Shown: ${sceneryObjects.length}`;
                const objectsLoadedEl = document.getElementById('objects-loaded');
                if (objectsLoadedEl) objectsLoadedEl.textContent = sceneryObjects.length;

                // Populate object list
                populateObjectList(sceneryObjects);

                // Create 3D objects
                sceneryObjects.forEach(obj => {
                    const mesh = createObjectMesh(obj);
                    if (mesh) {
                        scene.add(mesh);
                        objectMeshes.set(obj.UniqueName, mesh);
                    }
                });

                // Reset properties panel UI & gizmos
                const noSel = document.getElementById('no-selection');
                const propForm = document.getElementById('properties-form');
                if (noSel) noSel.style.display = 'block';
                if (propForm) propForm.style.display = 'none';

                if (typeof updateGizmos === 'function') {
                    updateGizmos();
                }

                // Hide loading
                const loadingEl = document.getElementById('loading');
                if (loadingEl) loadingEl.style.display = 'none';

                // Check for focus/select parameter in URL
                const urlParams = new URLSearchParams(window.location.search);
                const focusName = urlParams.get('select') || urlParams.get('focus');
                if (focusName) {
                    console.log(`[Deep Link] Focusing on object: ${focusName}`);
                    const obj = sceneryObjects.find(o => o.UniqueName === focusName);
                    if (obj) {
                        // Wait a bit for the scene to settle before jumping
                        setTimeout(() => jumpToObject(obj), 100);
                    } else {
                        console.warn(`[Deep Link] Object not found: ${focusName}`);
                    }
                }

            } catch (error) {
                console.error('Error loading mission data:', error);
                const loadingEl = document.getElementById('loading');
                if (loadingEl) loadingEl.style.display = 'flex';
                const loadingTextEl = document.querySelector('.loading-text');
                if (loadingTextEl) {
                    loadingTextEl.textContent = 'Error loading mission file. Use the dropdown to select a valid mission.';
                    loadingTextEl.style.color = '#ff3232';
                }

                const missionNameEl = document.getElementById('current-mission-name');
                if (missionNameEl) {
                    missionNameEl.textContent = 'Error';
                    missionNameEl.style.color = '#ff3232';
                }
            }
        }

        function updatePropertiesFormLive(obj) {
            const posX = document.getElementById('prop-pos-x');
            const posY = document.getElementById('prop-pos-y');
            const posZ = document.getElementById('prop-pos-z');
            if (posX) posX.value = obj.globalPosition.x.toFixed(1);
            if (posY) posY.value = obj.globalPosition.y.toFixed(1);
            if (posZ) posZ.value = obj.globalPosition.z.toFixed(1);

            const pitchEl = document.getElementById('prop-rot-pitch');
            const yawEl = document.getElementById('prop-rot-yaw');
            const rollEl = document.getElementById('prop-rot-roll');
            if (pitchEl && yawEl && rollEl) {
                const euler = quaternionToEuler(obj.rotation);
                function norm(deg) {
                    while (deg < 0) deg += 360;
                    while (deg >= 360) deg -= 360;
                    return deg;
                }
                pitchEl.value = norm(euler.pitch).toFixed(2);
                yawEl.value = norm(euler.yaw).toFixed(2);
                rollEl.value = norm(euler.roll).toFixed(2);
            }
        }

        // Populate object list
        function populateObjectList(objects) {
            const listContainer = document.getElementById('object-list');
            if (!listContainer) return;
            listContainer.innerHTML = '';

            const safeObjects = Array.isArray(objects) ? objects : (Array.isArray(window.sceneryObjects) ? window.sceneryObjects : []);
            const selectedNames = new Set((window.selectedObjects || []).map(o => o.UniqueName));

            safeObjects.forEach(obj => {
                const item = document.createElement('div');
                item.className = 'object-item' + (selectedNames.has(obj.UniqueName) ? ' selected' : '');
                item.dataset.uniqueName = obj.UniqueName;

                item.innerHTML = `
                    <div class="object-item-name">${obj.UniqueName}</div>
                    <div class="object-item-type">Type: ${obj.type}</div>
                    <div class="object-item-coords">
                        (${obj.globalPosition.x.toFixed(1)}, 
                         ${obj.globalPosition.y.toFixed(1)}, 
                         ${obj.globalPosition.z.toFixed(1)})
                    </div>
                    <button class="jump-btn" data-uniquename="${obj.UniqueName}">Jump</button>
                `;

                item.addEventListener('click', (e) => {
                    if (!e.target.classList.contains('jump-btn')) {
                        selectObject(obj, e.shiftKey);
                    }
                });

                listContainer.appendChild(item);
            });

            // Add jump button handlers
            document.querySelectorAll('.jump-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const uniqueName = e.target.dataset.uniquename;
                    const obj = sceneryObjects.find(o => o.UniqueName === uniqueName);
                    if (obj) {
                        jumpToObject(obj, e.shiftKey);
                    }
                });
            });
        }

        // Select object (supports single selection and Shift-click multi-selection)
        function selectObject(obj, addMulti = false) {
            if (!Array.isArray(window.selectedObjects)) {
                window.selectedObjects = [];
            }

            if (!obj) {
                window.selectedObjects = [];
                window.selectedObject = null;
            } else if (Array.isArray(obj)) {
                window.selectedObjects = [...obj];
                window.selectedObject = obj[0] || null;
            } else if (addMulti) {
                const idx = window.selectedObjects.findIndex(o => o.UniqueName === obj.UniqueName);
                if (idx !== -1) {
                    if (window.selectedObjects.length > 1) {
                        window.selectedObjects.splice(idx, 1);
                    }
                } else {
                    window.selectedObjects.push(obj);
                }
                window.selectedObject = window.selectedObjects[0] || null;
            } else {
                window.selectedObjects = [obj];
                window.selectedObject = obj;
            }

            const selectedNames = new Set(window.selectedObjects.map(o => o.UniqueName));

            // Update UI list selection
            document.querySelectorAll('.object-item').forEach(item => {
                if (selectedNames.has(item.dataset.uniqueName)) {
                    item.classList.add('selected');
                } else {
                    item.classList.remove('selected');
                }
            });

            // Highlight in 3D
            objectMeshes.forEach((mesh, name) => {
                const isSelected = selectedNames.has(name);
                const intensity = isSelected ? 0.8 : 0.2;
                const opacity = isSelected ? 1.0 : 0.85;

                mesh.traverse(child => {
                    if (child.isMesh && child.material) {
                        child.material.emissiveIntensity = intensity;
                        child.material.opacity = opacity;
                    }
                });
            });

            // Show properties panel
            if (window.selectedObjects.length === 0) {
                const noSel = document.getElementById('no-selection');
                const propForm = document.getElementById('properties-form');
                if (noSel) noSel.style.display = 'block';
                if (propForm) propForm.style.display = 'none';
            } else if (window.selectedObjects.length === 1) {
                showProperties(window.selectedObjects[0]);
            } else {
                showMultiProperties(window.selectedObjects);
            }

            // Update gizmos
            updateGizmos();
        }
        window.selectObject = selectObject;

        window.selectObjectByName = function (uniqueName) {
            const safeObjects = Array.isArray(window.sceneryObjects) ? window.sceneryObjects : [];
            const obj = safeObjects.find(o => o.UniqueName === uniqueName);
            if (obj) {
                selectObject(obj, false);
                if (typeof jumpToObject === 'function') {
                    jumpToObject(obj, false);
                }
            }
        };

        function getShortestAngleDelta(targetDeg, currentDeg) {
            let delta = targetDeg - currentDeg;
            while (delta > 180) delta -= 360;
            while (delta < -180) delta += 360;
            return delta;
        }

        function showMultiProperties(objects) {
            const noSel = document.getElementById('no-selection');
            if (noSel) noSel.style.display = 'none';
            const form = document.getElementById('properties-form');
            if (!form) return;
            form.style.display = 'block';

            let sumX = 0, sumY = 0, sumZ = 0;
            objects.forEach(obj => {
                sumX += obj.globalPosition.x;
                sumY += obj.globalPosition.y;
                sumZ += obj.globalPosition.z;
            });
            const rawAvgX = sumX / objects.length;
            const rawAvgY = sumY / objects.length;
            const rawAvgZ = sumZ / objects.length;

            const avgX = rawAvgX.toFixed(1);
            const avgY = rawAvgY.toFixed(1);
            const avgZ = rawAvgZ.toFixed(1);

            form.innerHTML = `
                <div class="property-group">
                    <div class="flex justify-between items-center mb-2">
                        <h3 class="!mb-0">Multi-Selection</h3>
                        <span class="text-[12px] text-[#00d4ff] font-bold">${objects.length} Objects</span>
                    </div>
                    <div class="text-[11px] text-[var(--text-muted)] leading-tight">
                        Rotation & Extender tools will pivot around the average coordinate.
                    </div>
                </div>

                <div class="property-group">
                    <h3>Average Center Location</h3>
                    <div class="grid grid-cols-3 gap-2">
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">X</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-x" value="${avgX}" data-prev-avg="${rawAvgX}" onchange="handleMultiLocationChange()" onkeydown="if(event.key==='Enter'){handleMultiLocationChange();this.blur();}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Y</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-y" value="${avgY}" data-prev-avg="${rawAvgY}" onchange="handleMultiLocationChange()" onkeydown="if(event.key==='Enter'){handleMultiLocationChange();this.blur();}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Z</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-z" value="${avgZ}" data-prev-avg="${rawAvgZ}" onchange="handleMultiLocationChange()" onkeydown="if(event.key==='Enter'){handleMultiLocationChange();this.blur();}">
                        </div>
                    </div>
                    <button class="save-btn text-xs py-1.5 mt-2 w-full" style="background: #2196F3;" onclick="handleMultiLocationChange()">Update Location (Memory)</button>
                </div>

                <div class="property-group">
                    <h3>Group Rotation (Euler)</h3>
                    <div class="grid grid-cols-3 gap-2 mb-2">
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Roll</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-roll" value="0.0" data-prev-val="0" onchange="handleMultiRotationChange()" onkeydown="if(event.key==='Enter'){handleMultiRotationChange();this.blur();}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Pitch</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-pitch" value="0.0" data-prev-val="0" onchange="handleMultiRotationChange()" onkeydown="if(event.key==='Enter'){handleMultiRotationChange();this.blur();}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Yaw</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-yaw" value="0.0" data-prev-val="0" onchange="handleMultiRotationChange()" onkeydown="if(event.key==='Enter'){handleMultiRotationChange();this.blur();}">
                        </div>
                    </div>
                    <button class="save-btn text-xs py-1.5 w-full" style="background: #9b59b6;" onclick="handleMultiRotationChange()">Rotate Group (Memory)</button>
                </div>

                <div class="property-group">
                    <h3>Selected Objects</h3>
                    <div class="max-h-[100px] overflow-y-auto bg-[rgba(0,0,0,0.3)] border border-[#0f3460] rounded p-1 custom-scrollbar">
                        ${objects.map(o => `<div class="text-[10px] py-[2px] px-1 text-[#00d4ff] truncate" title="${o.UniqueName}">• ${o.UniqueName} <span class="text-[var(--text-muted)]">(${o.type})</span></div>`).join('')}
                    </div>
                </div>

                <div class="property-group">
                    <h3>Actions</h3>
                    <div class="grid grid-cols-2 gap-2 mb-2">
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #44aa44;" onclick="handleDuplicateSelectedObjects()">📋 Duplicate (${objects.length})</button>
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #ff4444;" onclick="handleDeleteSelectedObjects()">🗑️ Delete (${objects.length})</button>
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #9b59b6;" onclick="handleRenameGroupMulti()">🏷️ Rename Group</button>
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #8e44ad;" onclick="handleChangeGroupMulti()">📁 Change Group</button>
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #e67e22;" onclick="handleSaveAsPrefabMulti()">💾 Save as Prefab</button>
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #2196F3;" onclick="handleExtendWithPitchMulti()">📐 Extend Pitch (${objects.filter(o => o.type === 'Platform_flat').length})</button>
                    </div>
                    <button class="btn-secondary w-full text-xs py-1.5" onclick="window.selectObject(null, false)">Clear Selection</button>
                </div>
            `;
        }

        function handleMultiLocationChange() {
            if (!Array.isArray(window.selectedObjects) || window.selectedObjects.length === 0) return;

            const inputX = document.getElementById('prop-pos-x');
            const inputY = document.getElementById('prop-pos-y');
            const inputZ = document.getElementById('prop-pos-z');

            if (!inputX || !inputY || !inputZ) return;

            const newX = parseFloat(inputX.value);
            const newY = parseFloat(inputY.value);
            const newZ = parseFloat(inputZ.value);

            const prevX = parseFloat(inputX.dataset ? inputX.dataset.prevAvg : inputX.getAttribute('data-prev-avg'));
            const prevY = parseFloat(inputY.dataset ? inputY.dataset.prevAvg : inputY.getAttribute('data-prev-avg'));
            const prevZ = parseFloat(inputZ.dataset ? inputZ.dataset.prevAvg : inputZ.getAttribute('data-prev-avg'));

            if (isNaN(newX) || isNaN(newY) || isNaN(newZ) || isNaN(prevX) || isNaN(prevY) || isNaN(prevZ)) return;

            const deltaX = newX - prevX;
            const deltaY = newY - prevY;
            const deltaZ = newZ - prevZ;

            if (Math.abs(deltaX) < 0.0001 && Math.abs(deltaY) < 0.0001 && Math.abs(deltaZ) < 0.0001) return;

            window.selectedObjects.forEach(obj => {
                obj.globalPosition.x += deltaX;
                obj.globalPosition.y += deltaY;
                obj.globalPosition.z += deltaZ;

                const mesh = window.objectMeshes ? window.objectMeshes.get(obj.UniqueName) : null;
                if (mesh) {
                    mesh.position.set(
                        -obj.globalPosition.x,
                        obj.globalPosition.y,
                        obj.globalPosition.z
                    );
                }
            });

            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot(`[3D] Updated Location (${window.selectedObjects.length} objects)`);
            }

            if (typeof window.updateGizmos === 'function') {
                window.updateGizmos();
            }

            markDirty();

            if (typeof window.populateObjectList === 'function' && Array.isArray(window.sceneryObjects)) {
                window.populateObjectList(window.sceneryObjects);
            }

            const activeId = document.activeElement ? document.activeElement.id : null;

            if (typeof window.showMultiProperties === 'function') {
                window.showMultiProperties(window.selectedObjects);
            } else {
                showMultiProperties(window.selectedObjects);
            }

            if (activeId && ['prop-pos-x', 'prop-pos-y', 'prop-pos-z'].includes(activeId)) {
                const reFocused = document.getElementById(activeId);
                if (reFocused && typeof reFocused.focus === 'function') {
                    reFocused.focus();
                    if (typeof reFocused.select === 'function') {
                        reFocused.select();
                    }
                }
            }
        }
        window.handleMultiLocationChange = handleMultiLocationChange;

        function handleMultiRotationChange() {
            if (!Array.isArray(window.selectedObjects) || window.selectedObjects.length === 0) return;

            const inputRoll = document.getElementById('prop-rot-roll');
            const inputPitch = document.getElementById('prop-rot-pitch');
            const inputYaw = document.getElementById('prop-rot-yaw');

            if (!inputRoll || !inputPitch || !inputYaw) return;

            const newRoll = parseFloat(inputRoll.value);
            const newPitch = parseFloat(inputPitch.value);
            const newYaw = parseFloat(inputYaw.value);

            const prevRoll = parseFloat(inputRoll.dataset ? inputRoll.dataset.prevVal : (inputRoll.getAttribute('data-prev-val') || '0'));
            const prevPitch = parseFloat(inputPitch.dataset ? inputPitch.dataset.prevVal : (inputPitch.getAttribute('data-prev-val') || '0'));
            const prevYaw = parseFloat(inputYaw.dataset ? inputYaw.dataset.prevVal : (inputYaw.getAttribute('data-prev-val') || '0'));

            if (isNaN(newRoll) || isNaN(newPitch) || isNaN(newYaw)) return;

            const deltaRoll = getShortestAngleDelta(newRoll, prevRoll);
            const deltaPitch = getShortestAngleDelta(newPitch, prevPitch);
            const deltaYaw = getShortestAngleDelta(newYaw, prevYaw);

            if (Math.abs(deltaRoll) < 0.0001 && Math.abs(deltaPitch) < 0.0001 && Math.abs(deltaYaw) < 0.0001) return;

            // Group center in Unity coordinates
            let sumX = 0, sumY = 0, sumZ = 0;
            window.selectedObjects.forEach(obj => {
                sumX += obj.globalPosition.x;
                sumY += obj.globalPosition.y;
                sumZ += obj.globalPosition.z;
            });
            const rawAvgX = sumX / window.selectedObjects.length;
            const rawAvgY = sumY / window.selectedObjects.length;
            const rawAvgZ = sumZ / window.selectedObjects.length;

            const pivotCenter = new THREE.Vector3(-rawAvgX, rawAvgY, rawAvgZ);

            // Unity delta quaternion
            const deltaQuatUnity = eulerToQuaternion(deltaPitch, deltaYaw, deltaRoll);
            // Convert to Three.js space
            const Q_pivot = new THREE.Quaternion(
                deltaQuatUnity.x,
                -deltaQuatUnity.y,
                -deltaQuatUnity.z,
                deltaQuatUnity.w
            );

            window.selectedObjects.forEach(obj => {
                const mesh = window.objectMeshes ? window.objectMeshes.get(obj.UniqueName) : null;
                const currentMeshPos = mesh ? mesh.position.clone() : new THREE.Vector3(-obj.globalPosition.x, obj.globalPosition.y, obj.globalPosition.z);
                const currentThreeQuat = mesh ? mesh.quaternion.clone() : new THREE.Quaternion(obj.rotation.x, -obj.rotation.y, -obj.rotation.z, obj.rotation.w);

                // 1. Pivot relative position around group center
                const relPos = currentMeshPos.clone().sub(pivotCenter);
                const newRelPos = relPos.applyQuaternion(Q_pivot);
                const newMeshPos = pivotCenter.clone().add(newRelPos);

                // 2. Rotate orientation quaternion
                const newThreeQuat = Q_pivot.clone().multiply(currentThreeQuat);

                // 3. Update obj data
                obj.globalPosition.x = -newMeshPos.x;
                obj.globalPosition.y = newMeshPos.y;
                obj.globalPosition.z = newMeshPos.z;

                obj.rotation = {
                    x: newThreeQuat.x,
                    y: -newThreeQuat.y,
                    z: -newThreeQuat.z,
                    w: newThreeQuat.w
                };

                // 4. Update 3D mesh
                if (mesh) {
                    mesh.position.copy(newMeshPos);
                    mesh.quaternion.copy(newThreeQuat);
                }
            });

            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot(`[3D] Rotated ${window.selectedObjects.length} objects (Multi)`);
            }

            if (typeof window.updateGizmos === 'function') {
                window.updateGizmos();
            }

            markDirty();

            if (typeof window.populateObjectList === 'function' && Array.isArray(window.sceneryObjects)) {
                window.populateObjectList(window.sceneryObjects);
            }

            const activeId = document.activeElement ? document.activeElement.id : null;

            if (typeof window.showMultiProperties === 'function') {
                window.showMultiProperties(window.selectedObjects);
            } else {
                showMultiProperties(window.selectedObjects);
            }

            if (activeId && ['prop-rot-roll', 'prop-rot-pitch', 'prop-rot-yaw'].includes(activeId)) {
                const reFocused = document.getElementById(activeId);
                if (reFocused && typeof reFocused.focus === 'function') {
                    reFocused.focus();
                    if (typeof reFocused.select === 'function') {
                        reFocused.select();
                    }
                }
            }
        }
        window.handleMultiRotationChange = handleMultiRotationChange;

        function handleRenameGroupMulti() {
            console.log("[UI] Multi-Rename Group Clicked");
            if (!window.selectedObjects || window.selectedObjects.length === 0) {
                if (typeof window.showNotification === 'function') {
                    window.showNotification("Please select objects first", "error");
                }
                return;
            }

            if (typeof window.showRenameGroupMultiModal === 'function') {
                window.showRenameGroupMultiModal(
                    window.selectedObjects,
                    sceneryObjects,
                    function (newGroupName, count) {
                        console.log(`[UI] Multi-selection group renamed to ${newGroupName} for ${count} objects`);
                    }
                );
            }
        }
        window.handleRenameGroupMulti = handleRenameGroupMulti;

        function handleChangeGroupMulti() {
            console.log("[UI] Multi-Change Group Clicked");
            if (!window.selectedObjects || window.selectedObjects.length === 0) {
                if (typeof window.showNotification === 'function') {
                    window.showNotification("Please select objects first", "error");
                }
                return;
            }

            if (typeof window.showChangeGroupModal === 'function') {
                window.showChangeGroupModal(
                    window.selectedObjects,
                    sceneryObjects,
                    function (targetGroup, count) {
                        console.log(`[UI] Moved ${count} objects to group ${targetGroup}`);
                    }
                );
            }
        }
        window.handleChangeGroupMulti = handleChangeGroupMulti;

        function handleSaveAsPrefabMulti() {
            console.log("[UI] Save as Prefab Clicked");
            if (!window.selectedObjects || window.selectedObjects.length === 0) {
                if (typeof window.showNotification === 'function') {
                    window.showNotification("Please select objects first", "error");
                }
                return;
            }

            if (typeof window.showSavePrefabModal === 'function') {
                window.showSavePrefabModal(window.selectedObjects);
            }
        }
        window.handleSaveAsPrefabMulti = handleSaveAsPrefabMulti;

        function updateGizmos() {
            if (!Array.isArray(window.selectedObjects)) {
                window.selectedObjects = window.selectedObject ? [window.selectedObject] : [];
            }

            if (window.rotateMode) {
                if (typeof window.removeDirectionalArrows === 'function') {
                    window.removeDirectionalArrows(window.scene, window.directionArrows);
                }

                if (window.translationControls) {
                    window.translationControls.detach();
                    window.translationControls.visible = false;
                    window.translationControls.enabled = false;
                }

                if (window.selectedObjects.length > 0) {
                    let sumX = 0, sumY = 0, sumZ = 0;
                    window.selectedObjects.forEach(o => {
                        sumX += o.globalPosition.x;
                        sumY += o.globalPosition.y;
                        sumZ += o.globalPosition.z;
                    });
                    const avgX = sumX / window.selectedObjects.length;
                    const avgY = sumY / window.selectedObjects.length;
                    const avgZ = sumZ / window.selectedObjects.length;

                    if (window.pivotObject) {
                        window.pivotObject.position.set(-avgX, avgY, avgZ);
                        const primaryObj = window.selectedObjects[0];
                        const primaryMesh = objectMeshes.get(primaryObj ? primaryObj.UniqueName : '');
                        if (primaryMesh) {
                            window.pivotObject.quaternion.copy(primaryMesh.quaternion);
                        } else {
                            window.pivotObject.quaternion.set(0, 0, 0, 1);
                        }
                    }

                    if (window.rotationControls) {
                        window.rotationControls.setSpace('local');
                        window.rotationControls.attach(window.pivotObject);
                        window.rotationControls.visible = true;
                        window.rotationControls.enabled = true;
                    }
                } else {
                    if (window.rotationControls) {
                        window.rotationControls.detach();
                        window.rotationControls.visible = false;
                        window.rotationControls.enabled = false;
                    }
                }
            } else if (window.moveMode) {
                if (typeof window.removeDirectionalArrows === 'function') {
                    window.removeDirectionalArrows(window.scene, window.directionArrows);
                }

                if (window.rotationControls) {
                    window.rotationControls.detach();
                    window.rotationControls.visible = false;
                    window.rotationControls.enabled = false;
                }

                if (window.selectedObjects.length > 0) {
                    let sumX = 0, sumY = 0, sumZ = 0;
                    window.selectedObjects.forEach(o => {
                        sumX += o.globalPosition.x;
                        sumY += o.globalPosition.y;
                        sumZ += o.globalPosition.z;
                    });
                    const avgX = sumX / window.selectedObjects.length;
                    const avgY = sumY / window.selectedObjects.length;
                    const avgZ = sumZ / window.selectedObjects.length;

                    if (window.pivotObject) {
                        window.pivotObject.position.set(-avgX, avgY, avgZ);
                        const primaryObj = window.selectedObjects[0];
                        const primaryMesh = objectMeshes.get(primaryObj ? primaryObj.UniqueName : '');
                        if (primaryMesh) {
                            window.pivotObject.quaternion.copy(primaryMesh.quaternion);
                        } else {
                            window.pivotObject.quaternion.set(0, 0, 0, 1);
                        }
                    }

                    if (window.translationControls) {
                        window.translationControls.setSpace('local');
                        window.translationControls.attach(window.pivotObject);
                        window.translationControls.visible = true;
                        window.translationControls.enabled = true;
                    }
                } else {
                    if (window.translationControls) {
                        window.translationControls.detach();
                        window.translationControls.visible = false;
                        window.translationControls.enabled = false;
                    }
                }
            } else {
                if (window.rotationControls) {
                    window.rotationControls.detach();
                    window.rotationControls.visible = false;
                    window.rotationControls.enabled = false;
                }
                if (window.translationControls) {
                    window.translationControls.detach();
                    window.translationControls.visible = false;
                    window.translationControls.enabled = false;
                }

                if (typeof window.updateDirectionalArrows === 'function') {
                    window.updateDirectionalArrows();
                }
            }
        }

        function toggleRotateMode(enabled) {
            window.rotateMode = !!enabled;
            console.log("[RotateTool] Rotate mode is now " + (window.rotateMode ? "enabled" : "disabled"));

            const rotateBtn = document.querySelector('.tool-btn[data-tool="rotate"]');
            if (rotateBtn) {
                if (window.rotateMode) {
                    rotateBtn.classList.add('active');

                    if (window.moveMode) {
                        window.moveMode = false;
                        const moveBtn = document.querySelector('.tool-btn[data-tool="move"]');
                        if (moveBtn) moveBtn.classList.remove('active');
                    }

                    if (typeof window.toggleExtenderMode === 'function') {
                        window.toggleExtenderMode(false);
                    }
                    if (typeof window.toggleGroupExtenderMode === 'function') {
                        window.toggleGroupExtenderMode(false);
                    }

                    const selectBtn = document.querySelector('.tool-btn[data-tool="select"]');
                    if (selectBtn) selectBtn.classList.remove('active');
                } else {
                    rotateBtn.classList.remove('active');
                }
            }

            updateGizmos();
        }

        function toggleMoveMode(enabled) {
            window.moveMode = !!enabled;
            console.log("[MoveTool] Move mode is now " + (window.moveMode ? "enabled" : "disabled"));

            const moveBtn = document.querySelector('.tool-btn[data-tool="move"]');
            if (moveBtn) {
                if (window.moveMode) {
                    moveBtn.classList.add('active');

                    if (window.rotateMode) {
                        window.rotateMode = false;
                        const rotateBtn = document.querySelector('.tool-btn[data-tool="rotate"]');
                        if (rotateBtn) rotateBtn.classList.remove('active');
                    }

                    if (typeof window.toggleExtenderMode === 'function') {
                        window.toggleExtenderMode(false);
                    }
                    if (typeof window.toggleGroupExtenderMode === 'function') {
                        window.toggleGroupExtenderMode(false);
                    }

                    const selectBtn = document.querySelector('.tool-btn[data-tool="select"]');
                    if (selectBtn) selectBtn.classList.remove('active');
                } else {
                    moveBtn.classList.remove('active');
                }
            }

            updateGizmos();
        }

        // Jump to object
        function jumpToObject(obj) {
            const mesh = objectMeshes.get(obj.UniqueName);
            if (mesh) {
                const pos = mesh.position;
                const distance = 200;

                camera.position.set(
                    pos.x + distance,
                    pos.y + distance,
                    pos.z + distance
                );
                controls.target.copy(pos);
                controls.update();

                selectObject(obj);
            }
        }

        function getEntityCategory(obj) {
            if (!obj) return 'scenery';
            if (obj._category) return obj._category;
            if (window.currentMission) {
                for (const cat of ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery', 'containers', 'missiles']) {
                    if (Array.isArray(window.currentMission[cat]) && window.currentMission[cat].some(e => e.UniqueName === obj.UniqueName)) {
                        return cat;
                    }
                }
            }
            return 'scenery';
        }

        function renderCaptureSectionHTML(obj, category) {
            const isVehicle = category === 'vehicles' || category === 'vehicle';
            const defaultVal = isVehicle ? 1.0 : 0.0;

            const capStr = obj.CaptureStrength || { IsOverride: false, Value: defaultVal };
            const capDef = obj.CaptureDefense || { IsOverride: false, Value: defaultVal };

            return `
                <div class="property-group">
                    <h3>Capture Strength & Defense</h3>
                    <div class="space-y-2">
                        <div class="flex items-center justify-between gap-2">
                            <label class="flex items-center gap-1 text-[10px] cursor-pointer">
                                <input type="checkbox" id="prop-cap-str-chk" ${capStr.IsOverride ? 'checked' : ''} onchange="document.getElementById('prop-cap-str-val').disabled = !this.checked">
                                <span>Str Override</span>
                            </label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs w-24" id="prop-cap-str-val" 
                                value="${capStr.Value !== undefined ? capStr.Value : defaultVal}" ${!capStr.IsOverride ? 'disabled' : ''}>
                        </div>
                        <div class="flex items-center justify-between gap-2">
                            <label class="flex items-center gap-1 text-[10px] cursor-pointer">
                                <input type="checkbox" id="prop-cap-def-chk" ${capDef.IsOverride ? 'checked' : ''} onchange="document.getElementById('prop-cap-def-val').disabled = !this.checked">
                                <span>Def Override</span>
                            </label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs w-24" id="prop-cap-def-val" 
                                value="${capDef.Value !== undefined ? capDef.Value : defaultVal}" ${!capDef.IsOverride ? 'disabled' : ''}>
                        </div>
                    </div>
                </div>
            `;
        }

        function renderCategorySectionHTML(obj, category) {
            const catalog = window.MISSION_CATALOG || {};

            if (category === 'aircraft') {
                const loadoutStr = typeof obj.savedLoadout === 'object' ? JSON.stringify(obj.savedLoadout) : (obj.savedLoadout || '');
                const knownLoadouts = (catalog.LOADOUTS && catalog.LOADOUTS[obj.type]) ? catalog.LOADOUTS[obj.type] : [];

                return `
                    <div class="property-group">
                        <h3>Aircraft Settings</h3>
                        <div class="grid grid-cols-2 gap-2 mb-2">
                            <div class="property-field checkbox-field flex items-center gap-2 !mb-0">
                                <input type="checkbox" id="prop-playercontrolled" ${obj.playerControlled ? 'checked' : ''}>
                                <label class="property-label !mb-0">Player Ctrl</label>
                            </div>
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Priority</label>
                                <input type="number" class="property-input px-2 py-1 text-xs" id="prop-playerpriority" value="${obj.playerControlledPriority || 0}">
                            </div>
                        </div>
                        <div class="grid grid-cols-3 gap-2 mb-2">
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Skill (1-10)</label>
                                <input type="number" min="1" max="10" class="property-input px-2 py-1 text-xs" id="prop-skill" value="${obj.skill || 1}">
                            </div>
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Fuel (%)</label>
                                <input type="number" class="property-input px-2 py-1 text-xs" id="prop-fuel" value="${obj.fuel !== undefined ? obj.fuel : 100}">
                            </div>
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Livery ID</label>
                                <input type="text" class="property-input px-2 py-1 text-xs" id="prop-livery" value="${obj.livery || ''}">
                            </div>
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Loadout (Preset / JSON)</label>
                            ${knownLoadouts.length > 0 ? `
                                <select class="property-input px-2 py-1 text-[10px] mb-1" onchange="document.getElementById('prop-savedloadout').value = this.value">
                                    <option value="">-- Select Preset --</option>
                                    ${knownLoadouts.map((l, i) => `<option value="${l.replace(/"/g, '&quot;')}">Preset #${i+1}</option>`).join('')}
                                </select>
                            ` : ''}
                            <input type="text" class="property-input px-2 py-1 text-xs font-mono" id="prop-savedloadout" value="${loadoutStr.replace(/"/g, '&quot;')}">
                        </div>
                    </div>
                `;
            }

            if (category === 'vehicles' || category === 'ships') {
                return `
                    <div class="property-group">
                        <h3>Unit AI & Movement</h3>
                        <div class="grid grid-cols-2 gap-2">
                            <div class="property-field checkbox-field flex items-center gap-2 !mb-0">
                                <input type="checkbox" id="prop-holdposition" ${obj.holdPosition ? 'checked' : ''}>
                                <label class="property-label !mb-0">Hold Position</label>
                            </div>
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Skill (1-10)</label>
                                <input type="number" min="1" max="10" class="property-input px-2 py-1 text-xs" id="prop-skill" value="${obj.skill || 1}">
                            </div>
                        </div>
                    </div>
                `;
            }

            if (category === 'buildings') {
                const aircrafts = catalog.AIRCRAFTS || [];
                const vehicles = catalog.VEHICLES || [];
                const productionTypes = Array.from(new Set([...aircrafts, ...vehicles])).sort();
                const factOpt = obj.factoryOptions || {};

                return `
                    <div class="property-group">
                        <h3>Building Settings</h3>
                        <div class="grid grid-cols-2 gap-2 mb-2">
                            <div class="property-field checkbox-field flex items-center gap-2 !mb-0">
                                <input type="checkbox" id="prop-capturable" ${obj.capturable ? 'checked' : ''}>
                                <label class="property-label !mb-0">Capturable</label>
                            </div>
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Airbase</label>
                                <input type="text" class="property-input px-2 py-1 text-xs" id="prop-airbase" value="${obj.Airbase || ''}" placeholder="e.g. Airbase Name">
                            </div>
                        </div>
                        <div class="grid grid-cols-2 gap-2 mb-2">
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Production Type</label>
                                <input type="text" list="factory-type-list" class="property-input px-2 py-1 text-xs" id="prop-factory-type" value="${factOpt.productionType || ''}" placeholder="Aircraft/Vehicle or Custom...">
                                <datalist id="factory-type-list">
                                    ${productionTypes.map(f => `<option value="${f}">`).join('')}
                                </datalist>
                            </div>
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Production Time (s)</label>
                                <input type="number" class="property-input px-2 py-1 text-xs" id="prop-factory-time" value="${factOpt.productionTime !== undefined ? factOpt.productionTime : 60}">
                            </div>
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Placement Offset</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-placementoffset" value="${obj.placementOffset || 0}">
                        </div>
                    </div>
                `;
            }

            if (category === 'missiles') {
                return `
                    <div class="property-group">
                        <h3>Missile Settings</h3>
                        <div class="grid grid-cols-3 gap-2">
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Start Speed</label>
                                <input type="number" step="1" class="property-input px-2 py-1 text-xs" id="prop-startingspeed" value="${obj.startingSpeed || 0}">
                            </div>
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Target Unit</label>
                                <input type="text" class="property-input px-2 py-1 text-xs" id="prop-targetunit" value="${obj.targetUnitName || ''}">
                            </div>
                            <div class="property-field !mb-0">
                                <label class="property-label text-[10px]">Guiding Unit</label>
                                <input type="text" class="property-input px-2 py-1 text-xs" id="prop-guidingunit" value="${obj.guidingUnit || ''}">
                            </div>
                        </div>
                    </div>
                `;
            }

            return '';
        }

        function renderWaypointsSectionHTML(obj, category) {
            if (category === 'scenery' || category === 'buildings' || category === 'containers') return '';

            const waypoints = Array.isArray(obj.waypoints) ? obj.waypoints : [];

            return `
                <div class="property-group">
                    <div class="flex items-center justify-between mb-2">
                        <h3 class="!mb-0">Waypoints (${waypoints.length})</h3>
                        <button class="px-2 py-0.5 text-[10px] bg-green-600 hover:bg-green-500 text-white rounded" onclick="window.addWaypointToSelected()">+ Add</button>
                    </div>
                    <div id="waypoints-container" class="space-y-2 max-h-48 overflow-y-auto pr-1">
                        ${waypoints.length === 0 ? '<div class="text-[10px] text-gray-400 italic">No waypoints set</div>' : ''}
                        ${waypoints.map((wp, i) => `
                            <div class="waypoint-card p-2 bg-[#252526] border border-[#3c3c3c] rounded text-xs">
                                <div class="flex items-center justify-between mb-1">
                                    <span class="font-bold text-[10px] text-blue-400">#${i + 1}</span>
                                    <button class="text-red-400 hover:text-red-300 text-[10px]" onclick="window.removeWaypointFromSelected(${i})">🗑️ Delete</button>
                                </div>
                                <div class="grid grid-cols-4 gap-1">
                                    <div>
                                        <label class="text-[9px] text-gray-400">X</label>
                                        <input type="number" step="1" class="wp-x property-input p-0.5 text-[10px]" value="${wp.x || 0}">
                                    </div>
                                    <div>
                                        <label class="text-[9px] text-gray-400">Y</label>
                                        <input type="number" step="1" class="wp-y property-input p-0.5 text-[10px]" value="${wp.y || 0}">
                                    </div>
                                    <div>
                                        <label class="text-[9px] text-gray-400">Z</label>
                                        <input type="number" step="1" class="wp-z property-input p-0.5 text-[10px]" value="${wp.z || 0}">
                                    </div>
                                    <div>
                                        <label class="text-[9px] text-gray-400">Spd</label>
                                        <input type="number" step="1" class="wp-speed property-input p-0.5 text-[10px]" value="${wp.speed || 0}">
                                    </div>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        }

        window.addWaypointToSelected = function() {
            if (!selectedObject) return;
            if (!Array.isArray(selectedObject.waypoints)) selectedObject.waypoints = [];
            selectedObject.waypoints.push({ x: 0, y: 0, z: 0, speed: 0 });
            showProperties(selectedObject);
            if (typeof markDirty === 'function') markDirty();
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot(`[3D] Added Waypoint to ${selectedObject.UniqueName}`);
            }
        };

        window.removeWaypointFromSelected = function(idx) {
            if (!selectedObject || !Array.isArray(selectedObject.waypoints)) return;
            selectedObject.waypoints.splice(idx, 1);
            showProperties(selectedObject);
            if (typeof markDirty === 'function') markDirty();
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot(`[3D] Removed Waypoint from ${selectedObject.UniqueName}`);
            }
        };

        // Show properties panel
        function showProperties(obj) {
            document.getElementById('no-selection').style.display = 'none';
            const form = document.getElementById('properties-form');
            form.style.display = 'block';

            const category = getEntityCategory(obj);
            const euler = quaternionToEuler(obj.rotation);

            // quaternionToEuler already returns degrees, so just normalize to 0-360 range
            function normalizeAngleDeg(deg) {
                while (deg < 0) deg += 360;
                while (deg >= 360) deg -= 360;
                return deg;
            }

            const eulerDeg = {
                roll: normalizeAngleDeg(euler.roll),
                pitch: normalizeAngleDeg(euler.pitch),
                yaw: normalizeAngleDeg(euler.yaw)
            };

            // Check if object is in a group
            const parsed = (window.parseGroupName || parseGroupName)(obj.UniqueName);
            const isInGroup = parsed.groupName !== null;

            form.innerHTML = `
                <div class="property-group">
                    <h3>Basic Info</h3>
                    <div class="property-field !mb-2">
                        <label class="property-label text-[10px]">Unique Name</label>
                        <input type="text" class="property-input px-2 py-1 text-xs" id="prop-uniquename" value="${obj.UniqueName}">
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Type</label>
                            <input type="text" class="property-input px-2 py-1 text-xs" id="prop-type" value="${obj.type}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Faction</label>
                            <input type="text" class="property-input px-2 py-1 text-xs" id="prop-faction" value="${obj.faction || ''}">
                        </div>
                    </div>
                </div>

                <div class="property-group">
                    <h3>Position</h3>
                    <div class="grid grid-cols-3 gap-2">
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">X</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-x" value="${obj.globalPosition.x}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Y</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-y" value="${obj.globalPosition.y}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Z</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-pos-z" value="${obj.globalPosition.z}">
                        </div>
                    </div>
                </div>

                <div class="property-group">
                    <h3>Rotation (Euler)</h3>
                    <div class="grid grid-cols-3 gap-2 mb-2">
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Roll</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-roll" value="${eulerDeg.roll.toFixed(2)}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Pitch</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-pitch" value="${eulerDeg.pitch.toFixed(2)}">
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Yaw</label>
                            <input type="number" step="0.1" class="property-input px-2 py-1 text-xs" id="prop-rot-yaw" value="${eulerDeg.yaw.toFixed(2)}">
                        </div>
                    </div>
                    <div class="property-field !mb-0">
                        <label class="property-label text-[10px]">Quaternion (Read-Only)</label>
                        <input type="text" class="property-input px-2 py-1 text-[10px] font-mono text-[var(--text-muted)]" disabled 
                            value="x:${obj.rotation.x.toFixed(4)} y:${obj.rotation.y.toFixed(4)} z:${obj.rotation.z.toFixed(4)} w:${obj.rotation.w.toFixed(4)}">
                    </div>
                </div>

                <div class="property-group">
                    <h3>Options</h3>
                    <div class="grid grid-cols-2 gap-2">
                        <div class="property-field checkbox-field flex items-center gap-2 !mb-0">
                            <input type="checkbox" id="prop-indestructible" ${obj.indestructible ? 'checked' : ''}>
                            <label class="property-label !mb-0" style="margin: 0;">Indestructible</label>
                        </div>
                        <div class="property-field !mb-0">
                            <label class="property-label text-[10px]">Spawn Timing</label>
                            <input type="text" class="property-input px-2 py-1 text-xs" id="prop-spawntiming" value="${obj.spawnTiming || ''}">
                        </div>
                    </div>
                </div>

                ${renderCaptureSectionHTML(obj, category)}
                ${renderCategorySectionHTML(obj, category)}
                ${renderWaypointsSectionHTML(obj, category)}

                <div class="property-group">
                    <h3>Actions</h3>
                    <div class="grid grid-cols-2 gap-2 mb-2">
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #00bcd4;" onclick="handleBatchExtend()">🔁 Extend</button>
                        ${isInGroup ? '<button class="save-btn text-[11px] py-1.5 px-2" style="background: #00acc1;" onclick="handleBatchGroupExtend()">🔁 Group Ext</button>' : ''}
                        <button class="save-btn text-[11px] py-1.5 px-2 ${!isInGroup ? 'col-span-2' : ''}" style="background: #2196F3;" onclick="handleExtendWithPitch()">Extend with Pitch</button>
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #ff4444;" onclick="handleDeleteObject()">🗑️ Delete</button>
                        ${isInGroup ? '<button class="save-btn text-[11px] py-1.5 px-2" style="background: #ff6600;" onclick="handleDeleteGroup()">🗑️ Group</button>' : ''}
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #44aa44;" onclick="openChangeGroupFromUI()">📁 Change Group</button>
                        <button class="save-btn text-[11px] py-1.5 px-2" style="background: #e67e22;" onclick="handleRemoveFromGroup()">Ungroup</button>
                        ${isInGroup ? `<button class="save-btn text-[11px] py-1.5 px-2 font-bold truncate" style="background: #00d4ff; color: #000;" title="Select Group (${parsed.groupName})" onclick="handleSelectGroup()">🎯 Select Group</button>` : ''}
                        ${isInGroup ? '<button class="save-btn text-[11px] py-1.5 px-2" style="background: #9b59b6;" onclick="openRenameGroupFromUI()">🏷️ Rename Group</button>' : ''}
                    </div>
                </div>

                <div class="flex gap-2">
                    <a class="btn-primary text-xs py-1.5 px-2 text-center flex-1" href="mission-editor.html?select=${encodeURIComponent(obj.UniqueName)}" title="Jump to 2D Mission Logic Editor for this entity">📋 Logic</a>
                    <button class="btn-primary text-xs py-1.5 px-2 flex-1" onclick="saveChanges()">Update Mem</button>
                </div>
            `;
        }

        // Save changes
        function saveChanges() {
            if (!selectedObject) return;
            
            // Abort if not in single-selection view (prop-uniquename is only present in single-object properties view)
            if (!document.getElementById('prop-uniquename')) return;

            try {
                const category = getEntityCategory(selectedObject);
                const isVehicle = category === 'vehicles' || category === 'vehicle';
                const defaultCapVal = isVehicle ? 1.0 : 0.0;

                // Get values from form (in degrees)
                const pitchInput = document.getElementById('prop-rot-pitch');
                const yawInput = document.getElementById('prop-rot-yaw');
                const rollInput = document.getElementById('prop-rot-roll');
                
                const pitch = pitchInput ? parseFloat(pitchInput.value) || 0 : 0;
                const yaw = yawInput ? parseFloat(yawInput.value) || 0 : 0;
                const roll = rollInput ? parseFloat(rollInput.value) || 0 : 0;

                // Convert Euler (degrees) to Quaternion using Unity formula
                const quat = eulerToQuaternion(pitch, yaw, roll);

                // Update object data
                const uniqueNameInput = document.getElementById('prop-uniquename');
                if (uniqueNameInput) selectedObject.UniqueName = uniqueNameInput.value;

                const typeInput = document.getElementById('prop-type');
                if (typeInput) selectedObject.type = typeInput.value;

                const factionInput = document.getElementById('prop-faction');
                if (factionInput) selectedObject.faction = factionInput.value;

                const posXInput = document.getElementById('prop-pos-x');
                if (posXInput && !isNaN(parseFloat(posXInput.value))) selectedObject.globalPosition.x = parseFloat(posXInput.value);

                const posYInput = document.getElementById('prop-pos-y');
                if (posYInput && !isNaN(parseFloat(posYInput.value))) selectedObject.globalPosition.y = parseFloat(posYInput.value);

                const posZInput = document.getElementById('prop-pos-z');
                if (posZInput && !isNaN(parseFloat(posZInput.value))) selectedObject.globalPosition.z = parseFloat(posZInput.value);

                selectedObject.rotation = quat;

                const indestructibleInput = document.getElementById('prop-indestructible');
                if (indestructibleInput) selectedObject.indestructible = indestructibleInput.checked;

                const spawnTimingInput = document.getElementById('prop-spawntiming');
                if (spawnTimingInput) selectedObject.spawnTiming = spawnTimingInput.value;

                // Update Capture Overrides
                const capStrChk = document.getElementById('prop-cap-str-chk');
                if (capStrChk) {
                    const strVal = parseFloat(document.getElementById('prop-cap-str-val')?.value);
                    selectedObject.CaptureStrength = {
                        IsOverride: capStrChk.checked,
                        Value: !isNaN(strVal) ? strVal : defaultCapVal
                    };
                }

                const capDefChk = document.getElementById('prop-cap-def-chk');
                if (capDefChk) {
                    const defVal = parseFloat(document.getElementById('prop-cap-def-val')?.value);
                    selectedObject.CaptureDefense = {
                        IsOverride: capDefChk.checked,
                        Value: !isNaN(defVal) ? defVal : defaultCapVal
                    };
                }

                // Category-specific property saves
                if (category === 'aircraft') {
                    selectedObject.playerControlled = document.getElementById('prop-playercontrolled')?.checked || false;
                    selectedObject.playerControlledPriority = parseInt(document.getElementById('prop-playerpriority')?.value) || 0;
                    selectedObject.skill = parseFloat(document.getElementById('prop-skill')?.value) || 1;
                    if (document.getElementById('prop-fuel')) selectedObject.fuel = parseFloat(document.getElementById('prop-fuel').value);
                    if (document.getElementById('prop-livery')) selectedObject.livery = document.getElementById('prop-livery').value;
                    if (document.getElementById('prop-savedloadout')) {
                        const loadoutVal = document.getElementById('prop-savedloadout').value;
                        try {
                            selectedObject.savedLoadout = JSON.parse(loadoutVal);
                        } catch(e) {
                            selectedObject.savedLoadout = loadoutVal;
                        }
                    }
                } else if (category === 'vehicles' || category === 'ships') {
                    selectedObject.holdPosition = document.getElementById('prop-holdposition')?.checked || false;
                    selectedObject.skill = parseFloat(document.getElementById('prop-skill')?.value) || 1;
                } else if (category === 'buildings') {
                    if (document.getElementById('prop-capturable')) selectedObject.capturable = document.getElementById('prop-capturable').checked;
                    if (document.getElementById('prop-airbase')) selectedObject.Airbase = document.getElementById('prop-airbase').value;
                    
                    const prodType = document.getElementById('prop-factory-type')?.value;
                    const prodTime = parseFloat(document.getElementById('prop-factory-time')?.value);
                    if (prodType || !isNaN(prodTime)) {
                        selectedObject.factoryOptions = {
                            productionType: prodType || '',
                            productionTime: !isNaN(prodTime) ? prodTime : 60
                        };
                    }
                    if (document.getElementById('prop-placementoffset')) {
                        selectedObject.placementOffset = parseFloat(document.getElementById('prop-placementoffset').value) || 0;
                    }
                } else if (category === 'missiles') {
                    if (document.getElementById('prop-startingspeed')) selectedObject.startingSpeed = parseFloat(document.getElementById('prop-startingspeed').value) || 0;
                    if (document.getElementById('prop-targetunit')) selectedObject.targetUnitName = document.getElementById('prop-targetunit').value;
                    if (document.getElementById('prop-guidingunit')) selectedObject.guidingUnit = document.getElementById('prop-guidingunit').value;
                }

                // Waypoints update from card inputs
                const wpCards = document.querySelectorAll('.waypoint-card');
                if (wpCards.length > 0) {
                    const updatedWps = [];
                    wpCards.forEach((card, idx) => {
                        const x = parseFloat(card.querySelector('.wp-x')?.value) || 0;
                        const y = parseFloat(card.querySelector('.wp-y')?.value) || 0;
                        const z = parseFloat(card.querySelector('.wp-z')?.value) || 0;
                        const speed = parseFloat(card.querySelector('.wp-speed')?.value) || 0;
                        const orig = (selectedObject.waypoints && selectedObject.waypoints[idx]) ? selectedObject.waypoints[idx] : {};
                        updatedWps.push({ ...orig, x, y, z, speed });
                    });
                    selectedObject.waypoints = updatedWps;
                }

                // Update 3D mesh (negate X for correct direction)
                const mesh = objectMeshes.get(selectedObject.UniqueName);
                if (mesh) {
                    mesh.position.set(
                        -selectedObject.globalPosition.x,
                        selectedObject.globalPosition.y,
                        selectedObject.globalPosition.z
                    );

                    // Apply quaternion to mesh
                    // Unity uses left-handed Z-forward, Three.js uses right-handed Z-backward
                    // Negate both Y and Z components to convert handedness
                    const threeQuat = new THREE.Quaternion(
                        quat.x,
                        -quat.y,  // Negate Y (yaw axis conversion)
                        -quat.z,  // Negate Z (forward/backward axis conversion)
                        quat.w
                    );
                    mesh.quaternion.copy(threeQuat);
                }

                // Show success message (Local update only)
                // alert('Changes saved! Use the Export function to download the modified JSON.');
                console.log("[UI] Object updated in local memory.");
                if (typeof window.takeSnapshot === 'function') {
                    window.takeSnapshot('[3D] Edited ' + selectedObject.UniqueName);
                }
                markDirty();
                // Optional: Use a non-blocking toast or just log it. For now, removing alert to be seamless.
                // If we want feedback:
                const saveBtn = document.querySelector('.save-btn[onclick="saveMissionToServer()"]'); // Wait, this is the Property panel button?
                // No, the Property panel button calls saveMissionToServer() in original code?
                // Let's check lines 1110.
                // Line 1110: <button class="save-btn" onclick="saveMissionToServer()">Save Changes</button>
                // WAIT. In the original code (lines 1110), the "Save Changes" button calls `saveMissionToServer()`.
                // The user wants "Save Changes" to be LOCAL TEMPORARY.
                // I need to change the HTML generation in `showProperties` too!

                // This tool call is updating `saveChanges` function.
                // I will update the alert here first.

                // Show a small notification or just alert.
                alert('Object updated in temporary memory. Click the Export/Save icon in toolbar to persist to disk.');

                // Refresh properties to show updated quaternion
                showProperties(selectedObject);

                // Update extender arrows if active
                if (typeof updateDirectionalArrows === 'function') {
                    updateDirectionalArrows();
                }

            } catch (error) {
                console.error('Error saving changes:', error);
                alert('Error saving changes: ' + error.message);
            }
        }

        // Search functionality
        document.getElementById('search-input').addEventListener('input', (e) => {
            const query = e.target.value.toLowerCase();
            const filtered = sceneryObjects.filter(obj =>
                obj.UniqueName.toLowerCase().includes(query) ||
                obj.type.toLowerCase().includes(query)
            );

            populateObjectList(filtered);
            document.getElementById('filtered-count').textContent = `Shown: ${filtered.length}`;
        });

        // Tool bar handlers
        document.querySelectorAll('.tool-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const tool = btn.dataset.tool;

                switch (tool) {
                    case 'select':
                        toggleRotateMode(false);
                        toggleMoveMode(false);
                        if (typeof toggleExtenderMode === 'function') toggleExtenderMode(false);
                        if (typeof toggleGroupExtenderMode === 'function') toggleGroupExtenderMode(false);
                        document.querySelectorAll('.tool-btn').forEach(b => {
                            if (['select', 'move', 'rotate', 'extender', 'groupextender'].includes(b.dataset.tool)) {
                                b.classList.remove('active');
                            }
                        });
                        btn.classList.add('active');
                        break;
                    case 'move':
                        toggleMoveMode(!window.moveMode);
                        break;
                    case 'rotate':
                        toggleRotateMode(!window.rotateMode);
                        break;
                    case 'grid':
                        gridHelper.visible = !gridHelper.visible;
                        if (gridHelper.visible) btn.classList.add('active');
                        else btn.classList.remove('active');
                        break;
                    case 'reset':
                        camera.position.set(1000, 500, 1000);
                        controls.target.set(0, 0, 0);
                        controls.update();
                        break;
                    case 'export':
                        // User requested Export button triggers server save
                        saveMissionToServer();
                        break;
                }
            });
        });

        // Modal HTML Injection (Fix: do not break script scope)
        const modalHTML = `
        <div id="modal-overlay" style="display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.5); z-index: 1000; justify-content: center; align-items: center;">
            <div id="modal-content" style="background: #2d2d2d; padding: 20px; border-radius: 8px; border: 1px solid #444; min-width: 300px; color: white; display: flex; flex-direction: column;">
                <h3 id="modal-title" style="margin-top: 0; color: #00d4ff;">Confirm</h3>
                <p id="modal-message" style="margin-bottom: 20px;">Are you sure?</p>
                <div id="modal-input-container" style="display: none; margin-bottom: 20px;">
                    <input type="text" id="modal-input" style="width: 100%; padding: 5px; background: #1a1a1a; border: 1px solid #444; color: white;">
                </div>
                <div style="display: flex; justify-content: flex-end; gap: 10px;">
                    <button onclick="closeModal(false)" style="padding: 5px 15px; background: #666; border: none; color: white; cursor: pointer;">Cancel</button>
                    <button onclick="closeModal(true)" style="padding: 5px 15px; background: #00d4ff; border: none; color: black; cursor: pointer; font-weight: bold;">Confirm</button>
                </div>
            </div>
        </div>`;

        // Inject at end of body
        // We defer this check to ensure body exists (it does by script execution time typically)
        // or we check if it already exists to prevent dupes if hot reloaded
        if (!document.getElementById('modal-overlay')) {
            document.body.insertAdjacentHTML('beforeend', modalHTML);
        }

        // Modal Logic
        let activeModalCallback = null;

        function showConfirm(title, message, callback) {
            const modalOverlay = document.getElementById('modal-overlay');
            const modalTitle = document.getElementById('modal-title');
            const modalMessage = document.getElementById('modal-message');
            const modalInputContainer = document.getElementById('modal-input-container');

            modalTitle.textContent = title;
            modalMessage.textContent = message;
            modalInputContainer.style.display = 'none';
            activeModalCallback = callback;
            modalOverlay.style.display = 'flex';
        }

        function showPrompt(title, message, callback) {
            const modalOverlay = document.getElementById('modal-overlay');
            const modalTitle = document.getElementById('modal-title');
            const modalMessage = document.getElementById('modal-message');
            const modalInputContainer = document.getElementById('modal-input-container');
            const modalInput = document.getElementById('modal-input');

            modalTitle.textContent = title;
            modalMessage.textContent = message;
            modalInputContainer.style.display = 'block';
            modalInput.value = '';
            activeModalCallback = callback;
            modalOverlay.style.display = 'flex';
            modalInput.focus();
        }

        function closeModal(result) {
            const modalOverlay = document.getElementById('modal-overlay');
            const modalInput = document.getElementById('modal-input');
            modalOverlay.style.display = 'none';

            if (activeModalCallback) {
                if (document.getElementById('modal-input-container').style.display !== 'none') {
                    // Prompt mode
                    activeModalCallback(result ? modalInput.value : null);
                } else {
                    // Confirm mode
                    activeModalCallback(result);
                }
            }
            activeModalCallback = null;
        }

        // Expose modal functions
        window.closeModal = closeModal;

        // Object Action Handlers (Refactored with Modals & Logging)
        function handleDeleteSelectedObjects() {
            console.log("[UI] Delete Selected Objects Clicked");
            const targets = Array.isArray(window.selectedObjects) ? [...window.selectedObjects] : [];
            if (targets.length === 0) return;

            showConfirm('Delete Multiple Objects', `Are you sure you want to delete all ${targets.length} selected objects?`, (confirmed) => {
                if (!confirmed) {
                    console.log("[UI] User CANCELLED delete multiple objects.");
                    return;
                }

                console.log(`[UI] User CONFIRMED delete for ${targets.length} objects.`);
                targets.forEach(obj => {
                    if (typeof window.deleteObject === 'function') {
                        window.deleteObject(obj, sceneryObjects, objectMeshes, scene);
                    }
                });

                window.selectedObjects = [];
                window.selectedObject = null;

                const form = document.getElementById('properties-form');
                if (form) form.style.display = 'none';
                const noSel = document.getElementById('no-selection');
                if (noSel) noSel.style.display = 'block';

                updateGizmos();
                populateObjectList(sceneryObjects);
                if (typeof window.takeSnapshot === 'function') {
                    window.takeSnapshot('[3D] Deleted ' + targets.length + ' objects');
                }
                markDirty();
                console.log("[UI] Multi-delete finished. Remaining object count:", sceneryObjects.length);
            });
        }
        window.handleDeleteSelectedObjects = handleDeleteSelectedObjects;

        function handleDuplicateSelectedObjects() {
            console.log("[UI] Duplicate Selected Objects Clicked");
            const sources = Array.isArray(window.selectedObjects) ? [...window.selectedObjects] : [];
            if (sources.length === 0) return;

            const newlyCreated = [];

            sources.forEach(srcObj => {
                const nameResult = (window.generateDuplicateName || generateDuplicateName)(srcObj, sceneryObjects, window.autoGroupCounter);
                if (nameResult.updatedCounter) {
                    window.autoGroupCounter = nameResult.updatedCounter;
                }

                if (nameResult.renamedSourceName) {
                    if (typeof window.renameObject === 'function') {
                        window.renameObject(srcObj, nameResult.renamedSourceName, sceneryObjects);
                    } else {
                        srcObj.UniqueName = nameResult.renamedSourceName;
                    }
                }

                const newObj = JSON.parse(JSON.stringify(srcObj));
                newObj.UniqueName = nameResult.newName;
                newObj.globalPosition = {
                    x: srcObj.globalPosition.x,
                    y: srcObj.globalPosition.y + 50,
                    z: srcObj.globalPosition.z
                };

                (window.insertObjectIntoArray || insertObjectIntoArray)(sceneryObjects, srcObj, newObj, null);

                const newMesh = createObjectMesh(newObj);
                if (newMesh) {
                    scene.add(newMesh);
                    objectMeshes.set(newObj.UniqueName, newMesh);
                }

                newlyCreated.push(newObj);
            });

            // Unselect previous selection, select newly copied objects
            window.selectedObjects = [];
            window.selectedObject = null;

            newlyCreated.forEach((newObj, idx) => {
                selectObject(newObj, idx > 0);
            });

            populateObjectList(sceneryObjects);
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot('[3D] Duplicated ' + sources.length + ' objects');
            }
            markDirty();
            console.log(`[UI] Duplicated ${sources.length} objects with Y+50 offset.`);
        }
        window.handleDuplicateSelectedObjects = handleDuplicateSelectedObjects;

        function handleDeleteObject() {
            console.log("[UI] Delete Button Clicked");
            if (!selectedObject) {
                console.log("[UI] No object selected, aborting.");
                return;
            }
            console.log("[UI] Requesting delete for:", selectedObject.UniqueName);

            showConfirm('Delete Object', `Are you sure you want to delete ${selectedObject.UniqueName}?`, (confirmed) => {
                if (confirmed) {
                    console.log("[UI] User CONFIRMED delete.");
                    // Call deletion logic
                    if ((window.deleteObject || deleteObject)(selectedObject, sceneryObjects, objectMeshes, scene)) {
                        console.log("[UI] deleteObject returned TRUE.");
                        selectedObject = null;
                        document.getElementById('properties-form').style.display = 'none';
                        document.getElementById('no-selection').style.display = 'block';
                        populateObjectList(sceneryObjects);
                        if (typeof window.takeSnapshot === 'function') {
                            window.takeSnapshot('[3D] Deleted ' + selectedObject.UniqueName);
                        }
                        markDirty();
                        console.log("[UI] List repopulated. New count:", sceneryObjects.length);
                    } else {
                        console.error("[UI] deleteObject returned FALSE.");
                    }
                } else {
                    console.log("[UI] User CANCELLED delete.");
                }
            });
        }

        function handleAddToGroup() {
            console.log("[UI] Add to Group Clicked");
            if (!selectedObject) return;

            showPrompt('Add to Group', 'Enter new group name:', (newGroup) => {
                if (newGroup) {
                    console.log("[UI] Grouping to:", newGroup);
                    const utils = {
                        parseGroupName: window.parseGroupName || (typeof parseGroupName === 'function' ? parseGroupName : null),
                        generateDuplicateName: window.generateDuplicateName || (typeof generateDuplicateName === 'function' ? generateDuplicateName : null)
                    };
                    const updatedObj = (window.addObjectToGroup || addObjectToGroup)(selectedObject, newGroup, sceneryObjects, utils);
                    if (updatedObj) {
                        console.log("[UI] Grouping success:", updatedObj.UniqueName);
                        selectObject(updatedObj); // Refresh UI
                        populateObjectList(sceneryObjects);
                        if (typeof window.takeSnapshot === 'function') {
                            window.takeSnapshot('[3D] Added to group: ' + newGroup);
                        }
                        markDirty();
                    } else {
                        console.error("[UI] Grouping failed.");
                    }
                } else {
                    console.log("[UI] Grouping cancelled.");
                }
            });
        }

        function handleRemoveFromGroup() {
            console.log("[UI] Ungroup Clicked");
            if (!selectedObject) return;

            showConfirm('Ungroup Object', `Remove ${selectedObject.UniqueName} from group?`, (confirmed) => {
                if (confirmed) {
                    console.log("[UI] Ungroup confirmed.");
                    const updatedObj = (window.removeObjectFromGroup || removeObjectFromGroup)(selectedObject, sceneryObjects);
                    if (updatedObj) {
                        console.log("[UI] Ungroup success:", updatedObj.UniqueName);
                        selectObject(updatedObj); // Refresh UI
                        populateObjectList(sceneryObjects);
                        if (typeof window.takeSnapshot === 'function') {
                            window.takeSnapshot('[3D] Removed from group');
                        }
                        markDirty();
                    } else {
                        console.error("[UI] Ungroup failed.");
                    }
                }
            });
        }

        // Server-Side Save Function
        function saveMissionToServer() {
            console.log("[Save] Update object data in memory before saving...");
            // Note: saveChanges() updates the specific fields of the Selected Object.
            // We should ensure that is committed if a form is open.
            if (selectedObject && document.getElementById('properties-form')?.style.display !== 'none' && document.getElementById('prop-uniquename')) {
                saveChanges(); // Update the currently selected object's properties from the form
            }

            console.log("[Save] Starting server-side save...");

            // Sync data back to categories on missionData
            syncMissionDataCategories();
            console.log("[Save] Synced missionData categories. Total objects count:", sceneryObjects.length);

            fetch('/save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(missionData, null, 4)
            })
                .then(response => response.json())
                .then(data => {
                    if (data.success) {
                        console.log("[Save] Success:", data);
                        clearDirty();
                        alert("Saved successfully to server disk!");
                    } else {
                        console.error("[Save] Server error:", data.message);
                        alert("Error saving file: " + data.message);
                    }
                })
                .catch(error => {
                    console.error("[Save] Network error:", error);
                    alert("Network error calling /save endpoint. Is the server running? " + error);
                    // Fallback to client download
                    if (confirm("Server save failed. Download as file instead?")) {
                        exportMissionData();
                    }
                });
        }

        function handleDeleteGroup() {
            console.log("[UI] Delete Group Button Clicked");
            if (!selectedObject) {
                console.log("[UI] No object selected, aborting.");
                return;
            }

            const parsed = (window.parseGroupName || parseGroupName)(selectedObject.UniqueName);
            if (!parsed.groupName) {
                console.log("[UI] Object not in a group, aborting.");
                alert("Selected object is not in a group.");
                return;
            }

            console.log("[UI] Requesting delete for group:", parsed.groupName);

            showConfirm('Delete Entire Group', `Are you sure you want to delete ALL objects in group "${parsed.groupName}"?`, (confirmed) => {
                if (confirmed) {
                    console.log("[UI] User CONFIRMED delete group.");
                    const deletedCount = (window.deleteGroup || deleteGroup)(selectedObject, sceneryObjects, objectMeshes, scene);
                    if (deletedCount > 0) {
                        console.log(`[UI] Successfully deleted ${deletedCount} objects.`);
                        selectedObject = null;
                        document.getElementById('properties-form').style.display = 'none';
                        document.getElementById('no-selection').style.display = 'block';
                        populateObjectList(sceneryObjects);
                        if (typeof window.takeSnapshot === 'function') {
                            window.takeSnapshot('[3D] Deleted group: ' + parsed.groupName);
                        }
                        markDirty();
                        console.log("[UI] List repopulated. New count:", sceneryObjects.length);
                        alert(`Deleted ${deletedCount} objects from group "${parsed.groupName}".`);
                    } else {
                        console.error("[UI] deleteGroup returned 0.");
                        alert("Failed to delete group.");
                    }
                } else {
                    console.log("[UI] User CANCELLED delete group.");
                }
            });
        }

        function handleSelectGroup() {
            if (!selectedObject) return;
            const parseFn = window.parseGroupName || (typeof parseGroupName === 'function' ? parseGroupName : null);
            if (!parseFn) return;
            const parsed = parseFn(selectedObject.UniqueName);
            if (!parsed || !parsed.groupName) return;

            const safeObjects = Array.isArray(window.sceneryObjects) ? window.sceneryObjects : (Array.isArray(sceneryObjects) ? sceneryObjects : []);
            const groupObjects = safeObjects.filter(o => {
                const p = parseFn(o.UniqueName);
                return p && p.groupName === parsed.groupName;
            });

            if (groupObjects.length > 0) {
                if (typeof window.selectObject === 'function') {
                    window.selectObject(groupObjects);
                } else {
                    selectObject(groupObjects);
                }
                if (typeof window.showNotification === 'function') {
                    window.showNotification(`Selected group "${parsed.groupName}" (${groupObjects.length} objects)`, "info");
                }
            }
        }

        // Expose handlers to window
        window.handleSelectGroup = handleSelectGroup;
        window.handleDeleteObject = handleDeleteObject;
        window.handleDeleteGroup = handleDeleteGroup;
        window.handleAddToGroup = handleAddToGroup;
        window.handleRemoveFromGroup = handleRemoveFromGroup;
        window.saveMissionToServer = saveMissionToServer;
        window.saveChanges = saveChanges; // Original local save

        // Extend with Pitch Modal HTML
        const extendModalHTML = `
        <div id="extend-modal-overlay" style="display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.7); z-index: 1001; justify-content: center; align-items: center;">
            <div id="extend-modal-content" style="background: #2d2d2d; padding: 25px; border-radius: 8px; border: 1px solid #00d4ff; min-width: 350px; color: white; display: flex; flex-direction: column;">
                <h3 style="margin-top: 0; color: #00d4ff; margin-bottom: 20px;">Extend Platform with Angle</h3>
                
                <div style="margin-bottom: 15px;">
                    <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Edge Direction:</label>
                    <select id="extend-edge-direction" style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
                        <option value="+z">North (+Z) - Forward</option>
                        <option value="-z">South (-Z) - Backward</option>
                        <option value="+x">East (+X) - Right</option>
                        <option value="-x">West (-X) - Left</option>
                    </select>
                    <small style="color: #888; display: block; margin-top: 5px;">
                        Z-axis edges: affects PITCH (rotation around X)<br>
                        X-axis edges: affects ROLL (rotation around Z)
                    </small>
                </div>
                
                <div style="margin-bottom: 15px;">
                    <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Angle Offset (degrees):</label>
                    <input type="number" id="extend-angle-offset" value="20" step="0.1" 
                           style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
                    <small style="color: #888; display: block; margin-top: 5px;">
                        Positive = up/right, Negative = down/left
                    </small>
                </div>
                
                <div style="margin-bottom: 20px;">
                    <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Repeat for:</label>
                    <input type="number" id="extend-repeat-count" value="0" min="0" max="1000" step="1" 
                           style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
                    <small style="color: #888; display: block; margin-top: 5px;">
                        Each operation will start from the previously generated object (chained)
                    </small>
                </div>

                <div style="margin-bottom: 20px; display: flex; align-items: center; gap: 10px;">
                    <input type="checkbox" id="extend-create-new-group" style="width: 18px; height: 18px; cursor: pointer;">
                    <label for="extend-create-new-group" style="color: #00d4ff; cursor: pointer; font-size: 14px; margin: 0;">
                        Create new group for extended objects
                    </label>
                </div>
                
                <div style="display: flex; justify-content: flex-end; gap: 10px;">
                    <button onclick="closeExtendModal(false)" style="padding: 8px 20px; background: #666; border: none; color: white; cursor: pointer; border-radius: 4px;">Cancel</button>
                    <button onclick="closeExtendModal(true)" style="padding: 8px 20px; background: #2196F3; border: none; color: white; cursor: pointer; font-weight: bold; border-radius: 4px;">Create Platform</button>
                </div>
            </div>
        </div>`;

        // Inject Extend Modal
        if (!document.getElementById('extend-modal-overlay')) {
            document.body.insertAdjacentHTML('beforeend', extendModalHTML);
        }

        // Batch Extend Modal HTML
        const batchExtendModalHTML = `
        <div id="batch-extend-modal-overlay" style="display: none; position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.7); z-index: 1002; justify-content: center; align-items: center;">
            <div id="batch-extend-modal-content" style="background: #2d2d2d; padding: 25px; border-radius: 8px; border: 1px solid #00d4ff; min-width: 350px; color: white; display: flex; flex-direction: column;">
                <h3 id="batch-extend-modal-title" style="margin-top: 0; color: #00d4ff; margin-bottom: 20px;">Batch Extend Object</h3>
                
                <div style="margin-bottom: 15px;">
                    <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Direction:</label>
                    <select id="batch-extend-direction" style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
                        <option value="+X">+X (East / Right)</option>
                        <option value="-X">-X (West / Left)</option>
                        <option value="+Y">+Y (Up)</option>
                        <option value="-Y">-Y (Down)</option>
                        <option value="+Z">+Z (North / Forward)</option>
                        <option value="-Z">-Z (South / Backward)</option>
                    </select>
                </div>
                
                <div style="margin-bottom: 15px;">
                    <label style="display: block; margin-bottom: 5px; color: #00d4ff;">Number of Repetitions:</label>
                    <input type="number" id="batch-extend-count" value="10" min="1" max="1000" step="1" 
                           style="width: 100%; padding: 8px; background: #1a1a1a; border: 1px solid #444; color: white; border-radius: 4px;">
                    <small style="color: #888; display: block; margin-top: 5px;">
                        Each operation will start from the previously generated object (chained)
                    </small>
                </div>

                <div style="margin-bottom: 20px; display: flex; align-items: center; gap: 10px;">
                    <input type="checkbox" id="batch-extend-create-new-group" style="width: 18px; height: 18px; cursor: pointer;">
                    <label for="batch-extend-create-new-group" style="color: #00d4ff; cursor: pointer; font-size: 14px; margin: 0;">
                        Create new group for extended objects
                    </label>
                </div>
                
                <div style="display: flex; justify-content: flex-end; gap: 10px;">
                    <button onclick="closeBatchExtendModal(false)" style="padding: 8px 20px; background: #666; border: none; color: white; cursor: pointer; border-radius: 4px;">Cancel</button>
                    <button onclick="closeBatchExtendModal(true)" style="padding: 8px 20px; background: #00bcd4; border: none; color: white; cursor: pointer; font-weight: bold; border-radius: 4px;">Execute</button>
                </div>
            </div>
        </div>`;

        // Inject Batch Extend Modal
        if (!document.getElementById('batch-extend-modal-overlay')) {
            document.body.insertAdjacentHTML('beforeend', batchExtendModalHTML);
        }

        // Extend with Pitch Handlers
        let isMultiExtendMode = false;
        let multiExtendSourceObjects = [];

        function handleExtendWithPitch() {
            console.log("[ExtendWithPitch] Button clicked");
            isMultiExtendMode = false;
            multiExtendSourceObjects = [];

            if (!selectedObject) {
                console.log("[ExtendWithPitch] No object selected");
                alert("Please select a platform first");
                return;
            }

            if (selectedObject.type !== 'Platform_flat') {
                console.log("[ExtendWithPitch] Selected object is not Platform_flat");
                alert("Selected object must be of type 'Platform_flat'");
                return;
            }

            console.log("[ExtendWithPitch] Opening modal for:", selectedObject.UniqueName);

            // Show modal
            const modalOverlay = document.getElementById('extend-modal-overlay');
            if (modalOverlay) modalOverlay.style.display = 'flex';
        }

        function handleExtendWithPitchMulti() {
            console.log("[ExtendWithPitchMulti] Multi button clicked");
            const selectedList = window.selectedObjects || [];
            const platformFlatObjects = selectedList.filter(o => o && o.type === 'Platform_flat');

            if (platformFlatObjects.length === 0) {
                console.log("[ExtendWithPitchMulti] No Platform_flat objects in multi-selection");
                alert("No 'Platform_flat' objects found in current multi-selection.");
                return;
            }

            isMultiExtendMode = true;
            multiExtendSourceObjects = platformFlatObjects;

            console.log(`[ExtendWithPitchMulti] Opening modal for ${platformFlatObjects.length} platforms`);

            const modalOverlay = document.getElementById('extend-modal-overlay');
            if (modalOverlay) modalOverlay.style.display = 'flex';
        }

        function closeExtendModal(confirmed) {
            const modalOverlay = document.getElementById('extend-modal-overlay');
            if (modalOverlay) modalOverlay.style.display = 'none';

            if (!confirmed) {
                console.log("[ExtendWithPitch] Cancelled");
                isMultiExtendMode = false;
                multiExtendSourceObjects = [];
                return;
            }

            console.log("[ExtendWithPitch] Confirmed - creating platform(s)");

            const edgeDirection = document.getElementById('extend-edge-direction').value;
            const angleOffset = parseFloat(document.getElementById('extend-angle-offset').value) || 0;
            let repeatCount = parseInt(document.getElementById('extend-repeat-count')?.value) || 0;
            if (isNaN(repeatCount) || repeatCount < 0) repeatCount = 0;
            if (repeatCount > 1000) repeatCount = 1000;

            const createNewGroup = document.getElementById('extend-create-new-group')?.checked || false;
            // Reset checkbox for next opening
            if (document.getElementById('extend-create-new-group')) {
                document.getElementById('extend-create-new-group').checked = false;
            }

            const connectFn = window.connectPlatformToEdge || (typeof connectPlatformToEdge === 'function' ? connectPlatformToEdge : null);
            if (!connectFn) {
                console.error("[ExtendWithPitch] connectPlatformToEdge is not available");
                alert("Error: connectPlatformToEdge geometry function is missing.");
                isMultiExtendMode = false;
                multiExtendSourceObjects = [];
                return;
            }

            const parseFn = window.parseGroupName || (typeof parseGroupName === 'function' ? parseGroupName : null);
            const genGroupFn = window.generateUniqueGroupName || (typeof generateUniqueGroupName === 'function' ? generateUniqueGroupName : null);
            const addGroupFn = window.addObjectToGroup || (typeof addObjectToGroup === 'function' ? addObjectToGroup : null);

            // Handle Multi-Selection Mode
            if (isMultiExtendMode && Array.isArray(multiExtendSourceObjects) && multiExtendSourceObjects.length > 0) {
                console.log(`[ExtendWithPitchMulti] Processing ${multiExtendSourceObjects.length} selected platforms with repeat=${repeatCount}, createNewGroup=${createNewGroup}...`);
                
                const createdPlatforms = [];
                const usedNames = new Set(sceneryObjects.map(obj => obj.UniqueName));
                const multiDedicatedGroup = createNewGroup ? genGroupFn(sceneryObjects, 'PitchedGroup') : null;

                multiExtendSourceObjects.forEach(sourceObj => {
                    if (!sourceObj || sourceObj.type !== 'Platform_flat') return;

                    let groupName = multiDedicatedGroup;

                    if (!groupName) {
                        // Ensure source platform belongs to a group if not creating a dedicated multi group
                        const parsed = parseFn ? parseFn(sourceObj.UniqueName) : { groupName: null, baseName: 'Platform_flat', number: null };
                        groupName = parsed.groupName;

                        if (!groupName) {
                            groupName = genGroupFn ? genGroupFn(sceneryObjects, 'Group') : 'Group1';
                            console.log(`[ExtendWithPitchMulti] Creating group for source ${sourceObj.UniqueName}: ${groupName}`);

                            const utils = {
                                parseGroupName: parseFn,
                                generateDuplicateName: window.generateDuplicateName || null
                            };
                            const updatedOriginal = addGroupFn ? addGroupFn(sourceObj, groupName, sceneryObjects, utils) : null;
                            if (updatedOriginal) {
                                const mesh = objectMeshes.get(sourceObj.UniqueName);
                                if (mesh) {
                                    objectMeshes.delete(sourceObj.UniqueName);
                                    objectMeshes.set(updatedOriginal.UniqueName, mesh);
                                    mesh.userData.objectData = updatedOriginal;
                                }
                                usedNames.add(updatedOriginal.UniqueName);
                                sourceObj = updatedOriginal;
                            }
                        }
                    }

                    // Chained extension loop for each source platform
                    let currentSource = sourceObj;
                    const totalSteps = 1 + repeatCount;
                    for (let step = 0; step < totalSteps; step++) {
                        const newPlatform = connectFn(currentSource, {
                            edgeDirection: edgeDirection,
                            angleOffset: angleOffset
                        });

                        if (!newPlatform) {
                            console.error(`[ExtendWithPitchMulti] Failed to create platform at step ${step}`);
                            break;
                        }

                        const sourceParsed = parseFn ? parseFn(currentSource.UniqueName) : { baseName: 'Platform_flat' };
                        const newBaseName = sourceParsed.baseName || 'Platform_flat';
                        
                        // Keep source group name and perform name deduplication
                        let counter = 1;
                        let candidateName = `g-${groupName}_${newBaseName}_${counter}`;
                        while (usedNames.has(candidateName)) {
                            counter++;
                            candidateName = `g-${groupName}_${newBaseName}_${counter}`;
                        }

                        newPlatform.UniqueName = candidateName;
                        usedNames.add(candidateName);

                        sceneryObjects.push(newPlatform);
                        const mesh = createObjectMesh(newPlatform);
                        scene.add(mesh);
                        objectMeshes.set(newPlatform.UniqueName, mesh);
                        createdPlatforms.push(newPlatform);

                        currentSource = newPlatform;
                    }
                });

                populateObjectList(sceneryObjects);

                if (createdPlatforms.length > 0) {
                    window.selectedObjects = createdPlatforms;
                    if (typeof showMultiProperties === 'function') {
                        showMultiProperties(createdPlatforms);
                    }
                    if (typeof window.takeSnapshot === 'function') {
                        window.takeSnapshot(`[3D] Multi Extended ${createdPlatforms.length} platforms`);
                    }
                    markDirty();
                }

                alert(`Created ${createdPlatforms.length} extended platforms across ${multiExtendSourceObjects.length} source objects.`);
                isMultiExtendMode = false;
                multiExtendSourceObjects = [];
                return;
            }

            // Handle Single-Selection Mode
            if (!selectedObject || selectedObject.type !== 'Platform_flat') return;

            // Check if original platform is in a group
            const parsed = parseFn ? parseFn(selectedObject.UniqueName) : { groupName: null, baseName: 'Platform_flat', number: null };
            let groupName = createNewGroup ? genGroupFn(sceneryObjects, 'PitchedGroup') : parsed.groupName;

            // If not creating a new group and original platform is not in a group, create one for it
            if (!groupName) {
                groupName = genGroupFn ? genGroupFn(sceneryObjects, 'Group') : 'Group1';
                console.log(`[ExtendWithPitch] Creating new group: ${groupName}`);

                // Add original platform to the new group
                const utils = {
                    parseGroupName: parseFn,
                    generateDuplicateName: window.generateDuplicateName || null
                };
                const updatedOriginal = addGroupFn ? addGroupFn(selectedObject, groupName, sceneryObjects, utils) : null;
                if (updatedOriginal) {
                    console.log(`[ExtendWithPitch] Original platform added to group: ${updatedOriginal.UniqueName}`);
                    const mesh = objectMeshes.get(selectedObject.UniqueName);
                    if (mesh) {
                        objectMeshes.delete(selectedObject.UniqueName);
                        objectMeshes.set(updatedOriginal.UniqueName, mesh);
                        mesh.userData.objectData = updatedOriginal;
                    }
                    selectedObject = updatedOriginal;
                }
            }

            const createdPlatforms = [];
            const usedNames = new Set(sceneryObjects.map(obj => obj.UniqueName));
            let currentSource = selectedObject;
            const totalSteps = 1 + repeatCount;

            for (let step = 0; step < totalSteps; step++) {
                const newPlatform = connectFn(currentSource, {
                    edgeDirection: edgeDirection,
                    angleOffset: angleOffset
                });

                if (!newPlatform) {
                    console.error(`[ExtendWithPitch] Failed to create platform at step ${step}`);
                    alert("Failed to create connected platform");
                    break;
                }

                const sourceParsed = parseFn ? parseFn(currentSource.UniqueName) : { baseName: 'Platform_flat' };
                const newBaseName = sourceParsed.baseName || 'Platform_flat';
                
                let counter = 1;
                let candidateName = `g-${groupName}_${newBaseName}_${counter}`;
                while (usedNames.has(candidateName)) {
                    counter++;
                    candidateName = `g-${groupName}_${newBaseName}_${counter}`;
                }

                newPlatform.UniqueName = candidateName;
                usedNames.add(candidateName);

                console.log(`[ExtendWithPitch] Created platform (step ${step + 1}/${totalSteps}): ${newPlatform.UniqueName}`);
                console.log(`[ExtendWithPitch] Position: (${newPlatform.globalPosition.x.toFixed(2)}, ${newPlatform.globalPosition.y.toFixed(2)}, ${newPlatform.globalPosition.z.toFixed(2)})`);

                sceneryObjects.push(newPlatform);
                const mesh = createObjectMesh(newPlatform);
                scene.add(mesh);
                objectMeshes.set(newPlatform.UniqueName, mesh);
                createdPlatforms.push(newPlatform);

                currentSource = newPlatform;
            }

            if (createdPlatforms.length > 0) {
                populateObjectList(sceneryObjects);
                selectObject(currentSource);

                if (typeof window.takeSnapshot === 'function') {
                    window.takeSnapshot(`[3D] Extended platform ${currentSource.UniqueName}${createdPlatforms.length > 1 ? ` (${createdPlatforms.length} platforms)` : ''}`);
                }
                markDirty();

                if (createdPlatforms.length === 1) {
                    alert(`Created platform: ${createdPlatforms[0].UniqueName}\nGroup: ${groupName}`);
                } else {
                    alert(`Created ${createdPlatforms.length} platforms in group: ${groupName}`);
                }
            }
            
            isMultiExtendMode = false;
            multiExtendSourceObjects = [];
        }

        // Expose extend handlers
        window.handleExtendWithPitch = handleExtendWithPitch;
        window.handleExtendWithPitchMulti = handleExtendWithPitchMulti;
        window.closeExtendModal = closeExtendModal;

        // Batch Extend Handler Functions
        let batchExtendMode = 'single'; // 'single' or 'group'

        function handleBatchExtend() {
            console.log("[BatchExtend] Button clicked");

            if (!selectedObject) {
                console.log("[BatchExtend] No object selected");
                alert("Please select an object first");
                return;
            }

            console.log("[BatchExtend] Opening modal for:", selectedObject.UniqueName);
            batchExtendMode = 'single';

            // Update modal title
            document.getElementById('batch-extend-modal-title').textContent = 'Batch Extend Object';

            // Show modal
            const modalOverlay = document.getElementById('batch-extend-modal-overlay');
            modalOverlay.style.display = 'flex';
        }

        function handleBatchGroupExtend() {
            console.log("[BatchGroupExtend] Button clicked");

            if (!selectedObject) {
                console.log("[BatchGroupExtend] No object selected");
                alert("Please select an object first");
                return;
            }

            const parsed = (window.parseGroupName || parseGroupName)(selectedObject.UniqueName);
            if (!parsed.groupName) {
                console.log("[BatchGroupExtend] Object not in a group");
                alert("Selected object is not in a group");
                return;
            }

            console.log("[BatchGroupExtend] Opening modal for group:", parsed.groupName);
            batchExtendMode = 'group';

            // Update modal title
            document.getElementById('batch-extend-modal-title').textContent = 'Batch Group Extend';

            // Show modal
            const modalOverlay = document.getElementById('batch-extend-modal-overlay');
            modalOverlay.style.display = 'flex';
        }

        function closeBatchExtendModal(confirmed) {
            const modalOverlay = document.getElementById('batch-extend-modal-overlay');
            modalOverlay.style.display = 'none';

            if (!confirmed) {
                console.log("[BatchExtend] Cancelled");
                return;
            }

            const direction = document.getElementById('batch-extend-direction').value;
            const count = parseInt(document.getElementById('batch-extend-count').value);
            const createNewGroup = document.getElementById('batch-extend-create-new-group')?.checked || false;

            // Reset checkbox for next opening
            if (document.getElementById('batch-extend-create-new-group')) {
                document.getElementById('batch-extend-create-new-group').checked = false;
            }

            if (isNaN(count) || count < 1) {
                alert("Please enter a valid number of repetitions (min: 1)");
                return;
            }

            if (count > 1000) {
                alert("Maximum repetitions is 1000 for performance reasons");
                return;
            }

            console.log(`[BatchExtend] Executing ${batchExtendMode} mode: ${count}x in direction ${direction}, createNewGroup=${createNewGroup}`);

            if (batchExtendMode === 'group') {
                executeBatchGroupExtend(direction, count, createNewGroup);
            } else {
                executeBatchExtend(direction, count, createNewGroup);
            }
        }

        /**
         * Execute batch extend for single object
         * Each iteration uses the previously created object as source
         */
        function executeBatchExtend(direction, count, createNewGroup = false) {
            console.log(`[BatchExtend] Starting batch extend: ${count} times in ${direction}, createNewGroup=${createNewGroup}`);

            let currentObject = selectedObject;
            const createdObjects = [];

            for (let i = 0; i < count; i++) {
                console.log(`[BatchExtend] Iteration ${i + 1}/${count}, source: ${currentObject.UniqueName}`);

                // Get object dimensions
                const objectType = getObjectTypeDefinition(currentObject.type);
                const dimensions = { x: objectType.x, y: objectType.y, z: objectType.z };

                // Duplicate the object
                const result = (window.duplicateObjectInDirection || duplicateObjectInDirection)(
                    currentObject,
                    direction,
                    sceneryObjects,
                    dimensions,
                    autoGroupCounter
                );

                // Update the auto group counter
                autoGroupCounter = result.updatedCounter;

                // Update source object if it was renamed (only on first iteration, or if needed)
                if (result.updatedSourceObject) {
                    const sourceMesh = objectMeshes.get(currentObject.UniqueName);

                    const sourceIndex = sceneryObjects.findIndex(obj => obj.UniqueName === currentObject.UniqueName);
                    if (sourceIndex !== -1) {
                        sceneryObjects[sourceIndex] = result.updatedSourceObject;
                    }

                    if (sourceMesh) {
                        sourceMesh.userData.objectData = result.updatedSourceObject;
                        objectMeshes.delete(currentObject.UniqueName);
                        objectMeshes.set(result.updatedSourceObject.UniqueName, sourceMesh);
                    }

                    currentObject = result.updatedSourceObject;
                }

                // Insert new object into array
                (window.insertObjectIntoArray || insertObjectIntoArray)(sceneryObjects, currentObject, result.newObject, result.updatedSourceObject);

                // Create mesh for new object
                const newMesh = createObjectMesh(result.newObject);
                if (newMesh) {
                    scene.add(newMesh);
                    objectMeshes.set(result.newObject.UniqueName, newMesh);
                }

                createdObjects.push(result.newObject);

                // Use the newly created object as the source for the next iteration
                currentObject = result.newObject;
            }

            // If createNewGroup option is checked, assign all created batch objects to a single new group
            if (createNewGroup && createdObjects.length > 0) {
                const genGroupFn = window.generateUniqueGroupName || (typeof generateUniqueGroupName === 'function' ? generateUniqueGroupName : null);
                const newBatchGroupName = genGroupFn ? genGroupFn(sceneryObjects, 'BatchGroup') : 'BatchGroup1';
                
                if (window.EntityNameService && typeof window.EntityNameService.assignObjectsToGroup === 'function') {
                    window.EntityNameService.assignObjectsToGroup(createdObjects, newBatchGroupName, sceneryObjects, objectMeshes);
                } else {
                    const parsedSource = (window.parseGroupName || parseGroupName)(selectedObject.UniqueName);
                    const baseName = parsedSource.baseName || 'Object';
                    const usedNames = new Set(sceneryObjects.map(o => o.UniqueName));
                    createdObjects.forEach((obj, idx) => {
                        let counter = idx + 1;
                        let candidate = `g-${newBatchGroupName}_${baseName}_${counter}`;
                        while (usedNames.has(candidate)) {
                            counter++;
                            candidate = `g-${newBatchGroupName}_${baseName}_${counter}`;
                        }
                        usedNames.add(candidate);
                        const oldName = obj.UniqueName;
                        obj.UniqueName = candidate;
                        if (objectMeshes && objectMeshes.has(oldName)) {
                            const mesh = objectMeshes.get(oldName);
                            objectMeshes.delete(oldName);
                            objectMeshes.set(candidate, mesh);
                            if (mesh.userData && mesh.userData.objectData) mesh.userData.objectData.UniqueName = candidate;
                        }
                    });
                }
                console.log(`[BatchExtend] Assigned ${createdObjects.length} batch-extended objects to new group "${newBatchGroupName}"`);
            }

            // Update the object list UI
            populateObjectList(sceneryObjects);

            // Select the last created object
            selectObject(currentObject);

            console.log(`[BatchExtend] Created ${createdObjects.length} objects`);
            if (typeof markDirty === 'function') markDirty();
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot(`[3D] Batch Extended ${createdObjects.length} object(s) (${direction})`);
            }
            alert(`Successfully created ${createdObjects.length} objects in direction ${direction}`);
        }

        /**
         * Execute batch group extend
         * Each iteration duplicates the entire group and uses the new group as the source
         */
        function executeBatchGroupExtend(direction, count) {
            const parsed = (window.parseGroupName || parseGroupName)(selectedObject.UniqueName);
            if (!parsed.groupName) {
                alert("Selected object is not in a group");
                return;
            }

            console.log(`[BatchGroupExtend] Starting batch group extend: ${count} times in ${direction}`);
            console.log(`[BatchGroupExtend] Starting group: ${parsed.groupName}`);

            let currentGroupName = parsed.groupName;
            let totalObjectsCreated = 0;

            for (let i = 0; i < count; i++) {
                console.log(`[BatchGroupExtend] Iteration ${i + 1}/${count}, group: ${currentGroupName}`);

                // Find all objects in the current group
                const groupPrefix = `g-${currentGroupName}_`;
                const groupObjects = sceneryObjects.filter(obj => obj.UniqueName.startsWith(groupPrefix));

                if (groupObjects.length === 0) {
                    console.error(`[BatchGroupExtend] No objects found for group ${currentGroupName}`);
                    break;
                }

                console.log(`[BatchGroupExtend] Found ${groupObjects.length} objects in group`);

                // Generate a new unique group name for the duplicated objects
                const newGroupName = (window.generateUniqueGroupName || generateUniqueGroupName)(sceneryObjects, currentGroupName);
                console.log(`[BatchGroupExtend] New group name: "${newGroupName}"`);

                // Track newly created objects
                const newObjects = [];

                // Duplicate each object in the group
                groupObjects.forEach(obj => {
                    const objectType = getObjectTypeDefinition(obj.type);
                    const dimensions = { x: objectType.x, y: objectType.y, z: objectType.z };

                    // Calculate new position
                    const newPosition = (window.calculateDuplicatePosition || calculateDuplicatePosition)(obj, direction, dimensions);

                    // Deep clone the source object
                    const newObject = JSON.parse(JSON.stringify(obj));

                    // Parse the source object's name to get base name and number
                    const sourceParsed = (window.parseGroupName || parseGroupName)(obj.UniqueName);

                    // Construct new name with the new group
                    let newUniqueName;
                    const basePattern = `g-${newGroupName}_${sourceParsed.baseName}`;

                    // Get all existing names for conflict checking
                    const existingNames = new Set(sceneryObjects.map(o => o.UniqueName));

                    // Also add names we've created in this batch
                    newObjects.forEach(createdObj => existingNames.add(createdObj.UniqueName));

                    // Try to use the same number as source, but if that conflicts, increment
                    let counter = sourceParsed.number !== null ? sourceParsed.number : 1;

                    do {
                        newUniqueName = `${basePattern}_${counter}`;
                        counter++;
                    } while (existingNames.has(newUniqueName) && counter < 10000);

                    // Update new object properties
                    newObject.UniqueName = newUniqueName;
                    newObject.globalPosition = newPosition;

                    // Insert new object into array
                    (window.insertObjectIntoArray || insertObjectIntoArray)(sceneryObjects, obj, newObject, null);

                    // Create mesh for new object
                    const newMesh = createObjectMesh(newObject);
                    if (newMesh) {
                        scene.add(newMesh);
                        objectMeshes.set(newObject.UniqueName, newMesh);
                    }

                    newObjects.push(newObject);
                });

                totalObjectsCreated += newObjects.length;

                // Use the new group as the source for the next iteration
                currentGroupName = newGroupName;

                console.log(`[BatchGroupExtend] Created ${newObjects.length} objects in group "${newGroupName}"`);
            }

            // Update the object list UI
            populateObjectList(sceneryObjects);

            // Keep the original object selected
            selectObject(selectedObject);

            console.log(`[BatchGroupExtend] Total objects created: ${totalObjectsCreated}`);
            if (typeof markDirty === 'function') markDirty();
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot(`[3D] Batch Group Extended "${parsed.groupName}" (${count}x ${direction})`);
            }
            alert(`Successfully created ${totalObjectsCreated} objects across ${count} group duplications in direction ${direction}`);
        }

        // Expose batch extend handlers
        window.handleBatchExtend = handleBatchExtend;
        window.handleBatchGroupExtend = handleBatchGroupExtend;
        window.closeBatchExtendModal = closeBatchExtendModal;

        // Export modified mission data (Fallback)
        function exportMissionData() {
            syncMissionDataCategories();
            const dataStr = JSON.stringify(missionData, null, 4);
            const dataBlob = new Blob([dataStr], { type: 'application/json' });
            const url = URL.createObjectURL(dataBlob);
            const link = document.createElement('a');
            link.href = url;
            link.download = 'Confrontation Co-op as PALA Expanded_modified.json';
            link.click();
            URL.revokeObjectURL(url);
        }

        /**
         * Opens the rename group modal from the UI
         */
        function openRenameGroupFromUI() {
            if (!selectedObject) {
                showNotification('Please select an object first', 'error');
                return;
            }

            const parsed = (window.parseGroupName || parseGroupName)(selectedObject.UniqueName);
            if (!parsed.groupName) {
                showNotification('Selected object is not in a group', 'error');
                return;
            }

            showRenameGroupModal(
                selectedObject,
                sceneryObjects,
                function (newGroupName, count) {
                    console.log(`Renamed group successfully: ${count} objects updated to group "${newGroupName}"`);
                    // Refresh the properties panel
                    if (typeof showProperties === 'function') {
                        showProperties(selectedObject);
                    }
                }
            );
        }

        // Expose to window
        window.openRenameGroupFromUI = openRenameGroupFromUI;

        /**
         * Opens the change group modal from the UI for a single object
         */
        function openChangeGroupFromUI() {
            if (!selectedObject) {
                if (typeof showNotification === 'function') {
                    showNotification('Please select an object first', 'error');
                }
                return;
            }

            if (typeof window.showChangeGroupModal === 'function') {
                window.showChangeGroupModal(
                    [selectedObject],
                    sceneryObjects,
                    function (targetGroup, count) {
                        console.log(`Changed group successfully for object to "${targetGroup}"`);
                        if (typeof showProperties === 'function') {
                            showProperties(selectedObject);
                        }
                    }
                );
            }
        }
        window.openChangeGroupFromUI = openChangeGroupFromUI;

        // Initialize on load
        window.addEventListener('load', async () => {
            // Inject Modal if not present
            if (!document.getElementById('modal-overlay')) {
                document.body.insertAdjacentHTML('beforeend', modalHTML);
            }

            // Initialize 3D Engine first
            initThreeJS();

            // Load object types from server first so all scenery objects render with authored definitions
            await fetchObjectTypes();
            fetchMissions();
            loadMissionData();

            // Event listeners for new UI
            const headerLoadBtn = document.getElementById('btn-change-mission-header');
            if (headerLoadBtn) {
                headerLoadBtn.addEventListener('click', () => {
                    const path = document.getElementById('mission-dropdown').value;
                    loadSelectedMission(path);
                });
            }
        });

        // Settings Modal Functions
        async function openSettingsModal() {
            const modal = document.getElementById('settings-modal');
            if (!modal) return;
            modal.classList.add('active');

            const messageContainer = document.getElementById('settings-message-container');
            if (messageContainer) messageContainer.innerHTML = '';

            // Load current mission path & base directory
            try {
                const [pathRes, baseRes] = await Promise.all([
                    fetch('/api/mission/path'),
                    fetch('/api/missions/base-path')
                ]);

                if (pathRes.ok) {
                    const data = await pathRes.json();
                    const fullPath = data.path || '';
                    const currentPathDisplay = document.getElementById('current-path-display');
                    if (currentPathDisplay) currentPathDisplay.textContent = fullPath;
                    const newMissionPathInput = document.getElementById('new-mission-path');
                    if (newMissionPathInput) newMissionPathInput.value = '';
                } else {
                    const currentPathDisplay = document.getElementById('current-path-display');
                    if (currentPathDisplay) currentPathDisplay.textContent = 'Error loading path';
                }

                if (baseRes.ok) {
                    const baseData = await baseRes.json();
                    const basePath = baseData.basePath || '';
                    const currentPathEl = document.getElementById('current-path');
                    if (currentPathEl) currentPathEl.textContent = basePath;

                    const missionPathInput = document.getElementById('mission-path');
                    if (missionPathInput) missionPathInput.value = basePath;
                }
            } catch (error) {
                console.error('Error loading settings path info:', error);
                const currentPathDisplay = document.getElementById('current-path-display');
                if (currentPathDisplay) currentPathDisplay.textContent = 'Error loading path';
            }
        }

        function closeSettingsModal() {
            const modal = document.getElementById('settings-modal');
            if (modal) {
                modal.classList.remove('active');
            }
        }

        async function updateMissionPath() {
            const newPathInput = document.getElementById('new-mission-path');
            const messageContainer = document.getElementById('settings-message-container');
            const newPath = newPathInput ? newPathInput.value.trim() : '';

            if (!newPath) {
                if (messageContainer) {
                    messageContainer.innerHTML = '<div class="error-message">Please enter a mission file path</div>';
                }
                return;
            }

            try {
                const response = await fetch('/api/mission/path', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ path: newPath })
                });

                const data = await response.json();

                if (data.success || response.ok) {
                    if (messageContainer) {
                        messageContainer.innerHTML = '<div class="success-message">Mission file path updated successfully! Reloading page...</div>';
                    }
                    if (data.path) {
                        const currentPathDisplay = document.getElementById('current-path-display');
                        if (currentPathDisplay) currentPathDisplay.textContent = data.path;
                    }
                    if (newPathInput) newPathInput.value = '';

                    setTimeout(() => {
                        location.reload();
                    }, 500);
                } else {
                    if (messageContainer) {
                        messageContainer.innerHTML = `<div class="error-message">${data.message || data.error || 'Failed to update path'}</div>`;
                    }
                }
            } catch (error) {
                console.error('Error updating mission path:', error);
                if (messageContainer) {
                    messageContainer.innerHTML = '<div class="error-message">Error updating path. Please try again.</div>';
                }
            }
        }

        async function applyFolderFolderPath() {
            const inputEl = document.getElementById('mission-path');
            const messageContainer = document.getElementById('settings-message-container');
            if (!inputEl) return;
            const pathValue = inputEl.value.trim();

            if (!pathValue) {
                if (messageContainer) {
                    messageContainer.innerHTML = '<div class="error-message">Please enter a folder path</div>';
                }
                return;
            }

            try {
                const response = await fetch('/api/missions/base-path', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ path: pathValue })
                });

                const data = await response.json();

                if (data.success || response.ok) {
                    if (messageContainer) {
                        messageContainer.innerHTML = '<div class="success-message">Mission base folder updated successfully! Reloading page...</div>';
                    }
                    setTimeout(() => {
                        location.reload();
                    }, 500);
                } else {
                    if (messageContainer) {
                        messageContainer.innerHTML = `<div class="error-message">${data.error || data.message || 'Failed to update folder'}</div>`;
                    }
                }
            } catch (error) {
                console.error('Error applying folder path:', error);
                if (messageContainer) {
                    messageContainer.innerHTML = '<div class="error-message">Error updating folder path. Please try again.</div>';
                }
            }
        }

        // Expose settings modal functions globally for window & inline onclick attributes
        window.openSettingsModal = openSettingsModal;
        window.closeSettingsModal = closeSettingsModal;
        window.updateMissionPath = updateMissionPath;
        window.applyFolderFolderPath = applyFolderFolderPath;

        // Settings button event listener
        const settingsBtn = document.getElementById('settings-btn');
        if (settingsBtn) {
            settingsBtn.addEventListener('click', openSettingsModal);
        }

        // Settings modal button event listeners
        const settingsModal = document.getElementById('settings-modal');
        if (settingsModal) {
            const closeBtns = settingsModal.querySelectorAll('.modal-close, .modal-btn-secondary');
            closeBtns.forEach(btn => {
                btn.addEventListener('click', closeSettingsModal);
            });

            const applyFolderBtn = document.getElementById('btn-change-path');
            if (applyFolderBtn) {
                applyFolderBtn.addEventListener('click', applyFolderFolderPath);
            }

            settingsModal.addEventListener('click', function (e) {
                if (e.target === this) {
                    closeSettingsModal();
                }
            });
        }

        // ==================== Library & Placement Logic ====================
        window.libraryPrefabs = [];
        window.placementMode = false;
        window.selectedLibraryItem = null;
        window.ghostGroup = new THREE.Group();
        window.placementPlane = new THREE.Plane();
        
        window.switchLeftTab = function(tabName) {
            const tabs = ['scene', 'library'];
            tabs.forEach(t => {
                const btn = document.getElementById(`tab-${t}`);
                const content = document.getElementById(`tab-content-${t}`);
                if (!btn || !content) return;
                if (t === tabName) {
                    btn.classList.add('border-[var(--text-accent)]', 'bg-[var(--bg-input)]', 'text-[var(--text-primary)]');
                    btn.classList.remove('border-transparent', 'text-[var(--text-muted)]');
                    content.classList.remove('hidden');
                } else {
                    btn.classList.remove('border-[var(--text-accent)]', 'bg-[var(--bg-input)]', 'text-[var(--text-primary)]');
                    btn.classList.add('border-transparent', 'text-[var(--text-muted)]');
                    content.classList.add('hidden');
                }
            });
            
            if (tabName === 'library' && window.libraryPrefabs.length === 0) {
                window.fetchPrefabs();
                window.switchLibrarySubTab('objects');
            }
            if (tabName === 'scene') {
                window.exitPlacementMode();
            }
        };

        window.switchLibrarySubTab = function(subTabName) {
            const tabs = ['objects', 'prefabs'];
            tabs.forEach(t => {
                const btn = document.getElementById(`subtab-${t}`);
                if (!btn) return;
                if (t === subTabName) {
                    btn.classList.add('border-[var(--text-accent)]', 'text-[var(--text-primary)]');
                    btn.classList.remove('border-transparent', 'text-[var(--text-muted)]');
                } else {
                    btn.classList.remove('border-[var(--text-accent)]', 'text-[var(--text-primary)]');
                    btn.classList.add('border-transparent', 'text-[var(--text-muted)]');
                }
            });
            window.renderLibraryItems(subTabName);
        };

        window.fetchPrefabs = async function() {
            try {
                const res = await fetch('/api/prefab/list');
                const data = await res.json();
                if (data.prefabs) {
                    window.libraryPrefabs = data.prefabs;
                }
                const prefabTabBtn = document.getElementById('subtab-prefabs');
                if (prefabTabBtn && prefabTabBtn.classList.contains('border-[var(--text-accent)]')) {
                    window.renderLibraryItems('prefabs');
                }
            } catch (e) {
                console.error("Failed to fetch prefabs", e);
            }
        };

        window.renderLibraryItems = function(subTabName) {
            const container = document.getElementById('library-list');
            if (!container) return;
            container.innerHTML = '';
            
            const searchInput = document.getElementById('library-search-input');
            const query = (searchInput ? searchInput.value : '').toLowerCase();

            if (subTabName === 'objects') {
                const types = Object.keys(OBJECT_TYPES).filter(t => t !== 'default' && t.toLowerCase().includes(query));
                types.forEach(type => {
                    const el = document.createElement('div');
                    el.className = 'library-item bg-[var(--bg-input)] border border-[var(--border-dark)] p-2 rounded cursor-pointer hover:border-[var(--text-accent)]';
                    el.innerHTML = `<div class="text-sm font-semibold text-[var(--text-primary)]">${type}</div><div class="text-[10px] text-[var(--text-muted)]">Base Object</div>`;
                    el.onclick = () => window.enterPlacementMode({ type: 'base', data: type });
                    container.appendChild(el);
                });
            } else {
                const prefabs = window.libraryPrefabs.filter(p => p.name.toLowerCase().includes(query));
                prefabs.forEach(prefab => {
                    const el = document.createElement('div');
                    el.className = 'library-item bg-[var(--bg-input)] border border-[var(--border-dark)] p-2 rounded cursor-pointer hover:border-[var(--text-accent)]';
                    el.innerHTML = `<div class="text-sm font-semibold text-[var(--text-primary)]">${prefab.name}</div><div class="text-[10px] text-[var(--text-muted)]">${prefab.count} Objects</div>`;
                    el.onclick = () => window.enterPlacementMode({ type: 'prefab', data: prefab });
                    container.appendChild(el);
                });
            }
        };

        window.filterLibrary = () => {
            const prefabTabBtn = document.getElementById('subtab-prefabs');
            const isPrefabs = prefabTabBtn && prefabTabBtn.classList.contains('border-[var(--text-accent)]');
            window.renderLibraryItems(isPrefabs ? 'prefabs' : 'objects');
        };

        window.enterPlacementMode = function(item) {
            window.placementMode = true;
            window.selectedLibraryItem = item;
            
            // Clear old ghost
            while(window.ghostGroup.children.length > 0) { 
                window.ghostGroup.remove(window.ghostGroup.children[0]); 
            }
            
            const material = new THREE.MeshPhongMaterial({
                color: 0x00d4ff,
                transparent: true,
                opacity: 0.6,
                emissive: 0x00d4ff,
                emissiveIntensity: 0.5
            });

            if (item.type === 'base') {
                const tempObj = { type: item.data, globalPosition: {x:0,y:0,z:0}, rotation: {x:0,y:0,z:0,w:1} };
                const mesh = createObjectMesh(tempObj);
                mesh.traverse(child => {
                    if (child.isMesh) child.material = material;
                });
                const wireframe = mesh.children.find(c => c.type === 'LineSegments');
                if (wireframe) mesh.remove(wireframe);
                window.ghostGroup.add(mesh);
            } else if (item.type === 'prefab') {
                // Calculate centroid of the prefab original objects
                let cx = 0, cy = 0, cz = 0;
                item.data.objects.forEach(obj => {
                    cx += obj.globalPosition.x;
                    cy += obj.globalPosition.y;
                    cz += obj.globalPosition.z;
                });
                cx /= item.data.objects.length;
                cy /= item.data.objects.length;
                cz /= item.data.objects.length;

                item.data.objects.forEach(obj => {
                    // Clone obj to avoid mutating prefab definition
                    const tempObj = JSON.parse(JSON.stringify(obj));
                    // Reset global position relative to group centroid
                    tempObj.globalPosition.x -= cx;
                    tempObj.globalPosition.y -= cy;
                    tempObj.globalPosition.z -= cz;

                    const mesh = createObjectMesh(tempObj);
                    mesh.traverse(child => {
                        if (child.isMesh) child.material = material;
                    });
                    const wireframe = mesh.children.find(c => c.type === 'LineSegments');
                    if (wireframe) mesh.remove(wireframe);
                    window.ghostGroup.add(mesh);
                });
            }

            scene.add(window.ghostGroup);

            // Determine depth logic
            let targetPos = new THREE.Vector3();
            if (window.selectedObjects && window.selectedObjects.length > 0) {
                const selMesh = objectMeshes.get(window.selectedObjects[0].UniqueName);
                if (selMesh) {
                    targetPos.copy(selMesh.position);
                }
            } else {
                if (controls && controls.target) {
                    targetPos.copy(controls.target);
                } else {
                    const dist = 1000; 
                    const camDir = new THREE.Vector3();
                    camera.getWorldDirection(camDir);
                    targetPos.copy(camera.position).add(camDir.multiplyScalar(dist));
                }
            }

            // Create an invisible mathematical plane at target depth facing the camera
            const planeNormal = new THREE.Vector3();
            camera.getWorldDirection(planeNormal);
            planeNormal.negate(); // plane faces camera
            window.placementPlane.setFromNormalAndCoplanarPoint(planeNormal, targetPos);
            
            window.ghostGroup.position.copy(targetPos);
            const container = document.getElementById('canvas-container');
            if (container) container.style.cursor = 'crosshair';
            
            window.showNotification(`Placement Mode: Press Esc to cancel, Click to place ${item.type === 'prefab' ? 'prefab' : 'object'}.`, 'info');
        };

        window.exitPlacementMode = function() {
            if (!window.placementMode) return;
            window.placementMode = false;
            window.selectedLibraryItem = null;
            scene.remove(window.ghostGroup);
            const container = document.getElementById('canvas-container');
            if (container) container.style.cursor = 'default';
        };

        window.placeLibraryItem = function(item, targetPos) {
            if (!window.missionData || !window.sceneryObjects) return;
            const createdObjects = [];
            
            if (item.type === 'base') {
                const typeDef = getObjectTypeDefinition(item.data);
                const newObj = {
                    UniqueName: (window.generateUniqueGroupName ? window.generateUniqueGroupName(window.sceneryObjects, item.data) : item.data + '_' + Date.now()),
                    type: item.data,
                    _category: (typeDef && typeDef.category) ? typeDef.category.toLowerCase() : 'scenery',
                    globalPosition: { x: -targetPos.x, y: targetPos.y, z: targetPos.z },
                    rotation: { x: 0, y: 0, z: 0, w: 1 },
                    properties: {}
                };
                window.sceneryObjects.push(newObj);
                createdObjects.push(newObj);
                
                const mesh = createObjectMesh(newObj);
                if (mesh) {
                    scene.add(mesh);
                    objectMeshes.set(newObj.UniqueName, mesh);
                }
            } else if (item.type === 'prefab') {
                let cx = 0, cy = 0, cz = 0;
                item.data.objects.forEach(obj => {
                    cx += obj.globalPosition.x;
                    cy += obj.globalPosition.y;
                    cz += obj.globalPosition.z;
                });
                cx /= item.data.objects.length;
                cy /= item.data.objects.length;
                cz /= item.data.objects.length;

                let groupPrefix = item.data.name;
                if (window.generateUniqueGroupName) {
                    groupPrefix = window.generateUniqueGroupName(window.sceneryObjects, item.data.name);
                } else {
                    groupPrefix = item.data.name + '_' + Date.now();
                }

                item.data.objects.forEach((obj, idx) => {
                    const newObj = JSON.parse(JSON.stringify(obj));
                    const dx = newObj.globalPosition.x - cx;
                    const dy = newObj.globalPosition.y - cy;
                    const dz = newObj.globalPosition.z - cz;

                    newObj.globalPosition.x = -targetPos.x + dx;
                    newObj.globalPosition.y = targetPos.y + dy;
                    newObj.globalPosition.z = targetPos.z + dz;
                    
                    let counter = 1;
                    newObj.UniqueName = `g-${groupPrefix}_obj${idx}`;
                    while(objectMeshes.has(newObj.UniqueName)) {
                        newObj.UniqueName = `g-${groupPrefix}_obj${idx}_${counter++}`;
                    }

                    window.sceneryObjects.push(newObj);
                    createdObjects.push(newObj);

                    const mesh = createObjectMesh(newObj);
                    if (mesh) {
                        scene.add(mesh);
                        objectMeshes.set(newObj.UniqueName, mesh);
                    }
                });
            }

            populateObjectList(window.sceneryObjects);
            
            if (typeof window.takeSnapshot === 'function') {
                window.takeSnapshot(`[3D] Placed ${item.type === 'prefab' ? 'Prefab' : 'Object'}: ${item.type === 'base' ? item.data : item.data.name}`);
            }
            markDirty();
            
            window.exitPlacementMode();

            if (createdObjects.length > 0) {
                selectObject(createdObjects);
                if (typeof window.toggleMoveMode === 'function') {
                    window.toggleMoveMode(true);
                } else if (typeof toggleMoveMode === 'function') {
                    toggleMoveMode(true);
                }
            }
        };

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && window.placementMode) {
                window.exitPlacementMode();
            }
        });

        // Listen for unified Undo/Redo state restores
        window.addEventListener('load', () => {
            if (window.appState) {
                window.appState.addEventListener('state-restored', (e) => {
                    if (e.detail && e.detail.mission) {
                        if (!scene || !objectMeshes) return; // 3D viewer not fully initialized yet
                        
                        console.log("[3D Viewer] Restoring state from Undo/Redo...");
                        sceneryObjects = getAllMissionObjects(e.detail.mission);
                        window.sceneryObjects = sceneryObjects;
                        
                        // Remove all existing meshes
                        Array.from(objectMeshes.values()).forEach(mesh => {
                            scene.remove(mesh);
                        });
                        objectMeshes.clear();
                        
                        // Clear selection
                        window.selectedObjects = [];
                        window.selectedObject = null;
                        
                        // Recreate meshes
                        sceneryObjects.forEach(obj => {
                            const mesh = createObjectMesh(obj);
                            if (mesh) {
                                scene.add(mesh);
                                objectMeshes.set(obj.UniqueName, mesh);
                            }
                        });
                        
                        // Update UI
                        populateObjectList(sceneryObjects);
                        const form = document.getElementById('properties-form');
                        if (form) form.style.display = 'none';
                        const noSel = document.getElementById('no-selection');
                        if (noSel) noSel.style.display = 'block';
                        
                        updateGizmos();
                        clearDirty();
                        console.log(`[3D Viewer] Scene rebuilt. Total objects: ${sceneryObjects.length}`);
                    }
                });
            }
        });
