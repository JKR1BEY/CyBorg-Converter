'use strict';

const { execFileSync } = require('child_process');
const { childPids } = require('../src/engine/children');

/** رقم ffmpeg اللي عم يحوّل فعلاً. قبله بيشتغل واحد قصير بس ليقرأ مدة الملف */
function encoderPid() {
  const pids = childPids();
  if (!pids.length) return 0;
  const query = `Get-CimInstance Win32_Process -Filter '${pids.map((pid) => `ProcessId=${pid}`).join(' OR ')}' | Where-Object { $_.CommandLine -match 'libmp3lame' } | ForEach-Object { $_.ProcessId }`;
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', windowsHide: true }).trim()) || 0;
}

module.exports = { encoderPid };
