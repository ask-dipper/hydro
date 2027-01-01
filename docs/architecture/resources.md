---
spec: resources
status: draft
summary: "Protect core operations on a small host by limiting concurrency, isolating code and slowing admission under pressure."
---

# Resource management

Start with one active server and the existing [execution priorities](../concepts/work/run.md#execution-priority). The server decides when work can start. The sandbox runtime enforces limits on running code. Neither needs a cluster scheduler.

## Automatic sizing

Detect effective CPU, memory and disk limits, including container limits. Leave room for the operating system, colocated services, the database and waiting workflows. Reserve memory, connections and execution slots for sign-in, policy checks, approvals, audit writes and recovery. A request that needs a permission check does not thereby get reserved capacity for the rest of its work.

Choose conservative defaults and show the calculation. Administrators can override them in [installation configuration](deployment.md). These values illustrate the settings, not tested defaults:

```yaml
resources:
  workers:
    concurrent: 8
  sandboxes:
    concurrent: 4
    memory: 1gb
    cpu: 1
    disk: 5gb
    timeout: 15m
  queries:
    concurrent: 10
  reserved_memory: 2gb
```

Validate overrides against usable capacity. Bound total sandbox reservations as well as individual sandboxes: four configured slots do not promise four simultaneous starts. Explain impossible combinations before accepting work that can never fit. A spending [budget](../concepts/kernel/budget.md) cannot override a host limit.

## Under pressure

Measure free memory, CPU saturation, disk headroom, database pool waits and queue age. Apply restrictions to the constrained resource in this order:

1. Delay new bulk starts.
2. Reduce background concurrency.
3. Queue expensive interactive work.
4. When bounded queues fill, reject new expensive requests before accepting them. Explain the limit and when to retry if known.
5. Preserve core operations and recovery. Never bypass authorization or audit requirements to keep accepting traffic.

Keep accepted work durable. Never discard it to relieve pressure. Restore concurrency gradually after sustained recovery, respecting fairness and age. Do not confuse a provider quota with host saturation.

Enforce [sandbox limits](../concepts/work/sandbox.md) before running code. Refuse production execution if enforcement is unavailable. On termination, reclaim child processes, temporary files and reservations. Report the breached limit. If an external request may have escaped, reconcile its [action record](../concepts/work/action-record.md) instead of treating termination as proof of failure.

## Diagnostics

`dipper resources` shows measured use, reservations, effective limits and the source of each limit. `dipper workers` shows utilization and active work. `dipper queue` shows wait age, class and blocking resource. Expose the same permission-filtered information to the UI and agents. Use [telemetry](observability.md) to distinguish a busy host from a slow warehouse or an exhausted connection allowance before recommending more hardware.

## Acceptance scenarios

Run the [mixed workload](engineering.md#250-people) on 2 cores / 4 GB, 4 cores / 8 GB and 8 cores / 16 GB. These are benchmark profiles, not supported user counts. Record service placement, peak and steady memory, throughput, queue age, tail latency, rejected requests and recovery time on each. Report where each profile saturates.

- Sustain a backfill alongside dashboards and approvals. Drive the host into pressure, then remove the load. Check that approvals remain available, rejected requests were never accepted, queued work drains and memory returns to a stable range.
- Exhaust each sandbox limit independently. Check that unrelated work continues, resources are reclaimed and an interrupted outside action is not blindly retried.
