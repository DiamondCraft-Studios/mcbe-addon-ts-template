import { createHeader, toPascalCase } from "./utils";

import fg from "fast-glob";
import fs from "fs";
import { parse } from "jsonc-parser";
import path from "path";

/**
 * Code generation script.
 * Reads all behavior pack entity type families and generates a family map for ease of reference in scripting.
 */
export async function generateTypeFamilies() {
	const matches = fg.sync("behavior_packs/*/entities/**/*.json");

	const entityFamilies: Record<string, Record<string, string>> = {};
	const familySuperset = new Map<string, string>();

	for (const file of matches) {
		const json = parse(fs.readFileSync(file, "utf8"));

		const entity = json["minecraft:entity"];
		if (!entity) continue;

		const identifier = entity.description?.identifier;
		const families = entity.components?.["minecraft:type_family"]?.family;

		if (!identifier || !Array.isArray(families) || families.length === 0) {
			continue;
		}

		entityFamilies[identifier] = {};

		for (const family of families) {
			entityFamilies[identifier][family] = family;

			const name = toPascalCase(family);
			const existing = familySuperset.get(name);
			if (existing && existing !== family) {
				throw new Error(
					`Type families '${existing}' and '${family}' both generate the name '${name}'. ` +
						`Rename one (vanilla families are lowercase with underscores).`
				);
			}

			familySuperset.set(name, family);
		}
	}

	const supersetEntries = Array.from(familySuperset.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([name, family]) => `\t${name}: "${family}",`)
		.join("\n");

	const entityEntries = Object.entries(entityFamilies)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([identifier, families]) => {
			const familyEntries = Object.values(families)
				.sort()
				.map((family) => `"${family}"`)
				.join(", ");

			return `\t["${identifier}", [${familyEntries}]],`;
		})
		.join("\n");

	const output = `${createHeader(".scripts/codegen/type-families.ts")}

export const AddonTypeFamilySuperset = {
${supersetEntries}
} as const;

export type AddonTypeFamily =
	typeof AddonTypeFamilySuperset[keyof typeof AddonTypeFamilySuperset];

export const AddonTypeFamilies = new Map<string, AddonTypeFamily[]>([
${entityEntries}
] as const);
`;
	const outputPath = path.resolve("scripts/generated/definitions/type-families.ts");

	fs.mkdirSync(path.dirname(outputPath), { recursive: true });
	fs.writeFileSync(outputPath, output);

	console.log(`Generated ${outputPath}`);
}
