import { useId } from "react";

/* An app icon in the macOS Liquid Glass manner (#622, #621): the system's
   continuous-curvature rounded square, a soft light-to-dark background, the
   mark lifted on a faint shadow of its own colour, an edge highlight that
   runs round the rim as if lit from within, and a soft shadow under the
   whole. The shape is the app icon's own, not a UI corner tier. Every part
   is a filled shape, so the no-line-drawing guards hold. Shared by the
   Rooms guide and the New Chat connect guide, so the two read as one. */

/* The official marks, as published in lobehub/icons (MIT), on a 24 box. */
export const CLAUDE_MARK =
  "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";
export const OPENAI_MARK =
  "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z";
const OLLAMA_MARK =
  "M7.905 1.09c.216.085.411.225.588.41.295.306.544.744.734 1.263.191.522.315 1.1.362 1.68a5.054 5.054 0 012.049-.636l.051-.004c.87-.07 1.73.087 2.48.474.101.053.2.11.297.17.05-.569.172-1.134.36-1.644.19-.52.439-.957.733-1.264a1.67 1.67 0 01.589-.41c.257-.1.53-.118.796-.042.401.114.745.368 1.016.737.248.337.434.769.561 1.287.23.934.27 2.163.115 3.645l.053.04.026.019c.757.576 1.284 1.397 1.563 2.35.435 1.487.216 3.155-.534 4.088l-.018.021.002.003c.417.762.67 1.567.724 2.4l.002.03c.064 1.065-.2 2.137-.814 3.19l-.007.01.01.024c.472 1.157.62 2.322.438 3.486l-.006.039a.651.651 0 01-.747.536.648.648 0 01-.54-.742c.167-1.033.01-2.069-.48-3.123a.643.643 0 01.04-.617l.004-.006c.604-.924.854-1.83.8-2.72-.046-.779-.325-1.544-.8-2.273a.644.644 0 01.18-.886l.009-.006c.243-.159.467-.565.58-1.12a4.229 4.229 0 00-.095-1.974c-.205-.7-.58-1.284-1.105-1.683-.595-.454-1.383-.673-2.38-.61a.653.653 0 01-.632-.371c-.314-.665-.772-1.141-1.343-1.436a3.288 3.288 0 00-1.772-.332c-1.245.099-2.343.801-2.67 1.686a.652.652 0 01-.61.425c-1.067.002-1.893.252-2.497.703-.522.39-.878.935-1.066 1.588a4.07 4.07 0 00-.068 1.886c.112.558.331 1.02.582 1.269l.008.007c.212.207.257.53.109.785-.36.622-.629 1.549-.673 2.44-.05 1.018.186 1.902.719 2.536l.016.019a.643.643 0 01.095.69c-.576 1.236-.753 2.252-.562 3.052a.652.652 0 01-1.269.298c-.243-1.018-.078-2.184.473-3.498l.014-.035-.008-.012a4.339 4.339 0 01-.598-1.309l-.005-.019a5.764 5.764 0 01-.177-1.785c.044-.91.278-1.842.622-2.59l.012-.026-.002-.002c-.293-.418-.51-.953-.63-1.545l-.005-.024a5.352 5.352 0 01.093-2.49c.262-.915.777-1.701 1.536-2.269.06-.045.123-.09.186-.132-.159-1.493-.119-2.73.112-3.67.127-.518.314-.95.562-1.287.27-.368.614-.622 1.015-.737.266-.076.54-.059.797.042zm4.116 9.09c.936 0 1.8.313 2.446.855.63.527 1.005 1.235 1.005 1.94 0 .888-.406 1.58-1.133 2.022-.62.375-1.451.557-2.403.557-1.009 0-1.871-.259-2.493-.734-.617-.47-.963-1.13-.963-1.845 0-.707.398-1.417 1.056-1.946.668-.537 1.55-.849 2.485-.849zm0 .896a3.07 3.07 0 00-1.916.65c-.461.37-.722.835-.722 1.25 0 .428.21.829.61 1.134.455.347 1.124.548 1.943.548.799 0 1.473-.147 1.932-.426.463-.28.7-.686.7-1.257 0-.423-.246-.89-.683-1.256-.484-.405-1.14-.643-1.864-.643zm.662 1.21l.004.004c.12.151.095.37-.056.49l-.292.23v.446a.375.375 0 01-.376.373.375.375 0 01-.376-.373v-.46l-.271-.218a.347.347 0 01-.052-.49.353.353 0 01.494-.051l.215.172.22-.174a.353.353 0 01.49.051zm-5.04-1.919c.478 0 .867.39.867.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zm8.706 0c.48 0 .868.39.868.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zM7.44 2.3l-.003.002a.659.659 0 00-.285.238l-.005.006c-.138.189-.258.467-.348.832-.17.692-.216 1.631-.124 2.782.43-.128.899-.208 1.404-.237l.01-.001.019-.034c.046-.082.095-.161.148-.239.123-.771.022-1.692-.253-2.444-.134-.364-.297-.65-.453-.813a.628.628 0 00-.107-.09L7.44 2.3zm9.174.04l-.002.001a.628.628 0 00-.107.09c-.156.163-.32.45-.453.814-.29.794-.387 1.776-.23 2.572l.058.097.008.014h.03a5.184 5.184 0 011.466.212c.086-1.124.038-2.043-.128-2.722-.09-.365-.21-.643-.349-.832l-.004-.006a.659.659 0 00-.285-.239h-.004z";
