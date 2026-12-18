const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DEFAULT_GAME_EXE = 'e:\\SteamLibrary\\steamapps\\common\\Nuclear Option\\NuclearOption.exe';
const DEFAULT_REMOTE_PORT = 7779;
const MAX_REMOTE_REQUEST_BYTES = 2048;

const STATUS_CODES = {
    2000: 'Success',
    4000: 'BadRequest',
    4001: 'BadHeader',
    4002: 'BadLength',
    4003: 'JsonError',
    4004: 'UnknownCommand',
    4005: 'BadArguments',
    5000: 'InternalServerError',
    5001: 'CommandError',
    5002: 'ConfigError'
};

/**
 * Send a single command over Nuclear Option's ServerRemoteCommands TCP protocol.
 *
 * Wire format (verified from Assembly-CSharp.dll ServerRemoteCommands):
 *   Request:  [Int32LE byteLength][UTF-8 JSON: {"name": "...", "arguments": [...]}]
 *   Response: [Int32LE StatusCode][Int32LE bodyLength][UTF-8 JSON body if bodyLength > 0]
 *   One command per TCP connection; server closes socket after writing response.
 */
function sendRemoteCommand({ host = '127.0.0.1', port = DEFAULT_REMOTE_PORT, name, args = [], timeoutMs = 5000 }) {
    return new Promise((resolve, reject) => {
        const payload = JSON.stringify({ name, arguments: args });
        const payloadBuf = Buffer.from(payload, 'utf8');
        if (4 + payloadBuf.length > MAX_REMOTE_REQUEST_BYTES) {
            return reject(
                new Error(
                    `Remote command "${name}" request frame (${4 + payloadBuf.length} bytes) exceeds Nuclear Option's ` +
                    `${MAX_REMOTE_REQUEST_BYTES}-byte ServerRemoteCommands receive buffer.`
                )
            );
        }
        const frame = Buffer.allocUnsafe(4 + payloadBuf.length);
        frame.writeInt32LE(payloadBuf.length, 0);
        payloadBuf.copy(frame, 4);

        const socket = new net.Socket();
        const chunks = [];
        let settled = false;

        const finish = (err, res) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            if (err) reject(err);
            else resolve(res);
        };

        socket.setTimeout(timeoutMs);
        socket.on('timeout', () => finish(new Error(`Remote command "${name}" timed out after ${timeoutMs}ms`)));
        socket.on('error', (err) => finish(err));

        socket.on('data', (chunk) => {
            chunks.push(chunk);
        });

        socket.on('end', () => {
            const buf = Buffer.concat(chunks);
            if (buf.length < 8) {
                return finish(new Error(`Incomplete response header (${buf.length} bytes) for command "${name}"`));
            }
            const statusCode = buf.readInt32LE(0);
            const bodyLength = buf.readInt32LE(4);
            const bodyBuf = buf.subarray(8, 8 + bodyLength);
            const rawBody = bodyLength > 0 ? bodyBuf.toString('utf8') : '';
            let parsedBody = null;
            if (rawBody) {
                try {
                    parsedBody = JSON.parse(rawBody);
                } catch {
                    parsedBody = rawBody;
                }
            }
            finish(null, {
                ok: statusCode === 2000,
                statusCode,
                statusName: STATUS_CODES[statusCode] || `Unknown(${statusCode})`,
                body: parsedBody,
                rawBody
            });
        });

        socket.connect(port, host, () => {
            socket.write(frame);
        });
    });
}

/**
 * Manages a headless Nuclear Option dedicated server process with ServerRemoteCommands enabled.
 */
class HeadlessServerController {
    constructor(options = {}) {
        this.gameExe = options.gameExe || DEFAULT_GAME_EXE;
        this.host = options.host || '127.0.0.1';
        this.remotePort = options.remotePort || DEFAULT_REMOTE_PORT;
        this.proc = null;
        this.tempDir = null;
        this.logPath = null;
        this.configPath = null;
    }

