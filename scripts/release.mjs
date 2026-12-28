/* Builds the add-on and the update file that installed copies check. Usage: node scripts/release.mjs <version> */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { packExtension } from "../src/pack.mjs";

const { version, homepage_url, browser_specific_settings: { gecko } } = JSON.parse(readFileSync("extension/manifest.json"));
if (process.argv[2] !== version) throw new Error(`The tag says ${process.argv[2]}, the add-on says ${version}.`);

const xpi = packExtension("extension");
mkdirSync("dist", { recursive: true });
writeFileSync("dist/zenhands.xpi", xpi);
writeFileSync("dist/updates.json", JSON.stringify({
  addons: { [gecko.id]: { updates: [{
    version, update_link: `${homepage_url}/releases/download/v${version}/zenhands.xpi`,
    update_hash: `sha256:${createHash("sha256").update(xpi).digest("hex")}`,
    applications: { gecko: { strict_min_version: gecko.strict_min_version } },
  }] } },
}, null, 2));