const GEMINI_MARK =
  "M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z";

/* The rounded square of macOS app icons: a superellipse, whose curvature
   eases into the straight sides instead of meeting them at a seam as a
   CSS border-radius does. The exponent sets how round it reads; Liquid
   Glass icons are rounder than their predecessors. */
const SQUIRCLE_EXPONENT = 4.6;
export const squirclePath = (x0, y0, size, n = SQUIRCLE_EXPONENT, steps = 128) => {
  const r = size / 2;
  const cx = x0 + r;
  const cy = y0 + r;
  const e = 2 / n;
  let d = "";
  for (let i = 0; i < steps; i += 1) {
    const t = (2 * Math.PI * i) / steps;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const x = cx + r * Math.sign(c) * Math.abs(c) ** e;
    const y = cy + r * Math.sign(s) * Math.abs(s) ** e;
    d += `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return `${d}Z`;
};
const BODY = squirclePath(0, 0, 100);
/* The rim the edge light runs along: the body less a slightly smaller one. */
const RIM = `${BODY}${squirclePath(1.4, 1.4, 97.2)}`;
/* A wider band inside the rim, for the shade along the lower edge. */
const EDGE = `${BODY}${squirclePath(3.2, 3.2, 93.6)}`;

/* Gemini's colour mark: a blue star washed with green, red and yellow. */
const geminiMark = (id) => {
  const washes = [
    { key: "g", color: "#08B962", x1: 7, x2: 11, y1: 15.5, y2: 12, end: 1 },
    { key: "r", color: "#F94543", x1: 8, x2: 11.5, y1: 5.5, y2: 11, end: 1 },
    { key: "y", color: "#FABC12", x1: 3.5, x2: 17.5, y1: 13.5, y2: 12, end: 0.46 },
  ];
  return (
    <>
      <defs>
        {washes.map((w) => (
          <linearGradient key={w.key} id={`${id}gm${w.key}`} gradientUnits="userSpaceOnUse" x1={w.x1} x2={w.x2} y1={w.y1} y2={w.y2}>
            <stop stopColor={w.color} />
            <stop offset={w.end} stopColor={w.color} stopOpacity="0" />
          </linearGradient>
        ))}
      </defs>
      <path d={GEMINI_MARK} fill="#3186FF" />
      {washes.map((w) => (
        <path key={w.key} d={GEMINI_MARK} fill={`url(#${id}gm${w.key})`} />
      ))}
    </>
  );
};

/* Each app: its background gradient (top, bottom), its mark, the colour of
   the mark's own lift shadow, and whether the tile is dark. */
