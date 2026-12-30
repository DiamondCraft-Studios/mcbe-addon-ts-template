#!/usr/bin/env node
// Keeps node_modules in step with package-lock.json, in this checkout or worktree, for the folders under "install" in
// worktree.json. Without them a build fails, or silently uses an older copy from a folder further up. The npm scripts
// that need packages run this first; it runs `npm ci` only when they are missing or out of date.
// A new worktree starts without packages: the hook leaves them to the first script that needs them.
//
//   node tools/deps.mjs            install when missing or out of date
//   node tools/deps.mjs --check    report only; exit 1 when an install is needed
//   node tools/deps.mjs --hook ... what the git hooks run (post-checkout, post-merge); never fails the git command
//   node tools/deps.mjs setup      install those hooks in this clone (`npm run hooks-setup`)
//
// Needs only node.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isLinkedWorktree, leaveOut, readConfig } from "./worktree.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIRS = readConfig().install;
const HOOKS = ["post-checkout", "post-merge"];
const MARK = "# tools/deps.mjs";

const readJson = (file) => {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
};

/**
 * Why `dir` needs `npm ci`, or null when its node_modules match the lock file.
 * Compares the lock with the copy npm keeps of what it installed (node_modules/.package-lock.json).
 * Optional packages for other platforms are in the lock but never installed, so they don't count.
 */
export function staleReason(dir) {
	const lock = readJson(path.join(dir, "package-lock.json"))?.packages;
	if (!lock) return null; // no lock file: nothing to compare with
	if (!fs.existsSync(path.join(dir, "node_modules"))) return "node_modules is missing";
	const installed = readJson(path.join(dir, "node_modules", ".package-lock.json"))?.packages;
	if (!installed) return null; // installed some other way; leave it alone
	for (const [key, entry] of Object.entries(lock)) {
		if (!key) continue;
		const have = installed[key];
		if (!have) {
			if (!entry.optional) return `${key.replace(/^node_modules\//, "")} is not installed`;
		} else if (have.version !== entry.version) return `${key.replace(/^node_modules\//, "")} is ${have.version}, the lock file wants ${entry.version}`;
	}
	for (const key of Object.keys(installed)) if (!lock[key]) return `${key.replace(/^node_modules\//, "")} is no longer in the lock file`;
	return null;
}

export function install(dir, reason) {
	const rel = path.relative(process.cwd(), dir) || ".";
	console.log(`... npm ci in ${rel} (${reason})`);
	const npm = process.platform === "win32" ? "npm.cmd" : "npm";
	return spawnSync(npm, ["ci"], { cwd: dir, stdio: "inherit", shell: true }).status ?? 1;
}

const alive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
};

/**
 * Installs `dir`'s packages when they are missing or out of date; 0 when they are ready. Only one process installs at a
 * time: the others wait. A lock whose process is gone means an install was cut off, so that one is done again.
 */
export function ensure(dir, run = install) {
	const lock = path.join(dir, ".deps-install.lock");
	let cutOff = false;
	for (;;) {
		if (!cutOff && !fs.existsSync(lock) && !staleReason(dir)) return 0;
		try {
			fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
			break;
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
		}
		let pid = 0;
		try {
			pid = Number(fs.readFileSync(lock, "utf8"));
		} catch {
			continue; // just finished
		}
		if (pid && !alive(pid)) {
			fs.rmSync(lock, { force: true });
			cutOff = true;
		} else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
	}
	let status = 1;
	try {
		const reason = cutOff ? "the last install was cut off" : staleReason(dir);
		status = reason ? run(dir, reason) : 0;
		return status;
	} finally {
		fs.rmSync(lock, { force: true });
	}
}

/** Leaves the optional folders out of a worktree. Never stops the command it runs with. */
function trim() {
	try {
		for (const folder of leaveOut(root, readConfig())) console.log(`Left out of this worktree: ${folder} (npm run wt -- add "${folder}" brings it back)`);
	} catch (error) {
		console.error(`Could not leave out the optional folders: ${error.stderr || error.message}`);
	}
}

function setup() {
	const hooksDir = path.resolve(root, execFileSync("git", ["rev-parse", "--git-path", "hooks"], { cwd: root, encoding: "utf8" }).trim());
	fs.mkdirSync(hooksDir, { recursive: true });
	for (const name of HOOKS) {
		const file = path.join(hooksDir, name);
		const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
		if (existing && !existing.includes(MARK)) {
			console.log(`${name}: a hook of your own is already there, so it was left alone. Add this line to it: node tools/deps.mjs --hook ${name} "$@"`);
			continue;
		}
		// Hooks run at the top of the worktree. Branches from before this tool don't have it, so skip quietly there.
		fs.writeFileSync(file, `#!/bin/sh\n${MARK}: keeps node_modules in step with the lock file\n[ -f tools/deps.mjs ] && node tools/deps.mjs --hook ${name} "$@"\nexit 0\n`, { mode: 0o755 });
		console.log(`${name} hook installed.`);
	}
}

const main = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
const [cmd, hook, ...hookArgs] = main ? process.argv.slice(2) : ["--imported"];
if (cmd === "--imported") {
	// imported by another script (run-client.mjs, the tests): nothing to run
} else if (cmd === "setup") {
	setup();
} else if (cmd === "--hook") {
	// post-checkout <old> <new> <flag>: flag 0 is a checkout of single files; ignore those.
	if (hook === "post-checkout" && hookArgs[2] === "0") process.exit(0);
	const linked = isLinkedWorktree(root);
	if (hook === "post-checkout") trim();
	for (const rel of DIRS) {
		const dir = path.join(root, rel);
		if (linked && !fs.existsSync(path.join(dir, "node_modules"))) continue; // installed on first use
		if (ensure(dir) !== 0) console.error(`npm ci failed in ${rel}. Run it there yourself before building.`);
	}
	process.exit(0);
} else if (cmd === undefined || cmd === "--check") {
	let code = 0;
	if (cmd === undefined) trim(); // again here: a tool that creates worktrees can write its own sparse checkout list after the hook
	for (const rel of DIRS) {
		const dir = path.join(root, rel);
		if (cmd === "--check") {
			const reason = staleReason(dir);
			if (!reason) continue;
			console.log(`${rel}: ${reason}. Run: npm run deps`);
			code = 1;
		} else if (ensure(dir) !== 0) code = 1;
	}
	process.exit(code);
} else {
	console.error("Usage: node tools/deps.mjs [--check | setup]");
	process.exit(2);
}
