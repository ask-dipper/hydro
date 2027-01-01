# Extensions and dependency isolation

Extend Dipper with workspace definitions, not privileged plugins. Connectors integrate systems, functions add actions, pipelines transform data, and components and apps add interfaces. Agents use the same governed operations. A [package](../concepts/kernel/package.md) distributes editable definitions, not a server extension.

## Separate dependency trees

| Environment | Who chooses dependencies | Where code runs |
|---|---|---|
| Platform | Dipper maintainers | Trusted platform processes |
| Workspace code | Workspace authors and agents | A fresh [sandbox](../concepts/work/sandbox.md) for each code step |
| Custom frontend | Workspace authors and agents | An isolated app or component frame using the platform bridge |

Never resolve workspace imports against the host installation, load a workspace plugin in the server or bundle custom frontend libraries into the trusted UI. A dependency cannot grant access to a network destination, operation, session or secret.

## Adding a library

1. A person or agent adds a dependency to the relevant workload through a normal draft change. Use ordinary manifests and lockfiles: uv for Python and pnpm for JavaScript and TypeScript. Do not require an extra approval for each library.
2. Resolve and build in a disposable, [resource-limited](resources.md) environment. Restrict downloads to permitted registries. A fetcher may use narrowly scoped registry access without exposing credentials to build code. No live workspace data, runtime secrets, host install scripts or container runtime access. Installing a Dipper package never runs install hooks.
3. Commit the resolved lockfile with the source. Show direct and transitive changes, known vulnerabilities and policy violations. Administrators can restrict packages and registries. Reject blocked or unverifiable dependencies before publication. A failed build leaves the published version untouched.
4. Build and test with locked inputs. Record the source revision, runtime and base image, target architecture, lockfile, build configuration and immutable artifact digests for the published version. Do not resolve new versions at invocation time.

## Reuse artifacts, not running environments

Cache immutable dependency layers by all inputs that affect their contents. Verify digests before reuse. Two functions with identical dependencies can share a read-only layer, not writable files, processes, memory or credentials. Keep application source separate from the dependency cache.

Pin the artifact used by each run. Retain artifacts needed by published versions and unfinished work. If a pinned artifact is unavailable, recover it or rebuild and verify the same digest. Otherwise stop explicitly rather than substituting a newer environment. Updating a library creates a new version, not a mutation of old runs.

Defer custom base images, arbitrary system packages, additional runtimes and GPU support until a real workload needs them. They must obey the same isolation and permission rules.

## Acceptance scenario

Publish two functions using the same Python dependency lock and a third using an incompatible library version. Verify a cache hit for the second function, correct versions in all three and no shared scratch files. Pause one run for approval, publish a dependency update and resume the old run on its original artifact. A blocked package or failed frontend build must leave the platform, unrelated workloads and last published app usable.
