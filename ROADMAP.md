# Roadmap

What we plan to build, in order. There are no dates, and later items may change.

## Now

- Project setup: checks, tests and releases.

## Next: one job, start to finish

Suggest and make ad budget changes, using made-up data and a fake ad platform.

- A file describing the job becomes a `dipper` command.
- A limit is enforced in code, whoever or whatever runs the command.
- A change that needs approval waits for a person.
- Every change is recorded before and after it is attempted. If the result is unknown, Dipper says so and doesn't try again blindly.

## Later

- `dipper serve`, so a team can share one installation that holds the credentials.
- Schedules, and work that can wait for days.
- Real connections. First, a restored or copied server must be unable to act on old information, and the code people add must run in a sandbox.
- A choice of AI model for each job, with its cost recorded.
