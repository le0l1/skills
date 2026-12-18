---
name: fusion
description: Use one persistent Paseo Pi sidekick agent as the primary code implementer while the lead agent plans, delegates, reviews diffs, and runs final verification/tests. Apply when a task benefits from a long-lived implementation partner. Do not use for parallel agents or worktree orchestration.
---

# Fusion

Fusion keeps the current agent as the **lead (architect, reviewer, and final verifier)** and maintains one persistent **sidekick agent (primary implementer)** created and managed through the **paseo** skill.

Default division of labor:

- **Lead owns**: task scope, design/plan, delegation briefs, diff review, final testing/verification (cross-package regression, builds, real-entry/smoke runs), and the user-facing response. **For implementation tasks, the lead does not write the main implementation code itself.**
- **Sidekick owns**: both broad codebase exploration (when needed to keep lead context lean) and writing the implementation code (plus scoped tests/builds/checks before handing back), reporting actual changes and command outputs.

Do not invert these roles (e.g., do not have the lead write the main implementation while sending only read-only structure/test checks to the sidekick).

## Prerequisites

Read and follow the **paseo** skill before looking up, creating, resuming, or messaging the sidekick agent.

- **Always create and operate the sidekick via Paseo** (`list_profiles`, `list_providers`, `list_models`, `inspect_provider`, `list_agents`, `create_agent`, `send_agent_prompt`, `get_agent_status`, `get_agent_activity`).
- **Never** use built-in subagent or swarm tools (`invoke_subagent`, `define_subagent`, `swarm`) to create or replace the Fusion sidekick.

## Sidekick model & operating model

Maintain **exactly one** persistent sidekick agent for the current project and workspace.

The default sidekick uses Paseo's **`pi` provider** with a fast, cost-effective model configured on the host (for example `pi/<vendor>/<model>` such as `pi/deepseek/deepseek-chat`):

