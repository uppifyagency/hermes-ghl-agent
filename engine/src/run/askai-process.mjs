import { spawn } from 'node:child_process';

export function createReserveExecutor({ cwd, env, stdio = 'inherit', graceMs = 1000 }) {
  let active = null;
  let stopping = false;
  return {
    run(args) {
      if (stopping || active) throw new Error('writer Ask AI gia attivo o in arresto');
      return new Promise(resolve => {
        const child = spawn(process.execPath, args, { cwd, env, stdio, detached: true });
        let closed;
        const state = { child, closed: new Promise(done => { closed = done; }) };
        active = state;
        child.once('error', () => { closed(); active = null; resolve(1); });
        child.once('close', (code, signal) => { closed(); active = null; resolve(code ?? (signal ? 143 : 1)); });
      });
    },
    async stop(signal = 'SIGTERM') {
      stopping = true;
      const state = active;
      if (!state) return;
      const kill = value => {
        if (!state.child.pid) return;
        try { process.kill(-state.child.pid, value); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      };
      kill(signal);
      await Promise.all([state.closed, new Promise(resolve => setTimeout(() => { kill('SIGKILL'); resolve(); }, graceMs))]);
    },
  };
}
