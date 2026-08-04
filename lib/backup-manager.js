const fs = require('fs').promises;
const path = require('path');

/**
 * Backup Manager - Handles automatic backups with transaction logging
 */
class BackupManager {
    constructor(backupDir) {
        this.backupDir = backupDir;
        this.transactionLogPath = path.join(backupDir, 'transaction_log.json');
        this.ensureBackupDir();
    }

    async ensureBackupDir() {
        try {
            await fs.mkdir(this.backupDir, { recursive: true });
        } catch (err) {
            console.error('Failed to create backup directory:', err);
        }
    }

    /**
     * Create a backup of the mission file
     */
    async createBackup(missionPath, changeDescription = '') {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const basename = path.basename(missionPath, path.extname(missionPath));
        const ext = path.extname(missionPath);
        const backupPath = path.join(this.backupDir, `${basename}_backup_${timestamp}${ext}`);

        try {
            await fs.copyFile(missionPath, backupPath);
            const stats = await fs.stat(backupPath);

            // Log transaction
            await this.logTransaction({
                timestamp: new Date().toISOString(),
                backupPath,
                changeDescription,
                fileSize: stats.size
            });

            return {
                success: true,
                backupPath,
                timestamp
            };
        } catch (err) {
            console.error('Backup failed:', err);
            return {
                success: false,
                error: err.message
            };
        }
    }

    /**
     * Log a transaction
     */
    async logTransaction(entry) {
        try {
            let log = [];
            try {
                const data = await fs.readFile(this.transactionLogPath, 'utf8');
                log = JSON.parse(data);
            } catch (err) {
                // File doesn't exist yet, start fresh
            }

            log.push(entry);

            // Keep only last 100 transactions
            if (log.length > 100) {
                log = log.slice(-100);
            }

            await fs.writeFile(this.transactionLogPath, JSON.stringify(log, null, 2));
        } catch (err) {
            console.error('Failed to log transaction:', err);
        }
    }

    /**
     * List all backups
     * @param {string} filterBasename - Optional basename to filter backups (e.g., 'MyMission')
     */
    async listBackups(filterBasename = '') {
        try {
            const files = await fs.readdir(this.backupDir);
            const backups = [];

            for (const file of files) {
                if (file.endsWith('.json') || file.endsWith('.JSON')) {
                    // Filter by basename if provided
                    if (filterBasename && !file.toLowerCase().startsWith(filterBasename.toLowerCase())) {
                        continue;
                    }

                    const filePath = path.join(this.backupDir, file);
                    const stats = await fs.stat(filePath);
                    backups.push({
                        name: file,
                        path: filePath,
                        size: stats.size,
                        modified: stats.mtime
                    });
                }
            }

            // Sort by modification time (newest first)
            backups.sort((a, b) => b.modified - a.modified);

            return backups;
        } catch (err) {
            console.error('Failed to list backups:', err);
            return [];
        }
    }

    /**
     * Restore from a backup
     */
    async restore(backupPath, targetPath) {
        try {
            // Validate backup exists
            await fs.access(backupPath);

            // Create a backup of current file before restoring
            await this.createBackup(targetPath, 'Pre-restore backup');

            // Restore the backup
            await fs.copyFile(backupPath, targetPath);

            await this.logTransaction({
                timestamp: new Date().toISOString(),
                action: 'restore',
                backupPath,
                targetPath
            });

            return { success: true };
        } catch (err) {
            console.error('Restore failed:', err);
            return {
                success: false,
                error: err.message
            };
        }
    }

    /**
     * Get transaction log
     */
    async getTransactionLog() {
        try {
            const data = await fs.readFile(this.transactionLogPath, 'utf8');
            return JSON.parse(data);
        } catch (err) {
            return [];
        }
    }
}

module.exports = BackupManager;
