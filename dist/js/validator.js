/**
 * Validator Logic for Mission Editor
 */

document.addEventListener('DOMContentLoaded', () => {
    const runValidationBtn = document.getElementById('btn-run-validation');
    if (runValidationBtn) {
        runValidationBtn.addEventListener('click', runValidation);
    }

    const fixDuplicatesBtn = document.getElementById('btn-fix-duplicates');
    if (fixDuplicatesBtn) {
        fixDuplicatesBtn.addEventListener('click', fixDuplicates);
    }
});

// Expose functions globally for use by app.js tab switching
window.runValidation = runValidation;
window.fixDuplicates = fixDuplicates;

async function runValidation() {
    const btn = document.getElementById('btn-run-validation');
    const resultsContainer = document.getElementById('validation-results');

    if (!btn || !resultsContainer) return;

    try {
        btn.disabled = true;
        btn.innerHTML = '<div class="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin inline-block mr-2"></div>Validating...';

        resultsContainer.innerHTML = '<div class="text-text-secondary text-center py-8">Running validation on server...</div>';

        const data = await window.api.validate();

        if (data.error) {
            throw new Error(data.error);
        }

        renderValidationResults(data.errors);

        // Show or hide the Fix Duplicates button based on results
        const fixBtn = document.getElementById('btn-fix-duplicates');
        if (fixBtn) {
            const hasDuplicates = data.errors && data.errors.some(e => e.type === 'Duplicate Name');
            if (hasDuplicates) {
                fixBtn.classList.remove('hidden');
            } else {
                fixBtn.classList.add('hidden');
            }
        }

    } catch (err) {
        console.error('Validation failed:', err);
        resultsContainer.innerHTML = `
            <div class="p-4 mb-3 rounded bg-state-error bg-opacity-20 border border-state-error text-white">
                <div class="font-bold mb-1">Failed to run validation</div>
                <div class="text-sm">${err.message}</div>
            </div>
        `;
    } finally {
        btn.disabled = false;
        btn.innerHTML = '▶ Run Validation';
    }
}

function renderValidationResults(errors) {
    const container = document.getElementById('validation-results');

    if (!errors || errors.length === 0) {
        container.innerHTML = `
            <div class="p-6 text-center text-entity-objective border border-gray-700 bg-bg-secondary rounded">
                <div class="text-3xl mb-2">✅</div>
                <div class="text-lg font-bold">No Issues Found</div>
                <div class="text-sm">The mission data is structurally valid.</div>
            </div>
        `;
        return;
    }

    // Sort by severity (critical -> error -> warning)
    const severityOrder = { critical: 0, error: 1, warning: 2 };
    errors.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

    const stats = {
        critical: errors.filter(e => e.severity === 'critical').length,
        error: errors.filter(e => e.severity === 'error').length,
        warning: errors.filter(e => e.severity === 'warning').length
    };

    let html = `
        <div class="mb-4 flex gap-4 text-sm font-semibold">
            ${stats.critical > 0 ? `<div class="text-red-500">${stats.critical} Critical</div>` : ''}
            ${stats.error > 0 ? `<div class="text-orange-500">${stats.error} Errors</div>` : ''}
            ${stats.warning > 0 ? `<div class="text-yellow-500">${stats.warning} Warnings</div>` : ''}
            <div class="text-text-secondary">Total: ${errors.length} issues</div>
        </div>
        <div class="space-y-2">
    `;

    errors.forEach(error => {
        const colors = {
            critical: 'border-red-500 bg-red-900 bg-opacity-20',
            error: 'border-orange-500 bg-orange-900 bg-opacity-20',
            warning: 'border-yellow-500 bg-yellow-900 bg-opacity-20'
        };

        const icons = {
            critical: '🚨',
            error: '❌',
            warning: '⚠️'
        };

        const colorClass = colors[error.severity] || 'border-gray-500 bg-gray-800';
        const icon = icons[error.severity] || 'ℹ️';

        let detailsHtml = '';
        if (error.details) {
            detailsHtml = `<div class="mt-2 text-xs opacity-75 hidden group-hover:block transition-all">
                ${JSON.stringify(error.details, null, 2)}
            </div>`;
        }

        html += `
            <div class="p-3 rounded border-l-4 ${colorClass} group">
                <div class="flex items-start gap-3">
                    <div class="text-lg leading-none">${icon}</div>
                    <div>
                        <div class="font-bold text-sm mb-1 uppercase tracking-wider opacity-90">${error.type}</div>
                        <div class="text-white">${error.message}</div>
                        ${detailsHtml}
                    </div>
                </div>
            </div>
        `;
    });

    html += `</div>`;
    container.innerHTML = html;
}

async function fixDuplicates() {
    const btn = document.getElementById('btn-fix-duplicates');
    if (!btn) return;

    if (!confirm('This will automatically rename all duplicate objects and save the mission. A backup will be created. Proceed?')) {
        return;
    }

    try {
        btn.disabled = true;
        btn.innerHTML = '<div class="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin inline-block mr-2"></div>Fixing...';

        const data = await window.api.request('/api/fix-duplicates', { method: 'POST' });

        if (data.error) throw new Error(data.error);

        // Uses showNotification from app.js
        if (typeof window.showNotification === 'function') {
            window.showNotification(`Successfully fixed ${data.fixedCount} duplicate names!`, 'success');
        }

        // Reload mission data globally to reflect changes in memory
        if (typeof window.loadMission === 'function') {
            await window.loadMission();
        }

        // Re-run validation to confirm
        runValidation();

    } catch (err) {
        console.error('Failed to fix duplicates:', err);
        if (typeof window.showNotification === 'function') {
            window.showNotification('Failed to auto-fix: ' + err.message, 'error');
        }
    } finally {
        btn.disabled = false;
        btn.innerHTML = '🔧 Auto-Fix Duplicates';
    }
}
