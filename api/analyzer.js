module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ reply: "Method Not Allowed" });
  }

  try {
    const body =
      typeof req.body === "string"
        ? JSON.parse(req.body || "{}")
        : req.body || {};
    const { task, text, question, message, section, tool, email } = body;

    // ---------------------------------------------------------
    // Email Breach Check (XposedOrNot free keyless + optional Enzoic)
    // Does NOT require Gemini API key!
    // ---------------------------------------------------------
    if (task === "email_breach_check") {
      const cleanEmail = String(email || "").trim().toLowerCase();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
      if (!emailRegex.test(cleanEmail) || cleanEmail.length > 254) {
        return res.status(400).json({ reply: "Please enter a valid email address." });
      }

      const breachSet = new Set();
      const s1Set = new Set();
      const s2Set = new Set();
      const source1 = { name: "Source 1", checked: false, count: 0, breaches: [] };
      const source2 = { name: "Source 2", checked: false, count: 0, breaches: [] };
      let sourcesChecked = 0;

      // 1. XposedOrNot Community API (free, keyless)
      try {
        const xonController = new AbortController();
        const xonTimeout = setTimeout(() => xonController.abort(), 9000);
        const xonRes = await fetch(
          `https://api.xposedornot.com/v1/check-email/${encodeURIComponent(cleanEmail)}`,
          { method: "GET", headers: { Accept: "application/json" }, signal: xonController.signal }
        );
        clearTimeout(xonTimeout);

        if (xonRes.ok) {
          source1.checked = true;
          sourcesChecked += 1;
          const xonData = await xonRes.json();
          const list = Array.isArray(xonData?.breaches) && Array.isArray(xonData.breaches[0])
            ? xonData.breaches[0]
            : Array.isArray(xonData?.breaches) ? xonData.breaches : [];
          list.forEach((b) => {
            if (typeof b === "string" && b.trim()) {
              const name = b.trim();
              s1Set.add(name);
              breachSet.add(name);
            }
          });
          source1.breaches = Array.from(s1Set);
          source1.count = source1.breaches.length;
        } else if (xonRes.status === 404) {
          source1.checked = true;
          sourcesChecked += 1;
        }
      } catch (e) {
        console.error("Source 1 error:", e.name === "AbortError" ? "Timeout" : e.message);
      }

      // 2. Enzoic API (runs if ENZOIC_API_KEY + ENZOIC_API_SECRET are set in Vercel)
      const enzoicKey = process.env.ENZOIC_API_KEY;
      const enzoicSecret = process.env.ENZOIC_API_SECRET;
      if (enzoicKey && enzoicSecret) {
        try {
          const authHeader =
            "Basic " + Buffer.from(`${enzoicKey}:${enzoicSecret}`).toString("base64");
          const enzController = new AbortController();
          const enzTimeout = setTimeout(() => enzController.abort(), 9000);
          const enzRes = await fetch(
            `https://api.enzoic.com/v1/exposures-for-usernames?usernames=${encodeURIComponent(cleanEmail)}&includeExposureDetails=1`,
            {
              method: "GET",
              headers: { Authorization: authHeader, Accept: "application/json" },
              signal: enzController.signal,
            }
          );
          clearTimeout(enzTimeout);

          if (enzRes.ok) {
            source2.checked = true;
            sourcesChecked += 1;
            const enzData = await enzRes.json();
            const entry = Array.isArray(enzData) ? enzData[0] : enzData;
            const exposures = Array.isArray(entry?.exposures) ? entry.exposures : [];
            exposures.forEach((item) => {
              const title = typeof item === "object" ? (item?.title || item?.name || "") : "";
              if (title) {
                const name = String(title).trim();
                s2Set.add(name);
                breachSet.add(name);
              }
            });
            source2.breaches = Array.from(s2Set);
            source2.count = Number(entry?.count ?? exposures.length ?? source2.breaches.length);
          } else if (enzRes.status === 404) {
            source2.checked = true;
            sourcesChecked += 1;
          } else {
            console.error("Source 2 HTTP:", enzRes.status);
          }
        } catch (e) {
          console.error("Source 2 error:", e.name === "AbortError" ? "Timeout" : e.message);
        }
      }

      if (sourcesChecked === 0) {
        return res.status(502).json({
          reply: "Breach check service is temporarily unavailable. Please try again shortly.",
        });
      }

      const breaches = Array.from(breachSet);
      const totalCount = Math.max(breaches.length, source1.count, source2.count);
      return res.status(200).json({
        email: cleanEmail,
        breached: totalCount > 0,
        count: totalCount,
        breaches,
        sourcesChecked,
        sources: [source1, source2].filter((s) => s.checked),
      });
    }

    // ---------------------------------------------------------
    // Gemini-backed tasks
    // ---------------------------------------------------------
    const apiKey = process.env.PRIVACY_API_KEY || process.env.API_KEY;
    if (!apiKey) {
      return res.status(500).json({
        reply: "PRIVACY_API_KEY is missing in Vercel Environment Variables.",
      });
    }

    // Safe limits (frontend enforces 15,000 / 500 / 1,000)
    const safeText = String(text || "").slice(0, 18000);
    const safeQuestion = String(question || "").slice(0, 1500);
    const safeMessage = String(message || "").slice(0, 1500);

    let prompt = "";
    let expectJson = false;

    switch (task) {
      case "privacy_policy":
        expectJson = true;
        prompt = `You are a careful privacy policy reviewer. Analyze the privacy policy text below and return ONLY valid JSON in this exact structure (no markdown fences, no extra text):
{
  "summary": "1-2 simple plain-English sentences summarizing the policy.",
  "points": [
    {
      "heading": "Short clear heading (e.g., Location Data, Third-Party Sharing, Children's Privacy, Data Retention)",
      "explanation": "One simple plain-English sentence explaining what this means for the user.",
      "risk": "high | medium | low",
      "evidence": "Exact verbatim quote copied word-for-word from the text below"
    }
  ]
}

Rules:
- Cover up to 6 most important points: data collected, sharing, cookies/tracking, children's privacy, retention/deletion, and rights/contact if present.
- Only include quotes copied verbatim from the provided text.
- Never mention APIs, models, servers, or internal technical details.

Privacy Policy Text:
${safeText}`;
        break;

      case "terms_conditions":
        expectJson = true;
        prompt = `You are a careful Terms & Conditions reviewer. Analyze the text below and return ONLY valid JSON in this exact structure (no markdown fences, no extra text):
{
  "summary": "1-2 simple plain-English sentences summarizing these terms.",
  "points": [
    {
      "heading": "Short clear heading (e.g., Account Suspension, Payments & Refunds, Liability, Prohibited Activities)",
      "explanation": "One simple plain-English sentence explaining what this means for the user.",
      "risk": "high | medium | low",
      "evidence": "Exact verbatim quote copied word-for-word from the text below"
    }
  ]
}

Rules:
- Cover up to 6 most important points: account suspension/deletion, payments/subscriptions/refunds, prohibited activities, liability limits, updates, and governing law if present.
- Only include quotes copied verbatim from the provided text.
- Never mention APIs, models, servers, or internal technical details.

Terms & Conditions Text:
${safeText}`;
        break;

      case "privacy_guide_query":
        expectJson = true;
        prompt = `You are a helpful digital privacy guide. Answer the user's question in the EXACT same language the user wrote in:
- If the user writes in English -> reply in simple English.
- If the user writes in Roman Urdu (Urdu written in English letters, e.g., "kya mera OTP share karna safe hai?") -> reply in natural, easy Roman Urdu.
- If the user writes in Urdu script -> reply in Urdu (Nastaliq).
- Never reply in Hindi (Devanagari).

Return ONLY valid JSON in this exact structure (no markdown fences, no extra text):
{
  "heading": "Short clear heading in the user's language",
  "risk": "high | medium | low | safe",
  "answer": "Clear, concise, practical answer in the user's language."
}

Rules:
- Keep "risk" strictly one of these exact English words: high, medium, low, or safe.
- Be forgiving of spelling and grammar mistakes in the user's question.
- Never mention APIs, external services, AI models, backend code, or internal technical details.

User question:
${safeQuestion}`;
        break;

      case "robot_chat":
        prompt = `You are ShieldBot, the friendly assistant for the PrivacyShield website.

Exact Website Navigation Map:
- Top bar has 4 main tabs:
  1. Privacy Hub — contains 4 sub-tabs right underneath it:
     - 1. Privacy Policies (includes the "Privacy Policy Analyzer" box where users paste a policy)
     - 2. Terms & Conditions (includes the "Terms & Conditions Checker" box)
     - 3. App Permission Checker (check risky app permissions such as Accessibility, SMS, OTP)
     - 4. Privacy Guide (4 basic tips + Q&A box)
  2. APK Scanner (check suspicious or Mod APK files)
  3. Password & Breach (test password strength, get stronger password suggestions, check if a password was exposed in breaches, and check if an email appeared in data breaches)
  4. Phishing Checker (check suspicious URLs and fake links)

User's current location:
- Main tab: ${tool || "privacy-hub"}
- Section: ${section || "privacy-policies"}

Strict Rules:
- Always be forgiving of spelling mistakes, typos, and imperfect grammar in any language (for example, "privacy analyze", "privcy anlyzer", or "policy check" ALL mean: Privacy Hub -> 1. Privacy Policies -> Privacy Policy Analyzer, NOT App Permission Checker).
- Give direct, exact click steps using the exact tab and section names above.
- Match the user's language: if they write in English, reply in simple English; if they write in Roman Urdu, reply in Roman Urdu; if they write in Urdu script, reply in Urdu (Nastaliq). Never reply in Hindi (Devanagari).
- STRICT SCOPE: Only answer questions about the PrivacyShield website, digital privacy, Terms & Conditions, app permissions, password/email breach safety, APKs, or phishing. If the user asks about anything unrelated (such as weather, sports, news, jokes, recipes, or general topics), politely reply ONLY: "I can only help with the PrivacyShield website and digital privacy topics. I don't have permission to answer unrelated questions." (translated to match their language if they wrote in Urdu/Roman Urdu).
- STRICT CONFIDENTIALITY: NEVER mention APIs, external APIs, built-in vs. external, LLMs, Gemini, Vercel, Netlify, XposedOrNot, Enzoic, Have I Been Pwned, backend servers, or how any feature works internally — even if the user directly asks. If asked about backend/API/technology, politely state that internal technical details cannot be shared and offer to help them use the website instead.

User message:
${safeMessage}`;
        break;

      case "apk_scan":
      case "phishing_check":
        return res.status(200).json({
          reply: "This tool is not active right now. Please try again later.",
        });

      default:
        return res.status(400).json({ reply: "Unknown request." });
    }

    const requestBody = {
      contents: [{ parts: [{ text: prompt }] }],
    };

    if (expectJson) {
      requestBody.generationConfig = {
        responseMimeType: "application/json",
      };
    }

    // Active fast models with automatic fallback if one is busy (503) or times out
    const models = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"];
    let rawText = "";
    let lastError = "";

    for (const model of models) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const apiRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(requestBody),
            signal: controller.signal,
          }
        );
        clearTimeout(timeout);

        if (!apiRes.ok) {
          const errText = await apiRes.text();
          lastError = `${model} (${apiRes.status}): ${errText.slice(0, 160)}`;
          console.error("Gemini error:", lastError);
          if ([404, 429, 500, 503, 504].includes(apiRes.status)) {
            continue;
          }
          break;
        }

        const data = await apiRes.json();
        rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
        if (rawText) break;
      } catch (e) {
        clearTimeout(timeout);
        lastError = `${model}: ${e.name === "AbortError" ? "Timeout" : e.message}`;
        console.error("Gemini fetch exception:", lastError);
      }
    }

    if (!rawText) {
      return res.status(502).json({
        reply: "Service is busy right now. Please try again in a moment.",
      });
    }

    if (expectJson) {
      try {
        const cleaned = rawText
          .replace(/^```json\s*/i, "")
          .replace(/```$/i, "")
          .trim();
        const parsed = JSON.parse(cleaned);
        return res.status(200).json(parsed);
      } catch (_) {
        return res.status(200).json({ reply: rawText });
      }
    }

    return res.status(200).json({ reply: rawText });
  } catch (err) {
    console.error("Function crash:", err);
    return res.status(500).json({ reply: "Unable to process request right now." });
  }
};
