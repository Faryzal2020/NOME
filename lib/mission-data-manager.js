/**
 * Mission Data Manager - Server-side data management and indexing
 */
class MissionDataManager {
    constructor(mission) {
        this.mission = mission;
        this.indexes = this.buildIndexes();
    }

    buildIndexes() {
        const indexes = {
            entitiesByName: new Map(),
            entitiesByType: new Map(),
            entitiesByFaction: new Map(),
            entitiesByCategory: new Map(),
            objectivesByType: new Map(),
            outcomesByType: new Map(),
            assignedOutcomes: new Set(),
            orphanedOutcomes: new Set()
        };

        // Index entities from all categories
        const categories = ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery'];
        categories.forEach(category => {
            if (!this.mission[category]) return;

            this.mission[category].forEach(entity => {
                // By name
                indexes.entitiesByName.set(entity.UniqueName, { category, entity });

                // By type
                if (!indexes.entitiesByType.has(entity.type)) {
                    indexes.entitiesByType.set(entity.type, []);
                }
                indexes.entitiesByType.get(entity.type).push({ category, entity });

                // By faction
                const faction = entity.faction || 'Neutral';
                if (!indexes.entitiesByFaction.has(faction)) {
                    indexes.entitiesByFaction.set(faction, []);
                }
                indexes.entitiesByFaction.get(faction).push({ category, entity });

                // By category
                if (!indexes.entitiesByCategory.has(category)) {
                    indexes.entitiesByCategory.set(category, []);
                }
                indexes.entitiesByCategory.get(category).push(entity);
            });
        });

        // Index objectives and outcomes
        if (this.mission.objectives) {
            if (this.mission.objectives.Objectives) {
                this.mission.objectives.Objectives.forEach(obj => {
                    if (!indexes.objectivesByType.has(obj.TypeName)) {
                        indexes.objectivesByType.set(obj.TypeName, []);
                    }
                    indexes.objectivesByType.get(obj.TypeName).push(obj);

                    // Track assigned outcomes
                    if (obj.Outcomes) {
                        obj.Outcomes.forEach(outcomeName => {
                            indexes.assignedOutcomes.add(outcomeName);
                        });
                    }
                });
            }

            if (this.mission.objectives.Outcomes) {
                this.mission.objectives.Outcomes.forEach(out => {
                    if (!indexes.outcomesByType.has(out.TypeName)) {
                        indexes.outcomesByType.set(out.TypeName, []);
                    }
                    indexes.outcomesByType.get(out.TypeName).push(out);

                    // Track orphaned outcomes
                    if (!indexes.assignedOutcomes.has(out.UniqueName)) {
                        indexes.orphanedOutcomes.add(out.UniqueName);
                    }
                });
            }
        }

        return indexes;
    }

    /**
     * Query entities with filters
     */
    query(filters = {}) {
        let results = Array.from(this.indexes.entitiesByName.values());

        if (filters.category) {
            results = results.filter(r => r.category === filters.category);
        }

        if (filters.faction) {
            results = results.filter(r => (r.entity.faction || 'Neutral') === filters.faction);
        }

        if (filters.type) {
            results = results.filter(r => r.entity.type === filters.type);
        }

        if (filters.pattern) {
            const regex = new RegExp(filters.pattern, 'i');
            results = results.filter(r => regex.test(r.entity.UniqueName));
        }

        return results.map(r => ({ ...r.entity, category: r.category }));
    }

    /**
     * Get orphaned outcomes (not linked to any objective)
     */
    getOrphanedOutcomes() {
        return Array.from(this.indexes.orphanedOutcomes).map(name =>
            this.mission.objectives.Outcomes.find(o => o.UniqueName === name)
        );
    }

    /**
     * Get entity by unique name
     */
    getEntity(uniqueName) {
        const result = this.indexes.entitiesByName.get(uniqueName);
        return result ? result.entity : null;
    }

