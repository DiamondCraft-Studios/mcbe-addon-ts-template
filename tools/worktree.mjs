#!/usr/bin/env node
// Keeps git worktrees small: they start without the big folders few tasks need, and give back what a build can
// make again. The folders are listed in worktree.json next to this file; nothing here knows the project.
//
//   node tools/worktree.mjs                 what this worktree holds and what is left out
//   node tools/worktree.mjs add <folder>    bring back a folder that was left out
//   node tools/worktree.mjs slim            delete installed packages, caches and build output (run it once a PR is open)
//   --dir <path>                            act on another worktree
//
// Leaving folders out is git's sparse checkout: the files stay in git and in the main checkout, and commits keep them.
// The post-checkout hook (tools/deps.mjs) does it for a new worktree. The main checkout is never changed.
// Needs only node.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function readConfig(file = path.join(HERE, "worktree.json")) {
	const { install = [], optional = [], rebuildable = [] } = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
	return { install, optional, rebuildable };
}

// Git sets GIT_DIR and the like while it runs a hook; they would point these calls at the wrong place.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR)$/.test(key)));
const git = (root, args, input) => execFileSync("git", args, { cwd: root, encoding: "utf8", env, input, stdio: ["pipe", "pipe", "pipe"] }).trim();
const tryGit = (root, args) => {
	try {
		return git(root, args);
	} catch {
		return "";
	}
};

export const gitDir = (root) => path.resolve(root, git(root, ["rev-parse", "--git-dir"]));
export const isLinkedWorktree = (root) => gitDir(root) !== path.resolve(root, git(root, ["rev-parse", "--git-common-dir"]));

const exclusion = (folder) => `!/${folder}/`;
const stateFile = (root) => path.join(gitDir(root), "worktree-added.json");
const added = (root) => (fs.existsSync(stateFile(root)) ? JSON.parse(fs.readFileSync(stateFile(root), "utf8")) : []);

/** The sparse checkout patterns in use, or null when the list is in cone mode, which can't leave out a single folder. */
function patterns(root) {
	if (tryGit(root, ["config", "--type=bool", "core.sparseCheckout"]) !== "true") return ["/*"];
	if (tryGit(root, ["config", "--type=bool", "core.sparseCheckoutCone"]) === "true") return null;
	return git(root, ["sparse-checkout", "list"]).split(/\r?\n/).filter(Boolean);
}
const setPatterns = (root, list) => git(root, ["sparse-checkout", "set", "--no-cone", "--stdin"], list.join("\n") + "\n");

/** Leaves out the optional folders nobody added back. Other lines in the list are kept. Returns what it left out just now. */
export function leaveOut(root, { optional }) {
	if (!isLinkedWorktree(root)) return [];
	const busy = ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"].some((name) => fs.existsSync(path.join(gitDir(root), name)));
	const current = patterns(root);
	if (busy || !current) return [];
	const keep = added(root);
	const missing = optional.filter((folder) => !keep.includes(folder) && !current.includes(exclusion(folder)));
	if (missing.length) setPatterns(root, [...current, ...missing.map(exclusion)]);
	return missing;
}

/** Brings an optional folder back and remembers it, so the hook doesn't take it away again. */
export function addBack(root, { optional }, name) {
	const folder = name.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
	if (!isLinkedWorktree(root)) throw new Error("This is the main checkout: nothing is left out here.");
	if (!optional.includes(folder)) throw new Error(`"${folder}" is not a folder worktrees leave out. Those are: ${optional.join(", ")}`);
	const current = patterns(root);
	fs.writeFileSync(stateFile(root), JSON.stringify([...new Set([...added(root), folder])]));
	if (current?.includes(exclusion(folder))) setPatterns(root, current.filter((line) => line !== exclusion(folder)));
	return folder;
}

/** The existing folders a pattern stands for. Links are never followed or returned. */
export function expand(root, pattern) {
	let found = [""];
	for (const part of pattern.split("/")) {
		if (part === ".." || part === ".") throw new Error(`"${pattern}": paths can't contain ${part}`);
		found = found.flatMap((base) => {
			const names = part === "*" ? fs.readdirSync(path.join(root, base)) : [part];
			return names.map((name) => (base ? `${base}/${name}` : name)).filter((rel) => fs.lstatSync(path.join(root, rel), { throwIfNoEntry: false })?.isDirectory());
		});
	}
	return found;
}

