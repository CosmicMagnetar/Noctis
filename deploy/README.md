# Host Noctis online (Hostinger or any VPS)

## Public site

Run `npm run site:export` from this checkout and upload the contents of `dist/site` to the public document root. The export contains the landing page, styles, and logo. Pair phones with the HTTPS address of their Noctis workspace.

## Worker node

An online Noctis is a **node**: an always-on machine with its own agents and logins. Your own Noctis (Mac, Windows, terminal) stays the manager: you talk to Kai there, and Kai sends a node the parts that fit it (always-on work, an agent you only have there, a Linux box). Code travels as git bundles, so the node needs no GitHub access, and every result is verified again on your machine before you can keep it.

## The quick way: one click on Hostinger

> **Not available yet.** The image this uses, `ghcr.io/cosmicmagnetar/noctis`, is not published. Until it is, build it yourself: start at step 1 below.

<!-- Show this button, and drop the note above, once the image is published, public and has been tried on a server:
[![Deploy on Hostinger](https://assets.hostinger.com/vps/deploy.svg)](https://www.hostinger.com/docker-hosting?compose_url=https://raw.githubusercontent.com/CosmicMagnetar/Noctis/main/deploy/hostinger.yml)
-->

1. Pick a plan with 8 GB of memory and finish the checkout. Docker Manager opens with [hostinger.yml](hostinger.yml) loaded.
2. Set `KAIZEN_DOMAIN` to your server's name (such as `srv123456.hstgr.cloud`, shown in the VPS overview) or to your own domain, then deploy.
3. The first start installs the agents, which takes a minute or two. Open the project's logs and copy the token.
4. Sign the agents in from the VPS terminal, as in step 3 below. There is no checkout of this repository there, so use `docker exec -it <container> claude`; `docker ps` lists the names.
5. Link it from your own machine, as in step 4 below.

The same file works on any server with Docker: `KAIZEN_DOMAIN=your.domain docker compose -f hostinger.yml up -d`.

The rest of this page builds the image yourself instead.

## 1. A server and a name

- A VPS with Docker. On Hostinger, pick a VPS with the **Docker** template (Ubuntu + Docker preinstalled); 2 vCPU / 8 GB is comfortable.
- A domain or subdomain (say `kaizen.example.com`) with an **A record** pointing at the VPS IP. Caddy gets the HTTPS certificate on its own.
- Open ports 80 and 443 in the VPS firewall. Nothing else needs to be public.

## 2. Start it

```sh
git clone https://github.com/CosmicMagnetar/Noctis.git noctis && cd noctis
KAIZEN_DOMAIN=kaizen.example.com docker compose -f deploy/compose.yml up -d --build
docker compose -f deploy/compose.yml logs kaizen | grep token
```

`KAIZEN_AGENTS="claude opencode"` before the command installs only those agents.

## 3. Sign the agents in (once)

Logins are kept in the `home` volume and survive rebuilds.

```sh
docker compose -f deploy/compose.yml exec -it kaizen claude      # follow the sign-in link, then /exit
docker compose -f deploy/compose.yml exec -it kaizen codex login
docker compose -f deploy/compose.yml exec -it kaizen opencode auth login
```

Prefer API keys? Put `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `OPENROUTER_API_KEY` in a `.env` file next to `compose.yml` (never commit it). Hermes and other agents install the same way inside the container (`exec -it kaizen bash`).

## 4. Link it from your machine

```sh
noctis link vps https://kaizen.example.com     # paste the token when asked; it is not echoed
noctis nodes                                   # ● vps  linux · claude, codex, opencode
```

The token is stored in `~/.kaizen/nodes.json` (readable only by you), never in a repo. From then on Kai knows what the node can do and plans with it: "run the long test sweep on vps", or Kai suggests it and asks when where-to-run is your call.

## Safety

- Anyone with the token can run agents on the node: treat it like a password. Rotate it by deleting `/work/.kaizen/serve-token` in the container and restarting.
- Noctis refuses to link a node over plain `http://` except `localhost` and Tailscale addresses.
- For a private deployment, run the node on the VPS with `noctis node` and use Tailscale Serve to publish its loopback port to your tailnet over HTTPS. The Docker service port is internal to Compose by default.

## Other machines

Any computer can be a node without Docker: `noctis node` on a Windows PC or second Mac serves a workspace at `~/kaizen-node`; link it over Tailscale.
