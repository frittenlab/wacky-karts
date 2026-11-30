# How Wacky Karts was built

Wacky Karts was an experiment: can a self-hosted open-weight model build a complete,
tested browser game from a written plan, with a human only planning, play-testing and
steering? Almost all of the code, tests and deployment files were written by an AI
coding agent. The human wrote no game code.

## Models and tools

| Role                                                     | Model / tool                                                           |
| -------------------------------------------------------- | ---------------------------------------------------------------------- |
| Implementation (all code, tests, Helm chart)             | **GLM-5.3** by Z.ai, self-hosted                                       |
| Coding agent                                             | **opencode**, running GLM-5.3 against the self-hosted endpoint         |
| Planning, plan updates, troubleshooting, review guidance | **Claude** (Anthropic), in the Claude app                              |
| Model serving                                            | **vLLM** on **OpenShift AI** (KServe), 8× NVIDIA H200, tensor parallel |

GLM-5.3 ran entirely on our own GPUs: no code or prompts went to a hosted model API
during implementation. It is a text-only model, so it never saw the game. Every visual
check was done by a human.

## The process

### 1. A plan first

Before any code was written, the game was specified in [`PLAN.md`](../PLAN.md): goals,
hard rules (original IP only, no runtime downloads, no cluster access), tech stack,
controls, physics, tracks, AI, modes, audio, container and Helm deployment, quality
gates, and a list of milestones, each with a measurable "done when".

### 2. One milestone per session

The agent worked through the milestones in order, one per fresh session:

| Milestones | Content                                                                      |
| ---------- | ---------------------------------------------------------------------------- |
| M1–M4      | Project skeleton, drivable kart, race logic, drifting and AI opponents       |
| M5–M6      | Items, three tracks, menus, Grand Prix                                       |
| M7–M8      | Container image and Helm chart, polish                                       |
| M9         | Track containment fixes, debug overlay, falling off and respawning           |
| M10        | 8-bit music engine and sound rework                                          |
| M11        | Rebuilt track layouts with bridges, split routes, hazards and start gantries |
| M12        | Faster game, clearly different difficulty levels, aggressive AI              |
| M13        | Scenery, sky, trackside banners, rename to Wacky Karts                       |
| M14        | Eight characters and four karts with different stats                         |
| M15        | Graphics upgrade with CC0 models, PBR materials and effects                  |

After each milestone the agent ran every quality gate, ticked the milestone in the
plan, committed and stopped, so the result could be play-tested before the next step.

### 3. Quality gates

Every milestone had to pass: ESLint and Prettier, a strict TypeScript typecheck, the
unit tests (435 at the end), a production build, Playwright smoke tests including a
full Grand Prix soak with containment checks, and offline checks of the container and
Helm chart (`hadolint`, `helm lint`, `kubeconform`).

### 4. Play-testing and fix rounds

Tests catch a lot, but not everything. Play-testing found karts hovering above the
grass, invisible walls where the player should have fallen off, bridge pillars without
collision, missing road under bridges, cut-off text and a menu that didn't fit the
screen. Each finding went back to the agent as a short fix request with concrete new
tests, so the same kind of bug is now caught automatically. The plan grew from 8 to
15 milestones this way.

## What we learned

- **A precise plan matters more than anything else.** Most fix rounds came from things
  the plan didn't specify, not from bad code.
- **Tests must drive the game the way a player does.** Tests that placed the kart
  directly at an edge passed, while the real game was broken.
- **Visual and geometry checks need their own tests:** visible barriers at every
  boundary, nothing blocking the road under a crossing, text that fits its box.
- **Keep sessions small.** One milestone per session, one agent per working tree.
- **Long agent responses need long timeouts** on the serving side; the default 30 s
  router timeout broke the first runs.

Decisions and root causes of every bug fixed are recorded in
[`docs/DECISIONS.md`](DECISIONS.md).
