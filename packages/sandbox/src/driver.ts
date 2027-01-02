import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmod, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { startEgressProxy, type EgressAttempt, type EgressProxy } from './egress.ts'

const exec = promisify(execFile)

export type SandboxLimit =
  | 'cpu'
  | 'memory'
  | 'disk'
  | 'timeout'
  | 'pids'
  | 'output'
  | 'runtime_missing'
  | 'exit_error'

export type SandboxLimits = {
  /** CPU time limit in seconds (enforced via ulimit -t inside the container). Default: 5. */
  cpuSeconds?: number
  /** Fractional CPU quota (--cpus). Default: 0.5. */
  cpus?: number
  /** Memory cap in MiB (--memory + equal --memory-swap). Default: 128. */
  memoryMb?: number
  /** Writable /tmp tmpfs size in MiB. Default: 8. */
  diskMb?: number
  /** Wall-clock timeout in ms. Default: 5000. */
  timeoutMs?: number
  /** Maximum processes/threads (--pids-limit). Default: 32. */
  maxPids?: number
  /** Maximum combined stdout+stderr bytes before termination. Default: 65536. */
  maxOutputBytes?: number
}

export type SandboxRequest = {
  /** JavaScript/Node code to execute in a clean, disposable sandbox. */
  code: string
  /** Optional JSON-serializable input exposed via /input.json (read-only). */
  input?: unknown
  /** Approved hostnames for the external default-deny egress proxy. Empty = completely offline. */
  network?: readonly string[]
  /** Resource limits overriding defaults. */
  limits?: SandboxLimits
  /** Injectable DNS resolver for egress proxy (testing). */
  resolve?: (host: string) => Promise<string[]>
  /** Test-only upstream transport overrides for approved public hostnames. */
  upstreamOverrides?: ReadonlyMap<string, string>
}

export type SandboxResult =
  | {
      ok: true
      exitCode: 0
      stdout: string
      stderr: string
      durationMs: number
      egress: EgressAttempt[]
    }
  | {
      ok: false
      limit: SandboxLimit
      exitCode: number | null
      stdout: string
      stderr: string
      durationMs: number
      egress: EgressAttempt[]
    }

export type SandboxDriver = {
  readonly isolation: 'production' | 'development'
  run(request: SandboxRequest): Promise<SandboxResult>
}

export type DockerSandboxOptions = {
  /**
   * 'production' requires the configured isolation runtime (default: gVisor `runsc`) and refuses
   * to execute code if unavailable. 'development' uses hardened Linux container isolation for
   * local/CI testing where gVisor is not installed.
   */
  isolation?: 'production' | 'development'
  /** OCI runtime name required in production mode. Default: 'runsc'. */
  runtime?: string
  /** Container image providing Node.js. Default: 'node:22-alpine'. */
  image?: string
}

async function hasRuntime(runtime: string): Promise<boolean> {
  try {
    const { stdout } = await exec('docker', ['info', '--format', '{{json .Runtimes}}'], {
      timeout: 5000,
    })
    const parsed: unknown = JSON.parse(stdout.trim() || '{}')
    return typeof parsed === 'object' && parsed !== null && runtime in parsed
  } catch {
    return false
  }
}

async function inspectOomKilled(containerName: string): Promise<boolean> {
  try {
    const { stdout } = await exec(
      'docker',
      ['inspect', '--format', '{{.State.OOMKilled}}', containerName],
      { timeout: 3000 },
    )
    return stdout.trim() === 'true'
  } catch {
    return false
  }
}

async function removeContainer(containerName: string) {
  await exec('docker', ['rm', '-f', containerName], { timeout: 5000 }).catch(() => {})
}

/**
 * Hardened, disposable Docker/gVisor sandbox driver.
 * - Starts clean with --network=none, --read-only, --cap-drop=ALL, --security-opt=no-new-privileges,
 *   unprivileged user 65534:65534, and zero host env/secrets.
 * - Enforces CPU, memory (no swap), tmpfs disk, wall-clock timeout, pids-limit, and output size.
 * - When `network` is declared, mounts only an external host-side default-deny Unix-socket proxy.
 */
