// The website's eight invented film posters, drawn in code. Every film is
// fictional. `node artwork/draw.mjs OUT_DIR` writes them as SVG files.

export const POSTER = { width: 600, height: 900 };

/** Repeatable scatter, so a redraw gives the same picture. */
export function scatter(seed) {
  let state = seed >>> 0;
  return (from = 0, to = 1) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return from + (state / 2 ** 32) * (to - from);
  };
}

const n = (value) => Number(value.toFixed(1));
export const repeat = (count, draw) => Array.from({ length: count }, (_, index) => draw(index)).join("");

export const fade = (id, stops, attributes = 'x1="0" y1="0" x2="0" y2="1"') =>
  `<linearGradient id="${id}" ${attributes}>${stops
    .map(([offset, color, opacity = 1]) => `<stop offset="${offset}" stop-color="${color}" stop-opacity="${opacity}"/>`)
    .join("")}</linearGradient>`;
export const glow = (id, stops, attributes = "") =>
  `<radialGradient id="${id}" ${attributes}>${stops
    .map(([offset, color, opacity = 1]) => `<stop offset="${offset}" stop-color="${color}" stop-opacity="${opacity}"/>`)
    .join("")}</radialGradient>`;
export const blur = (id, amount) =>
  `<filter id="${id}" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${amount}"/></filter>`;

export const person = (x, y, height, fill, extra = "") => {
  const s = height / 100;
  return `<g transform="translate(${n(x)} ${n(y)}) scale(${n(s * 100) / 100})" fill="${fill}">
    <circle cx="0" cy="-90" r="9.5"/>
    <path d="M-15-72C-13-79 13-79 15-72L20-34C20-30 15-30 14-34L11-52 13 0H3L0-34-3 0H-13L-11-52-14-34C-15-30-20-30-20-34Z"/>${extra}</g>`;
};

export const text = (value, x, y, size, options = {}) => {
  const { font = "Avenir Next", weight = 400, spacing = 0, fill = "#fff", anchor = "middle", opacity = 1, style = "" } = options;
  // Letter spacing also trails the last letter, so centred lines shift by half.
  const shift = anchor === "middle" ? spacing / 2 : 0;
  return `<text x="${n(x + shift)}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" letter-spacing="${spacing}" fill="${fill}" fill-opacity="${opacity}" text-anchor="${anchor}" ${style}>${value}</text>`;
};

