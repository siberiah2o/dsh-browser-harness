/**
 * Zero-dependency Chrome DevTools Protocol (CDP) JSON-RPC Client over native Node `WebSocket`.
 */

export class CdpPageConnection {
  /**
   * @param {string} wsUrl
   * @param {{ onEvent?: (method: string, params: any) => void, onClose?: () => void }} [hooks]
   */
  constructor(wsUrl, hooks = {}) {
    this.wsUrl = wsUrl;
    this.hooks = hooks;
    this.ws = null;
    this.nextId = 1;
    /** @type {Map<number, { resolve: Function, reject: Function, timer: any }>} */
    this.pending = new Map();
    this.closed = false;
  }

  async connect(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error(`CDP WebSocket 连接超时 (${this.wsUrl})`));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(this);
      });

      ws.addEventListener('message', (event) => {
        let dataStr = '';
        if (typeof event.data === 'string') {
          dataStr = event.data;
        } else if (event.data instanceof ArrayBuffer) {
          dataStr = Buffer.from(event.data).toString('utf8');
        } else {
          dataStr = String(event.data);
        }

        let msg;
        try {
          msg = JSON.parse(dataStr);
        } catch {
          return;
        }

        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
          return;
        }

        if (msg.method && this.hooks.onEvent) {
          try {
            this.hooks.onEvent(msg.method, msg.params);
          } catch {
            // Ignore observer errors
          }
        }
      });

      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        if (this.pending.size === 0) {
          reject(new Error(`CDP WebSocket 连接错误: ${err?.message || this.wsUrl}`));
        }
      });

      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
        this.hooks.onClose?.();
      });
    });
  }

  /**
   * Send a CDP command and await its JSON-RPC result.
   * @param {string} method
   * @param {Record<string, any>} [params]
   * @param {number} [timeoutMs]
   */
  send(method, params = {}, timeoutMs = 15000) {
    if (!this.ws || this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket 未处于连接状态'));
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 指令超时 (${method})`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.closed = true;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
  }
}
