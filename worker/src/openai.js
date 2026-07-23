// Generates an Instagram caption + hashtag set for a queued video using the
// OpenAI Chat Completions API. Needs the OPENAI_API_KEY Worker secret.

async function generateCaption(env, { niche, note, fileName }) {
  const system =
    "You write short, natural-sounding Instagram captions for Reels. " +
    "Return strictly valid JSON: {\"caption\": string, \"hashtags\": string[]}. " +
    "The caption should be 1-3 sentences, no hashtags inside it, no emojis unless they fit naturally, " +
    "and no generic filler like 'check this out'. Hashtags: 8-15 relevant, mix of broad and niche, lowercase, no '#' symbol in the array items.";

  const user = [
    niche ? `Account niche/topic: ${niche}` : null,
    note ? `Notes about this specific video: ${note}` : null,
    fileName ? `Original filename (context only, don't quote it): ${fileName}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-4.1-mini",
      messages: [
        { role: "system", content: system },
        { role: "user", content: user || "General short-form video content." },
      ],
      response_format: { type: "json_object" },
      temperature: 0.8,
    }),
  });

  if (!res.ok) {
    throw new Error(`OpenAI request failed: ${res.status} ${await res.text()}`);
  }

  const data = await res.json();
  const parsed = JSON.parse(data.choices[0].message.content);
  const hashtags = (parsed.hashtags || []).map((h) => h.replace(/^#/, ""));
  return { caption: parsed.caption.trim(), hashtags };
}

module.exports = { generateCaption };
