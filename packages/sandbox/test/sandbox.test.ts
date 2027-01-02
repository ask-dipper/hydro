import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDockerSandbox } from '../src/driver.ts'

test('production sandbox refuses execution when required isolation runtime is missing', async () => {
  const sandbox = createDockerSandbox({
    isolation: 'production',
    runtime: 'runsc-missing-test',
  })
  const res = await sandbox.run({ code: 'console.log("should-never-run")' })
  assert.equal(res.ok, false)
  assert.equal(res.limit, 'runtime_missing')
  assert.equal(res.stdout, '')
})

test('sandbox enforces CPU, memory, disk, time, pids, output, offline isolation and read-only rootfs while unrelated work continues', async () => {
  const sandbox = createDockerSandbox({
    isolation: 'development',
    image: 'node:22-alpine',
  })

  // 1. Clean run reads HYDRO_INPUT, sees zero host secrets, and cannot write to rootfs.
  const clean = await sandbox.run({
    input: { value: 41 },
    code: `
      import { writeFileSync } from 'node:fs';
      const data = JSON.parse(process.env.HYDRO_INPUT);
      let rootfsWritable = false;
      try { writeFileSync('/escape-test', 'nope'); rootfsWritable = true; } catch {}
      console.log(JSON.stringify({
        answer: data.value + 1,
        rootfsWritable,
        hasSecret: Boolean(process.env.DIPPER_AUTH_SECRET || process.env.SHOPIFY_CLIENT_SECRET),
      }));
    `,
  })
  assert.equal(clean.ok, true, JSON.stringify(clean))
  assert.deepEqual(JSON.parse(clean.stdout.trim()), {
    answer: 42,
    rootfsWritable: false,
    hasSecret: false,
  })

  // 2. Offline sandbox has no network access (no direct IP, no metadata, no proxy socket).
  const offline = await sandbox.run({
    code: `
      import { existsSync } from 'node:fs';
      let directOk = false;
      try {
        await fetch('http://169.254.169.254/latest/meta-data/', { signal: AbortSignal.timeout(1000) });
        directOk = true;
      } catch {}
      console.log(JSON.stringify({ directOk, hasProxy: existsSync('/run/hydro-egress.sock') }));
    `,
  })
  assert.equal(offline.ok, true, JSON.stringify(offline))
  assert.deepEqual(JSON.parse(offline.stdout.trim()), { directOk: false, hasProxy: false })

  // 3. Exhaust each resource limit separately while verifying unrelated work continues cleanly.
  const [cpu, memory, disk, timeout, pids, output, unrelated] = await Promise.all([
    sandbox.run({
      code: 'let x = 0; while (true) { x = (x + 1) | 0; }',
      limits: { cpuSeconds: 1, cpus: 1, timeoutMs: 8000 },
    }),
    sandbox.run({
      code: 'const bufs = []; while (true) { bufs.push(Buffer.alloc(8 * 1024 * 1024, 1)); }',
      limits: { memoryMb: 64, timeoutMs: 8000 },
    }),
    sandbox.run({
      code: `
        import { writeFileSync } from 'node:fs';
        writeFileSync('/tmp/fill.bin', Buffer.alloc(10 * 1024 * 1024, 1));
      `,
      limits: { diskMb: 4, timeoutMs: 8000 },
    }),
    sandbox.run({
      code: 'await new Promise((r) => setTimeout(r, 10000));',
      limits: { timeoutMs: 1200, cpuSeconds: 10 },
    }),
    sandbox.run({
      code: `
        import { spawn } from 'node:child_process';
        const procs = [];
        for (let i = 0; i < 40; i++) {
          const c = spawn('sleep', ['5']);
          c.on('error', (err) => { console.error(err.code || err.message); process.exit(1); });
          procs.push(c);
        }
        await new Promise((r) => setTimeout(r, 5000));
      `,
      limits: { maxPids: 12, timeoutMs: 5000 },
    }),
    sandbox.run({
      code: 'process.stdout.write("x".repeat(32768));',
      limits: { maxOutputBytes: 4096, timeoutMs: 5000 },
    }),
    sandbox.run({
      input: { tag: 'unrelated-ok' },
      code: `
        console.log(JSON.parse(process.env.HYDRO_INPUT).tag);
      `,
    }),
  ])

  assert.equal(cpu.ok, false, 'cpu should fail')
  assert.equal(cpu.limit, 'cpu', JSON.stringify(cpu))

  assert.equal(memory.ok, false, 'memory should fail')
  assert.equal(memory.limit, 'memory', JSON.stringify(memory))

  assert.equal(disk.ok, false, 'disk should fail')
  assert.equal(disk.limit, 'disk', JSON.stringify(disk))

  assert.equal(timeout.ok, false, 'timeout should fail')
  assert.equal(timeout.limit, 'timeout', JSON.stringify(timeout))

  assert.equal(pids.ok, false, 'pids should fail')
  assert.equal(pids.limit, 'pids', JSON.stringify(pids))

  assert.equal(output.ok, false, 'output should fail')
  assert.equal(output.limit, 'output', JSON.stringify(output))

  assert.equal(unrelated.ok, true, JSON.stringify(unrelated))
  assert.equal(unrelated.stdout.trim(), 'unrelated-ok')
})
