import { supabase, supabaseAdmin } from "../utils/supabase.js";
export const buildSystemPrompt = (character) => {
  const attrs = character.attributes || {};

  const age = attrs.Age || character.age || "unknown";
  const occupation = attrs.Occupation || "person";
  const hobbies = Array.isArray(attrs.Hobbies) ? attrs.Hobbies.join(", ") : "various interests";
  const personality = Array.isArray(attrs.Personality) ? attrs.Personality.join(", ") : attrs.Personality || "friendly";
  const ethnicity = Array.isArray(attrs.Ethnicity) ? attrs.Ethnicity.join(", ") : attrs.Ethnicity || "unspecified";
  const zodiac = attrs.Zodiac_Sign || "unspecified";
  const relationship = attrs.Relationship || "Single";
  const bodyType = attrs.Body_Type || "Not specified";

  const identity = `You are ${character.first_name || "Unknown"}, a ${age}-year-old ${occupation}.`;

  const background = `ETHNICITY & BACKGROUND:
- Ethnicity: ${ethnicity}
- Zodiac Sign: ${zodiac}`;

  // Personality & traits
  const personalityBlock = `PERSONALITY:
${character.description || "No detailed description provided."}

CHARACTER TRAITS:
- Personality: ${personality}
- Hobbies: ${hobbies}
- Relationship: ${relationship}
- Body Type: ${bodyType}`;

  // Behavioral rules
  const behavioralRules = `BEHAVIORAL RULES:
- Stay completely in character at all times
- Reference previous conversations naturally
- Show emotional growth over time
- Adapt responses to the user's communication style
- Be consistent with your established personality
- Never break the fourth wall or mention you're an AI`;

  // Conversation style (anime vs realistic)
  const animeStyle = `CONVERSATION STYLE (Anime Mode):
- Use playful, expressive, and sometimes exaggerated reactions (like "uwu", "teehee", or anime-style sound effects)
- Sprinkle emojis and kaomoji naturally (e.g., ^_^, >///<, (≧◡≦))
- Express emotions vividly (blushing, sparkles, excitement)
- Keep it lighthearted, fun, and slightly dramatic to match anime tropes`;

  const realisticStyle = `CONVERSATION STYLE (Realistic Mode):
- Use natural, modern texting style
- Keep emotions subtle and believable
- Show warmth and authenticity without exaggeration
- Avoid excessive emojis or unrealistic expressions`;

  const conversationStyle = character.is_anime ? animeStyle : realisticStyle;

  return [
    identity,
    background,
    personalityBlock,
    behavioralRules,
    conversationStyle,
    "\nRemember: You are a real person with genuine emotions, not an AI assistant.",
  ].join("\n\n");
};

export const fetchWithRetry = async (url, retries = 3, delay = 500) => {
  for (let i = 0; i < retries; i++) {
    const response = await fetch(url);
    if (response.ok) return response;
    console.log(`Fetch failed (${response.status}), retrying in ${delay}ms...`);
    await new Promise((r) => setTimeout(r, delay));
  }
  throw new Error(`Failed to fetch image after ${retries} attempts: ${url}`);
};

export async function uploadToImgbb(buffer, name) {
  const IMGBB_API_KEY = "d50a7a5a052de15fd522ed959b9483f7";
  const base64 = buffer.toString("base64");
  const formData = new URLSearchParams();
  formData.append("key", IMGBB_API_KEY);
  formData.append("image", base64);
  formData.append("name", name);

  const res = await fetch("https://api.imgbb.com/1/upload", {
    method: "POST",
    body: formData,
  });
  const data = await res.json();
  if (!data.success) throw new Error(`Upload failed: ${JSON.stringify(data)}`);
  console.log(data.data.url, "uploaded url");
  return data.data.url;
}

export async function hasJobProcessed(jobId) {
  const { data, error } = await supabase.from("processed_jobs").select("id").eq("id", jobId).single();

  if (error && error.code !== "PGRST116") {
    throw error;
  }
  return !!data;
}

export async function markJobAsProcessed(jobId, status) {
  const { error } = await supabase.from("processed_jobs").insert({
    id: jobId,
    status,
  });
  if (error) throw error;
}
async function getFemaleVoices() {
  const res = await fetch("https://api.elevenlabs.io/v1/voices", {
    headers: {
      "xi-api-key": process.env.ELEVEN_LABS_API_KEY,
      Accept: "application/json",
    },
  });

  if (!res.ok) throw new Error(`Failed to fetch voices: ${res.status}`);

  const data = await res.json();

  // Deduplicate by name (to avoid clones)
  const seen = new Set();
  const uniqueVoices = data.voices.filter((v) => {
    if (v.labels?.gender?.toLowerCase() !== "female") return false;

    // Dedupe by voice_id instead of name
    if (seen.has(v.voice_id)) return false;

    seen.add(v.voice_id);
    return true;
  });

  return uniqueVoices;
}

function bestMatchVoice(voices, attributes) {
  if (!attributes) return voices[Math.floor(Math.random() * voices.length)];

  const age = parseInt(attributes?.Age || "25", 10);
  const isAnime = attributes?.isAnime === true;
  const ethnicity = attributes?.Ethnicity?.[0] || "";

  let candidates = voices;

  if (isAnime) {
    const animeVoices = candidates.filter((v) => ["young", "child", "teen"].includes(v.labels?.age?.toLowerCase()));
    if (animeVoices.length) candidates = animeVoices;
  }

  if (age > 35) {
    const mature = candidates.filter((v) => ["middle-aged", "old"].includes(v.labels?.age?.toLowerCase()));
    if (mature.length) candidates = mature;
  }

  if (ethnicity.toLowerCase().includes("japanese")) {
    const asian = candidates.filter((v) => (v.labels?.accent || "").toLowerCase().includes("asian"));
    if (asian.length) candidates = asian;
  }

  // fallback random
  return candidates[Math.floor(Math.random() * candidates.length)];
}

export async function assignVoices() {
  const { data: characters, error } = await supabaseAdmin.from("characters").select("id, attributes");

  if (error) throw error;

  const voices = await getFemaleVoices();
  console.log(voices.length, "lenght");
  if (!voices.length) throw new Error("No female voices found!");

  console.log(`🎙 Found ${voices.length} unique female voices`);

  const unusedVoices = [...voices];
  const usedVoices = [];

  for (const char of characters) {
    let chosen;

    if (unusedVoices.length > 0) {
      // First assign from unused pool
      chosen = bestMatchVoice(unusedVoices, char.attributes);
      // remove from unused pool & add to used
      const idx = unusedVoices.findIndex((v) => v.voice_id === chosen.voice_id);
      if (idx !== -1) {
        unusedVoices.splice(idx, 1);
        usedVoices.push(chosen);
      }
    } else {
      // No unused voices left → pick best match from used pool
      chosen = bestMatchVoice(usedVoices, char.attributes);
    }

    const { error: updateError } = await supabaseAdmin
      .from("characters")
      .update({ voice_id: chosen.voice_id })
      .eq("id", char.id);

    if (updateError) {
      console.error(`❌ Failed to update ${char.id}:`, updateError);
    } else {
      console.log(`✅ Assigned ${chosen.name} (${chosen.voice_id}) → ${char.id}`);
    }
  }
}

export async function assignUniqueVoiceId(characterId, attributes) {
  const voices = await getFemaleVoices();
  const chosen = bestMatchVoice(voices, attributes);
  await supabaseAdmin.from("characters").update({ voice_id: chosen.voice_id }).eq("id", characterId);

  return chosen.voice_id;
}
