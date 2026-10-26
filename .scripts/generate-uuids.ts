import { JsonFile, findFile } from "./version-utils";

import { randomUUID } from "crypto";
import fg from "fast-glob";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fills in the uuids of the behavior and resource pack manifests, keeping everything that must match in sync:
 * - the behavior pack's dependency on the resource pack matches the resource pack header uuid
 * - pack ids in the world pack files match the pack header uuids
 *
 * Only placeholders (or duplicates) are replaced. Valid uuids are kept, since changing the uuid of a published pack
 * stops it from being treated as an update. Pass `force` to regenerate all of them.
 */
export function generateManifestUuids(force = false) {
	const bp = new JsonFile(findFile("behavior_packs/*/manifest.json"));
	const rp = new JsonFile(findFile("resource_packs/*/manifest.json"));

	const used = new Set<string>();
	let changes = 0;

	const resolve = (current: unknown): string => {
		if (!force && typeof current === "string" && UUID_PATTERN.test(current) && !used.has(current.toLowerCase())) {
			used.add(current.toLowerCase());
			return current;
		}

		let next: string;
		do {
			next = randomUUID();
		} while (used.has(next));

		used.add(next);
		return next;
	};

	const assign = (file: JsonFile, jsonPath: (string | number)[], current: unknown, next: string) => {
		if (current === next) return;
		file.set(jsonPath, next);
		changes++;
	};

	const bpOld: string = bp.data.header.uuid;
	const rpOld: string = rp.data.header.uuid;

	// Headers
	const bpGuid = resolve(bpOld);
	const rpGuid = resolve(rpOld);
	assign(bp, ["header", "uuid"], bpOld, bpGuid);
	assign(rp, ["header", "uuid"], rpOld, rpGuid);

	// Modules
	for (const file of [bp, rp]) {
		file.data.modules.forEach((m: any, i: number) => {
			assign(file, ["modules", i, "uuid"], m.uuid, resolve(m.uuid));
		});
	}

	// The behavior pack's dependency on the resource pack
	let linked = 0;
	bp.data.dependencies?.forEach((d: any, i: number) => {
		if (d.uuid !== undefined && d.uuid === rpOld) {
			assign(bp, ["dependencies", i, "uuid"], d.uuid, rpGuid);
			linked++;
		}
	});

	if (linked === 0) {
		console.warn(
			`\tNo behavior pack dependency matched the resource pack uuid '${rpOld}'. ` +
				`Add { "uuid": "${rpGuid}", "version": ... } to the behavior pack dependencies.`
		);
	}

	// Pack ids in world pack files
	const worldFiles: JsonFile[] = [];
	const worldGlobs = [
		"world/world_behavior_packs.json",
		"world/world_resource_packs.json",
		"world-test/world_behavior_packs.json",
		"world-test/world_resource_packs.json",
	];

	for (const file of fg.sync(worldGlobs)) {
		const worldFile = new JsonFile(file);
		const before = changes;

		(worldFile.data as any[]).forEach((p, i) => {
			if (p.pack_id === bpOld) assign(worldFile, [i, "pack_id"], p.pack_id, bpGuid);
			else if (p.pack_id === rpOld) assign(worldFile, [i, "pack_id"], p.pack_id, rpGuid);
		});

		if (changes !== before) worldFiles.push(worldFile);
	}

	if (changes === 0) {
		console.info(`UUIDs are already set. Use --force to regenerate them.`);
		return;
	}

	// Write everything last so a failure above doesn't leave a partial update
	bp.save();
	rp.save();
	worldFiles.forEach((f) => f.save());

	console.info(`Generated ${changes} uuid(s)`);
	console.info(`\tBehavior pack: ${bpGuid}`);
	console.info(`\tResource pack: ${rpGuid}`);
}
