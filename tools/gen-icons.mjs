#!/usr/bin/env node
// tools/gen-icons.mjs — regenerates the PWA PNG icon set from favicon.svg.
//
// WHY THIS EXISTS (docs/UI_PARITY_SYSTEM.md §6): the install moment wants real
// PNGs at 192px/512px; an SVG-only `any maskable` entry is valid in Chromium
// but thin elsewhere (some launchers rasterize SVG poorly or skip it). The
// PNGs are GENERATED ARTIFACTS — regenerate from the vector source here rather
// than editing pixels, so the mark stays single-sourced in favicon.svg.
//
// Design tension, stated honestly: favicon.svg exists so the repo stays
// binary-free. These three PNGs (~33KB total) are the one deliberate
// exception, because install fidelity is a product surface (PLAN.md P5 — "the
// install is an in-person delivery moment") and SVG alone does not clear the
// bar on every launcher.
//
// Dependency note: sharp is used ONLY by this generator, borrowed from the
// embed-model-runner sidecar's node_modules (deploy/embed-model-runner —
// the one place the repo already vendors it). Nothing at runtime touches it:
// the backend serves the PNGs as static bytes. If that sidecar install ever
// goes away, `npm i --no-save sharp` in a scratch dir works the same.
//
// Usage: node tools/gen-icons.mjs   (idempotent — rewrites the three PNGs)
import { readFileSync, mkdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let sharp;
try {
	sharp = require("../deploy/embed-model-runner/node_modules/sharp");
} catch {
	console.error("sharp not found in deploy/embed-model-runner/node_modules");
	console.error("install it there, or `npm i --no-save sharp` and adjust the require");
	process.exit(1);
}

const SVG = "frontend/favicon.svg";
const OUT = "frontend/icons";
mkdirSync(OUT, { recursive: true });
const svg = readFileSync(SVG);

// Plain sizes: the mark rasterized edge-to-edge at install sizes.
for (const size of [192, 512]) {
	await sharp(svg, { density: 300 }).resize(size, size)
		.png({ compressionLevel: 9 })
		.toFile(`${OUT}/icon-${size}.png`);
}

// Maskable: Android masks to a circle and crops ~20% per side, so the mark
// must live in the inner 60% on a full-bleed brand-tile background — a plain
// 512 export would lose the wing tips to the mask.
const inner = await sharp(svg, { density: 300 }).resize(300, 300).png().toBuffer();
await sharp({
	create: { width: 512, height: 512, channels: 4, background: { r: 0x6d, g: 0x28, b: 0x9d, alpha: 1 } },
})
	.composite([{ input: inner, gravity: "center" }])
	.png({ compressionLevel: 9 })
	.toFile(`${OUT}/icon-512-maskable.png`);

for (const f of ["icon-192.png", "icon-512.png", "icon-512-maskable.png"]) {
	const meta = await sharp(`${OUT}/${f}`).metadata();
	console.log(`${f} ${meta.width}x${meta.height} ${statSync(`${OUT}/${f}`).size} bytes`);
}
