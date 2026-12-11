// Writes each coin icon from @web3icons/core to public/icons as a file of its own, so the
// browser downloads only the icons it shows, from this site.
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const source = dirname(
  fileURLToPath(import.meta.resolve("@web3icons/core/svgs/tokens/background/BTC.svg.js")),
);
const target = fileURLToPath(new URL("../public/icons", import.meta.url));

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });

const names = (await readdir(source)).filter((name) => name.endsWith(".svg.js"));
for (const name of names) {
  const { default: svg } = await import(pathToFileURL(join(source, name)).href);
  await writeFile(join(target, name.replace(/\.js$/, "")), svg);
}
console.log(`Copied ${names.length} coin icons to public/icons`);
