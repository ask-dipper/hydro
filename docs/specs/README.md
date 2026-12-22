# Specs

A spec says what something should do and why, without saying how it's built. Write one when people could reasonably disagree about the behaviour. Skip it for small changes.

Name the file `NNN-short-name.md`, using the next free number. Keep it true: if the behaviour changes, update the spec in the same pull request.

```markdown
# Name

**Status:** draft, approved, shipped or replaced by [NNN](NNN-short-name.md)

## Problem

Who has it, and what happens today.

## Behaviour

What the user does and sees, with example commands and output. Include what happens when things go wrong.

## Not included

## Done when

Statements an end-to-end test can check.

## Open questions
```
