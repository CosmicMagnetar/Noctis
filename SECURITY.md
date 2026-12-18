# Security

Ellery runs AI agents on your machine, so we take security reports seriously.

**Please report vulnerabilities privately** through a [GitHub security advisory](https://github.com/CosmicMagnetar/Noctis/security/advisories/new), not a public issue. We aim to reply within a week.

What is in scope: anything that lets an agent, a web page, a linked node or a phone do more than the person allowed. For example, writing outside a run's folder, running a repo's hooks without `ellery trust`, sending a draft without approval, leaking a token, or bypassing the serve token.

Ellery's own rules: it never reads or stores agent credentials, keeps tokens in files only you can read, refuses plain `http://` for remote nodes except localhost and Tailscale, and makeshift agents never write outside their folder.

Note: `test/fixtures/rfc8291.json` holds the public example keys from RFC 8291 (Web Push encryption). They are test vectors, not secrets.
