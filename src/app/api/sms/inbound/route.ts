import { NextResponse } from "next/server";
import { validateRequest } from "twilio";
import { findUserBySmsPhone, setSmsConsent, unsubscribeFromSms, logConsentEvent } from "@/fans/queries";
import { normalizeUsPhone } from "@/fans/phone";

// Twilio's own standard keyword list for opt-out/opt-back-in (matches what Advanced Opt-Out
// recognizes at the carrier level) - recognizing the same words here keeps this app's own
// users.smsUnsubscribedAt in sync with Twilio's carrier-side block, rather than trusting Twilio
// alone and letting this app's own state (and the manage page's display of it) drift stale.
const STOP_WORDS = new Set(["stop", "stopall", "unsubscribe", "cancel", "end", "quit"]);
const START_WORDS = new Set(["start", "yes", "unstop"]);

/**
 * Twilio webhook target (configure on the phone number/Messaging Service, not user-facing).
 * Deliberately returns an empty TwiML response rather than sending our own reply text -
 * Twilio's platform-level Advanced Opt-Out already sends its own STOP/START confirmation when
 * enabled, so replying here too would double-message the user.
 */
export async function POST(request: Request): Promise<Response> {
  const formData = await request.formData();

  // Verify the request actually came from Twilio (X-Twilio-Signature, HMAC over the exact
  // public URL + sorted form params with the account's auth token). Without this, anyone who
  // finds the URL can POST a forged From/Body and flip a user's SMS consent state - including
  // fabricating an opt-IN, which is a TCPA problem, not just an annoyance (Section 70 audit
  // finding). Gated on TWILIO_AUTH_TOKEN being set, same env-var convention as sms/send.ts's
  // dry-run mode - with no Twilio account configured there's no real traffic to spoof and local
  // dev testing keeps working.
  if (process.env.TWILIO_AUTH_TOKEN) {
    const signature = request.headers.get("x-twilio-signature") ?? "";
    const url = `${process.env.NEXT_PUBLIC_BASE_URL ?? ""}/api/sms/inbound`;
    const params: Record<string, string> = {};
    formData.forEach((value, key) => {
      params[key] = String(value);
    });
    if (!validateRequest(process.env.TWILIO_AUTH_TOKEN, signature, url, params)) {
      return new NextResponse("Invalid signature", { status: 403 });
    }
  }

  const from = String(formData.get("From") ?? "");
  const body = String(formData.get("Body") ?? "").trim().toLowerCase();

  const phone = normalizeUsPhone(from);
  const user = phone ? await findUserBySmsPhone(phone) : null;

  if (user) {
    if (STOP_WORDS.has(body)) {
      if (!user.smsUnsubscribedAt) {
        await unsubscribeFromSms(user.id);
        await logConsentEvent(user.id, "sms_unsubscribed", []);
      }
    } else if (START_WORDS.has(body) && phone) {
      await setSmsConsent(user.id, phone);
      await logConsentEvent(user.id, "sms_registered", []);
    }
  }

  return new NextResponse("<Response></Response>", {
    headers: { "Content-Type": "text/xml" },
  });
}
