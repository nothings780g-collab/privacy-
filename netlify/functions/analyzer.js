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

    // Limit huge text so Netlify free-tier does not time out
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

Terms & Conditions Text:
${safeText}`;
        break;

      case "privacy_guide_query":
        prompt = `You are a helpful digital privacy guide. Answer the user's question clearly in simple, everyday English. Keep your answer concise and practical.

User question:
${safeQuestion}`;
        break;

      case "robot_chat":
        prompt = `You are ShieldBot, the friendly assistant for the PrivacyShield website.

Website Navigation Map:
- Top bar has 4 main tabs:
  1. Privacy Hub (contains 4 sub-tabs underneath: Privacy Policies, Terms & Conditions, App Permission Checker, Privacy Guide)
  2. APK Scanner (dedicated Mod APK / file risk checker)
  3. Password Checker (built-in password strength checker and strong password generator)
  4. Phishing Checker (dedicated suspicious URL and fake link checker)

User's current location:
- Main tab: ${tool || "privacy-hub"}
- Section: ${section || "privacy-policies"}

Instructions:
- Answer concisely in plain English.
- If the user asks how to reach or use any feature, give exact click steps using the exact tab and section names above.
- Note that App Permission Checker and Password Checker work instantly without external APIs, while APK Scanner and Phishing Checker are connected separately.

User message:
${safeMessage}`;
        break;

      case "apk_scan":
      case "phishing_check":
        return {
          statusCode: 200,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            reply: "This tool is connected separately with its own dedicated service.",
          }),
        };

      default:
        return {
          statusCode: 400,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reply: "Unknown task requested." }),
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
          reply: `Service busy or unavailable (${lastError || "no response"}). Please try again.`,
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
      body: JSON.stringify({ reply: `Server error: ${err.message}` }),
    };
  }
};
