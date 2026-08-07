import { THREE } from './three-globals.js';

// extender-geometry.js - Arrow visualization and geometric calculations

/**
 * Create text sprite for directional labels
 * @param {string} text - Label text
 * @param {number} scale - Visual scale of the sprite
 * @returns {THREE.Sprite}
 */
function createTextSpriteLocal(text, scale = 20) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    canvas.width = 256;
    canvas.height = 128;

    // Set font
    context.font = 'Bold 60px Arial';
    context.fillStyle = 'rgba(255, 255, 255, 0.9)'; // Near opaque white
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
        opacity: 0.9,
        depthTest: false
    });

    // Create sprite
    const sprite = new THREE.Sprite(spriteMaterial);
    sprite.scale.set(scale, scale / 2, 1); // Width, height

    return sprite;
}

/**
 * Creates 6 directional arrows for the selected object
 * Arrows point in ±X, ±Y, ±Z directions relative to object's rotation
 * @param {Object} object - The selected scene object
 * @param {Object} objectType - Object type definition with dimensions
 * @returns {Array} Array of Three.js objects (ArrowHelpers and Sprites)
 */
function createDirectionalArrows(object, objectType) {
    const objects = [];
    const dimensions = objectType || { x: 10, y: 10, z: 10 };

    // Arrow configuration
    const arrowLength = 30; // Visual length of arrow
    const arrowHeadLength = 5;
    const arrowHeadWidth = 3;

    // Get object's quaternion
    const quat = new THREE.Quaternion(
        object.rotation.x,
        -object.rotation.y,  // Negate Y for Three.js
        -object.rotation.z,  // Negate Z for Three.js  
        object.rotation.w
    );

    // Define 6 directions in local space
    // Note: Three.js X is negated relative to game space (-gameX = threeX).
    // So Game +X (RIGHT/East) corresponds to Three.js -X (-1, 0, 0)
    // and Game -X (LEFT/West) corresponds to Three.js +X (1, 0, 0).
    const directions = [
        { dir: new THREE.Vector3(-1, 0, 0), axis: 'x', sign: 1, color: 0xff0000, label: 'RIGHT' },  // +X (red, game +X = Three.js -X)
        { dir: new THREE.Vector3(1, 0, 0), axis: 'x', sign: -1, color: 0xff0000, label: 'LEFT' },   // -X (red, game -X = Three.js +X)
        { dir: new THREE.Vector3(0, 1, 0), axis: 'y', sign: 1, color: 0x00ff00, label: 'UP' },      // +Y (green)
        { dir: new THREE.Vector3(0, -1, 0), axis: 'y', sign: -1, color: 0x00ff00, label: 'DOWN' },  // -Y (green)
        { dir: new THREE.Vector3(0, 0, 1), axis: 'z', sign: 1, color: 0x0000ff, label: 'FRONT' },   // +Z (blue)
        { dir: new THREE.Vector3(0, 0, -1), axis: 'z', sign: -1, color: 0x0000ff, label: 'BACK' }   // -Z (blue)
    ];

    directions.forEach(({ dir, axis, sign, color, label }) => {
        // Rotate direction by object's rotation
        const worldDir = dir.clone().applyQuaternion(quat).normalize();

        // Calculate offset from object center to surface
        const offset = dimensions[axis] / 2;
        const startPos = dir.clone().multiplyScalar(offset).applyQuaternion(quat);

        // Create arrow
        const arrow = new THREE.ArrowHelper(
            worldDir,
            new THREE.Vector3(
                -object.globalPosition.x + startPos.x,  // Negate X for Three.js
                object.globalPosition.y + startPos.y,
                object.globalPosition.z + startPos.z
            ),
            arrowLength,
            color,
            arrowHeadLength,
            arrowHeadWidth
        );

        // Store metadata
        arrow.userData = {
            direction: `${sign > 0 ? '+' : '-'}${axis.toUpperCase()}`,
            axis: axis,
            sign: sign,
            objectUniqueName: object.UniqueName
        };

        objects.push(arrow);

        // Create label sprite
        const sprite = createTextSpriteLocal(label, 20);
        const labelPos = dir.clone().multiplyScalar(offset + arrowLength + 5).applyQuaternion(quat);
        sprite.position.set(
            -object.globalPosition.x + labelPos.x,
            object.globalPosition.y + labelPos.y,
            object.globalPosition.z + labelPos.z
        );
        objects.push(sprite);
    });

    return objects;
}

/**
 * Calculates the new position for a duplicated object
 * @param {Object} sourceObject - Source object data
 * @param {string} direction - Direction like "+X", "-Y", etc.
 * @param {Object} dimensions - Object dimensions {x, y, z}
 * @returns {Object} New position {x, y, z}
 */
function calculateDuplicatePosition(sourceObject, direction, dimensions) {
    const axis = direction.slice(1).toLowerCase(); // "X" -> "x"
    const sign = direction[0] === '+' ? 1 : -1;
    const distance = dimensions[axis];

    // Create offset in local space
    const offsetLocal = new THREE.Vector3(0, 0, 0);

    // FIX: Only X axis is negated in the view (scenery_viewer.html), so we invert X direction.
    // Y and Z are mapped 1:1, so they should use the original sign.
    if (axis === 'x') {
        offsetLocal[axis] = -sign * distance;
    } else {
        offsetLocal[axis] = sign * distance;
    }

    // Apply object's rotation to offset
    const quat = new THREE.Quaternion(
        sourceObject.rotation.x,
        sourceObject.rotation.y,
        sourceObject.rotation.z,
        sourceObject.rotation.w
    );
    const offsetWorld = offsetLocal.applyQuaternion(quat);

    // Calculate new position
    return {
        x: sourceObject.globalPosition.x + offsetWorld.x,
        y: sourceObject.globalPosition.y + offsetWorld.y,
        z: sourceObject.globalPosition.z + offsetWorld.z
    };
}

/**
 * Removes all directional arrows and labels from the scene
 * @param {THREE.Scene} scene - The Three.js scene
 * @param {Array} arrows - Array of objects (ArrowHelper or Sprite) to remove
 */
function removeDirectionalArrows(scene, arrows) {
    if (!Array.isArray(arrows) || !scene) return;
    arrows.forEach(obj => {
        scene.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
            if (Array.isArray(obj.material)) {
                obj.material.forEach(m => {
                    if (m.map) m.map.dispose();
                    m.dispose();
                });
            } else {
                if (obj.material.map) obj.material.map.dispose();
                obj.material.dispose();
            }
        }
        // Special handling for ArrowHelper components
        if (obj.line) {
            if (obj.line.geometry) obj.line.geometry.dispose();
            if (obj.line.material) obj.line.material.dispose();
        }
        if (obj.cone) {
            if (obj.cone.geometry) obj.cone.geometry.dispose();
            if (obj.cone.material) obj.cone.material.dispose();
        }
    });
    arrows.length = 0; // Clear array
}

window.createTextSpriteLocal = createTextSpriteLocal;
window.createDirectionalArrows = createDirectionalArrows;
window.calculateDuplicatePosition = calculateDuplicatePosition;
window.removeDirectionalArrows = removeDirectionalArrows;
