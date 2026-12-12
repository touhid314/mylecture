// The Store helper lives inside the MSIX package. Its restart watcher is copied
// outside it so Windows can replace the package after terminating its processes.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export function createStoreUpdater({ app, windowHandle = () => '0', onProgress = () => {}, resourcesPath = process.resourcesPath, env = process.env }) {
  const helper = path.join(resourcesPath, 'app.asar.unpacked', 'electron', 'native', 'StoreUpdater.exe');
  // Directly spawning a desktop helper can lose the Store identity. The alias
  // is an explicit package activation, declared in build/store-updater/extensions.xml.
  const alias = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'mylecture-update.exe');
  function run(command, args = []) {
    return new Promise((resolve, reject) => {
      if (!fs.existsSync(helper)) return reject(new Error('The Store update component is missing from this build.'));
      if (!alias || !fs.existsSync(alias)) return reject(new Error('Windows has disabled MyLecture’s update component. Enable mylecture-update.exe in Settings → Apps → App execution aliases, then retry.'));
      const child = spawn(alias, [command, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let buffer = '', result = null;
      const timer = setTimeout(() => { child.kill(); reject(new Error('The Store request timed out. Please retry.')); }, command === 'check' ? 60000 : command === 'review' ? 5 * 60000 : 31 * 60000);
      child.stdout.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > 65536) { child.kill(); return; }
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          try {
            const event = JSON.parse(line);
            if (event.status === 'downloading') onProgress(Math.max(0, Math.min(100, Number(event.percent) || 0)));
            else result = event;
          } catch {}
        }
      });
      child.stderr.on('data', () => {});
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', code => {
        clearTimeout(timer);
        if (code !== 0 || !result || result.status === 'error') reject(new Error(result?.message || 'Windows could not complete the update. Please retry.'));
        else resolve(result);
      });
    });
  }
  return {
    review: () => run('review', [String(windowHandle())]),
    check: () => run('check'),
    download: () => run('download'),
    async install(info) {
      if (!/^[A-Za-z0-9.-]+_[A-Za-z0-9]+$/.test(info?.family || '') || !/^\d+\.\d+\.\d+\.\d+$/.test(info?.packageVersion || '')) throw new Error('Store package identity is unavailable. Check for updates again.');
      const directory = path.join(app.getPath('userData'), 'store-updater');
      fs.mkdirSync(directory, { recursive: true });
      const watcherFile = path.join(directory, `restart-${process.pid}-${Date.now()}.exe`);
      fs.copyFileSync(helper, watcherFile);
      const watcher = spawn(watcherFile, ['watch', String(process.pid), info.family, info.packageVersion], { windowsHide: true, detached: true, stdio: 'ignore' });
      const started = new Promise((resolve, reject) => { watcher.once('spawn', resolve); watcher.once('error', reject); });
      await started;
      watcher.unref();
      try {
        const result = await run('install', [String(windowHandle())]);
        if (result.status !== 'installed') { watcher.kill(); throw new Error('No Store update is currently available. Check for updates again.'); }
        return result;
      } catch (error) { watcher.kill(); throw error; }
    },
  };
}
