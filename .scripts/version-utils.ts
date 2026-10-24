import { applyEdits, modify, parse } from "jsonc-parser";

import fg from "fast-glob";
import fs from "fs";

type Version = string | number[];

/**
 * Parses a `major.minor.patch` string into numbers. Throws on anything else.
 */
export function parseVersion(version: string): number[] {
	if (!/^\d+\.\d+\.\d+$/.test(version)) {
		throw new Error(`Invalid version '${version}'. Expected format: major.minor.patch`);
	}

	return version.split(".").map(Number);
}

/**
 * Reads a manifest version, which can be either a `major.minor.patch` string or a `[major, minor, patch]` array.
 */
export function readVersion(version: Version | undefined): number[] {
	if (Array.isArray(version)) {
		if (version.length !== 3) throw new Error(`Invalid version [${version.join(", ")}]`);
		return version;
	}

	if (typeof version !== "string") throw new Error(`Missing or invalid version '${version}'`);
	return parseVersion(version);
}

/**
 * Writes a version using the same representation (string or array) as the original.
 */
export function formatVersionLike(original: Version | undefined, next: number[]): Version {
	return Array.isArray(original) ? [...next] : next.join(".");
}

/**
 * Returns the first file matching the glob. Throws if there is none.
 */
export function findFile(glob: string): string {
	const matches = fg.sync(glob);

	if (matches.length === 0) {
		throw new Error(`No files found for glob: ${glob}`);
	}

	return matches[0];
}

/**
 * A JSON(C) file edited in place, so comments and formatting survive the write.
 */
export class JsonFile {
	private text: string;

	constructor(public readonly filePath: string) {
		this.text = fs.readFileSync(filePath, "utf-8");
	}

	get data(): any {
		return parse(this.text);
	}

	set(jsonPath: (string | number)[], value: unknown) {
		// The formatter spreads arrays over multiple lines, so they're written inline instead.
		if (Array.isArray(value)) {
			const inline = JSON.stringify(value).replace(/,/g, ", ");
			const edits = modify(this.text, jsonPath, value, {}).map((edit) =>
				edit.content === JSON.stringify(value) ? { ...edit, content: inline } : edit
			);

			this.text = applyEdits(this.text, edits);
			return;
		}

		const edits = modify(this.text, jsonPath, value, {
			formattingOptions: {
				insertSpaces: false,
				eol: this.text.includes("\r\n") ? "\r\n" : "\n",
			},
		});

		this.text = applyEdits(this.text, edits);
	}

	save() {
		fs.writeFileSync(this.filePath, this.text);
	}
}
