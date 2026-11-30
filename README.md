# dsh-task-folding

A plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH): the agent wraps
its work in named tasks, and every finished task is folded into a short summary. The original messages
stay in the session log and can be brought back on demand with `fold_recall`.

- **Two tools** open and close a unit of work. The model writes the summary itself in `task_end`, so a
  fold costs no LLM call and does not delay the next step; an LLM-generated summary is a fallback for
  tasks the model closed without a usable one.
- **State comes from the log**, not from the text of tool results: a session projection reads
  `tool/result.data.meta` plus the host's own lifecycle events, so a restart replays the same state.
- **Folding is a host compaction transaction** over the finished span. The originals remain in the
  journal and `fold_recall` brings them back verbatim.

## Install

```sh
# the release asset: a frozen copy, and the unit every release publishes
dsh plugin add https://github.com/hametovbr/dsh-task-folding/releases/download/v0.3.1/dsh-task-folding-0.3.1.tgz
dsh plugin add github:hametovbr/dsh-task-folding#v0.3.1    # or straight from the repository
dsh plugin add /path/to/dsh-task-folding                   # or from a checkout, as a link
```

There is no registry publication: the release is the distribution point
([ADR 0011](docs/adr/0011-github-release-distribution.md)). Each release attaches the tarball, its
checksum and a build attestation, so an install can be checked before it is trusted — swap the version
in all three lines for the release you want:

```sh
sha256sum -c dsh-task-folding-0.3.1.tgz.sha256
gh attestation verify dsh-task-folding-0.3.1.tgz --repo hametovbr/dsh-task-folding
```

A new bundle is resolved at boot, so restart DSH afterwards; `dsh --profile <p> --dump-config` shows
the row the boot will compose. The settings card lives on the plugin's page, and the dock above the
composer stays hidden until `showTaskBar` is on.

Requires DSH `0.2.2-rc.5` or newer; the plugin declares its host peers and refuses nothing silently —
if the compaction engine is unavailable it says so and leaves folding off while the tools keep working.

## What the model gets

| Tool | Purpose |
|---|---|
| `task_begin` | Open a task: `{ title }`. Nesting is allowed; the tool result reports the id, the depth, the span start and the verdict threshold. |
| `task_end` | Close the innermost task: `{ summary, outcome? }`. The verdict (`folded` / `below-floor` / `delegated`) comes back as data, so no phrasing depends on it. |
| `fold_recall` | Read a fold back: `index` (page through the span's messages), `range` (return those messages) or `grep` (search them). |

A prompt section teaches the discipline: open a task before a stretch of work, close it with a summary
that says what changed and what remains, and nest only when the work really has parts.

A committed checkpoint keeps what a summary cannot regenerate: the human's own inbound messages of the
region are quoted verbatim, plugin-authored ones (an advisor note, a message this plugin has never
seen) are named by kind and sequence number with a `fold_recall` pointer instead of being quoted back
into the surface their author re-reads, and context the host re-injects every turn is dropped. The
model's own text is sanitised of a copied trailer or heading, so a checkpoint carries exactly one
heading and one trailer. See [ADR 0009](docs/adr/0009-fold-keeps-user-text.md).

## Settings

Every setting is live (changing it takes effect without a restart) and reachable from the plugin's page
in the Plugins section of the web app:

| Setting | Default | Meaning |
|---|---|---|
| `minSpanTokens` | `2000` | A closed task smaller than this is never folded. |
| `delegateEnabled` | `true` | Generate a summary with the LLM when the model's own is missing or unusable. |
| `minSummaryChars` | `200` | A summary shorter than this counts as missing. |
| `maxSummaryRatio` | `0.5` | A summary larger than this share of the task is unusable. |
| `staleTaskSteps` | `25` | Remind the model about a task open this many assistant messages. |
| `showTaskBar` | `false` | Show the task dock above the composer. |
| `summarizationProvider` | `''` | Provider for generated summaries; empty uses the session's route. |
| `summarizationModel` | `''` | Model for generated summaries; set together with the provider. |

## Measured cost

Folding must not cost the provider's cache: a generated summary replays the session's own request
prefix, so only its instruction is new input. The delegate fold measured **99.1 % cache-hit against a
median of 99.3 % over the session's main requests** (−0.2 pp; floor 80 %). Reproduce it on any journal:

```sh
node scripts/verify-cache.js <session journal>
```

The evaluation protocol, the configurations and the metrics live in
[docs/06-testing.md §5](docs/06-testing.md#5-evaluation-protocol); [M7's report](m7/REPORT.md) holds
the measured numbers with the method that produced them.

## Why another plugin

The idea was first implemented by [yindf/taskfold](https://github.com/yindf/taskfold). Its v0.40.1
showed the concept works, but the implementation rests on three decisions that keep producing bugs:
state reconstructed by parsing the English text of tool results, task boundaries anchored on whole
assistant messages, and folding done by subclassing an internal host class located by walking
`node_modules`.

This project keeps the concept and replaces the foundation:

| | taskfold 0.40.1 | dsh-task-folding |
|---|---|---|
| Source of state | rendered result text (`'Task ended: '…`) | `tool/result.meta` + a session projection |
| Boundaries | anchor on an assistant message; "one task-mark call per message" rules | cuts between completed call batches; no message rules |
| Who writes the summary | a separate LLM call per fold | the model itself, in `task_end`; an LLM call only as a fallback |
| Fold latency | blocks the next agent step for the duration of an LLM call | milliseconds (model-free replacement) |
| Recall | JSONL files on disk + the log | the log only |
| Tools / prompt | 4 tools, ~2k tokens per request | 3 tools, ~730 tokens |

## Development

```sh
npm test            # unit, property, replay and component tests
npm run coverage    # tests + the gate for every host/**/*.js (>=90 % lines, >=85 % branches, >=80 % functions)
npm run typecheck   # tsc --noEmit --checkJs
npm run lint        # eslint + prettier --check
npm run perf        # latency guards (kept out of `npm test`: they measure wall time)
npm run contract    # live check against a published DSH release (weekly in CI)
npm run e2e         # headless end-to-end session against a scratch DSH home (nightly in CI; needs an API key)
npm run release:check  # every gate a release must pass, including contract and e2e
```

A published GitHub Release on a tag that names the `package.json` version is the release:
`.github/workflows/release.yml` (1) runs the same `npm run release:check` gate on that tag and refuses a
tag that disagrees with `package.json`, (2) packs the gated tree, writes the checksum beside the tarball,
attests it and attaches both files to the release, and (3) installs the **attached** tarball into a
scratch profile for the headless acceptance run. The only secret it needs is `DEEPSEEK_API_KEY`; the
upload uses the workflow's own `GITHUB_TOKEN` (Details: [docs/09 §3](docs/09-testing-plan.md)).

The design lives in [`docs/`](docs/README.md); [`HANDOFF.md`](HANDOFF.md) says where the work stands.

## License

MIT — see [LICENSE](LICENSE).
