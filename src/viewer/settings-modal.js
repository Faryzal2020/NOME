// src/viewer/settings-modal.js - Settings modal (mission file path, base folder path, mission dropdown)

export async function openSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (!modal) return;
    modal.classList.add('active');

    const messageContainer = document.getElementById('settings-message-container');
    if (messageContainer) messageContainer.innerHTML = '';

    try {
        const [pathRes, baseRes] = await Promise.all([
            fetch('/api/mission/path'),
            fetch('/api/missions/base-path')
        ]);

        if (pathRes.ok) {
            const data = await pathRes.json();
            const currentPathDisplay = document.getElementById('current-path-display');
            if (currentPathDisplay) currentPathDisplay.textContent = data.path || '';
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

export function closeSettingsModal() {
    const modal = document.getElementById('settings-modal');
    if (modal) modal.classList.remove('active');
}

export async function updateMissionPath() {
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
            headers: { 'Content-Type': 'application/json' },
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
            setTimeout(() => location.reload(), 500);
        } else if (messageContainer) {
            messageContainer.innerHTML = `<div class="error-message">${data.message || data.error || 'Failed to update path'}</div>`;
        }
    } catch (error) {
        console.error('Error updating mission path:', error);
        if (messageContainer) {
            messageContainer.innerHTML = '<div class="error-message">Error updating path. Please try again.</div>';
        }
    }
}

export async function applyFolderFolderPath() {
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
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: pathValue })
        });
        const data = await response.json();

        if (data.success || response.ok) {
            if (messageContainer) {
                messageContainer.innerHTML = '<div class="success-message">Mission base folder updated successfully! Reloading page...</div>';
            }
            setTimeout(() => location.reload(), 500);
        } else if (messageContainer) {
            messageContainer.innerHTML = `<div class="error-message">${data.error || data.message || 'Failed to update folder'}</div>`;
        }
    } catch (error) {
        console.error('Error applying folder path:', error);
        if (messageContainer) {
            messageContainer.innerHTML = '<div class="error-message">Error updating folder path. Please try again.</div>';
        }
    }
}

let settingsInitialized = false;
export function initSettingsModal() {
    if (settingsInitialized) return;
    settingsInitialized = true;

    const settingsBtn = document.getElementById('settings-btn');
    if (settingsBtn) {
        settingsBtn.addEventListener('click', openSettingsModal);
    }

    const settingsModal = document.getElementById('settings-modal');
    if (settingsModal) {
        settingsModal.addEventListener('click', (e) => {
            if (e.target === settingsModal) closeSettingsModal();
        });
    }
}

// Expose globally
window.openSettingsModal = openSettingsModal;
window.closeSettingsModal = closeSettingsModal;
window.updateMissionPath = updateMissionPath;
window.applyFolderFolderPath = applyFolderFolderPath;
window.initSettingsModal = initSettingsModal;
