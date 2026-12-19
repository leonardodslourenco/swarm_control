---
name: swarm-architect
description: Decompose a project or feature into the Blackboard trio (.swarm/SPEC.md, .swarm/CONTRACTS.md, .swarm/TASKS.json) with a valid DAG, disjoint allowed_files, and deterministic verify_cmd.
---

# Skill: Swarm Architect (Level 0 Blackboard)

Use this skill when planning a full project or new feature for swarm execution.

## Mandatory Checklist

1. **`.swarm/SPEC.md` (Vision and Acceptance Criteria):**
   - Define the goal, stack/runtime, functional and non-functional requirements, and global test command.
2. **`.swarm/CONTRACTS.md` (Frozen Contracts):**
   - Specify exact signatures (file paths, exported symbols, parameters, return types, exceptions, and invariants).
   - Must be precise enough that two parallel modules integrate cleanly without direct communication between executors.
3. **`.swarm/TASKS.json` (DAG + Diamond Topology):**
   - Every task must define: `id`, `title`, `description`, `status` (`"pending"`), `depends_on`, `allowed_files`, `verify_cmd`, `attempts` (`0`).
   - **Disjoint waves:** independent tasks that can run in parallel must **never** overlap in `allowed_files`.
   - **Right granularity:** each task should own 1 to 3 files in `allowed_files` and fit within <= 15 turns.
   - **Dedicated integration wave:** modules that wire multiple components together go in a downstream task with explicit `depends_on` (for example `["T-01", "T-02"]`).
4. **Frozen Tests Before Wave 1:**
   - Whenever possible, create test files and minimal stubs before Wave 1 so `verify_cmd` validates the real contract without allowing executors to weaken tests.
5. **Final Validation:**
   - Run `node scripts/swarm-run.mjs --dry-run` to confirm the DAG has no cycles, missing dependencies, or file overlaps.
