# Release checklist

For each release. Steps marked **owner** need the person who owns the repository.

## Before the tag

- [ ] `npm ci`, `npm run build` and `npm test` pass on the exact commit to be tagged.
- [ ] The version is the same in `package.json`, `package-lock.json`, `app/package.json` and `CHANGELOG.md`.
- [ ] One real run with Claude and one with Codex: `run`, `verify`, `keep`, `drop`.
- [ ] The packaged tarball installs in an empty home folder and gives a first result in under 5 minutes.
- [ ] Every number in the README comes from a real run saved in `bench/results/`. Files named `simulated` or `dryrun` are never quoted as results.
- [ ] **owner** The release branch is merged into `main` and CI is green there.

## Tag and publish

- [ ] **owner** Tag the merged commit on `main`. Check it holds the source, since `v0.3.0` held only 5 files: `git ls-tree -r --name-only <tag> | wc -l` is in the hundreds, and `src/cli/main.ts` is listed.
- [ ] Build the CLI bundle on an Apple silicon Mac: `npm pack`, install it with `npm install --prefix <folder>`, then `scripts/bundle-cli.sh <installed package> <standalone node> noctis-cli-darwin-arm64.tar.gz`. Use an official Node binary. The Homebrew one does not run on other Macs.
- [ ] **owner** Create the GitHub release with `install.sh`, the bundle and its `.sha256`. Pushing a `v*` tag also starts the desktop build in `.github/workflows/app.yml`. Do not attach those installers until they are tested.
- [ ] **owner** Publish to npm, if wanted.

## After

- [ ] Run the README's install command on a Mac that has never had Noctis.
- [ ] `noctis --version` prints the new version.
