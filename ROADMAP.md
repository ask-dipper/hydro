# Roadmap

What we plan to build, in order. There are no dates, and later steps may change.

We start with one routine, ad budgets, and build outward from it. Each step adds only what that routine needs. A second routine will show us what should be general.

1. **One routine, start to finish.** Fake ad data in, an approved change out, and a record of why. Suggestions and limits work now. Approvals and history are next. [Draft spec](docs/specs/001-ad-budgets.md)
2. **Real data in, read-only.** Declare a real source, pull from it on demand and keep the history. Ad changes stay fake.
3. **Analysis and schedules.** SQL first, then Python, running every Monday. A shared model of the business's numbers waits until two routines need the same one.
4. **Look back.** Compare what happened with what was expected, and keep the lesson.
5. **Real changes out.** Last, because it needs the most safety work: `dipper serve` to hold the credentials, a sandbox for routine code, approvals only a person can give, and protection against a restored or copied server acting on old information.

A choice of AI model for each job, with its cost recorded, comes in when a routine first needs judgement.

## State and context

These grow with every step.

- **State** is what is happening and what happened. Dipper writes it, in its own database.
- **Context** is what the business knows. People and Dipper write it, in files or wherever it's already kept, such as Notion.

Business data, such as ad results, is separate from both. It lives in storage the business chooses.

| Step | State | Context |
|---|---|---|
| 1. One routine | Proposals, approvals and results | A notes file, shown beside each proposal |
| 2. Real data in | When each source was last pulled, and whether it worked | What the data means, such as "spend excludes tax" |
| 3. Analysis and schedules | Work that waits for days, and who has it | Notes about a campaign or supplier, shared by every routine that touches it |
| 4. Look back | Expected against actual | Lessons Dipper suggests and a person accepts |
| 5. Real changes out | Safe recovery after a crash or restore | Who may see what |

Context advises. Anything that must never happen is a limit, which code enforces.
