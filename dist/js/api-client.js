/**
 * API Client - Handles all server communication
 */
class APIClient {
    constructor(baseURL = '') {
        this.baseURL = baseURL;
    }

    /**
     * Generic fetch wrapper
     */
    async request(endpoint, options = {}) {
        try {
            const response = await fetch(`${this.baseURL}${endpoint}`, {
                headers: {
                    'Content-Type': 'application/json',
                    ...options.headers
                },
                ...options
            });

            if (!response.ok) {
                const error = await response.json();
                throw new Error(error.error || 'Request failed');
            }

            return await response.json();
        } catch (err) {
            console.error(`API Error (${endpoint}):`, err);
            throw err;
        }
    }

    // ========== Mission Management ==========

    async loadMission() {
        return this.request('/api/mission/load');
    }

    async saveMission(mission, description = '') {
        return this.request('/api/mission/save', {
            method: 'POST',
            body: JSON.stringify({ mission, description })
        });
    }

    async getMissionInfo() {
        return this.request('/api/mission/info');
    }

    async getMissionPath() {
        return this.request('/api/mission/path');
    }

    async setMissionPath(path) {
        return this.request('/api/mission/path', {
            method: 'POST',
            body: JSON.stringify({ path })
        });
    }

    async listMissions() {
        return this.request('/api/missions/list');
    }

    async listBackups() {
        return this.request('/api/mission/backups');
    }

    async restoreBackup(filename) {
        return this.request(`/api/mission/restore/${filename}`, {
            method: 'POST'
        });
    }

    // ========== Entity Operations ==========

    async getEntities(filters = {}) {
        const params = new URLSearchParams();
        Object.keys(filters).forEach(key => {
            if (filters[key]) params.append(key, filters[key]);
        });

        const queryString = params.toString();
        return this.request(`/api/entities${queryString ? '?' + queryString : ''}`);
    }

    async searchEntities(query) {
        return this.request(`/api/entities/search?q=${encodeURIComponent(query)}`);
    }

    // ========== Objective/Outcome Operations ==========

    async getObjectives() {
        return this.request('/api/objectives');
    }

    async getOutcomes() {
        return this.request('/api/outcomes');
    }

    async getRelationships() {
        return this.request('/api/relationships');
    }

    async validate() {
        return this.request('/api/validate');
    }

    // ========== Bulk Operations ==========

    async bulkAssign(entities, targetId, targetType, completeOrder = null) {
        return this.request('/api/bulk/assign', {
            method: 'POST',
            body: JSON.stringify({
                entities,
                targetId,
                targetType,
                completeOrder
            })
        });
    }
}

// Create global API client instance
window.api = new APIClient();
