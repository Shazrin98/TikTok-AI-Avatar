import fs from 'fs';
import path from 'path';
import net from 'net';

const PIP_STATE_PATH = path.resolve('./pip_state.json');

export function writePipState(mode, extra = {}) {
  const payload = {
    mode, // 'idle' | 'qa'
    updatedAt: new Date().toISOString(),
    ...extra
  };
  try {
    fs.writeFileSync(PIP_STATE_PATH, JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Ignore transient write errors
  }
}

export function sendMpvCommand(pipePath, command, timeoutMs = 800) {
  if (!pipePath) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const done = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch {}
      resolve(ok);
    };

    const socket = net.connect(pipePath, () => {
      socket.write(`${JSON.stringify({ command })}\n`, err => done(!err));
    });
    const timer = setTimeout(() => done(false), timeoutMs);
    socket.on('error', () => done(false));
    socket.on('close', () => done(false));
  });
}

export async function setPipMode(mode, { pipPipePath, assetAPath, assetBPath } = {}) {
  writePipState(mode, { assetAPath, assetBPath });

  const targetFile = mode === 'qa' ? assetBPath : assetAPath;
  if (pipPipePath && targetFile && fs.existsSync(targetFile)) {
    await sendMpvCommand(pipPipePath, ['loadfile', targetFile, 'replace']);
    await sendMpvCommand(pipPipePath, ['set_property', 'loop-file', 'inf']);
  }
}