export const GLASS_APPS = {
  ollama: {
    name: "Ollama",
    background: ["#ffffff", "#e4e4ea"],
    lift: "rgba(0,0,0,0.28)",
    mark: () => <path d={OLLAMA_MARK} fill="#111113" fillRule="evenodd" />,
  },
  claude: {
    name: "Claude",
    background: ["#fdfbf6", "#ebe4d4"],
    lift: "rgba(201,100,59,0.45)",
    mark: () => <path d={CLAUDE_MARK} fill="#d97757" />,
  },
  openai: {
    name: "OpenAI",
    background: ["#44444a", "#0c0c0e"],
    lift: "rgba(0,0,0,0.6)",
    dark: true,
    mark: () => <path d={OPENAI_MARK} fill="#ffffff" fillRule="evenodd" />,
  },
  gemini: {
    name: "Gemini",
    background: ["#ffffff", "#e4e4ea"],
    lift: "rgba(49,134,255,0.4)",
    mark: geminiMark,
  },
};

export default function GlassAppIcon({ app, size = 64, isDark = false, markScale = 0.56, style }) {
  const id = useId().replace(/:/g, "");
  const spec = typeof app === "string" ? GLASS_APPS[app] : app;
  const [top, bottom] = spec.background;
  const markOffset = (100 - markScale * 100) / 2;
  return (
    <svg
      viewBox="0 0 100 100"
      width={size}
      height={size}
      aria-hidden="true"
      data-testid="glass-app-icon"
      style={{
        display: "block",
        overflow: "visible",
        filter: isDark
          ? "drop-shadow(0 10px 18px rgba(0,0,0,0.5)) drop-shadow(0 2px 3px rgba(0,0,0,0.35))"
          : "drop-shadow(0 10px 18px rgba(20,30,70,0.16)) drop-shadow(0 2px 3px rgba(20,30,70,0.12))",
        ...style,
      }}
    >
      <defs>
        <clipPath id={`${id}body`}>
          <path d={BODY} />
        </clipPath>
        <linearGradient id={`${id}bg`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={top} />
          <stop offset="1" stopColor={bottom} />
        </linearGradient>
        {/* Lit from within: a soft glow rising from the top of the glass. */}
        <radialGradient id={`${id}glow`} cx="0.5" cy="0" r="0.85">
          <stop offset="0" stopColor="#ffffff" stopOpacity={spec.dark ? 0.32 : 0.7} />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        {/* The edge highlight: bright on the upper left, a second catch of
            light on the lower right, quiet between. */}
        <linearGradient id={`${id}rim`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity={spec.dark ? 0.75 : 1} />
          <stop offset="0.32" stopColor="#ffffff" stopOpacity={spec.dark ? 0.12 : 0.35} />
          <stop offset="0.7" stopColor="#ffffff" stopOpacity={spec.dark ? 0.06 : 0.15} />
          <stop offset="1" stopColor="#ffffff" stopOpacity={spec.dark ? 0.45 : 0.8} />
        </linearGradient>
        {/* The glass turning away at the lower edge: a faint shade that
            gives the slab its thickness. */}
        <linearGradient id={`${id}edge`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0.45" stopColor="#000000" stopOpacity="0" />
          <stop offset="1" stopColor="#000000" stopOpacity={spec.dark ? 0.5 : 0.12} />
        </linearGradient>
        <filter id={`${id}lift`} x="-20%" y="-20%" width="140%" height="150%">
          <feDropShadow dx="0" dy="0.7" stdDeviation="0.7" floodColor={spec.lift} />
        </filter>
      </defs>
      <g clipPath={`url(#${id}body)`}>
        <rect x="0" y="0" width="100" height="100" fill={`url(#${id}bg)`} />
        <rect x="0" y="0" width="100" height="62" fill={`url(#${id}glow)`} />
      </g>
      <svg
        x={markOffset}
        y={markOffset}
        width={markScale * 100}
        height={markScale * 100}
        viewBox="0 0 24 24"
        overflow="visible"
      >
        <g filter={`url(#${id}lift)`}>{spec.mark(id)}</g>
      </svg>
      <path d={EDGE} fill={`url(#${id}edge)`} fillRule="evenodd" />
      <path d={RIM} fill={`url(#${id}rim)`} fillRule="evenodd" />
      {/* A hairline at the very edge, so a white icon still has an edge on a
          light page. */}
      <path
        d={`${BODY}${squirclePath(0.45, 0.45, 99.1)}`}
        fill={isDark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.07)"}
        fillRule="evenodd"
      />
    </svg>
  );
}
