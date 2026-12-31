export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reply: "Method Not Allowed" }),
    };
  }

  try {
    const apiKey = process.env.PRIVACY_API_KEY;
    if (!apiKey) {
      return {
        statusCode: 500,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reply: "API_KEY is missing in Netlify Environment Variables.",
        }),
      };
    }

    const body = JSON.parse(event.body || "{}");
    const { task, text, question, message, section, tool } = body;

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
- Cover important points such as data collected, sharing, cookies/tracking, children's privacy, retention/deletion, and contact/rights if mentioned.
- Only include quotes copied verbatim from the provided text.

Privacy Policy Text:
${text || ""}`;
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
- Highlight account suspension/deletion, payments/subscriptions/refunds, prohibited activities, liability limits, updates, and governing law if mentioned.
- Only include quotes copied verbatim from the provided text.

Terms & Conditions Text:
${text || ""}`;
        break;

      case "privacy_guide_query":
        prompt = `You are a helpful digital privacy guide. Answer the user's question clearly in simple, everyday English. Keep your answer concise and practical.

User question:
${question || ""}`;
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
${message || ""}`;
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

    const apiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
      }
    );

    if (!apiRes.ok) {
      return {
        statusCode: 502,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reply: "The analysis service returned an error. Please check your API_KEY and try again.",
        }),
      };
    }

    const data = await apiRes.json();
    const rawText =
      data?.candidates?.[0]?.content?.parts?.[0]?.text || "";

    if (!rawText) {
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reply: "No response received from the analysis service." }),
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
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reply: "Error connecting to analysis service." }),
    };
  }
}
