const fs = require('fs');
const path = require('path');
const readline = require('readline');

function parseDumpTimestamp(line) {
  // Matches formats like "2026-12-29 11:15:42" or "2026-12-29T11:15:42"
  const match = line.match(/^(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/);
  if (!match) return null;
  const isoLike = match[1].replace(' ', 'T');
  const date = new Date(isoLike);
  return Number.isNaN(date.getTime()) ? null : { raw: match[1], ms: date.getTime() };
}

function formatDuration(ms) {
  if (ms < 1000) return `${ms} ms`;
  const totalSec = ms / 1000;
  if (totalSec < 60) return `${totalSec.toFixed(1)}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = (totalSec % 60).toFixed(1);
  return `${mins}m ${secs}s`;
}

async function parseThreadDump(filePath) {
  const rl = readline.createInterface({
    input: fs.createReadStream(filePath),
    crlfDelay: Infinity,
  });

  const threads = [];
  const threadByName = new Map();
  const stateCounts = {};
  const lockHolders = new Map(); // lockId -> threadName
  const lockWaiters = new Map(); // lockId -> [threadName, ...]
  const deadlocks = [];
  let inDeadlockSection = false;
  let currentThread = null;
  let timestamp = null;

  for await (const line of rl) {
    const trimmed = line.trim();

    // Capture the first timestamp at the top of the dump
    if (!timestamp && trimmed.length > 0) {
      const ts = parseDumpTimestamp(trimmed);
      if (ts) {
        timestamp = ts;
        continue;
      }
    }

    if (line.includes('Found one Java-level deadlock:') || (line.includes('Found ') && line.includes('deadlock'))) {
      inDeadlockSection = true;
      deadlocks.push(line);
      continue;
    }
    if (inDeadlockSection) {
      if (trimmed.length > 0) deadlocks.push(line);
      continue;
    }

    const headerMatch = line.match(/^"(.+?)".*nid=(0x[0-9a-fA-F]+|\d+)/);
    if (headerMatch) {
      if (currentThread) {
        threads.push(currentThread);
        threadByName.set(currentThread.name, currentThread);
      }

      // Parse cumulative CPU time (e.g., cpu=412.50ms)
      const cpuMatch = line.match(/cpu=([\d.]+)ms/);
      const cpuMs = cpuMatch ? parseFloat(cpuMatch[1]) : null;

      currentThread = {
        name: headerMatch[1],
        nid: headerMatch[2],
        cpuMs,
        state: 'UNKNOWN',
        stackTrace: [],
        locksHeld: [],
        waitingOn: null,
      };
      continue;
    }

    if (!currentThread) continue;

    const stateMatch = line.match(/java\.lang\.Thread\.State:\s+(\S+)/);
    if (stateMatch) {
      currentThread.state = stateMatch[1];
      stateCounts[currentThread.state] = (stateCounts[currentThread.state] || 0) + 1;
      continue;
    }

    if (trimmed.startsWith('at ')) {
      currentThread.stackTrace.push(trimmed);
      continue;
    }

    const lockedMatch = trimmed.match(/-\s+locked\s+<([^>]+)>\s+\(a\s+([^)]+)\)/);
    if (lockedMatch) {
      const lockId = `${lockedMatch[1]} (${lockedMatch[2]})`;
      currentThread.locksHeld.push(lockId);
      lockHolders.set(lockId, currentThread.name);
      continue;
    }

    const waitingMatch = trimmed.match(/-\s+(?:waiting to lock|parking to wait for|waiting on)\s+<([^>]+)>\s+\(a\s+([^)]+)\)/);
    if (waitingMatch) {
      const lockType = waitingMatch[2];
      if (lockType.includes('ConditionObject')) continue;
      const lockId = `${waitingMatch[1]} (${lockType})`;
      currentThread.waitingOn = lockId;
      if (!lockWaiters.has(lockId)) lockWaiters.set(lockId, []);
      lockWaiters.get(lockId).push(currentThread.name);
    }
  }

  if (currentThread) {
    threads.push(currentThread);
    threadByName.set(currentThread.name, currentThread);
  }

  return { timestamp, threads, threadByName, stateCounts, lockHolders, lockWaiters, deadlocks };
}

function printSingleReport(fileName, data) {
  const { timestamp, threads, threadByName, stateCounts, lockHolders, lockWaiters, deadlocks } = data;

  const tsLabel = timestamp ? ` (${timestamp.raw})` : '';
  console.log(`\n=== THREAD DUMP: ${fileName}${tsLabel} ===`);
  console.log(`Total Threads: ${threads.length}`);

  for (const [state, count] of Object.entries(stateCounts).sort((a, b) => b[1] - a[1])) {
    const pct = threads.length ? ((count / threads.length) * 100).toFixed(1) : '0.0';
    console.log(`  ${state.padEnd(18)} : ${count} (${pct}%)`);
  }

  const runnableCount = stateCounts['RUNNABLE'] || 0;
  if (runnableCount > 50) {
    console.log(`  [WARN] High RUNNABLE count (${runnableCount}). Possible CPU saturation or I/O blocking.`);
  }

  if (deadlocks.length > 0) {
    console.log('  [CRITICAL] Deadlock section detected.');
  }

  const contended = [...lockWaiters.entries()]
    .map(([lock, waiters]) => ({ lock, waiters, holder: lockHolders.get(lock) || 'Unknown/Released' }))
    .sort((a, b) => b.waiters.length - a.waiters.length)
    .slice(0, 3);

  for (const { lock, waiters, holder } of contended) {
    console.log(`  Contended Lock: ${lock} | Holder: ${holder} | Waiters: ${waiters.length}`);
    const holderThread = threadByName.get(holder);
    if (holderThread && holderThread.stackTrace[0]) {
      console.log(`    Top Frame: ${holderThread.stackTrace[0]}`);
    }
  }
}

function printCrossSnapshotReport(snapshots) {
  console.log('\n==================================================');
  console.log('CROSS-SNAPSHOT STUCK THREADS SUMMARY');
  console.log(`Snapshots Analyzed: ${snapshots.length}`);

  const validTimestamps = snapshots.map((s) => s.data.timestamp).filter(Boolean);
  if (validTimestamps.length >= 2) {
    const firstTs = validTimestamps[0];
    const lastTs = validTimestamps[validTimestamps.length - 1];
    const windowMs = lastTs.ms - firstTs.ms;
    console.log(`Observed Window   : ${firstTs.raw} -> ${lastTs.raw} (${formatDuration(windowMs)})`);
  }
  console.log('==================================================');

  const history = new Map();

  for (const { fileName, data } of snapshots) {
    for (const t of data.threads) {
      if (!history.has(t.name)) history.set(t.name, []);
      history.get(t.name).push({
        file: fileName,
        timestamp: data.timestamp,
        cpuMs: t.cpuMs,
        state: t.state,
        topFrame: t.stackTrace[0] || '(no stack)',
        locksHeld: t.locksHeld,
      });
    }
  }

  const stuckThreads = [];
  for (const [name, entries] of history.entries()) {
    if (entries.length < 2) continue;

    let maxStreak = 1;
    let currentStreak = 1;
    let stuckFrame = entries[0].topFrame;

    let streakStart = entries[0];
    let bestStart = entries[0];
    let bestEnd = entries[0];

    for (let i = 1; i < entries.length; i++) {
      const sameFrame = entries[i].topFrame === entries[i - 1].topFrame;
      const sameState = entries[i].state === entries[i - 1].state;
      const activeOrBlocked = entries[i].state === 'RUNNABLE' || entries[i].state === 'BLOCKED';

      if (sameFrame && sameState && activeOrBlocked) {
        currentStreak++;
        if (currentStreak >= maxStreak) {
          maxStreak = currentStreak;
          stuckFrame = entries[i].topFrame;
          bestStart = streakStart;
          bestEnd = entries[i];
        }
      } else {
        currentStreak = 1;
        streakStart = entries[i];
      }
    }

    const heldAnyLock = entries.some((e) => e.locksHeld.length > 0);
    if (maxStreak >= 2 || (heldAnyLock && entries.length >= 2)) {
      const durationMs =
        bestStart.timestamp && bestEnd.timestamp
          ? bestEnd.timestamp.ms - bestStart.timestamp.ms
          : null;

      const cpuDeltaMs =
        bestStart.cpuMs !== null && bestEnd.cpuMs !== null
          ? bestEnd.cpuMs - bestStart.cpuMs
          : null;

      stuckThreads.push({
        name,
        entries,
        maxStreak,
        stuckFrame,
        heldAnyLock,
        durationMs,
        cpuDeltaMs,
      });
    }
  }

  stuckThreads.sort((a, b) => b.maxStreak - a.maxStreak || Number(b.heldAnyLock) - Number(a.heldAnyLock));

  if (stuckThreads.length === 0) {
    console.log('No threads repeated the same active/blocked frame and state across snapshots.');
    return;
  }

  for (const item of stuckThreads) {
    const tag = item.heldAnyLock ? '[LOCK HOLDER]' : '[STUCK]';
    console.log(`\n${tag} ${item.name} (streak: ${item.maxStreak}/${item.entries.length} snapshots)`);
    console.log(`  Frame     : ${item.stuckFrame}`);
    if (item.durationMs !== null) {
      console.log(`  Duration  : at least ${formatDuration(item.durationMs)} (based on dump timestamps)`);
    }
    if (item.cpuDeltaMs !== null) {
      console.log(`  CPU Delta : +${item.cpuDeltaMs.toFixed(2)} ms during streak`);
    }
    const states = item.entries.map((e) => `${e.file}:${e.state}`).join(' -> ');
    console.log(`  States    : ${states}`);
  }
}

async function analyzeTarget(targetPath) {
  if (!fs.existsSync(targetPath)) {
    console.error(`Path not found: ${targetPath}`);
    return;
  }

  const stat = fs.statSync(targetPath);

  if (stat.isDirectory()) {
    const files = fs
      .readdirSync(targetPath)
      .filter((f) => fs.statSync(path.join(targetPath, f)).isFile())
      .filter((f) => /\.(txt|log|tdump)$/i.test(f))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

    if (files.length === 0) {
      console.error(`No .txt, .log, or .tdump files found in: ${targetPath}`);
      return;
    }

    const snapshots = [];
    for (const fileName of files) {
      const fullPath = path.join(targetPath, fileName);
      const data = await parseThreadDump(fullPath);
      printSingleReport(fileName, data);
      snapshots.push({ fileName, data });
    }

    printCrossSnapshotReport(snapshots);
  } else {
    const data = await parseThreadDump(targetPath);
    printSingleReport(path.basename(targetPath), data);
  }
}

const targetArg = process.argv[2] || 'thread-dump.txt';
analyzeTarget(targetArg).catch(console.error);