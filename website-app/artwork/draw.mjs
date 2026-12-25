// Writes the website's drawn artwork as SVG files:
//   node artwork/draw.mjs OUT_DIR
// The pages use JPEG copies in public/, rendered at the size written in each
// SVG by any current browser, because the marquee moves sixteen posters at once.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { posters } from "./posters.mjs";
import { handoffCard, livingRoom, ringGate, serverCore } from "./scenes.mjs";

const out = process.argv[2];
if (!out) throw new Error("Usage: node artwork/draw.mjs OUT_DIR");
mkdirSync(out, { recursive: true });

// The code on the card is real: it opens the website. The app already ships
// the QR library, so it is borrowed from there.
const QRCode = createRequire(new URL("../../web/package.json", import.meta.url))("qrcode");
const { modules } = QRCode.create("https://yawf.com/streamer/", { errorCorrectionLevel: "M" });
const rows = Array.from({ length: modules.size }, (_, y) =>
  Array.from({ length: modules.size }, (_, x) => Boolean(modules.get(y, x))));

posters.forEach((draw, index) => writeFileSync(join(out, `poster-0${index + 1}.svg`), draw()));
writeFileSync(join(out, "living-room-glow.svg"), livingRoom());
writeFileSync(join(out, "qr-handoff.svg"), handoffCard(rows));
writeFileSync(join(out, "ring-gate-poster.svg"), ringGate());
writeFileSync(join(out, "server-core-poster.svg"), serverCore());
