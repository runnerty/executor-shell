'use strict';

const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ShellExecutor = require('../index.js');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return false;
  }
}

async function waitFor(condition, timeout = 5000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeout) return false;
    await sleep(25);
  }
  return true;
}

// Drives the real executor the way runnerty core does: execMain(resolve, reject), then killMain().
function run({ command, retries, retry_delay = '50ms', timeout }) {
  const state = { ended: 0, errored: 0, retried: 0 };
  const fakeProcess = {
    id: 'P',
    name: 'P',
    uId: 'P_uid',
    exec: { id: 'shell_default', command },
    retries,
    retry_delay,
    timeout,
    err_output: '',
    msg_output: '',
    values: () => ({}),
    loadExecutorConfig: () => Promise.resolve({ id: 'shell_default', type: '@runnerty-executor-shell' }),
    end: async () => {
      state.ended++;
    },
    error: async () => {
      state.errored++;
    },
    retry: () => {
      state.retried++;
    },
    time_out: () => {}
  };
  const executor = new ShellExecutor({
    logger: { log: () => {} },
    checkExecutorParams: () => {},
    runtime: {},
    process: fakeProcess
  });
  const settled = new Promise(resolve => {
    executor.execMain(
      () => resolve('resolved'),
      () => resolve('rejected')
    );
  });
  return { executor, process: fakeProcess, state, settled };
}

const tmpFiles = [];
const strayPids = [];

// A command without any output that starts a child process and records both pids.
function silentCommandWithChild() {
  const base = path.join(os.tmpdir(), `runnerty-shell-test-${process.pid}-${tmpFiles.length}`);
  tmpFiles.push(`${base}.parent`, `${base}.child`);
  const command = `echo $$ > ${base}.parent; sleep 60 & echo $! > ${base}.child; wait`;
  const readPids = () => {
    const parent = Number(fs.readFileSync(`${base}.parent`, 'utf8'));
    const child = Number(fs.readFileSync(`${base}.child`, 'utf8'));
    strayPids.push(parent, child);
    return { parent, child };
  };
  const started = () => fs.existsSync(`${base}.child`) && fs.readFileSync(`${base}.child`, 'utf8').trim() !== '';
  return { command, readPids, started };
}

afterEach(() => {
  for (const pid of strayPids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch (err) {
      // already dead
    }
  }
  for (const file of tmpFiles.splice(0)) fs.rmSync(file, { force: true });
});

describe('execution', () => {
  it('ends with the output of the command', async () => {
    const { settled, process: proc, state } = run({ command: 'printf hello' });
    assert.equal(await settled, 'resolved');
    assert.equal(proc.msg_output, 'hello');
    assert.deepEqual(state, { ended: 1, errored: 0, retried: 0 });
  });

  it('fails when the command exits with a non-zero code', async () => {
    const { settled, state } = run({ command: 'exit 3' });
    assert.equal(await settled, 'rejected');
    assert.deepEqual(state, { ended: 0, errored: 1, retried: 0 });
  });
});

describe('kill', () => {
  it('kills the command and its child processes, even without previous output', async () => {
    const { command, readPids, started } = silentCommandWithChild();
    const { executor, settled, process: proc, state } = run({ command });
    assert.ok(await waitFor(started), 'the command did not start');
    const { parent, child } = readPids();
    assert.ok(isAlive(parent) && isAlive(child));

    await executor.killMain('test');

    assert.equal(await settled, 'resolved');
    assert.ok(await waitFor(() => !isAlive(parent) && !isAlive(child)), 'processes still alive after kill');
    assert.equal(proc.msg_output, 'KILLED test');
    assert.deepEqual(state, { ended: 1, errored: 0, retried: 0 });
  });

  it('settles only once', async () => {
    const { command, started } = silentCommandWithChild();
    const { executor, settled, state } = run({ command });
    assert.ok(await waitFor(started));
    await executor.killMain('test');
    await settled;
    await sleep(300);
    assert.deepEqual(state, { ended: 1, errored: 0, retried: 0 });
  });
});

describe('timeout action', () => {
  it('"error" ends the process with error', async () => {
    const { command, readPids, started } = silentCommandWithChild();
    const { executor, settled, process: proc, state } = run({ command });
    assert.ok(await waitFor(started));
    const { parent, child } = readPids();

    await executor.killMain('timeout', { end: 'error' });

    assert.equal(await settled, 'rejected');
    assert.ok(await waitFor(() => !isAlive(parent) && !isAlive(child)));
    assert.equal(proc.err_output, 'KILLED timeout');
    assert.deepEqual(state, { ended: 0, errored: 1, retried: 0 });
  });

  it('"end" (or no action) ends the process without error', async () => {
    const { command, started } = silentCommandWithChild();
    const { executor, settled, state } = run({ command });
    assert.ok(await waitFor(started));

    await executor.killMain('timeout', { end: undefined });

    assert.equal(await settled, 'resolved');
    assert.deepEqual(state, { ended: 1, errored: 0, retried: 0 });
  });

  it('"error" with retries runs the command again, and the retry can end normally', async () => {
    const marker = path.join(os.tmpdir(), `runnerty-shell-test-${process.pid}-retry`);
    tmpFiles.push(marker);
    // First attempt hangs; the retry (marker present) ends at once.
    const command = `if [ -f ${marker} ]; then printf second; else touch ${marker}; sleep 60; fi`;
    const { executor, settled, process: proc, state } = run({ command, retries: 1 });
    assert.ok(await waitFor(() => fs.existsSync(marker)));
    await sleep(100);

    await executor.killMain('timeout', { end: 'error' });

    assert.equal(await settled, 'resolved');
    assert.equal(proc.msg_output, 'second');
    assert.equal(state.retried, 1);
    assert.equal(state.ended, 1);
  });
});