    async start({
        missionDirectory,
        missionName = 'Escalation',
        missionGroup = 'BuiltIn',
        maxTime = 7200,
        serverName = 'NOME Headless Test Server',
        moddedServer = false,
        recordTacview = false,
        idleBypass = true,
        enablePlugin = true,
        extraArgs = [],
        readyTimeoutMs = 45000
    } = {}) {
        if (this.proc) {
            throw new Error('Headless server is already running.');
        }
        if (!fs.existsSync(this.gameExe)) {
            throw new Error(`NuclearOption.exe not found at: ${this.gameExe}`);
        }

        this.tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nome-no-headless-'));
        this.configPath = path.join(this.tempDir, 'DedicatedServerConfig.json');
        this.logPath = path.join(this.tempDir, 'server.log');

        const config = {
            MissionDirectory: missionDirectory || path.join(
                os.homedir(), 'AppData', 'LocalLow', 'Shockfront', 'NuclearOption', 'Missions'
            ),
            ModdedServer: moddedServer,
            ServerName: serverName,
            Port: { IsOverride: false, Value: 0 },
            QueryPort: { IsOverride: false, Value: 0 },
            Password: '',
            MaxPlayers: 16,
            NoPlayerStopTime: 300.0,
            RotationType: 0,
            MissionRotation: [
                {
                    Key: { Group: missionGroup, Name: missionName },
                    MaxTime: maxTime
                }
            ]
        };

        fs.writeFileSync(this.configPath, JSON.stringify(config, null, 2), 'utf8');

        const args = [
            '-batchmode',
            '-nographics',
            '-DedicatedServer', this.configPath,
            '-ServerRemoteCommands', String(this.remotePort),
            '-logFile', this.logPath
        ];
        if (enablePlugin) args.push('--doorstop-enabled', 'true');
        if (idleBypass) args.push('-IdleBypass');
        if (recordTacview) args.push('-RecordTacview');
        if (Array.isArray(extraArgs) && extraArgs.length) args.push(...extraArgs);

        this.proc = spawn(this.gameExe, args, {
            cwd: path.dirname(this.gameExe),
            stdio: 'ignore',
            windowsHide: true
        });

        let exitedEarly = null;
        this.proc.once('exit', (code, signal) => {
            exitedEarly = { code, signal };
            this.proc = null;
        });

        // Poll get-server-id until ServerRemoteCommands is listening
        const deadline = Date.now() + readyTimeoutMs;
        let lastErr = null;
        while (Date.now() < deadline) {
            if (exitedEarly) {
                throw new Error(
                    `NuclearOption.exe exited early (code=${exitedEarly.code}, signal=${exitedEarly.signal}). Check log: ${this.logPath}`
                );
            }
            try {
                const res = await this.command('get-server-id', [], 2000);
                if (res.ok) {
                    return {
                        pid: this.proc ? this.proc.pid : null,
                        remotePort: this.remotePort,
                        configPath: this.configPath,
                        logPath: this.logPath,
                        serverId: res.body
                    };
                }
            } catch (err) {
                lastErr = err;
            }
            await new Promise((r) => setTimeout(r, 1000));
        }

        await this.stop();
        throw new Error(
            `Timed out waiting for ServerRemoteCommands on ${this.host}:${this.remotePort} after ${readyTimeoutMs}ms. ` +
            `Last error: ${lastErr ? lastErr.message : 'none'}. Log: ${this.logPath}`
        );
    }

    command(name, args = [], timeoutMs = 5000) {
        return sendRemoteCommand({
            host: this.host,
            port: this.remotePort,
            name,
            args,
            timeoutMs
        });
    }

    readLogTail(maxChars = 4000) {
        if (!this.logPath || !fs.existsSync(this.logPath)) return '';
        const text = fs.readFileSync(this.logPath, 'utf8');
        return text.length > maxChars ? text.slice(-maxChars) : text;
    }

    async stop({ cleanupTemp = false, keepLogs = false, logsDir = null } = {}) {
        if (this.proc) {
            const p = this.proc;
            this.proc = null;
            await new Promise((resolve) => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    resolve();
                };
                p.once('exit', finish);
                try {
                    p.kill();
                } catch {
                    finish();
                }
                setTimeout(finish, 5000);
            });
        }
        let savedLogPath = null;
        if (keepLogs && this.logPath && fs.existsSync(this.logPath)) {
            try {
                const targetDir = logsDir ? path.resolve(logsDir) : path.resolve(__dirname, '..', 'logs');
                fs.mkdirSync(targetDir, { recursive: true });
                const stamp = new Date().toISOString().replace(/[:.]/g, '-');
                savedLogPath = path.join(targetDir, `headless-${stamp}.log`);
                fs.copyFileSync(this.logPath, savedLogPath);
            } catch {
                savedLogPath = null;
            }
        }
        if (cleanupTemp && this.tempDir && fs.existsSync(this.tempDir)) {
            fs.rmSync(this.tempDir, { recursive: true, force: true });
        }
        return { savedLogPath };
    }
}

