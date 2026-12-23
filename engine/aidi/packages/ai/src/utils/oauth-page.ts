/**
 * The Aïdi dog from the terminal header (`aidi-logo.ts` in forensic-agent) at twice its resolution, so it can show how
 * the sign-in went. One character per pixel; keep all rows the same width.
 *
 *   e  ear    c  coat    m  muzzle    p  pigment (eyes, nose, mouth)    t  tongue    w  tear
 */
// biome-ignore format: one row per line keeps the pixel grid editable
const DOGS = {
	happy: [
		"eeee........eeee",
		"eeee........eeee",
		"eeccccccccccccee",
		"eeccccccccccccee",
		"..ccppccccppcc..",
		"..cpccpccpccpc..",
		"....cccccccc....",
		"....cccccccc....",
		"....mmppppmm....",
		"....mmmppmmm....",
		".....mpttpm.....",
		"......mttm......",
		".......tt.......",
	],
	sad: [
		"................",
		"....cccccccc....",
		"..cccccccccccc..",
		".ecccccccccccce.",
		"eecccpccccpcccee",
		"eeccppccccppccee",
		"ee.cwcccccccc.ee",
		"ee..wccccccc..ee",
		"ee..mmppppmm..ee",
		"....mmmppmmm....",
		".....mmppmm.....",
		".....mpmmpm.....",
		"......mmmm......",
	],
} as const;

type Mood = keyof typeof DOGS;

const DOG_COLORS: Readonly<Record<string, string>> = {
	e: "#8e6744",
	c: "#c69c6d",
	m: "#f2eadb",
	p: "#1e1713",
	t: "#e58a8a",
	w: "#7cc4e8",
};

function dogSvg(mood: Mood): string {
	const rows = DOGS[mood];
	const paths = Object.entries(DOG_COLORS).map(([key, color]) => {
		const squares = rows.flatMap((row, y) =>
			[...row].flatMap((pixel, x) => (pixel === key ? [`M${x} ${y}h1v1h-1z`] : [])),
		);
		return squares.length > 0 ? `<path fill="${color}" d="${squares.join("")}"/>` : "";
	});
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${rows[0].length} ${rows.length}" shape-rendering="crispEdges" role="img" aria-label="${mood} dog">${paths.join("")}</svg>`;
}

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function renderPage(options: {
	mood: Mood;
	title: string;
	heading: string;
	message: string;
	details?: string;
}): string {
	const title = escapeHtml(options.title);
	const heading = escapeHtml(options.heading);
	const message = escapeHtml(options.message);
	const details = options.details ? escapeHtml(options.details) : undefined;

	return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>
    :root {
      --text: #fafafa;
      --text-dim: #a1a1aa;
      --page-bg: #09090b;
      --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    }
    * { box-sizing: border-box; }
    html { color-scheme: dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: var(--page-bg);
      color: var(--text);
      font-family: var(--font-sans);
      text-align: center;
    }
    main {
      width: 100%;
      max-width: 560px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .logo {
      width: 128px;
      height: 104px;
      display: block;
      margin-bottom: 24px;
    }
    h1 {
      margin: 0 0 10px;
      font-size: 28px;
      line-height: 1.15;
      font-weight: 650;
      color: var(--text);
    }
    p {
      margin: 0;
      line-height: 1.7;
      color: var(--text-dim);
      font-size: 15px;
    }
    .details {
      margin-top: 16px;
      font-family: var(--font-mono);
      font-size: 13px;
      color: var(--text-dim);
      white-space: pre-wrap;
      word-break: break-word;
    }
  </style>
</head>
<body>
  <main>
    <div class="logo">${dogSvg(options.mood)}</div>
    <h1>${heading}</h1>
    <p>${message}</p>
    ${details ? `<div class="details">${details}</div>` : ""}
  </main>
</body>
</html>`;
}

export function oauthSuccessHtml(message: string): string {
	return renderPage({
		mood: "happy",
		title: "Authentication successful",
		heading: "Authentication successful",
		message,
	});
}

export function oauthErrorHtml(message: string, details?: string): string {
	return renderPage({
		mood: "sad",
		title: "Authentication failed",
		heading: "Authentication failed",
		message,
		details,
	});
}
