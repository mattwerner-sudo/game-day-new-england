/**
 * OpenAI's ChatGPT app-directory submission flow proves domain ownership by requesting this
 * exact path and expecting the response body to be *only* the verification token OpenAI issues
 * when the submission is started in their developer dashboard - no JSON, no wrapper, nothing
 * else (confirmed against OpenAI's own submission docs). Same env-var-gated "inert until
 * configured" pattern as every other vendor integration in this app (Resend, Twilio, Vemetric) -
 * this route 404s until a real token exists, so it's safe to ship ahead of actually starting
 * that submission.
 */
export async function GET(): Promise<Response> {
  const token = process.env.OPENAI_APPS_CHALLENGE_TOKEN;
  if (!token) {
    return new Response("Not found", { status: 404 });
  }
  return new Response(token, { headers: { "Content-Type": "text/plain" } });
}
