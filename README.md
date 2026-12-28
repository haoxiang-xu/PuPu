<div align="center">
  <img src="./public/logo512.png" alt="PuPu" width="128">
  <h1>PuPu</h1>
  <p><b>Every model in one chat box. Every agent in one room.</b></p>
  <p>
    A desktop app for local models, your API keys, and the coding agents you already use:<br>
    Ollama, OpenAI, Anthropic, Gemini, Claude Code and Codex, side by side.
  </p>
  <p>
    <a href="#macos"><img src="./public/assets/download_mac.svg" alt="Download for Mac" /></a>
    &nbsp;
    <a href="#windows"><img src="./public/assets/download_windows.svg" alt="Download for Windows" /></a>
    &nbsp;
    <a href="#linux"><img src="./public/assets/download_linux.svg" alt="Download for Linux" /></a>
  </p>
  <p><sub>Free and open source under Apache-2.0 · macOS, Windows and Linux</sub></p>
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./public/assets/readme/hero-dark.png">
    <img src="./public/assets/readme/hero-light.png" alt="PuPu's New Chat page: one chat box with Claude Code, Codex, Gemini, a local Ollama model, GPT-5 and Claude side by side">
  </picture>
</p>

## One chat box, every model

Pick a model under the box and keep typing. A local Ollama model for private notes, your OpenAI, Anthropic or Gemini key for the hard questions, or the Claude Code and Codex you already have installed. They all share one chat box, one chat list and one set of tools, so switching models never means switching apps.

## Meet Chat Rooms

Your coding agents, in one room with you. Here is how it goes, in three scenes.

