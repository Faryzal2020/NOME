// src/viewer/modals/modal-styles.js - Shared modal styles & non-blocking toast notifications

export function injectModalStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById('rename-group-modal-styles')) return;

    const styles = document.createElement('style');
    styles.id = 'rename-group-modal-styles';
    styles.textContent = `
        .rename-modal {
            display: none;
            position: fixed;
            top: 0;
            left: 0;
            width: 100vw;
            height: 100vh;
            background: rgba(0, 0, 0, 0.85);
            justify-content: center;
            align-items: center;
            z-index: 10000;
            backdrop-filter: blur(5px);
        }
        .rename-modal-content {
            background: linear-gradient(180deg, #1a1a2e 0%, #16213e 100%);
            border: 2px solid #00d4ff;
            border-radius: 12px;
            width: 520px;
            max-width: 92vw;
            box-shadow: 0 10px 50px rgba(0, 212, 255, 0.3);
        }
        .rename-modal-header {
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 18px 24px;
            border-bottom: 2px solid #0f3460;
            background: linear-gradient(135deg, #0f3460 0%, #16213e 100%);
        }
        .rename-modal-header h3 {
            color: #00d4ff;
            font-size: 18px;
            margin: 0;
            text-transform: uppercase;
            letter-spacing: 1px;
        }
        .rename-modal-close {
            background: none;
            border: none;
            color: #00d4ff;
            font-size: 32px;
            cursor: pointer;
            padding: 0;
            width: 32px;
            height: 32px;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.3s;
        }
        .rename-modal-close:hover {
            color: #ff5555;
            transform: rotate(90deg);
        }
        .rename-modal-body {
            padding: 22px 25px;
        }
        .rename-current-group {
            margin-bottom: 20px;
        }
        .rename-current-group label {
            display: block;
            font-size: 12px;
            color: #6a8caf;
            margin-bottom: 6px;
            font-weight: 500;
        }
        .rename-current-value {
            padding: 10px 14px;
            background: rgba(0, 212, 255, 0.1);
            border: 1px solid #0f3460;
            border-radius: 6px;
            color: #00d4ff;
            font-family: 'Courier New', monospace;
            font-size: 15px;
            font-weight: 600;
        }
        .rename-input-section {
            margin-bottom: 20px;
        }
        .rename-input-section label {
            display: block;
            font-size: 13px;
            color: #6a8caf;
            margin-bottom: 8px;
            font-weight: 500;
        }
        .rename-input-wrapper {
            position: relative;
            display: flex;
            align-items: center;
        }
        .rename-prefix {
            position: absolute;
            left: 12px;
            color: #00d4ff;
            font-family: 'Courier New', monospace;
            font-size: 16px;
            font-weight: 600;
            pointer-events: none;
        }
        #rename-group-input, #change-group-new-input {
            width: 100%;
            padding: 10px 12px 10px 35px;
            background: rgba(0, 212, 255, 0.1);
            border: 2px solid #0f3460;
            border-radius: 6px;
            color: #e0e0e0;
            font-size: 15px;
            font-family: 'Courier New', monospace;
            outline: none;
            transition: all 0.3s;
        }
        #rename-group-input:focus, #change-group-new-input:focus {
            border-color: #00d4ff;
            background: rgba(0, 212, 255, 0.15);
            box-shadow: 0 0 10px rgba(0, 212, 255, 0.2);
        }
        .rename-hint {
            font-size: 11px;
            color: #6a8caf;
            margin-top: 6px;
            font-style: italic;
        }
        .rename-validation-message {
            min-height: 24px;
            font-size: 13px;
            margin-bottom: 15px;
            padding: 8px 12px;
            border-radius: 4px;
            transition: all 0.3s;
        }
        .rename-validation-message.success {
            color: #00ff88;
            background: rgba(0, 255, 136, 0.1);
            border: 1px solid #00ff88;
        }
        .rename-validation-message.error {
            color: #ff5555;
            background: rgba(255, 85, 85, 0.1);
            border: 1px solid #ff5555;
        }
        .rename-button-group {
            display: flex;
            gap: 12px;
        }
        .rename-btn {
            flex: 1;
            padding: 12px 20px;
            border: none;
            border-radius: 6px;
            font-size: 14px;
            font-weight: 600;
            cursor: pointer;
            text-transform: uppercase;
            letter-spacing: 0.5px;
            transition: all 0.3s;
        }
        .rename-check-btn {
            background: linear-gradient(135deg, #6a8caf 0%, #4a6a8f 100%);
            color: #fff;
        }
        .rename-check-btn:hover:not(:disabled) {
            background: linear-gradient(135deg, #7a9cbf 0%, #5a7a9f 100%);
            transform: translateY(-2px);
            box-shadow: 0 5px 15px rgba(106, 140, 175, 0.4);
        }
        .rename-save-btn {
            background: linear-gradient(135deg, #00d4ff 0%, #0098c8 100%);
            color: #fff;
        }
        .rename-save-btn:hover:not(:disabled) {
            background: linear-gradient(135deg, #00e4ff 0%, #00a8d8 100%);
            transform: translateY(-2px);
            box-shadow: 0 5px 20px rgba(0, 212, 255, 0.4);
        }
        .rename-btn:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }
        .rename-btn:active:not(:disabled) {
            transform: translateY(0);
        }
    `;
    document.head.appendChild(styles);
}

/**
 * Displays a non-blocking toast notification in the top-right corner.
 * @param {string} message
 * @param {'info'|'success'|'error'} type
 */
export function showNotification(message, type = 'info') {
    if (typeof document === 'undefined' || !document.body) return;
    let notification = document.getElementById('rename-notification');
    if (!notification) {
        notification = document.createElement('div');
        notification.id = 'rename-notification';
        notification.style.cssText = `
            position: fixed;
            top: 56px;
            right: 20px;
            padding: 12px 20px;
            border-radius: 8px;
            font-size: 13px;
            font-weight: 500;
            z-index: 10001;
            box-shadow: 0 5px 20px rgba(0, 0, 0, 0.5);
            transition: all 0.25s;
            opacity: 0;
            transform: translateY(-12px);
            pointer-events: none;
            display: none;
            max-width: 420px;
        `;
        document.body.appendChild(notification);
    }

    if (type === 'success') {
        notification.style.background = 'linear-gradient(135deg, #00ff88 0%, #00c864 100%)';
        notification.style.color = '#000';
        notification.style.border = '2px solid #00ff88';
    } else if (type === 'error') {
        notification.style.background = 'linear-gradient(135deg, #ff5555 0%, #c83232 100%)';
        notification.style.color = '#fff';
        notification.style.border = '2px solid #ff5555';
    } else {
        notification.style.background = 'linear-gradient(135deg, #0f3460 0%, #16213e 100%)';
        notification.style.color = '#00d4ff';
        notification.style.border = '2px solid #00d4ff';
    }

    notification.textContent = message;
    notification.style.display = 'block';

    setTimeout(() => {
        notification.style.opacity = '1';
        notification.style.transform = 'translateY(0)';
    }, 10);

    if (notification._hideTimeout) clearTimeout(notification._hideTimeout);
    notification._hideTimeout = setTimeout(() => {
        notification.style.opacity = '0';
        notification.style.transform = 'translateY(-12px)';
        setTimeout(() => {
            if (notification.style.opacity === '0') {
                notification.style.display = 'none';
            }
        }, 250);
    }, 3200);
}

if (typeof window !== 'undefined') {
    window.injectModalStyles = injectModalStyles;
    window.showNotification = showNotification;
}
