import { JsonFile, findFile, parseVersion } from "./version-utils";

/**
 * Updates the min_engine_version in the manifest.json files.
 */
export function bumpEngineVersion(version: string) {
	const versionArray = parseVersion(version);

	const bp = new JsonFile(findFile("behavior_packs/*/manifest.json"));
	const rp = new JsonFile(findFile("resource_packs/*/manifest.json"));

	bp.set(["header", "min_engine_version"], versionArray);
	rp.set(["header", "min_engine_version"], versionArray);

	bp.save();
	rp.save();

	console.info(`Bumped engine version to ${version}`);
}