export function createDockerSandbox(options: DockerSandboxOptions = {}): SandboxDriver {
  const isolation = options.isolation ?? 'production'
  const runtime = options.runtime ?? 'runsc'
  const image = options.image ?? 'node:22-alpine'

  return {
    isolation,
    async run(request: SandboxRequest): Promise<SandboxResult> {
      const start = performance.now()
      if (isolation === 'production' && !(await hasRuntime(runtime))) {
        return {
          ok: false,
          limit: 'runtime_missing',
          exitCode: null,
          stdout: '',
          stderr: `Production sandbox runtime "${runtime}" is not installed on this host.`,
          durationMs: Math.round(performance.now() - start),
          egress: [],
        }
      }

      const limits = {
        cpuSeconds: request.limits?.cpuSeconds ?? 5,
        cpus: request.limits?.cpus ?? 0.5,
        memoryMb: request.limits?.memoryMb ?? 128,
        diskMb: request.limits?.diskMb ?? 8,
        timeoutMs: request.limits?.timeoutMs ?? 5000,
        maxPids: request.limits?.maxPids ?? 32,
        maxOutputBytes: request.limits?.maxOutputBytes ?? 65536,
      }

      const allowHosts = request.network ?? []
      const dir = allowHosts.length > 0 ? await mkdtemp(join('/tmp', 'hydro-sbx-')) : null
      if (dir) await chmod(dir, 0o755)

      let proxy: EgressProxy | undefined
      const socketPath = dir ? join(dir, 'egress.sock') : null
      if (allowHosts.length > 0 && socketPath) {
        proxy = await startEgressProxy({
          allowHosts,
          listen: { socketPath },
          ...(request.resolve && { resolve: request.resolve }),
          ...(request.upstreamOverrides && { upstreamOverrides: request.upstreamOverrides }),
        })
        await chmod(socketPath, 0o666)
      }

      const containerName = `hydro-sbx-${randomUUID().slice(0, 12)}`
      const args = [
        'run',
        '-i',
        '--name',
        containerName,
        '--network=none',
        '--read-only',
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges:true',
        '--user=65534:65534',
        `--cpus=${limits.cpus}`,
        `--memory=${limits.memoryMb}m`,
        `--memory-swap=${limits.memoryMb}m`,
        `--pids-limit=${limits.maxPids}`,
        '--tmpfs',
        `/tmp:rw,noexec,nosuid,size=${limits.diskMb}m`,
        '-e',
        'HOME=/tmp',
        '-e',
        'TMPDIR=/tmp',
        '-e',
        `HYDRO_INPUT=${JSON.stringify(request.input ?? null)}`,
      ]
      if (isolation === 'production') args.push(`--runtime=${runtime}`)
      if (proxy && socketPath) {
        args.push('-v', `${socketPath}:/run/hydro-egress.sock:rw`)
        args.push('-e', 'HYDRO_EGRESS_SOCKET=/run/hydro-egress.sock')
      }
      // Enforce CPU time limit via shell `ulimit -t` before exec'ing node so SIGXCPU (exit 152)
      // reliably distinguishes CPU exhaustion from wall-clock timeout.
      args.push(
        image,
        'sh',
        '-c',
        `ulimit -t ${Math.max(1, Math.floor(limits.cpuSeconds))} && exec node --input-type=module`,
      )

      let timedOut = false
      let outputExceeded = false
      let stdoutBytes = 0
      let stderrBytes = 0
      const stdoutChunks: Buffer[] = []
      const stderrChunks: Buffer[] = []

      try {
        const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] })
        child.stdin.on('error', () => {})
        child.stdin.end(request.code)
        const killNow = () => {
          child.kill('SIGKILL')
          void removeContainer(containerName)
        }
        const timer = setTimeout(() => {
          timedOut = true
          killNow()
        }, limits.timeoutMs)

        const collect = (target: Buffer[], isStdout: boolean) => (chunk: Buffer) => {
          if (outputExceeded) return
          const total = stdoutBytes + stderrBytes + chunk.byteLength
          if (total > limits.maxOutputBytes) {
            outputExceeded = true
            killNow()
            return
          }
          if (isStdout) stdoutBytes += chunk.byteLength
          else stderrBytes += chunk.byteLength
          target.push(chunk)
        }
        child.stdout.on('data', collect(stdoutChunks, true))
        child.stderr.on('data', collect(stderrChunks, false))

        const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
          child.once('error', rejectExit)
          child.once('close', (code) => resolveExit(code))
        })
        clearTimeout(timer)

        const stdout = Buffer.concat(stdoutChunks).toString('utf8')
        const stderr = Buffer.concat(stderrChunks).toString('utf8')
        const durationMs = Math.round(performance.now() - start)
        const egress = proxy ? [...proxy.attempts] : []

        if (outputExceeded)
          return { ok: false, limit: 'output', exitCode, stdout, stderr, durationMs, egress }
        if (timedOut)
          return { ok: false, limit: 'timeout', exitCode, stdout, stderr, durationMs, egress }
        if (exitCode === 0) return { ok: true, exitCode: 0, stdout, stderr, durationMs, egress }

        const oom = await inspectOomKilled(containerName)
        let limit: SandboxLimit = 'exit_error'
        if (oom || /JavaScript heap out of memory|Allocation failed/i.test(stderr)) limit = 'memory'
        else if (exitCode === 152 || exitCode === 158 || exitCode === 137) limit = 'cpu'
        else if (/ENOSPC|No space left on device/i.test(stderr)) limit = 'disk'
        else if (
          /EAGAIN|Resource temporarily unavailable|can't fork|pthread_create|ERR_WORKER_OUT_OF_MEMORY/i.test(
            stderr,
          )
        )
          limit = 'pids'

        return { ok: false, limit, exitCode, stdout, stderr, durationMs, egress }
      } finally {
        await removeContainer(containerName)
        if (proxy) await proxy.close()
        if (dir) await rm(dir, { recursive: true, force: true })
      }
    },
  }
}