    /**
     * Validate the mission for logical and structural errors
     * @returns {Array} Array of error objects: { type, severity, message, details }
     */
    validate() {
        const errors = [];
        const entities = this.indexes.entitiesByName;

        // 1. Check for broken entity references in Objectives
        if (this.mission.objectives && this.mission.objectives.Objectives) {
            this.mission.objectives.Objectives.forEach(obj => {
                if (obj.Data) {
                    obj.Data.forEach((entry, idx) => {
                        if (entry.StringValue && entry.StringValue !== "" && !entities.has(entry.StringValue)) {
                            // Some specific string values are not entities (e.g. objective names in "CompleteOtherObjective")
                            if (obj.Type === 8) { // CompleteOtherObjective
                                const targetObj = this.mission.objectives.Objectives.find(o => o.UniqueName === entry.StringValue);
                                if (!targetObj) {
                                    errors.push({
                                        type: 'Objective Reference',
                                        severity: 'error',
                                        message: `Objective "${obj.UniqueName}" refers to non-existent objective "${entry.StringValue}"`,
                                        details: { objective: obj.UniqueName, index: idx }
                                    });
                                }
                            } else {
                                errors.push({
                                    type: 'Entity Reference',
                                    severity: 'error',
                                    message: `Objective "${obj.UniqueName}" refers to non-existent entity "${entry.StringValue}"`,
                                    details: { objective: obj.UniqueName, index: idx }
                                });
                            }
                        }
                    });
                }
            });
        }

        // 2. Check for broken entity references in Outcomes
        if (this.mission.objectives && this.mission.objectives.Outcomes) {
            this.mission.objectives.Outcomes.forEach(out => {
                if (out.Data) {
                    out.Data.forEach((entry, idx) => {
                        // Outcome types like "StartObjective" (Type 2) or "FailObjective" (Type 3) refer to Objective names
                        const objectiveTypes = [2, 3];
                        if (objectiveTypes.includes(out.Type)) {
                            const targetObj = this.mission.objectives.Objectives.find(o => o.UniqueName === entry.StringValue);
                            if (!targetObj) {
                                errors.push({
                                    type: 'Objective Reference',
                                    severity: 'error',
                                    message: `Outcome "${out.UniqueName}" refers to non-existent objective "${entry.StringValue}"`,
                                    details: { outcome: out.UniqueName, index: idx }
                                });
                            }
                        } else if (entry.StringValue && entry.StringValue !== "" && !entities.has(entry.StringValue)) {
                            errors.push({
                                type: 'Entity Reference',
                                severity: 'error',
                                message: `Outcome "${out.UniqueName}" refers to non-existent entity "${entry.StringValue}"`,
                                details: { outcome: out.UniqueName, index: idx }
                            });
                        }
                    });
                }
            });
        }

        // 3. Orphaned Outcomes (Warning)
        const orphaned = this.getOrphanedOutcomes();
        orphaned.forEach(out => {
            errors.push({
                type: 'Orphaned Outcome',
                severity: 'warning',
                message: `Outcome "${out.UniqueName}" is not triggered by any objective`,
                details: { outcome: out.UniqueName }
            });
        });

        // 4. Duplicate Names (Check across all categories)
        const allNames = new Map();
        const categories = ['aircraft', 'vehicles', 'ships', 'buildings', 'scenery'];
        categories.forEach(cat => {
            if (this.mission[cat]) {
                this.mission[cat].forEach(e => {
                    if (allNames.has(e.UniqueName)) {
                        errors.push({
                            type: 'Duplicate Name',
                            severity: 'critical',
                            message: `Duplicate UniqueName found: "${e.UniqueName}" in category ${cat}`,
                            details: { name: e.UniqueName, category: cat }
                        });
                    }
                    allNames.set(e.UniqueName, cat);
                });
            }
        });

        return errors;
    }

    getStats() {
        return {
            totalEntities: this.indexes.entitiesByName.size,
            byCategory: {
                aircraft: this.mission.aircraft?.length || 0,
                vehicles: this.mission.vehicles?.length || 0,
                ships: this.mission.ships?.length || 0,
                buildings: this.mission.buildings?.length || 0,
                scenery: this.mission.scenery?.length || 0
            },
            objectives: this.mission.objectives?.Objectives?.length || 0,
            outcomes: this.mission.objectives?.Outcomes?.length || 0,
            orphanedOutcomes: this.indexes.orphanedOutcomes.size
        };
    }
}

module.exports = MissionDataManager;
