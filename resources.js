'use strict';
const os = require('node:os');

function clampVolume(value) {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 100;
}

// Use one shared sampling interval for all processes. Rendering and page
// layout never run in response to these counters.
function createMeter(logicalCores = os.cpus().length || 1) {
  let prior = new Map(), previousTime = null;
  return (metrics, profiles, time) => {
    const elapsed = previousTime === null ? 0 : (time - previousTime) / 1000;
    const next = new Map(), results = new Map();
    let totalCPU = 0, totalMemory = 0, memorySamples = 0, cpuSamples = 0;
    for (const item of metrics) {
      if (results.has(item.pid)) continue;
      const key = item.pid + '/' + item.creationTime;
      const seconds = item.cpu?.cumulativeCPUUsage;
      const prev = prior.get(key);
      const kb = item.memory?.workingSetSize;
      const ram = Number.isFinite(kb) && kb >= 0 ? kb / 1024 : null;
      let cpu = null;
      if (elapsed > 0 && prior.has(key)) {
        if (Number.isFinite(seconds) && Number.isFinite(prev) && seconds >= prev) {
          cpu = 100 * (seconds - prev) / (elapsed * logicalCores);
        } else if (Number.isFinite(item.cpu?.percentCPUUsage)) {
          cpu = item.cpu.percentCPUUsage;
        }
      }
      if (cpu !== null) { cpu = Math.min(100, Math.max(0, cpu)); totalCPU += cpu; cpuSamples++; }
      if (ram !== null) { totalMemory += ram; memorySamples++; }
      next.set(key, seconds);
      results.set(item.pid, {cpu,ram});
    }
    previousTime = time;
    prior = next;
    const tabs = {};
    for (const [id,pid] of profiles) {
      if (results.has(pid)) tabs[id] = results.get(pid);
    }
    return {cpu:cpuSamples ? Math.min(totalCPU,100) : null,
      ram:memorySamples ? totalMemory : null, tabs};
  };
}
function chooseTabs(profiles, activeId, mode, id) {
  return profiles.filter(p => p.open && !p.suspended && !p.floating &&
    (mode === 'restore' ? p.tiny :
      (mode === 'single' ? p.id === id : mode === 'others' ? p.id !== activeId : mode === 'all')
        && !p.tiny && p.status === 'ready'));
}
module.exports = {clampVolume,createMeter,chooseTabs};