/**
 * Safely upgrade a legacy (V1..V5) Nuclear Option mission JSON file to V6 using
 * NuclearOption.exe's built-in "-upgradeMission <inPath> <outPath>" headless CLI command.
 */
async function upgradeMissionToV6({
    inputPath,
    outputPath,
    inPlace = false,
    gameExe = DEFAULT_GAME_EXE,
    timeoutMs = 60000
} = {}) {
    if (!inputPath) {
        throw new Error('inputPath is required for upgradeMissionToV6.');
    }
    const resolvedIn = path.resolve(inputPath);
    if (!fs.existsSync(resolvedIn)) {
        throw new Error(`Input mission file not found: ${resolvedIn}`);
    }
    if (!fs.existsSync(gameExe)) {
        throw new Error(`NuclearOption.exe not found at: ${gameExe}`);
    }

    const beforeParsed = JSON.parse(fs.readFileSync(resolvedIn, 'utf8'));
    const previousJsonVersion = beforeParsed.JsonVersion ?? null;

    const baseName = path.basename(resolvedIn, '.json');
    let resolvedOut;
    if (outputPath) {
        resolvedOut = path.resolve(outputPath);
    } else if (inPlace) {
        resolvedOut = resolvedIn;
    } else {
        const parentRoot = path.basename(path.dirname(resolvedIn)).toLowerCase() === baseName.toLowerCase()
            ? path.dirname(path.dirname(resolvedIn))
            : path.dirname(resolvedIn);
        const v6Name = `${baseName}_V6`;
        resolvedOut = path.join(parentRoot, v6Name, `${v6Name}.json`);
    }

    let backupPath = null;
    if (resolvedOut.toLowerCase() === resolvedIn.toLowerCase()) {
        backupPath = `${resolvedIn}.pre-v6-upgrade.${Date.now()}.bak.json`;
        fs.copyFileSync(resolvedIn, backupPath);
    } else {
        fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    }

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nome-no-upgrade-'));
    const logPath = path.join(tempDir, 'upgrade.log');

    try {
        const args = [
            '-batchmode',
            '-nographics',
            '--doorstop-enabled', 'false',
            '-upgradeMission', resolvedIn, resolvedOut,
            '-logFile', logPath
        ];

        const exitCode = await new Promise((resolve, reject) => {
            const proc = spawn(gameExe, args, {
                cwd: path.dirname(gameExe),
                stdio: 'ignore',
                windowsHide: true
            });
            let finished = false;
            const timer = setTimeout(() => {
                if (finished) return;
                finished = true;
                try { proc.kill(); } catch {}
                reject(new Error(`NuclearOption.exe -upgradeMission timed out after ${timeoutMs}ms`));
            }, timeoutMs);

            proc.once('error', (err) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                reject(err);
            });
            proc.once('exit', (code) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                resolve(code);
            });
        });

        const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
        if (!fs.existsSync(resolvedOut)) {
            throw new Error(
                `Upgrade process exited (code=${exitCode}) without producing output file ${resolvedOut}.\n` +
                `Log tail:\n${logText.slice(-2000)}`
            );
        }

        const afterParsed = JSON.parse(fs.readFileSync(resolvedOut, 'utf8'));
        if (afterParsed.JsonVersion !== 6) {
            throw new Error(
                `Output mission JsonVersion is ${afterParsed.JsonVersion ?? 'null'} (expected 6).\n` +
                `Log tail:\n${logText.slice(-2000)}`
            );
        }

        const outBaseName = path.basename(resolvedOut, '.json');
        const metaPath = path.join(path.dirname(resolvedOut), 'meta.json');
        if (!fs.existsSync(metaPath)) {
            fs.writeFileSync(metaPath, JSON.stringify({ FileName: outBaseName }), 'utf8');
        }

        return {
            upgraded: true,
            exitCode,
            inputPath: resolvedIn,
            outputPath: resolvedOut,
            backupPath,
            metaPath,
            previousJsonVersion,
            newJsonVersion: afterParsed.JsonVersion
        };
    } finally {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
    }
}

module.exports = {
    sendRemoteCommand,
    HeadlessServerController,
    upgradeMissionToV6,
    STATUS_CODES,
    DEFAULT_GAME_EXE,
    DEFAULT_REMOTE_PORT,
    MAX_REMOTE_REQUEST_BYTES
};
