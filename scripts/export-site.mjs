import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { launchPages } from './launch-pages.mjs';

const output = resolve(process.argv[2] ?? 'dist/site');
await mkdir(join(output, 'icons'), { recursive: true });
const sources = { 'launch.css': 'launch.css', 'launch.js': 'launch.js', 'icons/noctis.svg': 'icons/noctis.svg' };
await Promise.all(Object.entries(sources).map(([from, to]) =>
  copyFile(new URL(`../ui/${from}`, import.meta.url), join(output, to))
));
await copyFile(new URL('../setup/install-cli.sh', import.meta.url), join(output, 'install.sh'));
let page = await readFile(new URL('../ui/launch.html', import.meta.url), 'utf8');
const releaseAssets = process.argv[3];
if (releaseAssets) {
  const downloads = join(output, 'downloads');
  await mkdir(downloads, { recursive: true });
  const bundle = 'noctis-cli-darwin-arm64.tar.gz';
  await Promise.all([bundle, bundle + '.sha256', 'noctis-cli-tv-home.png'].map(
    (name) => copyFile(join(releaseAssets, name), join(downloads, name))
  ));
  page = page.replace('<!-- CLI_DOWNLOAD -->', `<a class="button primary" href="downloads/${bundle}" download>Download Apple silicon candidate</a>
          <a href="downloads/${bundle}.sha256" download>SHA-256 checksum</a>`);
  page = page.replace(/<!-- HERO_PREVIEW_START -->[\s\S]*?<!-- HERO_PREVIEW_END -->/, `<figure class="workspace hero-preview">
        <img src="downloads/noctis-cli-tv-home.png" width="1285" height="644" alt="Noctis terminal home with Kai’s pixel portrait, connected agents, and Chat and Work commands">
        <figcaption><span>Noctis in the terminal</span><span>Actual CLI capture</span></figcaption>
      </figure>`);
}
const publicOrigin = process.env.NOCTIS_SITE_ORIGIN;
if (publicOrigin) {
  const url = new URL(publicOrigin);
  if (!releaseAssets || url.protocol !== 'https:' || url.origin !== publicOrigin) {
    throw new Error('NOCTIS_SITE_ORIGIN requires an HTTPS origin and a release assets directory.');
  }
  const githubRelease = 'https://github.com/CosmicMagnetar/Noctis/releases/latest/download';
  const installer = await readFile(join(output, 'install.sh'), 'utf8');
  await writeFile(join(output, 'install.sh'), installer.replace(githubRelease, `${url.origin}/downloads`));
  page = page.replace(`${githubRelease}/install.sh`, `${url.origin}/install.sh`)
    .replace('On macOS and Linux, the standalone installer will download and open Noctis once the release assets are published. Connect your first agent from Noctis.',
      'The public preview is available for Apple silicon Macs. This installer includes the runtime and opens Noctis. Linux and Intel Mac bundles are pending.')
    .replace('View published releases', 'GitHub releases (repository access required)');
}
await writeFile(join(output, 'index.html'), page);
await Promise.all(['office3d', 'vendor/three', 'office3d.js', 'chibi.js', 'office-demo.html', 'office-demo.js', 'office-demo.css', 'office3d.css'].map(
  (path) => cp(new URL(`../ui/${path}`, import.meta.url), join(output, path), { recursive: true })
));
await Promise.all(Object.entries(launchPages()).map(([name, html]) => writeFile(join(output, name), html)));
console.log(`Noctis public site exported to ${output}`);
