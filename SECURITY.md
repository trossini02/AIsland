# Security policy

## Reporting a problem

Please **don't open a public issue** for a security problem. Report it privately through GitHub instead:

1. Go to the repository's [Security tab](https://github.com/trossini02/AIsland/security).
2. Press **Report a vulnerability** (or open <https://github.com/trossini02/AIsland/security/advisories/new>).
3. Say what the problem is, how to reproduce it, and what someone could do with it.

You'll get a first answer within a week. AIsland is maintained by one person in their spare time, so a fix may take
longer; we'll keep you posted in the private report and credit you in the release notes if you'd like.

## What counts

AIsland stores API keys for model providers (OpenRouter, Anthropic, OpenAI) and runs AI-written text inside a desktop
app, so these matter most:

- an API key leaving the computer for anywhere other than its own provider, or showing up in a run folder, export, log
  or the window;
- text from a model, a run file or an export being able to run code, open files or reach the network;
- the window loading or navigating to content it shouldn't, or the preload bridge exposing more than it should;
- the installer or `install.ps1` downloading something other than the official release.

Things that are **not** security problems: an agent saying something rude on the island, a model behaving badly in a
run (that's what AIsland is for studying), or costs from a run you started yourself.

## Supported versions

Only the latest release gets security fixes.

## If you leaked a key

If you pasted a key into an issue, a discussion or a commit by mistake, revoke it at once on the provider's website
(OpenRouter, Anthropic or OpenAI). Deleting the text is not enough, because it may already have been copied.
