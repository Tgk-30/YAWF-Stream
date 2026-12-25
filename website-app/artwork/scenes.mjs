// Four wider pictures: the living room, the phone hand-off card, the ring gate
// and the server core. The last two stand in where 3D graphics can't run.
import { blur, fade, glow, posters, repeat, scatter, text } from "./posters.mjs";

const n = (value) => Number(value.toFixed(1));
const scene = (width, height, defs, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs>${defs}</defs>${body}</svg>`;

/** A drawn poster placed inside another picture, with ids of its own. */
const inlaid = (index, x, y, width) => {
  const svg = posters[index]().replace(/\bid="([^"]+)"/g, `id="p${index}-$1"`).replace(/url\(#([^)]+)\)/g, `url(#p${index}-$1)`);
  return svg.replace('width="600" height="900"', `x="${x}" y="${y}" width="${width}" height="${n(width * 1.5)}"`);
};

export function livingRoom() {
  const seat = (x, scale, hair, top) => `<g transform="translate(${x} 1000) scale(${scale})">
      <path d="M-150 160C-150 20-96-26 0-26S150 20 150 160Z" fill="${top}"/>
      <path d="M-148 90C-140 14-92-24 0-26S140 14 148 90" fill="none" stroke="#59e6dc" stroke-opacity=".5" stroke-width="5"/>
      <rect x="-26" y="-66" width="52" height="60" fill="${hair}"/>
      ${hair === "#120b0c" ? '<path d="M-64-104C-70-186 70-186 64-104C74-56 84-20 58-6H-58C-84-20-74-56-64-104Z" fill="#120b0c"/>' : `<ellipse cy="-112" rx="60" ry="68" fill="${hair}"/>`}
      <path d="M-54-140C-40-186 40-186 54-140" fill="none" stroke="url(#rim)" stroke-width="4" stroke-linecap="round"/></g>`;
  const tv = { x: 604, y: 176, w: 840, h: 473 };
  return scene(2048, 1152,
    fade("wall", [[0, "#14100f"], [0.7, "#231916"], [1, "#0c0808"]]) +
      glow("tvGlow", [[0, "#37d9e2", 0.55], [0.5, "#1c7f9a", 0.22], [1, "#1c7f9a", 0]]) +
      glow("lampGlow", [[0, "#ffd48a", 0.85], [0.4, "#ff9f43", 0.35], [1, "#ff9f43", 0]]) +
      fade("screen", [[0, "#0a2540"], [0.5, "#0d5c75"], [1, "#0a1826"]], 'x1="0" y1="0" x2="1" y2="1"') +
      fade("rim", [[0, "#7af5e8", 0], [0.5, "#7af5e8", 0.5], [1, "#7af5e8", 0]], 'x1="0" y1="0" x2="1" y2="0"') +
      fade("shadeLamp", [[0, "#ffe2a8"], [1, "#ffab4d"]]) + fade("sofa", [[0, "#3a2f33"], [1, "#171114"]]) +
      blur("soft", 26) + blur("haze", 9) + `<clipPath id="tv"><rect x="${tv.x}" y="${tv.y}" width="${tv.w}" height="${tv.h}" rx="10"/></clipPath>`,
    `<rect width="2048" height="1152" fill="url(#wall)"/>
    <ellipse cx="1024" cy="420" rx="1000" ry="560" fill="url(#tvGlow)"/><circle cx="1748" cy="470" r="520" fill="url(#lampGlow)"/>
    <g><rect x="96" y="250" width="372" height="560" fill="#0d0908"/>${repeat(4, (i) => `<rect x="110" y="${264 + i * 136}" width="344" height="120" fill="#1b1311"/>`)}
      ${(() => { const r = scatter(3); let out = ""; for (let row = 0; row < 4; row += 1) { let x = 120; const end = row === 1 ? 300 : 440; while (x < end) { const w = r(12, 26), h = r(66, 104); out += `<rect x="${n(x)}" y="${n(384 + row * 136 - h)}" width="${n(w - 3)}" height="${n(h)}" fill="${["#274247", "#5a2f26", "#6b4a26", "#20333c", "#46303a"][Math.floor(r(0, 5))]}"/>`; x += w; } } return out; })()}
      <circle cx="392" cy="494" r="70" fill="url(#lampGlow)"/><rect x="380" y="488" width="24" height="32" rx="4" fill="#ffcf86"/></g>
    <rect x="${tv.x - 14}" y="${tv.y - 14}" width="${tv.w + 28}" height="${tv.h + 28}" rx="18" fill="#050708"/>
    <g clip-path="url(#tv)"><rect x="${tv.x}" y="${tv.y}" width="${tv.w}" height="${tv.h}" fill="url(#screen)"/>
      <path d="M900 176C1010 250 1150 180 1230 260S1390 250 1460 330V176Z" fill="#46e6dd" opacity=".55" filter="url(#soft)"/><path d="M980 380C1090 280 1210 400 1450 280" fill="none" stroke="#8df6ef" stroke-width="30" opacity=".5" filter="url(#haze)"/><path d="M1040 200C1130 330 1290 250 1450 400" fill="none" stroke="#a583ff" stroke-width="34" opacity=".45" filter="url(#haze)"/>
      ${text("ORBITAL", 640, 268, 50, { font: "Avenir Next", weight: 700, spacing: 4, anchor: "start" })}${text("2025 · Space opera · 2h 21m", 642, 304, 19, { font: "Avenir Next", weight: 500, anchor: "start", fill: "#c8eef2" })}
      <rect x="640" y="326" width="126" height="42" rx="21" fill="#2ee6c8"/>${text("Play", 703, 354, 20, { font: "Avenir Next", weight: 700, fill: "#04201b" })}<rect x="780" y="326" width="146" height="42" rx="21" fill="#ffffff" opacity=".18"/>${text("Watchlist", 853, 354, 19, { font: "Avenir Next", weight: 600 })}
      ${text("Tonight for everyone", 640, 416, 21, { font: "Avenir Next", weight: 600, anchor: "start" })}
      ${repeat(8, (i) => `<g>${inlaid(i, 640 + i * 100, 434, 88)}</g>`)}
      <rect x="640" y="586" width="700" height="80" fill="#ffffff" opacity=".07"/></g>
    <path d="M604 700H1444L1700 1152H348Z" fill="#46dbe0" opacity=".07"/>
    <rect x="560" y="742" width="928" height="60" rx="6" fill="#0c0909"/><path d="M560 744H1488" stroke="#4fd9d8" stroke-opacity=".35" stroke-width="3"/>
    <g><path d="M1748 520V900M1748 640L1690 940M1748 640L1806 940" stroke="#2a1c14" stroke-width="13" stroke-linecap="round"/><path d="M1668 372H1828L1866 534H1630Z" fill="url(#shadeLamp)"/><ellipse cx="1748" cy="534" rx="118" ry="12" fill="#fff2cf"/></g>
    <g transform="translate(1540 800)" fill="#0f1a16">${repeat(9, (i) => `<path transform="rotate(${-68 + i * 17})" d="M0 0C-26-90-14-180 0-226C14-180 26-90 0 0Z"/>`)}<path d="M-52 0H52L40 104H-40Z" fill="#2c1c15"/></g>
    ${seat(566, 0.98, "#120b0c", "#241a1f")}${seat(836, 0.72, "#0d0a0c", "#1f2a2f")}${seat(1130, 0.72, "#120b0c", "#2b1e22")}${seat(1436, 1.04, "#0d0a0c", "#1c2126")}
    <path d="M196 1152V1040C196 984 250 968 316 968H1732C1798 968 1852 984 1852 1040V1152Z" fill="url(#sofa)"/><path d="M200 1036C204 986 252 970 316 970H1732C1796 970 1844 986 1848 1036" fill="none" stroke="#58d8d4" stroke-opacity=".4" stroke-width="4"/>
    <path d="M250 962C330 940 420 948 470 978L520 1152H230Z" fill="#6f5a49"/>${repeat(8, (i) => `<path d="M${262 + i * 28} ${960 - (i % 3) * 4}L${270 + i * 32} 1152" stroke="#59473a" stroke-width="5"/>`)}`);
}

export function handoffCard(modules) {
  const size = modules.length, cell = 300 / size;
  let code = "";
  modules.forEach((row, y) => row.forEach((on, x) => {
    if (on) code += `M${n(x * cell)} ${n(y * cell)}h${n(cell + 0.2)}v${n(cell + 0.2)}h${n(-cell - 0.2)}z`;
  }));
  return scene(1536, 1024,
    glow("bg", [[0, "#0e6f78", 0.75], [0.5, "#0a2f3b", 0.6], [1, "#04070a", 0]]) +
      fade("pane", [[0, "#12222e"], [1, "#0a121b"]], 'x1="0" y1="0" x2="1" y2="1"') + fade("card", [[0, "#17404c"], [1, "#0c2029"]]) +
      fade("edge", [[0, "#7ff6ea"], [1, "#1d6f78"]], 'x1="0" y1="0" x2="1" y2="1"') + blur("soft", 40) + blur("near", 14),
    `<rect width="1536" height="1024" fill="#04070a"/><ellipse cx="800" cy="560" rx="780" ry="560" fill="url(#bg)"/>
    ${(() => { const r = scatter(41); return repeat(70, () => `<circle cx="${n(r(0, 1536))}" cy="${n(r(0, 1024))}" r="${n(r(0.8, 3))}" fill="${r() > 0.8 ? "#ffb454" : "#5ff2dc"}" opacity="${n(r(0.1, 0.6))}"/>`); })()}
    <g transform="rotate(-5 768 512)">
      <rect x="190" y="120" width="1160" height="860" rx="34" fill="url(#pane)" stroke="url(#edge)" stroke-width="3"/>
      <path d="M190 200H1350" stroke="#234352" stroke-width="3"/><circle cx="240" cy="160" r="12" fill="#ff5f57"/><circle cx="278" cy="160" r="12" fill="#febc2e"/><circle cx="316" cy="160" r="12" fill="#28c840"/>
      ${repeat(6, (i) => `<rect x="236" y="${250 + i * 66}" width="${[150, 190, 130, 176, 160, 120][i]}" height="18" rx="9" fill="#24414e" opacity="${i === 1 ? 1 : 0.6}"/>`)}
      <rect x="560" y="250" width="540" height="650" rx="42" fill="#2ee6c8" opacity=".35" filter="url(#soft)"/>
      <rect x="560" y="250" width="540" height="650" rx="42" fill="url(#card)" stroke="url(#edge)" stroke-width="4"/>
      ${text("Open on your phone", 830, 326, 38, { font: "Avenir Next", weight: 600, fill: "#eaf6f3" })}
      <rect x="648" y="362" width="364" height="364" rx="26" fill="#eafffb"/><path transform="translate(680 394)" d="${code}" fill="#04201b"/>
      <rect x="620" y="768" width="420" height="82" rx="41" fill="#07141b" stroke="#2b6470" stroke-width="3"/>
      <path d="M668 818l22-22m-30 12-8 8a13 13 0 0 0 18 18l8-8m2-38 8-8a13 13 0 0 1 18 18l-8 8" fill="none" stroke="#2ee6c8" stroke-width="6" stroke-linecap="round"/>
      ${text("yawf.com/streamer", 866, 820, 31, { font: "Avenir Next", weight: 500, fill: "#d6fff8" })}
    </g>`);
}

export function ringGate() {
  const r = scatter(61);
  const rings = repeat(7, (i) => {
    const t = i / 6, rx = 330 - t * 258, ry = 452 - t * 352, x = 850 + t * 170, y = 512 - t * 6;
    return `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" fill="none" stroke="#2ee6c8" stroke-width="${n(34 - t * 22)}" opacity=".32" filter="url(#near)"/>
      <ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" fill="none" stroke="url(#edge)" stroke-width="${n(17 - t * 11)}"/>
      <ellipse cx="${n(x + 8 - t * 5)}" cy="${n(y)}" rx="${n(rx - 13 + t * 7)}" ry="${n(ry - 13 + t * 7)}" fill="none" stroke="#eafffb" stroke-width="${n(3.4 - t * 2)}" opacity=".8"/>
      ${[0.6, 2.4, 4.1].map((a) => `<circle cx="${n(x + Math.cos(a + t) * rx)}" cy="${n(y + Math.sin(a + t) * ry)}" r="${n(8 - t * 4)}" fill="#ffcf86"/>`).join("")}`;
  });
  const streaks = repeat(420, () => {
    const t = r() ** 0.7, spread = 1 - t, x = -30 + t * 1050, y = 520 - 14 * t + r(-1, 1) * (330 * spread ** 1.25 + 7);
    const size = 0.8 + spread * r(0.5, 5), warm = r() > 0.88;
    return `<circle cx="${n(x)}" cy="${n(y)}" r="${n(size)}" fill="${warm ? "#ffb454" : r() > 0.5 ? "#7ff6ea" : "#2ee6c8"}" opacity="${n(r(0.25, 1))}"/>`;
  });
  return scene(1536, 1024,
    fade("edge", [[0, "#c8fff6"], [0.35, "#2ee6c8"], [0.7, "#0e8c7a"], [1, "#7ff6ea"]], 'x1="0" y1="0" x2="1" y2="1"') +
      glow("core", [[0, "#fff"], [0.18, "#8dfff0", 0.9], [1, "#2ee6c8", 0]]) + glow("room", [[0, "#0a3b3f", 0.9], [1, "#04070a", 0]]) + blur("near", 13),
    `<rect width="1536" height="1024" fill="#04070a"/><ellipse cx="930" cy="512" rx="720" ry="560" fill="url(#room)"/>${rings}<circle cx="1022" cy="506" r="120" fill="url(#core)"/>${streaks}`);
}

export function serverCore() {
  const cube = (cx, cy, s, faces, stroke, width) => {
    const h = s * 0.58, top = [[0, -s], [s, -s + h], [0, -s + 2 * h], [-s, -s + h]], down = s * 1.16;
    const at = (list) => list.map(([x, y]) => `${n(cx + x)} ${n(cy + y)}`).join("L");
    const [a, b, c, d] = top, low = ([x, y]) => [x, y + down];
    return `<path d="M${at([a, b, c, d])}Z" fill="${faces[0]}"/><path d="M${at([d, c, low(c), low(d)])}Z" fill="${faces[1]}"/><path d="M${at([c, b, low(b), low(c)])}Z" fill="${faces[2]}"/>
      <path d="M${at([a, b, c, d])}ZM${at([d, low(d), low(c), low(b), b])}M${at([c, low(c)])}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linejoin="round"/>`;
  };
  const back = (cx, cy, s) => { const h = s * 0.58, down = s * 1.16; return `<path d="M${cx} ${n(cy - s)}V${n(cy - s + down)}M${n(cx - s)} ${n(cy - s + h + down)}L${cx} ${n(cy - s + down)}L${n(cx + s)} ${n(cy - s + h + down)}" fill="none" stroke="#7ff6ea" stroke-opacity=".35" stroke-width="3"/>`; };
  const device = (x, y, kind) => {
    const shapes = {
      tv: '<rect x="-46" y="-30" width="92" height="56" rx="6"/><path d="M-20 38H20"/>',
      phone: '<rect x="-20" y="-38" width="40" height="76" rx="9"/><path d="M-6 28H6"/>',
      laptop: '<rect x="-38" y="-28" width="76" height="48" rx="6"/><path d="M-54 32H54"/>',
      tablet: '<rect x="-32" y="-40" width="64" height="80" rx="8"/><path d="M-5 30H5"/>',
    };
    return `<g transform="translate(${x} ${y})" fill="#1a1208" stroke="#ffcf86" stroke-width="6" stroke-linecap="round"><circle r="78" fill="url(#warm)" stroke="none"/>${shapes[kind]}</g>`;
  };
  return scene(1536, 1024,
    glow("room", [[0, "#0c4b50", 0.85], [0.6, "#062329", 0.5], [1, "#04070a", 0]]) + glow("core", [[0, "#dffff9", 0.95], [0.3, "#2ee6c8", 0.55], [1, "#2ee6c8", 0]]) +
      glow("warm", [[0, "#ffb454", 0.35], [1, "#ffb454", 0]]) + fade("t", [[0, "#e9fffb"], [1, "#7ff6ea"]]) + fade("l", [[0, "#2ee6c8"], [1, "#0e8c7a"]]) + fade("rr", [[0, "#1fb7a4"], [1, "#0a5f55"]]) + blur("near", 10),
    `<rect width="1536" height="1024" fill="#04070a"/><ellipse cx="768" cy="520" rx="720" ry="520" fill="url(#room)"/>
    <g fill="none" stroke="#ffb454"><ellipse cx="768" cy="560" rx="405" ry="150" stroke-width="12" opacity=".25" filter="url(#near)"/><path d="M363 560A405 150 0 0 1 1173 560" stroke-width="4" opacity=".55"/></g>
    ${back(768, 520, 330)}<circle cx="768" cy="560" r="330" fill="url(#core)"/>${cube(768, 566, 132, ["url(#t)", "url(#l)", "url(#rr)"], "#eafffb", 3)}
    ${cube(768, 520, 330, ["#9ffcf0", "#2ee6c8", "#0e8c7a"].map((c) => `${c}" fill-opacity=".11`), "#9ffcf0", 5)}
    <path d="M470 380L600 300M500 420L570 378" stroke="#fff" stroke-opacity=".5" stroke-width="8" stroke-linecap="round"/>
    <path d="M363 560A405 150 0 0 0 1173 560" fill="none" stroke="#ffcf86" stroke-width="5"/>
    ${device(388, 612, "tv")}${device(590, 696, "phone")}${device(946, 696, "laptop")}${device(1152, 610, "tablet")}`);
}
