// Editor Entry Point
import './style.css';

// Pre-import global dependencies if any (e.g. D3 is loaded via CDN currently)
// If we want to move D3 to npm later, we can.

// Import scripts in correct order to maintain global dependencies
import '../public/js/state-manager.js';
import '../public/js/api-client.js';
import './geometry-utils.js';
import '../public/js/objective-editor.js';
import '../public/js/outcome-editor.js';
import '../public/js/relationship-graph.js';
import '../public/js/app.js';
import '../public/js/validator.js';

console.log('[Editor] UI Bundle Loaded');
