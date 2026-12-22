# Skills

Personal agent skills for coordinating coding workflows via [Paseo](https://paseo.sh) and delivering interactive reports.

## Included skills

| Skill | Directory | Summary | Requirements |
| --- | --- | --- | --- |
| **Fusion** | [`skills/fusion/`](skills/fusion/) | Lead + one persistent Paseo Pi sidekick partner. The lead plans, delegates bounded briefs, reviews diffs, and runs final verification while the sidekick owns code implementation. | Paseo MCP (`paseo` skill) |
| **Swarm** | [`skills/swarm/`](skills/swarm/) | Coordinator + up to 4 named parallel Workers + 1 independent Verifier in the same Paseo workspace, backed by a deterministic local task board (`scripts/swarm.mjs`) with per-session member pooling and expiration reclaim. | Paseo MCP (`paseo` skill), Node.js `>= 20` |
| **Canvas Brief** | [`skills/canvas-brief/`](skills/canvas-brief/) | Single-file offline interactive HTML brief (zoned whiteboard canvas + document view + detail & review drawer + card-by-card tour + Markdown feedback / offline snapshot loop). Canvas review & prototype preview design inspired by [tt-a1i/html-canvas](https://github.com/tt-a1i/html-canvas). | Node.js (zero dependencies) |

## Installation

### Using `npx skills` (Recommended)

Install all skills or pick specific ones with the [Skills CLI](https://github.com/vercel-labs/skills):

```bash
# Install all skills in this repository
npx skills add le0l1/skills

# Install a single skill
npx skills add le0l1/skills --skill fusion
npx skills add le0l1/skills --skill swarm
npx skills add le0l1/skills --skill canvas-brief

# List available skills without installing
npx skills add le0l1/skills --list
```

### Manual symlink

Clone the repository and symlink the skill folders into your agent's skills directory (for example `~/.agents/skills/`):

```bash
git clone https://github.com/le0l1/skills.git
cd skills
ln -s "$PWD/skills/fusion" ~/.agents/skills/fusion
ln -s "$PWD/skills/swarm" ~/.agents/skills/swarm
ln -s "$PWD/skills/canvas-brief" ~/.agents/skills/canvas-brief
```

> Both skills expect you to pick an available Paseo provider/model (such as a `pi/<vendor>/<model>` model discovered via `list_models`) when starting a task. Runtime task boards for `swarm` are stored locally under `sessions/` inside the installed skill folder and excluded from Git.

## Testing

Run the test suites:

```bash
node --test skills/swarm/tests/pool.test.mjs
node --test skills/canvas-brief/tests/canvas-brief.test.js
```
