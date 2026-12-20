# Noctis

Noctis is an AI coding workspace by [CosmicMagnetar](https://github.com/CosmicMagnetar). Use the agents you already have, review their diffs and test results, and choose what to keep. Kai helps coordinate the work from your terminal.

## Install

**Public CLI preview · Apple silicon Mac**

```sh
curl -fsSL https://github.com/CosmicMagnetar/Noctis/releases/latest/download/install.sh | bash
```

The installer checks the bundle’s checksum and includes its own runtime. Open Noctis again with `noctis`. If your shell does not have `~/.local/bin` on its PATH, use `~/.local/bin/noctis`.

[Download the archive or view checksums](https://github.com/CosmicMagnetar/Noctis/releases/latest)

![Noctis terminal showing Kai and the Chat and Work commands](media/terminal.png)

## First run

1. Open Noctis in the Git project you want to work on.
2. Use `noctis setup` to check provider connections. One working agent or model is enough to start.
3. Use `/chat` to ask a question or `/work` to start repository work. Use `/diff` to review changes before keeping them.

## Desktop and phone

Desktop installers for macOS, Windows, and Linux are pending platform checks. Run `noctis serve` from a working CLI installation to open the browser workspace. In a workspace with a reachable address, open **Phone** on your computer and scan the QR code to use Inbox from your phone.

## Contribute

This public repository is home to the desktop app, terminal UI, local server, adapters, and tests. The launch website is maintained separately. [Read the contribution guide](CONTRIBUTING.md) or [browse issues](https://github.com/CosmicMagnetar/Noctis/issues).

[Visit the Noctis website](https://noctis-launch.vercel.app/).
