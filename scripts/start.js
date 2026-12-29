/**
 * Open-Pax — Startup Script
 * ==========================
 * Launches both frontend and backend servers.
 * Logs output to /logs directory.
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const isWindows = os.platform() === 'win32';
const isDev = process.argv.includes('--dev');

const FRONTEND_PORT = 5173;
const BACKEND_PORT = 8000;

const LOGS_DIR = path.join(process.cwd(), 'logs');

// Ensure logs directory exists
if (!fs.existsSync(LOGS_DIR)) {
  fs.mkdirSync(LOGS_DIR, { recursive: true });
}

// Create log file with timestamp
const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const logFile = path.join(LOGS_DIR, `open-pax-${timestamp}.log`);
const errorLogFile = path.join(LOGS_DIR, `open-pax-errors-${timestamp}.log`);

// Logging function
function log(message, type = 'INFO') {
  const time = new Date().toISOString();
  const logMessage = `[${time}] [${type}] ${message}\n`;
  console.log(logMessage.trim());

  fs.appendFileSync(logFile, logMessage);
  if (type === 'ERROR') {
    fs.appendFileSync(errorLogFile, logMessage);
  }
}

// Print banner
function printBanner() {
  console.log(`
╔═══════════════════════════════════════════════════════════╗
║                                                           ║
║   ██████╗ ███████╗████████╗██████╗  ██████╗               ║
║   ██╔══██╗██╔════╝╚══██╔══╝██╔══██╗██╔═══██╗              ║
║   ██████╔╝█████╗     ██║   ██████╔╝██║   ██║              ║
║   ██╔══██╗██╔══╝     ██║   ██╔══██╗██║   ██║              ║
║   ██║  ██║███████╗   ██║   ██║  ██║╚██████╔╝              ║
║   ╚═╝  ╚═╝╚══════╝   ╚═╝   ╚═╝  ╚═╝ ╚═════╝               ║
║                                                           ║
║         AI Alternate History Simulator                    ║
║                                                           ║
╚═══════════════════════════════════════════════════════════╝
  `);
}

// Start a process and log its output
function startProcess(name, dir, cmd, args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    log(`Starting ${name}...`);

    const proc = spawn(cmd, args, {
      cwd: dir,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, FORCE_COLOR: 'true', ...extraEnv }
    });

    let settled = false;
    let timeout;

    const rejectStart = (message) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(new Error(message));
    };

    proc.stdout.on('data', (data) => {
      const output = data.toString().trim();
      if (output) {
        log(`[${name.toUpperCase()}] ${output}`, name.toUpperCase());
        if (!settled && (output.includes('listening') || output.includes('Local:')
          || output.includes('ready in') || output.includes('API running'))) {
          settled = true;
          clearTimeout(timeout);
          log(`${name} ready`);
          resolve(proc);
        }
      }
    });

    proc.stderr.on('data', (data) => {
      const output = data.toString().trim();
      if (output) {
        // Ignore common non-error messages
        if (!output.includes('Deprecation') && !output.includes('ExperimentalWarning')) {
          log(`[${name.toUpperCase()} ERROR] ${output}`, 'ERROR');
        }
      }
    });

    proc.on('error', (err) => {
      log(`${name} error: ${err.message}`, 'ERROR');
      rejectStart(err.message);
    });

    proc.on('exit', (code, signal) => {
      if (!settled) {
        rejectStart(`${name} exited before ready (code=${code ?? 'none'}, signal=${signal ?? 'none'})`);
      } else {
        log(`${name} stopped (code=${code ?? 'none'}, signal=${signal ?? 'none'})`, code === 0 ? 'INFO' : 'ERROR');
      }
    });

    timeout = setTimeout(() => {
      if (settled) return;
      rejectStart(`${name} did not become ready within 15 seconds`);
      if (isWindows) {
        spawn('taskkill', ['/pid', proc.pid, '/f', '/t'], { shell: true, stdio: 'ignore' });
      } else {
        proc.kill('SIGTERM');
      }
    }, 15000);
  });
}

// Graceful shutdown
function shutdown(exitCode = 0) {
  log('Shutting down servers...', 'WARN');
  processes.forEach(({ name, proc }) => {
    log(`Stopping ${name}...`, 'WARN');
    if (isWindows) {
      spawn('taskkill', ['/pid', proc.pid, '/f', '/t'], { shell: true, stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  });
  log('Servers stopped', 'INFO');
  process.exit(exitCode);
}

process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

const processes = [];

// Самое позднее время изменения файла в каталоге (рекурсивно)
function newestMtime(dir) {
  let newest = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const mtime = entry.isDirectory() ? newestMtime(full) : fs.statSync(full).mtimeMs;
    if (mtime > newest) newest = mtime;
  }
  return newest;
}

// В production-режиме backend запускается из dist/ — собираем, если сборки нет или она устарела
function ensureBackendBuilt(backendDir, npmCmd) {
  const distEntry = path.join(backendDir, 'dist', 'index.js');
  const srcDir = path.join(backendDir, 'src');
  if (fs.existsSync(distEntry) && fs.statSync(distEntry).mtimeMs >= newestMtime(srcDir)) return;

  log('Backend build is missing or stale — running npm run build...');
  const result = spawnSync(npmCmd, ['run', 'build'], { cwd: backendDir, shell: true, stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error('Backend build failed (npm run build in backend-nest)');
  }
}

async function main() {
  printBanner();

  log(`Open-Pax starting in ${isDev ? 'development' : 'production'} mode`);
  log(`Logs will be written to: ${LOGS_DIR}`);
  log(`Log file: ${path.basename(logFile)}`);
  log('');

  const backendDir = path.join(process.cwd(), 'backend-nest');
  const frontendDir = path.join(process.cwd(), 'frontend');

  const npmCmd = isWindows ? 'npm.cmd' : 'npm';

  if (!fs.existsSync(path.join(process.cwd(), 'node_modules'))) {
    log('Dependencies are not installed. Run "npm install" in the project root first.', 'ERROR');
    process.exit(1);
  }

  if (!fs.existsSync(path.join(frontendDir, 'public', 'tiles', 'relief', '0', '0', '0.webp'))) {
    log('Map relief tiles are not built — the map works without relief. Run "npm run map:relief" to add it.', 'WARN');
  }

  try {
    if (!isDev) ensureBackendBuilt(backendDir, npmCmd);

    // Start backend
    const backendArgs = isDev ? ['run', 'dev'] : ['run', 'start'];
    processes.push({
      name: 'Backend',
      proc: await startProcess('Backend', backendDir, npmCmd, backendArgs, { PORT: String(BACKEND_PORT) })
    });

    // Start frontend
    const frontendArgs = ['run', 'dev', '--', '--strictPort'];
    processes.push({
      name: 'Frontend',
      proc: await startProcess('Frontend', frontendDir, npmCmd, frontendArgs)
    });

    log('');
    log('═══════════════════════════════════════════════════════════');
    log('                   SERVER READY!                           ');
    log('═══════════════════════════════════════════════════════════');
    log('');
    log(`  🌐 Frontend:  http://localhost:${FRONTEND_PORT}`);
    log(`  🔌 Backend:   http://localhost:${BACKEND_PORT}/api`);
    log('');
    log(`  📝 Logs:     ${LOGS_DIR}`);
    log(`  📄 Log file: ${path.basename(logFile)}`);
    log('');
    log('  Press Ctrl+C to stop the servers');
    log('═══════════════════════════════════════════════════════════');
    log('');

  } catch (error) {
    log(`Failed to start: ${error.message}`, 'ERROR');
    shutdown(1);
  }
}

main();
