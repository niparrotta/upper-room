/**
 * Marketing & product-update email templates (Task #515).
 *
 * Two flavours, matching the two consent toggles on the Profile
 * screen:
 *
 *   • `marketing_encouragement` — short, brand-voice encouragement
 *     note. Sent only to users who flipped the "Encouragement &
 *     updates" toggle on. Includes an unsubscribe pointer that maps
 *     back to the Profile screen so the user lands where the toggle
 *     lives.
 *
 *   • `product_update` — "here's what's new" account & app update.
 *     Sent only to users who flipped the "Account & app updates"
 *     toggle on. Body is owner-supplied (the campaign route accepts
 *     `headline` / `body` / optional `ctaUrl`) so the operator can
 *     reuse the template for arbitrary release notes without code
 *     changes.
 *
 * The HTML uses the same brand palette as `buildResetEmail` in
 * `routes/auth.ts` (deep navy background, gold accents, cream body
 * text) so the marketing send feels visually continuous with the
 * existing transactional flow.
 *
 * Both templates are pure functions of their inputs — they don't
 * touch I/O or read process.env, so the same module is trivially
 * usable from the admin route and from tests.
 */

/**
 * Canonical set of `kind` values written into `email_send_log.kind`.
 * Adding a new campaign? Add a new constant here so the union stays
 * exhaustive at the call site.
 */
export const EMAIL_KIND = {
  marketingEncouragement: "marketing_encouragement",
  productUpdate: "product_update",
} as const;

export type EmailKind = (typeof EMAIL_KIND)[keyof typeof EMAIL_KIND];

export interface BuiltEmail {
  subject: string;
  html: string;
  text: string;
}

const BRAND_NAME = "Romans 12:2";

/**
 * Footer shared by both marketing templates. Includes a plain-text
 * unsubscribe pointer rather than a one-click link because the
 * consent toggles are app-side, not a public web page; pointing the
 * user back to Profile keeps the source of truth in one place.
 */
function brandFooter(opts: { unsubscribeNote: string }): {
  html: string;
  text: string;
} {
  const html = `
          <tr>
            <td style="font-size:12px;line-height:18px;color:rgba(245,239,224,0.45);padding-top:24px;border-top:1px solid rgba(212,175,55,0.12);">
              ${opts.unsubscribeNote}
            </td>
          </tr>`;
  const text = `\n${opts.unsubscribeNote}\n\n— ${BRAND_NAME}`;
  return { html, text };
}

function brandShellHtml(opts: {
  eyebrow: string;
  innerHtml: string;
}): string {
  return `<!doctype html>
<html lang="en">
<body style="margin:0;padding:0;background:#0A0E1A;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#F5EFE0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0A0E1A;padding:40px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#0F1428;border:1px solid rgba(212,175,55,0.18);border-radius:16px;padding:32px;">
          <tr>
            <td style="font-size:13px;letter-spacing:2px;color:#D4AF37;text-transform:uppercase;font-weight:600;padding-bottom:8px;">
              ${opts.eyebrow}
            </td>
          </tr>
          ${opts.innerHtml}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Encouragement / marketing email. Body content is owner-supplied so
 * each send can carry a different note without a code change; only
 * the brand chrome and the unsubscribe footer are hard-coded.
 */
export function buildMarketingEncouragementEmail(opts: {
  subject: string;
  headline: string;
  body: string;
}): BuiltEmail {
  const subject = opts.subject.trim() || "A note from Romans 12:2";
  const headline = opts.headline.trim() || "Thinking of you";
  const body = opts.body.trim();
  const unsubscribeNote =
    `You're receiving this because you opted in to "Encouragement & updates" inside the ${BRAND_NAME} app. ` +
    `You can turn these off any time on the Profile screen.`;

  const footer = brandFooter({ unsubscribeNote });

  // Naive paragraph split — blank-line-separated chunks become <p>
  // tags. Plain text is single \n\n separated. Keeps the template
  // structure-free for the operator while still rendering nicely.
  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const bodyHtml = paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px 0;font-size:15px;line-height:22px;color:rgba(245,239,224,0.85);">${escapeHtml(p)}</p>`,
    )
    .join("\n            ");

  const innerHtml = `
          <tr>
            <td style="font-size:22px;line-height:30px;color:#F5EFE0;font-weight:600;padding-bottom:16px;">
              ${escapeHtml(headline)}
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:8px;">
            ${bodyHtml}
            </td>
          </tr>${footer.html}`;

  const html = brandShellHtml({ eyebrow: BRAND_NAME, innerHtml });
  const text = [
    headline,
    "",
    body,
    "",
    footer.text.trim(),
  ].join("\n");

  return { subject, html, text };
}

/**
 * Product / account-update email. Same brand chrome, plus an
 * optional CTA button (e.g. "Open the app") if the campaign has a
 * specific link to point at.
 */
export function buildProductUpdateEmail(opts: {
  subject: string;
  headline: string;
  body: string;
  ctaLabel?: string;
  ctaUrl?: string;
}): BuiltEmail {
  const subject = opts.subject.trim() || `${BRAND_NAME}: what's new`;
  const headline = opts.headline.trim() || "What's new";
  const body = opts.body.trim();
  const unsubscribeNote =
    `You're receiving this because you opted in to "Account & app updates" inside the ${BRAND_NAME} app. ` +
    `You can turn these off any time on the Profile screen.`;
  const footer = brandFooter({ unsubscribeNote });

  const paragraphs = body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const bodyHtml = paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px 0;font-size:15px;line-height:22px;color:rgba(245,239,224,0.85);">${escapeHtml(p)}</p>`,
    )
    .join("\n            ");

  const ctaUrl = opts.ctaUrl?.trim();
  const ctaLabel = (opts.ctaLabel?.trim() || "Open the app").slice(0, 60);
  const ctaHtml = ctaUrl
    ? `
          <tr>
            <td align="center" style="padding:8px 0 24px 0;">
              <a href="${escapeAttr(ctaUrl)}" style="display:inline-block;background:#D4AF37;color:#0A0E1A;font-weight:600;font-size:15px;text-decoration:none;padding:14px 28px;border-radius:12px;letter-spacing:0.2px;">
                ${escapeHtml(ctaLabel)}
              </a>
            </td>
          </tr>`
    : "";

  const innerHtml = `
          <tr>
            <td style="font-size:22px;line-height:30px;color:#F5EFE0;font-weight:600;padding-bottom:16px;">
              ${escapeHtml(headline)}
            </td>
          </tr>
          <tr>
            <td style="padding-bottom:8px;">
            ${bodyHtml}
            </td>
          </tr>${ctaHtml}${footer.html}`;

  const html = brandShellHtml({ eyebrow: `${BRAND_NAME} — update`, innerHtml });
  const text = [
    headline,
    "",
    body,
    ctaUrl ? `\n${ctaLabel}: ${ctaUrl}` : "",
    "",
    footer.text.trim(),
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}

// ─── helpers ─────────────────────────────────────────────────────────────

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(s: string): string {
  return escapeHtml(s);
}