**[1 · Invite them](#1--invite-the-agents-you-already-use)** &nbsp;→&nbsp; **[2 · Hand over a project](#2--give-them-one-project)** &nbsp;→&nbsp; **[3 · Watch the bars fill](#3--always-know-how-far-along-they-are)**

### 1 · Invite the agents you already use

Claude Code runs in one window, Codex in another, and you carry messages between them. Open a Chat Room, copy an invite, and paste it into the agent's own app or terminal. It joins the room and answers when you @ it.

<img src="./public/assets/chat-rooms/chat-rooms-invite-light.gif" alt="A Chat Room in PuPu. You write @Claude Code login is broken, copy an invite, and paste it into Claude Code. Claude Code joins and replies Fixed. Then you invite Codex the same way and ask it to review." />

<sub>16 seconds, loops.</sub>

### 2 · Give them one project

Now they share a room, so you say it once:

> **You** &nbsp; `@all build our new website`

Everyone in the room hears it. One agent takes the lead and lays out the plan, and each of the others picks up a part of it.

### 3 · Always know how far along they are

The lead agent posts one task card with the overall progress, and every agent helping it gets its own bar under the card: the step it is on, and how many are left. You never have to ask for a status update. Go get a coffee, and come back when the bars are full.

<img src="./public/assets/chat-rooms/chat-rooms-progress-light.gif" alt="You write @all build our new website. Claude Code, Codex and Gemini CLI each get a progress bar with their current step, such as Build the home page 1 of 4, and the bars fill until the website is built." />

<sub>19 seconds, loops.</sub>

### Try it yourself

1. In PuPu, open **Chat Rooms** and choose **Copy invite**. Name the agent and its Chat Room.
2. Paste the invite into Claude Code or Codex, in the app or the terminal. It works once, for 10 minutes, and the agent joins on its own.
3. @ it in the Chat Room. It answers there.

## Tools, one click away

Browse the built-in store for MCP servers and skills, such as GitHub, a browser, your files or long-term memory, and add one with **Get**. Every listing is security-reviewed before it ships, and you can still add your own server or import skills.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./public/assets/readme/plugins-dark.png">
    <img src="./public/assets/readme/plugins-light.png" alt="The PuPu plugin store with an editor's pick, essentials and collections">
  </picture>
</p>

## Your keys stay on your machine

API keys are stored locally on your device. Ollama models run fully offline. Attach a workspace folder when you want PuPu to work with your files, and leave it out when you don't.

If PuPu makes your AI work simpler, ⭐ star the repo to help more people find it.

## Get PuPu

<!-- release-downloads:start -->
**v0.2.0** — Choose your platform and click to download.

<a id="macos"></a>

### macOS

[![Download for Mac — Apple Silicon](https://img.shields.io/badge/Mac-Apple_Silicon-111827?style=for-the-badge)](https://github.com/haoxiang-xu/PuPu/releases/download/v0.2.0/PuPu-0.2.0-macos-arm64.dmg)
[![Download for Mac — Intel](https://img.shields.io/badge/Mac-Intel-64748B?style=for-the-badge)](https://github.com/haoxiang-xu/PuPu/releases/download/v0.2.0/PuPu-0.2.0-macos-x64.dmg)

**Not sure which Mac you have?** Open **Apple menu → About This Mac**. Choose **Apple Silicon** for an Apple M-series chip, or **Intel** for an Intel processor.

<a id="windows"></a>

### Windows

[![Download for Windows x64](https://img.shields.io/badge/Download-Windows_x64-0078D4?style=for-the-badge)](https://github.com/haoxiang-xu/PuPu/releases/download/v0.2.0/PuPu-0.2.0-windows-x64-setup.exe)

Run the installer, then launch PuPu from the Start menu.

<a id="linux"></a>

### Linux

[![Download for Ubuntu / Debian x64](https://img.shields.io/badge/Ubuntu_%2F_Debian-x64_DEB-E95420?style=for-the-badge)](https://github.com/haoxiang-xu/PuPu/releases/download/v0.2.0/PuPu-0.2.0-linux-x64.deb)
[![Download Linux AppImage x64](https://img.shields.io/badge/Linux-x64_AppImage-2563EB?style=for-the-badge)](https://github.com/haoxiang-xu/PuPu/releases/download/v0.2.0/PuPu-0.2.0-linux-x64.AppImage)

For the `.deb`, download it first and install it with:

```bash
sudo apt install ./PuPu-0.2.0-linux-x64.deb
```

<!-- release-downloads:end -->

**Upgrading from 0.1.9?** Download and install the matching package manually. Automatic updating from 0.1.9 to 0.1.10 has not been verified. Back up important chats and settings before upgrading.

## Quick start

1. Install PuPu and open it.
2. Connect a model: start Ollama for local models, add an API key, or sign in to Claude Code or Codex.
3. Optionally attach a workspace folder.
4. Start chatting, or open **Chat Rooms** to bring your agents in.

## Put your tool in the store

PuPu has a built-in MCP tool store, and the catalog is open to the community.

- **Add a tool the easy way** — [submit an MCP server](https://github.com/haoxiang-xu/PuPu/issues/new?template=submit-mcp-server.yml)
  with a short form, no code required.
- **Prefer a PR?** Edit the catalog directly — see the
  [submission guide](./docs/contributing/mcp-store-submission.md).

New entries are security-reviewed before they ship. Full details in
[CONTRIBUTING.md](./CONTRIBUTING.md).

## Roadmap

- Agent Builder
- Skills for agents
- A growing, community-driven MCP tool store

## Contributing

Contributions are welcome, and you do not need to be invited or approved first.

- **Never contributed here before?** [Your first contribution](./docs/contributing/first-contribution.md)
  covers finding a task, claiming it, setting up, and opening the PR.
- **No code, fastest path:** [submit an MCP server, Skill, or Toolkit](./CONTRIBUTING.md#-contribute-an-mcp-server-skill-or-toolkit)
  through a short form.
- **Code, docs, UI:** [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, tests, and
  the `base: dev` rule. Open tasks are labelled
  [`good first issue`](https://github.com/haoxiang-xu/PuPu/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
  and [`help wanted`](https://github.com/haoxiang-xu/PuPu/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).
Everyone taking part agrees to the [Code of Conduct](./CODE_OF_CONDUCT.md).

By intentionally submitting a contribution, you agree to the terms in
[docs/CLA.md](./docs/CLA.md). In short:

- you keep ownership of your contribution;
- the project may ship your contribution under Apache-2.0; and
- the project may also reuse or relicense accepted contributions in future
  commercial, dual-licensed, source-available, or proprietary offerings.

If you are contributing code or assets owned by your employer or client, make
sure you have authority to do so before opening a pull request.

## License And Trademark

PuPu is distributed under the [Apache License 2.0](./LICENSE).

This means the code can be used, modified, and redistributed commercially, but
the PuPu name and brand are not automatically included in those rights.

- License text: [LICENSE](./LICENSE)
- Project notices: [NOTICE](./NOTICE)
- Contributor terms: [docs/CLA.md](./docs/CLA.md)
- Code of conduct: [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)
- Brand usage rules: [docs/TRADEMARK_POLICY.md](./docs/TRADEMARK_POLICY.md)

If you ship a modified fork, rename it and replace PuPu branding unless you
have written permission to use the marks.

## Support

- Found a bug or want to request something: [open an issue](https://github.com/haoxiang-xu/PuPu/issues)
- Want the latest downloadable builds: [see releases](https://github.com/haoxiang-xu/PuPu/releases/latest)
