// Viewer Entry Point
import './three-globals.js';
import './style.css';

// Import local scripts in correct order (utilities first, then logic, then modals/main)
import './geometry-utils.js';
import './entity-name-service.js';
import './extender-utils.js';
import './extender-geometry.js';
import './extender-crud.js';
import './extender-actions.js';
import './platform-generator.js';
import './viewer-logic.js';
import './extender-main.js';
import './rename-group-modal.js';

console.log('[Viewer] UI Bundle Loaded');
