// src/viewer/mesh-builder.js - Three.js geometry primitives, compound meshes, resource disposal, and compass sprites
import { THREE } from '../three-globals.js';
import { getObjectTypeDefinition } from './viewer-state.js';

/**
 * Recursively disposes geometries, materials, and textures on a Three.js mesh or group.
 */
export function disposeObjectMesh(meshOrGroup) {
    if (!meshOrGroup) return;
    if (typeof meshOrGroup.traverse === 'function') {
        meshOrGroup.traverse(child => {
            if (child.geometry && typeof child.geometry.dispose === 'function') {
                child.geometry.dispose();
            }
            if (child.material) {
                const mats = Array.isArray(child.material) ? child.material : [child.material];
                mats.forEach(m => {
                    if (m && m.map && typeof m.map.dispose === 'function') m.map.dispose();
                    if (m && typeof m.dispose === 'function') m.dispose();
                });
            }
        });
    } else {
        if (meshOrGroup.geometry && typeof meshOrGroup.geometry.dispose === 'function') {
            meshOrGroup.geometry.dispose();
        }
        if (meshOrGroup.material && typeof meshOrGroup.material.dispose === 'function') {
            meshOrGroup.material.dispose();
        }
    }
}

/**
 * Builds a Three.js BufferGeometry for a part definition (box, cylinder, cone, sphere, torus, tube, wedge/ramp, prism, extrude).
 */
export function createPartGeometry(partDef, defaultDims) {
    const defaults = defaultDims || { x: 10, y: 10, z: 10 };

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

    if (shape === 'box') {
        return new THREE.BoxGeometry(sx, sy, sz);
    }
    if (shape === 'cylinder') {
        const radiusTop = partDef.radiusTop !== undefined ? partDef.radiusTop : (partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2);
        const radiusBottom = partDef.radiusBottom !== undefined ? partDef.radiusBottom : (partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2);
        return new THREE.CylinderGeometry(radiusTop, radiusBottom, sy, partDef.segments || 32);
    }
    if (shape === 'cone') {
        const radius = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2;
        return new THREE.CylinderGeometry(0, radius, sy, partDef.segments || 32);
    }
    if (shape === 'sphere') {
        const radius = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sy, sz) / 2;
        return new THREE.SphereGeometry(radius, 16, 16);
    }
    if (shape === 'torus') {
        const radius = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2;
        const tubeRadius = partDef.tubeRadius || partDef.thickness || radius * 0.2;
        return new THREE.TorusGeometry(radius, tubeRadius, 16, 32);
    }
    if (shape === 'tube') {
        const outerR = partDef.radius !== undefined ? partDef.radius : Math.max(sx, sz) / 2;
        const thickness = partDef.thickness !== undefined ? partDef.thickness : (partDef.innerRadius !== undefined ? outerR - partDef.innerRadius : outerR * 0.2);
        const innerR = Math.max(0.1, outerR - thickness);

        const shape2D = new THREE.Shape();
        shape2D.absarc(0, 0, outerR, 0, Math.PI * 2, false);
        const holePath = new THREE.Path();
        holePath.absarc(0, 0, innerR, 0, Math.PI * 2, true);
        shape2D.holes.push(holePath);

        const geometry = new THREE.ExtrudeGeometry(shape2D, { steps: 1, depth: sy, bevelEnabled: false });
        geometry.rotateX(-Math.PI / 2);
        geometry.center();
        return geometry;
    }
    if (shape === 'wedge' || shape === 'ramp') {
        const shape2D = new THREE.Shape();
        shape2D.moveTo(-sx / 2, -sy / 2);
        shape2D.lineTo(sx / 2, -sy / 2);
        shape2D.lineTo(-sx / 2, sy / 2);
        shape2D.closePath();

        const geometry = new THREE.ExtrudeGeometry(shape2D, { steps: 1, depth: sz, bevelEnabled: false });
        geometry.center();
        return geometry;
    }
    if (shape === 'prism' || (shape === 'extrude' && partDef.sides)) {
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

        const geometry = new THREE.ExtrudeGeometry(shape2D, { steps: 1, depth: sy, bevelEnabled: false });
        geometry.rotateX(-Math.PI / 2);
        geometry.center();
        return geometry;
    }
    if (shape === 'extrude' && Array.isArray(partDef.profile) && partDef.profile.length > 0) {
        const shape2D = new THREE.Shape();
        partDef.profile.forEach((pt, idx) => {
            const px = pt[0] * sx;
            const py = pt[1] * sy;
            if (idx === 0) shape2D.moveTo(px, py);
            else shape2D.lineTo(px, py);
        });
        shape2D.closePath();

        const geometry = new THREE.ExtrudeGeometry(shape2D, { steps: 1, depth: sz, bevelEnabled: false });
        geometry.center();
        return geometry;
    }

    return new THREE.BoxGeometry(sx, sy, sz);
}

/**
 * Creates a Three.js Mesh or Group for a mission object and positions/orients it in Three.js coordinates.
 */
