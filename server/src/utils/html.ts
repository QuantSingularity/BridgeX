const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ENTITIES[char]);
}

/** Minimal page used by the browser leg of the link flow. */
export function renderPage(options: {
  title: string;
  message: string;
  continueUrl?: string;
}): string {
  const title = escapeHtml(options.title);
  const url = options.continueUrl ? escapeHtml(options.continueUrl) : null;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  ${url ? `<meta http-equiv="refresh" content="1;url=${url}">` : ""}
  <style>
    body { font-family: -apple-system, sans-serif; display: flex; align-items: center;
           justify-content: center; min-height: 100vh; background: #0f1117; color: #e2e8f0; }
    .card { background: #1a1f2e; border: 1px solid #2a3248; border-radius: 12px;
            padding: 32px; max-width: 400px; text-align: center; }
    p { color: #94a3b8; font-size: 14px; }
    a { display: inline-block; margin-top: 20px; padding: 12px 24px; background: #6366f1;
        color: #fff; border-radius: 8px; text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <div class="card">
    <h2>${title}</h2>
    <p>${escapeHtml(options.message)}</p>
    ${url ? `<a href="${url}">Continue</a>` : ""}
  </div>
</body>
</html>`;
}
