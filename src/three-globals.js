import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';

// Attach to window for legacy scripts
window.THREE = THREE;
// We try to attach it, though module objects might be frozen. 
// If it fails, that's why we export it and use imports instead.
try {
    window.THREE.OrbitControls = OrbitControls;
    window.THREE.TransformControls = TransformControls;
} catch (e) {
    console.warn('[Viewer] Could not attach OrbitControls/TransformControls to THREE module object. Use exports instead.');
}

console.log('[Viewer] Three.js Globals Initialized');

export { THREE, OrbitControls, TransformControls };