const page = (defs, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${POSTER.width}" height="${POSTER.height}" viewBox="0 0 600 900"><defs>${defs}</defs>${body}</svg>`;

function nightSignal() {
  const r = scatter(11);
  const mastX = 408, top = 176, foot = 690;
  const half = (y) => 4 + ((y - top) / (foot - top)) * 34;
  const lattice = repeat(11, (i) => {
    const a = top + 40 + i * 43, b = a + 43;
    return `<path d="M${n(mastX - half(a))} ${a}L${n(mastX + half(b))} ${b}M${n(mastX + half(a))} ${a}L${n(mastX - half(b))} ${b}M${n(mastX - half(b))} ${b}H${n(mastX + half(b))}"/>`;
  });
  return page(
    fade("sky", [[0, "#020c12"], [0.45, "#0a3c46"], [0.76, "#11606a"], [1, "#062129"]]) +
      glow("beacon", [[0, "#c8fff4"], [0.12, "#5ff2dc", 0.9], [0.45, "#1fb7ab", 0.28], [1, "#1fb7ab", 0]]) +
      blur("soft", 5),
    `<rect width="600" height="900" fill="url(#sky)"/>
    ${repeat(9, (i) => `<circle cx="${mastX}" cy="${top}" r="${54 + i * 58}" fill="none" stroke="#7af5e2" stroke-width="${n(2.4 - i * 0.2)}" stroke-opacity="${n((0.62 - i * 0.065) * 10) / 10}"/>`)}
    <circle cx="${mastX}" cy="${top}" r="250" fill="url(#beacon)"/>
    <path d="M0 640C120 590 190 640 300 622S480 560 600 606V900H0Z" fill="#073139"/>
    <g stroke="#01090d" stroke-width="5" fill="none">${lattice}<path d="M${mastX - 4} ${top}L${mastX - 38} ${foot}M${mastX + 4} ${top}L${mastX + 38} ${foot}" stroke-width="8"/><path d="M${mastX} ${top}V${top - 46}"/></g>
    <circle cx="${mastX}" cy="${top - 48}" r="8" fill="#eafffb"/>
    <path d="M0 702C150 660 260 706 380 684S540 668 600 680V900H0Z" fill="#021318"/>
    <path d="M92 690V630L146 598L200 630V690Z" fill="#021318"/>
    <rect x="124" y="640" width="44" height="30" fill="#ffc46b"/><rect x="124" y="640" width="44" height="30" fill="#ffc46b" filter="url(#soft)" opacity=".8"/>
    <path d="M146 640V670M124 655H168" stroke="#021318" stroke-width="3"/>
    ${person(262, 742, 118, "#01090d")}
    ${repeat(120, () => { const x = r(-20, 620), y = r(0, 880), l = r(12, 34); return `<path d="M${n(x)} ${n(y)}l${n(-l * 0.22)} ${n(l)}" stroke="#bff7ee" stroke-opacity="${n(r(0.05, 0.22) * 100) / 100}" stroke-width="1.4"/>`; })}
    ${text("NIGHT", 48, 392, 66, { weight: 300, spacing: 17, anchor: "start", fill: "#eafffb" })}
    ${text("SIGNAL", 48, 466, 66, { weight: 300, spacing: 17, anchor: "start", fill: "#eafffb" })}
    ${text("SOMEBODY IS STILL LISTENING", 300, 840, 17, { weight: 500, spacing: 6, fill: "#9fe9de" })}`,
  );
}

function lastRelay() {
  const r = scatter(23);
  const spines = ["#8c2f1d", "#c9672a", "#2f4a45", "#e0a14a", "#5b2a3a", "#33556b", "#b84a2e"];
  const shelf = (x, y, width) => {
    let at = x, out = "";
    while (at < x + width - 8) {
      const w = r(7, 15), h = r(38, 56);
      out += `<rect x="${n(at)}" y="${n(y - h)}" width="${n(w - 1.5)}" height="${n(h)}" fill="${spines[Math.floor(r(0, spines.length))]}"/>`;
      at += w;
    }
    return `${out}<rect x="${x}" y="${y}" width="${width}" height="6" fill="#4a1d10"/>`;
  };
  const leaf = (x, y, size, turn, fill) =>
    `<path transform="translate(${n(x)} ${n(y)}) rotate(${n(turn)}) scale(${n(size * 10) / 10})" d="M0-10C7-6 7 5 0 11C-7 5-7-6 0-10Z" fill="${fill}"/>`;
  return page(
    fade("dusk", [[0, "#170a18"], [0.5, "#4b1a1f"], [0.8, "#a3451f"], [1, "#2a0f0d"]]) +
      fade("lit", [[0, "#ffe0a3"], [1, "#f6a03d"]]) +
      glow("lamp", [[0, "#ffd58a", 0.85], [0.5, "#ff9a3d", 0.25], [1, "#ff9a3d", 0]]) + blur("soft", 22),
    `<rect width="600" height="900" fill="url(#dusk)"/>
    <circle cx="452" cy="168" r="86" fill="#ffd9a0"/><circle cx="452" cy="168" r="130" fill="#ffb765" opacity=".25" filter="url(#soft)"/>
    <path d="M0 470L70 430V380H100V412L168 372L250 430V610H0ZM470 610V446L528 396L600 450V610Z" fill="#240d12"/>
    <path d="M128 640V318L300 206L472 318V640Z" fill="#33120f"/>
    <path d="M108 326L300 196L492 326L478 344L300 226L122 344Z" fill="#1b080a"/>
    <path d="M270 300a30 30 0 0 1 60 0v44h-60Z" fill="url(#lit)"/><path d="M300 270V344M270 308H330" stroke="#33120f" stroke-width="5"/>
    <rect x="154" y="376" width="292" height="40" fill="#f3c98a"/>${text("BOOKS &amp; LETTERS", 300, 403, 21, { font: "Baskerville", weight: 700, spacing: 3, fill: "#4a1d10" })}
    <rect x="154" y="430" width="180" height="176" fill="url(#lit)"/>
    ${shelf(160, 488, 168)}${shelf(160, 544, 168)}${shelf(160, 600, 168)}
    <path d="M244 430V606" stroke="#33120f" stroke-width="7"/><rect x="154" y="430" width="180" height="176" fill="none" stroke="#33120f" stroke-width="9"/>
    <rect x="356" y="430" width="90" height="210" fill="#1b080a"/><rect x="368" y="444" width="66" height="96" fill="url(#lit)"/><circle cx="430" cy="566" r="5" fill="#ffd58a"/>
    <ellipse cx="300" cy="620" rx="300" ry="170" fill="url(#lamp)"/>
    <path d="M0 636H600V900H0Z" fill="#1a090b"/><path d="M154 636H446L560 780H40Z" fill="#ff9a3d" opacity=".16"/>
    <g transform="translate(300 702) rotate(-7) scale(.92)"><rect x="-78" y="-50" width="156" height="100" rx="4" fill="#fff0d6"/><path d="M-78-46L0 14L78-46" fill="none" stroke="#c98a4b" stroke-width="4"/><circle cx="0" cy="14" r="15" fill="#a3251c"/></g>
    ${repeat(46, () => leaf(r(0, 600), r(20, 760), r(0.7, 1.7), r(0, 360), ["#e0632a", "#f4a340", "#b83a1f", "#ffcf7a"][Math.floor(r(0, 4))]))}
    ${text("The Last", 300, 816, 56, { font: "Baskerville", weight: 400, spacing: 1, fill: "#ffe9c9", style: 'font-style="italic"' })}
    ${text("RELAY", 300, 862, 45, { font: "Baskerville", weight: 700, spacing: 22, fill: "#ffe9c9" })}`,
  );
}

function orbital() {
  const r = scatter(37);
  return page(
    fade("space", [[0, "#04060f"], [0.6, "#0d1a3a"], [1, "#1a2c5c"]]) +
      glow("planet", [[0, "#6fd6ff"], [0.55, "#2a6fd0"], [0.86, "#143a86"], [1, "#0a1c4a"]], 'cx=".5" cy=".1" r=".75"') +
      fade("metal", [[0, "#f2f7ff"], [0.45, "#8fa7cf"], [1, "#33456f"]], 'x1="0" y1="0" x2="1" y2="1"') +
      glow("nebula", [[0, "#7d5cf0", 0.55], [1, "#7d5cf0", 0]]) + blur("soft", 16),
    `<rect width="600" height="900" fill="url(#space)"/><ellipse cx="120" cy="250" rx="330" ry="240" fill="url(#nebula)"/>
    ${repeat(150, () => `<circle cx="${n(r(0, 600))}" cy="${n(r(0, 720))}" r="${n(r(0.5, 2.1))}" fill="#e8f2ff" opacity="${n(r(0.25, 1))}"/>`)}
    <circle cx="300" cy="1180" r="560" fill="#67d3ff" opacity=".55" filter="url(#soft)"/><circle cx="300" cy="1184" r="552" fill="url(#planet)"/>
    <g transform="translate(300 360) rotate(-24)">
      <ellipse rx="222" ry="82" fill="none" stroke="#16244a" stroke-width="42"/>
      <ellipse rx="222" ry="82" fill="none" stroke="url(#metal)" stroke-width="30"/>
      <ellipse rx="222" ry="82" fill="none" stroke="#0a1430" stroke-width="7" stroke-dasharray="13 21"/>
      <ellipse rx="190" ry="64" fill="none" stroke="#5fd4ff" stroke-width="2.5" opacity=".8"/>
      <g stroke="url(#metal)" stroke-width="9"><path d="M-206 0H206M-110-66L110 66M110-66L-110 66"/></g>
      <ellipse rx="52" ry="34" fill="url(#metal)"/><ellipse rx="26" ry="16" fill="#0a1430"/><ellipse rx="15" ry="9" fill="#8df0ff"/>
      <path d="M0-34V-150M-13-150H13" stroke="#b9cbe8" stroke-width="7"/><path d="M0 34V130" stroke="#6880ad" stroke-width="7"/>
    </g>
    <path d="M86 596L300 452" stroke="#ffb454" stroke-width="3" opacity=".5"/><path d="M78 602l30-9-13-13Z" fill="#fff"/>
    <path d="M540 566L392 432" stroke="#5ff2dc" stroke-width="3" opacity=".5"/><path d="M548 573l-29-11 14-12Z" fill="#fff"/>
    ${text("ORBITAL", 300, 762, 76, { font: "Futura", weight: 500, spacing: 16, fill: "#fff" })}
    ${text("ONE STATION. TWO CREWS. ONE PASSENGER AWAKE.", 300, 806, 15, { font: "Futura", weight: 500, spacing: 3, fill: "#d6ecff" })}`,
  );
}

function emberRoad() {
  const r = scatter(5);
  const pines = (y, count, size, fill) =>
    repeat(count, (i) => {
      const x = (i + 0.5) * (640 / count) - 20 + r(-14, 14), h = size * r(0.7, 1.25), w = h * 0.36;
      return `<path d="M${n(x)} ${n(y - h)}L${n(x + w)} ${n(y - h * 0.5)}H${n(x + w * 0.5)}L${n(x + w * 1.25)} ${y}H${n(x - w * 1.25)}L${n(x - w * 0.5)} ${n(y - h * 0.5)}H${n(x - w)}Z" fill="${fill}"/>`;
    });
  return page(
    fade("night", [[0, "#0c1a3c"], [0.5, "#17445a"], [1, "#0a2a30"]]) +
      fade("road", [[0, "#fff0b8"], [0.4, "#ffb23e"], [1, "#f0571e"]]) +
      glow("halo", [[0, "#ffe39a", 0.95], [0.35, "#ffa63a", 0.45], [1, "#ffa63a", 0]]) + blur("soft", 14),
    `<rect width="600" height="900" fill="url(#night)"/>
    ${repeat(60, () => `<circle cx="${n(r(0, 600))}" cy="${n(r(0, 300))}" r="${n(r(0.6, 2.2))}" fill="#fff6d8" opacity="${n(r(0.3, 1))}"/>`)}
    <circle cx="300" cy="318" r="210" fill="url(#halo)" opacity=".7"/>
    ${pines(400, 13, 150, "#12384b")}<path d="M0 366H600V620H0Z" fill="#12384b"/>
    ${pines(500, 9, 190, "#0c2a39")}<path d="M0 452H600V760H0Z" fill="#0c2a39"/>
    <path id="r" d="M292 372C250 400 380 424 352 458C316 500 150 508 176 574C204 640 470 634 452 742C446 800 330 856 250 900H560C640 800 620 690 470 618C390 580 300 566 332 536C372 500 452 470 404 428C372 402 316 396 310 372Z" fill="url(#road)"/>
    <path d="M292 372C250 400 380 424 352 458C316 500 150 508 176 574C204 640 470 634 452 742C446 800 330 856 250 900H560C640 800 620 690 470 618C390 580 300 566 332 536C372 500 452 470 404 428C372 402 316 396 310 372Z" fill="#ff9a2e" opacity=".55" filter="url(#soft)"/>
    ${repeat(34, () => `<circle cx="${n(r(30, 570))}" cy="${n(r(360, 860))}" r="${n(r(1.4, 4.2))}" fill="#ffd36b" opacity="${n(r(0.4, 1))}"/>`)}
    <g transform="translate(214 700)"><ellipse cx="0" cy="92" rx="104" ry="16" fill="#04131a" opacity=".5"/>
      <path d="M-86 92C-104-18-70-110 0-114S104-18 86 92Z" fill="#27566a"/><path d="M-50 92C-58 20-34-22 0-24S58 20 50 92Z" fill="#9fd0c4"/>
      <path d="M-52-94L-74-138L-26-112ZM52-94L74-138L26-112Z" fill="#27566a"/>
      <circle cx="-26" cy="-62" r="12" fill="#fff"/><circle cx="26" cy="-62" r="12" fill="#fff"/><circle cx="-23" cy="-60" r="6" fill="#0b2029"/><circle cx="23" cy="-60" r="6" fill="#0b2029"/><path d="M-16-36Q0-22 16-36" fill="none" stroke="#0b2029" stroke-width="5" stroke-linecap="round"/>
      <path d="M-78 4C-112 0-122-28-120-52" fill="none" stroke="#27566a" stroke-width="24" stroke-linecap="round"/></g>
    <circle cx="92" cy="674" r="86" fill="url(#halo)"/><path d="M72 652H112L106 702H78Z" fill="#fff1b5" stroke="#5a2a12" stroke-width="6"/><path d="M80 652Q92 628 104 652" fill="none" stroke="#5a2a12" stroke-width="6"/>
    <g transform="translate(358 748)"><path d="M0-62C28-62 40 12 44 44H-44C-40 12-28-62 0-62Z" fill="#e5402f"/><circle cx="0" cy="-66" r="25" fill="#e5402f"/><circle cx="0" cy="-62" r="17" fill="#ffd9b0"/><circle cx="-6" cy="-63" r="2.6" fill="#3a1712"/><circle cx="6" cy="-63" r="2.6" fill="#3a1712"/></g>
    ${text("EMBER ROAD", 304, 132, 68, { font: "Rockwell", weight: 700, spacing: 1, fill: "#5a1c12" })}
    ${text("EMBER ROAD", 300, 126, 68, { font: "Rockwell", weight: 700, spacing: 1, fill: "#ffc14d" })}
    ${text("Follow the light home", 300, 172, 25, { font: "Rockwell", weight: 400, spacing: 1, fill: "#fff0cf" })}`,
  );
}

function westboundStatic() {
  const r = scatter(71);
  const horizon = 612;
  return page(
    fade("sky", [[0, "#0f3a4a"], [0.34, "#2f7d86"], [0.52, "#f3b562"], [0.68, "#ee6a45"]]) +
      fade("sun", [[0, "#fff3c4"], [1, "#ff8a4a"]]) + fade("tar", [[0, "#5a2f3a"], [1, "#160f1c"]]),
    `<rect width="600" height="900" fill="url(#sky)"/>
    <clipPath id="disc"><circle cx="300" cy="520" r="146"/></clipPath>
    <g clip-path="url(#disc)"><rect x="150" y="370" width="300" height="300" fill="url(#sun)"/>${repeat(6, (i) => `<rect x="150" y="${500 + i * 20}" width="300" height="${4 + i * 1.8}" fill="#ee7a4a"/>`)}</g>
    ${repeat(16, (i) => { const y = 214 + i * 14; return `<path d="M${n(r(-40, 240))} ${y}H${n(r(300, 640))}" stroke="#ffe7bb" stroke-width="${n(r(1, 3.4))}" stroke-opacity="${n(r(0.1, 0.45) * 100) / 100}" stroke-dasharray="${n(r(20, 120))} ${n(r(8, 60))}"/>`; })}
    <path d="M0 ${horizon}V566H54L70 526H150L166 566H220V${horizon}ZM430 ${horizon}V578H470L482 548H566L578 578H600V${horizon}Z" fill="#8f3f43"/>
    <rect y="${horizon}" width="600" height="${900 - horizon}" fill="#5e2938"/>
    <path d="M289 ${horizon}H311L520 900H80Z" fill="url(#tar)"/>
    ${repeat(6, (i) => { const t = (i / 8) ** 1.9, u = ((i + 0.52) / 8) ** 1.9, y = horizon + 8 + t * 280, z = horizon + 8 + u * 280, w = 1 + t * 12, v = 1 + u * 12; return `<path d="M${n(300 - w / 2)} ${n(y)}H${n(300 + w / 2)}L${n(300 + v / 2)} ${n(z)}H${n(300 - v / 2)}Z" fill="#ffd27a"/>`; })}
    ${repeat(5, (i) => { const t = (i + 0.6) / 5, x = 330 + t ** 1.7 * 320, h = 40 + t ** 1.7 * 330, y = horizon + 4 + t ** 1.7 * 120; return `<path d="M${n(x)} ${n(y)}V${n(y - h)}M${n(x - h * 0.12)} ${n(y - h * 0.9)}H${n(x + h * 0.12)}" stroke="#2a1420" stroke-width="${n(2 + t * 6)}"/>`; })}
    <g transform="translate(300 752)"><ellipse cy="52" rx="104" ry="11" fill="#0b070f" opacity=".6"/><path d="M-62-42C-56-62 56-62 62-42L74-4H-74Z" fill="#123c47"/><path d="M-50-40C-46-52 46-52 50-40L56-12H-56Z" fill="#f3b562" opacity=".75"/><rect x="-92" y="-8" width="184" height="46" rx="10" fill="#1c5a66"/><rect x="-86" y="4" width="34" height="14" rx="3" fill="#ff5140"/><rect x="52" y="4" width="34" height="14" rx="3" fill="#ff5140"/><rect x="-24" y="10" width="48" height="15" fill="#e8dcc0"/><rect x="-80" y="36" width="26" height="18" fill="#0b070f"/><rect x="54" y="36" width="26" height="18" fill="#0b070f"/></g>
    ${text("WESTBOUND", 300, 118, 59, { font: "Futura", weight: 500, spacing: 9, fill: "#fff3d2" })}
    ${text("STATIC", 300, 180, 59, { font: "Futura", weight: 500, spacing: 34, fill: "#fff3d2" })}
    ${text("FOUR SIBLINGS. THREE THOUSAND MILES.", 300, 866, 16, { font: "Futura", weight: 500, spacing: 4, fill: "#ffe0ae" })}`,
  );
}

function glassVault() {
  const cx = 300, cy = 350;
  const point = (radius, i, sides = 8) => {
    const a = (Math.PI * 2 * (i + 0.5)) / sides;
    return [n(cx + Math.cos(a) * radius), n(cy + Math.sin(a) * radius)];
  };
  const facets = repeat(8, (i) => {
    const [a, b] = [point(232, i), point(232, i + 1)], [c, d] = [point(128, i), point(128, i + 1)];
    const shades = ["#1d7a63", "#0f5a4b", "#2aa27e", "#0b4439", "#176b57", "#35b48c", "#0d4d41", "#208467"];
    return `<path d="M${a}L${b}L${d}L${c}Z" fill="${shades[i]}" stroke="#d9ffe9" stroke-opacity=".55" stroke-width="2"/><path d="M${c}L${d}L${cx} ${cy}Z" fill="${shades[(i + 3) % 8]}" opacity=".85" stroke="#d9ffe9" stroke-opacity=".5" stroke-width="1.6"/>`;
  });
  return page(
    fade("room", [[0, "#04120f"], [0.55, "#0b332b"], [0.78, "#c98a2c"], [1, "#0a1613"]]) +
      glow("gold", [[0, "#fff4c9"], [0.35, "#ffcf63", 0.75], [1, "#ffcf63", 0]]) +
      fade("beam", [[0, "#fff0ba", 0.55], [1, "#fff0ba", 0]]) + blur("soft", 7),
    `<rect width="600" height="900" fill="url(#room)"/>
    ${repeat(12, (i) => { const a = (Math.PI * 2 * i) / 12 + 0.12; return `<path d="M${cx} ${cy}L${n(cx + Math.cos(a) * 760)} ${n(cy + Math.sin(a) * 760)}L${n(cx + Math.cos(a + 0.14) * 760)} ${n(cy + Math.sin(a + 0.14) * 760)}Z" fill="url(#gold)" opacity=".2"/>`; })}
    <circle cx="${cx}" cy="${cy}" r="250" fill="#04120f"/>${facets}
    <circle cx="${cx}" cy="${cy}" r="96" fill="url(#gold)"/>
    <g stroke="#04120f" stroke-width="13" stroke-linecap="round"><path d="M${cx - 62} ${cy}H${cx + 62}M${cx} ${cy - 62}V${cy + 62}M${cx - 44} ${cy - 44}L${cx + 44} ${cy + 44}M${cx + 44} ${cy - 44}L${cx - 44} ${cy + 44}"/></g><circle cx="${cx}" cy="${cy}" r="23" fill="#ffe39a" stroke="#04120f" stroke-width="9"/>
    <path d="M0 712H600V900H0Z" fill="#06110f"/><path d="M150 712H450L600 900H0Z" fill="#ffcf63" opacity=".16"/>
    ${[[96, 112], [198, 122], [300, 128], [402, 120], [504, 114]].map(([x, h]) => person(x, 730, h, "#020807")).join("")}
    ${[[96, 112], [198, 122], [300, 128], [402, 120], [504, 114]].map(([x, h]) => `<g transform="translate(0 1460) scale(1 -1)" opacity=".28">${person(x, 730, h * 0.7, "#000")}</g>`).join("")}
    ${text("THE", 300, 796, 22, { font: "Didot", weight: 400, spacing: 14, fill: "#ffe9b0" })}
    ${text("GLASS VAULT", 300, 852, 55, { font: "Didot", weight: 400, spacing: 6, fill: "#fff6da" })}
    ${text("FIVE THIEVES. ONE LAST DOOR.", 300, 50, 16, { font: "Avenir Next", weight: 500, spacing: 6, fill: "#bfe9d6" })}`,
  );
}

function biolumen() {
  const r = scatter(97);
  const jelly = (x, y, s, seed) => {
    const q = scatter(seed);
    const arms = repeat(9, (i) => {
      const start = -84 + i * 21;
      let d = `M${start} 6`;
      for (let k = 1; k <= 5; k += 1) d += `Q${n(start + (k % 2 ? 1 : -1) * q(10, 26))} ${k * 56 - 24} ${n(start * (1 - k * 0.07) + q(-8, 8))} ${k * 56}`;
      return `<path d="${d}" fill="none" stroke="${i % 2 ? "#6ff7ff" : "#b58cff"}" stroke-width="${i % 3 === 1 ? 6 : 2.6}" stroke-opacity="${i % 3 === 1 ? 0.5 : 0.85}" stroke-linecap="round"/>`;
    });
    const bell = "M-106 8C-112-88-60-132 0-132S112-88 106 8C88 24 70 2 53 14S18 4 0 16S-36 2-53 14S-88 24-106 8Z";
    return `<g transform="translate(${x} ${y}) scale(${s})"><circle r="210" cy="-20" fill="url(#aura)"/>${arms}<path d="${bell}" fill="url(#bell)" stroke="#c9ffff" stroke-width="3"/><path d="M-62-14C-60-72-32-96 0-96M-26-8C-24-46-12-62 4-66" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="5" stroke-linecap="round"/></g>`;
  };
  return page(
    fade("deep", [[0, "#04243f"], [0.45, "#02101f"], [1, "#01050b"]]) +
      fade("bell", [[0, "#8ffcff", 0.85], [0.6, "#3f8dff", 0.5], [1, "#a46bff", 0.75]]) +
      glow("aura", [[0, "#39d8ff", 0.42], [1, "#39d8ff", 0]]) + blur("soft", 3),
    `<rect width="600" height="900" fill="url(#deep)"/>
    ${repeat(5, (i) => `<path d="M${60 + i * 120} 0L${n(-40 + i * 150)} 520H${n(30 + i * 160)}L${100 + i * 120} 0Z" fill="#7fe9ff" opacity=".045"/>`)}
    ${repeat(130, () => `<circle cx="${n(r(0, 600))}" cy="${n(r(60, 900))}" r="${n(r(0.8, 3.2))}" fill="${r() > 0.72 ? "#c9a4ff" : "#7ff6ff"}" opacity="${n(r(0.2, 0.95))}"/>`)}
    ${jelly(318, 352, 1.24, 4)}${jelly(112, 212, 0.42, 8)}${jelly(506, 590, 0.32, 15)}
    ${repeat(9, (i) => { const x = 70 + (i % 5) * 34 + (i > 4 ? 16 : 0), y = 640 + Math.floor(i / 5) * 34 + (i % 2) * 10; return `<path d="M${x} ${y}q13-10 28 0q-15 10-28 0l-9-7v14Z" fill="#6ff7ff" opacity=".8"/>`; })}
    ${text("BIOLUMEN", 300, 790, 71, { font: "Avenir Next", weight: 200, spacing: 13, fill: "#eaffff" })}
    ${text("THE DEEP SEA MAKES ITS OWN LIGHT", 300, 836, 17, { font: "Avenir Next", weight: 500, spacing: 5, fill: "#8fe9f5" })}`,
  );
}

function parallax() {
  const frames = 11;
  const hall = repeat(frames, (i) => {
    const t = 1 - i / frames, w = 40 + t ** 1.5 * 620, h = 70 + t ** 1.5 * 880;
    return `<g transform="rotate(${n((i - frames) * 1.7)} 300 420)"><rect x="${n(300 - w / 2)}" y="${n(420 - h / 2)}" width="${n(w)}" height="${n(h)}" fill="${i % 2 ? "#1a1140" : "#2b1a63"}" stroke="${i % 2 ? "#5cf0ff" : "#ff6fd0"}" stroke-width="${n(1.2 + t * 3.4)}" stroke-opacity="${n((0.35 + (1 - t) * 0.6) * 10) / 10}"/></g>`;
  });
  return page(
    glow("door", [[0, "#fff"], [0.3, "#c9b8ff", 0.9], [1, "#7a5cff", 0]]) + fade("shade", [[0, "#0a0620", 0], [0.72, "#0a0620", 0.15], [1, "#0a0620", 0.95]]) + blur("soft", 10),
    `<rect width="600" height="900" fill="#0a0620"/>${hall}
    <circle cx="300" cy="420" r="190" fill="url(#door)"/>
    <g opacity=".85"><g transform="translate(-11 0)">${person(300, 560, 210, "#28e6ff")}</g><g transform="translate(11 0)">${person(300, 560, 210, "#ff3fb4")}</g></g>${person(300, 560, 210, "#0a0620")}
    <g transform="translate(600 560) rotate(180)" opacity=".5">${person(300, 440, 150, "#0a0620")}</g>
    <rect width="600" height="900" fill="url(#shade)"/>
    ${text("PARALLAX", 295, 770, 74, { font: "Avenir Next", weight: 600, spacing: 10, fill: "#28e6ff", opacity: 0.85 })}
    ${text("PARALLAX", 305, 770, 74, { font: "Avenir Next", weight: 600, spacing: 10, fill: "#ff3fb4", opacity: 0.85 })}
    ${text("PARALLAX", 300, 770, 74, { font: "Avenir Next", weight: 600, spacing: 10, fill: "#fff" })}
    ${text("ONE OF THEM IS LYING", 300, 818, 18, { font: "Avenir Next", weight: 500, spacing: 8, fill: "#d9ccff" })}`,
  );
}

/** In file order: poster-01 first. The titles match src/lib/posterTitles.ts. */
export const posters = [
  nightSignal, lastRelay, orbital, emberRoad, westboundStatic, glassVault, biolumen, parallax,
];
