---
name: code-review-gate
description: Read-only technical audit of diffs against contracts, Blast Radius scope, edge cases, security, and test evidence.
---

# Skill: Cross-Review Gate (Gate 2 Read-Only)

Use this skill when auditing a branch or task diff prior to merge.

## Audit Checklist

1. **Scope (Blast Radius):**
   - Check the list of changed files. Any file outside `allowed_files` (except `.swarm/handoffs/<TASK_ID>.md`) is an immediate violation.
2. **Contract Compliance:**
   - Compare signatures, exported names, types, return shapes, and thrown errors against `.swarm/CONTRACTS.md`.
3. **Security and Hygiene:**
   - Zero secrets, API keys, tokens, `.env` files, unsafe commands, or dead code/placeholders (`TODO`, `throw new Error("Not implemented")`).
4. **Edge Cases and Tests:**
   - Confirm the implementation handles edge cases defined in `.swarm/SPEC.md` and that the handoff includes real passing `verify_cmd` evidence.
5. **Objective Verdict:**
   - Return `VEREDICTO: APROVADO` or `VEREDICTO: REJEITADO` with a numbered list (file, reason, and required fix).
