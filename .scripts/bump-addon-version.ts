import { JsonFile, findFile, formatVersionLike, parseVersion, readVersion } from "./version-utils";

import fg from "fast-glob";

/**
 * Updates the add-on version in the manifest.json files.
 */
export function bumpAddOnVersion(version: string | undefined) {
	const bp = new JsonFile(findFile("behavior_packs/*/manifest.json"));
	const rp = new JsonFile(findFile("resource_packs/*/manifest.json"));

	const nextVer = version ? parseVersion(version) : readVersion(bp.data.header.version);
	if (!version) nextVer[2]++;

	const bpGuid: string = bp.data.header.uuid;
	const rpGuid: string = rp.data.header.uuid;

	// Update headers
	bp.set(["header", "version"], formatVersionLike(bp.data.header.version, nextVer));
	rp.set(["header", "version"], formatVersionLike(rp.data.header.version, nextVer));
	console.info(`\tUpdated headers...`);

	// Update modules
	bp.data.modules.forEach((m: any, i: number) => {
		if (m.type === "data" || m.type === "script") {
			bp.set(["modules", i, "version"], formatVersionLike(m.version, nextVer));
		}
	});
	rp.data.modules.forEach((m: any, i: number) => {
		if (m.type === "resources") {
			rp.set(["modules", i, "version"], formatVersionLike(m.version, nextVer));
		}
	});
	console.info(`\tUpdated modules...`);

	// Update dependencies
	bp.data.dependencies?.forEach((d: any, i: number) => {
		if (d.uuid === rpGuid) {
			bp.set(["dependencies", i, "version"], formatVersionLike(d.version, nextVer));
		}
	});
	console.info(`\tUpdated dependencies...`);

	// Update world packs
	const worldPacks: [string, string][] = [
		["world/world_behavior_packs.json", bpGuid],
		["world/world_resource_packs.json", rpGuid],
		["world-test/world_behavior_packs.json", bpGuid],
		["world-test/world_resource_packs.json", rpGuid],
	];

	const worldFiles: JsonFile[] = [];

	for (const [glob, guid] of worldPacks) {
		for (const file of fg.sync(glob)) {
			const worldFile = new JsonFile(file);
			const index = (worldFile.data as any[]).findIndex((p) => p.pack_id === guid);

			if (index === -1) {
				console.warn(`\tPack '${guid}' not found in '${file}', skipping.`);
				continue;
			}

			worldFile.set([index, "version"], [...nextVer]);
			worldFiles.push(worldFile);
		}
	}
	console.info(`\tUpdated world packs...`);

	// Keep package.json in step with the manifests
	const pkg = new JsonFile("package.json");
	pkg.set(["version"], nextVer.join("."));

	// Write everything last so a failure above doesn't leave a partial update
	bp.save();
	rp.save();
	pkg.save();
	worldFiles.forEach((f) => f.save());

	console.info(`Bumped version to ${nextVer.join(".")}`);
}