export function createObjectMesh(obj) {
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
            partMesh.add(new THREE.LineSegments(partEdges, partLineMat));
            group.add(partMesh);
        });

        const bboxGeo = new THREE.BoxGeometry(typeDef.x, typeDef.y, typeDef.z);
        const bboxEdges = new THREE.EdgesGeometry(bboxGeo);
        bboxGeo.dispose();
        const bboxLineMat = new THREE.LineBasicMaterial({ color: 0xffaa00, linewidth: 1, transparent: true, opacity: 0.3 });
        group.add(new THREE.LineSegments(bboxEdges, bboxLineMat));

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
        const lineMaterial = new THREE.LineBasicMaterial({ color: 0x00d4ff, linewidth: 2 });
        mesh.add(new THREE.LineSegments(edges, lineMaterial));

        rootMeshOrGroup = mesh;
    }

    // Position (negate X: positive Game X = East = Three.js -X)
    rootMeshOrGroup.position.set(
        -obj.globalPosition.x,
        obj.globalPosition.y,
        obj.globalPosition.z
    );

    // Rotation (Unity left-handed -> Three.js right-handed: negate Y & Z)
    const quat = new THREE.Quaternion(
        obj.rotation.x,
        -obj.rotation.y,
        -obj.rotation.z,
        obj.rotation.w
    );
    rootMeshOrGroup.quaternion.copy(quat);

    rootMeshOrGroup.userData.objectData = obj;
    return rootMeshOrGroup;
}

/**
 * Rebuilds all 3D meshes in the scene (e.g. after object types load from server).
 */
export function refreshAllObjectMeshes() {
    const objs = window.sceneryObjects;
    if (!Array.isArray(objs) || objs.length === 0 || !window.scene) return;

    const selectedNames = new Set((window.selectedObjects || []).map(o => o.UniqueName));
    console.log(`[ObjectTypes] Refreshing 3D meshes for ${objs.length} objects...`);

    objs.forEach(obj => {
        const oldMesh = window.objectMeshes.get(obj.UniqueName);
        if (oldMesh) {
            window.scene.remove(oldMesh);
            disposeObjectMesh(oldMesh);
        }
        const newMesh = createObjectMesh(obj);
        if (selectedNames.has(obj.UniqueName)) {
            newMesh.traverse(child => {
                if (child.isMesh && child.material) {
                    child.material.emissiveIntensity = 0.8;
                    child.material.opacity = 1.0;
                }
            });
        }
        window.scene.add(newMesh);
        window.objectMeshes.set(obj.UniqueName, newMesh);
    });
}

/**
 * Creates a compass direction text sprite.
 */
export function createTextSprite(text) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    canvas.width = 512;
    canvas.height = 256;

    context.font = 'Bold 120px Arial';
    context.fillStyle = 'rgba(0, 212, 255, 0.3)';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(text, canvas.width / 2, canvas.height / 2);

    const texture = new THREE.Texture(canvas);
    texture.needsUpdate = true;

    const spriteMaterial = new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        opacity: 1.0,
        depthTest: false
    });

    const sprite = new THREE.Sprite(spriteMaterial);
    sprite.scale.set(5000, 2500, 1);
    return sprite;
}

export function addDirectionalLabels() {
    window.directionalLabels = {
        north: createTextSprite('NORTH'),
        south: createTextSprite('SOUTH'),
        east: createTextSprite('EAST'),
        west: createTextSprite('WEST')
    };

    window.scene.add(window.directionalLabels.north);
    window.scene.add(window.directionalLabels.south);
    window.scene.add(window.directionalLabels.east);
    window.scene.add(window.directionalLabels.west);

    updateDirectionalLabels();
}

export function updateDirectionalLabels() {
    if (!window.directionalLabels || !window.camera) return;

    const target = window.controls ? window.controls.target : new THREE.Vector3(0, 0, 0);
    const camDist = window.camera.position.distanceTo(target);

    const labelRadius = Math.max(800, Math.min(25000, camDist * 0.8));
    const labelScale = labelRadius * 0.4;
    const labelHeight = Math.max(10, target.y + labelRadius * 0.05);

    // NORTH (+Z), SOUTH (-Z), WEST (+X in Three.js = -X Game), EAST (-X in Three.js = +X Game)
    window.directionalLabels.north.position.set(target.x, labelHeight, target.z + labelRadius);
    window.directionalLabels.south.position.set(target.x, labelHeight, target.z - labelRadius);
    window.directionalLabels.west.position.set(target.x + labelRadius, labelHeight, target.z);
    window.directionalLabels.east.position.set(target.x - labelRadius, labelHeight, target.z);

    const scaleX = labelScale;
    const scaleY = labelScale * 0.5;
    window.directionalLabels.north.scale.set(scaleX, scaleY, 1);
    window.directionalLabels.south.scale.set(scaleX, scaleY, 1);
    window.directionalLabels.west.scale.set(scaleX, scaleY, 1);
    window.directionalLabels.east.scale.set(scaleX, scaleY, 1);
}

// Expose globally
window.createPartGeometry = createPartGeometry;
window.createObjectMesh = createObjectMesh;
window.disposeObjectMesh = disposeObjectMesh;
window.refreshAllObjectMeshes = refreshAllObjectMeshes;
window.createTextSprite = createTextSprite;
window.addDirectionalLabels = addDirectionalLabels;
window.updateDirectionalLabels = updateDirectionalLabels;
