// Magic-link mail transport (identity layer, Dec 20, 2026; Robert's
// ruling: Resend, sender sign-in@unitedbeats.net).
// Modes (ANGELAGENT_MAIL_TRANSPORT):
//   resend  - POST https://api.resend.com/emails (RESEND_API_KEY;
//             from ANGELAGENT_MAIL_FROM, default sign-in@unitedbeats.net)
//   log     - write the link to the server log (dev / box testing only)
//   capture - keep messages in-process (tests read `sentMail`)
//   none    - drop silently (the endpoint still answers generically)
// Default: resend when RESEND_API_KEY is set, else log.
export const sentMail = [];

export function mailTransport(env = process.env) {
	const t = String(env.ANGELAGENT_MAIL_TRANSPORT || "").toLowerCase();
	if (["resend", "log", "capture", "none"].includes(t)) return t;
	return env.RESEND_API_KEY ? "resend" : "log";
}

export async function sendMagicLink(email, url, env = process.env) {
	const mode = mailTransport(env);
	const from = env.ANGELAGENT_MAIL_FROM || "sign-in@unitedbeats.net";
	const subject = "Your United Core sign-in link";
	const text =
		`Sign in to your workspace:\n\n${url}\n\n` +
		"This link works once and expires in 15 minutes. " +
		"If you did not request it, ignore this email.";
	if (mode === "none") return { sent: false, mode };
	if (mode === "capture") {
		sentMail.push({ to: email, from, subject, text, url });
		return { sent: true, mode };
	}
	if (mode === "log") {
		console.log(`[mail:log] to=${email} subject="${subject}" url=${url}`);
		return { sent: true, mode };
	}
	const res = await fetch("https://api.resend.com/emails", {
		method: "POST",
		headers: {
			authorization: `Bearer ${env.RESEND_API_KEY}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({ from, to: [email], subject, text }),
	});
	if (!res.ok) throw new Error(`resend send failed: ${res.status}`);
	return { sent: true, mode };
}
