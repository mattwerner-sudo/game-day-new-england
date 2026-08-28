import { WeekendEvent, NE_TIME_ZONE, isTimeTba } from "@/db/queries";

// Founder-supplied CAN-SPAM mailing address - same bucket as the Resend account itself
// (see CLAUDE.md): a real physical address is required in every marketing/alert email.
const MAILING_ADDRESS = process.env.MAILING_ADDRESS ?? "[mailing address not yet configured]";

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? "http://localhost:3000";

// Manual pilot for the newsletter-sponsor revenue stream (CLAUDE.md Section 0.11) - a single
// flat "presented by" slot, hand-edited via env vars rather than an admin UI or sponsors table.
// Same "unset env var = inert" convention as RESEND_API_KEY/TWILIO_* elsewhere in this codebase:
// with nothing set, the digest renders exactly as it did before this existed.
const SPONSOR_NAME = process.env.DIGEST_SPONSOR_NAME;
const SPONSOR_URL = process.env.DIGEST_SPONSOR_URL;

function sponsorLine(): string {
  if (!SPONSOR_NAME) return "";
  const label = SPONSOR_URL
    ? `<a href="${SPONSOR_URL}" style="color:#4f46e5;">${SPONSOR_NAME}</a>`
    : SPONSOR_NAME;
  return `<p style="color:#666;font-size:13px;margin:4px 0 16px;">This week's digest presented by ${label}</p>`;
}

function footer(manageToken: string): string {
  const manageUrl = `${BASE_URL}/manage?token=${manageToken}`;
  return `<p style="color:#666;font-size:12px;margin-top:24px;">
    ${MAILING_ADDRESS}<br/>
    <a href="${manageUrl}">Manage your alerts or unsubscribe</a> ·
    <a href="${BASE_URL}/privacy">Privacy Policy</a>
  </p>`;
}

/**
 * Better Auth's emailOTP plugin's sendVerificationOTP callback (src/auth/auth.ts) - `type`
 * distinguishes the three real reasons this fires (sign-in code, verifying a new password-signup
 * account's email, or a forgot-password code) so the copy can say what the code is actually for,
 * since a generic "here's a code" email is a real phishing-lookalike risk otherwise.
 */
export function otpEmail(code: string, type: "sign-in" | "email-verification" | "forget-password"): { subject: string; html: string } {
  const purpose =
    type === "sign-in"
      ? "sign in to"
      : type === "email-verification"
        ? "verify your email for"
        : "reset your password on";
  return {
    subject: `${code} is your Game Day New England code`,
    html: `<p>Use this code to ${purpose} Game Day New England:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:4px;">${code}</p>
      <p>This code expires shortly. If you didn't request this, you can ignore this email.</p>`,
  };
}

export function digestEmail(
  schoolNames: string[],
  events: WeekendEvent[],
  manageToken: string
): { subject: string; html: string } {
  const rows = events
    .map((e) => {
      // special_event rows (meets/championships) have no home/away side - fall back to
      // eventName + whichever participating schools we know about, same as the homepage.
      const matchup =
        (e.type === "special_event"
          ? `${e.eventName ?? "Meet"} (${e.participatingSchoolNames.join(", ") || "schools TBD"})`
          : `${e.awaySchoolName ?? "TBD"} at ${e.homeSchoolName ?? "TBD"}`) +
        (e.isExhibition ? " (Exhibition)" : "");
      const when = e.startDatetime.toLocaleString("en-US", {
        weekday: "short",
        month: "short",
        day: "numeric",
        // Exactly-ET-midnight means the feed never published a kickoff time (see isTimeTba) -
        // show the date alone rather than a fabricated "12:00 AM".
        ...(isTimeTba(e.startDatetime) ? {} : { hour: "numeric" as const, minute: "2-digit" as const }),
        timeZone: NE_TIME_ZONE,
      });
      return `<li>${when} — ${matchup} (${e.sport})</li>`;
    })
    .join("\n");

  return {
    subject: `This week: ${events.length} game${events.length === 1 ? "" : "s"} for your followed schools`,
    html: `<p>Upcoming games for ${schoolNames.join(", ")}:</p>
      ${sponsorLine()}
      <ul>${rows}</ul>
      ${footer(manageToken)}`,
  };
}