- Paseo provider: `pi`
- Model ID under `pi`: `<vendor>/<model>` (chosen from `list_models(provider: "pi")`)
- `create_agent.provider` value: `"pi/<vendor>/<model>"` (the `pi/` prefix is required; do not pass `"<vendor>/<model>"` alone, and keep the model's own slashes intact)
- `settings`: `{ "thinkingOptionId": "high" }` (or another thinking option exposed by `list_models` for the chosen model)
- Never pass `modeId`: Pi has no permission modes in Paseo (`modes: []`, no mode selector), so `modeId` values such as `auto-review` belong to Codex and must not be sent.
- Paseo cannot gate a Pi sidekick's permissions, so every brief must spell out the allowed scope and the forbidden actions (push, publish, deploy, production SQL/DDL, deletion, shared config changes).

### Start-of-task confirmation (required)

Before the first delegation of a task, confirm the sidekick model with the user once via `ask_user`:

- check `list_profiles` and `list_models(provider: "pi")` to propose a default Pi sidekick configuration (for example the existing Fusion sidekick's model, or a fast `pi/<vendor>/<model>` model with `thinkingOptionId: "high"`);
- build the alternative options from `list_models` for `pi` (other Pi models and their thinking options) plus a free-form option for another provider/model;
- proceed with the confirmed choice and keep it for the rest of that task; if it differs from an existing sidekick's current runtime settings, switch that sidekick with `update_agent` (`settings: { model, thinkingOptionId }`, no `modeId` for Pi) instead of creating a second one.

If the user declines the default, do not argue or fall back silently: use what they choose and note it in the final summary. Skip this confirmation only when the user already named a model clearly in the current request, or already answered it for the task in progress.

This sidekick profile is the default **code writer** for Fusion implementation tasks, while the lead stays focused on planning, reviewing diffs, and running final verification. When a feature spans multiple steps, break it into sequential bounded coding briefs for the sidekick rather than pulling the main implementation back into the lead. Do not create worktrees, branches, parallel workers, or a second sidekick agent to recover from a failure.

If the selected `pi/<vendor>/<model>` is unavailable in Paseo, run `list_models` for `pi` and report the unavailability to the user; choose another lower-cost `pi` model only after reporting the fallback in the lead's final summary. Do not silently switch providers, models, or thinking options.

Before creating an agent:

1. Read the **paseo** skill and call `list_profiles`. Only materialize a profile if one is explicitly configured for Fusion with the confirmed model (or the user explicitly asks for a specific profile). Otherwise use the confirmed `pi/<vendor>/<model>` settings above and verify availability with `inspect_provider(provider: "pi/<vendor>/<model>")` (or `list_providers` / `list_models`).
2. Call `list_agents` filtered by `cwd` (current project path) and look for an existing Fusion sidekick whose `labels` identify it (`labels.fusion == "sidekick"`, or legacy `fusion-side-agent` label) and whose workspace/provider/model match.
3. Reuse that existing sidekick via `send_agent_prompt` when it is idle or can accept a queued follow-up.
4. Call `create_agent` only when no matching sidekick exists:
   - `title`: `"[Fusion] <project-or-workspace>"`
   - `provider`: `"pi/<vendor>/<model>"`
   - `settings`: `{ "thinkingOptionId": "high" }` (no `modeId`)
   - `notifyOnFinish`: `true`
   - Omit `workspaceId` when agent-scoped on the same host (Paseo defaults to the current workspace), or pass the current `workspaceId` explicitly. Never create a new worktree workspace.
   - `labels`: object identifying the sidekick stably:
     ```json
     {
       "fusion": "sidekick",
       "cwd": "<absolute-project-path>",
       "workspace": "<workspace-id>"
     }
     ```
     (omit `"workspace"` if no workspace id is available yet).

Do not archive or recreate the sidekick after every task. Stop, reset, or replace it only when the user explicitly asks or when Paseo reports that the session cannot be recovered.

## Delegation brief

Send a self-contained brief with the smallest context needed, and reuse the sidekick's persistent context to preserve prompt caching:

- **Initial or new-task brief**:
  - the exact task (read-only exploration vs. bounded implementation) and file or module boundary
  - relevant file/doc paths (let the sidekick read files instead of pasting large excerpts)
  - project instructions, constraints, and compatibility requirements
  - observable success criteria
  - scoped mechanical self-checks the sidekick must run before returning (e.g. package build, typecheck, lint, unit tests; or for exploration, exact file paths, line ranges, and symbols to return)
  - the required report format
- **Incremental follow-up brief** (same task/context):
  - rely on the sidekick's existing session context and prompt cache—do not re-paste background or full instructions
  - state only review findings, incremental delta/fixes, and which checks to re-run

Use this report format in implementation briefs:

```text
Report when finished with:
1. Changed scope (`git diff --stat` for this task, files changed, and purpose of each change)
2. Scoped checks/commands actually run and their pass/fail results
3. Unverified items, remaining risks, failures, or blocked items
4. Any decision that needs the lead's review
```

Do not forward the entire lead conversation. Do not assign overlapping edits while the sidekick is running.

## Paseo lifecycle

Use Paseo tools according to the **paseo** skill:

- `list_profiles` and `inspect_provider` (`provider: "pi/<vendor>/<model>"`) before choosing launch settings
- `list_agents` (filtered by `cwd`) to find the persistent sidekick by labels, workspace, and model
- `create_agent` once when no matching sidekick exists (`provider: "pi/<vendor>/<model>"`, `settings: { thinkingOptionId: "high" }`)
- `send_agent_prompt` to assign work or send a follow-up (omit `activeTurnBehavior` so messages queue safely; only use `steer` or `interrupt` for urgent course corrections per the **paseo** skill)
- `get_agent_status` and `get_agent_activity` for diagnosis when needed
- `notifyOnFinish: true` on `create_agent` and `send_agent_prompt`, then finish your turn and wait for Paseo's completion notification instead of polling

If the sidekick is already running, do not start another one. Wait for its completion notification or queue a follow-up via `send_agent_prompt`. If it is stopped or unrecoverable, inspect its status/activity via Paseo once; if recovery fails, report the blocker and ask the user before creating a replacement.

## Two-tier verification (Sidekick self-check + Lead review)

A sidekick report is evidence to inspect, not a completion claim. Keep verification split cleanly:

- **Sidekick mechanical self-check (before returning)**: run the scoped build, typecheck, lint, or unit tests specified in the brief so handoff code compiles and passes local checks.
- **Lead review & final verification (after return)**:
  1. Inspect `git diff` and the affected files for architectural fit, repository rules, edge cases, and security boundaries.
  2. Run the broader or final project checks required by repository instructions (cross-package regression, integration, or real-entry/smoke verification).
  3. Confirm that the observed result matches the success criteria.
  4. Report completed, verified, unverified, and blocked items separately.

The sidekick inherits the user's authorization boundaries. Never let Fusion silently authorize deletion, production changes, deployment, publishing, push, or shared configuration changes.

## When not to delegate & reclaim rule

Handle a task directly in the lead **only** when:

- the entire change is tiny (for example, a 1–2 line fix where delegation is pure overhead), or
- only an architectural/user decision is needed before delegating coding, or
- **Reclaim after repeated failure**: the sidekick fails or stalls on the same localized logic across **2 consecutive review/fix rounds**, or requires tight real-time structural judgment across files. In that case, the lead may reclaim and patch that localized piece directly, note why in the final summary, and hand subsequent bounded tasks back to the sidekick.

Do **not** use "the sidekick might edit the same files" as a reason for the lead to take over main implementation: instead, let the sidekick do the code edits while the lead holds off on editing those files, reviews the diff, and sends incremental follow-up briefs for fixes. Keep the sidekick available for the next bounded task.
