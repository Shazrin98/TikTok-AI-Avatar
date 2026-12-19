import net from 'net';

const DEFAULT_PIPE = '\\\\.\\pipe\\mpv-aragrove';

export function sendMpvCommand(command, pipePath = DEFAULT_PIPE, timeoutMs = 1500) {
  return new Promise(resolve => {
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // Ignore cleanup errors
      }
      resolve(ok);
    };

    const socket = net.connect(pipePath, () => {
      socket.write(`${JSON.stringify({ command })}\n`, err => {
        if (err) finish(false);
      });
    });

    const timer = setTimeout(() => finish(false), timeoutMs);

    socket.on('data', () => finish(true));
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(true));
  });
}

export function getMpvProperty(property, pipePath = DEFAULT_PIPE, timeoutMs = 1500) {
  return new Promise(resolve => {
    let settled = false;
    let buffer = '';

    const finish = val => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // Ignore cleanup errors
      }
      resolve(val);
    };

    const socket = net.connect(pipePath, () => {
      socket.write(`${JSON.stringify({ command: ['get_property', property] })}\n`, err => {
        if (err) finish(null);
      });
    });

    const timer = setTimeout(() => finish(null), timeoutMs);

    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg && Object.prototype.hasOwnProperty.call(msg, 'data')) {
            finish(msg.data);
            return;
          }
        } catch {
          // Ignore non-JSON IPC lines
        }
      }
    });

    socket.on('error', () => finish(null));
    socket.on('close', () => finish(null));
  });
}

export async function waitForMpvClipEnd(pipePath = DEFAULT_PIPE, thresholdSec = 1.5, maxWaitMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const paused = await getMpvProperty('pause', pipePath);
    if (paused === true) return; // Already paused (e.g., manual Spacebar hold)

    const remaining = await getMpvProperty('time-remaining', pipePath);
    if (typeof remaining !== 'number' || Number.isNaN(remaining)) return; // Pipe unavailable or unknown duration
    if (remaining <= thresholdSec) return;

    const sleepMs = Math.min(500, Math.max(150, (remaining - thresholdSec) * 1000));
    await new Promise(r => setTimeout(r, sleepMs));
  }
}

export async function setMpvPaused(paused, pipePath = DEFAULT_PIPE) {
  return sendMpvCommand(['set_property', 'pause', Boolean(paused)], pipePath);
}

export async function withPausedMpv(fn, pipePath = DEFAULT_PIPE) {
  const didPause = await setMpvPaused(true, pipePath);
  try {
    return await fn();
  } finally {
    if (didPause) {
      await setMpvPaused(false, pipePath);
    }
  }
}