---
name: tdd-implement
description: Implement code with strict TDD discipline from frozen contracts (.swarm/CONTRACTS.md), dependency handoffs, and deterministic verification (verify_cmd).
---

# Skill: Deterministic TDD Implementation

Use this skill when implementing a module or task (both in fast-lane mode and inside a swarm worktree).

## Mandatory Flow

1. **Load Minimal Relevant Context:**
   - Read the relevant section of `.swarm/CONTRACTS.md`, handoffs from dependencies (`depends_on`), and target tests.
2. **Confirm Red (if tests exist):**
   - Run `verify_cmd` once to observe exactly what is missing or failing.
3. **Implement Only What Is Needed:**
   - Write clean, modular code strictly inside `allowed_files`.
   - Handle every edge case defined in the contract (invalid inputs, empty values, wrong types, tie-breaking).
   - Never introduce external dependencies not specified in the contract.
4. **Confirm Green (Gate 1):**
   - Run `verify_cmd` and confirm 100% passing output (`0` failures).
5. **Record Useful Handoff for Downstream Tasks:**
   - If the task belongs to a swarm, write a short `.swarm/handoffs/<TASK_ID>.md` (< 30 lines) covering what was implemented, key technical decisions for dependent tasks, and the exact `verify_cmd` output.