/** Size in bytes. Links count as nothing. */
export function size(dir) {
	let total = 0;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) total += size(file);
		else if (entry.isFile()) total += fs.lstatSync(file).size;
	}
	return total;
}

/** Deletes a folder. A link inside it is removed, never followed: it can point at files another checkout still uses. */
export function removeTree(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) removeTree(file);
		else {
			try {
				fs.unlinkSync(file);
			} catch (error) {
				if (error.code !== "EPERM") throw error;
				fs.chmodSync(file, 0o666); // read-only on Windows
				fs.unlinkSync(file);
			}
		}
	}
	fs.rmdirSync(dir);
}

/** Deletes the rebuildable folders. One that holds tracked or unignored files, or is in use, is left whole and reported. */
export function slim(root, { rebuildable }) {
	if (!isLinkedWorktree(root)) throw new Error("This is the main checkout. Slim only works in a worktree.");
	const trash = path.join(gitDir(root), "worktree-trash");
	const removed = [];
	const skipped = [];
	if (fs.existsSync(trash)) removeTree(trash); // left by a run that was cut off
	for (const folder of rebuildable.flatMap((pattern) => expand(root, pattern))) {
		if (git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "--", folder])) {
			skipped.push({ folder, why: "it holds files git tracks or doesn't ignore" });
			continue;
		}
		const bytes = size(path.join(root, folder));
		fs.mkdirSync(trash, { recursive: true });
		const parked = path.join(trash, String(removed.length));
		try {
			// Moving first makes it all or nothing: a folder a running game or build holds open can't be moved.
			fs.renameSync(path.join(root, folder), parked);
		} catch (error) {
			skipped.push({ folder, why: `it is in use (${error.code})` });
			continue;
		}
		removed.push({ folder, bytes });
	}
	if (fs.existsSync(trash)) removeTree(trash);
	return { removed, skipped };
}

const mb = (bytes) => `${Math.round(bytes / 1048576)} MB`;

function main(argv) {
	const at = argv.indexOf("--dir");
	const dir = at < 0 ? path.resolve(HERE, "..") : argv.splice(at, 2)[1];
	const [cmd = "status", name, ...rest] = argv;
	if (!dir || rest.length || !["status", "add", "slim"].includes(cmd) || (cmd === "add") !== (name !== undefined)) {
		console.error("Usage: node tools/worktree.mjs [status | add <folder> | slim] [--dir <worktree>]");
		return 2;
	}
	const root = path.resolve(git(path.resolve(dir), ["rev-parse", "--show-toplevel"]));
	const config = readConfig();
	if (cmd === "add") {
		console.log(`${addBack(root, config, name)} is in this worktree now.`);
	} else if (cmd === "slim") {
		const { removed, skipped } = slim(root, config);
		for (const { folder, bytes } of removed) console.log(`removed ${folder} (${mb(bytes)})`);
		for (const folder of leaveOut(root, config)) console.log(`left out ${folder}`);
		for (const { folder, why } of skipped) console.log(`kept ${folder}: ${why}`);
		console.log(`${mb(removed.reduce((sum, r) => sum + r.bytes, 0))} of packages, caches and build output freed. The next build or test makes them again.`);
		return skipped.length ? 1 : 0;
	} else {
		const linked = isLinkedWorktree(root);
		const out = linked ? (patterns(root) ?? []) : [];
		console.log(`${root}: ${mb(size(root))}${linked ? "" : " (main checkout, never slimmed)"}`);
		for (const folder of config.optional) console.log(`  ${folder}: ${out.includes(exclusion(folder)) ? "left out" : "present"}`);
		for (const folder of config.rebuildable.flatMap((pattern) => expand(root, pattern))) console.log(`  ${folder}: ${mb(size(path.join(root, folder)))}, can be rebuilt`);
	}
	return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (error) {
		console.error(error.stderr?.toString().trim() || error.message);
		process.exitCode = 1;
	}
}
