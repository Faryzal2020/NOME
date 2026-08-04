// test-drag-vs-click.js - Verify distinct handling of [press LMB -> drag -> release LMB] vs [press LMB -> release LMB]

const assert = require('assert');

// Mock window environment
global.window = {
    canvasMouseDownPos: null,
    isDraggingViewport: false,
    wasDraggingViewport: false,
    wasJustDraggingGizmo: false,
    mouse: { x: 0, y: 0 },
    camera: {},
    directionArrows: [],
    objectMeshes: new Map(),
    selectObject: function(obj, addMulti) {
        this.selectedObject = obj;
    },
    selectedObject: null
};

// Simulated OrbitControls listener logic
let isOrbiting = false;
function onOrbitStart() {
    isOrbiting = true;
}
function onOrbitChange() {
    if (isOrbiting) {
        global.window.isDraggingViewport = true;
    }
}
function onOrbitEnd() {
    if (global.window.isDraggingViewport) {
        global.window.wasDraggingViewport = true;
    }
    isOrbiting = false;
}

// Simulated pointer handlers
function handleCanvasDown(e) {
    global.window.canvasMouseDownPos = { x: e.clientX, y: e.clientY };
    global.window.isDraggingViewport = false;
    global.window.wasDraggingViewport = false;
}

function handleCanvasMove(e) {
    if (global.window.canvasMouseDownPos) {
        const dx = e.clientX - global.window.canvasMouseDownPos.x;
        const dy = e.clientY - global.window.canvasMouseDownPos.y;
        if (Math.sqrt(dx * dx + dy * dy) > 4) {
            global.window.isDraggingViewport = true;
        }
    }
}

// Simulated click handler guard logic
function processCanvasClick(event, onSelectCallback) {
    const startX = global.window.canvasMouseDownPos ? global.window.canvasMouseDownPos.x : event.clientX;
    const startY = global.window.canvasMouseDownPos ? global.window.canvasMouseDownPos.y : event.clientY;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    const dragDistance = Math.sqrt(dx * dx + dy * dy);

    if (global.window.isDraggingViewport || global.window.wasDraggingViewport || dragDistance > 4) {
        global.window.isDraggingViewport = false;
        global.window.wasDraggingViewport = false;
        return 'IGNORED_DRAG';
    }

    onSelectCallback();
    return 'PROCESSED_CLICK';
}

console.log('=== RUNNING DRAG VS CLICK SEPARATION TESTS ===\n');

// Test Case 1: Pure Click (press LMB -> release LMB without drag)
console.log('Test 1: Pure Click (no mouse move, no camera rotation)');
handleCanvasDown({ clientX: 100, clientY: 100 });
onOrbitStart();
onOrbitEnd();
let selectCalled = false;
let result = processCanvasClick({ clientX: 100, clientY: 100 }, () => { selectCalled = true; });
assert.strictEqual(result, 'PROCESSED_CLICK', 'Pure click should be processed as click');
assert.strictEqual(selectCalled, true, 'Selection callback should be executed');
console.log('✅ Test 1 Passed: Pure click processed correctly.');

// Test Case 2: Mouse Movement Drag (press LMB -> drag > 4px -> release LMB)
console.log('\nTest 2: Mouse Movement Drag (press LMB -> move 50px -> release LMB)');
handleCanvasDown({ clientX: 100, clientY: 100 });
onOrbitStart();
handleCanvasMove({ clientX: 150, clientY: 120 });
onOrbitChange();
onOrbitEnd();
selectCalled = false;
result = processCanvasClick({ clientX: 150, clientY: 120 }, () => { selectCalled = true; });
assert.strictEqual(result, 'IGNORED_DRAG', 'Drag should ignore click handling');
assert.strictEqual(selectCalled, false, 'Selection callback should NOT be executed on drag');
console.log('✅ Test 2 Passed: Drag operation suppressed click/selection as expected.');

// Test Case 3: Orbit Controls Rotation without pointermove (e.g. pointer capture camera change)
console.log('\nTest 3: Camera Orbit Rotation without pointermove event');
handleCanvasDown({ clientX: 200, clientY: 200 });
onOrbitStart();
onOrbitChange(); // OrbitControls rotated camera view
onOrbitEnd();
selectCalled = false;
result = processCanvasClick({ clientX: 205, clientY: 205 }, () => { selectCalled = true; });
assert.strictEqual(result, 'IGNORED_DRAG', 'OrbitControls view change should suppress click');
assert.strictEqual(selectCalled, false, 'Selection callback should NOT be executed after view rotation');
console.log('✅ Test 3 Passed: Orbit view rotation correctly suppressed click/selection.');

// Test Case 4: Subsequent Click after Drag
console.log('\nTest 4: Subsequent Click after a Drag operation');
handleCanvasDown({ clientX: 300, clientY: 300 });
onOrbitStart();
onOrbitEnd();
selectCalled = false;
result = processCanvasClick({ clientX: 300, clientY: 300 }, () => { selectCalled = true; });
assert.strictEqual(result, 'PROCESSED_CLICK', 'Subsequent click after drag should be processed normally');
assert.strictEqual(selectCalled, true, 'Selection callback executed for subsequent click');
console.log('✅ Test 4 Passed: Normal click works after prior drag.');

console.log('\n🎉 ALL DRAG VS CLICK SEPARATION TESTS PASSED SUCCESSFULLY!');
