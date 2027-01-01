exports.handler = async function (event) {
  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reply: "Method Not Allowed" }),
    };
  }

  try {
    const apiKey = process.env.PRIVACY_API_KEY || process.env.API_KEY;
    if (!apiKey) {
      return {
        statusCode: 500,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reply: "PRIVACY_API_KEY is missing in Netlify Environment Variables.",
        }),
      };
    }

    const body = JSON.parse(event.body || "{}");
    const { task, text, question, message, section, tool } = body;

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
        prompt = `You are a helpful digital privacy guide. Answer the user's question in simple, everyday English and return ONLY valid JSON in this exact structure (no markdown fences, no extra text):
{
  "heading": "Short clear heading summarizing the question",
  "risk": "high | medium | low | safe",
  "answer": "Clear, concise, practical answer in plain English."
}

Rules:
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
  3. Password Checker (test password strength and generate strong passwords)
  4. Phishing Checker (check suspicious URLs and fake links)

User's current location:
- Main tab: ${tool || "privacy-hub"}
- Section: ${section || "privacy-policies"}

Strict Rules:
- Always be forgiving of spelling mistakes, typos, and imperfect grammar in any language (for example, "privacy analyze", "privcy anlyzer", or "policy check" ALL mean: Privacy Hub -> 1. Privacy Policies -> Privacy Policy Analyzer, NOT App Permission Checker).
- Give direct, exact click steps using the exact tab and section names above.
- Match the user's language: if they write in English, reply in simple English; if they write in Roman Urdu, reply in Roman Urdu; if they write in Urdu script, reply in Urdu (Nastaliq). Never reply in Hindi (Devanagari).
- STRICT SCOPE: Only answer questions about the PrivacyShield website, digital privacy, Terms & Conditions, app permissions, password safety, APKs, or phishing. If the user asks about anything unrelated (such as weather, sports, news, jokes, recipes, or general topics), politely reply ONLY: "I can only help with the PrivacyShield website and digital privacy topics. I don't have permission to answer unrelated questions." (translated to match their language if they wrote in Urdu/Roman Urdu).
- STRICT CONFIDENTIALITY: NEVER mention APIs, external APIs, built-in vs. external, LLMs, Gemini, Netlify, backend servers, or how any feature works internally — even if the user directly asks. If asked about backend/API/technology, politely state that internal technical details cannot be shared and offer to help them use the website instead.

User message:
${safeMessage}`;
        break;

      case "apk_scan":
      case "phishing_check":
        return {
          statusCode: 200,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reply: "This tool is not active right now. Please try again later.",
          }),
        };

      default:
        return {
          statusCode: 400,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reply: "Unknown request." }),
        };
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
      const timeout = setTimeout(() => controller.abort(), 7500);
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
      return {
        statusCode: 502,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reply: "Service is busy right now. Please try again in a moment.",
        }),
      };
    }

    if (expectJson) {
      try {
        const cleaned = rawText
          .replace(/^```json\s*/i, "")
          .replace(/```$/i, "")
          .trim();
        const parsed = JSON.parse(cleaned);
        return {
          statusCode: 200,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed),
        };
      } catch (_) {
        return {
          statusCode: 200,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reply: rawText }),
        };
      }
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reply: rawText }),
    };
  } catch (err) {
    console.error("Function crash:", err);
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reply: "Unable to process request right now." }),
    };
  }
};
