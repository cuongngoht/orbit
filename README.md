# Orbit

**AI employees that do real work, on your own server, under your rules.**

Orbit turns AI coding tools into a small company that you run. Each AI employee has a role, a desk, a manager and a queue
of work. It plans, writes code, researches, asks when it is stuck, and hands in files for you to accept. Your policy
decides each action before it happens, and a record shows who did what and who allowed it.

It runs in Docker on a machine of yours, and works with the AI you already have: **Claude Code**, **OpenAI Codex** or
**Google Antigravity**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="integrations/orbit-web/docs/images/today-dark.png">
  <img alt="Orbit Today: fourteen things need you, each with why it is there, who waits for it and until when; beside them the day's briefing and a plan" src="integrations/orbit-web/docs/images/today.png">
</picture>

*Orbit Today: what needs you this morning, why, and until when. Everything in these pictures is made up.*

[Try it](#try-it-on-your-machine) · [What you can do](#what-you-can-do) · [How you stay in control](#how-you-stay-in-control) ·
[Good habits](#good-habits-for-the-first-weeks) · [Words you will meet](#words-you-will-meet) · [Documentation](#documentation)

## Which Orbit do you need?

Two things in this repository are called Orbit. They share the same idea: an AI's work counts once there is evidence for
it, and what matters is decided by a person.

| | It is for | Start with |
| --- | --- | --- |
| **Orbit Web** 0.9.0 | A person or a team who wants AI employees, one list of the day's work, a policy and a record, in the browser | [Try it](#try-it-on-your-machine), just below |
| **The Orbit plugin** 0.7.0 | A developer who works in Claude Code, Codex, Antigravity CLI or Grok Build, and wants a change taken from goal to verified result in their own checkout | [Orbit in your coding tool](#orbit-in-your-coding-tool) |

The rest of this page is about Orbit Web.

## Try it on your machine

**You need**

- Docker with Compose 2.24.4 or newer: Docker Desktop on macOS and Windows (type the commands in WSL 2), Docker Engine on
  Linux.
- 4 CPUs, 8 GB of memory and 35 GB of free disk for Docker. That lets one AI employee work at a time; with more CPUs and
  memory, more of them work side by side. 20 GB of the disk are set aside for their files; `ORBIT_WEB_WORKFORCE_POOL_SIZE=8g`
  in `.env` sets aside less.
- A subscription or an API key for Claude Code, OpenAI Codex or Google Antigravity. You can look around without one, but no
  AI works then.

**Start a trial**

```bash
git clone https://github.com/cuongngoht/orbit.git
cd orbit/integrations/orbit-web/docker
(umask 027 && openssl rand -hex 32 > allocator.secret) && sudo chown 0:10001 allocator.secret
echo "COMPOSE_FILE=compose.yaml:compose.trial.yaml" > .env
docker compose up -d --build
```

The third line makes the secret two of its containers know each other by; the fourth says that this is a trial. The first start
builds the image, which takes some minutes. Then open <http://localhost:3000> and sign in as `admin` with the password
`123456`. Everybody knows that password, so a trial answers this machine only, and a red bar asks you to change it.

**Your first hour**

1. **Connect an AI.** *Settings → AI Connections*: sign in with your subscription, or enter an API key.
2. **Ask for something small.** *New session*: say what you want, and watch it work. For code of yours, sign in to GitHub or
   Azure DevOps first, in *Settings → Connectors*, and choose the repository.
3. **Open your company.** *Office → Overview → Activate the company*, then *Hire employee*: a name, a role, an AI and what it
   may use of the machine.
4. **Give a first piece of work.** *Assign work*: the goal, the files you want back, and what makes them good enough.
5. **Read what comes back.** It waits under *Needs me*. Accept it, or say what should be different.
6. **Put your own day in order.** *Settings → Connections*: sign in as yourself and choose what to watch. *Today* then shows
   what needs you. By itself, this sign-in gives no AI access to anything.

**Stop it, or remove it**

In the same folder, `docker compose down` stops Orbit and keeps everything, and `docker compose up -d` starts it again. These
three remove all of it, the employees' files included:

```bash
docker compose stop orbit-web orbit-allocator
docker compose run --rm --entrypoint node orbit-allocator /opt/orbit-web/apps/api/dist/allocator/main.js destroy-storage --confirm=orbit-web-workforce
docker compose down -v
```

**When you want to keep it**, remove the trial and follow [Run it](integrations/orbit-web/README.md#run-it) in the manual (the
`allocator.secret` you made can stay): a real first administrator, passwords of your own, an https address if others or
Microsoft Teams have to reach it, backups, and how to run published images without this repository.

## What you can do

### See what needs you each morning

**Orbit Today** puts your issues, work items and review requests from GitHub and Azure DevOps, what people wrote to you in
Microsoft Teams, and what waits for your decision in Orbit into one list. It says why each thing is there, who waits for it,
until when, and what could not be read. A briefing is ready at the hour you choose, with no browser open and no AI. Reading
all this changes nothing at those services. ([More](integrations/orbit-web/README.md#orbit-today-what-needs-you-and-why))

### Give whole pieces of work to AI employees

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="integrations/orbit-web/docs/images/office-floor-dark.png">
  <img alt="The company's floor: departments as rooms, each AI employee at a desk with what it is working on" src="integrations/orbit-web/docs/images/office-floor.png">
</picture>

You hire employees into departments, each with an AI, a model and limits of its own. A mission says the goal, the files you
want back and what makes them good enough. A manager splits it, colleagues work side by side, and you follow who has it now.
Nothing is finished because an AI says so: you accept the result, or ask for a revision.
([More](integrations/orbit-web/README.md#the-office-ai-employees))

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="integrations/orbit-web/docs/images/mission-overview-dark.png">
  <img alt="A mission shared between departments: who has which part, what each hands in, and what is done" src="integrations/orbit-web/docs/images/mission-overview.png">
</picture>

### Get pull requests that were checked

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="integrations/orbit-web/docs/images/factory-delivery-dark.png">
  <img alt="A delivery of the Software Factory: verified, approved, opened as a pull request, and each check passed on exactly this commit" src="integrations/orbit-web/docs/images/factory-delivery.png">
</picture>

You accept a requirement and hand it to the **Software Factory**. Its engineer makes the change, and it is verified apart
from them. Once you approved it, Orbit opens the pull request at GitHub or in Azure Repos, reads GitHub Actions or Azure
Pipelines itself, and lets you accept only what passed on exactly that commit. Merging and deploying stay yours.
([More](integrations/orbit-web/README.md#a-pull-request-of-the-factorys))

### Chat, code and research

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="integrations/orbit-web/docs/images/workspace-chat-dark.png">
  <img alt="A chat that mended a rounding error in a repository: the files it changed, the tests it ran, and what it says at the end" src="integrations/orbit-web/docs/images/workspace-chat.png">
</picture>

Not everything needs a company. Start a chat on a repository of yours, or on none, and pick the model and the mode. Or open a
research workspace: ask your documents and web pages, and get answers that quote the passage they rest on.
([Chats](integrations/orbit-web/README.md#use-it), [research](integrations/orbit-web/README.md#research))

## How you stay in control

```mermaid
flowchart LR
  A["An AI employee<br>wants to act"] --> B{"Your policy"}
  B -- allowed --> D["It happens"]
  B -- "a person first" --> C["You see exactly<br>that action"]
  C -- approve --> D
  C -- reject --> E["It does not happen"]
  B -- denied --> E
  D --> F[("The record")]
  E --> F
```

- **The policy comes first.** Every action has a rule: allowed, denied, or a person first. What no rule names is not allowed.
- **Some things are only yours.** Approving, giving access and changing the policy can be given to no AI, whatever a rule
  says.
- **An approval is for one action, once.** You see what would be sent and where. If anything of it changes, you are asked
  again.
- **An employee never holds your sign-ins.** Orbit itself talks to GitHub, Azure DevOps and Microsoft Teams, and hands the
  employee only the answer.
- **Each try has two containers of its own.** One has the tools and no credential, the other has the AI's sign-in and no tools
  but Orbit's. Both are checked before the work begins and removed when it ends.
- **Every decision is on the record.** Each entry is chained to the one before it, so a change afterwards shows.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="integrations/orbit-web/docs/images/approval-dark.png">
  <img alt="An approval: the pull request an AI employee wants opened, why you are asked, and what your yes allows" src="integrations/orbit-web/docs/images/approval.png">
</picture>

> [!IMPORTANT]
> **A new account starts open, so that you can try things.** Every employee may read and write a repository you register, but
> never its default branch, and may ask every knowledge base you add. Most actions go ahead without you. These wait for
> you from the start: a pull request of the Software Factory, a message to Microsoft Teams, and a deployment or a database
> migration in production. Tighten the rest before you connect what matters: that is the second habit below.

## Good habits for the first weeks

1. **Start where nothing can break.** Use the trial, on a repository nobody depends on.
2. **Tighten, then connect.** In *Governance → Policy*, tick *You approve first* for `connector.write`, `repository.push` and
   `email.send`. After you register a repository, set what everybody may do with it in *Office → Company
   settings → Access*: *No access* or *Read only* for the company, more for the department that needs it.
3. **Say what good looks like.** An employee works towards the goal, the files and the criteria you wrote. A vague goal comes
   back as a vague result.
4. **Begin small.** One AI, one employee, one mission. Read its timeline, then hire the second. For employees who work on
   their own, use an API key: personal subscriptions are meant for ordinary use by one person.
5. **Name the checks.** Tell the Software Factory which GitHub Actions workflows or Azure Pipelines have to pass. Without one, no
   pull request of its own can be accepted.
6. **Give what runs by itself a limit.** Rules, drafts of reviews and your CEO's plan of the day are off until you turn them on.
   Set how often each may run, and look at *Settings → Activity* now and then: it says what ran and what needs you.
7. **When Orbit says it does not know, go and look.** If an answer from GitHub or Teams was lost, Orbit does not send again by
   itself, because the first may have arrived. Say what you saw there.
8. **Back up before you update.** [Two commands](integrations/orbit-web/README.md#back-up-and-restore) keep the database and the
   files.

## Words you will meet

| Word | What it means here |
| --- | --- |
| **Account** | What you sign in to, with a username and a password. Everything belongs to one account; others see only a chat you share with them. |
| **AI connection** | An AI tool your account may use: Claude Code, OpenAI Codex or Google Antigravity, with its own sign-in or an API key. |
| **Connector** | The sign-in at GitHub or Azure DevOps that chats, employees and the Software Factory work through. |
| **Connection** | Your own sign-in at GitHub, Azure DevOps or Microsoft Teams, to find what needs you. By itself it gives no AI access to anything. |
| **Employee** | An AI worker with a role, a manager, limits, and a desk that keeps its accepted work. |
| **Mission** | A piece of work: a goal, the files to hand in, what makes them acceptable, and by when. |
| **Hand-in** | What an employee delivers. It counts once somebody accepted it. |
| **Policy** | Your account's rules: what is allowed, what is denied, and what a person approves first. |
| **Approval** | Your yes to one exact action. It is used once. |
| **Record** | The audit timeline: every decision, approval, refusal and look, in order. |
| **CEO** | An AI employee you may appoint. It answers questions about the company, gives work to departments and can plan your day. |

## Where it stands

Orbit Web 0.9.0 is early software that you host yourself; there is no hosted version. It starts from an empty database and
takes nothing over from 0.8. Work with GitHub, Azure DevOps and Microsoft Teams was tested against stand-ins of those
services, not yet against the real ones. The [acceptance report](integrations/orbit-web/docs/0.9.0-acceptance.md) says what
was proved, by which test, and what was not.

## Documentation

| You want to | Read |
| --- | --- |
| Install, configure, use and secure Orbit Web | [The manual](integrations/orbit-web/README.md) |
| Fix something that does not work | [Troubleshooting](integrations/orbit-web/README.md#troubleshooting) |
| Know what is protected, and what is not | [Security model](integrations/orbit-web/README.md#security-model) |
| See what changed | [CHANGELOG](CHANGELOG.md) and the [releases](https://github.com/cuongngoht/orbit/releases) |
| Know why it is built this way | [Decision records](docs/adr/); the newest is [ADR 0067](docs/adr/0067-orbit-web-0-9-0-orbit-today-and-exact-deliveries.md) |
| Use the plugin | [docs/plugin.md](docs/plugin.md) |

## Orbit in your coding tool

The plugin takes a goal through requirements, a plan, the change, tests and a review in your own checkout, and calls it done
only on evidence. It also writes and runs UI tests as plain JSON, and asks you only at a few protected boundaries, such as a
push. In Claude Code:

```text
/plugin marketplace add cuongngoht/orbit
/plugin install orbit@orbit
```

Then type `/orbit-help`. Codex, Antigravity CLI and Grok Build are in [docs/plugin.md](docs/plugin.md).

## Work on Orbit

| Folder | What is in it |
| --- | --- |
| [`integrations/orbit-web/`](integrations/orbit-web/README.md#develop-and-test) | Orbit Web: the API (NestJS), the web app (React), the policy engine, the Docker files |
| `src/`, `cli/`, `skills/`, `agents/`, `hooks/` | The plugin |
| [`control-server/`](control-server/README.md), [`satellite/`](satellite/docs/README.md) | The plugin's control panel and its missions of several agents |
| [`evaluator/`](evaluator/README.md) | What measures a release of the plugin from outside |
| [`docs/`](docs/) | Architecture, decision records, the plugin's documentation |

```bash
cd integrations/orbit-web
npm ci
node scripts/ci.mjs      # typecheck, lint, every test, builds; it needs Docker for its database
```

[AGENTS.md](AGENTS.md) has the rules the plugin's code is held to. Orbit Web's are in [its manual](integrations/orbit-web/README.md#develop-and-test).

## Questions and problems

Open an [issue](https://github.com/cuongngoht/orbit/issues). Say which version you run (*Settings → System* shows it), what you
did, what you expected and what happened. Leave out passwords, tokens and names of customers.

## License

[MIT](LICENSE)
