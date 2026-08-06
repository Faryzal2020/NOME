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

            const contentType = response.headers.get('content-type') || '';
            if (!contentType.includes('application/json')) {
                const text = await response.text();
                throw new Error(`Server returned HTML instead of JSON (${response.status}). Please restart your server process (npm run start/dev) to pick up new API routes.`);
            }

            const data = await response.json();

            if (!response.ok) {
                throw new Error(data.error || 'Request failed');
            }

            return data;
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
            })
        });
    }

    // ========== Loadout Operations ==========

    async getAircraftLoadouts(aircraftType) {
        return this.request(`/api/loadout/${encodeURIComponent(aircraftType)}`);
    }

    async saveAircraftLoadout(aircraftType, LoadoutName, Selected) {
        return this.request(`/api/loadout/${encodeURIComponent(aircraftType)}`, {
            method: 'POST',
            body: JSON.stringify({ LoadoutName, Selected })
        });
    }
}

// Create global API client instance
window.api = new APIClient();
